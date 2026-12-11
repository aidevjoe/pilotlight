import type { IncomingMessage, ServerResponse } from "node:http";
import type { ControlPlaneContext } from "../context.js";
import { assertStringField, readJsonBody, sendJson } from "../http-utils.js";
import { Router } from "../router.js";

export const SESSION_COOKIE_NAME = "pilot_session";
const SESSION_MAX_AGE_SEC = 14 * 24 * 60 * 60;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;

interface LoginAttemptRecord {
  failures: number;
  resetAt: number;
}

const loginAttemptsByIp = new Map<string, LoginAttemptRecord>();

export function parseSessionCookie(req: IncomingMessage): string {
  const raw = String(req.headers.cookie ?? "");
  if (!raw) return "";
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key === SESSION_COOKIE_NAME) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return "";
      }
    }
  }
  return "";
}

function isSecureRequest(req: IncomingMessage): boolean {
  if (shouldTrustProxy()) {
    const proto = String(req.headers["x-forwarded-proto"] ?? "")
      .split(",")[0]
      ?.trim()
      .toLowerCase();
    if (proto === "https") return true;
  }
  return Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
}

function buildSessionCookieHeader(sessionId: string, maxAgeSec: number, secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionId)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ];
  if (secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

const MAX_RATE_LIMIT_IPS = 2_000;

function shouldTrustProxy(): boolean {
  return ["1", "true", "yes"].includes(
    String(process.env.PILOT_TRUST_PROXY ?? "")
      .trim()
      .toLowerCase(),
  );
}

export function resolveClientIp(req: IncomingMessage): string {
  if (shouldTrustProxy()) {
    const forwarded = String(req.headers["x-forwarded-for"] ?? "")
      .split(",")[0]
      ?.trim();
    if (forwarded) return forwarded;
  }
  return req.socket?.remoteAddress ?? "unknown";
}

function pruneRateLimitMap(now: number): void {
  if (loginAttemptsByIp.size < MAX_RATE_LIMIT_IPS) return;
  for (const [key, rec] of loginAttemptsByIp) {
    if (rec.resetAt <= now) {
      loginAttemptsByIp.delete(key);
    }
  }
  while (loginAttemptsByIp.size >= MAX_RATE_LIMIT_IPS) {
    const oldest = loginAttemptsByIp.keys().next().value;
    if (!oldest) break;
    loginAttemptsByIp.delete(oldest);
  }
}

function formatRetryWait(retryAfterSec: number): string {
  const mins = Math.floor(retryAfterSec / 60);
  const secs = retryAfterSec % 60;
  if (mins > 0 && secs > 0) return `${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m`;
  return `${secs}s`;
}

function formatClock(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function checkLoginRateLimit(ip: string): {
  allowed: boolean;
  retryAfterSec: number;
  resetAt: number;
} {
  const now = Date.now();
  const rec = loginAttemptsByIp.get(ip);
  if (!rec || rec.resetAt <= now) {
    if (rec) loginAttemptsByIp.delete(ip);
    return { allowed: true, retryAfterSec: 0, resetAt: 0 };
  }
  if (rec.failures >= LOGIN_MAX_FAILURES) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((rec.resetAt - now) / 1000)),
      resetAt: rec.resetAt,
    };
  }
  return { allowed: true, retryAfterSec: 0, resetAt: rec.resetAt };
}

function recordLoginFailure(ip: string): {
  failures: number;
  remaining: number;
  resetAt: number;
  retryAfterSec: number;
} {
  const now = Date.now();
  pruneRateLimitMap(now);
  const prev = loginAttemptsByIp.get(ip);
  let rec: LoginAttemptRecord;
  if (!prev || prev.resetAt <= now) {
    rec = { failures: 1, resetAt: now + LOGIN_WINDOW_MS };
    loginAttemptsByIp.set(ip, rec);
  } else {
    prev.failures += 1;
    rec = prev;
  }
  const remaining = Math.max(0, LOGIN_MAX_FAILURES - rec.failures);
  const retryAfterSec = Math.max(1, Math.ceil((rec.resetAt - now) / 1000));
  return { failures: rec.failures, remaining, resetAt: rec.resetAt, retryAfterSec };
}

function clearLoginFailures(ip: string): void {
  loginAttemptsByIp.delete(ip);
}

export interface RequestAuthCheck {
  ok: boolean;
  authRequired: boolean;
  authDisabled: boolean;
  hasAdmin: boolean;
  hasTokens: boolean;
  needsSetup: boolean;
  username?: string;
  via?: "session" | "token" | "open";
}

/**
 * 检查浏览器发起的写请求或 WebSocket 握手是否跨站：
 * 1. 优先检查 `Sec-Fetch-Site: cross-site`（现代浏览器不可伪造）；
 * 2. 若携带 `Origin`，要求与 `Host` 严格一致；
 * 3. 若缺少 `Origin` 但携带 `Referer`，回退校验 `Referer` 主机与 `Host` 一致。
 */
function isCrossSiteRequest(req: IncomingMessage): boolean {
  const secFetchSite = String(req.headers["sec-fetch-site"] ?? "")
    .trim()
    .toLowerCase();
  if (secFetchSite === "cross-site") {
    return true;
  }
  const host = String(req.headers.host ?? "").trim();
  if (!host) {
    return false;
  }
  const origin = req.headers.origin;
  if (typeof origin === "string" && origin.trim().length > 0) {
    try {
      return new URL(origin).host !== host;
    } catch {
      return true;
    }
  }
  const referer = req.headers.referer;
  if (typeof referer === "string" && referer.trim().length > 0) {
    try {
      return new URL(referer).host !== host;
    } catch {
      return true;
    }
  }
  return false;
}

/**
 * 统一鉴权校验（HTTP REST / SSE / 静态截图 / WebSocket Upgrade 共享）：
 * 1. 显式 PILOT_AUTH_DISABLED=true 时放行；
 * 2. 未启用强鉴权且无管理员账号、无启用 API Token 时放行（兼容本地开发与单测）；
 * 3. 优先校验 HttpOnly Session Cookie（浏览器控制台），其次校验 Authorization: Bearer Token（外部程序化调用）。
 */
export function checkRequestAuth(
  req: IncomingMessage,
  url: URL,
  ctx: ControlPlaneContext,
): RequestAuthCheck {
  const hasAdmin = ctx.adminAuthRepo.hasAdmin();
  const hasTokens = ctx.authTokenRepo.hasAnyEnabled();
  const authDisabled = ctx.authPolicy.disabled;

  if (authDisabled) {
    return {
      ok: true,
      authRequired: false,
      authDisabled: true,
      hasAdmin,
      hasTokens,
      needsSetup: false,
      via: "open",
    };
  }

  // 防御跨站 WebSocket 劫持（CSWSH）
  if (url.pathname.startsWith("/ws/") && isCrossSiteRequest(req)) {
    return {
      ok: false,
      authRequired: true,
      authDisabled: false,
      hasAdmin,
      hasTokens,
      needsSetup: false,
    };
  }

  const authRequired = ctx.authPolicy.required || hasAdmin || hasTokens;
  const needsSetup = ctx.authPolicy.required && !hasAdmin;

  if (!authRequired) {
    return {
      ok: true,
      authRequired: false,
      authDisabled: false,
      hasAdmin,
      hasTokens,
      needsSetup: false,
      via: "open",
    };
  }

  const sessionCookie = parseSessionCookie(req);
  if (sessionCookie) {
    const verified = ctx.adminAuthRepo.verifySession(sessionCookie);
    if (verified) {
      // 防御跨站 Cookie 写请求（CSRF）
      const method = (req.method ?? "GET").toUpperCase();
      const isWriteMethod = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
      if (isWriteMethod && isCrossSiteRequest(req)) {
        return {
          ok: false,
          authRequired: true,
          authDisabled: false,
          hasAdmin,
          hasTokens,
          needsSetup: false,
        };
      }
      return {
        ok: true,
        authRequired: true,
        authDisabled: false,
        hasAdmin,
        hasTokens,
        needsSetup: false,
        username: verified.username,
        via: "session",
      };
    }
  }

  const authHeader = String(req.headers.authorization ?? "");
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  if (bearer && ctx.authTokenRepo.verify(bearer)) {
    return {
      ok: true,
      authRequired: true,
      authDisabled: false,
      hasAdmin,
      hasTokens,
      needsSetup: false,
      via: "token",
    };
  }

  return {
    ok: false,
    authRequired: true,
    authDisabled: false,
    hasAdmin,
    hasTokens,
    needsSetup,
  };
}

const publicAuthRouter = new Router()
  .get("/api/auth/state", ({ req, res, ctx, url }) => {
    const check = checkRequestAuth(req, url, ctx);
    sendJson(res, 200, {
      authRequired: check.authRequired,
      authDisabled: check.authDisabled,
      hasAdmin: check.hasAdmin,
      hasTokens: check.hasTokens,
      needsSetup: check.needsSetup,
      authenticated: check.ok,
      username: check.username ?? null,
    });
  })
  .post("/api/auth/setup", async ({ req, res, ctx }) => {
    if (ctx.adminAuthRepo.hasAdmin()) {
      sendJson(res, 409, {
        error: "ALREADY_INITIALIZED",
        message: "Admin account is already initialized",
      });
      return;
    }
    const body = await readJsonBody<{ username?: unknown; password?: unknown }>(req);
    const username = typeof body.username === "string" ? body.username.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    try {
      const admin = ctx.adminAuthRepo.createAdmin(username, password);
      const session = ctx.adminAuthRepo.createSession(admin.username, {
        ip: resolveClientIp(req),
        userAgent: String(req.headers["user-agent"] ?? ""),
      });
      res.setHeader(
        "Set-Cookie",
        buildSessionCookieHeader(session.sessionId, SESSION_MAX_AGE_SEC, isSecureRequest(req)),
      );
      sendJson(res, 200, { ok: true, username: admin.username });
    } catch (err) {
      sendJson(res, 400, {
        error: "VALIDATION_ERROR",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  })
  .post("/api/auth/login", async ({ req, res, ctx }) => {
    if (!ctx.adminAuthRepo.hasAdmin()) {
      sendJson(res, 400, { error: "NOT_INITIALIZED", message: "Admin account is not initialized" });
      return;
    }
    const ip = resolveClientIp(req);
    const limit = checkLoginRateLimit(ip);
    if (!limit.allowed) {
      sendJson(res, 429, {
        error: "TOO_MANY_REQUESTS",
        remainingAttempts: 0,
        retryAfterSec: limit.retryAfterSec,
        resetAt: limit.resetAt,
        message: `Too many login attempts; resets at ${formatClock(limit.resetAt)} (in ${formatRetryWait(limit.retryAfterSec)})`,
      });
      return;
    }
    const body = await readJsonBody<{ username?: unknown; password?: unknown }>(req);
    const username = typeof body.username === "string" ? body.username.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!(await ctx.adminAuthRepo.verifyPasswordAsync(username, password))) {
      const fail = recordLoginFailure(ip);
      if (fail.remaining <= 0) {
        sendJson(res, 429, {
          error: "TOO_MANY_REQUESTS",
          remainingAttempts: 0,
          retryAfterSec: fail.retryAfterSec,
          resetAt: fail.resetAt,
          message: `Too many login attempts; resets at ${formatClock(fail.resetAt)} (in ${formatRetryWait(fail.retryAfterSec)})`,
        });
        return;
      }
      const message =
        fail.remaining <= 2
          ? `Invalid username or password (${fail.remaining} attempt(s) remaining)`
          : "Invalid username or password";
      sendJson(res, 401, {
        error: "INVALID_CREDENTIALS",
        remainingAttempts: fail.remaining,
        resetAt: fail.resetAt,
        message,
      });
      return;
    }
    clearLoginFailures(ip);
    const session = ctx.adminAuthRepo.createSession(username, {
      ip,
      userAgent: String(req.headers["user-agent"] ?? ""),
    });
    res.setHeader(
      "Set-Cookie",
      buildSessionCookieHeader(session.sessionId, SESSION_MAX_AGE_SEC, isSecureRequest(req)),
    );
    sendJson(res, 200, { ok: true, username });
  })
  .post("/api/auth/logout", ({ req, res, ctx }) => {
    const cookie = parseSessionCookie(req);
    if (cookie) {
      ctx.adminAuthRepo.deleteSession(cookie);
    }
    res.setHeader("Set-Cookie", buildSessionCookieHeader("", 0, isSecureRequest(req)));
    sendJson(res, 200, { ok: true });
  });

const protectedAuthRouter = new Router()
  .post("/api/auth/password", async ({ req, res, ctx }) => {
    const admin = ctx.adminAuthRepo.getAdmin();
    if (!admin) {
      sendJson(res, 400, { error: "NOT_INITIALIZED", message: "Admin account is not initialized" });
      return;
    }
    const body = await readJsonBody<{ currentPassword?: unknown; newPassword?: unknown }>(req);
    const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
    if (!(await ctx.adminAuthRepo.verifyPasswordAsync(admin.username, currentPassword))) {
      sendJson(res, 400, {
        error: "INVALID_CREDENTIALS",
        message: "Current password is incorrect",
      });
      return;
    }
    try {
      ctx.adminAuthRepo.changePassword(admin.username, newPassword);
      // 改密会吊销所有旧会话，这里为当前浏览器重发新会话 Cookie 保持在线
      const session = ctx.adminAuthRepo.createSession(admin.username, {
        ip: resolveClientIp(req),
        userAgent: String(req.headers["user-agent"] ?? ""),
      });
      res.setHeader(
        "Set-Cookie",
        buildSessionCookieHeader(session.sessionId, SESSION_MAX_AGE_SEC, isSecureRequest(req)),
      );
      sendJson(res, 200, { ok: true, username: admin.username });
    } catch (err) {
      sendJson(res, 400, {
        error: "VALIDATION_ERROR",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  })
  .get("/api/auth/tokens", ({ res, ctx }) => {
    sendJson(res, 200, {
      authRequired: ctx.authTokenRepo.hasAnyEnabled(),
      items: ctx.authTokenRepo.list(),
    });
  })
  .post("/api/auth/tokens", async ({ req, res, ctx }) => {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const name = assertStringField(body.name, "name", 128);
    const created = ctx.authTokenRepo.createToken({ name });
    sendJson(res, 200, created);
  })
  .delete("/api/auth/tokens/:id*", ({ res, ctx, params }) => {
    const tokenId = params.id ?? "";
    const deleted = ctx.authTokenRepo.delete(tokenId);
    sendJson(res, 200, { deleted, tokenId });
  });

/** 公开鉴权端点（在全局 401 拦截之前执行）：state / setup / login / logout。 */
export function routePublicAuthRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  return publicAuthRouter.handle(req, res, ctx, method, url);
}

/** 受保护的账号与 API 令牌管理端点（需已登录或有效 Token）。 */
export function routeProtectedAuthRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  return protectedAuthRouter.handle(req, res, ctx, method, url);
}
