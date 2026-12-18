import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { DeviceAdapter, PlatformAdapter } from "@pilot/contracts";
import { AutomationSession, resolveDefaultAssetsDir } from "@pilot/device-gateway";
import { afterEach, describe, expect, it } from "vitest";
import { SchedulerDaemon } from "../src/execution/scheduler-daemon.js";
import {
  type ControlPlaneInstance,
  formatStartupSummary,
  startControlPlane,
} from "../src/index.js";

const instances: ControlPlaneInstance[] = [];
const mockServers: http.Server[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (instances.length > 0) {
    const inst = instances.pop();
    if (inst) {
      await inst.close();
    }
  }
  while (mockServers.length > 0) {
    const srv = mockServers.pop();
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("@pilot/server control plane", () => {
  it("serves P3 REST CRUD, config update, assets report, and SPA static hosting", async () => {
    let notifyHit = 0;
    const webhookSrv = http.createServer((_req, res) => {
      notifyHit += 1;
      res.statusCode = 200;
      res.end("ok");
    });
    mockServers.push(webhookSrv);
    await new Promise<void>((resolve) => webhookSrv.listen(0, "127.0.0.1", resolve));
    const webhookPort = (webhookSrv.address() as AddressInfo).port;

    const webDist = mkdtempSync(path.join(os.tmpdir(), "pilotlight-web-dist-"));
    tempDirs.push(webDist);
    writeFileSync(
      path.join(webDist, "index.html"),
      "<!doctype html><html><body>PILOTLIGHT-SPA</body></html>",
    );

    const mockPlatform: PlatformAdapter = {
      name: "mock-android",
      platform: "android",
      scanDevices: async () => [
        {
          transportAddr: "192.168.1.100:37000",
          state: "online",
          platform: "android",
          info: "model:DEMO_PHONE",
        },
      ],
      connect: async () => {
        throw new Error("not used");
      },
    };

    const inst = await startControlPlane({
      dbPath: ":memory:",
      assetsDir: resolveDefaultAssetsDir(),
      webDistDir: webDist,
      host: "127.0.0.1",
      port: 0,
      platformAdapter: mockPlatform,
      enableBackgroundSchedulers: false,
    });
    instances.push(inst);

    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;

    // SPA static serving
    const htmlRes = await fetch(`${baseUrl}/`);
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toContain("PILOTLIGHT-SPA");

    // Device POST / scan / DELETE
    const createDev = await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "android:demo",
        name: "Demo Phone",
        platform: "android",
        transportAddr: "192.168.1.100:5555",
      }),
    });
    expect(createDev.status).toBe(200);

    const scanJson = (await (await fetch(`${baseUrl}/api/devices/scan`)).json()) as {
      items: Array<{ resolvedDeviceId: string | null; suggestedName: string }>;
    };
    expect(scanJson.items[0]?.resolvedDeviceId).toBe("android:demo");
    expect(scanJson.items[0]?.suggestedName).toBe("DEMO PHONE");

    // Device probe & pair validation
    const probeOk = await fetch(`${baseUrl}/api/devices/probe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ platform: "android", transportAddr: "192.168.1.100:37000" }),
    });
    expect(probeOk.status).toBe(200);
    expect((await probeOk.json()) as { ok: boolean; state: string }).toMatchObject({
      ok: true,
      state: "online",
    });

    const probeBad = await fetch(`${baseUrl}/api/devices/probe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ platform: "android", transportAddr: "" }),
    });
    expect(probeBad.status).toBe(400);

    const pairBad = await fetch(`${baseUrl}/api/devices/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pairAddr: "", pairingCode: "" }),
    });
    expect(pairBad.status).toBe(400);

    // Device PUT update & health probe
    const updDev = await fetch(`${baseUrl}/api/devices/android%3Ademo`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Test Android Primary", transportAddr: "127.0.0.1:19999" }),
    });
    expect(updDev.status).toBe(200);
    expect(((await updDev.json()) as { item: { name: string } }).item.name).toBe(
      "Test Android Primary",
    );

    const healthJson = (await (
      await fetch(`${baseUrl}/api/devices/android%3Ademo/health`)
    ).json()) as { deviceId: string; adbState: string; ocrOk: boolean };
    expect(healthJson.deviceId).toBe("android:demo");
    expect(healthJson.ocrOk).toBe(false);

    // Scripts CRUD
    const saveScript = await fetch(`${baseUrl}/api/scripts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scriptId: "custom.demo",
        name: "Demo",
        version: "1.0.0",
        sourceCode: "export default async () => 1;",
      }),
    });
    expect(saveScript.status).toBe(200);
    expect(
      ((await (await fetch(`${baseUrl}/api/scripts`)).json()) as { items: unknown[] }).items,
    ).toHaveLength(1);
    expect((await fetch(`${baseUrl}/api/scripts/custom.demo`, { method: "DELETE" })).status).toBe(
      200,
    );

    // Assets & Config PUT
    const assetsJson = (await (await fetch(`${baseUrl}/api/assets`)).json()) as {
      allValid: boolean;
      items: Array<{ filename: string; exists: boolean; ok: boolean }>;
    };
    expect(assetsJson.items.map((item) => item.filename)).toEqual([
      "u2.jar",
      "scrcpy-server",
      "android-agent.apk",
    ]);
    if (assetsJson.items.every((item) => item.exists)) {
      expect(assetsJson.allValid).toBe(true);
    }

    const cfgBefore = (await (await fetch(`${baseUrl}/api/config`)).json()) as {
      scriptGateway: {
        maxCallsPerSecond: number;
        maxCallsTotal: number;
        maxLogEntries: number;
        logLevel?: string;
        httpMaxTimeoutMs: number;
        allowProxyFakeIp?: boolean;
      };
    };
    expect(cfgBefore.scriptGateway).toEqual({
      maxCallsPerSecond: 120,
      maxCallsTotal: 5000,
      maxLogEntries: 5000,
      logLevel: "debug",
      httpMaxTimeoutMs: 60_000,
      httpProxy: "",
      httpNoProxy: "localhost,127.0.0.1,::1",
      allowProxyFakeIp: false,
    });

    const putCfg = await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scrcpy: { maxFps: 30 },
        scriptGateway: {
          maxCallsPerSecond: 7,
          maxCallsTotal: 77,
          maxLogEntries: 9,
          httpMaxTimeoutMs: 45_000,
          allowProxyFakeIp: true,
        },
      }),
    });
    const putCfgJson = (await putCfg.json()) as {
      scrcpy: { maxFps: number };
      scriptGateway: {
        maxCallsPerSecond: number;
        maxCallsTotal: number;
        maxLogEntries: number;
        logLevel?: string;
        httpMaxTimeoutMs: number;
        allowProxyFakeIp?: boolean;
      };
    };
    expect(putCfgJson.scrcpy.maxFps).toBe(30);
    expect(putCfgJson.scriptGateway).toEqual({
      maxCallsPerSecond: 7,
      maxCallsTotal: 77,
      maxLogEntries: 9,
      logLevel: "debug",
      httpMaxTimeoutMs: 45_000,
      httpProxy: "",
      httpNoProxy: "localhost,127.0.0.1,::1",
      allowProxyFakeIp: true,
    });
    const cfgAfter = (await (await fetch(`${baseUrl}/api/config`)).json()) as {
      scriptGateway: { allowProxyFakeIp?: boolean };
    };
    expect(cfgAfter.scriptGateway.allowProxyFakeIp).toBe(true);

    // Status & Patrols
    const expectedVersion = (
      JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
        version: string;
      }
    ).version;
    const statusJson = (await (await fetch(`${baseUrl}/api/status`)).json()) as {
      version: string;
      scripts: { count: number };
    };
    expect(statusJson.version).toBe(expectedVersion);
    expect(statusJson.scripts.count).toBe(0);
    expect((await fetch(`${baseUrl}/api/patrols`)).status).toBe(200);

    // Notifications channel POST + test + DELETE
    await fetch(`${baseUrl}/api/notifications/channels`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        channelId: "hook-1",
        type: "webhook",
        name: "Test Hook",
        enabled: true,
        config: { url: `http://127.0.0.1:${webhookPort}/notify` },
      }),
    });
    expect(
      (
        await fetch(`${baseUrl}/api/notifications/test`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ channelId: "hook-1" }),
        })
      ).status,
    ).toBe(200);
    expect(notifyHit).toBe(1);
    expect(
      (await fetch(`${baseUrl}/api/notifications/channels/hook-1`, { method: "DELETE" })).status,
    ).toBe(200);

    expect(
      (await fetch(`${baseUrl}/api/devices/android%3Ademo`, { method: "DELETE" })).status,
    ).toBe(200);
  });

  it("triggers live activity run, patrol run, script run, and stop via REST APIs", async () => {
    const inst = await startControlPlane({
      dbPath: ":memory:",
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      platformAdapter: {
        name: "mock-android",
        platform: "android",
        scanDevices: async () => [],
        connect: async () => {
          throw new Error("not used");
        },
      },
      enableBackgroundSchedulers: false,
      sessionFactory: ({ deviceId, runId, trace, control, dryRun }) => {
        const frames = [
          {
            width: 1080,
            height: 2400,
            packageName: "com.example.app",
            source: "ocr" as const,
            capturedAt: Date.now(),
            nodes: [
              {
                text: "Demo Page",
                bounds: [100, 120, 420, 180] as const,
                source: "ocr" as const,
                score: 1,
              },
              {
                text: "Start",
                bounds: [300, 900, 620, 970] as const,
                source: "ocr" as const,
                score: 1,
              },
            ],
          },
          {
            width: 1080,
            height: 2400,
            packageName: "com.example.app",
            source: "ocr" as const,
            capturedAt: Date.now(),
            nodes: [
              {
                text: "Demo Task Page",
                bounds: [100, 120, 420, 180] as const,
                source: "ocr" as const,
                score: 1,
              },
              {
                text: "Status Complete",
                bounds: [300, 900, 620, 970] as const,
                source: "ocr" as const,
                score: 1,
              },
            ],
          },
        ];
        const mockDevice: DeviceAdapter = {
          deviceId,
          name: "mock-android",
          platform: "android",
          transportAddr: "127.0.0.1:5555",
          getDisplaySize: async () => ({ width: 1080, height: 2400 }),
          refreshDisplaySize: async () => ({ width: 1080, height: 2400 }),
          currentApp: async () => "com.example.app",
          screenshot: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
          dumpHierarchy: async () => "<hierarchy />",
          click: async () => {},
          swipe: async () => {},
          swipePoints: async () => {},
          back: async () => {},
          startApp: async () => {},
          startUrl: async () => {},
          inputText: async () => {},
          pressKey: async () => {},
          close: async () => {},
        };
        return new AutomationSession({
          deviceId,
          runId,
          device: mockDevice,
          screen: {
            read: async () =>
              frames.shift() ??
              frames[0] ?? {
                width: 1080,
                height: 2400,
                packageName: "com.example.app",
                source: "ocr",
                capturedAt: Date.now(),
                nodes: [
                  {
                    text: "Status Complete",
                    bounds: [300, 900, 620, 970],
                    source: "ocr",
                    score: 1,
                  },
                ],
              },
          },
          trace,
          control,
          dryRun,
          sleepFn: async () => {},
        });
      },
    });
    instances.push(inst);

    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;
    await fetch(`${baseUrl}/api/scripts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scriptId: "demo.sync",
        name: "Demo Task",
        version: "1.0.0",
        triggerMode: "cooldown",
        defaultInQueue: true,
        permissions: ["device.read", "ocr.read"],
        sourceCode: `
          export default async function run(ctx) {
            await ctx.screen.read({ source: "auto" });
            ctx.log.info("# Demo Task completed");
            return { status: "done", claimed: false, summary: "ok" };
          }
        `,
      }),
    });

    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "android:runner",
        name: "Runner Phone",
        platform: "android",
        transportAddr: "127.0.0.1:5555",
      }),
    });

    // 1. Trigger single script queue run (script:demo.sync)
    const startRes = await fetch(`${baseUrl}/api/runs/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetKind: "device",
        targetId: "android:runner",
        activityId: "script:demo.sync",
      }),
    });
    expect(startRes.status).toBe(202);
    const startJson = (await startRes.json()) as { item: { runId: string } };
    await inst.context.runManager.waitForRun(startJson.item.runId);

    // 2. Trigger patrol run
    const patrolRes = await fetch(`${baseUrl}/api/runs/patrol`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetKind: "device",
        targetId: "android:runner",
        activityIds: ["script:demo.sync"],
      }),
    });
    expect(patrolRes.status).toBe(202);
    const patrolJson = (await patrolRes.json()) as { item: { runId: string } };
    await inst.context.runManager.waitForRun(patrolJson.item.runId);

    // 3. Save & run custom script
    await fetch(`${baseUrl}/api/scripts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scriptId: "custom.smoke",
        name: "Smoke Script",
        version: "1.0.0",
        sourceCode:
          "export default async function run(ctx) { ctx.log.info('custom ok'); return { ok: true }; }",
      }),
    });
    const scriptRes = await fetch(`${baseUrl}/api/runs/script`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetKind: "device",
        targetId: "android:runner",
        scriptId: "custom.smoke",
      }),
    });
    expect(scriptRes.status).toBe(202);
    const scriptJson = (await scriptRes.json()) as { item: { runId: string } };
    await inst.context.runManager.waitForRun(scriptJson.item.runId);

    const runsJson = (await (await fetch(`${baseUrl}/api/runs`)).json()) as {
      items: Array<{ runId: string; status: string }>;
    };
    expect(runsJson.items.length).toBeGreaterThanOrEqual(3);
    expect(runsJson.items.every((r) => r.status === "success")).toBe(true);

    // Stop non-existent run returns stopped: false cleanly
    const stopJson = (await (
      await fetch(`${baseUrl}/api/runs/nonexistent/stop`, { method: "POST" })
    ).json()) as { stopped: boolean };
    expect(stopJson.stopped).toBe(false);

    // 4. GET /api/runs/:runId + screen-state + POST /api/schedules/:id/trigger
    const detailRes = await fetch(
      `${baseUrl}/api/runs/${encodeURIComponent(startJson.item.runId)}`,
    );
    expect(detailRes.status).toBe(200);
    const detailJson = (await detailRes.json()) as {
      item: {
        runId: string;
        status: string;
        summary: { steps?: Array<{ activityId: string; status: string }> };
      };
    };
    expect(detailJson.item.runId).toBe(startJson.item.runId);
    expect(detailJson.item.status).toBe("success");
    expect(detailJson.item.summary.steps?.[0]?.activityId).toBe("script:demo.sync");
    expect(detailJson.item.summary.steps?.[0]?.status).toBe("success");

    // GET /api/logs/tail 纯文本与 X-Log-Seq 响应头
    const tailRes = await fetch(
      `${baseUrl}/api/logs/tail?runId=${encodeURIComponent(startJson.item.runId)}&evidence=1`,
    );
    expect(tailRes.status).toBe(200);
    expect(tailRes.headers.get("content-type")).toContain("text/plain");
    expect(Number(tailRes.headers.get("x-log-seq"))).toBeGreaterThanOrEqual(0);
    const tailText = await tailRes.text();
    expect(tailText).toContain("# Demo Task completed");

    // A4：iosCast.mode = "off" 时拒绝 Swipt 投屏请求
    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "ios:test-cast",
        name: "iPhone Test",
        platform: "ios",
        transportAddr: "Test-iPhone",
      }),
    });
    await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ iosCast: { mode: "off" } }),
    });
    const iosOffRes = await fetch(`${baseUrl}/api/devices/ios%3Atest-cast/swipt/frame`);
    expect(iosOffRes.status).toBe(409);

    expect((await fetch(`${baseUrl}/api/runs/missing-id`)).status).toBe(404);

    const screenStateRes = await fetch(
      `${baseUrl}/api/devices/android%3Arunner/scrcpy/screen-state`,
    );
    expect(screenStateRes.status).toBe(200);
    expect(((await screenStateRes.json()) as { supported: boolean }).supported).toBe(false);

    await fetch(`${baseUrl}/api/schedules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "manual-win",
        label: "Manual Test Window",
        enabled: true,
        times: ["08:00"],
        jitter: {
          enabled: false,
          mode: "off",
          offsetMin: 0,
          offsetMax: 0,
          granularity: "minute",
          deviceStagger: false,
          staggerSeconds: 0,
        },
        overlap: "skip",
        catchup: false,
        catchupWindowSeconds: 60,
        taskTimeoutSeconds: 0,
        retryLimit: 0,
        retryDelaySeconds: 10,
        steps: ["script:demo.sync"],
        targetIds: ["android:runner"],
        taskKinds: [],
      }),
    });

    const trigRes = await fetch(`${baseUrl}/api/schedules/manual-win/trigger`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dryRun: true }),
    });
    expect(trigRes.status).toBe(202);
    const trigJson = (await trigRes.json()) as { item: { runId: string } };
    await inst.context.runManager.waitForRun(trigJson.item.runId);

    // 5. POST /api/patrols/reset & DELETE /api/logs & DELETE /api/runs
    inst.context.patrolRepo.saveEntry({
      targetKind: "device",
      targetId: "android:runner",
      activityId: "demo.patrol",
      state: "blocked",
      reason: "fail",
      failStreak: 3,
      dayKey: "2026-12-02",
      nextRunAt: Date.now() + 60_000,
    });
    const resetRes = await fetch(`${baseUrl}/api/patrols/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetKind: "device",
        targetId: "android:runner",
        activityId: "demo.patrol",
      }),
    });
    expect(resetRes.status).toBe(200);
    expect(((await resetRes.json()) as { resetCount: number }).resetCount).toBe(1);
    expect(inst.context.patrolRepo.getEntry("android:runner", "demo.patrol")?.failStreak).toBe(0);

    const delLogsRes = await fetch(
      `${baseUrl}/api/logs?targetKind=device&targetId=android%3Arunner`,
      {
        method: "DELETE",
      },
    );
    expect(delLogsRes.status).toBe(200);
    const delRunsRes = await fetch(`${baseUrl}/api/runs`, { method: "DELETE" });
    expect(delRunsRes.status).toBe(200);
    expect(((await delRunsRes.json()) as { deletedRuns: number }).deletedRuns).toBeGreaterThan(0);
  });

  it("defaults host to 127.0.0.1 and formats startup summary without clickable 0.0.0.0 URLs", async () => {
    const prevHost = process.env.PILOT_HOST;
    Reflect.deleteProperty(process.env, "PILOT_HOST");
    try {
      const inst = await startControlPlane({
        dbPath: ":memory:",
        assetsDir: resolveDefaultAssetsDir(),
        port: 0,
        enableBackgroundSchedulers: false,
      });
      instances.push(inst);
      expect(inst.address.host).toBe("127.0.0.1");
    } finally {
      if (prevHost === undefined) {
        Reflect.deleteProperty(process.env, "PILOT_HOST");
      } else {
        process.env.PILOT_HOST = prevHost;
      }
    }

    const loopbackLines = formatStartupSummary("127.0.0.1", 8765, "/tmp/dist");
    expect(loopbackLines).toEqual([
      "[pilotlight] Control plane listening on http://127.0.0.1:8765 (WebUI=/tmp/dist)",
    ]);

    const wildcardLines = formatStartupSummary("0.0.0.0", 8765, "/tmp/dist", ["192.168.1.100"]);
    const joined = wildcardLines.join("\n");
    expect(joined).not.toContain("http://0.0.0.0:8765");
    expect(joined).toContain("http://127.0.0.1:8765");
    expect(joined).toContain("http://192.168.1.100:8765");
  });

  it("inspects live UI hierarchy and optional screenshot via POST /api/devices/:id/inspect", async () => {
    const fakeAdapter: DeviceAdapter = {
      deviceId: "android:inspect-demo",
      platform: "android",
      transportAddr: "127.0.0.1:5555",
      name: "Inspect Demo",
      getDisplaySize: async () => ({ width: 1080, height: 2400 }),
      refreshDisplaySize: async () => ({ width: 1080, height: 2400 }),
      currentApp: async () => "com.demo.app",
      screenshot: async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
      dumpHierarchy: async () =>
        `<hierarchy><node package="com.demo.app" text="Primary Action" resource-id="com.demo.app:id/sign" class="android.widget.Button" content-desc="Action" clickable="true" bounds="[100,200][300,280]" /></hierarchy>`,
      click: async () => {},
      swipe: async () => {},
      swipePoints: async () => {},
      back: async () => {},
      inputText: async () => {},
      startApp: async () => {},
      startUrl: async () => {},
      pressKey: async () => {},
      close: async () => {},
    };
    const mockPlatform: PlatformAdapter = {
      name: "mock-inspect",
      platform: "android",
      scanDevices: async () => [],
      connect: async () => fakeAdapter,
    };

    const inst = await startControlPlane({
      dbPath: ":memory:",
      assetsDir: resolveDefaultAssetsDir(),
      port: 0,
      platformAdapter: mockPlatform,
      enableBackgroundSchedulers: false,
    });
    instances.push(inst);

    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;
    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "android:inspect-demo",
        name: "Inspect Demo",
        platform: "android",
        transportAddr: "127.0.0.1:5555",
      }),
    });

    const res = await fetch(`${baseUrl}/api/devices/android%3Ainspect-demo/inspect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "tree", includeScreenshot: true }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      source: string;
      packageName: string;
      nodeCount: number;
      screenshotMime?: string;
      screenshotBase64?: string;
      nodes: Array<{
        text: string;
        center: { x: number; y: number };
        resourceId?: string;
        className?: string;
        contentDesc?: string;
        clickable?: boolean;
      }>;
    };
    expect(data.ok).toBe(true);
    expect(data.source).toBe("ui");
    expect(data.packageName).toBe("com.demo.app");
    expect(data.nodeCount).toBe(1);
    expect(data.nodes[0]).toMatchObject({
      text: "Primary Action",
      center: { x: 200, y: 240 },
      resourceId: "com.demo.app:id/sign",
      className: "android.widget.Button",
      contentDesc: "Action",
      clickable: true,
    });
    expect(data.screenshotMime).toBe("image/jpeg");
    expect(data.screenshotBase64).toBeTruthy();
  });

  it("rejects empty patrol runs when no patrol scripts exist and auto-unlocks/locks iOS across runs", async () => {
    let locked = true;
    let unlockCalls = 0;
    let lockCalls = 0;
    const {
      CompositePlatformAdapter,
      SwiptIOSDevice,
      decodeProtobufFields,
      encodeStringField,
      encodeVarint,
      frameGrpcWeb,
    } = await import("@pilot/device-gateway");

    const grpcData = (payload: Uint8Array) => Buffer.from(frameGrpcWeb(payload));
    const grpcTrailer = (status = 0) => {
      const p = Buffer.from(`grpc-status: ${status}\r\n`, "utf8");
      const h = Buffer.allocUnsafe(5);
      h[0] = 0x80;
      h.writeUInt32BE(p.byteLength, 1);
      return Buffer.concat([h, p]);
    };
    const encodeVal = (v: unknown) => {
      const inner = encodeStringField(1, JSON.stringify(v));
      return Buffer.concat([encodeVarint((2 << 3) | 2), encodeVarint(inner.byteLength), inner]);
    };
    const encodeImg = (bytes: Uint8Array) =>
      Buffer.concat([
        encodeVarint((3 << 3) | 2),
        encodeVarint(bytes.byteLength),
        Buffer.from(bytes),
      ]);
    const pngStub = Buffer.from(
      "89504e470d0a1a0a0000000d4948445200000492000009e40802000000",
      "hex",
    );

    const swiptSrv = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const body = Buffer.concat(chunks);
      if (req.url === "/swipt.REPLService/Execute") {
        const fields = decodeProtobufFields(body.subarray(5));
        const code = Buffer.from(fields.find((f) => f.number === 1)?.raw ?? []).toString("utf8");
        if (code.includes("device.unlock()")) {
          unlockCalls += 1;
          locked = false;
          if (code.includes("show(img)")) {
            res.end(
              Buffer.concat([
                grpcData(encodeImg(pngStub)),
                grpcData(encodeVal({ ok: true })),
                grpcTrailer(0),
              ]),
            );
            return;
          }
          res.end(Buffer.concat([grpcData(encodeVal(null)), grpcTrailer(0)]));
          return;
        }
        if (code.includes("show(img)")) {
          res.end(
            Buffer.concat([
              grpcData(encodeImg(pngStub)),
              grpcData(encodeVal({ ok: true })),
              grpcTrailer(0),
            ]),
          );
          return;
        }
        if (code.includes("input.pressPower()")) {
          lockCalls += 1;
          locked = true;
          res.end(
            Buffer.concat([grpcData(encodeVal({ state: "off", locked: true })), grpcTrailer(0)]),
          );
          return;
        }
        if (code.includes("device.displayState.get()")) {
          res.end(
            Buffer.concat([
              grpcData(encodeVal({ state: locked ? "off" : "on", locked })),
              grpcTrailer(0),
            ]),
          );
          return;
        }
        if (code.includes("device.locked.get()")) {
          res.end(Buffer.concat([grpcData(encodeVal(locked)), grpcTrailer(0)]));
          return;
        }
        if (code.includes("device.info()")) {
          res.end(
            Buffer.concat([
              grpcData(encodeVal({ width: 390, height: 844, scale: 3 })),
              grpcTrailer(0),
            ]),
          );
          return;
        }
        res.end(Buffer.concat([grpcData(encodeVal(null)), grpcTrailer(0)]));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    mockServers.push(swiptSrv);
    await new Promise<void>((r) => swiptSrv.listen(0, "127.0.0.1", r));
    const swiptPort = (swiptSrv.address() as AddressInfo).port;

    const iosPlatform: PlatformAdapter = {
      name: "mock-ios",
      platform: "ios",
      scanDevices: async () => [],
      connect: async (deviceId, transportAddr) => new SwiptIOSDevice({ deviceId, transportAddr }),
    };

    const inst = await startControlPlane({
      dbPath: ":memory:",
      assetsDir: resolveDefaultAssetsDir(),
      port: 0,
      platformAdapter: new CompositePlatformAdapter({ ios: iosPlatform }),
      enableBackgroundSchedulers: false,
    });
    instances.push(inst);
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;

    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "ios:auto-lock-demo",
        name: "Test iPhone",
        platform: "ios",
        transportAddr: `http://127.0.0.1:${swiptPort}`,
      }),
    });

    // 1. 0 个脚本时调用 /api/runs/patrol 应明确拒绝而非启动空巡检
    const emptyPatrol = await fetch(`${baseUrl}/api/runs/patrol`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetKind: "device", targetId: "ios:auto-lock-demo" }),
    });
    expect(emptyPatrol.status).toBe(400);

    // 2. 手动 swipt/unlock 与 swipt/lock REST 接口可用
    const unlockApi = await fetch(`${baseUrl}/api/devices/ios%3Aauto-lock-demo/swipt/unlock`, {
      method: "POST",
    });
    expect(unlockApi.status).toBe(200);
    expect((await unlockApi.json()) as { unlocked: boolean; wasLocked: boolean }).toMatchObject({
      wasLocked: true,
      unlocked: true,
    });
    const lockApi = await fetch(`${baseUrl}/api/devices/ios%3Aauto-lock-demo/swipt/lock`, {
      method: "POST",
    });
    expect(lockApi.status).toBe(200);
    expect(((await lockApi.json()) as { locked: boolean }).locked).toBe(true);

    // 2.1 手动锁屏后 swipt/state 反映 manualLocked=true
    const stateRes = await fetch(`${baseUrl}/api/devices/ios%3Aauto-lock-demo/swipt/state`);
    expect(stateRes.status).toBe(200);
    expect(
      (await stateRes.json()) as { supported: boolean; isAwake: boolean; manualLocked: boolean },
    ).toMatchObject({
      supported: true,
      isAwake: false,
      manualLocked: true,
    });

    // 3. 注册脚本并连续跑两次：第一次缓存连接与第二次复用连接均应自动解锁并在结束时自动锁屏
    await fetch(`${baseUrl}/api/scripts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scriptId: "ios.smoke",
        name: "iOS Smoke Script",
        version: "1.0.0",
        platforms: ["ios"],
        permissions: ["device.read"],
        sourceCode:
          'import { defineScript } from "@pilot/script-sdk"; export default defineScript({ async run(ctx) { return { status: "done", size: await ctx.device.size() }; } });',
      }),
    });

    const unlockBeforeRuns = unlockCalls;
    const lockBeforeRuns = lockCalls;
    for (let i = 0; i < 2; i++) {
      const r = await fetch(`${baseUrl}/api/scripts/ios.smoke/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetKind: "device", targetId: "ios:auto-lock-demo" }),
      });
      expect(r.status).toBe(202);
      const { item } = (await r.json()) as { item: { runId: string } };
      await inst.context.runManager.waitForRun(item.runId);
    }
    expect(unlockCalls - unlockBeforeRuns).toBe(2);
    expect(lockCalls - lockBeforeRuns).toBe(2);

    // 4. 设备正在投屏中时，任务结束不应自动锁屏
    inst.context.deviceModule?.markDeviceCastActivity("ios:auto-lock-demo");
    const lockWhileCastingBefore = lockCalls;
    const castRunRes = await fetch(`${baseUrl}/api/scripts/ios.smoke/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetKind: "device", targetId: "ios:auto-lock-demo" }),
    });
    expect(castRunRes.status).toBe(202);
    const castRunData = (await castRunRes.json()) as { item: { runId: string } };
    await inst.context.runManager.waitForRun(castRunData.item.runId);
    expect(lockCalls).toBe(lockWhileCastingBefore);

    // 5. 手动锁屏后，空闲投屏取帧不会自动唤醒；新任务接管仍会清除 manualLocked 并自动解锁
    const relockApi = await fetch(`${baseUrl}/api/devices/ios%3Aauto-lock-demo/swipt/lock`, {
      method: "POST",
    });
    expect(relockApi.status).toBe(200);
    const unlockCountAfterManualLock = unlockCalls;
    const frameWhileManualLocked = await fetch(
      `${baseUrl}/api/devices/ios%3Aauto-lock-demo/swipt/frame`,
    );
    expect(frameWhileManualLocked.status).toBe(200);
    expect(unlockCalls).toBe(unlockCountAfterManualLock);

    const runAfterManualLock = await fetch(`${baseUrl}/api/scripts/ios.smoke/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetKind: "device", targetId: "ios:auto-lock-demo" }),
    });
    expect(runAfterManualLock.status).toBe(202);
    const runAfterData = (await runAfterManualLock.json()) as { item: { runId: string } };
    await inst.context.runManager.waitForRun(runAfterData.item.runId);
    expect(unlockCalls).toBe(unlockCountAfterManualLock + 1);
  });

  it("SessionDeviceHandle recovers and retries once when device locks mid-run", async () => {
    const { SessionDeviceHandle } = await import("../src/scripts/session-device-handle.js");
    const { RunControl } = await import("@pilot/contracts");
    const { TraceLogger } = await import("@pilot/core");
    const { AutomationSession, HumanLike } = await import("@pilot/device-gateway");

    let locked = false;
    let clickAttempts = 0;
    let unlockTriggered = 0;
    const fakeDevice = {
      name: "fake-dev",
      deviceId: "dev:mid-lock",
      transportAddr: "127.0.0.1:8000",
      platform: "ios" as const,
      getDisplaySize: async () => ({ width: 390, height: 844 }),
      refreshDisplaySize: async () => ({ width: 390, height: 844 }),
      screenshot: async () => new Uint8Array([1, 2, 3]),
      dumpHierarchy: async () => "<hierarchy/>",
      currentApp: async () => "com.example.app",
      click: async () => {
        clickAttempts += 1;
        if (locked) {
          throw new Error("device is locked");
        }
      },
      swipe: async () => {},
      swipePoints: async () => {},
      back: async () => {},
      startApp: async () => {},
      startUrl: async () => {},
      inputText: async () => {},
      pressKey: async () => {},
      close: async () => {},
    };
    const session = new AutomationSession({
      deviceId: fakeDevice.deviceId,
      runId: "run-mid-lock",
      device: fakeDevice,
      screen: {
        read: async () => ({
          width: 390,
          height: 844,
          packageName: "com.example.app",
          source: "ui" as const,
          capturedAt: Date.now(),
          nodes: [],
        }),
      },
      trace: new TraceLogger({
        runId: "run-mid-lock",
        targetKind: "device",
        targetId: fakeDevice.deviceId,
      }),
      control: new RunControl(),
      humanLike: new HumanLike({ enabled: false }),
      kv: {
        get: async () => undefined,
        set: async () => {},
        delete: async () => {},
      },
    });
    const handle = new SessionDeviceHandle(
      session,
      fakeDevice,
      session.screen,
      "Test Phone",
      async (opts) => {
        if (opts?.force && locked) {
          unlockTriggered += 1;
          locked = false;
          return { wasLocked: true, unlocked: true };
        }
        return { wasLocked: false, unlocked: true };
      },
    );

    // 模拟任务运行途中手机自动锁屏
    locked = true;
    await expect(handle.click(100, 200)).resolves.toBeUndefined();
    expect(unlockTriggered).toBe(1);
    expect(clickAttempts).toBe(2);
  });

  it("serves frame evidence lookup, true-tail pagination, multi-format tail, and log download APIs", async () => {
    const inst = await startControlPlane({
      dbPath: ":memory:",
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      enableBackgroundSchedulers: false,
    });
    instances.push(inst);
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;

    const { runRepo } = inst.context;
    runRepo.createRun({
      runId: "run-api-logs",
      targetKind: "device",
      targetId: "android:demo",
      runKind: "script",
      label: "API Logs Test",
      startedAt: 1000,
    });
    runRepo.saveScreenFrame("run-api-logs", {
      frameSeq: 2,
      capturedAt: 1001,
      packageName: "com.demo.shop",
      source: "ocr",
      screenSize: "1080x2400",
      nodeCount: 1,
      nodes: [{ text: "Confirm Button", source: "ocr", bounds: [10, 20, 30, 40] }],
    });
    for (let i = 1; i <= 6; i += 1) {
      runRepo.appendEvent({
        ts: 1000 + i * 10,
        runId: "run-api-logs",
        targetKind: "device",
        targetId: "android:demo",
        level: i === 6 ? "error" : "info",
        kind: i === 4 ? "decision" : "log",
        message: `entry-${i}`,
        reason: i === 4 ? "matched-btn" : undefined,
        frameSeq: i === 4 ? 2 : undefined,
      });
    }
    runRepo.finishRun("run-api-logs", "success");

    const frameOk = await fetch(`${baseUrl}/api/runs/run-api-logs/frames/2`);
    expect(frameOk.status).toBe(200);
    const frameJson = (await frameOk.json()) as {
      item: { frameSeq: number; packageName: string; nodes: Array<{ text: string }> };
    };
    expect(frameJson.item.frameSeq).toBe(2);
    expect(frameJson.item.packageName).toBe("com.demo.shop");
    expect(frameJson.item.nodes[0]?.text).toBe("Confirm Button");

    expect((await fetch(`${baseUrl}/api/runs/run-api-logs/frames/999`)).status).toBe(404);

    const tailPageRes = await fetch(`${baseUrl}/api/logs?runId=run-api-logs&tail=1&limit=3`);
    expect(tailPageRes.status).toBe(200);
    const tailPage = (await tailPageRes.json()) as {
      items: Array<{ seq: number; message: string }>;
      hasMore: boolean;
      firstSeq?: number;
    };
    expect(tailPage.items.map((i) => i.message)).toEqual(["entry-4", "entry-5", "entry-6"]);
    expect(tailPage.hasMore).toBe(true);
    expect(tailPage.firstSeq).toBe(tailPage.items[0]?.seq);

    const olderPageRes = await fetch(
      `${baseUrl}/api/logs?runId=run-api-logs&tail=1&limit=3&beforeSeq=${tailPage.firstSeq}`,
    );
    const olderPage = (await olderPageRes.json()) as {
      items: Array<{ message: string }>;
      hasMore: boolean;
    };
    expect(olderPage.items.map((i) => i.message)).toEqual(["entry-1", "entry-2", "entry-3"]);
    expect(olderPage.hasMore).toBe(false);

    const decisionOnly = (await (
      await fetch(`${baseUrl}/api/logs?runId=run-api-logs&kinds=decision`)
    ).json()) as { items: Array<{ message: string; kind: string }> };
    expect(decisionOnly.items.map((i) => i.message)).toEqual(["entry-4"]);

    const tailJsonRes = await fetch(
      `${baseUrl}/api/logs/tail?runId=run-api-logs&limit=2&format=json`,
    );
    expect(tailJsonRes.status).toBe(200);
    const tailJson = (await tailJsonRes.json()) as { items: Array<{ message: string }> };
    expect(tailJson.items.map((i) => i.message)).toEqual(["entry-5", "entry-6"]);

    const tailJsonlRes = await fetch(
      `${baseUrl}/api/logs/tail?runId=run-api-logs&limit=2&format=jsonl`,
    );
    expect(tailJsonlRes.status).toBe(200);
    expect(tailJsonlRes.headers.get("content-type")).toContain("application/x-ndjson");
    const jsonlLines = (await tailJsonlRes.text()).trim().split("\n");
    expect(jsonlLines).toHaveLength(2);
    expect((JSON.parse(jsonlLines[1] ?? "{}") as { message: string }).message).toBe("entry-6");

    const dlTextRes = await fetch(`${baseUrl}/api/runs/run-api-logs/logs/download?format=text`);
    expect(dlTextRes.status).toBe(200);
    expect(dlTextRes.headers.get("content-disposition")).toContain("attachment;");
    expect(await dlTextRes.text()).toContain("entry-1");

    const dlJsonlRes = await fetch(
      `${baseUrl}/api/runs/run-api-logs/logs/download?format=jsonl&evidence=1`,
    );
    expect(dlJsonlRes.status).toBe(200);
    expect(dlJsonlRes.headers.get("content-disposition")).toContain(".jsonl");
    const dlLines = (await dlJsonlRes.text()).trim().split("\n");
    expect(dlLines).toHaveLength(6);
    expect(
      (JSON.parse(dlLines[3] ?? "{}") as { screen?: { packageName: string } }).screen?.packageName,
    ).toBe("com.demo.shop");
  });
});

describe("@pilot/server error mapping & input hardening", () => {
  async function boot(): Promise<{ baseUrl: string }> {
    const mockPlatform: PlatformAdapter = {
      name: "mock-android",
      platform: "android",
      scanDevices: async () => [],
      connect: async () => {
        throw new Error("not used");
      },
    };
    const inst = await startControlPlane({
      dbPath: ":memory:",
      assetsDir: resolveDefaultAssetsDir(),
      webDistDir: undefined,
      host: "127.0.0.1",
      port: 0,
      platformAdapter: mockPlatform,
      enableBackgroundSchedulers: false,
    });
    instances.push(inst);
    return { baseUrl: `http://${inst.address.host}:${inst.address.port}` };
  }

  it("maps malformed URI path segments to 400 instead of 500", async () => {
    const { baseUrl } = await boot();

    const cases: Array<{ url: string; method: string }> = [
      { url: `${baseUrl}/api/scripts/%`, method: "GET" },
      { url: `${baseUrl}/api/devices/%/health`, method: "GET" },
      { url: `${baseUrl}/api/runs/%`, method: "GET" },
      { url: `${baseUrl}/api/market/sources/%`, method: "DELETE" },
      { url: `${baseUrl}/api/auth/tokens/%`, method: "DELETE" },
      { url: `${baseUrl}/api/notifications/rules/%`, method: "DELETE" },
      { url: `${baseUrl}/api/notifications/channels/%`, method: "DELETE" },
      { url: `${baseUrl}/api/schedules/%`, method: "DELETE" },
      { url: `${baseUrl}/api/scripts/%/toggle`, method: "POST" },
      { url: `${baseUrl}/api/devices/%/screenshot`, method: "GET" },
    ];

    for (const item of cases) {
      const res = await fetch(item.url, { method: item.method });
      expect(res.status, `${item.method} ${item.url}`).toBe(400);
      const body = (await res.json()) as { error: string };
      expect(body.error, `${item.method} ${item.url}`).toBe("VALIDATION_ERROR");
    }
  });

  it("rejects wrong-typed request fields with 400 instead of 500", async () => {
    const { baseUrl } = await boot();
    const post = (path: string, payload: unknown) =>
      fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

    // 之前这些输入会在路由里触发 TypeError（.trim / .map / 属性访问），被映射成 500
    const cases: Array<{ path: string; payload: unknown; label: string }> = [
      {
        path: "/api/runs/start",
        payload: { targetKind: "device", targetId: "dev-x", steps: "abc" },
        label: "steps string",
      },
      {
        path: "/api/runs/start",
        payload: { targetKind: "device", targetId: "dev-x", steps: { a: 1 } },
        label: "steps object",
      },
      {
        path: "/api/runs/start",
        payload: { targetKind: "device", targetId: "dev-x", steps: [{ activityId: 42 }] },
        label: "activityId number",
      },
      {
        path: "/api/runs/start",
        payload: { targetKind: "device", targetId: { a: 1 } },
        label: "targetId object",
      },
      {
        path: "/api/runs/script",
        payload: { targetKind: "device", targetId: "dev-x", scriptId: {} },
        label: "scriptId object",
      },
      {
        path: "/api/runs/patrol",
        payload: { targetKind: "device", targetId: "dev-x", activityIds: "abc" },
        label: "activityIds string",
      },
      {
        path: "/api/devices",
        payload: { deviceId: "dev-x", transportAddr: 123 },
        label: "transportAddr number",
      },
    ];

    for (const item of cases) {
      const res = await post(item.path, item.payload);
      expect(res.status, item.label).toBe(400);
      const body = (await res.json()) as { error: string; message: string };
      expect(body.error, item.label).toBe("VALIDATION_ERROR");
      expect(body.message.length, item.label).toBeGreaterThan(0);
    }
  });

  it("maps manifest and install failures to 4xx instead of 500", async () => {
    const { baseUrl } = await boot();

    const cases: Array<{
      body: Record<string, unknown>;
      expectStatus: number;
      expectError: string;
    }> = [
      {
        body: {
          scriptId: "bad-perm",
          name: "bad perm",
          permissions: ["root.all"],
          sourceCode: "export default {run(){}}",
        },
        expectStatus: 400,
        expectError: "INVALID_MANIFEST",
      },
      {
        body: {
          scriptId: "Bad_ID!",
          name: "bad id",
          sourceCode: "export default {run(){}}",
        },
        expectStatus: 400,
        expectError: "INVALID_MANIFEST",
      },
      {
        body: {
          scriptId: "bad-timeout",
          name: "bad timeout",
          timeoutMs: 1,
          sourceCode: "export default {run(){}}",
        },
        expectStatus: 400,
        expectError: "INVALID_MANIFEST",
      },
      {
        body: {
          scriptId: "bad-syntax",
          name: "bad syntax",
          sourceCode: "export default { run( { }",
        },
        expectStatus: 400,
        expectError: "BUNDLE_FAILED",
      },
    ];

    for (const item of cases) {
      const res = await fetch(`${baseUrl}/api/scripts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(item.body),
      });
      expect(res.status, JSON.stringify(item.body.scriptId)).toBe(item.expectStatus);
      const body = (await res.json()) as { error: string; message: string };
      expect(body.error, JSON.stringify(item.body.scriptId)).toBe(item.expectError);
      expect(body.message.length).toBeGreaterThan(0);
    }

    // 损坏的 ZIP 上传
    const zipRes = await fetch(`${baseUrl}/api/scripts/install-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: Buffer.from("not-a-zip"),
    });
    expect(zipRes.status).toBe(400);
    expect(((await zipRes.json()) as { error: string }).error).not.toBe("INTERNAL_ERROR");
  });

  it("rejects invalid config values with 400 and keeps the previous config", async () => {
    const { baseUrl } = await boot();

    const bad = await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scriptGateway: { maxCallsPerSecond: "abc", maxCallsTotal: "abc", maxLogEntries: "abc" },
        ocr: { jpegQuality: "not-a-number" },
        scrcpy: { maxSize: -1 },
        console: { port: 99_999, allowedHosts: "not-an-array" },
      }),
    });
    expect(bad.status).toBe(400);
    const badBody = (await bad.json()) as { error: string; message: string };
    expect(badBody.error).toBe("VALIDATION_ERROR");
    expect(badBody.message).toMatch(/^Config field /);

    // 单独校验 scriptGateway 的非法数值也会被拒绝
    const gwBad = await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scriptGateway: { maxCallsPerSecond: "abc" } }),
    });
    expect(gwBad.status).toBe(400);
    expect(((await gwBad.json()) as { message: string }).message).toContain(
      "scriptGateway.maxCallsPerSecond",
    );

    const timeoutBad = await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scriptGateway: { httpMaxTimeoutMs: 500_000 } }),
    });
    expect(timeoutBad.status).toBe(400);
    expect(((await timeoutBad.json()) as { message: string }).message).toContain(
      "scriptGateway.httpMaxTimeoutMs",
    );

    const fakeIpBad = await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scriptGateway: { allowProxyFakeIp: "yes" } }),
    });
    expect(fakeIpBad.status).toBe(400);
    expect(((await fakeIpBad.json()) as { message: string }).message).toContain(
      "scriptGateway.allowProxyFakeIp",
    );

    // 配置未被污染
    const cfg = (await (await fetch(`${baseUrl}/api/config`)).json()) as {
      scriptGateway: {
        maxCallsPerSecond: number;
        maxCallsTotal: number;
        maxLogEntries: number;
        logLevel?: string;
        httpMaxTimeoutMs: number;
        allowProxyFakeIp?: boolean;
      };
      ocr: { jpegQuality: number };
      scrcpy: { maxSize: number };
    };
    expect(cfg.scriptGateway).toEqual({
      maxCallsPerSecond: 120,
      maxCallsTotal: 5000,
      maxLogEntries: 5000,
      logLevel: "debug",
      httpMaxTimeoutMs: 60_000,
      httpProxy: "",
      httpNoProxy: "localhost,127.0.0.1,::1",
      allowProxyFakeIp: false,
    });
    expect(cfg.ocr.jpegQuality).toBe(80);
    expect(cfg.scrcpy.maxSize).toBe(960);

    // 切到 OCR API 但没有服务地址：直接拒绝，避免保存出跑不通的配置
    const apiNoUrl = await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ocr: { mode: "api" } }),
    });
    expect(apiNoUrl.status).toBe(400);
    expect(((await apiNoUrl.json()) as { message: string }).message).toContain("ocr.api.url");

    // 合法值仍可写入
    const ok = await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scriptGateway: { maxCallsPerSecond: 60 } }),
    });
    expect(ok.status).toBe(200);
    expect(
      ((await ok.json()) as { scriptGateway: { maxCallsPerSecond: number } }).scriptGateway
        .maxCallsPerSecond,
    ).toBe(60);

    // OCR 凭据只写不回显：返回体只有脱敏预览 apiKeyMasked，且不包含明文
    const withSecret = await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ocr: {
          mode: "api",
          provider: "custom",
          platform: { android: "api" },
          api: {
            url: ["http:", "", "127.0.0.1:9", "ocr"].join("/"),
            headers: { "X-Api-Key": "header-value" },
            apiKey: "super-secret-key",
          },
        },
      }),
    });
    expect(withSecret.status).toBe(200);
    const secretView = (await withSecret.json()) as {
      ocr: { mode: string; platform: { android: string }; api: Record<string, unknown> };
    };
    expect(secretView.ocr.mode).toBe("api");
    expect(secretView.ocr.platform.android).toBe("api");
    expect(secretView.ocr.api.apiKeyMasked).toContain("••••••");
    expect(secretView.ocr.api.apiKey).toBeUndefined();
    expect(JSON.stringify(secretView)).not.toContain("super-secret-key");

    // 留在内存中的真实凭据仍可被内部读取
    const storedCfg = instances.at(-1)?.context.configRepo.getConfig();
    expect(storedCfg?.ocr.api.apiKey).toBe("super-secret-key");
  });

  it("returns 413 when the request body exceeds the limit", async () => {
    const { baseUrl } = await boot();
    const res = await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ patrol: { enabled: true }, pad: "x".repeat(1_200_000) }),
    });
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toBe("PAYLOAD_TOO_LARGE");
  });

  it("requires an explicit URL and a real screenshot for the OCR connection test", async () => {
    const { baseUrl } = await boot();

    const missingUrl = await fetch(`${baseUrl}/api/ocr/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(missingUrl.status).toBe(400);
    expect(((await missingUrl.json()) as { message: string }).message).toContain("OCR service URL");

    const missingImage = await fetch(`${baseUrl}/api/ocr/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "http://127.0.0.1:9/ocr" }),
    });
    expect(missingImage.status).toBe(400);
    expect(((await missingImage.json()) as { message: string }).message).toContain("screenshot");
  });
});

describe("@pilot/server script lifecycle consistency", () => {
  async function boot(
    runtimeDir: string,
  ): Promise<{ baseUrl: string; inst: ControlPlaneInstance }> {
    const mockPlatform: PlatformAdapter = {
      name: "mock-android",
      platform: "android",
      scanDevices: async () => [],
      connect: async () => {
        throw new Error("not used");
      },
    };
    const inst = await startControlPlane({
      dbPath: ":memory:",
      runtimeDir,
      assetsDir: resolveDefaultAssetsDir(),
      webDistDir: undefined,
      host: "127.0.0.1",
      port: 0,
      platformAdapter: mockPlatform,
      enableBackgroundSchedulers: false,
    });
    instances.push(inst);
    return { baseUrl: `http://${inst.address.host}:${inst.address.port}`, inst };
  }

  async function saveScript(baseUrl: string, input: Record<string, unknown>): Promise<void> {
    const res = await fetch(`${baseUrl}/api/scripts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    expect(res.status, JSON.stringify(input.scriptId)).toBe(200);
  }

  it("removes installed version directories and active.json when a script is deleted", async () => {
    const runtimeDir = mkdtempSync(path.join(os.tmpdir(), "pilotlight-lifecycle-"));
    tempDirs.push(runtimeDir);
    const { baseUrl } = await boot(runtimeDir);

    await saveScript(baseUrl, {
      scriptId: "leak-demo",
      name: "leak",
      version: "1.0.0",
      sourceCode: 'export default {run(){return "v1"}}',
    });
    await saveScript(baseUrl, {
      scriptId: "leak-demo",
      name: "leak",
      version: "2.0.0",
      sourceCode: 'export default {run(){return "v2"}}',
    });

    const scriptRoot = path.join(runtimeDir, "scripts", "leak-demo");
    expect(existsSync(scriptRoot)).toBe(true);
    expect(existsSync(path.join(scriptRoot, "1.0.0", "bundle.mjs"))).toBe(true);
    expect(existsSync(path.join(scriptRoot, "2.0.0", "bundle.mjs"))).toBe(true);
    expect(existsSync(path.join(scriptRoot, "active.json"))).toBe(true);

    const del = await fetch(`${baseUrl}/api/scripts/leak-demo`, { method: "DELETE" });
    expect(del.status).toBe(200);
    const delBody = (await del.json()) as { deleted: boolean; removedVersions: string[] };
    expect(delBody.deleted).toBe(true);
    expect(delBody.removedVersions.sort()).toEqual(["1.0.0", "2.0.0"]);

    // 磁盘上不应再有任何残留
    expect(existsSync(scriptRoot)).toBe(false);
    expect(existsSync(path.join(runtimeDir, "scripts", "scripts", "leak-demo"))).toBe(false);

    // API 侧也已删除
    expect((await fetch(`${baseUrl}/api/scripts/leak-demo`)).status).toBe(404);
  });

  it("rebuilds sourceCode and manifest from the rolled-back version", async () => {
    const runtimeDir = mkdtempSync(path.join(os.tmpdir(), "pilotlight-rollback-"));
    tempDirs.push(runtimeDir);
    const { baseUrl } = await boot(runtimeDir);

    await saveScript(baseUrl, {
      scriptId: "rb-demo",
      name: "rb",
      version: "1.0.0",
      description: "v1-desc",
      permissions: ["device.read"],
      sourceCode: 'export default {run(){return "V1"}}',
    });
    await saveScript(baseUrl, {
      scriptId: "rb-demo",
      name: "rb",
      version: "2.0.0",
      description: "v2-desc",
      permissions: ["device.read", "device.shell"],
      sourceCode: 'export default {run(){return "V2"}}',
    });

    const rb = await fetch(`${baseUrl}/api/scripts/rb-demo/rollback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetVersion: "1.0.0" }),
    });
    expect(rb.status).toBe(200);

    const detail = (await (await fetch(`${baseUrl}/api/scripts/rb-demo`)).json()) as {
      item: {
        version: string;
        sourceCode: string;
        manifest: { permissions: string[]; description?: string; version: string };
        permissions?: string[];
      };
      versions: Array<{ version: string; isActive: boolean }>;
    };

    expect(detail.item.version).toBe("1.0.0");
    expect(detail.item.manifest.version).toBe("1.0.0");
    expect(detail.item.manifest.permissions).toEqual(["device.read"]);
    // 关键：源码与描述必须回到 1.0.0，而不是停留在 2.0.0
    expect(detail.item.sourceCode).toContain('"V1"');
    expect(detail.item.sourceCode).not.toContain('"V2"');
    expect(detail.item.manifest.description).toBe("v1-desc");
    expect(detail.versions.find((v) => v.isActive)?.version).toBe("1.0.0");
  });

  it("only returns runs belonging to the requested script", async () => {
    const runtimeDir = mkdtempSync(path.join(os.tmpdir(), "pilotlight-runs-"));
    tempDirs.push(runtimeDir);
    const { baseUrl, inst } = await boot(runtimeDir);

    await saveScript(baseUrl, {
      scriptId: "script-a",
      name: "A",
      version: "1.0.0",
      sourceCode: 'export default {run(){return "a"}}',
    });
    await saveScript(baseUrl, {
      scriptId: "script-b",
      name: "B",
      version: "1.0.0",
      sourceCode: 'export default {run(){return "b"}}',
    });

    // 直接写入运行记录，模拟两个脚本各自跑过
    inst.context.runRepo.createRun({
      runId: "run-a",
      targetKind: "device",
      targetId: "dev-1",
      runKind: "script",
      label: "A",
      scriptId: "script-a",
      entryId: "daily",
    });
    inst.context.runRepo.createRun({
      runId: "run-b",
      targetKind: "device",
      targetId: "dev-1",
      runKind: "script",
      label: "B",
      scriptId: "script-b",
    });
    inst.context.runRepo.createRun({
      runId: "run-mixed",
      targetKind: "device",
      targetId: "dev-1",
      runKind: "queue",
      label: "Cross-Script Queue",
    });

    const detailA = (await (await fetch(`${baseUrl}/api/scripts/script-a`)).json()) as {
      runs: Array<{ runId: string }>;
    };
    expect(detailA.runs.map((r) => r.runId)).toEqual(["run-a"]);

    const detailB = (await (await fetch(`${baseUrl}/api/scripts/script-b`)).json()) as {
      runs: Array<{ runId: string }>;
    };
    expect(detailB.runs.map((r) => r.runId)).toEqual(["run-b"]);
  });
});

describe("@pilot/server history retention", () => {
  it("prunes runs beyond the retention limit and cascades their log events", async () => {
    const inst = await startControlPlane({
      dbPath: ":memory:",
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      platformAdapter: {
        name: "mock-android",
        platform: "android",
        scanDevices: async () => [],
        connect: async () => {
          throw new Error("not used");
        },
      } as PlatformAdapter,
      enableBackgroundSchedulers: false,
    });
    instances.push(inst);

    const { runRepo } = inst.context;
    for (let i = 0; i < 5; i += 1) {
      const runId = `run-prune-${i}`;
      runRepo.createRun({
        runId,
        targetKind: "device",
        targetId: "dev-1",
        runKind: "script",
        label: `r${i}`,
        startedAt: 1_000 + i,
      });
      runRepo.finishRun(runId, "success", {});
      runRepo.appendEvent({
        runId,
        targetKind: "device",
        targetId: "dev-1",
        ts: 1_000 + i,
        level: "info",
        kind: "lifecycle",
        message: `line-${i}`,
      });
    }

    const daemon = new SchedulerDaemon({
      scheduleRepo: inst.context.scheduleRepo,
      runRepo,
      configRepo: inst.context.configRepo,
      runManager: inst.context.runManager,
      maxRunsKept: 2,
    });

    // 超出保留上限的 3 条被清理，关联 run_events 级联删除
    expect(daemon.pruneHistory()).toBe(3);
    expect(runRepo.listRuns({ limit: 10 })).toHaveLength(2);
    const evtCount = inst.context.db.raw
      .prepare("SELECT COUNT(*) AS c FROM run_events")
      .get() as unknown as { c: number };
    expect(Number(evtCount.c)).toBe(2);

    // 幂等：再次清理不会误删剩余记录
    expect(daemon.pruneHistory()).toBe(0);
    expect(runRepo.listRuns({ limit: 10 })).toHaveLength(2);
  });
});

describe("@pilot/server admin login & session auth", () => {
  function extractSessionCookie(res: Response): string {
    const raw = res.headers.get("set-cookie") ?? "";
    const match = raw.match(/pilot_session=[^;]+/);
    return match ? match[0] : "";
  }

  it("enforces setup -> cookie session -> password rotation -> logout -> rate limit & dual-track token", async () => {
    const inst = await startControlPlane({
      dbPath: ":memory:",
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      requireAuth: true,
      enableBackgroundSchedulers: false,
    });
    instances.push(inst);

    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;

    // 1. 首次部署 requireAuth=true 时，/api/auth/state 指示 needsSetup，业务 API 返回 401 SETUP_REQUIRED
    const state0 = (await (await fetch(`${baseUrl}/api/auth/state`)).json()) as {
      authRequired: boolean;
      hasAdmin: boolean;
      needsSetup: boolean;
      authenticated: boolean;
    };
    expect(state0).toMatchObject({
      authRequired: true,
      hasAdmin: false,
      needsSetup: true,
      authenticated: false,
    });

    const blockedBeforeSetup = await fetch(`${baseUrl}/api/status`);
    expect(blockedBeforeSetup.status).toBe(401);
    expect(((await blockedBeforeSetup.json()) as { error: string }).error).toBe("SETUP_REQUIRED");

    // 2. 初始化管理员，签发 HttpOnly Cookie
    const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "initial-password-123" }),
    });
    expect(setupRes.status).toBe(200);
    const setCookieHeader = setupRes.headers.get("set-cookie") ?? "";
    expect(setCookieHeader).toContain("HttpOnly");
    expect(setCookieHeader).toContain("SameSite=Lax");
    const cookie1 = extractSessionCookie(setupRes);
    expect(cookie1).toMatch(/^pilot_session=/);

    // 重复初始化应被 409 拒绝
    const dupSetup = await fetch(`${baseUrl}/api/auth/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "hacker", password: "password-456" }),
    });
    expect(dupSetup.status).toBe(409);

    // 3. 带 Cookie 访问成功，不带 Cookie 返回 401
    expect((await fetch(`${baseUrl}/api/status`, { headers: { Cookie: cookie1 } })).status).toBe(
      200,
    );
    expect((await fetch(`${baseUrl}/api/status`)).status).toBe(401);

    // 4. 双轨认证：创建 API Token 后，外部脚本仅可用 Authorization: Bearer 请求头访问，URL ?token= 必须拒绝
    const tokRes = await fetch(`${baseUrl}/api/auth/tokens`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie1 },
      body: JSON.stringify({ name: "ci-bot" }),
    });
    expect(tokRes.status).toBe(200);
    const { token: bearerToken } = (await tokRes.json()) as { token: string };
    expect(
      (
        await fetch(`${baseUrl}/api/status`, {
          headers: { Authorization: `Bearer ${bearerToken}` },
        })
      ).status,
    ).toBe(200);
    expect(
      (await fetch(`${baseUrl}/api/status?token=${encodeURIComponent(bearerToken)}`)).status,
    ).toBe(401);
    expect(
      (await fetch(`${baseUrl}/api/events/stream?token=${encodeURIComponent(bearerToken)}`)).status,
    ).toBe(401);

    // 5. 修改密码：旧 Cookie 立即失效，新 Cookie 生效
    const pwdRes = await fetch(`${baseUrl}/api/auth/password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie1 },
      body: JSON.stringify({
        currentPassword: "initial-password-123",
        newPassword: "rotated-password-999",
      }),
    });
    expect(pwdRes.status).toBe(200);
    const cookie2 = extractSessionCookie(pwdRes);
    expect(cookie2).toMatch(/^pilot_session=/);
    expect(cookie2).not.toBe(cookie1);

    expect((await fetch(`${baseUrl}/api/status`, { headers: { Cookie: cookie1 } })).status).toBe(
      401,
    );
    expect((await fetch(`${baseUrl}/api/status`, { headers: { Cookie: cookie2 } })).status).toBe(
      200,
    );

    // 6. 退出登录：Cookie 失效
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { Cookie: cookie2 },
    });
    expect(logoutRes.status).toBe(200);
    expect((await fetch(`${baseUrl}/api/status`, { headers: { Cookie: cookie2 } })).status).toBe(
      401,
    );

    // 7. 新密码可重新登录
    const loginOk = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "rotated-password-999" }),
    });
    expect(loginOk.status).toBe(200);
    const cookie3 = extractSessionCookie(loginOk);
    expect((await fetch(`${baseUrl}/api/status`, { headers: { Cookie: cookie3 } })).status).toBe(
      200,
    );

    // 8. 连续错误密码提示剩余次数，第 5 次机会用完立即触发限流 (429) 并返回重置时间
    for (let i = 0; i < 4; i += 1) {
      const bad = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: `wrong-pass-${i}` }),
      });
      expect(bad.status).toBe(401);
      const body = (await bad.json()) as {
        message: string;
        remainingAttempts: number;
      };
      expect(body.remainingAttempts).toBe(4 - i);
      if (body.remainingAttempts <= 2) {
        expect(body.message).toContain(`${body.remainingAttempts} attempt(s) remaining`);
      } else {
        expect(body.message).toBe("Invalid username or password");
      }
    }
    const fifthBad = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "wrong-pass-4" }),
    });
    expect(fifthBad.status).toBe(429);
    const fifthBody = (await fifthBad.json()) as {
      error: string;
      remainingAttempts: number;
      resetAt: number;
      retryAfterSec: number;
      message: string;
    };
    expect(fifthBody.error).toBe("TOO_MANY_REQUESTS");
    expect(fifthBody.remainingAttempts).toBe(0);
    expect(fifthBody.resetAt).toBeGreaterThan(Date.now());
    expect(fifthBody.retryAfterSec).toBeGreaterThan(0);
    expect(fifthBody.message).toContain("resets at");

    const rateLimited = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "rotated-password-999" }),
    });
    expect(rateLimited.status).toBe(429);
  });

  it("blocks cross-origin cookie writes (CSRF), resets schedule nextFireAt on edit, and cleans up device bindings on delete", async () => {
    const inst = await startControlPlane({
      dbPath: ":memory:",
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      requireAuth: true,
      enableBackgroundSchedulers: false,
    });
    instances.push(inst);

    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;
    const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "csrf-test-password-123" }),
    });
    expect(setupRes.status).toBe(200);
    const cookie = extractSessionCookie(setupRes);
    expect(cookie).toContain("pilot_session=");

    // Register a device
    const devRes = await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        Origin: baseUrl,
      },
      body: JSON.stringify({
        deviceId: "dev-cleanup",
        name: "Cleanup Device",
        platform: "android",
        transportAddr: "127.0.0.1:5555",
        enabled: true,
      }),
    });
    expect(devRes.status).toBe(200);

    // 1. Cross-origin cookie write must be rejected with 401
    const csrfBlocked = await fetch(`${baseUrl}/api/schedules`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        Origin: "https://evil.example.com",
      },
      body: JSON.stringify({
        id: "win-csrf",
        label: "CSRF Test",
        enabled: true,
        times: ["09:00"],
        steps: [],
        targetIds: ["dev-cleanup"],
      }),
    });
    expect(csrfBlocked.status).toBe(401);

    // 2. Same-origin schedule creation & time edit resets nextFireAt
    const createWin = await fetch(`${baseUrl}/api/schedules`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        Origin: baseUrl,
      },
      body: JSON.stringify({
        id: "win-reset",
        label: "Reset Test",
        enabled: true,
        times: ["09:00"],
        jitter: {
          enabled: false,
          mode: "off",
          offsetMin: 0,
          offsetMax: 0,
          granularity: "second",
          deviceStagger: false,
          staggerSeconds: 0,
        },
        overlap: "skip",
        catchup: true,
        catchupWindowSeconds: 1800,
        taskTimeoutSeconds: 0,
        retryLimit: 0,
        retryDelaySeconds: 30,
        steps: ["script:demo.pkg"],
        targetIds: ["dev-cleanup"],
        taskKinds: [],
      }),
    });
    expect(createWin.status).toBe(200);

    // Seed schedule state & patrol state & script_target_devices for dev-cleanup
    inst.context.scheduleRepo.saveState({
      scheduleId: "win-reset",
      targetKind: "device",
      targetId: "dev-cleanup",
      nextFireAt: Date.now() + 3_600_000,
      history: [],
    });
    inst.context.patrolRepo.saveEntry({
      targetKind: "device",
      targetId: "dev-cleanup",
      activityId: "script:demo.pkg",
      state: "waiting",
      reason: "cooling",
      nextRunAt: Date.now() + 60_000,
      failStreak: 0,
      dayKey: "2026-12-02",
    });
    inst.context.scriptRepo.upsert({
      scriptId: "demo.pkg",
      name: "Demo Pkg",
      version: "1.0.0",
      runtime: "L2-subprocess",
      sourceCode: "export default async () => ({ ok: true });",
      manifest: {
        scriptId: "demo.pkg",
        name: "Demo Pkg",
        version: "1.0.0",
        entry: "index.ts",
        permissions: [],
      },
    });
    inst.context.scriptMetaRepo.setTargetBindings("demo.pkg", ["dev-cleanup", "dev-other"]);

    // Edit time from 09:00 -> 10:30: nextFireAt must be reset to 0
    const editWin = await fetch(`${baseUrl}/api/schedules`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: baseUrl },
      body: JSON.stringify({
        id: "win-reset",
        label: "Reset Test",
        enabled: true,
        times: ["10:30"],
        jitter: {
          enabled: false,
          mode: "off",
          offsetMin: 0,
          offsetMax: 0,
          granularity: "second",
          deviceStagger: false,
          staggerSeconds: 0,
        },
        overlap: "skip",
        catchup: true,
        catchupWindowSeconds: 1800,
        taskTimeoutSeconds: 0,
        retryLimit: 0,
        retryDelaySeconds: 30,
        steps: ["script:demo.pkg"],
        targetIds: ["dev-cleanup"],
        taskKinds: [],
      }),
    });
    expect(editWin.status).toBe(200);
    expect(
      inst.context.scheduleRepo.getState("win-reset", "dev-cleanup")?.nextFireAt,
    ).toBeUndefined();

    // 3. DELETE /api/devices/:id cleans up patrol_states, schedule_states, and script_target_devices
    const delRes = await fetch(`${baseUrl}/api/devices/dev-cleanup`, {
      method: "DELETE",
      headers: { Cookie: cookie, Origin: baseUrl },
    });
    expect(delRes.status).toBe(200);
    expect(inst.context.patrolRepo.getEntry("dev-cleanup", "script:demo.pkg")).toBeUndefined();
    expect(inst.context.scheduleRepo.getState("win-reset", "dev-cleanup")).toBeUndefined();
    expect(inst.context.scriptMetaRepo.getTargetBindings("demo.pkg")).toEqual(["dev-other"]);
  });
});
