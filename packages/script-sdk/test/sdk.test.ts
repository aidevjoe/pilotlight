import {
  ALL_SCRIPT_PERMISSIONS,
  type DeviceApi,
  type NodeMatcher,
  type NotifyApi,
  SDK_DTS,
  type ScreenApi,
  type ScreenNode,
  type ScriptContext,
  type ScriptDefinition,
  type ScriptManifest,
  type ScriptPermission,
  type ScriptStoreApi,
  defineScript,
  getSdkDts,
  matchesNode,
} from "@pilot/script-sdk";
import { describe, expect, it } from "vitest";

describe("@pilot/script-sdk", () => {
  it("validates and returns script definitions via defineScript", () => {
    interface Params {
      targetText: string;
      retries: number;
    }

    const def: ScriptDefinition<Params, string> = defineScript<Params, string>({
      meta: {
        id: "sample-script",
        name: "Sample Script",
        version: "1.0.0",
        permissions: ["device.read", "device.input"],
      },
      async run(ctx: ScriptContext<Params>) {
        ctx.log.info("checking target", { target: ctx.params.targetText });
        return ctx.params.targetText;
      },
    });

    expect(def.meta?.id).toBe("sample-script");
    expect(typeof def.run).toBe("function");
  });

  it("throws TypeError when defineScript is missing run()", () => {
    expect(() => defineScript({} as ScriptDefinition)).toThrow(TypeError);
    expect(() => defineScript(null as unknown as ScriptDefinition)).toThrow(TypeError);
  });

  it("exposes SDK_DTS containing all public interfaces and defineScript", () => {
    const requiredTokens = [
      'declare module "@pilot/script-sdk"',
      "defineScript",
      "ScriptDefinition",
      "ScriptContext",
      "DeviceApi",
      "ScreenApi",
      "ScriptStoreApi",
      "NotifyApi",
      "HttpApi",
      "ScriptPermission",
      "ScriptManifest",
      "NodeMatcher",
    ];
    for (const token of requiredTokens) {
      expect(SDK_DTS).toContain(token);
    }
    expect(getSdkDts()).toBe(SDK_DTS);
    expect(getSdkDts(false)).toContain("ScriptContext");
  });

  it("matches screen nodes by text, regex, substring, resourceId, and source", () => {
    const node: ScreenNode = {
      text: "立即领取 100 金币",
      bounds: [100, 200, 300, 260],
      center: { x: 200, y: 230 },
      source: "ocr",
      score: 0.96,
      resourceId: "com.demo:id/claim_btn",
      clickable: true,
    };

    const matchers: Array<[NodeMatcher, boolean]> = [
      [{ text: "立即领取 100 金币" }, true],
      [{ text: /领取\s+\d+\s+金币/ }, true],
      [{ textContains: "100 金币", source: "ocr" }, true],
      [{ resourceId: "com.demo:id/claim_btn", clickable: true }, true],
      [{ text: "取消" }, false],
      [{ source: "ui" }, false],
    ];

    for (const [matcher, expected] of matchers) {
      expect(matchesNode(node, matcher)).toBe(expected);
    }

    const nodeWithoutText: ScreenNode = {
      text: undefined as unknown as string,
      score: 0,
      bounds: [0, 0, 100, 100],
      center: { x: 50, y: 50 },
      source: "ui",
    };
    expect(matchesNode(nodeWithoutText, { textContains: "任意文本" })).toBe(false);
  });

  it("filters nodes by normalized region when screenSize is provided", () => {
    const screenSize = { width: 1000, height: 2000 };
    const bottomNode: ScreenNode = {
      text: "确认",
      bounds: [400, 1700, 600, 1800],
      center: { x: 500, y: 1750 },
      source: "ui",
      score: 1,
    };

    expect(matchesNode(bottomNode, { text: "确认", region: [0, 0.8, 1, 1] }, screenSize)).toBe(
      true,
    );
    expect(matchesNode(bottomNode, { text: "确认", region: [0, 0, 1, 0.5] }, screenSize)).toBe(
      false,
    );
    // Without screenSize, region filtering is skipped gracefully
    expect(matchesNode(bottomNode, { text: "确认", region: [0, 0, 1, 0.5] })).toBe(true);
  });

  it("checks exported permission list and structural types", () => {
    const perms: ScriptPermission[] = [...ALL_SCRIPT_PERMISSIONS];
    expect(perms).toContain("device.shell");
    expect(perms).toContain("http.outbound");

    const manifest: ScriptManifest = {
      id: "demo",
      name: "Demo",
      version: "0.1.0",
      entry: "index.ts",
      permissions: ["device.read"],
    };
    expect(manifest.id).toBe("demo");

    // Compile-time structural type assertions
    type _Checks = [DeviceApi, ScreenApi, ScriptStoreApi, NotifyApi];
    const _ok: _Checks | undefined = undefined;
    expect(_ok).toBeUndefined();
  });
});
