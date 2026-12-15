import crypto from "node:crypto";
import type {
  HttpApi,
  HttpMultipartPart,
  HttpRequestOptions,
  HttpResponse,
  HttpSessionApi,
  HttpSessionOptions,
} from "@pilot/script-sdk";
import { RpcError, type WorkerRpcClient } from "./protocol.js";

interface InternalHttpResponse extends HttpResponse {
  setCookiesByHop?: Array<{ url: string; cookies: string[] }>;
}

interface JarCookie {
  name: string;
  value: string;
  domain: string;
  hostOnly: boolean;
  path: string;
  secure: boolean;
  expiresAt?: number;
}

function buildMultipartBody(parts: readonly HttpMultipartPart[]): {
  contentType: string;
  body: Uint8Array;
} {
  const boundary = `----PilotlightForm${crypto.randomBytes(12).toString("hex")}`;
  const chunks: Buffer[] = [];
  const escapeHeaderVal = (s: string) => s.replace(/["\r\n]/g, "_");
  for (const part of parts) {
    const disp = part.filename
      ? `form-data; name="${escapeHeaderVal(part.name)}"; filename="${escapeHeaderVal(part.filename)}"`
      : `form-data; name="${escapeHeaderVal(part.name)}"`;
    let header = `--${boundary}\r\nContent-Disposition: ${disp}\r\n`;
    if (part.contentType) {
      header += `Content-Type: ${part.contentType.replace(/[\r\n]/g, "")}\r\n`;
    } else if (part.value instanceof Uint8Array) {
      header += "Content-Type: application/octet-stream\r\n";
    }
    header += "\r\n";
    chunks.push(Buffer.from(header, "utf8"));
    chunks.push(
      part.value instanceof Uint8Array
        ? Buffer.from(part.value.buffer, part.value.byteOffset, part.value.byteLength)
        : Buffer.from(String(part.value), "utf8"),
    );
    chunks.push(Buffer.from("\r\n", "utf8"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
  const merged = Buffer.concat(chunks);
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength),
  };
}

function buildHttpHelpers(
  fetcher: (url: string, options?: HttpRequestOptions) => Promise<HttpResponse>,
) {
  return {
    fetch: fetcher,
    async getJson<T = unknown>(
      url: string,
      options?: Omit<HttpRequestOptions, "method" | "body">,
    ): Promise<T> {
      const res = await fetcher(url, {
        ...options,
        method: "GET",
        headers: { Accept: "application/json", ...(options?.headers ?? {}) },
      });
      if (!res.ok) {
        throw new RpcError(
          "HTTP_ERROR",
          `HTTP GET ${url} failed with status ${res.status}: ${res.text.slice(0, 200)}`,
        );
      }
      return JSON.parse(res.text) as T;
    },
    async postJson<T = unknown>(
      url: string,
      body: unknown,
      options?: Omit<HttpRequestOptions, "method" | "body">,
    ): Promise<T> {
      const res = await fetcher(url, {
        ...options,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          ...(options?.headers ?? {}),
        },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        throw new RpcError(
          "HTTP_ERROR",
          `HTTP POST ${url} failed with status ${res.status}: ${res.text.slice(0, 200)}`,
        );
      }
      return JSON.parse(res.text) as T;
    },
    async postForm(
      url: string,
      fields: Record<string, string | number | boolean>,
      options?: Omit<HttpRequestOptions, "method" | "body">,
    ): Promise<HttpResponse> {
      const form = new URLSearchParams();
      for (const [k, v] of Object.entries(fields)) {
        form.append(k, String(v));
      }
      return await fetcher(url, {
        ...options,
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          ...(options?.headers ?? {}),
        },
        body: form.toString(),
      });
    },
    async postMultipart(
      url: string,
      parts: readonly HttpMultipartPart[],
      options?: Omit<HttpRequestOptions, "method" | "body">,
    ): Promise<HttpResponse> {
      const { contentType, body } = buildMultipartBody(parts);
      return await fetcher(url, {
        ...options,
        method: "POST",
        headers: {
          "Content-Type": contentType,
          ...(options?.headers ?? {}),
        },
        body,
      });
    },
  };
}

export function createHttpApi(rpc: WorkerRpcClient): HttpApi {
  const httpFetch = async (
    url: string,
    options?: HttpRequestOptions,
  ): Promise<InternalHttpResponse> => {
    const serializedOptions = options
      ? {
          ...options,
          ...(options.body instanceof Uint8Array
            ? { body: { __bytesBase64: Buffer.from(options.body).toString("base64") } }
            : {}),
        }
      : undefined;
    const raw = await rpc.call<Omit<InternalHttpResponse, "bytes"> & { __bytesBase64?: string }>(
      "http.fetch",
      { url, options: serializedOptions },
    );
    if (raw.__bytesBase64 !== undefined) {
      const { __bytesBase64, ...rest } = raw;
      return {
        ...rest,
        bytes: new Uint8Array(Buffer.from(__bytesBase64, "base64")),
      };
    }
    return raw;
  };

  const createSession = (sessionOpts?: HttpSessionOptions): HttpSessionApi => {
    const jar = new Map<string, JarCookie>();
    const defaultHeaders = { ...(sessionOpts?.headers ?? {}) };

    const cookieKey = (domain: string, pathStr: string, name: string) =>
      `${domain}\0${pathStr}\0${name}`;

    const storeSetCookie = (rawUrl: string, headerLine: string) => {
      let host = "";
      let defaultPath = "/";
      try {
        const u = new URL(rawUrl);
        host = u.hostname.toLowerCase();
        const lastSlash = u.pathname.lastIndexOf("/");
        defaultPath = lastSlash > 0 ? u.pathname.slice(0, lastSlash) : "/";
      } catch {
        host = "*";
      }
      const segments = headerLine.split(";").map((s) => s.trim());
      const pair = segments[0] ?? "";
      const eqIdx = pair.indexOf("=");
      if (eqIdx <= 0) return;
      const name = pair.slice(0, eqIdx).trim();
      const value = pair.slice(eqIdx + 1).trim();
      if (!name) return;

      let domain = host;
      let hostOnly = host !== "*";
      let pathStr = defaultPath;
      let secure = false;
      let expiresAt: number | undefined;

      for (let i = 1; i < segments.length; i++) {
        const attr = segments[i] ?? "";
        const attrEq = attr.indexOf("=");
        const attrName = (attrEq >= 0 ? attr.slice(0, attrEq) : attr).trim().toLowerCase();
        const attrVal = attrEq >= 0 ? attr.slice(attrEq + 1).trim() : "";
        if (attrName === "domain" && attrVal) {
          const candidate = attrVal.replace(/^\./, "").toLowerCase();
          if (!candidate) continue;
          if (host !== "*") {
            const isDomainMatch =
              host === candidate || (candidate.includes(".") && host.endsWith(`.${candidate}`));
            if (!isDomainMatch) {
              return;
            }
          }
          domain = candidate;
          hostOnly = false;
        } else if (attrName === "path" && attrVal.startsWith("/")) {
          pathStr = attrVal;
        } else if (attrName === "secure") {
          secure = true;
        } else if (attrName === "max-age" && /^-?\d+$/.test(attrVal)) {
          const sec = Number(attrVal);
          expiresAt = sec <= 0 ? 0 : Date.now() + sec * 1000;
        } else if (attrName === "expires" && attrVal && expiresAt === undefined) {
          const parsed = Date.parse(attrVal);
          if (Number.isFinite(parsed)) expiresAt = parsed;
        }
      }

      const key = cookieKey(domain, pathStr, name);
      if (expiresAt !== undefined && expiresAt <= Date.now()) {
        jar.delete(key);
        return;
      }
      jar.set(key, { name, value, domain, hostOnly, path: pathStr, secure, expiresAt });
    };

    const matchesCookie = (c: JarCookie, targetUrl?: string): boolean => {
      if (c.expiresAt !== undefined && c.expiresAt <= Date.now()) {
        return false;
      }
      if (!targetUrl || c.domain === "*") return true;
      try {
        const u = new URL(targetUrl);
        const host = u.hostname.toLowerCase();
        if (c.secure && u.protocol !== "https:") return false;
        if (c.hostOnly) {
          if (host !== c.domain) return false;
        } else if (host !== c.domain && !host.endsWith(`.${c.domain}`)) {
          return false;
        }
        if (
          u.pathname !== c.path &&
          !u.pathname.startsWith(c.path.endsWith("/") ? c.path : `${c.path}/`) &&
          c.path !== "/"
        ) {
          return false;
        }
        return true;
      } catch {
        return false;
      }
    };

    const resolveUrl = (rawUrl?: string): string | undefined => {
      if (!rawUrl) return rawUrl;
      if (sessionOpts?.baseUrl && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawUrl)) {
        try {
          return new URL(rawUrl, sessionOpts.baseUrl).href;
        } catch {
          return rawUrl;
        }
      }
      return rawUrl;
    };

    const getCookies = (url?: string): Record<string, string> => {
      const target = resolveUrl(url);
      const out: Record<string, string> = {};
      const now = Date.now();
      for (const [k, c] of jar.entries()) {
        if (c.expiresAt !== undefined && c.expiresAt <= now) {
          jar.delete(k);
          continue;
        }
        if (matchesCookie(c, target)) {
          out[c.name] = c.value;
        }
      }
      return out;
    };

    const getCookieHeader = (url?: string): string =>
      Object.entries(getCookies(url))
        .map(([k, v]) => `${k}=${v}`)
        .join("; ");

    if (sessionOpts?.cookies) {
      const seedUrl = sessionOpts.baseUrl ?? "";
      if (typeof sessionOpts.cookies === "string") {
        for (const item of sessionOpts.cookies.split(";")) {
          const trimmed = item.trim();
          if (trimmed.includes("=")) storeSetCookie(seedUrl, trimmed);
        }
      } else {
        for (const [k, v] of Object.entries(sessionOpts.cookies)) {
          storeSetCookie(seedUrl, `${k}=${v}`);
        }
      }
    }

    const sessionFetch = async (
      url: string,
      options?: HttpRequestOptions,
    ): Promise<HttpResponse> => {
      const followRedirects = options?.followRedirects !== false;
      let currentUrl = resolveUrl(url) ?? url;
      let currentMethod = (options?.method ?? "GET").toUpperCase();
      let currentBody = options?.body;
      const currentHeaders: Record<string, string> = {
        ...defaultHeaders,
        ...(options?.headers ?? {}),
      };
      const hasExplicitCookie = Object.keys(currentHeaders).some(
        (k) => k.toLowerCase() === "cookie",
      );
      const aggregatedSetCookies: string[] = [];
      const MAX_REDIRECTS = 5;

      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const hopHeaders: Record<string, string> = { ...currentHeaders };
        const hopHasExplicitCookie = Object.keys(hopHeaders).some(
          (k) => k.toLowerCase() === "cookie",
        );
        if (!hopHasExplicitCookie) {
          const headerVal = getCookieHeader(currentUrl);
          if (headerVal) {
            hopHeaders.Cookie = headerVal;
          }
        }

        const res = await httpFetch(currentUrl, {
          timeoutMs: sessionOpts?.timeoutMs,
          retries: sessionOpts?.retries,
          retryDelayMs: sessionOpts?.retryDelayMs,
          proxy: sessionOpts?.proxy,
          impersonate: sessionOpts?.impersonate,
          ...options,
          method: currentMethod,
          body: currentBody,
          headers: hopHeaders,
          followRedirects: false,
        });

        if (res.setCookiesByHop && res.setCookiesByHop.length > 0) {
          for (const h of res.setCookiesByHop) {
            for (const sc of h.cookies) {
              storeSetCookie(h.url, sc);
              aggregatedSetCookies.push(sc);
            }
          }
        } else if (res.setCookies && res.setCookies.length > 0) {
          const targetForCookies = res.finalUrl ?? currentUrl;
          for (const sc of res.setCookies) {
            storeSetCookie(targetForCookies, sc);
            aggregatedSetCookies.push(sc);
          }
        }

        const isRedirect =
          res.status === 301 ||
          res.status === 302 ||
          res.status === 303 ||
          res.status === 307 ||
          res.status === 308;
        const location = res.headers.location;
        if (!followRedirects || !isRedirect || !location) {
          const { setCookiesByHop: _hops, ...publicRes } = res;
          return {
            ...publicRes,
            finalUrl: res.finalUrl ?? currentUrl,
            ...(aggregatedSetCookies.length > 0 ? { setCookies: aggregatedSetCookies } : {}),
          };
        }

        if (hop >= MAX_REDIRECTS) {
          throw new RpcError("TOO_MANY_REDIRECTS", `Too many redirects (>${MAX_REDIRECTS})`);
        }

        const nextUrl = new URL(location, currentUrl).href;
        const prevOrigin = new URL(currentUrl).origin;
        const nextOrigin = new URL(nextUrl).origin;
        const crossOrigin = prevOrigin !== nextOrigin;

        if (
          res.status === 303 ||
          ((res.status === 301 || res.status === 302) &&
            currentMethod !== "GET" &&
            currentMethod !== "HEAD")
        ) {
          currentMethod = "GET";
          currentBody = undefined;
          for (const key of Object.keys(currentHeaders)) {
            const lower = key.toLowerCase();
            if (lower === "content-type" || lower === "content-length") {
              delete currentHeaders[key];
            }
          }
        }

        if (crossOrigin) {
          for (const key of Object.keys(currentHeaders)) {
            const lower = key.toLowerCase();
            if (
              lower === "authorization" ||
              lower === "proxy-authorization" ||
              lower === "cookie"
            ) {
              delete currentHeaders[key];
            }
          }
        } else if (!hasExplicitCookie) {
          for (const key of Object.keys(currentHeaders)) {
            if (key.toLowerCase() === "cookie") {
              delete currentHeaders[key];
            }
          }
        }

        currentUrl = nextUrl;
      }

      throw new RpcError("TOO_MANY_REDIRECTS", `Too many redirects (>${MAX_REDIRECTS})`);
    };

    return {
      ...buildHttpHelpers(sessionFetch),
      getCookies,
      getCookieHeader,
      setCookie: (url: string, cookie: string) => storeSetCookie(resolveUrl(url) ?? url, cookie),
      clearCookies: () => jar.clear(),
    };
  };

  return {
    ...buildHttpHelpers(httpFetch),
    createSession,
  };
}
