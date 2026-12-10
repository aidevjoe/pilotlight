import { crc32 } from "node:zlib";
import type {
  FinalRunStatus,
  ScheduleHistoryRecord,
  ScheduleTrigger,
  ScheduleWindow,
  ScheduleWindowState,
  TimeWindowRange,
  TriggerStatus,
} from "@pilot/contracts";
import type { ScheduleRepository } from "@pilot/storage";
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

  /** 只读计算下一次触发时间戳（不写入状态表，供预览接口使用）。 */
  previewNextFireMs(window: ScheduleWindow, nowMs = this.nowFn()): number {
    const today = new Date(nowMs);
    const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
    const catchupLimitMs = Math.max(0, window.catchupWindowSeconds) * 1000;
    const isWindowMode = window.jitter.enabled && window.jitter.mode === "window";
    const slots: Array<string | TimeWindowRange> = isWindowMode
      ? resolveScheduleWindows(window)
      : resolveScheduleTimes(window);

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
    return this.computeFireTimeMs(window, tomorrow, slots[0]);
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
    const baseDate = new Date(afterMs);
    const isWindowMode = window.jitter.enabled && window.jitter.mode === "window";
    const slots: Array<string | TimeWindowRange> = isWindowMode
      ? resolveScheduleWindows(window)
      : resolveScheduleTimes(window);

    let planned: number | undefined;
    if (slots.length > 1) {
      for (const slot of slots) {
        if (this.getSlotMinFireMs(window, baseDate, slot) > afterMs) {
          planned = this.computeFireTimeMs(window, baseDate, slot);
          break;
        }
      }
    }

    if (planned === undefined) {
      let day = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + 1);
      planned = this.computeFireTimeMs(window, day, slots[0]);
      while (planned <= afterMs) {
        day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
        planned = this.computeFireTimeMs(window, day, slots[0]);
      }
    }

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

    for (const window of windows) {
      const bound = window.devices.length === 0 || window.devices.includes(this.deviceId);
      if (!bound) {
        continue;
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
          this.planNextDay(window, plannedAt);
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
          this.planNextDay(window, plannedAt);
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
            message: "Device busy; queued for next available slot",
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
