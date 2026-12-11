import type { IncomingMessage, ServerResponse } from "node:http";
import {
  HEADLESS_TARGET_ID,
  type JitterConfig,
  type RunTargetType,
  type ScheduleType,
  type ScheduleWindow,
  type TimeWindowRange,
  ValidationError,
} from "@pilot/contracts";
import { QueueScheduler, previewCronFires, validateCron } from "@pilot/core";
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
    sendJson(res, 200, { items: ctx.scheduleRepo.listWindows() });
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
    const windows = ctx.scheduleRepo.listWindows();
    const devices = ctx.deviceRepo.list();
    const deviceIds = devices.map((d) => d.deviceId);
    const nowMs = Date.now();
    const items = windows.map((win) => {
      const isHeadless = win.targetType === "headless";
      const targetDevices = isHeadless
        ? [HEADLESS_TARGET_ID]
        : win.devices.length > 0
          ? win.devices
          : deviceIds;
      const perDevice = targetDevices.map((deviceId) => {
        const st = ctx.scheduleRepo.getState(win.id, deviceId);
        const sched = new QueueScheduler({
          deviceId,
          deviceIds: isHeadless ? [HEADLESS_TARGET_ID] : deviceIds,
          scheduleRepo: ctx.scheduleRepo,
          onTrigger: async () => "skipped" as const,
        });
        let nextFireAt: number | null = st?.nextFireAt ?? null;
        let upcomingFires: number[] = [];
        try {
          if (nextFireAt === null) {
            nextFireAt = sched.previewNextFireMs(win, nowMs);
          }
          upcomingFires = sched.previewUpcomingFires(win, 5, nowMs);
        } catch {
          nextFireAt = null;
          upcomingFires = [];
        }
        return {
          deviceId,
          nextFireAt,
          lastFiredAt: st?.lastFiredAt ?? null,
          upcomingFires,
        };
      });
      return {
        windowId: win.id,
        label: win.label,
        enabled: win.enabled,
        scheduleType: win.scheduleType ?? "window",
        targetType: win.targetType ?? "device",
        time: win.time,
        times: win.times,
        daysOfWeek: win.daysOfWeek,
        daysOfMonth: win.daysOfMonth,
        intervalMinutes: win.intervalMinutes,
        intervalWindow: win.intervalWindow,
        cronExpr: win.cronExpr,
        jitter: win.jitter,
        perDevice,
      };
    });
    sendJson(res, 200, { items });
    return true;
  }

  if (method === "POST" && pathname === "/api/schedules") {
    const raw = await readJsonBody<Record<string, unknown>>(req);
    const rawId = assertOptionalStringField(raw.id, "id", 128);
    const id = rawId || `win-${Date.now().toString(36)}`;

    const rawScheduleType = assertOptionalStringField(raw.scheduleType, "scheduleType", 16);
    const scheduleType: ScheduleType = (rawScheduleType ?? "window") as ScheduleType;
    if (scheduleType !== "window" && scheduleType !== "interval" && scheduleType !== "cron") {
      throw new ValidationError('Field scheduleType must be "window", "interval", or "cron"');
    }

    const rawTargetType = assertOptionalStringField(raw.targetType, "targetType", 16);
    const targetType: RunTargetType = (rawTargetType ?? "device") as RunTargetType;
    if (targetType !== "device" && targetType !== "headless") {
      throw new ValidationError('Field targetType must be "device" or "headless"');
    }

    const daysOfWeek = parseOptionalIntArray(raw.daysOfWeek, "daysOfWeek", 0, 6, 7);
    const daysOfMonth = parseOptionalIntArray(raw.daysOfMonth, "daysOfMonth", 1, 31, 31);

    const rawJitter = (raw.jitter as ScheduleWindow["jitter"] | undefined) ?? { ...DEFAULT_JITTER };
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
      throw new ValidationError("Schedule window must include at least one step");
    }
    const devices =
      targetType === "headless"
        ? []
        : (assertOptionalStringArray(raw.devices, "devices", 200) ?? []);
    const taskKinds = assertOptionalStringArray(raw.taskKinds, "taskKinds", 64) ?? [];
    const parsedRecovery =
      targetType === "headless" ? parseOptionalRecovery(raw.recovery) : undefined;
    const recovery =
      parsedRecovery && (parsedRecovery.enabled || parsedRecovery.recoveryStep)
        ? parsedRecovery
        : undefined;
    const prev = ctx.scheduleRepo.listWindows().find((w) => w.id === id);
    const rawOverlap = assertOptionalStringField(raw.overlap, "overlap", 16);
    const overlap =
      rawOverlap !== undefined
        ? rawOverlap === "skip" || rawOverlap === "queue" || rawOverlap === "concurrent"
          ? rawOverlap
          : (() => {
              throw new ValidationError('Field overlap must be "skip", "queue", or "concurrent"');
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
    const saved = ctx.scheduleRepo.upsertWindow({
      id,
      label: assertOptionalStringField(raw.label, "label", 128) || id,
      enabled: assertOptionalBooleanField(raw.enabled, "enabled") ?? true,
      scheduleType,
      targetType,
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
      devices,
      taskKinds,
      recovery,
    });
    if (
      prev &&
      ((prev.scheduleType ?? "window") !== (saved.scheduleType ?? "window") ||
        (prev.targetType ?? "device") !== (saved.targetType ?? "device") ||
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
        JSON.stringify(prev.devices) !== JSON.stringify(saved.devices))
    ) {
      ctx.scheduleRepo.resetNextFireForWindow(
        saved.id,
        saved.targetType === "headless" ? [HEADLESS_TARGET_ID] : saved.devices,
        saved.targetType === "headless" ? undefined : [HEADLESS_TARGET_ID],
      );
    }
    sendJson(res, 200, { item: saved });
    return true;
  }

  if (method === "DELETE" && pathname.startsWith("/api/schedules/")) {
    const windowId = safeDecodeURIComponent(pathname.slice("/api/schedules/".length)).trim();
    if (!windowId) {
      throw new ValidationError("Schedule window id cannot be empty");
    }
    const deleted = ctx.scheduleRepo.deleteWindow(windowId);
    const refCleanup = cleanupScheduleReferences(ctx, windowId);
    sendJson(res, 200, { deleted, windowId, ...refCleanup });
    return true;
  }

  const scheduleTriggerMatch = /^\/api\/schedules\/([^/]+)\/trigger$/.exec(pathname);
  if (method === "POST" && scheduleTriggerMatch?.[1]) {
    const windowId = safeDecodeURIComponent(scheduleTriggerMatch[1]).trim();
    const win = ctx.scheduleRepo.listWindows().find((w) => w.id === windowId);
    if (!win) {
      throw new ValidationError(`Schedule window not found: ${windowId}`);
    }
    const body = await readJsonBody<{ deviceId?: string; dryRun?: boolean }>(req).catch(() => ({
      deviceId: undefined,
      dryRun: undefined,
    }));
    const steps = win.steps.map((activityId) => ({ activityId }));

    if (win.targetType === "headless") {
      const item = await ctx.runManager.startQueueRun({
        targetType: "headless",
        steps,
        label: win.label || win.id,
        dryRun: body.dryRun,
        allowedTaskKinds: win.taskKinds.length > 0 ? win.taskKinds : undefined,
        taskTimeoutSeconds: win.taskTimeoutSeconds,
        retryLimit: win.retryLimit,
        retryDelaySeconds: win.retryDelaySeconds,
        recovery: win.recovery,
      });
      sendJson(res, 202, { item, items: [item], errors: [] });
      return true;
    }

    const explicitDeviceId = body.deviceId?.trim();
    if (explicitDeviceId) {
      const item = await ctx.runManager.startQueueRun({
        deviceId: explicitDeviceId,
        steps,
        label: win.label || win.id,
        dryRun: body.dryRun,
        allowedTaskKinds: win.taskKinds.length > 0 ? win.taskKinds : undefined,
        taskTimeoutSeconds: win.taskTimeoutSeconds,
        retryLimit: win.retryLimit,
        retryDelaySeconds: win.retryDelaySeconds,
      });
      sendJson(res, 202, { item, items: [item], errors: [] });
      return true;
    }

    const enabledIds = ctx.deviceRepo
      .list()
      .filter((d) => d.enabled)
      .map((d) => d.deviceId);
    const targetDeviceIds = win.devices.length > 0 ? win.devices : enabledIds;
    if (targetDeviceIds.length === 0) {
      throw new ValidationError(
        "Schedule window specifies no devices and no enabled devices are available",
      );
    }

    const items = [];
    const errors: Array<{ deviceId: string; error: string }> = [];
    for (const devId of targetDeviceIds) {
      try {
        const started = await ctx.runManager.startQueueRun({
          deviceId: devId,
          steps,
          label: win.label || win.id,
          dryRun: body.dryRun,
          allowedTaskKinds: win.taskKinds.length > 0 ? win.taskKinds : undefined,
          taskTimeoutSeconds: win.taskTimeoutSeconds,
          retryLimit: win.retryLimit,
          retryDelaySeconds: win.retryDelaySeconds,
        });
        items.push(started);
      } catch (err) {
        errors.push({
          deviceId: devId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (items.length === 0) {
      throw new ValidationError(
        errors[0]?.error ?? "Failed to start schedule window on all target devices",
      );
    }
    sendJson(res, 202, { item: items[0], items, errors });
    return true;
  }

  if (method === "GET" && pathname === "/api/patrols") {
    const deviceId = url.searchParams.get("deviceId")?.trim();
    const items = deviceId ? ctx.patrolRepo.listByDevice(deviceId) : ctx.patrolRepo.listAll();
    sendJson(res, 200, { items });
    return true;
  }

  if (method === "POST" && pathname === "/api/patrols/reset") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const deviceId = assertOptionalStringField(body.deviceId, "deviceId", 128);
    const activityId = assertOptionalStringField(body.activityId, "activityId", 256);
    if (activityId && !deviceId) {
      throw new ValidationError("Field deviceId is required when activityId is specified");
    }
    const resetCount =
      deviceId && activityId
        ? ctx.patrolRepo.resetEntry(deviceId, activityId)
          ? 1
          : 0
        : deviceId
          ? ctx.patrolRepo.resetDevice(deviceId)
          : ctx.patrolRepo.resetAll();
    sendJson(res, 200, {
      ok: true,
      deviceId: deviceId ?? null,
      activityId: activityId ?? null,
      resetCount,
    });
    return true;
  }

  return false;
}
