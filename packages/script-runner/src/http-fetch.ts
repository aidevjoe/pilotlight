import http from "node:http";
import https from "node:https";
import type net from "node:net";
import type { Readable } from "node:stream";
import zlib from "node:zlib";
import type { HttpRequestOptions, HttpResponse } from "@pilot/script-sdk";
import {
  InvalidImpersonateProfileError,
  impitTransport,
  parseImpersonateProfile,
} from "./http-impersonate.js";
import {
  buildProxyAuthHeader,
  connectViaHttpProxyTunnel,
  connectViaSocks5,
  type ParsedProxyUrl,
  ProxyConfigError,
  parseProxyUrl,
  shouldBypassProxy,
  upgradeToTls,
} from "./http-proxy.js";
import {
  assertTargetHostAllowedForProxy,
  BlockedAddressError,
  createPinnedLookup,
  type ResolvedHost,
  resolveAndAssertAllowedHost,
} from "./net-guard.js";

/** `ctx.http.fetch` 的出站安全策略。 */
export interface GuardedFetchPolicy {
  /** 允许访问回环/私网/链路本地等地址（默认 false）。 */
  allowPrivateNetworks?: boolean;
  /** 是否放行公网域名解析到代理 TUN Fake-IP（198.18.0.0/15，默认 false；字面量 Fake-IP 与私网仍始终拦截）。 */
  allowProxyFakeIp?: boolean;
  /** 响应体最大字节数，超出立即中止连接（默认 2 MiB）。 */
  maxResponseBytes?: number;
  /** 最多跟随的重定向跳数，每一跳都会重新做地址校验（默认 5）。 */
  maxRedirects?: number;
  /** 单次 HTTP 请求超时上限（毫秒，默认 60_000，平台硬上限 300_000）。 */
  maxTimeoutMs?: number;
  /** 全局默认出站代理 URL（支持 http://、https://、socks5://、socks5h://），管理员配置允许指向本机/内网代理。 */
  defaultProxy?: string;
  /** 跳过全局代理的域名/主机后缀列表（逗号分隔，如 localhost,127.0.0.1,.internal.local）。 */
  noProxy?: string;
}

export const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_HTTP_TIMEOUT_MS = 30_000;
export const MIN_HTTP_TIMEOUT_MS = 100;
export const DEFAULT_MAX_HTTP_TIMEOUT_MS = 60_000;
export const HARD_MAX_HTTP_TIMEOUT_MS = 300_000;

export interface ResolvedHttpTimeout {
  timeoutMs: number;
  maxTimeoutMs: number;
  requestedMs?: number;
  clamped: boolean;
}

/** 解析并裁剪单次 HTTP 请求超时，统一收口默认超时、策略上限与平台硬上限。 */
export function resolveHttpTimeoutMs(
  requestedMs: unknown,
  policy?: Pick<GuardedFetchPolicy, "maxTimeoutMs">,
): ResolvedHttpTimeout {
  const rawMax = policy?.maxTimeoutMs;
  const maxTimeoutMs =
    typeof rawMax === "number" && Number.isFinite(rawMax) && rawMax >= MIN_HTTP_TIMEOUT_MS
      ? Math.min(HARD_MAX_HTTP_TIMEOUT_MS, Math.floor(rawMax))
      : DEFAULT_MAX_HTTP_TIMEOUT_MS;

  if (requestedMs === undefined || requestedMs === null) {
    return {
      timeoutMs: Math.min(DEFAULT_HTTP_TIMEOUT_MS, maxTimeoutMs),
      maxTimeoutMs,
      clamped: false,
    };
  }

  const parsed = Number(requestedMs);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return {
      timeoutMs: Math.min(DEFAULT_HTTP_TIMEOUT_MS, maxTimeoutMs),
      maxTimeoutMs,
      clamped: false,
    };
  }

  const normalized = Math.floor(parsed);
  const timeoutMs = Math.min(Math.max(normalized, MIN_HTTP_TIMEOUT_MS), maxTimeoutMs);
  const clamped = normalized < MIN_HTTP_TIMEOUT_MS || normalized > maxTimeoutMs;
  return {
    timeoutMs,
    maxTimeoutMs,
    requestedMs: parsed,
    clamped,
  };
}
const DEFAULT_MAX_REDIRECTS = 5;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const CROSS_ORIGIN_SENSITIVE_HEADERS = new Set(["authorization", "proxy-authorization", "cookie"]);

function stripHeaders(
  headers: Record<string, string> | undefined,
  names: ReadonlySet<string>,
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const filtered = Object.fromEntries(
    Object.entries(headers).filter(([key]) => !names.has(key.toLowerCase())),
  );
  return Object.keys(filtered).length > 0 ? filtered : undefined;
}

export interface HttpSetCookieHop {
  url: string;
  cookies: string[];
}

export interface GuardedHttpResponse extends HttpResponse {
  setCookiesByHop?: HttpSetCookieHop[];
}

function normalizeHeaders(raw: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) {
      continue;
    }
    out[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
  }
  return out;
}

function createDecoder(
  encoding: string,
): zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | null {
  switch (encoding) {
    case "gzip":
    case "x-gzip":
      return zlib.createGunzip();
    case "deflate":
      return zlib.createInflate();
    case "br":
      return zlib.createBrotliDecompress();
    default:
      return null;
  }
}

/**
 * 响应体超过 `maxResponseBytes` 时抛出。
 * 截断后照常返回 200 会让脚本拿到半截 JSON/HTML，既无错误也无标记，
 * 最终要么解析失败被归因成脚本问题，要么基于残缺数据做出错误决策。
 */
export class ResponseTooLargeError extends Error {
  readonly code = "RESPONSE_TOO_LARGE";

  constructor(message: string) {
    super(message);
    this.name = "ResponseTooLargeError";
  }
}

/**
 * 流式读取并在超过 maxBytes 时立即销毁底层流，
 * 避免「先全量读入内存再截断」导致的内存放大。
 * 只有严格超出上限才标记 truncated：恰好等于上限的响应必须完整返回。
 */
function readWithCap(
  stream: Readable,
  maxBytes: number,
): Promise<{ body: Buffer; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let truncated = false;
    let settled = false;

    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      resolve({ body: Buffer.concat(chunks), truncated });
    };

    stream.on("data", (chunk: Buffer | string) => {
      if (settled || truncated) {
        return;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = maxBytes - total;
      if (buf.byteLength > remaining) {
        if (remaining > 0) {
          chunks.push(buf.subarray(0, remaining));
          total += remaining;
        }
        truncated = true;
        stream.destroy();
        finish();
        return;
      }
      chunks.push(buf);
      total += buf.byteLength;
    });
    stream.on("end", finish);
    stream.on("close", finish);
    stream.on("error", (err) => {
      if (settled) {
        return;
      }
      if (truncated) {
        finish();
        return;
      }
      settled = true;
      reject(err);
    });
  });
}

interface RawResult {
  status: number;
  headers: Record<string, string>;
  setCookies: string[];
  body: Buffer;
  truncated: boolean;
}

interface ResolvedProxyTarget {
  proxy: ParsedProxyUrl;
  resolved: ResolvedHost;
}

async function resolveEffectiveProxy(
  targetUrl: URL,
  proxyOption: string | false | undefined,
  policy: GuardedFetchPolicy,
): Promise<ResolvedProxyTarget | undefined> {
  if (proxyOption === false) {
    return undefined;
  }
  const allowPrivateNetworks = policy.allowPrivateNetworks === true;
  const allowProxyFakeIp = policy.allowProxyFakeIp === true;
  if (typeof proxyOption === "string" && proxyOption.trim()) {
    const proxy = parseProxyUrl(proxyOption);
    // 脚本显式传入的代理地址同样遵循 SSRF 校验，防止未授权脚本借 proxy 探测宿主机内网端口
    const resolved = await resolveAndAssertAllowedHost(
      proxy.hostname,
      allowPrivateNetworks,
      allowProxyFakeIp,
    );
    return { proxy, resolved };
  }
  const globalProxy = policy.defaultProxy?.trim();
  if (!globalProxy || shouldBypassProxy(targetUrl.hostname, policy.noProxy)) {
    return undefined;
  }
  const proxy = parseProxyUrl(globalProxy);
  // 管理员在系统设置中配置的全局代理允许指向本机/局域网代理（如 127.0.0.1:7890）
  const resolved = await resolveAndAssertAllowedHost(proxy.hostname, true);
  return { proxy, resolved };
}

function attachResponseHandlers(
  req: http.ClientRequest,
  res: http.IncomingMessage,
  maxBytes: number,
  resolve: (value: RawResult) => void,
  reject: (err: unknown) => void,
): void {
  const status = res.statusCode ?? 0;
  const responseHeaders = normalizeHeaders(res.headers);
  const rawSetCookie = res.headers["set-cookie"];
  const setCookies = Array.isArray(rawSetCookie)
    ? [...rawSetCookie]
    : typeof rawSetCookie === "string"
      ? [rawSetCookie]
      : [];
  const encoding = (responseHeaders["content-encoding"] ?? "").trim().toLowerCase();
  const declaredLen = Number(responseHeaders["content-length"]);
  if (!encoding && Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    res.destroy();
    req.destroy();
    resolve({
      status,
      headers: responseHeaders,
      setCookies,
      body: Buffer.alloc(0),
      truncated: true,
    });
    return;
  }
  const decoder = createDecoder(encoding);
  const source: Readable = decoder ? res.pipe(decoder) : res;
  if (decoder) {
    res.on("error", (err) => {
      decoder.destroy(err);
    });
  }

  readWithCap(source, maxBytes)
    .then(({ body: buf, truncated }) => {
      if (truncated) {
        decoder?.destroy();
        res.destroy();
        req.destroy();
      }
      resolve({ status, headers: responseHeaders, setCookies, body: buf, truncated });
    })
    .catch((err) => {
      decoder?.destroy();
      res.destroy();
      reject(err);
    });
}

async function requestOnce(
  url: URL,
  method: string,
  headers: Record<string, string> | undefined,
  body: string | Buffer | Uint8Array | undefined,
  signal: AbortSignal,
  resolved: ResolvedHost | undefined,
  maxBytes: number,
  proxyTarget?: ResolvedProxyTarget,
): Promise<RawResult> {
  const targetHostname = url.hostname.replace(/^\[|\]$/g, "");
  const targetPort = Number(url.port || (url.protocol === "https:" ? 443 : 80));

  // 无代理：直连目标并固定已校验 IP
  if (!proxyTarget) {
    if (!resolved) {
      throw new Error(`Missing resolved host for direct request: ${targetHostname}`);
    }
    return await new Promise((resolve, reject) => {
      const mod = url.protocol === "https:" ? https : http;
      const req = mod.request(
        {
          protocol: url.protocol,
          hostname: targetHostname,
          port: targetPort,
          path: `${url.pathname}${url.search}`,
          method,
          headers,
          lookup: createPinnedLookup(resolved),
          signal,
        },
        (res) => attachResponseHandlers(req, res, maxBytes, resolve, reject),
      );
      req.on("error", reject);
      if (body !== undefined) {
        req.write(body);
      }
      req.end();
    });
  }

  const { proxy, resolved: proxyResolved } = proxyTarget;

  // HTTP/HTTPS 代理 + HTTP 明文目标：走标准正向代理请求（完整 URL 作为 request-target）
  if ((proxy.protocol === "http:" || proxy.protocol === "https:") && url.protocol === "http:") {
    return await new Promise((resolve, reject) => {
      const proxyHeaders: Record<string, string> = {
        Host: url.host,
        ...(headers ?? {}),
      };
      const proxyAuth = buildProxyAuthHeader(proxy);
      if (
        proxyAuth &&
        !Object.keys(proxyHeaders).some((k) => k.toLowerCase() === "proxy-authorization")
      ) {
        proxyHeaders["Proxy-Authorization"] = proxyAuth;
      }
      const mod = proxy.protocol === "https:" ? https : http;
      const req = mod.request(
        {
          protocol: proxy.protocol,
          hostname: proxy.hostname,
          port: proxy.port,
          path: url.href,
          method,
          headers: proxyHeaders,
          lookup: createPinnedLookup(proxyResolved),
          signal,
        },
        (res) => attachResponseHandlers(req, res, maxBytes, resolve, reject),
      );
      req.on("error", reject);
      if (body !== undefined) {
        req.write(body);
      }
      req.end();
    });
  }

  // 隧道模式：HTTP/HTTPS CONNECT 代理到 HTTPS 目标，或 SOCKS5/SOCKS5h 代理到 HTTP/HTTPS 目标
  let tunnelSocket: net.Socket;
  if (proxy.protocol === "socks5:" || proxy.protocol === "socks5h:") {
    tunnelSocket = await connectViaSocks5(proxy, proxyResolved, targetHostname, targetPort, signal);
  } else {
    tunnelSocket = await connectViaHttpProxyTunnel(
      proxy,
      proxyResolved,
      targetHostname,
      targetPort,
      signal,
    );
  }

  let transportSocket: net.Socket = tunnelSocket;
  if (url.protocol === "https:") {
    transportSocket = await upgradeToTls(tunnelSocket, targetHostname, signal);
  }

  return await new Promise((resolve, reject) => {
    const mod = url.protocol === "https:" ? https : http;
    const req = mod.request(
      {
        protocol: url.protocol,
        hostname: targetHostname,
        port: targetPort,
        path: `${url.pathname}${url.search}`,
        method,
        headers,
        agent: false,
        createConnection: () => transportSocket,
        signal,
      },
      (res) => attachResponseHandlers(req, res, maxBytes, resolve, reject),
    );
    req.on("error", (err) => {
      transportSocket.destroy();
      reject(err);
    });
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

const NON_RETRYABLE_ERROR_NAMES = new Set([
  "AbortError",
  "ProxyAuthRequired",
  "InvalidURL",
  "UnsupportedProtocol",
]);

function isRetryableError(err: unknown): boolean {
  if (
    err instanceof BlockedAddressError ||
    err instanceof ResponseTooLargeError ||
    err instanceof ProxyConfigError ||
    err instanceof InvalidImpersonateProfileError
  ) {
    return false;
  }
  if (
    err &&
    typeof err === "object" &&
    "name" in err &&
    typeof err.name === "string" &&
    NON_RETRYABLE_ERROR_NAMES.has(err.name)
  ) {
    return false;
  }
  return true;
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new Error("Aborted"));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function performGuardedFetchOnce(
  rawUrl: string,
  options: HttpRequestOptions,
  policy: GuardedFetchPolicy,
  externalSignal?: AbortSignal,
): Promise<GuardedHttpResponse> {
  let current: URL;
  try {
    current = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL for ctx.http.fetch: ${rawUrl}`);
  }

  const impersonate = parseImpersonateProfile(options.impersonate);
  const allowPrivateNetworks = policy.allowPrivateNetworks === true;
  const allowProxyFakeIp = policy.allowProxyFakeIp === true;
  const maxBytes = Math.max(1, Math.floor(policy.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES));
  const followRedirects = options.followRedirects !== false;
  const maxRedirects = followRedirects
    ? Math.max(0, Math.floor(policy.maxRedirects ?? DEFAULT_MAX_REDIRECTS))
    : 0;

  const { timeoutMs } = resolveHttpTimeoutMs(options.timeoutMs, policy);
  const deadlineAt = Date.now() + timeoutMs;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;

  let method = (options.method ?? "GET").toUpperCase();
  let body: string | Uint8Array | undefined = options.body;
  let headers = options.headers;
  const collectedCookies: string[] = [];
  const setCookiesByHop: HttpSetCookieHop[] = [];

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (current.protocol !== "http:" && current.protocol !== "https:") {
      throw new Error(`Unsupported protocol '${current.protocol}' in ctx.http.fetch`);
    }

    const proxyTarget = await resolveEffectiveProxy(current, options.proxy, policy);
    let resolved: ResolvedHost | undefined;
    if (proxyTarget) {
      assertTargetHostAllowedForProxy(current.hostname, allowPrivateNetworks);
    } else {
      resolved = await resolveAndAssertAllowedHost(
        current.hostname,
        allowPrivateNetworks,
        allowProxyFakeIp,
      );
    }
    // 开启 impersonate 时在此分流：每跳仍由前置 resolveAndAssertAllowedHost 拦截私网/回环并禁用自动重定向，
    // 但 impit 走 Rust 内部解析器，不提供原生路径 createPinnedLookup 的严格 TCP 级 DNS Pinning。
    const remainingTimeoutMs = Math.max(1, deadlineAt - Date.now());
    const result = impersonate
      ? await impitTransport.requestOnce({
          url: current,
          method,
          headers,
          body,
          signal,
          maxBytes,
          browser: impersonate,
          proxy: proxyTarget?.proxy,
          timeoutMs: remainingTimeoutMs,
        })
      : await requestOnce(current, method, headers, body, signal, resolved, maxBytes, proxyTarget);
    if (result.setCookies.length > 0) {
      collectedCookies.push(...result.setCookies);
      setCookiesByHop.push({ url: current.href, cookies: result.setCookies });
    }
    if (result.truncated) {
      throw new ResponseTooLargeError(
        `Response body from ${current.origin}${current.pathname} exceeds maxResponseBytes (${maxBytes} bytes)`,
      );
    }

    const location = result.headers.location;
    if (!followRedirects || !REDIRECT_STATUS.has(result.status) || !location) {
      const isBytes = options.responseType === "bytes";
      return {
        status: result.status,
        ok: result.status >= 200 && result.status < 300,
        headers: result.headers,
        text: isBytes ? "" : result.body.toString("utf8"),
        ...(collectedCookies.length > 0 ? { setCookies: collectedCookies, setCookiesByHop } : {}),
        ...(isBytes
          ? {
              bytes: new Uint8Array(
                result.body.buffer,
                result.body.byteOffset,
                result.body.byteLength,
              ),
            }
          : {}),
        finalUrl: current.href,
      };
    }

    if (hop === maxRedirects) {
      throw new Error(`Too many redirects (${maxRedirects}) for ctx.http.fetch`);
    }

    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new Error(`Invalid redirect location for ctx.http.fetch: ${location}`);
    }
    if (next.origin !== current.origin) {
      headers = stripHeaders(headers, CROSS_ORIGIN_SENSITIVE_HEADERS);
    }
    // 与 fetch 语义对齐：303 以及 301/302 遇到非 GET/HEAD 时降级为 GET 并丢弃请求体
    if (
      result.status === 303 ||
      ((result.status === 301 || result.status === 302) && method !== "GET" && method !== "HEAD")
    ) {
      method = "GET";
      body = undefined;
      headers = stripHeaders(headers, new Set(["content-length", "content-type"]));
    }
    current = next;
  }

  throw new Error(`Too many redirects (${maxRedirects}) for ctx.http.fetch`);
}

/**
 * 带 SSRF 防护、响应体上限与可选自动重试的出站请求。
 *
 * - 仅允许 http/https；
 * - 解析主机名后校验所有解析结果，拒绝回环/私网/链路本地/组播等网段；
 * - 连接固定到已校验的 IP，防止 DNS rebinding；
 * - 每一跳重定向都会重新校验目标地址；
 * - 响应体流式读取，超过上限立即中止连接；
 * - 支持 `retries`（0~5）对网络异常、429 与 5xx 做指数退避重试。
 */
export async function performGuardedFetch(
  rawUrl: string,
  options: HttpRequestOptions = {},
  policy: GuardedFetchPolicy = {},
  externalSignal?: AbortSignal,
): Promise<GuardedHttpResponse> {
  const maxRetries = Math.max(0, Math.min(5, Math.floor(Number(options.retries ?? 0) || 0)));
  const baseDelayMs = Math.max(
    50,
    Math.min(10_000, Math.floor(Number(options.retryDelayMs ?? 500) || 500)),
  );

  let lastResponse: GuardedHttpResponse | undefined;
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      const delay = Math.min(10_000, baseDelayMs * 2 ** (attempt - 1));
      await sleepWithSignal(delay, externalSignal);
    }
    try {
      const res = await performGuardedFetchOnce(rawUrl, options, policy, externalSignal);
      if (attempt < maxRetries && isRetryableStatus(res.status)) {
        lastResponse = res;
        continue;
      }
      return res;
    } catch (err) {
      lastError = err;
      if (attempt >= maxRetries || !isRetryableError(err) || externalSignal?.aborted) {
        throw err;
      }
    }
  }

  if (lastResponse) {
    return lastResponse;
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export interface GuardedBinaryResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  body: Uint8Array;
}

/**
 * 与 `performGuardedFetch` 共用同一套 SSRF 防护、DNS 固定、逐跳重定向校验与响应体上限，
 * 返回原始二进制字节，供脚本市场拉取远程索引与 ZIP 包复用。
 */
export async function performGuardedBinaryFetch(
  rawUrl: string,
  options: HttpRequestOptions = {},
  policy: GuardedFetchPolicy = {},
  externalSignal?: AbortSignal,
): Promise<GuardedBinaryResponse> {
  let current: URL;
  try {
    current = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  const allowPrivateNetworks = policy.allowPrivateNetworks === true;
  const allowProxyFakeIp = policy.allowProxyFakeIp === true;
  const maxBytes = Math.max(1, Math.floor(policy.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES));
  const maxRedirects = Math.max(0, Math.floor(policy.maxRedirects ?? DEFAULT_MAX_REDIRECTS));

  const timeoutMs = Math.min(Math.max(Number(options.timeoutMs ?? 15_000) || 15_000, 100), 60_000);
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;

  let method = (options.method ?? "GET").toUpperCase();
  let body: string | Uint8Array | undefined = options.body;
  let headers = options.headers;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (current.protocol !== "http:" && current.protocol !== "https:") {
      throw new Error(`Unsupported protocol '${current.protocol}'`);
    }

    const proxyTarget = await resolveEffectiveProxy(current, options.proxy, policy);
    let resolved: ResolvedHost | undefined;
    if (proxyTarget) {
      assertTargetHostAllowedForProxy(current.hostname, allowPrivateNetworks);
    } else {
      resolved = await resolveAndAssertAllowedHost(
        current.hostname,
        allowPrivateNetworks,
        allowProxyFakeIp,
      );
    }
    const result = await requestOnce(
      current,
      method,
      headers,
      body,
      signal,
      resolved,
      maxBytes,
      proxyTarget,
    );
    if (result.truncated) {
      throw new ResponseTooLargeError(
        `Response body from ${current.origin}${current.pathname} exceeds max size (${maxBytes} bytes)`,
      );
    }

    const location = result.headers.location;
    if (!REDIRECT_STATUS.has(result.status) || !location) {
      return {
        status: result.status,
        ok: result.status >= 200 && result.status < 300,
        headers: result.headers,
        body: new Uint8Array(result.body.buffer, result.body.byteOffset, result.body.byteLength),
      };
    }

    if (hop === maxRedirects) {
      throw new Error(`Too many redirects (${maxRedirects})`);
    }

    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new Error(`Invalid redirect location: ${location}`);
    }
    if (next.origin !== current.origin) {
      headers = stripHeaders(headers, CROSS_ORIGIN_SENSITIVE_HEADERS);
    }
    if (
      result.status === 303 ||
      ((result.status === 301 || result.status === 302) && method !== "GET" && method !== "HEAD")
    ) {
      method = "GET";
      body = undefined;
      headers = stripHeaders(headers, new Set(["content-length", "content-type"]));
    }
    current = next;
  }

  throw new Error(`Too many redirects (${maxRedirects})`);
}

export { BlockedAddressError, InvalidImpersonateProfileError };
