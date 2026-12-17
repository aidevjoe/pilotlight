import { CompletionContext } from "@codemirror/autocomplete";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import {
  collectPilotScriptDiagnostics,
  createJsonCompletionSource,
  createPilotCompletionSource,
  createPilotJsonLinter,
  type PilotEditorContext,
  parseBuildErrorDiagnostics,
} from "../components/scripts/codeEditorExtensions.js";
import { createTranslator } from "../lib/i18n/index.js";

function createTsState(doc: string): EditorState {
  const state = EditorState.create({
    doc,
    extensions: [javascript({ typescript: true })],
  });
  ensureSyntaxTree(state, doc.length, 500);
  return state;
}

function createJsonState(doc: string): EditorState {
  const state = EditorState.create({
    doc,
    extensions: [json()],
  });
  ensureSyntaxTree(state, doc.length, 500);
  return state;
}

describe("codeEditorExtensions", () => {
  describe("createPilotCompletionSource", () => {
    it("completes ctx root members and marks missing permissions", () => {
      const state = createTsState("ctx.");
      const ctxData: PilotEditorContext = {
        t: createTranslator("en-US"),
        permissions: ["device.read"],
      };
      const source = createPilotCompletionSource(() => ctxData);
      const result = source(new CompletionContext(state, 4, false));

      expect(result).not.toBeNull();
      const labels = result?.options.map((o) => o.label) ?? [];
      expect(labels).toContain("screen");
      expect(labels).toContain("device");
      expect(labels).toContain("http");
      expect(labels).toContain("waitForHuman");

      const httpOpt = result?.options.find((o) => o.label === "http");
      const screenOpt = result?.options.find((o) => o.label === "screen");
      expect(httpOpt?.detail).toContain("missing http.outbound");
      expect(screenOpt?.detail).not.toContain("missing");
    });

    it("completes nested ctx.screen and ctx.device.app members", () => {
      const ctxData: PilotEditorContext = {
        t: createTranslator("en-US"),
        permissions: ["device.input"],
      };
      const source = createPilotCompletionSource(() => ctxData);

      const screenState = createTsState("await ctx.screen.w");
      const screenRes = source(new CompletionContext(screenState, screenState.doc.length, false));
      expect(screenRes?.options.map((o) => o.label)).toContain("waitAndClick");
      expect(screenRes?.options.map((o) => o.label)).toContain("findImage");

      const appState = createTsState("await ctx.device.app.");
      const appRes = source(new CompletionContext(appState, appState.doc.length, false));
      expect(appRes?.options.map((o) => o.label)).toEqual(["start", "stop", "openUrl", "waitFor"]);

      const interactState = createTsState("await ctx.interact.");
      const interactRes = source(
        new CompletionContext(interactState, interactState.doc.length, false),
      );
      expect(interactRes?.options.map((o) => o.label)).toEqual([
        "waitForApproval",
        "requestApproval",
      ]);
    });

    it("completes image asset paths inside findImage", () => {
      const ctxData: PilotEditorContext = {
        t: createTranslator("en-US"),
        assets: ["assets/button.png", "assets/popup.webp", "notes/readme.txt"],
      };
      const source = createPilotCompletionSource(() => ctxData);

      const imgDoc = 'await ctx.screen.findImage("assets/';
      const imgState = createTsState(imgDoc);
      const imgRes = source(new CompletionContext(imgState, imgDoc.length, false));
      expect(imgRes?.options.map((o) => o.label)).toEqual([
        "assets/button.png",
        "assets/popup.webp",
      ]);
    });

    it("suppresses SDK member completion inside comments", () => {
      const doc = "// ctx.";
      const state = createTsState(doc);
      const source = createPilotCompletionSource(() => ({ t: createTranslator("en-US") }));
      const result = source(new CompletionContext(state, doc.length, false));
      expect(result).toBeNull();
    });

    it("filters device/screen completions when isHeadless is true", () => {
      const ctxData: PilotEditorContext = {
        t: createTranslator("en-US"),
        permissions: ["http.outbound"],
        assets: ["assets/button.png"],
        isHeadless: true,
      };
      const source = createPilotCompletionSource(() => ctxData);

      const rootState = createTsState("ctx.");
      const rootRes = source(new CompletionContext(rootState, rootState.doc.length, false));
      const rootLabels = rootRes?.options.map((o) => o.label) ?? [];
      expect(rootLabels).not.toContain("screen");
      expect(rootLabels).not.toContain("device");
      expect(rootLabels).not.toContain("waitForHuman");
      expect(rootLabels).toContain("http");
      expect(rootLabels).toContain("store");
      expect(rootLabels).toContain("env");
      expect(rootLabels).toContain("log");
      expect(rootLabels).toContain("notify");
      expect(rootLabels).toContain("interact");
      expect(rootLabels).toContain("crypto");
      expect(rootLabels).toContain("sleep");
      expect(rootLabels).toContain("run");
      expect(rootLabels).toContain("signal");

      const screenState = createTsState("await ctx.screen.");
      expect(source(new CompletionContext(screenState, screenState.doc.length, false))).toBeNull();

      const deviceState = createTsState("await ctx.device.");
      expect(source(new CompletionContext(deviceState, deviceState.doc.length, false))).toBeNull();

      const deviceAppState = createTsState("await ctx.device.app.");
      expect(
        source(new CompletionContext(deviceAppState, deviceAppState.doc.length, false)),
      ).toBeNull();

      const imgDoc = 'await ctx.screen.findImage("assets/';
      const imgState = createTsState(imgDoc);
      expect(source(new CompletionContext(imgState, imgDoc.length, false))).toBeNull();

      const topState = createTsState("m");
      const topRes = source(new CompletionContext(topState, topState.doc.length, true));
      const topLabels = topRes?.options.map((o) => o.label) ?? [];
      expect(topLabels).not.toContain("matchesNode");
      expect(topLabels).not.toContain("isPointInNormalizedRegion");
      expect(topLabels).toContain("ctx");
      expect(topLabels).toContain("defineScript");
    });
  });

  describe("createJsonCompletionSource", () => {
    it("completes JSON Schema keys and type values", () => {
      const source = createJsonCompletionSource(() => ({ t: createTranslator("en-US") }));

      const keyDoc = '{ "p';
      const keyState = createJsonState(keyDoc);
      const keyRes = source(new CompletionContext(keyState, keyDoc.length, false));
      expect(keyRes?.options.map((o) => o.label)).toContain('"properties"');
      expect(keyRes?.options.map((o) => o.label)).toContain('"placeholder"');

      const typeDoc = '{ "type": "in';
      const typeState = createJsonState(typeDoc);
      const typeRes = source(new CompletionContext(typeState, typeDoc.length, false));
      expect(typeRes?.options.map((o) => o.label)).toEqual([
        "string",
        "integer",
        "number",
        "boolean",
        "array",
        "object",
      ]);
    });
  });

  describe("collectPilotScriptDiagnostics", () => {
    it("reports syntax errors, global fetch warning, and timer hint while ignoring comments", () => {
      const doc = [
        "// fetch('ignored') setTimeout(() => {}, 10)",
        "const a = fetch('https://example.com');",
        "setTimeout(() => {}, 100);",
        "await ctx.http.fetch('https://example.com');",
        "function broken( {",
      ].join("\n");
      const state = createTsState(doc);
      const diags = collectPilotScriptDiagnostics(state, {
        t: createTranslator("en-US"),
        permissions: ["http.outbound"],
      });

      expect(diags.filter((d) => d.source === "syntax").length).toBeGreaterThan(0);
      expect(diags.filter((d) => d.source === "sandbox" && d.severity === "warning")).toHaveLength(
        1,
      );
      expect(diags.filter((d) => d.source === "sandbox" && d.severity === "info")).toHaveLength(1);
      expect(diags.filter((d) => d.source === "permissions")).toHaveLength(0);
    });

    it("reports missing permissions with executable Quick Fix actions", () => {
      const onQuickAddPermission = vi.fn();
      const doc = [
        'await ctx.http.getJson("https://example.com");',
        'await ctx.screen.find({ textContains: "ok" }, { source: "ocr" });',
        'await ctx.device.shell("echo hi");',
        'await ctx.interact.waitForApproval({ title: "t", body: "b", actions: [] });',
      ].join("\n");
      const state = createTsState(doc);
      const diags = collectPilotScriptDiagnostics(state, {
        t: createTranslator("en-US"),
        permissions: ["device.read"],
        onQuickAddPermission,
      });

      const permDiags = diags.filter((d) => d.source === "permissions");
      const messages = permDiags.map((d) => d.message);
      expect(messages.some((m) => m.includes("http.outbound"))).toBe(true);
      expect(messages.some((m) => m.includes("ocr.read"))).toBe(true);
      expect(messages.some((m) => m.includes("device.shell"))).toBe(true);
      expect(messages.some((m) => m.includes("notify.send"))).toBe(true);
      expect(messages.some((m) => m.includes("device.read"))).toBe(false);

      const httpDiag = permDiags.find((d) => d.message.includes("http.outbound"));
      expect(httpDiag?.actions?.[0]?.name).toBe("Add http.outbound");
      httpDiag?.actions?.[0]?.apply({} as EditorView, httpDiag.from, httpDiag.to);
      expect(onQuickAddPermission).toHaveBeenCalledWith("http.outbound");
    });

    it("warns on device/screen/waitForHuman APIs and skips device-only permission fixes in headless mode", () => {
      const doc = [
        'await ctx.http.getJson("https://example.com");',
        'await ctx.screen.find({ textContains: "ok" }, { source: "ocr" });',
        'await ctx.device.shell("echo hi");',
        'await ctx.waitForHuman({ title: "captcha" });',
      ].join("\n");
      const state = createTsState(doc);
      const diags = collectPilotScriptDiagnostics(state, {
        t: createTranslator("en-US"),
        permissions: [],
        isHeadless: true,
      });

      const headlessDiags = diags.filter((d) => d.source === "headless");
      expect(headlessDiags).toHaveLength(3);
      expect(headlessDiags.every((d) => d.severity === "warning")).toBe(true);

      const permDiags = diags.filter((d) => d.source === "permissions");
      const permMsgs = permDiags.map((d) => d.message);
      expect(permMsgs.some((m) => m.includes("http.outbound"))).toBe(true);
      expect(permMsgs.some((m) => m.includes("device.read"))).toBe(false);
      expect(permMsgs.some((m) => m.includes("device.input"))).toBe(false);
      expect(permMsgs.some((m) => m.includes("device.shell"))).toBe(false);
      expect(permMsgs.some((m) => m.includes("ocr.read"))).toBe(false);
    });

    it("does not report false syntax errors past 3000 chars in valid long TypeScript scripts", () => {
      const padding = Array.from(
        { length: 65 },
        (_, i) => `const checkStep${i} = "ok-${i}-padding-for-lezer-incremental-parse";`,
      ).join("\n");
      const doc = [
        'import { defineHeadlessScript } from "@pilot/script-sdk";',
        padding,
        "export default defineHeadlessScript({",
        "  async run(ctx) {",
        "    const alertReason = '';",
        "    const notified = false;",
        "    return {",
        '      status: "waiting",',
        `      summary: alertReason ? \`\${alertReason}\${notified ? " · alerted" : ""}\` : "Healthy",`,
        "    };",
        "  },",
        "});",
      ].join("\n");
      expect(doc.length).toBeGreaterThan(3100);
      const state = createTsState(doc);
      const diags = collectPilotScriptDiagnostics(state, {
        t: createTranslator("en-US"),
        permissions: [],
      });
      expect(diags.filter((d) => d.source === "syntax")).toHaveLength(0);
    });

    it("warns when requestApproval uses callback: true without defining onApproval", () => {
      const withoutHandler = [
        'import { defineScript } from "@pilot/script-sdk";',
        "export default defineScript({",
        "  async run(ctx) {",
        '    await ctx.interact.requestApproval({ title: "t", body: "b", actions: [{ id: "ok", label: "OK", callback: true }] });',
        "  },",
        "});",
      ].join("\n");
      const diagsWarn = collectPilotScriptDiagnostics(createTsState(withoutHandler), {
        t: createTranslator("en-US"),
        permissions: ["notify.send"],
      });
      const approvalDiags = diagsWarn.filter((d) => d.source === "approval");
      expect(approvalDiags).toHaveLength(1);
      expect(approvalDiags[0]?.severity).toBe("warning");
      expect(approvalDiags[0]?.message).toContain("onApproval");

      const withHandler = [
        'import { defineScript } from "@pilot/script-sdk";',
        "export default defineScript({",
        "  async run(ctx) {",
        '    await ctx.interact.requestApproval({ title: "t", body: "b", actions: [{ id: "ok", label: "OK", callback: true }] });',
        "  },",
        "  async onApproval(ctx, approval) {",
        '    return { status: "done", summary: approval.action };',
        "  },",
        "});",
      ].join("\n");
      const diagsOk = collectPilotScriptDiagnostics(createTsState(withHandler), {
        t: createTranslator("en-US"),
        permissions: ["notify.send"],
      });
      expect(diagsOk.filter((d) => d.source === "approval")).toHaveLength(0);
    });
  });

  describe("parseBuildErrorDiagnostics", () => {
    it("maps esbuild errors matching activeFilePath to exact line/col ranges", () => {
      const state = createTsState("const x = 1;\nconst y = ;\n");
      const errText =
        "Failed to bundle 'index.ts': Unexpected \";\" at index.ts:2:10; Missing import at helper.ts:1:0";
      const diags = parseBuildErrorDiagnostics(errText, "index.ts", state.doc);

      expect(diags).toHaveLength(1);
      expect(diags[0]?.source).toBe("esbuild");
      expect(diags[0]?.severity).toBe("error");
      expect(diags[0]?.message).toBe('Unexpected ";"');
      expect(state.doc.lineAt(diags[0]?.from ?? 0).number).toBe(2);
    });
  });

  describe("createPilotJsonLinter", () => {
    it("allows empty JSON docs and reports syntax errors on invalid JSON", () => {
      const lintFn = createPilotJsonLinter();

      const emptyView = { state: createJsonState("   \n ") } as EditorView;
      expect(lintFn(emptyView)).toEqual([]);

      const badView = { state: createJsonState('{ "a": }') } as EditorView;
      const badDiags = lintFn(badView);
      expect(badDiags.length).toBeGreaterThan(0);
      expect(badDiags[0]?.severity).toBe("error");
    });
  });
});
