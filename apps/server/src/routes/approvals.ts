import type { IncomingMessage, ServerResponse } from "node:http";
import { type ApprovalStatus, isPlainObject } from "@pilot/contracts";
import { getRequestActor } from "../audit.js";
import type { ControlPlaneContext } from "../context.js";
import {
  FixedWindowRateLimiter,
  readJsonBody,
  safeDecodeURIComponent,
  sendJson,
} from "../http-utils.js";
import { resolveClientIp } from "./auth.js";

const APPROVAL_RESOLVE_RE = /^\/api\/approvals\/([^/]+)\/resolve$/;
const APPROVAL_CANCEL_RE = /^\/api\/approvals\/([^/]+)\/cancel$/;
const APPROVAL_DETAIL_RE = /^\/api\/approvals\/([^/]+)$/;
const publicApprovalRateLimiter = new FixedWindowRateLimiter(20, 60_000, 1_000);

const VALID_STATUSES = new Set<ApprovalStatus>(["pending", "resolved", "expired", "cancelled"]);

function sendResolveOutcome(
  res: ServerResponse,
  outcome: Awaited<ReturnType<ControlPlaneContext["approvalManager"]["resolve"]>>,
): void {
  if (outcome.notFound) {
    sendJson(res, 404, { error: "NOT_FOUND", message: outcome.message ?? "Approval not found" });
    return;
  }
  if (outcome.unauthorized) {
    sendJson(res, 401, {
      error: "INVALID_APPROVAL_TOKEN",
      message: outcome.message ?? "Invalid approval token",
    });
    return;
  }
  sendJson(res, 200, {
    ok: outcome.ok,
    alreadyResolved: outcome.alreadyResolved,
    status: outcome.status,
    ...(outcome.chosenAction ? { chosenAction: outcome.chosenAction } : {}),
    ...(outcome.responseValues ? { responseValues: outcome.responseValues } : {}),
    ...(outcome.triggeredRunId ? { triggeredRunId: outcome.triggeredRunId } : {}),
    ...(outcome.message ? { message: outcome.message } : {}),
    ...(outcome.approval ? { approval: outcome.approval } : {}),
  });
}

/**
 * 公开免会话审批回调入口（挂载于统一鉴权拦截前）：
 * 仅当请求携带 `X-Approval-Token` 请求头时拦截 `POST /api/approvals/:id/resolve`，
 * 供 PWA Service Worker 通知栏按钮在未登录会话下安全提交决策。
 * 未携带该请求头时返回 `false`，交由后续统一鉴权与受保护路由处理。
 */
export async function routePublicApprovalResolve(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  if (method !== "POST") return false;
  const match = APPROVAL_RESOLVE_RE.exec(url.pathname);
  if (!match) return false;

  const rawHeader = req.headers["x-approval-token"];
  const token = (Array.isArray(rawHeader) ? rawHeader[0] : rawHeader)?.trim();
  if (!token) {
    return false;
  }

  const approvalId = safeDecodeURIComponent(match[1] ?? "", "approvalId");
  const limit = publicApprovalRateLimiter.check(`${resolveClientIp(req)}:${approvalId}`);
  if (!limit.allowed) {
    sendJson(res, 429, {
      error: "TOO_MANY_REQUESTS",
      retryAfterSec: limit.retryAfterSec,
      message: "Too many approval resolve attempts; please try again later",
    });
    return true;
  }
  const body = await readJsonBody<{ action?: unknown; values?: unknown }>(req);
  const action = typeof body.action === "string" ? body.action.trim() : "";
  if (!action) {
    sendJson(res, 400, { error: "BAD_REQUEST", message: "action is required" });
    return true;
  }
  const values = isPlainObject(body.values) ? body.values : undefined;

  const outcome = await ctx.approvalManager.resolve({
    approvalId,
    action,
    resolvedBy: `approval_token:${approvalId}`,
    actorType: "token",
    values,
    token,
  });

  sendResolveOutcome(res, outcome);
  return true;
}

/**
 * 受保护的审批管理路由（需管理员会话或 API Bearer Token）：
 * - `GET /api/approvals`
 * - `GET /api/approvals/:id`
 * - `POST /api/approvals/:id/resolve`
 * - `POST /api/approvals/:id/cancel`
 */
export async function routeApprovalRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/api/approvals") {
    const rawStatus = url.searchParams.get("status")?.trim() as ApprovalStatus | undefined;
    const status = rawStatus && VALID_STATUSES.has(rawStatus) ? rawStatus : undefined;
    const rawLimit = Number(url.searchParams.get("limit") ?? 50);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.floor(rawLimit))) : 50;
    const items = ctx.approvalManager.list({ status, limit });
    const pendingCount = ctx.approvalManager.countPending();
    sendJson(res, 200, { items, pendingCount });
    return true;
  }

  const resolveMatch = APPROVAL_RESOLVE_RE.exec(pathname);
  if (method === "POST" && resolveMatch) {
    const approvalId = safeDecodeURIComponent(resolveMatch[1] ?? "", "approvalId");
    const body = await readJsonBody<{ action?: unknown; values?: unknown }>(req);
    const action = typeof body.action === "string" ? body.action.trim() : "";
    if (!action) {
      sendJson(res, 400, { error: "BAD_REQUEST", message: "action is required" });
      return true;
    }
    const values = isPlainObject(body.values) ? body.values : undefined;
    const actor = getRequestActor(req);
    const outcome = await ctx.approvalManager.resolve({
      approvalId,
      action,
      resolvedBy: actor?.actorLabel ?? "admin",
      actorType: actor?.actorType ?? "admin",
      values,
    });
    sendResolveOutcome(res, outcome);
    return true;
  }

  const cancelMatch = APPROVAL_CANCEL_RE.exec(pathname);
  if (method === "POST" && cancelMatch) {
    const approvalId = safeDecodeURIComponent(cancelMatch[1] ?? "", "approvalId");
    const body = await readJsonBody<{ note?: unknown }>(req).catch(
      () => ({}) as { note?: unknown },
    );
    const note = typeof body.note === "string" && body.note.trim() ? body.note.trim() : undefined;
    const actor = getRequestActor(req);
    const cancelled = ctx.approvalManager.cancel(
      approvalId,
      actor?.actorLabel ?? "admin",
      note,
      actor?.actorType ?? "admin",
    );
    if (!cancelled) {
      sendJson(res, 404, {
        error: "NOT_FOUND",
        message: "Pending approval request not found",
      });
      return true;
    }
    sendJson(res, 200, { ok: true, approval: cancelled });
    return true;
  }

  const detailMatch = APPROVAL_DETAIL_RE.exec(pathname);
  if (method === "GET" && detailMatch) {
    const approvalId = safeDecodeURIComponent(detailMatch[1] ?? "", "approvalId");
    const item = ctx.approvalManager.getById(approvalId);
    if (!item) {
      sendJson(res, 404, { error: "NOT_FOUND", message: "Approval request not found" });
      return true;
    }
    sendJson(res, 200, { approval: item });
    return true;
  }

  return false;
}
