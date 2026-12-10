import {
  type DeviceAdapter,
  type Observation,
  RunStoppedError,
  type ScreenReaderContract,
  type TextNode,
} from "@pilot/contracts";
import { describe, expect, it } from "vitest";
import {
  AutomationSession,
  HumanLike,
  RunControl,
  createSeededRng,
  planQueueOrder,
} from "../src/index.js";

function makeDummyDevice(): DeviceAdapter {
  return {
    name: "dummy",
    deviceId: "dev-1",
    transportAddr: "127.0.0.1:5555",
    platform: "android",
    getDisplaySize: async () => ({ width: 1080, height: 2400 }),
    refreshDisplaySize: async () => ({ width: 1080, height: 2400 }),
    screenshot: async () => new Uint8Array(),
    dumpHierarchy: async () => "",
    currentApp: async () => "com.example.app",
    click: async () => {},
    swipe: async () => {},
    swipePoints: async () => {},
    back: async () => {},
    pressKey: async () => {},
    startApp: async () => {},
    startUrl: async () => {},
    inputText: async () => {},
    close: async () => {},
  };
}

function makeFrameScreen(frames: Observation[]): ScreenReaderContract {
  let idx = 0;
  return {
    read: async () => {
      const item = frames[Math.min(idx, frames.length - 1)];
      idx += 1;
      if (!item) {
        throw new Error("no frames");
      }
      return item;
    },
  };
}

function obsWithText(texts: string[]): Observation {
  return {
    width: 1080,
    height: 2400,
    packageName: "com.example.app",
    nodes: texts.map((text, i) => ({
      text,
      bounds: [100, 200 + i * 80, 400, 260 + i * 80],
      source: "ui" as const,
      score: 1,
    })),
    source: "ui",
    capturedAt: Date.now(),
  };
}

describe("@pilot/core execution & AutomationSession", () => {
  it("computes HumanLike click bounds strictly inside node box and generates bezier swipe points", () => {
    const human = new HumanLike({ enabled: true, rng: createSeededRng("human-seed") });
    const node: TextNode = {
      text: "去完成",
      bounds: [700, 500, 900, 580],
      source: "ui",
      score: 1,
    };

    for (let i = 0; i < 20; i++) {
      const [x, y] = human.planClick(node);
      expect(x).toBeGreaterThanOrEqual(702);
      expect(x).toBeLessThanOrEqual(898);
      expect(y).toBeGreaterThanOrEqual(502);
      expect(y).toBeLessThanOrEqual(578);
    }

    const pts = human.bezierSwipe(500, 1800, 500, 600);
    expect(pts.length).toBe(7);
    expect(pts[0]?.[1]).toBeGreaterThan(1700);
    expect(pts[pts.length - 1]?.[1]).toBeLessThan(700);
  });

  it("bezierSwipe 匀速推进，末段不减速以保证 H5 fling 的抬手速度", () => {
    const human = new HumanLike({
      enabled: true,
      config: { swipeJitterPx: 0, arcRatio: 0, steps: 6 },
    });
    const pts = human.bezierSwipe(500, 1800, 500, 600);
    // 匀速：相邻点纵向位移应近似相等（200px/段），不能出现首尾慢中间快的缓动。
    const deltas = pts.slice(1).map((p, i) => Math.abs(p[1] - (pts[i]?.[1] ?? 0)));
    for (const d of deltas) {
      expect(d).toBeGreaterThanOrEqual(190);
      expect(d).toBeLessThanOrEqual(210);
    }
    // 末段位移必须与首段相当；smoothstep 时末段只有约 89px，会让 fling 失效。
    expect(deltas[deltas.length - 1]).toBeGreaterThanOrEqual((deltas[0] ?? 0) - 10);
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

  it("converges settle on two matching frames, enforces maxFrames, and respects RunControl stop", async () => {
    let readCount = 0;
    const screen: ScreenReaderContract = {
      read: async () => {
        readCount += 1;
        // Frame 1: loading, Frame 2 & 3: settled
        return readCount === 1 ? obsWithText(["加载中"]) : obsWithText(["任务列表", "去完成"]);
      },
    };
    const session = new AutomationSession({
      deviceId: "dev-1",
      runId: "r-settle",
      device: makeDummyDevice(),
      screen,
      sleepFn: async () => {},
    });

    const settled = await session.settle({ maxFrames: 10, maxWaitMs: 5_000 });
    expect(readCount).toBe(3);
    expect(settled.nodes.map((n) => n.text)).toEqual(["任务列表", "去完成"]);

    // Never stabilizes -> capped by maxFrames
    let changingCount = 0;
    const unstableSession = new AutomationSession({
      deviceId: "dev-1",
      runId: "r-maxframes",
      device: makeDummyDevice(),
      screen: {
        read: async () => obsWithText([`tick-${++changingCount}`]),
      },
      sleepFn: async () => {},
    });
    await unstableSession.settle({ maxFrames: 4, maxWaitMs: 10_000 });
    expect(changingCount).toBe(4);

    // RunControl stop
    const control = new RunControl();
    control.stop("手动中断");
    const stoppedSession = new AutomationSession({
      deviceId: "dev-1",
      runId: "r-stop",
      device: makeDummyDevice(),
      screen: makeFrameScreen([obsWithText(["ok"])]),
      control,
      sleepFn: async () => {},
    });
    await expect(stoppedSession.click(10, 20)).rejects.toBeInstanceOf(RunStoppedError);
  });

  it("pressKey skips the physical action under dry-run and forwards it otherwise", async () => {
    const pressed: string[] = [];
    const device = {
      ...makeDummyDevice(),
      pressKey: async (key: string) => {
        pressed.push(key);
      },
    };
    const drySession = new AutomationSession({
      deviceId: "dev-1",
      runId: "r-press-dry",
      device,
      screen: makeFrameScreen([obsWithText(["ok"])]),
      dryRun: true,
      sleepFn: async () => {},
    });
    await drySession.pressKey("return");
    expect(pressed).toEqual([]);

    const liveSession = new AutomationSession({
      deviceId: "dev-1",
      runId: "r-press-live",
      device,
      screen: makeFrameScreen([obsWithText(["ok"])]),
      sleepFn: async () => {},
    });
    await liveSession.pressKey("return");
    expect(pressed).toEqual(["return"]);
  });
});
