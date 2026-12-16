import { MtkError } from "@pilot/contracts";

export const SWIPT_API_LEVEL = 4;
export const SWIPT_DEFAULT_TIMEOUT_MS = 30_000;
const MAX_SWIPT_STREAM_BUFFER_BYTES = 32 * 1024 * 1024;

export class SwiptError extends MtkError {
  constructor(message: string, code = "SWIPT_ERROR", cause?: unknown) {
    super(code, message, undefined, cause);
    this.name = "SwiptError";
  }
}

/** 去除 URL / 地址中的 `token@` 凭据段，防止鉴权密钥出现在日志、报错或前端展示中。 */
export function sanitizeSwiptAddress(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "";
  }
  const hasScheme = trimmed.includes("://");
  try {
    const parsed = new URL(hasScheme ? trimmed : `http://${trimmed}`);
    parsed.username = "";
    parsed.password = "";
    const normalized = parsed.toString().replace(/\/+$/, "");
    return hasScheme ? normalized : normalized.replace(/^http:\/\//i, "");
  } catch {
    if (trimmed.includes("@")) {
      const schemeMatch = /^(https?:\/\/)/i.exec(trimmed);
      const afterAt = trimmed.split("@").pop() ?? "";
      return `${schemeMatch?.[1] ?? ""}${afterAt}`;
    }
    return trimmed;
  }
}

export function encodeVarint(value: number): Uint8Array {
  let v = value >>> 0;
  const out: number[] = [];
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return Uint8Array.from(out);
}

export function readVarint(data: Uint8Array, pos: number): { value: number; nextPos: number } {
  let result = 0;
  let shift = 0;
  let cursor = pos;
  while (true) {
    if (cursor >= data.length) {
      throw new SwiptError("Incomplete protobuf frame: truncated varint");
    }
    const byte = data[cursor] ?? 0;
    cursor += 1;
    result += (byte & 0x7f) * 2 ** shift;
    if (byte < 0x80) {
      return { value: result, nextPos: cursor };
    }
    shift += 7;
    if (shift > 56) {
      throw new SwiptError("Incomplete protobuf frame: varint too long");
    }
  }
}

export interface ProtobufField {
  number: number;
  wire: number;
  raw: Uint8Array;
}

export function decodeProtobufFields(data: Uint8Array): ProtobufField[] {
  const out: ProtobufField[] = [];
  let pos = 0;
  while (pos < data.length) {
    const key = readVarint(data, pos);
    pos = key.nextPos;
    const number = key.value >>> 3;
    const wire = key.value & 7;
    if (wire === 0) {
      const val = readVarint(data, pos);
      pos = val.nextPos;
      out.push({ number, wire, raw: encodeVarint(val.value) });
    } else if (wire === 2) {
      const size = readVarint(data, pos);
      pos = size.nextPos;
      const end = pos + size.value;
      if (end > data.length) {
        throw new SwiptError("Incomplete protobuf frame: truncated length-delimited field");
      }
      out.push({ number, wire, raw: data.subarray(pos, end) });
      pos = end;
    } else if (wire === 5) {
      if (pos + 4 > data.length) {
        throw new SwiptError("Incomplete protobuf frame: truncated fixed32 field");
      }
      out.push({ number, wire, raw: data.subarray(pos, pos + 4) });
      pos += 4;
    } else if (wire === 1) {
      if (pos + 8 > data.length) {
        throw new SwiptError("Incomplete protobuf frame: truncated fixed64 field");
      }
      out.push({ number, wire, raw: data.subarray(pos, pos + 8) });
      pos += 8;
    } else {
      throw new SwiptError(`Unsupported protobuf wire type ${wire}`);
    }
  }
  return out;
}

function readStringField(data: Uint8Array, number: number): string | undefined {
  for (const field of decodeProtobufFields(data)) {
    if (field.number === number && field.wire === 2) {
      return Buffer.from(field.raw).toString("utf8");
    }
  }
  return undefined;
}

export function encodeStringField(number: number, value: string): Uint8Array {
  const raw = Buffer.from(value, "utf8");
  const tag = encodeVarint((number << 3) | 2);
  const len = encodeVarint(raw.byteLength);
  return Buffer.concat([tag, len, raw]);
}

export function encodeExecuteRequest(
  code: string,
  args: readonly string[] = [],
  program = false,
): Uint8Array {
  const chunks: Uint8Array[] = [encodeStringField(1, code)];
  for (const arg of args) {
    chunks.push(encodeStringField(3, arg));
  }
  if (program) {
    chunks.push(encodeVarint((4 << 3) | 0), encodeVarint(1));
  }
  return Buffer.concat(chunks);
}

export function frameGrpcWeb(body: Uint8Array): Uint8Array {
  const header = Buffer.allocUnsafe(5);
  header[0] = 0x00;
  header.writeUInt32BE(body.byteLength, 1);
  return Buffer.concat([header, body]);
}

export type SwiptReplPart =
  | { kind: "console"; text: string; level: number }
  | { kind: "value"; json?: string; text?: string }
  | { kind: "image"; image: Uint8Array }
  | { kind: "error"; name: string; message: string };

export function parseExecuteResponse(body: Uint8Array): SwiptReplPart | undefined {
  const parts = decodeProtobufFields(body);
  const first = parts[0];
  if (first?.wire !== 2) {
    return undefined;
  }
  if (first.number === 1) {
    return { kind: "console", text: readStringField(first.raw, 2) ?? "", level: 0 };
  }
  if (first.number === 2) {
    return {
      kind: "value",
      json: readStringField(first.raw, 1),
      text: readStringField(first.raw, 2),
    };
  }
  if (first.number === 3) {
    return { kind: "image", image: first.raw };
  }
  if (first.number === 4) {
    return {
      kind: "error",
      name: readStringField(first.raw, 1) ?? "Error",
      message: readStringField(first.raw, 2) ?? "Script execution failed",
    };
  }
  return undefined;
}

export function parseGrpcTrailers(body: Uint8Array): number {
  let status = 0;
  const text = Buffer.from(body).toString("utf8");
  for (const line of text.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon === -1) {
      continue;
    }
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (key === "grpc-status") {
      const parsed = Number.parseInt(val, 10);
      status = Number.isNaN(parsed) ? -1 : parsed;
    }
  }
  return status;
}

export interface SwiptTarget {
  baseUrl: string;
  token: string;
}

export function resolveSwiptTarget(serial?: string): SwiptTarget {
  const raw = (serial ?? "").trim();
  if (!raw) {
    throw new SwiptError(
      "Swipt device address is required (expected http(s)://host:port or host:port)",
    );
  }
  if (/\s/.test(raw)) {
    throw new SwiptError(
      `Invalid Swipt address "${sanitizeSwiptAddress(raw)}": whitespace is not allowed`,
    );
  }

  const hasScheme = raw.includes("://");
  const candidate = hasScheme ? raw : `http://${raw}`;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new SwiptError(
      `Invalid Swipt address "${sanitizeSwiptAddress(raw)}": expected http(s)://host:port or host:port`,
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SwiptError(`Invalid Swipt protocol: ${parsed.protocol}`);
  }
  if (!parsed.hostname) {
    throw new SwiptError(`Invalid Swipt address "${sanitizeSwiptAddress(raw)}": missing host`);
  }
  if (!hasScheme && !parsed.port) {
    throw new SwiptError(
      `Invalid Swipt address "${sanitizeSwiptAddress(raw)}": bare addresses must include a port (e.g. host:port or http://host:port)`,
    );
  }

  const token = parsed.username ? decodeURIComponent(parsed.username) : "";
  parsed.username = "";
  parsed.password = "";
  const baseUrl = parsed.toString().replace(/\/+$/, "");
  return { baseUrl, token };
}

export interface SwiptClientOptions {
  serial?: string;
  baseUrl?: string;
  token?: string;
  timeoutMs?: number;
}

export class SwiptClient {
  readonly baseUrl: string;
  readonly token: string;
  timeoutMs: number;

  constructor(options: SwiptClientOptions = {}) {
    if (options.baseUrl) {
      this.baseUrl = options.baseUrl.replace(/\/+$/, "");
      this.token = options.token ?? "";
    } else {
      const target = resolveSwiptTarget(options.serial);
      this.baseUrl = target.baseUrl;
      this.token = target.token;
    }
    this.timeoutMs = options.timeoutMs ?? SWIPT_DEFAULT_TIMEOUT_MS;
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      "content-type": "application/grpc-web+proto",
      "x-grpc-web": "1",
      "swipt-api-level": String(SWIPT_API_LEVEL),
      accept: "application/grpc-web+proto",
    };
    if (this.token) {
      headers.authorization = `Bearer ${this.token}`;
    }
    return headers;
  }

  private async postGrpc(
    method: string,
    body: Uint8Array,
    timeoutMs = this.timeoutMs,
  ): Promise<Uint8Array[]> {
    const url = `${this.baseUrl}/${method}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let raw: Uint8Array;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: this.buildHeaders(),
        body: Buffer.from(frameGrpcWeb(body)),
        signal: controller.signal,
      });
      if (res.status === 401 || res.status === 403) {
        throw new SwiptError(
          `Swipt authentication required or invalid token (HTTP ${res.status}): ${method}`,
          "SWIPT_UNAUTHORIZED",
        );
      }
      if (!res.ok) {
        throw new SwiptError(`Swipt API HTTP ${res.status}: ${method}`);
      }
      raw = new Uint8Array(await res.arrayBuffer());
    } catch (error) {
      if (error instanceof SwiptError) {
        throw error;
      }
      const msg = error instanceof Error ? error.message : String(error);
      throw new SwiptError(
        `Swipt API unreachable: ${this.baseUrl} (${msg})`,
        "DEVICE_CONNECTION_ERROR",
        error,
      );
    } finally {
      clearTimeout(timer);
    }

    const messages: Uint8Array[] = [];
    let pos = 0;
    let status = 0;
    while (pos + 5 <= raw.byteLength) {
      const flags = raw[pos] ?? 0;
      const size = Buffer.from(raw.subarray(pos + 1, pos + 5)).readUInt32BE(0);
      const end = pos + 5 + size;
      if (end > raw.byteLength) {
        throw new SwiptError("Truncated Swipt response frame");
      }
      const payload = raw.subarray(pos + 5, end);
      if (flags & 0x80) {
        status = parseGrpcTrailers(payload);
      } else {
        messages.push(payload);
      }
      pos = end;
    }
    if (pos !== raw.byteLength) {
      throw new SwiptError("Truncated Swipt response frame");
    }

    if (status === 16 || status === 7) {
      throw new SwiptError(
        `Swipt authentication required or invalid token (grpc-status=${status}): ${method}`,
        "SWIPT_UNAUTHORIZED",
      );
    }
    if (status !== 0) {
      throw new SwiptError(`Swipt RPC failed (grpc-status=${status}): ${method}`);
    }
    return messages;
  }

  async getInfo(): Promise<Record<string, string>> {
    const messages = await this.postGrpc("swipt.SystemService/GetInfo", new Uint8Array(0));
    const first = messages[0];
    if (!first) {
      return {};
    }
    const info: Record<string, string> = {};
    const keyMap: Record<number, string> = {
      2: "name",
      5: "app_version",
      6: "app_build",
    };
    for (const field of decodeProtobufFields(first)) {
      if (field.wire !== 2) {
        continue;
      }
      const key = keyMap[field.number];
      if (key) {
        info[key] = Buffer.from(field.raw).toString("utf8");
      }
    }
    return info;
  }

  async *executeStream(
    code: string,
    options: {
      args?: readonly string[];
      program?: boolean;
      timeoutMs?: number;
      signal?: AbortSignal;
    } = {},
  ): AsyncGenerator<SwiptReplPart> {
    const url = `${this.baseUrl}/swipt.REPLService/Execute`;
    const controller = new AbortController();
    const timeoutMs = options.timeoutMs ?? 300_000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    options.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const res = await fetch(url, {
        method: "POST",
        headers: this.buildHeaders(),
        body: Buffer.from(
          frameGrpcWeb(encodeExecuteRequest(code, options.args ?? [], Boolean(options.program))),
        ),
        signal: controller.signal,
      });
      if (res.status === 401 || res.status === 403) {
        throw new SwiptError(
          `Swipt authentication required or invalid token (HTTP ${res.status}): Execute`,
          "SWIPT_UNAUTHORIZED",
        );
      }
      if (!res.ok) {
        throw new SwiptError(`Swipt API HTTP ${res.status}: Execute`);
      }
      if (!res.body) {
        return;
      }

      const reader = res.body.getReader();
      let streamDone = false;
      try {
        let buf = Buffer.alloc(0);
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            streamDone = true;
          }
          if (value && value.byteLength > 0) {
            if (buf.byteLength + value.byteLength > MAX_SWIPT_STREAM_BUFFER_BYTES) {
              throw new SwiptError(
                `Swipt response stream exceeded buffer limit (${MAX_SWIPT_STREAM_BUFFER_BYTES} bytes)`,
              );
            }
            buf = Buffer.concat([buf, Buffer.from(value)]);
          }
          while (buf.byteLength >= 5) {
            const flags = buf[0] ?? 0;
            const size = buf.readUInt32BE(1);
            if (buf.byteLength < 5 + size) {
              break;
            }
            const payload = buf.subarray(5, 5 + size);
            buf = buf.subarray(5 + size);
            if (flags & 0x80) {
              const status = parseGrpcTrailers(payload);
              if (status === 16 || status === 7) {
                throw new SwiptError(
                  `Swipt authentication required or invalid token (grpc-status=${status})`,
                  "SWIPT_UNAUTHORIZED",
                );
              }
              if (status !== 0) {
                throw new SwiptError(`Swipt REPL stream failed (grpc-status=${status})`);
              }
              return;
            }
            const part = parseExecuteResponse(payload);
            if (part) {
              yield part;
            }
          }
          if (done) {
            if (buf.byteLength > 0) {
              throw new SwiptError("Swipt response stream ended unexpectedly");
            }
            return;
          }
        }
      } finally {
        if (!streamDone) {
          await reader.cancel().catch(() => {});
        }
        reader.releaseLock();
      }
    } catch (error) {
      if (error instanceof SwiptError) {
        throw error;
      }
      if (controller.signal.aborted && options.signal?.aborted) {
        return;
      }
      const msg = error instanceof Error ? error.message : String(error);
      throw new SwiptError(
        `Swipt API unreachable: ${this.baseUrl} (${msg})`,
        "DEVICE_CONNECTION_ERROR",
        error,
      );
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    }
  }

  async execute(
    code: string,
    options: { args?: readonly string[]; program?: boolean; timeoutMs?: number } = {},
  ): Promise<SwiptReplPart[]> {
    const messages = await this.postGrpc(
      "swipt.REPLService/Execute",
      encodeExecuteRequest(code, options.args ?? [], Boolean(options.program)),
      options.timeoutMs,
    );
    const parts: SwiptReplPart[] = [];
    for (const msg of messages) {
      const part = parseExecuteResponse(msg);
      if (part) {
        parts.push(part);
      }
    }
    return parts;
  }

  async evaluate<T = unknown>(
    code: string,
    args: readonly string[] = [],
    options?: { timeoutMs?: number },
  ): Promise<T> {
    let value: unknown;
    for (const part of await this.execute(code, {
      args,
      program: false,
      timeoutMs: options?.timeoutMs,
    })) {
      if (part.kind === "error") {
        throw new SwiptError(`Swipt REPL: ${part.name}: ${part.message}`);
      }
      if (part.kind === "value") {
        const raw = part.json ?? part.text ?? "null";
        try {
          value = JSON.parse(raw);
        } catch {
          value = raw;
        }
      }
    }
    return value as T;
  }
}
