import { SqliteDatabase } from "@pilot/storage";
import { afterEach, describe, expect, it } from "vitest";
import { createControlPlaneContext } from "../src/context.js";
import { handleMcpJsonRpc, MCP_PROTOCOL_VERSION, SERVER_MCP_TOOLS } from "../src/routes/mcp.js";

describe("server Streamable HTTP MCP", () => {
  const openDbs: SqliteDatabase[] = [];

  function makeCtx(mode: "full" | "headless" = "full") {
    const db = new SqliteDatabase(":memory:");
    openDbs.push(db);
    return createControlPlaneContext({
      db,
      mode,
      assetsDir: "/tmp/pilotlight-test-assets",
      authPolicy: { disabled: true },
    });
  }

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it("handles initialize, ping, notifications, and lists all 13 MCP tools", async () => {
    const ctx = makeCtx();
    const init = await handleMcpJsonRpc(ctx, { jsonrpc: "2.0", id: 1, method: "initialize" });
    expect(init?.result).toMatchObject({
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: { name: "pilotlight-mcp" },
    });

    const notif = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(notif).toBeNull();

    const list = await handleMcpJsonRpc(ctx, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(list?.result).toEqual({ tools: SERVER_MCP_TOOLS });
    const names = SERVER_MCP_TOOLS.map((t) => t.name);
    expect(names).toContain("pilot_get_script");
    expect(names).toContain("pilot_save_script");
    expect(names).toContain("pilot_toggle_script");
    expect(names).toContain("pilot_delete_script");
    expect(names).toContain("pilot_eval_snippet");
    expect(names).toContain("pilot_screenshot_device");
    expect(names).toContain("pilot_get_failure_snapshot");
    expect(names).toContain("pilot_open_app");
    expect(names).toContain("pilot_open_url");
    expect(names).toContain("pilot_save_schedule");
    expect(names).toContain("pilot_delete_schedule");
    expect(names).toContain("pilot_list_env_vars");
    expect(names).toContain("pilot_list_runs");
    expect(names).toContain("pilot_get_sdk_docs");
    expect(names).toContain("pilot_get_foreground");
    expect(names).toContain("pilot_list_interventions");
    expect(names).toContain("pilot_resolve_intervention");
    expect(SERVER_MCP_TOOLS).toHaveLength(26);

    const resources = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 3,
      method: "resources/list",
    });
    expect(
      (resources?.result as { resources: Array<{ uri: string }> } | undefined)?.resources[0]?.uri,
    ).toBe("pilotlight://sdk/types");

    const readSdk = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 4,
      method: "resources/read",
      params: { uri: "pilotlight://sdk/types" },
    });
    expect(
      (readSdk?.result as { contents: Array<{ text: string }> } | undefined)?.contents[0]?.text,
    ).toContain('declare module "@pilot/script-sdk"');

    // Headless mode hides device-only tools from tools/list and rejects calls to them
    const headlessCtx = makeCtx("headless");
    const headlessList = await handleMcpJsonRpc(headlessCtx, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/list",
    });
    const headlessTools =
      (headlessList?.result as { tools: Array<{ name: string }> } | undefined)?.tools ?? [];
    expect(headlessTools).toHaveLength(18);
    expect(headlessTools.some((t) => t.name === "pilot_screenshot_device")).toBe(false);
    expect(headlessTools.some((t) => t.name === "pilot_eval_snippet")).toBe(true);

    const blockedCall = await handleMcpJsonRpc(headlessCtx, {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "pilot_screenshot_device", arguments: { deviceId: "android:test" } },
    });
    expect((blockedCall?.result as { isError?: boolean } | undefined)?.isError).toBe(true);
  });

  it("supports creating and reading scripts via pilot_save_script and pilot_get_script", async () => {
    const ctx = makeCtx();
    const sourceCode = `import { defineHeadlessScript } from "@pilot/script-sdk";
export default defineHeadlessScript({
  async run(ctx) {
    ctx.log.info("hello from mcp");
    return { status: "done", summary: "ok" };
  },
});
`;

    const saveRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "pilot_save_script",
        arguments: {
          scriptId: "custom.mcp_demo",
          name: "MCP Demo Script",
          platforms: ["headless"],
          permissions: [],
          sourceCode,
        },
      },
    });
    const saveResult = saveRes?.result as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    };
    expect(saveResult.isError).toBeUndefined();
    expect(saveResult.content[0]?.text).toContain("custom.mcp_demo");

    const getRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: {
        name: "pilot_get_script",
        arguments: { scriptId: "custom.mcp_demo" },
      },
    });
    const getResult = getRes?.result as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    };
    expect(getResult.isError).toBeUndefined();
    expect(getResult.content[0]?.text).toContain("hello from mcp");

    // Toggle script disabled & delete script
    const toggleRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: {
        name: "pilot_toggle_script",
        arguments: { scriptId: "custom.mcp_demo", enabled: false },
      },
    });
    expect(
      (toggleRes?.result as { content: Array<{ text: string }> } | undefined)?.content[0]?.text,
    ).toContain('"enabled": false');

    const delRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 13,
      method: "tools/call",
      params: {
        name: "pilot_delete_script",
        arguments: { scriptId: "custom.mcp_demo" },
      },
    });
    expect((delRes?.result as { isError?: boolean } | undefined)?.isError).toBeUndefined();
    expect(ctx.scriptRepo.getById("custom.mcp_demo")).toBeUndefined();
  });

  it("supports failure snapshot multimodal image, schedule CRUD, and redacted env var listing", async () => {
    const ctx = makeCtx();
    ctx.runRepo.createRun({
      runId: "run-fail-1",
      targetKind: "device",
      targetId: "android:test",
      runKind: "manual",
      label: "Manual Run",
    });
    ctx.runRepo.saveFailureSnapshot({
      runId: "run-fail-1",
      deviceId: "android:test",
      capturedAt: Date.now(),
      mime: "image/png",
      width: 1080,
      height: 2400,
      image: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      actions: [{ kind: "click", label: "Confirm", ts: Date.now() }],
      errorMessage: "Element not found",
    });

    const snapRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 30,
      method: "tools/call",
      params: { name: "pilot_get_failure_snapshot", arguments: { runId: "run-fail-1" } },
    });
    const snapContent =
      (
        snapRes?.result as
          | {
              content: Array<{ type: string; data?: string; mimeType?: string; text?: string }>;
            }
          | undefined
      )?.content ?? [];
    expect(snapContent[0]?.type).toBe("image");
    expect(snapContent[0]?.mimeType).toBe("image/png");
    expect(snapContent[1]?.text).toContain("Element not found");

    // Save and delete schedule
    const saveSched = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 31,
      method: "tools/call",
      params: {
        name: "pilot_save_schedule",
        arguments: {
          id: "sched-mcp",
          label: "MCP Schedule",
          targetKind: "headless",
          steps: ["script:custom.demo"],
          time: "08:30",
        },
      },
    });
    expect((saveSched?.result as { isError?: boolean } | undefined)?.isError).toBeUndefined();
    expect(ctx.scheduleRepo.listSchedules().some((s) => s.id === "sched-mcp")).toBe(true);

    const delSched = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 32,
      method: "tools/call",
      params: { name: "pilot_delete_schedule", arguments: { scheduleId: "sched-mcp" } },
    });
    expect((delSched?.result as { isError?: boolean } | undefined)?.isError).toBeUndefined();
    expect(ctx.scheduleRepo.listSchedules().some((s) => s.id === "sched-mcp")).toBe(false);

    // Env vars listing redacts plaintext values
    ctx.envRepo.create({
      name: "MY_SECRET_KEY",
      value: "super-secret-value-never-leak",
      remark: "Used by demo script",
    });
    const envRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 33,
      method: "tools/call",
      params: { name: "pilot_list_env_vars", arguments: {} },
    });
    const envText =
      (envRes?.result as { content: Array<{ text: string }> } | undefined)?.content[0]?.text ?? "";
    expect(envText).toContain("MY_SECRET_KEY");
    expect(envText).not.toContain("super-secret-value-never-leak");

    // pilot_list_runs filters by status and pilot_get_sdk_docs returns SDK .d.ts
    const listRunsRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 34,
      method: "tools/call",
      params: { name: "pilot_list_runs", arguments: { limit: 10 } },
    });
    const listRunsText =
      (listRunsRes?.result as { content: Array<{ text: string }> } | undefined)?.content[0]?.text ??
      "";
    expect(listRunsText).toContain("run-fail-1");

    const sdkRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 35,
      method: "tools/call",
      params: { name: "pilot_get_sdk_docs", arguments: {} },
    });
    const sdkText =
      (sdkRes?.result as { content: Array<{ text: string }> } | undefined)?.content[0]?.text ?? "";
    expect(sdkText).toContain("defineScript");
  });

  it("preserves binary assets (e.g. template PNGs) when updating an existing script via pilot_save_script", async () => {
    const ctx = makeCtx();
    const { createZipBuffer } = await import("@pilot/script-runner");
    const { collectExportFiles, syncInstalledVersionToRepos } = await import(
      "../src/scripts/script-service.js"
    );
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const manifest = {
      id: "custom.with_asset",
      name: "With Asset",
      version: "1.0.0",
      entry: "index.ts",
      permissions: [],
      platforms: ["headless"],
    };
    const v1Code = `import { defineHeadlessScript } from "@pilot/script-sdk";
export default defineHeadlessScript({ async run() { return { status: "done" }; } });
`;
    const zip = createZipBuffer([
      { name: "manifest.json", content: JSON.stringify(manifest, null, 2) },
      { name: "index.ts", content: v1Code },
      { name: "assets/btn.png", content: pngBytes },
    ]);
    const installed = await ctx.scriptInstaller.installZip(zip, { activate: true });
    syncInstalledVersionToRepos(ctx, installed, v1Code, true);

    // Update source via MCP pilot_save_script (v1.0.1) without re-uploading assets/btn.png
    const saveRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 40,
      method: "tools/call",
      params: {
        name: "pilot_save_script",
        arguments: {
          scriptId: "custom.with_asset",
          name: "With Asset Updated",
          version: "1.0.1",
          platforms: ["headless"],
          permissions: [],
          sourceCode: v1Code.replace('"done"', '"waiting"'),
        },
      },
    });
    expect((saveRes?.result as { isError?: boolean } | undefined)?.isError).toBeUndefined();

    const active = ctx.scriptVersionRepo.getActive("custom.with_asset");
    expect(active?.version).toBe("1.0.1");
    const files = active ? collectExportFiles(active.installDir) : [];
    const asset = files.find((f) => f.name === "assets/btn.png");
    expect(asset).toBeDefined();
    expect(Buffer.from(asset?.content ?? []).equals(pngBytes)).toBe(true);
  });

  it("returns structured errors for unknown tools and unknown JSON-RPC methods", async () => {
    const ctx = makeCtx();
    const unknownTool = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 20,
      method: "tools/call",
      params: { name: "pilot_unknown", arguments: {} },
    });
    expect((unknownTool?.result as { isError?: boolean } | undefined)?.isError).toBe(true);

    const unknownMethod = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 21,
      method: "prompts/list",
    });
    expect(unknownMethod?.error?.code).toBe(-32601);
  });
});
