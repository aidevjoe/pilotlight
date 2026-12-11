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
import { type OcrAdapter, createAdapter } from "./adapters/index.js";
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

  constructor(message: string, errno?: string, cause?: unknown) {
    super(errno === "ETIMEDOUT" ? "TIMEOUT" : "NETWORK", message, { cause, retryable: true });
    this.errno = errno;
  }
}

export interface TcpOcrOptions {
  host: string;
  port?: number;
  timeoutMs?: number;
  retries?: number;
  budgetMs?: number;
  maxResponseBytes?: number;
  onRestart?: () => Promise<boolean>;
}

/**
 * 端侧 OCR Service 裸 TCP 客户端（按设备实例隔离，彻底无全局单例）：
 * 协议：[4B UInt32BE 长度][JPEG 字节] → [4B UInt32BE 长度][JSON 字节]
 */
export class TcpOcrClient implements OcrBackend {
  readonly name = "tcp";
  readonly host: string;
  readonly port: number;
  readonly timeoutMs: number;
  readonly retries: number;
  readonly budgetMs: number;
  readonly maxResponseBytes: number;
  private readonly onRestart?: () => Promise<boolean>;
  private readonly adapter: OcrAdapter = createAdapter("native");
  private readonly mutex = new AsyncMutex();
  private sock?: net.Socket;

  constructor(options: TcpOcrOptions) {
    if (!options.host.trim()) {
      throw new OcrError("UNSUPPORTED", "On-device OCR host address cannot be empty");
    }
    this.host = options.host.trim();
    this.port = options.port ?? 18081;
    this.timeoutMs = options.timeoutMs ?? 5_000;
    this.retries = Math.max(0, options.retries ?? 2);
    this.budgetMs = Math.max(0, options.budgetMs ?? 8_000);
    this.maxResponseBytes = options.maxResponseBytes ?? 16 * 1024 * 1024;
    this.onRestart = options.onRestart;
  }

  close(): void {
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
    return await this.mutex.runExclusive(async () => {
      const started = Date.now();
      let attempt = 0;
      let restarted = false;

      while (true) {
        if (options.signal?.aborted) {
          throw new OcrError("CANCELLED", "On-device OCR request cancelled");
        }
        attempt += 1;
        try {
          const payload = await this.roundtrip(jpegBytes);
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
              this.close();
              continue;
            }
          }
          const spent = Date.now() - started;
          if (attempt > this.retries || spent + this.timeoutMs > this.budgetMs) {
            throw new OcrError(
              ocrError.code,
              `On-device OCR request failed: ${ocrError.message} (retried ${attempt - 1} times, ${spent}ms elapsed, ${this.host}:${this.port} still unavailable)`,
              { cause: error, detail: ocrError.detail },
            );
          }
          await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
        }
      }
    });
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
          new TransientOcrError(`Connection to ${this.host}:${this.port} timed out`, "ETIMEDOUT"),
        );
      }, this.timeoutMs);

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

  private async roundtrip(jpegBytes: Uint8Array): Promise<unknown> {
    if (!this.sock || this.sock.destroyed) {
      this.sock = await this.connect();
    }
    try {
      return await this.roundtripOnce(this.sock, jpegBytes);
    } catch (error) {
      if (!(error instanceof TransientOcrError)) {
        throw error;
      }
      // 服务端空闲 60s 会主动断开连接；静默重建一次长连接再试
      this.close();
      this.sock = await this.connect();
      return await this.roundtripOnce(this.sock, jpegBytes);
    }
  }

  private async roundtripOnce(socket: net.Socket, jpegBytes: Uint8Array): Promise<unknown> {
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
            `On-device OCR response timed out (>${this.timeoutMs}ms)`,
            "ETIMEDOUT",
          ),
        );
      }, this.timeoutMs);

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
