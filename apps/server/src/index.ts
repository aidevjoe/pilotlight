import { type Server, createServer } from "node:http";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { type PlatformAdapter, ValidationError } from "@pilot/contracts";
import { CompositePlatformAdapter, resolveDefaultAssetsDir } from "@pilot/device-gateway";
import {
  ManifestValidationError,
  ScriptInstallError,
  ZipSecurityError,
} from "@pilot/script-runner";
import { SqliteDatabase } from "@pilot/storage";
import {
  type ControlPlaneContext,
  type PilotRuntimeMode,
  createControlPlaneContext,
  resolveRuntimeMode,
} from "./context.js";
import type { SessionFactory } from "./execution/run-manager.js";
import { PayloadTooLargeError, resolveWebDistDir, sendJson } from "./http-utils.js";
import type { ScrcpyClientFactory } from "./realtime/ws-scrcpy.js";
import { routeHttpRequest } from "./routes.js";
import { checkRequestAuth } from "./routes/auth.js";
import { disposeActiveDeviceStreams } from "./routes/devices.js";

export * from "./context.js";
export * from "./execution/run-manager.js";
export * from "./http-utils.js";
export * from "./realtime/scrcpy-policy.js";
export * from "./realtime/sse-hub.js";
export * from "./realtime/ws-scrcpy.js";
export * from "./routes.js";

export interface ControlPlaneOptions {
  runtimeDir?: string;
  dbPath?: string;
  assetsDir?: string;
  webDistDir?: string;
  host?: string;
  port?: number;
  mode?: PilotRuntimeMode;
  platformAdapter?: PlatformAdapter;
  scrcpyClientFactory?: ScrcpyClientFactory;
  sessionFactory?: SessionFactory;
  enableBackgroundSchedulers?: boolean;
  requireAuth?: boolean;
  disableAuth?: boolean;
}

export interface ControlPlaneInstance {
  context: ControlPlaneContext;
  server: Server;
  address: { host: string; port: number };
  close(): Promise<void>;
}

/** 安装/校验类错误中应视为「冲突」而非「请求有误」的错误码。 */
const CONFLICT_INSTALL_CODES = new Set(["SHA256_MISMATCH", "PERMISSION_MISMATCH"]);
const TRANSIENT_SOCKET_ERROR_CODES = new Set(["ECONNRESET", "EPIPE", "ECONNABORTED"]);

export function isTransientSocketError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === "string" && TRANSIENT_SOCKET_ERROR_CODES.has(code);
}

export interface HttpErrorPayload {
  statusCode: number;
  error: string;
  message: string;
}

/**
 * 把内部错误类型映射为 HTTP 状态码。
 * 之前只有 `ValidationError` 会被识别为 400，其余（含用户上传坏包、非法 manifest、
 * 畸形 URI 编码）一律落到 500，导致用户输入错误与真实服务端故障无法区分。
 */
export function toHttpError(error: unknown): HttpErrorPayload {
  const message = error instanceof Error ? error.message : String(error);

  if (error instanceof PayloadTooLargeError) {
    return { statusCode: 413, error: "PAYLOAD_TOO_LARGE", message };
  }
  if (error instanceof ValidationError) {
    return { statusCode: 400, error: error.code, message };
  }
  if (error instanceof ManifestValidationError) {
    return { statusCode: 400, error: "INVALID_MANIFEST", message };
  }
  if (error instanceof ScriptInstallError) {
    return {
      statusCode: CONFLICT_INSTALL_CODES.has(error.code) ? 409 : 400,
      error: error.code,
      message,
    };
  }
  if (error instanceof ZipSecurityError) {
    return { statusCode: 400, error: error.code, message };
  }
  if (error instanceof URIError) {
    return {
      statusCode: 400,
      error: "MALFORMED_URI",
      message: "Path parameter is not valid URI encoding",
    };
  }
  return { statusCode: 500, error: "INTERNAL_ERROR", message };
}

export async function startControlPlane(
  options: ControlPlaneOptions = {},
): Promise<ControlPlaneInstance> {
  const runtimeDir =
    options.runtimeDir ??
    (process.env.PILOT_RUNTIME_DIR?.trim() || path.resolve(process.cwd(), ".runtime"));
  const dbPath = options.dbPath ?? path.join(runtimeDir, "pilotlight.sqlite");
  const assetsDir = options.assetsDir ?? resolveDefaultAssetsDir();
  const webDistDir = resolveWebDistDir(options.webDistDir);
  const host = options.host ?? (process.env.PILOT_HOST?.trim() || "127.0.0.1");
  const port = options.port ?? Number(process.env.PILOT_PORT ?? 8765);
  const mode = options.mode ?? resolveRuntimeMode(process.env.PILOT_MODE);

  const db = new SqliteDatabase(dbPath);

  const envDisabled = ["1", "true", "yes"].includes(
    String(process.env.PILOT_AUTH_DISABLED ?? "")
      .trim()
      .toLowerCase(),
  );
  const envRequired = ["1", "true", "yes"].includes(
    String(process.env.PILOT_REQUIRE_AUTH ?? "")
      .trim()
      .toLowerCase(),
  );
  const context = createControlPlaneContext({
    db,
    runtimeDir,
    mode,
    platformAdapter: options.platformAdapter ?? new CompositePlatformAdapter(),
    assetsDir,
    webDistDir,
    scrcpyClientFactory: options.scrcpyClientFactory,
    sessionFactory: options.sessionFactory,
    authPolicy: {
      required: options.requireAuth ?? envRequired,
      disabled: options.disableAuth ?? envDisabled,
    },
  });

  // 支持通过环境变量预置管理员账号（方便 Docker Compose 免交互初始化）
  const envAdminPass = process.env.PILOT_ADMIN_PASSWORD?.trim();
  if (envAdminPass && !context.adminAuthRepo.hasAdmin()) {
    const envAdminUser = process.env.PILOT_ADMIN_USER?.trim() || "admin";
    context.adminAuthRepo.createAdmin(envAdminUser, envAdminPass);
    console.log(`[pilotlight] Initialized admin account from environment: ${envAdminUser}`);
  }

  // 上次进程异常退出时残留的 running 记录无法再被任何句柄推进，
  // 也不会被 clearRuns 清理，启动时统一收敛为 failed，避免历史页永久「运行中」。
  const recoveredRuns = context.runRepo.markStaleRunning();
  if (recoveredRuns > 0) {
    console.warn(
      `[pilotlight] Marked ${recoveredRuns} stale run(s) from previous unexpected exit as failed`,
    );
  }

  const server = createServer((req, res) => {
    routeHttpRequest(req, res, context).catch((error) => {
      if (res.headersSent) {
        // 响应已开始（SSE / MJPEG 流等），只能中断连接
        res.end();
        return;
      }
      const mapped = toHttpError(error);
      sendJson(res, mapped.statusCode, {
        error: mapped.error,
        message: mapped.message,
      });
    });
  });

  server.on("clientError", (err: NodeJS.ErrnoException, socket) => {
    if (err.code === "ECONNRESET" || !socket.writable) {
      socket.destroy();
      return;
    }
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  });

  server.on("upgrade", (req, socket, head) => {
    socket.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code !== "ECONNRESET" && err.code !== "EPIPE") {
        console.warn(`[pilotlight] WebSocket upgrade socket error: ${err.message}`);
      }
      if (!socket.destroyed) {
        socket.destroy();
      }
    });
    try {
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      const auth = checkRequestAuth(req, reqUrl, context);
      if (!auth.ok) {
        if (socket.writable) {
          socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        }
        socket.destroy();
        return;
      }
      if (context.mode === "headless") {
        if (socket.writable) {
          socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        }
        socket.destroy();
        return;
      }
      if (!context.scrcpyHub.handleUpgrade(req, socket, head)) {
        socket.destroy();
      }
    } catch (error) {
      console.error(
        `[pilotlight] WebSocket upgrade failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (socket.writable) {
        socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      }
      socket.destroy();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const boundPort = typeof addr === "object" && addr ? addr.port : port;

  if (options.enableBackgroundSchedulers !== false) {
    context.schedulerDaemon.start();
    if (context.mode !== "headless") {
      context.startAllPolicies();
    }
  }

  return {
    context,
    server,
    address: { host, port: boundPort },
    async close() {
      context.schedulerDaemon.stop();
      await context.runManager.stopAll();
      context.disposeAllPolicies();
      disposeActiveDeviceStreams();
      context.sseHub.closeAll();
      await context.scrcpyHub.close();
      await context.gateway.disposeAll();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      db.close();
    },
  };
}

/** 枚举本机可用的局域网 IPv4 地址，供监听通配地址时提示局域网访问入口。 */
export function listLanIpv4Addresses(): string[] {
  const nets = networkInterfaces();
  const addresses: string[] = [];
  for (const entries of Object.values(nets)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === "IPv4" && !entry.internal && entry.address) {
        addresses.push(entry.address);
      }
    }
  }
  return addresses;
}

/**
 * 格式化控制面启动日志。
 * 浏览器会把 http://0.0.0.0:<port> 判定为非安全上下文并隐藏 WebCodecs (VideoDecoder)，
 * 因此监听通配地址时不打印 0.0.0.0 链接，改为输出推荐的 127.0.0.1 与局域网访问地址。
 */
export function formatStartupSummary(
  host: string,
  port: number,
  webDistDir?: string | null,
  lanIps: string[] = listLanIpv4Addresses(),
  mode: PilotRuntimeMode = "full",
): string[] {
  const webSuffix = webDistDir ? ` (WebUI=${webDistDir})` : "";
  const modeSuffix = mode === "headless" ? " [mode=headless]" : "";
  const isWildcard = host === "0.0.0.0" || host === "::";
  if (!isWildcard) {
    return [
      `[pilotlight] Control plane listening on http://${host}:${port}${webSuffix}${modeSuffix}`,
    ];
  }
  if (mode === "headless") {
    const lines = [
      `[pilotlight] Control plane listening (bound ${host}:${port})${webSuffix}${modeSuffix}`,
      `[pilotlight] Local access: http://127.0.0.1:${port}`,
    ];
    for (const ip of lanIps) {
      lines.push(`[pilotlight] LAN access: http://${ip}:${port}`);
    }
    return lines;
  }
  const lines = [
    `[pilotlight] Control plane listening (bound ${host}:${port})${webSuffix}${modeSuffix}`,
    `[pilotlight] Local access (recommended, WebCodecs supported): http://127.0.0.1:${port}`,
  ];
  for (const ip of lanIps) {
    lines.push(
      `[pilotlight] LAN access (falls back to screenshot polling over plain HTTP): http://${ip}:${port}`,
    );
  }
  return lines;
}

const isEntrypoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  let shuttingDown = false;
  let instance: ControlPlaneInstance | undefined;
  const shutdown = async (signal: string, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[pilotlight] Received ${signal}, shutting down gracefully...`);
    const forceExit = setTimeout(() => {
      console.error("[pilotlight] Graceful shutdown timed out, forcing exit");
      process.exit(exitCode || 1);
    }, 10_000);
    forceExit.unref();
    try {
      await instance?.close();
    } finally {
      process.exit(exitCode);
    }
  };

  const handleFatalError = (kind: "uncaughtException" | "unhandledRejection", reason: unknown) => {
    if (isTransientSocketError(reason)) {
      const detail = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
      console.warn(`[pilotlight] Ignored transient ${kind} socket error: ${detail}`);
      return;
    }
    const detail = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
    console.error(`[pilotlight] Fatal ${kind}, initiating graceful shutdown: ${detail}`);
    void shutdown(kind, 1);
  };

  process.on("unhandledRejection", (reason) => handleFatalError("unhandledRejection", reason));
  process.on("uncaughtException", (error) => handleFatalError("uncaughtException", error));

  // 直接启动服务时默认开启鉴权（首次访问将引导初始化管理员密码），
  // 如需在纯本机调试时跳过登录，可设置 PILOT_AUTH_DISABLED=true 或 PILOT_REQUIRE_AUTH=false。
  const envRequireAuthRaw = process.env.PILOT_REQUIRE_AUTH?.trim().toLowerCase();
  const requireAuth = envRequireAuthRaw ? ["1", "true", "yes"].includes(envRequireAuthRaw) : true;
  instance = await startControlPlane({ requireAuth });
  for (const line of formatStartupSummary(
    instance.address.host,
    instance.address.port,
    instance.context.webDistDir,
    undefined,
    instance.context.mode,
  )) {
    console.log(line);
  }

  process.once("SIGINT", () => void shutdown("SIGINT", 0));
  process.once("SIGTERM", () => void shutdown("SIGTERM", 0));
}
