import net from "node:net";
import type {
  OcrBackend,
  OcrCoordSpace,
  OcrMode,
  OcrPlatform,
  OcrProvider,
  OcrRecognition,
  OcrRecognizeOptions,
  OcrTextLine,
  TextNode,
} from "@pilot/contracts";
import { AsyncMutex } from "@pilot/u2-client";
import { createAdapter, type OcrAdapter } from "./adapters/index.js";
import { OcrError, ocrErrorFromStatus, toOcrError } from "./errors.js";
import { detectImageContentType, readImageSize } from "./image-size.js";

function recognition(
  normalized: {
    nodes: TextNode[];
    unpositioned: OcrTextLine[];
    warnings: OcrRecognition["warnings"];
  },
  engine: OcrRecognition["engine"],
): OcrRecognition {
  return {
    nodes: normalized.nodes,
    unpositioned: normalized.unpositioned,
    warnings: normalized.warnings,
    engine,
  };
}

class TransientOcrError extends OcrError {
  readonly errno?: string;
  /** 连接已建立但在推理超时内未收到响应（不可原样重发：手机可能仍在处理上一张图）。 */
  readonly inferenceTimedOut: boolean;

  constructor(message: string, errno?: string, cause?: unknown, inferenceTimedOut = false) {
    super(errno === "ETIMEDOUT" ? "TIMEOUT" : "NETWORK", message, { cause, retryable: true });
    this.errno = errno;
    this.inferenceTimedOut = inferenceTimedOut;
  }
}

export interface TcpOcrOptions {
  host: string;
  port?: number;
  /** TCP 连接超时，默认 2s：连不上即真故障，快速失败并触发 onRestart。 */
  connectTimeoutMs?: number;
  /** 冷启动（近期无成功识别）推理超时，默认 10s。 */
  coldTimeoutMs?: number;
  /** 热状态（`warmTtlMs` 内成功过）推理超时，默认 4s。 */
  hotTimeoutMs?: number;
  /** 距离上次成功识别多久内视为热状态，默认 30s。 */
  warmTtlMs?: number;
  /** 任务期间保温：空闲时发送极小图心跳，默认开启。 */
  keepWarm?: boolean;
  /** 空闲多久发一次心跳，默认 20s。 */
  keepWarmIdleMs?: number;
  /** 最近一次真实请求后持续保温的时长，默认 5min；之后停止心跳以省电。 */
  keepWarmActiveMs?: number;
  retries?: number;
  budgetMs?: number;
  maxResponseBytes?: number;
  onRestart?: () => Promise<boolean>;
}

/** 64x64 纯白 JPEG，仅用于保温心跳。 */
const WARMUP_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCABAAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD0CiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigD//2Q==",
  "base64",
);

/**
 * 端侧 OCR Service 裸 TCP 客户端（按设备实例隔离，彻底无全局单例）：
 * 协议：[4B UInt32BE 长度][JPEG 字节] → [4B UInt32BE 长度][JSON 字节]
 */
export class TcpOcrClient implements OcrBackend {
  readonly name = "tcp";
  readonly host: string;
  readonly port: number;
  readonly connectTimeoutMs: number;
  readonly coldTimeoutMs: number;
  readonly hotTimeoutMs: number;
  readonly warmTtlMs: number;
  readonly keepWarm: boolean;
  readonly keepWarmIdleMs: number;
  readonly keepWarmActiveMs: number;
  readonly retries: number;
  readonly budgetMs: number;
  readonly maxResponseBytes: number;
  private readonly onRestart?: () => Promise<boolean>;
  private readonly adapter: OcrAdapter = createAdapter("native");
  private readonly mutex = new AsyncMutex();
  private sock?: net.Socket;
  private lastOkAt = 0;
  private lastIoAt = 0;
  private lastRealAt = 0;
  private busy = false;
  private closed = false;
  private warmTimer?: NodeJS.Timeout;

  constructor(options: TcpOcrOptions) {
    if (!options.host.trim()) {
      throw new OcrError("UNSUPPORTED", "On-device OCR host address cannot be empty");
    }
    this.host = options.host.trim();
    this.port = options.port ?? 18081;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 2_000;
    this.coldTimeoutMs = options.coldTimeoutMs ?? 10_000;
    this.hotTimeoutMs = options.hotTimeoutMs ?? 4_000;
    this.warmTtlMs = options.warmTtlMs ?? 30_000;
    this.keepWarm = options.keepWarm ?? true;
    this.keepWarmIdleMs = Math.max(1_000, options.keepWarmIdleMs ?? 20_000);
    this.keepWarmActiveMs = options.keepWarmActiveMs ?? 300_000;
    this.retries = Math.max(0, options.retries ?? 2);
    this.budgetMs = Math.max(0, options.budgetMs ?? 15_000);
    this.maxResponseBytes = options.maxResponseBytes ?? 16 * 1024 * 1024;
    this.onRestart = options.onRestart;
  }

  /** 释放连接并停止保温心跳。 */
  close(): void {
    this.closed = true;
    this.stopWarmTimer();
    this.resetSocket();
  }

  private stopWarmTimer(): void {
    if (this.warmTimer) {
      clearInterval(this.warmTimer);
      this.warmTimer = undefined;
    }
  }

  private resetSocket(): void {
    const sock = this.sock;
    this.sock = undefined;
    if (sock && !sock.destroyed) {
      sock.destroy();
    }
  }

  async recognize(
    jpegBytes: Uint8Array,
    options: OcrRecognizeOptions = {},
  ): Promise<OcrRecognition> {
    if (this.closed) {
      throw new OcrError("CANCELLED", "On-device OCR client is closed");
    }
    this.lastRealAt = Date.now();
    this.ensureWarmTimer();
    return await this.mutex.runExclusive(async () => {
      this.busy = true;
      try {
        return await this.recognizeLocked(jpegBytes, options);
      } finally {
        this.busy = false;
        this.lastIoAt = Date.now();
      }
    });
  }

  private currentInferenceTimeoutMs(): number {
    return Date.now() - this.lastOkAt <= this.warmTtlMs ? this.hotTimeoutMs : this.coldTimeoutMs;
  }

  /** 仅在任务活跃期间保温：空闲超过阈值就发极小图心跳，防止手机降频 / 模型被换出。 */
  private ensureWarmTimer(): void {
    if (this.closed || !this.keepWarm || this.warmTimer) {
      return;
    }
    const tick = Math.max(500, Math.floor(this.keepWarmIdleMs / 2));
    this.warmTimer = setInterval(() => {
      if (this.closed) {
        this.stopWarmTimer();
        return;
      }
      const now = Date.now();
      if (now - this.lastRealAt > this.keepWarmActiveMs) {
        this.stopWarmTimer();
        return;
      }
      if (this.busy || now - this.lastIoAt < this.keepWarmIdleMs) {
        return;
      }
      void this.mutex
        .runExclusive(async () => {
          if (this.closed) {
            return;
          }
          this.busy = true;
          try {
            await this.roundtrip(WARMUP_JPEG, this.currentInferenceTimeoutMs());
            this.lastOkAt = Date.now();
          } catch {
            // 心跳失败不影响真实请求（真实请求自带连接重建与重启逻辑）
          } finally {
            this.busy = false;
            this.lastIoAt = Date.now();
          }
        })
        .catch(() => {});
    }, tick);
    this.warmTimer.unref();
  }

  private async recognizeLocked(
    jpegBytes: Uint8Array,
    options: OcrRecognizeOptions,
  ): Promise<OcrRecognition> {
    {
      const started = Date.now();
      let attempt = 0;
      let restarted = false;

      while (true) {
        if (options.signal?.aborted) {
          throw new OcrError("CANCELLED", "On-device OCR request cancelled");
        }
        attempt += 1;
        try {
          const payload = await this.roundtrip(jpegBytes, this.currentInferenceTimeoutMs());
          this.lastOkAt = Date.now();
          const imageSize = this.resolveImageSize(jpegBytes, options);
          const normalized = this.adapter.parse(payload, {
            imageSize,
            coordSpace: "pixel",
          });
          return recognition(normalized, {
            provider: "native",
            mode: "device",
            platform: "android",
            name: this.name,
          });
        } catch (error) {
          const ocrError = toOcrError(error, "On-device OCR");
          if (!ocrError.retryable) {
            throw ocrError;
          }
          const errno = error instanceof TransientOcrError ? error.errno : undefined;
          if (!restarted && errno === "ECONNREFUSED" && this.onRestart) {
            restarted = true;
            const recovered = await this.onRestart().catch(() => false);
            if (recovered) {
              this.resetSocket();
              continue;
            }
          }
          const spent = Date.now() - started;
          // 推理超时不原样重发：手机可能仍在处理上一张图，重发只会让负载翻倍。
          if (error instanceof TransientOcrError && error.inferenceTimedOut) {
            throw new OcrError(
              ocrError.code,
              `On-device OCR request failed: ${ocrError.message} (${spent}ms elapsed, ${this.host}:${this.port} connected but did not respond; not retried)`,
              { cause: error, detail: ocrError.detail },
            );
          }
          if (attempt > this.retries || spent + this.connectTimeoutMs > this.budgetMs) {
            throw new OcrError(
              ocrError.code,
              `On-device OCR request failed: ${ocrError.message} (retried ${attempt - 1} times, ${spent}ms elapsed, ${this.host}:${this.port} unreachable)`,
              { cause: error, detail: ocrError.detail },
            );
          }
          await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
        }
      }
    }
  }

  private resolveImageSize(
    bytes: Uint8Array,
    options: OcrRecognizeOptions,
  ): { width: number; height: number } | undefined {
    if (options.width && options.height) {
      return { width: options.width, height: options.height };
    }
    return readImageSize(bytes);
  }

  private async connect(): Promise<net.Socket> {
    return await new Promise<net.Socket>((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      let settled = false;

      const onConnectError = (err: NodeJS.ErrnoException) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        if (!socket.destroyed) {
          socket.destroy();
        }
        reject(new TransientOcrError(err.message, err.code, err));
      };

      const timer = setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        socket.destroy();
        reject(
          new TransientOcrError(
            `Connection to ${this.host}:${this.port} timed out (>${this.connectTimeoutMs}ms)`,
            "ETIMEDOUT",
          ),
        );
      }, this.connectTimeoutMs);

      socket.on("error", onConnectError);
      socket.once("connect", () => {
        if (settled) {
          socket.destroy();
          return;
        }
        settled = true;
        clearTimeout(timer);
        // Attach persistent idle-socket error/close guards BEFORE removing the connect-phase
        // error handler so an asynchronous TCP RST (ECONNRESET) while idle never bubbles up as
        // an uncaughtException and crashes the control plane.
        socket.on("error", () => {
          if (this.sock === socket) {
            this.sock = undefined;
          }
          if (!socket.destroyed) {
            socket.destroy();
          }
        });
        socket.once("close", () => {
          if (this.sock === socket) {
            this.sock = undefined;
          }
        });
        socket.off("error", onConnectError);
        resolve(socket);
      });
    });
  }

  private async roundtrip(jpegBytes: Uint8Array, timeoutMs: number): Promise<unknown> {
    if (this.closed) {
      throw new OcrError("CANCELLED", "On-device OCR client is closed");
    }
    if (!this.sock || this.sock.destroyed) {
      const nextSock = await this.connect();
      if (this.closed) {
        nextSock.destroy();
        throw new OcrError("CANCELLED", "On-device OCR client is closed");
      }
      this.sock = nextSock;
    }
    try {
      return await this.roundtripOnce(this.sock, jpegBytes, timeoutMs);
    } catch (error) {
      if (!(error instanceof TransientOcrError)) {
        throw error;
      }
      // 丢弃该连接，避免迟到的响应污染下一次请求
      this.resetSocket();
      if (this.closed) {
        throw new OcrError("CANCELLED", "On-device OCR client is closed");
      }
      if (error.inferenceTimedOut) {
        throw error;
      }
      // 服务端空闲 60s 会主动断开连接；仅对连接断开类错误静默重建一次长连接再试
      const retrySock = await this.connect();
      if (this.closed) {
        retrySock.destroy();
        throw new OcrError("CANCELLED", "On-device OCR client is closed");
      }
      this.sock = retrySock;
      return await this.roundtripOnce(this.sock, jpegBytes, timeoutMs);
    }
  }

  private async roundtripOnce(
    socket: net.Socket,
    jpegBytes: Uint8Array,
    timeoutMs: number,
  ): Promise<unknown> {
    const header = Buffer.allocUnsafe(4);
    header.writeUInt32BE(jpegBytes.byteLength, 0);
    const frame = Buffer.concat([header, jpegBytes]);

    return await new Promise<unknown>((resolve, reject) => {
      let buffer = Buffer.alloc(0);
      let expectedLength: number | undefined;
      let settled = false;

      const cleanup = () => {
        clearTimeout(timer);
        socket.off("data", onData);
        socket.off("error", onError);
        socket.off("close", onClose);
      };

      const fail = (err: Error) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        reject(err);
      };

      const timer = setTimeout(() => {
        fail(
          new TransientOcrError(
            `On-device OCR response timed out (>${timeoutMs}ms, ${timeoutMs === this.hotTimeoutMs ? "hot" : "cold"})`,
            "ETIMEDOUT",
            undefined,
            true,
          ),
        );
      }, timeoutMs);

      const onError = (err: NodeJS.ErrnoException) => {
        fail(new TransientOcrError(err.message, err.code, err));
      };

      const onClose = () => {
        fail(new TransientOcrError("On-device OCR connection closed by peer", "ECONNRESET"));
      };

      const onData = (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        if (expectedLength === undefined && buffer.byteLength >= 4) {
          expectedLength = buffer.readUInt32BE(0);
          if (expectedLength <= 0 || expectedLength > this.maxResponseBytes) {
            fail(
              new OcrError(
                "INVALID_RESPONSE",
                `Invalid on-device OCR response length: ${expectedLength}`,
              ),
            );
            return;
          }
        }
        if (expectedLength !== undefined && buffer.byteLength >= 4 + expectedLength) {
          const jsonBytes = buffer.subarray(4, 4 + expectedLength);
          settled = true;
          cleanup();
          try {
            resolve(JSON.parse(jsonBytes.toString("utf8")));
          } catch (error) {
            reject(
              new OcrError(
                "INVALID_RESPONSE",
                `Failed to parse on-device OCR JSON: ${error instanceof Error ? error.message : String(error)}`,
                { cause: error },
              ),
            );
          }
        }
      };

      socket.on("data", onData);
      socket.once("error", onError);
      socket.once("close", onClose);
      socket.write(frame, (err) => {
        if (err) {
          const errno = err as NodeJS.ErrnoException;
          fail(new TransientOcrError(errno.message, errno.code, errno));
        }
      });
    });
  }
}

export interface HttpOcrOptions {
  url: string;
  provider?: OcrProvider;
  headers?: Record<string, string>;
  timeoutMs?: number;
  retries?: number;
  budgetMs?: number;
  maxResponseBytes?: number;
  coordSpace?: OcrCoordSpace;
  platform?: OcrPlatform;
  mode?: OcrMode;
  /** 逐行文本后处理（端侧 OCR 纠偏等），默认为空。 */
  textTransform?: (text: string) => string;
}

async function readBodyWithCap(res: Response, maxBytes: number): Promise<Uint8Array> {
  const body = res.body;
  if (!body) {
    return new Uint8Array();
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    if (!value) {
      continue;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new OcrError("INVALID_RESPONSE", `OCR response exceeded ${maxBytes}-byte limit`);
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/** 任意 HTTP OCR 服务客户端：负责传输、重试与适配器编排。 */
export class HttpOcrClient implements OcrBackend {
  readonly name: string;
  readonly url: string;
  readonly timeoutMs: number;
  readonly retries: number;
  readonly budgetMs: number;
  readonly maxResponseBytes: number;
  /** nodes 协议（Apple Vision 等）置信度普遍偏低，放宽下限避免误过滤。 */
  readonly minScore: number | undefined;
  private readonly adapter: OcrAdapter;
  private readonly headers: Record<string, string>;
  private readonly coordSpace: OcrCoordSpace;
  private readonly platform: OcrPlatform;
  private readonly mode: OcrMode;
  private readonly textTransform?: (text: string) => string;

  constructor(options: HttpOcrOptions) {
    const url = options.url.trim();
    if (!url) {
      throw new OcrError(
        "UNSUPPORTED",
        "OCR service URL is not configured; enter an HTTP OCR endpoint in settings or switch to on-device OCR",
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new OcrError("UNSUPPORTED", `Invalid OCR service URL: ${url}`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new OcrError("UNSUPPORTED", `OCR service URL must use http or https: ${url}`);
    }
    this.url = url;
    this.adapter = createAdapter(options.provider ?? "custom");
    this.name = `http:${this.adapter.provider}`;
    this.minScore = this.adapter.provider === "native" ? 0.25 : undefined;
    this.headers = { ...(options.headers ?? {}) };
    this.timeoutMs = options.timeoutMs ?? 8_000;
    this.retries = Math.max(0, options.retries ?? 1);
    this.budgetMs = Math.max(0, options.budgetMs ?? 12_000);
    this.maxResponseBytes = options.maxResponseBytes ?? 16 * 1024 * 1024;
    this.coordSpace = options.coordSpace ?? "auto";
    this.platform = options.platform ?? "android";
    this.mode = options.mode ?? "api";
    this.textTransform = options.textTransform;
  }

  async recognize(
    jpegBytes: Uint8Array,
    options: OcrRecognizeOptions = {},
  ): Promise<OcrRecognition> {
    const started = Date.now();
    let attempt = 0;
    const imageSize =
      options.width && options.height
        ? { width: options.width, height: options.height }
        : readImageSize(jpegBytes);

    while (true) {
      attempt += 1;
      try {
        const payload = await this.request(jpegBytes, options.signal);
        const normalized =
          typeof payload === "string"
            ? this.adapter.parseText(payload, {
                imageSize,
                coordSpace: this.coordSpace,
                textTransform: this.textTransform,
              })
            : this.adapter.parse(payload, {
                imageSize,
                coordSpace: this.coordSpace,
                textTransform: this.textTransform,
              });
        return recognition(normalized, {
          provider: this.adapter.provider,
          mode: this.mode,
          platform: this.platform,
          name: this.name,
        });
      } catch (error) {
        const ocrError = toOcrError(error, "Remote OCR");
        const spent = Date.now() - started;
        if (
          !ocrError.retryable ||
          attempt > this.retries ||
          spent + this.timeoutMs > this.budgetMs
        ) {
          throw ocrError;
        }
        await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
      }
    }
  }

  private async request(jpegBytes: Uint8Array, signal?: AbortSignal): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const res = await fetch(this.url, {
        method: "POST",
        headers: { "Content-Type": detectImageContentType(jpegBytes), ...this.headers },
        body: Buffer.from(jpegBytes),
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = await readBodyWithCap(res, 4 * 1024).catch(() => new Uint8Array());
        throw ocrErrorFromStatus(res.status, Buffer.from(body).toString("utf8"));
      }
      const body = await readBodyWithCap(res, this.maxResponseBytes);
      const text = Buffer.from(body).toString("utf8").trim();
      if (!text) {
        throw new OcrError("INVALID_RESPONSE", "OCR service returned an empty response body");
      }
      try {
        return JSON.parse(text);
      } catch {
        // 多数开源服务异常时会直接返回纯文本，这里降级为「仅文本」而不是报错
        return text;
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }
}

export class NoopOcrBackend implements OcrBackend {
  readonly name = "noop";

  async recognize(): Promise<OcrRecognition> {
    return {
      nodes: [],
      unpositioned: [],
      warnings: [],
      engine: { provider: "native", mode: "device", platform: "android", name: this.name },
    };
  }
}
