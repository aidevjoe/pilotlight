import fs, { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_HEADLESS_POOL_ID,
  type DeviceAdapter,
  type PlatformAdapter,
} from "@pilot/contracts";
import { resolveDefaultAssetsDir } from "@pilot/device-gateway";
import { computeSha256, type MarketIndex } from "@pilot/script-market";
import { createZipBuffer } from "@pilot/script-runner";
import { afterEach, describe, expect, it } from "vitest";
import { type ControlPlaneInstance, startControlPlane } from "../src/index.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

function encodeStringField(fieldNo: number, value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  const key = (fieldNo << 3) | 2;
  return Buffer.concat([Buffer.from([key, bytes.byteLength]), bytes]);
}

function grpcDataFrame(payload: Uint8Array): Buffer {
  const header = Buffer.allocUnsafe(5);
  header[0] = 0;
  header.writeUInt32BE(payload.byteLength, 1);
  return Buffer.concat([header, Buffer.from(payload)]);
}

function grpcTrailerFrame(): Buffer {
  const trailer = Buffer.from("grpc-status: 0\r\n", "utf8");
  const header = Buffer.allocUnsafe(5);
  header[0] = 0x80;
  header.writeUInt32BE(trailer.byteLength, 1);
  return Buffer.concat([header, trailer]);
}

function createFakeDeviceAdapter(deviceId: string): DeviceAdapter {
  return {
    name: "fake-android",
    deviceId,
    platform: "android",
    transportAddr: deviceId,
    getDisplaySize: async () => ({ width: 1080, height: 2400 }),
    refreshDisplaySize: async () => ({ width: 1080, height: 2400 }),
    screenshot: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    dumpHierarchy: async () => "<hierarchy />",
    currentApp: async () => "com.example.demo",
    click: async () => {},
    swipe: async () => {},
    swipePoints: async () => {},
    back: async () => {},
    pressKey: async () => {},
    startApp: async () => {},
    startUrl: async () => {},
    inputText: async () => {},
    close: async () => {},
  };
}

describe("@pilot/server Stage 4B + Stage 5 API parity", () => {
  it("supports templates, sdk.d.ts, install-zip, rollback, L2 script run & cancel", async () => {
    const tmpDir = fs.realpathSync(mkdtempSync(path.join(os.tmpdir(), "pilot-api-scripts-")));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const mockPlatform: PlatformAdapter = {
      name: "mock-android",
      platform: "android",
      scanDevices: async () => [],
      connect: async (deviceId) => createFakeDeviceAdapter(deviceId),
    };

    const inst: ControlPlaneInstance = await startControlPlane({
      dbPath: ":memory:",
      runtimeDir: tmpDir,
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      platformAdapter: mockPlatform,
      enableBackgroundSchedulers: false,
    });
    cleanups.push(() => inst.close());

    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;
    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "dev-1",
        name: "Test Phone",
        platform: "android",
        transportAddr: "127.0.0.1:5555",
      }),
    });

    // 1. sdk.d.ts + builtin templates
    const dtsRes = await fetch(`${baseUrl}/api/scripts/sdk.d.ts`);
    expect(dtsRes.status).toBe(200);
    expect(await dtsRes.text()).toContain("defineScript");

    const tplRes = await fetch(`${baseUrl}/api/scripts/templates`);
    const tplJson = (await tplRes.json()) as { items: Array<{ id: string }> };
    expect(tplJson.items.some((t) => t.id === "hello-device")).toBe(true);

    // 2. install hello-device template & run inside L2 subprocess sandbox
    const instTpl = await fetch(`${baseUrl}/api/scripts/templates/install`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ templateId: "hello-device" }),
    });
    expect(instTpl.status).toBe(200);

    const runRes = await fetch(`${baseUrl}/api/scripts/hello-device/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetKind: "device", targetId: "dev-1", dryRun: true }),
    });
    expect(runRes.status).toBe(202);
    const { item: startedRun } = (await runRes.json()) as { item: { runId: string } };

    let finalStatus = "";
    let lastSummary: unknown;
    for (let i = 0; i < 40; i += 1) {
      const r = await fetch(`${baseUrl}/api/runs/${startedRun.runId}`);
      const rJson = (await r.json()) as { item: { status: string; summary?: unknown } };
      finalStatus = rJson.item.status;
      lastSummary = rJson.item.summary;
      if (finalStatus !== "running" && finalStatus !== "pending") break;
      await new Promise((res) => setTimeout(res, 100));
    }
    if (finalStatus !== "success") {
      const logsJson = await (await fetch(`${baseUrl}/api/logs?runId=${startedRun.runId}`)).json();
      throw new Error(
        `hello-device failed: status=${finalStatus} summary=${JSON.stringify(lastSummary)} logs=${JSON.stringify(logsJson)}`,
      );
    }
    expect(finalStatus).toBe("success");

    // 3. Upload v1.0.0 then v2.0.0 zip and rollback to v1.0.0
    const makeZip = (version: string, sleepMs = 0) =>
      createZipBuffer([
        {
          name: "manifest.json",
          content: JSON.stringify({
            id: "custom.rollback-demo",
            name: "Rollback Demo",
            version,
            entry: "index.ts",
            permissions: ["device.read"],
            timeoutMs: 10_000,
          }),
        },
        {
          name: "index.ts",
          content: `
          import { defineScript } from "@pilot/script-sdk";
          export default defineScript(async (ctx) => {
            ctx.log.info("running version ${version}");
            ${sleepMs > 0 ? `await new Promise((r) => setTimeout(r, ${sleepMs}));` : ""}
            return { summary: "v${version}" };
          });
        `,
        },
      ]).toString("base64");

    const z1 = await fetch(`${baseUrl}/api/scripts/install-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zipBase64: makeZip("1.0.0") }),
    });
    expect(z1.status).toBe(200);

    const z2 = await fetch(`${baseUrl}/api/scripts/install-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zipBase64: makeZip("2.0.0", 3_000) }),
    });
    expect(z2.status).toBe(200);

    // 4. Cancel running L2 script
    const longRun = await fetch(`${baseUrl}/api/scripts/custom.rollback-demo/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetKind: "device", targetId: "dev-1" }),
    });
    const longJson = (await longRun.json()) as { item: { runId: string } };
    const cancelRes = await fetch(`${baseUrl}/api/scripts/runs/${longJson.item.runId}/cancel`, {
      method: "POST",
    });
    expect(cancelRes.status).toBe(200);

    let cancelStatus = "";
    for (let i = 0; i < 30; i += 1) {
      const r = await fetch(`${baseUrl}/api/runs/${longJson.item.runId}`);
      const rJson = (await r.json()) as { item: { status: string } };
      cancelStatus = rJson.item.status;
      if (cancelStatus !== "running") break;
      await new Promise((res) => setTimeout(res, 100));
    }
    expect(["stopped", "failed"]).toContain(cancelStatus);

    // Rollback from 2.0.0 -> 1.0.0
    const rbRes = await fetch(`${baseUrl}/api/scripts/custom.rollback-demo/rollback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetVersion: "1.0.0" }),
    });
    const rbJson = (await rbRes.json()) as { activeVersion: string };
    expect(rbJson.activeVersion).toBe("1.0.0");
  });

  it("enforces market SHA-256 & permission audit, notification rules, Bearer auth, schedule preview & Swipt", async () => {
    const tmpDir = fs.realpathSync(mkdtempSync(path.join(os.tmpdir(), "pilot-api-market-")));
    const marketDir = path.join(tmpDir, "market");
    fs.mkdirSync(marketDir, { recursive: true });
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    // Prepare normal and sensitive market bundles (Tampermonkey-style SHA-256 + permission audit)
    const validZip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "market.valid",
          name: "Safe Normal Script",
          version: "1.0.0",
          entry: "index.ts",
          permissions: ["device.read"],
          timeoutMs: 10_000,
        }),
      },
      {
        name: "index.ts",
        content: `import { defineScript } from "@pilot/script-sdk"; export default defineScript(async () => ({ summary: "ok" }));`,
      },
    ]);
    const sensitiveZip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "market.sensitive",
          name: "Sensitive Shell Risk",
          version: "1.0.0",
          entry: "index.ts",
          permissions: ["device.read", "device.shell"],
          timeoutMs: 10_000,
        }),
      },
      {
        name: "index.ts",
        content: `import { defineScript } from "@pilot/script-sdk"; export default defineScript(async () => ({ summary: "no" }));`,
      },
    ]);
    writeFileSync(path.join(marketDir, "valid.zip"), validZip);
    writeFileSync(path.join(marketDir, "sensitive.zip"), sensitiveZip);

    const indexJson: MarketIndex = {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      packages: [
        {
          id: "market.valid",
          name: "Safe Normal Script",
          version: "1.0.0",
          description: "Standard permissions",
          author: "Community",
          sha256: computeSha256(validZip),
          downloadUrl: "valid.zip",
          permissions: ["device.read"],
          updatedAt: new Date().toISOString(),
        },
        {
          id: "market.sensitive",
          name: "Sensitive Shell Risk",
          version: "1.0.0",
          description: "Requests shell",
          author: "Anon",
          sha256: computeSha256(sensitiveZip),
          downloadUrl: "sensitive.zip",
          permissions: ["device.read", "device.shell"],
          updatedAt: new Date().toISOString(),
        },
      ],
    };
    writeFileSync(path.join(marketDir, "index.json"), JSON.stringify(indexJson, null, 2));

    // Mock Swipt HTTP server for iOS frame + tap input
    const swiptServer = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const reqBody = Buffer.concat(chunks).toString("utf8");
      const pngBytes = Buffer.from(
        "89504e470d0a1a0a0000000d4948445200000492000009e40802000000",
        "hex",
      );

      const encodeVal = (obj: unknown) => {
        const inner = encodeStringField(1, JSON.stringify(obj));
        return Buffer.concat([Buffer.from([0x12, inner.byteLength]), inner]);
      };

      res.statusCode = 200;
      if (reqBody.includes("device.info()")) {
        res.end(
          Buffer.concat([
            grpcDataFrame(encodeVal({ width: 390, height: 844, scale: 3 })),
            grpcTrailerFrame(),
          ]),
        );
        return;
      }
      if (
        req.url?.includes("Screenshot") ||
        reqBody.includes("show(img)") ||
        reqBody.includes("screenshot")
      ) {
        const imgPart = Buffer.concat([Buffer.from([0x1a, pngBytes.byteLength]), pngBytes]);
        res.end(
          Buffer.concat([
            grpcDataFrame(imgPart),
            grpcDataFrame(encodeVal({ ok: true })),
            grpcTrailerFrame(),
          ]),
        );
        return;
      }
      res.end(Buffer.concat([grpcDataFrame(encodeVal({ ok: true })), grpcTrailerFrame()]));
    });
    await new Promise<void>((resolve) => swiptServer.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((r) => swiptServer.close(() => r())));
    const swiptPort = (swiptServer.address() as { port: number }).port;

    const inst = await startControlPlane({
      dbPath: ":memory:",
      runtimeDir: path.join(tmpDir, "rt"),
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      enableBackgroundSchedulers: false,
    });
    cleanups.push(() => inst.close());
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;

    // Market source + search + install (normal passes, sensitive rejected unless confirmUnsafe=true)
    const addSrc = await fetch(`${baseUrl}/api/market/sources`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "local-test",
        name: "Local Test Market",
        kind: "local",
        location: `${marketDir}/`,
      }),
    });
    expect(addSrc.status).toBe(200);
    const addSrcJson = (await addSrc.json()) as {
      item: { location: string; status?: string; packageCount?: number };
      autoResolvedDist?: boolean;
    };
    expect(addSrcJson.item.location).toBe(marketDir);
    expect(addSrcJson.item.status).toBe("ok");
    expect(addSrcJson.item.packageCount).toBe(2);
    expect(addSrcJson.autoResolvedDist).toBe(false);

    // Reject duplicate local market source with different ID (including trailing slash variants)
    const dupSrc = await fetch(`${baseUrl}/api/market/sources`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "local-test-dup",
        name: "Duplicate Market",
        kind: "local",
        location: marketDir,
      }),
    });
    expect(dupSrc.status).toBe(400);

    // Reject empty local directory without index.json or dist/index.json
    const emptyDir = path.join(tmpDir, "empty-market");
    fs.mkdirSync(emptyDir, { recursive: true });
    const badSrc = await fetch(`${baseUrl}/api/market/sources`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "local-empty",
        name: "Empty Market",
        kind: "local",
        location: emptyDir,
      }),
    });
    expect(badSrc.status).toBe(400);

    // Auto-resolve <repoRoot>/dist/index.json when user supplies <repoRoot>
    const repoRoot = path.join(tmpDir, "repo-with-dist");
    const repoDist = path.join(repoRoot, "dist");
    fs.mkdirSync(repoDist, { recursive: true });
    writeFileSync(
      path.join(repoDist, "index.json"),
      JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), packages: [] }),
    );
    const distSrc = await fetch(`${baseUrl}/api/market/sources`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "local-dist-auto",
        name: "Auto Dist Market",
        kind: "local",
        location: repoRoot,
      }),
    });
    expect(distSrc.status).toBe(200);
    const distSrcJson = (await distSrc.json()) as {
      item: { location: string; status?: string; packageCount?: number };
      autoResolvedDist?: boolean;
    };
    expect(distSrcJson.item.location).toBe(repoRoot);
    expect(distSrcJson.autoResolvedDist).toBe(true);
    expect(distSrcJson.item.status).toBe("ok");
    expect(distSrcJson.item.packageCount).toBe(0);

    // Adding the resolved dist path again under another ID should be rejected as duplicate
    const dupDistSrc = await fetch(`${baseUrl}/api/market/sources`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "local-dist-dup",
        name: "Dup Dist Market",
        kind: "local",
        location: repoDist,
      }),
    });
    expect(dupDistSrc.status).toBe(400);

    // GET /api/market/sources?probe=0 returns immediately without remote probing
    const fastListRes = await fetch(`${baseUrl}/api/market/sources?probe=0`);
    expect(fastListRes.status).toBe(200);
    const fastListJson = (await fastListRes.json()) as {
      items: Array<{ id: string; location: string; resolvedLocation?: string }>;
    };
    const fastDist = fastListJson.items.find((x) => x.id === "local-dist-auto");
    expect(fastDist?.location).toBe(repoRoot);
    expect(fastDist?.resolvedLocation).toBeUndefined();

    // GET /api/market/sources returns enriched health status and packageCount
    const listSrcRes = await fetch(`${baseUrl}/api/market/sources`);
    expect(listSrcRes.status).toBe(200);
    const listSrcJson = (await listSrcRes.json()) as {
      items: Array<{ id: string; status?: string; packageCount?: number }>;
    };
    const listedMain = listSrcJson.items.find((x) => x.id === "local-test");
    expect(listedMain?.status).toBe("ok");
    expect(listedMain?.packageCount).toBe(2);

    const searchRes = await fetch(`${baseUrl}/api/market/search?q=Safe`);
    const searchJson = (await searchRes.json()) as { items: Array<{ entry: { id: string } }> };
    expect(searchJson.items.some((x) => x.entry.id === "market.valid")).toBe(true);

    const installOk = await fetch(`${baseUrl}/api/market/install`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ packageId: "market.valid" }),
    });
    expect(installOk.status).toBe(200);

    const installSensitiveBlocked = await fetch(`${baseUrl}/api/market/install`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ packageId: "market.sensitive" }),
    });
    expect(installSensitiveBlocked.status).toBeGreaterThanOrEqual(400);

    const installSensitiveConfirmed = await fetch(`${baseUrl}/api/market/install`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ packageId: "market.sensitive", confirmUnsafe: true }),
    });
    expect(installSensitiveConfirmed.status).toBe(200);

    // Notification rules + logs
    const ruleRes = await fetch(`${baseUrl}/api/notifications/rules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ruleId: "rule-1",
        name: "Failures",
        events: ["run.failed"],
        minSeverity: "error",
        cooldownSeconds: 60,
        quietStart: "01:00",
        quietEnd: "02:00",
      }),
    });
    expect(ruleRes.status).toBe(200);
    const logsRes = await fetch(`${baseUrl}/api/notifications/logs`);
    expect(logsRes.status).toBe(200);

    const schedPrev = await fetch(`${baseUrl}/api/schedules/preview`);
    expect(schedPrev.status).toBe(200);

    // Register iOS device & test Swipt frame/input
    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "ios:test-1",
        name: "Test iPhone",
        platform: "ios",
        transportAddr: `http://127.0.0.1:${swiptPort}`,
      }),
    });
    const frameRes = await fetch(`${baseUrl}/api/devices/ios:test-1/swipt/frame`);
    expect(frameRes.status).toBe(200);
    const tapRes = await fetch(`${baseUrl}/api/devices/ios:test-1/swipt/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "tap", x: 100, y: 200 }),
    });
    expect(tapRes.status).toBe(200);

    // Optional Bearer token auth (401 without token, 200 with Bearer token)
    const tokRes = await fetch(`${baseUrl}/api/auth/tokens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "ci-admin" }),
    });
    const tokJson = (await tokRes.json()) as { token: string; record: { tokenId: string } };
    expect(tokJson.token).toBeTruthy();

    const unauth = await fetch(`${baseUrl}/api/status`);
    expect(unauth.status).toBe(401);

    const authOk = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${tokJson.token}` },
    });
    expect(authOk.status).toBe(200);

    const delTok = await fetch(`${baseUrl}/api/auth/tokens/${tokJson.record.tokenId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${tokJson.token}` },
    });
    expect(delTok.status).toBe(200);
  });

  it("supports multi-entry ZIP bundles, per-entry toggle, dynamic cooldown patrol state, and unified queue/patrol runs", async () => {
    const tmpDir = fs.realpathSync(mkdtempSync(path.join(os.tmpdir(), "pilot-multi-entry-")));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const mockPlatform: PlatformAdapter = {
      name: "mock-android",
      platform: "android",
      scanDevices: async () => [],
      connect: async (deviceId) => createFakeDeviceAdapter(deviceId),
    };

    const inst = await startControlPlane({
      dbPath: ":memory:",
      runtimeDir: tmpDir,
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      platformAdapter: mockPlatform,
      enableBackgroundSchedulers: false,
    });
    cleanups.push(() => inst.close());
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;

    // Legacy built-in activity catalog endpoint is removed
    const catRes = await fetch(`${baseUrl}/api/activities/catalog`);
    expect(catRes.status).toBe(404);

    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "dev-multi",
        name: "Multi Phone",
        platform: "android",
        transportAddr: "127.0.0.1:5555",
      }),
    });

    const bundleManifest = {
      id: "acme.demo-pack",
      name: "Sample Multi-Entry Suite",
      version: "1.0.0",
      entry: "index.ts",
      author: "tester",
      permissions: ["device.read"],
      targetApp: { id: "demo-app", name: "Demo App", androidPkg: "com.example.demo" },
      entries: [
        {
          id: "task-a",
          name: "Task A (Dynamic Cooldown)",
          exportName: "taskA",
          triggerMode: "cooldown",
          defaultEnabled: true,
        },
        {
          id: "task-b",
          name: "Task B (One-Shot)",
          exportName: "taskB",
          triggerMode: "standard",
          defaultEnabled: true,
          defaultInQueue: true,
        },
      ],
    };

    const zipBuf = createZipBuffer([
      { name: "manifest.json", content: JSON.stringify(bundleManifest) },
      {
        name: "index.ts",
        content: `
          import { defineScript } from "@pilot/script-sdk";
          export const taskA = defineScript({
            async run() {
              return { status: "waiting", nextRunAfterSec: 600, reason: "Task cooling down" };
            },
          });
          export const taskB = defineScript({
            async run() {
              return { status: "done", summary: "B completed" };
            },
          });
          export default taskA;
        `,
      },
    ]);

    const installRes = await fetch(`${baseUrl}/api/scripts/install-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zipBase64: zipBuf.toString("base64") }),
    });
    expect(installRes.status).toBe(200);

    const scriptsJson = (await (await fetch(`${baseUrl}/api/scripts`)).json()) as {
      items: Array<{
        scriptId: string;
        targetApp?: { id: string; name: string };
        entries?: Array<{ id: string; enabled: boolean }>;
      }>;
    };
    const pack = scriptsJson.items.find((s) => s.scriptId === "acme.demo-pack");
    expect(pack?.targetApp?.name).toBe("Demo App");
    expect(pack?.entries).toHaveLength(2);

    // Toggle task-b off -> running task-b fails with 400
    const toggleOff = await fetch(`${baseUrl}/api/scripts/acme.demo-pack/entries/task-b/toggle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    expect(toggleOff.status).toBe(200);
    const runBlocked = await fetch(`${baseUrl}/api/scripts/acme.demo-pack/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetKind: "device",
        targetId: "dev-multi",
        entryId: "task-b",
        dryRun: true,
      }),
    });
    expect(runBlocked.status).toBe(400);

    // Re-enable task-b & run task-a to verify dynamic cooldown patrol persistence
    await fetch(`${baseUrl}/api/scripts/acme.demo-pack/entries/task-b/toggle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });

    const beforeMs = Date.now();
    // 冷却调度状态只在正式执行时写入；试运行不得污染 nextRunAt（见本用例后半段断言）
    const runA = await fetch(`${baseUrl}/api/scripts/acme.demo-pack/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetKind: "device",
        targetId: "dev-multi",
        entryId: "task-a",
        dryRun: false,
      }),
    });
    expect(runA.status).toBe(202);
    const { item: runARec } = (await runA.json()) as { item: { runId: string } };
    await inst.context.runManager.waitForRun(runARec.runId);

    const patrolsJson = (await (
      await fetch(`${baseUrl}/api/patrols?targetKind=device&targetId=dev-multi`)
    ).json()) as {
      items: Array<{
        activityId: string;
        state: string;
        reason: string;
        nextRunAt?: number;
      }>;
    };
    const patrolEntry = patrolsJson.items.find(
      (p) => p.activityId === "script:acme.demo-pack:task-a",
    );
    expect(patrolEntry).toBeDefined();
    expect(patrolEntry?.state).toBe("waiting");
    expect(patrolEntry?.reason).toBe("Task cooling down");
    expect((patrolEntry?.nextRunAt ?? 0) - beforeMs).toBeGreaterThanOrEqual(590_000);

    // 试运行同样返回 waiting，但不得改写冷却调度（否则会推迟/跳过正式执行）
    const dryRunA = await fetch(`${baseUrl}/api/scripts/acme.demo-pack/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetKind: "device",
        targetId: "dev-multi",
        entryId: "task-a",
        dryRun: true,
      }),
    });
    expect(dryRunA.status).toBe(202);
    const { item: dryRunARec } = (await dryRunA.json()) as { item: { runId: string } };
    await inst.context.runManager.waitForRun(dryRunARec.runId);
    const patrolsAfterDryRun = (await (
      await fetch(`${baseUrl}/api/patrols?targetKind=device&targetId=dev-multi`)
    ).json()) as { items: Array<{ activityId: string; nextRunAt?: number }> };
    expect(
      patrolsAfterDryRun.items.find((p) => p.activityId === "script:acme.demo-pack:task-a")
        ?.nextRunAt,
    ).toBe(patrolEntry?.nextRunAt);

    // Unified queue run & patrol run referencing script:<id>:<entryId>
    const qRes = await fetch(`${baseUrl}/api/runs/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetKind: "device",
        targetId: "dev-multi",
        steps: [{ activityId: "script:acme.demo-pack:task-b" }],
        dryRun: true,
      }),
    });
    expect(qRes.status).toBe(202);
    const { item: qRec } = (await qRes.json()) as { item: { runId: string } };
    await inst.context.runManager.waitForRun(qRec.runId);
    const qDetail = (await (await fetch(`${baseUrl}/api/runs/${qRec.runId}`)).json()) as {
      item: { status: string };
    };
    expect(qDetail.item.status).toBe("success");

    const pRes = await fetch(`${baseUrl}/api/runs/patrol`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetKind: "device",
        targetId: "dev-multi",
        activityIds: ["script:acme.demo-pack:task-a"],
        dryRun: true,
      }),
    });
    expect(pRes.status).toBe(202);
    const { item: pRec } = (await pRes.json()) as { item: { runId: string } };
    await inst.context.runManager.waitForRun(pRec.runId);
    const pDetail = (await (await fetch(`${baseUrl}/api/runs/${pRec.runId}`)).json()) as {
      item: { status: string };
    };
    expect(pDetail.item.status).toBe("success");
  });

  it("preserves enabled state on same-ID ZIP overwrite upgrade without duplicates and blocks incompatible device platforms", async () => {
    const tmpDir = fs.realpathSync(mkdtempSync(path.join(os.tmpdir(), "pilot-api-upgrade-")));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const inst = await startControlPlane({
      dbPath: ":memory:",
      runtimeDir: tmpDir,
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      enableBackgroundSchedulers: false,
    });
    cleanups.push(() => inst.close());
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;

    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "android:u1",
        name: "Android Test",
        platform: "android",
        transportAddr: "127.0.0.1:5555",
      }),
    });

    const zipV1 = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "acme.ios-only",
          name: "iOS Only Script",
          version: "1.0.0",
          entry: "index.ts",
          platforms: ["ios"],
          taskKinds: [{ id: "sync", label: "Sync" }],
          permissions: ["device.read"],
          timeoutMs: 10_000,
        }),
      },
      {
        name: "index.ts",
        content: `import { defineScript } from "@pilot/script-sdk"; export default defineScript(async () => ({ status: "done", summary: "v1" }));`,
      },
    ]);

    const installV1 = await fetch(`${baseUrl}/api/scripts/install-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zipBase64: zipV1.toString("base64") }),
    });
    expect(installV1.status).toBe(200);
    const v1Json = (await installV1.json()) as {
      upgraded?: boolean;
      previousVersion?: string;
      item: {
        enabled: boolean;
        platforms?: string[];
        taskKinds?: Array<{ id: string; label: string }>;
      };
    };
    expect(v1Json.upgraded).toBe(false);
    expect(v1Json.previousVersion).toBeUndefined();
    expect(v1Json.item.platforms).toEqual(["ios"]);
    expect(v1Json.item.taskKinds).toEqual([{ id: "sync", label: "Sync" }]);

    // Incompatible platform rejected with 400 on direct script run & queue run
    const badDirect = await fetch(`${baseUrl}/api/scripts/acme.ios-only/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetKind: "device", targetId: "android:u1", dryRun: true }),
    });
    expect(badDirect.status).toBe(400);

    const badQueue = await fetch(`${baseUrl}/api/runs/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetKind: "device",
        targetId: "android:u1",
        steps: [{ activityId: "script:acme.ios-only" }],
        dryRun: true,
      }),
    });
    expect(badQueue.status).toBe(400);

    // Disable script, then upload v1.1.0 ZIP with same id -> should preserve enabled=false and avoid duplicate rows
    await fetch(`${baseUrl}/api/scripts/acme.ios-only/toggle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });

    const zipV2 = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "acme.ios-only",
          name: "iOS Only Script",
          version: "1.1.0",
          entry: "index.ts",
          platforms: ["ios"],
          taskKinds: [{ id: "sync", label: "Sync" }],
          permissions: ["device.read"],
          timeoutMs: 10_000,
        }),
      },
      {
        name: "index.ts",
        content: `import { defineScript } from "@pilot/script-sdk"; export default defineScript(async () => ({ status: "done", summary: "v2" }));`,
      },
    ]);

    const installV2 = await fetch(`${baseUrl}/api/scripts/install-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zipBase64: zipV2.toString("base64") }),
    });
    expect(installV2.status).toBe(200);
    const v2Json = (await installV2.json()) as {
      upgraded?: boolean;
      previousVersion?: string;
      item: { version: string; enabled: boolean };
    };
    expect(v2Json.upgraded).toBe(true);
    expect(v2Json.previousVersion).toBe("1.0.0");
    expect(v2Json.item.version).toBe("1.1.0");
    expect(v2Json.item.enabled).toBe(false);

    const listJson = (await (await fetch(`${baseUrl}/api/scripts`)).json()) as {
      items: Array<{ scriptId: string }>;
    };
    expect(listJson.items.filter((x) => x.scriptId === "acme.ios-only")).toHaveLength(1);

    // Newly installed cooldown script is auto-discovered by patrol scheduler with platform filtering,
    // and cleaned up cleanly when uninstalled.
    const autoCooldownZip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "acme.auto-cooldown",
          name: "Auto Cooldown",
          version: "1.0.0",
          entry: "index.ts",
          triggerMode: "cooldown",
          platforms: ["android"],
          permissions: ["device.read"],
        }),
      },
      {
        name: "index.ts",
        content: `import { defineScript } from "@pilot/script-sdk"; export default defineScript(async () => ({ status: "waiting", nextRunAfterSec: 120, reason: "ok" }));`,
      },
    ]);
    await fetch(`${baseUrl}/api/scripts/install-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zipBase64: autoCooldownZip.toString("base64") }),
    });
    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "ios:u1",
        name: "iOS Test",
        platform: "ios",
        transportAddr: "Test-iPhone",
      }),
    });

    // 未绑定设备且未手动运行过的冷却脚本，不应私自抢跑任何空闲设备
    expect(
      inst.context.runManager.listDuePatrolTargets({ kind: "device", id: "android:u1" }),
    ).not.toContain("script:acme.auto-cooldown");
    expect(
      inst.context.runManager.listDuePatrolTargets({ kind: "device", id: "ios:u1" }),
    ).not.toContain("script:acme.auto-cooldown");

    // 即使某台设备历史上留下过已到期的 patrol_states 记录，只要脚本未显式绑定该设备，也不得后台自动巡检
    inst.context.patrolRepo.saveEntry({
      targetKind: "device",
      targetId: "android:u1",
      activityId: "script:acme.auto-cooldown",
      state: "waiting",
      reason: "Stale manual run state",
      nextRunAt: Date.now() - 60_000,
      lastRunAt: Date.now() - 120_000,
      failStreak: 0,
      dayKey: "2026-12-05",
    });
    expect(
      inst.context.runManager.listDuePatrolTargets({ kind: "device", id: "android:u1" }),
    ).not.toContain("script:acme.auto-cooldown");

    // 显式绑定目标设备后，仅允许在已绑定且平台匹配的设备上自动巡检
    const bindRes = await fetch(`${baseUrl}/api/scripts/acme.auto-cooldown/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceIds: ["android:u1", "ios:u1"] }),
    });
    expect(bindRes.status).toBe(200);
    const androidDue = inst.context.runManager.listDuePatrolTargets({
      kind: "device",
      id: "android:u1",
    });
    const iosDue = inst.context.runManager.listDuePatrolTargets({
      kind: "device",
      id: "ios:u1",
    });
    expect(androidDue).toContain("script:acme.auto-cooldown");
    expect(iosDue).not.toContain("script:acme.auto-cooldown");

    // 跨平台脚本若仅绑定 iOS 设备，不会误触发 Android 设备
    const crossZip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "acme.cross-cooldown",
          name: "Cross-Platform Cooldown Script",
          version: "1.0.0",
          entry: "index.ts",
          triggerMode: "cooldown",
          platforms: ["android", "ios"],
          permissions: ["device.read"],
        }),
      },
      {
        name: "index.ts",
        content: `import { defineScript } from "@pilot/script-sdk"; export default defineScript(async () => ({ status: "waiting", nextRunAfterSec: 120, reason: "ok" }));`,
      },
    ]);
    await fetch(`${baseUrl}/api/scripts/install-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zipBase64: crossZip.toString("base64") }),
    });
    await fetch(`${baseUrl}/api/scripts/acme.cross-cooldown/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceIds: ["ios:u1"] }),
    });
    expect(
      inst.context.runManager.listDuePatrolTargets({ kind: "device", id: "ios:u1" }),
    ).toContain("script:acme.cross-cooldown");
    expect(
      inst.context.runManager.listDuePatrolTargets({ kind: "device", id: "android:u1" }),
    ).not.toContain("script:acme.cross-cooldown");

    const delRes = await fetch(`${baseUrl}/api/scripts/acme.auto-cooldown`, { method: "DELETE" });
    expect(delRes.status).toBe(200);
    expect(
      inst.context.runManager.listDuePatrolTargets({ kind: "device", id: "android:u1" }),
    ).not.toContain("script:acme.auto-cooldown");

    // 纯 Headless 冷却脚本同样遵守显式 Opt-in：新安装且未绑定 headless:default 时不自动巡检，
    // 即使存在历史 patrol_states 也不抢跑；显式绑定后才到期，取消绑定立刻停止。
    const headlessZip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "acme.headless-cooldown",
          name: "Headless Cooldown Patrol",
          version: "1.0.0",
          entry: "index.ts",
          triggerMode: "cooldown",
          platforms: ["headless"],
          permissions: ["http.outbound"],
        }),
      },
      {
        name: "index.ts",
        content: `import { defineScript } from "@pilot/script-sdk"; export default defineScript(async () => ({ status: "waiting", nextRunAfterSec: 120, reason: "ok" }));`,
      },
    ]);
    await fetch(`${baseUrl}/api/scripts/install-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zipBase64: headlessZip.toString("base64") }),
    });
    expect(
      inst.context.runManager.listDuePatrolTargets({ kind: "headless", id: "headless:default" }),
    ).not.toContain("script:acme.headless-cooldown");

    inst.context.patrolRepo.saveEntry({
      targetKind: "headless",
      targetId: "headless:default",
      activityId: "script:acme.headless-cooldown",
      state: "waiting",
      reason: "Stale manual probe state",
      nextRunAt: Date.now() - 60_000,
      lastRunAt: Date.now() - 120_000,
      failStreak: 0,
      dayKey: "2026-12-05",
    });
    expect(
      inst.context.runManager.listDuePatrolTargets({ kind: "headless", id: "headless:default" }),
    ).not.toContain("script:acme.headless-cooldown");

    const bindHeadlessRes = await fetch(`${baseUrl}/api/scripts/acme.headless-cooldown/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceIds: ["headless:default"] }),
    });
    expect(bindHeadlessRes.status).toBe(200);
    expect(
      inst.context.runManager.listDuePatrolTargets({ kind: "headless", id: "headless:default" }),
    ).toContain("script:acme.headless-cooldown");

    const unbindHeadlessRes = await fetch(`${baseUrl}/api/scripts/acme.headless-cooldown/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceIds: [] }),
    });
    expect(unbindHeadlessRes.status).toBe(200);
    expect(
      inst.context.runManager.listDuePatrolTargets({ kind: "headless", id: "headless:default" }),
    ).not.toContain("script:acme.headless-cooldown");
  });

  it("dry-run skips KV persistence and patrol schedule writes", async () => {
    const tmpDir = fs.realpathSync(mkdtempSync(path.join(os.tmpdir(), "pilot-api-dryrun-")));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const mockPlatform: PlatformAdapter = {
      name: "mock-android",
      platform: "android",
      scanDevices: async () => [],
      connect: async (deviceId) => createFakeDeviceAdapter(deviceId),
    };

    const inst = await startControlPlane({
      dbPath: ":memory:",
      runtimeDir: tmpDir,
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      platformAdapter: mockPlatform,
      enableBackgroundSchedulers: false,
    });
    cleanups.push(() => inst.close());
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;

    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "dev-dry",
        name: "Dry Run Phone",
        platform: "android",
        transportAddr: "127.0.0.1:5555",
      }),
    });

    const zipBuf = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "acme.dry-check",
          name: "Dry-Run Side-Effect Probe",
          version: "1.0.0",
          entry: "index.ts",
          author: "tester",
          permissions: ["device.read", "kv.rw", "notify.send"],
          triggerMode: "cooldown",
          params: {
            type: "object",
            properties: {
              dryRun: { type: "boolean", title: "Dry Run Mode" },
            },
          },
        }),
      },
      {
        name: "index.ts",
        content: `
          import { defineScript } from "@pilot/script-sdk";
          export default defineScript({
            async run(ctx) {
              ctx.log.info(\`businessDryRun=\${String(ctx.params.dryRun)}\`);
              const n = Number((await ctx.store.get("runCount")) ?? 0) + 1;
              await ctx.store.set("runCount", n);
              await ctx.store.set("lastRunAt", new Date().toISOString());
              await ctx.notify.send({ title: "Dry Run", body: "Should not be delivered" });
              return { status: "waiting", nextRunAfterSec: 600, reason: "Cooling down" };
            },
          });
        `,
      },
    ]);
    const installRes = await fetch(`${baseUrl}/api/scripts/install-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zipBase64: zipBuf.toString("base64") }),
    });
    expect(installRes.status).toBe(200);

    const runRes = await fetch(`${baseUrl}/api/scripts/acme.dry-check/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetKind: "device", targetId: "dev-dry", dryRun: true }),
    });
    if (runRes.status !== 202) {
      throw new Error(`dry-run start failed: ${runRes.status} ${await runRes.text()}`);
    }
    const { item: started } = (await runRes.json()) as { item: { runId: string } };
    await inst.context.runManager.waitForRun(started.runId);
    const runDetail = (await (await fetch(`${baseUrl}/api/runs/${started.runId}`)).json()) as {
      item: { status: string };
    };
    expect(runDetail.item.status).toBe("success");

    // 脚本内部按正式流程写 KV、发通知、返回冷却：试运行必须同时拦住落盘与调度写入
    expect(inst.context.kvRepo.listByNamespace("script:acme.dry-check")).toEqual({});
    expect(inst.context.patrolRepo.listAll()).toEqual([]);

    // 平台 dry-run 自动把脚本声明的业务演练参数置为 true（调用方未显式传值时）
    const logsJson = (await (await fetch(`${baseUrl}/api/logs?runId=${started.runId}`)).json()) as {
      items: Array<{ message?: string }>;
    };
    const lines = logsJson.items.map((l) => l.message ?? "");
    expect(lines.some((l) => l.includes("businessDryRun=true"))).toBe(true);
    // 通知被拦下并留下可审计的日志，而不是静默丢弃
    expect(lines.some((l) => l.includes("[dry-run] Skipped notification"))).toBe(true);
  });

  it("persists script savedParams on the server, merges them into runs, and cleans them on delete", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "pilot-saved-params-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));
    const inst = await startControlPlane({
      dbPath: ":memory:",
      runtimeDir: tmpDir,
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      enableBackgroundSchedulers: false,
    });
    cleanups.push(() => inst.close());
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;

    const zipBuf = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "acme.saved-params",
          name: "Saved Params Probe",
          version: "1.0.0",
          entry: "index.ts",
          platforms: ["headless"],
          permissions: [],
          params: {
            type: "object",
            properties: {
              endpoint: { type: "string", default: "https://default.example" },
              retries: { type: "integer", default: 1 },
            },
          },
        }),
      },
      {
        name: "index.ts",
        content: `
          import { defineScript } from "@pilot/script-sdk";
          export default defineScript({
            async run(ctx) {
              return { endpoint: ctx.params.endpoint, retries: ctx.params.retries };
            },
          });
        `,
      },
    ]);

    const installRes = await fetch(`${baseUrl}/api/scripts/install-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zipBase64: zipBuf.toString("base64") }),
    });
    expect(installRes.status).toBe(200);

    // 保存参数到服务端 KV
    const saveRes = await fetch(`${baseUrl}/api/scripts/acme.saved-params/params`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ params: { endpoint: "https://saved.example", retries: 5 } }),
    });
    expect(saveRes.status).toBe(200);
    const saveJson = (await saveRes.json()) as { savedParams?: Record<string, unknown> };
    expect(saveJson.savedParams).toEqual({ endpoint: "https://saved.example", retries: 5 });

    // GET /api/scripts 返回 savedParams
    const listRes = await fetch(`${baseUrl}/api/scripts`);
    const listJson = (await listRes.json()) as {
      items: Array<{ scriptId: string; savedParams?: Record<string, unknown> }>;
    };
    const found = listJson.items.find((i) => i.scriptId === "acme.saved-params");
    expect(found?.savedParams).toEqual({ endpoint: "https://saved.example", retries: 5 });

    // 运行时不传 params -> 自动使用服务端已保存参数
    const run1Res = await fetch(`${baseUrl}/api/scripts/acme.saved-params/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetKind: "headless" }),
    });
    expect(run1Res.status).toBe(202);
    const { item: run1 } = (await run1Res.json()) as { item: { runId: string } };
    await inst.context.runManager.waitForRun(run1.runId);
    const run1Detail = (await (await fetch(`${baseUrl}/api/runs/${run1.runId}`)).json()) as {
      item: { status: string; summary?: { output?: Record<string, unknown> } };
    };
    expect(run1Detail.item.status).toBe("success");
    expect(run1Detail.item.summary?.output).toEqual({
      endpoint: "https://saved.example",
      retries: 5,
    });

    // 运行时传入部分 params -> 仅覆盖传入字段，其余仍保留服务端已保存参数
    const run2Res = await fetch(`${baseUrl}/api/scripts/acme.saved-params/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetKind: "headless", params: { retries: 9 } }),
    });
    expect(run2Res.status).toBe(202);
    const { item: run2 } = (await run2Res.json()) as { item: { runId: string } };
    await inst.context.runManager.waitForRun(run2.runId);
    const run2Detail = (await (await fetch(`${baseUrl}/api/runs/${run2.runId}`)).json()) as {
      item: { status: string; summary?: { output?: Record<string, unknown> } };
    };
    expect(run2Detail.item.status).toBe("success");
    expect(run2Detail.item.summary?.output).toEqual({
      endpoint: "https://saved.example",
      retries: 9,
    });

    // 卸载脚本后重新安装 -> 已保存参数应已清空，回到 manifest 默认值
    const delRes = await fetch(`${baseUrl}/api/scripts/acme.saved-params`, { method: "DELETE" });
    expect(delRes.status).toBe(200);
    expect(inst.context.scriptMetaRepo.getSavedParams("acme.saved-params")).toBeUndefined();

    const reinstallRes = await fetch(`${baseUrl}/api/scripts/install-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zipBase64: zipBuf.toString("base64") }),
    });
    expect(reinstallRes.status).toBe(200);
    const reinstallJson = (await reinstallRes.json()) as {
      item: { savedParams?: Record<string, unknown> };
    };
    expect(reinstallJson.item.savedParams).toBeUndefined();
  });

  it("cleans runtime script KV and safely cleans or disables orphaned references on script, device, and schedule deletion", async () => {
    const tmpDir = fs.realpathSync(mkdtempSync(path.join(os.tmpdir(), "pilot-cascade-cleanup-")));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const inst = await startControlPlane({
      dbPath: ":memory:",
      runtimeDir: tmpDir,
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      enableBackgroundSchedulers: false,
    });
    cleanups.push(() => inst.close());
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;

    // 注册两台设备
    for (const devId of ["dev-a", "dev-b"]) {
      const res = await fetch(`${baseUrl}/api/devices`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deviceId: devId,
          name: devId,
          platform: "android",
          transportAddr: `127.0.0.1:${devId === "dev-a" ? 5555 : 5556}`,
        }),
      });
      expect(res.status).toBe(200);
    }

    // 安装两个脚本
    const installScript = async (id: string) => {
      const zip = createZipBuffer([
        {
          name: "manifest.json",
          content: JSON.stringify({
            id,
            name: id,
            version: "1.0.0",
            entry: "index.ts",
            platforms: ["android", "headless"],
            permissions: ["kv.rw"],
          }),
        },
        {
          name: "index.ts",
          content: `import { defineScript } from "@pilot/script-sdk"; export default defineScript(async () => ({ ok: true }));`,
        },
      ]);
      const res = await fetch(`${baseUrl}/api/scripts/install-zip`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ zipBase64: zip.toString("base64") }),
      });
      expect(res.status).toBe(200);
    };
    await installScript("acme.script-a");
    await installScript("acme.script-b");

    // 写入运行时 KV（script:<id> 命名空间）
    inst.context.kvRepo.set("script:acme.script-a", "lastHash", "abc123");
    inst.context.kvRepo.set("script:acme.script-a", "cursor", 42);
    inst.context.kvRepo.set("script:acme.script-b", "keepMe", true);

    // 创建调度窗口：
    // 1) win-only-script-a: 仅包含 script-a（卸载后步骤清空 -> 自动停用）
    // 2) win-mixed-scripts: 包含 script-a 与 script-b，且仅绑定 dev-a（卸载 script-a 保留启用；删 dev-a 后设备清空 -> 自动停用）
    // 3) win-headless-recovery: 无设备调度，recoveryStep 指向 script-a，recovery.deviceId 指向 dev-a
    // 4) win-multi-dev: 绑定 dev-a 与 dev-b（删 dev-a 后仍剩 dev-b -> 保留启用）
    for (const payload of [
      {
        id: "win-only-script-a",
        label: "Only Script A",
        enabled: true,
        times: ["09:00"],
        steps: ["script:acme.script-a"],
        targetIds: ["dev-a"],
      },
      {
        id: "win-mixed-scripts",
        label: "Mixed Scripts",
        enabled: true,
        times: ["10:00"],
        steps: ["script:acme.script-a:entry1", "script:acme.script-b"],
        targetIds: ["dev-a"],
      },
      {
        id: "win-headless-recovery",
        label: "Headless Recovery",
        enabled: true,
        targetKind: "headless",
        times: ["11:00"],
        steps: ["script:acme.script-b"],
        recovery: {
          enabled: true,
          recoveryStep: "script:acme.script-a",
          deviceId: "dev-a",
        },
      },
      {
        id: "win-multi-dev",
        label: "Multi Device",
        enabled: true,
        times: ["12:00"],
        steps: ["script:acme.script-b"],
        targetIds: ["dev-a", "dev-b"],
      },
    ]) {
      const res = await fetch(`${baseUrl}/api/schedules`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(200);
    }

    // 创建 Webhook：绑定 script-a、绑定 dev-a、绑定 win-multi-dev
    const whScript = inst.context.webhookRepo.create({
      name: "Script A Hook",
      actionKind: "script",
      targetKind: "headless",
      scriptId: "acme.script-a",
      targetId: DEFAULT_HEADLESS_POOL_ID,
      enabled: true,
    });
    const whDevice = inst.context.webhookRepo.create({
      name: "Device A Hook",
      actionKind: "script",
      targetKind: "device",
      scriptId: "acme.script-b",
      targetId: "dev-a",
      enabled: true,
    });
    const whSchedule = inst.context.webhookRepo.create({
      name: "Schedule Hook",
      actionKind: "schedule",
      targetKind: "device",
      scheduleId: "win-multi-dev",
      targetId: "dev-b",
      enabled: true,
    });

    // 创建两条通知规则：一条仅限定 dev-a，一条限定 dev-a + dev-b
    inst.context.notificationRuleRepo.upsert({
      ruleId: "rule-only-dev-a",
      name: "Only Dev A",
      enabled: true,
      events: ["run.failed"],
      minSeverity: "error",
      targetIds: ["dev-a"],
      channelIds: [],
      cooldownSeconds: 60,
    });
    inst.context.notificationRuleRepo.upsert({
      ruleId: "rule-both-devs",
      name: "Both Devs",
      enabled: true,
      events: ["run.failed"],
      minSeverity: "error",
      targetIds: ["dev-a", "dev-b"],
      channelIds: [],
      cooldownSeconds: 60,
    });

    // --- 1) 卸载 script-a ---
    const delScriptRes = await fetch(`${baseUrl}/api/scripts/acme.script-a`, { method: "DELETE" });
    expect(delScriptRes.status).toBe(200);
    const delScriptJson = (await delScriptRes.json()) as {
      clearedKvEntries: number;
      updatedSchedules: number;
      disabledWebhooks: number;
    };
    expect(delScriptJson.clearedKvEntries).toBe(2);
    expect(delScriptJson.updatedSchedules).toBe(3);
    expect(delScriptJson.disabledWebhooks).toBe(1);

    // 运行时 KV 仅清理 script-a，不影响 script-b
    expect(inst.context.kvRepo.listByNamespace("script:acme.script-a")).toEqual({});
    expect(inst.context.kvRepo.listByNamespace("script:acme.script-b")).toEqual({ keepMe: true });

    // 校验调度清理结果
    const winsAfterScript = new Map(
      inst.context.scheduleRepo.listSchedules().map((w) => [w.id, w]),
    );
    expect(winsAfterScript.get("win-only-script-a")?.steps).toEqual([]);
    expect(winsAfterScript.get("win-only-script-a")?.enabled).toBe(false);
    expect(winsAfterScript.get("win-mixed-scripts")?.steps).toEqual(["script:acme.script-b"]);
    expect(winsAfterScript.get("win-mixed-scripts")?.enabled).toBe(true);
    expect(winsAfterScript.get("win-headless-recovery")?.recovery?.recoveryStep).toBe("");
    expect(winsAfterScript.get("win-headless-recovery")?.recovery?.enabled).toBe(false);
    expect(winsAfterScript.get("win-headless-recovery")?.enabled).toBe(true);

    // 绑定 script-a 的 Webhook 被停用，但记录保留
    expect(inst.context.webhookRepo.getById(whScript.webhookId)?.enabled).toBe(false);

    // --- 2) 删除 dev-a ---
    const delDevRes = await fetch(`${baseUrl}/api/devices/dev-a`, { method: "DELETE" });
    expect(delDevRes.status).toBe(200);
    const delDevJson = (await delDevRes.json()) as {
      updatedSchedules: number;
      disabledWebhooks: number;
      updatedNotificationRules: number;
    };
    expect(delDevJson.updatedSchedules).toBe(4);
    expect(delDevJson.disabledWebhooks).toBe(1);
    expect(delDevJson.updatedNotificationRules).toBe(2);

    const winsAfterDev = new Map(inst.context.scheduleRepo.listSchedules().map((w) => [w.id, w]));
    // 原本显式限定 dev-a 的调度，清空后必须停用，避免语义变成“全部设备”
    expect(winsAfterDev.get("win-mixed-scripts")?.targetIds).toEqual([]);
    expect(winsAfterDev.get("win-mixed-scripts")?.enabled).toBe(false);
    // 原本限定 dev-a + dev-b 的调度，仅移除 dev-a，保持启用
    expect(winsAfterDev.get("win-multi-dev")?.targetIds).toEqual(["dev-b"]);
    expect(winsAfterDev.get("win-multi-dev")?.enabled).toBe(true);
    // 无设备调度的恢复设备 ID 被清空
    expect(winsAfterDev.get("win-headless-recovery")?.recovery?.deviceId).toBeUndefined();

    // 绑定 dev-a 的 Webhook 被清空 targetId 并停用
    const whDevAfter = inst.context.webhookRepo.getById(whDevice.webhookId);
    expect(whDevAfter?.enabled).toBe(false);
    expect(whDevAfter?.targetId).toBe("");

    // 通知规则：仅限定 dev-a 的规则清空后停用；多设备规则仅移除 dev-a 并保持启用
    const rulesAfterDev = new Map(
      inst.context.notificationRuleRepo.list().map((r) => [r.ruleId, r]),
    );
    expect(rulesAfterDev.get("rule-only-dev-a")?.targetIds).toEqual([]);
    expect(rulesAfterDev.get("rule-only-dev-a")?.enabled).toBe(false);
    expect(rulesAfterDev.get("rule-both-devs")?.targetIds).toEqual(["dev-b"]);
    expect(rulesAfterDev.get("rule-both-devs")?.enabled).toBe(true);

    // --- 3) 删除调度窗口 win-multi-dev ---
    const delSchedRes = await fetch(`${baseUrl}/api/schedules/win-multi-dev`, {
      method: "DELETE",
    });
    expect(delSchedRes.status).toBe(200);
    const delSchedJson = (await delSchedRes.json()) as { disabledWebhooks: number };
    expect(delSchedJson.disabledWebhooks).toBe(1);
    expect(inst.context.webhookRepo.getById(whSchedule.webhookId)?.enabled).toBe(false);
  });

  it("prunes patrol states when a script switches from cooldown to standard and ignores cooldown outcomes for standard scripts", async () => {
    const tmpDir = fs.realpathSync(mkdtempSync(path.join(os.tmpdir(), "pilot-patrol-mode-")));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const inst = await startControlPlane({
      dbPath: ":memory:",
      runtimeDir: tmpDir,
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      enableBackgroundSchedulers: false,
    });
    cleanups.push(() => inst.close());
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;

    const makeZip = (version: string, triggerMode: "cooldown" | "standard") =>
      createZipBuffer([
        {
          name: "manifest.json",
          content: JSON.stringify({
            id: "acme.mode-switch",
            name: "Mode Switch Demo",
            version,
            entry: "index.ts",
            triggerMode,
            platforms: ["headless"],
            permissions: [],
            timeoutMs: 10_000,
          }),
        },
        {
          name: "index.ts",
          content: `
            import { defineScript } from "@pilot/script-sdk";
            export default defineScript({
              async run() {
                return {
                  status: "waiting",
                  nextRunAfterSec: 600,
                  reason: "Cooling down",
                };
              },
            });
          `,
        },
      ]);

    // 1) Install as cooldown and run -> persists patrol entry
    const installV1 = await fetch(`${baseUrl}/api/scripts/install-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zipBase64: makeZip("1.0.0", "cooldown").toString("base64") }),
    });
    expect(installV1.status).toBe(200);

    const run1Res = await fetch(`${baseUrl}/api/scripts/acme.mode-switch/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetKind: "headless", dryRun: false }),
    });
    expect(run1Res.status).toBe(202);
    const { item: run1 } = (await run1Res.json()) as { item: { runId: string } };
    await inst.context.runManager.waitForRun(run1.runId);
    const run1Detail = (await (await fetch(`${baseUrl}/api/runs/${run1.runId}`)).json()) as {
      item: { status: string };
    };
    expect(run1Detail.item.status).toBe("success");

    const patrolsAfterV1 = (await (await fetch(`${baseUrl}/api/patrols`)).json()) as {
      items: Array<{ activityId: string; state: string }>;
    };
    expect(patrolsAfterV1.items.some((p) => p.activityId === "script:acme.mode-switch")).toBe(true);

    // 2) Upgrade to standard -> stale patrol entry is pruned immediately
    const installV2 = await fetch(`${baseUrl}/api/scripts/install-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zipBase64: makeZip("1.1.0", "standard").toString("base64") }),
    });
    expect(installV2.status).toBe(200);
    expect(
      inst.context.patrolRepo.listAll().some((p) => p.activityId === "script:acme.mode-switch"),
    ).toBe(false);

    // 3) Run again as standard returning status="blocked" -> must NOT recreate patrol entry
    const run2Res = await fetch(`${baseUrl}/api/scripts/acme.mode-switch/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetKind: "headless", dryRun: false }),
    });
    expect(run2Res.status).toBe(202);
    const { item: run2 } = (await run2Res.json()) as { item: { runId: string } };
    await inst.context.runManager.waitForRun(run2.runId);
    expect(
      inst.context.patrolRepo.listAll().some((p) => p.activityId === "script:acme.mode-switch"),
    ).toBe(false);
  });
});
