import http from "node:http";
import {
  ANDROID_DEVICE_KEYS,
  type DeviceKey,
  DeviceOfflineError,
  type DisplaySize,
  type DumpHierarchyOptions,
  RpcError,
  type TextInputHandler,
} from "@pilot/contracts";
import { AsyncMutex } from "./mutex.js";
import { buildSelectorPayload } from "./selector.js";
import { U2ServerManager } from "./server-manager.js";
import type {
  U2ClientContract,
  U2DeviceInfo,
  U2JsonRpcRequest,
  U2JsonRpcResponse,
  U2ObjectInfo,
  U2Selector,
  U2ServerConfig,
} from "./types.js";
import { type XPathMatch, queryXPath } from "./xpath.js";

const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const CONNECTION_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "ECONNABORTED",
  "UND_ERR_SOCKET",
]);

function isConnectionError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const code = (error as NodeJS.ErrnoException).code;
  if (code && CONNECTION_ERROR_CODES.has(code)) {
    return true;
  }
  if (error instanceof DeviceOfflineError) {
    return true;
  }
  return /ECONNRESET|ECONNREFUSED|socket hang up|EPIPE|timeout/i.test(error.message);
}

function isUiAutomationDeadError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return (
    error.message.includes("UiAutomation not connected") ||
    error.message.includes("DeadObjectException") ||
    error.message.includes("DeadSystemRuntimeException")
  );
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function parseCurrentAppOutput(output: string): string {
  const userMatch = /\bu\d+\s+([A-Za-z0-9_.]+)\//.exec(output);
  if (userMatch?.[1]) {
    return userMatch[1];
  }
  const fallback = /\b([A-Za-z][A-Za-z0-9_]*\.[A-Za-z0-9_.]+)\//.exec(output);
  return fallback?.[1] ?? "";
}

export class U2Client implements U2ClientContract {
  readonly name = "android-u2-jsonrpc";
  readonly platform = "android" as const;
  readonly deviceId: string;
  readonly transportAddr: string;
  readonly config: U2ServerConfig;

  private readonly mutex = new AsyncMutex();
  private readonly serverManager?: U2ServerManager;
  private endpointUrl?: string;
  private cachedDisplaySize?: DisplaySize;
  private reqCounter = 0;
  private textInputHandler?: TextInputHandler;

  constructor(config: U2ServerConfig) {
    this.config = config;
    this.deviceId = config.deviceId;
    this.transportAddr = config.transportAddr;
    this.endpointUrl = config.endpointUrl;
    if (config.bridge) {
      this.serverManager = new U2ServerManager(config, config.bridge);
    }
  }

  async ensureServerRunning(): Promise<void> {
    if (this.serverManager) {
      this.endpointUrl = await this.serverManager.ensureRunning();
      return;
    }
    if (!this.endpointUrl) {
      throw new DeviceOfflineError(
        this.deviceId,
        "U2Client requires either endpointUrl or bridge to connect to the device service",
      );
    }
  }

  async stopServer(): Promise<void> {
    if (this.serverManager) {
      await this.serverManager.stop();
    }
  }

  async callRpc<T = unknown>(
    method: string,
    params: unknown = [],
    timeoutMs = this.config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
  ): Promise<T> {
    return await this.mutex.runExclusive(async () => {
      return await this.callRpcLocked<T>(method, params, timeoutMs);
    });
  }

  private async callRpcLocked<T>(method: string, params: unknown, timeoutMs: number): Promise<T> {
    if (!this.endpointUrl) {
      await this.ensureServerRunning();
    }
    try {
      return await this.sendJsonRpc<T>(method, params, timeoutMs);
    } catch (error) {
      // 两类错误都走 server-manager 重连：
      // ① UiAutomation 进程死了（服务端返回明确错误）；
      // ② 本地转发端口失效（ECONNREFUSED，连接根本没建立，RPC 不可能已被服务端执行，
      //    所以重连后重发任何方法都安全）。ECONNRESET/timeout 不在此列——请求可能已到达
      //    服务端，盲目重发会重复点击/滑动，保持原样抛出。
      const refused =
        error instanceof Error && (error as NodeJS.ErrnoException).code === "ECONNREFUSED";
      if (this.serverManager && (isUiAutomationDeadError(error) || refused)) {
        this.endpointUrl = await this.serverManager.restart();
        return await this.sendJsonRpc<T>(method, params, timeoutMs);
      }
      throw error;
    }
  }

  private async sendJsonRpc<T>(method: string, params: unknown, timeoutMs: number): Promise<T> {
    if (!this.endpointUrl) {
      throw new DeviceOfflineError(this.deviceId, "u2 service endpoint is not ready");
    }
    const target = new URL("/jsonrpc/0", this.endpointUrl);
    const id = `req-${++this.reqCounter}`;
    const payloadObj: U2JsonRpcRequest = {
      jsonrpc: "2.0",
      id,
      method,
      params,
    };
    const body = JSON.stringify(payloadObj);

    const rawResponse = await new Promise<string>((resolve, reject) => {
      const req = http.request(
        {
          hostname: target.hostname,
          port: Number(target.port || 80),
          path: target.pathname,
          method: "POST",
          headers: {
            "User-Agent": "uiautomator2",
            // NanoHttpd 启用 gzip 存在资源泄漏，显式清空 Accept-Encoding
            "Accept-Encoding": "",
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
          },
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            if ((res.statusCode ?? 0) !== 200) {
              reject(
                new RpcError(
                  `HTTP request failed: ${res.statusCode} ${res.statusMessage ?? ""}`,
                  res.statusCode,
                  {
                    method,
                    body: text.slice(0, 400),
                  },
                ),
              );
              return;
            }
            resolve(text);
          });
        },
      );

      req.on("timeout", () => {
        const err = new Error(
          `u2 JSON-RPC ${method} timed out (>${timeoutMs}ms)`,
        ) as NodeJS.ErrnoException;
        err.code = "ETIMEDOUT";
        req.destroy(err);
      });
      req.on("error", reject);
      req.write(body);
      req.end();
    });

    let parsed: U2JsonRpcResponse<T>;
    try {
      parsed = JSON.parse(rawResponse) as U2JsonRpcResponse<T>;
    } catch (error) {
      throw new RpcError(
        `Failed to parse JSON-RPC response: ${rawResponse.slice(0, 200)}`,
        undefined,
        { method },
        error,
      );
    }

    if (parsed.error) {
      throw new RpcError(`JSON-RPC ${method} error: ${parsed.error.message}`, parsed.error.code, {
        method,
        data: parsed.error.data,
      });
    }
    if (!("result" in parsed)) {
      throw new RpcError(`JSON-RPC ${method} response missing result field`, undefined, { method });
    }
    return parsed.result as T;
  }

  private async retryRead<T>(fn: () => Promise<T>, attempts = 4): Promise<T> {
    let lastErr: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        return await fn();
      } catch (error) {
        lastErr = error;
        if (i < attempts - 1) {
          await new Promise((resolve) => setTimeout(resolve, 600 * (i + 1)));
        }
      }
    }
    throw lastErr;
  }

  private async retryWrite<T>(fn: () => Promise<T>, attempts = 2): Promise<T> {
    let lastErr: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        return await fn();
      } catch (error) {
        lastErr = error;
        // 非幂等写操作仅在连接级异常时重试，防止已下发成功导致双击误触
        if (!isConnectionError(error) || i >= attempts - 1) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 600 * (i + 1)));
      }
    }
    throw lastErr;
  }

  async getDeviceInfo(): Promise<U2DeviceInfo> {
    return await this.retryRead(() => this.callRpc<U2DeviceInfo>("deviceInfo", []));
  }

  async getDisplaySize(): Promise<DisplaySize> {
    if (this.cachedDisplaySize) {
      return this.cachedDisplaySize;
    }
    const info = await this.getDeviceInfo();
    this.cachedDisplaySize = {
      width: info.displayWidth,
      height: info.displayHeight,
    };
    return this.cachedDisplaySize;
  }

  async refreshDisplaySize(): Promise<DisplaySize> {
    this.cachedDisplaySize = undefined;
    return await this.getDisplaySize();
  }

  async screenshot(): Promise<Uint8Array> {
    return await this.retryRead(async () => {
      const base64Data = await this.callRpc<string | null>("takeScreenshot", [1, 80]);
      if (!base64Data) {
        throw new RpcError("takeScreenshot returned empty data", undefined, {
          deviceId: this.deviceId,
        });
      }
      return new Uint8Array(Buffer.from(base64Data, "base64"));
    });
  }

  async dumpHierarchy(options: DumpHierarchyOptions = {}): Promise<string> {
    const compressed = options.compressed ?? false;
    const maxDepth = options.maxDepth ?? 50;
    const rootInActive = options.rootInActive ?? true;

    return await this.retryRead(async () => {
      let xml: string;
      try {
        xml = await this.callRpc<string>("dumpWindowHierarchy", [
          compressed,
          maxDepth,
          rootInActive,
        ]);
      } catch (error) {
        // 兼容老版本 u2.jar 不接收第 3 个参数 rootInActive 的情况
        if (error instanceof RpcError && /method|param|argument/i.test(error.message)) {
          xml = await this.callRpc<string>("dumpWindowHierarchy", [compressed, maxDepth]);
        } else {
          throw error;
        }
      }
      if (!xml || xml.includes('<hierarchy rotation="0" />')) {
        throw new RpcError("dumpWindowHierarchy returned empty hierarchy");
      }
      return xml;
    });
  }

  async currentApp(): Promise<string> {
    const bridge = this.config.bridge;
    if (bridge) {
      const queries = [
        "dumpsys window displays | grep -E 'mCurrentFocus|mFocusedApp|mFocusedWindow' || true",
        "dumpsys activity activities | grep -E 'topResumedActivity|mResumedActivity|ResumedActivity' || true",
      ];
      for (const cmd of queries) {
        const output = await this.retryRead(() => bridge.shell(cmd, 5_000)).catch(() => "");
        const pkg = parseCurrentAppOutput(output);
        if (pkg) {
          return pkg;
        }
      }
    }
    const info = await this.getDeviceInfo();
    return info.currentPackageName ?? "";
  }

  async click(x: number, y: number): Promise<void> {
    await this.retryWrite(async () => {
      await this.callRpc("click", [Math.round(x), Math.round(y)]);
    });
  }

  async swipe(x1: number, y1: number, x2: number, y2: number, durationSec = 0.5): Promise<void> {
    // 对齐 MacAndroidAdapter：约 60fps 换算步数，避免帧数过少被 H5 判成点击
    const steps = Math.max(8, Math.trunc(durationSec * 60));
    await this.retryWrite(async () => {
      await this.callRpc("swipe", [
        Math.round(x1),
        Math.round(y1),
        Math.round(x2),
        Math.round(y2),
        steps,
      ]);
    });
  }

  async swipePoints(
    points: ReadonlyArray<readonly [number, number]>,
    durationSec = 0.5,
  ): Promise<void> {
    if (points.length < 2) {
      return;
    }
    const flat: number[] = [];
    for (const [x, y] of points) {
      flat.push(Math.round(x), Math.round(y));
    }
    // u2 server 的 steps 作用于每一段（相邻两点之间），不是整条手势的总步数。
    // 总步数按 swipe 的步速（durationSec * 60）计算再均分到各段，使多段贝塞尔手势
    // 与直线手势的时长、速度一致；沿用总步数会让实际时长放大 segments 倍，
    // 表现为按下后长时间不松手，H5 页面会把慢拖判成拖拽而非甩动。
    const segments = points.length - 1;
    const steps = Math.max(2, Math.round((durationSec * 60) / segments));
    await this.retryWrite(async () => {
      await this.callRpc("swipePoints", [flat, steps]);
    });
  }

  async press(key: string | number, meta?: number): Promise<void> {
    await this.retryWrite(async () => {
      if (typeof key === "number") {
        await this.callRpc("pressKeyCode", meta !== undefined ? [key, meta] : [key]);
      } else {
        await this.callRpc("pressKey", [key]);
      }
    });
  }

  async back(): Promise<void> {
    await this.press("back");
  }

  async pressKey(key: DeviceKey): Promise<void> {
    await this.press(ANDROID_DEVICE_KEYS[key]);
  }

  async startApp(packageName: string): Promise<void> {
    await this.retryWrite(async () => {
      if (this.config.bridge) {
        await this.config.bridge.shell(
          `monkey -p ${shellQuote(packageName)} -c android.intent.category.LAUNCHER 1`,
          10_000,
        );
        return;
      }
      await this.callRpc("appStart", [packageName]);
    });
  }

  async startUrl(url: string, packageName?: string): Promise<void> {
    if (!this.config.bridge) {
      await this.retryWrite(async () => {
        await this.callRpc("openUrl", [url]);
      });
      return;
    }
    const bridge = this.config.bridge;
    let cmd = `am start -a android.intent.action.VIEW -d ${shellQuote(url)}`;
    if (packageName) {
      cmd += ` -p ${shellQuote(packageName)}`;
    }
    await this.retryWrite(async () => {
      await bridge.shell(cmd, 10_000);
    });
  }

  setTextInput(handler: TextInputHandler): void {
    this.textInputHandler = handler;
  }

  /**
   * 统一走平台注入的文本输入通道（当前为 scrcpy 剪贴板粘贴）。
   * 设备端 u2 server 的 sendKeys 在真机上不可用，不再保留探测分支。
   */
  async inputText(text: string): Promise<void> {
    if (!this.textInputHandler) {
      throw new Error(`Device ${this.deviceId} has no text input channel configured`);
    }
    await this.textInputHandler(text);
  }

  selector(sel: U2Selector) {
    const payload = buildSelectorPayload(sel);
    return {
      exists: async (): Promise<boolean> => await this.callRpc<boolean>("exist", [payload]),
      info: async (): Promise<U2ObjectInfo> =>
        await this.callRpc<U2ObjectInfo>("objInfo", [payload]),
      click: async (): Promise<boolean> => await this.callRpc<boolean>("click", [payload]),
      waitForExists: async (timeoutMs = 10_000): Promise<boolean> =>
        await this.callRpc<boolean>("waitForExists", [payload, timeoutMs]),
    };
  }

  xpath(expression: string) {
    return {
      all: async (): Promise<XPathMatch[]> => {
        const xml = await this.dumpHierarchy();
        return queryXPath(xml, expression);
      },
      first: async (): Promise<XPathMatch | undefined> => {
        const xml = await this.dumpHierarchy();
        return queryXPath(xml, expression)[0];
      },
      click: async (): Promise<boolean> => {
        const xml = await this.dumpHierarchy();
        const match = queryXPath(xml, expression)[0];
        if (!match) {
          return false;
        }
        await this.click(match.center[0], match.center[1]);
        return true;
      },
    };
  }

  async close(): Promise<void> {
    await this.stopServer();
  }
}
