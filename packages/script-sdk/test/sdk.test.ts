import {
  ALL_SCRIPT_PERMISSIONS,
  type BaseScriptContext,
  type DeviceApi,
  type DeviceScriptContext,
  defineDeviceScript,
  defineHeadlessScript,
  defineScript,
  getSdkDts,
  type HeadlessScriptContext,
  matchesNode,
  type NodeMatcher,
  type NotifyApi,
  type ScreenApi,
  type ScreenNode,
  type ScriptContext,
  type ScriptDefinition,
  type ScriptManifest,
  type ScriptPermission,
  type ScriptStoreApi,
  SDK_DTS,
} from "@pilot/script-sdk";
import { describe, expect, it } from "vitest";

describe("@pilot/script-sdk", () => {
  it("validates and returns script definitions via defineScript, defineHeadlessScript, and defineDeviceScript", () => {
    interface Params extends Record<string, unknown> {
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

    const headlessDef = defineHeadlessScript<Params, string>({
      meta: {
        id: "headless-script",
        platforms: ["headless"],
        permissions: ["http.outbound"],
      },
      async run(ctx: HeadlessScriptContext<Params>) {
        ctx.log.info("headless target", {
          targetKind: ctx.run.targetKind,
          targetId: ctx.run.targetId,
        });
        return ctx.params.targetText;
      },
    });

    const deviceDef = defineDeviceScript<Params, string>({
      meta: {
        id: "device-script",
        platforms: ["android"],
        permissions: ["device.read"],
      },
      async run(ctx: DeviceScriptContext<Params>) {
        const size = await ctx.device.size();
        return `${size.width}x${size.height}`;
      },
    });

    const narrowedHeadless = defineScript({
      meta: {
        id: "narrowed-headless",
        platforms: ["headless"] as const,
      },
      async run(ctx) {
        return ctx.run.targetKind;
      },
    });

    expect(def.meta?.id).toBe("sample-script");
    expect(headlessDef.meta?.id).toBe("headless-script");
    expect(deviceDef.meta?.id).toBe("device-script");
    expect(narrowedHeadless.meta?.id).toBe("narrowed-headless");
    expect(typeof def.run).toBe("function");
  });

  it("throws TypeError when definition helpers are missing run()", () => {
    expect(() => defineScript({} as ScriptDefinition)).toThrow(TypeError);
    expect(() => defineScript(null as unknown as ScriptDefinition)).toThrow(TypeError);
    expect(() => defineHeadlessScript({} as never)).toThrow(TypeError);
    expect(() => defineDeviceScript({} as never)).toThrow(TypeError);
  });

  it("exposes SDK_DTS containing all public interfaces and helpers", () => {
    const requiredTokens = [
      'declare module "@pilot/script-sdk"',
      "defineScript",
      "defineHeadlessScript",
      "defineDeviceScript",
      "ScriptDefinition",
      "HeadlessScriptDefinition",
      "DeviceScriptDefinition",
      "BaseScriptContext",
      "HeadlessScriptContext",
      "DeviceScriptContext",
      "ScriptContext",
      "ScriptTargetKind",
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
      text: "Run Now 100 times",
      bounds: [100, 200, 300, 260],
      center: { x: 200, y: 230 },
      source: "ocr",
      score: 0.96,
      resourceId: "com.demo:id/action_btn",
      clickable: true,
    };

    const matchers: Array<[NodeMatcher, boolean]> = [
      [{ text: "Run Now 100 times" }, true],
      [{ text: /Now\s+\d+\s+times/ }, true],
      [{ textContains: "100 times", source: "ocr" }, true],
      [{ resourceId: "com.demo:id/action_btn", clickable: true }, true],
      [{ text: "Cancel" }, false],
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
    expect(matchesNode(nodeWithoutText, { textContains: "any text" })).toBe(false);
  });

  it("filters nodes by normalized region when screenSize is provided", () => {
    const screenSize = { width: 1000, height: 2000 };
    const bottomNode: ScreenNode = {
      text: "Confirm",
      bounds: [400, 1700, 600, 1800],
      center: { x: 500, y: 1750 },
      source: "ui",
      score: 1,
    };

    expect(matchesNode(bottomNode, { text: "Confirm", region: [0, 0.8, 1, 1] }, screenSize)).toBe(
      true,
    );
    expect(matchesNode(bottomNode, { text: "Confirm", region: [0, 0, 1, 0.5] }, screenSize)).toBe(
      false,
    );
    // Without screenSize, region filtering is skipped gracefully
    expect(matchesNode(bottomNode, { text: "Confirm", region: [0, 0, 1, 0.5] })).toBe(true);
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
    type _Checks = [
      DeviceApi,
      ScreenApi,
      ScriptStoreApi,
      NotifyApi,
      BaseScriptContext,
      HeadlessScriptContext,
      DeviceScriptContext,
    ];
    const _ok: _Checks | undefined = undefined;
    expect(_ok).toBeUndefined();
  });
});
