import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RunControl } from "@pilot/contracts";
import { TypedEventBus } from "@pilot/core";
import { AutomationSession, CompositePlatformAdapter, DeviceGateway } from "@pilot/device-gateway";
import { createZipBuffer, ScriptInstaller } from "@pilot/script-runner";
import {
  ConfigRepository,
  DeviceRepository,
  KvRepository,
  LeaseRepository,
  NotificationRepository,
  PatrolRepository,
  RunRepository,
  ScheduleRepository,
  ScriptRepository,
  ScriptVersionRepository,
  SqliteDatabase,
} from "@pilot/storage";
import { describe, expect, it } from "vitest";
import { DeviceSessionManager } from "../src/execution/device-session.js";
import { HumanInterventionManager } from "../src/execution/intervention-manager.js";
import { RunManager } from "../src/execution/run-manager.js";
import { DeviceTargetRuntime } from "../src/execution/runtime/device-runtime.js";
import { TargetRuntimeRegistry } from "../src/execution/runtime/registry.js";
import { SchedulerDaemon } from "../src/execution/scheduler-daemon.js";

interface Harness {
  runManager: RunManager;
  runRepo: RunRepository;
  eventBus: TypedEventBus;
  events: Array<{ runId: string; status: string }>;
  notifications: Array<{ title: string; body: string; severity: string }>;
  db: SqliteDatabase;
  driverCalls: Array<{ aborted: boolean }>;
}

function buildHarness(
  opts: {
    tryAcquire?: () => { acquired: boolean; currentOwner?: undefined };
    heartbeat?: () => boolean;
    leaseHeartbeatIntervalMs?: number;
    driverDelayMs?: number;
    /** 让驱动直接抛错（模拟安装目录被删导致的 realpathSync ENOENT 等）。 */
    driverThrows?: boolean;
    scriptInstaller?: ScriptInstaller;
    onDriverRun?: (input: {
      scriptDir: string;
      bundlePath: string;
      params?: Record<string, unknown>;
    }) => void;
    maxDeviceQueueSize?: number;
  } = {},
): Harness {
  const db = new SqliteDatabase(":memory:");

  const deviceRepo = new DeviceRepository(db);
  const realLeaseRepo = new LeaseRepository(db);
  const configRepo = new ConfigRepository(db);
  const patrolRepo = new PatrolRepository(db);
  const runRepo = new RunRepository(db);
  const scriptRepo = new ScriptRepository(db);
  const scriptVersionRepo = new ScriptVersionRepository(db);
  const kvRepo = new KvRepository(db);
  const notificationRepo = new NotificationRepository(db);

  deviceRepo.upsert({
    deviceId: "dev-1",
    platform: "android",
    name: "Test Device",
    transportAddr: "127.0.0.1:5555",
    enabled: true,
  });

  const manifest = {
    id: "s1",
    name: "Script One",
    version: "1.0.0",
    entry: "index.ts",
    permissions: ["device.read" as const],
    timeoutMs: 30_000,
    entries: [{ id: "daily", name: "Scheduled Job", exportName: "daily" }],
  };
  scriptRepo.upsert({
    scriptId: "s1",
    name: "Script One",
    version: "1.0.0",
    runtime: "L2-subprocess",
    sourceCode: "export default {run(){}}",
    manifest: { ...manifest, scriptId: "s1" },
    enabled: true,
  });
  scriptVersionRepo.upsertVersion({
    scriptId: "s1",
    version: "1.0.0",
    manifest,
    installDir: "/tmp/pilot-harness/s1/1.0.0",
    bundlePath: "/tmp/pilot-harness/s1/1.0.0/bundle.mjs",
    packageSha256: "a".repeat(64),
    bundleSha256: "b".repeat(64),
    isActive: true,
    installedAt: new Date().toISOString(),
  });

  // 覆盖租约行为以模拟竞态/过期
  const leaseRepo = Object.create(realLeaseRepo) as LeaseRepository;
  if (opts.tryAcquire) {
    Object.defineProperty(leaseRepo, "tryAcquire", { value: opts.tryAcquire });
  }
  if (opts.heartbeat) {
    Object.defineProperty(leaseRepo, "heartbeat", { value: opts.heartbeat });
  }

  const eventBus = new TypedEventBus();
  const events: Array<{ runId: string; status: string }> = [];
  eventBus.on("run:updated", (payload) => {
    events.push({ runId: payload.runId, status: payload.status });
  });
  const notifications: Array<{ title: string; body: string; severity: string }> = [];
  eventBus.on("notification:emit", (payload) => {
    notifications.push({ title: payload.title, body: payload.body, severity: payload.severity });
  });

  const driverCalls: Array<{ aborted: boolean }> = [];
  const driverDelayMs = opts.driverDelayMs ?? 5_000;

  const runManager = new RunManager({
    deviceRepo,
    leaseRepo,
    configRepo,
    patrolRepo,
    runRepo,
    scriptRepo,
    scriptVersionRepo,
    kvRepo,
    scriptInstaller:
      opts.scriptInstaller ??
      ({
        getActiveVersion: async () => null,
        listVersions: async () => [],
      } as never),
    notificationRepo,
    gateway: new DeviceGateway(),
    platformAdapter: new CompositePlatformAdapter(),
    eventBus,
    leaseHeartbeatIntervalMs: opts.leaseHeartbeatIntervalMs,
    maxDeviceQueueSize: opts.maxDeviceQueueSize,
    sessionFactory: () =>
      new AutomationSession({
        deviceId: "dev-1",
        runId: "harness",
        device: {
          deviceId: "dev-1",
          platform: "android",
          transportAddr: "127.0.0.1:5555",
          name: "Test Device",
        } as never,
        screen: {} as never,
        trace: {} as never,
        control: new RunControl(),
        dryRun: true,
      }),
    scriptDriver: {
      kind: "L2-subprocess",
      run: (input: {
        scriptDir: string;
        bundlePath: string;
        params?: Record<string, unknown>;
        signal?: AbortSignal;
      }) => {
        if (opts.driverThrows) {
          return Promise.reject(new Error("ENOENT: no such file or directory, lstat 'bundle.mjs'"));
        }
        return new Promise((resolve) => {
          opts.onDriverRun?.({
            scriptDir: input.scriptDir,
            bundlePath: input.bundlePath,
            params: input.params,
          });
          const call = { aborted: false };
          driverCalls.push(call);
          const abortedResult = {
            ok: false,
            error: "Script execution aborted (SIGKILL)",
            errorCode: "ABORTED",
            durationMs: 0,
            terminatedBy: "abort" as const,
          };
          // 与真实 L2SubprocessDriver 一致：启动前已中止则直接返回
          if (input.signal?.aborted) {
            call.aborted = true;
            resolve(abortedResult);
            return;
          }
          const timer = setTimeout(() => {
            resolve({
              ok: true,
              output: { status: "done" },
              durationMs: driverDelayMs,
              terminatedBy: "completed" as const,
            });
          }, driverDelayMs);
          input.signal?.addEventListener(
            "abort",
            () => {
              call.aborted = true;
              clearTimeout(timer);
              resolve(abortedResult);
            },
            { once: true },
          );
        });
      },
    } as never,
  });

  return { runManager, runRepo, eventBus, events, notifications, db, driverCalls };
}

describe("@pilot/server RunManager lease handling", () => {
  it("emits a terminal run:updated event when the device lease cannot be acquired", async () => {
    const h = buildHarness({ tryAcquire: () => ({ acquired: false }) });

    const summary = await h.runManager.startQueueRun({
      targetKind: "device",
      targetId: "dev-1",
      activityId: "script:s1",
      label: "Probe",
    });
    await h.runManager.waitForRun(summary.runId);
    await new Promise((r) => setTimeout(r, 20));

    // DB 已落终态
    expect(h.runRepo.getRun(summary.runId)?.status).toBe("failed");
    expect(h.runRepo.getRun(summary.runId)?.summary.reason).toBe(
      "Failed to acquire execution lease",
    );

    // 关键：必须收到终态事件，否则前端永久显示「运行中」
    const statuses = h.events.filter((e) => e.runId === summary.runId).map((e) => e.status);
    expect(statuses).toContain("running");
    expect(statuses).toContain("failed");

    expect(h.runManager.listActiveRuns()).toHaveLength(0);
    h.db.close();
  });

  it("emits a terminal event for patrol and script runs too", async () => {
    const h = buildHarness({ tryAcquire: () => ({ acquired: false }) });

    const patrol = await h.runManager.startPatrolRun({
      targetKind: "device",
      targetId: "dev-1",
      activityIds: ["script:s1"],
    });
    await h.runManager.waitForRun(patrol.runId);

    const script = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
    });
    await h.runManager.waitForRun(script.runId);
    await new Promise((r) => setTimeout(r, 20));

    for (const runId of [patrol.runId, script.runId]) {
      const statuses = h.events.filter((e) => e.runId === runId).map((e) => e.status);
      expect(statuses, runId).toContain("failed");
      expect(h.runRepo.getRun(runId)?.status, runId).toBe("failed");
    }

    h.db.close();
  });

  it("aborts the run and marks it failed when the lease heartbeat is lost mid-step", async () => {
    // 续期始终失败，模拟租约在长步骤期间过期
    const h = buildHarness({
      heartbeat: () => false,
      leaseHeartbeatIntervalMs: 20,
      driverDelayMs: 10_000,
    });

    const summary = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
    });
    await h.runManager.waitForRun(summary.runId);
    await new Promise((r) => setTimeout(r, 20));

    const rec = h.runRepo.getRun(summary.runId);
    expect(rec?.status).toBe("failed");
    expect(rec?.summary.reason).toBe("Device lease lost; run aborted");

    // 脚本执行必须被真正中止，而不是继续操作设备
    expect(h.driverCalls.length).toBe(1);
    expect(h.driverCalls[0]?.aborted).toBe(true);

    const statuses = h.events.filter((e) => e.runId === summary.runId).map((e) => e.status);
    expect(statuses).toContain("failed");
    expect(h.runManager.listActiveRuns()).toHaveLength(0);

    h.db.close();
  });

  it("does not emit a failure notification when the user stops a run", async () => {
    const h = buildHarness({ driverDelayMs: 10_000 });

    const summary = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
    });
    // 等驱动真正进入运行后再停止，确保命中 abort → SIGKILL 路径
    await new Promise((r) => setTimeout(r, 20));
    const stopped = h.runManager.stopRun(summary.runId, "User cancelled script run");
    expect(stopped.stopped).toBe(true);
    await h.runManager.waitForRun(summary.runId);
    await new Promise((r) => setTimeout(r, 20));

    const rec = h.runRepo.getRun(summary.runId);
    expect(rec?.status).toBe("stopped");
    expect(rec?.summary.reason).toBe("User cancelled script run");
    expect(rec?.summary.error).toBeUndefined();
    // 用户主动取消是预期行为，不产生错误告警
    expect(h.notifications).toHaveLength(0);
    const statuses = h.events.filter((e) => e.runId === summary.runId).map((e) => e.status);
    expect(statuses).toContain("stopped");
    expect(h.driverCalls[0]?.aborted).toBe(true);

    h.db.close();
  });

  it("still emits a failure notification when the lease is lost", async () => {
    const h = buildHarness({
      heartbeat: () => false,
      leaseHeartbeatIntervalMs: 20,
      driverDelayMs: 10_000,
    });

    const summary = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
    });
    await h.runManager.waitForRun(summary.runId);
    await new Promise((r) => setTimeout(r, 20));

    expect(h.runRepo.getRun(summary.runId)?.status).toBe("failed");
    // 租约丢失不是用户主动停止，必须保留告警
    expect(
      h.notifications.some((n) => n.severity === "error" && n.title.includes("Script failed")),
    ).toBe(true);

    h.db.close();
  });

  it("keeps the lease alive across a long step via the independent heartbeat", async () => {
    let heartbeats = 0;
    const h = buildHarness({
      heartbeat: () => {
        heartbeats += 1;
        return true;
      },
      leaseHeartbeatIntervalMs: 15,
      driverDelayMs: 120,
    });

    const summary = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
    });
    await h.runManager.waitForRun(summary.runId);
    await new Promise((r) => setTimeout(r, 20));

    // 步骤耗时 120ms、续期间隔 15ms，应产生多次续期（与步骤边界无关）
    expect(heartbeats).toBeGreaterThan(2);
    expect(h.runRepo.getRun(summary.runId)?.status).toBe("success");
    expect(h.driverCalls[0]?.aborted).toBe(false);

    h.db.close();
  });

  it("attributes runs to their script so per-script history can be queried", async () => {
    const h = buildHarness({ driverDelayMs: 10 });

    const scriptRun = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
      entryId: "daily",
    });
    await h.runManager.waitForRun(scriptRun.runId);

    const rec = h.runRepo.getRun(scriptRun.runId);
    expect(rec?.scriptId).toBe("s1");
    expect(rec?.entryId).toBe("daily");
    expect(h.runRepo.listRuns({ scriptId: "s1" }).map((r) => r.runId)).toContain(scriptRun.runId);
    expect(h.runRepo.listRuns({ scriptId: "other" })).toHaveLength(0);

    h.db.close();
  });

  it("prefers on-disk derived paths when the DB version row holds stale paths", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-stale-paths-"));
    const installer = new ScriptInstaller({ runtimeDir });
    const installed = await installer.installZip(
      createZipBuffer([
        {
          name: "manifest.json",
          content: JSON.stringify({
            id: "s1",
            name: "Script One",
            version: "1.0.0",
            entry: "index.ts",
            permissions: ["device.read"],
            entries: [{ id: "daily", name: "Scheduled Job", exportName: "daily" }],
          }),
        },
        { name: "index.ts", content: "export function daily() { return 1; }" },
      ]),
    );

    // harness 写入的 DB 版本行指向 /tmp/pilot-harness/...（模拟布局迁移前的旧路径）
    const seen: Array<{ scriptDir: string; bundlePath: string }> = [];
    const h = buildHarness({
      driverDelayMs: 5,
      scriptInstaller: installer,
      onDriverRun: (input) => seen.push(input),
    });

    const summary = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
      entryId: "daily",
    });
    await h.runManager.waitForRun(summary.runId);

    expect(seen).toHaveLength(1);
    expect(seen[0]?.scriptDir).toBe(installed.installDir);
    expect(seen[0]?.bundlePath).toBe(installed.bundlePath);
    expect(fs.existsSync(seen[0]?.bundlePath ?? "")).toBe(true);
    expect(seen[0]?.bundlePath).not.toContain("/tmp/pilot-harness/");

    h.db.close();
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });
});

describe("@pilot/server RunManager device session cache", () => {
  function buildCacheHarness() {
    const db = new SqliteDatabase(":memory:");
    const deviceRepo = new DeviceRepository(db);
    deviceRepo.upsert({
      deviceId: "dev-1",
      platform: "android",
      name: "Test Device",
      transportAddr: "127.0.0.1:5555",
      enabled: true,
    });

    const gateway = new DeviceGateway();
    const connectTags: string[] = [];
    let seq = 0;
    const makeAdapter = (tag: string) =>
      ({
        deviceId: "dev-1",
        platform: "android",
        transportAddr: "127.0.0.1:5555",
        name: tag,
        close: async () => {},
      }) as never;

    const platformAdapter = {
      connect: async () => {
        const tag = `adapter-${++seq}`;
        connectTags.push(tag);
        return makeAdapter(tag);
      },
    };

    const runManager = new RunManager({
      deviceRepo,
      leaseRepo: new LeaseRepository(db),
      configRepo: new ConfigRepository(db),
      patrolRepo: new PatrolRepository(db),
      runRepo: new RunRepository(db),
      scriptRepo: new ScriptRepository(db),
      notificationRepo: new NotificationRepository(db),
      gateway,
      platformAdapter: platformAdapter as never,
      eventBus: new TypedEventBus(),
    });

    const deviceSessions = (
      runManager as unknown as {
        deviceSessions: {
          resolveDeviceSession: (input: unknown) => Promise<AutomationSession>;
        };
      }
    ).deviceSessions;
    const resolve = deviceSessions.resolveDeviceSession.bind(deviceSessions);

    const sessionInput = (runId: string) => ({
      deviceId: "dev-1",
      runId,
      activityId: "cache-check",
      dryRun: true,
      control: new RunControl(),
      trace: {
        act: () => {},
        note: () => {},
        warn: () => {},
        error: () => {},
      } as never,
    });

    return { db, gateway, runManager, resolve, sessionInput, connectTags, makeAdapter };
  }

  it("rebuilds the session when a forced reconnect replaces the gateway adapter", async () => {
    const h = buildCacheHarness();

    const first = await h.resolve(h.sessionInput("run-1"));
    expect(h.connectTags).toEqual(["adapter-1"]);
    expect(first.device).toBe(h.gateway.getSlot("dev-1")?.adapter);

    // 模拟 POST /devices/:id/connect(forceReconnect)：地址不变，但 slot.adapter 被替换
    const reconnected = h.makeAdapter("adapter-reconnected");
    h.gateway.registerAdapter(reconnected);

    const second = await h.resolve(h.sessionInput("run-2"));
    expect(second.device).toBe(reconnected);
    expect(second.device).not.toBe(first.device);
    expect(second.screen).not.toBe(first.screen);
    // 地址未变，无需重新建连
    expect(h.connectTags).toEqual(["adapter-1"]);

    h.db.close();
  });

  it("reconnects after the device is unregistered and honors explicit invalidation", async () => {
    const h = buildCacheHarness();

    const first = await h.resolve(h.sessionInput("run-1"));
    expect(h.connectTags).toHaveLength(1);

    // 模拟 DELETE /api/devices/:id：slot 被注销，缓存必须作废并重新建连
    await h.gateway.unregister("dev-1");
    const second = await h.resolve(h.sessionInput("run-2"));
    expect(h.connectTags).toHaveLength(2);
    expect(second.device).not.toBe(first.device);

    // 显式失效：slot 仍在，但缓存的 ScreenReader 必须重建
    h.runManager.invalidateDeviceCache("dev-1");
    const third = await h.resolve(h.sessionInput("run-3"));
    expect(third.screen).not.toBe(second.screen);
    expect(h.connectTags).toHaveLength(2);

    h.db.close();
  });
});

describe("@pilot/server RunManager crash containment", () => {
  it("marks the run failed and releases the lease when the driver throws instead of returning", async () => {
    // 真实触发路径：DB 里还有版本记录，但安装目录已被清理（手工清 .runtime / 回滚竞态），
    // L2SubprocessDriver 在 fs.realpathSync 处抛 ENOENT。
    const h = buildHarness({ driverThrows: true });

    const summary = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
    });
    // 修复前这里会抛未处理拒绝并终止整个进程；现在必须正常收束
    await h.runManager.waitForRun(summary.runId);
    await new Promise((r) => setTimeout(r, 30));

    const rec = h.runRepo.getRun(summary.runId);
    expect(rec?.status).toBe("failed");
    expect(String(rec?.summary.reason)).toMatch(/Uncaught runtime error/);
    expect(String(rec?.summary.reason)).toMatch(/ENOENT/);

    // 必须补发终态事件，否则前端永久显示「运行中」
    const statuses = h.events.filter((e) => e.runId === summary.runId).map((e) => e.status);
    expect(statuses).toContain("running");
    expect(statuses).toContain("failed");

    // 运行句柄与设备租约都必须释放，否则设备被永久占用
    expect(h.runManager.listActiveRuns()).toHaveLength(0);
    const leaseCount = h.db.raw
      .prepare("SELECT COUNT(*) AS c FROM device_leases WHERE device_id = ?")
      .get("dev-1") as unknown as { c: number };
    expect(Number(leaseCount.c)).toBe(0);

    h.db.close();
  });
});

describe("@pilot/server RunManager device task queue", () => {
  it("enqueues tasks when the device is busy and drains them in FIFO order", async () => {
    const order: string[] = [];
    const h = buildHarness({
      driverDelayMs: 30,
      onDriverRun: (input) => {
        order.push(String(input.params?.tag ?? ""));
      },
    });

    const r1 = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
      params: { tag: "first" },
    });
    const r2 = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
      params: { tag: "second" },
    });
    const r3 = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
      params: { tag: "third" },
    });

    expect(r1.status).toBe("running");
    expect(r2.status).toBe("queued");
    expect(r2.queuePosition).toBe(1);
    expect(r3.status).toBe("queued");
    expect(r3.queuePosition).toBe(2);
    expect(
      h.runManager.listQueuedRuns({ targetKind: "device", targetId: "dev-1" }).map((q) => q.runId),
    ).toEqual([r2.runId, r3.runId]);

    await Promise.all([
      h.runManager.waitForRun(r1.runId),
      h.runManager.waitForRun(r2.runId),
      h.runManager.waitForRun(r3.runId),
    ]);

    expect(order).toEqual(["first", "second", "third"]);
    expect(h.runRepo.getRun(r1.runId)?.status).toBe("success");
    expect(h.runRepo.getRun(r2.runId)?.status).toBe("success");
    expect(h.runRepo.getRun(r3.runId)?.status).toBe("success");
    expect(h.runManager.listQueuedRuns({ targetKind: "device", targetId: "dev-1" })).toHaveLength(
      0,
    );
    h.db.close();
  });

  it("stops only the active run and automatically starts the next queued task", async () => {
    const order: string[] = [];
    const h = buildHarness({
      driverDelayMs: 40,
      onDriverRun: (input) => {
        order.push(String(input.params?.tag ?? ""));
      },
    });

    const r1 = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
      params: { tag: "first" },
    });
    const r2 = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
      params: { tag: "second" },
    });

    await new Promise((r) => setTimeout(r, 10));
    const stopRes = h.runManager.stopRun(r1.runId, "stop current only");
    expect(stopRes.stopped).toBe(true);

    await Promise.all([h.runManager.waitForRun(r1.runId), h.runManager.waitForRun(r2.runId)]);

    expect(order).toEqual(["first", "second"]);
    expect(h.runRepo.getRun(r1.runId)?.status).toBe("stopped");
    expect(h.runRepo.getRun(r2.runId)?.status).toBe("success");
    h.db.close();
  });

  it("supports reordering queued runs, removing a single item, and clearing the queue", async () => {
    const order: string[] = [];
    const h = buildHarness({
      driverDelayMs: 50,
      onDriverRun: (input) => {
        order.push(String(input.params?.tag ?? ""));
      },
    });

    const r1 = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
      params: { tag: "r1" },
    });
    const r2 = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
      params: { tag: "r2" },
    });
    const r3 = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
      params: { tag: "r3" },
    });
    const r4 = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
      params: { tag: "r4" },
    });

    // 置顶 r4 -> 队列变为 [r4, r2, r3]
    const reordered = h.runManager.reorderQueuedRun(r4.runId, 0);
    expect(reordered.ok).toBe(true);
    expect(reordered.items.map((q) => q.runId)).toEqual([r4.runId, r2.runId, r3.runId]);

    // 单独移出 r2 -> 队列变为 [r4, r3]
    const removed = h.runManager.stopRun(r2.runId, "removed from queue");
    expect(removed.stopped).toBe(true);
    expect(h.runRepo.getRun(r2.runId)?.status).toBe("stopped");
    expect(
      h.runManager.listQueuedRuns({ targetKind: "device", targetId: "dev-1" }).map((q) => q.runId),
    ).toEqual([r4.runId, r3.runId]);

    await Promise.all([
      h.runManager.waitForRun(r1.runId),
      h.runManager.waitForRun(r3.runId),
      h.runManager.waitForRun(r4.runId),
    ]);

    expect(order).toEqual(["r1", "r4", "r3"]);
    h.db.close();
  });

  it("clears queued runs without stopping the active run, honors busyPolicy=reject and queue cap", async () => {
    const h = buildHarness({ driverDelayMs: 60, maxDeviceQueueSize: 1 });

    const r1 = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
    });
    // busyPolicy=reject 直接报错
    await expect(
      h.runManager.startScriptRun({
        targetKind: "device",
        targetId: "dev-1",
        scriptId: "s1",
        busyPolicy: "reject",
      }),
    ).rejects.toThrow(/is busy/);

    const r2 = await h.runManager.startScriptRun({
      targetKind: "device",
      targetId: "dev-1",
      scriptId: "s1",
    });
    expect(r2.status).toBe("queued");

    // 超过上限报错
    await expect(
      h.runManager.startScriptRun({
        targetKind: "device",
        targetId: "dev-1",
        scriptId: "s1",
      }),
    ).rejects.toThrow(/queue is full/);

    // 清空队列只停排队项，不停运行中任务
    const cleared = h.runManager.clearQueue("device", "dev-1");
    expect(cleared.cleared).toBe(1);
    expect(h.runRepo.getRun(r2.runId)?.status).toBe("stopped");

    await h.runManager.waitForRun(r1.runId);
    expect(h.runRepo.getRun(r1.runId)?.status).toBe("success");
    h.db.close();
  });

  it("reports device connection errors on unreachable Swipt/ADB crashes", async () => {
    const connErrors: Array<{ deviceId: string; error: string }> = [];
    const db = new SqliteDatabase(":memory:");
    const deviceRepo = new DeviceRepository(db);
    deviceRepo.upsert({
      deviceId: "ios:iphone",
      platform: "ios",
      name: "iPhone",
      transportAddr: "test-iphone.local:45605",
      enabled: true,
    });
    const scriptRepo = new ScriptRepository(db);
    scriptRepo.upsert({
      scriptId: "s1",
      name: "Script One",
      version: "1.0.0",
      runtime: "L2-subprocess",
      sourceCode: "export default {run(){}}",
      manifest: {
        scriptId: "s1",
        name: "Script One",
        version: "1.0.0",
        entry: "index.ts",
        permissions: ["device.read"],
        timeoutMs: 30_000,
      },
      enabled: true,
    });

    const runManager = new RunManager({
      deviceRepo,
      leaseRepo: new LeaseRepository(db),
      configRepo: new ConfigRepository(db),
      patrolRepo: new PatrolRepository(db),
      runRepo: new RunRepository(db),
      scriptRepo,
      notificationRepo: new NotificationRepository(db),
      gateway: new DeviceGateway(),
      platformAdapter: {
        connect: async () => {
          throw new Error("Swipt API unreachable: http://test-iphone.local:45605 (fetch failed)");
        },
      } as never,
      eventBus: new TypedEventBus(),
      onDeviceConnectionError: (deviceId, error) => {
        connErrors.push({ deviceId, error });
      },
    });

    const summary = await runManager.startScriptRun({
      targetKind: "device",
      targetId: "ios:iphone",
      scriptId: "s1",
    });
    await runManager.waitForRun(summary.runId);
    await new Promise((r) => setTimeout(r, 20));

    expect(connErrors.length).toBeGreaterThanOrEqual(1);
    expect(connErrors[0]?.deviceId).toBe("ios:iphone");
    expect(connErrors[0]?.error).toContain("Swipt API unreachable");
    db.close();
  });
});

describe("@pilot/server SchedulerDaemon offline backoff & pre-flight probe", () => {
  it("skips patrol runs during backoff, probes silently on retry, and only starts patrol when online", async () => {
    const db = new SqliteDatabase(":memory:");
    const deviceRepo = new DeviceRepository(db);
    const leaseRepo = new LeaseRepository(db);
    const scheduleRepo = new ScheduleRepository(db);
    const runRepo = new RunRepository(db);
    const configRepo = new ConfigRepository(db);
    const eventBus = new TypedEventBus();

    deviceRepo.upsert({
      deviceId: "ios:iphone",
      platform: "ios",
      name: "iPhone",
      transportAddr: "test-iphone.local:45605",
      enabled: true,
    });
    const cfg = configRepo.getConfig();
    configRepo.saveConfig({ ...cfg, patrol: { ...cfg.patrol, enabled: true } });

    let probeCalls = 0;
    let probeResult = false;
    let patrolStartCalls = 0;
    let connState: {
      status: "unknown" | "online" | "error";
      lastError?: string;
      updatedAt: number;
      nextRetryAt?: number;
    } = {
      status: "error",
      lastError: "Swipt API unreachable",
      updatedAt: 1_000,
      nextRetryAt: 61_000,
    };

    const registry = new TargetRuntimeRegistry();
    registry.register(
      new DeviceTargetRuntime({
        deviceRepo,
        leaseRepo,
        configRepo,
        eventBus,
        deviceSessions: new DeviceSessionManager({
          deviceRepo,
          leaseRepo,
          configRepo,
          runRepo,
          gateway: new DeviceGateway(),
          platformAdapter: new CompositePlatformAdapter(),
          eventBus,
        }),
        interventions: new HumanInterventionManager(deviceRepo, eventBus),
        getDeviceConnectionState: () => connState,
        probeDeviceReachable: async () => {
          probeCalls += 1;
          if (probeResult) {
            connState = { status: "online", updatedAt: 120_000 };
            return { ok: true };
          }
          connState = {
            status: "error",
            lastError: "Swipt API unreachable",
            updatedAt: 61_000,
            nextRetryAt: 181_000,
          };
          return { ok: false, error: "Swipt API unreachable" };
        },
      }),
    );

    const daemon = new SchedulerDaemon({
      scheduleRepo,
      runRepo,
      configRepo,
      runtimeRegistry: registry,
      runManager: {
        runtimeRegistry: registry,
        listDuePatrolTargets: () => ["script:s1"],
        startPatrolRun: async () => {
          patrolStartCalls += 1;
          return { runId: "patrol-1" } as never;
        },
      } as never,
    });

    // 1. 退避窗口内：既不探活，也不启动巡检（卡片稳定保持连接异常）
    expect(await daemon.tickPatrols(30_000)).toBe(0);
    expect(probeCalls).toBe(0);
    expect(patrolStartCalls).toBe(0);

    // 2. 退避到期但设备仍离线：只做静默探活，不创建巡检任务
    expect(await daemon.tickPatrols(61_000)).toBe(0);
    expect(probeCalls).toBe(1);
    expect(patrolStartCalls).toBe(0);

    // 3. 新退避窗口内继续静默跳过
    expect(await daemon.tickPatrols(120_000)).toBe(0);
    expect(probeCalls).toBe(1);
    expect(patrolStartCalls).toBe(0);

    // 4. 设备恢复在线且到达重试时间：探活通过后立即启动巡检
    probeResult = true;
    expect(await daemon.tickPatrols(181_000)).toBe(1);
    expect(probeCalls).toBe(2);
    expect(patrolStartCalls).toBe(1);

    db.close();
  });
});
