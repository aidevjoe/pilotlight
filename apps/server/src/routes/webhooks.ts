import type { IncomingMessage, ServerResponse } from "node:http";
import {
  DEFAULT_HEADLESS_POOL_ID,
  isHeadlessTargetId,
  normalizeWebhookWaitSec,
  renderWebhookResponseTemplate,
  resolveWebhookParams,
  type TargetKind,
  ValidationError,
  validateWebhookParamMapping,
  validateWebhookResponseMode,
  validateWebhookResponseTemplate,
  validateWebhookWaitSec,
  type WebhookActionKind,
} from "@pilot/contracts";
import type { RunRecord } from "@pilot/storage";
import { recordAudit } from "../audit.js";
import type { ControlPlaneContext } from "../context.js";
import {
  applySecurityHeaders,
  assertOptionalBooleanField,
  assertOptionalPlainObject,
  assertOptionalStringField,
  assertStringField,
  PayloadTooLargeError,
  readJsonBody,
  safeDecodeURIComponent,
  sendJson,
} from "../http-utils.js";

const TERMINAL_RUN_STATUSES = new Set(["success", "failed", "stopped"]);
const MAX_WEBHOOK_WAITERS = 32;
const MAX_WEBHOOK_TRIGGER_BODY_BYTES = 1_000_000;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
let activeWebhookWaiters = 0;

interface WebhookArtifactSummary {
  artifactId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: number;
  url: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseUrlSearchParamsToObj(params: URLSearchParams): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of params.entries()) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    if (Object.hasOwn(out, key)) {
      const existing = out[key];
      if (Array.isArray(existing)) {
        existing.push(val);
      } else {
        out[key] = [existing, val];
      }
    } else {
      out[key] = val;
    }
  }
  return out;
}

async function readWebhookTriggerBody(
  req: IncomingMessage,
  maxBytes = MAX_WEBHOOK_TRIGGER_BODY_BYTES,
): Promise<{ body: unknown; rawBody: string }> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new PayloadTooLargeError(`Request body exceeds limit (${maxBytes} bytes)`);
    }
    chunks.push(buf);
  }

  const rawBody = Buffer.concat(chunks).toString("utf8");
  const trimmed = rawBody.trim();
  if (!trimmed) {
    return { body: {}, rawBody: "" };
  }

  const contentType = String(req.headers["content-type"] ?? "")
    .split(";")[0]
    ?.trim()
    .toLowerCase();

  if (contentType === "application/x-www-form-urlencoded") {
    // 兼容未显式传 Content-Type: application/json 的 curl -d '{"..."}' 请求
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return { body: JSON.parse(trimmed) as unknown, rawBody };
      } catch {
        // 按标准表单解析
      }
    }
    const formObj = parseUrlSearchParamsToObj(new URLSearchParams(rawBody));
    return { body: formObj, rawBody };
  }

  if (contentType?.startsWith("text/")) {
    return { body: rawBody, rawBody };
  }

  if (!contentType || contentType === "application/json" || contentType.endsWith("+json")) {
    try {
      return { body: JSON.parse(trimmed) as unknown, rawBody };
    } catch {
      throw new ValidationError("Request body is not valid JSON");
    }
  }

  // 其他未知 Content-Type 尝试按 JSON 解析，否则保留原始文本供 rawBody / $body 映射
  try {
    return { body: JSON.parse(trimmed) as unknown, rawBody };
  } catch {
    return { body: rawBody, rawBody };
  }
}

async function waitForRunCompletion(
  res: ServerResponse,
  ctx: ControlPlaneContext,
  runId: string,
  waitMs: number,
): Promise<RunRecord | undefined> {
  const initial = ctx.runRepo.getRun(runId);
  if (initial && TERMINAL_RUN_STATUSES.has(initial.status)) {
    return initial;
  }
  if (res.destroyed || res.writableEnded || activeWebhookWaiters >= MAX_WEBHOOK_WAITERS) {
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

async function waitForBatchCompletion(
  res: ServerResponse,
  ctx: ControlPlaneContext,
  batchId: string,
  expectedCount: number,
  waitMs: number,
): Promise<{ completed: boolean; runs: RunRecord[] }> {
  const inspect = () => {
    const runs = ctx.runRepo.listRuns({ batchId, limit: 500 });
    const completed =
      runs.length >= expectedCount && runs.every((r) => TERMINAL_RUN_STATUSES.has(r.status));
    return { completed, runs };
  };

  const initial = inspect();
  if (
    initial.completed ||
    res.destroyed ||
    res.writableEnded ||
    activeWebhookWaiters >= MAX_WEBHOOK_WAITERS
  ) {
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
        res.off("close", done);
        resolve(inspect());
      };
      const off = ctx.eventBus.on("run:updated", (evt) => {
        if (!TERMINAL_RUN_STATUSES.has(evt.status)) return;
        const current = inspect();
        if (current.completed) {
          done();
        }
      });
      const timer = setTimeout(done, waitMs);
      timer.unref?.();
      res.once("close", done);
      const check = inspect();
      if (check.completed) {
        done();
      }
    });
  } finally {
    activeWebhookWaiters = Math.max(0, activeWebhookWaiters - 1);
  }
}

function mapArtifactsForWebhook(ctx: ControlPlaneContext, runId: string): WebhookArtifactSummary[] {
  return ctx.runRepo.listArtifacts(runId).map((a) => ({
    artifactId: a.artifactId,
    name: a.name,
    mimeType: a.mimeType,
    sizeBytes: a.sizeBytes,
    createdAt: a.createdAt,
    url: `/api/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(a.artifactId)}`,
  }));
}

function extractRunErrorText(summary: Record<string, unknown>): string | undefined {
  if (typeof summary.error === "string" && summary.error.trim()) return summary.error.trim();
  if (typeof summary.reason === "string" && summary.reason.trim()) return summary.reason.trim();
  if (Array.isArray(summary.errors) && typeof summary.errors[0] === "string") {
    return summary.errors[0];
  }
  return undefined;
}

function sendRenderedTemplateResponse(
  res: ServerResponse,
  contentType: string,
  body: string,
): void {
  res.statusCode = 200;
  applySecurityHeaders(res);
  res.setHeader("Content-Type", contentType);
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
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

  let body: unknown = {};
  let rawBody = "";
  if (method === "POST") {
    const parsedBody = await readWebhookTriggerBody(req);
    body = parsedBody.body;
    rawBody = parsedBody.rawBody;
  }
  const bodyObj: Record<string, unknown> = isPlainObject(body) ? body : {};
  const queryObj = parseUrlSearchParamsToObj(url.searchParams);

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

  const allowBodyControlKeys = webhook.paramMapping.mode !== "rules";
  const effectiveTargetKind: TargetKind =
    webhook.actionKind === "schedule"
      ? (scheduleDef?.targetKind ?? webhook.targetKind)
      : webhook.targetKind;
  const requestedTargetId =
    (allowBodyControlKeys
      ? assertOptionalStringField(bodyObj.targetId, "targetId", 128)?.trim()
      : undefined) || url.searchParams.get("targetId")?.trim();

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

  let queryParamsObj: Record<string, unknown> | undefined;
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

  // 在 explicit 模式下仍校验 body.params 类型，保持旧行为一致
  if (webhook.paramMapping.mode === "explicit" && bodyObj.params !== undefined) {
    assertOptionalPlainObject(bodyObj.params, "params");
  }

  const resolvedParams = resolveWebhookParams({
    defaultParams: webhook.defaultParams,
    mapping: webhook.paramMapping,
    body,
    rawBody,
    query: queryObj,
    queryParamsObj,
    headers: req.headers,
  });

  if (!resolvedParams.ok) {
    recordAudit(ctx, req, {
      category: "webhook",
      action: "webhook.trigger",
      outcome: "failure",
      resourceType: "webhook",
      resourceId: webhook.webhookId,
      resourceName: webhook.name,
      summary: `Rejected trigger on webhook "${webhook.name}" due to invalid parameter "${resolvedParams.field}"`,
      detail: {
        reason: resolvedParams.code,
        field: resolvedParams.field,
      },
      actor: { actorType: "webhook", actorId: webhook.webhookId, actorLabel: webhook.name },
    });
    sendJson(res, 400, {
      error: resolvedParams.code,
      field: resolvedParams.field,
      message: resolvedParams.message,
    });
    return true;
  }

  const mergedParams = resolvedParams.params;
  const hasParams = Object.keys(mergedParams).length > 0;

  const hasExplicitBodyWait =
    allowBodyControlKeys &&
    bodyObj.waitSec !== undefined &&
    bodyObj.waitSec !== null &&
    bodyObj.waitSec !== "";
  const rawQueryWait = url.searchParams.get("waitSec");
  const hasExplicitQueryWait = rawQueryWait !== null && rawQueryWait.trim() !== "";
  const waitSec = hasExplicitBodyWait
    ? normalizeWebhookWaitSec(bodyObj.waitSec)
    : hasExplicitQueryWait
      ? normalizeWebhookWaitSec(rawQueryWait)
      : normalizeWebhookWaitSec(webhook.defaultWaitSec);

  let runId: string;
  let initialStatus = "queued";
  let batchId: string | undefined;
  let batchSize: number | undefined;

  if (webhook.actionKind === "schedule" && scheduleDef) {
    const steps = scheduleDef.steps.map((activityId) => ({
      activityId,
      ...(hasParams ? { params: mergedParams } : {}),
    }));
    const scheduleAccountEnv =
      effectiveTargetKind === "headless" ? ctx.runManager.resolveStepsAccountEnv(steps) : undefined;
    if (scheduleAccountEnv) {
      const batch = await ctx.runManager.startFanOutQueueRun({
        targetKind: "headless",
        targetId: effectiveTargetId,
        steps,
        label: `Webhook: ${webhook.name} (${scheduleDef.label})`,
        envName: scheduleAccountEnv,
        accountRun: scheduleDef.accountRun,
        allowedTaskKinds: scheduleDef.taskKinds.length > 0 ? scheduleDef.taskKinds : undefined,
        taskTimeoutSeconds: scheduleDef.taskTimeoutSeconds,
        retryLimit: scheduleDef.retryLimit,
        retryDelaySeconds: scheduleDef.retryDelaySeconds,
        recovery: scheduleDef.recovery,
      });
      const first = batch.items[0];
      if (!first) {
        throw new ValidationError(
          `No enabled account run started for schedule "${scheduleDef.label}"`,
        );
      }
      runId = first.runId;
      initialStatus = first.status ?? "running";
      batchId = batch.batchId;
      batchSize = batch.totalAccounts > 1 ? batch.totalAccounts : undefined;
    } else {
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
    }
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
      params: hasParams ? mergedParams : undefined,
      busyPolicy: "queue",
    });
    runId = started.runId;
    initialStatus = started.status ?? "running";
    batchId = started.batchId;
    batchSize = started.batchSize;
  }

  ctx.webhookRepo.markTriggered(webhook.webhookId, runId);

  const auditTrigger = (syncCompleted: boolean, timedOut: boolean) => {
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
        ...(batchId ? { batchId } : {}),
        ...(resolvedParams.mappedKeys.length > 0
          ? { mappedParamKeys: resolvedParams.mappedKeys }
          : {}),
        waitSec,
        responseMode: webhook.responseMode,
        syncCompleted,
        timedOut,
      },
      actor: { actorType: "webhook", actorId: webhook.webhookId, actorLabel: webhook.name },
    });
  };

  if (waitSec > 0) {
    // 多账号批次同步等待
    if (batchId && batchSize && batchSize > 1) {
      const batchRes = await waitForBatchCompletion(res, ctx, batchId, batchSize, waitSec * 1000);
      if (batchRes.completed) {
        const sortedRuns = [...batchRes.runs].sort((a, b) => a.startedAt - b.startedAt);
        const batchRunItems = sortedRuns.map((r) => {
          const artifacts = mapArtifactsForWebhook(ctx, r.runId);
          return {
            runId: r.runId,
            status: r.status,
            ...(r.account ? { account: r.account } : {}),
            startedAt: r.startedAt,
            finishedAt: r.finishedAt,
            durationMs:
              r.finishedAt !== undefined ? Math.max(0, r.finishedAt - r.startedAt) : undefined,
            ...(r.output ? { output: r.output } : {}),
            ...(artifacts.length > 0 ? { artifacts } : {}),
          };
        });
        const allArtifacts = batchRunItems.flatMap((item) => item.artifacts ?? []);
        let successCount = 0;
        let failedCount = 0;
        let stoppedCount = 0;
        let expiredCount = 0;
        let blockedCount = 0;
        const numericTotals: Record<string, number> = {};
        for (const r of sortedRuns) {
          if (r.status === "success") successCount += 1;
          else if (r.status === "stopped") stoppedCount += 1;
          else failedCount += 1;
          if (r.account?.accountOutcome === "expired") expiredCount += 1;
          if (r.account?.accountOutcome === "blocked") blockedCount += 1;
          if (r.output) {
            for (const [k, v] of Object.entries(r.output)) {
              if (FORBIDDEN_KEYS.has(k)) continue;
              if (typeof v === "number" && Number.isFinite(v)) {
                numericTotals[k] = (numericTotals[k] ?? 0) + v;
              }
            }
          }
        }
        const ok = sortedRuns.length > 0 && sortedRuns.every((r) => r.status === "success");
        const batchStatus = ok ? "success" : failedCount > 0 ? "failed" : "stopped";
        const startedAt = sortedRuns[0]?.startedAt;
        const finishedAt = sortedRuns.reduce<number | undefined>((max, r) => {
          if (r.finishedAt === undefined) return max;
          return max === undefined ? r.finishedAt : Math.max(max, r.finishedAt);
        }, undefined);
        const durationMs =
          startedAt !== undefined && finishedAt !== undefined
            ? Math.max(0, finishedAt - startedAt)
            : undefined;
        const aggregatedOutput: Record<string, unknown> = {
          ...numericTotals,
          totalAccounts: sortedRuns.length,
          successCount,
          failedCount,
          stoppedCount,
          expiredCount,
          blockedCount,
        };
        const batchSummary: Record<string, unknown> = {
          totalAccounts: sortedRuns.length,
          successCount,
          failedCount,
          stoppedCount,
        };

        auditTrigger(true, false);
        if (res.writableEnded || res.destroyed) return true;

        if (webhook.responseMode === "output") {
          if (ok) {
            sendJson(res, 200, aggregatedOutput);
          } else {
            sendJson(res, 500, {
              ok: false,
              error: "WEBHOOK_RUN_FAILED",
              webhookId: webhook.webhookId,
              runId,
              batchId,
              status: batchStatus,
              message: `Batch completed with ${failedCount} failed and ${stoppedCount} stopped run(s)`,
              summary: batchSummary,
              output: aggregatedOutput,
            });
          }
          return true;
        }

        if (webhook.responseMode === "template" && webhook.responseTemplate) {
          const rendered = renderWebhookResponseTemplate(webhook.responseTemplate, {
            ok,
            status: batchStatus,
            webhookId: webhook.webhookId,
            runId,
            batchId,
            targetKind: effectiveTargetKind,
            targetId: effectiveTargetId,
            durationMs,
            output: aggregatedOutput,
            summary: batchSummary,
            error: ok ? undefined : `Batch failed (${failedCount} failed)`,
            artifacts: allArtifacts,
            batchRuns: batchRunItems,
          });
          sendRenderedTemplateResponse(res, rendered.contentType, rendered.body);
          return true;
        }

        sendJson(res, 200, {
          ok,
          webhookId: webhook.webhookId,
          runId,
          batchId,
          targetKind: effectiveTargetKind,
          targetId: effectiveTargetId,
          status: batchStatus,
          startedAt,
          finishedAt,
          durationMs,
          summary: batchSummary,
          output: aggregatedOutput,
          ...(allArtifacts.length > 0 ? { artifacts: allArtifacts } : {}),
          batchRuns: batchRunItems,
        });
        return true;
      }

      auditTrigger(false, true);
      if (res.writableEnded || res.destroyed) return true;
      const latestRun = ctx.runRepo.getRun(runId);
      sendJson(res, 202, {
        ok: true,
        timedOut: true,
        waitSec,
        webhookId: webhook.webhookId,
        runId,
        batchId,
        targetKind: effectiveTargetKind,
        targetId: effectiveTargetId,
        status: latestRun?.status ?? initialStatus,
      });
      return true;
    }

    // 单次运行同步等待
    const finalRun = await waitForRunCompletion(res, ctx, runId, waitSec * 1000);
    if (finalRun && TERMINAL_RUN_STATUSES.has(finalRun.status)) {
      const ok = finalRun.status === "success";
      const durationMs =
        finalRun.finishedAt !== undefined
          ? Math.max(0, finalRun.finishedAt - finalRun.startedAt)
          : undefined;
      const artifacts = mapArtifactsForWebhook(ctx, runId);
      const errorText = ok ? undefined : extractRunErrorText(finalRun.summary);

      auditTrigger(true, false);
      if (res.writableEnded || res.destroyed) return true;

      if (webhook.responseMode === "output") {
        if (ok) {
          sendJson(res, 200, finalRun.output ?? {});
        } else {
          sendJson(res, 500, {
            ok: false,
            error: "WEBHOOK_RUN_FAILED",
            webhookId: webhook.webhookId,
            runId,
            status: finalRun.status,
            message: errorText ?? "Webhook run failed",
            summary: finalRun.summary,
            ...(finalRun.output ? { output: finalRun.output } : {}),
          });
        }
        return true;
      }

      if (webhook.responseMode === "template" && webhook.responseTemplate) {
        const rendered = renderWebhookResponseTemplate(webhook.responseTemplate, {
          ok,
          status: finalRun.status,
          webhookId: webhook.webhookId,
          runId,
          targetKind: effectiveTargetKind,
          targetId: effectiveTargetId,
          durationMs,
          output: finalRun.output ?? {},
          summary: finalRun.summary,
          error: errorText,
          artifacts,
        });
        sendRenderedTemplateResponse(res, rendered.contentType, rendered.body);
        return true;
      }

      sendJson(res, 200, {
        ok,
        webhookId: webhook.webhookId,
        runId,
        ...(batchId ? { batchId } : {}),
        targetKind: effectiveTargetKind,
        targetId: effectiveTargetId,
        status: finalRun.status,
        startedAt: finalRun.startedAt,
        finishedAt: finalRun.finishedAt,
        durationMs,
        summary: finalRun.summary,
        ...(finalRun.output ? { output: finalRun.output } : {}),
        ...(artifacts.length > 0 ? { artifacts } : {}),
      });
      return true;
    }

    auditTrigger(false, true);
    if (res.writableEnded || res.destroyed) return true;
    sendJson(res, 202, {
      ok: true,
      timedOut: true,
      waitSec,
      webhookId: webhook.webhookId,
      runId,
      ...(batchId ? { batchId } : {}),
      targetKind: effectiveTargetKind,
      targetId: effectiveTargetId,
      status: finalRun?.status ?? initialStatus,
    });
    return true;
  }

  auditTrigger(false, false);
  sendJson(res, 202, {
    ok: true,
    webhookId: webhook.webhookId,
    runId,
    ...(batchId ? { batchId } : {}),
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
    const paramMapping = validateWebhookParamMapping(body.paramMapping);
    const defaultWaitSec = validateWebhookWaitSec(body.defaultWaitSec);
    const responseMode = validateWebhookResponseMode(body.responseMode);
    const responseTemplate = validateWebhookResponseTemplate(body.responseTemplate, responseMode);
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
      paramMapping,
      defaultWaitSec,
      responseMode,
      responseTemplate,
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
        entryId: item.entryId,
        scheduleId: item.scheduleId,
        mappingMode: item.paramMapping.mode,
        mappingRuleCount: item.paramMapping.rules.length,
        defaultWaitSec: item.defaultWaitSec,
        responseMode: item.responseMode,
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
      if (body.entryId !== undefined && existing.actionKind === "script") {
        if (body.entryId === null || body.entryId === "") {
          patch.entryId = null;
        } else {
          patch.entryId = assertStringField(body.entryId, "entryId", 128).trim();
        }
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
      if (body.paramMapping !== undefined) {
        patch.paramMapping = validateWebhookParamMapping(body.paramMapping);
      }
      if (body.defaultWaitSec !== undefined) {
        patch.defaultWaitSec = validateWebhookWaitSec(body.defaultWaitSec);
      }
      if (body.responseMode !== undefined) {
        patch.responseMode = validateWebhookResponseMode(body.responseMode);
      }
      const effectiveResponseMode = patch.responseMode ?? existing.responseMode;
      if (body.responseTemplate !== undefined || patch.responseMode !== undefined) {
        const rawTemplate =
          body.responseTemplate !== undefined ? body.responseTemplate : existing.responseTemplate;
        const validatedTemplate = validateWebhookResponseTemplate(
          rawTemplate,
          effectiveResponseMode,
        );
        if (body.responseTemplate !== undefined) {
          patch.responseTemplate = validatedTemplate ?? null;
        }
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
          mappingMode: item.paramMapping.mode,
          defaultWaitSec: item.defaultWaitSec,
          responseMode: item.responseMode,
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
