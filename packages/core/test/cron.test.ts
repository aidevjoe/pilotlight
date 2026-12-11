import {
  DEFAULT_HEADLESS_POOL_ID,
  type ScheduleDefinition,
  type ScheduleState,
  deviceTarget,
  headlessTarget,
} from "@pilot/contracts";
import type { ScheduleRepository } from "@pilot/storage";
import { describe, expect, it } from "vitest";
import {
  QueueScheduler,
  nextCronFireMs,
  parseCron,
  previewCronFires,
  validateCron,
} from "../src/index.js";

function createMemoryScheduleRepo(initialSchedules: ScheduleDefinition[] = []): ScheduleRepository {
  const schedules = new Map<string, ScheduleDefinition>();
  for (const s of initialSchedules) {
    schedules.set(s.id, s);
  }
  const states = new Map<string, ScheduleState>();
  const key = (sId: string, tId: string) => `${sId}\0${tId}`;
  return {
    upsertSchedule(schedule: ScheduleDefinition) {
      schedules.set(schedule.id, schedule);
      return schedule;
    },
    listSchedules(options?: { enabledOnly?: boolean }) {
      const all = Array.from(schedules.values());
      return options?.enabledOnly ? all.filter((s) => s.enabled) : all;
    },
    deleteSchedule(id: string) {
      return schedules.delete(id);
    },
    getState(scheduleId: string, targetId: string) {
      return states.get(key(scheduleId, targetId));
    },
    saveState(state: ScheduleState) {
      states.set(key(state.scheduleId, state.targetId), structuredClone(state));
    },
    resetNextFireForSchedule() {},
    deleteStatesForTarget() {
      return 0;
    },
    listDueStates() {
      return [];
    },
  } as unknown as ScheduleRepository;
}

function makeBaseSchedule(overrides: Partial<ScheduleDefinition> = {}): ScheduleDefinition {
  return {
    id: "win-1",
    label: "Test Window",
    enabled: true,
    targetKind: "device",
    targetIds: [],
    time: "08:00",
    jitter: {
      enabled: false,
      mode: "off",
      offsetMin: 0,
      offsetMax: 0,
      windowStart: "08:00",
      windowEnd: "09:00",
      granularity: "minute",
      deviceStagger: false,
      staggerSeconds: 0,
    },
    catchup: false,
    catchupWindowSeconds: 0,
    overlap: "skip",
    steps: ["script:demo"],
    taskKinds: [],
    ...overrides,
  };
}

describe("Cron parser & nextFireMs", () => {
  it("parses standard 5-field expressions and macros", () => {
    expect(validateCron("*/15 8-18 * * 1-5").ok).toBe(true);
    expect(validateCron("@daily").ok).toBe(true);
    expect(validateCron("@hourly").ok).toBe(true);
    expect(validateCron("@weekly").ok).toBe(true);
    expect(validateCron("@monthly").ok).toBe(true);
    expect(validateCron("@yearly").ok).toBe(true);
    expect(parseCron("0 9 * * MON-FRI").hasSeconds).toBe(false);
    expect(parseCron("30 */5 * * * *").hasSeconds).toBe(true);
  });

  it("rejects invalid cron expressions", () => {
    expect(validateCron("").ok).toBe(false);
    expect(validateCron("* * *").ok).toBe(false);
    expect(validateCron("60 * * * *").ok).toBe(false);
    expect(validateCron("* 25 * * *").ok).toBe(false);
    expect(validateCron("*/0 * * * *").ok).toBe(false);
    expect(validateCron("@unknown").ok).toBe(false);
  });

  it("computes exact next fire timestamps for 5-field and 6-field cron", () => {
    // 2026-06-15 is a Monday
    const base = new Date(2026, 5, 15, 8, 10, 0, 0).getTime();
    const next15 = nextCronFireMs("*/15 * * * *", base);
    expect(new Date(next15).getHours()).toBe(8);
    expect(new Date(next15).getMinutes()).toBe(15);
    expect(new Date(next15).getSeconds()).toBe(0);

    const nextSec = nextCronFireMs("30 10 8 * * *", base);
    expect(new Date(nextSec).getHours()).toBe(8);
    expect(new Date(nextSec).getMinutes()).toBe(10);
    expect(new Date(nextSec).getSeconds()).toBe(30);
  });

  it("handles Sunday as both 0 and 7 and standard DOM/DOW OR semantics", () => {
    // 2026-06-13 is Saturday, 2026-06-14 is Sunday
    const sat = new Date(2026, 5, 13, 10, 0, 0, 0).getTime();
    const sun7 = nextCronFireMs("0 9 * * 7", sat);
    expect(new Date(sun7).getDay()).toBe(0);
    expect(new Date(sun7).getDate()).toBe(14);

    // When both DOM and DOW are restricted, either match fires
    // 2026-06-15 is Monday (1), 2026-06-20 is Saturday
    const fires = previewCronFires("0 9 20 * 1", 3, sat);
    expect(fires.map((t) => new Date(t).getDate())).toEqual([15, 20, 22]);
  });

  it("previews multiple upcoming fires in strictly ascending order", () => {
    const base = new Date(2026, 5, 15, 0, 0, 0, 0).getTime();
    const fires = previewCronFires("0 */6 * * *", 4, base);
    expect(fires).toHaveLength(4);
    expect(fires.map((t) => new Date(t).getHours())).toEqual([6, 12, 18, 0]);
    for (let i = 1; i < fires.length; i++) {
      expect(fires[i]).toBeGreaterThan(fires[i - 1] ?? 0);
    }
  });
});

describe("QueueScheduler unified scheduling modes", () => {
  it("supports daysOfWeek and daysOfMonth filtering in window mode", () => {
    // 2026-06-12 is Friday (5), 13 Sat (6), 14 Sun (0), 15 Mon (1)
    const fridayNight = new Date(2026, 5, 12, 22, 0, 0, 0).getTime();
    const win = makeBaseSchedule({
      time: "09:00",
      daysOfWeek: [1, 3, 5],
    });
    const repo = createMemoryScheduleRepo([win]);
    const sched = new QueueScheduler({
      target: deviceTarget("dev-1"),
      scheduleRepo: repo,
      onTrigger: async () => "fired",
    });
    const fires = sched.previewUpcomingFires(win, 3, fridayNight);
    expect(fires.map((t) => new Date(t).getDay())).toEqual([1, 3, 5]);
    expect(fires.map((t) => new Date(t).getDate())).toEqual([15, 17, 19]);
  });

  it("supports interval mode with optional active time window", () => {
    const morning = new Date(2026, 5, 15, 7, 30, 0, 0).getTime();
    const win = makeBaseSchedule({
      targetKind: "headless",
      scheduleType: "interval",
      intervalMinutes: 30,
      intervalWindow: { start: "08:00", end: "09:00" },
    });
    const repo = createMemoryScheduleRepo([win]);
    const sched = new QueueScheduler({
      target: headlessTarget(),
      scheduleRepo: repo,
      onTrigger: async () => "fired",
    });
    const fires = sched.previewUpcomingFires(win, 4, morning);
    expect(
      fires.map((t) => {
        const d = new Date(t);
        return `${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
      }),
    ).toEqual(["15 08:00", "15 08:30", "15 09:00", "16 08:00"]);
  });

  it("supports cron mode and isolates headless vs device planners", async () => {
    const headlessWin = makeBaseSchedule({
      id: "win-headless",
      targetKind: "headless",
      scheduleType: "cron",
      cronExpr: "*/10 * * * *",
    });
    const deviceWin = makeBaseSchedule({
      id: "win-device",
      targetKind: "device",
      scheduleType: "cron",
      cronExpr: "*/10 * * * *",
    });
    const repo = createMemoryScheduleRepo([headlessWin, deviceWin]);

    const headlessFired: string[] = [];
    const deviceFired: string[] = [];

    const headlessSched = new QueueScheduler({
      target: headlessTarget(),
      scheduleRepo: repo,
      onTrigger: async (t) => {
        headlessFired.push(t.schedule.id);
        return "fired";
      },
    });
    const deviceSched = new QueueScheduler({
      target: deviceTarget("dev-1"),
      scheduleRepo: repo,
      onTrigger: async (t) => {
        deviceFired.push(t.schedule.id);
        return "fired";
      },
    });

    const t0 = new Date(2026, 5, 15, 8, 5, 0, 0).getTime();
    // First poll initializes nextFireAt (08:10)
    await headlessSched.poll(t0);
    await deviceSched.poll(t0);
    expect(headlessFired).toEqual([]);
    expect(deviceFired).toEqual([]);

    // Second poll at 08:10 fires only matching targetKind
    const t1 = new Date(2026, 5, 15, 8, 10, 0, 0).getTime();
    await headlessSched.poll(t1);
    await deviceSched.poll(t1);
    expect(headlessFired).toEqual(["win-headless"]);
    expect(deviceFired).toEqual(["win-device"]);
  });

  it("supports MON-SUN and FRI-SUN weekday ranges in cron expressions", () => {
    expect(validateCron("0 9 * * MON-SUN").ok).toBe(true);
    expect(validateCron("0 9 * * FRI-SUN").ok).toBe(true);
    // 2026-06-12 is Friday (5), 13 Sat (6), 14 Sun (0), 15 Mon (1)
    const thu = new Date(2026, 5, 11, 20, 0, 0, 0).getTime();
    const fires = previewCronFires("0 9 * * FRI-SUN", 4, thu);
    expect(fires.map((t) => new Date(t).getDay())).toEqual([5, 6, 0, 5]);
  });

  it("supports cross-midnight intervalWindow (e.g. 22:00-02:00) after midnight", () => {
    // 2026-06-15 00:15 is inside the 22:00-02:00 window that started on June 14
    const afterMidnight = new Date(2026, 5, 15, 0, 15, 0, 0).getTime();
    const win = makeBaseSchedule({
      targetKind: "headless",
      scheduleType: "interval",
      intervalMinutes: 30,
      intervalWindow: { start: "22:00", end: "02:00" },
    });
    const repo = createMemoryScheduleRepo([win]);
    const sched = new QueueScheduler({
      target: headlessTarget(),
      scheduleRepo: repo,
      onTrigger: async () => "fired",
    });
    const fires = sched.previewUpcomingFires(win, 5, afterMidnight);
    expect(
      fires.map((t) => {
        const d = new Date(t);
        return `${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
      }),
    ).toEqual(["15 00:30", "15 01:00", "15 01:30", "15 02:00", "15 22:00"]);
  });

  it("rejects unreachable cron dates like February 31", () => {
    const res = validateCron("0 0 31 2 *");
    expect(res.ok).toBe(false);
  });

  it("advances missed interval windows from nowMs without catchup storm", async () => {
    const win = makeBaseSchedule({
      targetKind: "headless",
      scheduleType: "interval",
      intervalMinutes: 10,
      catchup: false,
    });
    const repo = createMemoryScheduleRepo([win]);
    let triggers = 0;
    const sched = new QueueScheduler({
      target: headlessTarget(),
      scheduleRepo: repo,
      onTrigger: async () => {
        triggers += 1;
        return "fired";
      },
    });
    const t0 = new Date(2026, 5, 15, 8, 0, 0, 0).getTime();
    await sched.poll(t0);
    // Simulate 3-hour downtime
    const tLater = t0 + 3 * 60 * 60 * 1000;
    await sched.poll(tLater);
    expect(triggers).toBe(0);
    const state = repo.getState(win.id, DEFAULT_HEADLESS_POOL_ID);
    expect(state?.nextFireAt).toBeGreaterThan(tLater);
  });
});
