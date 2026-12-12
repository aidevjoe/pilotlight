import { type ScheduleDefinition, deviceTarget } from "@pilot/contracts";
import { ScheduleRepository, SqliteDatabase } from "@pilot/storage";
import { describe, expect, it } from "vitest";
import { QueueScheduler, createSeededRng, nextWindow, parseHmsSeconds } from "../src/index.js";

describe("@pilot/core QueueScheduler & time-utils", () => {
  it("computes deterministic per-target nextWindow and rolls passed window to next day", () => {
    const baseMorning = new Date(2026, 11, 2, 6, 0, 0, 0).getTime();
    const w1 = nextWindow({
      nowMs: baseMorning,
      start: [8, 0],
      end: [8, 30],
      key: "sleep",
      targetId: "dev-a",
    });
    const w1Repeat = nextWindow({
      nowMs: baseMorning,
      start: [8, 0],
      end: [8, 30],
      key: "sleep",
      targetId: "dev-a",
    });
    const w2 = nextWindow({
      nowMs: baseMorning,
      start: [8, 0],
      end: [8, 30],
      key: "sleep",
      targetId: "dev-b",
    });
    expect(w1).toBe(w1Repeat);
    expect(w1).not.toBe(w2);

    const lateNight = new Date(2026, 11, 2, 23, 0, 0, 0).getTime();
    const tomorrowPick = nextWindow({
      nowMs: lateNight,
      start: [8, 0],
      end: [8, 30],
      key: "sleep",
      targetId: "dev-a",
    });
    expect(new Date(tomorrowPick).getDate()).toBe(3);
  });

  it("plans QueueScheduler with window jitter, deviceStagger, catchup, overlap=queue, and finish backfill", async () => {
    const db = new SqliteDatabase(":memory:");
    const scheduleRepo = new ScheduleRepository(db);

    const schedule: ScheduleDefinition = {
      id: "morning",
      label: "早间队列",
      enabled: true,
      targetKind: "device",
      targetIds: [],
      time: "08:00",
      jitter: {
        enabled: true,
        mode: "window",
        windowStart: "08:00",
        windowEnd: "08:10",
        offsetMin: -600,
        offsetMax: 600,
        granularity: "minute",
        deviceStagger: true,
        staggerSeconds: 60,
      },
      overlap: "queue",
      catchup: false,
      catchupWindowSeconds: 300,
      taskTimeoutSeconds: 0,
      retryLimit: 0,
      retryDelaySeconds: 30,
      steps: ["script:demo.sample-script:daily"],
    };
    scheduleRepo.upsertSchedule(schedule);

    let nowMs = new Date(2026, 11, 2, 7, 0, 0, 0).getTime();
    let triggerReturn: "fired" | "busy" = "busy";
    let firedCount = 0;

    const schedulerA = new QueueScheduler({
      target: deviceTarget("dev-a"),
      targetIds: ["dev-a", "dev-b"],
      scheduleRepo,
      nowFn: () => nowMs,
      rng: createSeededRng("q-seed"),
      onTrigger: () => {
        if (triggerReturn === "fired") {
          firedCount += 1;
        }
        return triggerReturn;
      },
    });
    const schedulerB = new QueueScheduler({
      target: deviceTarget("dev-b"),
      targetIds: ["dev-a", "dev-b"],
      scheduleRepo,
      nowFn: () => nowMs,
      rng: createSeededRng("q-seed"),
      onTrigger: () => "fired",
    });

    const fireA = schedulerA.planNext(schedule, nowMs);
    const fireB = schedulerB.planNext(schedule, nowMs);
    expect(fireB - fireA).toBe(60_000);
    expect(new Date(fireA).getSeconds()).toBe(0);

    nowMs = fireA + 1_000;
    await schedulerA.poll(nowMs);
    expect(firedCount).toBe(0);
    expect(scheduleRepo.getState("morning", "dev-a")?.history[0]?.finalStatus).toBe("queued");

    triggerReturn = "fired";
    nowMs += 5_000;
    const triggered = await schedulerA.poll(nowMs);
    expect(triggered).toHaveLength(1);
    expect(firedCount).toBe(1);

    expect(schedulerA.recordFinish("morning", "success", { runId: "run-999" })).toBe(true);
    const stateA = scheduleRepo.getState("morning", "dev-a");
    expect(stateA?.history[stateA.history.length - 1]?.runId).toBe("run-999");
    db.close();
  });

  it("computes window jitter with seconds granularity and device stagger deterministically", () => {
    const db = new SqliteDatabase(":memory:");
    const repo = new ScheduleRepository(db);
    repo.upsertSchedule({
      id: "morning",
      label: "早间",
      enabled: true,
      targetKind: "device",
      targetIds: [],
      time: "08:00",
      jitter: {
        enabled: true,
        mode: "window",
        windowStart: "08:00",
        windowEnd: "08:15",
        granularity: "second",
        deviceStagger: true,
        staggerSeconds: 30,
      },
      overlap: "skip",
      catchup: false,
      catchupWindowSeconds: 300,
    });

    let fired = 0;
    const day = new Date(2026, 10, 29, 7, 30, 0, 0);
    const scheduler = new QueueScheduler({
      target: deviceTarget("dev-3"),
      targetIds: ["dev-1", "dev-2", "dev-3"],
      scheduleRepo: repo,
      nowFn: () => day.getTime(),
      rng: () => 10 / 15,
      onTrigger: async () => {
        fired += 1;
        return "fired";
      },
    });

    const schedule = repo.listSchedules()[0];
    if (!schedule) throw new Error("expected morning schedule");
    const nextMs = scheduler.planNext(schedule, day.getTime());
    const expected = new Date(2026, 10, 29, 8, 11, 0, 0).getTime();
    expect(Math.abs(nextMs - expected)).toBeLessThanOrEqual(1000);
    expect(parseHmsSeconds("08:30:15")).toBe(8 * 3600 + 30 * 60 + 15);
    expect(fired).toBe(0);
    db.close();
  });

  it("records an error status instead of rejecting when onTrigger throws", async () => {
    const db = new SqliteDatabase(":memory:");
    const repo = new ScheduleRepository(db);
    const schedule: ScheduleDefinition = {
      id: "bad-trigger",
      label: "异常窗口",
      enabled: true,
      targetKind: "device",
      targetIds: [],
      time: "08:00",
      jitter: {
        enabled: false,
        mode: "window",
        windowStart: "08:00",
        windowEnd: "08:05",
        offsetMin: 0,
        offsetMax: 0,
        granularity: "minute",
        deviceStagger: false,
        staggerSeconds: 0,
      },
      overlap: "skip",
      catchup: false,
      catchupWindowSeconds: 0,
      steps: [],
    };
    repo.upsertSchedule(schedule);

    const now = new Date(2026, 11, 2, 7, 0, 0, 0).getTime();
    const scheduler = new QueueScheduler({
      target: deviceTarget("dev-error"),
      targetIds: ["dev-error"],
      scheduleRepo: repo,
      nowFn: () => now,
      rng: () => 0,
      onTrigger: () => {
        throw new Error("boom");
      },
    });
    const fireAt = scheduler.planNext(schedule, now);

    await expect(scheduler.poll(fireAt)).resolves.toEqual([]);
    expect(repo.getState("bad-trigger", "dev-error")?.history[0]?.finalStatus).toBe("error");
    db.close();
  });

  it("enforces catchup=false 60s grace, catchup=true window, and skips unbound targets", async () => {
    const db = new SqliteDatabase(":memory:");
    const repo = new ScheduleRepository(db);
    const noCatchupWin: ScheduleDefinition = {
      id: "no-catchup",
      label: "不补跑",
      enabled: true,
      targetKind: "device",
      targetIds: ["dev-a"],
      time: "08:00",
      jitter: {
        enabled: false,
        mode: "off",
        windowStart: "08:00",
        windowEnd: "08:00",
        offsetMin: 0,
        offsetMax: 0,
        granularity: "second",
        deviceStagger: false,
        staggerSeconds: 0,
      },
      overlap: "skip",
      catchup: false,
      catchupWindowSeconds: 1800,
      taskTimeoutSeconds: 0,
      retryLimit: 0,
      retryDelaySeconds: 30,
      steps: [],
    };
    const catchupWin: ScheduleDefinition = {
      ...noCatchupWin,
      id: "with-catchup",
      label: "允许补跑",
      catchup: true,
      catchupWindowSeconds: 600,
    };
    repo.upsertSchedule(noCatchupWin);
    repo.upsertSchedule(catchupWin);

    const morning = new Date(2026, 11, 2, 7, 0, 0, 0).getTime();
    let firedIds: string[] = [];
    const schedulerA = new QueueScheduler({
      target: deviceTarget("dev-a"),
      targetIds: ["dev-a", "dev-b"],
      scheduleRepo: repo,
      nowFn: () => morning,
      rng: () => 0,
      onTrigger: (evt) => {
        firedIds.push(evt.schedule.id);
        return "fired";
      },
    });
    const schedulerB = new QueueScheduler({
      target: deviceTarget("dev-b"),
      targetIds: ["dev-a", "dev-b"],
      scheduleRepo: repo,
      nowFn: () => morning,
      rng: () => 0,
      onTrigger: () => "fired",
    });

    await schedulerB.poll(morning);
    expect(repo.getState("no-catchup", "dev-b")).toBeUndefined();
    expect(repo.getState("with-catchup", "dev-b")).toBeUndefined();

    const fireAt = schedulerA.planNext(noCatchupWin, morning);
    schedulerA.planNext(catchupWin, morning);

    firedIds = [];
    await schedulerA.poll(fireAt + 120_000);
    expect(firedIds).toEqual(["with-catchup"]);
    expect(repo.getState("no-catchup", "dev-a")?.history[0]?.finalStatus).toBe("skipped");
    expect(repo.getState("with-catchup", "dev-a")?.lastFiredAt).toBe(fireAt + 120_000);

    repo.saveState({
      scheduleId: "with-catchup",
      targetKind: "device",
      targetId: "dev-a",
      nextFireAt: fireAt,
      history: [],
    });
    firedIds = [];
    await schedulerA.poll(fireAt + 601_000);
    expect(firedIds).toEqual([]);
    expect(repo.getState("with-catchup", "dev-a")?.history[0]?.finalStatus).toBe("skipped");
    db.close();
  });

  it("supports multiple daily trigger times (times[]) without re-firing the same slot", async () => {
    const db = new SqliteDatabase(":memory:");
    const repo = new ScheduleRepository(db);
    const multiWin: ScheduleDefinition = {
      id: "twice-daily",
      label: "早晚任务",
      enabled: true,
      targetKind: "device",
      targetIds: ["dev-a"],
      time: "09:00",
      times: ["21:00", "09:00", "09:00"],
      jitter: {
        enabled: true,
        mode: "offset",
        windowStart: "09:00",
        windowEnd: "09:30",
        offsetMin: 0,
        offsetMax: 120,
        granularity: "second",
        deviceStagger: false,
        staggerSeconds: 0,
      },
      overlap: "skip",
      catchup: false,
      catchupWindowSeconds: 1800,
      taskTimeoutSeconds: 1800,
      retryLimit: 0,
      retryDelaySeconds: 30,
      steps: ["script:demo:daily"],
    };
    repo.upsertSchedule(multiWin);

    let nowMs = new Date(2026, 11, 2, 8, 0, 0, 0).getTime();
    const firedAt: number[] = [];
    const scheduler = new QueueScheduler({
      target: deviceTarget("dev-a"),
      targetIds: ["dev-a"],
      scheduleRepo: repo,
      nowFn: () => nowMs,
      rng: () => 0.5,
      onTrigger: (evt) => {
        firedAt.push(evt.plannedAt);
        return "fired";
      },
    });

    const first = scheduler.planNext(multiWin, nowMs);
    expect(first).toBe(new Date(2026, 11, 2, 9, 1, 0, 0).getTime());

    nowMs = first + 1000;
    await scheduler.poll(nowMs);
    expect(firedAt).toHaveLength(1);
    const afterMorning = repo.getState("twice-daily", "dev-a")?.nextFireAt;
    expect(afterMorning).toBe(new Date(2026, 11, 2, 21, 1, 0, 0).getTime());

    nowMs = (afterMorning ?? 0) + 1000;
    await scheduler.poll(nowMs);
    expect(firedAt).toHaveLength(2);
    const afterEvening = repo.getState("twice-daily", "dev-a")?.nextFireAt;
    expect(afterEvening).toBe(new Date(2026, 11, 3, 9, 1, 0, 0).getTime());
    db.close();
  });

  it("supports multiple random time windows (jitter.windows[]) across a single day", async () => {
    const db = new SqliteDatabase(":memory:");
    const repo = new ScheduleRepository(db);
    const multiWindowPlan: ScheduleDefinition = {
      id: "multi-window",
      label: "早晚随机窗口",
      enabled: true,
      targetKind: "device",
      targetIds: ["dev-a"],
      time: "09:00",
      jitter: {
        enabled: true,
        mode: "window",
        windowStart: "09:00",
        windowEnd: "09:30",
        windows: [
          { start: "21:00", end: "21:30" },
          { start: "09:00", end: "09:30" },
        ],
        offsetMin: 0,
        offsetMax: 0,
        granularity: "minute",
        deviceStagger: false,
        staggerSeconds: 0,
      },
      overlap: "skip",
      catchup: false,
      catchupWindowSeconds: 1800,
      taskTimeoutSeconds: 1800,
      retryLimit: 0,
      retryDelaySeconds: 30,
      steps: ["script:demo:daily"],
    };
    repo.upsertSchedule(multiWindowPlan);

    let nowMs = new Date(2026, 11, 2, 8, 0, 0, 0).getTime();
    const firedAt: number[] = [];
    const scheduler = new QueueScheduler({
      target: deviceTarget("dev-a"),
      targetIds: ["dev-a"],
      scheduleRepo: repo,
      nowFn: () => nowMs,
      rng: () => 0.5,
      onTrigger: (evt) => {
        firedAt.push(evt.plannedAt);
        return "fired";
      },
    });

    const first = scheduler.planNext(multiWindowPlan, nowMs);
    expect(first).toBe(new Date(2026, 11, 2, 9, 15, 0, 0).getTime());

    nowMs = first + 1000;
    await scheduler.poll(nowMs);
    expect(firedAt).toHaveLength(1);
    const afterMorning = repo.getState("multi-window", "dev-a")?.nextFireAt;
    expect(afterMorning).toBe(new Date(2026, 11, 2, 21, 15, 0, 0).getTime());

    nowMs = (afterMorning ?? 0) + 1000;
    await scheduler.poll(nowMs);
    expect(firedAt).toHaveLength(2);
    const afterEvening = repo.getState("multi-window", "dev-a")?.nextFireAt;
    expect(afterEvening).toBe(new Date(2026, 11, 3, 9, 15, 0, 0).getTime());
    db.close();
  });

  it("prevents overlapping poll() calls from double-triggering and clears pending on non-busy outcomes", async () => {
    const db = new SqliteDatabase(":memory:");
    const repo = new ScheduleRepository(db);
    const schedule: ScheduleDefinition = {
      id: "overlap-guard",
      label: "防重入与挂起清理",
      enabled: true,
      targetKind: "device",
      targetIds: ["dev-a"],
      time: "08:00",
      jitter: {
        enabled: false,
        mode: "off",
        windowStart: "08:00",
        windowEnd: "08:00",
        offsetMin: 0,
        offsetMax: 0,
        granularity: "second",
        deviceStagger: false,
        staggerSeconds: 0,
      },
      overlap: "queue",
      catchup: false,
      catchupWindowSeconds: 300,
      steps: ["script:demo:daily"],
    };
    repo.upsertSchedule(schedule);

    let nowMs = new Date(2026, 11, 2, 7, 0, 0, 0).getTime();
    let mode: "busy" | "skipped" = "busy";
    let calls = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const scheduler = new QueueScheduler({
      target: deviceTarget("dev-a"),
      targetIds: ["dev-a"],
      scheduleRepo: repo,
      nowFn: () => nowMs,
      rng: () => 0,
      onTrigger: async () => {
        calls += 1;
        if (calls === 1) {
          await firstGate;
        }
        return mode;
      },
    });

    const fireAt = scheduler.planNext(schedule, nowMs);
    nowMs = fireAt + 1_000;

    // Concurrent overlapping poll() must return [] immediately without double-triggering
    const p1 = scheduler.poll(nowMs);
    const p2 = scheduler.poll(nowMs);
    expect(await p2).toEqual([]);
    releaseFirst();
    await p1;
    expect(calls).toBe(1);
    expect(repo.getState("overlap-guard", "dev-a")?.history[0]?.finalStatus).toBe("queued");

    // On pending retry, a non-busy outcome ("skipped") must clear pending so it does not loop forever
    mode = "skipped";
    nowMs += 5_000;
    await scheduler.poll(nowMs);
    expect(calls).toBe(2);
    expect(repo.getState("overlap-guard", "dev-a")?.history[1]?.finalStatus).toBe("skipped");

    nowMs += 5_000;
    await scheduler.poll(nowMs);
    expect(calls).toBe(2);

    db.close();
  });
});
