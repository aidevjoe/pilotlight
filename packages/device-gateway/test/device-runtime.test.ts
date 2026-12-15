import {
  type DeviceAdapter,
  type Observation,
  type OcrBackend,
  type OcrRecognition,
  RunControl,
  RunStoppedError,
  type ScreenReaderContract,
  TaskTimeoutError,
  type TextNode,
} from "@pilot/contracts";
import { describe, expect, it } from "vitest";
import {
  AutomationSession,
  findAllNodes,
  findNode,
  HumanLike,
  looksOffline,
  mergeMissingOcrNodes,
  nearestTitle,
  parseUiHierarchy,
  readImageSize,
  readJpegSize,
  ScreenReader,
} from "../src/index.js";

function ocrResult(nodes: TextNode[]): OcrRecognition {
  return {
    nodes,
    unpositioned: [],
    warnings: [],
    engine: { provider: "native", mode: "device", platform: "android", name: "mock-ocr" },
  };
}

function makeMinimalJpeg(width: number, height: number): Uint8Array {
  const buf = Buffer.alloc(2 + 2 + 11 + 2);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xc0;
  buf.writeUInt16BE(11, 4);
  buf[6] = 8;
  buf.writeUInt16BE(height, 7);
  buf.writeUInt16BE(width, 9);
  buf[11] = 1;
  buf[15] = 0xff;
  buf[16] = 0xd9;
  return new Uint8Array(buf);
}

function makeMockDevice(overrides: Partial<DeviceAdapter> = {}): DeviceAdapter {
  return {
    name: "mock",
    deviceId: "dev-1",
    transportAddr: "127.0.0.1:5555",
    platform: "android",
    getDisplaySize: async () => ({ width: 1080, height: 2400 }),
    refreshDisplaySize: async () => ({ width: 1080, height: 2400 }),
    screenshot: async () => makeMinimalJpeg(1080, 2400),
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
    ...overrides,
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

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

describe("@pilot/device-gateway runtime (ScreenReader, HumanLike, AutomationSession)", () => {
  it("finds nodes, resolves nearest title, reads PNG/JPEG sizes, and detects offline errors", () => {
    const titleNode: TextNode = {
      text: "Item 60s (2/6)",
      bounds: [80, 420, 520, 470],
      source: "ocr",
      score: 0.98,
    };
    const actionNode: TextNode = {
      text: "Start",
      bounds: [780, 500, 960, 560],
      source: "ui",
      score: 1,
    };
    const obs = {
      width: 1080,
      height: 2400,
      packageName: "com.example.app",
      nodes: [titleNode, actionNode],
      source: "mixed" as const,
      capturedAt: Date.now(),
    };

    expect(findNode(obs, "  S t a r t ", { exact: true })).toEqual(actionNode);
    expect(findAllNodes(obs, "60s")).toHaveLength(1);
    expect(nearestTitle(obs.nodes, actionNode)).toBe("Item 60s (2/6)");

    const pngHeader = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000004380000092c0802000000",
      "hex",
    );
    expect(readImageSize(pngHeader)).toEqual({ width: 1080, height: 2348 });
    expect(readJpegSize(makeMinimalJpeg(1080, 2348))).toEqual({ width: 1080, height: 2348 });
    expect(readJpegSize(Uint8Array.from([1, 2, 3]))).toBeUndefined();
    expect(looksOffline(new Error("device offline: adb server killed"))).toBe(true);
    expect(looksOffline(new Error("target screen not confirmed"))).toBe(false);
  });

  it("filters oversized containers and preserves floating overlay OCR nodes", () => {
    const xml = `
      <hierarchy rotation="0">
        <node package="" text="RootContainer" bounds="[0,0][1080,2400]" />
        <node package="com.example.app" text="banner_thumb.jpg" bounds="[50,200][300,300]" />
        <node package="com.example.app" text="Start" content-desc="Action Button" resource-id="com.example.app:id/btn_go" class="android.widget.Button" clickable="true" bounds="[700,500][920,580]" />
      </hierarchy>
    `;
    const parsed = parseUiHierarchy(xml, 1080, 2400);
    expect(parsed.packageName).toBe("com.example.app");
    expect(parsed.nodes).toHaveLength(1);

    const uiNodes: TextNode[] = [
      { text: "12500", bounds: [100, 400, 300, 460], source: "ui", score: 1 },
    ];
    const ocrNodes: TextNode[] = [
      {
        text: "Bonus confirmation banner",
        bounds: [216, 420, 600, 490],
        source: "ocr",
        score: 0.96,
      },
      { text: "12500", bounds: [105, 405, 295, 455], source: "ocr", score: 0.99 },
    ];
    mergeMissingOcrNodes(ocrNodes, uiNodes);
    expect(uiNodes.map((n) => n.text)).toEqual(["12500", "Bonus confirmation banner"]);
  });

  it("maps ScreenReader sources, supports readPageAndVisual, minScore, and enforces readTimeoutMs", async () => {
    let dumps = 0;
    let ocrCalls = 0;
    let shots = 0;
    const ocr: OcrBackend = {
      name: "mock-ocr",
      recognize: async () => {
        ocrCalls += 1;
        return ocrResult([
          { text: "OCR node", bounds: [100, 600, 400, 660], source: "ocr", score: 0.9 },
        ]);
      },
    };
    const device = makeMockDevice({
      dumpHierarchy: async () => {
        dumps += 1;
        return '<hierarchy><node package="com.example.app" text="OnlyOne" bounds="[50,200][300,260]" /></hierarchy>';
      },
      screenshot: async () => {
        shots += 1;
        return makeMinimalJpeg(1080, 2400);
      },
    });
    const reader = new ScreenReader(device, ocr, { minUiNodes: 12 });

    const tree = await reader.read({ source: "tree" });
    expect(tree.source).toBe("ui");
    expect([dumps, shots, ocrCalls]).toEqual([1, 0, 0]);

    const ocrPath = await reader.read({ source: "ocr" });
    expect(ocrPath.source).toBe("ocr");
    expect([dumps, shots, ocrCalls]).toEqual([1, 1, 1]);

    const full = await reader.read({ source: "full" });
    expect(full.source).toBe("mixed");
    expect([dumps, shots, ocrCalls]).toEqual([2, 2, 2]);

    const timeoutReader = new ScreenReader(
      makeMockDevice({ dumpHierarchy: () => new Promise(() => {}) }),
      { name: "mock", recognize: async () => ocrResult([]) },
      { readTimeoutMs: 30 },
    );
    await expect(timeoutReader.read()).rejects.toBeInstanceOf(TaskTimeoutError);
  });

  it("computes HumanLike click bounds & bezier swipe and enforces AutomationSession settle & RunControl", async () => {
    const human = new HumanLike({ enabled: true, rng: createSeededRng(42) });
    const node: TextNode = {
      text: "Start",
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

    const uniformHuman = new HumanLike({
      enabled: true,
      config: { swipeJitterPx: 0, arcRatio: 0, steps: 6 },
    });
    const pts = uniformHuman.bezierSwipe(500, 1800, 500, 600);
    const deltas = pts.slice(1).map((p, i) => Math.abs(p[1] - (pts[i]?.[1] ?? 0)));
    expect(deltas[deltas.length - 1]).toBeGreaterThanOrEqual((deltas[0] ?? 0) - 10);

    let readCount = 0;
    const session = new AutomationSession({
      deviceId: "dev-1",
      runId: "r-settle",
      device: makeMockDevice(),
      screen: {
        read: async () => {
          readCount += 1;
          return readCount === 1 ? obsWithText(["Loading"]) : obsWithText(["Task list", "Start"]);
        },
      },
      sleepFn: async () => {},
    });
    const settled = await session.settle({ maxFrames: 10, maxWaitMs: 5_000 });
    expect(readCount).toBe(3);
    expect(settled.nodes.map((n) => n.text)).toEqual(["Task list", "Start"]);

    const control = new RunControl();
    control.stop("manual abort");
    const stoppedSession = new AutomationSession({
      deviceId: "dev-1",
      runId: "r-stop",
      device: makeMockDevice(),
      screen: makeFrameScreen([obsWithText(["ok"])]),
      control,
      sleepFn: async () => {},
    });
    await expect(stoppedSession.click(10, 20)).rejects.toBeInstanceOf(RunStoppedError);
  });
});
