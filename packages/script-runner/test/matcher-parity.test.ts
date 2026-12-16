import { matchesNode, type NodeMatcher, type ScreenNode } from "@pilot/script-sdk";
import { describe, expect, it } from "vitest";
import { matchesNodeLocal } from "../src/worker/matcher.js";

describe("matchesNode parity between @pilot/script-sdk and worker/matcher", () => {
  const screenSize = { width: 1080, height: 2400 };
  const sampleNode: ScreenNode = {
    text: "确认执行 42",
    resourceId: "com.demo:id/confirm_btn",
    className: "android.widget.Button",
    contentDesc: "Confirm Action",
    bounds: [400, 1200, 680, 1280],
    center: { x: 540, y: 1240 },
    source: "mixed",
    score: 0.98,
    clickable: true,
  };

  const cases: Array<{
    name: string;
    node: ScreenNode;
    matcher: NodeMatcher;
    size?: { width: number; height: number };
    expected: boolean;
  }> = [
    {
      name: "exact text match",
      node: sampleNode,
      matcher: { text: "确认执行 42" },
      expected: true,
    },
    { name: "exact text mismatch", node: sampleNode, matcher: { text: "确认" }, expected: false },
    {
      name: "regex text match",
      node: sampleNode,
      matcher: { text: /确认执行\s+\d+/ },
      expected: true,
    },
    {
      name: "textContains match",
      node: sampleNode,
      matcher: { textContains: "执行" },
      expected: true,
    },
    {
      name: "textContains on undefined text",
      node: { ...sampleNode, text: undefined },
      matcher: { textContains: "执行" },
      expected: false,
    },
    {
      name: "resourceId match",
      node: sampleNode,
      matcher: { resourceId: "com.demo:id/confirm_btn" },
      expected: true,
    },
    {
      name: "resourceId mismatch",
      node: sampleNode,
      matcher: { resourceId: "com.demo:id/other" },
      expected: false,
    },
    {
      name: "className match",
      node: sampleNode,
      matcher: { className: "android.widget.Button" },
      expected: true,
    },
    {
      name: "contentDesc regex match",
      node: sampleNode,
      matcher: { contentDesc: /^Confirm/i },
      expected: true,
    },
    {
      name: "contentDesc undefined mismatch",
      node: { ...sampleNode, contentDesc: undefined },
      matcher: { contentDesc: "Confirm Action" },
      expected: false,
    },
    { name: "source match", node: sampleNode, matcher: { source: "mixed" }, expected: true },
    { name: "source mismatch", node: sampleNode, matcher: { source: "ocr" }, expected: false },
    { name: "clickable match", node: sampleNode, matcher: { clickable: true }, expected: true },
    {
      name: "clickable mismatch",
      node: sampleNode,
      matcher: { clickable: false },
      expected: false,
    },
    {
      name: "region inside",
      node: sampleNode,
      matcher: { region: [0.4, 0.4, 0.6, 0.6] },
      size: screenSize,
      expected: true,
    },
    {
      name: "region outside",
      node: sampleNode,
      matcher: { region: [0, 0, 0.3, 0.3] },
      size: screenSize,
      expected: false,
    },
    {
      name: "region ignored when screenSize missing",
      node: sampleNode,
      matcher: { region: [0, 0, 0.1, 0.1] },
      size: undefined,
      expected: true,
    },
    {
      name: "region ignored when screenSize has zero dimension",
      node: sampleNode,
      matcher: { region: [0, 0, 0.1, 0.1] },
      size: { width: 0, height: 2400 },
      expected: true,
    },
  ];

  for (const tc of cases) {
    it(tc.name, () => {
      const sdkRes = matchesNode(tc.node, tc.matcher, tc.size);
      const workerRes = matchesNodeLocal(tc.node, tc.matcher, tc.size);
      expect(sdkRes).toBe(tc.expected);
      expect(workerRes).toBe(sdkRes);
    });
  }

  it("resets lastIndex consistently for global RegExp across repeated calls", () => {
    const re = /执行/g;
    expect(matchesNode(sampleNode, { text: re }, screenSize)).toBe(true);
    expect(matchesNode(sampleNode, { text: re }, screenSize)).toBe(true);
    expect(matchesNodeLocal(sampleNode, { text: re }, screenSize)).toBe(true);
    expect(matchesNodeLocal(sampleNode, { text: re }, screenSize)).toBe(true);
  });
});
