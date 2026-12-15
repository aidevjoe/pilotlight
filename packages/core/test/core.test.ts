import type { LogEvent } from "@pilot/contracts";
import { RunRepository, SqliteDatabase } from "@pilot/storage";
import { describe, expect, it } from "vitest";
import { planQueueOrder, TraceLogger, TypedEventBus } from "../src/index.js";

describe("@pilot/core", () => {
  it("emits 3-layer trace logs to both RunRepository and TypedEventBus", () => {
    const db = new SqliteDatabase(":memory:");
    const runRepo = new RunRepository(db);
    runRepo.createRun({
      runId: "run-001",
      targetKind: "device",
      targetId: "dev-1",
      runKind: "queue",
      label: "Test Run",
    });

    const bus = new TypedEventBus();
    const captured: LogEvent[] = [];
    bus.on("log", (evt) => captured.push(evt));

    const logger = new TraceLogger({
      runId: "run-001",
      targetKind: "device",
      targetId: "dev-1",
      runRepo,
      eventBus: bus,
    });
    logger.decide(
      "Return to com.android.systemui",
      "No prior screen should not write synthetic evidence",
      { x: 1 },
    );
    logger.recordScreenEvidence({
      packageName: "com.example.shop",
      source: "mixed",
      width: 1080,
      height: 2400,
      capturedAt: Date.now(),
      nodes: [{ text: "Primary Action", source: "ocr", bounds: [100, 200, 300, 260], score: 0.96 }],
    });
    logger.decide("Return to com.android.systemui", "Target entry visible on screen", {
      x: 500,
      y: 600,
    });
    logger.debug("Scan candidate nodes", { count: 4 });

    expect(captured).toHaveLength(3);
    expect(captured[1]).toMatchObject({
      level: "info",
      kind: "decision",
      message: "Return to com.android.systemui",
      reason: "Target entry visible on screen",
      frameSeq: 1,
    });
    expect(captured[1]?.screen).toBeUndefined();
    expect(captured[2]).toMatchObject({
      level: "debug",
      kind: "log",
      message: "Scan candidate nodes",
      frameSeq: 1,
    });

    const withoutEvidence = runRepo.queryEvents({
      runId: "run-001",
      includeDebug: true,
      includeEvidence: false,
    });
    expect(withoutEvidence).toHaveLength(3);
    expect(withoutEvidence[1]?.screen).toBeUndefined();
    expect(withoutEvidence[1]?.frameSeq).toBe(1);

    const nonDebug = runRepo.queryEvents({ runId: "run-001", levels: ["info", "warn", "error"] });
    expect(nonDebug).toHaveLength(2);

    const stored = runRepo.queryEvents({
      runId: "run-001",
      includeDebug: true,
      includeEvidence: true,
    });
    expect(stored).toHaveLength(3);
    expect(stored[0]?.screen).toBeUndefined();
    expect(stored[1]?.screen?.packageName).toBe("com.example.shop");
    expect(stored[1]?.screen?.nodes[0]?.text).toBe("Primary Action");
    expect(stored[2]?.level).toBe("debug");
    db.close();
  });

  it("keeps every non-blank evidence node and unpositioned text", () => {
    const db = new SqliteDatabase(":memory:");
    const runRepo = new RunRepository(db);
    runRepo.createRun({
      runId: "run-evidence",
      targetKind: "device",
      targetId: "dev-1",
      runKind: "queue",
      label: "Test Run",
    });
    const logger = new TraceLogger({
      runId: "run-evidence",
      targetKind: "device",
      targetId: "dev-1",
      runRepo,
    });
    const nodes = Array.from({ length: 60 }, (_, i) => ({
      text: i === 7 || i === 41 ? "   " : ` Node ${i} `,
      source: "ocr" as const,
      bounds: [i, 0, i + 1, 1] as const,
    }));
    logger.recordScreenEvidence({
      packageName: "com.example.app",
      source: "ocr",
      width: 1080,
      height: 2400,
      capturedAt: Date.now(),
      nodes,
      unpositionedText: [" Plain Text A ", "   ", "\t", "Plain Text B"],
    });
    logger.act("Click", "test");

    const stored = runRepo.queryEvents({ runId: "run-evidence", includeEvidence: true });
    const screen = stored[0]?.screen;
    expect(screen).toBeDefined();
    expect(screen?.nodes).toHaveLength(58);
    expect(screen?.nodes[0]?.text).toBe("Node 0");
    expect(screen?.nodes[57]?.text).toBe("Node 59");
    expect(screen?.nodeCount).toBe(58);
    expect(screen?.unpositionedText).toEqual(["Plain Text A", "Plain Text B"]);

    logger.invalidateScreenEvidence();
    logger.decide("Continue", "Logic decision before next screen read");
    const afterInvalidated = runRepo.queryEvents({ runId: "run-evidence", includeEvidence: true });
    expect(afterInvalidated).toHaveLength(2);
    expect(afterInvalidated[1]?.frameSeq).toBeUndefined();
    expect(afterInvalidated[1]?.screen).toBeUndefined();
    db.close();
  });

  it("plans queue order deterministically with seed and handles single-item degradation", () => {
    const steps = [
      { activityId: "a" },
      { activityId: "b" },
      { activityId: "c" },
      { activityId: "d" },
    ];
    expect(planQueueOrder(steps, { mode: "sequential" }).steps).toEqual(steps);

    const p1 = planQueueOrder(steps, { mode: "random", seed: "seed-42" });
    const p2 = planQueueOrder(steps, { mode: "random", seed: "seed-42" });
    expect(p1.steps).toEqual(p2.steps);
    expect(p1.steps).toHaveLength(4);
    expect(p1.note).toContain("seed seed-42");

    const single = planQueueOrder([{ activityId: "only" }], { mode: "random" });
    expect(single.mode).toBe("sequential");
    expect(single.note).toContain("running in order");
  });

  it("keeps broadcasting to remaining listeners when one listener throws", () => {
    const bus = new TypedEventBus();
    const seen: number[] = [];
    bus.on("run:updated", () => {
      seen.push(1);
      throw new Error("listener boom");
    });
    bus.on("run:updated", () => seen.push(2));

    expect(() =>
      bus.emit("run:updated", {
        runId: "run-1",
        targetKind: "device",
        targetId: "dev-1",
        status: "success",
      }),
    ).not.toThrow();
    expect(seen).toEqual([1, 2]);
  });

  it("persists screen frames lazily once per frameSeq and honors minLevel while exempting lifecycle", () => {
    const db = new SqliteDatabase(":memory:");
    const runRepo = new RunRepository(db);
    runRepo.createRun({
      runId: "run-lazy",
      targetKind: "device",
      targetId: "dev-1",
      runKind: "script",
      label: "lazy",
    });
    const logger = new TraceLogger({
      runId: "run-lazy",
      targetKind: "device",
      targetId: "dev-1",
      runRepo,
    });

    const countFrames = () =>
      Number(
        (
          db.raw
            .prepare("SELECT COUNT(*) AS c FROM run_screen_frames WHERE run_id = 'run-lazy'")
            .get() as { c: number }
        ).c,
      );

    // Recording screen evidence alone does not write a frame row until referenced by an event.
    logger.recordScreenEvidence({
      packageName: "com.demo.one",
      source: "ocr",
      width: 1080,
      height: 2400,
      capturedAt: Date.now(),
      nodes: [{ text: "Frame 1", source: "ocr", bounds: [0, 0, 10, 10] }],
    });
    expect(countFrames()).toBe(0);

    // Multiple events referencing the same frame persist only a single frame row.
    logger.decide("Action 1", "Reason 1");
    logger.act("Click 1", "Reason 2");
    logger.debug("Debug 1");
    expect(countFrames()).toBe(1);

    // A second frame is persisted once when referenced.
    logger.recordScreenEvidence({
      packageName: "com.demo.two",
      source: "ui",
      width: 1080,
      height: 2400,
      capturedAt: Date.now(),
      nodes: [{ text: "Frame 2", source: "ui", bounds: [0, 0, 20, 20] }],
    });
    logger.error("Unexpected error");
    expect(countFrames()).toBe(2);

    // minLevel filters debug/info but never drops lifecycle events.
    runRepo.createRun({
      runId: "run-min-level",
      targetKind: "headless",
      targetId: "headless:default",
      runKind: "script",
      label: "min-level",
    });
    const strictLogger = new TraceLogger({
      runId: "run-min-level",
      targetKind: "headless",
      targetId: "headless:default",
      runRepo,
      minLevel: "warn",
    });
    strictLogger.debug("dropped debug");
    strictLogger.info("dropped info");
    strictLogger.console("info", "dropped console info");
    strictLogger.step("info", "dropped step info");
    strictLogger.lifecycle("info", "kept lifecycle");
    strictLogger.warn("kept warn");
    strictLogger.console("error", "kept console error");
    strictLogger.step("error", "kept step error", { durationMs: 12 }, { step: "login" });

    const kept = runRepo.queryEvents({ runId: "run-min-level" });
    expect(kept.map((e) => `${e.level}:${e.kind}:${e.message}`)).toEqual([
      "info:lifecycle:kept lifecycle",
      "warn:log:kept warn",
      "error:console:kept console error",
      "error:step:kept step error",
    ]);
    expect(kept[3]?.step).toBe("login");
    db.close();
  });
});
