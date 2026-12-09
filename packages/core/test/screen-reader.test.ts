import {
  type DeviceAdapter,
  type OcrBackend,
  type OcrRecognition,
  TaskTimeoutError,
  type TextNode,
} from "@pilot/contracts";
import { describe, expect, it } from "vitest";
import {
  ScreenReader,
  mergeMissingOcrNodes,
  parseUiHierarchy,
  readJpegSize,
} from "../src/index.js";

/** 测试用统一识别结果：默认无坐标警告，便于断言降级行为。 */
function ocrResult(nodes: TextNode[]): OcrRecognition {
  return {
    nodes,
    unpositioned: [],
    warnings: [],
    engine: { provider: "native", mode: "device", platform: "android", name: "mock-ocr" },
  };
}

function makeMinimalJpeg(width: number, height: number): Uint8Array {
  // SOI + SOF0(len=11, precision=8, height, width, components=1) + EOI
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
    startApp: async () => {},
    startUrl: async () => {},
    inputText: async () => {},
    close: async () => {},
    ...overrides,
  };
}

describe("@pilot/core ScreenReader", () => {
  it("parses JPEG SOF0 dimensions cleanly", () => {
    const jpeg = makeMinimalJpeg(1080, 2348);
    expect(readJpegSize(jpeg)).toEqual({ width: 1080, height: 2348 });
    expect(readJpegSize(Uint8Array.from([1, 2, 3]))).toBeUndefined();
  });

  it("filters oversized containers and asset URL noise while preserving node attributes", () => {
    const xml = `
      <hierarchy rotation="0">
        <node package="" text="RootContainer" bounds="[0,0][1080,2400]" />
        <node package="com.example.app" text="banner_thumb.jpg" bounds="[50,200][300,300]" />
        <node package="com.example.app" text="去完成" content-desc="任务按钮" resource-id="com.example.app:id/btn_go" class="android.widget.Button" clickable="true" bounds="[700,500][920,580]" />
      </hierarchy>
    `;
    const parsed = parseUiHierarchy(xml, 1080, 2400);
    expect(parsed.packageName).toBe("com.example.app");
    expect(parsed.nodes).toHaveLength(1);
    expect(parsed.nodes[0]).toMatchObject({
      text: "去完成",
      resourceId: "com.example.app:id/btn_go",
      className: "android.widget.Button",
      contentDesc: "任务按钮",
      clickable: true,
    });
  });

  it("preserves floating overlay OCR nodes under 60% overlap threshold", () => {
    const uiNodes: TextNode[] = [
      { text: "12500", bounds: [100, 400, 300, 460], source: "ui", score: 1 },
    ];
    const ocrNodes: TextNode[] = [
      // Minor edge overlap (< 60% of OCR node area): must be kept
      { text: "恭喜额外获得奖励", bounds: [216, 420, 600, 490], source: "ocr", score: 0.96 },
      // Covered > 80%: deduplicated
      { text: "12500", bounds: [105, 405, 295, 455], source: "ocr", score: 0.99 },
    ];

    mergeMissingOcrNodes(ocrNodes, uiNodes);
    expect(uiNodes.map((n) => n.text)).toEqual(["12500", "恭喜额外获得奖励"]);
  });

  it("skips OCR in auto mode when UI nodes exceed minUiNodes, and falls back to OCR otherwise", async () => {
    let ocrCalls = 0;
    const ocr: OcrBackend = {
      name: "mock-ocr",
      recognize: async () => {
        ocrCalls += 1;
        return ocrResult([
          { text: "OCR补充节点", bounds: [100, 600, 400, 660], source: "ocr", score: 0.9 },
        ]);
      },
    };

    const richXml = `<hierarchy>${Array.from({ length: 14 }, (_, i) => {
      const y = 200 + i * 100;
      return `<node package="com.example.app" text="Item-${i}" bounds="[50,${y}][300,${y + 60}]" />`;
    }).join("")}</hierarchy>`;

    const reader = new ScreenReader(makeMockDevice({ dumpHierarchy: async () => richXml }), ocr, {
      minUiNodes: 12,
    });

    const autoObs = await reader.read();
    expect(autoObs.source).toBe("ui");
    expect(autoObs.nodes).toHaveLength(14);
    expect(ocrCalls).toBe(0);

    // Sparse UI triggers OCR
    const sparseReader = new ScreenReader(
      makeMockDevice({
        dumpHierarchy: async () =>
          '<hierarchy><node package="com.example.app" text="OnlyOne" bounds="[50,200][300,260]" /></hierarchy>',
      }),
      ocr,
      { minUiNodes: 12 },
    );
    const sparseObs = await sparseReader.read();
    expect(sparseObs.source).toBe("ocr");
    expect(sparseObs.nodes.map((n) => n.text)).toEqual(["OnlyOne", "OCR补充节点"]);
    expect(ocrCalls).toBe(1);
  });

  it("maps each source to exactly one data path (tree never OCRs, ocr never dumps)", async () => {
    let dumps = 0;
    let ocrCalls = 0;
    let shots = 0;
    const ocr: OcrBackend = {
      name: "mock-ocr",
      recognize: async () => {
        ocrCalls += 1;
        return ocrResult([
          { text: "OCR节点", bounds: [100, 600, 400, 660], source: "ocr", score: 0.9 },
        ]);
      },
    };
    // 稀疏页面：auto 会补 OCR，tree 不能补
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
    expect(tree.nodes.map((n) => n.text)).toEqual(["OnlyOne"]);
    expect([dumps, shots, ocrCalls]).toEqual([1, 0, 0]);

    const ocrPath = await reader.read({ source: "ocr" });
    expect(ocrPath.source).toBe("ocr");
    expect(ocrPath.nodes.map((n) => n.text)).toEqual(["OCR节点"]);
    expect([dumps, shots, ocrCalls]).toEqual([1, 1, 1]);

    const full = await reader.read({ source: "full" });
    expect(full.source).toBe("mixed");
    expect([dumps, shots, ocrCalls]).toEqual([2, 2, 2]);

    // auto 在稀疏页面上补 OCR（与 tree 的差别就在这一条）
    const auto = await reader.read({ source: "auto" });
    expect(auto.nodes.map((n) => n.text)).toEqual(["OnlyOne", "OCR节点"]);
    expect([dumps, shots, ocrCalls]).toEqual([3, 3, 3]);
  });

  it("supports readPageAndVisual reusing single screenshot+OCR and enforces readTimeoutMs", async () => {
    let shotCalls = 0;
    let ocrCalls = 0;
    let refreshed = false;

    const reader = new ScreenReader(
      makeMockDevice({
        getDisplaySize: async () => ({ width: 1080, height: 2400 }),
        refreshDisplaySize: async () => {
          refreshed = true;
          return { width: 720, height: 1600 };
        },
        screenshot: async () => {
          shotCalls += 1;
          return makeMinimalJpeg(720, 1600);
        },
        dumpHierarchy: async () =>
          '<hierarchy><node package="com.example.app" text="UI按钮" bounds="[50,300][250,360]" /></hierarchy>',
      }),
      {
        name: "mock",
        recognize: async () => {
          ocrCalls += 1;
          return ocrResult([
            { text: "低分噪声", bounds: [10, 10, 50, 30], source: "ocr", score: 0.2 },
            { text: "画面计时条", bounds: [100, 700, 400, 760], source: "ocr", score: 0.95 },
          ]);
        },
      },
    );

    const [full, visual] = await reader.readPageAndVisual();
    expect(shotCalls).toBe(1);
    expect(ocrCalls).toBe(1);
    expect(refreshed).toBe(true);
    expect(full.width).toBe(720);
    expect(full.nodes.map((n) => n.text)).toEqual(["UI按钮", "画面计时条"]);
    expect(visual.nodes.map((n) => n.text)).toEqual(["画面计时条"]);

    const timeoutReader = new ScreenReader(
      makeMockDevice({
        dumpHierarchy: () => new Promise(() => {}),
      }),
      { name: "mock", recognize: async () => ocrResult([]) },
      { readTimeoutMs: 30 },
    );
    await expect(timeoutReader.read()).rejects.toBeInstanceOf(TaskTimeoutError);
  });

  it("applies per-read minScore to both nodes and unpositioned text", async () => {
    const recognition: OcrRecognition = {
      nodes: [
        { text: "低分按钮", bounds: [100, 600, 400, 660], source: "ocr", score: 0.3 },
        { text: "高分按钮", bounds: [100, 700, 400, 760], source: "ocr", score: 0.8 },
      ],
      unpositioned: [
        { text: "低分纯文本", score: 0.3 },
        { text: "高分纯文本", score: 0.8 },
        { text: "无分数纯文本" },
      ],
      warnings: [],
      engine: { provider: "native", mode: "device", platform: "android", name: "mock-ocr" },
    };
    const reader = new ScreenReader(makeMockDevice(), {
      name: "mock-ocr",
      recognize: async () => recognition,
    });

    const defaultObs = await reader.read({ source: "ocr" });
    expect(defaultObs.nodes.map((n) => n.text)).toEqual(["高分按钮"]);
    expect(defaultObs.unpositionedText).toEqual(["高分纯文本", "无分数纯文本"]);

    const relaxed = await reader.read({ source: "ocr", minScore: 0.25 });
    expect(relaxed.nodes.map((n) => n.text)).toEqual(["低分按钮", "高分按钮"]);
    expect(relaxed.unpositionedText).toEqual(["低分纯文本", "高分纯文本", "无分数纯文本"]);
  });
});
