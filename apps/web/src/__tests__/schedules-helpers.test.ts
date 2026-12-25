import { describe, expect, it } from "vitest";
import type { ScriptListItem } from "../lib/api/client.js";
import type { FleetDeviceItem } from "../lib/api/types.js";
import type { TranslateFn } from "../lib/i18n/index.js";
import {
  addMinutesHHMM,
  formatCompactNextFire,
  formatCompactNextFireRange,
  formatPatrolNextRun,
  formatPatrolNextRunParts,
  groupPatrolsByTarget,
  groupScheduleSteps,
  parseMinutesHHMM,
  resolvePatrolAutoStatus,
  type ScriptTargetOption,
  sortPatrolsByUrgency,
  splitPatrolTaskTitle,
  suggestNextTime,
  suggestNextWindow,
} from "../pages/schedules/helpers.js";

describe("schedules/helpers time arithmetic and suggestion", () => {
  it("parses valid HH:MM strings with trimming and rejects invalid inputs", () => {
    expect(parseMinutesHHMM("00:00")).toBe(0);
    expect(parseMinutesHHMM(" 09:30 ")).toBe(570);
    expect(parseMinutesHHMM("23:59")).toBe(1439);
    expect(parseMinutesHHMM("24:00")).toBeNull();
    expect(parseMinutesHHMM("9:30")).toBeNull();
    expect(parseMinutesHHMM("12:60")).toBeNull();
  });

  it("adds positive and negative minutes with 24h wraparound", () => {
    expect(addMinutesHHMM("09:00", 30)).toBe("09:30");
    expect(addMinutesHHMM("23:45", 30)).toBe("00:15");
    expect(addMinutesHHMM("00:15", -30)).toBe("23:45");
    expect(addMinutesHHMM("invalid", 30)).toBe("09:30");
  });

  it("suggests sensible next times following step cadence and avoids collisions", () => {
    expect(suggestNextTime([])).toBe("09:00");
    expect(suggestNextTime(["09:00"])).toBe("21:00");
    expect(suggestNextTime([" 09:00 "])).toBe("21:00");
    expect(suggestNextTime(["08:00", "10:00"])).toBe("12:00");

    // Collides on diff (60m -> 10:00), 240m (13:00), 60m (10:00), 30m (09:30) -> scans forward to 10:30
    expect(suggestNextTime(["09:30", "10:00", "13:00", "08:00", "09:00"])).toBe("10:30");
  });

  it("suggests next time window preserving previous window duration", () => {
    expect(suggestNextWindow([])).toEqual({ start: "09:00", end: "09:30" });
    expect(suggestNextWindow([{ start: "09:00", end: "09:45" }])).toEqual({
      start: "21:00",
      end: "21:45",
    });
    expect(
      suggestNextWindow([
        { start: "08:00", end: "09:00" },
        { start: "10:00", end: "11:00" },
      ]),
    ).toEqual({
      start: "12:00",
      end: "13:00",
    });
  });

  it("groups consecutive steps from the same script package without losing standalone steps", () => {
    const options: ScriptTargetOption[] = [
      {
        id: "script:suite:a",
        label: "Suite · Task A",
        shortLabel: "Task A",
        groupKey: "pkg:suite",
        groupTitle: "Suite",
        appKey: "app1",
        appLabel: "App 1",
      },
      {
        id: "script:suite:b",
        label: "Suite · Task B",
        shortLabel: "Task B",
        groupKey: "pkg:suite",
        groupTitle: "Suite",
        appKey: "app1",
        appLabel: "App 1",
      },
      {
        id: "script:solo",
        label: "Solo Script",
        shortLabel: "Solo Script",
        groupKey: "app:other",
        groupTitle: "Other",
        appKey: "other",
        appLabel: "Other",
      },
    ];
    const map = new Map(options.map((o) => [o.id, o]));

    expect(groupScheduleSteps(["script:suite:a", "script:suite:b", "script:solo"], map)).toEqual([
      { kind: "group", groupTitle: "Suite", items: ["Task A", "Task B"] },
      { kind: "single", label: "Solo Script" },
    ]);

    expect(groupScheduleSteps(["script:suite:a"], map)).toEqual([
      { kind: "single", label: "Suite · Task A" },
    ]);
  });

  it("formats next fire timestamps into compact relative or date-time strings", () => {
    const t = ((key: string, params?: Record<string, string | number>) => {
      if (key === "schedules.nextFireSoon") return "Soon";
      if (key === "schedules.nextFireInMin") return `in ${params?.mins}m`;
      if (key === "schedules.nextFireToday") return `Today ${params?.time}`;
      if (key === "schedules.nextFireTomorrow") return `Tomorrow ${params?.time}`;
      return key;
    }) as TranslateFn;

    const now = new Date(2026, 11, 17, 10, 0, 0).getTime();
    expect(formatCompactNextFire(now + 30_000, t, now)).toBe("Soon");
    expect(formatCompactNextFire(now + 25 * 60_000, t, now)).toBe("in 25m");
    expect(formatCompactNextFire(new Date(2026, 11, 17, 15, 5, 0).getTime(), t, now)).toBe(
      "Today 15:05",
    );
    expect(formatCompactNextFire(new Date(2026, 11, 18, 9, 2, 0).getTime(), t, now)).toBe(
      "Tomorrow 09:02",
    );
    expect(formatCompactNextFire(new Date(2026, 11, 20, 9, 2, 0).getTime(), t, now)).toBe(
      "12/20 09:02",
    );
    expect(formatCompactNextFire(new Date(2027, 0, 2, 8, 30, 0).getTime(), t, now)).toBe(
      "2027/01/02 08:30",
    );
  });

  it("resolves auto-patrol status across global switch, script binding, and device state", () => {
    const headlessScript = {
      scriptId: "demo.checkin",
      name: "Demo Checkin",
      enabled: true,
      triggerMode: "cooldown",
      targetDevices: ["headless:default"],
    } as unknown as ScriptListItem;
    const unboundScript = {
      scriptId: "demo.manual",
      name: "Demo Manual",
      enabled: true,
      triggerMode: "cooldown",
      targetDevices: [],
    } as unknown as ScriptListItem;
    const scriptMap = new Map<string, ScriptListItem>([
      [headlessScript.scriptId, headlessScript],
      [unboundScript.scriptId, unboundScript],
    ]);
    const deviceMap = new Map<string, FleetDeviceItem>([
      ["dev-1", { deviceId: "dev-1", name: "Phone 1", enabled: true } as FleetDeviceItem],
    ]);

    expect(
      resolvePatrolAutoStatus(
        { targetKind: "headless", targetId: "headless:default", activityId: "script:demo.checkin" },
        { patrolEnabled: false, scriptMap, deviceMap },
      ),
    ).toBe("global-off");

    expect(
      resolvePatrolAutoStatus(
        { targetKind: "headless", targetId: "headless:default", activityId: "script:demo.checkin" },
        { patrolEnabled: true, scriptMap, deviceMap },
      ),
    ).toBe("auto");

    expect(
      resolvePatrolAutoStatus(
        { targetKind: "headless", targetId: "headless:default", activityId: "script:demo.manual" },
        { patrolEnabled: true, scriptMap, deviceMap },
      ),
    ).toBe("manual-only");
  });

  it("formats patrol next run text differently when auto patrol is off or manual-only", () => {
    const t = ((key: string, params?: Record<string, string | number>) => {
      if (key === "schedules.remaining.due") return "Due (awaiting schedule)";
      if (key === "schedules.remaining.dueGlobalOff") return "Due (auto patrol off)";
      if (key === "schedules.remaining.dueManualOnly") return "Due (manual only)";
      if (key === "schedules.remaining.min") return `${params?.mins} min left (${params?.time})`;
      if (key === "schedules.patrolGlobalOffHint") return "GLOBAL_OFF_HINT";
      if (key === "schedules.patrolManualOnlyHint") return "MANUAL_ONLY_HINT";
      return key;
    }) as TranslateFn;
    const fmt = () => "10:30";
    const now = 1_700_000_000_000;

    expect(formatPatrolNextRun(now - 10_000, "auto", fmt, t, now)).toEqual({
      text: "Due (awaiting schedule)",
    });
    expect(formatPatrolNextRun(now - 10_000, "global-off", fmt, t, now)).toEqual({
      text: "Due (auto patrol off)",
      title: "GLOBAL_OFF_HINT",
    });
    expect(formatPatrolNextRun(now - 10_000, "manual-only", fmt, t, now)).toEqual({
      text: "Due (manual only)",
      title: "MANUAL_ONLY_HINT",
    });
    expect(formatPatrolNextRun(now + 10 * 60_000, "global-off", fmt, t, now)).toEqual({
      text: "10 min left (10:30)",
      title: "GLOBAL_OFF_HINT",
    });
  });

  it("formats suspended patrol states and failure backoff hints", () => {
    const t = ((key: string, params?: Record<string, string | number>) => {
      if (key === "schedules.remaining.suspendedEnv") return "Paused (credential expired)";
      if (key === "schedules.remaining.suspendedEnvHint") return "ENV_HINT";
      if (key === "schedules.remaining.suspendedCircuit") return "Paused (consecutive failures)";
      if (key === "schedules.remaining.suspendedCircuitHint")
        return `CIRCUIT_HINT_${params?.count}`;
      if (key === "schedules.remaining.backoffHint") return `BACKOFF_${params?.count}`;
      if (key === "schedules.remaining.min") return `${params?.mins} min left (${params?.time})`;
      return key;
    }) as TranslateFn;
    const fmt = () => "10:30";
    const now = 1_700_000_000_000;

    expect(
      formatPatrolNextRun(undefined, "auto", fmt, t, now, {
        state: "suspended",
        suspendedReason: "env_expired",
        failStreak: 1,
      }),
    ).toEqual({
      text: "Paused (credential expired)",
      title: "ENV_HINT",
    });

    expect(
      formatPatrolNextRun(undefined, "auto", fmt, t, now, {
        state: "suspended",
        suspendedReason: "circuit_open",
        failStreak: 3,
      }),
    ).toEqual({
      text: "Paused (consecutive failures)",
      title: "CIRCUIT_HINT_3",
    });

    expect(
      formatPatrolNextRun(now + 4 * 60_000, "auto", fmt, t, now, {
        state: "blocked",
        failStreak: 2,
      }),
    ).toEqual({
      text: "4 min left (10:30)",
      title: "BACKOFF_2",
    });
  });

  it("formats multi-device next-fire ranges compactly", () => {
    const t = ((key: string, params?: Record<string, string | number>) => {
      if (key === "schedules.nextFireSoon") return "Soon";
      if (key === "schedules.nextFireInMin") return `in ${params?.mins}m`;
      if (key === "schedules.nextFireToday") return `Today ${params?.time}`;
      if (key === "schedules.nextFireTomorrow") return `Tomorrow ${params?.time}`;
      return key;
    }) as unknown as TranslateFn;

    const now = new Date(2026, 11, 21, 10, 0, 0).getTime();
    const tomorrow0903 = new Date(2026, 11, 22, 9, 3, 10).getTime();
    const tomorrow0903b = new Date(2026, 11, 22, 9, 3, 45).getTime();
    const tomorrow0905 = new Date(2026, 11, 22, 9, 5, 0).getTime();
    const today2358 = new Date(2026, 11, 21, 23, 58, 0).getTime();
    const tomorrow0002 = new Date(2026, 11, 22, 0, 2, 0).getTime();
    const in10m = now + 10 * 60_000;
    const in14m = now + 14 * 60_000;

    expect(formatCompactNextFireRange(tomorrow0903, tomorrow0903b, t, now)).toBe("Tomorrow 09:03");
    expect(formatCompactNextFireRange(tomorrow0903, tomorrow0905, t, now)).toBe(
      "Tomorrow 09:03–09:05",
    );
    expect(formatCompactNextFireRange(today2358, tomorrow0002, t, now)).toBe(
      "Today 23:58 – Tomorrow 00:02",
    );
    expect(formatCompactNextFireRange(in10m, in14m, t, now)).toBe("in 10m – in 14m");
  });

  it("splits suite patrol titles and sorts/groups patrols by target and urgency", () => {
    const options: ScriptTargetOption[] = [
      {
        id: "script:suite:job-patrol",
        label: "Sample App · Task Suite · Job Patrol",
        shortLabel: "Job Patrol",
        groupKey: "pkg:suite",
        groupTitle: "Sample App · Task Suite",
        appKey: "sample-app",
        appLabel: "Sample App",
      },
      {
        id: "script:solo",
        label: "Health Check",
        shortLabel: "Health Check",
        groupKey: "app:other",
        groupTitle: "General Scripts",
        appKey: "other",
        appLabel: "General Scripts",
      },
    ];
    const optMap = new Map(options.map((o) => [o.id, o]));
    expect(splitPatrolTaskTitle("script:suite:job-patrol", optMap)).toEqual({
      title: "Job Patrol",
      suite: "Sample App · Task Suite",
    });
    expect(splitPatrolTaskTitle("script:solo", optMap)).toEqual({
      title: "Health Check",
    });

    const now = 1_700_000_000_000;
    const base = { reason: "", failStreak: 0, dayKey: "2026-12-25" };
    const patrols = [
      {
        ...base,
        targetKind: "headless" as const,
        targetId: "headless:default",
        activityId: "script:solo",
        state: "waiting" as const,
        nextRunAt: now + 3_600_000,
      },
      {
        ...base,
        targetKind: "device" as const,
        targetId: "dev-1",
        activityId: "script:suite:daily-patrol",
        state: "waiting" as const,
        nextRunAt: now + 6 * 3_600_000,
      },
      {
        ...base,
        targetKind: "device" as const,
        targetId: "dev-1",
        activityId: "script:suite:job-patrol",
        state: "waiting" as const,
        nextRunAt: now + 13 * 60_000,
      },
      {
        ...base,
        targetKind: "device" as const,
        targetId: "dev-2",
        activityId: "script:suite:sync-patrol",
        state: "suspended" as const,
        nextRunAt: 0,
      },
    ];

    const sorted = sortPatrolsByUrgency(patrols, now);
    expect(sorted.map((p) => p.activityId)).toEqual([
      "script:suite:sync-patrol",
      "script:suite:job-patrol",
      "script:solo",
      "script:suite:daily-patrol",
    ]);

    const groups = groupPatrolsByTarget(patrols, {
      deviceNameMap: new Map([
        ["dev-1", "Phone A"],
        ["dev-2", "Tablet B"],
      ]),
      headlessLabel: "Headless",
      nowMs: now,
    });
    expect(groups.map((g) => g.targetName)).toEqual(["Tablet B", "Phone A", "Headless"]);
    expect(groups[0]?.alertCount).toBe(1);
    expect(groups[1]?.items.map((i) => i.activityId)).toEqual([
      "script:suite:job-patrol",
      "script:suite:daily-patrol",
    ]);
  });

  it("formats patrol next run into two-tier parts with soon tone under 30 minutes", () => {
    const t = ((key: string, params?: Record<string, string | number>) => {
      if (key === "schedules.remaining.minShort") return `in ${params?.mins}m`;
      if (key === "schedules.remaining.hourShort") return `in ${params?.hours}h`;
      if (key === "schedules.remaining.hourMinShort")
        return `in ${params?.hours}h ${params?.mins}m`;
      if (key === "schedules.remaining.dayShort") return `in ${params?.days}d`;
      if (key === "schedules.remaining.dayHourShort")
        return `in ${params?.days}d ${params?.hours}h`;
      if (key === "schedules.remaining.dueShort") return "Due";
      if (key === "schedules.remaining.dueAutoSub") return "Queued";
      if (key === "schedules.remaining.dueGlobalOffSub") return "Auto-patrol paused";
      if (key === "schedules.remaining.dueManualOnlySub") return "Auto-patrol off";
      if (key === "schedules.patrolManualOnlyHint") return "MANUAL_HINT";
      return key;
    }) as TranslateFn;
    const now = new Date(2026, 11, 25, 13, 48, 0).getTime();
    const soon = new Date(2026, 11, 25, 14, 1, 29).getTime();
    const later = new Date(2026, 11, 25, 20, 0, 21).getTime();
    const exactHour = new Date(2026, 11, 25, 15, 48, 0).getTime();

    expect(formatPatrolNextRunParts(soon, "auto", () => "14:01:29", t, now)).toEqual({
      primary: "in 13m",
      secondary: "14:01:29",
      title: "14:01:29",
      tone: "soon",
    });
    expect(formatPatrolNextRunParts(later, "auto", () => "20:00:21", t, now)).toEqual({
      primary: "in 6h 12m",
      secondary: "20:00:21",
      title: "20:00:21",
      tone: "muted",
    });
    expect(formatPatrolNextRunParts(exactHour, "auto", () => "15:48:00", t, now)).toEqual({
      primary: "in 2h",
      secondary: "15:48:00",
      title: "15:48:00",
      tone: "muted",
    });
    expect(formatPatrolNextRunParts(now - 5_000, "manual-only", () => "13:47:55", t, now)).toEqual({
      primary: "Due",
      secondary: "Auto-patrol off",
      title: "MANUAL_HINT",
      tone: "muted",
    });
  });
});
