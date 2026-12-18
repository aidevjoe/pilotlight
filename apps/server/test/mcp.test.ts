import { createHash } from "node:crypto";
import fs from "node:fs";
import { deflateSync } from "node:zlib";
import type { DeviceAdapter, PlatformAdapter } from "@pilot/contracts";
import { createZipBuffer } from "@pilot/script-runner";
import { SqliteDatabase } from "@pilot/storage";
import { afterEach, describe, expect, it } from "vitest";
import { createControlPlaneContext } from "../src/context.js";
import { handleMcpJsonRpc, MCP_PROTOCOL_VERSION, SERVER_MCP_TOOLS } from "../src/routes/mcp.js";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = (CRC_TABLE[(c ^ (buf[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBytes = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([len, typeBytes, data, crc]);
}

function encodeRgbaPng(
  width: number,
  height: number,
  pixelAt: (x: number, y: number) => [number, number, number, number],
): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelAt(x, y);
      const off = rowStart + 1 + x * 4;
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
      raw[off + 3] = a;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function makeSyntheticPatternImages() {
  const screenW = 80;
  const screenH = 80;
  const iconX = 24;
  const iconY = 30;
  const iconW = 16;
  const iconH = 16;
  const isIconPixel = (lx: number, ly: number): [number, number, number, number] => {
    const onDiag = Math.abs(lx - ly) <= 1 || Math.abs(lx + ly - (iconW - 1)) <= 1;
    const onBorder = lx === 0 || ly === 0 || lx === iconW - 1 || ly === iconH - 1;
    if (onBorder) return [240, 180, 40, 255];
    if (onDiag) return [250, 250, 250, 255];
    return [35, 95, 190, 255];
  };
  const screenPng = encodeRgbaPng(screenW, screenH, (x, y) => {
    if (x >= iconX && x < iconX + iconW && y >= iconY && y < iconY + iconH) {
      return isIconPixel(x - iconX, y - iconY);
    }
    const v = 25 + ((x * 3 + y * 5) % 25);
    return [v, v, v, 255];
  });
  const templatePng = encodeRgbaPng(iconW, iconH, (x, y) => isIconPixel(x, y));
  return { screenPng, templatePng, screenW, screenH, iconX, iconY, iconW, iconH };
}

describe("server Streamable HTTP MCP", () => {
  const openDbs: SqliteDatabase[] = [];
  const runtimeDirs: string[] = [];

  function makeCtx(mode: "full" | "headless" = "full", platformAdapter?: PlatformAdapter) {
    const db = new SqliteDatabase(":memory:");
    openDbs.push(db);
    const ctx = createControlPlaneContext({
      db,
      mode,
      platformAdapter,
      assetsDir: "/tmp/pilotlight-test-assets",
      authPolicy: { disabled: true },
    });
    runtimeDirs.push(ctx.runtimeDir);
    return ctx;
  }

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
    while (runtimeDirs.length > 0) {
      const dir = runtimeDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles initialize, ping, notifications, and lists all 39 MCP tools", async () => {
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
    expect(names).toContain("pilot_upsert_env_var");
    expect(names).toContain("pilot_rollback_script");
    expect(names).toContain("pilot_get_run_health");
    expect(names).toContain("pilot_list_runs");
    expect(names).toContain("pilot_get_sdk_docs");
    expect(names).toContain("pilot_get_foreground");
    expect(names).toContain("pilot_list_interventions");
    expect(names).toContain("pilot_resolve_intervention");
    expect(names).toContain("pilot_match_template");
    expect(names).toContain("pilot_get_script_asset");
    expect(names).toContain("pilot_put_script_asset");
    expect(names).toContain("pilot_get_run_artifact");
    expect(names).toContain("pilot_get_run_frame");
    expect(names).toContain("pilot_script_store");
    expect(names).toContain("pilot_device_diagnose");
    expect(names).toContain("pilot_install_zip");
    expect(names).toContain("pilot_import_http_script");
    expect(SERVER_MCP_TOOLS).toHaveLength(38);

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
    expect(headlessTools).toHaveLength(28);
    expect(headlessTools.some((t) => t.name === "pilot_screenshot_device")).toBe(false);
    expect(headlessTools.some((t) => t.name === "pilot_match_template")).toBe(false);
    expect(headlessTools.some((t) => t.name === "pilot_device_diagnose")).toBe(false);
    expect(headlessTools.some((t) => t.name === "pilot_eval_snippet")).toBe(true);
    expect(headlessTools.some((t) => t.name === "pilot_get_script_asset")).toBe(true);
    expect(headlessTools.some((t) => t.name === "pilot_put_script_asset")).toBe(true);
    expect(headlessTools.some((t) => t.name === "pilot_get_run_artifact")).toBe(true);
    expect(headlessTools.some((t) => t.name === "pilot_get_run_frame")).toBe(true);
    expect(headlessTools.some((t) => t.name === "pilot_script_store")).toBe(true);
    expect(headlessTools.some((t) => t.name === "pilot_install_zip")).toBe(true);
    expect(headlessTools.some((t) => t.name === "pilot_import_http_script")).toBe(true);

    const blockedCall = await handleMcpJsonRpc(headlessCtx, {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "pilot_screenshot_device", arguments: { deviceId: "android:test" } },
    });
    expect((blockedCall?.result as { isError?: boolean } | undefined)?.isError).toBe(true);

    const blockedMatch = await handleMcpJsonRpc(headlessCtx, {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "pilot_match_template", arguments: {} },
    });
    expect((blockedMatch?.result as { isError?: boolean } | undefined)?.isError).toBe(true);

    const blockedDiagnose = await handleMcpJsonRpc(headlessCtx, {
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: { name: "pilot_device_diagnose", arguments: { deviceId: "android:test" } },
    });
    expect((blockedDiagnose?.result as { isError?: boolean } | undefined)?.isError).toBe(true);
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
      actions: [{ deviceId: "android:test", kind: "click", label: "Confirm", ts: Date.now() }],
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
          times: ["08:30"],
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

    // Roll back to v1.0.0 via MCP pilot_rollback_script
    const rollbackRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 41,
      method: "tools/call",
      params: {
        name: "pilot_rollback_script",
        arguments: { scriptId: "custom.with_asset" },
      },
    });
    expect((rollbackRes?.result as { isError?: boolean } | undefined)?.isError).toBeUndefined();
    const rollbackPayload = JSON.parse(
      (rollbackRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}",
    ) as { ok: boolean; activeVersion: string };
    expect(rollbackPayload.ok).toBe(true);
    expect(rollbackPayload.activeVersion).toBe("1.0.0");
    expect(ctx.scriptVersionRepo.getActive("custom.with_asset")?.version).toBe("1.0.0");
  });

  it("supports controlled env var upsert with overwrite guard and run health summary", async () => {
    const ctx = makeCtx();

    // Create env var via pilot_upsert_env_var (response never contains plaintext value)
    const createRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 50,
      method: "tools/call",
      params: {
        name: "pilot_upsert_env_var",
        arguments: {
          name: "TEST_API_KEY",
          value: "super-secret-v1",
          remark: "Staging",
          tags: ["staging"],
        },
      },
    });
    const createText =
      (createRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}";
    expect(createText).not.toContain("super-secret-v1");
    const created = JSON.parse(createText) as {
      ok: boolean;
      created: boolean;
      item: { id: string; name: string; remark?: string; enabled: boolean };
    };
    expect(created.ok).toBe(true);
    expect(created.created).toBe(true);
    expect(created.item.name).toBe("TEST_API_KEY");

    // Refuses to overwrite existing value without overwriteValue: true
    const blockedOverwrite = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 51,
      method: "tools/call",
      params: {
        name: "pilot_upsert_env_var",
        arguments: {
          id: created.item.id,
          value: "super-secret-v2",
        },
      },
    });
    expect((blockedOverwrite?.result as { isError?: boolean } | undefined)?.isError).toBe(true);

    // Allows rotating value when overwriteValue: true and marking expired status
    const rotateRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 52,
      method: "tools/call",
      params: {
        name: "pilot_upsert_env_var",
        arguments: {
          id: created.item.id,
          value: "super-secret-v2",
          overwriteValue: true,
          status: "expired",
          statusMessage: "401 Unauthorized",
        },
      },
    });
    const rotateText =
      (rotateRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}";
    expect(rotateText).not.toContain("super-secret-v2");
    expect(ctx.envRepo.getById(created.item.id)?.value).toBe("super-secret-v2");
    expect(ctx.envRepo.getById(created.item.id)?.status).toBe("expired");

    // pilot_get_run_health returns 7-day trend and abnormal env vars
    const healthRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 53,
      method: "tools/call",
      params: {
        name: "pilot_get_run_health",
        arguments: { days: 7 },
      },
    });
    const healthPayload = JSON.parse(
      (healthRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}",
    ) as {
      days: number;
      dailyTrend: unknown[];
      abnormalEnvs: Array<{ name: string; status: string }>;
    };
    expect(healthPayload.days).toBe(7);
    expect(healthPayload.dailyTrend).toHaveLength(7);
    expect(
      healthPayload.abnormalEnvs.some((e) => e.name === "TEST_API_KEY" && e.status === "expired"),
    ).toBe(true);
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

  it("validates pilot_save_schedule inputs, preserves existing advanced fields on partial update, and audits high-risk MCP tools", async () => {
    const ctx = makeCtx();

    // 1. Invalid time / cronExpr rejected by unified schedule-service validation
    const badTime = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 60,
      method: "tools/call",
      params: {
        name: "pilot_save_schedule",
        arguments: {
          id: "sched-bad",
          label: "Bad Time",
          targetKind: "headless",
          steps: ["script:custom.demo"],
          times: ["99:99"],
        },
      },
    });
    expect((badTime?.result as { isError?: boolean } | undefined)?.isError).toBe(true);

    const badCron = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 61,
      method: "tools/call",
      params: {
        name: "pilot_save_schedule",
        arguments: {
          id: "sched-bad-cron",
          label: "Bad Cron",
          scheduleType: "cron",
          cronExpr: "not a cron",
          targetKind: "headless",
          steps: ["script:custom.demo"],
        },
      },
    });
    expect((badCron?.result as { isError?: boolean } | undefined)?.isError).toBe(true);

    // 2. Seed rich schedule with custom jitter, retryLimit, targetIds, and a cached nextFireAt
    ctx.scheduleRepo.upsertSchedule({
      id: "sched-rich",
      label: "Rich Schedule",
      enabled: true,
      scheduleType: "window",
      targetKind: "device",
      targetIds: ["android:dev-1"],
      times: ["08:00"],
      jitter: {
        enabled: true,
        mode: "offset",
        offsetMin: -180,
        offsetMax: 180,
        granularity: "second",
        deviceStagger: true,
        staggerSeconds: 25,
      },
      overlap: "queue",
      catchup: true,
      catchupWindowSeconds: 600,
      taskTimeoutSeconds: 900,
      retryLimit: 3,
      retryDelaySeconds: 45,
      steps: ["script:custom.demo"],
      taskKinds: ["daily"],
    });
    ctx.scheduleRepo.saveState({
      scheduleId: "sched-rich",
      targetKind: "device",
      targetId: "android:dev-1",
      nextFireAt: Date.now() + 86_400_000,
      history: [],
    });

    // Partial update via MCP only changing time -> preserves jitter/retryLimit/targetIds and resets nextFireAt
    const partialRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 62,
      method: "tools/call",
      params: {
        name: "pilot_save_schedule",
        arguments: {
          id: "sched-rich",
          label: "Rich Schedule Updated",
          times: ["10:30"],
        },
      },
    });
    expect((partialRes?.result as { isError?: boolean } | undefined)?.isError).toBeUndefined();
    const updatedSched = ctx.scheduleRepo.getSchedule("sched-rich");
    expect(updatedSched?.times).toEqual(["10:30"]);
    expect(updatedSched?.targetIds).toEqual(["android:dev-1"]);
    expect(updatedSched?.retryLimit).toBe(3);
    expect(updatedSched?.overlap).toBe("queue");
    expect(updatedSched?.jitter.enabled).toBe(true);
    expect(updatedSched?.jitter.offsetMax).toBe(180);
    expect(updatedSched?.jitter.staggerSeconds).toBe(25);
    expect(ctx.scheduleRepo.getState("sched-rich", "android:dev-1")?.nextFireAt).toBeUndefined();

    // 3. High-risk MCP tool calls write audit log records with actorType: "mcp"
    const { setRequestActor } = await import("../src/audit.js");
    const fakeReq = { headers: {} } as unknown as import("node:http").IncomingMessage;
    setRequestActor(fakeReq, {
      actorType: "token",
      actorId: "tok-1",
      actorLabel: "agent-bot",
      ip: "127.0.0.1",
    });

    const evalRes = await handleMcpJsonRpc(
      ctx,
      {
        jsonrpc: "2.0",
        id: 63,
        method: "tools/call",
        params: {
          name: "pilot_eval_snippet",
          arguments: {
            code: "return 42;",
          },
        },
      },
      fakeReq,
    );
    expect((evalRes?.result as { isError?: boolean } | undefined)?.isError).toBeUndefined();

    const evalAudit = ctx.auditRepo.query({ action: "script.eval_snippet" }).items[0];
    expect(evalAudit).toBeDefined();
    expect(evalAudit?.actorType).toBe("mcp");
    expect(evalAudit?.actorLabel).toBe("MCP · agent-bot");
    expect(evalAudit?.outcome).toBe("success");

    // pilot_cancel_run writes run.cancel audit entry with actorType: "mcp"
    const cancelRes = await handleMcpJsonRpc(
      ctx,
      {
        jsonrpc: "2.0",
        id: 64,
        method: "tools/call",
        params: {
          name: "pilot_cancel_run",
          arguments: { runId: "non-existent-run" },
        },
      },
      fakeReq,
    );
    expect((cancelRes?.result as { isError?: boolean } | undefined)?.isError).toBeUndefined();
    const cancelAudit = ctx.auditRepo.query({ action: "run.cancel" }).items[0];
    expect(cancelAudit).toBeDefined();
    expect(cancelAudit?.actorType).toBe("mcp");
    expect(cancelAudit?.actorLabel).toBe("MCP · agent-bot");
    expect(cancelAudit?.detail?.stopped).toBe(false);
  });

  it("supports compact script metadata/source toggles and script image asset CRUD via MCP", async () => {
    const ctx = makeCtx();
    const { templatePng } = makeSyntheticPatternImages();
    const entryCode = `import { defineHeadlessScript } from "@pilot/script-sdk";
import { helper } from "./src/helper.js";
export default defineHeadlessScript({
  async run() {
    return { status: "done", summary: helper() };
  },
});
`;
    const helperCode = `export function helper() { return "helper-ok"; }
`;

    const saveRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 70,
      method: "tools/call",
      params: {
        name: "pilot_save_script",
        arguments: {
          scriptId: "custom.compact_demo",
          name: "Compact Demo",
          version: "1.0.0",
          platforms: ["headless"],
          permissions: [],
          files: [
            { path: "index.ts", content: entryCode },
            { path: "src/helper.ts", content: helperCode },
          ],
        },
      },
    });
    expect((saveRes?.result as { isError?: boolean } | undefined)?.isError).toBeUndefined();

    // 1. pilot_list_scripts omits sourceCode by default, includes it when includeSource: true
    const listCompactRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 71,
      method: "tools/call",
      params: { name: "pilot_list_scripts", arguments: {} },
    });
    const listCompact = JSON.parse(
      (listCompactRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}",
    ) as { items: Array<{ scriptId: string; sourceCode?: string }> };
    const compactItem = listCompact.items.find((s) => s.scriptId === "custom.compact_demo");
    expect(compactItem).toBeDefined();
    expect(compactItem?.sourceCode).toBeUndefined();

    const listFullRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 72,
      method: "tools/call",
      params: { name: "pilot_list_scripts", arguments: { includeSource: true } },
    });
    const listFull = JSON.parse(
      (listFullRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}",
    ) as { items: Array<{ scriptId: string; sourceCode?: string }> };
    expect(listFull.items.find((s) => s.scriptId === "custom.compact_demo")?.sourceCode).toContain(
      "defineHeadlessScript",
    );

    // 2. pilot_put_script_asset writes PNG asset, rejects path traversal, and audits mutation
    const { setRequestActor } = await import("../src/audit.js");
    const fakeReq = { headers: {} } as unknown as import("node:http").IncomingMessage;
    setRequestActor(fakeReq, {
      actorType: "token",
      actorId: "tok-asset",
      actorLabel: "asset-bot",
      ip: "127.0.0.1",
    });

    const badPathRes = await handleMcpJsonRpc(
      ctx,
      {
        jsonrpc: "2.0",
        id: 73,
        method: "tools/call",
        params: {
          name: "pilot_put_script_asset",
          arguments: {
            scriptId: "custom.compact_demo",
            path: "../escape.png",
            contentBase64: templatePng.toString("base64"),
          },
        },
      },
      fakeReq,
    );
    expect((badPathRes?.result as { isError?: boolean } | undefined)?.isError).toBe(true);

    const putAssetRes = await handleMcpJsonRpc(
      ctx,
      {
        jsonrpc: "2.0",
        id: 74,
        method: "tools/call",
        params: {
          name: "pilot_put_script_asset",
          arguments: {
            scriptId: "custom.compact_demo",
            path: "assets/close.png",
            contentBase64: `data:image/png;base64,${templatePng.toString("base64")}`,
          },
        },
      },
      fakeReq,
    );
    expect((putAssetRes?.result as { isError?: boolean } | undefined)?.isError).toBeUndefined();
    expect(ctx.auditRepo.query({ action: "script.asset_put" }).items[0]?.actorType).toBe("mcp");

    // 3. pilot_get_script supports includeSource: false and paths filter while returning versions/filePaths/assets
    const getMetaRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 75,
      method: "tools/call",
      params: {
        name: "pilot_get_script",
        arguments: { scriptId: "custom.compact_demo", includeSource: false },
      },
    });
    const getMeta = JSON.parse(
      (getMetaRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}",
    ) as {
      enabled: boolean;
      versions: Array<{ version: string; isActive: boolean }>;
      filePaths: Array<{ path: string; sizeBytes: number }>;
      assets: Array<{ path: string; sizeBytes: number }>;
      files?: Array<{ path: string; content: string }>;
    };
    expect(getMeta.enabled).toBe(true);
    expect(getMeta.files).toBeUndefined();
    expect(getMeta.versions).toHaveLength(1);
    expect(getMeta.versions[0]?.version).toBe("1.0.0");
    expect(getMeta.filePaths.map((f) => f.path)).toEqual(["index.ts", "src/helper.ts"]);
    expect(getMeta.assets.map((a) => a.path)).toEqual(["assets/close.png"]);

    const getSubsetRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 76,
      method: "tools/call",
      params: {
        name: "pilot_get_script",
        arguments: { scriptId: "custom.compact_demo", paths: ["src/helper.ts"] },
      },
    });
    const getSubset = JSON.parse(
      (getSubsetRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}",
    ) as { files: Array<{ path: string; content: string }> };
    expect(getSubset.files).toHaveLength(1);
    expect(getSubset.files[0]?.path).toBe("src/helper.ts");
    expect(getSubset.files[0]?.content).toContain("helper-ok");

    // 4. pilot_get_script_asset returns multimodal image block + metadata
    const getAssetRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 77,
      method: "tools/call",
      params: {
        name: "pilot_get_script_asset",
        arguments: { scriptId: "custom.compact_demo", path: "assets/close.png" },
      },
    });
    const assetContent =
      (
        getAssetRes?.result as {
          isError?: boolean;
          content: Array<{ type: string; data?: string; mimeType?: string; text?: string }>;
        }
      )?.content ?? [];
    expect(assetContent[0]?.type).toBe("image");
    expect(assetContent[0]?.mimeType).toBe("image/png");
    expect(assetContent[0]?.data).toBe(templatePng.toString("base64"));
    expect(assetContent[1]?.text).toContain("assets/close.png");

    // 5. Delete asset via pilot_put_script_asset(delete: true)
    const delAssetRes = await handleMcpJsonRpc(
      ctx,
      {
        jsonrpc: "2.0",
        id: 78,
        method: "tools/call",
        params: {
          name: "pilot_put_script_asset",
          arguments: {
            scriptId: "custom.compact_demo",
            path: "assets/close.png",
            delete: true,
          },
        },
      },
      fakeReq,
    );
    expect((delAssetRes?.result as { isError?: boolean } | undefined)?.isError).toBeUndefined();
    expect(ctx.auditRepo.query({ action: "script.asset_delete" }).items[0]?.actorType).toBe("mcp");

    const getDeletedAsset = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 79,
      method: "tools/call",
      params: {
        name: "pilot_get_script_asset",
        arguments: { scriptId: "custom.compact_demo", path: "assets/close.png" },
      },
    });
    expect((getDeletedAsset?.result as { isError?: boolean } | undefined)?.isError).toBe(true);
  });

  it("supports filtered run logs, exact frame retrieval, and multimodal/text run artifact retrieval", async () => {
    const ctx = makeCtx();
    const { screenPng } = makeSyntheticPatternImages();
    const now = Date.now();
    ctx.runRepo.createRun({
      runId: "run-diag-1",
      targetKind: "device",
      targetId: "android:diag",
      runKind: "script",
      label: "Diag Run",
      scriptId: "custom.diag",
    });

    ctx.runRepo.saveScreenFrame("run-diag-1", {
      frameSeq: 12,
      capturedAt: now,
      packageName: "com.demo.shop",
      source: "ocr",
      screenSize: "1080x2400",
      nodeCount: 2,
      nodes: [
        { text: "Primary Action", source: "ocr", bounds: [100, 200, 400, 280] },
        { text: "Close", source: "ocr", bounds: [900, 120, 980, 200] },
      ],
      unpositionedText: ["Status Banner"],
    });

    const e1 = ctx.runRepo.appendEvent({
      runId: "run-diag-1",
      targetKind: "device",
      targetId: "android:diag",
      ts: now,
      level: "debug",
      kind: "action",
      message: "findImage close.png 0 hit",
      frameSeq: 10,
    });
    const e2 = ctx.runRepo.appendEvent({
      runId: "run-diag-1",
      targetKind: "device",
      targetId: "android:diag",
      ts: now + 10,
      level: "info",
      kind: "decision",
      message: "popup detected",
      reason: "matched reward modal",
      frameSeq: 12,
    });
    const e3 = ctx.runRepo.appendEvent({
      runId: "run-diag-1",
      targetKind: "device",
      targetId: "android:diag",
      ts: now + 20,
      level: "error",
      kind: "log",
      message: "reward timeout after retry",
      frameSeq: 15,
    });

    const pngArt = await ctx.artifactStore.save("run-diag-1", {
      name: "popup.png",
      content: new Uint8Array(screenPng),
      mimeType: "image/png",
    });
    const jsonArt = await ctx.artifactStore.save("run-diag-1", {
      name: "report.json",
      content: new Uint8Array(Buffer.from(JSON.stringify({ ok: false, step: 3 }), "utf8")),
      mimeType: "application/json",
    });

    // 1. pilot_get_run filters by levels, kinds, grep, frameRange, and sinceSeq
    const filteredRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 80,
      method: "tools/call",
      params: {
        name: "pilot_get_run",
        arguments: {
          runId: "run-diag-1",
          levels: ["info", "error"],
          kinds: ["decision"],
          grep: "reward modal",
          frameRange: [11, 14],
        },
      },
    });
    const filtered = JSON.parse(
      (filteredRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}",
    ) as {
      events: Array<{ seq: number; message: string; frameSeq?: number }>;
      logMeta: { totalCount: number; returnedCount: number };
      artifacts: Array<{ artifactId: string; name: string }>;
    };
    expect(filtered.events).toHaveLength(1);
    expect(filtered.events[0]?.seq).toBe(e2.seq);
    expect(filtered.events[0]?.frameSeq).toBe(12);
    expect(filtered.logMeta.totalCount).toBe(1);
    expect(filtered.artifacts).toHaveLength(2);

    const cursorRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 81,
      method: "tools/call",
      params: {
        name: "pilot_get_run",
        arguments: {
          runId: "run-diag-1",
          includeDebug: true,
          sinceSeq: e1.seq,
          beforeSeq: e3.seq,
        },
      },
    });
    const cursor = JSON.parse(
      (cursorRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}",
    ) as { events: Array<{ seq: number }> };
    expect(cursor.events.map((e) => e.seq)).toEqual([e2.seq]);

    // 2. pilot_get_run_frame retrieves deduplicated frame #12 and rejects invalid frameSeq
    const frameRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 82,
      method: "tools/call",
      params: { name: "pilot_get_run_frame", arguments: { runId: "run-diag-1", frameSeq: 12 } },
    });
    const framePayload = JSON.parse(
      (frameRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]?.text ??
        "{}",
    ) as {
      runId: string;
      frame: { frameSeq: number; packageName: string; nodes: Array<{ text: string }> };
    };
    expect(framePayload.runId).toBe("run-diag-1");
    expect(framePayload.frame.frameSeq).toBe(12);
    expect(framePayload.frame.packageName).toBe("com.demo.shop");
    expect(framePayload.frame.nodes.map((n) => n.text)).toEqual(["Primary Action", "Close"]);

    const missingFrameRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 83,
      method: "tools/call",
      params: { name: "pilot_get_run_frame", arguments: { runId: "run-diag-1", frameSeq: 999 } },
    });
    expect((missingFrameRes?.result as { isError?: boolean } | undefined)?.isError).toBe(true);

    // 3. pilot_get_run_artifact returns multimodal image for PNG and UTF-8 text for JSON
    const pngArtRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 84,
      method: "tools/call",
      params: {
        name: "pilot_get_run_artifact",
        arguments: { runId: "run-diag-1", artifactId: pngArt.artifactId },
      },
    });
    const pngArtContent =
      (
        pngArtRes?.result as {
          content: Array<{ type: string; data?: string; mimeType?: string; text?: string }>;
        }
      )?.content ?? [];
    expect(pngArtContent[0]?.type).toBe("image");
    expect(pngArtContent[0]?.mimeType).toBe("image/png");
    expect(pngArtContent[0]?.data).toBe(screenPng.toString("base64"));
    expect(pngArtContent[1]?.text).toContain("popup.png");

    const jsonArtRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 85,
      method: "tools/call",
      params: {
        name: "pilot_get_run_artifact",
        arguments: { runId: "run-diag-1", artifactId: jsonArt.artifactId },
      },
    });
    const jsonArtPayload = JSON.parse(
      (jsonArtRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}",
    ) as { encoding: string; truncated: boolean; text: string };
    expect(jsonArtPayload.encoding).toBe("utf8");
    expect(jsonArtPayload.truncated).toBe(false);
    expect(JSON.parse(jsonArtPayload.text)).toEqual({ ok: false, step: 3 });
  });

  it("supports offline template matching via pilot_match_template against artifacts, failure snapshots, and screenshotBase64", async () => {
    const ctx = makeCtx();
    const { screenPng, templatePng, screenW, screenH, iconX, iconY, iconW, iconH } =
      makeSyntheticPatternImages();

    // Seed a script + template asset
    await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 90,
      method: "tools/call",
      params: {
        name: "pilot_save_script",
        arguments: {
          scriptId: "custom.tpl_demo",
          name: "Template Demo",
          platforms: ["android"],
          permissions: ["device.read"],
          sourceCode: `import { defineScript } from "@pilot/script-sdk";
export default defineScript({ async run() { return { status: "done" }; } });
`,
        },
      },
    });
    await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 91,
      method: "tools/call",
      params: {
        name: "pilot_put_script_asset",
        arguments: {
          scriptId: "custom.tpl_demo",
          path: "assets/icon.png",
          contentBase64: templatePng.toString("base64"),
        },
      },
    });

    // Seed a run with both an image artifact and a failure snapshot
    ctx.runRepo.createRun({
      runId: "run-tpl-1",
      targetKind: "device",
      targetId: "android:tpl",
      runKind: "script",
      label: "Template Run",
      scriptId: "custom.tpl_demo",
    });
    const shotArt = await ctx.artifactStore.save("run-tpl-1", {
      name: "screen.png",
      content: new Uint8Array(screenPng),
      mimeType: "image/png",
    });
    ctx.runRepo.saveFailureSnapshot({
      runId: "run-tpl-1",
      deviceId: "android:tpl",
      capturedAt: Date.now(),
      mime: "image/png",
      width: screenW,
      height: screenH,
      image: new Uint8Array(screenPng),
      actions: [],
      errorMessage: "Template miss",
    });

    // 1. Match script asset against saved run artifact + attach multimodal screenshot
    const artMatchRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 92,
      method: "tools/call",
      params: {
        name: "pilot_match_template",
        arguments: {
          scriptId: "custom.tpl_demo",
          assetPath: "assets/icon.png",
          runId: "run-tpl-1",
          artifactId: shotArt.artifactId,
          mode: "pixel",
          threshold: 0.9,
          includeScreenshot: true,
        },
      },
    });
    const artMatchContent =
      (
        artMatchRes?.result as {
          isError?: boolean;
          content: Array<{ type: string; data?: string; mimeType?: string; text?: string }>;
        }
      )?.content ?? [];
    expect((artMatchRes?.result as { isError?: boolean } | undefined)?.isError).toBeUndefined();
    expect(artMatchContent[0]?.type).toBe("image");
    expect(artMatchContent[0]?.mimeType).toBe("image/png");
    const artMatchJson = JSON.parse(artMatchContent[1]?.text ?? "{}") as {
      ok: boolean;
      source: string;
      hitCount: number;
      hits: Array<{ center: { x: number; y: number }; score: number }>;
    };
    expect(artMatchJson.ok).toBe(true);
    expect(artMatchJson.source).toBe("artifact");
    expect(artMatchJson.hitCount).toBeGreaterThanOrEqual(1);
    expect(artMatchJson.hits[0]?.center.x).toBeCloseTo(iconX + iconW / 2, 0);
    expect(artMatchJson.hits[0]?.center.y).toBeCloseTo(iconY + iconH / 2, 0);

    // 2. Match templateBase64 against failureSnapshotRunId
    const snapMatchRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 93,
      method: "tools/call",
      params: {
        name: "pilot_match_template",
        arguments: {
          templateBase64: templatePng.toString("base64"),
          failureSnapshotRunId: "run-tpl-1",
          mode: "pixel",
          threshold: 0.85,
        },
      },
    });
    const snapMatchJson = JSON.parse(
      (snapMatchRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}",
    ) as { ok: boolean; source: string; deviceId?: string; hitCount: number };
    expect(snapMatchJson.ok).toBe(true);
    expect(snapMatchJson.source).toBe("failure_snapshot");
    expect(snapMatchJson.deviceId).toBe("android:tpl");
    expect(snapMatchJson.hitCount).toBeGreaterThanOrEqual(1);

    // 3. Match against raw screenshotBase64 with custom scales & maxResults
    const rawMatchRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 94,
      method: "tools/call",
      params: {
        name: "pilot_match_template",
        arguments: {
          templateBase64: templatePng.toString("base64"),
          screenshotBase64: screenPng.toString("base64"),
          mode: "pixel",
          threshold: 0.85,
          scales: [1.0],
          maxResults: 3,
        },
      },
    });
    const rawMatchJson = JSON.parse(
      (rawMatchRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}",
    ) as { ok: boolean; source: string; hitCount: number };
    expect(rawMatchJson.ok).toBe(true);
    expect(rawMatchJson.source).toBe("snapshot");
    expect(rawMatchJson.hitCount).toBeGreaterThanOrEqual(1);
  });

  it("supports pilot_run_script waitSec & dryRun and pilot_eval_snippet dryRun & multimodal/text artifacts", async () => {
    const ctx = makeCtx();
    const { templatePng } = makeSyntheticPatternImages();

    // Save a headless script that writes KV, emits structured output, and saves an artifact
    await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 100,
      method: "tools/call",
      params: {
        name: "pilot_save_script",
        arguments: {
          scriptId: "custom.sync_demo",
          name: "Sync Demo",
          platforms: ["headless"],
          permissions: ["kv.rw"],
          sourceCode: `import { defineHeadlessScript } from "@pilot/script-sdk";
export default defineHeadlessScript({
  async run(ctx) {
    await ctx.store.set("ran", ctx.run.dryRun ? "dry" : "live");
    await ctx.run.saveArtifact("result.json", JSON.stringify({ dryRun: ctx.run.dryRun }), "application/json");
    ctx.log.info("sync demo executed");
    return { status: "done", summary: ctx.run.dryRun ? "dry-ok" : "live-ok", data: { mode: ctx.run.dryRun ? "dry" : "live" } };
  },
});
`,
        },
      },
    });

    // 1. pilot_run_script with dryRun: true + waitSec: 15
    const dryRunRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 101,
      method: "tools/call",
      params: {
        name: "pilot_run_script",
        arguments: {
          scriptId: "custom.sync_demo",
          targetKind: "headless",
          dryRun: true,
          busyPolicy: "queue",
          waitSec: 15,
        },
      },
    });
    const dryPayload = JSON.parse(
      (dryRunRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}",
    ) as {
      ok: boolean;
      waited: boolean;
      completed: boolean;
      run: { status: string; output?: { mode?: string } } | null;
      artifacts: Array<{ name: string }>;
      recentEvents: Array<{ message: string }>;
    };
    expect(dryPayload.ok).toBe(true);
    expect(dryPayload.waited).toBe(true);
    expect(dryPayload.completed).toBe(true);
    expect(dryPayload.run?.status).toBe("success");
    expect(dryPayload.run?.output?.mode).toBe("dry");
    // dryRun uses in-memory artifacts and isolates KV writes
    expect(dryPayload.artifacts).toEqual([]);
    expect(dryPayload.recentEvents.some((e) => e.message.includes("sync demo executed"))).toBe(
      true,
    );
    expect(ctx.kvRepo.get("script:custom.sync_demo", "ran")).toBeUndefined();

    // Live run with waitSec: 15 persists KV + artifact and returns both
    const liveRunRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 1015,
      method: "tools/call",
      params: {
        name: "pilot_run_script",
        arguments: {
          scriptId: "custom.sync_demo",
          targetKind: "headless",
          waitSec: 15,
        },
      },
    });
    const livePayload = JSON.parse(
      (liveRunRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}",
    ) as {
      ok: boolean;
      waited: boolean;
      completed: boolean;
      run: { status: string; output?: { mode?: string } } | null;
      artifacts: Array<{ name: string }>;
    };
    expect(livePayload.ok).toBe(true);
    expect(livePayload.waited).toBe(true);
    expect(livePayload.completed).toBe(true);
    expect(livePayload.run?.status).toBe("success");
    expect(livePayload.run?.output?.mode).toBe("live");
    expect(livePayload.artifacts.map((a) => a.name)).toContain("result.json");
    expect(ctx.kvRepo.get("script:custom.sync_demo", "ran")).toBe("live");

    // Reject out-of-range waitSec
    const badWaitRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 102,
      method: "tools/call",
      params: {
        name: "pilot_run_script",
        arguments: { scriptId: "custom.sync_demo", waitSec: 999 },
      },
    });
    expect((badWaitRes?.result as { isError?: boolean } | undefined)?.isError).toBe(true);

    // 2. pilot_eval_snippet with dryRun: true and PNG + JSON artifacts
    const evalRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 103,
      method: "tools/call",
      params: {
        name: "pilot_eval_snippet",
        arguments: {
          scriptId: "custom.sync_demo",
          permissions: ["kv.rw"],
          dryRun: true,
          code: `await ctx.store.set("ephemeral", "nope");
const pngBytes = Uint8Array.from(atob(${JSON.stringify(templatePng.toString("base64"))}), (c) => c.charCodeAt(0));
await ctx.run.saveArtifact("probe.png", pngBytes, "image/png");
await ctx.run.saveArtifact("probe.json", JSON.stringify({ ok: 1 }), "application/json");
return { dryRun: ctx.run.dryRun };`,
        },
      },
    });
    const evalBlocks =
      (
        evalRes?.result as
          | { content?: Array<{ type: string; mimeType?: string; data?: string; text?: string }> }
          | undefined
      )?.content ?? [];
    expect(evalBlocks.some((b) => b.type === "image" && b.mimeType === "image/png")).toBe(true);
    const evalTextBlock = evalBlocks.find((b) => b.type === "text");
    const evalJson = JSON.parse(evalTextBlock?.text ?? "{}") as {
      ok: boolean;
      output?: { dryRun?: boolean };
      artifactContents?: unknown;
      textArtifacts?: Array<{ name: string; text: string }>;
    };
    expect(evalJson.ok).toBe(true);
    expect(evalJson.output?.dryRun).toBe(true);
    expect(evalJson.artifactContents).toBeUndefined();
    expect(evalJson.textArtifacts).toHaveLength(1);
    expect(evalJson.textArtifacts?.[0]?.name).toBe("probe.json");
    expect(JSON.parse(evalJson.textArtifacts?.[0]?.text ?? "{}")).toEqual({ ok: 1 });
    expect(ctx.kvRepo.get("script:custom.sync_demo", "ephemeral")).toBeUndefined();

    // 3. pilot_eval_snippet with includeArtifacts: false omits multimodal image and textArtifacts
    const evalNoArtRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 104,
      method: "tools/call",
      params: {
        name: "pilot_eval_snippet",
        arguments: {
          includeArtifacts: false,
          code: `await ctx.run.saveArtifact("note.txt", "hello", "text/plain");
return "done";`,
        },
      },
    });
    const evalNoArtBlocks =
      (evalNoArtRes?.result as { content?: Array<{ type: string; text?: string }> } | undefined)
        ?.content ?? [];
    expect(evalNoArtBlocks).toHaveLength(1);
    const evalNoArtJson = JSON.parse(evalNoArtBlocks[0]?.text ?? "{}") as {
      artifacts?: Array<{ name: string }>;
      textArtifacts?: unknown;
      artifactContents?: unknown;
    };
    expect(evalNoArtJson.artifacts?.map((a) => a.name)).toContain("note.txt");
    expect(evalNoArtJson.textArtifacts).toBeUndefined();
    expect(evalNoArtJson.artifactContents).toBeUndefined();
  });

  it("supports pilot_inspect_device filters/screenshot/hierarchy, extended gestures, pilot_open_app actions, and pilot_device_diagnose", async () => {
    const { screenPng } = makeSyntheticPatternImages();
    const calls: string[] = [];
    const fakeXml = `<hierarchy rotation="0">
      <node package="com.demo.app" text="Top Button" bounds="[100,100][300,200]" clickable="true" />
      <node package="com.demo.app" text="Bottom Button" bounds="[100,1800][300,1900]" clickable="true" />
    </hierarchy>`;

    const createFakeAdapter = (deviceId: string): DeviceAdapter => ({
      name: "fake-android",
      deviceId,
      platform: "android",
      transportAddr: "127.0.0.1:5555",
      getDisplaySize: async () => ({ width: 1000, height: 2000 }),
      refreshDisplaySize: async () => ({ width: 1000, height: 2000 }),
      screenshot: async () => new Uint8Array(screenPng),
      dumpHierarchy: async () => fakeXml,
      currentApp: async () => "com.demo.app",
      click: async (x, y) => {
        calls.push(`click:${x},${y}`);
      },
      swipe: async (x1, y1, x2, y2, dur, mode) => {
        calls.push(`swipe:${x1},${y1}->${x2},${y2}:${dur}:${mode ?? "normal"}`);
      },
      swipePoints: async () => {},
      back: async () => {
        calls.push("back");
      },
      pressKey: async (key) => {
        calls.push(`key:${key}`);
      },
      startApp: async (pkg) => {
        calls.push(`startApp:${pkg}`);
      },
      startUrl: async () => {},
      inputText: async (text) => {
        calls.push(`inputText:${text}`);
      },
      close: async () => {},
    });

    const fakePlatform: PlatformAdapter = {
      name: "fake-platform",
      platform: "android",
      scanDevices: async () => [
        {
          deviceId: "android:mock1",
          platform: "android",
          transportAddr: "127.0.0.1:5555",
          state: "online",
          info: "",
        },
      ],
      connect: async (id) => createFakeAdapter(id),
    };

    const ctx = makeCtx("full", fakePlatform);
    ctx.deviceRepo.upsert({
      deviceId: "android:mock1",
      platform: "android",
      name: "Mock Android",
      transportAddr: "127.0.0.1:5555",
    });
    ctx.deviceRepo.upsert({
      deviceId: "ios:mock1",
      platform: "ios",
      name: "Mock iOS",
      transportAddr: "127.0.0.1:8100",
    });

    // 1. pilot_inspect_device with region + includeScreenshot + includeHierarchy
    const inspectRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 110,
      method: "tools/call",
      params: {
        name: "pilot_inspect_device",
        arguments: {
          deviceId: "android:mock1",
          source: "tree",
          region: [0, 0, 1, 0.5],
          includeScreenshot: true,
          includeHierarchy: true,
        },
      },
    });
    const inspectBlocks =
      (
        inspectRes?.result as
          | { content?: Array<{ type: string; mimeType?: string; text?: string }> }
          | undefined
      )?.content ?? [];
    expect(inspectBlocks[0]?.type).toBe("image");
    expect(inspectBlocks[0]?.mimeType).toBe("image/png");
    const inspectJson = JSON.parse(inspectBlocks[1]?.text ?? "{}") as {
      nodeCount: number;
      totalNodeCount: number;
      nodes: Array<{ text: string }>;
      hierarchyXml?: string;
    };
    expect(inspectJson.nodeCount).toBe(1);
    expect(inspectJson.totalNodeCount).toBe(2);
    expect(inspectJson.nodes[0]?.text).toBe("Top Button");
    expect(inspectJson.hierarchyXml).toContain("Top Button");

    // 2. pilot_device_gesture: long_click, double_click, press_key (and invalid key rejection)
    await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 111,
      method: "tools/call",
      params: {
        name: "pilot_device_gesture",
        arguments: {
          deviceId: "android:mock1",
          kind: "long_click",
          nx: 0.5,
          ny: 0.25,
          durationMs: 800,
        },
      },
    });
    await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 112,
      method: "tools/call",
      params: {
        name: "pilot_device_gesture",
        arguments: {
          deviceId: "android:mock1",
          kind: "double_click",
          nx: 0.2,
          ny: 0.1,
          intervalMs: 25,
        },
      },
    });
    await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 113,
      method: "tools/call",
      params: {
        name: "pilot_device_gesture",
        arguments: {
          deviceId: "android:mock1",
          kind: "press_key",
          key: "enter",
        },
      },
    });
    const badKeyRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 114,
      method: "tools/call",
      params: {
        name: "pilot_device_gesture",
        arguments: {
          deviceId: "android:mock1",
          kind: "press_key",
          key: "power_nonexistent",
        },
      },
    });
    expect((badKeyRes?.result as { isError?: boolean } | undefined)?.isError).toBe(true);
    await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 1145,
      method: "tools/call",
      params: {
        name: "pilot_device_gesture",
        arguments: {
          deviceId: "android:mock1",
          kind: "swipe",
          nx: 0.1,
          ny: 0.2,
          nx2: 0.1,
          ny2: 0.8,
          durationMs: "not-a-number",
        },
      },
    });
    expect(calls).toContain("swipe:500,500->500,500:0.8:drag");
    expect(calls).toContain("swipe:100,400->100,1600:0.3:normal");
    expect(calls.filter((c) => c === "click:200,200")).toHaveLength(2);
    expect(calls).toContain("key:enter");

    // 3. pilot_open_app: start succeeds, iOS stop rejects cleanly with platform error
    const openStartRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 115,
      method: "tools/call",
      params: {
        name: "pilot_open_app",
        arguments: { deviceId: "android:mock1", packageName: "com.demo.app", action: "start" },
      },
    });
    expect((openStartRes?.result as { isError?: boolean } | undefined)?.isError).toBeUndefined();
    expect(calls).toContain("startApp:com.demo.app");

    const iosStopRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 116,
      method: "tools/call",
      params: {
        name: "pilot_open_app",
        arguments: { deviceId: "ios:mock1", packageName: "com.apple.Preferences", action: "stop" },
      },
    });
    expect((iosStopRes?.result as { isError?: boolean } | undefined)?.isError).toBe(true);
    expect(
      (iosStopRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]?.text,
    ).toContain("Android");

    // 4. pilot_device_diagnose with reconnect: true probes health & writes audit entry
    const diagRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 117,
      method: "tools/call",
      params: {
        name: "pilot_device_diagnose",
        arguments: { deviceId: "android:mock1", reconnect: true },
      },
    });
    const diagJson = JSON.parse(
      (diagRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]?.text ??
        "{}",
    ) as {
      deviceId: string;
      adbState: string;
      actions?: Array<{ action: string; ok: boolean }>;
      connectionState?: { status: string } | null;
    };
    expect(diagJson.deviceId).toBe("android:mock1");
    expect(diagJson.adbState).toBe("online");
    expect(diagJson.actions).toEqual([{ action: "reconnect", ok: true }]);
    expect(diagJson.connectionState?.status).toBe("online");
    expect(ctx.auditRepo.query({ action: "device.diagnose" }).items).toHaveLength(1);
  });

  it("supports pilot_script_store list/get/delete/clear with TTL unwrapping", async () => {
    const ctx = makeCtx();
    await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 120,
      method: "tools/call",
      params: {
        name: "pilot_save_script",
        arguments: {
          scriptId: "custom.store_demo",
          name: "Store Demo",
          platforms: ["headless"],
          sourceCode: `import { defineHeadlessScript } from "@pilot/script-sdk";
export default defineHeadlessScript({ async run() { return { status: "done" }; } });
`,
        },
      },
    });

    const now = Date.now();
    ctx.kvRepo.set("script:custom.store_demo", "cursor", "p-1");
    ctx.kvRepo.set("script:custom.store_demo", "cache:fresh", {
      __pilotTtl: 1,
      v: { count: 42 },
      exp: now + 60_000,
    });
    ctx.kvRepo.set("script:custom.store_demo", "cache:expired", {
      __pilotTtl: 1,
      v: "stale",
      exp: now - 1000,
    });

    // 1. list default namespace with prefix filter unwraps TTL and prunes expired key
    const listRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 121,
      method: "tools/call",
      params: {
        name: "pilot_script_store",
        arguments: { scriptId: "custom.store_demo", action: "list", prefix: "cache:" },
      },
    });
    const listJson = JSON.parse(
      (listRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]?.text ??
        "{}",
    ) as {
      count: number;
      entries: Array<{ key: string; value: unknown; expiresAt?: number }>;
    };
    expect(listJson.count).toBe(1);
    expect(listJson.entries[0]?.key).toBe("cache:fresh");
    expect(listJson.entries[0]?.value).toEqual({ count: 42 });
    expect(typeof listJson.entries[0]?.expiresAt).toBe("number");
    expect(ctx.kvRepo.get("script:custom.store_demo", "cache:expired")).toBeUndefined();

    // 2. list all entries in script namespace
    const listAllRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 122,
      method: "tools/call",
      params: {
        name: "pilot_script_store",
        arguments: {
          scriptId: "custom.store_demo",
          action: "list",
        },
      },
    });
    const listAllJson = JSON.parse(
      (listAllRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}",
    ) as {
      count: number;
      entries: Array<{ key: string; value: unknown }>;
    };
    expect(listAllJson.count).toBe(2);
    expect(listAllJson.entries.find((e) => e.key === "cursor")?.value).toBe("p-1");

    // 3. get specific key with TTL unwrap
    const getRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 123,
      method: "tools/call",
      params: {
        name: "pilot_script_store",
        arguments: {
          scriptId: "custom.store_demo",
          action: "get",
          key: "cache:fresh",
        },
      },
    });
    const getJson = JSON.parse(
      (getRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]?.text ??
        "{}",
    ) as { found: boolean; value: unknown; expiresAt?: number };
    expect(getJson.found).toBe(true);
    expect(getJson.value).toEqual({ count: 42 });
    expect(typeof getJson.expiresAt).toBe("number");

    // 4. delete single key + clear namespace with audit records
    const delRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 124,
      method: "tools/call",
      params: {
        name: "pilot_script_store",
        arguments: { scriptId: "custom.store_demo", action: "delete", key: "cursor" },
      },
    });
    const delJson = JSON.parse(
      (delRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]?.text ??
        "{}",
    ) as { deleted: boolean };
    expect(delJson.deleted).toBe(true);

    const clearRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 125,
      method: "tools/call",
      params: {
        name: "pilot_script_store",
        arguments: {
          scriptId: "custom.store_demo",
          action: "clear",
        },
      },
    });
    const clearJson = JSON.parse(
      (clearRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]?.text ??
        "{}",
    ) as { cleared: number };
    expect(clearJson.cleared).toBe(1);
    expect(ctx.kvRepo.listByNamespace("script:custom.store_demo")).toEqual({});
    expect(ctx.auditRepo.query({ action: "script.store_delete" }).items).toHaveLength(1);
    expect(ctx.auditRepo.query({ action: "script.store_clear" }).items).toHaveLength(1);
  });

  it("supports pilot_install_zip full package install, sha256 verification, upgrade preserving enabled state, and staged activate:false", async () => {
    const ctx = makeCtx();
    const { templatePng } = makeSyntheticPatternImages();

    const makeScriptZip = (id: string, version: string, note: string) =>
      createZipBuffer([
        {
          name: "manifest.json",
          content: JSON.stringify({
            id,
            name: `Zip Script ${version}`,
            version,
            entry: "index.ts",
            platforms: ["headless"],
            permissions: [],
          }),
        },
        {
          name: "index.ts",
          content: `import { defineHeadlessScript } from "@pilot/script-sdk";
import { LABEL } from "./helper.js";
export default defineHeadlessScript({
  async run() {
    return { status: "done", summary: LABEL };
  },
});
`,
        },
        {
          name: "helper.ts",
          content: `export const LABEL = ${JSON.stringify(note)};
`,
        },
        {
          name: "assets/icon.png",
          content: templatePng,
        },
      ]);

    const zipV1 = makeScriptZip("custom.zip_pkg", "1.0.0", "v1");
    const shaV1 = createHash("sha256").update(zipV1).digest("hex");

    // 1. Reject sha256 mismatch
    const badShaRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 130,
      method: "tools/call",
      params: {
        name: "pilot_install_zip",
        arguments: {
          zipBase64: zipV1.toString("base64"),
          expectedSha256: "0".repeat(64),
        },
      },
    });
    expect((badShaRes?.result as { isError?: boolean } | undefined)?.isError).toBe(true);

    // 2. Reject activate: false for brand-new uninstalled script without leaving residue
    const stageNewRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 131,
      method: "tools/call",
      params: {
        name: "pilot_install_zip",
        arguments: {
          zipBase64: zipV1.toString("base64"),
          activate: false,
        },
      },
    });
    expect((stageNewRes?.result as { isError?: boolean } | undefined)?.isError).toBe(true);
    expect(ctx.scriptRepo.getById("custom.zip_pkg")).toBeUndefined();

    // 3. Fresh install with matching expectedSha256 (supporting data URI prefix)
    const installV1Res = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 132,
      method: "tools/call",
      params: {
        name: "pilot_install_zip",
        arguments: {
          zipBase64: `data:application/zip;base64,${zipV1.toString("base64")}`,
          expectedSha256: shaV1,
        },
      },
    });
    const installV1 = JSON.parse(
      (installV1Res?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}",
    ) as {
      ok: boolean;
      scriptId: string;
      version: string;
      upgraded: boolean;
      activated: boolean;
      packageSha256: string;
      item: { sourceCode?: string };
    };
    expect(installV1.ok).toBe(true);
    expect(installV1.scriptId).toBe("custom.zip_pkg");
    expect(installV1.version).toBe("1.0.0");
    expect(installV1.upgraded).toBe(false);
    expect(installV1.activated).toBe(true);
    expect(installV1.packageSha256).toBe(shaV1);
    expect(installV1.item.sourceCode).toBeUndefined();

    // Verify multi-file source and binary asset are installed
    const assetRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 133,
      method: "tools/call",
      params: {
        name: "pilot_get_script_asset",
        arguments: { scriptId: "custom.zip_pkg", path: "assets/icon.png" },
      },
    });
    const assetBlocks =
      (assetRes?.result as { content?: Array<{ type: string; mimeType?: string }> } | undefined)
        ?.content ?? [];
    expect(assetBlocks[0]?.type).toBe("image");
    expect(assetBlocks[0]?.mimeType).toBe("image/png");

    // 4. Disable script, upgrade to v1.1.0, and verify enabled: false is preserved
    await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 1335,
      method: "tools/call",
      params: {
        name: "pilot_toggle_script",
        arguments: { scriptId: "custom.zip_pkg", enabled: false },
      },
    });
    const zipV2 = makeScriptZip("custom.zip_pkg", "1.1.0", "v2");
    const installV2Res = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 134,
      method: "tools/call",
      params: {
        name: "pilot_install_zip",
        arguments: { zipBase64: zipV2.toString("base64") },
      },
    });
    const installV2 = JSON.parse(
      (installV2Res?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}",
    ) as {
      upgraded: boolean;
      previousVersion: string;
      version: string;
      item: { enabled: boolean };
    };
    expect(installV2.upgraded).toBe(true);
    expect(installV2.previousVersion).toBe("1.0.0");
    expect(installV2.version).toBe("1.1.0");
    expect(installV2.item.enabled).toBe(false);

    // 5. Stage v1.2.0 with activate: false (active version remains 1.1.0)
    const zipV3 = makeScriptZip("custom.zip_pkg", "1.2.0", "v3");
    const stageV3Res = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 135,
      method: "tools/call",
      params: {
        name: "pilot_install_zip",
        arguments: { zipBase64: zipV3.toString("base64"), activate: false },
      },
    });
    const stageV3 = JSON.parse(
      (stageV3Res?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]
        ?.text ?? "{}",
    ) as { version: string; activated: boolean; upgraded: boolean };
    expect(stageV3.version).toBe("1.2.0");
    expect(stageV3.activated).toBe(false);
    expect(stageV3.upgraded).toBe(true);
    expect(ctx.scriptRepo.getById("custom.zip_pkg")?.version).toBe("1.1.0");
    const versions = ctx.scriptVersionRepo.listByScript("custom.zip_pkg");
    expect(versions.map((v) => v.version)).toContain("1.2.0");
    expect(versions.find((v) => v.version === "1.2.0")?.isActive).toBe(false);

    // 6. Reinstalling the currently active version (1.1.0) with activate: false preserves active status
    const zipV2Patch = makeScriptZip("custom.zip_pkg", "1.1.0", "v2-patched");
    const reinstallActiveRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 136,
      method: "tools/call",
      params: {
        name: "pilot_install_zip",
        arguments: { zipBase64: zipV2Patch.toString("base64"), activate: false },
      },
    });
    const reinstallActive = JSON.parse(
      (reinstallActiveRes?.result as { content?: Array<{ text: string }> } | undefined)
        ?.content?.[0]?.text ?? "{}",
    ) as { version: string; activated: boolean };
    expect(reinstallActive.version).toBe("1.1.0");
    expect(reinstallActive.activated).toBe(true);
    expect(ctx.scriptVersionRepo.getActive("custom.zip_pkg")?.version).toBe("1.1.0");
    expect(ctx.auditRepo.query({ action: "script.install_zip" }).items).toHaveLength(4);
  });

  it("generates a read-only headless script draft via pilot_import_http_script without saving or leaking secrets", async () => {
    const ctx = makeCtx("headless");
    const res = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 140,
      method: "tools/call",
      params: {
        name: "pilot_import_http_script",
        arguments: {
          raw: "curl 'api.example.com/v1/sign' -H 'Cookie: sid=PLACEHOLDER_MCP_SECRET_42' -H 'User-Agent: Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36'",
        },
      },
    });
    expect((res?.result as { isError?: boolean } | undefined)?.isError).toBeUndefined();
    const text =
      (res?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]?.text ??
      "{}";
    expect(text).not.toContain("PLACEHOLDER_MCP_SECRET_42");
    const payload = JSON.parse(text) as {
      ok: boolean;
      format: string;
      suggestedEnvName?: string;
      suggestedImpersonate?: string;
      manifest: { id: string; envAllowlist?: string[]; permissions: string[] };
      sourceCode: string;
    };
    expect(payload.ok).toBe(true);
    expect(payload.format).toBe("curl");
    expect(payload.suggestedEnvName).toBe("EXAMPLE_COOKIE");
    expect(payload.suggestedImpersonate).toBe("chrome");
    expect(payload.manifest.envAllowlist).toEqual(["EXAMPLE_COOKIE"]);
    expect(payload.manifest.permissions).toEqual(["http.outbound", "env.read"]);
    expect(payload.sourceCode).toContain("defineHeadlessScript");
    expect(payload.sourceCode).toContain("cookies: credential,");
    // Strictly read-only: neither script nor env var is persisted
    expect(ctx.scriptRepo.list()).toHaveLength(0);
    expect(ctx.envRepo.list()).toHaveLength(0);
  });

  it("returns envSlots in pilot_list_scripts and validates envAllowlist strictly in pilot_save_script and pilot_eval_snippet", async () => {
    const ctx = makeCtx("headless");
    ctx.envRepo.create({
      name: "MY_API_TOKEN",
      value: "tok-123",
      remark: "primary",
    });

    const sourceCode = `import { defineHeadlessScript } from "@pilot/script-sdk";
export default defineHeadlessScript({
  async run() {
    return { status: "done" };
  },
});
`;

    // Valid envAllowlist saves cleanly and pilot_list_scripts returns resolved envSlots
    const saveOk = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 150,
      method: "tools/call",
      params: {
        name: "pilot_save_script",
        arguments: {
          scriptId: "custom.env_slots_demo",
          name: "Env Slots Demo",
          platforms: ["headless"],
          permissions: ["env.read"],
          envAllowlist: ["MY_API_TOKEN"],
          sourceCode,
        },
      },
    });
    expect((saveOk?.result as { isError?: boolean } | undefined)?.isError).toBeUndefined();

    const listRes = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 151,
      method: "tools/call",
      params: { name: "pilot_list_scripts", arguments: {} },
    });
    const listPayload = JSON.parse(
      (listRes?.result as { content?: Array<{ text: string }> } | undefined)?.content?.[0]?.text ??
        "{}",
    ) as {
      items: Array<{
        scriptId: string;
        envSlots?: Array<{
          slotName: string;
          targetName: string;
          matchCount: number;
          status: string;
        }>;
      }>;
    };
    const scriptItem = listPayload.items.find((s) => s.scriptId === "custom.env_slots_demo");
    expect(scriptItem?.envSlots).toEqual([
      expect.objectContaining({
        slotName: "MY_API_TOKEN",
        targetName: "MY_API_TOKEN",
        matchCount: 1,
        status: "matched",
      }),
    ]);

    // Non-string element or >64 items in envAllowlist rejected by pilot_save_script
    const saveNonString = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 152,
      method: "tools/call",
      params: {
        name: "pilot_save_script",
        arguments: {
          scriptId: "custom.env_bad_type",
          name: "Bad Type",
          platforms: ["headless"],
          permissions: ["env.read"],
          envAllowlist: ["OK", 123],
          sourceCode,
        },
      },
    });
    expect((saveNonString?.result as { isError?: boolean } | undefined)?.isError).toBe(true);

    const saveTooMany = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 153,
      method: "tools/call",
      params: {
        name: "pilot_save_script",
        arguments: {
          scriptId: "custom.env_too_many",
          name: "Too Many",
          platforms: ["headless"],
          permissions: ["env.read"],
          envAllowlist: Array.from({ length: 65 }, (_, i) => `VAR_${i}`),
          sourceCode,
        },
      },
    });
    expect((saveTooMany?.result as { isError?: boolean } | undefined)?.isError).toBe(true);

    // Non-string element or >64 items in envAllowlist rejected by pilot_eval_snippet
    const evalNonString = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 154,
      method: "tools/call",
      params: {
        name: "pilot_eval_snippet",
        arguments: {
          code: "return 1;",
          envAllowlist: [123],
        },
      },
    });
    expect((evalNonString?.result as { isError?: boolean } | undefined)?.isError).toBe(true);

    const evalTooMany = await handleMcpJsonRpc(ctx, {
      jsonrpc: "2.0",
      id: 155,
      method: "tools/call",
      params: {
        name: "pilot_eval_snippet",
        arguments: {
          code: "return 1;",
          envAllowlist: Array.from({ length: 65 }, (_, i) => `VAR_${i}`),
        },
      },
    });
    expect((evalTooMany?.result as { isError?: boolean } | undefined)?.isError).toBe(true);
  });
});
