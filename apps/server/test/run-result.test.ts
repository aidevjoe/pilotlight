import { describe, expect, it } from "vitest";
import {
  buildPatrolFinishedNotification,
  buildQueueFinishedNotification,
  buildScriptFinishedNotification,
} from "../src/execution/run-notifications.js";
import { aggregateStepSummaries, extractScriptSummary } from "../src/execution/run-result.js";

describe("run-result single source of truth & finished notifications", () => {
  it("extracts summary first and falls back to reason", () => {
    expect(extractScriptSummary({ summary: "  Signed in (+50 pts) ", reason: "done" })).toBe(
      "Signed in (+50 pts)",
    );
    expect(extractScriptSummary({ summary: "   ", reason: "cooling down" })).toBe("cooling down");
    expect(extractScriptSummary({ reason: "reason only" })).toBe("reason only");
    expect(extractScriptSummary({})).toBeUndefined();
    expect(extractScriptSummary(null)).toBeUndefined();
    expect(extractScriptSummary(["a"])).toBeUndefined();
  });

  it("aggregates single-step and multi-step summaries cleanly", () => {
    expect(aggregateStepSummaries([{ label: "Check-in", summary: "OK +50" }])).toBe("OK +50");
    expect(
      aggregateStepSummaries([
        { label: "Check-in", summary: "OK +50" },
        { label: "Empty step" },
        { label: "Patrol", summary: "Balance 1280" },
      ]),
    ).toBe("Check-in: OK +50 · Patrol: Balance 1280");
    expect(aggregateStepSummaries([{ label: "Empty" }])).toBeUndefined();
  });

  it("prefers summaryText over raw outputBrief in finished notifications and exposes metadata.summary", () => {
    const target = { kind: "headless" as const, id: "headless:default", name: "Headless" };

    const scriptEvt = buildScriptFinishedNotification({
      locale: "en-US",
      target,
      runId: "run-1",
      runLabel: "Daily Check-in",
      displayName: "Daily Check-in",
      scriptId: "demo.checkin",
      durationMs: 1200,
      summaryText: "2/2 accounts checked in (+100 pts)",
      output: { credits_gained: 100, ok_count: 2 },
    });
    expect(scriptEvt.body).toContain("Result: 2/2 accounts checked in (+100 pts)");
    expect(scriptEvt.body).not.toContain("credits_gained");
    expect(scriptEvt.metadata?.summary).toBe("2/2 accounts checked in (+100 pts)");
    expect((scriptEvt.metadata?.run as Record<string, unknown>)?.summary).toBe(
      "2/2 accounts checked in (+100 pts)",
    );

    // Without summaryText, falls back to outputBrief
    const fallbackEvt = buildScriptFinishedNotification({
      locale: "en-US",
      target,
      runId: "run-2",
      runLabel: "Daily Check-in",
      displayName: "Daily Check-in",
      scriptId: "demo.checkin",
      durationMs: 800,
      output: { credits_gained: 50 },
    });
    expect(fallbackEvt.body).toContain("Output: credits_gained: 50");
    expect(fallbackEvt.metadata?.summary).toBeUndefined();

    // Patrol finished notification uses summaryText cleanly without KV noise
    const patrolEvt = buildPatrolFinishedNotification({
      locale: "en-US",
      target,
      runId: "run-3",
      runLabel: "Patrol Task",
      checkedCount: 1,
      claimedCount: 1,
      durationMs: 1500,
      summaryText: "Claimed reward, next run in 4h",
      output: { result: "OK", credits_gained: 10 },
    });
    expect(patrolEvt.body).toContain("Summary: Claimed reward, next run in 4h");
    expect(patrolEvt.body).not.toContain("credits_gained");
    expect(patrolEvt.metadata?.summary).toBe("Claimed reward, next run in 4h");

    // Queue finished notification uses summaryText cleanly without KV noise
    const queueEvt = buildQueueFinishedNotification({
      locale: "en-US",
      target,
      runId: "run-4",
      runLabel: "Morning Queue",
      completedCount: 2,
      totalSteps: 2,
      durationMs: 3000,
      summaryText: "Check-in: +50 · Patrol: OK",
      output: { step_count: 2 },
    });
    expect(queueEvt.body).toContain("Summary: Check-in: +50 · Patrol: OK");
    expect(queueEvt.body).not.toContain("step_count");
    expect(queueEvt.metadata?.summary).toBe("Check-in: +50 · Patrol: OK");
  });
});
