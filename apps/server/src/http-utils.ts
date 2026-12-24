import { randomBytes } from "node:crypto";
import dns from "node:dns/promises";
import { createReadStream, createWriteStream, existsSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  brotliCompressSync,
  createBrotliCompress,
  createGzip,
  gzipSync,
  constants as zlibConstants,
} from "node:zlib";
import { ValidationError } from "@pilot/contracts";
import { isLinkLocalOrMetadataIp } from "@pilot/script-runner";

const MAX_BODY_BYTES = 1_000_000;

/** 请求体或上传包超过大小上限（映射为 HTTP 413）。 */
export class PayloadTooLargeError extends ValidationError {
  constructor(message: string) {
    super(message);
    this.name = "PayloadTooLargeError";
  }
}

/**
 * 安全解码 URL 路径段。
 * 裸 `decodeURIComponent` 遇到非法百分号编码会抛 `URIError`，
 * 这里统一转成 `ValidationError`（HTTP 400），避免被当成 500 内部错误。
 */
export function safeDecodeURIComponent(raw: string, label = "Path parameter"): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new ValidationError(`${label} is not valid URI encoding: ${raw}`);
  }
}

/**
 * 请求体字段断言工具。
 *
 * 之前路由直接对 `body.xxx` 调 `.trim()` / `.map()`，客户端把字段传成对象、数字或 null
 * 时会在服务端抛 `TypeError`，被兜底映射成 500 `INTERNAL_ERROR`，导致用户输入错误与
 * 真实故障无法区分。这里统一收敛为 `ValidationError`（HTTP 400）。
 */
export function assertStringField(value: unknown, field: string, maxLen = 256): string {
  if (value === undefined || value === null) {
    throw new ValidationError(`Missing required field: ${field}`);
  }
  if (typeof value !== "string") {
    throw new ValidationError(`Field ${field} must be a string`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ValidationError(`Field ${field} cannot be empty`);
  }
  if (trimmed.length > maxLen) {
    throw new ValidationError(`Field ${field} exceeds max length of ${maxLen}`);
  }
  return trimmed;
}

export function assertOptionalStringField(
  value: unknown,
  field: string,
  maxLen = 512,
): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new ValidationError(`Field ${field} must be a string`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.length > maxLen) {
    throw new ValidationError(`Field ${field} exceeds max length of ${maxLen}`);
  }
  return trimmed;
}

export function assertOptionalBooleanField(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new ValidationError(`Field ${field} must be a boolean`);
  }
  return value;
}

export function assertOptionalPlainObject(
  value: unknown,
  field: string,
): Record<string, unknown> | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError(`Field ${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function assertOptionalObjectArray(
  value: unknown,
  field: string,
  maxItems = 200,
): Array<Record<string, unknown>> | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new ValidationError(`Field ${field} must be an array`);
  }
  if (value.some((item) => typeof item !== "object" || item === null || Array.isArray(item))) {
    throw new ValidationError(`Every item in ${field} must be an object`);
  }
  if (value.length > maxItems) {
    throw new ValidationError(`Field ${field} supports at most ${maxItems} items`);
  }
  return value as Array<Record<string, unknown>>;
}

export function assertOptionalStringArray(
  value: unknown,
  field: string,
  maxItems = 200,
): string[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new ValidationError(`Field ${field} must be an array of strings`);
  }
  if (value.some((item) => typeof item !== "string")) {
    throw new ValidationError(`Every item in ${field} must be a string`);
  }
  if (value.length > maxItems) {
    throw new ValidationError(`Field ${field} supports at most ${maxItems} items`);
  }
  return (value as string[]).map((item) => item.trim()).filter(Boolean);
}

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

const COMPRESSIBLE_STATIC_EXTS = new Set([
  ".html",
  ".js",
  ".mjs",
  ".css",
  ".json",
  ".webmanifest",
  ".svg",
  ".map",
  ".txt",
]);

const STATIC_COMPRESS_MIN_BYTES = 1024;
const JSON_COMPRESS_MIN_BYTES = 2048;

export type ContentEncodingAlgo = "br" | "gzip";

/** 解析客户端 Accept-Encoding，优先协商 brotli，其次 gzip，尊重 q=0 显式拒绝。 */
export function negotiateCompression(req?: IncomingMessage): ContentEncodingAlgo | null {
  const raw = req?.headers?.["accept-encoding"];
  const header = Array.isArray(raw) ? raw.join(",") : raw;
  if (!header) return null;

  let brQ = 0;
  let gzipQ = 0;
  for (const part of header.split(",")) {
    const segments = part.trim().toLowerCase().split(";");
    const encoding = segments[0]?.trim();
    if (encoding !== "br" && encoding !== "gzip") continue;
    let q = 1;
    for (const param of segments.slice(1)) {
      const m = param.trim().match(/^q\s*=\s*([0-9.]+)$/);
      if (m) {
        const parsed = Number(m[1]);
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    if (encoding === "br" && q > brQ) brQ = q;
    if (encoding === "gzip" && q > gzipQ) gzipQ = q;
  }

  if (brQ > 0 && brQ >= gzipQ) return "br";
  if (gzipQ > 0) return "gzip";
  if (brQ > 0) return "br";
  return null;
}

function appendVaryHeader(res: ServerResponse, token: string): void {
  const existing = res.getHeader("Vary");
  const normalized = token.toLowerCase();
  if (!existing) {
    res.setHeader("Vary", token);
    return;
  }
  const values = (Array.isArray(existing) ? existing.join(",") : String(existing))
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  if (!values.some((v) => v.toLowerCase() === normalized)) {
    res.setHeader("Vary", [...values, token].join(", "));
  }
}

const METADATA_HOSTNAMES = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
  "instance-data",
]);

/**
 * 校验管理端外发 HTTP 目标地址：允许自托管局域网/本机服务，但阻止非 HTTP(S) 协议、
 * 云元数据域名以及所有 IPv4/IPv6/映射/NAT64/6to4 链路本地与元数据 IP。
 */
export function assertSafeOutboundHttpUrl(rawUrl: string, field = "url"): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ValidationError(`Field ${field} is not a valid URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ValidationError(`Field ${field} must use http:// or https://`);
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  const bareHost = host.replace(/^\[|\]$/g, "");
  if (
    METADATA_HOSTNAMES.has(bareHost) ||
    (net.isIP(bareHost) !== 0 && isLinkLocalOrMetadataIp(bareHost))
  ) {
    throw new ValidationError(
      `Field ${field} cannot point to link-local or cloud metadata address (${host})`,
    );
  }
  return trimmed;
}

/**
 * 异步外发 URL 校验：在静态校验基础上补充 DNS 解析检查，拦截解析到链路本地或云元数据 IP 的域名。
 */
export async function assertSafeOutboundHttpUrlWithDns(
  rawUrl: string,
  field = "url",
): Promise<string> {
  const safe = assertSafeOutboundHttpUrl(rawUrl, field);
  const parsed = new URL(safe);
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  const bareHost = host.replace(/^\[|\]$/g, "");
  if (net.isIP(bareHost) !== 0) {
    return safe;
  }
  let resolved: Array<{ address: string }>;
  try {
    resolved = await dns.lookup(bareHost, { all: true, verbatim: true });
  } catch {
    // DNS 不可达时交由后续实际 fetch 报错（同时兼容离线单测的 mock 域名）
    return safe;
  }
  for (const entry of resolved) {
    if (isLinkLocalOrMetadataIp(entry.address)) {
      throw new ValidationError(
        `Field ${field} resolved to a link-local or cloud metadata address (${host} -> ${entry.address})`,
      );
    }
  }
  return safe;
}

/**
 * 有界固定窗口内存限流器，用于保护免会话/公开入口防止暴力探测与请求洪泛。
 */
export class FixedWindowRateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number,
    private readonly maxKeys = 2_000,
  ) {}

  check(key: string, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
    if (this.buckets.size >= this.maxKeys) {
      for (const [k, b] of this.buckets) {
        if (b.resetAt <= now) this.buckets.delete(k);
      }
      while (this.buckets.size >= this.maxKeys) {
        const oldest = this.buckets.keys().next().value;
        if (!oldest) break;
        this.buckets.delete(oldest);
      }
    }
    const prev = this.buckets.get(key);
    if (!prev || prev.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return { allowed: true, retryAfterSec: 0 };
    }
    if (prev.count >= this.maxRequests) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((prev.resetAt - now) / 1000)),
      };
    }
    prev.count += 1;
    return { allowed: true, retryAfterSec: 0 };
  }
}

const DEFAULT_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

export function applySecurityHeaders(res: ServerResponse): void {
  if (!res.hasHeader("X-Content-Type-Options")) {
    res.setHeader("X-Content-Type-Options", "nosniff");
  }
  if (!res.hasHeader("X-Frame-Options")) {
    res.setHeader("X-Frame-Options", "DENY");
  }
  if (!res.hasHeader("Referrer-Policy")) {
    res.setHeader("Referrer-Policy", "no-referrer");
  }
  if (!res.hasHeader("Permissions-Policy")) {
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  }
  if (!res.hasHeader("Content-Security-Policy")) {
    res.setHeader("Content-Security-Policy", DEFAULT_CSP);
  }
}

export function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.statusCode = statusCode;
  applySecurityHeaders(res);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");

  const payloadBuf = Buffer.from(payload, "utf8");
  const algo =
    payloadBuf.byteLength >= JSON_COMPRESS_MIN_BYTES ? negotiateCompression(res.req) : null;
  if (algo) {
    appendVaryHeader(res, "Accept-Encoding");
    const compressed =
      algo === "br"
        ? brotliCompressSync(payloadBuf, {
            params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 },
          })
        : gzipSync(payloadBuf, { level: 6 });
    res.setHeader("Content-Encoding", algo);
    res.setHeader("Content-Length", String(compressed.byteLength));
    res.end(compressed);
    return;
  }

  res.end(payloadBuf);
}

export async function readJsonBody<T = Record<string, unknown>>(
  req: IncomingMessage,
  maxBytes = MAX_BODY_BYTES,
): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new PayloadTooLargeError(`Request body exceeds limit (${maxBytes} bytes)`);
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    return {} as T;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new ValidationError("Request body is not valid JSON");
  }
}

/**
 * 将原始二进制 HTTP 请求体流式写入系统临时文件（用于大体积 APK/媒体文件上传，避免内存膨胀）。
 */
export async function writeRequestBodyToTempFile(
  req: IncomingMessage,
  ext = "",
  maxBytes = 300 * 1024 * 1024,
): Promise<{ filePath: string; sizeBytes: number }> {
  const safeExt = ext.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 16);
  const filePath = path.join(
    os.tmpdir(),
    `pilotlight-upload-${Date.now()}-${randomBytes(6).toString("hex")}${safeExt}`,
  );
  const out = createWriteStream(filePath);
  let sizeBytes = 0;

  try {
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      sizeBytes += buf.byteLength;
      if (sizeBytes > maxBytes) {
        throw new PayloadTooLargeError(
          `Uploaded file exceeds size limit (${Math.round(maxBytes / (1024 * 1024))} MB)`,
        );
      }
      if (!out.write(buf)) {
        await new Promise<void>((resolve, reject) => {
          out.once("drain", resolve);
          out.once("error", reject);
        });
      }
    }
    await new Promise<void>((resolve, reject) => {
      out.once("finish", resolve);
      out.once("error", reject);
      out.end();
    });
    return { filePath, sizeBytes };
  } catch (err) {
    out.destroy();
    const { unlink } = await import("node:fs/promises");
    await unlink(filePath).catch(() => {});
    throw err;
  }
}

export function resolveWebDistDir(explicitDir?: string): string | undefined {
  const candidates = [
    explicitDir,
    path.resolve(process.cwd(), "apps/web/dist"),
    path.resolve(process.cwd(), "../web/dist"),
  ].filter((item): item is string => Boolean(item));

  for (const dir of candidates) {
    const indexHtml = path.join(dir, "index.html");
    if (existsSync(indexHtml)) {
      return dir;
    }
  }
  return undefined;
}

function matchesIfNoneMatch(headerValue: string | string[] | undefined, etag: string): boolean {
  const raw = Array.isArray(headerValue) ? headerValue.join(",") : headerValue;
  if (!raw) return false;
  const stripWeak = (tag: string) => tag.trim().replace(/^W\//i, "");
  const target = stripWeak(etag);
  for (const part of raw.split(",")) {
    const token = part.trim();
    if (token === "*" || stripWeak(token) === target) {
      return true;
    }
  }
  return false;
}

export function serveStaticSpa(
  req: IncomingMessage,
  res: ServerResponse,
  webDistDir: string | undefined,
): boolean {
  if (!webDistDir) {
    return false;
  }
  const method = req.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    return false;
  }

  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/ws/")) {
    return false;
  }

  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(url.pathname);
  } catch {
    sendJson(res, 400, { error: "MALFORMED_URI", message: "Invalid URI encoding in path" });
    return true;
  }
  const rootResolved = path.resolve(webDistDir);
  const relPath = decodedPathname === "/" ? "index.html" : decodedPathname.replace(/^\/+/, "");
  let targetPath = path.resolve(rootResolved, relPath);

  if (targetPath !== rootResolved && !targetPath.startsWith(`${rootResolved}${path.sep}`)) {
    sendJson(res, 403, { error: "FORBIDDEN" });
    return true;
  }

  const readFileStat = (filePath: string) => {
    try {
      const st = statSync(filePath);
      return st.isFile() ? st : null;
    } catch {
      return null;
    }
  };

  const isAssetRequest = url.pathname.startsWith("/assets/") || path.extname(relPath) !== "";
  let fileStat = readFileStat(targetPath);
  if (!fileStat) {
    if (isAssetRequest) {
      return false;
    }
    targetPath = path.join(rootResolved, "index.html");
    fileStat = readFileStat(targetPath);
    if (!fileStat) {
      return false;
    }
  }

  const ext = path.extname(targetPath).toLowerCase();
  const mime = MIME_TYPES[ext] ?? "application/octet-stream";
  const fileSize = fileStat.size;
  const etag = `W/"${fileSize.toString(16)}-${Math.trunc(fileStat.mtimeMs).toString(16)}"`;
  const compressible = COMPRESSIBLE_STATIC_EXTS.has(ext) && fileSize >= STATIC_COMPRESS_MIN_BYTES;

  applySecurityHeaders(res);
  res.setHeader("ETag", etag);
  res.setHeader(
    "Cache-Control",
    url.pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
  );
  if (compressible) {
    appendVaryHeader(res, "Accept-Encoding");
  }

  if (matchesIfNoneMatch(req.headers["if-none-match"], etag)) {
    res.statusCode = 304;
    res.end();
    return true;
  }

  res.statusCode = 200;
  res.setHeader("Content-Type", mime);

  const algo = compressible ? negotiateCompression(req) : null;
  if (algo) {
    res.setHeader("Content-Encoding", algo);
  }

  if (method === "HEAD") {
    res.end();
    return true;
  }

  const stream = createReadStream(targetPath);
  const handleStreamError = () => {
    if (!res.headersSent) {
      res.statusCode = 500;
    }
    res.end();
  };
  stream.on("error", handleStreamError);

  if (algo) {
    const compressor =
      algo === "br"
        ? createBrotliCompress({ params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } })
        : createGzip({ level: 6 });
    compressor.on("error", handleStreamError);
    res.on("close", () => {
      if (!res.writableEnded) {
        stream.destroy();
        compressor.destroy();
      }
    });
    stream.pipe(compressor).pipe(res);
  } else {
    res.on("close", () => {
      if (!res.writableEnded) {
        stream.destroy();
      }
    });
    stream.pipe(res);
  }
  return true;
}
