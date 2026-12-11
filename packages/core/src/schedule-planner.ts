import { crc32 } from "node:zlib";
import {
  type FinalRunStatus,
  HEADLESS_TARGET_ID,
  type ScheduleHistoryRecord,
  type ScheduleTrigger,
  type ScheduleWindow,
  type ScheduleWindowState,
  type TimeWindowRange,
  type TriggerStatus,
} from "@pilot/contracts";
import type { ScheduleRepository } from "@pilot/storage";
import { nextCronFireMs } from "./cron.js";
import { type Rng, randInt } from "./random.js";
import { dayKey } from "./time-utils.js";

const MAX_HISTORY_PER_WINDOW = 100;
const HMS_RE = /^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/;
/** 未开启补跑时允许的常规轮询宽限期（覆盖后台 15s 轮询周期）。 */
const NON_CATCHUP_GRACE_MS = 60_000;

export function parseHmsSeconds(value: string, fallback = "08:00"): number {
  const match = HMS_RE.exec(value.trim()) ?? HMS_RE.exec(fallback);
  if (!match) {
    return 8 * 3600;
  }
  const h = Number(match[1] ?? 0);
  const m = Number(match[2] ?? 0);
  const s = Number(match[3] ?? 0);
  return Math.min(86399, h * 3600 + m * 60 + s);
}

export function computeDeviceIndex(deviceId: string, deviceIds: readonly string[]): number {
  const idx = deviceIds.indexOf(deviceId);
  if (idx >= 0) {
    return idx;
  }
  if (!deviceId) {
    return 0;
  }
  const buckets = Math.max(1, deviceIds.length || 8);
  return crc32(Buffer.from(deviceId, "utf8")) % buckets;
}

export function matchesCalendarDay(window: ScheduleWindow, dayDate: Date): boolean {
  if (Array.isArray(window.daysOfWeek) && window.daysOfWeek.length > 0) {
    if (!window.daysOfWeek.includes(dayDate.getDay())) {
      return false;
    }
  }
  if (Array.isArray(window.daysOfMonth) && window.daysOfMonth.length > 0) {
    if (!window.daysOfMonth.includes(dayDate.getDate())) {
      return false;
    }
  }
  return true;
}

export type ScheduleTriggerHandler = (
  trigger: ScheduleTrigger,
) => Promise<TriggerStatus> | TriggerStatus;

export interface QueueSchedulerOptions {
  deviceId: string;
  deviceIds?: readonly string[];
  scheduleRepo: ScheduleRepository;
  onTrigger: ScheduleTriggerHandler;
  nowFn?: () => number;
  rng?: Rng;
  pollIntervalMs?: number;
}

export function resolveScheduleTimes(window: ScheduleWindow): string[] {
  const raw = Array.isArray(window.times) && window.times.length > 0 ? window.times : [window.time];
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const item of raw) {
    const clean = item.trim();
    if (!clean || !HMS_RE.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    valid.push(clean);
  }
  if (valid.length === 0) {
    return [window.time || "09:00"];
  }
  valid.sort((a, b) => parseHmsSeconds(a) - parseHmsSeconds(b));
  return valid;
}

export function resolveScheduleWindows(window: ScheduleWindow): TimeWindowRange[] {
  const raw =
    Array.isArray(window.jitter.windows) && window.jitter.windows.length > 0
      ? window.jitter.windows
      : [{ start: window.jitter.windowStart, end: window.jitter.windowEnd }];
  const seen = new Set<string>();
  const valid: TimeWindowRange[] = [];
  for (const item of raw) {
    const start = item?.start?.trim() ?? "";
    const end = item?.end?.trim() ?? "";
    if (!HMS_RE.test(start) || !HMS_RE.test(end)) continue;
    const key = `${start}-${end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    valid.push({ start, end });
  }
  if (valid.length === 0) {
    const fallbackStart = window.jitter.windowStart || window.time || "09:00";
    const fallbackEnd = window.jitter.windowEnd || fallbackStart;
    return [{ start: fallbackStart, end: fallbackEnd }];
  }
  valid.sort((a, b) => parseHmsSeconds(a.start) - parseHmsSeconds(b.start));
  return valid;
}

export class QueueScheduler {
  readonly deviceId: string;
  deviceIndex: number;
  private readonly scheduleRepo: ScheduleRepository;
  private readonly onTrigger: ScheduleTriggerHandler;
  private readonly nowFn: () => number;
  private readonly rng: Rng;
  private readonly pollIntervalMs: number;
  private readonly pending = new Map<string, number>();
  private timer?: NodeJS.Timeout;

  constructor(options: QueueSchedulerOptions) {
    this.deviceId = options.deviceId;
    this.deviceIndex = computeDeviceIndex(options.deviceId, options.deviceIds ?? []);
    this.scheduleRepo = options.scheduleRepo;
    this.onTrigger = options.onTrigger;
    this.nowFn = options.nowFn ?? Date.now;
    this.rng = options.rng ?? Math.random;
    this.pollIntervalMs = Math.max(200, options.pollIntervalMs ?? 1_000);
  }

  /** 当设备列表增删变化时同步更新错峰序号。 */
  updateDeviceIds(deviceIds: readonly string[]): void {
    this.deviceIndex = computeDeviceIndex(this.deviceId, deviceIds);
  }

  private applyOffsetAndStaggerMs(window: ScheduleWindow, baseMs: number): number {
    const jitter = window.jitter;
    let deltaSec = 0;
    if (jitter.enabled && jitter.mode === "offset") {
      const minOff = Math.min(jitter.offsetMin, jitter.offsetMax);
      const maxOff = Math.max(jitter.offsetMin, jitter.offsetMax);
      deltaSec += randInt(this.rng, minOff, maxOff);
    }
    if (jitter.enabled && jitter.deviceStagger && jitter.staggerSeconds > 0) {
      deltaSec += this.deviceIndex * jitter.staggerSeconds;
    }
    let resultMs = baseMs + deltaSec * 1000;
    if (jitter.enabled && jitter.mode === "offset" && jitter.granularity === "minute") {
      resultMs = Math.floor(resultMs / 60_000) * 60_000;
    }
    return resultMs;
  }

  computeFireTimeMs(
    window: ScheduleWindow,
    dayDate: Date,
    slot?: string | TimeWindowRange,
  ): number {
    const jitter = window.jitter;
    const baseTimeStr = typeof slot === "string" ? slot : window.time;
    let seconds: number;

    if (!jitter.enabled || jitter.mode === "off") {
      seconds = parseHmsSeconds(baseTimeStr);
    } else if (jitter.mode === "offset") {
      const minOff = Math.min(jitter.offsetMin, jitter.offsetMax);
      const maxOff = Math.max(jitter.offsetMin, jitter.offsetMax);
      seconds = parseHmsSeconds(baseTimeStr) + randInt(this.rng, minOff, maxOff);
    } else {
      const range =
        typeof slot === "object" && slot !== null
          ? slot
          : { start: jitter.windowStart, end: jitter.windowEnd };
      const start = parseHmsSeconds(range.start, baseTimeStr);
      let end = parseHmsSeconds(range.end, baseTimeStr);
      if (end < start) {
        end += 86400;
      }
      seconds = randInt(this.rng, start, end);
    }

    if (jitter.enabled && jitter.granularity === "minute") {
      seconds = Math.floor(seconds / 60) * 60;
    }
    if (jitter.enabled && jitter.deviceStagger && jitter.staggerSeconds > 0) {
      seconds += this.deviceIndex * jitter.staggerSeconds;
    }

    const base = new Date(dayDate.getFullYear(), dayDate.getMonth(), dayDate.getDate(), 0, 0, 0, 0);
    return base.getTime() + seconds * 1000;
  }

  private getSlotMinFireMs(
    window: ScheduleWindow,
    dayDate: Date,
    slot: string | TimeWindowRange,
  ): number {
    const jitter = window.jitter;
    let seconds =
      typeof slot === "string" ? parseHmsSeconds(slot) : parseHmsSeconds(slot.start, window.time);
    if (typeof slot === "string" && jitter.enabled && jitter.mode === "offset") {
      seconds += Math.min(jitter.offsetMin, jitter.offsetMax);
    }
    if (jitter.enabled && jitter.granularity === "minute") {
      seconds = Math.floor(seconds / 60) * 60;
    }
    if (jitter.enabled && jitter.deviceStagger && jitter.staggerSeconds > 0) {
      seconds += this.deviceIndex * jitter.staggerSeconds;
    }
    const base = new Date(dayDate.getFullYear(), dayDate.getMonth(), dayDate.getDate(), 0, 0, 0, 0);
    return base.getTime() + seconds * 1000;
  }

  private computeNextIntervalFireMs(window: ScheduleWindow, afterMs: number): number {
    const intervalMin = Math.max(1, Math.min(10_080, Math.floor(window.intervalMinutes ?? 60)));
    const intervalMs = intervalMin * 60_000;
    const hasWin = Boolean(window.intervalWindow?.start && window.intervalWindow?.end);
    const startSec = hasWin ? parseHmsSeconds(window.intervalWindow?.start ?? "00:00", "00:00") : 0;
    const endSec = hasWin
      ? parseHmsSeconds(window.intervalWindow?.end ?? "23:59", "23:59")
      : 86_399;

    const baseDate = new Date(afterMs);
    const startOffset = hasWin && endSec < startSec ? -1 : 0;
    for (let dayOffset = startOffset; dayOffset < 370; dayOffset++) {
      const day = new Date(
        baseDate.getFullYear(),
        baseDate.getMonth(),
        baseDate.getDate() + dayOffset,
        0,
        0,
        0,
        0,
      );
      if (!matchesCalendarDay(window, day)) {
        continue;
      }
      const dayMidnight = day.getTime();
      const winStartMs = dayMidnight + startSec * 1000;
      const winEndMs =
        endSec >= startSec ? dayMidnight + endSec * 1000 : dayMidnight + (endSec + 86_400) * 1000;

      if (afterMs >= winEndMs) {
        continue;
      }
      let candidateMs: number;
      if (afterMs < winStartMs) {
        candidateMs = winStartMs;
      } else {
        const steps = Math.floor((afterMs - winStartMs) / intervalMs) + 1;
        candidateMs = winStartMs + steps * intervalMs;
      }
      if (candidateMs <= winEndMs) {
        const withJitter = this.applyOffsetAndStaggerMs(window, candidateMs);
        return withJitter > afterMs ? withJitter : candidateMs;
      }
    }
    return afterMs + intervalMs;
  }

  private computeNextCronFireMs(window: ScheduleWindow, afterMs: number): number {
    const expr = (window.cronExpr ?? "").trim();
    if (!expr) {
      return afterMs + 60_000;
    }
    const baseMs = nextCronFireMs(expr, afterMs);
    const withJitter = this.applyOffsetAndStaggerMs(window, baseMs);
    return withJitter > afterMs ? withJitter : baseMs;
  }

  /** 只读计算下一次触发时间戳（不写入状态表，供预览接口使用）。 */
  previewNextFireMs(window: ScheduleWindow, nowMs = this.nowFn()): number {
    const scheduleType = window.scheduleType ?? "window";
    if (scheduleType === "interval") {
      return this.computeNextIntervalFireMs(window, nowMs);
    }
    if (scheduleType === "cron") {
      return this.computeNextCronFireMs(window, nowMs);
    }

    const today = new Date(nowMs);
    const catchupLimitMs = Math.max(0, window.catchupWindowSeconds) * 1000;
    const isWindowMode = window.jitter.enabled && window.jitter.mode === "window";
    const slots: Array<string | TimeWindowRange> = isWindowMode
      ? resolveScheduleWindows(window)
      : resolveScheduleTimes(window);

    if (matchesCalendarDay(window, today)) {
      for (const slot of slots) {
        const candidate = this.computeFireTimeMs(window, today, slot);
        if (candidate > nowMs) {
          return candidate;
        }
        const withinCatchup =
          window.catchup && (catchupLimitMs <= 0 || nowMs - candidate <= catchupLimitMs);
        if (withinCatchup) {
          return candidate;
        }
      }
    }

    for (let dayOffset = 1; dayOffset <= 370; dayOffset++) {
      const nextDay = new Date(today.getFullYear(), today.getMonth(), today.getDate() + dayOffset);
      if (!matchesCalendarDay(window, nextDay)) {
        continue;
      }
      return this.computeFireTimeMs(window, nextDay, slots[0]);
    }

    const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
    return this.computeFireTimeMs(window, tomorrow, slots[0]);
  }

  /** 只读预测未来 count 次触发时间戳（不写入状态表）。 */
  previewUpcomingFires(window: ScheduleWindow, count = 5, nowMs = this.nowFn()): number[] {
    const safeCount = Math.max(1, Math.min(20, Math.floor(count)));
    const out: number[] = [];
    let cursor = nowMs;
    for (let i = 0; i < safeCount; i++) {
      const next =
        i === 0 ? this.previewNextFireMs(window, cursor) : this.computeNextAfterMs(window, cursor);
      out.push(next);
      cursor = next;
    }
    return out;
  }

  private computeNextAfterMs(window: ScheduleWindow, afterMs: number): number {
    const scheduleType = window.scheduleType ?? "window";
    if (scheduleType === "interval") {
      return this.computeNextIntervalFireMs(window, afterMs);
    }
    if (scheduleType === "cron") {
      return this.computeNextCronFireMs(window, afterMs);
    }

    const baseDate = new Date(afterMs);
    const isWindowMode = window.jitter.enabled && window.jitter.mode === "window";
    const slots: Array<string | TimeWindowRange> = isWindowMode
      ? resolveScheduleWindows(window)
      : resolveScheduleTimes(window);

    if (slots.length > 1 && matchesCalendarDay(window, baseDate)) {
      for (const slot of slots) {
        if (this.getSlotMinFireMs(window, baseDate, slot) > afterMs) {
          return this.computeFireTimeMs(window, baseDate, slot);
        }
      }
    }

    for (let dayOffset = 1; dayOffset <= 370; dayOffset++) {
      const day = new Date(
        baseDate.getFullYear(),
        baseDate.getMonth(),
        baseDate.getDate() + dayOffset,
      );
      if (!matchesCalendarDay(window, day)) {
        continue;
      }
      const planned = this.computeFireTimeMs(window, day, slots[0]);
      if (planned > afterMs) {
        return planned;
      }
    }

    let day = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + 1);
    let planned = this.computeFireTimeMs(window, day, slots[0]);
    while (planned <= afterMs) {
      day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
      planned = this.computeFireTimeMs(window, day, slots[0]);
    }
    return planned;
  }

  private getOrInitState(windowId: string): ScheduleWindowState {
    return (
      this.scheduleRepo.getState(windowId, this.deviceId) ?? {
        windowId,
        deviceId: this.deviceId,
        history: [],
      }
    );
  }

  planNext(window: ScheduleWindow, nowMs = this.nowFn()): number {
    const planned = this.previewNextFireMs(window, nowMs);
    const state = this.getOrInitState(window.id);
    state.nextFireAt = planned;
    state.lastDayKey = dayKey(planned);
    this.scheduleRepo.saveState(state);
    return planned;
  }

  planNextDay(window: ScheduleWindow, afterMs: number): number {
    const planned = this.computeNextAfterMs(window, afterMs);
    const state = this.getOrInitState(window.id);
    state.nextFireAt = planned;
    state.lastDayKey = dayKey(planned);
    this.scheduleRepo.saveState(state);
    return planned;
  }

  private appendHistory(windowId: string, record: ScheduleHistoryRecord): void {
    const state = this.getOrInitState(windowId);
    state.history = [...state.history, record].slice(-MAX_HISTORY_PER_WINDOW);
    if (record.firedAt) {
      state.lastFiredAt = record.firedAt;
    }
    this.scheduleRepo.saveState(state);
  }

  async poll(nowMs = this.nowFn()): Promise<ScheduleTrigger[]> {
    const windows = this.scheduleRepo.listWindows({ enabledOnly: true });
    const triggered: ScheduleTrigger[] = [];
    const isHeadlessPlanner = this.deviceId === HEADLESS_TARGET_ID;

    for (const window of windows) {
      const targetType = window.targetType ?? "device";
      if (isHeadlessPlanner) {
        if (targetType !== "headless") {
          continue;
        }
      } else {
        if (targetType !== "device") {
          continue;
        }
        const bound = window.devices.length === 0 || window.devices.includes(this.deviceId);
        if (!bound) {
          continue;
        }
      }

      const state = this.getOrInitState(window.id);
      if (state.nextFireAt === undefined) {
        this.planNext(window, nowMs);
        continue;
      }

      const pendingCount = this.pending.get(window.id) ?? 0;
      const dueByTime = nowMs >= state.nextFireAt;
      if (!dueByTime && pendingCount <= 0) {
        continue;
      }

      const plannedAt = state.nextFireAt;
      const lagMs = nowMs - plannedAt;
      const isPendingRetry = !dueByTime && pendingCount > 0;
      const catchupLimitMs = Math.max(0, window.catchupWindowSeconds) * 1000;

      if (!isPendingRetry) {
        if (!window.catchup && lagMs > NON_CATCHUP_GRACE_MS) {
          this.appendHistory(window.id, {
            dayKey: dayKey(plannedAt),
            plannedAt,
            triggerStatus: "skipped",
            finalStatus: "skipped",
            message: "Missed schedule window and catch-up is disabled",
          });
          this.planNextDay(window, Math.max(plannedAt, nowMs));
          continue;
        }
        if (window.catchup && catchupLimitMs > 0 && lagMs > catchupLimitMs) {
          this.appendHistory(window.id, {
            dayKey: dayKey(plannedAt),
            plannedAt,
            triggerStatus: "skipped",
            finalStatus: "skipped",
            message: "Exceeded catch-up window",
          });
          this.planNextDay(window, Math.max(plannedAt, nowMs));
          continue;
        }
      }

      const trigger: ScheduleTrigger = {
        window,
        deviceId: this.deviceId,
        plannedAt,
        catchup: !isPendingRetry && lagMs > 5_000,
      };
      let status: TriggerStatus;
      try {
        status = await this.onTrigger(trigger);
      } catch (error) {
        console.error(
          `[queue-scheduler:${this.deviceId}] Failed to trigger window ${window.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
        status = "error";
      }

      if (status === "busy" && window.overlap === "queue") {
        this.pending.set(window.id, Math.max(1, pendingCount));
        if (dueByTime) {
          this.appendHistory(window.id, {
            dayKey: dayKey(plannedAt),
            plannedAt,
            firedAt: nowMs,
            triggerStatus: "busy",
            finalStatus: "queued",
            message: "Target busy; queued for next available slot",
          });
          this.planNextDay(window, plannedAt);
        }
        continue;
      }

      if (isPendingRetry && status === "fired") {
        this.pending.delete(window.id);
      }

      this.appendHistory(window.id, {
        dayKey: dayKey(plannedAt),
        plannedAt,
        firedAt: nowMs,
        triggerStatus: status,
        finalStatus: status === "fired" ? undefined : status === "skipped" ? "skipped" : "error",
      });

      if (dueByTime) {
        this.planNextDay(window, plannedAt);
      }
      if (status === "fired") {
        triggered.push(trigger);
      }
    }

    return triggered;
  }

  async triggerNow(windowId: string, nowMs = this.nowFn()): Promise<TriggerStatus> {
    const window = this.scheduleRepo.listWindows().find((item) => item.id === windowId);
    if (!window) {
      throw new Error(`Schedule window not found: ${windowId}`);
    }
    const status = await this.onTrigger({
      window,
      deviceId: this.deviceId,
      plannedAt: nowMs,
      catchup: false,
    });
    this.appendHistory(window.id, {
      dayKey: dayKey(nowMs),
      plannedAt: nowMs,
      firedAt: nowMs,
      triggerStatus: status,
      finalStatus: status === "fired" ? undefined : "error",
      message: "Triggered manually",
    });
    return status;
  }

  recordFinish(
    windowId: string,
    finalStatus: FinalRunStatus,
    options?: { runId?: string; message?: string; finishedAt?: number },
  ): boolean {
    const state = this.scheduleRepo.getState(windowId, this.deviceId);
    if (!state || state.history.length === 0) {
      return false;
    }
    const last = state.history[state.history.length - 1];
    if (!last) {
      return false;
    }
    last.finalStatus = finalStatus;
    last.finishedAt = options?.finishedAt ?? this.nowFn();
    last.runId = options?.runId;
    if (options?.message !== undefined) {
      last.message = options.message;
    }
    this.scheduleRepo.saveState(state);
    return true;
  }

  start(): void {
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => {
      void this.poll().catch((error) => {
        console.error(
          `[queue-scheduler:${this.deviceId}] Poll failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }, this.pollIntervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
