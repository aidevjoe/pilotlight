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
  buildRecoverySkippedNotification,
  buildScriptFailedNotification,
  formatDefaultQueueLabel,
  formatInterventionNotification,
  formatPatrolRunLabel,
  formatRunNotificationOutcomeLog,
  formatWatchdogAlertNotification,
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
  decide: () => {},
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
      interventions: new HumanInterventionManager(deviceRepo, eventBus),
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
      interventions: new HumanInterventionManager(deviceRepo, eventBus),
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

    expect(evt.title).toBe("[Test-Tablet] 任务失败：Sync Step");
    expect(evt.body.split("\n")[0]).toBe(
      "错误：adb push failed: device '192.168.1.100:41495' not found",
    );
    expect(evt.body).not.toContain("设备：");
    expect(evt.body).toContain("任务：Daily Queue · 步骤 4/7（成功 1 / 失败 3）");
    expect(evt.body).toContain("耗时：39.8s · 重试：1/1");
    expect(evt.body).toContain("提示：设备连接异常（当前登记地址 192.168.1.100:38491）");
    expect(evt.body).toContain("现场快照：已自动保存");
    expect(evt.body).not.toContain("运行 ID：");
    expect(evt.metadata?.error).toContain("adb push failed");
    expect((evt.metadata?.run as { duration?: string } | undefined)?.duration).toBe("39.8s");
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
    expect(failed.body).not.toContain("Device:");
    expect(failed.body).toContain("Duration: 2m 5s");
    expect(failed.body).toContain(
      "Hint: Device connection error (current address 192.168.1.100:38491)",
    );
    expect(failed.body).not.toContain("Run ID:");

    const finished = buildQueueFinishedNotification({
      locale: "en-US",
      target: { kind: "headless", id: "headless:default", name: "Headless" },
      runId: "run-789",
      runLabel: "API Batch",
      completedCount: 3,
      totalSteps: 3,
      durationMs: 4_500,
      summaryText: "3/3 synced",
      output: { items: 100 },
    });

    expect(finished.title).toBe("Run finished: API Batch");
    expect(finished.body).not.toContain("Target:");
    expect(finished.body).toBe(
      "Result: 3/3 synced\nProgress: 3/3 steps completed · Duration: 4.5s",
    );
    expect(finished.body).not.toContain("Run ID:");
  });

  it("formats patrol and queue labels according to console locale", () => {
    expect(formatPatrolRunLabel(["Task A"], "zh-CN")).toBe("Task A");
    expect(formatPatrolRunLabel(["Task A", "Task B"], "zh-CN")).toBe("Task A、Task B");
    expect(formatPatrolRunLabel(["Task A", "Task B", "Task C"], "zh-CN")).toBe(
      "Task A 及另外 2 项",
    );
    expect(formatPatrolRunLabel(["Task A", "Task B"], "en-US")).toBe("Task A, Task B");
    expect(formatPatrolRunLabel(["Task A", "Task B", "Task C"], "en-US")).toBe("Task A +2 more");

    expect(formatDefaultQueueLabel("headless", 2, "zh-CN")).toBe("无设备队列（2 项）");
    expect(formatDefaultQueueLabel("device", 3, "zh-CN")).toBe("任务队列（3 项）");
    expect(formatDefaultQueueLabel("headless", 2, "en-US")).toBe("Headless queue (2 item(s))");
    expect(formatDefaultQueueLabel("device", 3, "en-US")).toBe("Task queue (3 item(s))");
  });

  it("formats recovery-skipped, intervention, and watchdog notifications in zh-CN and en-US", () => {
    const recZh = buildRecoverySkippedNotification({
      locale: "zh-CN",
      targetId: "headless:default",
      runId: "run-r1",
      scriptId: "demo.script",
      recoveryTarget: "script:demo.recovery",
      reason: "captcha",
    });
    expect(recZh.title).toBe("恢复脚本已跳过：script:demo.recovery");
    expect(recZh.body).toContain("captcha");
    expect(recZh.metadata?.target).toEqual({
      id: "headless:default",
      kind: "headless",
      name: "无设备池",
    });

    const recEn = buildRecoverySkippedNotification({
      locale: "en-US",
      targetId: "headless:default",
      runId: "run-r2",
      scriptId: "demo.script",
      recoveryTarget: "script:demo.recovery",
    });
    expect(recEn.title).toBe("Recovery skipped: script:demo.recovery");
    expect(recEn.body).toContain("blocked");
    expect(recEn.metadata?.target).toEqual({
      id: "headless:default",
      kind: "headless",
      name: "Headless Pool",
    });

    const intZh = formatInterventionNotification({
      locale: "zh-CN",
      deviceName: "Test-Tablet",
      message: "Verify slider",
      deepLink: "#/devices/dev-1",
    });
    expect(intZh.eventTitle).toBe("需要人工介入");
    expect(intZh.title).toBe("[Test-Tablet] 需要人工介入");
    expect(intZh.body).toBe("Verify slider\n打开实时投屏：#/devices/dev-1");

    const intEn = formatInterventionNotification({
      locale: "en-US",
      customTitle: "2FA Code",
      deviceName: "Test-Tablet",
      message: "Enter code",
      deepLink: "#/devices/dev-1",
    });
    expect(intEn.eventTitle).toBe("2FA Code");
    expect(intEn.title).toBe("[Test-Tablet] 2FA Code");
    expect(intEn.body).toBe("Enter code\nOpen live cast: #/devices/dev-1");

    const wdZh = formatWatchdogAlertNotification({
      locale: "zh-CN",
      deviceName: "Test-Tablet",
      elapsedSec: 90,
      aborted: true,
    });
    expect(wdZh.title).toBe("[Test-Tablet] 画面停滞告警");
    expect(wdZh.body).toBe("设备 Test-Tablet 画面已连续 90 秒无变化，已自动中止当前任务");

    const wdEn = formatWatchdogAlertNotification({
      locale: "en-US",
      deviceName: "Test-Tablet",
      elapsedSec: 45,
      aborted: false,
    });
    expect(wdEn.title).toBe("[Test-Tablet] Stagnant Screen Watchdog Alert");
    expect(wdEn.body).toBe("Device Test-Tablet screen unchanged for 45s");
  });

  it("formats notification outcome trace logs for dry-run, double alerts, failures, finished, and silent blocked", () => {
    const doubleAlert = formatRunNotificationOutcomeLog({
      dryRun: false,
      status: "failed",
      scriptNotifyCount: 1,
      hasSummary: false,
      hasOutput: false,
    });
    expect(doubleAlert.level).toBe("warn");
    expect(doubleAlert.meta.doubleAlert).toBe(true);
    expect(doubleAlert.message).toContain("script.notify (1)");
    expect(doubleAlert.message).toContain("run.failed");

    const dryRunDouble = formatRunNotificationOutcomeLog({
      dryRun: true,
      status: "failed",
      scriptNotifyCount: 2,
      hasSummary: false,
      hasOutput: false,
    });
    expect(dryRunDouble.level).toBe("warn");
    expect(dryRunDouble.message).toContain("[dry-run]");

    const silentBlocked = formatRunNotificationOutcomeLog({
      dryRun: false,
      status: "success",
      scriptNotifyCount: 0,
      hasSummary: true,
      hasOutput: false,
      scriptStatus: "blocked",
      hasRecovery: false,
    });
    expect(silentBlocked.level).toBe("warn");
    expect(silentBlocked.message).toContain('status "blocked"');

    const normalFinished = formatRunNotificationOutcomeLog({
      dryRun: false,
      status: "success",
      scriptNotifyCount: 0,
      hasSummary: true,
      hasOutput: false,
    });
    expect(normalFinished.level).toBe("info");
    expect(normalFinished.message).toContain("run.finished");
    expect(normalFinished.message).toContain("summary provided");

    const normalFailed = formatRunNotificationOutcomeLog({
      dryRun: false,
      status: "failed",
      scriptNotifyCount: 0,
      hasSummary: false,
      hasOutput: false,
    });
    expect(normalFailed.level).toBe("info");
    expect(normalFailed.message).toContain("10m dedup");
  });
});
