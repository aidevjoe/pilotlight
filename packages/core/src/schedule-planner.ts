import { crc32 } from "node:zlib";
import type {
  ExecutionTargetRef,
  FinalRunStatus,
  ScheduleDefinition,
  ScheduleHistoryRecord,
  ScheduleState,
  ScheduleTrigger,
  TimeWindowRange,
  TriggerStatus,
} from "@pilot/contracts";
import type { ScheduleRepository } from "@pilot/storage";
import { nextCronFireMs } from "./cron.js";
import { type Rng, randInt } from "./random.js";
import { dayKey } from "./time-utils.js";

const MAX_HISTORY_PER_SCHEDULE = 100;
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

export function computeTargetIndex(targetId: string, targetIds: readonly string[]): number {
  const idx = targetIds.indexOf(targetId);
  if (idx >= 0) {
    return idx;
  }
  if (!targetId) {
    return 0;
  }
  const buckets = Math.max(1, targetIds.length || 8);
  return crc32(Buffer.from(targetId, "utf8")) % buckets;
}

export function matchesCalendarDay(schedule: ScheduleDefinition, dayDate: Date): boolean {
  if (Array.isArray(schedule.daysOfWeek) && schedule.daysOfWeek.length > 0) {
    if (!schedule.daysOfWeek.includes(dayDate.getDay())) {
      return false;
    }
  }
  if (Array.isArray(schedule.daysOfMonth) && schedule.daysOfMonth.length > 0) {
    if (!schedule.daysOfMonth.includes(dayDate.getDate())) {
      return false;
    }
  }
  return true;
}

export type ScheduleTriggerHandler = (
  trigger: ScheduleTrigger,
) => Promise<TriggerStatus> | TriggerStatus;

export interface QueueSchedulerOptions {
  target: ExecutionTargetRef;
  targetIds?: readonly string[];
  scheduleRepo: ScheduleRepository;
  onTrigger: ScheduleTriggerHandler;
  nowFn?: () => number;
  rng?: Rng;
  pollIntervalMs?: number;
}

export function resolveScheduleTimes(schedule: ScheduleDefinition): string[] {
  const raw =
    Array.isArray(schedule.times) && schedule.times.length > 0 ? schedule.times : [schedule.time];
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const item of raw) {
    const clean = item.trim();
    if (!clean || !HMS_RE.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    valid.push(clean);
  }
  if (valid.length === 0) {
    return [schedule.time || "09:00"];
  }
  valid.sort((a, b) => parseHmsSeconds(a) - parseHmsSeconds(b));
  return valid;
}

export function resolveScheduleWindows(schedule: ScheduleDefinition): TimeWindowRange[] {
  const raw =
    Array.isArray(schedule.jitter.windows) && schedule.jitter.windows.length > 0
      ? schedule.jitter.windows
      : [{ start: schedule.jitter.windowStart, end: schedule.jitter.windowEnd }];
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
    const fallbackStart = schedule.jitter.windowStart || schedule.time || "09:00";
    const fallbackEnd = schedule.jitter.windowEnd || fallbackStart;
    return [{ start: fallbackStart, end: fallbackEnd }];
  }
  valid.sort((a, b) => parseHmsSeconds(a.start) - parseHmsSeconds(b.start));
  return valid;
}

export class QueueScheduler {
  readonly target: ExecutionTargetRef;
  targetIndex: number;
  private readonly scheduleRepo: ScheduleRepository;
  private readonly onTrigger: ScheduleTriggerHandler;
  private readonly nowFn: () => number;
  private readonly rng: Rng;
  private readonly pollIntervalMs: number;
  private readonly pending = new Map<string, number>();
  private polling = false;
  private timer?: NodeJS.Timeout;

  constructor(options: QueueSchedulerOptions) {
    this.target = options.target;
    this.targetIndex = computeTargetIndex(options.target.id, options.targetIds ?? []);
    this.scheduleRepo = options.scheduleRepo;
    this.onTrigger = options.onTrigger;
    this.nowFn = options.nowFn ?? Date.now;
    this.rng = options.rng ?? Math.random;
    this.pollIntervalMs = Math.max(200, options.pollIntervalMs ?? 1_000);
  }

  /** 当同类型执行目标列表增删变化时同步更新错峰序号。 */
  updateTargetIds(targetIds: readonly string[]): void {
    this.targetIndex = computeTargetIndex(this.target.id, targetIds);
  }

  private applyOffsetAndStaggerMs(schedule: ScheduleDefinition, baseMs: number): number {
    const jitter = schedule.jitter;
    let deltaSec = 0;
    if (jitter.enabled && jitter.mode === "offset") {
      const minOff = Math.min(jitter.offsetMin, jitter.offsetMax);
      const maxOff = Math.max(jitter.offsetMin, jitter.offsetMax);
      deltaSec += randInt(this.rng, minOff, maxOff);
    }
    if (jitter.enabled && jitter.deviceStagger && jitter.staggerSeconds > 0) {
      deltaSec += this.targetIndex * jitter.staggerSeconds;
    }
    let resultMs = baseMs + deltaSec * 1000;
    if (jitter.enabled && jitter.mode === "offset" && jitter.granularity === "minute") {
      resultMs = Math.floor(resultMs / 60_000) * 60_000;
    }
    return resultMs;
  }

  computeFireTimeMs(
    schedule: ScheduleDefinition,
    dayDate: Date,
    slot?: string | TimeWindowRange,
  ): number {
    const jitter = schedule.jitter;
    const baseTimeStr = typeof slot === "string" ? slot : schedule.time;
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
      seconds += this.targetIndex * jitter.staggerSeconds;
    }

    const base = new Date(dayDate.getFullYear(), dayDate.getMonth(), dayDate.getDate(), 0, 0, 0, 0);
    return base.getTime() + seconds * 1000;
  }

  private getSlotMinFireMs(
    schedule: ScheduleDefinition,
    dayDate: Date,
    slot: string | TimeWindowRange,
  ): number {
    const jitter = schedule.jitter;
    let seconds =
      typeof slot === "string" ? parseHmsSeconds(slot) : parseHmsSeconds(slot.start, schedule.time);
    if (typeof slot === "string" && jitter.enabled && jitter.mode === "offset") {
      seconds += Math.min(jitter.offsetMin, jitter.offsetMax);
    }
    if (jitter.enabled && jitter.granularity === "minute") {
      seconds = Math.floor(seconds / 60) * 60;
    }
    if (jitter.enabled && jitter.deviceStagger && jitter.staggerSeconds > 0) {
      seconds += this.targetIndex * jitter.staggerSeconds;
    }
    const base = new Date(dayDate.getFullYear(), dayDate.getMonth(), dayDate.getDate(), 0, 0, 0, 0);
    return base.getTime() + seconds * 1000;
  }

  private computeNextIntervalFireMs(schedule: ScheduleDefinition, afterMs: number): number {
    const intervalMin = Math.max(1, Math.min(10_080, Math.floor(schedule.intervalMinutes ?? 60)));
    const intervalMs = intervalMin * 60_000;
    const hasWin = Boolean(schedule.intervalWindow?.start && schedule.intervalWindow?.end);
    const startSec = hasWin
      ? parseHmsSeconds(schedule.intervalWindow?.start ?? "00:00", "00:00")
      : 0;
    const endSec = hasWin
      ? parseHmsSeconds(schedule.intervalWindow?.end ?? "23:59", "23:59")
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
      if (!matchesCalendarDay(schedule, day)) {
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
        const withJitter = this.applyOffsetAndStaggerMs(schedule, candidateMs);
        return withJitter > afterMs ? withJitter : candidateMs;
      }
    }
    return afterMs + intervalMs;
  }

  private computeNextCronFireMs(schedule: ScheduleDefinition, afterMs: number): number {
    const expr = (schedule.cronExpr ?? "").trim();
    if (!expr) {
      return afterMs + 60_000;
    }
    const baseMs = nextCronFireMs(expr, afterMs);
    const withJitter = this.applyOffsetAndStaggerMs(schedule, baseMs);
    return withJitter > afterMs ? withJitter : baseMs;
  }

  /** 只读计算下一次触发时间戳（不写入状态表，供预览接口使用）。 */
  previewNextFireMs(schedule: ScheduleDefinition, nowMs = this.nowFn()): number {
    const scheduleType = schedule.scheduleType ?? "window";
    if (scheduleType === "interval") {
      return this.computeNextIntervalFireMs(schedule, nowMs);
    }
    if (scheduleType === "cron") {
      return this.computeNextCronFireMs(schedule, nowMs);
    }

    const today = new Date(nowMs);
    const catchupLimitMs = Math.max(0, schedule.catchupWindowSeconds) * 1000;
    const isWindowMode = schedule.jitter.enabled && schedule.jitter.mode === "window";
    const slots: Array<string | TimeWindowRange> = isWindowMode
      ? resolveScheduleWindows(schedule)
      : resolveScheduleTimes(schedule);

    if (matchesCalendarDay(schedule, today)) {
      for (const slot of slots) {
        const candidate = this.computeFireTimeMs(schedule, today, slot);
        if (candidate > nowMs) {
          return candidate;
        }
        const withinCatchup =
          schedule.catchup && (catchupLimitMs <= 0 || nowMs - candidate <= catchupLimitMs);
        if (withinCatchup) {
          return candidate;
        }
      }
    }

    for (let dayOffset = 1; dayOffset <= 370; dayOffset++) {
      const nextDay = new Date(today.getFullYear(), today.getMonth(), today.getDate() + dayOffset);
      if (!matchesCalendarDay(schedule, nextDay)) {
        continue;
      }
      return this.computeFireTimeMs(schedule, nextDay, slots[0]);
    }

    const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
    return this.computeFireTimeMs(schedule, tomorrow, slots[0]);
  }

  /** 只读预测未来 count 次触发时间戳（不写入状态表）。 */
  previewUpcomingFires(schedule: ScheduleDefinition, count = 5, nowMs = this.nowFn()): number[] {
    const safeCount = Math.max(1, Math.min(20, Math.floor(count)));
    const out: number[] = [];
    let cursor = nowMs;
    for (let i = 0; i < safeCount; i++) {
      const next =
        i === 0
          ? this.previewNextFireMs(schedule, cursor)
          : this.computeNextAfterMs(schedule, cursor);
      out.push(next);
      cursor = next;
    }
    return out;
  }

  private computeNextAfterMs(schedule: ScheduleDefinition, afterMs: number): number {
    const scheduleType = schedule.scheduleType ?? "window";
    if (scheduleType === "interval") {
      return this.computeNextIntervalFireMs(schedule, afterMs);
    }
    if (scheduleType === "cron") {
      return this.computeNextCronFireMs(schedule, afterMs);
    }

    const baseDate = new Date(afterMs);
    const isWindowMode = schedule.jitter.enabled && schedule.jitter.mode === "window";
    const slots: Array<string | TimeWindowRange> = isWindowMode
      ? resolveScheduleWindows(schedule)
      : resolveScheduleTimes(schedule);

    if (slots.length > 1 && matchesCalendarDay(schedule, baseDate)) {
      for (const slot of slots) {
        if (this.getSlotMinFireMs(schedule, baseDate, slot) > afterMs) {
          return this.computeFireTimeMs(schedule, baseDate, slot);
        }
      }
    }

    for (let dayOffset = 1; dayOffset <= 370; dayOffset++) {
      const day = new Date(
        baseDate.getFullYear(),
        baseDate.getMonth(),
        baseDate.getDate() + dayOffset,
      );
      if (!matchesCalendarDay(schedule, day)) {
        continue;
      }
      const planned = this.computeFireTimeMs(schedule, day, slots[0]);
      if (planned > afterMs) {
        return planned;
      }
    }

    let day = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + 1);
    let planned = this.computeFireTimeMs(schedule, day, slots[0]);
    while (planned <= afterMs) {
      day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
      planned = this.computeFireTimeMs(schedule, day, slots[0]);
    }
    return planned;
  }

  private getOrInitState(scheduleId: string): ScheduleState {
    return (
      this.scheduleRepo.getState(scheduleId, this.target.id) ?? {
        scheduleId,
        targetKind: this.target.kind,
        targetId: this.target.id,
        history: [],
      }
    );
  }

  planNext(schedule: ScheduleDefinition, nowMs = this.nowFn()): number {
    const planned = this.previewNextFireMs(schedule, nowMs);
    const state = this.getOrInitState(schedule.id);
    state.nextFireAt = planned;
    state.lastDayKey = dayKey(planned);
    this.scheduleRepo.saveState(state);
    return planned;
  }

  planNextDay(schedule: ScheduleDefinition, afterMs: number): number {
    const planned = this.computeNextAfterMs(schedule, afterMs);
    const state = this.getOrInitState(schedule.id);
    state.nextFireAt = planned;
    state.lastDayKey = dayKey(planned);
    this.scheduleRepo.saveState(state);
    return planned;
  }

  private appendHistory(scheduleId: string, record: ScheduleHistoryRecord): void {
    const state = this.getOrInitState(scheduleId);
    state.history = [...state.history, record].slice(-MAX_HISTORY_PER_SCHEDULE);
    if (record.firedAt) {
      state.lastFiredAt = record.firedAt;
    }
    this.scheduleRepo.saveState(state);
  }

  private matchesTarget(schedule: ScheduleDefinition): boolean {
    if (schedule.targetKind !== this.target.kind) {
      return false;
    }
    return schedule.targetIds.length === 0 || schedule.targetIds.includes(this.target.id);
  }

  async poll(nowMs = this.nowFn()): Promise<ScheduleTrigger[]> {
    if (this.polling) {
      return [];
    }
    this.polling = true;
    try {
      const schedules = this.scheduleRepo.listSchedules({ enabledOnly: true });
      const triggered: ScheduleTrigger[] = [];

      for (const schedule of schedules) {
        if (!this.matchesTarget(schedule)) {
          continue;
        }

        const state = this.getOrInitState(schedule.id);
        if (state.nextFireAt === undefined) {
          this.planNext(schedule, nowMs);
          continue;
        }

        const pendingCount = this.pending.get(schedule.id) ?? 0;
        const dueByTime = nowMs >= state.nextFireAt;
        if (!dueByTime && pendingCount <= 0) {
          continue;
        }

        const plannedAt = state.nextFireAt;
        const lagMs = nowMs - plannedAt;
        const isPendingRetry = !dueByTime && pendingCount > 0;
        const catchupLimitMs = Math.max(0, schedule.catchupWindowSeconds) * 1000;

        if (!isPendingRetry) {
          if (!schedule.catchup && lagMs > NON_CATCHUP_GRACE_MS) {
            this.appendHistory(schedule.id, {
              dayKey: dayKey(plannedAt),
              plannedAt,
              triggerStatus: "skipped",
              finalStatus: "skipped",
              message: "Missed schedule window and catch-up is disabled",
            });
            this.planNextDay(schedule, Math.max(plannedAt, nowMs));
            continue;
          }
          if (schedule.catchup && catchupLimitMs > 0 && lagMs > catchupLimitMs) {
            this.appendHistory(schedule.id, {
              dayKey: dayKey(plannedAt),
              plannedAt,
              triggerStatus: "skipped",
              finalStatus: "skipped",
              message: "Exceeded catch-up window",
            });
            this.planNextDay(schedule, Math.max(plannedAt, nowMs));
            continue;
          }
        }

        const trigger: ScheduleTrigger = {
          schedule,
          target: this.target,
          plannedAt,
          catchup: !isPendingRetry && lagMs > 5_000,
        };
        let status: TriggerStatus;
        try {
          status = await this.onTrigger(trigger);
        } catch (error) {
          console.error(
            `[queue-scheduler:${this.target.id}] Failed to trigger schedule ${schedule.id}: ${error instanceof Error ? error.message : String(error)}`,
          );
          status = "error";
        }

        if (status === "busy" && schedule.overlap === "queue") {
          this.pending.set(schedule.id, Math.max(1, pendingCount));
          if (dueByTime) {
            this.appendHistory(schedule.id, {
              dayKey: dayKey(plannedAt),
              plannedAt,
              firedAt: nowMs,
              triggerStatus: "busy",
              finalStatus: "queued",
              message: "Target busy; queued for next available slot",
            });
            this.planNextDay(schedule, Math.max(plannedAt, nowMs));
          }
          continue;
        }

        if (isPendingRetry) {
          this.pending.delete(schedule.id);
        }

        this.appendHistory(schedule.id, {
          dayKey: dayKey(plannedAt),
          plannedAt,
          firedAt: nowMs,
          triggerStatus: status,
          finalStatus: status === "fired" ? undefined : status === "skipped" ? "skipped" : "error",
        });

        if (dueByTime) {
          this.planNextDay(schedule, Math.max(plannedAt, nowMs));
        }
        if (status === "fired") {
          triggered.push(trigger);
        }
      }

      return triggered;
    } finally {
      this.polling = false;
    }
  }

  async triggerNow(scheduleId: string, nowMs = this.nowFn()): Promise<TriggerStatus> {
    const schedule = this.scheduleRepo.getSchedule(scheduleId);
    if (!schedule) {
      throw new Error(`Schedule not found: ${scheduleId}`);
    }
    const status = await this.onTrigger({
      schedule,
      target: this.target,
      plannedAt: nowMs,
      catchup: false,
    });
    this.appendHistory(schedule.id, {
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
    scheduleId: string,
    finalStatus: FinalRunStatus,
    options?: { runId?: string; message?: string; finishedAt?: number },
  ): boolean {
    const state = this.scheduleRepo.getState(scheduleId, this.target.id);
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
          `[queue-scheduler:${this.target.id}] Poll failed: ${error instanceof Error ? error.message : String(error)}`,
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
