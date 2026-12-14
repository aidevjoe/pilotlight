import type { IncomingMessage } from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";
import {
  type AppConfig,
  extractDeviceScrcpyOverride,
  type PlatformAdapter,
  resolveDeviceScrcpyParams,
} from "@pilot/contracts";
import type { TypedEventBus } from "@pilot/core";
import {
  AndroidPlatformAdapter,
  CompositePlatformAdapter,
  DeviceGateway,
  OcrServiceManager,
  SwiptClient,
} from "@pilot/device-gateway";
import type {
  ConfigRepository,
  DeviceRepository,
  LeaseRepository,
  PatrolRepository,
  RunRepository,
  ScheduleRepository,
} from "@pilot/storage";
import { DeviceSessionManager } from "../execution/device-session.js";
import { HumanInterventionManager } from "../execution/intervention-manager.js";
import { DeviceTargetRuntime } from "../execution/runtime/device-runtime.js";
import type { SessionFactory } from "../execution/types.js";
import { type PolicyTaskTime, ScrcpyPolicyController } from "../realtime/scrcpy-policy.js";
import { type ScrcpyClientFactory, ScrcpyStreamHub } from "../realtime/ws-scrcpy.js";
import { disposeActiveDeviceStreams } from "../routes/devices.js";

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

export interface DeviceModuleOptions {
  assetsDir: string;
  platformAdapter?: PlatformAdapter;
  scrcpyClientFactory?: ScrcpyClientFactory;
  sessionFactory?: SessionFactory;
  deviceRepo: DeviceRepository;
  leaseRepo: LeaseRepository;
  configRepo: ConfigRepository;
  scheduleRepo: ScheduleRepository;
  patrolRepo: PatrolRepository;
  runRepo: RunRepository;
  eventBus: TypedEventBus;
}

/**
 * 可插拔的物理设备子系统模块（仅在 `mode === "full"` 时实例化）。
 * 统一托管 DeviceGateway、PlatformAdapter、OCR、Scrcpy 流与策略、设备连接状态、
 * 物理设备会话与 `DeviceTargetRuntime`。在 `PILOT_MODE=headless` 下完全不创建。
 */
export class DeviceModule {
  readonly gateway: DeviceGateway;
  readonly platformAdapter: PlatformAdapter;
  readonly ocrManager: OcrServiceManager;
  readonly scrcpyHub: ScrcpyStreamHub;
  readonly deviceSessions: DeviceSessionManager;
  readonly interventions: HumanInterventionManager;
  readonly runtime: DeviceTargetRuntime;

  private readonly policies = new Map<string, ScrcpyPolicyController>();
  private readonly activeCastStreams = new Map<string, number>();
  private readonly lastCastActivityAt = new Map<string, number>();
  private readonly deviceConnectionStates = new Map<string, DeviceConnectionState>();
  private readonly androidAdapter?: AndroidPlatformAdapter;

  constructor(private readonly opts: DeviceModuleOptions) {
    this.platformAdapter = opts.platformAdapter ?? new CompositePlatformAdapter();
    this.gateway = new DeviceGateway();
    this.ocrManager = new OcrServiceManager({
      apkPath: path.join(opts.assetsDir, "android-agent.apk"),
    });
    this.androidAdapter =
      this.platformAdapter instanceof AndroidPlatformAdapter
        ? this.platformAdapter
        : this.platformAdapter instanceof CompositePlatformAdapter &&
            this.platformAdapter.android instanceof AndroidPlatformAdapter
          ? this.platformAdapter.android
          : undefined;

    const clientFactory =
      opts.scrcpyClientFactory ??
      ScrcpyStreamHub.createDefaultFactory((deviceId) => {
        const rec = opts.deviceRepo.getById(deviceId);
        if (!rec) {
          throw new Error(`Unregistered device: ${deviceId}`);
        }
        const scrcpyCfg = opts.configRepo.getConfig().scrcpy;
        const resolved = resolveDeviceScrcpyParams(
          scrcpyCfg,
          extractDeviceScrcpyOverride(rec.metadata),
        );
        return {
          transportAddr: rec.transportAddr,
          maxSize: resolved.maxSize,
          maxFps: resolved.maxFps,
          videoBitRate: resolved.videoBitRate,
          iFrameInterval: resolved.iFrameInterval,
          videoCodec: resolved.videoCodec,
          powerOffOnClose: scrcpyCfg.powerOffOnClose,
        };
      });

    this.scrcpyHub = new ScrcpyStreamHub(
      clientFactory,
      (deviceId) => {
        this.getPolicy(deviceId).evaluate();
      },
      undefined,
      {
        getScrcpyConfig: (deviceId) => {
          const base = opts.configRepo.getConfig().scrcpy;
          if (!deviceId) {
            return base;
          }
          const rec = opts.deviceRepo.getById(deviceId);
          const override = extractDeviceScrcpyOverride(rec?.metadata);
          if (!override) {
            return base;
          }
          const resolved = resolveDeviceScrcpyParams(base, override);
          return {
            ...base,
            maxSize: resolved.maxSize,
            maxFps: resolved.maxFps,
            videoBitRate: resolved.videoBitRate,
            iFrameInterval: resolved.iFrameInterval,
            videoCodec: resolved.videoCodec,
          };
        },
        readPowerState: async (deviceId) => {
          const rec = opts.deviceRepo.getById(deviceId);
          if (rec?.platform !== "android" || !this.androidAdapter) {
            return null;
          }
          return await this.androidAdapter.readPowerState(rec.transportAddr);
        },
        wakeupDevice: async (deviceId) => {
          const rec = opts.deviceRepo.getById(deviceId);
          if (rec && rec.platform === "android" && this.androidAdapter) {
            await this.androidAdapter.wakeupDevice(rec.transportAddr);
          }
        },
        unlockKeyguard: async (deviceId) => {
          const rec = opts.deviceRepo.getById(deviceId);
          if (rec?.platform !== "android" || !this.androidAdapter) {
            return { wasLocked: false, unlocked: true };
          }
          return await this.androidAdapter.unlockKeyguardIfNeeded(rec.transportAddr);
        },
        setScreenOffTimeout: async (deviceId, timeoutMs) => {
          const rec = opts.deviceRepo.getById(deviceId);
          if (rec?.platform !== "android" || !this.androidAdapter) {
            return false;
          }
          return await this.androidAdapter.setScreenOffTimeout(rec.transportAddr, timeoutMs);
        },
        rotateDevice: async (deviceId) => {
          const rec = opts.deviceRepo.getById(deviceId);
          if (rec?.platform !== "android" || !this.androidAdapter) {
            return { ok: false, applied: false };
          }
          return await this.androidAdapter.rotateDevice(rec.transportAddr);
        },
        onStreamReady: (deviceId) => {
          this.reportDeviceConnectionOk(deviceId);
          const policy = this.getPolicy(deviceId);
          policy.notifyConnected();
          policy.evaluate();
        },
        onStreamError: (deviceId, message) => {
          this.policies.get(deviceId)?.notifyDisconnected();
          this.reportDeviceConnectionError(deviceId, message);
        },
      },
    );

    this.deviceSessions = new DeviceSessionManager({
      deviceRepo: opts.deviceRepo,
      leaseRepo: opts.leaseRepo,
      configRepo: opts.configRepo,
      runRepo: opts.runRepo,
      gateway: this.gateway,
      platformAdapter: this.platformAdapter,
      ocrManager: this.ocrManager,
      eventBus: opts.eventBus,
      sessionFactory: opts.sessionFactory,
      isDeviceCasting: (deviceId) => this.isDeviceCasting(deviceId),
      onDeviceConnectionOk: (deviceId) => this.reportDeviceConnectionOk(deviceId),
      onDeviceConnectionError: (deviceId, message) =>
        this.reportDeviceConnectionError(deviceId, message),
    });

    this.interventions = new HumanInterventionManager(opts.deviceRepo, opts.eventBus);

    this.runtime = new DeviceTargetRuntime({
      deviceRepo: opts.deviceRepo,
      leaseRepo: opts.leaseRepo,
      configRepo: opts.configRepo,
      eventBus: opts.eventBus,
      deviceSessions: this.deviceSessions,
      interventions: this.interventions,
      textInput: (deviceId, text) => this.textInput(deviceId, text),
      onDeviceStateChange: (deviceId) => {
        const rec = opts.deviceRepo.getById(deviceId);
        if (this.policies.has(deviceId) || (rec?.enabled && rec.platform === "android")) {
          this.getPolicy(deviceId).evaluate();
        }
      },
      onDeviceConnectionError: (deviceId, message) =>
        this.reportDeviceConnectionError(deviceId, message),
      getDeviceConnectionState: (deviceId) => this.getDeviceConnectionState(deviceId),
      probeDeviceReachable: (deviceId) => this.probeDeviceReachable(deviceId),
    });
  }

  getDeviceConnectionState(deviceId: string): DeviceConnectionState | undefined {
    return this.deviceConnectionStates.get(deviceId);
  }

  reportDeviceConnectionOk(deviceId: string): void {
    const prev = this.deviceConnectionStates.get(deviceId);
    const next: DeviceConnectionState = {
      status: "online",
      updatedAt: Date.now(),
      consecutiveFailures: 0,
    };
    this.deviceConnectionStates.set(deviceId, next);
    if (prev?.status === "error") {
      this.gateway.markStatus(deviceId, "idle");
      this.opts.eventBus.emit("device:updated", { deviceId, status: "idle" });
    }
  }

  reportDeviceConnectionError(deviceId: string, error: unknown): void {
    const rawMessage = error instanceof Error ? error.message : String(error ?? "");
    const message = rawMessage.trim() || "Device connection failed";
    const prev = this.deviceConnectionStates.get(deviceId);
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
    this.deviceConnectionStates.set(deviceId, next);
    this.gateway.markStatus(deviceId, "offline");
    if (prev?.status !== "error" || prev.lastError !== message) {
      this.opts.eventBus.emit("device:updated", { deviceId, status: "offline" });
    }
  }

  clearDeviceConnectionState(deviceId: string): void {
    const hadError = this.deviceConnectionStates.get(deviceId)?.status === "error";
    this.deviceConnectionStates.delete(deviceId);
    if (hadError) {
      this.opts.eventBus.emit("device:updated", { deviceId, status: "idle" });
    }
  }

  async probeDeviceReachable(deviceId: string): Promise<{ ok: boolean; error?: string }> {
    const rec = this.opts.deviceRepo.getById(deviceId);
    if (!rec) {
      return { ok: false, error: `Unregistered device: ${deviceId}` };
    }
    if (rec.platform === "ios") {
      try {
        // 已注册 iOS 设备直接探活，不触发全局 mDNS 发现，避免每次单机探活等待 1.5s 组播窗口
        await new SwiptClient({ serial: rec.transportAddr, timeoutMs: 2_000 }).getInfo();
        this.reportDeviceConnectionOk(deviceId);
        return { ok: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.reportDeviceConnectionError(deviceId, message);
        return { ok: false, error: message };
      }
    }

    try {
      const androidAdapter =
        this.platformAdapter instanceof AndroidPlatformAdapter
          ? this.platformAdapter
          : this.platformAdapter instanceof CompositePlatformAdapter &&
              this.platformAdapter.android instanceof AndroidPlatformAdapter
            ? this.platformAdapter.android
            : undefined;
      const scanned = androidAdapter
        ? await androidAdapter.scanAdbDevices()
        : await this.platformAdapter.scanDevices();
      const found = scanned.find((d) => d.transportAddr === rec.transportAddr);
      if (found?.state === "online") {
        this.reportDeviceConnectionOk(deviceId);
        return { ok: true };
      }
      const message = `ADB device offline (${rec.transportAddr})`;
      this.reportDeviceConnectionError(deviceId, message);
      return { ok: false, error: message };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.reportDeviceConnectionError(deviceId, message);
      return { ok: false, error: message };
    }
  }

  markDeviceCastActivity(deviceId: string): void {
    this.lastCastActivityAt.set(deviceId, Date.now());
  }

  beginDeviceCastStream(deviceId: string): () => void {
    this.activeCastStreams.set(deviceId, (this.activeCastStreams.get(deviceId) ?? 0) + 1);
    this.markDeviceCastActivity(deviceId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const cur = this.activeCastStreams.get(deviceId) ?? 0;
      if (cur <= 1) {
        this.activeCastStreams.delete(deviceId);
      } else {
        this.activeCastStreams.set(deviceId, cur - 1);
      }
      this.markDeviceCastActivity(deviceId);
    };
  }

  isDeviceCasting(deviceId: string): boolean {
    if (this.scrcpyHub.getViewerCount(deviceId) > 0) {
      return true;
    }
    if ((this.activeCastStreams.get(deviceId) ?? 0) > 0) {
      return true;
    }
    const last = this.lastCastActivityAt.get(deviceId) ?? 0;
    return last > 0 && Date.now() - last < 10_000;
  }

  getPolicy(deviceId: string): ScrcpyPolicyController {
    let controller = this.policies.get(deviceId);
    if (!controller) {
      const cfg = this.opts.configRepo.getConfig();
      const isPolicySupported = () => {
        const rec = this.opts.deviceRepo.getById(deviceId);
        return Boolean(rec?.enabled && rec.platform === "android");
      };
      controller = new ScrcpyPolicyController({
        deviceId,
        config: cfg.scrcpy,
        supported: isPolicySupported,
        hasActiveLease: () => Boolean(this.opts.leaseRepo.getOwner(deviceId)),
        getViewerCount: () => this.scrcpyHub.getViewerCount(deviceId),
        getScheduledTimes: () => {
          const times: PolicyTaskTime[] = [];
          for (const schedule of this.opts.scheduleRepo.listSchedules({ enabledOnly: true })) {
            if (schedule.targetKind !== "device") continue;
            const st = this.opts.scheduleRepo.getState(schedule.id, deviceId);
            if (st?.nextFireAt) {
              times.push({
                source: "queue",
                id: schedule.id,
                atMs: st.nextFireAt,
                label: schedule.label,
              });
            }
          }
          for (const patrol of this.opts.patrolRepo.listByTarget(deviceId)) {
            if (patrol.nextRunAt) {
              times.push({ source: "patrol", id: patrol.activityId, atMs: patrol.nextRunAt });
            }
          }
          return times;
        },
        onConnect: () => {
          const conn = this.getDeviceConnectionState(deviceId);
          if (
            conn?.status === "error" &&
            conn.nextRetryAt &&
            Date.now() < conn.nextRetryAt &&
            this.scrcpyHub.getViewerCount(deviceId) === 0
          ) {
            this.policies.get(deviceId)?.notifyDisconnected();
            return;
          }
          return this.scrcpyHub.ensureDeviceStream(deviceId);
        },
        onDisconnect: () => this.scrcpyHub.stopDeviceStream(deviceId),
      });
      this.policies.set(deviceId, controller);
      if (isPolicySupported()) {
        controller.start();
      }
    }
    return controller;
  }

  start(): void {
    for (const dev of this.opts.deviceRepo.list()) {
      if (dev.enabled && dev.platform === "android") {
        this.getPolicy(dev.deviceId).evaluate();
      }
    }
  }

  disposePolicy(deviceId: string): void {
    const ctrl = this.policies.get(deviceId);
    if (ctrl) {
      ctrl.stop();
      this.policies.delete(deviceId);
    }
  }

  disposeAllPolicies(): void {
    for (const ctrl of this.policies.values()) {
      ctrl.stop();
    }
    this.policies.clear();
  }

  invalidateDeviceCache(deviceId?: string): void {
    this.deviceSessions.invalidateDeviceCache(deviceId);
  }

  /**
   * 跨平台文本输入通道：Android 用 scrcpy 写设备剪贴板并注入粘贴（u2 的
   * sendKeys 在真机上不可用）。iOS 的 Swipt adapter 自带 setPasteboard 方案，
   * 不会走到这里——脚本层始终只调用同一个 ctx.device.inputText()。
   */
  async textInput(deviceId: string, text: string): Promise<void> {
    await this.scrcpyHub.ensureDeviceStream(deviceId);
    const client = this.scrcpyHub.getStreamClient(deviceId);
    if (!client) {
      throw new Error(
        `Scrcpy session for device ${deviceId} is unavailable; cannot input text via clipboard`,
      );
    }
    await client.setClipboard(text, { paste: true });
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    return this.scrcpyHub.handleUpgrade(req, socket, head);
  }

  async applyConfigUpdate(prev: AppConfig, next: AppConfig): Promise<void> {
    if (JSON.stringify(prev.ocr) !== JSON.stringify(next.ocr)) {
      this.deviceSessions.invalidateDeviceCache();
    }
    for (const ctrl of this.policies.values()) {
      ctrl.updateConfig(next.scrcpy);
    }
    if (next.scrcpy.mode === "off") {
      for (const devId of this.scrcpyHub.listRunningDeviceIds()) {
        await this.scrcpyHub.stopDeviceStream(devId);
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
      for (const devId of this.scrcpyHub.listRunningDeviceIds()) {
        await this.scrcpyHub.restartDeviceStream(devId, { resetFallback: true });
      }
    }
  }

  async close(): Promise<void> {
    this.disposeAllPolicies();
    disposeActiveDeviceStreams();
    await this.scrcpyHub.close();
    await this.gateway.disposeAll();
  }
}
