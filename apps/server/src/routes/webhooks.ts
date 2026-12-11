import type { IncomingMessage, ServerResponse } from "node:http";
import { HEADLESS_TARGET_ID, type RunTargetType, ValidationError } from "@pilot/contracts";
import type { WebhookTargetType } from "@pilot/storage";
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

  const runTargetType: RunTargetType = webhook.runTargetType ?? "device";

  let scheduleWin:
    | ReturnType<ControlPlaneContext["scheduleRepo"]["listWindows"]>[number]
    | undefined;
  if (webhook.targetType === "schedule") {
    if (!webhook.scheduleWindowId) {
      throw new ValidationError("Webhook is not bound to a schedule window");
    }
    scheduleWin = ctx.scheduleRepo.listWindows().find((w) => w.id === webhook.scheduleWindowId);
    if (!scheduleWin) {
      sendJson(res, 404, {
        error: "SCHEDULE_NOT_FOUND",
        message: `Schedule window not found: ${webhook.scheduleWindowId}`,
      });
      return true;
    }
  }

  const effectiveTargetType: RunTargetType =
    webhook.targetType === "schedule" ? (scheduleWin?.targetType ?? runTargetType) : runTargetType;
  const effectiveDeviceId =
    effectiveTargetType === "headless"
      ? HEADLESS_TARGET_ID
      : assertOptionalStringField(body.deviceId, "deviceId", 128)?.trim() ||
        url.searchParams.get("deviceId")?.trim() ||
        webhook.deviceId;

  if (effectiveTargetType === "device") {
    const deviceRec = ctx.deviceRepo.getById(effectiveDeviceId);
    if (!deviceRec) {
      sendJson(res, 404, {
        error: "DEVICE_NOT_FOUND",
        message: `Target device not found: ${effectiveDeviceId}`,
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

  if (webhook.targetType === "schedule" && scheduleWin) {
    const steps = scheduleWin.steps.map((activityId) => ({ activityId }));
    const started = await ctx.runManager.startQueueRun({
      targetType: effectiveTargetType,
      deviceId: effectiveTargetType === "headless" ? undefined : effectiveDeviceId,
      label: `Webhook: ${webhook.name} (${scheduleWin.label})`,
      steps,
      busyPolicy: "queue",
      recovery: effectiveTargetType === "headless" ? scheduleWin.recovery : undefined,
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
      targetType: effectiveTargetType,
      deviceId: effectiveTargetType === "headless" ? undefined : effectiveDeviceId,
      scriptId: webhook.scriptId,
      entryId: webhook.entryId,
      params: Object.keys(mergedParams).length > 0 ? mergedParams : undefined,
      busyPolicy: "queue",
    });
    runId = started.runId;
    initialStatus = started.status ?? "running";
  }

  ctx.webhookRepo.markTriggered(webhook.webhookId, runId);

  if (waitSec > 0) {
    const finalRun = await waitForRunCompletion(req, res, ctx, runId, waitSec * 1000);
    if (finalRun && TERMINAL_RUN_STATUSES.has(finalRun.status)) {
      sendJson(res, 200, {
        ok: finalRun.status === "success",
        webhookId: webhook.webhookId,
        runId,
        deviceId: effectiveDeviceId,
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
    deviceId: effectiveDeviceId,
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
    const targetTypeRaw = assertOptionalStringField(body.targetType, "targetType", 16) ?? "script";
    if (targetTypeRaw !== "script" && targetTypeRaw !== "schedule") {
      throw new ValidationError('targetType must be "script" or "schedule"');
    }
    const targetType = targetTypeRaw as WebhookTargetType;
    const scriptId = assertOptionalStringField(body.scriptId, "scriptId", 128)?.trim();
    const entryId = assertOptionalStringField(body.entryId, "entryId", 128)?.trim();
    const scheduleWindowId = assertOptionalStringField(
      body.scheduleWindowId,
      "scheduleWindowId",
      128,
    )?.trim();

    let boundScript: ReturnType<ControlPlaneContext["scriptRepo"]["getById"]> | undefined;
    let boundSchedule:
      | ReturnType<ControlPlaneContext["scheduleRepo"]["listWindows"]>[number]
      | undefined;
    if (targetType === "script") {
      if (!scriptId) {
        throw new ValidationError("Script webhook requires scriptId");
      }
      boundScript = ctx.scriptRepo.getById(scriptId);
      if (!boundScript) {
        throw new ValidationError(`Target script not found: ${scriptId}`);
      }
    } else {
      if (!scheduleWindowId) {
        throw new ValidationError("Schedule webhook requires scheduleWindowId");
      }
      boundSchedule = ctx.scheduleRepo.listWindows().find((w) => w.id === scheduleWindowId);
      if (!boundSchedule) {
        throw new ValidationError(`Schedule window not found: ${scheduleWindowId}`);
      }
    }

    const explicitRunTargetType = assertOptionalStringField(
      body.runTargetType,
      "runTargetType",
      16,
    );
    if (
      explicitRunTargetType !== undefined &&
      explicitRunTargetType !== "device" &&
      explicitRunTargetType !== "headless"
    ) {
      throw new ValidationError('runTargetType must be "device" or "headless"');
    }
    const scriptPlatforms = (boundScript?.manifest as { platforms?: string[] } | undefined)
      ?.platforms;
    const inferredRunTargetType: RunTargetType =
      targetType === "schedule"
        ? (boundSchedule?.targetType ?? "device")
        : Array.isArray(scriptPlatforms) &&
            scriptPlatforms.length === 1 &&
            scriptPlatforms[0] === "headless"
          ? "headless"
          : "device";
    const runTargetType: RunTargetType =
      (explicitRunTargetType as RunTargetType | undefined) ?? inferredRunTargetType;

    let deviceId: string = HEADLESS_TARGET_ID;
    if (runTargetType === "device") {
      deviceId = assertStringField(body.deviceId, "deviceId", 128).trim();
      if (!ctx.deviceRepo.getById(deviceId)) {
        throw new ValidationError(`Unregistered device: ${deviceId}`);
      }
    }

    const defaultParams = assertOptionalPlainObject(body.defaultParams, "defaultParams") ?? {};
    const enabled = assertOptionalBooleanField(body.enabled, "enabled") ?? true;

    const item = ctx.webhookRepo.create({
      name,
      targetType,
      runTargetType,
      scriptId: targetType === "script" ? scriptId : undefined,
      entryId: targetType === "script" ? entryId : undefined,
      scheduleWindowId: targetType === "schedule" ? scheduleWindowId : undefined,
      deviceId,
      defaultParams,
      enabled,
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
      if (body.runTargetType !== undefined) {
        const rtt = assertStringField(body.runTargetType, "runTargetType", 16).trim();
        if (rtt !== "device" && rtt !== "headless") {
          throw new ValidationError('runTargetType must be "device" or "headless"');
        }
        patch.runTargetType = rtt;
        if (rtt === "headless") {
          patch.deviceId = HEADLESS_TARGET_ID;
        }
      }
      if (body.deviceId !== undefined && patch.runTargetType !== "headless") {
        const devId = assertOptionalStringField(body.deviceId, "deviceId", 128)?.trim() ?? "";
        if (devId) {
          if (!ctx.deviceRepo.getById(devId)) {
            throw new ValidationError(`Unregistered device: ${devId}`);
          }
        }
        patch.deviceId = devId;
      }
      const finalRunTargetType = patch.runTargetType ?? existing.runTargetType ?? "device";
      const finalDeviceId = patch.deviceId !== undefined ? patch.deviceId : existing.deviceId;
      const finalEnabled = patch.enabled ?? existing.enabled;
      const boundSchedule = existing.scheduleWindowId
        ? ctx.scheduleRepo.listWindows().find((w) => w.id === existing.scheduleWindowId)
        : undefined;
      const effectiveTargetType =
        existing.targetType === "schedule" && boundSchedule?.targetType
          ? boundSchedule.targetType
          : finalRunTargetType;
      if (
        effectiveTargetType === "device" &&
        !finalDeviceId &&
        (finalEnabled || patch.runTargetType === "device")
      ) {
        throw new ValidationError('deviceId is required when runTargetType is "device"');
      }
      if (body.defaultParams !== undefined) {
        patch.defaultParams = assertOptionalPlainObject(body.defaultParams, "defaultParams") ?? {};
      }
      const item = ctx.webhookRepo.update(webhookId, patch);
      if (!item) {
        sendJson(res, 404, { error: "WEBHOOK_NOT_FOUND", webhookId });
        return true;
      }
      sendJson(res, 200, { item });
      return true;
    }

    if (method === "DELETE") {
      const deleted = ctx.webhookRepo.delete(webhookId);
      sendJson(res, 200, { deleted, webhookId });
      return true;
    }
  }

  return false;
}
