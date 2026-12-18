import { timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  type AppLocale,
  type ApprovalStatus,
  createMessageCatalog,
  isPlainObject,
} from "@pilot/contracts";
import { buildFeishuResolvedCard } from "@pilot/core";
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
const APPROVAL_ATTACHMENT_RE = /^\/api\/approvals\/([^/]+)\/attachments\/([^/]+)$/;
const APPROVAL_DETAIL_RE = /^\/api\/approvals\/([^/]+)$/;
const TELEGRAM_CALLBACK_RE = /^\/api\/approvals\/callbacks\/telegram\/([^/]+)$/;
const FEISHU_CALLBACK_RE = /^\/api\/approvals\/callbacks\/feishu\/([^/]+)$/;
const TELEGRAM_CB_DATA_RE = /^pl:apr:([^:]+):(.+)$/;

const publicApprovalRateLimiter = new FixedWindowRateLimiter(20, 60_000, 1_000);
const channelCallbackRateLimiter = new FixedWindowRateLimiter(60, 60_000, 1_000);

const VALID_STATUSES = new Set<ApprovalStatus>(["pending", "resolved", "expired", "cancelled"]);
const CLEARABLE_STATUSES = new Set<"resolved" | "expired" | "cancelled">([
  "resolved",
  "expired",
  "cancelled",
]);

function safeSecretEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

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

// 审批渠道（飞书 / Telegram）交互回调提示文案
const tApprovalCallback = createMessageCatalog({
  "en-US": {
    "approval.callback.notFound": "Approval record not found",
    "approval.callback.alreadyResolvedWithLabel": "Already handled on another device ({label})",
    "approval.callback.alreadyResolved": "Already handled on another device",
    "approval.callback.expired": "This approval has expired",
    "approval.callback.failed": "Failed to process approval",
    "approval.callback.resolvedWithLabel": "Handled: {label}",
    "approval.callback.resolved": "Handled",
  },
  "zh-CN": {
    "approval.callback.notFound": "审批记录不存在",
    "approval.callback.alreadyResolvedWithLabel": "已由其他设备处理（{label}）",
    "approval.callback.alreadyResolved": "已由其他设备处理",
    "approval.callback.expired": "该审批已过期",
    "approval.callback.failed": "审批处理失败",
    "approval.callback.resolvedWithLabel": "已处理：{label}",
    "approval.callback.resolved": "已处理",
  },
});

function formatChannelCallbackFeedback(
  locale: AppLocale | undefined,
  outcome: Awaited<ReturnType<ControlPlaneContext["approvalManager"]["resolve"]>>,
  chosenLabel?: string,
): {
  ok: boolean;
  toastType: "success" | "info" | "error";
  text: string;
  template: "green" | "grey" | "red";
} {
  if (outcome.notFound) {
    return {
      ok: false,
      toastType: "error",
      text: tApprovalCallback(locale, "approval.callback.notFound"),
      template: "red",
    };
  }
  if (outcome.alreadyResolved) {
    return {
      ok: true,
      toastType: "info",
      text: chosenLabel
        ? tApprovalCallback(locale, "approval.callback.alreadyResolvedWithLabel", {
            label: chosenLabel,
          })
        : tApprovalCallback(locale, "approval.callback.alreadyResolved"),
      template: "grey",
    };
  }
  if (outcome.status === "expired") {
    return {
      ok: false,
      toastType: "error",
      text: tApprovalCallback(locale, "approval.callback.expired"),
      template: "grey",
    };
  }
  if (!outcome.ok) {
    return {
      ok: false,
      toastType: "error",
      text: outcome.message || tApprovalCallback(locale, "approval.callback.failed"),
      template: "red",
    };
  }
  return {
    ok: true,
    toastType: "success",
    text: chosenLabel
      ? tApprovalCallback(locale, "approval.callback.resolvedWithLabel", { label: chosenLabel })
      : tApprovalCallback(locale, "approval.callback.resolved"),
    template: "green",
  };
}

async function postTelegramApi(
  fetchImpl: typeof fetch,
  apiBase: string,
  botToken: string,
  methodName: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    await fetchImpl(`${apiBase}/bot${botToken}/${methodName}`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch {
    // 回调 UI 反馈属于最佳努力，不阻塞主审批状态返回
  } finally {
    clearTimeout(timer);
  }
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
 * 第三方渠道原生审批交互回调入口（挂载于统一鉴权拦截前）：
 * - `POST /api/approvals/callbacks/telegram/:channelId`（校验 `X-Telegram-Bot-Api-Secret-Token` 与 `chatId`）
 * - `POST /api/approvals/callbacks/feishu/:channelId`（校验 `verificationToken`，支持 URL 校验与卡片回调 v1/v2）
 */
export async function routePublicChannelApprovalCallback(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<boolean> {
  if (method !== "POST") return false;

  const tgMatch = TELEGRAM_CALLBACK_RE.exec(url.pathname);
  if (tgMatch) {
    const channelId = safeDecodeURIComponent(tgMatch[1] ?? "", "channelId");
    const limit = channelCallbackRateLimiter.check(`${resolveClientIp(req)}:tg:${channelId}`);
    if (!limit.allowed) {
      sendJson(res, 429, { error: "TOO_MANY_REQUESTS", retryAfterSec: limit.retryAfterSec });
      return true;
    }
    const channel = ctx.notificationRepo
      .listChannels()
      .find((c) => c.channelId === channelId && c.type === "telegram" && c.enabled);
    if (!channel) {
      sendJson(res, 404, { error: "NOT_FOUND", message: "Telegram channel not found or disabled" });
      return true;
    }
    const expectedSecret =
      typeof channel.config?.webhookSecret === "string" ? channel.config.webhookSecret.trim() : "";
    if (!expectedSecret) {
      sendJson(res, 403, {
        error: "WEBHOOK_SECRET_NOT_CONFIGURED",
        message: "Configure webhookSecret on this Telegram channel to enable interactive callbacks",
      });
      return true;
    }
    const rawHeader = req.headers["x-telegram-bot-api-secret-token"];
    const incomingSecret = (Array.isArray(rawHeader) ? rawHeader[0] : rawHeader)?.trim() ?? "";
    if (!incomingSecret || !safeSecretEqual(incomingSecret, expectedSecret)) {
      sendJson(res, 401, { error: "UNAUTHORIZED", message: "Invalid Telegram webhook secret" });
      return true;
    }

    const update = await readJsonBody<Record<string, unknown>>(req);
    const cbq = isPlainObject(update.callback_query) ? update.callback_query : undefined;
    if (!cbq) {
      sendJson(res, 200, { ok: true, ignored: true });
      return true;
    }

    const callbackQueryId = typeof cbq.id === "string" ? cbq.id : "";
    const cbData = typeof cbq.data === "string" ? cbq.data : "";
    const cbMessage = isPlainObject(cbq.message) ? cbq.message : undefined;
    const cbChat = cbMessage && isPlainObject(cbMessage.chat) ? cbMessage.chat : undefined;
    const incomingChatId = cbChat?.id !== undefined ? String(cbChat.id).trim() : "";
    const configuredChatId =
      typeof channel.config?.chatId === "string" ? channel.config.chatId.trim() : "";
    if (!configuredChatId || incomingChatId !== configuredChatId) {
      sendJson(res, 403, { error: "FORBIDDEN", message: "Chat ID mismatch" });
      return true;
    }

    const parsed = TELEGRAM_CB_DATA_RE.exec(cbData);
    if (!parsed) {
      sendJson(res, 200, { ok: true, ignored: true });
      return true;
    }
    const approvalId = parsed[1] ?? "";
    const actionId = parsed[2] ?? "";

    const from = isPlainObject(cbq.from) ? cbq.from : undefined;
    const actorSuffix =
      (typeof from?.username === "string" && from.username.trim()) ||
      (from?.id !== undefined ? String(from.id) : "user");

    const existing = ctx.approvalManager.getById(approvalId);
    const chosenSpec = existing?.actions.find((a) => a.id === actionId);
    let outcome: Awaited<ReturnType<ControlPlaneContext["approvalManager"]["resolve"]>>;
    try {
      outcome = await ctx.approvalManager.resolve({
        approvalId,
        action: actionId,
        resolvedBy: `telegram:${actorSuffix}`,
        actorType: "token",
      });
    } catch (err) {
      outcome = {
        ok: false,
        alreadyResolved: false,
        status: existing?.status ?? "pending",
        message: err instanceof Error ? err.message : String(err),
      };
    }

    const resolvedSpec =
      outcome.approval?.actions.find((a) => a.id === (outcome.chosenAction ?? actionId)) ??
      chosenSpec;
    const locale = ctx.configRepo?.getConfig().console.locale;
    const feedback = formatChannelCallbackFeedback(locale, outcome, resolvedSpec?.label);

    const botToken =
      typeof channel.config?.botToken === "string" ? channel.config.botToken.trim() : "";
    const apiBase =
      typeof channel.config?.apiBase === "string" && channel.config.apiBase.trim()
        ? channel.config.apiBase.trim().replace(/\/+$/, "")
        : "https://api.telegram.org";

    if (botToken && callbackQueryId) {
      await postTelegramApi(fetchImpl, apiBase, botToken, "answerCallbackQuery", {
        callback_query_id: callbackQueryId,
        text: feedback.text,
      });
    }
    if (
      botToken &&
      cbMessage?.message_id !== undefined &&
      (outcome.ok || outcome.status === "expired")
    ) {
      await postTelegramApi(fetchImpl, apiBase, botToken, "editMessageReplyMarkup", {
        chat_id: configuredChatId,
        message_id: cbMessage.message_id,
        reply_markup: { inline_keyboard: [] },
      });
    }

    sendJson(res, 200, {
      ok: outcome.ok,
      alreadyResolved: outcome.alreadyResolved,
      status: outcome.status,
      ...(outcome.chosenAction ? { chosenAction: outcome.chosenAction } : {}),
      ...(outcome.triggeredRunId ? { triggeredRunId: outcome.triggeredRunId } : {}),
    });
    return true;
  }

  const feishuMatch = FEISHU_CALLBACK_RE.exec(url.pathname);
  if (feishuMatch) {
    const channelId = safeDecodeURIComponent(feishuMatch[1] ?? "", "channelId");
    const limit = channelCallbackRateLimiter.check(`${resolveClientIp(req)}:feishu:${channelId}`);
    if (!limit.allowed) {
      sendJson(res, 429, { error: "TOO_MANY_REQUESTS", retryAfterSec: limit.retryAfterSec });
      return true;
    }
    const channel = ctx.notificationRepo
      .listChannels()
      .find((c) => c.channelId === channelId && c.type === "feishu" && c.enabled);
    if (!channel) {
      sendJson(res, 404, { error: "NOT_FOUND", message: "Feishu channel not found or disabled" });
      return true;
    }
    const expectedToken =
      typeof channel.config?.verificationToken === "string"
        ? channel.config.verificationToken.trim()
        : "";
    if (!expectedToken) {
      sendJson(res, 403, {
        error: "VERIFICATION_TOKEN_NOT_CONFIGURED",
        message:
          "Configure verificationToken on this Feishu channel to enable interactive callbacks",
      });
      return true;
    }

    const body = await readJsonBody<Record<string, unknown>>(req);
    const isV2 = body.schema === "2.0";
    const header = isPlainObject(body.header) ? body.header : undefined;
    const incomingToken =
      typeof header?.token === "string"
        ? header.token.trim()
        : typeof body.token === "string"
          ? body.token.trim()
          : "";
    if (!incomingToken || !safeSecretEqual(incomingToken, expectedToken)) {
      sendJson(res, 401, { error: "UNAUTHORIZED", message: "Invalid Feishu verification token" });
      return true;
    }

    if (body.type === "url_verification" && typeof body.challenge === "string") {
      sendJson(res, 200, { challenge: body.challenge });
      return true;
    }

    const eventObj = isV2 && isPlainObject(body.event) ? body.event : undefined;
    const actionObj = isV2
      ? isPlainObject(eventObj?.action)
        ? eventObj.action
        : undefined
      : isPlainObject(body.action)
        ? body.action
        : undefined;
    const actionVal = isPlainObject(actionObj?.value) ? actionObj.value : undefined;
    if (actionVal?.pilot !== "approval") {
      sendJson(res, 200, { ok: true, ignored: true });
      return true;
    }

    const approvalId = typeof actionVal.approvalId === "string" ? actionVal.approvalId.trim() : "";
    const actionId = typeof actionVal.action === "string" ? actionVal.action.trim() : "";
    if (!approvalId || !actionId) {
      sendJson(res, 400, { error: "BAD_REQUEST", message: "Missing approvalId or action" });
      return true;
    }

    const operator = isPlainObject(eventObj?.operator) ? eventObj.operator : undefined;
    const openId =
      (typeof operator?.open_id === "string" && operator.open_id.trim()) ||
      (typeof body.open_id === "string" && body.open_id.trim()) ||
      "user";

    const existing = ctx.approvalManager.getById(approvalId);
    const chosenSpec = existing?.actions.find((a) => a.id === actionId);
    let outcome: Awaited<ReturnType<ControlPlaneContext["approvalManager"]["resolve"]>>;
    try {
      outcome = await ctx.approvalManager.resolve({
        approvalId,
        action: actionId,
        resolvedBy: `feishu:${openId}`,
        actorType: "token",
      });
    } catch (err) {
      outcome = {
        ok: false,
        alreadyResolved: false,
        status: existing?.status ?? "pending",
        message: err instanceof Error ? err.message : String(err),
      };
    }

    const approval = outcome.approval ?? existing;
    const resolvedSpec =
      approval?.actions.find((a) => a.id === (outcome.chosenAction ?? actionId)) ?? chosenSpec;
    const locale = ctx.configRepo?.getConfig().console.locale;
    const feedback = formatChannelCallbackFeedback(locale, outcome, resolvedSpec?.label);

    const updatedCard = buildFeishuResolvedCard({
      title: approval?.title ?? "Pilotlight Approval",
      body: approval?.body,
      statusText: feedback.text,
      template: feedback.template,
    });

    if (isV2) {
      sendJson(res, 200, {
        toast: {
          type: feedback.toastType,
          content: feedback.text,
        },
        card: {
          type: "raw",
          data: updatedCard,
        },
      });
    } else {
      sendJson(res, 200, updatedCard);
    }
    return true;
  }

  return false;
}

/**
 * 受保护的审批管理路由（需管理员会话或 API Bearer Token）：
 * - `GET /api/approvals`（支持 `?status=...&runId=...&limit=...`）
 * - `DELETE /api/approvals`（清空已结束的历史审批，支持可选 `?status=resolved|expired|cancelled`）
 * - `GET /api/approvals/:id`
 * - `GET /api/approvals/:id/attachments/:attachmentId`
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
    const runId = url.searchParams.get("runId")?.trim() || undefined;
    const rawLimit = Number(url.searchParams.get("limit") ?? 50);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.floor(rawLimit))) : 50;
    const items = ctx.approvalManager.list({ status, runId, limit });
    const pendingCount = ctx.approvalManager.countPending();
    const finishedCount = ctx.approvalManager.countFinished();
    sendJson(res, 200, { items, pendingCount, finishedCount });
    return true;
  }

  if (method === "DELETE" && pathname === "/api/approvals") {
    const rawStatus = url.searchParams.get("status")?.trim();
    if (rawStatus && !CLEARABLE_STATUSES.has(rawStatus as "resolved" | "expired" | "cancelled")) {
      sendJson(res, 400, {
        error: "BAD_REQUEST",
        message: "Only finished approval statuses (resolved, expired, cancelled) can be cleared",
      });
      return true;
    }
    const status = rawStatus as "resolved" | "expired" | "cancelled" | undefined;
    const actor = getRequestActor(req);
    const deleted = await ctx.approvalManager.clearHistory({
      status,
      actor: actor?.actorLabel ?? "admin",
      actorType: actor?.actorType ?? "admin",
    });
    sendJson(res, 200, { ok: true, deleted });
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

  const attachmentMatch = APPROVAL_ATTACHMENT_RE.exec(pathname);
  if (method === "GET" && attachmentMatch) {
    const approvalId = safeDecodeURIComponent(attachmentMatch[1] ?? "", "approvalId");
    const attachmentId = safeDecodeURIComponent(attachmentMatch[2] ?? "", "attachmentId");
    const found = await ctx.approvalManager.getAttachmentStreamTarget(approvalId, attachmentId);
    if (found.status === "redacted") {
      sendJson(res, 410, {
        error: "ATTACHMENT_REDACTED",
        message: "Sensitive attachment has been cleared after resolution",
      });
      return true;
    }
    if (found.status === "not_found") {
      sendJson(res, 404, { error: "NOT_FOUND", message: "Approval attachment not found" });
      return true;
    }
    const safeFileName = Array.from(found.meta.name, (ch) => {
      const code = ch.codePointAt(0) ?? 0;
      return ch === '"' || ch === "\\" || ch === ";" || code < 0x20 || code === 0x7f ? "_" : ch;
    }).join("");
    const rfc5987Name = encodeURIComponent(found.meta.name).replace(
      /['()*]/g,
      (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    const disposition = found.meta.kind === "file" ? "attachment" : "inline";
    res.writeHead(200, {
      "Content-Type": found.meta.mimeType || "application/octet-stream",
      "Content-Length": String(found.sizeBytes),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "Content-Disposition": `${disposition}; filename="${safeFileName}"; filename*=UTF-8''${rfc5987Name}`,
    });
    const stream = fs.createReadStream(found.absFile);
    res.on("close", () => {
      if (!res.writableEnded) {
        stream.destroy();
      }
    });
    stream.on("error", () => {
      if (!res.headersSent) {
        sendJson(res, 404, { error: "NOT_FOUND", message: "Approval attachment not found" });
      } else {
        res.destroy();
      }
    });
    stream.pipe(res);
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
