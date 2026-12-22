import type { IncomingMessage, ServerResponse } from "node:http";
import {
  DEFAULT_HEADLESS_POOL_ID,
  formatLogEventText,
  isHeadlessTargetId,
  LOG_KINDS,
  LOG_LEVELS,
  type LogKind,
  type LogLevel,
  type PipelineStep,
  parseReplayClipHeader,
  REPLAY_CLIP_ARTIFACT_NAME,
  REPLAY_CLIP_MIME,
  type TargetKind,
  ValidationError,
} from "@pilot/contracts";
import type { ScriptPermission } from "@pilot/script-sdk";
import { recordAudit } from "../audit.js";
import type { ControlPlaneContext } from "../context.js";
import { computeRunHealthReport } from "../execution/run-health.js";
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
const VALID_LOG_KINDS = new Set<string>(LOG_KINDS);
const MAX_LIST_OUTPUT_BYTES = 4096;
const SAFE_INLINE_ARTIFACT_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "text/plain",
  "application/json",
  "text/csv",
]);

function buildRunListItem<T extends { output?: Record<string, unknown> }>(
  run: T,
): T & { outputTruncated?: boolean } {
  if (!run.output) return run;
  const rawBytes = Buffer.byteLength(JSON.stringify(run.output), "utf8");
  if (rawBytes <= MAX_LIST_OUTPUT_BYTES) {
    return run;
  }
  const preview: Record<string, unknown> = {};
  let used = 2;
  for (const [k, v] of Object.entries(run.output)) {
    if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      const val = typeof v === "string" && v.length > 160 ? `${v.slice(0, 160)}…` : v;
      const entryBytes = Buffer.byteLength(JSON.stringify({ [k]: val }), "utf8");
      if (used + entryBytes <= MAX_LIST_OUTPUT_BYTES) {
        preview[k] = val;
        used += entryBytes;
      }
    }
  }
  return {
    ...run,
    output: preview,
    outputTruncated: true,
  };
}

function encodeContentDispositionFilename(name: string): string {
  const ascii = name.replace(/["\\\r\n]/g, "_").replace(/[^\x20-\x7e]/g, "_");
  const utf8 = encodeURIComponent(name);
  return `filename="${ascii || "artifact"}"; filename*=UTF-8''${utf8}`;
}

function parseLogLevels(raw: string | undefined): LogLevel[] | undefined {
  if (!raw) return undefined;
  const list = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => VALID_LOG_LEVELS.has(s)) as LogLevel[];
  return list.length > 0 ? list : undefined;
}

function parseMinLogLevel(raw: string | undefined): LogLevel | undefined {
  const val = raw?.trim().toLowerCase();
  return val && VALID_LOG_LEVELS.has(val) ? (val as LogLevel) : undefined;
}

function parseLogKinds(raw: string | undefined): LogKind[] | undefined {
  if (!raw) return undefined;
  const list = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => VALID_LOG_KINDS.has(s)) as LogKind[];
  return list.length > 0 ? list : undefined;
}

function parseBoolParam(raw: string | null): boolean {
  return raw === "1" || raw === "true";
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

const VALID_RUN_STATUSES = new Set<string>(["queued", "running", "success", "failed", "stopped"]);

function parseOptionalRunStatus(raw: string | null | undefined): string | undefined {
  const val = raw?.trim();
  if (!val || val === "all") return undefined;
  if (VALID_RUN_STATUSES.has(val)) return val;
  throw new ValidationError(
    `Invalid status: ${val} (expected one of queued, running, success, failed, stopped)`,
  );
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
    const scriptId = url.searchParams.get("scriptId")?.trim() || undefined;
    const status = parseOptionalRunStatus(url.searchParams.get("status"));
    const q = url.searchParams.get("q")?.trim() || undefined;
    const limitRaw = Number(url.searchParams.get("limit") ?? 50);
    const limit = Number.isFinite(limitRaw) ? limitRaw : 50;
    const offsetRaw = Number(url.searchParams.get("offset") ?? 0);
    const offset = Number.isFinite(offsetRaw) ? Math.max(0, Math.floor(offsetRaw)) : 0;
    const page = ctx.runRepo.listRunsPage({
      targetKind,
      targetId,
      scriptId,
      status,
      q,
      limit,
      offset,
    });
    const items = page.items.map((item) => buildRunListItem(item));
    sendJson(res, 200, {
      items,
      total: page.total,
      limit: page.limit,
      offset: page.offset,
      hasMore: page.hasMore,
    });
    return true;
  }

  if (method === "GET" && pathname === "/api/runs/health") {
    const rawDays = Number(url.searchParams.get("days") ?? 7);
    sendJson(res, 200, computeRunHealthReport(ctx, rawDays));
    return true;
  }

  if (method === "DELETE" && pathname === "/api/runs") {
    const targetKind = parseOptionalTargetKind(url.searchParams.get("targetKind"));
    const targetId = url.searchParams.get("targetId")?.trim() || undefined;
    const result = ctx.runRepo.clearRuns({ targetKind, targetId });
    if (result.deletedRunIds.length > 0) {
      ctx.artifactStore.deleteRunArtifacts(result.deletedRunIds);
    }
    recordAudit(ctx, req, {
      category: "system",
      action: "runs.clear",
      resourceType: "runs",
      summary: `Cleared run history (${result.deletedRuns} run(s), ${result.deletedEvents} event(s))`,
      detail: {
        targetKind,
        targetId,
        deletedRuns: result.deletedRuns,
        deletedEvents: result.deletedEvents,
      },
    });
    sendJson(res, 200, {
      ok: true,
      deletedRuns: result.deletedRuns,
      deletedEvents: result.deletedEvents,
    });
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

  const failureSnapshotClipMatch = /^\/api\/runs\/([^/]+)\/failure-snapshot\/clip$/.exec(pathname);
  if (method === "GET" && failureSnapshotClipMatch?.[1]) {
    const runId = safeDecodeURIComponent(failureSnapshotClipMatch[1]).trim();
    const clipRecord = ctx.runRepo
      .listArtifacts(runId)
      .find((a) => a.name === REPLAY_CLIP_ARTIFACT_NAME || a.mimeType === REPLAY_CLIP_MIME);
    if (!clipRecord) {
      sendJson(res, 404, { error: "CLIP_NOT_FOUND", runId });
      return true;
    }
    const content = ctx.artifactStore.readContent(clipRecord);
    if (!content) {
      sendJson(res, 404, { error: "CLIP_FILE_MISSING", runId });
      return true;
    }
    res.statusCode = 200;
    applySecurityHeaders(res);
    res.setHeader("Content-Type", REPLAY_CLIP_MIME);
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("Content-Length", String(content.byteLength));
    res.end(content);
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
    const clipRecord = ctx.runRepo
      .listArtifacts(runId)
      .find((a) => a.name === REPLAY_CLIP_ARTIFACT_NAME || a.mimeType === REPLAY_CLIP_MIME);
    const clipHeader = clipRecord
      ? (() => {
          const head = ctx.artifactStore.readHeader(clipRecord, 30);
          if (!head) return null;
          const parsed = parseReplayClipHeader(head);
          return parsed
            ? {
                ...parsed,
                sizeBytes: clipRecord.sizeBytes,
                url: `/api/runs/${encodeURIComponent(meta.runId)}/failure-snapshot/clip`,
              }
            : null;
        })()
      : null;
    sendJson(res, 200, {
      ...meta,
      imageUrl: `/api/runs/${encodeURIComponent(meta.runId)}/failure-snapshot/image`,
      ...(clipHeader ? { clip: clipHeader } : {}),
    });
    return true;
  }

  const artifactItemMatch = /^\/api\/runs\/([^/]+)\/artifacts\/([^/]+)$/.exec(pathname);
  if (method === "GET" && artifactItemMatch?.[1] && artifactItemMatch?.[2]) {
    const runId = safeDecodeURIComponent(artifactItemMatch[1]).trim();
    const artifactId = safeDecodeURIComponent(artifactItemMatch[2]).trim();
    const record = ctx.runRepo.getArtifact(runId, artifactId);
    if (!record) {
      sendJson(res, 404, { error: "ARTIFACT_NOT_FOUND", runId, artifactId });
      return true;
    }
    const content = ctx.artifactStore.readContent(record);
    if (!content) {
      sendJson(res, 404, { error: "ARTIFACT_FILE_MISSING", runId, artifactId });
      return true;
    }
    const baseMime = record.mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
    const forceDownload = url.searchParams.get("download") === "1";
    const allowInline = !forceDownload && SAFE_INLINE_ARTIFACT_MIMES.has(baseMime);
    res.statusCode = 200;
    applySecurityHeaders(res);
    res.setHeader("Content-Type", allowInline ? record.mimeType : "application/octet-stream");
    res.setHeader(
      "Content-Disposition",
      `${allowInline ? "inline" : "attachment"}; ${encodeContentDispositionFilename(record.name)}`,
    );
    res.setHeader("Content-Security-Policy", "sandbox");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.end(content);
    return true;
  }

  const artifactListMatch = /^\/api\/runs\/([^/]+)\/artifacts$/.exec(pathname);
  if (method === "GET" && artifactListMatch?.[1]) {
    const runId = safeDecodeURIComponent(artifactListMatch[1]).trim();
    const run = ctx.runRepo.getRun(runId);
    if (!run) {
      sendJson(res, 404, { error: "RUN_NOT_FOUND", runId });
      return true;
    }
    const items = ctx.runRepo.listArtifacts(run.runId).map((a) => ({
      artifactId: a.artifactId,
      runId: a.runId,
      name: a.name,
      mimeType: a.mimeType,
      sizeBytes: a.sizeBytes,
      createdAt: a.createdAt,
      url: `/api/runs/${encodeURIComponent(a.runId)}/artifacts/${encodeURIComponent(a.artifactId)}`,
    }));
    sendJson(res, 200, { items });
    return true;
  }

  const frameMatch = /^\/api\/runs\/([^/]+)\/frames\/(\d+)$/.exec(pathname);
  if (method === "GET" && frameMatch?.[1] && frameMatch?.[2]) {
    const runId = safeDecodeURIComponent(frameMatch[1]).trim();
    const frameSeq = Number(frameMatch[2]);
    if (!Number.isInteger(frameSeq) || frameSeq <= 0) {
      sendJson(res, 400, {
        error: "INVALID_FRAME_SEQ",
        message: "frameSeq must be a positive integer",
      });
      return true;
    }
    const item = ctx.runRepo.getScreenFrame(runId, frameSeq);
    if (!item) {
      sendJson(res, 404, { error: "FRAME_NOT_FOUND", runId, frameSeq });
      return true;
    }
    res.setHeader("Cache-Control", "private, max-age=3600");
    sendJson(res, 200, { item });
    return true;
  }

  const logDownloadMatch = /^\/api\/runs\/([^/]+)\/logs\/download$/.exec(pathname);
  if (method === "GET" && logDownloadMatch?.[1]) {
    const runId = safeDecodeURIComponent(logDownloadMatch[1]).trim();
    const run = ctx.runRepo.getRun(runId);
    if (!run) {
      sendJson(res, 404, { error: "RUN_NOT_FOUND", runId });
      return true;
    }
    const format = (url.searchParams.get("format") ?? "text").trim().toLowerCase();
    const rawDebug = url.searchParams.get("includeDebug");
    const includeDebug = rawDebug === null ? true : rawDebug !== "0" && rawDebug !== "false";
    const includeEvidence =
      parseBoolParam(url.searchParams.get("evidence")) ||
      parseBoolParam(url.searchParams.get("includeEvidence"));
    const levels = parseLogLevels(url.searchParams.get("levels")?.trim());
    const minLevel = parseMinLogLevel(url.searchParams.get("minLevel")?.trim());
    const kinds = parseLogKinds(url.searchParams.get("kinds")?.trim());
    const grep = url.searchParams.get("grep")?.trim() || undefined;

    const items = ctx.runRepo.exportEvents({
      runId: run.runId,
      levels,
      minLevel,
      kinds,
      includeDebug,
      grep,
      includeEvidence,
    });

    res.statusCode = 200;
    applySecurityHeaders(res);
    res.setHeader("Cache-Control", "no-store");
    if (format === "jsonl") {
      const filename = `${run.runId}.jsonl`;
      res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; ${encodeContentDispositionFilename(filename)}`,
      );
      res.end(items.map((evt) => JSON.stringify(evt)).join("\n") + (items.length ? "\n" : ""));
      return true;
    }
    const filename = `${run.runId}.log`;
    const lines = [
      `# Pilotlight Run Log · runId=${run.runId} · label=${run.label} · status=${run.status} · lines=${items.length}`,
    ];
    for (const evt of items) {
      lines.push(formatLogEventText(evt, { includeSeq: true, includeMeta: true }));
      if (includeEvidence && evt.screen) {
        lines.push(
          `       └ screen frame#${evt.screen.frameSeq} (${evt.screen.packageName}, ${evt.screen.source}, ${evt.screen.screenSize}, ${evt.screen.nodeCount} nodes)`,
        );
      }
    }
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; ${encodeContentDispositionFilename(filename)}`,
    );
    res.end(`${lines.join("\n")}\n`);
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
    const artifacts = ctx.runRepo.listArtifacts(item.runId).map((a) => ({
      artifactId: a.artifactId,
      runId: a.runId,
      name: a.name,
      mimeType: a.mimeType,
      sizeBytes: a.sizeBytes,
      createdAt: a.createdAt,
      url: `/api/runs/${encodeURIComponent(a.runId)}/artifacts/${encodeURIComponent(a.artifactId)}`,
    }));
    sendJson(res, 200, { item, artifacts });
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
    const body = await readJsonBody<Record<string, unknown>>(req, 3 * 1024 * 1024);
    const { targetKind, targetId } = resolveBodyTarget(body, "headless");
    const modeRaw = assertOptionalStringField(body.mode, "mode", 16);
    const mode = modeRaw === "script" ? "script" : "snippet";
    const languageRaw = assertOptionalStringField(body.language, "language", 8);
    const language = languageRaw === "js" ? "js" : "ts";
    const code =
      mode === "script"
        ? assertOptionalStringField(body.code, "code", 512_000)
        : assertStringField(body.code, "code", 64_000);
    const entry = assertOptionalStringField(body.entry, "entry", 256)?.trim();
    const rawFiles = assertOptionalObjectArray(body.files, "files", 100);
    const files = rawFiles?.map((item, idx) => ({
      path: assertStringField(item.path, `files[${idx}].path`, 256),
      content: typeof item.content === "string" ? item.content : "",
    }));
    const scriptId = assertOptionalStringField(body.scriptId, "scriptId", 128);
    const permissions = assertOptionalStringArray(body.permissions, "permissions", 32) as
      | ScriptPermission[]
      | undefined;
    const envAllowlist = assertOptionalStringArray(body.envAllowlist, "envAllowlist", 64);
    const defaultTimeout = mode === "script" ? 60_000 : 20_000;
    const timeoutRaw = Number(body.timeoutMs ?? defaultTimeout);
    const timeoutMs = Number.isFinite(timeoutRaw) ? timeoutRaw : defaultTimeout;
    const dryRun = assertOptionalBooleanField(body.dryRun, "dryRun");
    const params = assertOptionalPlainObject(body.params, "params");

    const abortController = new AbortController();
    const onAbort = () => abortController.abort();
    req.on("aborted", onAbort);
    const onClose = () => {
      if (!res.writableEnded) abortController.abort();
    };
    res.on("close", onClose);

    let result: Awaited<ReturnType<typeof ctx.runManager.runSnippetEval>>;
    try {
      result = await ctx.runManager.runSnippetEval({
        targetKind,
        targetId,
        mode,
        code,
        entry,
        files,
        language,
        scriptId,
        permissions,
        envAllowlist,
        timeoutMs,
        dryRun,
        params,
        signal: abortController.signal,
      });
    } finally {
      req.off("aborted", onAbort);
      res.off("close", onClose);
    }
    recordAudit(ctx, req, {
      category: "script",
      action: mode === "script" ? "script.eval_draft" : "script.eval_snippet",
      outcome: result.ok ? "success" : "failure",
      resourceType: mode === "script" ? "script" : "snippet",
      resourceId: scriptId ?? targetId ?? targetKind,
      summary:
        mode === "script"
          ? `Evaluated draft script (${entry ?? `index.${language}`}) on ${targetKind}:${targetId ?? DEFAULT_HEADLESS_POOL_ID}`
          : `Evaluated ${language} snippet on ${targetKind}:${targetId ?? DEFAULT_HEADLESS_POOL_ID}`,
      detail: {
        targetKind,
        targetId,
        mode,
        language,
        scriptId,
        permissions,
        dryRun: Boolean(dryRun),
        ok: result.ok,
        durationMs: result.durationMs,
      },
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
    recordAudit(ctx, req, {
      category: "script",
      action: "intervention.resolve",
      resourceType: "run",
      resourceId: runId,
      summary: `Resolved human intervention on run "${runId}" (${action})`,
      detail: { action, ...(note ? { note } : {}) },
    });
    sendJson(res, 200, { ok: true, event: result.event });
    return true;
  }

  if (method === "GET" && pathname === "/api/logs") {
    const runId = url.searchParams.get("runId")?.trim() || undefined;
    const targetKind = parseOptionalTargetKind(url.searchParams.get("targetKind"));
    const targetId = url.searchParams.get("targetId")?.trim() || undefined;
    const grep = url.searchParams.get("grep")?.trim() || undefined;
    const levels = parseLogLevels(url.searchParams.get("levels")?.trim());
    const minLevel = parseMinLogLevel(url.searchParams.get("minLevel")?.trim());
    const kinds = parseLogKinds(url.searchParams.get("kinds")?.trim());
    const includeDebug = parseBoolParam(url.searchParams.get("includeDebug"));
    const sinceRaw = url.searchParams.get("sinceSeq");
    const sinceSeq = sinceRaw !== null ? Number(sinceRaw) : undefined;
    const beforeRaw = url.searchParams.get("beforeSeq");
    const beforeSeq = beforeRaw !== null ? Number(beforeRaw) : undefined;
    const minFrameRaw = url.searchParams.get("minFrameSeq");
    const minFrameSeq = minFrameRaw !== null ? Number(minFrameRaw) : undefined;
    const maxFrameRaw = url.searchParams.get("maxFrameSeq");
    const maxFrameSeq = maxFrameRaw !== null ? Number(maxFrameRaw) : undefined;
    const limitRaw = url.searchParams.get("limit");
    const limit = limitRaw !== null ? Number(limitRaw) : undefined;
    const orderRaw = url.searchParams.get("order")?.trim().toLowerCase();
    const order = orderRaw === "desc" ? "desc" : orderRaw === "asc" ? "asc" : undefined;
    const tail = parseBoolParam(url.searchParams.get("tail"));
    const includeEvidence = parseBoolParam(url.searchParams.get("includeEvidence"));

    const baseFilter = {
      runId,
      targetKind,
      targetId,
      grep,
      levels,
      minLevel,
      kinds,
      includeDebug,
      sinceSeq: sinceSeq !== undefined && Number.isFinite(sinceSeq) ? sinceSeq : undefined,
      beforeSeq: beforeSeq !== undefined && Number.isFinite(beforeSeq) ? beforeSeq : undefined,
      minFrameSeq:
        minFrameSeq !== undefined && Number.isFinite(minFrameSeq) ? minFrameSeq : undefined,
      maxFrameSeq:
        maxFrameSeq !== undefined && Number.isFinite(maxFrameSeq) ? maxFrameSeq : undefined,
      limit: limit !== undefined && Number.isFinite(limit) ? limit : undefined,
      includeEvidence,
    };

    const result =
      tail || (baseFilter.beforeSeq !== undefined && order !== "asc")
        ? ctx.runRepo.tailEvents(baseFilter)
        : ctx.runRepo.queryEventsPage({ ...baseFilter, order: order ?? "asc" });
    sendJson(res, 200, result);
    return true;
  }

  if (method === "GET" && pathname === "/api/logs/tail") {
    const runId = url.searchParams.get("runId")?.trim() || undefined;
    const targetKind = parseOptionalTargetKind(url.searchParams.get("targetKind"));
    const targetId = url.searchParams.get("targetId")?.trim() || undefined;
    const grep = url.searchParams.get("grep")?.trim() || undefined;
    const levels = parseLogLevels(url.searchParams.get("levels")?.trim());
    const minLevel = parseMinLogLevel(url.searchParams.get("minLevel")?.trim());
    const kinds = parseLogKinds(url.searchParams.get("kinds")?.trim());
    const includeDebug = parseBoolParam(url.searchParams.get("includeDebug"));
    const sinceRaw = url.searchParams.get("sinceSeq");
    const sinceParsed = sinceRaw !== null ? Number(sinceRaw) : undefined;
    const sinceSeq = sinceParsed !== undefined && Number.isFinite(sinceParsed) ? sinceParsed : 0;
    const limitRaw = Number(url.searchParams.get("limit") ?? 200);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(2000, limitRaw)) : 200;
    const includeEvidence =
      parseBoolParam(url.searchParams.get("evidence")) ||
      parseBoolParam(url.searchParams.get("includeEvidence"));
    const format = (url.searchParams.get("format") ?? "text").trim().toLowerCase();
    const download = parseBoolParam(url.searchParams.get("download"));

    const filter = {
      runId,
      targetKind,
      targetId,
      grep,
      levels,
      minLevel,
      kinds,
      includeDebug,
      limit,
      includeEvidence,
    };
    const page =
      sinceSeq > 0
        ? ctx.runRepo.queryEventsPage({ ...filter, sinceSeq, order: "asc" })
        : ctx.runRepo.tailEvents(filter);
    const maxSeq = page.lastSeq ?? sinceSeq;

    if (format === "json") {
      sendJson(res, 200, { ok: true, maxSeq, ...page });
      return true;
    }

    res.statusCode = 200;
    applySecurityHeaders(res);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Log-Seq", String(maxSeq));

    if (format === "jsonl") {
      res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
      if (download) {
        const filename = `${runId ?? "pilotlight-logs"}.jsonl`;
        res.setHeader(
          "Content-Disposition",
          `attachment; ${encodeContentDispositionFilename(filename)}`,
        );
      }
      res.end(
        page.items.map((evt) => JSON.stringify(evt)).join("\n") + (page.items.length ? "\n" : ""),
      );
      return true;
    }

    const header = `# Showing ${page.items.length}/${page.totalCount} line(s) (runId=${runId ?? "all"}), max seq=${maxSeq}${sinceSeq > 0 ? `, sinceSeq=${sinceSeq}` : ""}${page.hasMore ? " (more available)" : ""}`;
    const lines = [header];
    for (const evt of page.items) {
      lines.push(formatLogEventText(evt, { includeSeq: true, includeMeta: includeEvidence }));
      if (includeEvidence && evt.screen) {
        lines.push(
          `       └ screen frame#${evt.screen.frameSeq} (${evt.screen.packageName}, ${evt.screen.source}, ${evt.screen.screenSize}, ${evt.screen.nodeCount} nodes)`,
        );
      }
    }
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    if (download) {
      const filename = `${runId ?? "pilotlight-logs"}.log`;
      res.setHeader(
        "Content-Disposition",
        `attachment; ${encodeContentDispositionFilename(filename)}`,
      );
    }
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
    recordAudit(ctx, req, {
      category: "system",
      action: "logs.clear",
      resourceType: "logs",
      summary: `Cleared ${deletedEvents} runtime log event(s)`,
      detail: { targetKind, targetId, deletedEvents },
    });
    sendJson(res, 200, { ok: true, deletedEvents });
    return true;
  }

  return false;
}
