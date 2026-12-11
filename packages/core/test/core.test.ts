import { RunRepository, SqliteDatabase } from "@pilot/storage";
import { describe, expect, it } from "vitest";
import { TraceLogger, TypedEventBus, planQueueOrder } from "../src/index.js";

describe("@pilot/core", () => {
  it("emits 3-layer trace logs to both RunRepository and TypedEventBus", () => {
    const db = new SqliteDatabase(":memory:");
    const runRepo = new RunRepository(db);
    runRepo.createRun({
      runId: "run-001",
      targetKind: "device",
      targetId: "dev-1",
      runKind: "queue",
      label: "测试",
    });

    const bus = new TypedEventBus();
    const captured: string[] = [];
    bus.on("log", (evt) => captured.push(evt.line));

    const logger = new TraceLogger({
      runId: "run-001",
      targetKind: "device",
      targetId: "dev-1",
      runRepo,
      eventBus: bus,
    });
    logger.decide("回到 com.android.systemui", "没有前置画面时不应写入伪造证据", { x: 1 });
    logger.recordScreenEvidence({
      packageName: "com.example.shop",
      source: "mixed",
      width: 1080,
      height: 2400,
      capturedAt: Date.now(),
      nodes: [{ text: "立即签到", source: "ocr", bounds: [100, 200, 300, 260], score: 0.96 }],
    });
    logger.decide("回到 com.android.systemui", "页面存在签到入口", { x: 500, y: 600 });
    logger.debug("候选节点扫描", { count: 4 });

    expect(captured).toHaveLength(3);
    expect(captured[1]).toContain("ℹ️ · Decision: 回到 System UI | reason: 页面存在签到入口");
    expect(captured[2]).toContain("🔍 · 候选节点扫描");

    const defaultVisible = runRepo.queryEvents({ runId: "run-001", includeMachine: false });
    expect(defaultVisible).toHaveLength(2);
    const stored = runRepo.queryEvents({ runId: "run-001", includeMachine: true });
    expect(stored).toHaveLength(3);
    expect(stored[0]?.machine).toBeUndefined();
    const screenEv = stored[1]?.machine?.screen as {
      packageName: string;
      source: string;
      nodes: Array<{ text: string; source: string }>;
    };
    expect(screenEv.packageName).toBe("com.example.shop");
    expect(screenEv.nodes[0]?.text).toBe("立即签到");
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
      label: "测试",
    });
    const logger = new TraceLogger({
      runId: "run-evidence",
      targetKind: "device",
      targetId: "dev-1",
      runRepo,
    });
    const nodes = Array.from({ length: 60 }, (_, i) => ({
      text: i === 7 || i === 41 ? "   " : ` 节点 ${i} `,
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
      unpositionedText: [" 纯文本 A ", "   ", "\t", "纯文本 B"],
    });
    logger.act("点击", "测试");

    const stored = runRepo.queryEvents({ runId: "run-evidence", includeMachine: true });
    const screen = stored[0]?.machine?.screen as {
      nodeCount: number;
      nodes: Array<{ text: string }>;
      unpositionedText?: string[];
      truncated?: boolean;
    };
    expect(screen.nodes).toHaveLength(58);
    expect(screen.nodes[0]?.text).toBe("节点 0");
    expect(screen.nodes[57]?.text).toBe("节点 59");
    expect(screen.nodeCount).toBe(58);
    expect(screen.unpositionedText).toEqual(["纯文本 A", "纯文本 B"]);
    expect(screen.truncated).toBeUndefined();

    logger.invalidateScreenEvidence();
    logger.decide("继续", "未重新读屏前的纯逻辑判断");
    const afterInvalidated = runRepo.queryEvents({ runId: "run-evidence", includeMachine: true });
    expect(afterInvalidated).toHaveLength(2);
    expect(afterInvalidated[1]?.machine?.screen).toBeUndefined();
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
});
