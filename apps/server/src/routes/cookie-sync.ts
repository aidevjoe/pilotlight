import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createGunzip } from "node:zlib";
import {
  COOKIE_SYNC_CAPTURE_RESULT_TTL_MS,
  COOKIE_SYNC_CAPTURE_TTL_MS,
  type CookieSyncCapturedDomain,
  type CookieSyncCaptureState,
  type CookieSyncMode,
  ValidationError,
  validateCookieSyncPollInterval,
  validateCookieSyncRules,
} from "@pilot/contracts";
import { recordAudit } from "../audit.js";
import type { ControlPlaneContext } from "../context.js";
import {
  applyCookieSyncPayload,
  decryptCookieCloudPayload,
  extractPayloadStructure,
} from "../cookie-sync/cookiecloud.js";
import { normalizeRemoteCookieCloudUrl } from "../cookie-sync/pull-sync.js";
import {
  applySecurityHeaders,
  assertOptionalBooleanField,
  assertOptionalStringField,
  assertStringField,
  PayloadTooLargeError,
  readJsonBody,
  safeDecodeURIComponent,
  sendJson,
} from "../http-utils.js";
import { resolveClientIp } from "./auth.js";

const MAX_COMPRESSED_BYTES = 2 * 1024 * 1024; // 2 MiB raw request cap
const MAX_DECOMPRESSED_BYTES = 8 * 1024 * 1024; // 8 MiB decompressed cap (gzip-bomb guard)
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 30;
const MAX_RATE_LIMIT_KEYS = 1000;
const MAX_CAPTURE_SESSIONS = 64;

interface CookieSyncCaptureSession {
  status: "listening" | "captured";
  expiresAt: number;
  capturedAt?: number;
  domains?: CookieSyncCapturedDomain[];
  totalDomainCount?: number;
}

const captureSessionsByCtx = new WeakMap<
  ControlPlaneContext,
  Map<string, CookieSyncCaptureSession>
>();

function getCaptureMap(ctx: ControlPlaneContext): Map<string, CookieSyncCaptureSession> {
  let map = captureSessionsByCtx.get(ctx);
  if (!map) {
    map = new Map();
    captureSessionsByCtx.set(ctx, map);
  }
  const now = Date.now();
  for (const [id, session] of map.entries()) {
    if (session.expiresAt <= now) {
      map.delete(id);
    }
  }
  return map;
}

function getCaptureState(ctx: ControlPlaneContext, sourceId: string): CookieSyncCaptureState {
  const session = getCaptureMap(ctx).get(sourceId);
  if (!session) return { status: "idle" };
  return {
    status: session.status,
    expiresAt: session.expiresAt,
    ...(session.capturedAt ? { capturedAt: session.capturedAt } : {}),
    ...(session.domains ? { domains: session.domains } : {}),
    ...(session.totalDomainCount !== undefined
      ? { totalDomainCount: session.totalDomainCount }
      : {}),
  };
}

function startCaptureSession(ctx: ControlPlaneContext, sourceId: string): CookieSyncCaptureState {
  const map = getCaptureMap(ctx);
  if (!map.has(sourceId) && map.size >= MAX_CAPTURE_SESSIONS) {
    const oldestKey = map.keys().next().value;
    if (oldestKey) map.delete(oldestKey);
  }
  const expiresAt = Date.now() + COOKIE_SYNC_CAPTURE_TTL_MS;
  map.set(sourceId, { status: "listening", expiresAt });
  return { status: "listening", expiresAt };
}

function setCapturedSession(
  ctx: ControlPlaneContext,
  sourceId: string,
  capture: CookieSyncCaptureState,
): void {
  const map = getCaptureMap(ctx);
  if (!map.has(sourceId) && map.size >= MAX_CAPTURE_SESSIONS) {
    const oldestKey = map.keys().next().value;
    if (oldestKey) map.delete(oldestKey);
  }
  const now = Date.now();
  map.set(sourceId, {
    status: "captured",
    capturedAt: capture.capturedAt ?? now,
    expiresAt: capture.expiresAt ?? now + COOKIE_SYNC_CAPTURE_RESULT_TTL_MS,
    domains: capture.domains ?? [],
    totalDomainCount: capture.totalDomainCount ?? capture.domains?.length ?? 0,
  });
}

function clearCaptureSession(ctx: ControlPlaneContext, sourceId: string): void {
  getCaptureMap(ctx).delete(sourceId);
}

function maybeRecordCaptureStructure(
  ctx: ControlPlaneContext,
  sourceId: string,
  decrypted: ReturnType<typeof decryptCookieCloudPayload>,
): void {
  const map = getCaptureMap(ctx);
  const session = map.get(sourceId);
  if (session?.status !== "listening") return;
  const now = Date.now();
  const structure = extractPayloadStructure(decrypted, now);
  map.set(sourceId, {
    status: "captured",
    capturedAt: now,
    expiresAt: now + COOKIE_SYNC_CAPTURE_RESULT_TTL_MS,
    domains: structure.domains,
    totalDomainCount: structure.totalDomainCount,
  });
}

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

const ingestRateLimits = new Map<string, RateLimitBucket>();

function checkIngestRateLimit(key: string): boolean {
  const now = Date.now();
  if (ingestRateLimits.size >= MAX_RATE_LIMIT_KEYS) {
    for (const [k, b] of ingestRateLimits) {
      if (b.resetAt <= now) ingestRateLimits.delete(k);
    }
    while (ingestRateLimits.size >= MAX_RATE_LIMIT_KEYS) {
      const oldest = ingestRateLimits.keys().next().value;
      if (!oldest) break;
      ingestRateLimits.delete(oldest);
    }
  }
  const prev = ingestRateLimits.get(key);
  if (!prev || prev.resetAt <= now) {
    ingestRateLimits.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (prev.count >= RATE_LIMIT_MAX_REQUESTS) {
    return false;
  }
  prev.count += 1;
  return true;
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb);
}

/**
 * 为 CookieCloud 浏览器插件直连（含局域网 HTTP 访问）附加 CORS 与 Private Network Access 响应头。
 */
function applyCookieCloudCorsHeaders(req: IncomingMessage, res: ServerResponse): void {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
  res.setHeader("Access-Control-Allow-Origin", origin || "*");
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Content-Encoding, Accept");
  res.setHeader("Access-Control-Allow-Private-Network", "true");
  res.setHeader("Access-Control-Max-Age", "86400");
}

function sendCookieCloudJson(
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
  body: unknown,
): void {
  applyCookieCloudCorsHeaders(req, res);
  sendJson(res, statusCode, body);
}

async function readRawBounded(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
    total += buf.length;
    if (total > maxBytes) {
      throw new PayloadTooLargeError(`Request body exceeds ${maxBytes} bytes`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

async function gunzipBounded(input: Buffer, maxOutputBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const gunzip = createGunzip();
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      gunzip.destroy();
      reject(err);
    };

    gunzip.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxOutputBytes) {
        fail(
          new PayloadTooLargeError(`Decompressed CookieCloud body exceeds ${maxOutputBytes} bytes`),
        );
        return;
      }
      chunks.push(chunk);
    });
    gunzip.on("error", (err) => {
      fail(new ValidationError(`Invalid gzip payload: ${err.message}`));
    });
    gunzip.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });
    gunzip.end(input);
  });
}

async function readCookieCloudUpdateBody(
  req: IncomingMessage,
): Promise<{ uuid: string; encrypted: string; cryptoType?: string }> {
  const raw = await readRawBounded(req, MAX_COMPRESSED_BYTES);
  const encoding = String(req.headers["content-encoding"] ?? "")
    .trim()
    .toLowerCase();
  const decodedBuf =
    encoding === "gzip" || (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b)
      ? await gunzipBounded(raw, MAX_DECOMPRESSED_BYTES)
      : raw;
  const text = decodedBuf.toString("utf8").trim();
  if (!text) {
    throw new ValidationError("Request body is empty");
  }

  const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
  let parsed: Record<string, unknown>;
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const params = new URLSearchParams(text);
    parsed = {
      uuid: params.get("uuid") ?? "",
      encrypted: params.get("encrypted") ?? "",
      crypto_type: params.get("crypto_type") ?? undefined,
    };
  } else {
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(text);
    } catch {
      throw new ValidationError("Invalid JSON request body");
    }
    if (!rawJson || typeof rawJson !== "object" || Array.isArray(rawJson)) {
      throw new ValidationError("Request body must be a JSON object");
    }
    parsed = rawJson as Record<string, unknown>;
  }

  const uuid = typeof parsed.uuid === "string" ? parsed.uuid.trim() : "";
  const encrypted = typeof parsed.encrypted === "string" ? parsed.encrypted.trim() : "";
  const cryptoType =
    typeof parsed.crypto_type === "string" && parsed.crypto_type.trim()
      ? parsed.crypto_type.trim()
      : undefined;

  if (!uuid || !encrypted) {
    throw new ValidationError("Fields uuid and encrypted are required");
  }
  return { uuid, encrypted, cryptoType };
}

/**
 * 公开 CookieCloud 单向接收端点（位于统一管理鉴权之前）：
 * - `OPTIONS /api/cookiecloud/:ingestKey[/update]` — CORS & PNA 预检
 * - `GET /api/cookiecloud/:ingestKey` — 连通性探活（仅已启用源返回 200）
 * - `POST /api/cookiecloud/:ingestKey/update` — 接收加密包，内存解密并按规则写入环境变量，原包不落盘
 * - 明确禁用 `/get/:uuid`，防止任何外部拉取
 */
export async function routePublicCookieCloudIngest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  if (!url.pathname.startsWith("/api/cookiecloud/")) {
    return false;
  }

  if (method === "OPTIONS") {
    applyCookieCloudCorsHeaders(req, res);
    applySecurityHeaders(res);
    res.statusCode = 204;
    res.end();
    return true;
  }

  const pingMatch = /^\/api\/cookiecloud\/([^/]+)\/?$/.exec(url.pathname);
  if (method === "GET" && pingMatch?.[1]) {
    const ip = resolveClientIp(req);
    if (!checkIngestRateLimit(`ping:${ip}`)) {
      sendCookieCloudJson(req, res, 429, {
        action: "error",
        error: "RATE_LIMITED",
        message: "Too many CookieCloud requests; please try again later",
      });
      return true;
    }
    const ingestKey = safeDecodeURIComponent(pingMatch[1], "ingestKey").trim();
    const source = ingestKey ? ctx.cookieSyncRepo.getByIngestKey(ingestKey) : undefined;
    if (!source?.enabled || source.mode !== "push") {
      sendCookieCloudJson(req, res, 404, {
        action: "error",
        error: "NOT_FOUND",
        message: "CookieCloud endpoint not found",
      });
      return true;
    }
    sendCookieCloudJson(req, res, 200, {
      ok: true,
      service: "pilotlight-cookiecloud",
    });
    return true;
  }

  const updateMatch = /^\/api\/cookiecloud\/([^/]+)\/update\/?$/.exec(url.pathname);
  if (method === "POST" && updateMatch?.[1]) {
    const ingestKey = safeDecodeURIComponent(updateMatch[1], "ingestKey").trim();
    const ip = resolveClientIp(req);
    const userAgent = String(req.headers["user-agent"] ?? "").trim() || undefined;

    if (!checkIngestRateLimit(`${ip}:${ingestKey}`)) {
      sendCookieCloudJson(req, res, 429, {
        action: "error",
        error: "RATE_LIMITED",
        message: "Too many CookieCloud sync requests; please try again later",
      });
      return true;
    }

    const source = ingestKey ? ctx.cookieSyncRepo.getByIngestKey(ingestKey) : undefined;
    if (!source?.enabled || source.mode !== "push") {
      sendCookieCloudJson(req, res, 403, {
        action: "error",
        error: "FORBIDDEN",
        message: "Invalid or disabled CookieCloud endpoint",
      });
      return true;
    }

    let body: { uuid: string; encrypted: string; cryptoType?: string };
    try {
      body = await readCookieCloudUpdateBody(req);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendCookieCloudJson(req, res, 413, {
          action: "error",
          error: "PAYLOAD_TOO_LARGE",
          message: err.message,
        });
        return true;
      }
      sendCookieCloudJson(req, res, 400, {
        action: "error",
        error: "INVALID_REQUEST",
        message: err instanceof Error ? err.message : String(err),
      });
      return true;
    }

    if (!timingSafeStringEqual(body.uuid, source.uuid)) {
      sendCookieCloudJson(req, res, 403, {
        action: "error",
        error: "FORBIDDEN",
        message: "CookieCloud UUID does not match this endpoint",
      });
      return true;
    }

    let decrypted: ReturnType<typeof decryptCookieCloudPayload>;
    try {
      decrypted = decryptCookieCloudPayload(
        source.uuid,
        source.password,
        body.encrypted,
        body.cryptoType,
      );
    } catch {
      ctx.cookieSyncRepo.recordSyncResult(source.sourceId, {
        status: "error",
        message: "Decryption failed — verify UUID and end-to-end password",
        stats: {
          updated: 0,
          unchanged: 0,
          skipped: 0,
          triggered: 0,
          domainCount: 0,
          errorCode: "DECRYPT_FAILED",
        },
      });
      sendCookieCloudJson(req, res, 400, {
        action: "error",
        error: "DECRYPT_FAILED",
        message: "Failed to decrypt payload; verify UUID and password match Pilotlight settings",
      });
      return true;
    }

    maybeRecordCaptureStructure(ctx, source.sourceId, decrypted);

    const result = await applyCookieSyncPayload(ctx, source, decrypted, { ip, userAgent });
    const parts = [
      `Updated ${result.updated}`,
      `unchanged ${result.unchanged}`,
      `skipped ${result.skipped}`,
    ];
    if (result.triggered > 0) {
      parts.push(`triggered ${result.triggered}`);
    }
    const baseSummary = `${parts.join(", ")} (${result.domainCount} domain(s) received)`;
    const summary =
      result.errors.length > 0 ? `${baseSummary}; ${result.errors.join("; ")}` : baseSummary;

    ctx.cookieSyncRepo.recordSyncResult(source.sourceId, {
      status: result.errors.length > 0 ? "error" : "ok",
      message: summary,
      stats: {
        updated: result.updated,
        unchanged: result.unchanged,
        skipped: result.skipped,
        triggered: result.triggered,
        domainCount: result.domainCount,
      },
      incrementCount: true,
    });

    sendCookieCloudJson(req, res, 200, {
      action: "done",
      updated: result.updated,
      unchanged: result.unchanged,
      skipped: result.skipped,
      triggered: result.triggered,
      domainCount: result.domainCount,
    });
    return true;
  }

  sendCookieCloudJson(req, res, 404, {
    action: "error",
    error: "NOT_FOUND",
    message: "Pilotlight is a one-way CookieCloud receiver; only POST /update is enabled",
  });
  return true;
}

/**
 * CookieCloud 同步源管理接口（需管理员会话或 API Bearer Token 鉴权）。
 */
export async function routeCookieSyncManagementRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/api/cookie-sync/sources") {
    const items = ctx.cookieSyncRepo.list();
    sendJson(res, 200, { items });
    return true;
  }

  if (method === "POST" && pathname === "/api/cookie-sync/sources") {
    const body = await readJsonBody<{
      name?: unknown;
      mode?: unknown;
      remoteUrl?: unknown;
      pollIntervalMin?: unknown;
      uuid?: unknown;
      password?: unknown;
      enabled?: unknown;
      rules?: unknown;
    }>(req);
    const name = assertStringField(body.name, "name", 128);
    const modeRaw = body.mode ?? "push";
    if (modeRaw !== "push" && modeRaw !== "pull") {
      throw new ValidationError('Field mode must be "push" or "pull"');
    }
    const mode: CookieSyncMode = modeRaw;
    let remoteUrl: string | undefined;
    let uuid: string | undefined;
    let password: string | undefined;
    let pollIntervalMin: number | undefined;
    if (mode === "pull") {
      remoteUrl = normalizeRemoteCookieCloudUrl(
        assertStringField(body.remoteUrl, "remoteUrl", 512),
      );
      uuid = assertStringField(body.uuid, "uuid", 128);
      password = assertStringField(body.password, "password", 128);
      pollIntervalMin = validateCookieSyncPollInterval(body.pollIntervalMin);
    } else {
      uuid = assertOptionalStringField(body.uuid, "uuid", 128);
      password = assertOptionalStringField(body.password, "password", 128);
    }
    const enabled = assertOptionalBooleanField(body.enabled, "enabled");
    const rules = body.rules !== undefined ? validateCookieSyncRules(body.rules) : [];

    const item = ctx.cookieSyncRepo.create({
      name,
      mode,
      remoteUrl,
      pollIntervalMin,
      uuid,
      password,
      enabled,
      rules,
    });

    recordAudit(ctx, req, {
      category: "env",
      action: "cookie_sync.create",
      resourceType: "cookie_sync_source",
      resourceId: item.sourceId,
      resourceName: item.name,
      summary: `Created CookieCloud sync source "${item.name}" (${item.mode}, ${item.rules.length} rule(s))`,
      detail: { mode: item.mode, enabled: item.enabled, ruleCount: item.rules.length },
    });

    sendJson(res, 201, { item });
    return true;
  }

  const pullNowMatch = /^\/api\/cookie-sync\/sources\/([^/]+)\/pull$/.exec(pathname);
  if (method === "POST" && pullNowMatch?.[1]) {
    const sourceId = safeDecodeURIComponent(pullNowMatch[1], "sourceId").trim();
    const existing = ctx.cookieSyncRepo.getById(sourceId);
    if (!existing) {
      sendJson(res, 404, {
        error: "NOT_FOUND",
        message: `CookieCloud sync source not found: ${sourceId}`,
      });
      return true;
    }
    if (existing.mode !== "pull") {
      throw new ValidationError("Manual pull is only available for pull-mode CookieCloud sources");
    }
    const outcome = await ctx.cookieSyncPullScheduler.syncSource(sourceId, {
      force: true,
      reason: "manual",
    });
    const updatedItem = ctx.cookieSyncRepo.getById(sourceId) ?? existing;
    recordAudit(ctx, req, {
      category: "env",
      action: "cookie_sync.pull",
      resourceType: "cookie_sync_source",
      resourceId: updatedItem.sourceId,
      resourceName: updatedItem.name,
      outcome: outcome.ok ? "success" : "failure",
      summary: outcome.ok
        ? `Pulled CookieCloud sync source "${updatedItem.name}" (${outcome.message})`
        : `Failed to pull CookieCloud sync source "${updatedItem.name}": ${outcome.message}`,
      detail: {
        ...(outcome.stats ? { stats: outcome.stats } : {}),
        ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
      },
    });
    sendJson(res, outcome.ok ? 200 : 502, {
      ok: outcome.ok,
      item: updatedItem,
      message: outcome.message,
      ...(outcome.stats ? { stats: outcome.stats } : {}),
      ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
    });
    return true;
  }

  const captureStartMatch = /^\/api\/cookie-sync\/sources\/([^/]+)\/capture\/start$/.exec(pathname);
  if (method === "POST" && captureStartMatch?.[1]) {
    const sourceId = safeDecodeURIComponent(captureStartMatch[1], "sourceId").trim();
    const existing = ctx.cookieSyncRepo.getById(sourceId);
    if (!existing) {
      sendJson(res, 404, {
        error: "NOT_FOUND",
        message: `CookieCloud sync source not found: ${sourceId}`,
      });
      return true;
    }
    if (existing.mode === "pull") {
      const outcome = await ctx.cookieSyncPullScheduler.syncSource(sourceId, {
        force: true,
        captureStructure: true,
        reason: "capture",
      });
      if (!outcome.ok || !outcome.capture) {
        sendJson(res, 502, {
          error: outcome.errorCode ?? "PULL_FAILED",
          message: outcome.message,
        });
        return true;
      }
      setCapturedSession(ctx, sourceId, outcome.capture);
      sendJson(res, 200, { capture: outcome.capture });
      return true;
    }
    const capture = startCaptureSession(ctx, sourceId);
    sendJson(res, 200, { capture });
    return true;
  }

  const captureMatch = /^\/api\/cookie-sync\/sources\/([^/]+)\/capture$/.exec(pathname);
  if (captureMatch?.[1]) {
    const sourceId = safeDecodeURIComponent(captureMatch[1], "sourceId").trim();
    const existing = ctx.cookieSyncRepo.getById(sourceId);
    if (!existing) {
      sendJson(res, 404, {
        error: "NOT_FOUND",
        message: `CookieCloud sync source not found: ${sourceId}`,
      });
      return true;
    }
    if (method === "GET") {
      sendJson(res, 200, { capture: getCaptureState(ctx, sourceId) });
      return true;
    }
    if (method === "DELETE") {
      clearCaptureSession(ctx, sourceId);
      sendJson(res, 200, { capture: { status: "idle" } });
      return true;
    }
  }

  const rotateMatch = /^\/api\/cookie-sync\/sources\/([^/]+)\/rotate$/.exec(pathname);
  if (method === "POST" && rotateMatch?.[1]) {
    const sourceId = safeDecodeURIComponent(rotateMatch[1], "sourceId").trim();
    const body = await readJsonBody<{ rotatePassword?: unknown }>(req).catch(() => ({
      rotatePassword: false,
    }));
    const rotatePassword = assertOptionalBooleanField(body.rotatePassword, "rotatePassword");
    const item = ctx.cookieSyncRepo.rotateCredentials(sourceId, {
      rotatePassword: rotatePassword === true,
    });
    if (!item) {
      sendJson(res, 404, {
        error: "NOT_FOUND",
        message: `CookieCloud sync source not found: ${sourceId}`,
      });
      return true;
    }
    recordAudit(ctx, req, {
      category: "env",
      action: "cookie_sync.rotate",
      resourceType: "cookie_sync_source",
      resourceId: item.sourceId,
      resourceName: item.name,
      summary: `Rotated credentials for CookieCloud sync source "${item.name}"`,
      detail: { secretRotated: true },
    });
    sendJson(res, 200, { item });
    return true;
  }

  const itemMatch = /^\/api\/cookie-sync\/sources\/([^/]+)$/.exec(pathname);
  if (itemMatch?.[1]) {
    const sourceId = safeDecodeURIComponent(itemMatch[1], "sourceId").trim();
    if (method === "PATCH") {
      const existing = ctx.cookieSyncRepo.getById(sourceId);
      if (!existing) {
        sendJson(res, 404, {
          error: "NOT_FOUND",
          message: `CookieCloud sync source not found: ${sourceId}`,
        });
        return true;
      }
      const body = await readJsonBody<{
        name?: unknown;
        mode?: unknown;
        remoteUrl?: unknown;
        pollIntervalMin?: unknown;
        uuid?: unknown;
        password?: unknown;
        enabled?: unknown;
        rules?: unknown;
      }>(req);
      const patch: {
        name?: string;
        mode?: CookieSyncMode;
        remoteUrl?: string | null;
        pollIntervalMin?: number;
        uuid?: string;
        password?: string;
        enabled?: boolean;
        rules?: ReturnType<typeof validateCookieSyncRules>;
      } = {};
      if (body.name !== undefined) {
        patch.name = assertStringField(body.name, "name", 128);
      }
      if (body.mode !== undefined) {
        if (body.mode !== "push" && body.mode !== "pull") {
          throw new ValidationError('Field mode must be "push" or "pull"');
        }
        patch.mode = body.mode;
      }
      const nextMode: CookieSyncMode = patch.mode ?? existing.mode;
      if (body.remoteUrl !== undefined) {
        if (body.remoteUrl === null || body.remoteUrl === "") {
          patch.remoteUrl = null;
        } else {
          patch.remoteUrl = normalizeRemoteCookieCloudUrl(
            assertStringField(body.remoteUrl, "remoteUrl", 512),
          );
        }
      }
      if (nextMode === "pull") {
        const effectiveRemote =
          patch.remoteUrl !== undefined ? patch.remoteUrl : existing.remoteUrl;
        if (!effectiveRemote) {
          throw new ValidationError(
            "Field remoteUrl is required for pull-mode CookieCloud sources",
          );
        }
      }
      if (body.pollIntervalMin !== undefined) {
        patch.pollIntervalMin = validateCookieSyncPollInterval(body.pollIntervalMin);
      }
      if (body.uuid !== undefined) {
        patch.uuid = assertStringField(body.uuid, "uuid", 128);
      }
      if (body.password !== undefined) {
        patch.password = assertStringField(body.password, "password", 128);
      }
      if (body.enabled !== undefined) {
        patch.enabled = assertOptionalBooleanField(body.enabled, "enabled");
      }
      if (body.rules !== undefined) {
        patch.rules = validateCookieSyncRules(body.rules);
      }

      const updated = ctx.cookieSyncRepo.update(sourceId, patch);
      if (!updated) {
        sendJson(res, 404, {
          error: "NOT_FOUND",
          message: `CookieCloud sync source not found: ${sourceId}`,
        });
        return true;
      }
      ctx.cookieSyncPullScheduler.clearSourceState(sourceId);
      const changedFields = Object.keys(patch);
      recordAudit(ctx, req, {
        category: "env",
        action: "cookie_sync.update",
        resourceType: "cookie_sync_source",
        resourceId: updated.sourceId,
        resourceName: updated.name,
        summary: `Updated CookieCloud sync source "${updated.name}" (${changedFields.join(", ") || "fields"})`,
        detail: { changedFields, mode: updated.mode, ruleCount: updated.rules.length },
      });
      sendJson(res, 200, { item: updated });
      return true;
    }

    if (method === "DELETE") {
      const existing = ctx.cookieSyncRepo.getById(sourceId);
      const deleted = ctx.cookieSyncRepo.delete(sourceId);
      if (!deleted) {
        sendJson(res, 404, {
          error: "NOT_FOUND",
          message: `CookieCloud sync source not found: ${sourceId}`,
        });
        return true;
      }
      clearCaptureSession(ctx, sourceId);
      ctx.cookieSyncPullScheduler.clearSourceState(sourceId);
      recordAudit(ctx, req, {
        category: "env",
        action: "cookie_sync.delete",
        resourceType: "cookie_sync_source",
        resourceId: sourceId,
        resourceName: existing?.name,
        summary: `Deleted CookieCloud sync source "${existing?.name ?? sourceId}"`,
      });
      sendJson(res, 200, { deleted: true, sourceId });
      return true;
    }
  }

  return false;
}
