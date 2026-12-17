import { mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  DEFAULT_SERVER_PORT,
  DeviceConnectionError,
  DeviceOfflineError,
  LeaseBusyError,
  type MessageParams,
  type PlatformAdapter,
  TaskTimeoutError,
  ValidationError,
} from "@pilot/contracts";
import { resolveDefaultAssetsDir } from "@pilot/device-gateway";
import { MarketVerificationError } from "@pilot/script-market";
import {
  ManifestValidationError,
  ScriptInstallError,
  ZipSecurityError,
} from "@pilot/script-runner";
import { SqliteDatabase } from "@pilot/storage";
import {
  type ControlPlaneContext,
  createControlPlaneContext,
  type PilotRuntimeMode,
  resolveRuntimeMode,
} from "./context.js";
import type { SessionFactory } from "./execution/run-manager.js";
import { PayloadTooLargeError, resolveWebDistDir, sendJson } from "./http-utils.js";
import type { ScrcpyClientFactory } from "./realtime/ws-scrcpy.js";
import { checkRequestAuth } from "./routes/auth.js";
import { routeHttpRequest } from "./routes.js";

export * from "./context.js";
export * from "./device/device-module.js";
export * from "./execution/recovery-orchestrator.js";
export * from "./execution/run-manager.js";
export * from "./execution/runtime/device-runtime.js";
export * from "./execution/runtime/headless-runtime.js";
export * from "./execution/runtime/registry.js";
export * from "./execution/runtime/types.js";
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
  params?: MessageParams;
  requiredPilotVersion?: string;
  currentPilotVersion?: string;
}

/** 提取错误 details 中的标量字段作为前端本地化插值参数。 */
function pickScalarErrorParams(details?: Record<string, unknown>): MessageParams | undefined {
  if (!details) return undefined;
  const params: MessageParams = {};
  let count = 0;
  for (const [k, v] of Object.entries(details)) {
    if (typeof v === "string" || typeof v === "number") {
      params[k] = v;
      count += 1;
    }
  }
  return count > 0 ? params : undefined;
}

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
      ...(error.details?.requiredPilotVersion
        ? { requiredPilotVersion: error.details.requiredPilotVersion }
        : {}),
      ...(error.details?.currentPilotVersion
        ? { currentPilotVersion: error.details.currentPilotVersion }
        : {}),
    };
  }
  if (error instanceof MarketVerificationError) {
    return {
      statusCode: CONFLICT_INSTALL_CODES.has(error.code) ? 409 : 400,
      error: error.code,
      message,
      ...(error.details?.requiredPilotVersion
        ? { requiredPilotVersion: error.details.requiredPilotVersion }
        : {}),
      ...(error.details?.currentPilotVersion
        ? { currentPilotVersion: error.details.currentPilotVersion }
        : {}),
    };
  }
  if (error instanceof ZipSecurityError) {
    return { statusCode: 400, error: error.code, message };
  }
  if (error instanceof DeviceOfflineError || error instanceof DeviceConnectionError) {
    const params = pickScalarErrorParams(error.details);
    return { statusCode: 503, error: error.code, message, ...(params ? { params } : {}) };
  }
  if (error instanceof LeaseBusyError) {
    const params = pickScalarErrorParams(error.details);
    return { statusCode: 409, error: error.code, message, ...(params ? { params } : {}) };
  }
  if (error instanceof TaskTimeoutError) {
    const params = pickScalarErrorParams(error.details);
    return { statusCode: 504, error: error.code, message, ...(params ? { params } : {}) };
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

/**
 * adb 的 RSA 密钥位于 `$HOME/.android`。当 HOME 指向运行时目录内（Docker 镜像默认如此）时，
 * 预先创建该目录，确保密钥随持久卷保存，容器重建后设备授权仍然有效。
 */
function ensureAdbKeyHome(runtimeDir: string): void {
  const home = process.env.HOME?.trim();
  if (!home) {
    return;
  }
  const rel = path.relative(path.resolve(runtimeDir), path.resolve(home));
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return;
  }
  try {
    mkdirSync(home, { recursive: true });
  } catch (error) {
    console.warn(`[adb] Failed to create HOME directory ${home}: ${(error as Error).message}`);
  }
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
  const port = options.port ?? Number(process.env.PILOT_PORT ?? DEFAULT_SERVER_PORT);
  const mode = options.mode ?? resolveRuntimeMode(process.env.PILOT_MODE);

  ensureAdbKeyHome(runtimeDir);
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
    platformAdapter: options.platformAdapter,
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
        res.end();
        return;
      }
      const mapped = toHttpError(error);
      if (mapped.statusCode === 413) {
        res.setHeader("Connection", "close");
      }
      sendJson(res, mapped.statusCode, {
        error: mapped.error,
        message: mapped.message,
        ...(mapped.requiredPilotVersion
          ? { requiredPilotVersion: mapped.requiredPilotVersion }
          : {}),
        ...(mapped.currentPilotVersion ? { currentPilotVersion: mapped.currentPilotVersion } : {}),
      });
    });
  });
  // 显式加固超时：防止慢速请求头攻击，同时避免默认 300s requestTimeout 误杀 SSE 长连接
  server.headersTimeout = 30_000;
  server.keepAliveTimeout = 65_000;
  server.requestTimeout = 0;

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
      if (!context.deviceModule) {
        if (socket.writable) {
          socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        }
        socket.destroy();
        return;
      }
      if (!context.deviceModule.handleUpgrade(req, socket, head)) {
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
  context.deviceModule?.setServerListenPort(boundPort);

  if (options.enableBackgroundSchedulers !== false) {
    context.schedulerDaemon.start();
    context.cookieSyncPullScheduler.start();
    context.deviceModule?.start();
  }

  return {
    context,
    server,
    address: { host, port: boundPort },
    async close() {
      context.schedulerDaemon.stop();
      context.cookieSyncPullScheduler.stop();
      await context.runManager.stopAll();
      context.approvalManager.dispose();
      await context.deviceModule?.close();
      context.sseHub.closeAll();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeIdleConnections?.();
        server.closeAllConnections?.();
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
