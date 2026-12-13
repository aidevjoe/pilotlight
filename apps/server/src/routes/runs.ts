import type { IncomingMessage, ServerResponse } from "node:http";
import {
  DEFAULT_HEADLESS_POOL_ID,
  isHeadlessTargetId,
  LOG_LEVELS,
  type LogLevel,
  type PipelineStep,
  type TargetKind,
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

function parseOptionalTargetKind(raw: string | null | undefined): TargetKind | undefined {
  const val = raw?.trim();
  if (!val) return undefined;
  if (val === "device" || val === "headless") return val;
  throw new ValidationError(`Invalid targetKind: ${val} (expected "device" or "headless")`);
}

function resolveBodyTarget(
  body: Record<string, unknown>,
  defaultKind: TargetKind,
): {
  targetKind: TargetKind;
  targetId?: string;
} {
  const explicitKind = parseOptionalTargetKind(
    assertOptionalStringField(body.targetKind, "targetKind", 16),
  );
  const rawTargetId = assertOptionalStringField(body.targetId, "targetId", 128)?.trim();
  const targetKind: TargetKind =
    explicitKind ??
    (rawTargetId ? (isHeadlessTargetId(rawTargetId) ? "headless" : "device") : defaultKind);
  if (targetKind === "headless") {
    return { targetKind: "headless", targetId: rawTargetId || DEFAULT_HEADLESS_POOL_ID };
  }
  const targetId = assertStringField(body.targetId, "targetId", 128).trim();
  return { targetKind: "device", targetId };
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
    const targetKind = parseOptionalTargetKind(url.searchParams.get("targetKind"));
    const targetId = url.searchParams.get("targetId")?.trim() || undefined;
    const batchId = url.searchParams.get("batchId")?.trim() || undefined;
    const limitRaw = Number(url.searchParams.get("limit") ?? 50);
    const limit = Number.isFinite(limitRaw) ? limitRaw : 50;
    sendJson(res, 200, { items: ctx.runRepo.listRuns({ targetKind, targetId, batchId, limit }) });
    return true;
  }

  if (method === "GET" && pathname === "/api/runs/health") {
    const rawDays = Number(url.searchParams.get("days") ?? 7);
    const days: 7 | 14 | 30 = rawDays >= 30 ? 30 : rawDays >= 14 ? 14 : 7;
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const sinceMs = startOfToday - (days - 1) * 24 * 60 * 60 * 1000;
    const toLocalDateKey = (ts: number) => {
      const d = new Date(ts);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      return `${y}-${m}-${day}`;
    };

    const dailyMap = new Map<
      string,
      { date: string; total: number; success: number; failed: number; stopped: number }
    >();
    for (let i = days - 1; i >= 0; i--) {
      const key = toLocalDateKey(startOfToday - i * 24 * 60 * 60 * 1000);
      dailyMap.set(key, { date: key, total: 0, success: 0, failed: 0, stopped: 0 });
    }

    const runs = ctx.runRepo.listRuns({ sinceMs, limit: 5000 });
    let successRuns = 0;
    let failedRuns = 0;
    let stoppedRuns = 0;
    let runningRuns = 0;
    const durations: number[] = [];

    const scriptStats = new Map<
      string,
      {
        key: string;
        label: string;
        scriptId?: string;
        totalRuns: number;
        failedRuns: number;
        lastFailedAt: number;
        lastError?: string;
        lastRunId: string;
      }
    >();
    const batchMap = new Map<
      string,
      {
        batchId: string;
        label: string;
        startedAt: number;
        totalAccounts: number;
        successCount: number;
        expiredCount: number;
        blockedCount: number;
        failedCount: number;
        retryableCount: number;
      }
    >();

    for (const run of runs) {
      const bucket = dailyMap.get(toLocalDateKey(run.startedAt));
      if (bucket) {
        bucket.total += 1;
        if (run.status === "success") bucket.success += 1;
        else if (run.status === "failed") bucket.failed += 1;
        else if (run.status === "stopped") bucket.stopped += 1;
      }
      if (run.status === "success") successRuns += 1;
      else if (run.status === "failed") failedRuns += 1;
      else if (run.status === "stopped") stoppedRuns += 1;
      else runningRuns += 1;

      if (typeof run.finishedAt === "number" && run.finishedAt >= run.startedAt) {
        durations.push(run.finishedAt - run.startedAt);
      }

      const statKey = run.scriptId ? `script:${run.scriptId}` : `label:${run.label}`;
      const existing = scriptStats.get(statKey) ?? {
        key: statKey,
        label: run.label,
        ...(run.scriptId ? { scriptId: run.scriptId } : {}),
        totalRuns: 0,
        failedRuns: 0,
        lastFailedAt: 0,
        lastRunId: run.runId,
      };
      existing.totalRuns += 1;
      if (run.status === "failed") {
        existing.failedRuns += 1;
        if (run.startedAt >= existing.lastFailedAt) {
          existing.lastFailedAt = run.startedAt;
          existing.lastRunId = run.runId;
          const summary = run.summary as { errors?: string[]; reason?: string } | undefined;
          existing.lastError = summary?.errors?.[0] ?? summary?.reason ?? undefined;
        }
      }
      scriptStats.set(statKey, existing);

      if (run.batchId) {
        const b = batchMap.get(run.batchId) ?? {
          batchId: run.batchId,
          label: run.label.replace(/\s*\[[^\]]+\]\s*$/, "").trim() || run.label,
          startedAt: run.startedAt,
          totalAccounts: 0,
          successCount: 0,
          expiredCount: 0,
          blockedCount: 0,
          failedCount: 0,
          retryableCount: 0,
        };
        if (run.startedAt < b.startedAt) b.startedAt = run.startedAt;
        b.totalAccounts += 1;
        const outcome = run.account?.accountOutcome;
        if (outcome === "expired") {
          b.expiredCount += 1;
          b.retryableCount += 1;
        } else if (outcome === "blocked") {
          b.blockedCount += 1;
          b.retryableCount += 1;
        } else if (outcome === "failed" || run.status === "failed") {
          b.failedCount += 1;
          b.retryableCount += 1;
        } else if (outcome === "success" || run.status === "success") {
          b.successCount += 1;
        }
        batchMap.set(run.batchId, b);
      }
    }

    durations.sort((a, b) => a - b);
    const avgDurationMs =
      durations.length > 0
        ? Math.round(durations.reduce((acc, d) => acc + d, 0) / durations.length)
        : 0;
    const p95DurationMs =
      durations.length > 0
        ? (durations[Math.min(durations.length - 1, Math.floor(durations.length * 0.95))] ?? 0)
        : 0;
    const completedRuns = successRuns + failedRuns;
    const successRate =
      completedRuns > 0 ? Math.round((successRuns / completedRuns) * 1000) / 10 : 100;

    const dailyTrend = Array.from(dailyMap.values()).map((d) => {
      const done = d.success + d.failed;
      return {
        ...d,
        successRate: done > 0 ? Math.round((d.success / done) * 1000) / 10 : null,
      };
    });

    const failingScripts = Array.from(scriptStats.values())
      .filter((s) => s.failedRuns > 0)
      .sort((a, b) => b.failedRuns - a.failedRuns || b.lastFailedAt - a.lastFailedAt)
      .slice(0, 5)
      .map((s) => ({
        ...s,
        successRate: Math.round(((s.totalRuns - s.failedRuns) / s.totalRuns) * 1000) / 10,
      }));

    const failedBatches = Array.from(batchMap.values())
      .filter((b) => b.retryableCount > 0)
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, 6);

    const abnormalEnvs = ctx.envRepo
      .list({ enabled: true })
      .filter((e) => e.status === "expired" || e.status === "invalid")
      .slice(0, 10)
      .map((e) => ({
        id: e.id,
        name: e.name,
        ...(e.remark ? { remark: e.remark } : {}),
        status: e.status,
        ...(e.statusMessage ? { statusMessage: e.statusMessage } : {}),
        ...(e.updatedAt ? { statusUpdatedAt: e.updatedAt } : {}),
      }));

    sendJson(res, 200, {
      days,
      totals: {
        totalRuns: runs.length,
        successRuns,
        failedRuns,
        stoppedRuns,
        runningRuns,
        successRate,
        avgDurationMs,
        p95DurationMs,
        abnormalEnvCount: abnormalEnvs.length,
        failedBatchCount: failedBatches.length,
      },
      dailyTrend,
      failingScripts,
      failedBatches,
      abnormalEnvs,
    });
    return true;
  }

  const batchRetryMatch = /^\/api\/runs\/batches\/([^/]+)\/retry-failed$/.exec(pathname);
  if (method === "POST" && batchRetryMatch?.[1]) {
    const batchId = safeDecodeURIComponent(batchRetryMatch[1]).trim();
    const result = await ctx.runManager.retryFailedFanOutBatch(batchId);
    sendJson(res, 202, result);
    return true;
  }

  if (method === "DELETE" && pathname === "/api/runs") {
    const targetKind = parseOptionalTargetKind(url.searchParams.get("targetKind"));
    const targetId = url.searchParams.get("targetId")?.trim() || undefined;
    const result = ctx.runRepo.clearRuns({ targetKind, targetId });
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
    const targetKind = parseOptionalTargetKind(url.searchParams.get("targetKind"));
    const targetId = url.searchParams.get("targetId")?.trim() || undefined;
    sendJson(res, 200, { items: ctx.runManager.listQueuedRuns({ targetKind, targetId }) });
    return true;
  }

  if (method === "DELETE" && pathname === "/api/runs/queue") {
    const targetKind = parseOptionalTargetKind(url.searchParams.get("targetKind"));
    const targetId = url.searchParams.get("targetId")?.trim() || undefined;
    const result =
      targetKind && targetId
        ? ctx.runManager.clearQueue(targetKind, targetId)
        : targetKind
          ? ctx.runManager.clearQueuesByKind(targetKind)
          : targetId
            ? ctx.runManager.clearQueue(
                isHeadlessTargetId(targetId) ? "headless" : "device",
                targetId,
              )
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
    const { targetKind, targetId } = resolveBodyTarget(body, "device");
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
      targetKind,
      targetId,
      steps,
      activityId: assertOptionalStringField(body.activityId, "activityId", 200),
      label: assertOptionalStringField(body.label, "label", 200),
      dryRun: assertOptionalBooleanField(body.dryRun, "dryRun"),
      orderMode: assertOptionalStringField(body.orderMode, "orderMode", 32),
      allowedTaskKinds: assertOptionalStringArray(body.allowedTaskKinds, "allowedTaskKinds", 64),
      busyPolicy,
      recovery: targetKind === "headless" ? parseOptionalRecovery(body.recovery) : undefined,
    });
    sendJson(res, 202, { item });
    return true;
  }

  if (method === "POST" && pathname === "/api/runs/patrol") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const { targetKind, targetId } = resolveBodyTarget(body, "device");
    const busyPolicyRaw = assertOptionalStringField(body.busyPolicy, "busyPolicy", 16);
    const busyPolicy = busyPolicyRaw === "reject" ? "reject" : "queue";
    const item = await ctx.runManager.startPatrolRun({
      targetKind,
      targetId,
      activityIds: assertOptionalStringArray(body.activityIds, "activityIds", 200),
      dryRun: assertOptionalBooleanField(body.dryRun, "dryRun"),
      busyPolicy,
    });
    sendJson(res, 202, { item });
    return true;
  }

  if (method === "POST" && pathname === "/api/runs/script") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const { targetKind, targetId } = resolveBodyTarget(body, "device");
    const busyPolicyRaw = assertOptionalStringField(body.busyPolicy, "busyPolicy", 16);
    const busyPolicy = busyPolicyRaw === "reject" ? "reject" : "queue";
    const item = await ctx.runManager.startScriptRun({
      targetKind,
      targetId,
      scriptId: assertStringField(body.scriptId, "scriptId", 128),
      entryId: assertOptionalStringField(body.entryId, "entryId", 128),
      dryRun: assertOptionalBooleanField(body.dryRun, "dryRun"),
      params: assertOptionalPlainObject(body.params, "params"),
      busyPolicy,
      recovery: targetKind === "headless" ? parseOptionalRecovery(body.recovery) : undefined,
    });
    sendJson(res, 202, { item });
    return true;
  }

  if (method === "POST" && pathname === "/api/runs/eval-snippet") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const { targetKind, targetId } = resolveBodyTarget(body, "headless");
    const code = assertStringField(body.code, "code", 64_000);
    const languageRaw = assertOptionalStringField(body.language, "language", 8);
    const language = languageRaw === "js" ? "js" : "ts";
    const scriptId = assertOptionalStringField(body.scriptId, "scriptId", 128);
    const permissions = assertOptionalStringArray(body.permissions, "permissions", 32) as
      | ScriptPermission[]
      | undefined;
    const accountEnv = assertOptionalStringField(body.accountEnv, "accountEnv", 128)?.trim();
    const allowedEnv = assertOptionalStringArray(body.allowedEnv, "allowedEnv", 64);
    const timeoutRaw = Number(body.timeoutMs ?? 20_000);
    const timeoutMs = Number.isFinite(timeoutRaw) ? timeoutRaw : 20_000;
    const dryRun = assertOptionalBooleanField(body.dryRun, "dryRun");
    const params = assertOptionalPlainObject(body.params, "params");

    const result = await ctx.runManager.runSnippetEval({
      targetKind,
      targetId,
      code,
      language,
      scriptId,
      permissions,
      accountEnv,
      allowedEnv,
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
    const targetKind = parseOptionalTargetKind(url.searchParams.get("targetKind"));
    const targetId = url.searchParams.get("targetId")?.trim() || undefined;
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
      targetKind,
      targetId,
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
    const targetKind = parseOptionalTargetKind(url.searchParams.get("targetKind"));
    const targetId = url.searchParams.get("targetId")?.trim() || undefined;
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
      targetKind,
      targetId,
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
      const timeText = new Date(evt.ts).toISOString();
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
    const rawTargetParam = url.searchParams.get("targetId");
    if (rawTargetParam !== null && rawTargetParam.trim() === "") {
      throw new ValidationError("targetId cannot be empty");
    }
    const targetId = rawTargetParam?.trim() || undefined;
    const targetKind = parseOptionalTargetKind(url.searchParams.get("targetKind"));
    const deletedEvents = ctx.runRepo.clearEvents({ targetKind, targetId });
    sendJson(res, 200, { ok: true, deletedEvents });
    return true;
  }

  return false;
}
