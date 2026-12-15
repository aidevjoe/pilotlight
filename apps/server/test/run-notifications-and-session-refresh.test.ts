import { type DeviceAdapter, RunControl, type TraceLoggerContract } from "@pilot/contracts";
import { TypedEventBus } from "@pilot/core";
import { AutomationSession, CompositePlatformAdapter, DeviceGateway } from "@pilot/device-gateway";
import {
  ConfigRepository,
  DeviceRepository,
  LeaseRepository,
  RunRepository,
  SqliteDatabase,
} from "@pilot/storage";
import { describe, expect, it, vi } from "vitest";
import { DeviceSessionManager } from "../src/execution/device-session.js";
import { HumanInterventionManager } from "../src/execution/intervention-manager.js";
import {
  buildQueueFinishedNotification,
  buildQueueStepFailedNotification,
  buildScriptFailedNotification,
  formatPatrolRunLabel,
  isConnectionErrorMessage,
} from "../src/execution/run-notifications.js";
import { DeviceTargetRuntime } from "../src/execution/runtime/device-runtime.js";

function createFakeAdapter(deviceId: string, transportAddr: string): DeviceAdapter {
  return {
    deviceId,
    platform: "android",
    transportAddr,
    isConnected: () => true,
    getDisplaySize: async () => ({ width: 1080, height: 2400 }),
    screenshot: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    click: async () => {},
    swipe: async () => {},
    keyevent: async () => {},
    inputText: async () => {},
    startApp: async () => {},
    stopApp: async () => {},
    getForegroundApp: async () => "com.example.app",
    disconnect: async () => {},
  } as unknown as DeviceAdapter;
}

const noopTrace: TraceLoggerContract = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  act: () => {},
  lifecycle: () => {},
};

describe("DeviceTargetRuntime step session refresh", () => {
  it("refreshes stale session when device transportAddr changes mid-queue (wireless ADB port change)", async () => {
    const db = new SqliteDatabase(":memory:");
    const deviceRepo = new DeviceRepository(db);
    const leaseRepo = new LeaseRepository(db);
    const configRepo = new ConfigRepository(db);
    const runRepo = new RunRepository(db);
    const eventBus = new TypedEventBus();
    const gateway = new DeviceGateway();

    deviceRepo.upsert({
      deviceId: "android:test-tablet",
      platform: "android",
      name: "Test-Tablet",
      transportAddr: "192.168.1.100:41495",
      enabled: true,
    });

    const resolvedAddrs: string[] = [];
    const deviceSessions = new DeviceSessionManager({
      deviceRepo,
      leaseRepo,
      configRepo,
      runRepo,
      gateway,
      platformAdapter: new CompositePlatformAdapter(),
      eventBus,
      sessionFactory: async (input) => {
        const rec = deviceRepo.getById(input.deviceId);
        if (!rec) throw new Error("missing device");
        resolvedAddrs.push(rec.transportAddr);
        const adapter = createFakeAdapter(rec.deviceId, rec.transportAddr);
        gateway.registerAdapter(adapter);
        return new AutomationSession({
          deviceId: rec.deviceId,
          runId: input.runId,
          device: adapter,
          screen: {} as never,
          trace: input.trace,
          control: input.control,
          dryRun: input.dryRun,
        });
      },
    });

    const runtime = new DeviceTargetRuntime({
      deviceRepo,
      leaseRepo,
      configRepo,
      eventBus,
      deviceSessions,
      interventions: new HumanInterventionManager(eventBus),
    });

    const control = new RunControl();
    const target = runtime.resolveTarget("android:test-tablet");
    const lease = runtime.acquireRunLease({
      runId: "run-1",
      target,
      label: "Daily Suite",
      control,
    });
    expect(lease).not.toBeNull();
    if (!lease) throw new Error("lease not acquired");

    const baseSession = await lease.prepareSession({
      runId: "run-1",
      activityId: "script:demo:step1",
      dryRun: false,
      trace: noopTrace,
      control,
    });
    expect(baseSession?.device.transportAddr).toBe("192.168.1.100:41495");

    // Simulate device rebooting and reconnecting on a new wireless ADB port
    deviceRepo.upsert({
      deviceId: "android:test-tablet",
      platform: "android",
      name: "Test-Tablet",
      transportAddr: "192.168.1.100:38491",
      enabled: true,
    });

    const nextSession = await lease.createStepSession(baseSession, {
      runId: "run-1",
      activityId: "script:demo:step2",
      dryRun: false,
      trace: noopTrace,
      control,
    });

    expect(nextSession?.device.transportAddr).toBe("192.168.1.100:38491");
    expect(resolvedAddrs).toEqual(["192.168.1.100:41495", "192.168.1.100:38491"]);

    lease.release("run-1");
    db.close();
  });

  it("forces reconnect when forceReconnect is passed after a connection error", async () => {
    const db = new SqliteDatabase(":memory:");
    const deviceRepo = new DeviceRepository(db);
    const leaseRepo = new LeaseRepository(db);
    const configRepo = new ConfigRepository(db);
    const runRepo = new RunRepository(db);
    const eventBus = new TypedEventBus();
    const gateway = new DeviceGateway();

    deviceRepo.upsert({
      deviceId: "android:test-tablet",
      platform: "android",
      name: "Test-Tablet",
      transportAddr: "192.168.1.100:41495",
      enabled: true,
    });

    const sessionFactory = vi.fn(async (input) => {
      const rec = deviceRepo.getById(input.deviceId);
      if (!rec) throw new Error("missing device");
      const adapter = createFakeAdapter(rec.deviceId, rec.transportAddr);
      gateway.registerAdapter(adapter);
      return new AutomationSession({
        deviceId: rec.deviceId,
        runId: input.runId,
        device: adapter,
        screen: {} as never,
        trace: input.trace,
        control: input.control,
        dryRun: input.dryRun,
      });
    });

    const deviceSessions = new DeviceSessionManager({
      deviceRepo,
      leaseRepo,
      configRepo,
      runRepo,
      gateway,
      platformAdapter: new CompositePlatformAdapter(),
      eventBus,
      sessionFactory,
    });

    const runtime = new DeviceTargetRuntime({
      deviceRepo,
      leaseRepo,
      configRepo,
      eventBus,
      deviceSessions,
      interventions: new HumanInterventionManager(eventBus),
    });

    const control = new RunControl();
    const target = runtime.resolveTarget("android:test-tablet");
    const lease = runtime.acquireRunLease({
      runId: "run-2",
      target,
      label: "Daily Suite",
      control,
    });
    expect(lease).not.toBeNull();
    if (!lease) throw new Error("lease not acquired");

    const baseSession = await lease.prepareSession({
      runId: "run-2",
      activityId: "script:demo:step1",
      dryRun: false,
      trace: noopTrace,
      control,
    });
    expect(sessionFactory).toHaveBeenCalledTimes(1);

    await lease.createStepSession(baseSession, {
      runId: "run-2",
      activityId: "script:demo:step1",
      dryRun: false,
      forceReconnect: true,
      trace: noopTrace,
      control,
    });
    expect(sessionFactory).toHaveBeenCalledTimes(2);
    expect(sessionFactory.mock.calls[1]?.[0]?.forceReconnect).toBe(true);

    lease.release("run-2");
    db.close();
  });
});

describe("Localized detailed run notifications", () => {
  it("detects ADB/u2 connection error messages", () => {
    expect(
      isConnectionErrorMessage(
        "adb push failed: adb: error: failed to get feature set: device '192.168.1.100:41495' not found",
      ),
    ).toBe(true);
    expect(isConnectionErrorMessage("u2 JSON-RPC takeScreenshot timed out (>10000ms)")).toBe(true);
    expect(isConnectionErrorMessage("Button not found on screen")).toBe(false);
  });

  it("formats detailed zh-CN queue step failure notifications with device, progress, retries, and connection hint", () => {
    const evt = buildQueueStepFailedNotification({
      locale: "zh-CN",
      target: {
        kind: "device",
        id: "android:test-tablet",
        name: "Test-Tablet",
        transportAddr: "192.168.1.100:38491",
      },
      runId: "run-123",
      runLabel: "Daily Queue",
      stepIndex: 4,
      totalSteps: 7,
      stepLabel: "Sync Step",
      activityId: "script:demo:sync",
      scriptId: "demo",
      entryId: "sync",
      durationMs: 39_800,
      attempts: 2,
      maxRetries: 1,
      completedCount: 1,
      failedCount: 3,
      errorText: "adb push failed: device '192.168.1.100:41495' not found",
      hasFailureSnapshot: true,
    });

    expect(evt.title).toBe("[Test-Tablet] 步骤失败：Sync Step");
    expect(evt.body).toContain("设备：Test-Tablet (192.168.1.100:38491)");
    expect(evt.body).toContain("任务：Daily Queue · 步骤 4/7（成功 1 / 失败 3）");
    expect(evt.body).toContain("耗时：39.8s · 重试：1/1");
    expect(evt.body).toContain("提示：设备连接异常（当前登记地址 192.168.1.100:38491）");
    expect(evt.body).toContain("现场快照：已自动保存");
    expect(evt.body).toContain("运行 ID：run-123");
    expect(evt.metadata?.target).toEqual({
      id: "android:test-tablet",
      kind: "device",
      name: "Test-Tablet",
      transportAddr: "192.168.1.100:38491",
    });
  });

  it("formats detailed en-US notifications when console locale is en-US", () => {
    const failed = buildScriptFailedNotification({
      locale: "en-US",
      target: {
        kind: "device",
        id: "android:test-tablet",
        name: "Test-Tablet",
        transportAddr: "192.168.1.100:38491",
      },
      runId: "run-456",
      runLabel: "Sync",
      displayName: "Daily Sync",
      activityId: "script:demo:sync",
      scriptId: "demo",
      durationMs: 125_000,
      errorText: "adb push failed: device offline",
    });

    expect(failed.title).toBe("[Test-Tablet] Script failed: Daily Sync");
    expect(failed.body).toContain("Device: Test-Tablet (192.168.1.100:38491)");
    expect(failed.body).toContain("Duration: 2m 5s");
    expect(failed.body).toContain(
      "Hint: Device connection error (current address 192.168.1.100:38491)",
    );
    expect(failed.body).toContain("Run ID: run-456");

    const finished = buildQueueFinishedNotification({
      locale: "en-US",
      target: { kind: "headless", id: "headless:default", name: "Headless" },
      runId: "run-789",
      runLabel: "API Batch",
      completedCount: 3,
      totalSteps: 3,
      durationMs: 4_500,
      output: { items: 100 },
    });

    expect(finished.title).toBe("[Headless Pool] Run finished: API Batch");
    expect(finished.body).toContain("Target: Headless Pool");
    expect(finished.body).toContain("Progress: 3/3 steps completed · Duration: 4.5s");
    expect(finished.body).toContain("Output: items: 100");
  });

  it("formats patrol run labels from resolved script names according to console locale", () => {
    expect(formatPatrolRunLabel(["Task A"], "zh-CN")).toBe("Task A");
    expect(formatPatrolRunLabel(["Task A", "Task B"], "zh-CN")).toBe("Task A、Task B");
    expect(formatPatrolRunLabel(["Task A", "Task B", "Task C"], "zh-CN")).toBe("Task A 等 3 项");
    expect(formatPatrolRunLabel(["Task A", "Task B"], "en-US")).toBe("Task A, Task B");
    expect(formatPatrolRunLabel(["Task A", "Task B", "Task C"], "en-US")).toBe("Task A +2 more");
  });
});
