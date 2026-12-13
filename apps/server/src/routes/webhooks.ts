import type { IncomingMessage, ServerResponse } from "node:http";
import {
  DEFAULT_HEADLESS_POOL_ID,
  isHeadlessTargetId,
  type TargetKind,
  ValidationError,
} from "@pilot/contracts";
import type { WebhookActionKind } from "@pilot/storage";
import { recordAudit } from "../audit.js";
import type { ControlPlaneContext } from "../context.js";
import {
  assertOptionalBooleanField,
  assertOptionalPlainObject,
  assertOptionalStringField,
  assertStringField,
  readJsonBody,
  safeDecodeURIComponent,
  sendJson,
} from "../http-utils.js";

const TERMINAL_RUN_STATUSES = new Set(["success", "failed", "stopped"]);
const MAX_WEBHOOK_WAITERS = 32;
let activeWebhookWaiters = 0;

async function waitForRunCompletion(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  runId: string,
  waitMs: number,
): Promise<ReturnType<ControlPlaneContext["runRepo"]["getRun"]>> {
  const initial = ctx.runRepo.getRun(runId);
  if (initial && TERMINAL_RUN_STATUSES.has(initial.status)) {
    return initial;
  }
  if (activeWebhookWaiters >= MAX_WEBHOOK_WAITERS) {
    return initial;
  }
  activeWebhookWaiters += 1;
  try {
    return await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        off();
        req.off("close", done);
        res.off("close", done);
        resolve(ctx.runRepo.getRun(runId));
      };
      const off = ctx.eventBus.on("run:updated", (evt) => {
        if (evt.runId === runId && TERMINAL_RUN_STATUSES.has(evt.status)) {
          done();
        }
      });
      const timer = setTimeout(done, waitMs);
      timer.unref?.();
      req.once("close", done);
      res.once("close", done);
      const check = ctx.runRepo.getRun(runId);
      if (check && TERMINAL_RUN_STATUSES.has(check.status)) {
        done();
      }
    });
  } finally {
    activeWebhookWaiters = Math.max(0, activeWebhookWaiters - 1);
  }
}

/**
 * 公开 Webhook 触发入口（位于统一鉴权拦截之前，通过高熵随机 secret 鉴权）。
 * 支持 POST /api/webhooks/trigger/:secret 与 GET /api/webhooks/trigger/:secret
 */
export async function routePublicWebhookTrigger(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  if (method !== "POST" && method !== "GET") return false;
  const match = /^\/api\/webhooks\/trigger\/([^/]+)$/.exec(url.pathname);
  if (!match?.[1]) return false;

  const secret = safeDecodeURIComponent(match[1]).trim();
  if (!secret) {
    sendJson(res, 404, { error: "WEBHOOK_NOT_FOUND", message: "Invalid webhook token" });
    return true;
  }

  const webhook = ctx.webhookRepo.getBySecret(secret);
  if (!webhook) {
    sendJson(res, 404, { error: "WEBHOOK_NOT_FOUND", message: "Webhook not found" });
    return true;
  }
  if (!webhook.enabled) {
    recordAudit(ctx, req, {
      category: "webhook",
      action: "webhook.trigger",
      outcome: "denied",
      resourceType: "webhook",
      resourceId: webhook.webhookId,
      resourceName: webhook.name,
      summary: `Rejected trigger for disabled webhook "${webhook.name}"`,
      detail: { reason: "disabled" },
      actor: { actorType: "webhook", actorId: webhook.webhookId, actorLabel: webhook.name },
    });
    sendJson(res, 403, {
      error: "WEBHOOK_DISABLED",
      message: `Webhook "${webhook.name}" is disabled`,
    });
    return true;
  }

  let body: Record<string, unknown> = {};
  if (method === "POST") {
    body = await readJsonBody<Record<string, unknown>>(req);
  }

  let scheduleDef: ReturnType<ControlPlaneContext["scheduleRepo"]["getSchedule"]> | undefined;
  if (webhook.actionKind === "schedule") {
    if (!webhook.scheduleId) {
      throw new ValidationError("Webhook is not bound to a schedule");
    }
    scheduleDef = ctx.scheduleRepo.getSchedule(webhook.scheduleId);
    if (!scheduleDef) {
      sendJson(res, 404, {
        error: "SCHEDULE_NOT_FOUND",
        message: `Schedule not found: ${webhook.scheduleId}`,
      });
      return true;
    }
  }

  const effectiveTargetKind: TargetKind =
    webhook.actionKind === "schedule"
      ? (scheduleDef?.targetKind ?? webhook.targetKind)
      : webhook.targetKind;
  const requestedTargetId =
    assertOptionalStringField(body.targetId, "targetId", 128)?.trim() ||
    url.searchParams.get("targetId")?.trim();

  if (effectiveTargetKind === "device") {
    if (requestedTargetId && webhook.targetId && requestedTargetId !== webhook.targetId) {
      recordAudit(ctx, req, {
        category: "webhook",
        action: "webhook.trigger",
        outcome: "denied",
        resourceType: "webhook",
        resourceId: webhook.webhookId,
        resourceName: webhook.name,
        summary: `Rejected target override on webhook "${webhook.name}"`,
        detail: { reason: "target_override_denied", requestedTargetId },
        actor: { actorType: "webhook", actorId: webhook.webhookId, actorLabel: webhook.name },
      });
      sendJson(res, 403, {
        error: "WEBHOOK_TARGET_OVERRIDE_DENIED",
        message: "Device webhook does not allow overriding the bound targetId",
      });
      return true;
    }
  } else if (requestedTargetId && !isHeadlessTargetId(requestedTargetId)) {
    throw new ValidationError(
      `Invalid headless targetId "${requestedTargetId}": must start with "headless:"`,
    );
  }

  const effectiveTargetId =
    effectiveTargetKind === "headless"
      ? requestedTargetId ||
        (isHeadlessTargetId(webhook.targetId) ? webhook.targetId : DEFAULT_HEADLESS_POOL_ID)
      : webhook.targetId || requestedTargetId || "";

  if (effectiveTargetKind === "device") {
    const deviceRec = effectiveTargetId ? ctx.deviceRepo.getById(effectiveTargetId) : undefined;
    if (!deviceRec) {
      sendJson(res, 404, {
        error: "DEVICE_NOT_FOUND",
        message: `Target device not found: ${effectiveTargetId}`,
      });
      return true;
    }
  }

  let queryParamsObj: Record<string, unknown> = {};
  const rawQueryParams = url.searchParams.get("params")?.trim();
  if (rawQueryParams) {
    try {
      const parsed = JSON.parse(rawQueryParams) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        queryParamsObj = parsed as Record<string, unknown>;
      } else {
        throw new ValidationError("Query parameter params must be a JSON object");
      }
    } catch (err) {
      if (err instanceof ValidationError) throw err;
      throw new ValidationError("Query parameter params is not valid JSON");
    }
  }
  const bodyParams = assertOptionalPlainObject(body.params, "params") ?? {};
  const mergedParams = { ...webhook.defaultParams, ...queryParamsObj, ...bodyParams };
  const waitSecRaw = Number(body.waitSec ?? url.searchParams.get("waitSec") ?? 0);
  const waitSec = Number.isFinite(waitSecRaw) ? Math.max(0, Math.min(60, waitSecRaw)) : 0;

  let runId: string;
  let initialStatus = "queued";

  if (webhook.actionKind === "schedule" && scheduleDef) {
    const steps = scheduleDef.steps.map((activityId) => ({ activityId }));
    const started = await ctx.runManager.startQueueRun({
      targetKind: effectiveTargetKind,
      targetId: effectiveTargetId,
      label: `Webhook: ${webhook.name} (${scheduleDef.label})`,
      steps,
      allowedTaskKinds: scheduleDef.taskKinds.length > 0 ? scheduleDef.taskKinds : undefined,
      taskTimeoutSeconds: scheduleDef.taskTimeoutSeconds,
      retryLimit: scheduleDef.retryLimit,
      retryDelaySeconds: scheduleDef.retryDelaySeconds,
      busyPolicy: "queue",
      recovery: effectiveTargetKind === "headless" ? scheduleDef.recovery : undefined,
    });
    runId = started.runId;
    initialStatus = started.status ?? "running";
  } else {
    if (!webhook.scriptId) {
      throw new ValidationError("Webhook is not bound to a script");
    }
    const scriptRec = ctx.scriptRepo.getById(webhook.scriptId);
    if (!scriptRec) {
      sendJson(res, 404, {
        error: "SCRIPT_NOT_FOUND",
        message: `Target script not found: ${webhook.scriptId}`,
      });
      return true;
    }
    const started = await ctx.runManager.startScriptRun({
      targetKind: effectiveTargetKind,
      targetId: effectiveTargetId,
      scriptId: webhook.scriptId,
      entryId: webhook.entryId,
      params: Object.keys(mergedParams).length > 0 ? mergedParams : undefined,
      busyPolicy: "queue",
    });
    runId = started.runId;
    initialStatus = started.status ?? "running";
  }

  ctx.webhookRepo.markTriggered(webhook.webhookId, runId);
  recordAudit(ctx, req, {
    category: "webhook",
    action: "webhook.trigger",
    resourceType: "webhook",
    resourceId: webhook.webhookId,
    resourceName: webhook.name,
    summary: `Triggered webhook "${webhook.name}"`,
    detail: {
      actionKind: webhook.actionKind,
      targetKind: effectiveTargetKind,
      targetId: effectiveTargetId,
      runId,
    },
    actor: { actorType: "webhook", actorId: webhook.webhookId, actorLabel: webhook.name },
  });

  if (waitSec > 0) {
    const finalRun = await waitForRunCompletion(req, res, ctx, runId, waitSec * 1000);
    if (finalRun && TERMINAL_RUN_STATUSES.has(finalRun.status)) {
      sendJson(res, 200, {
        ok: finalRun.status === "success",
        webhookId: webhook.webhookId,
        runId,
        targetKind: effectiveTargetKind,
        targetId: effectiveTargetId,
        status: finalRun.status,
        startedAt: finalRun.startedAt,
        finishedAt: finalRun.finishedAt,
        durationMs: finalRun.finishedAt
          ? Math.max(0, finalRun.finishedAt - finalRun.startedAt)
          : undefined,
        summary: finalRun.summary,
      });
      return true;
    }
  }

  sendJson(res, 202, {
    ok: true,
    webhookId: webhook.webhookId,
    runId,
    targetKind: effectiveTargetKind,
    targetId: effectiveTargetId,
    status: initialStatus,
  });
  return true;
}

/**
 * 受保护的 Webhook 管理接口（CRUD + 轮换密钥）。
 */
export async function routeWebhookManagementRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/api/webhooks") {
    sendJson(res, 200, { items: ctx.webhookRepo.list() });
    return true;
  }

  if (method === "POST" && pathname === "/api/webhooks") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const name = assertStringField(body.name, "name", 128).trim();
    const actionKindRaw = assertOptionalStringField(body.actionKind, "actionKind", 16) ?? "script";
    if (actionKindRaw !== "script" && actionKindRaw !== "schedule") {
      throw new ValidationError('actionKind must be "script" or "schedule"');
    }
    const actionKind = actionKindRaw as WebhookActionKind;
    const scriptId = assertOptionalStringField(body.scriptId, "scriptId", 128)?.trim();
    const entryId = assertOptionalStringField(body.entryId, "entryId", 128)?.trim();
    const scheduleId = assertOptionalStringField(body.scheduleId, "scheduleId", 128)?.trim();

    let boundScript: ReturnType<ControlPlaneContext["scriptRepo"]["getById"]> | undefined;
    let boundSchedule: ReturnType<ControlPlaneContext["scheduleRepo"]["getSchedule"]> | undefined;
    if (actionKind === "script") {
      if (!scriptId) {
        throw new ValidationError("Script webhook requires scriptId");
      }
      boundScript = ctx.scriptRepo.getById(scriptId);
      if (!boundScript) {
        throw new ValidationError(`Target script not found: ${scriptId}`);
      }
    } else {
      if (!scheduleId) {
        throw new ValidationError("Schedule webhook requires scheduleId");
      }
      boundSchedule = ctx.scheduleRepo.getSchedule(scheduleId);
      if (!boundSchedule) {
        throw new ValidationError(`Schedule not found: ${scheduleId}`);
      }
    }

    const explicitTargetKind = assertOptionalStringField(body.targetKind, "targetKind", 16);
    if (
      explicitTargetKind !== undefined &&
      explicitTargetKind !== "device" &&
      explicitTargetKind !== "headless"
    ) {
      throw new ValidationError('targetKind must be "device" or "headless"');
    }
    const scriptPlatforms = (boundScript?.manifest as { platforms?: string[] } | undefined)
      ?.platforms;
    const inferredTargetKind: TargetKind =
      actionKind === "schedule"
        ? (boundSchedule?.targetKind ?? "device")
        : Array.isArray(scriptPlatforms) &&
            scriptPlatforms.length === 1 &&
            scriptPlatforms[0] === "headless"
          ? "headless"
          : "device";
    const targetKind: TargetKind =
      (explicitTargetKind as TargetKind | undefined) ?? inferredTargetKind;

    let targetId: string = DEFAULT_HEADLESS_POOL_ID;
    if (targetKind === "device") {
      targetId = assertStringField(body.targetId, "targetId", 128).trim();
      if (!ctx.deviceRepo.getById(targetId)) {
        throw new ValidationError(`Unregistered device: ${targetId}`);
      }
    } else {
      const rawHeadlessTargetId = assertOptionalStringField(body.targetId, "targetId", 128)?.trim();
      if (rawHeadlessTargetId && isHeadlessTargetId(rawHeadlessTargetId)) {
        targetId = rawHeadlessTargetId;
      }
    }

    const defaultParams = assertOptionalPlainObject(body.defaultParams, "defaultParams") ?? {};
    const enabled = assertOptionalBooleanField(body.enabled, "enabled") ?? true;

    const item = ctx.webhookRepo.create({
      name,
      actionKind,
      targetKind,
      targetId,
      scriptId: actionKind === "script" ? scriptId : undefined,
      entryId: actionKind === "script" ? entryId : undefined,
      scheduleId: actionKind === "schedule" ? scheduleId : undefined,
      defaultParams,
      enabled,
    });
    recordAudit(ctx, req, {
      category: "webhook",
      action: "webhook.create",
      resourceType: "webhook",
      resourceId: item.webhookId,
      resourceName: item.name,
      summary: `Created webhook "${item.name}"`,
      detail: {
        actionKind: item.actionKind,
        targetKind: item.targetKind,
        targetId: item.targetId,
        scriptId: item.scriptId,
        scheduleId: item.scheduleId,
        enabled: item.enabled,
      },
    });
    sendJson(res, 200, { item });
    return true;
  }

  const rotateMatch = /^\/api\/webhooks\/([^/]+)\/rotate$/.exec(pathname);
  if (method === "POST" && rotateMatch?.[1]) {
    const webhookId = safeDecodeURIComponent(rotateMatch[1]).trim();
    const item = ctx.webhookRepo.rotateSecret(webhookId);
    if (!item) {
      sendJson(res, 404, { error: "WEBHOOK_NOT_FOUND", webhookId });
      return true;
    }
    recordAudit(ctx, req, {
      category: "webhook",
      action: "webhook.rotate_secret",
      resourceType: "webhook",
      resourceId: item.webhookId,
      resourceName: item.name,
      summary: `Rotated secret for webhook "${item.name}"`,
    });
    sendJson(res, 200, { item });
    return true;
  }

  const singleMatch = /^\/api\/webhooks\/([^/]+)$/.exec(pathname);
  if (singleMatch?.[1]) {
    const webhookId = safeDecodeURIComponent(singleMatch[1]).trim();
    if (method === "PATCH") {
      const existing = ctx.webhookRepo.getById(webhookId);
      if (!existing) {
        sendJson(res, 404, { error: "WEBHOOK_NOT_FOUND", webhookId });
        return true;
      }
      const body = await readJsonBody<Record<string, unknown>>(req);
      const patch: Parameters<ControlPlaneContext["webhookRepo"]["update"]>[1] = {};
      if (body.name !== undefined) {
        patch.name = assertStringField(body.name, "name", 128).trim();
      }
      if (body.enabled !== undefined) {
        patch.enabled = assertOptionalBooleanField(body.enabled, "enabled");
      }
      if (body.targetKind !== undefined) {
        const tk = assertStringField(body.targetKind, "targetKind", 16).trim();
        if (tk !== "device" && tk !== "headless") {
          throw new ValidationError('targetKind must be "device" or "headless"');
        }
        patch.targetKind = tk;
        if (tk === "headless") {
          const rawTid = assertOptionalStringField(body.targetId, "targetId", 128)?.trim();
          patch.targetId = rawTid && isHeadlessTargetId(rawTid) ? rawTid : DEFAULT_HEADLESS_POOL_ID;
        }
      }
      if (body.targetId !== undefined && patch.targetKind !== "headless") {
        const effectiveKindForId = patch.targetKind ?? existing.targetKind;
        const tid = assertOptionalStringField(body.targetId, "targetId", 128)?.trim() ?? "";
        if (effectiveKindForId === "headless") {
          patch.targetId = tid && isHeadlessTargetId(tid) ? tid : DEFAULT_HEADLESS_POOL_ID;
        } else {
          if (tid) {
            if (!ctx.deviceRepo.getById(tid)) {
              throw new ValidationError(`Unregistered device: ${tid}`);
            }
          }
          patch.targetId = tid;
        }
      }
      const finalTargetKind = patch.targetKind ?? existing.targetKind;
      const finalTargetId = patch.targetId !== undefined ? patch.targetId : existing.targetId;
      const finalEnabled = patch.enabled ?? existing.enabled;
      const boundSchedule = existing.scheduleId
        ? ctx.scheduleRepo.getSchedule(existing.scheduleId)
        : undefined;
      const effectiveTargetKind =
        existing.actionKind === "schedule" && boundSchedule?.targetKind
          ? boundSchedule.targetKind
          : finalTargetKind;
      if (
        effectiveTargetKind === "device" &&
        !finalTargetId &&
        (finalEnabled || patch.targetKind === "device")
      ) {
        throw new ValidationError('targetId is required when targetKind is "device"');
      }
      if (body.defaultParams !== undefined) {
        patch.defaultParams = assertOptionalPlainObject(body.defaultParams, "defaultParams") ?? {};
      }
      const item = ctx.webhookRepo.update(webhookId, patch);
      if (!item) {
        sendJson(res, 404, { error: "WEBHOOK_NOT_FOUND", webhookId });
        return true;
      }
      recordAudit(ctx, req, {
        category: "webhook",
        action: "webhook.update",
        resourceType: "webhook",
        resourceId: item.webhookId,
        resourceName: item.name,
        summary: `Updated webhook "${item.name}"`,
        detail: {
          changedFields: Object.keys(patch),
          enabled: item.enabled,
          targetKind: item.targetKind,
          targetId: item.targetId,
        },
      });
      sendJson(res, 200, { item });
      return true;
    }

    if (method === "DELETE") {
      const existing = ctx.webhookRepo.getById(webhookId);
      const deleted = ctx.webhookRepo.delete(webhookId);
      if (deleted) {
        recordAudit(ctx, req, {
          category: "webhook",
          action: "webhook.delete",
          resourceType: "webhook",
          resourceId: webhookId,
          resourceName: existing?.name ?? webhookId,
          summary: `Deleted webhook "${existing?.name ?? webhookId}"`,
        });
      }
      sendJson(res, 200, { deleted, webhookId });
      return true;
    }
  }

  return false;
}
