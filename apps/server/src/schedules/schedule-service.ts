import {
  DEFAULT_HEADLESS_POOL_ID,
  type JitterConfig,
  type ScheduleDefinition,
  type ScheduleType,
  type TargetKind,
  type TimeWindowRange,
  ValidationError,
} from "@pilot/contracts";
import { validateCron } from "@pilot/core";
import type { ControlPlaneContext } from "../context.js";
import {
  assertOptionalBooleanField,
  assertOptionalStringArray,
  assertOptionalStringField,
  assertStringField,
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

function parseNonNegInt(
  val: unknown,
  field: string,
  fallback: number,
  min = 0,
  max = 86_400,
): number {
  if (val === undefined || val === null) return fallback;
  if (typeof val !== "number" || !Number.isFinite(val) || !Number.isInteger(val)) {
    throw new ValidationError(`Field ${field} must be an integer`);
  }
  if (val < min || val > max) {
    throw new ValidationError(`Field ${field} must be between ${min} and ${max}`);
  }
  return val;
}

export interface NormalizeScheduleOptions {
  /**
   * 为 true 时（如 MCP `pilot_save_schedule` 增量更新），未显式传入的字段将保留 `prev` 的现有配置，
   * 避免简略更新时误清空抖动窗口、重跑策略、恢复配置或设备目标。
   */
  preserveExisting?: boolean;
}

/**
 * 统一校验并规范化定时计划定义（供 REST `POST /api/schedules`、MCP `pilot_save_schedule` 与配置备份导入共用）。
 */
export function normalizeAndValidateSchedule(
  raw: Record<string, unknown>,
  prev?: ScheduleDefinition,
  options: NormalizeScheduleOptions = {},
): ScheduleDefinition {
  const preserve = Boolean(options.preserveExisting && prev);
  const rawId = assertOptionalStringField(raw.id, "id", 128);
  const id = rawId || prev?.id || `sched-${Date.now().toString(36)}`;

  const rawScheduleType = assertOptionalStringField(raw.scheduleType, "scheduleType", 16);
  const scheduleType: ScheduleType = (rawScheduleType ??
    (preserve ? prev?.scheduleType : undefined) ??
    "window") as ScheduleType;
  if (scheduleType !== "window" && scheduleType !== "interval" && scheduleType !== "cron") {
    throw new ValidationError('Field scheduleType must be "window", "interval", or "cron"');
  }

  const rawTargetKind = assertOptionalStringField(raw.targetKind, "targetKind", 16);
  const targetKind: TargetKind = (rawTargetKind ??
    (preserve ? prev?.targetKind : undefined) ??
    "device") as TargetKind;
  if (targetKind !== "device" && targetKind !== "headless") {
    throw new ValidationError('Field targetKind must be "device" or "headless"');
  }

  const daysOfWeek =
    raw.daysOfWeek !== undefined
      ? parseOptionalIntArray(raw.daysOfWeek, "daysOfWeek", 0, 6, 7)
      : preserve
        ? prev?.daysOfWeek
        : undefined;
  const daysOfMonth =
    raw.daysOfMonth !== undefined
      ? parseOptionalIntArray(raw.daysOfMonth, "daysOfMonth", 1, 31, 31)
      : preserve
        ? prev?.daysOfMonth
        : undefined;

  const sameModeAsPrev = Boolean(preserve && prev && prev.scheduleType === scheduleType);
  const rawJitter =
    raw.jitter !== undefined
      ? (raw.jitter as ScheduleDefinition["jitter"])
      : preserve && prev
        ? { ...prev.jitter }
        : { ...DEFAULT_JITTER };

  let time =
    assertOptionalStringField(raw.time, "time", 16) ??
    (sameModeAsPrev && prev ? prev.time : "00:00");
  let times: string[] | undefined;
  let normalizedJitter: JitterConfig = rawJitter;
  let intervalMinutes: number | undefined;
  let intervalWindow: TimeWindowRange | undefined;
  let cronExpr: string | undefined;

  if (scheduleType === "interval") {
    const rawInterval =
      raw.intervalMinutes !== undefined
        ? raw.intervalMinutes
        : sameModeAsPrev
          ? prev?.intervalMinutes
          : undefined;
    if (
      typeof rawInterval !== "number" ||
      !Number.isInteger(rawInterval) ||
      rawInterval < 1 ||
      rawInterval > 10_080
    ) {
      throw new ValidationError("Field intervalMinutes must be an integer between 1 and 10080");
    }
    intervalMinutes = rawInterval;
    const rawIntervalWin =
      raw.intervalWindow !== undefined
        ? raw.intervalWindow
        : sameModeAsPrev
          ? prev?.intervalWindow
          : undefined;
    if (rawIntervalWin !== undefined && rawIntervalWin !== null) {
      const rec = rawIntervalWin as Record<string, unknown>;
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
    const rawCron =
      raw.cronExpr !== undefined ? raw.cronExpr : sameModeAsPrev ? prev?.cronExpr : undefined;
    cronExpr = assertStringField(rawCron, "cronExpr", 128).trim();
    const check = validateCron(cronExpr);
    if (!check.ok) {
      throw new ValidationError(check.error ?? "Invalid cron expression");
    }
    time = "00:00";
    times = undefined;
  } else {
    const explicitFixedTime =
      raw.jitter === undefined && (raw.time !== undefined || raw.times !== undefined);
    const isWindowMode =
      Boolean(rawJitter?.enabled && rawJitter?.mode === "window") &&
      !(preserve && explicitFixedTime);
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
      if (preserve && explicitFixedTime && normalizedJitter?.mode === "window") {
        normalizedJitter = { ...normalizedJitter, enabled: false, mode: "off" };
      }
      const rawTimes =
        raw.times !== undefined
          ? assertOptionalStringArray(raw.times, "times", 24)
          : raw.time === undefined && sameModeAsPrev
            ? prev?.times
            : undefined;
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
        const rawTimeVal =
          raw.time !== undefined ? raw.time : sameModeAsPrev ? prev?.time : undefined;
        time = assertStringField(rawTimeVal, "time", 16);
        if (!HHMM_RE.test(time)) {
          throw new ValidationError("Field time must be in HH:MM format (00:00 - 23:59)");
        }
        times = [time];
      }
    }
  }

  const steps =
    raw.steps !== undefined
      ? (assertOptionalStringArray(raw.steps, "steps", 200) ?? [])
      : preserve && prev
        ? [...prev.steps]
        : [];
  if (steps.length === 0) {
    throw new ValidationError("Schedule must include at least one step");
  }

  const targetIds =
    targetKind === "headless"
      ? []
      : raw.targetIds !== undefined
        ? (assertOptionalStringArray(raw.targetIds, "targetIds", 200) ?? [])
        : preserve && prev && prev.targetKind === "device"
          ? [...prev.targetIds]
          : [];

  const taskKinds =
    raw.taskKinds !== undefined
      ? (assertOptionalStringArray(raw.taskKinds, "taskKinds", 64) ?? [])
      : preserve && prev
        ? [...prev.taskKinds]
        : [];

  const parsedRecovery =
    targetKind === "headless"
      ? raw.recovery !== undefined
        ? parseOptionalRecovery(raw.recovery)
        : preserve && prev
          ? prev.recovery
          : undefined
      : undefined;
  const recovery =
    parsedRecovery && (parsedRecovery.enabled || parsedRecovery.recoveryStep)
      ? parsedRecovery
      : undefined;

  const rawOverlap = assertOptionalStringField(raw.overlap, "overlap", 16);
  const overlap =
    rawOverlap !== undefined
      ? rawOverlap === "skip" || rawOverlap === "queue"
        ? rawOverlap
        : (() => {
            throw new ValidationError('Field overlap must be "skip" or "queue"');
          })()
      : (prev?.overlap ?? "skip");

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
      typeof normalizedJitter?.offsetMin === "number" && Number.isFinite(normalizedJitter.offsetMin)
        ? normalizedJitter.offsetMin
        : DEFAULT_JITTER.offsetMin,
    offsetMax:
      typeof normalizedJitter?.offsetMax === "number" && Number.isFinite(normalizedJitter.offsetMax)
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

  let tags: string[] | undefined;
  if (raw.tags !== undefined) {
    if (Array.isArray(raw.tags)) {
      const deduped = Array.from(
        new Set(
          raw.tags
            .map((item) => (typeof item === "string" ? item.trim() : ""))
            .filter(Boolean)
            .map((item) => item.slice(0, 32)),
        ),
      ).slice(0, 20);
      if (deduped.length > 0) {
        tags = deduped;
      }
    }
  } else if (preserve && prev?.tags) {
    tags = [...prev.tags];
  }

  let accountRun: ScheduleDefinition["accountRun"];
  if (raw.accountRun !== undefined) {
    if (raw.accountRun && typeof raw.accountRun === "object" && !Array.isArray(raw.accountRun)) {
      const a = raw.accountRun as Record<string, unknown>;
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
  } else if (preserve && prev?.accountRun) {
    accountRun = {
      ...prev.accountRun,
      ...(prev.accountRun.accountTags ? { accountTags: [...prev.accountRun.accountTags] } : {}),
    };
  }

  const label =
    assertOptionalStringField(raw.label, "label", 128) || (preserve && prev?.label) || id;
  const enabled =
    assertOptionalBooleanField(raw.enabled, "enabled") ?? (preserve && prev ? prev.enabled : true);

  return {
    id,
    label,
    enabled,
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
  };
}

export function shouldResetNextFire(prev: ScheduleDefinition, saved: ScheduleDefinition): boolean {
  return (
    prev.scheduleType !== saved.scheduleType ||
    prev.targetKind !== saved.targetKind ||
    prev.time !== saved.time ||
    JSON.stringify(prev.times ?? [prev.time]) !== JSON.stringify(saved.times ?? [saved.time]) ||
    JSON.stringify(prev.daysOfWeek ?? null) !== JSON.stringify(saved.daysOfWeek ?? null) ||
    JSON.stringify(prev.daysOfMonth ?? null) !== JSON.stringify(saved.daysOfMonth ?? null) ||
    prev.intervalMinutes !== saved.intervalMinutes ||
    JSON.stringify(prev.intervalWindow ?? null) !== JSON.stringify(saved.intervalWindow ?? null) ||
    prev.cronExpr !== saved.cronExpr ||
    prev.enabled !== saved.enabled ||
    prev.catchup !== saved.catchup ||
    prev.catchupWindowSeconds !== saved.catchupWindowSeconds ||
    JSON.stringify(prev.jitter) !== JSON.stringify(saved.jitter) ||
    JSON.stringify(prev.targetIds) !== JSON.stringify(saved.targetIds)
  );
}

/**
 * 统一的定时计划保存入口：执行完整字段校验、多账号一致性检查、持久化与 `nextFireAt` 重算。
 */
export function saveSchedule(
  ctx: ControlPlaneContext,
  raw: Record<string, unknown>,
  options: NormalizeScheduleOptions = {},
): { saved: ScheduleDefinition; prev: ScheduleDefinition | undefined } {
  const rawId = assertOptionalStringField(raw.id, "id", 128);
  const prev = rawId ? ctx.scheduleRepo.getSchedule(rawId) : undefined;
  const normalized = normalizeAndValidateSchedule(raw, prev, options);
  ctx.runManager.assertStepsAccountEnvConsistent(
    normalized.steps.map((activityId) => ({ activityId })),
  );
  const saved = ctx.scheduleRepo.upsertSchedule(normalized);
  if (prev && shouldResetNextFire(prev, saved)) {
    ctx.scheduleRepo.resetNextFireForSchedule(
      saved.id,
      saved.targetKind === "headless" ? [DEFAULT_HEADLESS_POOL_ID] : saved.targetIds,
      saved.targetKind === "headless" ? undefined : [DEFAULT_HEADLESS_POOL_ID],
    );
  }
  return { saved, prev };
}
