import type { IncomingMessage, ServerResponse } from "node:http";
import {
  HEADLESS_TARGET_ID,
  LOG_LEVELS,
  type LogLevel,
  type PipelineStep,
  type RunTargetType,
  ValidationError,
} from "@pilot/contracts";
import type { ScriptPermission } from "@pilot/script-sdk";
import type { ControlPlaneContext } from "../context.js";
import {
  applySecurityHeaders,
  assertOptionalBooleanField,
  assertOptionalObjectArray,
  assertOptionalPlainObject,
  assertOptionalStringArray,
  assertOptionalStringField,
  assertStringField,
  readJsonBody,
  safeDecodeURIComponent,
  sendJson,
} from "../http-utils.js";
import { parseOptionalRecovery } from "../validation/recovery.js";

const VALID_LOG_LEVELS = new Set<string>(LOG_LEVELS);

function parseLogLevels(raw: string | undefined): LogLevel[] | undefined {
  if (!raw) return undefined;
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => VALID_LOG_LEVELS.has(s)) as LogLevel[];
}

function parseOptionalTargetType(raw: string | null | undefined): RunTargetType | undefined {
  const val = raw?.trim();
  if (!val) return undefined;
  if (val === "device" || val === "headless") return val;
  throw new ValidationError(`Invalid targetType: ${val} (expected "device" or "headless")`);
}

export async function routeRunRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/api/runs") {
    const deviceId = url.searchParams.get("deviceId")?.trim() || undefined;
    const targetType = parseOptionalTargetType(url.searchParams.get("targetType"));
    const limitRaw = Number(url.searchParams.get("limit") ?? 50);
    const limit = Number.isFinite(limitRaw) ? limitRaw : 50;
    sendJson(res, 200, { items: ctx.runRepo.listRuns({ deviceId, targetType, limit }) });
    return true;
  }

  if (method === "DELETE" && pathname === "/api/runs") {
    const deviceId = url.searchParams.get("deviceId")?.trim() || undefined;
    const targetType = parseOptionalTargetType(url.searchParams.get("targetType"));
    const result = ctx.runRepo.clearRuns(deviceId, targetType);
    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  if (method === "GET" && pathname === "/api/runs/active") {
    sendJson(res, 200, {
      items: ctx.runManager.listActiveRuns(),
      queued: ctx.runManager.listQueuedRuns(),
    });
    return true;
  }

  if (method === "GET" && pathname === "/api/runs/queue") {
    const deviceId = url.searchParams.get("deviceId")?.trim() || undefined;
    const targetType = parseOptionalTargetType(url.searchParams.get("targetType"));
    sendJson(res, 200, { items: ctx.runManager.listQueuedRuns(deviceId, targetType) });
    return true;
  }

  if (method === "DELETE" && pathname === "/api/runs/queue") {
    const deviceId = url.searchParams.get("deviceId")?.trim() || undefined;
    const targetType = parseOptionalTargetType(url.searchParams.get("targetType"));
    const result =
      targetType === "headless"
        ? ctx.runManager.clearHeadlessQueue()
        : deviceId
          ? ctx.runManager.clearDeviceQueue(deviceId)
          : targetType === "device"
            ? ctx.runManager.clearDeviceQueues()
            : ctx.runManager.clearAllQueues();
    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  const failureSnapshotImageMatch = /^\/api\/runs\/([^/]+)\/failure-snapshot\/image$/.exec(
    pathname,
  );
  if (method === "GET" && failureSnapshotImageMatch?.[1]) {
    const runId = safeDecodeURIComponent(failureSnapshotImageMatch[1]).trim();
    const snap = ctx.runRepo.getFailureSnapshot(runId);
    if (!snap) {
      sendJson(res, 404, { error: "SNAPSHOT_NOT_FOUND", runId });
      return true;
    }
    res.statusCode = 200;
    applySecurityHeaders(res);
    res.setHeader("Content-Type", snap.mime);
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.end(Buffer.from(snap.image));
    return true;
  }

  const failureSnapshotMatch = /^\/api\/runs\/([^/]+)\/failure-snapshot$/.exec(pathname);
  if (method === "GET" && failureSnapshotMatch?.[1]) {
    const runId = safeDecodeURIComponent(failureSnapshotMatch[1]).trim();
    const meta = ctx.runRepo.getFailureSnapshotMeta(runId);
    if (!meta) {
      sendJson(res, 404, { error: "SNAPSHOT_NOT_FOUND", runId });
      return true;
    }
    sendJson(res, 200, {
      ...meta,
      imageUrl: `/api/runs/${encodeURIComponent(meta.runId)}/failure-snapshot/image`,
    });
    return true;
  }

  if (method === "GET" && pathname === "/api/runs/interventions") {
    sendJson(res, 200, { items: ctx.runManager.listActiveInterventions() });
    return true;
  }

  const singleRunMatch = /^\/api\/runs\/([^/]+)$/.exec(pathname);
  if (
    method === "GET" &&
    singleRunMatch?.[1] &&
    !["active", "queue", "start", "patrol", "script", "interventions", "eval-snippet"].includes(
      singleRunMatch[1],
    )
  ) {
    const runId = safeDecodeURIComponent(singleRunMatch[1]).trim();
    const item = ctx.runRepo.getRun(runId);
    if (!item) {
      sendJson(res, 404, { error: "RUN_NOT_FOUND", runId });
      return true;
    }
    sendJson(res, 200, { item });
    return true;
  }

  if (method === "POST" && pathname === "/api/runs/start") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const explicitTargetType = parseOptionalTargetType(
      assertOptionalStringField(body.targetType, "targetType", 16),
    );
    const rawDeviceId = assertOptionalStringField(body.deviceId, "deviceId", 128);
    const targetType: RunTargetType =
      explicitTargetType ?? (rawDeviceId === HEADLESS_TARGET_ID ? "headless" : "device");
    const deviceId =
      targetType === "headless" ? undefined : assertStringField(body.deviceId, "deviceId", 128);
    const rawSteps = assertOptionalObjectArray(body.steps, "steps", 200);
    const steps: PipelineStep[] | undefined = rawSteps?.map((step, idx) => {
      const params = assertOptionalPlainObject(step.params, `steps[${idx}].params`);
      return {
        activityId: assertStringField(step.activityId, `steps[${idx}].activityId`, 200),
        label: assertOptionalStringField(step.label, `steps[${idx}].label`, 200),
        ...(params ? { params } : {}),
      };
    });
    const busyPolicyRaw = assertOptionalStringField(body.busyPolicy, "busyPolicy", 16);
    const busyPolicy = busyPolicyRaw === "reject" ? "reject" : "queue";
    const item = await ctx.runManager.startQueueRun({
      targetType,
      deviceId,
      steps,
      activityId: assertOptionalStringField(body.activityId, "activityId", 200),
      label: assertOptionalStringField(body.label, "label", 200),
      dryRun: assertOptionalBooleanField(body.dryRun, "dryRun"),
      orderMode: assertOptionalStringField(body.orderMode, "orderMode", 32),
      allowedTaskKinds: assertOptionalStringArray(body.allowedTaskKinds, "allowedTaskKinds", 64),
      busyPolicy,
      recovery: targetType === "headless" ? parseOptionalRecovery(body.recovery) : undefined,
    });
    sendJson(res, 202, { item });
    return true;
  }

  if (method === "POST" && pathname === "/api/runs/patrol") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const explicitTargetType = parseOptionalTargetType(
      assertOptionalStringField(body.targetType, "targetType", 16),
    );
    const rawDeviceId = assertOptionalStringField(body.deviceId, "deviceId", 128);
    const targetType: RunTargetType =
      explicitTargetType ?? (rawDeviceId === HEADLESS_TARGET_ID ? "headless" : "device");
    const deviceId =
      targetType === "headless" ? undefined : assertStringField(body.deviceId, "deviceId", 128);
    const busyPolicyRaw = assertOptionalStringField(body.busyPolicy, "busyPolicy", 16);
    const busyPolicy = busyPolicyRaw === "reject" ? "reject" : "queue";
    const item = await ctx.runManager.startPatrolRun({
      targetType,
      deviceId,
      activityIds: assertOptionalStringArray(body.activityIds, "activityIds", 200),
      dryRun: assertOptionalBooleanField(body.dryRun, "dryRun"),
      busyPolicy,
    });
    sendJson(res, 202, { item });
    return true;
  }

  if (method === "POST" && pathname === "/api/runs/script") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const explicitTargetType = parseOptionalTargetType(
      assertOptionalStringField(body.targetType, "targetType", 16),
    );
    const rawDeviceId = assertOptionalStringField(body.deviceId, "deviceId", 128);
    const targetType: RunTargetType =
      explicitTargetType ?? (rawDeviceId === HEADLESS_TARGET_ID ? "headless" : "device");
    const deviceId =
      targetType === "headless" ? undefined : assertStringField(body.deviceId, "deviceId", 128);
    const busyPolicyRaw = assertOptionalStringField(body.busyPolicy, "busyPolicy", 16);
    const busyPolicy = busyPolicyRaw === "reject" ? "reject" : "queue";
    const item = await ctx.runManager.startScriptRun({
      targetType,
      deviceId,
      scriptId: assertStringField(body.scriptId, "scriptId", 128),
      entryId: assertOptionalStringField(body.entryId, "entryId", 128),
      dryRun: assertOptionalBooleanField(body.dryRun, "dryRun"),
      params: assertOptionalPlainObject(body.params, "params"),
      busyPolicy,
      recovery: targetType === "headless" ? parseOptionalRecovery(body.recovery) : undefined,
    });
    sendJson(res, 202, { item });
    return true;
  }

  if (method === "POST" && pathname === "/api/runs/eval-snippet") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const explicitTargetType = parseOptionalTargetType(
      assertOptionalStringField(body.targetType, "targetType", 16),
    );
    const rawDeviceId = assertOptionalStringField(body.deviceId, "deviceId", 128);
    const targetType: RunTargetType =
      explicitTargetType ??
      (rawDeviceId && rawDeviceId !== HEADLESS_TARGET_ID ? "device" : "headless");
    const deviceId =
      targetType === "device" ? assertStringField(body.deviceId, "deviceId", 128) : undefined;
    const code = assertStringField(body.code, "code", 64_000);
    const languageRaw = assertOptionalStringField(body.language, "language", 8);
    const language = languageRaw === "js" ? "js" : "ts";
    const scriptId = assertOptionalStringField(body.scriptId, "scriptId", 128);
    const permissions = assertOptionalStringArray(body.permissions, "permissions", 32) as
      | ScriptPermission[]
      | undefined;
    const timeoutRaw = Number(body.timeoutMs ?? 20_000);
    const timeoutMs = Number.isFinite(timeoutRaw) ? timeoutRaw : 20_000;
    const dryRun = assertOptionalBooleanField(body.dryRun, "dryRun");
    const params = assertOptionalPlainObject(body.params, "params");

    const result = await ctx.runManager.runSnippetEval({
      targetType,
      deviceId,
      code,
      language,
      scriptId,
      permissions,
      timeoutMs,
      dryRun,
      params,
    });
    sendJson(res, 200, result);
    return true;
  }

  const reorderRunMatch = /^\/api\/runs\/([^/]+)\/reorder$/.exec(pathname);
  if (method === "POST" && reorderRunMatch?.[1]) {
    const runId = safeDecodeURIComponent(reorderRunMatch[1]).trim();
    const body = await readJsonBody<{ targetIndex?: number }>(req);
    const targetIndex = Number(body.targetIndex);
    if (!Number.isFinite(targetIndex)) {
      sendJson(res, 400, {
        error: "INVALID_TARGET_INDEX",
        message: "targetIndex must be a valid number",
      });
      return true;
    }
    const result = ctx.runManager.reorderQueuedRun(runId, targetIndex);
    if (!result.ok) {
      sendJson(res, 404, { error: "QUEUED_RUN_NOT_FOUND", message: "Queued run not found", runId });
      return true;
    }
    sendJson(res, 200, result);
    return true;
  }

  const stopRunMatch = /^\/api\/runs\/([^/]+)\/stop$/.exec(pathname);
  if (method === "POST" && stopRunMatch?.[1]) {
    const runId = safeDecodeURIComponent(stopRunMatch[1]).trim();
    const body = await readJsonBody<Record<string, unknown>>(req).catch(
      () => ({}) as Record<string, unknown>,
    );
    const result = ctx.runManager.stopRun(
      runId,
      assertOptionalStringField(body.reason, "reason", 200),
    );
    sendJson(res, 200, result);
    return true;
  }

  const humanResumeMatch = /^\/api\/runs\/([^/]+)\/human-resume$/.exec(pathname);
  if (method === "POST" && humanResumeMatch?.[1]) {
    const runId = safeDecodeURIComponent(humanResumeMatch[1]).trim();
    const body = await readJsonBody<{ action?: string; note?: string }>(req).catch(
      () => ({}) as { action?: string; note?: string },
    );
    const action = body.action === "abort" ? "abort" : "continue";
    const note = assertOptionalStringField(body.note, "note", 300);
    const result = ctx.runManager.resolveHumanIntervention(runId, action, note);
    if (!result.ok) {
      sendJson(res, 404, {
        error: "INTERVENTION_NOT_FOUND",
        message: "Run is not currently waiting for manual intervention",
        runId,
      });
      return true;
    }
    sendJson(res, 200, { ok: true, event: result.event });
    return true;
  }

  if (method === "GET" && pathname === "/api/logs") {
    const runId = url.searchParams.get("runId")?.trim() || undefined;
    const rawDeviceId = url.searchParams.get("deviceId")?.trim() || undefined;
    const explicitTargetType = parseOptionalTargetType(url.searchParams.get("targetType"));
    const targetType: RunTargetType | undefined =
      explicitTargetType ?? (rawDeviceId === HEADLESS_TARGET_ID ? "headless" : undefined);
    const deviceId = targetType === "headless" ? undefined : rawDeviceId;
    const grep = url.searchParams.get("grep")?.trim() || undefined;
    const levels = parseLogLevels(url.searchParams.get("levels")?.trim());
    const sinceRaw = url.searchParams.get("sinceSeq");
    const sinceSeq = sinceRaw !== null ? Number(sinceRaw) : undefined;
    const limitRaw = url.searchParams.get("limit");
    const limit = limitRaw !== null ? Number(limitRaw) : undefined;
    const includeMachine =
      url.searchParams.get("includeMachine") === "1" ||
      url.searchParams.get("includeMachine") === "true";

    const items = ctx.runRepo.queryEvents({
      runId,
      deviceId,
      targetType,
      grep,
      levels,
      sinceSeq: sinceSeq !== undefined && Number.isFinite(sinceSeq) ? sinceSeq : undefined,
      limit: limit !== undefined && Number.isFinite(limit) ? limit : undefined,
      includeMachine,
    });
    sendJson(res, 200, { items });
    return true;
  }

  if (method === "GET" && pathname === "/api/logs/tail") {
    const runId = url.searchParams.get("runId")?.trim() || undefined;
    const rawDeviceId = url.searchParams.get("deviceId")?.trim() || undefined;
    const explicitTargetType = parseOptionalTargetType(url.searchParams.get("targetType"));
    const targetType: RunTargetType | undefined =
      explicitTargetType ?? (rawDeviceId === HEADLESS_TARGET_ID ? "headless" : undefined);
    const deviceId = targetType === "headless" ? undefined : rawDeviceId;
    const grep = url.searchParams.get("grep")?.trim() || undefined;
    const levels = parseLogLevels(url.searchParams.get("levels")?.trim());
    const sinceRaw = url.searchParams.get("sinceSeq");
    const sinceParsed = sinceRaw !== null ? Number(sinceRaw) : undefined;
    const sinceSeq = sinceParsed !== undefined && Number.isFinite(sinceParsed) ? sinceParsed : 0;
    const limitRaw = Number(url.searchParams.get("limit") ?? 200);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(2000, limitRaw)) : 200;
    const evidence =
      url.searchParams.get("evidence") === "1" || url.searchParams.get("evidence") === "true";
    const format = (url.searchParams.get("format") ?? "text").trim().toLowerCase();

    const items = ctx.runRepo.queryEvents({
      runId,
      deviceId,
      targetType,
      grep,
      levels,
      sinceSeq,
      limit,
      includeMachine: evidence,
    });
    const maxSeq = items.reduce((acc, evt) => Math.max(acc, evt.seq ?? 0), sinceSeq);

    if (format === "json") {
      sendJson(res, 200, { ok: true, maxSeq, items });
      return true;
    }

    const header = `# Showing ${items.length} line(s) (runId=${runId ?? "all"}), max seq=${maxSeq}${sinceSeq > 0 ? `, sinceSeq=${sinceSeq}` : ""}`;
    const lines = [header];
    for (const evt of items) {
      const timeText = new Date(evt.ts).toLocaleTimeString("zh-CN", { hour12: false });
      lines.push(
        `${String(evt.seq ?? 0).padStart(6, " ")} ${timeText} ${evt.level.padEnd(9, " ")} ${evt.line}`,
      );
      if (evidence && evt.machine && Object.keys(evt.machine).length > 0) {
        lines.push(`       └ meta: ${JSON.stringify(evt.machine)}`);
      }
    }
    res.statusCode = 200;
    applySecurityHeaders(res);
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Log-Seq", String(maxSeq));
    res.end(lines.join("\n"));
    return true;
  }

  if (method === "DELETE" && pathname === "/api/logs") {
    const rawDeviceParam = url.searchParams.get("deviceId");
    if (rawDeviceParam !== null && rawDeviceParam.trim() === "") {
      throw new ValidationError("deviceId cannot be empty");
    }
    const rawDeviceId = rawDeviceParam?.trim() || undefined;
    const explicitTargetType = parseOptionalTargetType(url.searchParams.get("targetType"));
    const targetType: RunTargetType | undefined =
      explicitTargetType ?? (rawDeviceId === HEADLESS_TARGET_ID ? "headless" : undefined);
    const deviceId = targetType === "headless" ? undefined : rawDeviceId;
    const deletedEvents = ctx.runRepo.clearEvents(deviceId, targetType);
    sendJson(res, 200, { ok: true, deletedEvents });
    return true;
  }

  return false;
}
