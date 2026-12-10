import type { ScheduleWindow } from "@pilot/contracts";
import { ScheduleRepository, SqliteDatabase } from "@pilot/storage";
import { describe, expect, it } from "vitest";
import { QueueScheduler, createSeededRng, nextWindow, parseHmsSeconds } from "../src/index.js";

describe("@pilot/core QueueScheduler & time-utils", () => {
  it("computes deterministic per-device nextWindow and rolls passed window to next day", () => {
    const baseMorning = new Date(2026, 11, 2, 6, 0, 0, 0).getTime();
    const w1 = nextWindow({
      nowMs: baseMorning,
      start: [8, 0],
      end: [8, 30],
      key: "sleep",
      deviceId: "dev-a",
    });
    const w1Repeat = nextWindow({
      nowMs: baseMorning,
      start: [8, 0],
      end: [8, 30],
      key: "sleep",
      deviceId: "dev-a",
    });
    const w2 = nextWindow({
      nowMs: baseMorning,
      start: [8, 0],
      end: [8, 30],
      key: "sleep",
      deviceId: "dev-b",
    });
    expect(w1).toBe(w1Repeat);
    expect(w1).not.toBe(w2);

    // Passed window rolls to tomorrow
    const lateNight = new Date(2026, 11, 2, 23, 0, 0, 0).getTime();
    const tomorrowPick = nextWindow({
      nowMs: lateNight,
      start: [8, 0],
      end: [8, 30],
      key: "sleep",
      deviceId: "dev-a",
    });
    expect(new Date(tomorrowPick).getDate()).toBe(3);
  });

  it("plans QueueScheduler with window jitter, deviceStagger, catchup, overlap=queue, and finish backfill", async () => {
    const db = new SqliteDatabase(":memory:");
    const scheduleRepo = new ScheduleRepository(db);

    const win: ScheduleWindow = {
      id: "morning",
      label: "早间队列",
      enabled: true,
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
      devices: [],
      taskKinds: [],
    };
    scheduleRepo.upsertWindow(win);

    let nowMs = new Date(2026, 11, 2, 7, 0, 0, 0).getTime();
    let triggerReturn: "fired" | "busy" = "busy";
    let firedCount = 0;

    const schedulerA = new QueueScheduler({
      deviceId: "dev-a",
      deviceIds: ["dev-a", "dev-b"],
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
      deviceId: "dev-b",
      deviceIds: ["dev-a", "dev-b"],
      scheduleRepo,
      nowFn: () => nowMs,
      rng: createSeededRng("q-seed"),
      onTrigger: () => "fired",
    });

    const fireA = schedulerA.planNext(win, nowMs);
    const fireB = schedulerB.planNext(win, nowMs);
    // Same seed, minute granularity, staggered by 60s
    expect(fireB - fireA).toBe(60_000);
    expect(new Date(fireA).getSeconds()).toBe(0);

    // Hit fireA while busy -> queued
    nowMs = fireA + 1_000;
    await schedulerA.poll(nowMs);
    expect(firedCount).toBe(0);
    expect(scheduleRepo.getState("morning", "dev-a")?.history[0]?.finalStatus).toBe("queued");

    // Next poll when free -> queued pending fires immediately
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
    repo.upsertWindow({
      id: "morning",
      label: "早间",
      enabled: true,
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
      devices: [],
    });

    let fired = 0;
    const day = new Date(2026, 10, 29, 7, 30, 0, 0);
    const scheduler = new QueueScheduler({
      deviceId: "dev-3",
      deviceIds: ["dev-1", "dev-2", "dev-3"],
      scheduleRepo: repo,
      nowFn: () => day.getTime(),
      rng: () => 10 / 15, // 08:00 + 600s = 08:10 + 2*30s = 08:11
      onTrigger: async () => {
        fired += 1;
        return "fired";
      },
    });

    const win = repo.listWindows()[0];
    if (!win) throw new Error("expected morning window");
    const nextMs = scheduler.planNext(win, day.getTime());
    const expected = new Date(2026, 10, 29, 8, 11, 0, 0).getTime();
    expect(Math.abs(nextMs - expected)).toBeLessThanOrEqual(1000);
    expect(parseHmsSeconds("08:30:15")).toBe(8 * 3600 + 30 * 60 + 15);
    expect(fired).toBe(0);
    db.close();
  });

  it("records an error status instead of rejecting when onTrigger throws", async () => {
    const db = new SqliteDatabase(":memory:");
    const repo = new ScheduleRepository(db);
    const win: ScheduleWindow = {
      id: "bad-trigger",
      label: "异常窗口",
      enabled: true,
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
      devices: [],
    };
    repo.upsertWindow(win);

    const now = new Date(2026, 11, 2, 7, 0, 0, 0).getTime();
    const scheduler = new QueueScheduler({
      deviceId: "dev-error",
      deviceIds: ["dev-error"],
      scheduleRepo: repo,
      nowFn: () => now,
      rng: () => 0,
      onTrigger: () => {
        throw new Error("boom");
      },
    });
    const fireAt = scheduler.planNext(win, now);

    await expect(scheduler.poll(fireAt)).resolves.toEqual([]);
    expect(repo.getState("bad-trigger", "dev-error")?.history[0]?.finalStatus).toBe("error");
    db.close();
  });

  it("enforces catchup=false 60s grace, catchup=true window, and skips unbound devices", async () => {
    const db = new SqliteDatabase(":memory:");
    const repo = new ScheduleRepository(db);
    const noCatchupWin: ScheduleWindow = {
      id: "no-catchup",
      label: "不补跑",
      enabled: true,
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
      devices: ["dev-a"],
      taskKinds: [],
    };
    const catchupWin: ScheduleWindow = {
      ...noCatchupWin,
      id: "with-catchup",
      label: "允许补跑",
      catchup: true,
      catchupWindowSeconds: 600,
    };
    repo.upsertWindow(noCatchupWin);
    repo.upsertWindow(catchupWin);

    const morning = new Date(2026, 11, 2, 7, 0, 0, 0).getTime();
    let firedIds: string[] = [];
    const schedulerA = new QueueScheduler({
      deviceId: "dev-a",
      deviceIds: ["dev-a", "dev-b"],
      scheduleRepo: repo,
      nowFn: () => morning,
      rng: () => 0,
      onTrigger: (evt) => {
        firedIds.push(evt.window.id);
        return "fired";
      },
    });
    const schedulerB = new QueueScheduler({
      deviceId: "dev-b",
      deviceIds: ["dev-a", "dev-b"],
      scheduleRepo: repo,
      nowFn: () => morning,
      rng: () => 0,
      onTrigger: () => "fired",
    });

    // Unbound device dev-b must not create schedule_states rows
    await schedulerB.poll(morning);
    expect(repo.getState("no-catchup", "dev-b")).toBeUndefined();
    expect(repo.getState("with-catchup", "dev-b")).toBeUndefined();

    // Plan both windows for 08:00
    const fireAt = schedulerA.planNext(noCatchupWin, morning);
    schedulerA.planNext(catchupWin, morning);

    // At 08:02 (120s late): catchup=false (>60s) skips, catchup=true (<=600s) fires
    firedIds = [];
    await schedulerA.poll(fireAt + 120_000);
    expect(firedIds).toEqual(["with-catchup"]);
    expect(repo.getState("no-catchup", "dev-a")?.history[0]?.finalStatus).toBe("skipped");
    expect(repo.getState("with-catchup", "dev-a")?.lastFiredAt).toBe(fireAt + 120_000);

    // Beyond catchupWindowSeconds (601s late) -> catchup=true also skips
    repo.saveState({
      windowId: "with-catchup",
      deviceId: "dev-a",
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
    const multiWin: ScheduleWindow = {
      id: "twice-daily",
      label: "早晚任务",
      enabled: true,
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
      devices: ["dev-a"],
      taskKinds: [],
    };
    repo.upsertWindow(multiWin);

    let nowMs = new Date(2026, 11, 2, 8, 0, 0, 0).getTime();
    const firedAt: number[] = [];
    const scheduler = new QueueScheduler({
      deviceId: "dev-a",
      deviceIds: ["dev-a"],
      scheduleRepo: repo,
      nowFn: () => nowMs,
      rng: () => 0.5, // +60s offset
      onTrigger: (evt) => {
        firedAt.push(evt.plannedAt);
        return "fired";
      },
    });

    // 1. At 08:00 -> plans 09:01 today
    const first = scheduler.planNext(multiWin, nowMs);
    expect(first).toBe(new Date(2026, 11, 2, 9, 1, 0, 0).getTime());

    // 2. Fire at 09:01 -> next fire should be 21:01 TODAY (not tomorrow)
    nowMs = first + 1000;
    await scheduler.poll(nowMs);
    expect(firedAt).toHaveLength(1);
    const afterMorning = repo.getState("twice-daily", "dev-a")?.nextFireAt;
    expect(afterMorning).toBe(new Date(2026, 11, 2, 21, 1, 0, 0).getTime());

    // 3. Fire at 21:01 -> next fire should roll to 09:01 TOMORROW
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
    const multiWindowPlan: ScheduleWindow = {
      id: "multi-window",
      label: "早晚随机窗口",
      enabled: true,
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
      devices: ["dev-a"],
      taskKinds: [],
    };
    repo.upsertWindow(multiWindowPlan);

    let nowMs = new Date(2026, 11, 2, 8, 0, 0, 0).getTime();
    const firedAt: number[] = [];
    const scheduler = new QueueScheduler({
      deviceId: "dev-a",
      deviceIds: ["dev-a"],
      scheduleRepo: repo,
      nowFn: () => nowMs,
      rng: () => 0.5, // midpoint of 30m window -> +15m
      onTrigger: (evt) => {
        firedAt.push(evt.plannedAt);
        return "fired";
      },
    });

    // 1. At 08:00 -> plans 09:15 today
    const first = scheduler.planNext(multiWindowPlan, nowMs);
    expect(first).toBe(new Date(2026, 11, 2, 9, 15, 0, 0).getTime());

    // 2. Fire at 09:15 -> next fire should be 21:15 TODAY
    nowMs = first + 1000;
    await scheduler.poll(nowMs);
    expect(firedAt).toHaveLength(1);
    const afterMorning = repo.getState("multi-window", "dev-a")?.nextFireAt;
    expect(afterMorning).toBe(new Date(2026, 11, 2, 21, 15, 0, 0).getTime());

    // 3. Fire at 21:15 -> next fire should roll to 09:15 TOMORROW
    nowMs = (afterMorning ?? 0) + 1000;
    await scheduler.poll(nowMs);
    expect(firedAt).toHaveLength(2);
    const afterEvening = repo.getState("multi-window", "dev-a")?.nextFireAt;
    expect(afterEvening).toBe(new Date(2026, 11, 3, 9, 15, 0, 0).getTime());
    db.close();
  });
});
