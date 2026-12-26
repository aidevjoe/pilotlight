import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { networkInterfaces } from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import {
  type AppConfig,
  type DeviceRecord,
  extractDeviceScrcpyCapabilities,
  extractDeviceScrcpyOverride,
  isVirtualDisplayHiddenForDevice,
  MIN_VIRTUAL_DISPLAY_ANDROID_SDK,
  normalizeAppLocale,
  type PlatformAdapter,
  resolveDeviceScrcpyParams,
} from "@pilot/contracts";
import type { TypedEventBus } from "@pilot/core";
import {
  type AgentReportConfig,
  AndroidPlatformAdapter,
  CompositePlatformAdapter,
  DeviceGateway,
  OcrServiceManager,
  probeTcpPort,
  resolveOcrMode,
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
import type { ApprovalManager } from "../execution/approval-manager.js";
import type { RunArtifactStore } from "../execution/artifact-store.js";
import { DeviceSessionManager } from "../execution/device-session.js";
import { HumanInterventionManager } from "../execution/intervention-manager.js";
import { DeviceTargetRuntime } from "../execution/runtime/device-runtime.js";
import type { SessionFactory } from "../execution/types.js";
import {
  type PolicyTaskTime,
  ScrcpyPolicyController,
  type ScrcpyPolicySnapshot,
} from "../realtime/scrcpy-policy.js";
import {
  type ScrcpyClientFactory,
  ScrcpyStreamHub,
  WS_CLOSE_POLICY_DISABLED,
} from "../realtime/ws-scrcpy.js";
import { disposeActiveDeviceStreams } from "../routes/devices.js";
import { extractTransportHost } from "../utils.js";

export type DeviceConnectionStatus = "unknown" | "online" | "error";

export interface DeviceConnectionState {
  status: DeviceConnectionStatus;
  lastError?: string;
  updatedAt: number;
  consecutiveFailures: number;
  nextRetryAt?: number;
}

export interface RecoverDeviceAddressResult {
  ok: boolean;
  record?: DeviceRecord;
  changed?: boolean;
  error?: string;
}

export interface ReportedPortResult {
  ok: boolean;
  updated: boolean;
  transportAddr?: string;
  error?: string;
}

/** 离线/异常设备后台自动重试的指数退避阶梯：1m -> 2m -> 5m -> 15m 封顶。 */
const DEVICE_BACKOFF_STEPS_MS = [60_000, 120_000, 300_000, 900_000] as const;
/** 端侧 android-agent 后台拉起失败的指数退避：2m -> 5m -> 15m。 */
const AGENT_HEAL_BACKOFF_MS = [120_000, 300_000, 900_000] as const;
const WATCHDOG_INTERVAL_MS = 60_000;
const WATCHDOG_INITIAL_DELAY_MS = 3_000;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isPrivateLanIpv4(ip: string): boolean {
  const m = IPV4_RE.exec(ip);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function pickReachableServerIpv4(targetHost: string): string | undefined {
  const host = targetHost.trim();
  if (host === "127.0.0.1" || host === "localhost") {
    return "127.0.0.1";
  }
  const candidates: string[] = [];
  const nets = networkInterfaces();
  for (const entries of Object.values(nets)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === "IPv4" && !entry.internal && entry.address) {
        candidates.push(entry.address);
      }
    }
  }
  if (candidates.length === 0) {
    return undefined;
  }
  const targetMatch = IPV4_RE.exec(host);
  if (targetMatch) {
    const prefix24 = `${targetMatch[1]}.${targetMatch[2]}.${targetMatch[3]}.`;
    const same24 = candidates.find((ip) => ip.startsWith(prefix24));
    if (same24) return same24;
    const prefix16 = `${targetMatch[1]}.${targetMatch[2]}.`;
    const same16 = candidates.find((ip) => ip.startsWith(prefix16));
    if (same16) return same16;
  }
  const nonDockerPrivate = candidates.find(
    (ip) => isPrivateLanIpv4(ip) && !ip.startsWith("172.17."),
  );
  if (nonDockerPrivate) return nonDockerPrivate;
  const anyPrivate = candidates.find((ip) => isPrivateLanIpv4(ip));
  return anyPrivate ?? candidates[0];
}

export interface DeviceModuleOptions {
  assetsDir: string;
  runtimeDir?: string;
  platformAdapter?: PlatformAdapter;
  scrcpyClientFactory?: ScrcpyClientFactory;
  sessionFactory?: SessionFactory;
  deviceRepo: DeviceRepository;
  leaseRepo: LeaseRepository;
  configRepo: ConfigRepository;
  scheduleRepo: ScheduleRepository;
  patrolRepo: PatrolRepository;
  runRepo: RunRepository;
  artifactStore?: RunArtifactStore;
  eventBus: TypedEventBus;
  approvalManager?: ApprovalManager;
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
  private readonly recoveringDevices = new Map<string, Promise<RecoverDeviceAddressResult>>();
  private readonly serialBackfillInFlight = new Set<string>();
  private readonly agentHealState = new Map<
    string,
    { lastCheckAt: number; nextAttemptAt: number; failures: number }
  >();
  private readonly androidAdapter?: AndroidPlatformAdapter;
  private boundServerPort?: number;
  private agentSecret?: string;
  private watchdogInitialTimer?: NodeJS.Timeout;
  private watchdogTimer?: NodeJS.Timeout;
  private watchdogRunning = false;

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
          serverPath: path.join(opts.assetsDir, "scrcpy-server"),
          maxSize: resolved.maxSize,
          maxFps: resolved.maxFps,
          videoBitRate: resolved.videoBitRate,
          iFrameInterval: resolved.iFrameInterval,
          videoCodec: resolved.videoCodec,
          newDisplay: resolved.newDisplay,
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
            newDisplay: resolved.newDisplay,
          };
        },
        canAcceptUpgrade: (deviceId) => {
          // mode === "off" 放行至 addSubscriber 发送 policy_off + ws.close(4003)，让浏览器识别业务拒连码并停止重连
          const rec = opts.deviceRepo.getById(deviceId);
          if (rec) {
            if (!rec.enabled) {
              return { allowed: false, status: 403, reason: "Device Disabled" };
            }
            if (rec.platform !== "android") {
              return { allowed: false, status: 400, reason: "Scrcpy Only Supported On Android" };
            }
            return { allowed: true };
          }
          if (!opts.scrcpyClientFactory) {
            return { allowed: false, status: 404, reason: "Device Not Found" };
          }
          return { allowed: true };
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
        prepareDeviceConnection: async (deviceId) => {
          const res = await this.recoverDeviceAddress(deviceId, { allowMdns: true });
          return res.ok;
        },
        isVirtualDisplayKnownUnsupported: (deviceId) =>
          isVirtualDisplayHiddenForDevice(opts.deviceRepo.getById(deviceId)?.metadata),
        verifyVirtualDisplaySupport: async (deviceId) => {
          const rec = opts.deviceRepo.getById(deviceId);
          if (rec?.platform !== "android" || !this.androidAdapter) {
            return null;
          }
          return await this.androidAdapter.probeScrcpyVirtualDisplaySupport(rec.transportAddr);
        },
        onVirtualDisplaySupportResolved: (deviceId, supported) => {
          this.updateDeviceScrcpyCapabilities(deviceId, { virtualDisplaySupported: supported });
        },
        onStreamReady: (deviceId) => {
          this.reportDeviceConnectionOk(deviceId);
          const rec = opts.deviceRepo.getById(deviceId);
          if (rec?.platform === "android") {
            void this.backfillHardwareSerialIfMissing(deviceId, rec.transportAddr);
          }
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
      artifactStore: opts.artifactStore,
      gateway: this.gateway,
      platformAdapter: this.platformAdapter,
      ocrManager: this.ocrManager,
      eventBus: opts.eventBus,
      sessionFactory: opts.sessionFactory,
      isDeviceCasting: (deviceId) => this.isDeviceCasting(deviceId),
      exportFailureClip: (deviceId) => this.scrcpyHub.exportRecentClip(deviceId),
      onDeviceConnectionOk: (deviceId) => this.reportDeviceConnectionOk(deviceId),
      onDeviceConnectionError: (deviceId, message) =>
        this.reportDeviceConnectionError(deviceId, message),
      onTransportAddrResolved: (deviceId, newAddr) => {
        this.persistRecoveredTransportAddr(deviceId, newAddr);
      },
      getAgentReportConfig: (deviceId, transportAddr) =>
        this.buildAgentReportConfig(deviceId, transportAddr),
    });

    this.interventions = new HumanInterventionManager(
      opts.deviceRepo,
      opts.eventBus,
      () => normalizeAppLocale(opts.configRepo.getConfig().console?.locale),
      () => opts.configRepo.getConfig().console?.publicBaseUrl?.trim() || undefined,
    );

    this.runtime = new DeviceTargetRuntime({
      deviceRepo: opts.deviceRepo,
      leaseRepo: opts.leaseRepo,
      configRepo: opts.configRepo,
      eventBus: opts.eventBus,
      deviceSessions: this.deviceSessions,
      interventions: this.interventions,
      approvalManager: opts.approvalManager,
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

  setServerListenPort(port: number): void {
    if (Number.isInteger(port) && port > 0 && port <= 65535) {
      this.boundServerPort = port;
    }
  }

  private getAgentSecret(): string {
    if (this.agentSecret) {
      return this.agentSecret;
    }
    const dir = this.opts.runtimeDir?.trim();
    if (dir) {
      const secretPath = path.join(dir, ".agent-secret");
      try {
        const existing = readFileSync(secretPath, "utf8").trim();
        if (existing.length >= 32) {
          this.agentSecret = existing;
          return existing;
        }
      } catch {
        // 文件不存在时自动生成
      }
      const generated = randomBytes(32).toString("hex");
      try {
        mkdirSync(dir, { recursive: true });
        writeFileSync(secretPath, `${generated}\n`, { mode: 0o600 });
      } catch {
        // 无法落盘时回退进程内密钥
      }
      this.agentSecret = generated;
      return generated;
    }
    this.agentSecret = randomBytes(32).toString("hex");
    return this.agentSecret;
  }

  getAgentReportToken(deviceId: string): string {
    return createHmac("sha256", this.getAgentSecret()).update(deviceId).digest("hex");
  }

  verifyAgentReportToken(deviceId: string, token: string): boolean {
    const provided = token.trim();
    if (!deviceId || !provided) {
      return false;
    }
    const expected = this.getAgentReportToken(deviceId);
    const a = Buffer.from(provided, "utf8");
    const b = Buffer.from(expected, "utf8");
    return a.length === b.length && timingSafeEqual(a, b);
  }

  buildAgentReportConfig(
    deviceId: string,
    targetTransportAddr?: string,
  ): AgentReportConfig | undefined {
    const port = this.boundServerPort;
    if (!port) {
      return undefined;
    }
    const addr = targetTransportAddr ?? this.opts.deviceRepo.getById(deviceId)?.transportAddr ?? "";
    const targetHost = extractTransportHost(addr, addr);
    const serverIp = pickReachableServerIpv4(targetHost);
    if (!serverIp) {
      return undefined;
    }
    return {
      reportUrl: `http://${serverIp}:${port}/api/agent/report-port`,
      deviceId,
      token: this.getAgentReportToken(deviceId),
    };
  }

  /**
   * 将恢复出的最新设备传输地址（以及可选硬件序列号）持久化到 SQLite，
   * 并清理旧连接槽与缓存，同时通过 SSE 通知前端刷新。
   */
  persistRecoveredTransportAddr(
    deviceId: string,
    newAddr: string,
    probedSerial?: string,
  ): DeviceRecord | undefined {
    const rec = this.opts.deviceRepo.getById(deviceId);
    if (!rec) {
      return undefined;
    }
    const normalized = newAddr.trim();
    let updated = rec;
    let changed = false;

    if (normalized && normalized !== rec.transportAddr) {
      updated = this.opts.deviceRepo.updateTransportAddr(deviceId, normalized) ?? rec;
      changed = true;
      this.deviceSessions.invalidateDeviceCache(deviceId);
      const staleSlot = this.gateway.getSlot(deviceId);
      if (staleSlot && staleSlot.transportAddr !== normalized) {
        void this.gateway.unregister(deviceId).catch(() => {});
      }
      console.log(
        `[device:${deviceId}] Auto-updated transport address: ${rec.transportAddr} -> ${normalized}`,
      );
    }

    const serial = probedSerial?.trim();
    if (serial && !updated.hardwareSerial) {
      updated = this.opts.deviceRepo.upsert({
        deviceId: updated.deviceId,
        platform: updated.platform,
        name: updated.name,
        hardwareSerial: serial,
        transportAddr: updated.transportAddr,
        aliases: updated.aliases,
        enabled: updated.enabled,
        metadata: updated.metadata,
        lastSeenAt: Date.now(),
      });
      changed = true;
    }

    if (changed) {
      this.opts.eventBus.emit("device:updated", { deviceId, status: "idle" });
    }
    return updated;
  }

  updateDeviceScrcpyCapabilities(
    deviceId: string,
    patch: { androidSdk?: number; virtualDisplaySupported?: boolean },
  ): void {
    const rec = this.opts.deviceRepo.getById(deviceId);
    if (!rec) {
      return;
    }
    const prev = extractDeviceScrcpyCapabilities(rec.metadata) ?? {};
    const next = { ...prev };
    if (patch.androidSdk !== undefined) {
      if (prev.androidSdk !== undefined && prev.androidSdk !== patch.androidSdk) {
        delete next.virtualDisplaySupported;
      }
      next.androidSdk = patch.androidSdk;
      if (patch.androidSdk < MIN_VIRTUAL_DISPLAY_ANDROID_SDK) {
        next.virtualDisplaySupported = false;
      }
    }
    if (patch.virtualDisplaySupported !== undefined) {
      next.virtualDisplaySupported = patch.virtualDisplaySupported;
    }
    if (
      next.androidSdk === prev.androidSdk &&
      next.virtualDisplaySupported === prev.virtualDisplaySupported
    ) {
      return;
    }
    this.opts.deviceRepo.upsert({
      deviceId: rec.deviceId,
      platform: rec.platform,
      name: rec.name,
      hardwareSerial: rec.hardwareSerial,
      transportAddr: rec.transportAddr,
      aliases: rec.aliases,
      enabled: rec.enabled,
      metadata: {
        ...(rec.metadata ?? {}),
        scrcpyCapabilities: next,
      },
      lastSeenAt: rec.lastSeenAt,
    });
    this.opts.eventBus.emit("device:updated", { deviceId, status: "idle" });
  }

  async backfillHardwareSerialIfMissing(deviceId: string, transportAddr: string): Promise<void> {
    if (!this.androidAdapter || this.serialBackfillInFlight.has(deviceId)) {
      return;
    }
    const rec = this.opts.deviceRepo.getById(deviceId);
    if (rec?.platform !== "android") {
      return;
    }
    const needSerial = !rec.hardwareSerial;
    const needSdk = extractDeviceScrcpyCapabilities(rec.metadata)?.androidSdk === undefined;
    if (!needSerial && !needSdk) {
      return;
    }
    this.serialBackfillInFlight.add(deviceId);
    try {
      const [serial, androidSdk] = await Promise.all([
        needSerial ? this.androidAdapter.probeStableKey(transportAddr).catch(() => "") : "",
        needSdk ? this.androidAdapter.probeAndroidSdk(transportAddr).catch(() => null) : null,
      ]);
      if (serial) {
        // 重新读取最新记录，避免异步探测期间并发 Push/恢复的新地址被旧值覆盖
        const latest = this.opts.deviceRepo.getById(deviceId);
        if (latest && !latest.hardwareSerial) {
          this.persistRecoveredTransportAddr(deviceId, latest.transportAddr, serial);
        }
      }
      if (androidSdk !== null) {
        this.updateDeviceScrcpyCapabilities(deviceId, { androidSdk });
      }
    } finally {
      this.serialBackfillInFlight.delete(deviceId);
    }
  }

  /**
   * 统一的 Android 设备端口漂移自愈入口（并发去重）：
   * 依次通过当前端口、18082/18080 上报接口、同机在线 ADB 通道与局域网 mDNS 恢复连接，
   * 成功发现新地址时自动回写数据库并刷新状态。
   */
  async recoverDeviceAddress(
    deviceId: string,
    options?: { allowMdns?: boolean },
  ): Promise<RecoverDeviceAddressResult> {
    const existing = this.recoveringDevices.get(deviceId);
    if (existing) {
      return await existing;
    }
    const promise = (async (): Promise<RecoverDeviceAddressResult> => {
      const rec = this.opts.deviceRepo.getById(deviceId);
      if (!rec) {
        return { ok: false, error: `Unregistered device: ${deviceId}` };
      }
      if (rec.platform !== "android" || !this.androidAdapter) {
        return { ok: false, record: rec, error: "Android adapter unavailable" };
      }
      try {
        const resolved = await this.androidAdapter.ensureConnected(rec.transportAddr, {
          expectedSerial: rec.hardwareSerial,
          allowMdns: options?.allowMdns ?? true,
        });
        const changed = resolved.transportAddr !== rec.transportAddr;
        const updated = this.persistRecoveredTransportAddr(deviceId, resolved.transportAddr) ?? rec;
        this.reportDeviceConnectionOk(deviceId);
        void this.backfillHardwareSerialIfMissing(deviceId, updated.transportAddr);
        return { ok: true, record: updated, changed };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        return { ok: false, record: rec, error };
      }
    })();

    this.recoveringDevices.set(deviceId, promise);
    try {
      return await promise;
    } finally {
      this.recoveringDevices.delete(deviceId);
    }
  }

  /**
   * 处理端侧 android-agent 主动推送上报的新无线调试端口：
   * 实测验证 ADB 在线且硬件序列号匹配后，自动更新数据库并按需重连 Scrcpy。
   */
  async handleReportedAndroidPort(
    deviceId: string,
    input: { port: number; candidateHosts: string[] },
  ): Promise<ReportedPortResult> {
    const rec = this.opts.deviceRepo.getById(deviceId);
    if (rec?.platform !== "android" || !rec.enabled) {
      return { ok: false, updated: false, error: `Active Android device not found: ${deviceId}` };
    }
    if (!this.androidAdapter) {
      return { ok: false, updated: false, error: "Android adapter unavailable" };
    }

    const candidates = Array.from(
      new Set(
        input.candidateHosts
          .map((h) => h.trim())
          .filter(Boolean)
          .map((h) => `${h}:${input.port}`),
      ),
    );
    if (candidates.length === 0) {
      return { ok: false, updated: false, error: "No valid candidate host provided" };
    }

    // 幂等快路径：上报的地址与库内一致且当前已在线，直接确认不重复打 ADB
    const connState = this.deviceConnectionStates.get(deviceId);
    if (candidates.includes(rec.transportAddr) && connState?.status === "online") {
      return { ok: true, updated: false, transportAddr: rec.transportAddr };
    }

    let lastError = "Reported ADB port could not be verified online";
    for (const candidate of candidates) {
      const verified = await this.androidAdapter.verifyCandidateAddress(
        candidate,
        rec.hardwareSerial,
      );
      if (!verified.ok) {
        lastError =
          verified.serial && rec.hardwareSerial && verified.serial !== rec.hardwareSerial
            ? "Hardware serial mismatch on reported address"
            : `ADB verification failed for ${candidate} (state: ${verified.state})`;
        continue;
      }
      const changed = candidate !== rec.transportAddr;
      const updated = this.persistRecoveredTransportAddr(deviceId, candidate, verified.serial);
      this.reportDeviceConnectionOk(deviceId);
      if (changed) {
        if (this.scrcpyHub.isStreamRunning(deviceId)) {
          void this.scrcpyHub
            .restartDeviceStream(deviceId, { resetFallback: true })
            .catch(() => {});
        } else if (this.scrcpyHub.getViewerCount(deviceId) > 0) {
          void this.scrcpyHub.ensureDeviceStream(deviceId).catch(() => {});
        }
        this.getPolicy(deviceId).evaluate();
      }
      return {
        ok: true,
        updated: changed,
        transportAddr: updated?.transportAddr ?? candidate,
      };
    }

    return { ok: false, updated: false, error: lastError };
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
    this.agentHealState.delete(deviceId);
    this.ocrManager.invalidateDevice(deviceId);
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
      const scanned = this.androidAdapter
        ? await this.androidAdapter.scanAdbDevices()
        : await this.platformAdapter.scanDevices();
      const found = scanned.find((d) => d.transportAddr === rec.transportAddr);
      if (found?.state === "online") {
        this.reportDeviceConnectionOk(deviceId);
        void this.backfillHardwareSerialIfMissing(deviceId, rec.transportAddr);
        return { ok: true };
      }
      if (this.androidAdapter) {
        const recovered = await this.recoverDeviceAddress(deviceId, { allowMdns: true });
        if (recovered.ok) {
          return { ok: true };
        }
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

  /** 纯只读获取策略快照，供健康探针与诊断接口使用，避免懒创建控制器与定时器产生副作用。 */
  getPolicySnapshot(deviceId: string): ScrcpyPolicySnapshot {
    const existing = this.policies.get(deviceId);
    if (existing) {
      return existing.getSnapshot();
    }
    const mode = this.opts.configRepo.getConfig().scrcpy.mode;
    const rec = this.opts.deviceRepo.getById(deviceId);
    const now = Date.now();
    if (!rec?.enabled || rec.platform !== "android") {
      return {
        deviceId,
        mode,
        wantConnect: false,
        reason:
          rec && !rec.enabled
            ? "Device is disabled"
            : "Scrcpy casting is only supported on Android devices",
        holds: [],
        releaseAt: 0,
        decidedAt: now,
      };
    }
    if (mode === "off") {
      return {
        deviceId,
        mode,
        wantConnect: false,
        reason: "Casting policy is disabled (off)",
        holds: [],
        releaseAt: 0,
        decidedAt: now,
      };
    }
    if (mode === "resident") {
      return {
        deviceId,
        mode,
        wantConnect: true,
        reason: "Resident casting mode (resident)",
        holds: [{ key: "resident", reason: "Resident mode" }],
        releaseAt: 0,
        decidedAt: now,
      };
    }
    return {
      deviceId,
      mode,
      wantConnect: false,
      reason: "Idle standby (on_demand)",
      holds: [],
      releaseAt: 0,
      decidedAt: now,
    };
  }

  getPolicy(deviceId: string): ScrcpyPolicyController {
    let controller = this.policies.get(deviceId);
    if (!controller) {
      const cfg = this.opts.configRepo.getConfig();
      let cachedDeviceVer = -1;
      let cachedSupported = false;
      const isPolicySupported = () => {
        const ver = this.opts.deviceRepo.getChangeVersion?.();
        if (ver !== undefined && ver === cachedDeviceVer) {
          return cachedSupported;
        }
        const rec = this.opts.deviceRepo.getById(deviceId);
        const supported = Boolean(rec?.enabled && rec.platform === "android");
        if (ver !== undefined) {
          cachedDeviceVer = ver;
          cachedSupported = supported;
        }
        return supported;
      };

      let cachedScheduleVer = -1;
      let cachedPatrolVer = -1;
      let cachedTimes: PolicyTaskTime[] = [];
      const getScheduledTimes = (): PolicyTaskTime[] => {
        const scheduleVer = this.opts.scheduleRepo.getChangeVersion?.();
        const patrolVer = this.opts.patrolRepo.getChangeVersion?.();
        if (
          scheduleVer !== undefined &&
          patrolVer !== undefined &&
          scheduleVer === cachedScheduleVer &&
          patrolVer === cachedPatrolVer
        ) {
          return cachedTimes;
        }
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
        if (scheduleVer !== undefined && patrolVer !== undefined) {
          cachedScheduleVer = scheduleVer;
          cachedPatrolVer = patrolVer;
          cachedTimes = times;
        }
        return times;
      };

      controller = new ScrcpyPolicyController({
        deviceId,
        config: cfg.scrcpy,
        supported: isPolicySupported,
        hasActiveLease: () => Boolean(this.opts.leaseRepo.getOwner(deviceId)),
        getViewerCount: () => this.scrcpyHub.getViewerCount(deviceId),
        getScheduledTimes,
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
    this.startWatchdog();
  }

  private startWatchdog(): void {
    if (this.watchdogTimer || this.watchdogInitialTimer || !this.androidAdapter) {
      return;
    }
    this.watchdogInitialTimer = setTimeout(() => {
      this.watchdogInitialTimer = undefined;
      void this.runSelfHealTick();
    }, WATCHDOG_INITIAL_DELAY_MS);
    this.watchdogInitialTimer.unref?.();

    this.watchdogTimer = setInterval(() => {
      void this.runSelfHealTick();
    }, WATCHDOG_INTERVAL_MS);
    this.watchdogTimer.unref?.();
  }

  private stopWatchdog(): void {
    if (this.watchdogInitialTimer) {
      clearTimeout(this.watchdogInitialTimer);
      this.watchdogInitialTimer = undefined;
    }
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = undefined;
    }
  }

  /**
   * 后台设备自愈巡检（公开以便测试直接触发）：
   * 1. 对已启用但离线/端口漂移的 Android 设备，按退避窗口自动发现新端口并更新数据库；
   * 2. 对在线的 Android 设备，定期检测端侧 android-agent (:18081) 是否存活，被系统杀掉时自动重拉并下发 Push 配置。
   */
  async runSelfHealTick(): Promise<void> {
    if (this.watchdogRunning || !this.androidAdapter) {
      return;
    }
    this.watchdogRunning = true;
    try {
      const devices = this.opts.deviceRepo
        .list({ enabledOnly: true })
        .filter((d) => d.platform === "android");
      if (devices.length === 0) {
        return;
      }

      const scanned = await this.androidAdapter.scanAdbDevices().catch(() => []);
      const onlineAddrs = new Set(
        scanned.filter((d) => d.state === "online").map((d) => d.transportAddr),
      );
      const ocrMode = resolveOcrMode(this.opts.configRepo.getConfig().ocr, "android");
      const now = Date.now();

      for (const dev of devices) {
        // 正在执行自动化任务时跳过，避免干扰任务租约
        if (this.opts.leaseRepo.getOwner(dev.deviceId)) {
          continue;
        }

        let activeAddr = dev.transportAddr;
        let isOnline = onlineAddrs.has(activeAddr);

        if (!isOnline) {
          const conn = this.deviceConnectionStates.get(dev.deviceId);
          if (conn?.status === "error" && conn.nextRetryAt && now < conn.nextRetryAt) {
            continue;
          }
          const recovered = await this.recoverDeviceAddress(dev.deviceId, { allowMdns: true });
          if (recovered.ok && recovered.record) {
            isOnline = true;
            activeAddr = recovered.record.transportAddr;
            this.getPolicy(dev.deviceId).evaluate();
            if (recovered.changed && this.scrcpyHub.getViewerCount(dev.deviceId) > 0) {
              void this.scrcpyHub.ensureDeviceStream(dev.deviceId).catch(() => {});
            }
          } else {
            this.reportDeviceConnectionError(
              dev.deviceId,
              recovered.error ?? `ADB device offline (${dev.transportAddr})`,
            );
            continue;
          }
        } else {
          this.reportDeviceConnectionOk(dev.deviceId);
          void this.backfillHardwareSerialIfMissing(dev.deviceId, activeAddr);
        }

        if (!isOnline || ocrMode !== "device") {
          continue;
        }

        const healState = this.agentHealState.get(dev.deviceId);
        if (healState && healState.nextAttemptAt > now) {
          continue;
        }

        const host = extractTransportHost(activeAddr, "");
        if (!host) {
          continue;
        }
        const reportConfig = this.buildAgentReportConfig(dev.deviceId, activeAddr);
        const agentAlive = await probeTcpPort(host, this.ocrManager.tcpPort, 800);
        if (!agentAlive) {
          try {
            await this.ocrManager.ensureRunning(dev.deviceId, activeAddr, reportConfig);
            this.agentHealState.set(dev.deviceId, {
              lastCheckAt: Date.now(),
              nextAttemptAt: 0,
              failures: 0,
            });
            console.log(
              `[device:${dev.deviceId}] Auto-restarted on-device android-agent on ${host}`,
            );
          } catch (err) {
            const failures = (healState?.failures ?? 0) + 1;
            const backoffMs =
              AGENT_HEAL_BACKOFF_MS[Math.min(failures - 1, AGENT_HEAL_BACKOFF_MS.length - 1)] ??
              900_000;
            this.agentHealState.set(dev.deviceId, {
              lastCheckAt: Date.now(),
              nextAttemptAt: Date.now() + backoffMs,
              failures,
            });
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(`[device:${dev.deviceId}] Auto-restart android-agent failed: ${msg}`);
          }
        } else {
          // 端侧进程存活时，确保 Push 上报配置已热同步（仅首次或地址变更后同步一次）
          if (reportConfig) {
            await this.ocrManager
              .ensureRunning(dev.deviceId, activeAddr, reportConfig)
              .catch(() => {});
          }
          this.agentHealState.set(dev.deviceId, {
            lastCheckAt: Date.now(),
            nextAttemptAt: 0,
            failures: 0,
          });
        }
      }
    } finally {
      this.watchdogRunning = false;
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
      this.scrcpyHub.closeAllSubscribers(
        WS_CLOSE_POLICY_DISABLED,
        "Casting policy disabled",
        "policy_off",
      );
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
    this.stopWatchdog();
    this.disposeAllPolicies();
    disposeActiveDeviceStreams();
    await this.scrcpyHub.close();
    await this.gateway.disposeAll();
  }
}
