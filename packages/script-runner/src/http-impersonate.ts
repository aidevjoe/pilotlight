import type { HttpImpersonateProfile } from "@pilot/script-sdk";
import { type HttpMethod, Impit, type ImpitResponse } from "impit";
import { type ParsedProxyUrl, redactProxyUrlForError } from "./http-proxy.js";

const VALID_IMPERSONATE_PROFILES = new Set<HttpImpersonateProfile>([
  "chrome",
  "firefox",
  "okhttp",
  "ios18",
]);

const MAX_CACHED_IMPIT_CLIENTS = 16;

export class InvalidImpersonateProfileError extends Error {
  readonly code = "INVALID_IMPERSONATE_PROFILE";

  constructor(message: string) {
    super(message);
    this.name = "InvalidImpersonateProfileError";
  }
}

export function parseImpersonateProfile(raw: unknown): HttpImpersonateProfile | undefined {
  if (raw === undefined || raw === null || raw === false) {
    return undefined;
  }
  if (typeof raw === "string" && VALID_IMPERSONATE_PROFILES.has(raw as HttpImpersonateProfile)) {
    return raw as HttpImpersonateProfile;
  }
  throw new InvalidImpersonateProfileError(
    `Unsupported impersonate profile '${String(raw)}' (supported: chrome, firefox, okhttp, ios18)`,
  );
}

/**
 * 将已校验的代理配置序列化为 `impit` 可接受的 `proxyUrl`。
 *
 * 注意：`impit` 对 `socks5://` 默认在本地解析 DNS（容易在纯 IPv6 代理出口或防 DNS 泄露场景出错），
 * 因此统一规范化为 `socks5h://` 交由代理侧解析远端域名。
 */
export function formatProxyUrlForImpit(proxy: ParsedProxyUrl): string {
  const protocol = proxy.protocol === "socks5:" ? "socks5h:" : proxy.protocol;
  const auth =
    proxy.username !== undefined || proxy.password !== undefined
      ? `${encodeURIComponent(proxy.username ?? "")}:${encodeURIComponent(proxy.password ?? "")}@`
      : "";
  const host =
    proxy.hostname.includes(":") && !proxy.hostname.startsWith("[")
      ? `[${proxy.hostname}]`
      : proxy.hostname;
  return `${protocol}//${auth}${host}:${proxy.port}`;
}

export interface ImpitRawResult {
  status: number;
  headers: Record<string, string>;
  setCookies: string[];
  body: Buffer;
  truncated: boolean;
}

export interface ImpitRequestOnceInput {
  url: URL;
  method: string;
  headers?: Record<string, string>;
  body?: string | Buffer | Uint8Array;
  signal: AbortSignal;
  maxBytes: number;
  browser: HttpImpersonateProfile;
  proxy?: ParsedProxyUrl;
  /** 本跳剩余超时预算（毫秒），由 Rust reqwest 侧强制执行。 */
  timeoutMs: number;
}

type ImpitClientLike = Pick<Impit, "fetch">;

const impitClientCache = new Map<string, ImpitClientLike>();

function getOrCreateImpitClient(
  browser: HttpImpersonateProfile,
  proxyUrl: string | undefined,
  ignoreTlsErrors = false,
): ImpitClientLike {
  // key 显式包含 ignoreTlsErrors（P1 固定为 false），防止未来开放配置时不同安全策略复用同一实例
  const key = JSON.stringify([browser, proxyUrl ?? "", ignoreTlsErrors]);
  const existing = impitClientCache.get(key);
  if (existing) {
    // 刷新 LRU 热度
    impitClientCache.delete(key);
    impitClientCache.set(key, existing);
    return existing;
  }
  const client = new Impit({
    browser,
    followRedirects: false,
    ignoreTlsErrors,
    timeout: null,
    ...(proxyUrl ? { proxyUrl } : {}),
  });
  impitClientCache.set(key, client);
  while (impitClientCache.size > MAX_CACHED_IMPIT_CLIENTS) {
    const oldestKey = impitClientCache.keys().next().value;
    if (oldestKey === undefined) break;
    impitClientCache.delete(oldestKey);
  }
  return client;
}

function normalizeImpitHeaders(headers: Headers): {
  headers: Record<string, string>;
  setCookies: string[];
} {
  const out: Record<string, string> = {};
  const setCookies =
    typeof headers.getSetCookie === "function"
      ? headers.getSetCookie().filter((item) => item.length > 0)
      : [];
  headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === "set-cookie") {
      return;
    }
    out[lower] = value;
  });
  if (setCookies.length > 0) {
    out["set-cookie"] = setCookies.join(", ");
  } else {
    const fallback = headers.get("set-cookie");
    if (fallback) {
      out["set-cookie"] = fallback;
      setCookies.push(fallback);
    }
  }
  return { headers: out, setCookies };
}

async function readImpitBodyWithCap(
  response: ImpitResponse,
  maxBytes: number,
): Promise<{ body: Buffer; truncated: boolean }> {
  const stream = response.body;
  if (!stream) {
    return { body: Buffer.alloc(0), truncated: false };
  }
  const reader = stream.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  let truncated = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      const remaining = maxBytes - total;
      if (chunk.byteLength > remaining) {
        if (remaining > 0) {
          chunks.push(chunk.subarray(0, remaining));
          total += remaining;
        }
        truncated = true;
        await reader.cancel().catch(() => {});
        try {
          response.abort();
        } catch {
          // ignore abort errors after cancel
        }
        break;
      }
      chunks.push(chunk);
      total += chunk.byteLength;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore if stream already released/cancelled
    }
  }

  return { body: Buffer.concat(chunks), truncated };
}

const SUPPORTED_IMPIT_METHODS = new Set<HttpMethod>([
  "GET",
  "POST",
  "PUT",
  "DELETE",
  "PATCH",
  "HEAD",
  "OPTIONS",
  "TRACE",
]);

/**
 * 对 `impit` 底层（Rust/N-API）抛出的异常做统一脱敏与归一化，
 * 避免代理 URL 中的 `user:pass` 账密随错误消息冒泡到日志。
 */
export function sanitizeImpitError(err: unknown, proxy?: ParsedProxyUrl, proxyUrl?: string): Error {
  const rawMessage = err instanceof Error ? err.message : String(err);
  let safeMessage = redactProxyUrlForError(rawMessage);
  if (proxyUrl) {
    safeMessage = safeMessage.split(proxyUrl).join(redactProxyUrlForError(proxyUrl));
  }
  if (proxy?.raw) {
    safeMessage = safeMessage.split(proxy.raw).join(redactProxyUrlForError(proxy.raw));
  }
  if (proxy?.password) {
    safeMessage = safeMessage.split(proxy.password).join("***");
    const encodedPassword = encodeURIComponent(proxy.password);
    if (encodedPassword !== proxy.password) {
      safeMessage = safeMessage.split(encodedPassword).join("***");
    }
  }

  const sanitized = new Error(safeMessage);
  if (err instanceof Error) {
    sanitized.name = err.name;
    const maybeCode = (err as Error & { code?: unknown }).code;
    if (typeof maybeCode === "string" && maybeCode.length > 0) {
      (sanitized as Error & { code?: string }).code = maybeCode;
    }
  }
  return sanitized;
}

/**
 * 使用 `impit` 执行单跳 HTTP 请求（禁用自动重定向，由上层 `performGuardedFetchOnce` 逐跳执行 SSRF 校验与重定向）。
 *
 * 注意：因 `impit` 内部使用 Rust 解析器而非 Node `net.lookup`，无法像原生路径一样做 TCP 级 DNS Pinning；
 * 安全边界依赖调用前对目标域名执行 `resolveAndAssertAllowedHost` 前置拦截及逐跳 `redirect: "manual"`。
 */
export async function requestOnceImpit(input: ImpitRequestOnceInput): Promise<ImpitRawResult> {
  const upperMethod = input.method.toUpperCase();
  if (!SUPPORTED_IMPIT_METHODS.has(upperMethod as HttpMethod)) {
    throw new Error(`Unsupported HTTP method '${input.method}' for impit transport`);
  }

  const proxyUrl = input.proxy ? formatProxyUrlForImpit(input.proxy) : undefined;
  try {
    const client = getOrCreateImpitClient(input.browser, proxyUrl, false);
    const response = await client.fetch(input.url.href, {
      method: upperMethod as HttpMethod,
      ...(input.headers ? { headers: input.headers } : {}),
      ...(input.body !== undefined ? { body: input.body } : {}),
      redirect: "manual",
      signal: input.signal,
      timeout: input.timeoutMs,
    });

    const { headers, setCookies } = normalizeImpitHeaders(response.headers);
    const encoding = (headers["content-encoding"] ?? "").trim().toLowerCase();
    const declaredLen = Number(headers["content-length"]);
    if (!encoding && Number.isFinite(declaredLen) && declaredLen > input.maxBytes) {
      await response.body?.cancel().catch(() => {});
      try {
        response.abort();
      } catch {
        // ignore abort errors after cancel
      }
      return {
        status: response.status,
        headers,
        setCookies,
        body: Buffer.alloc(0),
        truncated: true,
      };
    }
    const { body, truncated } = await readImpitBodyWithCap(response, input.maxBytes);
    return {
      status: response.status,
      headers,
      setCookies,
      body,
      truncated,
    };
  } catch (err) {
    throw sanitizeImpitError(err, input.proxy, proxyUrl);
  }
}

/** 仅供测试清理缓存，不作为公开运行期 API。 */
export function clearImpitClientCacheForTest(): void {
  impitClientCache.clear();
}

export function getImpitClientCacheSizeForTest(): number {
  return impitClientCache.size;
}

export const impitTransport = {
  requestOnce: requestOnceImpit,
};
