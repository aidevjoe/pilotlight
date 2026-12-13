import type { IncomingMessage, ServerResponse } from "node:http";
import {
  DEFAULT_HEADLESS_POOL_ID,
  deviceTarget,
  headlessTarget,
  type JitterConfig,
  type ScheduleDefinition,
  type ScheduleType,
  type TargetKind,
  type TimeWindowRange,
  ValidationError,
} from "@pilot/contracts";
import { previewCronFires, QueueScheduler, validateCron } from "@pilot/core";
import { recordAudit } from "../audit.js";
import { cleanupScheduleReferences } from "../cleanup-references.js";
import type { ControlPlaneContext } from "../context.js";
import {
  assertOptionalBooleanField,
  assertOptionalStringArray,
  assertOptionalStringField,
  assertStringField,
  readJsonBody,
  safeDecodeURIComponent,
  sendJson,
} from "../http-utils.js";
import { parseOptionalRecovery } from "../validation/recovery.js";

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const DEFAULT_JITTER: JitterConfig = {
  enabled: false,
  mode: "off",
  offsetMin: -120,
  offsetMax: 120,
  windowStart: "08:00",
  windowEnd: "09:00",
  granularity: "minute",
  deviceStagger: false,
  staggerSeconds: 0,
};

function parseOptionalIntArray(
  value: unknown,
  field: string,
  min: number,
  max: number,
  maxLen: number,
): number[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new ValidationError(`Field ${field} must be an array of integers`);
  }
  if (value.length > maxLen) {
    throw new ValidationError(`Field ${field} exceeds max length (${maxLen})`);
  }
  const seen = new Set<number>();
  const out: number[] = [];
  for (const item of value) {
    if (typeof item !== "number" || !Number.isInteger(item) || item < min || item > max) {
      throw new ValidationError(`Field ${field} values must be integers in [${min}, ${max}]`);
    }
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  out.sort((a, b) => a - b);
  return out.length > 0 ? out : undefined;
}

export async function routeScheduleRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/api/schedules") {
    sendJson(res, 200, { items: ctx.scheduleRepo.listSchedules() });
    return true;
  }

  if (method === "POST" && pathname === "/api/schedules/cron-preview") {
    const raw = await readJsonBody<Record<string, unknown>>(req);
    const cronExpr = (assertOptionalStringField(raw.cronExpr, "cronExpr", 128) ?? "").trim();
    const rawCount = typeof raw.count === "number" && Number.isFinite(raw.count) ? raw.count : 5;
    const count = Math.max(1, Math.min(20, Math.floor(rawCount)));
    const check = validateCron(cronExpr);
    if (!check.ok) {
      sendJson(res, 200, { ok: false, fires: [], error: check.error ?? "Invalid cron expression" });
      return true;
    }
    const fires = previewCronFires(cronExpr, count, Date.now());
    sendJson(res, 200, { ok: true, fires, error: null });
    return true;
  }

  if (method === "GET" && pathname === "/api/schedules/preview") {
    const schedules = ctx.scheduleRepo.listSchedules();
    const devices = ctx.deviceRepo.list().filter((d) => d.enabled);
    const deviceIds = devices.map((d) => d.deviceId);
    const nowMs = Date.now();
    const items = schedules.map((schedule) => {
      const isHeadless = schedule.targetKind === "headless";
      const targetIds = isHeadless
        ? [DEFAULT_HEADLESS_POOL_ID]
        : schedule.targetIds.length > 0
          ? schedule.targetIds
          : deviceIds;
      const perTarget = targetIds.map((targetId) => {
        const st = ctx.scheduleRepo.getState(schedule.id, targetId);
        const target = isHeadless ? headlessTarget(targetId) : deviceTarget(targetId);
        const sched = new QueueScheduler({
          target,
          targetIds: isHeadless ? [DEFAULT_HEADLESS_POOL_ID] : deviceIds,
          scheduleRepo: ctx.scheduleRepo,
          onTrigger: async () => "skipped" as const,
        });
        let nextFireAt: number | null = st?.nextFireAt ?? null;
        let upcomingFires: number[] = [];
        try {
          if (nextFireAt === null) {
            nextFireAt = sched.previewNextFireMs(schedule, nowMs);
          }
          upcomingFires = sched.previewUpcomingFires(schedule, 5, nowMs);
        } catch {
          nextFireAt = null;
          upcomingFires = [];
        }
        return {
          targetKind: schedule.targetKind,
          targetId,
          nextFireAt,
          lastFiredAt: st?.lastFiredAt ?? null,
          upcomingFires,
        };
      });
      return {
        scheduleId: schedule.id,
        label: schedule.label,
        enabled: schedule.enabled,
        scheduleType: schedule.scheduleType,
        targetKind: schedule.targetKind,
        time: schedule.time,
        times: schedule.times,
        daysOfWeek: schedule.daysOfWeek,
        daysOfMonth: schedule.daysOfMonth,
        intervalMinutes: schedule.intervalMinutes,
        intervalWindow: schedule.intervalWindow,
        cronExpr: schedule.cronExpr,
        jitter: schedule.jitter,
        perTarget,
      };
    });
    sendJson(res, 200, { items });
    return true;
  }

  if (method === "POST" && pathname === "/api/schedules") {
    const raw = await readJsonBody<Record<string, unknown>>(req);
    const rawId = assertOptionalStringField(raw.id, "id", 128);
    const id = rawId || `sched-${Date.now().toString(36)}`;

    const rawScheduleType = assertOptionalStringField(raw.scheduleType, "scheduleType", 16);
    const scheduleType: ScheduleType = (rawScheduleType ?? "window") as ScheduleType;
    if (scheduleType !== "window" && scheduleType !== "interval" && scheduleType !== "cron") {
      throw new ValidationError('Field scheduleType must be "window", "interval", or "cron"');
    }

    const rawTargetKind = assertOptionalStringField(raw.targetKind, "targetKind", 16);
    const targetKind: TargetKind = (rawTargetKind ?? "device") as TargetKind;
    if (targetKind !== "device" && targetKind !== "headless") {
      throw new ValidationError('Field targetKind must be "device" or "headless"');
    }

    const daysOfWeek = parseOptionalIntArray(raw.daysOfWeek, "daysOfWeek", 0, 6, 7);
    const daysOfMonth = parseOptionalIntArray(raw.daysOfMonth, "daysOfMonth", 1, 31, 31);

    const rawJitter = (raw.jitter as ScheduleDefinition["jitter"] | undefined) ?? {
      ...DEFAULT_JITTER,
    };
    let time = assertOptionalStringField(raw.time, "time", 16) ?? "00:00";
    let times: string[] | undefined;
    let normalizedJitter: JitterConfig = rawJitter;
    let intervalMinutes: number | undefined;
    let intervalWindow: TimeWindowRange | undefined;
    let cronExpr: string | undefined;

    if (scheduleType === "interval") {
      const rawInterval = raw.intervalMinutes;
      if (
        typeof rawInterval !== "number" ||
        !Number.isInteger(rawInterval) ||
        rawInterval < 1 ||
        rawInterval > 10_080
      ) {
        throw new ValidationError("Field intervalMinutes must be an integer between 1 and 10080");
      }
      intervalMinutes = rawInterval;
      if (raw.intervalWindow !== undefined && raw.intervalWindow !== null) {
        const rec = raw.intervalWindow as Record<string, unknown>;
        const ws = assertStringField(rec?.start, "intervalWindow.start", 16);
        const we = assertStringField(rec?.end, "intervalWindow.end", 16);
        if (!HHMM_RE.test(ws) || !HHMM_RE.test(we)) {
          throw new ValidationError(
            "intervalWindow start/end must be in HH:MM format (00:00 - 23:59)",
          );
        }
        intervalWindow = { start: ws, end: we };
      }
      time = intervalWindow?.start ?? "00:00";
      times = undefined;
    } else if (scheduleType === "cron") {
      cronExpr = assertStringField(raw.cronExpr, "cronExpr", 128).trim();
      const check = validateCron(cronExpr);
      if (!check.ok) {
        throw new ValidationError(check.error ?? "Invalid cron expression");
      }
      time = "00:00";
      times = undefined;
    } else {
      const isWindowMode = Boolean(rawJitter?.enabled && rawJitter?.mode === "window");
      if (isWindowMode && rawJitter) {
        const rawWindows = Array.isArray(rawJitter.windows) ? rawJitter.windows : [];
        const normalizedWindows: Array<{ start: string; end: string }> = [];
        const seenWin = new Set<string>();
        if (rawWindows.length > 0) {
          if (rawWindows.length > 12) {
            throw new ValidationError("At most 12 random time ranges are supported");
          }
          for (const item of rawWindows) {
            const rec = item as unknown as Record<string, unknown> | null;
            const ws = assertStringField(rec?.start, "jitter.windows[].start", 16);
            const we = assertStringField(rec?.end, "jitter.windows[].end", 16);
            if (!HHMM_RE.test(ws) || !HHMM_RE.test(we)) {
              throw new ValidationError(
                "Random time range start/end must be in HH:MM format (00:00 - 23:59)",
              );
            }
            const key = `${ws}-${we}`;
            if (!seenWin.has(key)) {
              seenWin.add(key);
              normalizedWindows.push({ start: ws, end: we });
            }
          }
          normalizedWindows.sort((a, b) => a.start.localeCompare(b.start));
        } else {
          const ws = assertStringField(rawJitter.windowStart, "jitter.windowStart", 16);
          const we = assertStringField(rawJitter.windowEnd, "jitter.windowEnd", 16);
          if (!HHMM_RE.test(ws) || !HHMM_RE.test(we)) {
            throw new ValidationError(
              "Random time range start/end must be in HH:MM format (00:00 - 23:59)",
            );
          }
          normalizedWindows.push({ start: ws, end: we });
        }
        const firstWin = normalizedWindows[0];
        if (!firstWin) {
          throw new ValidationError("At least one random time range is required");
        }
        normalizedJitter = {
          ...rawJitter,
          windowStart: firstWin.start,
          windowEnd: firstWin.end,
          windows: normalizedWindows,
        };
        time = firstWin.start;
        times = undefined;
      } else {
        const rawTimes = assertOptionalStringArray(raw.times, "times", 24);
        if (rawTimes && rawTimes.length > 0) {
          const deduped = Array.from(new Set(rawTimes.map((t) => t.trim()).filter(Boolean)));
          for (const t of deduped) {
            if (!HHMM_RE.test(t)) {
              throw new ValidationError(
                `Trigger time "${t}" must be in HH:MM format (00:00 - 23:59)`,
              );
            }
          }
          deduped.sort();
          times = deduped;
          time = deduped[0] ?? time;
        } else {
          time = assertStringField(raw.time, "time", 16);
          if (!HHMM_RE.test(time)) {
            throw new ValidationError("Field time must be in HH:MM format (00:00 - 23:59)");
          }
          times = [time];
        }
      }
    }

    const steps = assertOptionalStringArray(raw.steps, "steps", 200) ?? [];
    if (steps.length === 0) {
      throw new ValidationError("Schedule must include at least one step");
    }
    const targetIds =
      targetKind === "headless"
        ? []
        : (assertOptionalStringArray(raw.targetIds, "targetIds", 200) ?? []);
    const taskKinds = assertOptionalStringArray(raw.taskKinds, "taskKinds", 64) ?? [];
    const parsedRecovery =
      targetKind === "headless" ? parseOptionalRecovery(raw.recovery) : undefined;
    const recovery =
      parsedRecovery && (parsedRecovery.enabled || parsedRecovery.recoveryStep)
        ? parsedRecovery
        : undefined;
    const prev = ctx.scheduleRepo.getSchedule(id);
    const rawOverlap = assertOptionalStringField(raw.overlap, "overlap", 16);
    const overlap =
      rawOverlap !== undefined
        ? rawOverlap === "skip" || rawOverlap === "queue"
          ? rawOverlap
          : (() => {
              throw new ValidationError('Field overlap must be "skip" or "queue"');
            })()
        : (prev?.overlap ?? "skip");
    const parseNonNegInt = (
      val: unknown,
      field: string,
      fallback: number,
      min = 0,
      max = 86_400,
    ): number => {
      if (val === undefined || val === null) return fallback;
      if (typeof val !== "number" || !Number.isFinite(val) || !Number.isInteger(val)) {
        throw new ValidationError(`Field ${field} must be an integer`);
      }
      if (val < min || val > max) {
        throw new ValidationError(`Field ${field} must be between ${min} and ${max}`);
      }
      return val;
    };
    const catchup = assertOptionalBooleanField(raw.catchup, "catchup") ?? prev?.catchup ?? false;
    const catchupWindowSeconds = parseNonNegInt(
      raw.catchupWindowSeconds,
      "catchupWindowSeconds",
      prev?.catchupWindowSeconds ?? 1800,
      0,
      86_400,
    );
    const taskTimeoutSeconds = parseNonNegInt(
      raw.taskTimeoutSeconds,
      "taskTimeoutSeconds",
      prev?.taskTimeoutSeconds ?? 600,
      0,
      86_400,
    );
    const retryLimit = parseNonNegInt(raw.retryLimit, "retryLimit", prev?.retryLimit ?? 0, 0, 10);
    const retryDelaySeconds = parseNonNegInt(
      raw.retryDelaySeconds,
      "retryDelaySeconds",
      prev?.retryDelaySeconds ?? 10,
      0,
      3600,
    );
    const sanitizedJitter: JitterConfig = {
      enabled: Boolean(normalizedJitter?.enabled),
      mode:
        normalizedJitter?.mode === "window" ||
        normalizedJitter?.mode === "offset" ||
        normalizedJitter?.mode === "off"
          ? normalizedJitter.mode
          : "off",
      windowStart:
        typeof normalizedJitter?.windowStart === "string"
          ? normalizedJitter.windowStart
          : DEFAULT_JITTER.windowStart,
      windowEnd:
        typeof normalizedJitter?.windowEnd === "string"
          ? normalizedJitter.windowEnd
          : DEFAULT_JITTER.windowEnd,
      ...(normalizedJitter?.windows ? { windows: normalizedJitter.windows } : {}),
      offsetMin:
        typeof normalizedJitter?.offsetMin === "number" &&
        Number.isFinite(normalizedJitter.offsetMin)
          ? normalizedJitter.offsetMin
          : DEFAULT_JITTER.offsetMin,
      offsetMax:
        typeof normalizedJitter?.offsetMax === "number" &&
        Number.isFinite(normalizedJitter.offsetMax)
          ? normalizedJitter.offsetMax
          : DEFAULT_JITTER.offsetMax,
      granularity: normalizedJitter?.granularity === "second" ? "second" : "minute",
      deviceStagger: Boolean(normalizedJitter?.deviceStagger),
      staggerSeconds:
        typeof normalizedJitter?.staggerSeconds === "number" &&
        Number.isFinite(normalizedJitter.staggerSeconds) &&
        normalizedJitter.staggerSeconds >= 0
          ? Math.floor(normalizedJitter.staggerSeconds)
          : 0,
    };
    const rawTags = (raw as { tags?: unknown }).tags;
    let tags: string[] | undefined;
    if (Array.isArray(rawTags)) {
      const deduped = Array.from(
        new Set(
          rawTags
            .map((item) => (typeof item === "string" ? item.trim() : ""))
            .filter(Boolean)
            .map((item) => item.slice(0, 32)),
        ),
      ).slice(0, 20);
      if (deduped.length > 0) {
        tags = deduped;
      }
    }
    const rawAccountRun = (raw as { accountRun?: unknown }).accountRun;
    let accountRun: ScheduleDefinition["accountRun"];
    if (rawAccountRun && typeof rawAccountRun === "object" && !Array.isArray(rawAccountRun)) {
      const a = rawAccountRun as Record<string, unknown>;
      const rawAccountTags = Array.isArray(a.accountTags)
        ? Array.from(
            new Set(
              a.accountTags
                .map((item) => (typeof item === "string" ? item.trim() : ""))
                .filter(Boolean)
                .map((item) => item.slice(0, 32)),
            ),
          ).slice(0, 20)
        : [];
      accountRun = {
        concurrency:
          typeof a.concurrency === "number" && Number.isFinite(a.concurrency)
            ? Math.max(1, Math.min(8, Math.floor(a.concurrency)))
            : 1,
        staggerSeconds:
          typeof a.staggerSeconds === "number" && Number.isFinite(a.staggerSeconds)
            ? Math.max(0, Math.min(300, Math.floor(a.staggerSeconds)))
            : 0,
        skipAbnormal: a.skipAbnormal !== false,
        ...(rawAccountTags.length > 0 ? { accountTags: rawAccountTags } : {}),
      };
    }
    if (steps.length > 0) {
      ctx.runManager.assertStepsAccountEnvConsistent(steps.map((activityId) => ({ activityId })));
    }
    const saved = ctx.scheduleRepo.upsertSchedule({
      id,
      label: assertOptionalStringField(raw.label, "label", 128) || id,
      enabled: assertOptionalBooleanField(raw.enabled, "enabled") ?? true,
      ...(tags ? { tags } : {}),
      scheduleType,
      targetKind,
      targetIds,
      time,
      times,
      daysOfWeek,
      daysOfMonth,
      intervalMinutes,
      intervalWindow,
      cronExpr,
      jitter: sanitizedJitter,
      overlap,
      catchup,
      catchupWindowSeconds,
      taskTimeoutSeconds,
      retryLimit,
      retryDelaySeconds,
      steps,
      taskKinds,
      recovery,
      ...(accountRun ? { accountRun } : {}),
    });
    if (
      prev &&
      (prev.scheduleType !== saved.scheduleType ||
        prev.targetKind !== saved.targetKind ||
        prev.time !== saved.time ||
        JSON.stringify(prev.times ?? [prev.time]) !== JSON.stringify(saved.times ?? [saved.time]) ||
        JSON.stringify(prev.daysOfWeek ?? null) !== JSON.stringify(saved.daysOfWeek ?? null) ||
        JSON.stringify(prev.daysOfMonth ?? null) !== JSON.stringify(saved.daysOfMonth ?? null) ||
        prev.intervalMinutes !== saved.intervalMinutes ||
        JSON.stringify(prev.intervalWindow ?? null) !==
          JSON.stringify(saved.intervalWindow ?? null) ||
        prev.cronExpr !== saved.cronExpr ||
        prev.enabled !== saved.enabled ||
        prev.catchup !== saved.catchup ||
        prev.catchupWindowSeconds !== saved.catchupWindowSeconds ||
        JSON.stringify(prev.jitter) !== JSON.stringify(saved.jitter) ||
        JSON.stringify(prev.targetIds) !== JSON.stringify(saved.targetIds))
    ) {
      ctx.scheduleRepo.resetNextFireForSchedule(
        saved.id,
        saved.targetKind === "headless" ? [DEFAULT_HEADLESS_POOL_ID] : saved.targetIds,
        saved.targetKind === "headless" ? undefined : [DEFAULT_HEADLESS_POOL_ID],
      );
    }
    recordAudit(ctx, req, {
      category: "schedule",
      action: "schedule.save",
      resourceType: "schedule",
      resourceId: saved.id,
      resourceName: saved.label,
      summary: `${prev ? "Updated" : "Created"} schedule "${saved.label}"`,
      detail: {
        isNew: !prev,
        scheduleType: saved.scheduleType,
        targetKind: saved.targetKind,
        enabled: saved.enabled,
        stepsCount: saved.steps.length,
      },
    });
    sendJson(res, 200, { item: saved });
    return true;
  }

  if (method === "POST" && pathname === "/api/schedules/batch") {
    const body = await readJsonBody<{
      ids?: unknown;
      action?: unknown;
    }>(req);
    if (!Array.isArray(body.ids) || body.ids.length === 0) {
      throw new ValidationError("ids (non-empty string[]) is required");
    }
    if (body.ids.length > 200) {
      throw new ValidationError("At most 200 schedules can be updated in one batch");
    }
    const action = body.action;
    if (action !== "enable" && action !== "disable" && action !== "delete") {
      throw new ValidationError("action must be 'enable', 'disable', or 'delete'");
    }
    const uniqueIds = Array.from(
      new Set(body.ids.map((id) => String(id ?? "").trim()).filter(Boolean)),
    );
    if (action === "delete") {
      let deleted = 0;
      for (const scheduleId of uniqueIds) {
        if (ctx.scheduleRepo.deleteSchedule(scheduleId)) {
          deleted += 1;
          cleanupScheduleReferences(ctx, scheduleId);
        }
      }
      if (deleted > 0) {
        recordAudit(ctx, req, {
          category: "schedule",
          action: "schedule.batch",
          resourceType: "schedule",
          summary: `Batch deleted ${deleted} schedule(s)`,
          detail: { action: "delete", count: deleted, ids: uniqueIds.slice(0, 20) },
        });
      }
      sendJson(res, 200, { action, deleted });
      return true;
    }
    const nextEnabled = action === "enable";
    let updated = 0;
    for (const scheduleId of uniqueIds) {
      const existing = ctx.scheduleRepo.getSchedule(scheduleId);
      if (!existing || existing.enabled === nextEnabled) continue;
      const saved = ctx.scheduleRepo.upsertSchedule({ ...existing, enabled: nextEnabled });
      ctx.scheduleRepo.resetNextFireForSchedule(
        saved.id,
        saved.targetKind === "headless" ? [DEFAULT_HEADLESS_POOL_ID] : saved.targetIds,
        saved.targetKind === "headless" ? undefined : [DEFAULT_HEADLESS_POOL_ID],
      );
      updated += 1;
    }
    if (updated > 0) {
      recordAudit(ctx, req, {
        category: "schedule",
        action: "schedule.batch",
        resourceType: "schedule",
        summary: `Batch ${nextEnabled ? "enabled" : "disabled"} ${updated} schedule(s)`,
        detail: { action, count: updated, ids: uniqueIds.slice(0, 20) },
      });
    }
    sendJson(res, 200, { action, updated });
    return true;
  }

  if (method === "DELETE" && pathname.startsWith("/api/schedules/")) {
    const scheduleId = safeDecodeURIComponent(pathname.slice("/api/schedules/".length)).trim();
    if (!scheduleId) {
      throw new ValidationError("Schedule id cannot be empty");
    }
    const existing = ctx.scheduleRepo.getSchedule(scheduleId);
    const deleted = ctx.scheduleRepo.deleteSchedule(scheduleId);
    const refCleanup = cleanupScheduleReferences(ctx, scheduleId);
    if (deleted) {
      recordAudit(ctx, req, {
        category: "schedule",
        action: "schedule.delete",
        resourceType: "schedule",
        resourceId: scheduleId,
        resourceName: existing?.label ?? scheduleId,
        summary: `Deleted schedule "${existing?.label ?? scheduleId}"`,
      });
    }
    sendJson(res, 200, { deleted, scheduleId, ...refCleanup });
    return true;
  }

  const scheduleTriggerMatch = /^\/api\/schedules\/([^/]+)\/trigger$/.exec(pathname);
  if (method === "POST" && scheduleTriggerMatch?.[1]) {
    const scheduleId = safeDecodeURIComponent(scheduleTriggerMatch[1]).trim();
    const schedule = ctx.scheduleRepo.getSchedule(scheduleId);
    if (!schedule) {
      throw new ValidationError(`Schedule not found: ${scheduleId}`);
    }
    const body = await readJsonBody<{ targetId?: string; dryRun?: boolean }>(req).catch(() => ({
      targetId: undefined,
      dryRun: undefined,
    }));
    const steps = schedule.steps.map((activityId) => ({ activityId }));

    if (schedule.targetKind === "headless") {
      const accountEnv = ctx.runManager.resolveStepsAccountEnv(steps);
      if (accountEnv) {
        const batch = await ctx.runManager.startFanOutQueueRun({
          targetKind: "headless",
          targetId: body.targetId?.trim() || DEFAULT_HEADLESS_POOL_ID,
          steps,
          label: schedule.label || schedule.id,
          envName: accountEnv,
          accountRun: schedule.accountRun,
          dryRun: body.dryRun,
          allowedTaskKinds: schedule.taskKinds.length > 0 ? schedule.taskKinds : undefined,
          taskTimeoutSeconds: schedule.taskTimeoutSeconds,
          retryLimit: schedule.retryLimit,
          retryDelaySeconds: schedule.retryDelaySeconds,
          recovery: schedule.recovery,
        });
        recordAudit(ctx, req, {
          category: "schedule",
          action: "schedule.trigger",
          resourceType: "schedule",
          resourceId: schedule.id,
          resourceName: schedule.label,
          summary: `Triggered schedule "${schedule.label}" (${batch.totalAccounts} account(s))`,
          detail: {
            targetKind: "headless",
            totalAccounts: batch.totalAccounts,
            dryRun: Boolean(body.dryRun),
          },
        });
        sendJson(res, 202, {
          ...(batch.batchId ? { batchId: batch.batchId } : {}),
          totalAccounts: batch.totalAccounts,
          item: batch.items[0],
          items: batch.items,
          errors: [],
        });
        return true;
      }
      const item = await ctx.runManager.startQueueRun({
        targetKind: "headless",
        targetId: body.targetId?.trim() || DEFAULT_HEADLESS_POOL_ID,
        steps,
        label: schedule.label || schedule.id,
        dryRun: body.dryRun,
        allowedTaskKinds: schedule.taskKinds.length > 0 ? schedule.taskKinds : undefined,
        taskTimeoutSeconds: schedule.taskTimeoutSeconds,
        retryLimit: schedule.retryLimit,
        retryDelaySeconds: schedule.retryDelaySeconds,
        recovery: schedule.recovery,
      });
      recordAudit(ctx, req, {
        category: "schedule",
        action: "schedule.trigger",
        resourceType: "schedule",
        resourceId: schedule.id,
        resourceName: schedule.label,
        summary: `Triggered schedule "${schedule.label}"`,
        detail: { targetKind: "headless", runId: item.runId, dryRun: Boolean(body.dryRun) },
      });
      sendJson(res, 202, { item, items: [item], errors: [] });
      return true;
    }

    const explicitTargetId = body.targetId?.trim();
    if (explicitTargetId) {
      const item = await ctx.runManager.startQueueRun({
        targetKind: "device",
        targetId: explicitTargetId,
        steps,
        label: schedule.label || schedule.id,
        dryRun: body.dryRun,
        allowedTaskKinds: schedule.taskKinds.length > 0 ? schedule.taskKinds : undefined,
        taskTimeoutSeconds: schedule.taskTimeoutSeconds,
        retryLimit: schedule.retryLimit,
        retryDelaySeconds: schedule.retryDelaySeconds,
      });
      recordAudit(ctx, req, {
        category: "schedule",
        action: "schedule.trigger",
        resourceType: "schedule",
        resourceId: schedule.id,
        resourceName: schedule.label,
        summary: `Triggered schedule "${schedule.label}" on ${explicitTargetId}`,
        detail: {
          targetKind: "device",
          targetId: explicitTargetId,
          runId: item.runId,
          dryRun: Boolean(body.dryRun),
        },
      });
      sendJson(res, 202, { item, items: [item], errors: [] });
      return true;
    }

    const enabledIds = ctx.deviceRepo
      .list()
      .filter((d) => d.enabled)
      .map((d) => d.deviceId);
    const targetIds = schedule.targetIds.length > 0 ? schedule.targetIds : enabledIds;
    if (targetIds.length === 0) {
      throw new ValidationError(
        "Schedule specifies no targets and no enabled devices are available",
      );
    }

    const items = [];
    const errors: Array<{ targetId: string; error: string }> = [];
    for (const targetId of targetIds) {
      try {
        const started = await ctx.runManager.startQueueRun({
          targetKind: "device",
          targetId,
          steps,
          label: schedule.label || schedule.id,
          dryRun: body.dryRun,
          allowedTaskKinds: schedule.taskKinds.length > 0 ? schedule.taskKinds : undefined,
          taskTimeoutSeconds: schedule.taskTimeoutSeconds,
          retryLimit: schedule.retryLimit,
          retryDelaySeconds: schedule.retryDelaySeconds,
        });
        items.push(started);
      } catch (err) {
        errors.push({
          targetId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (items.length === 0) {
      throw new ValidationError(
        errors[0]?.error ?? "Failed to start schedule on all target devices",
      );
    }
    recordAudit(ctx, req, {
      category: "schedule",
      action: "schedule.trigger",
      resourceType: "schedule",
      resourceId: schedule.id,
      resourceName: schedule.label,
      summary: `Triggered schedule "${schedule.label}" (${items.length} device(s))`,
      detail: {
        targetKind: "device",
        startedCount: items.length,
        errorCount: errors.length,
        dryRun: Boolean(body.dryRun),
      },
    });
    sendJson(res, 202, { item: items[0], items, errors });
    return true;
  }

  if (method === "GET" && pathname === "/api/patrols") {
    const targetId = url.searchParams.get("targetId")?.trim();
    const rawKind = url.searchParams.get("targetKind")?.trim();
    const targetKind: TargetKind | undefined =
      rawKind === "device" || rawKind === "headless" ? rawKind : undefined;
    const items = targetId
      ? ctx.patrolRepo.listByTarget(targetId)
      : ctx.patrolRepo.listAll(targetKind);
    sendJson(res, 200, { items });
    return true;
  }

  if (method === "POST" && pathname === "/api/patrols/reset") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const targetId = assertOptionalStringField(body.targetId, "targetId", 128);
    const activityId = assertOptionalStringField(body.activityId, "activityId", 256);
    if (activityId && !targetId) {
      throw new ValidationError("Field targetId is required when activityId is specified");
    }
    const resetCount =
      targetId && activityId
        ? ctx.patrolRepo.resetEntry(targetId, activityId)
          ? 1
          : 0
        : targetId
          ? ctx.patrolRepo.resetTarget(targetId)
          : ctx.patrolRepo.resetAll();
    recordAudit(ctx, req, {
      category: "schedule",
      action: "patrol.reset",
      resourceType: "patrol",
      resourceId: targetId ?? "all",
      summary: `Reset ${resetCount} patrol cooldown record(s)`,
      detail: { targetId: targetId ?? null, activityId: activityId ?? null, resetCount },
    });
    sendJson(res, 200, {
      ok: true,
      targetId: targetId ?? null,
      activityId: activityId ?? null,
      resetCount,
    });
    return true;
  }

  return false;
}
