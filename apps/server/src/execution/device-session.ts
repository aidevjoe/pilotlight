import {
  type DeviceActionEvent,
  type DeviceAdapter,
  type DeviceRecord,
  type LeaseManagerContract,
  type PlatformAdapter,
  REPLAY_CLIP_ARTIFACT_NAME,
  REPLAY_CLIP_MIME,
  type ReplayClipMeta,
  type RunControl,
  type ScreenReaderContract,
  type TraceLoggerContract,
  ValidationError,
} from "@pilot/contracts";
import type { TypedEventBus } from "@pilot/core";
import {
  type AgentReportConfig,
  AndroidPlatformAdapter,
  AutomationSession,
  CompositePlatformAdapter,
  createOcrBackend,
  type DeviceGateway,
  HumanLike,
  type OcrServiceManager,
  resolveOcrMode,
  ScreenReader,
  SwiptIOSDevice,
} from "@pilot/device-gateway";
import type { ConfigRepository, DeviceRepository, RunRepository } from "@pilot/storage";
import { extractTransportHost } from "../utils.js";
import type { RunArtifactStore } from "./artifact-store.js";
import {
  LEASE_HEARTBEAT_INTERVAL_MS,
  LEASE_TTL_MS,
  type SessionFactory,
  type SessionFactoryInput,
} from "./types.js";

export interface DeviceSessionManagerOptions {
  deviceRepo: DeviceRepository;
  leaseRepo: LeaseManagerContract;
  configRepo: ConfigRepository;
  runRepo: RunRepository;
  artifactStore?: RunArtifactStore;
  gateway: DeviceGateway;
  platformAdapter: PlatformAdapter;
  ocrManager?: OcrServiceManager;
  eventBus: TypedEventBus;
  sessionFactory?: SessionFactory;
  isDeviceCasting?: (deviceId: string) => boolean;
  exportFailureClip?: (deviceId: string) => { bytes: Uint8Array; meta: ReplayClipMeta } | null;
  onDeviceConnectionOk?: (deviceId: string) => void;
  onDeviceConnectionError?: (deviceId: string, error: string) => void;
  onTransportAddrResolved?: (deviceId: string, newAddr: string) => void;
  getAgentReportConfig?: (deviceId: string, transportAddr: string) => AgentReportConfig | undefined;
  leaseHeartbeatIntervalMs?: number;
}

/**
 * 物理设备会话、租约续期、自动解锁/锁屏与失败现场快照管理器。
 */
export class DeviceSessionManager {
  private readonly deviceScreens = new Map<
    string,
    { transportAddr: string; device: DeviceAdapter; screen: ScreenReaderContract }
  >();
  private readonly runRecentActions = new Map<string, DeviceActionEvent[]>();

  constructor(private readonly opts: DeviceSessionManagerOptions) {}

  getDeviceOrThrow(deviceId: string): DeviceRecord {
    const rec = this.opts.deviceRepo.getById(deviceId);
    if (!rec) {
      throw new ValidationError(`Unregistered device: ${deviceId}`);
    }
    return rec;
  }

  getCachedAdapter(deviceId: string): DeviceAdapter | undefined {
    return this.deviceScreens.get(deviceId)?.device ?? this.opts.gateway.getSlot(deviceId)?.adapter;
  }

  /**
   * 检测当前会话持有的设备适配器是否已过期（如无线调试重启后端口变更，或网关已替换 adapter 实例）。
   */
  isDeviceSessionStale(
    deviceId: string,
    adapter: DeviceAdapter,
  ): {
    stale: boolean;
    reason?: "addr-changed" | "adapter-replaced";
    currentAddr?: string;
    latestAddr?: string;
  } {
    const rec = this.opts.deviceRepo.getById(deviceId);
    const currentAddr = adapter.transportAddr;
    if (rec?.transportAddr && currentAddr && rec.transportAddr !== currentAddr) {
      return {
        stale: true,
        reason: "addr-changed",
        currentAddr,
        latestAddr: rec.transportAddr,
      };
    }
    const currentSlot = this.opts.gateway.getSlot(deviceId);
    if (currentSlot?.adapter && currentSlot.adapter !== adapter) {
      return {
        stale: true,
        reason: "adapter-replaced",
        currentAddr,
        latestAddr: currentSlot.transportAddr || rec?.transportAddr,
      };
    }
    return { stale: false, currentAddr, latestAddr: rec?.transportAddr };
  }

  /**
   * 丢弃缓存的设备适配器与 ScreenReader。
   * 设备连接被外部替换（强制重连）或注销后调用；不传 deviceId 时清空全部。
   */
  invalidateDeviceCache(deviceId?: string): void {
    if (deviceId) {
      this.deviceScreens.delete(deviceId);
    } else {
      this.deviceScreens.clear();
    }
  }

  recordRunAction(runId: string, evt: DeviceActionEvent): void {
    let list = this.runRecentActions.get(runId);
    if (!list) {
      list = [];
      this.runRecentActions.set(runId, list);
    }
    list.push(evt);
    if (list.length > 8) {
      list.splice(0, list.length - 8);
    }
  }

  clearRunActions(runId: string): void {
    this.runRecentActions.delete(runId);
  }

  async captureFailureSnapshotIfNeeded(input: {
    runId: string;
    deviceId: string;
    device: DeviceAdapter;
    errorMessage?: string;
  }): Promise<boolean> {
    const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("failure snapshot timeout")), ms);
        timer.unref?.();
        p.then(
          (v) => {
            clearTimeout(timer);
            resolve(v);
          },
          (err) => {
            clearTimeout(timer);
            reject(err);
          },
        );
      });

    try {
      const [image, size] = await Promise.all([
        withTimeout(input.device.screenshot(), 3_000),
        withTimeout(input.device.getDisplaySize(), 2_000).catch(() => ({
          width: 1080,
          height: 2400,
        })),
      ]);
      if (!image || image.byteLength === 0) {
        return false;
      }
      const mime = image[0] === 0xff && image[1] === 0xd8 ? "image/jpeg" : "image/png";
      const actions = [...(this.runRecentActions.get(input.runId) ?? [])];
      this.opts.runRepo.saveFailureSnapshot({
        runId: input.runId,
        deviceId: input.deviceId,
        capturedAt: Date.now(),
        mime,
        width: size.width,
        height: size.height,
        image,
        actions,
        errorMessage: input.errorMessage,
      });
      // 若当前设备存在活跃 Scrcpy 环形缓冲，将失败前 5-10 秒片段写入 RunArtifactStore 供前端回放，失败不影响主快照
      if (this.opts.artifactStore && this.opts.exportFailureClip) {
        try {
          const clip = this.opts.exportFailureClip(input.deviceId);
          if (clip && clip.bytes.byteLength > 0) {
            await this.opts.artifactStore.save(input.runId, {
              name: REPLAY_CLIP_ARTIFACT_NAME,
              mimeType: REPLAY_CLIP_MIME,
              content: clip.bytes,
            });
          }
        } catch {
          // 忽略环形回放落盘异常，保留静态失败快照
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 启动独立于步骤边界的租约续期定时器，避免长步骤期间租约静默过期。
   */
  startLeaseHeartbeat(
    deviceId: string,
    leaseToken: string,
    control: RunControl,
    onLost: () => void,
  ): () => void {
    let stopped = false;
    const intervalMs = Math.max(
      1,
      Math.floor(this.opts.leaseHeartbeatIntervalMs ?? LEASE_HEARTBEAT_INTERVAL_MS),
    );
    const timer = setInterval(() => {
      if (stopped) {
        return;
      }
      const alive = this.opts.leaseRepo.heartbeat(deviceId, leaseToken, LEASE_TTL_MS);
      if (!alive) {
        stopped = true;
        clearInterval(timer);
        onLost();
        control.stop("Device lease lost; run aborted", "lease-lost");
      }
    }, intervalMs);
    timer.unref?.();

    return () => {
      if (stopped) {
        return;
      }
      stopped = true;
      clearInterval(timer);
    };
  }

  private resolveAndroidPlatformAdapter(): AndroidPlatformAdapter | undefined {
    if (this.opts.platformAdapter instanceof AndroidPlatformAdapter) {
      return this.opts.platformAdapter;
    }
    if (
      this.opts.platformAdapter instanceof CompositePlatformAdapter &&
      this.opts.platformAdapter.android instanceof AndroidPlatformAdapter
    ) {
      return this.opts.platformAdapter.android;
    }
    return undefined;
  }

  async ensureDeviceUnlocked(
    rec: DeviceRecord,
    adapter: DeviceAdapter,
    trace: TraceLoggerContract,
    opts?: { context?: string },
  ): Promise<{ wasLocked: boolean; unlocked: boolean }> {
    const cfg = this.opts.configRepo.getConfig();
    if (adapter instanceof SwiptIOSDevice) {
      if (cfg.iosCast.autoUnlock === false) {
        return { wasLocked: false, unlocked: true };
      }
      adapter.setManualLocked(false);
      const res = await adapter.ensureUnlocked();
      if (res.wasLocked && res.unlocked) {
        trace.act("Auto-unlocked iPhone", opts?.context ?? "Device lock screen detected");
      } else if (res.wasLocked && !res.unlocked) {
        trace.warn(res.error ?? "iPhone is still locked; enable Auto Unlock in the Swipt App");
      }
      return { wasLocked: res.wasLocked, unlocked: res.unlocked };
    }

    if (rec.platform === "android" && cfg.scrcpy.autoUnlock !== false) {
      const androidAdapter = this.resolveAndroidPlatformAdapter();
      if (!androidAdapter) {
        return { wasLocked: false, unlocked: true };
      }
      const power = await androidAdapter.readPowerState(rec.transportAddr).catch(() => null);
      if (
        !power?.rawOk ||
        !power.isAwake ||
        power.screenOn === false ||
        power.isKeyguardShowing === true
      ) {
        await androidAdapter.wakeupDevice(rec.transportAddr).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 500));
      }
      const unlockRes = await androidAdapter
        .unlockKeyguardIfNeeded(rec.transportAddr)
        .catch(() => ({ wasLocked: false, unlocked: true }));
      if (unlockRes.wasLocked && unlockRes.unlocked) {
        trace.act("Auto-unlocked Android device", opts?.context ?? "Lock screen detected");
      } else if (unlockRes.wasLocked && !unlockRes.unlocked) {
        trace.warn("Android auto-swipe did not unlock screen (PIN/passcode may be enabled)");
      }
      return unlockRes;
    }

    return { wasLocked: false, unlocked: true };
  }

  async prepareDeviceForRun(
    rec: DeviceRecord,
    adapter: DeviceAdapter,
    trace: TraceLoggerContract,
  ): Promise<void> {
    await this.ensureDeviceUnlocked(rec, adapter, trace, {
      context: "Device lock screen detected before run start",
    });
  }

  async finalizeDeviceAfterRun(
    deviceId: string,
    adapter: DeviceAdapter,
    trace: TraceLoggerContract,
    hasQueuedRuns: boolean,
  ): Promise<void> {
    if (hasQueuedRuns) {
      return;
    }
    const cfg = this.opts.configRepo.getConfig();
    if (
      adapter instanceof SwiptIOSDevice &&
      cfg.iosCast.autoLockAfterRun !== false &&
      !this.opts.leaseRepo.getOwner(deviceId)
    ) {
      if (this.opts.isDeviceCasting?.(deviceId)) {
        trace.info("Device is casting; skipping post-run auto-lock");
        return;
      }
      const locked = await adapter.lockIfNeeded().catch(() => false);
      if (locked) {
        trace.act("Auto-locked device after run", "iOS post-run auto-lock enabled");
      }
    }
  }

  async resolveDeviceSession(input: SessionFactoryInput): Promise<AutomationSession> {
    if (this.opts.sessionFactory) {
      return await this.opts.sessionFactory(input);
    }

    const rec = this.getDeviceOrThrow(input.deviceId);
    const cfg = this.opts.configRepo.getConfig();
    let cached = input.forceReconnect ? undefined : this.deviceScreens.get(input.deviceId);
    const currentSlot = this.opts.gateway.getSlot(input.deviceId);

    if (input.forceReconnect) {
      this.deviceScreens.delete(input.deviceId);
    }

    // 缓存有效性必须同时满足「地址未变」与「仍是网关当前登记的 adapter 实例」
    if (
      cached &&
      (cached.transportAddr !== rec.transportAddr || currentSlot?.adapter !== cached.device)
    ) {
      cached = undefined;
    }

    let effectiveAddr = rec.transportAddr;
    if (!cached) {
      let slot = currentSlot;
      const ocrPlatform = rec.platform === "ios" ? "ios" : "android";
      const ocrMode = resolveOcrMode(cfg.ocr, ocrPlatform);
      const needsDeviceOcr = ocrMode === "device" && rec.platform === "android";

      if (input.forceReconnect || !slot || slot.transportAddr !== rec.transportAddr) {
        let adapter: DeviceAdapter;
        try {
          const androidOpts =
            rec.platform === "android" && rec.hardwareSerial
              ? { expectedSerial: rec.hardwareSerial }
              : undefined;
          adapter =
            this.opts.platformAdapter instanceof CompositePlatformAdapter
              ? await this.opts.platformAdapter.connect(
                  rec.deviceId,
                  rec.transportAddr,
                  rec.platform,
                  androidOpts,
                )
              : this.opts.platformAdapter instanceof AndroidPlatformAdapter
                ? await this.opts.platformAdapter.connect(
                    rec.deviceId,
                    rec.transportAddr,
                    androidOpts,
                  )
                : await this.opts.platformAdapter.connect(rec.deviceId, rec.transportAddr);
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          this.opts.onDeviceConnectionError?.(input.deviceId, msg);
          throw error;
        }

        effectiveAddr = adapter.transportAddr || rec.transportAddr;
        if (effectiveAddr !== rec.transportAddr) {
          this.opts.onTransportAddrResolved?.(rec.deviceId, effectiveAddr);
        }

        if (adapter instanceof SwiptIOSDevice) {
          adapter.setOcrEnabled(ocrMode === "device");
        }

        if (!input.skipOcrEnsure && needsDeviceOcr && this.opts.ocrManager) {
          try {
            const reportCfg = this.opts.getAgentReportConfig?.(rec.deviceId, effectiveAddr);
            await this.opts.ocrManager.ensureRunning(rec.deviceId, effectiveAddr, reportCfg);
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            input.trace.error(`On-device OCR startup recovery failed: ${msg}`);
            this.opts.onDeviceConnectionError?.(input.deviceId, msg);
            throw error;
          }
        }

        slot = this.opts.gateway.registerAdapter(adapter);
      } else {
        effectiveAddr = slot.transportAddr || rec.transportAddr;
        if (slot.adapter instanceof SwiptIOSDevice) {
          slot.adapter.setOcrEnabled(ocrMode === "device");
        }
        if (!input.skipOcrEnsure && needsDeviceOcr && this.opts.ocrManager) {
          try {
            const reportCfg = this.opts.getAgentReportConfig?.(rec.deviceId, effectiveAddr);
            await this.opts.ocrManager.ensureRunning(rec.deviceId, effectiveAddr, reportCfg);
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            input.trace.error(`On-device OCR health-check recovery failed: ${msg}`);
            this.opts.onDeviceConnectionError?.(input.deviceId, msg);
            throw error;
          }
        }
      }

      const ocrHost = extractTransportHost(effectiveAddr, effectiveAddr);
      const ocr = createOcrBackend({
        config: cfg.ocr,
        platform: ocrPlatform,
        host: ocrHost,
        deviceBackend:
          slot.adapter instanceof SwiptIOSDevice ? slot.adapter.ocrBackend() : undefined,
        onRestart:
          rec.platform === "android" && this.opts.ocrManager
            ? async () => {
                const latestAddr =
                  this.opts.deviceRepo.getById(rec.deviceId)?.transportAddr ?? effectiveAddr;
                const reportCfg = this.opts.getAgentReportConfig?.(rec.deviceId, latestAddr);
                await this.opts.ocrManager?.restart(rec.deviceId, latestAddr, reportCfg);
                return true;
              }
            : undefined,
      });
      const screen = new ScreenReader(slot.adapter, ocr);
      cached = { transportAddr: effectiveAddr, device: slot.adapter, screen };
      this.deviceScreens.set(input.deviceId, cached);
    }

    const activeRec =
      effectiveAddr === rec.transportAddr ? rec : { ...rec, transportAddr: effectiveAddr };
    if (!input.skipAutoUnlock) {
      try {
        await this.prepareDeviceForRun(activeRec, cached.device, input.trace);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.opts.onDeviceConnectionError?.(input.deviceId, msg);
        throw error;
      }
    }
    this.opts.onDeviceConnectionOk?.(input.deviceId);

    return new AutomationSession({
      deviceId: input.deviceId,
      runId: input.runId,
      device: cached.device,
      screen: cached.screen,
      trace: input.trace,
      control: input.control,
      dryRun: input.dryRun,
      humanLike: new HumanLike({ enabled: true }),
      kv: {
        get: async () => undefined,
        set: async () => {},
        delete: async () => {},
      },
      notifyFn: async (evt) => {
        this.opts.eventBus.emit("notification:emit", {
          ...evt,
          targetKind: "device",
          targetId: input.deviceId,
          runId: input.runId,
          ts: Date.now(),
        });
      },
    });
  }
}
