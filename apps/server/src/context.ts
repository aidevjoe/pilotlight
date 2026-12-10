import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { AppConfig, PlatformAdapter } from "@pilot/contracts";
import { NotificationService, TypedEventBus } from "@pilot/core";
import {
  AndroidPlatformAdapter,
  CompositePlatformAdapter,
  DeviceGateway,
  OcrServiceManager,
  SwiptClient,
} from "@pilot/device-gateway";
import { MarketClient } from "@pilot/script-market";
import {
  L2SubprocessDriver,
  OnnxIconDetector,
  ScriptInstaller,
  VisionModelManager,
} from "@pilot/script-runner";
import {
  AdminAuthRepository,
  AuthTokenRepository,
  ConfigRepository,
  DeviceRepository,
  KvRepository,
  LeaseRepository,
  MarketSourceRepository,
  NotificationRepository,
  NotificationRuleRepository,
  PatrolRepository,
  RunRepository,
  ScheduleRepository,
  ScriptRepository,
  ScriptVersionRepository,
  type SqliteDatabase,
  WebhookRepository,
} from "@pilot/storage";
import { RunManager, type SessionFactory } from "./execution/run-manager.js";
import { SchedulerDaemon } from "./execution/scheduler-daemon.js";
import { type PolicyTaskTime, ScrcpyPolicyController } from "./realtime/scrcpy-policy.js";
import { SseEventHub } from "./realtime/sse-hub.js";
import { type ScrcpyClientFactory, ScrcpyStreamHub } from "./realtime/ws-scrcpy.js";

export type DeviceConnectionStatus = "unknown" | "online" | "error";

export interface DeviceConnectionState {
  status: DeviceConnectionStatus;
  lastError?: string;
  updatedAt: number;
  consecutiveFailures: number;
  nextRetryAt?: number;
}

/** 离线/异常设备后台自动重试的指数退避阶梯：1m -> 2m -> 5m -> 15m 封顶。 */
const DEVICE_BACKOFF_STEPS_MS = [60_000, 120_000, 300_000, 900_000] as const;

export interface ControlPlaneContext {
  db: SqliteDatabase;
  runtimeDir: string;
  deviceRepo: DeviceRepository;
  leaseRepo: LeaseRepository;
  configRepo: ConfigRepository;
  scheduleRepo: ScheduleRepository;
  patrolRepo: PatrolRepository;
  runRepo: RunRepository;
  scriptRepo: ScriptRepository;
  scriptVersionRepo: ScriptVersionRepository;
  marketSourceRepo: MarketSourceRepository;
  kvRepo: KvRepository;
  notificationRepo: NotificationRepository;
  notificationRuleRepo: NotificationRuleRepository;
  authTokenRepo: AuthTokenRepository;
  adminAuthRepo: AdminAuthRepository;
  webhookRepo: WebhookRepository;
  authPolicy: { required: boolean; disabled: boolean };
  notificationService: NotificationService;
  scriptInstaller: ScriptInstaller;
  scriptDriver: L2SubprocessDriver;
  visionModelManager: VisionModelManager;
  iconDetector: OnnxIconDetector;
  marketClient: MarketClient;
  gateway: DeviceGateway;
  platformAdapter: PlatformAdapter;
  ocrManager: OcrServiceManager;
  eventBus: TypedEventBus;
  sseHub: SseEventHub;
  scrcpyHub: ScrcpyStreamHub;
  runManager: RunManager;
  schedulerDaemon: SchedulerDaemon;
  getPolicy(deviceId: string): ScrcpyPolicyController;
  startAllPolicies(): void;
  disposePolicy(deviceId: string): void;
  disposeAllPolicies(): void;
  markDeviceCastActivity(deviceId: string): void;
  beginDeviceCastStream(deviceId: string): () => void;
  isDeviceCasting(deviceId: string): boolean;
  getDeviceConnectionState(deviceId: string): DeviceConnectionState | undefined;
  reportDeviceConnectionOk(deviceId: string): void;
  reportDeviceConnectionError(deviceId: string, error: unknown): void;
  clearDeviceConnectionState(deviceId: string): void;
  probeDeviceReachable(deviceId: string): Promise<{ ok: boolean; error?: string }>;
  applyConfigUpdate(prev: AppConfig, next: AppConfig): Promise<void>;
  assetsDir: string;
  webDistDir?: string;
}

export function createControlPlaneContext(options: {
  db: SqliteDatabase;
  platformAdapter: PlatformAdapter;
  assetsDir: string;
  runtimeDir?: string;
  webDistDir?: string;
  scrcpyClientFactory?: ScrcpyClientFactory;
  sessionFactory?: SessionFactory;
  authPolicy?: { required?: boolean; disabled?: boolean };
}): ControlPlaneContext {
  const { db, platformAdapter, assetsDir, webDistDir } = options;
  const runtimeDir =
    options.runtimeDir ??
    (db.path === ":memory:"
      ? path.join(os.tmpdir(), "pilotlight-runtime", randomUUID().slice(0, 8))
      : path.dirname(path.resolve(db.path)));

  const deviceRepo = new DeviceRepository(db);
  const leaseRepo = new LeaseRepository(db);
  const configRepo = new ConfigRepository(db);
  const scheduleRepo = new ScheduleRepository(db);
  const patrolRepo = new PatrolRepository(db);
  const runRepo = new RunRepository(db);
  const scriptRepo = new ScriptRepository(db);
  const scriptVersionRepo = new ScriptVersionRepository(db);
  const marketSourceRepo = new MarketSourceRepository(db);
  const kvRepo = new KvRepository(db);
  const notificationRepo = new NotificationRepository(db);
  const notificationRuleRepo = new NotificationRuleRepository(db);
  const authTokenRepo = new AuthTokenRepository(db);
  const adminAuthRepo = new AdminAuthRepository(db);
  const webhookRepo = new WebhookRepository(db);
  const authPolicy = {
    required: Boolean(options.authPolicy?.required),
    disabled: Boolean(options.authPolicy?.disabled),
  };

  const eventBus = new TypedEventBus();
  const notificationService = new NotificationService({
    notificationRepo,
    ruleRepo: notificationRuleRepo,
  });
  notificationService.attachToEventBus(eventBus);

  const scriptInstaller = new ScriptInstaller({
    // runtimeDir 即脚本根目录：<runtime>/scripts/<scriptId>/<version>
    runtimeDir: path.join(runtimeDir, "scripts"),
  });
  // 兼容历史双层布局 <runtime>/scripts/scripts/<scriptId>，启动时一次性搬平
  const layoutMigration = scriptInstaller.migrateLegacyLayout();
  if (layoutMigration.migrated.length > 0 || layoutMigration.skipped.length > 0) {
    const skippedNote =
      layoutMigration.skipped.length > 0 ? `, skipped ${layoutMigration.skipped.join(", ")}` : "";
    console.warn(
      `[script-installer] Script layout migration: flattened ${layoutMigration.migrated.length} script(s)${skippedNote}`,
    );
  }
  const scriptDriver = new L2SubprocessDriver({
    defaultTimeoutMs: 30_000,
    defaultMemoryLimitMb: 128,
  });
  const visionModelManager = new VisionModelManager({
    runtimeModelsDir: path.join(runtimeDir, "models"),
    assetsModelsDir: path.join(assetsDir, "models"),
  });
  const iconDetector = new OnnxIconDetector({
    modelManager: visionModelManager,
  });
  const marketClient = new MarketClient({
    allowPrivateNetworks: process.env.PILOT_MARKET_ALLOW_PRIVATE_NETWORKS === "1",
  });
  for (const src of marketSourceRepo.list({ enabledOnly: true })) {
    const effectiveLocation = src.resolvedLocation ?? src.location;
    marketClient.addSource(
      src.kind === "local"
        ? {
            id: src.id,
            name: src.name,
            kind: "local",
            dirPath: effectiveLocation,
            enabled: src.enabled,
          }
        : {
            id: src.id,
            name: src.name,
            kind: "http",
            indexUrl: effectiveLocation,
            enabled: src.enabled,
          },
    );
  }

  const gateway = new DeviceGateway();
  const ocrManager = new OcrServiceManager({
    apkPath: path.join(assetsDir, "android-agent.apk"),
  });
  const sseHub = new SseEventHub(eventBus);
  const policies = new Map<string, ScrcpyPolicyController>();
  const activeCastStreams = new Map<string, number>();
  const lastCastActivityAt = new Map<string, number>();
  const deviceConnectionStates = new Map<string, DeviceConnectionState>();

  const getDeviceConnectionState = (deviceId: string): DeviceConnectionState | undefined =>
    deviceConnectionStates.get(deviceId);

  const reportDeviceConnectionOk = (deviceId: string): void => {
    const prev = deviceConnectionStates.get(deviceId);
    const next: DeviceConnectionState = {
      status: "online",
      updatedAt: Date.now(),
      consecutiveFailures: 0,
    };
    deviceConnectionStates.set(deviceId, next);
    if (prev?.status === "error") {
      gateway.markStatus(deviceId, "idle");
      eventBus.emit("device:updated", { deviceId, status: "idle" });
    }
  };

  const reportDeviceConnectionError = (deviceId: string, error: unknown): void => {
    const rawMessage = error instanceof Error ? error.message : String(error ?? "");
    const message = rawMessage.trim() || "Device connection failed";
    const prev = deviceConnectionStates.get(deviceId);
    const now = Date.now();
    const consecutiveFailures = (prev?.status === "error" ? prev.consecutiveFailures : 0) + 1;
    const backoffMs =
      DEVICE_BACKOFF_STEPS_MS[
        Math.min(consecutiveFailures - 1, DEVICE_BACKOFF_STEPS_MS.length - 1)
      ] ?? 900_000;
    const next: DeviceConnectionState = {
      status: "error",
      lastError: message,
      updatedAt: now,
      consecutiveFailures,
      nextRetryAt: now + backoffMs,
    };
    deviceConnectionStates.set(deviceId, next);
    gateway.markStatus(deviceId, "offline");
    if (prev?.status !== "error" || prev.lastError !== message) {
      eventBus.emit("device:updated", { deviceId, status: "offline" });
    }
  };

  const clearDeviceConnectionState = (deviceId: string): void => {
    const hadError = deviceConnectionStates.get(deviceId)?.status === "error";
    deviceConnectionStates.delete(deviceId);
    if (hadError) {
      eventBus.emit("device:updated", { deviceId, status: "idle" });
    }
  };

  const probeDeviceReachable = async (
    deviceId: string,
  ): Promise<{ ok: boolean; error?: string }> => {
    const rec = deviceRepo.getById(deviceId);
    if (!rec) {
      return { ok: false, error: `Unregistered device: ${deviceId}` };
    }
    if (rec.platform === "ios") {
      try {
        const scanned = await platformAdapter.scanDevices().catch(() => []);
        const found = scanned.find(
          (d) => d.platform === "ios" && d.transportAddr === rec.transportAddr,
        );
        if (found?.state === "online") {
          reportDeviceConnectionOk(deviceId);
          return { ok: true };
        }
        await new SwiptClient({ serial: rec.transportAddr, timeoutMs: 2_000 }).getInfo();
        reportDeviceConnectionOk(deviceId);
        return { ok: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        reportDeviceConnectionError(deviceId, message);
        return { ok: false, error: message };
      }
    }

    try {
      const scanned = await platformAdapter.scanDevices();
      const found = scanned.find((d) => d.transportAddr === rec.transportAddr);
      if (found?.state === "online") {
        reportDeviceConnectionOk(deviceId);
        return { ok: true };
      }
      const message = `ADB device offline (${rec.transportAddr})`;
      reportDeviceConnectionError(deviceId, message);
      return { ok: false, error: message };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      reportDeviceConnectionError(deviceId, message);
      return { ok: false, error: message };
    }
  };

  const markDeviceCastActivity = (deviceId: string) => {
    lastCastActivityAt.set(deviceId, Date.now());
  };

  const beginDeviceCastStream = (deviceId: string) => {
    activeCastStreams.set(deviceId, (activeCastStreams.get(deviceId) ?? 0) + 1);
    markDeviceCastActivity(deviceId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const cur = activeCastStreams.get(deviceId) ?? 0;
      if (cur <= 1) {
        activeCastStreams.delete(deviceId);
      } else {
        activeCastStreams.set(deviceId, cur - 1);
      }
      markDeviceCastActivity(deviceId);
    };
  };

  const isDeviceCasting = (deviceId: string): boolean => {
    if (scrcpyHub.getViewerCount(deviceId) > 0) {
      return true;
    }
    if ((activeCastStreams.get(deviceId) ?? 0) > 0) {
      return true;
    }
    const last = lastCastActivityAt.get(deviceId) ?? 0;
    return last > 0 && Date.now() - last < 10_000;
  };

  const androidAdapter =
    platformAdapter instanceof AndroidPlatformAdapter
      ? platformAdapter
      : platformAdapter instanceof CompositePlatformAdapter &&
          platformAdapter.android instanceof AndroidPlatformAdapter
        ? platformAdapter.android
        : undefined;

  const clientFactory =
    options.scrcpyClientFactory ??
    ScrcpyStreamHub.createDefaultFactory((deviceId) => {
      const rec = deviceRepo.getById(deviceId);
      if (!rec) {
        throw new Error(`Unregistered device: ${deviceId}`);
      }
      const scrcpyCfg = configRepo.getConfig().scrcpy;
      return {
        transportAddr: rec.transportAddr,
        maxSize: scrcpyCfg.maxSize,
        maxFps: scrcpyCfg.maxFps,
        videoBitRate: scrcpyCfg.videoBitRate,
        iFrameInterval: scrcpyCfg.iFrameInterval,
        videoCodec: scrcpyCfg.videoCodec ?? "auto",
        powerOffOnClose: scrcpyCfg.powerOffOnClose,
      };
    });

  const scrcpyHub = new ScrcpyStreamHub(
    clientFactory,
    (deviceId) => {
      getPolicy(deviceId).evaluate();
    },
    undefined,
    {
      getScrcpyConfig: () => configRepo.getConfig().scrcpy,
      readPowerState: async (deviceId) => {
        const rec = deviceRepo.getById(deviceId);
        if (!rec || rec.platform !== "android" || !androidAdapter) {
          return null;
        }
        return await androidAdapter.readPowerState(rec.transportAddr);
      },
      wakeupDevice: async (deviceId) => {
        const rec = deviceRepo.getById(deviceId);
        if (rec && rec.platform === "android" && androidAdapter) {
          await androidAdapter.wakeupDevice(rec.transportAddr);
        }
      },
      unlockKeyguard: async (deviceId) => {
        const rec = deviceRepo.getById(deviceId);
        if (!rec || rec.platform !== "android" || !androidAdapter) {
          return { wasLocked: false, unlocked: true };
        }
        return await androidAdapter.unlockKeyguardIfNeeded(rec.transportAddr);
      },
      onStreamReady: (deviceId) => {
        reportDeviceConnectionOk(deviceId);
        const policy = getPolicy(deviceId);
        policy.notifyConnected();
        policy.evaluate();
      },
      onStreamError: (deviceId, message) => {
        policies.get(deviceId)?.notifyDisconnected();
        reportDeviceConnectionError(deviceId, message);
      },
    },
  );

  function getPolicy(deviceId: string): ScrcpyPolicyController {
    let controller = policies.get(deviceId);
    if (!controller) {
      const cfg = configRepo.getConfig();
      const isPolicySupported = () => {
        const rec = deviceRepo.getById(deviceId);
        return rec ? rec.enabled && rec.platform === "android" : true;
      };
      controller = new ScrcpyPolicyController({
        deviceId,
        config: cfg.scrcpy,
        supported: isPolicySupported,
        hasActiveLease: () => Boolean(leaseRepo.getOwner(deviceId)),
        getViewerCount: () => scrcpyHub.getViewerCount(deviceId),
        getScheduledTimes: () => {
          const times: PolicyTaskTime[] = [];
          for (const win of scheduleRepo.listWindows({ enabledOnly: true })) {
            const st = scheduleRepo.getState(win.id, deviceId);
            if (st?.nextFireAt) {
              times.push({ source: "queue", id: win.id, atMs: st.nextFireAt, label: win.label });
            }
          }
          for (const patrol of patrolRepo.listByDevice(deviceId)) {
            if (patrol.nextRunAt) {
              times.push({ source: "patrol", id: patrol.activityId, atMs: patrol.nextRunAt });
            }
          }
          return times;
        },
        onConnect: () => {
          const conn = getDeviceConnectionState(deviceId);
          if (
            conn?.status === "error" &&
            conn.nextRetryAt &&
            Date.now() < conn.nextRetryAt &&
            scrcpyHub.getViewerCount(deviceId) === 0
          ) {
            policies.get(deviceId)?.notifyDisconnected();
            return;
          }
          return scrcpyHub.ensureDeviceStream(deviceId);
        },
        onDisconnect: () => scrcpyHub.stopDeviceStream(deviceId),
      });
      policies.set(deviceId, controller);
      if (isPolicySupported()) {
        controller.start();
      }
    }
    return controller;
  }

  function startAllPolicies(): void {
    for (const dev of deviceRepo.list()) {
      if (dev.enabled && dev.platform === "android") {
        getPolicy(dev.deviceId).evaluate();
      }
    }
  }

  function disposePolicy(deviceId: string): void {
    const ctrl = policies.get(deviceId);
    if (ctrl) {
      ctrl.stop();
      policies.delete(deviceId);
    }
  }

  /**
   * 跨平台文本输入通道：Android 用 scrcpy 写设备剪贴板并注入粘贴（u2 的
   * sendKeys 在真机上不可用）。iOS 的 Swipt adapter 自带 setPasteboard 方案，
   * 不会走到这里——脚本层始终只调用同一个 ctx.device.inputText()。
   */
  const textInput = async (deviceId: string, text: string): Promise<void> => {
    await scrcpyHub.ensureDeviceStream(deviceId);
    const client = scrcpyHub.getStreamClient(deviceId);
    if (!client) {
      throw new Error(
        `Scrcpy session for device ${deviceId} is unavailable; cannot input text via clipboard`,
      );
    }
    await client.setClipboard(text, { paste: true });
  };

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
    scriptDriver,
    iconDetector,
    notificationRepo,
    gateway,
    platformAdapter,
    ocrManager,
    eventBus,
    sessionFactory: options.sessionFactory,
    isDeviceCasting,
    textInput,
    onDeviceStateChange: (deviceId) => {
      const rec = deviceRepo.getById(deviceId);
      if (policies.has(deviceId) || (rec?.enabled && rec.platform === "android")) {
        getPolicy(deviceId).evaluate();
      }
    },
    onDeviceConnectionOk: (deviceId) => {
      reportDeviceConnectionOk(deviceId);
    },
    onDeviceConnectionError: (deviceId, message) => {
      reportDeviceConnectionError(deviceId, message);
    },
  });

  const schedulerDaemon = new SchedulerDaemon({
    deviceRepo,
    leaseRepo,
    scheduleRepo,
    patrolRepo,
    runRepo,
    configRepo,
    adminAuthRepo,
    runManager,
    getDeviceConnectionState,
    probeDeviceReachable,
  });

  return {
    db,
    runtimeDir,
    deviceRepo,
    leaseRepo,
    configRepo,
    scheduleRepo,
    patrolRepo,
    runRepo,
    scriptRepo,
    scriptVersionRepo,
    marketSourceRepo,
    kvRepo,
    notificationRepo,
    notificationRuleRepo,
    authTokenRepo,
    adminAuthRepo,
    webhookRepo,
    authPolicy,
    notificationService,
    scriptInstaller,
    scriptDriver,
    visionModelManager,
    iconDetector,
    marketClient,
    gateway,
    platformAdapter,
    ocrManager,
    eventBus,
    sseHub,
    scrcpyHub,
    runManager,
    schedulerDaemon,
    getPolicy,
    startAllPolicies,
    disposePolicy,
    disposeAllPolicies() {
      for (const ctrl of policies.values()) {
        ctrl.stop();
      }
      policies.clear();
    },
    markDeviceCastActivity,
    beginDeviceCastStream,
    isDeviceCasting,
    getDeviceConnectionState,
    reportDeviceConnectionOk,
    reportDeviceConnectionError,
    clearDeviceConnectionState,
    probeDeviceReachable,
    async applyConfigUpdate(prev, next) {
      // OCR 后端是按配置构造后缓存在 ScreenReader 里的，配置一变必须重建
      if (JSON.stringify(prev.ocr) !== JSON.stringify(next.ocr)) {
        runManager.invalidateDeviceCache();
      }
      for (const ctrl of policies.values()) {
        ctrl.updateConfig(next.scrcpy);
      }
      if (next.scrcpy.mode === "off") {
        for (const devId of scrcpyHub.listRunningDeviceIds()) {
          await scrcpyHub.stopDeviceStream(devId);
        }
        return;
      }
      const streamSettingChanged =
        prev.scrcpy.maxSize !== next.scrcpy.maxSize ||
        prev.scrcpy.maxFps !== next.scrcpy.maxFps ||
        prev.scrcpy.videoBitRate !== next.scrcpy.videoBitRate ||
        prev.scrcpy.iFrameInterval !== next.scrcpy.iFrameInterval ||
        (prev.scrcpy.videoCodec ?? "auto") !== (next.scrcpy.videoCodec ?? "auto") ||
        prev.scrcpy.powerOffOnClose !== next.scrcpy.powerOffOnClose;
      if (streamSettingChanged) {
        for (const devId of scrcpyHub.listRunningDeviceIds()) {
          await scrcpyHub.restartDeviceStream(devId, { resetFallback: true });
        }
      }
    },
    assetsDir,
    webDistDir,
  };
}
