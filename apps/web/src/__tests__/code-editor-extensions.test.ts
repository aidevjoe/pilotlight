import { CompletionContext } from "@codemirror/autocomplete";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import {
  type PilotEditorContext,
  collectPilotScriptDiagnostics,
  createJsonCompletionSource,
  createPilotCompletionSource,
  createPilotJsonLinter,
  parseBuildErrorDiagnostics,
} from "../components/scripts/codeEditorExtensions.js";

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
        locale: "zh-CN",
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
      expect(httpOpt?.detail).toContain("未勾选 http.outbound");
      expect(screenOpt?.detail).not.toContain("未勾选");
    });

    it("completes nested ctx.screen and ctx.device.app members", () => {
      const ctxData: PilotEditorContext = { locale: "en-US", permissions: ["device.input"] };
      const source = createPilotCompletionSource(() => ctxData);

      const screenState = createTsState("await ctx.screen.w");
      const screenRes = source(new CompletionContext(screenState, screenState.doc.length, false));
      expect(screenRes?.options.map((o) => o.label)).toContain("waitAndClick");
      expect(screenRes?.options.map((o) => o.label)).toContain("findImage");

      const appState = createTsState("await ctx.device.app.");
      const appRes = source(new CompletionContext(appState, appState.doc.length, false));
      expect(appRes?.options.map((o) => o.label)).toEqual(["start", "stop", "openUrl", "waitFor"]);
    });

    it("completes image asset paths inside findImage and icon labels inside findIcon", () => {
      const ctxData: PilotEditorContext = {
        locale: "zh-CN",
        assets: ["assets/checkin.png", "assets/popup.webp", "notes/readme.txt"],
      };
      const source = createPilotCompletionSource(() => ctxData);

      const imgDoc = 'await ctx.screen.findImage("assets/';
      const imgState = createTsState(imgDoc);
      const imgRes = source(new CompletionContext(imgState, imgDoc.length, false));
      expect(imgRes?.options.map((o) => o.label)).toEqual([
        "assets/checkin.png",
        "assets/popup.webp",
      ]);

      const iconDoc = 'await ctx.screen.findIcon("cl';
      const iconState = createTsState(iconDoc);
      const iconRes = source(new CompletionContext(iconState, iconDoc.length, false));
      expect(iconRes?.options.map((o) => o.label)).toContain("close");
    });

    it("suppresses SDK member completion inside comments", () => {
      const doc = "// ctx.";
      const state = createTsState(doc);
      const source = createPilotCompletionSource(() => ({ locale: "zh-CN" }));
      const result = source(new CompletionContext(state, doc.length, false));
      expect(result).toBeNull();
    });
  });

  describe("createJsonCompletionSource", () => {
    it("completes JSON Schema keys and type values", () => {
      const source = createJsonCompletionSource(() => ({ locale: "en-US" }));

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
        locale: "zh-CN",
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
      ].join("\n");
      const state = createTsState(doc);
      const diags = collectPilotScriptDiagnostics(state, {
        locale: "zh-CN",
        permissions: ["device.read"],
        onQuickAddPermission,
      });

      const permDiags = diags.filter((d) => d.source === "permissions");
      const messages = permDiags.map((d) => d.message);
      expect(messages.some((m) => m.includes("http.outbound"))).toBe(true);
      expect(messages.some((m) => m.includes("ocr.read"))).toBe(true);
      expect(messages.some((m) => m.includes("device.shell"))).toBe(true);
      expect(messages.some((m) => m.includes("device.read"))).toBe(false);

      const httpDiag = permDiags.find((d) => d.message.includes("http.outbound"));
      expect(httpDiag?.actions?.[0]?.name).toBe("添加 http.outbound");
      httpDiag?.actions?.[0]?.apply({} as EditorView, httpDiag.from, httpDiag.to);
      expect(onQuickAddPermission).toHaveBeenCalledWith("http.outbound");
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
