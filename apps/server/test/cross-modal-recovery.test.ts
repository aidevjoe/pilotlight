import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TypedEventBus } from "@pilot/core";
import { AutomationSession, CompositePlatformAdapter, DeviceGateway } from "@pilot/device-gateway";
import { createZipBuffer, L2SubprocessDriver, ScriptInstaller } from "@pilot/script-runner";
import {
  ConfigRepository,
  DeviceRepository,
  EnvRepository,
  KvRepository,
  LeaseRepository,
  NotificationRepository,
  PatrolRepository,
  RunRepository,
  ScriptRepository,
  ScriptVersionRepository,
  SqliteDatabase,
} from "@pilot/storage";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RunManager } from "../src/execution/run-manager.js";

function makeTempDir(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

describe("@pilot/server cross-modal recovery (headless -> physical device -> headless retry)", () => {
  let tempDir: string;
  let db: SqliteDatabase;
  let runManager: RunManager;
  let runRepo: RunRepository;
  let envRepo: EnvRepository;
  let scriptRepo: ScriptRepository;
  let scriptVersionRepo: ScriptVersionRepository;
  let scriptInstaller: ScriptInstaller;
  let recoveryDeviceCalls: string[];

  beforeEach(async () => {
    tempDir = makeTempDir("pilot-cross-modal-");
    db = new SqliteDatabase(":memory:");
    const deviceRepo = new DeviceRepository(db);
    const leaseRepo = new LeaseRepository(db);
    const configRepo = new ConfigRepository(db);
    const patrolRepo = new PatrolRepository(db);
    runRepo = new RunRepository(db);
    scriptRepo = new ScriptRepository(db);
    scriptVersionRepo = new ScriptVersionRepository(db);
    const kvRepo = new KvRepository(db);
    envRepo = new EnvRepository(db);
    const notificationRepo = new NotificationRepository(db);
    scriptInstaller = new ScriptInstaller({ runtimeDir: tempDir });
    recoveryDeviceCalls = [];

    // Register one enabled physical Android device for recovery
    deviceRepo.upsert({
      deviceId: "dev-recovery-1",
      name: "Recovery Phone",
      platform: "android",
      transportAddr: "127.0.0.1:5555",
      enabled: true,
    });

    // Seed expired cookie in EnvRepository
    envRepo.create({
      name: "DEMO_COOKIE",
      value: "expired-token-000",
      remark: "Main account",
    });

    // Install headless script: reads DEMO_COOKIE; if expired -> marks expired & returns blocked; if fresh -> succeeds
    const headlessManifest = {
      id: "acme.hl-sync",
      name: "Headless Sync",
      version: "1.0.0",
      entry: "index.ts",
      platforms: ["headless" as const],
      permissions: ["env.read" as const, "env.status" as const],
      envAllowlist: ["DEMO_COOKIE"],
    };
    const hlInstalled = await scriptInstaller.installZip(
      createZipBuffer([
        { name: "manifest.json", content: JSON.stringify(headlessManifest) },
        {
          name: "index.ts",
          content: `import { defineScript } from "@pilot/script-sdk";
          export default defineScript<{ useHint?: boolean }>({
            async run(ctx) {
              const entries = await ctx.env.list("DEMO_COOKIE");
              const entry = entries[0];
              if (!entry || entry.value !== "fresh-token-999") {
                if (entry) {
                  await ctx.env.markStatus(entry.id, "expired", "401 cookie expired");
                }
                return {
                  status: "blocked",
                  reason: "cookie expired",
                  ...(ctx.params.useHint
                    ? {
                        recovery: {
                          scriptId: "acme.device-refresh",
                          deviceId: "dev-recovery-1",
                          retryAfterRecovery: true,
                        },
                      }
                    : {}),
                };
              }
              await ctx.env.markStatus(entry.id, "active");
              return { status: "done", summary: "sync ok with fresh cookie" };
            },
          });`,
        },
      ]),
    );
    scriptRepo.upsert({
      scriptId: headlessManifest.id,
      name: headlessManifest.name,
      version: headlessManifest.version,
      runtime: "L2-subprocess",
      sourceCode: "// hl",
      manifest: { ...hlInstalled.manifest, scriptId: headlessManifest.id },
      enabled: true,
    });
    scriptVersionRepo.upsertVersion({
      scriptId: headlessManifest.id,
      version: headlessManifest.version,
      manifest: hlInstalled.manifest,
      installDir: hlInstalled.installDir,
      bundlePath: hlInstalled.bundlePath,
      packageSha256: hlInstalled.packageSha256,
      bundleSha256: hlInstalled.bundleSha256,
      isActive: true,
      installedAt: new Date().toISOString(),
    });

    // Install physical device recovery script (manifest declares android)
    const deviceManifest = {
      id: "acme.device-refresh",
      name: "Device Cookie Refresher",
      version: "1.0.0",
      entry: "index.ts",
      platforms: ["android" as const],
      permissions: ["device.read" as const],
    };
    const devInstalled = await scriptInstaller.installZip(
      createZipBuffer([
        { name: "manifest.json", content: JSON.stringify(deviceManifest) },
        {
          name: "index.ts",
          content: `import { defineScript } from "@pilot/script-sdk";
          export default defineScript({
            async run(ctx) {
              const sz = await ctx.device.size();
              return { status: "done", width: sz.width };
            },
          });`,
        },
      ]),
    );
    scriptRepo.upsert({
      scriptId: deviceManifest.id,
      name: deviceManifest.name,
      version: deviceManifest.version,
      runtime: "L2-subprocess",
      sourceCode: "// dev",
      manifest: { ...devInstalled.manifest, scriptId: deviceManifest.id },
      enabled: true,
    });
    scriptVersionRepo.upsertVersion({
      scriptId: deviceManifest.id,
      version: deviceManifest.version,
      manifest: devInstalled.manifest,
      installDir: devInstalled.installDir,
      bundlePath: devInstalled.bundlePath,
      packageSha256: devInstalled.packageSha256,
      bundleSha256: devInstalled.bundleSha256,
      isActive: true,
      installedAt: new Date().toISOString(),
    });

    // Real L2SubprocessDriver + mock device sessionFactory that refreshes the cookie in envRepo
    runManager = new RunManager({
      deviceRepo,
      leaseRepo,
      configRepo,
      patrolRepo,
      runRepo,
      scriptRepo,
      scriptVersionRepo,
      kvRepo,
      envRepo,
      scriptInstaller,
      notificationRepo,
      gateway: new DeviceGateway(),
      platformAdapter: new CompositePlatformAdapter(),
      eventBus: new TypedEventBus(),
      scriptDriver: new L2SubprocessDriver(),
      sessionFactory: async (input) => {
        recoveryDeviceCalls.push(input.deviceId);
        // Simulate physical device login flow refreshing DEMO_COOKIE in EnvRepository
        const existing = envRepo.list({ name: "DEMO_COOKIE" })[0];
        if (existing) {
          envRepo.update(existing.id, { value: "fresh-token-999", status: "active" });
        }
        const fakeDevice = {
          deviceId: input.deviceId,
          platform: "android" as const,
          getDisplaySize: async () => ({ width: 1080, height: 2400 }),
          currentApp: async () => "com.example.app",
          screenshot: async () => Buffer.alloc(0),
          dumpHierarchy: async () => "<hierarchy/>",
          click: async () => {},
          swipe: async () => {},
          swipePoints: async () => {},
          back: async () => {},
          pressKey: async () => {},
          inputText: async () => {},
          startApp: async () => {},
          startUrl: async () => {},
        };
        const fakeScreen = {
          read: async () => ({
            width: 1080,
            height: 2400,
            nodes: [],
            timestamp: Date.now(),
          }),
        };
        return new AutomationSession({
          deviceId: input.deviceId,
          runId: input.runId,
          device: fakeDevice as never,
          screen: fakeScreen as never,
          trace: input.trace,
          control: input.control,
          dryRun: input.dryRun,
        });
      },
    });
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("triggers physical-device recovery from schedule recovery config and retries headless step to success", async () => {
    const run = await runManager.startScriptRun({
      targetKind: "headless",
      scriptId: "acme.hl-sync",
      recovery: {
        enabled: true,
        recoveryStep: "script:acme.device-refresh",
        retryAfterRecovery: true,
        maxAttempts: 1,
      },
    });

    await runManager.waitForRun(run.runId);
    const record = runRepo.getRun(run.runId);
    expect(record?.status).toBe("success");
    expect(recoveryDeviceCalls).toEqual(["dev-recovery-1"]);

    const result = record?.summary as {
      output?: { status?: string; summary?: string };
      recoveryRuns?: Array<{
        runId: string;
        deviceId: string;
        target: string;
        status: string;
      }>;
    };
    expect(result.output?.status).toBe("done");
    expect(result.output?.summary).toBe("sync ok with fresh cookie");
    expect(result.recoveryRuns).toHaveLength(1);
    expect(result.recoveryRuns?.[0]?.runId).toBeTruthy();
    expect(result.recoveryRuns?.[0]?.deviceId).toBe("dev-recovery-1");
    expect(result.recoveryRuns?.[0]?.status).toBe("success");

    const updatedEnv = envRepo.list({ name: "DEMO_COOKIE" })[0];
    expect(updatedEnv?.value).toBe("fresh-token-999");
    expect(updatedEnv?.status).toBe("active");
  });

  it("triggers physical-device recovery from script-returned outcome.recovery hint without schedule config", async () => {
    const run = await runManager.startScriptRun({
      targetKind: "headless",
      scriptId: "acme.hl-sync",
      params: { useHint: true },
    });

    await runManager.waitForRun(run.runId);
    const record = runRepo.getRun(run.runId);
    expect(record?.status).toBe("success");
    expect(recoveryDeviceCalls).toEqual(["dev-recovery-1"]);

    const result = record?.summary as {
      output?: { status?: string };
      recoveryRuns?: Array<{ runId: string; status: string }>;
    };
    expect(result.output?.status).toBe("done");
    expect(result.recoveryRuns).toHaveLength(1);
    expect(result.recoveryRuns?.[0]?.runId).toBeTruthy();
    expect(result.recoveryRuns?.[0]?.status).toBe("success");
  });

  it("ignores self-referential recovery target to prevent recovery loops", async () => {
    const run = await runManager.startScriptRun({
      targetKind: "headless",
      scriptId: "acme.hl-sync",
      recovery: {
        enabled: true,
        recoveryStep: "script:acme.hl-sync",
        deviceId: "dev-recovery-1",
        maxAttempts: 2,
      },
    });

    await runManager.waitForRun(run.runId);
    const record = runRepo.getRun(run.runId);
    expect(record?.status).toBe("failed");
    expect(recoveryDeviceCalls).toEqual([]);
  });

  it("refuses headless-only recovery scripts when selecting a physical recovery device", async () => {
    const hlOnlyRecoveryManifest = {
      id: "acme.hl-only-recovery",
      name: "Headless Only Recovery",
      version: "1.0.0",
      entry: "index.ts",
      platforms: ["headless" as const],
      permissions: [],
    };
    const installed = await scriptInstaller.installZip(
      createZipBuffer([
        { name: "manifest.json", content: JSON.stringify(hlOnlyRecoveryManifest) },
        {
          name: "index.ts",
          content: `export default { run() { return { status: "done" }; } };`,
        },
      ]),
    );
    scriptRepo.upsert({
      scriptId: hlOnlyRecoveryManifest.id,
      name: hlOnlyRecoveryManifest.name,
      version: hlOnlyRecoveryManifest.version,
      runtime: "L2-subprocess",
      sourceCode: "// hl-only",
      manifest: { ...installed.manifest, scriptId: hlOnlyRecoveryManifest.id },
      enabled: true,
    });
    scriptVersionRepo.upsertVersion({
      scriptId: hlOnlyRecoveryManifest.id,
      version: hlOnlyRecoveryManifest.version,
      manifest: installed.manifest,
      installDir: installed.installDir,
      bundlePath: installed.bundlePath,
      packageSha256: installed.packageSha256,
      bundleSha256: installed.bundleSha256,
      isActive: true,
      installedAt: new Date().toISOString(),
    });

    const run = await runManager.startScriptRun({
      targetKind: "headless",
      scriptId: "acme.hl-sync",
      recovery: {
        enabled: true,
        recoveryStep: "script:acme.hl-only-recovery",
        maxAttempts: 1,
      },
    });

    await runManager.waitForRun(run.runId);
    const record = runRepo.getRun(run.runId);
    expect(record?.status).toBe("failed");
    expect(recoveryDeviceCalls).toEqual([]);
  });

  it("rejects non-headless targetId for headless runs and detects scripts in multi-step queue runs", async () => {
    await expect(
      runManager.startScriptRun({
        targetKind: "headless",
        targetId: "dev-recovery-1",
        scriptId: "acme.hl-sync",
      }),
    ).rejects.toThrow(/headless:/);

    const slowManifest = {
      id: "acme.hl-slow",
      name: "Headless Slow",
      version: "1.0.0",
      entry: "index.ts",
      platforms: ["headless" as const],
      permissions: [],
    };
    const installed = await scriptInstaller.installZip(
      createZipBuffer([
        { name: "manifest.json", content: JSON.stringify(slowManifest) },
        {
          name: "index.ts",
          content: `import { defineScript } from "@pilot/script-sdk";
          export default defineScript({
            async run(ctx) {
              await ctx.sleep(2000);
              return { status: "done" };
            },
          });`,
        },
      ]),
    );
    scriptRepo.upsert({
      scriptId: slowManifest.id,
      name: slowManifest.name,
      version: slowManifest.version,
      runtime: "L2-subprocess",
      sourceCode: "// slow",
      manifest: { ...installed.manifest, scriptId: slowManifest.id },
      enabled: true,
    });
    scriptVersionRepo.upsertVersion({
      scriptId: slowManifest.id,
      version: slowManifest.version,
      manifest: installed.manifest,
      installDir: installed.installDir,
      bundlePath: installed.bundlePath,
      packageSha256: installed.packageSha256,
      bundleSha256: installed.bundleSha256,
      isActive: true,
      installedAt: new Date().toISOString(),
    });

    const queueRun = await runManager.startQueueRun({
      targetKind: "headless",
      steps: [{ activityId: "script:acme.hl-slow" }],
    });
    expect(runManager.isScriptInUse("acme.hl-slow").activeRunIds).toContain(queueRun.runId);
    expect(runManager.isScriptInUse("acme.hl-sync").activeRunIds).toEqual([]);

    runManager.stopRun(queueRun.runId);
    await runManager.waitForRun(queueRun.runId);
    expect(runManager.isScriptInUse("acme.hl-slow")).toEqual({
      activeRunIds: [],
      queuedRunIds: [],
    });
  });

  it("propagates recovery params to physical-device recovery so ctx.env.set writes back refreshed credentials end-to-end", async () => {
    const accMain = envRepo.create({
      name: "MULTI_COOKIE",
      value: "expired-main-000",
      remark: "Main",
    });
    const accAlt = envRepo.create({
      name: "MULTI_COOKIE",
      value: "valid-alt-111",
      remark: "Alt",
    });

    const hlManifest = {
      id: "acme.hl-multi-sync",
      name: "Multi Account Sync",
      version: "1.0.0",
      entry: "index.ts",
      platforms: ["headless" as const],
      permissions: ["env.read" as const, "env.status" as const],
      envAllowlist: ["MULTI_COOKIE"],
    };
    const hlInstalled = await scriptInstaller.installZip(
      createZipBuffer([
        { name: "manifest.json", content: JSON.stringify(hlManifest) },
        {
          name: "index.ts",
          content: `import { defineScript } from "@pilot/script-sdk";
          export default defineScript({
            async run(ctx) {
              const entries = await ctx.env.list("MULTI_COOKIE");
              const main = entries.find((e) => e.remark === "Main");
              if (!main) return { status: "error", reason: "missing Main credential" };
              if (main.value === "expired-main-000") {
                await ctx.env.markStatus(main.id, "expired", "401 expired");
                return {
                  status: "blocked",
                  reason: "main cookie expired",
                  recovery: {
                    scriptId: "acme.device-writeback",
                    deviceId: "dev-recovery-1",
                    params: { envId: main.id },
                    retryAfterRecovery: true,
                  },
                };
              }
              await ctx.env.markStatus(main.id, "active");
              return { status: "done", summary: "ok:" + (main.remark ?? "none") };
            },
          });`,
        },
      ]),
    );
    scriptRepo.upsert({
      scriptId: hlManifest.id,
      name: hlManifest.name,
      version: hlManifest.version,
      runtime: "L2-subprocess",
      sourceCode: "// hl-multi",
      manifest: { ...hlInstalled.manifest, scriptId: hlManifest.id },
      enabled: true,
    });
    scriptVersionRepo.upsertVersion({
      scriptId: hlManifest.id,
      version: hlManifest.version,
      manifest: hlInstalled.manifest,
      installDir: hlInstalled.installDir,
      bundlePath: hlInstalled.bundlePath,
      packageSha256: hlInstalled.packageSha256,
      bundleSha256: hlInstalled.bundleSha256,
      isActive: true,
      installedAt: new Date().toISOString(),
    });

    const devWritebackManifest = {
      id: "acme.device-writeback",
      name: "Device Writeback Recovery",
      version: "1.0.0",
      entry: "index.ts",
      platforms: ["android" as const],
      permissions: ["device.read" as const, "env.write" as const],
      envAllowlist: ["MULTI_COOKIE"],
    };
    const devInstalled = await scriptInstaller.installZip(
      createZipBuffer([
        { name: "manifest.json", content: JSON.stringify(devWritebackManifest) },
        {
          name: "index.ts",
          content: `import { defineScript } from "@pilot/script-sdk";
          export default defineScript({
            async run(ctx) {
              await ctx.device.size();
              const envId = typeof ctx.params.envId === "string" ? ctx.params.envId : undefined;
              const freshSecret = "refreshed-main-secret-888";
              const updated = await ctx.env.set("MULTI_COOKIE", freshSecret, { id: envId });
              ctx.log.info("Refreshed secret: " + freshSecret);
              return {
                status: "done",
                updatedId: updated.id,
              };
            },
          });`,
        },
      ]),
    );
    scriptRepo.upsert({
      scriptId: devWritebackManifest.id,
      name: devWritebackManifest.name,
      version: devWritebackManifest.version,
      runtime: "L2-subprocess",
      sourceCode: "// dev-writeback",
      manifest: { ...devInstalled.manifest, scriptId: devWritebackManifest.id },
      enabled: true,
    });
    scriptVersionRepo.upsertVersion({
      scriptId: devWritebackManifest.id,
      version: devWritebackManifest.version,
      manifest: devInstalled.manifest,
      installDir: devInstalled.installDir,
      bundlePath: devInstalled.bundlePath,
      packageSha256: devInstalled.packageSha256,
      bundleSha256: devInstalled.bundleSha256,
      isActive: true,
      installedAt: new Date().toISOString(),
    });

    const run = await runManager.startScriptRun({
      targetKind: "headless",
      scriptId: "acme.hl-multi-sync",
    });
    await runManager.waitForRun(run.runId);

    const record = runRepo.getRun(run.runId);
    expect(record?.status).toBe("success");
    const result = record?.summary as {
      output?: { status?: string; summary?: string };
      recoveryRuns?: Array<{ runId: string; status: string }>;
    };
    expect(result.output).toEqual({ status: "done", summary: "ok:Main" });
    expect(result.recoveryRuns).toHaveLength(1);
    expect(result.recoveryRuns?.[0]?.status).toBe("success");

    const refreshedMain = envRepo.getById(accMain.id);
    expect(refreshedMain?.value).toBe("refreshed-main-secret-888");
    expect(refreshedMain?.status).toBe("active");

    const untouchedAlt = envRepo.getById(accAlt.id);
    expect(untouchedAlt?.value).toBe("valid-alt-111");

    const recoveryRunId = result.recoveryRuns?.[0]?.runId;
    expect(recoveryRunId).toBeTruthy();
    if (recoveryRunId) {
      const events = runRepo.queryEvents({ runId: recoveryRunId });
      expect(JSON.stringify(events)).not.toContain("refreshed-main-secret-888");
    }
  });

  it("isolates ctx.env.set writes in memory during dryRun without mutating SQLite", async () => {
    const entry = envRepo.create({
      name: "DRY_COOKIE",
      value: "original-secret-000",
      remark: "Dry",
    });

    const dryManifest = {
      id: "acme.hl-dry-write",
      name: "Dry Run Env Write",
      version: "1.0.0",
      entry: "index.ts",
      platforms: ["headless" as const],
      permissions: ["env.read" as const, "env.write" as const],
      envAllowlist: ["DRY_COOKIE"],
    };
    const installed = await scriptInstaller.installZip(
      createZipBuffer([
        { name: "manifest.json", content: JSON.stringify(dryManifest) },
        {
          name: "index.ts",
          content: `import { defineScript } from "@pilot/script-sdk";
          export default defineScript({
            async run(ctx) {
              const written = await ctx.env.set("DRY_COOKIE", "dry-overlay-secret-999");
              const readBack = await ctx.env.get("DRY_COOKIE");
              const list = await ctx.env.list("DRY_COOKIE");
              return { id: written.id, readBackMatch: readBack === "dry-overlay-secret-999", listLen: list.length };
            },
          });`,
        },
      ]),
    );
    scriptRepo.upsert({
      scriptId: dryManifest.id,
      name: dryManifest.name,
      version: dryManifest.version,
      runtime: "L2-subprocess",
      sourceCode: "// dry-write",
      manifest: { ...installed.manifest, scriptId: dryManifest.id },
      enabled: true,
    });
    scriptVersionRepo.upsertVersion({
      scriptId: dryManifest.id,
      version: dryManifest.version,
      manifest: installed.manifest,
      installDir: installed.installDir,
      bundlePath: installed.bundlePath,
      packageSha256: installed.packageSha256,
      bundleSha256: installed.bundleSha256,
      isActive: true,
      installedAt: new Date().toISOString(),
    });

    const run = await runManager.startScriptRun({
      targetKind: "headless",
      scriptId: "acme.hl-dry-write",
      dryRun: true,
    });
    await runManager.waitForRun(run.runId);

    const record = runRepo.getRun(run.runId);
    expect(record?.status).toBe("success");
    const result = record?.summary as {
      output?: { id?: string; readBackMatch?: boolean; listLen?: number };
    };
    expect(result.output).toEqual({
      id: entry.id,
      readBackMatch: true,
      listLen: 1,
    });

    const persisted = envRepo.getById(entry.id);
    expect(persisted?.value).toBe("original-secret-000");
  });
});
