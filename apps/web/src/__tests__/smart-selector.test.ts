import { describe, expect, it } from "vitest";
import {
  generateRecordedScriptCode,
  type RecordedStep,
} from "../components/device/ScriptRecorderPanel.js";
import type { DeviceInspectPayload, InspectNodeItem } from "../lib/api/types.js";
import {
  evaluateSelectorMatches,
  formatSelectorSnippet,
  isLikelyDynamicText,
  pickBestNodeAtPoint,
  recommendSelectors,
} from "../lib/smart-selector.js";

function makeNode(overrides: Partial<InspectNodeItem>): InspectNodeItem {
  return {
    source: "ui",
    text: "",
    bounds: [100, 200, 300, 260],
    center: { x: 200, y: 230 },
    ...overrides,
  };
}

describe("smart-selector", () => {
  it("detects dynamic volatile text vs stable labels", () => {
    expect(isLikelyDynamicText("¥19.90")).toBe(true);
    expect(isLikelyDynamicText("12:30")).toBe(true);
    expect(isLikelyDynamicText("3/10")).toBe(true);
    expect(isLikelyDynamicText("998")).toBe(true);
    expect(isLikelyDynamicText("Confirm")).toBe(false);
    expect(isLikelyDynamicText("Sign In")).toBe(false);
  });

  it("ranks unique resourceId above dynamic text and evaluates exact matches", () => {
    const priceBtn = makeNode({
      text: "¥19.90",
      resourceId: "com.example.shopapp:id/btn_buy",
      bounds: [700, 2000, 1020, 2120],
      center: { x: 860, y: 2060 },
    });
    const other = makeNode({
      text: "Cancel",
      resourceId: "com.example.shopapp:id/btn_cancel",
      bounds: [60, 2000, 380, 2120],
      center: { x: 220, y: 2060 },
    });
    const nodes = [other, priceBtn];

    const candidates = recommendSelectors(priceBtn, nodes, 1080, 2400);
    const first = candidates[0];
    expect(first?.kind).toBe("resourceId");
    expect(first?.unique).toBe(true);
    expect(first?.matchIndices).toEqual([1]);
    expect(first ? formatSelectorSnippet(first.matcher, "click") : "").toBe(
      'await ctx.screen.click({ resourceId: "com.example.shopapp:id/btn_buy" });',
    );
    expect(first ? formatSelectorSnippet(first.matcher, "waitAndClick") : "").toBe(
      'await ctx.screen.waitAndClick({ resourceId: "com.example.shopapp:id/btn_buy" });',
    );
  });

  it("automatically disambiguates repeated text buttons with normalized region", () => {
    const btn1 = makeNode({
      text: "Start",
      bounds: [760, 500, 980, 580],
      center: { x: 870, y: 540 },
    });
    const btn2 = makeNode({
      text: "Start",
      bounds: [760, 1200, 980, 1280],
      center: { x: 870, y: 1240 },
    });
    const nodes = [btn1, btn2];

    const candidates = recommendSelectors(btn2, nodes, 1080, 2400);
    // 唯一命中的 text+region 应排在命中 2 处的纯 text 之前
    expect(candidates[0]?.id).toBe("text+region");
    expect(candidates[0]?.unique).toBe(true);
    expect(candidates[0]?.withRegion).toBe(true);
    expect(candidates[0]?.matchIndices).toEqual([1]);

    const plainText = candidates.find((c) => c.id === "text");
    expect(plainText?.unique).toBe(false);
    expect(plainText?.matchIndices).toEqual([0, 1]);
    expect(plainText ? evaluateSelectorMatches(nodes, 1080, 2400, plainText.matcher) : []).toEqual([
      0, 1,
    ]);
  });

  it("handles icon-only buttons and OCR nodes in pickBestNodeAtPoint and recorder codegen", () => {
    const iconClose = makeNode({
      text: "",
      resourceId: "com.example.shopapp:id/iv_close",
      contentDesc: "Close dialog",
      bounds: [900, 120, 1020, 240],
      center: { x: 960, y: 180 },
    });
    const ocrBtn = makeNode({
      source: "ocr",
      text: "Submit",
      score: 0.96,
      bounds: [340, 1400, 740, 1520],
      center: { x: 540, y: 1460 },
    });
    const payload: DeviceInspectPayload = {
      ok: true,
      deviceId: "android:test",
      platform: "android",
      requestedSource: "full",
      backend: "adb",
      source: "mixed",
      packageName: "com.example.shopapp",
      width: 1080,
      height: 2400,
      capturedAt: Date.now(),
      latencyMs: 120,
      nodeCount: 2,
      nodes: [iconClose, ocrBtn],
    };

    const pickedIcon = pickBestNodeAtPoint(payload, 960 / 1080, 180 / 2400);
    expect(pickedIcon?.candidate.kind).toBe("resourceId");
    expect(pickedIcon?.candidate.unique).toBe(true);

    const pickedOcr = pickBestNodeAtPoint(payload, 540 / 1080, 1460 / 2400);
    expect(pickedOcr?.candidate.kind).toBe("ocr");
    expect(pickedOcr?.candidate.matcher.readSource).toBe("full");

    const steps: RecordedStep[] = [
      {
        id: 1,
        delayMs: 0,
        gesture: { kind: "tap", nx: 960 / 1080, ny: 180 / 2400, ts: 1 },
        matchedText: pickedIcon?.bestText,
        matchedSource: pickedIcon?.bestSource,
        selector: pickedIcon?.candidate,
      },
      {
        id: 2,
        delayMs: 800,
        gesture: { kind: "tap", nx: 540 / 1080, ny: 1460 / 2400, ts: 801 },
        matchedText: pickedOcr?.bestText,
        matchedSource: pickedOcr?.bestSource,
        selector: pickedOcr?.candidate,
      },
    ];

    const code = generateRecordedScriptCode(steps, {
      scriptId: "custom.smart_demo",
      name: "Smart Demo",
      platform: "android",
    });
    expect(code).toContain(
      'await ctx.screen.click({ resourceId: "com.example.shopapp:id/iv_close" })',
    );
    expect(code).toContain('await ctx.screen.click({ text: "Submit" }, { source: "full" })');
  });
});
