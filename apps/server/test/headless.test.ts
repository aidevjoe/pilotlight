import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_HEADLESS_POOL_ID, type TargetKind } from "@pilot/contracts";
import { TypedEventBus } from "@pilot/core";
import { CompositePlatformAdapter, DeviceGateway } from "@pilot/device-gateway";
import { createZipBuffer, L2SubprocessDriver, ScriptInstaller } from "@pilot/script-runner";
import {
  ConfigRepository,
  DeviceRepository,
  KvRepository,
  LeaseRepository,
  NotificationRepository,
  PatrolRepository,
  RunRepository,
  ScriptRepository,
  ScriptVersionRepository,
  SqliteDatabase,
} from "@pilot/storage";
import { describe, expect, it } from "vitest";
import { RunManager } from "../src/execution/run-manager.js";
import { formatStartupSummary, resolveRuntimeMode, startControlPlane } from "../src/index.js";
import { SseEventHub } from "../src/realtime/sse-hub.js";

function buildHeadlessHarness(
  opts: {
    maxConcurrency?: number;
    driverDelayMs?: number;
    useRealDriver?: boolean;
    onDriverRun?: (input: { params?: Record<string, unknown> }) => void;
  } = {},
) {
  const db = new SqliteDatabase(":memory:");
  const deviceRepo = new DeviceRepository(db);
  const leaseRepo = new LeaseRepository(db);
  const configRepo = new ConfigRepository(db);
  const patrolRepo = new PatrolRepository(db);
  const runRepo = new RunRepository(db);
  const scriptRepo = new ScriptRepository(db);
  const scriptVersionRepo = new ScriptVersionRepository(db);
  const kvRepo = new KvRepository(db);
  const notificationRepo = new NotificationRepository(db);

  if (opts.maxConcurrency !== undefined) {
    const cfg = configRepo.getConfig();
    configRepo.saveConfig({
      ...cfg,
      headless: { maxConcurrency: opts.maxConcurrency },
    });
  }

  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-headless-srv-"));
  const scriptInstaller = new ScriptInstaller({ runtimeDir });

  const manifest = {
    id: "hl.job",
    name: "Headless Task",
    version: "1.0.0",
    entry: "index.ts",
    platforms: ["headless" as const],
    permissions: ["kv.rw" as const, "notify.send" as const],
    timeoutMs: 30_000,
  };
  scriptRepo.upsert({
    scriptId: "hl.job",
    name: "Headless Task",
    version: "1.0.0",
    runtime: "L2-subprocess",
    sourceCode: "export default { run() {} }",
    manifest: { ...manifest, scriptId: "hl.job" },
    enabled: true,
  });
  scriptVersionRepo.upsertVersion({
    scriptId: "hl.job",
    version: "1.0.0",
    manifest,
    installDir: "/tmp/pilot-hl/hl.job/1.0.0",
    bundlePath: "/tmp/pilot-hl/hl.job/1.0.0/bundle.mjs",
    packageSha256: "a".repeat(64),
    bundleSha256: "b".repeat(64),
    isActive: true,
    installedAt: new Date().toISOString(),
  });

  const eventBus = new TypedEventBus();
  const events: Array<{ runId: string; status: string; targetKind: TargetKind; targetId: string }> =
    [];
  eventBus.on("run:updated", (payload) => {
    events.push({
      runId: payload.runId,
      status: payload.status,
      targetKind: payload.targetKind,
      targetId: payload.targetId,
    });
  });

  let activeDriverCount = 0;
  let peakDriverCount = 0;
  const driverDelayMs = opts.driverDelayMs ?? 40;

  const runManager = new RunManager({
    deviceRepo,
    leaseRepo,
    configRepo,
    patrolRepo,
    runRepo,
    scriptRepo,
    scriptVersionRepo,
    kvRepo,
    scriptInstaller,
    notificationRepo,
    gateway: new DeviceGateway(),
    platformAdapter: new CompositePlatformAdapter(),
    eventBus,
    scriptDriver: opts.useRealDriver
      ? new L2SubprocessDriver()
      : ({
          kind: "L2-subprocess",
          run: (input: { params?: Record<string, unknown>; signal?: AbortSignal }) =>
            new Promise((resolve) => {
              opts.onDriverRun?.({ params: input.params });
              activeDriverCount += 1;
              if (activeDriverCount > peakDriverCount) {
                peakDriverCount = activeDriverCount;
              }
              const finish = (res: unknown) => {
                activeDriverCount -= 1;
                resolve(res);
              };
              if (input.signal?.aborted) {
                finish({
                  ok: false,
                  error: "Script execution aborted",
                  errorCode: "ABORTED",
                  durationMs: 0,
                  terminatedBy: "abort",
                });
                return;
              }
              const timer = setTimeout(() => {
                finish({
                  ok: true,
                  output: { status: "done", tag: input.params?.tag },
                  durationMs: driverDelayMs,
                  terminatedBy: "completed",
                });
              }, driverDelayMs);
              input.signal?.addEventListener(
                "abort",
                () => {
                  clearTimeout(timer);
                  finish({
                    ok: false,
                    error: "Script execution aborted",
                    errorCode: "ABORTED",
                    durationMs: 0,
                    terminatedBy: "abort",
                  });
                },
                { once: true },
              );
            }),
        } as never),
  });

  return {
    db,
    runtimeDir,
    runManager,
    runRepo,
    scriptRepo,
    scriptVersionRepo,
    scriptInstaller,
    eventBus,
    events,
    getPeakConcurrency: () => peakDriverCount,
    cleanup: () => {
      db.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    },
  };
}

describe("@pilot/server headless execution", () => {
  it("runs a headless script without any registered physical devices and persists targetKind='headless'", async () => {
    const h = buildHeadlessHarness({ driverDelayMs: 15 });
    try {
      const summary = await h.runManager.startScriptRun({
        targetKind: "headless",
        scriptId: "hl.job",
      });
      expect(summary.targetKind).toBe("headless");
      expect(summary.targetId).toBe(DEFAULT_HEADLESS_POOL_ID);
      expect(summary.status).toBe("running");

      await h.runManager.waitForRun(summary.runId);
      const record = h.runRepo.getRun(summary.runId);
      expect(record?.status).toBe("success");
      expect(record?.targetKind).toBe("headless");
      expect(record?.targetId).toBe(DEFAULT_HEADLESS_POOL_ID);
      expect(h.runRepo.listRuns({ targetKind: "headless" }).map((r) => r.runId)).toContain(
        summary.runId,
      );
      expect(h.runRepo.listRuns({ targetKind: "device" })).toHaveLength(0);
    } finally {
      h.cleanup();
    }
  });

  it("enforces config.headless.maxConcurrency and queues excess headless runs in FIFO order", async () => {
    const startedTags: string[] = [];
    const h = buildHeadlessHarness({
      maxConcurrency: 2,
      driverDelayMs: 50,
      onDriverRun: ({ params }) => {
        startedTags.push(String(params?.tag ?? ""));
      },
    });
    try {
      const r1 = await h.runManager.startScriptRun({
        targetKind: "headless",
        scriptId: "hl.job",
        params: { tag: "t1" },
      });
      const r2 = await h.runManager.startScriptRun({
        targetKind: "headless",
        scriptId: "hl.job",
        params: { tag: "t2" },
      });
      const r3 = await h.runManager.startScriptRun({
        targetKind: "headless",
        scriptId: "hl.job",
        params: { tag: "t3" },
      });
      const r4 = await h.runManager.startScriptRun({
        targetKind: "headless",
        scriptId: "hl.job",
        params: { tag: "t4" },
      });

      expect(r1.status).toBe("running");
      expect(r2.status).toBe("running");
      expect(r3.status).toBe("queued");
      expect(r3.queuePosition).toBe(1);
      expect(r4.status).toBe("queued");
      expect(r4.queuePosition).toBe(2);
      expect(h.runManager.listQueuedRuns({ targetKind: "headless" }).map((q) => q.runId)).toEqual([
        r3.runId,
        r4.runId,
      ]);

      await Promise.all([
        h.runManager.waitForRun(r1.runId),
        h.runManager.waitForRun(r2.runId),
        h.runManager.waitForRun(r3.runId),
        h.runManager.waitForRun(r4.runId),
      ]);

      expect(h.getPeakConcurrency()).toBe(2);
      expect(startedTags).toEqual(["t1", "t2", "t3", "t4"]);
      expect(h.runManager.listQueuedRuns({ targetKind: "headless" })).toHaveLength(0);
    } finally {
      h.cleanup();
    }
  });

  it("supports stopping both active and queued headless runs and running headless queues", async () => {
    const h = buildHeadlessHarness({ maxConcurrency: 1, driverDelayMs: 120 });
    try {
      const r1 = await h.runManager.startQueueRun({
        targetKind: "headless",
        steps: [{ activityId: "script:hl.job", label: "Step 1" }],
        label: "Headless Queue",
      });
      const r2 = await h.runManager.startScriptRun({
        targetKind: "headless",
        scriptId: "hl.job",
      });

      expect(r1.status).toBe("running");
      expect(r2.status).toBe("queued");

      // 先移出排队项 r2，再停止运行中 r1
      expect(h.runManager.stopRun(r2.runId, "cancel queued").stopped).toBe(true);
      expect(h.runRepo.getRun(r2.runId)?.status).toBe("stopped");

      await new Promise((r) => setTimeout(r, 15));
      expect(h.runManager.stopRun(r1.runId, "cancel active").stopped).toBe(true);
      await h.runManager.waitForRun(r1.runId);
      expect(h.runRepo.getRun(r1.runId)?.status).toBe("stopped");
    } finally {
      h.cleanup();
    }
  });

  it("rejects running device-only scripts in headless mode", async () => {
    const h = buildHeadlessHarness();
    try {
      h.scriptRepo.upsert({
        scriptId: "android.only",
        name: "Android Only",
        version: "1.0.0",
        runtime: "L2-subprocess",
        sourceCode: "export default { run() {} }",
        manifest: {
          scriptId: "android.only",
          name: "Android Only",
          version: "1.0.0",
          entry: "index.ts",
          platforms: ["android"],
          permissions: ["device.read"],
        },
        enabled: true,
      });

      await expect(
        h.runManager.startScriptRun({
          targetKind: "headless",
          scriptId: "android.only",
        }),
      ).rejects.toThrow(/only supports \[android\], not headless/);
    } finally {
      h.cleanup();
    }
  });

  it("executes runSnippetEval in headless mode and rejects device calls with UNSUPPORTED_IN_HEADLESS", async () => {
    const h = buildHeadlessHarness({ useRealDriver: true });
    try {
      const okRes = await h.runManager.runSnippetEval({
        targetKind: "headless",
        code: `await ctx.store.set("k", "v"); return { val: await ctx.store.get("k"), mode: ctx.run.targetKind };`,
        language: "ts",
        permissions: ["kv.rw"],
      });
      expect(okRes.ok).toBe(true);
      expect(okRes.output).toEqual({ val: "v", mode: "headless" });

      const errRes = await h.runManager.runSnippetEval({
        targetKind: "headless",
        code: "return await ctx.device.size();",
        language: "ts",
        permissions: ["device.read"],
      });
      expect(errRes.ok).toBe(false);
      expect(errRes.errorCode).toBe("UNSUPPORTED_IN_HEADLESS");
    } finally {
      h.cleanup();
    }
  });

  it("isolates headless SSE events from device-scoped SSE subscribers", () => {
    const bus = new TypedEventBus();
    const hub = new SseEventHub(bus);
    const devChunks: string[] = [];
    const globalChunks: string[] = [];

    const makeReq = (url: string) =>
      ({
        url,
        on: () => {},
      }) as never;

    const makeRes = (chunks: string[]) =>
      ({
        statusCode: 200,
        writableEnded: false,
        destroyed: false,
        hasHeader: () => false,
        setHeader: () => {},
        flushHeaders: () => {},
        write: (chunk: string) => {
          chunks.push(chunk);
        },
        end: () => {},
        on: () => {},
      }) as never;

    hub.subscribe(makeReq("/api/events?targetKind=device&targetId=dev-1"), makeRes(devChunks));
    hub.subscribe(makeReq("/api/events"), makeRes(globalChunks));

    bus.emit("run:updated", {
      runId: "hl-run-1",
      targetKind: "headless",
      targetId: DEFAULT_HEADLESS_POOL_ID,
      status: "running",
    });
    bus.emit("run:updated", {
      runId: "dev-run-1",
      targetKind: "device",
      targetId: "dev-1",
      status: "running",
    });

    const devText = devChunks.join("");
    const globalText = globalChunks.join("");
    expect(devText).not.toContain("hl-run-1");
    expect(devText).toContain("dev-run-1");
    expect(globalText).toContain("hl-run-1");
    expect(globalText).toContain("dev-run-1");

    hub.closeAll();
  });

  it("marks blocked headless run as failed when no recovery is configured", async () => {
    const h = buildHeadlessHarness({ useRealDriver: true });
    try {
      const zip = createZipBuffer([
        {
          name: "manifest.json",
          content: JSON.stringify({
            id: "hl.blocked",
            name: "Headless Blocked",
            version: "1.0.0",
            entry: "index.ts",
            platforms: ["headless"],
            permissions: [],
          }),
        },
        {
          name: "index.ts",
          content: `export default { run() { return { status: "blocked", reason: "token expired" }; } };`,
        },
      ]);
      const installed = await h.scriptInstaller.installZip(zip, { activate: true });
      h.scriptRepo.upsert({
        scriptId: installed.id,
        name: installed.manifest.name,
        version: installed.version,
        runtime: "L2-subprocess",
        sourceCode: "",
        manifest: { ...installed.manifest, scriptId: installed.id },
        enabled: true,
      });
      h.scriptVersionRepo.upsertVersion({
        scriptId: installed.id,
        version: installed.version,
        manifest: installed.manifest as unknown as Record<string, unknown>,
        installDir: installed.installDir,
        bundlePath: installed.bundlePath,
        packageSha256: installed.packageSha256,
        bundleSha256: installed.bundleSha256,
        isActive: true,
        installedAt: installed.installedAt,
      });

      const summary = await h.runManager.startScriptRun({
        targetKind: "headless",
        scriptId: "hl.blocked",
      });
      await h.runManager.waitForRun(summary.runId);

      const record = h.runRepo.getRun(summary.runId);
      expect(record?.status).toBe("failed");
    } finally {
      h.cleanup();
    }
  });

  it("supports PILOT_MODE=headless without assets/manifest.json and skips device subsystem", async () => {
    expect(resolveRuntimeMode("headless")).toBe("headless");
    expect(resolveRuntimeMode(" HEADLESS ")).toBe("headless");
    expect(resolveRuntimeMode("full")).toBe("full");
    expect(resolveRuntimeMode(undefined)).toBe("full");
    expect(formatStartupSummary("127.0.0.1", 8765, "/tmp/dist", [], "headless")).toEqual([
      "[pilotlight] Control plane listening on http://127.0.0.1:8765 (WebUI=/tmp/dist) [mode=headless]",
    ]);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-headless-mode-"));
    const emptyAssetsDir = path.join(tmpDir, "empty-assets");
    fs.mkdirSync(emptyAssetsDir, { recursive: true });
    const runtimeDir = path.join(tmpDir, "runtime");
    fs.mkdirSync(runtimeDir, { recursive: true });

    const cp = await startControlPlane({
      runtimeDir,
      assetsDir: emptyAssetsDir,
      host: "127.0.0.1",
      port: 0,
      mode: "headless",
      disableAuth: true,
      enableBackgroundSchedulers: false,
    });
    try {
      expect(cp.context.deviceModule).toBeUndefined();
      expect(cp.context.runtimeRegistry.has("device")).toBe(false);
      expect(cp.context.runtimeRegistry.has("headless")).toBe(true);

      const baseUrl = `http://127.0.0.1:${cp.address.port}`;
      const statusRes = await fetch(`${baseUrl}/api/status`);
      expect(statusRes.status).toBe(200);
      const statusBody = (await statusRes.json()) as {
        mode: string;
        devices: { enabled: boolean };
        assets: { dir: string; allValid: boolean; required: boolean };
      };
      expect(statusBody.mode).toBe("headless");
      expect(statusBody.devices.enabled).toBe(false);
      expect(statusBody.assets).toEqual({
        dir: emptyAssetsDir,
        allValid: true,
        required: false,
      });

      const assetsRes = await fetch(`${baseUrl}/api/assets`);
      expect(assetsRes.status).toBe(200);
      const assetsBody = (await assetsRes.json()) as {
        mode: string;
        required: boolean;
        allValid: boolean;
        items: unknown[];
      };
      expect(assetsBody.mode).toBe("headless");
      expect(assetsBody.required).toBe(false);
      expect(assetsBody.allValid).toBe(true);
      expect(assetsBody.items).toEqual([]);

      // Even if a device and an enabled device schedule exist in DB, headless mode has no device runtime and skips them
      cp.context.deviceRepo.upsert({
        deviceId: "android:dummy",
        platform: "android",
        name: "Dummy Android",
        transportAddr: "192.168.1.100:5555",
        enabled: true,
      });
      cp.context.scheduleRepo.upsertSchedule({
        id: "dev-win-1",
        label: "Device Window",
        targetKind: "device",
        targetIds: [],
        enabled: true,
        scheduleType: "interval",
        intervalMinutes: 1,
        jitter: {
          enabled: false,
          mode: "off",
          offsetMin: 0,
          offsetMax: 0,
          granularity: "second",
          deviceStagger: false,
          staggerSeconds: 0,
        },
        overlap: "queue",
        catchup: false,
        catchupWindowSeconds: 0,
        taskTimeoutSeconds: 0,
        retryLimit: 0,
        retryDelaySeconds: 0,
        steps: ["script:nonexistent"],
        taskKinds: [],
      });
      const triggered = await cp.context.schedulerDaemon.tickSchedules(Date.now());
      expect(triggered).toBe(0);

      // Headless wildcard startup summary omits Android WebCodecs / screenshot polling hints
      expect(formatStartupSummary("::", 8765, "/tmp/dist", ["lan.local"], "headless")).toEqual([
        "[pilotlight] Control plane listening (bound :::8765) (WebUI=/tmp/dist) [mode=headless]",
        "[pilotlight] Local access: http://127.0.0.1:8765",
        "[pilotlight] LAN access: http://lan.local:8765",
      ]);

      // Headless mode rejects WebSocket upgrades cleanly with 404
      let upgradeResponse = "";
      const fakeSocket = {
        writable: true,
        destroyed: false,
        on: () => {},
        write: (chunk: string) => {
          upgradeResponse += chunk;
          return true;
        },
        destroy: () => {
          fakeSocket.destroyed = true;
        },
      };
      cp.server.emit(
        "upgrade",
        { url: "/ws/scrcpy/android:dummy", headers: {} } as never,
        fakeSocket as never,
        Buffer.alloc(0),
      );
      expect(upgradeResponse).toContain("404 Not Found");
      expect(fakeSocket.destroyed).toBe(true);

      // Headless mode skips physical device recovery even when a blocked script requests recovery and a device exists
      const recZip = createZipBuffer([
        {
          name: "manifest.json",
          content: JSON.stringify({
            id: "android.rec",
            name: "Android Recovery",
            version: "1.0.0",
            entry: "index.ts",
            platforms: ["android"],
            permissions: [],
          }),
        },
        { name: "index.ts", content: "export default { run() { return { ok: true }; } };" },
      ]);
      const recInstalled = await cp.context.scriptInstaller.installZip(recZip, { activate: true });
      cp.context.scriptRepo.upsert({
        scriptId: recInstalled.id,
        name: recInstalled.manifest.name,
        version: recInstalled.version,
        runtime: "L2-subprocess",
        sourceCode: "",
        manifest: { ...recInstalled.manifest, scriptId: recInstalled.id },
        enabled: true,
      });
      cp.context.scriptVersionRepo.upsertVersion({
        scriptId: recInstalled.id,
        version: recInstalled.version,
        manifest: recInstalled.manifest as unknown as Record<string, unknown>,
        installDir: recInstalled.installDir,
        bundlePath: recInstalled.bundlePath,
        packageSha256: recInstalled.packageSha256,
        bundleSha256: recInstalled.bundleSha256,
        isActive: true,
        installedAt: recInstalled.installedAt,
      });

      const blockedZip = createZipBuffer([
        {
          name: "manifest.json",
          content: JSON.stringify({
            id: "hl.blocked.rec",
            name: "Headless Blocked Recovery",
            version: "1.0.0",
            entry: "index.ts",
            platforms: ["headless"],
            permissions: [],
          }),
        },
        {
          name: "index.ts",
          content: `export default { run() { return { status: "blocked", reason: "session expired", recovery: { scriptId: "android.rec" } }; } };`,
        },
      ]);
      const blockedInstalled = await cp.context.scriptInstaller.installZip(blockedZip, {
        activate: true,
      });
      cp.context.scriptRepo.upsert({
        scriptId: blockedInstalled.id,
        name: blockedInstalled.manifest.name,
        version: blockedInstalled.version,
        runtime: "L2-subprocess",
        sourceCode: "",
        manifest: { ...blockedInstalled.manifest, scriptId: blockedInstalled.id },
        enabled: true,
      });
      cp.context.scriptVersionRepo.upsertVersion({
        scriptId: blockedInstalled.id,
        version: blockedInstalled.version,
        manifest: blockedInstalled.manifest as unknown as Record<string, unknown>,
        installDir: blockedInstalled.installDir,
        bundlePath: blockedInstalled.bundlePath,
        packageSha256: blockedInstalled.packageSha256,
        bundleSha256: blockedInstalled.bundleSha256,
        isActive: true,
        installedAt: blockedInstalled.installedAt,
      });

      const blockedRun = await cp.context.runManager.startScriptRun({
        targetKind: "headless",
        scriptId: "hl.blocked.rec",
      });
      await cp.context.runManager.waitForRun(blockedRun.runId);
      expect(cp.context.runRepo.getRun(blockedRun.runId)?.status).toBe("failed");
      expect(cp.context.runRepo.listRuns({ targetKind: "device" })).toHaveLength(0);

      // Device-only & OCR endpoints explicitly return 501 DEVICE_MODULE_DISABLED in headless mode
      for (const [method, endpoint] of [
        ["GET", "/api/devices"],
        ["GET", "/api/devices/scan"],
        ["GET", "/api/leases"],
        ["POST", "/api/ocr/test"],
      ] as const) {
        const disabledRes = await fetch(`${baseUrl}${endpoint}`, {
          method,
          ...(method === "POST"
            ? { headers: { "Content-Type": "application/json" }, body: "{}" }
            : {}),
        });
        expect(disabledRes.status).toBe(501);
        const disabledBody = (await disabledRes.json()) as { error: string };
        expect(disabledBody.error).toBe("DEVICE_MODULE_DISABLED");
      }

      // Custom headless pool targetIds (headless:pool-*) are preserved across script run, open trigger, queue clear, and webhooks
      const poolZip = createZipBuffer([
        {
          name: "manifest.json",
          content: JSON.stringify({
            id: "hl.pool.echo",
            name: "Headless Pool Echo",
            version: "1.0.0",
            entry: "index.ts",
            platforms: ["headless"],
            permissions: [],
          }),
        },
        {
          name: "index.ts",
          content: `export default { async run(ctx) { if (ctx.params?.delayMs) await ctx.sleep(Number(ctx.params.delayMs)); return { status: "done", targetId: ctx.run.targetId }; } };`,
        },
      ]);
      const poolInstalled = await cp.context.scriptInstaller.installZip(poolZip, {
        activate: true,
      });
      cp.context.scriptRepo.upsert({
        scriptId: poolInstalled.id,
        name: poolInstalled.manifest.name,
        version: poolInstalled.version,
        runtime: "L2-subprocess",
        sourceCode: "",
        manifest: { ...poolInstalled.manifest, scriptId: poolInstalled.id },
        enabled: true,
      });
      cp.context.scriptVersionRepo.upsertVersion({
        scriptId: poolInstalled.id,
        version: poolInstalled.version,
        manifest: poolInstalled.manifest as unknown as Record<string, unknown>,
        installDir: poolInstalled.installDir,
        bundlePath: poolInstalled.bundlePath,
        packageSha256: poolInstalled.packageSha256,
        bundleSha256: poolInstalled.bundleSha256,
        isActive: true,
        installedAt: poolInstalled.installedAt,
      });

      const scriptRunRes = await fetch(`${baseUrl}/api/scripts/hl.pool.echo/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetId: "headless:pool-2" }),
      });
      expect(scriptRunRes.status).toBe(202);
      const scriptRunBody = (await scriptRunRes.json()) as {
        item: { runId: string; targetKind: string; targetId: string };
      };
      expect(scriptRunBody.item.targetKind).toBe("headless");
      expect(scriptRunBody.item.targetId).toBe("headless:pool-2");
      await cp.context.runManager.waitForRun(scriptRunBody.item.runId);

      const openTriggerRes = await fetch(`${baseUrl}/api/open/runs/trigger`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scriptId: "hl.pool.echo", targetId: "headless:pool-2" }),
      });
      expect(openTriggerRes.status).toBe(202);
      const openTriggerBody = (await openTriggerRes.json()) as {
        item: { runId: string; targetKind: string; targetId: string };
      };
      expect(openTriggerBody.item.targetKind).toBe("headless");
      expect(openTriggerBody.item.targetId).toBe("headless:pool-2");
      await cp.context.runManager.waitForRun(openTriggerBody.item.runId);

      // Device target without targetId fails validation (400) instead of coercing "undefined"
      const invalidOpenRes = await fetch(`${baseUrl}/api/open/runs/trigger`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scriptId: "hl.pool.echo", targetKind: "device" }),
      });
      expect(invalidOpenRes.status).toBe(400);

      // Queue clear with only targetId=headless:pool-2 targets the headless queue
      const cfg = cp.context.configRepo.getConfig();
      cp.context.configRepo.saveConfig({ ...cfg, headless: { maxConcurrency: 1 } });
      const activePoolRun = await cp.context.runManager.startScriptRun({
        targetKind: "headless",
        targetId: "headless:pool-2",
        scriptId: "hl.pool.echo",
        params: { delayMs: 400 },
      });
      const queuedPoolRun = await cp.context.runManager.startScriptRun({
        targetKind: "headless",
        targetId: "headless:pool-2",
        scriptId: "hl.pool.echo",
      });
      expect(queuedPoolRun.status).toBe("queued");

      const clearQueueRes = await fetch(
        `${baseUrl}/api/runs/queue?targetId=${encodeURIComponent("headless:pool-2")}`,
        { method: "DELETE" },
      );
      expect(clearQueueRes.status).toBe(200);
      expect(
        cp.context.runManager.listQueuedRuns({
          targetKind: "headless",
          targetId: "headless:pool-2",
        }),
      ).toHaveLength(0);
      cp.context.runManager.stopRun(activePoolRun.runId, "cleanup");
      await cp.context.runManager.waitForRun(activePoolRun.runId);

      // Webhook CRUD + trigger preserves custom headless:pool-* targetId
      const createWhRes = await fetch(`${baseUrl}/api/webhooks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Pool 2 Hook",
          actionKind: "script",
          scriptId: "hl.pool.echo",
          targetKind: "headless",
          targetId: "headless:pool-2",
        }),
      });
      expect(createWhRes.status).toBe(200);
      const createWhBody = (await createWhRes.json()) as {
        item: { webhookId: string; secret: string; targetKind: string; targetId: string };
      };
      expect(createWhBody.item.targetKind).toBe("headless");
      expect(createWhBody.item.targetId).toBe("headless:pool-2");

      const patchWhRes = await fetch(
        `${baseUrl}/api/webhooks/${encodeURIComponent(createWhBody.item.webhookId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetId: "headless:pool-3" }),
        },
      );
      expect(patchWhRes.status).toBe(200);
      const patchWhBody = (await patchWhRes.json()) as {
        item: { targetKind: string; targetId: string };
      };
      expect(patchWhBody.item.targetKind).toBe("headless");
      expect(patchWhBody.item.targetId).toBe("headless:pool-3");

      const triggerWhRes = await fetch(
        `${baseUrl}/api/webhooks/trigger/${encodeURIComponent(createWhBody.item.secret)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetId: "headless:pool-4" }),
        },
      );
      expect(triggerWhRes.status).toBe(202);
      const triggerWhBody = (await triggerWhRes.json()) as {
        runId: string;
        targetKind: string;
        targetId: string;
      };
      expect(triggerWhBody.targetKind).toBe("headless");
      expect(triggerWhBody.targetId).toBe("headless:pool-4");
      await cp.context.runManager.waitForRun(triggerWhBody.runId);
    } finally {
      await cp.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
