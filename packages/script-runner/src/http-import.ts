import type { HttpImpersonateProfile, ScriptManifest, ScriptPermission } from "@pilot/script-sdk";

export type HttpImportFormat = "curl" | "har";
export type HttpImportFormatInput = "auto" | HttpImportFormat;
export type HttpImportScriptLanguage = "ts" | "js";

export type HttpImportCredentialKind = "cookie" | "authorization" | "header";

export interface HttpImportCredential {
  kind: HttpImportCredentialKind;
  /** 原始请求头名称（Cookie / Authorization / X-Api-Key 等）。 */
  headerName: string;
  /** 凭据所属主站 origin（用于跨域名 HAR 时按来源写入 CookieJar）。 */
  origin: string;
  /** 明文凭据值（仅保留在服务端内存或纯函数调用中，严禁直接返回前端或写入源码）。 */
  value: string;
  /** 脱敏后的预览字符串。 */
  maskedValue: string;
  /** 推荐的环境变量名（如 EXAMPLE_COOKIE / EXAMPLE_TOKEN）。 */
  suggestedEnvName: string;
}

export interface HttpImportMultipartField {
  name: string;
  value: string;
  isFile?: boolean;
  filename?: string;
  contentType?: string;
}

export interface ParsedHttpRequest {
  index: number;
  method: string;
  url: string;
  origin: string;
  hostname: string;
  pathname: string;
  headers: Record<string, string>;
  body?: string;
  contentType?: string;
  formFields?: Record<string, string>;
  multipartFields?: HttpImportMultipartField[];
  /** HAR 响应状态码（仅摘要展示，不保留响应体）。 */
  responseStatus?: number;
  /** HAR 响应 MIME 类型（仅用于降噪判断与展示）。 */
  responseMimeType?: string;
  /** 是否属于静态资源 / 预检 / 统计埋点等噪音请求。 */
  isNoise: boolean;
  noiseReason?: string;
  warnings: string[];
}

export interface ParsedHttpImport {
  format: HttpImportFormat;
  requests: ParsedHttpRequest[];
  totalCount: number;
  noiseCount: number;
  /** 主凭据（优先 Cookie，其次 Authorization，再次常见 Token Header）。 */
  primaryCredential?: HttpImportCredential;
  /** 全部提取到的去重敏感凭据列表。 */
  credentials: HttpImportCredential[];
  suggestedScriptId: string;
  suggestedName: string;
  suggestedEnvName?: string;
  suggestedImpersonate?: HttpImpersonateProfile;
  suggestedBaseUrl?: string;
  warnings: string[];
}

export interface ParseHttpImportOptions {
  format?: HttpImportFormatInput;
}

export interface GenerateHeadlessScriptOptions {
  /** 要生成的请求索引列表（对应 `ParsedHttpImport.requests[i].index`）；省略时默认取全部非噪音请求（最多 30 条）。 */
  selectedIndices?: readonly number[];
  scriptId?: string;
  name?: string;
  description?: string;
  envName?: string;
  /** 是否声明 `manifest.accountEnv`（true 时才生成 `markCurrent` 与 `env.status` 权限）。 */
  useAccountEnv?: boolean;
  /** TLS/HTTP2 指纹配置；传 `false` 或省略时走原生 Node 栈。 */
  impersonate?: HttpImpersonateProfile | false;
  /** 可选：响应体命中任一关键字即判定凭据失效（支持多关键字，命中后标记过期并返回 blocked）。 */
  authExpiredKeywords?: readonly string[];
  /** 可选：最终步骤响应体需命中至少一个关键字才判定业务成功（未命中按步骤失败处理）。 */
  successKeywords?: readonly string[];
  /** 生成脚本语言（默认 "ts"，输出 index.ts；"js" 输出纯 ESM JavaScript index.js）。 */
  language?: HttpImportScriptLanguage;
}

export interface GeneratedHeadlessScript {
  manifest: ScriptManifest;
  sourceCode: string;
  warnings: string[];
  selectedCount: number;
}

export const MAX_HTTP_IMPORT_RAW_BYTES = 10 * 1024 * 1024;
export const MAX_HTTP_IMPORT_SELECTED_REQUESTS = 30;

const DROP_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "proxy-connection",
  "keep-alive",
  "accept-encoding",
  "transfer-encoding",
  "upgrade-insecure-requests",
  "te",
  "priority",
  "dnt",
  "pragma",
  "cache-control",
]);

const SENSITIVE_HEADER_NAMES = new Set([
  "cookie",
  "authorization",
  "proxy-authorization",
  "x-auth-token",
  "x-access-token",
  "x-api-key",
  "api-key",
  "apikey",
  "x-token",
  "token",
  "x-csrf-token",
  "x-xsrf-token",
]);

const SENSITIVE_QUERY_OR_BODY_KEY_RE =
  /^(?:token|access_?token|refresh_?token|auth|auth_?token|api_?key|secret|client_?secret|private_?key|password|passwd|pwd|sign|signature|session|session_?id|sid|jwt)$/i;

/** cURL 中后跟单个值参数、在无头沙箱中可直接忽略（消费参数以免误判为 URL）的选项表。 */
const CURL_IGNORED_VALUE_OPTIONS = new Set([
  "-x",
  "--proxy",
  "-U",
  "--proxy-user",
  "-m",
  "--max-time",
  "--connect-timeout",
  "-o",
  "--output",
  "-D",
  "--dump-header",
  "-w",
  "--write-out",
  "--resolve",
  "--connect-to",
  "--cert",
  "--key",
  "--cacert",
  "--capath",
  "-C",
  "--continue-at",
  "--interface",
  "--limit-rate",
  "--retry",
  "--retry-delay",
  "--retry-max-time",
  "--max-redirs",
  "--unix-socket",
  "--abstract-unix-socket",
  "--dns-servers",
  "--doh-url",
  "-T",
  "--upload-file",
]);

export function isSensitiveHttpHeader(headerName: string): boolean {
  return SENSITIVE_HEADER_NAMES.has(headerName.trim().toLowerCase());
}

export function isSensitiveHttpParamKey(paramKey: string): boolean {
  return SENSITIVE_QUERY_OR_BODY_KEY_RE.test(paramKey.trim());
}

export type HttpImportDynamicParamKind = "timestamp" | "signature" | "nonce";

export interface HttpImportDynamicParamHint {
  location: "query" | "body" | "header";
  name: string;
  kind: HttpImportDynamicParamKind;
}

const DYNAMIC_TIMESTAMP_KEY_RE =
  /^(?:t|ts|time|timestamp|_t|_|_ts|req_?time|request_?time|client_?time|x-timestamp|x-time)$/i;
const DYNAMIC_SIGNATURE_KEY_RE =
  /^(?:sign|sig|signature|analysis|hmac|digest|checksum|mac|x-sign|x-signature|x-gorgon|x-khronos|x-bogus|a_bogus|mstoken|_signature)$/i;
const DYNAMIC_NONCE_KEY_RE =
  /^(?:(?:x[-_])?(?:req(?:uest)?[-_])?nonce|req_?id|request_?id|trace_?id|uuid|x-request-id)$/i;
const UNIX_TIMESTAMP_VALUE_RE = /^(?:1[5-9]\d{8}|2[0-1]\d{8}|1[5-9]\d{11}|2[0-1]\d{11})$/;

function classifyDynamicParam(key: string, value: string): HttpImportDynamicParamKind | undefined {
  const k = key.trim();
  const v = value.trim();
  if (!k || !v) return undefined;
  if (DYNAMIC_SIGNATURE_KEY_RE.test(k)) return "signature";
  if (DYNAMIC_NONCE_KEY_RE.test(k)) return "nonce";
  if (UNIX_TIMESTAMP_VALUE_RE.test(v)) return "timestamp";
  if (DYNAMIC_TIMESTAMP_KEY_RE.test(k) && /^\d{9,14}$/.test(v)) return "timestamp";
  return undefined;
}

export function detectDynamicHttpParams(req: ParsedHttpRequest): HttpImportDynamicParamHint[] {
  const out: HttpImportDynamicParamHint[] = [];
  const seen = new Set<string>();
  const push = (location: HttpImportDynamicParamHint["location"], name: string, value: string) => {
    if (out.length >= 10) return;
    const kind = classifyDynamicParam(name, value);
    if (!kind) return;
    const dedupe = `${location}:${name.toLowerCase()}`;
    if (seen.has(dedupe)) return;
    seen.add(dedupe);
    out.push({ location, name, kind });
  };

  try {
    const parsedUrl = new URL(req.url);
    for (const [k, v] of parsedUrl.searchParams.entries()) {
      push("query", k, v);
    }
  } catch {
    // ignore malformed URL
  }

  for (const [k, v] of Object.entries(req.headers)) {
    if (isSensitiveHttpHeader(k)) continue;
    push("header", k, v);
  }

  if (req.formFields) {
    for (const [k, v] of Object.entries(req.formFields)) {
      push("body", k, v);
    }
  }
  if (req.body && !req.body.startsWith("__TODO_FILE__:")) {
    const trimmed = req.body.trim();
    if (trimmed.startsWith("{")) {
      try {
        const obj = JSON.parse(trimmed);
        if (obj && typeof obj === "object" && !Array.isArray(obj)) {
          for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
            if (typeof v === "string" || typeof v === "number") {
              push("body", k, String(v));
            }
          }
        }
      } catch {
        // ignore non-JSON body
      }
    }
  }
  return out;
}

function normalizeAssertionKeywords(keywords?: readonly string[]): string[] {
  if (!keywords || keywords.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of keywords) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed.slice(0, 120));
    if (out.length >= 10) break;
  }
  return out;
}

export function formatHttpImportLabel(format: HttpImportFormat): string {
  return format === "curl" ? "cURL" : "HAR";
}

const STATIC_EXT_RE =
  /\.(?:js|mjs|cjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|bmp|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|ogg|m3u8|ts|wasm)(?:$|\?)/i;

const STATIC_MIME_PREFIXES = [
  "image/",
  "font/",
  "audio/",
  "video/",
  "text/css",
  "text/javascript",
  "application/javascript",
  "application/x-javascript",
  "application/font-",
  "application/wasm",
];

const ANALYTICS_HOST_PATTERNS = [
  /(?:^|\.)google-analytics\.com$/i,
  /(?:^|\.)googletagmanager\.com$/i,
  /(?:^|\.)doubleclick\.net$/i,
  /(?:^|\.)googlesyndication\.com$/i,
  /(?:^|\.)sentry\.io$/i,
  /(?:^|\.)hm\.baidu\.com$/i,
  /(?:^|\.)cnzz\.com$/i,
  /(?:^|\.)clarity\.ms$/i,
  /(?:^|\.)hotjar\.com$/i,
  /(?:^|\.)mixpanel\.com$/i,
  /(?:^|\.)amplitude\.com$/i,
  /(?:^|\.)segment\.io$/i,
  /(?:^|\.)segment\.com$/i,
  /(?:^|\.)datadoghq\.com$/i,
];

export function maskHttpImportSecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) {
    return "•".repeat(Math.min(trimmed.length, 6));
  }
  return `${trimmed.slice(0, 4)}${"•".repeat(6)}${trimmed.slice(-4)}`;
}

function classifyNoise(
  method: string,
  url: URL,
  resourceType?: string,
  responseMimeType?: string,
): { isNoise: boolean; reason?: string } {
  if (method.toUpperCase() === "OPTIONS") {
    return { isNoise: true, reason: "preflight" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { isNoise: true, reason: "non-http" };
  }
  const rt = (resourceType ?? "").trim().toLowerCase();
  if (
    rt === "image" ||
    rt === "stylesheet" ||
    rt === "script" ||
    rt === "font" ||
    rt === "media" ||
    rt === "manifest" ||
    rt === "preflight"
  ) {
    return { isNoise: true, reason: `static:${rt}` };
  }
  const mime = (responseMimeType ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (mime && STATIC_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix))) {
    return { isNoise: true, reason: `mime:${mime}` };
  }
  if (STATIC_EXT_RE.test(url.pathname)) {
    return { isNoise: true, reason: "static-ext" };
  }
  if (ANALYTICS_HOST_PATTERNS.some((re) => re.test(url.hostname))) {
    return { isNoise: true, reason: "analytics" };
  }
  return { isNoise: false };
}

function inferImpersonateFromUserAgent(ua: string | undefined): HttpImpersonateProfile | undefined {
  if (!ua) return undefined;
  const lower = ua.toLowerCase();
  if (lower.includes("okhttp")) return "okhttp";
  if ((lower.includes("iphone") || lower.includes("ipad")) && lower.includes("safari")) {
    return "ios18";
  }
  if (lower.includes("firefox/")) return "firefox";
  if (lower.includes("chrome/") || lower.includes("chromium/") || lower.includes("edg/")) {
    return "chrome";
  }
  return undefined;
}

function slugifyHost(hostname: string): string {
  const parts = hostname
    .toLowerCase()
    .replace(/^www\./, "")
    .split(".")
    .filter(Boolean);
  const last = parts.at(-1) ?? "";
  const secondLast = parts.at(-2) ?? "";
  const core =
    parts.length >= 2 && /^(?:com|net|org|io|cn|co|app|dev|me|tv|cc|gov|edu)$/i.test(last)
      ? parts.length >= 3 && /^(?:com|net|org|gov|edu|co)$/i.test(secondLast)
        ? (parts.at(-3) ?? parts[0] ?? "service")
        : (parts.at(-2) ?? parts[0] ?? "service")
      : (parts[0] ?? "service");
  return core.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "service";
}

function deriveEnvName(
  hostname: string,
  kind: HttpImportCredentialKind,
  headerName: string,
): string {
  const prefix = slugifyHost(hostname).toUpperCase();
  const suffix =
    kind === "cookie" ? "COOKIE" : headerName.toLowerCase().includes("key") ? "API_KEY" : "TOKEN";
  const candidate = `${prefix}_${suffix}`.replace(/[^A-Z0-9_]/g, "_").replace(/^_+/, "");
  return /^[A-Z_]/.test(candidate) ? candidate.slice(0, 64) : `HTTP_${candidate}`.slice(0, 64);
}

function deriveScriptIdAndName(requests: readonly ParsedHttpRequest[]): {
  scriptId: string;
  name: string;
} {
  const primary = requests.find((r) => !r.isNoise) ?? requests[0];
  if (!primary) {
    return { scriptId: "custom.http_import", name: "Imported HTTP Script" };
  }
  const hostSlug = slugifyHost(primary.hostname);
  const pathSegments = primary.pathname
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !/^\d+$/.test(s) && !/^v\d+$/i.test(s));
  const lastSeg = (pathSegments.at(-1) ?? "task")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const idBody = lastSeg ? `${hostSlug}_${lastSeg}` : hostSlug;
  const scriptId = `custom.${idBody.slice(0, 48)}`;
  const displayHost = primary.hostname.replace(/^www\./i, "");
  const name = pathSegments.at(-1)
    ? `${displayHost} (${pathSegments.at(-1)})`
    : `${displayHost} HTTP Task`;
  return { scriptId, name };
}

function decodeAnsiCString(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== "\\" || i + 1 >= raw.length) {
      out += ch;
      continue;
    }
    const next = raw[i + 1];
    if (next === "n") {
      out += "\n";
      i += 1;
    } else if (next === "r") {
      out += "\r";
      i += 1;
    } else if (next === "t") {
      out += "\t";
      i += 1;
    } else if (next === "\\" || next === "'" || next === '"') {
      out += next;
      i += 1;
    } else if (
      next === "x" &&
      i + 3 < raw.length &&
      /^[0-9a-fA-F]{2}$/.test(raw.slice(i + 2, i + 4))
    ) {
      out += String.fromCharCode(Number.parseInt(raw.slice(i + 2, i + 4), 16));
      i += 3;
    } else if (
      next === "u" &&
      i + 5 < raw.length &&
      /^[0-9a-fA-F]{4}$/.test(raw.slice(i + 2, i + 6))
    ) {
      out += String.fromCharCode(Number.parseInt(raw.slice(i + 2, i + 6), 16));
      i += 5;
    } else {
      out += next;
      i += 1;
    }
  }
  return out;
}

/**
 * 将粘贴的一条或多条 cURL（兼容 Bash/POSIX、ANSI-C `$'...'` 与 Windows cmd `^` 转义）
 * 拆分为独立的 token 数组。
 */
function tokenizeCurlCommands(rawInput: string): string[][] {
  const normalized = rawInput
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    // Unix 反斜杠续行
    .replace(/\\\n[ \t]*/g, " ")
    // Windows cmd ^ 续行（含 ^" / ^& 等转义在词法层处理）
    .replace(/\^\n[ \t]*/g, " ");

  const commands: string[][] = [];
  let current: string[] = [];
  let buf = "";
  let inToken = false;
  let mode: "none" | "single" | "double" | "cmd-double" | "ansi" = "none";

  const flushToken = () => {
    if (inToken) {
      current.push(buf);
      buf = "";
      inToken = false;
    }
  };

  const flushCommand = () => {
    flushToken();
    if (current.length > 0) {
      commands.push(current);
      current = [];
    }
  };

  let ansiStart = 0;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i] ?? "";

    if (mode === "single") {
      if (ch === "'") {
        mode = "none";
      } else {
        buf += ch;
      }
      continue;
    }

    if (mode === "ansi") {
      if (ch === "\\" && i + 1 < normalized.length) {
        i += 1;
        continue;
      }
      if (ch === "'") {
        buf += decodeAnsiCString(normalized.slice(ansiStart, i));
        mode = "none";
      }
      continue;
    }

    if (mode === "cmd-double") {
      // Chrome DevTools Copy as cURL (cmd): ^"...^"，内部 ^\^" 表示字面量 "，^& 等表示转义字符
      if (
        ch === "^" &&
        normalized[i + 1] === "\\" &&
        normalized[i + 2] === "^" &&
        normalized[i + 3] === '"'
      ) {
        buf += '"';
        i += 3;
      } else if (ch === "^" && normalized[i + 1] === '"') {
        mode = "none";
        i += 1;
      } else if (ch === "^" && i + 1 < normalized.length) {
        buf += normalized[i + 1] ?? "";
        i += 1;
      } else {
        buf += ch;
      }
      continue;
    }

    if (mode === "double") {
      if (ch === '"') {
        mode = "none";
      } else if (ch === "\\" && i + 1 < normalized.length) {
        const next = normalized[i + 1] ?? "";
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          buf += next;
          i += 1;
        } else {
          buf += ch;
        }
      } else if (ch === "^" && i + 1 < normalized.length && normalized[i + 1] === '"') {
        // Windows cmd 内部 ^" 转义
        buf += '"';
        i += 1;
      } else {
        buf += ch;
      }
      continue;
    }

    // mode === "none"
    if (ch === "\n" || ch === ";") {
      flushCommand();
      continue;
    }
    if (ch === " " || ch === "\t") {
      flushToken();
      continue;
    }
    if (ch === "$" && normalized[i + 1] === "'") {
      inToken = true;
      mode = "ansi";
      ansiStart = i + 2;
      i += 1;
      continue;
    }
    if (ch === "'") {
      inToken = true;
      mode = "single";
      continue;
    }
    if (ch === '"') {
      inToken = true;
      mode = "double";
      continue;
    }
    if (ch === "^" && normalized[i + 1] === '"') {
      inToken = true;
      mode = "cmd-double";
      i += 1;
      continue;
    }
    if (ch === "\\" && i + 1 < normalized.length) {
      inToken = true;
      buf += normalized[i + 1] ?? "";
      i += 1;
      continue;
    }
    if (ch === "^" && i + 1 < normalized.length) {
      // Windows cmd 行内 ^ 转义（如 ^& ^% ^^）
      inToken = true;
      buf += normalized[i + 1] ?? "";
      i += 1;
      continue;
    }
    inToken = true;
    buf += ch;
  }

  if (mode === "ansi") {
    buf += decodeAnsiCString(normalized.slice(ansiStart));
  }
  flushCommand();

  // 过滤非 curl 行（例如用户粘贴时带入的注释行）
  return commands.filter((tokens) => {
    const first = tokens[0]?.replace(/^.*\//, "").toLowerCase();
    return first === "curl" || first === "curl.exe";
  });
}

function parseUrlEncodedFields(body: string): Record<string, string> | undefined {
  if (!body?.includes("=")) return undefined;
  const params = new URLSearchParams(body);
  const fields: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of params.entries()) {
    // 重复键不降级为对象，保留原始 body
    if (k in fields) return undefined;
    fields[k] = v;
    count += 1;
  }
  return count > 0 ? fields : undefined;
}

function parseSingleCurl(tokens: readonly string[], index: number): ParsedHttpRequest {
  let method: string | undefined;
  let rawUrl: string | undefined;
  const headers: Record<string, string> = {};
  const cookies: string[] = [];
  const dataParts: string[] = [];
  const multipartFields: HttpImportMultipartField[] = [];
  let useGet = false;
  const warnings: string[] = [];

  const setHeader = (name: string, value: string) => {
    const cleanName = name.trim();
    if (!cleanName) return;
    const lower = cleanName.toLowerCase();
    if (lower === "cookie") {
      if (value.trim()) cookies.push(value.trim());
      return;
    }
    headers[cleanName] = value.trim();
  };

  for (let i = 1; i < tokens.length; i++) {
    const rawTok = tokens[i] ?? "";
    let tok = rawTok;
    let inlineVal: string | undefined;
    if (rawTok.startsWith("--") && rawTok.includes("=")) {
      const eqIdx = rawTok.indexOf("=");
      tok = rawTok.slice(0, eqIdx);
      inlineVal = rawTok.slice(eqIdx + 1);
    }
    const takeValue = (): string | undefined => {
      if (inlineVal !== undefined) return inlineVal;
      if (i + 1 < tokens.length) {
        i += 1;
        return tokens[i];
      }
      return undefined;
    };

    if (tok === "-X" || tok === "--request") {
      const val = takeValue();
      if (val) method = val.toUpperCase();
    } else if (tok.startsWith("-X") && tok.length > 2) {
      method = tok.slice(2).toUpperCase();
    } else if (tok === "-I" || tok === "--head") {
      method = "HEAD";
    } else if (tok === "--url") {
      const val = takeValue();
      if (val) rawUrl = val;
    } else if (tok === "-H" || tok === "--header") {
      const val = takeValue();
      if (val) {
        const colonIdx = val.indexOf(":");
        if (colonIdx > 0) {
          setHeader(val.slice(0, colonIdx), val.slice(colonIdx + 1));
        }
      }
    } else if (tok === "-b" || tok === "--cookie") {
      const val = takeValue();
      if (val) {
        if (!val.includes("=")) {
          warnings.push(
            `cURL option '${tok} ${val}' references a local cookie file which is unavailable in the headless sandbox; supply cookies via ctx.env instead.`,
          );
        } else {
          cookies.push(val.trim());
        }
      }
    } else if (tok === "-c" || tok === "--cookie-jar") {
      const val = takeValue();
      warnings.push(
        `cURL option '${tok}${val ? ` ${val}` : ""}' writes a local cookie jar file which is ignored; createSession() manages cookies in memory automatically.`,
      );
    } else if (tok === "--oauth2-bearer") {
      const val = takeValue();
      if (val) headers.Authorization = `Bearer ${val}`;
    } else if (
      tok === "-d" ||
      tok === "--data" ||
      tok === "--data-raw" ||
      tok === "--data-binary" ||
      tok === "--data-ascii" ||
      tok === "--data-urlencode"
    ) {
      const val = takeValue();
      if (val !== undefined) {
        if (tok !== "--data-raw" && val.startsWith("@")) {
          warnings.push(
            `cURL option '${tok} ${val}' reads a local file which is unavailable in the headless sandbox; replace the request body placeholder manually.`,
          );
          dataParts.push(`__TODO_FILE__:${val.slice(1)}`);
        } else if (tok === "--data-urlencode") {
          const eq = val.indexOf("=");
          if (eq >= 0) {
            dataParts.push(
              `${encodeURIComponent(val.slice(0, eq))}=${encodeURIComponent(val.slice(eq + 1))}`,
            );
          } else {
            dataParts.push(encodeURIComponent(val));
          }
        } else {
          dataParts.push(val);
        }
      }
    } else if (tok === "-F" || tok === "--form" || tok === "--form-string") {
      const val = takeValue();
      if (val) {
        const eq = val.indexOf("=");
        if (eq > 0) {
          const name = val.slice(0, eq).trim();
          const rawVal = val.slice(eq + 1);
          if (tok !== "--form-string" && (rawVal.startsWith("@") || rawVal.startsWith("<"))) {
            const fileRef = rawVal.slice(1).split(";")[0] ?? "file";
            warnings.push(
              `Multipart field '${name}' references local file '${fileRef}'; replace the Uint8Array placeholder manually.`,
            );
            multipartFields.push({
              name,
              value: fileRef,
              isFile: true,
              filename: fileRef.split(/[/\\]/).at(-1) || "upload.bin",
            });
          } else {
            multipartFields.push({ name, value: rawVal });
          }
        }
      }
    } else if (tok === "-G" || tok === "--get") {
      useGet = true;
    } else if (tok === "-u" || tok === "--user") {
      const val = takeValue();
      if (val) {
        headers.Authorization = `Basic ${Buffer.from(val, "utf8").toString("base64")}`;
      }
    } else if (tok === "-A" || tok === "--user-agent") {
      const val = takeValue();
      if (val) headers["User-Agent"] = val;
    } else if (tok === "-e" || tok === "--referer") {
      const val = takeValue();
      if (val) headers.Referer = val;
    } else if (tok === "-k" || tok === "--insecure") {
      warnings.push(
        "cURL '-k/--insecure' is ignored: Pilotlight enforces TLS certificate validation.",
      );
    } else if (
      tok === "-L" ||
      tok === "--location" ||
      tok === "--compressed" ||
      tok === "--http1.1" ||
      tok === "--http2" ||
      tok === "-s" ||
      tok === "--silent" ||
      tok === "-S" ||
      tok === "--show-error" ||
      tok === "-i" ||
      tok === "--include" ||
      tok === "-v" ||
      tok === "--verbose" ||
      tok === "--globoff" ||
      tok === "-g"
    ) {
      // 安全忽略的传输/显示开关
    } else if (CURL_IGNORED_VALUE_OPTIONS.has(tok)) {
      takeValue();
    } else if (!rawTok.startsWith("-") && !rawUrl) {
      rawUrl = rawTok;
    }
  }

  if (!rawUrl) {
    throw new Error(`cURL command #${index + 1} is missing a target URL`);
  }

  const normalizedUrlStr = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(normalizedUrlStr);
  } catch {
    throw new Error(`Invalid URL in cURL command #${index + 1}: ${rawUrl}`);
  }

  if (cookies.length > 0) {
    headers.Cookie = cookies.join("; ");
  }

  let body: string | undefined;
  if (useGet) {
    if (dataParts.length > 0) {
      const extra = new URLSearchParams(dataParts.join("&"));
      for (const [k, v] of extra.entries()) {
        parsedUrl.searchParams.append(k, v);
      }
    }
    method = method ?? "GET";
  } else if (multipartFields.length > 0) {
    method = method ?? "POST";
  } else if (dataParts.length > 0) {
    body = dataParts.join("&");
    method = method ?? "POST";
  } else {
    method = method ?? "GET";
  }

  const contentTypeEntry = Object.entries(headers).find(
    ([k]) => k.toLowerCase() === "content-type",
  );
  const contentType = contentTypeEntry?.[1]?.split(";", 1)[0]?.trim().toLowerCase();

  let formFields: Record<string, string> | undefined;
  if (
    body !== undefined &&
    !body.startsWith("__TODO_FILE__:") &&
    (contentType === "application/x-www-form-urlencoded" ||
      (!contentType && !body.trim().startsWith("{") && !body.trim().startsWith("[")))
  ) {
    formFields = parseUrlEncodedFields(body);
  }

  const noise = classifyNoise(method, parsedUrl);

  return {
    index,
    method,
    url: parsedUrl.href,
    origin: parsedUrl.origin,
    hostname: parsedUrl.hostname,
    pathname: parsedUrl.pathname,
    headers,
    ...(body !== undefined ? { body } : {}),
    ...(contentType ? { contentType } : {}),
    ...(formFields ? { formFields } : {}),
    ...(multipartFields.length > 0 ? { multipartFields } : {}),
    isNoise: noise.isNoise,
    ...(noise.reason ? { noiseReason: noise.reason } : {}),
    warnings,
  };
}

interface RawHarEntry {
  _resourceType?: string;
  request?: {
    method?: string;
    url?: string;
    headers?: Array<{ name?: string; value?: string }>;
    cookies?: Array<{ name?: string; value?: string }>;
    postData?: {
      mimeType?: string;
      text?: string;
      params?: Array<{ name?: string; value?: string; fileName?: string; contentType?: string }>;
    };
  };
  response?: {
    status?: number;
    content?: {
      mimeType?: string;
    };
  };
}

function parseHarDocument(raw: string): ParsedHttpRequest[] {
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid HAR JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  const entries = (doc as { log?: { entries?: unknown } } | null)?.log?.entries;
  if (!Array.isArray(entries)) {
    throw new Error("Invalid HAR format: missing log.entries[] array");
  }

  const requests: ParsedHttpRequest[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] as RawHarEntry | null | undefined;
    const req = entry?.request;
    if (!req || typeof req.url !== "string" || !req.url.trim()) continue;

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url.trim());
    } catch {
      continue;
    }

    const method = (req.method ?? "GET").toUpperCase();
    const headers: Record<string, string> = {};
    const cookieParts: string[] = [];

    if (Array.isArray(req.headers)) {
      for (const h of req.headers) {
        if (!h || typeof h.name !== "string" || typeof h.value !== "string") continue;
        const name = h.name.trim();
        if (!name || name.startsWith(":")) continue;
        if (name.toLowerCase() === "cookie") {
          if (h.value.trim()) cookieParts.push(h.value.trim());
        } else {
          headers[name] = h.value;
        }
      }
    }
    if (cookieParts.length === 0 && Array.isArray(req.cookies) && req.cookies.length > 0) {
      const serialized = req.cookies
        .filter((c) => c && typeof c.name === "string" && c.name.trim())
        .map((c) => `${c.name}=${c.value ?? ""}`)
        .join("; ");
      if (serialized) cookieParts.push(serialized);
    }
    if (cookieParts.length > 0) {
      headers.Cookie = cookieParts.join("; ");
    }

    const warnings: string[] = [];
    let body: string | undefined;
    let formFields: Record<string, string> | undefined;
    let multipartFields: HttpImportMultipartField[] | undefined;

    const postData = req.postData;
    const contentTypeRaw =
      postData?.mimeType ||
      Object.entries(headers).find(([k]) => k.toLowerCase() === "content-type")?.[1];
    const contentType = contentTypeRaw?.split(";", 1)[0]?.trim().toLowerCase();

    if (postData) {
      if (contentType === "multipart/form-data" && Array.isArray(postData.params)) {
        multipartFields = postData.params
          .filter(
            (p): p is { name: string; value?: string; fileName?: string; contentType?: string } =>
              Boolean(p && typeof p.name === "string"),
          )
          .map((p) => {
            const isFile = Boolean(p.fileName);
            if (isFile) {
              warnings.push(
                `HAR multipart field '${p.name}' references file '${p.fileName}'; replace the Uint8Array placeholder manually.`,
              );
            }
            return {
              name: p.name,
              value: p.value ?? "",
              ...(isFile ? { isFile: true, filename: p.fileName } : {}),
              ...(p.contentType ? { contentType: p.contentType } : {}),
            };
          });
      } else if (
        contentType === "application/x-www-form-urlencoded" &&
        Array.isArray(postData.params) &&
        postData.params.length > 0
      ) {
        const fields: Record<string, string> = {};
        let dup = false;
        for (const p of postData.params) {
          if (!p || typeof p.name !== "string") continue;
          if (p.name in fields) {
            dup = true;
            break;
          }
          fields[p.name] = p.value ?? "";
        }
        if (!dup && Object.keys(fields).length > 0) {
          formFields = fields;
        }
        body = postData.text;
      } else if (typeof postData.text === "string" && postData.text.length > 0) {
        body = postData.text;
        if (contentType === "application/x-www-form-urlencoded") {
          formFields = parseUrlEncodedFields(body);
        }
      }
    }

    // 绝不读取或保留 entry.response.content.text，仅读取状态码和 MIME 类型
    const responseStatus =
      typeof entry?.response?.status === "number" ? entry.response.status : undefined;
    const responseMimeType =
      typeof entry?.response?.content?.mimeType === "string"
        ? entry.response.content.mimeType
        : undefined;

    const noise = classifyNoise(method, parsedUrl, entry?._resourceType, responseMimeType);

    requests.push({
      index: requests.length,
      method,
      url: parsedUrl.href,
      origin: parsedUrl.origin,
      hostname: parsedUrl.hostname,
      pathname: parsedUrl.pathname,
      headers,
      ...(body !== undefined ? { body } : {}),
      ...(contentType ? { contentType } : {}),
      ...(formFields ? { formFields } : {}),
      ...(multipartFields && multipartFields.length > 0 ? { multipartFields } : {}),
      ...(responseStatus !== undefined ? { responseStatus } : {}),
      ...(responseMimeType ? { responseMimeType } : {}),
      isNoise: noise.isNoise,
      ...(noise.reason ? { noiseReason: noise.reason } : {}),
      warnings,
    });
  }

  return requests;
}

export function extractHttpImportCredentials(
  requests: readonly ParsedHttpRequest[],
): HttpImportCredential[] {
  const seen = new Set<string>();
  const out: HttpImportCredential[] = [];

  for (const req of requests) {
    for (const [headerName, rawVal] of Object.entries(req.headers)) {
      const lower = headerName.toLowerCase();
      const val = rawVal.trim();
      if (!val || !SENSITIVE_HEADER_NAMES.has(lower)) continue;
      const dedupeKey = `${lower}\0${val}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const kind: HttpImportCredentialKind =
        lower === "cookie" ? "cookie" : lower === "authorization" ? "authorization" : "header";
      out.push({
        kind,
        headerName:
          lower === "cookie" ? "Cookie" : lower === "authorization" ? "Authorization" : headerName,
        origin: req.origin,
        value: val,
        maskedValue: maskHttpImportSecret(val),
        suggestedEnvName: deriveEnvName(req.hostname, kind, headerName),
      });
    }
  }

  // 排序：Cookie 优先，其次 Authorization，其次其他认证头
  const rank = (k: HttpImportCredentialKind) =>
    k === "cookie" ? 0 : k === "authorization" ? 1 : 2;
  out.sort((a, b) => rank(a.kind) - rank(b.kind));
  return out;
}

export function selectHttpImportRequests(
  parsed: ParsedHttpImport,
  selectedIndices?: readonly number[],
): { selected: ParsedHttpRequest[]; truncated: boolean; requestedCount: number } {
  let selected: ParsedHttpRequest[];
  if (selectedIndices && selectedIndices.length > 0) {
    const byIndex = new Map(parsed.requests.map((r) => [r.index, r]));
    selected = selectedIndices
      .map((idx) => byIndex.get(idx))
      .filter((r): r is ParsedHttpRequest => Boolean(r));
  } else {
    const nonNoise = parsed.requests.filter((r) => !r.isNoise);
    selected = nonNoise.length > 0 ? nonNoise : parsed.requests;
  }
  const requestedCount = selected.length;
  const truncated = selected.length > MAX_HTTP_IMPORT_SELECTED_REQUESTS;
  if (truncated) {
    selected = selected.slice(0, MAX_HTTP_IMPORT_SELECTED_REQUESTS);
  }
  return { selected, truncated, requestedCount };
}

export function parseHttpImport(
  raw: string,
  options: ParseHttpImportOptions = {},
): ParsedHttpImport {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error("Input must be a non-empty cURL command or HAR JSON document");
  }
  if (Buffer.byteLength(raw, "utf8") > MAX_HTTP_IMPORT_RAW_BYTES) {
    throw new Error(
      `Import payload exceeds maximum size (${Math.round(MAX_HTTP_IMPORT_RAW_BYTES / (1024 * 1024))} MB)`,
    );
  }

  const trimmed = raw.trim();
  const requestedFormat = options.format ?? "auto";
  let format: HttpImportFormat;
  if (requestedFormat === "har" || requestedFormat === "curl") {
    format = requestedFormat;
  } else {
    format = trimmed.startsWith("{") ? "har" : "curl";
  }

  let requests: ParsedHttpRequest[];
  if (format === "har") {
    requests = parseHarDocument(trimmed);
  } else {
    const commandList = tokenizeCurlCommands(trimmed);
    if (commandList.length === 0) {
      throw new Error("No valid 'curl' command found in input");
    }
    requests = commandList.map((tokens, idx) => parseSingleCurl(tokens, idx));
  }

  if (requests.length === 0) {
    throw new Error(`No HTTP requests found in ${formatHttpImportLabel(format)} input`);
  }

  const nonNoise = requests.filter((r) => !r.isNoise);
  const effective = nonNoise.length > 0 ? nonNoise : requests;
  const credentials = extractHttpImportCredentials(effective);
  const primaryCredential = credentials[0];
  const { scriptId, name } = deriveScriptIdAndName(effective);

  const origins = new Set(effective.map((r) => r.origin));
  const suggestedBaseUrl = origins.size === 1 ? effective[0]?.origin : undefined;

  let suggestedImpersonate: HttpImpersonateProfile | undefined;
  for (const r of effective) {
    const ua = Object.entries(r.headers).find(([k]) => k.toLowerCase() === "user-agent")?.[1];
    const detected = inferImpersonateFromUserAgent(ua);
    if (detected) {
      suggestedImpersonate = detected;
      break;
    }
  }

  const warnings: string[] = [];
  for (const r of effective) {
    warnings.push(...r.warnings);
  }

  return {
    format,
    requests,
    totalCount: requests.length,
    noiseCount: requests.length - nonNoise.length,
    ...(primaryCredential ? { primaryCredential } : {}),
    credentials,
    suggestedScriptId: scriptId,
    suggestedName: name,
    ...(primaryCredential ? { suggestedEnvName: primaryCredential.suggestedEnvName } : {}),
    ...(suggestedImpersonate ? { suggestedImpersonate } : {}),
    ...(suggestedBaseUrl ? { suggestedBaseUrl } : {}),
    warnings: Array.from(new Set(warnings)),
  };
}

function shouldDropHeader(lowerName: string, useImpersonate: boolean): boolean {
  if (lowerName.startsWith(":")) return true;
  if (DROP_HEADERS.has(lowerName)) return true;
  if (lowerName.startsWith("sec-fetch-")) return true;
  if (lowerName.startsWith("sec-ch-ua")) return true;
  if (useImpersonate && lowerName === "user-agent") return true;
  return false;
}

function cleanRequestHeaders(
  req: ParsedHttpRequest,
  useImpersonate: boolean,
  primaryCredential?: HttpImportCredential,
  secondarySensitiveHeaders?: Set<string>,
  secondaryCookieOrigins?: Set<string>,
): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [key, val] of Object.entries(req.headers)) {
    const lower = key.toLowerCase();
    if (shouldDropHeader(lower, useImpersonate)) continue;
    // Cookie 走 CookieJar（createSession.cookies / session.setCookie），绝不写入 headers
    if (lower === "cookie") {
      if (
        val.trim() &&
        (primaryCredential?.kind !== "cookie" || req.origin !== primaryCredential.origin)
      ) {
        secondaryCookieOrigins?.add(req.origin);
      }
      continue;
    }
    // 主凭据如果是 Authorization / 自定义头，会在运行时通过 ctx.env.get() 注入，不硬编码
    if (primaryCredential && lower === primaryCredential.headerName.toLowerCase()) continue;
    if (SENSITIVE_HEADER_NAMES.has(lower)) {
      secondarySensitiveHeaders?.add(key);
      continue;
    }
    cleaned[key] = val;
  }
  return cleaned;
}

function collectSensitiveQueryAndBodyKeys(req: ParsedHttpRequest, out: Set<string>): void {
  try {
    const parsedUrl = new URL(req.url);
    for (const [k, v] of parsedUrl.searchParams.entries()) {
      if (v.trim() && SENSITIVE_QUERY_OR_BODY_KEY_RE.test(k.trim())) {
        out.add(`query:${k.trim()}`);
      }
    }
  } catch {
    // ignore malformed URL
  }
  if (req.formFields) {
    for (const [k, v] of Object.entries(req.formFields)) {
      if (v.trim() && SENSITIVE_QUERY_OR_BODY_KEY_RE.test(k.trim())) {
        out.add(`body:${k.trim()}`);
      }
    }
  }
  if (req.body && !req.body.startsWith("__TODO_FILE__:")) {
    const trimmed = req.body.trim();
    if (trimmed.startsWith("{")) {
      try {
        const obj = JSON.parse(trimmed);
        if (obj && typeof obj === "object" && !Array.isArray(obj)) {
          for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
            if (
              typeof v === "string" &&
              v.trim() &&
              SENSITIVE_QUERY_OR_BODY_KEY_RE.test(k.trim())
            ) {
              out.add(`body:${k.trim()}`);
            }
          }
        }
      } catch {
        // ignore non-JSON body
      }
    }
  }
}

function formatObjectLiteral(
  obj: Record<string, string>,
  indent: string,
  rawExprEntries?: ReadonlyArray<readonly [string, string]>,
): string {
  const entries = Object.entries(obj).map(
    ([k, v]) => `${indent}  ${JSON.stringify(k)}: ${JSON.stringify(v)},`,
  );
  if (rawExprEntries) {
    for (const [k, expr] of rawExprEntries) {
      entries.push(`${indent}  ${JSON.stringify(k)}: ${expr},`);
    }
  }
  if (entries.length === 0) return "{}";
  return `{\n${entries.join("\n")}\n${indent}}`;
}

function buildStepTitle(req: ParsedHttpRequest, stepNum: number): string {
  const shortPath = req.pathname.length > 48 ? `${req.pathname.slice(0, 45)}...` : req.pathname;
  return `Step ${stepNum}: ${req.method} ${shortPath || "/"}`;
}

export function generateHeadlessScript(
  parsed: ParsedHttpImport,
  options: GenerateHeadlessScriptOptions = {},
): GeneratedHeadlessScript {
  const warnings = [...parsed.warnings];

  const selection = selectHttpImportRequests(parsed, options.selectedIndices);
  const selected = selection.selected;

  if (selected.length === 0) {
    throw new Error("At least one HTTP request must be selected to generate a script");
  }
  if (selection.truncated) {
    warnings.push(
      `Selected ${selection.requestedCount} requests; truncated to the first ${MAX_HTTP_IMPORT_SELECTED_REQUESTS} requests.`,
    );
  }

  const scriptId = (options.scriptId?.trim() || parsed.suggestedScriptId).slice(0, 64);
  const name = (options.name?.trim() || parsed.suggestedName).slice(0, 120);
  const description =
    options.description?.trim() ||
    `Generated from ${formatHttpImportLabel(parsed.format)} (${selected.length} HTTP step${selected.length > 1 ? "s" : ""}).`;

  const effectiveImpersonate: HttpImpersonateProfile | undefined =
    options.impersonate === false
      ? undefined
      : options.impersonate !== undefined
        ? options.impersonate
        : parsed.suggestedImpersonate;

  const selectedCredentials = extractHttpImportCredentials(selected);
  const primaryCredential = selectedCredentials[0];
  const envName = primaryCredential
    ? options.envName?.trim() || primaryCredential.suggestedEnvName
    : options.envName?.trim() || undefined;
  const hasCredentialEnv = Boolean(primaryCredential && envName);
  const useAccountEnv = hasCredentialEnv && options.useAccountEnv !== false;

  const language: HttpImportScriptLanguage = options.language === "js" ? "js" : "ts";
  const isJs = language === "js";

  const permissions: ScriptPermission[] = ["http.outbound"];
  if (hasCredentialEnv) {
    permissions.push("env.read");
    if (useAccountEnv) {
      permissions.push("env.status");
    }
  }

  const manifest: ScriptManifest = {
    id: scriptId,
    name,
    version: "1.0.0",
    entry: isJs ? "index.js" : "index.ts",
    platforms: ["headless"],
    permissions,
    ...(hasCredentialEnv && envName
      ? useAccountEnv
        ? { accountEnv: envName }
        : { allowedEnv: [envName] }
      : {}),
    triggerMode: "standard",
    description,
    timeoutMs: Math.min(120_000, Math.max(30_000, selected.length * 15_000)),
  };

  const selectedOrigins = new Set(selected.map((r) => r.origin));
  const sharedBaseUrl = selectedOrigins.size === 1 ? selected[0]?.origin : undefined;

  const secondarySensitiveHeaders = new Set<string>();
  const secondaryCookieOrigins = new Set<string>();
  const sensitiveQueryOrBodyKeys = new Set<string>();
  const dynamicPerRequest = selected.map((req) => detectDynamicHttpParams(req));
  const dynamicLabels = new Set<string>();
  for (const hints of dynamicPerRequest) {
    for (const hint of hints) {
      dynamicLabels.add(`${hint.location}:${hint.name}`);
    }
  }
  const cleanedPerRequest = selected.map((req) => {
    collectSensitiveQueryAndBodyKeys(req, sensitiveQueryOrBodyKeys);
    return cleanRequestHeaders(
      req,
      Boolean(effectiveImpersonate),
      primaryCredential,
      secondarySensitiveHeaders,
      secondaryCookieOrigins,
    );
  });
  for (const h of secondarySensitiveHeaders) {
    warnings.push(
      `Stripped additional sensitive header '${h}' to avoid hardcoding secrets; inject it via ctx.env if required.`,
    );
  }
  for (const origin of secondaryCookieOrigins) {
    warnings.push(
      `Stripped secondary Cookie for origin '${origin}' to avoid hardcoding secrets; load it from a separate ctx.env var and call session.setCookie(${JSON.stringify(origin)}, ...) if required.`,
    );
  }
  if (sensitiveQueryOrBodyKeys.size > 0) {
    warnings.push(
      `Detected potentially sensitive query/body field(s) (${[...sensitiveQueryOrBodyKeys].join(", ")}) kept in generated source; replace hardcoded secrets with ctx.env.get(...) before saving.`,
    );
  }
  if (dynamicLabels.size > 0) {
    const preview = [...dynamicLabels].slice(0, 6).join(", ");
    const suffix = dynamicLabels.size > 6 ? ` (+${dynamicLabels.size - 6})` : "";
    warnings.push(
      `Detected dynamic-looking parameter(s) (${preview}${suffix}) such as timestamps/signatures; captured values may expire and need dynamic generation.`,
    );
  }

  // 提取公共请求头（仅当所有选中请求拥有完全相同的 header 键值时上提至 session.headers）
  const commonHeaders: Record<string, string> = {};
  const firstCleaned = cleanedPerRequest[0];
  if (firstCleaned) {
    for (const [k, v] of Object.entries(firstCleaned)) {
      if (k.toLowerCase() === "content-type") continue;
      if (cleanedPerRequest.every((h) => h[k] === v)) {
        commonHeaders[k] = v;
      }
    }
  }

  const authExpiredKeywords = normalizeAssertionKeywords(options.authExpiredKeywords);
  const successKeywords = normalizeAssertionKeywords(options.successKeywords);

  const lines: string[] = [];
  lines.push(
    isJs
      ? 'import { defineHeadlessScript } from "@pilot/script-sdk";'
      : 'import { defineHeadlessScript, type HttpResponse } from "@pilot/script-sdk";',
  );
  lines.push("");

  if (hasCredentialEnv && envName) {
    lines.push(`const CREDENTIAL_ENV = ${JSON.stringify(envName)};`);
    lines.push("");
  }
  if (authExpiredKeywords.length > 0) {
    lines.push(
      isJs
        ? `const AUTH_EXPIRED_KEYWORDS = ${JSON.stringify(authExpiredKeywords)};`
        : `const AUTH_EXPIRED_KEYWORDS: readonly string[] = ${JSON.stringify(authExpiredKeywords)};`,
    );
  }
  if (successKeywords.length > 0) {
    lines.push(
      isJs
        ? `const SUCCESS_KEYWORDS = ${JSON.stringify(successKeywords)};`
        : `const SUCCESS_KEYWORDS: readonly string[] = ${JSON.stringify(successKeywords)};`,
    );
  }
  if (authExpiredKeywords.length > 0 || successKeywords.length > 0) {
    lines.push("");
  }

  lines.push("const MAX_LOG_BODY_CHARS = 500;");
  lines.push("");
  lines.push(
    isJs
      ? "function formatResponsePreview(res) {"
      : "function formatResponsePreview(res: HttpResponse): unknown {",
  );
  lines.push(
    '  const ct = (res.headers["content-type"] ?? res.headers["Content-Type"] ?? "").toLowerCase();',
  );
  lines.push('  const raw = res.text ?? "";');
  lines.push("  if (!raw) return undefined;");
  lines.push(
    "  if (/^(?:image|audio|video|font)\\/|application\\/(?:octet-stream|pdf|zip|gzip)/.test(ct)) {",
  );
  lines.push(
    // biome-ignore lint/suspicious/noTemplateCurlyInString: emitting template literal into generated script source
    '    return `[${ct.split(";", 1)[0] || "binary"}, ${raw.length} chars]`;',
  );
  lines.push("  }");
  lines.push("  const trimmed = raw.trim();");
  lines.push("  if (!trimmed) return undefined;");
  lines.push('  if (ct.includes("json") || trimmed.startsWith("{") || trimmed.startsWith("[")) {');
  lines.push("    try {");
  lines.push(
    isJs
      ? "      const parsed = JSON.parse(trimmed);"
      : "      const parsed: unknown = JSON.parse(trimmed);",
  );
  lines.push("      const compact = JSON.stringify(parsed);");
  lines.push("      return compact.length <= MAX_LOG_BODY_CHARS");
  lines.push("        ? parsed");
  lines.push(
    // biome-ignore lint/suspicious/noTemplateCurlyInString: emitting template literal into generated script source
    "        : `${compact.slice(0, MAX_LOG_BODY_CHARS)}... (${compact.length} chars)`;",
  );
  lines.push("    } catch {");
  lines.push("      // fall through to plain text preview");
  lines.push("    }");
  lines.push("  }");
  lines.push(
    '  if (ct.includes("text/html") || /^<(?:!doctype\\s+html|html)\\b/i.test(trimmed)) {',
  );
  lines.push("    const title = trimmed");
  lines.push("      .match(/<title[^>]*>([\\s\\S]*?)<\\/title>/i)?.[1]");
  lines.push('      ?.replace(/\\s+/g, " ")');
  lines.push("      .trim();");
  lines.push(
    // biome-ignore lint/suspicious/noTemplateCurlyInString: emitting template literal into generated script source
    "    return title ? `[HTML] ${title}` : `[HTML, ${trimmed.length} chars]`;",
  );
  lines.push("  }");
  lines.push('  const compact = trimmed.replace(/\\s+/g, " ");');
  lines.push("  return compact.length <= MAX_LOG_BODY_CHARS");
  lines.push("    ? compact");
  lines.push(
    // biome-ignore lint/suspicious/noTemplateCurlyInString: emitting template literal into generated script source
    "    : `${compact.slice(0, MAX_LOG_BODY_CHARS)}... (${compact.length} chars)`;",
  );
  lines.push("}");
  lines.push("");
  lines.push("export default defineHeadlessScript({");
  lines.push("  async run(ctx) {");

  if (hasCredentialEnv && primaryCredential) {
    lines.push("    const credential = await ctx.env.get(CREDENTIAL_ENV);");
    lines.push("    if (!credential) {");
    lines.push(
      `      return { status: "blocked", summary: ${JSON.stringify(`Missing env var ${envName}`)} };`,
    );
    lines.push("    }");
    lines.push("");
  }

  // 构造 createSession 选项
  const sessionLines: string[] = [];
  if (sharedBaseUrl) {
    sessionLines.push(`      baseUrl: ${JSON.stringify(sharedBaseUrl)},`);
  }
  if (effectiveImpersonate) {
    sessionLines.push(`      impersonate: ${JSON.stringify(effectiveImpersonate)},`);
  }
  if (hasCredentialEnv && primaryCredential?.kind === "cookie" && sharedBaseUrl) {
    sessionLines.push("      cookies: credential,");
  }
  const hasNonCookiePrimary = Boolean(
    hasCredentialEnv && primaryCredential && primaryCredential.kind !== "cookie",
  );
  // 仅单域名时把非 Cookie 主凭据放进 session.headers；多域名时改为按请求 origin 精准注入，避免跨站泄漏
  const injectNonCookieInSession = Boolean(hasNonCookiePrimary && sharedBaseUrl);
  const injectNonCookiePerRequest = Boolean(hasNonCookiePrimary && !sharedBaseUrl);
  if (injectNonCookiePerRequest && primaryCredential) {
    warnings.push(
      `Multiple origins detected; primary credential header '${primaryCredential.headerName}' is injected only on requests matching '${primaryCredential.origin}' to prevent cross-origin leakage.`,
    );
  }
  if (Object.keys(commonHeaders).length > 0 || injectNonCookieInSession) {
    sessionLines.push("      headers: {");
    for (const [k, v] of Object.entries(commonHeaders)) {
      sessionLines.push(`        ${JSON.stringify(k)}: ${JSON.stringify(v)},`);
    }
    if (injectNonCookieInSession && primaryCredential) {
      sessionLines.push(`        ${JSON.stringify(primaryCredential.headerName)}: credential,`);
    }
    sessionLines.push("      },");
  }

  if (sessionLines.length > 0) {
    lines.push("    const session = ctx.http.createSession({");
    lines.push(...sessionLines);
    lines.push("    });");
  } else {
    lines.push("    const session = ctx.http.createSession();");
  }

  // 跨多域名且主凭据为 Cookie 时，仅向来源 origin 注入 Cookie，避免跨站泄露
  if (hasCredentialEnv && primaryCredential?.kind === "cookie" && !sharedBaseUrl) {
    lines.push('    for (const pair of credential.split(";")) {');
    lines.push("      const trimmed = pair.trim();");
    lines.push('      if (trimmed.includes("=")) {');
    lines.push(`        session.setCookie(${JSON.stringify(primaryCredential.origin)}, trimmed);`);
    lines.push("      }");
    lines.push("    }");
  }

  if (secondarySensitiveHeaders.size > 0) {
    lines.push(
      `    // TODO: stripped extra sensitive header(s): ${[...secondarySensitiveHeaders].join(", ")}. Load from ctx.env if needed.`,
    );
  }
  if (secondaryCookieOrigins.size > 0) {
    lines.push(
      `    // TODO: stripped secondary Cookie(s) for origin(s): ${[...secondaryCookieOrigins].join(", ")}. Load from ctx.env and call session.setCookie(origin, ...) if needed.`,
    );
  }
  lines.push("");
  lines.push(
    isJs
      ? "    const results = [];"
      : "    const results: Array<{ step: string; status: number; ok: boolean }> = [];",
  );
  lines.push("");

  for (let i = 0; i < selected.length; i++) {
    const req = selected[i];
    const cleaned = cleanedPerRequest[i];
    if (!req || !cleaned) continue;
    const perReqHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(cleaned)) {
      if (!(k in commonHeaders)) {
        perReqHeaders[k] = v;
      }
    }
    const rawHeaderExprs: Array<readonly [string, string]> =
      injectNonCookiePerRequest && primaryCredential && req.origin === primaryCredential.origin
        ? [[primaryCredential.headerName, "credential"]]
        : [];

    const targetUrl = sharedBaseUrl ? `${req.pathname}${new URL(req.url).search}` : req.url;
    const stepTitle = buildStepTitle(req, i + 1);
    const stepVar = `step${i + 1}`;

    lines.push(
      `    const ${stepVar} = await ctx.log.step(${JSON.stringify(stepTitle)}, async () => {`,
    );

    for (const warn of req.warnings) {
      lines.push(`      // TODO: ${warn.replace(/\r?\n/g, " ")}`);
    }
    const stepDynamicHints = dynamicPerRequest[i] ?? [];
    if (stepDynamicHints.length > 0) {
      const summary = stepDynamicHints.map((h) => `${h.location}:${h.name} (${h.kind})`).join(", ");
      lines.push(
        `      // TODO: dynamic parameter(s) detected: ${summary} — captured values may expire on future runs.`,
      );
    }

    const hasFilePlaceholder = Boolean(req.body?.startsWith("__TODO_FILE__:"));

    if (req.multipartFields && req.multipartFields.length > 0) {
      const extraHeaders = Object.fromEntries(
        Object.entries(perReqHeaders).filter(([k]) => k.toLowerCase() !== "content-type"),
      );
      lines.push(`      const res = await session.postMultipart(`);
      lines.push(`        ${JSON.stringify(targetUrl)},`);
      lines.push("        [");
      for (const field of req.multipartFields) {
        if (field.isFile) {
          lines.push(
            `          // TODO: replace placeholder bytes for local file ${JSON.stringify(field.value)}`,
          );
          lines.push(
            `          { name: ${JSON.stringify(field.name)}, value: new Uint8Array(), filename: ${JSON.stringify(field.filename ?? "upload.bin")} },`,
          );
        } else {
          lines.push(
            `          { name: ${JSON.stringify(field.name)}, value: ${JSON.stringify(field.value)} },`,
          );
        }
      }
      lines.push("        ],");
      if (Object.keys(extraHeaders).length > 0 || rawHeaderExprs.length > 0) {
        lines.push(
          `        { headers: ${formatObjectLiteral(extraHeaders, "        ", rawHeaderExprs)} },`,
        );
      }
      lines.push("      );");
    } else if (req.formFields && Object.keys(req.formFields).length > 0 && req.method === "POST") {
      const extraHeaders = Object.fromEntries(
        Object.entries(perReqHeaders).filter(([k]) => k.toLowerCase() !== "content-type"),
      );
      lines.push(`      const res = await session.postForm(`);
      lines.push(`        ${JSON.stringify(targetUrl)},`);
      lines.push(`        ${formatObjectLiteral(req.formFields, "        ")},`);
      if (Object.keys(extraHeaders).length > 0 || rawHeaderExprs.length > 0) {
        lines.push(
          `        { headers: ${formatObjectLiteral(extraHeaders, "        ", rawHeaderExprs)} },`,
        );
      }
      lines.push("      );");
    } else {
      const fetchOptLines: string[] = [];
      if (req.method !== "GET") {
        fetchOptLines.push(`        method: ${JSON.stringify(req.method)},`);
      }
      if (Object.keys(perReqHeaders).length > 0 || rawHeaderExprs.length > 0) {
        fetchOptLines.push(
          `        headers: ${formatObjectLiteral(perReqHeaders, "        ", rawHeaderExprs)},`,
        );
      }
      if (req.body !== undefined) {
        if (hasFilePlaceholder) {
          fetchOptLines.push(
            `        // TODO: supply request body for ${JSON.stringify(req.body.slice("__TODO_FILE__:".length))}`,
          );
          fetchOptLines.push('        body: "",');
        } else {
          let parsedJson: unknown;
          let isJson = false;
          if (
            req.contentType === "application/json" ||
            req.body.trim().startsWith("{") ||
            req.body.trim().startsWith("[")
          ) {
            try {
              parsedJson = JSON.parse(req.body);
              isJson = true;
            } catch {
              isJson = false;
            }
          }
          if (isJson) {
            fetchOptLines.push(`        body: JSON.stringify(${JSON.stringify(parsedJson)}),`);
          } else {
            fetchOptLines.push(`        body: ${JSON.stringify(req.body)},`);
          }
        }
      }

      if (fetchOptLines.length > 0) {
        lines.push(`      const res = await session.fetch(${JSON.stringify(targetUrl)}, {`);
        lines.push(...fetchOptLines);
        lines.push("      });");
      } else {
        lines.push(`      const res = await session.fetch(${JSON.stringify(targetUrl)});`);
      }
    }

    const isLastStep = i === selected.length - 1;
    const checkExpiredKeywords = authExpiredKeywords.length > 0;
    const checkSuccessKeywords = isLastStep && successKeywords.length > 0;

    lines.push("      const body = formatResponsePreview(res);");
    lines.push(
      "      const logMeta = { status: res.status, ok: res.ok, ...(body !== undefined ? { body } : {}) };",
    );
    if (checkExpiredKeywords || checkSuccessKeywords) {
      lines.push('      const rawText = res.text ?? "";');
    }
    if (checkExpiredKeywords) {
      lines.push(
        "      const matchedExpired = AUTH_EXPIRED_KEYWORDS.find((kw) => rawText.includes(kw));",
      );
      lines.push("      if (res.status === 401 || res.status === 403 || matchedExpired) {");
      lines.push(
        `        ctx.log.warn(${JSON.stringify(`${stepTitle} -> HTTP`)}, { ...logMeta, ...(matchedExpired ? { matchedExpiredKeyword: matchedExpired } : {}) });`,
      );
      lines.push(
        `        const expiredReason = matchedExpired ? "Credential expired (matched " + JSON.stringify(matchedExpired) + ") at " + ${JSON.stringify(stepTitle)} : ${JSON.stringify(`Credential expired (HTTP 401/403) at ${stepTitle}`)};`,
      );
      if (hasCredentialEnv && useAccountEnv) {
        lines.push('        await ctx.env.markCurrent("expired", expiredReason);');
      }
      lines.push(
        isJs
          ? "        return { authExpired: true, status: res.status, ok: false, expiredReason };"
          : "        return { authExpired: true as const, status: res.status, ok: false, expiredReason };",
      );
      lines.push("      }");
    } else {
      lines.push("      if (res.status === 401 || res.status === 403) {");
      lines.push(`        ctx.log.warn(${JSON.stringify(`${stepTitle} -> HTTP`)}, logMeta);`);
      if (hasCredentialEnv && useAccountEnv) {
        lines.push(
          `        await ctx.env.markCurrent("expired", ${JSON.stringify(`HTTP 401/403 on ${stepTitle}`)});`,
        );
      }
      lines.push(
        isJs
          ? "        return { authExpired: true, status: res.status, ok: false };"
          : "        return { authExpired: true as const, status: res.status, ok: false };",
      );
      lines.push("      }");
    }
    if (checkSuccessKeywords) {
      lines.push(
        "      const matchedSuccess = SUCCESS_KEYWORDS.some((kw) => rawText.includes(kw));",
      );
      lines.push("      const stepOk = res.ok && matchedSuccess;");
      lines.push("      if (stepOk) {");
      lines.push(`        ctx.log.info(${JSON.stringify(`${stepTitle} -> HTTP`)}, logMeta);`);
      lines.push("      } else {");
      lines.push(
        `        ctx.log.warn(${JSON.stringify(`${stepTitle} -> HTTP`)}, { ...logMeta, ...(res.ok && !matchedSuccess ? { assertionFailed: "missing_success_keyword" } : {}) });`,
      );
      lines.push("      }");
      lines.push(
        isJs
          ? "      return { authExpired: false, status: res.status, ok: stepOk };"
          : "      return { authExpired: false as const, status: res.status, ok: stepOk };",
      );
    } else {
      lines.push("      if (res.ok) {");
      lines.push(`        ctx.log.info(${JSON.stringify(`${stepTitle} -> HTTP`)}, logMeta);`);
      lines.push("      } else {");
      lines.push(`        ctx.log.warn(${JSON.stringify(`${stepTitle} -> HTTP`)}, logMeta);`);
      lines.push("      }");
      lines.push(
        isJs
          ? "      return { authExpired: false, status: res.status, ok: res.ok };"
          : "      return { authExpired: false as const, status: res.status, ok: res.ok };",
      );
    }
    lines.push("    });");
    lines.push(`    if (${stepVar}.authExpired) {`);
    if (checkExpiredKeywords) {
      lines.push(`      return { status: "blocked", summary: ${stepVar}.expiredReason };`);
    } else {
      lines.push(
        `      return { status: "blocked", summary: ${JSON.stringify(`Credential expired (HTTP 401/403) at ${stepTitle}`)} };`,
      );
    }
    lines.push("    }");
    lines.push(
      `    results.push({ step: ${JSON.stringify(stepTitle)}, status: ${stepVar}.status, ok: ${stepVar}.ok });`,
    );
    lines.push("");
  }

  lines.push("    const okCount = results.filter((r) => r.ok).length;");
  lines.push("    ctx.run.setOutput({ totalSteps: results.length, okCount, steps: results });");
  lines.push("    if (okCount < results.length) {");
  lines.push(
    // biome-ignore lint/suspicious/noTemplateCurlyInString: emitting template literal into generated script source
    "      throw new Error(`HTTP steps failed (${okCount}/${results.length} succeeded)`);",
  );
  lines.push("    }");
  if (hasCredentialEnv && useAccountEnv) {
    lines.push('    await ctx.env.markCurrent("active");');
  }
  lines.push("    return {");
  lines.push('      status: "done",');
  // biome-ignore lint/suspicious/noTemplateCurlyInString: emitting template literal into generated script source
  lines.push("      summary: `Completed ${okCount}/${results.length} HTTP step(s)`,");
  lines.push("      data: { totalSteps: results.length, okCount, steps: results },");
  lines.push("    };");
  lines.push("  },");
  lines.push("});");
  lines.push("");

  return {
    manifest,
    sourceCode: lines.join("\n"),
    warnings: Array.from(new Set(warnings)),
    selectedCount: selected.length,
  };
}
