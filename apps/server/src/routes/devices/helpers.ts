import net from "node:net";
import {
  type DevicePlatform,
  type DeviceScrcpyHealthSnapshot,
  extractDeviceScrcpyOverride,
  type OcrBackend,
  resolveDeviceScrcpyParams,
  ValidationError,
} from "@pilot/contracts";
import {
  AdbCliRunner,
  AndroidPlatformAdapter,
  assertValidAndroidPackageName,
  CompositePlatformAdapter,
  createOcrBackend,
  type DeviceSlot,
  escapeAndroidShellArg,
  OCR_TCP_PORT,
  resolveOcrMode,
  SwiptClient,
  SwiptError,
  SwiptIOSDevice,
  sanitizeSwiptAddress,
} from "@pilot/device-gateway";
import type { ControlPlaneContext } from "../../context.js";
import type { DeviceModule } from "../../device/device-module.js";
import { extractTransportHost } from "../../utils.js";

export const MAX_SWIPT_STREAMS = 16;
export const MAX_LOGCAT_STREAMS = 8;

let activeSwiptStreamCount = 0;
export const activeDeviceStreamCleanups = new Set<() => void>();
export const activeLogcatCleanups = new Set<() => void>();

export function requireDeviceModule(ctx: ControlPlaneContext): DeviceModule {
  if (!ctx.deviceModule) {
    throw new ValidationError("Device module is disabled in headless mode");
  }
  return ctx.deviceModule;
}

export function tryAcquireSwiptStreamSlot(): boolean {
  if (activeSwiptStreamCount >= MAX_SWIPT_STREAMS) {
    return false;
  }
  activeSwiptStreamCount += 1;
  return true;
}

export function releaseSwiptStreamSlot(): void {
  activeSwiptStreamCount = Math.max(0, activeSwiptStreamCount - 1);
}

/** 服务优雅退出时强制回收全部活跃的 Swipt / Logcat 长连接与子进程。 */
export function disposeActiveDeviceStreams(): void {
  for (const cleanup of Array.from(activeDeviceStreamCleanups)) {
    try {
      cleanup();
    } catch {
      // ignore
    }
  }
  activeDeviceStreamCleanups.clear();
  activeLogcatCleanups.clear();
  activeSwiptStreamCount = 0;
}

/** 平台字段只接受 android / ios，避免非法值一路写进 DB 后在适配器侧才炸。 */
export function assertDevicePlatform(value: unknown, fallback: DevicePlatform): DevicePlatform {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (value !== "android" && value !== "ios") {
    throw new ValidationError('Field platform must be "android" or "ios"');
  }
  return value;
}

export function assertFiniteCoord(value: unknown, field: string): number {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) {
    throw new ValidationError(`Coordinate field ${field} must be a valid number`);
  }
  return num;
}

export function resolveAndroidAdapter(
  ctx: ControlPlaneContext,
): AndroidPlatformAdapter | undefined {
  const dm = ctx.deviceModule;
  if (!dm) {
    return undefined;
  }
  if (dm.platformAdapter instanceof AndroidPlatformAdapter) {
    return dm.platformAdapter;
  }
  if (
    dm.platformAdapter instanceof CompositePlatformAdapter &&
    dm.platformAdapter.android instanceof AndroidPlatformAdapter
  ) {
    return dm.platformAdapter.android;
  }
  return undefined;
}

export async function probeTcpEndpoint(
  host: string,
  port: number,
  timeoutMs: number,
): Promise<{ ok: boolean; latencyMs?: number; error?: string }> {
  const started = Date.now();
  return await new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    let settled = false;

    const done = (res: { ok: boolean; latencyMs?: number; error?: string }) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(res);
    };

    const timer = setTimeout(() => {
      done({ ok: false, error: `Connection timed out (${timeoutMs}ms)` });
    }, timeoutMs);

    sock.once("connect", () => {
      done({ ok: true, latencyMs: Math.max(1, Date.now() - started) });
    });

    sock.once("error", (err) => {
      done({ ok: false, error: err.message });
    });
  });
}

export async function resolveSwiptIosDevice(
  ctx: ControlPlaneContext,
  deviceId: string,
): Promise<SwiptIOSDevice> {
  const dm = requireDeviceModule(ctx);
  const rec = ctx.deviceRepo.getById(deviceId);
  if (!rec) {
    throw new ValidationError(`Unregistered device: ${deviceId}`);
  }
  if (rec.platform !== "ios") {
    throw new ValidationError(
      `Device ${deviceId} uses platform ${rec.platform} and does not support Swipt casting`,
    );
  }
  const slot = dm.gateway.getSlot(deviceId);
  if (slot?.adapter instanceof SwiptIOSDevice) {
    return slot.adapter;
  }
  let adapter: Awaited<ReturnType<DeviceModule["platformAdapter"]["connect"]>>;
  try {
    adapter =
      dm.platformAdapter instanceof CompositePlatformAdapter
        ? await dm.platformAdapter.connect(rec.deviceId, rec.transportAddr, "ios")
        : await dm.platformAdapter.connect(rec.deviceId, rec.transportAddr);
  } catch (err) {
    dm.reportDeviceConnectionError(deviceId, err);
    throw err;
  }
  if (!(adapter instanceof SwiptIOSDevice)) {
    throw new ValidationError(`Device ${deviceId} adapter is not SwiptIOSDevice`);
  }
  dm.gateway.registerAdapter(adapter, { ocr: adapter.ocrBackend() });
  dm.invalidateDeviceCache(deviceId);
  dm.reportDeviceConnectionOk(deviceId);
  return adapter;
}

export async function ensureConnectedSlot(
  ctx: ControlPlaneContext,
  deviceId: string,
  forceReconnect = false,
): Promise<{
  rec: NonNullable<ReturnType<ControlPlaneContext["deviceRepo"]["getById"]>>;
  slot: DeviceSlot;
}> {
  const dm = requireDeviceModule(ctx);
  let rec = ctx.deviceRepo.getById(deviceId);
  if (!rec) {
    throw new ValidationError(`Unregistered device: ${deviceId}`);
  }
  let slot = dm.gateway.getSlot(deviceId);
  if (forceReconnect || !slot || slot.transportAddr !== rec.transportAddr) {
    let adapter: Awaited<ReturnType<DeviceModule["platformAdapter"]["connect"]>>;
    try {
      const androidOpts =
        rec.platform === "android" && rec.hardwareSerial
          ? { expectedSerial: rec.hardwareSerial }
          : undefined;
      adapter =
        dm.platformAdapter instanceof CompositePlatformAdapter
          ? await dm.platformAdapter.connect(
              rec.deviceId,
              rec.transportAddr,
              rec.platform,
              androidOpts,
            )
          : dm.platformAdapter instanceof AndroidPlatformAdapter
            ? await dm.platformAdapter.connect(rec.deviceId, rec.transportAddr, androidOpts)
            : await dm.platformAdapter.connect(rec.deviceId, rec.transportAddr);
    } catch (err) {
      dm.reportDeviceConnectionError(deviceId, err);
      throw err;
    }
    if (adapter.transportAddr && adapter.transportAddr !== rec.transportAddr) {
      rec = dm.persistRecoveredTransportAddr(deviceId, adapter.transportAddr) ?? rec;
    }
    slot = dm.gateway.registerAdapter(adapter);
    // 新 adapter 已替换旧连接，DeviceModule 缓存的 device/screen 必须同步作废
    dm.invalidateDeviceCache(deviceId);
    dm.reportDeviceConnectionOk(deviceId);
    if (rec.platform === "android") {
      void dm.backfillHardwareSerialIfMissing(deviceId, rec.transportAddr);
    }
  }
  return { rec, slot };
}

export function resolveDeviceOcrBackend(
  ctx: ControlPlaneContext,
  rec: NonNullable<ReturnType<ControlPlaneContext["deviceRepo"]["getById"]>>,
  slot: DeviceSlot,
): OcrBackend {
  const cfg = ctx.configRepo.getConfig();
  const platform = rec.platform === "ios" ? "ios" : "android";
  const host = extractTransportHost(rec.transportAddr, rec.transportAddr);
  const iosAdapter = slot.adapter instanceof SwiptIOSDevice ? slot.adapter : undefined;
  const mode = resolveOcrMode(cfg.ocr, platform);
  iosAdapter?.setOcrEnabled(mode === "device");
  return createOcrBackend({
    config: cfg.ocr,
    platform,
    host,
    deviceBackend: iosAdapter?.ocrBackend(),
  });
}

export type { DeviceScrcpyHealthSnapshot };

export interface DeviceHealthProbeResult {
  deviceId: string;
  platform: DevicePlatform;
  transportAddr: string;
  adbState: string;
  ocrHost: string;
  ocrPort: number;
  ocrOk: boolean;
  ocrLatencyMs?: number;
  ocrError?: string;
  lease: ReturnType<ControlPlaneContext["leaseRepo"]["getOwner"]> | null;
  scrcpyRunning: boolean;
  scrcpy?: DeviceScrcpyHealthSnapshot;
}

/**
 * 统一的设备健康探针（供 REST `GET /api/devices/:id/health` 与 MCP `pilot_device_diagnose` 共用）。
 */
export async function probeDeviceHealth(
  ctx: ControlPlaneContext,
  deviceId: string,
): Promise<DeviceHealthProbeResult> {
  const dm = requireDeviceModule(ctx);
  const rec = ctx.deviceRepo.getById(deviceId);
  if (!rec) {
    throw new ValidationError(`Unregistered device: ${deviceId}`);
  }
  if (rec.platform === "ios") {
    const started = Date.now();
    let iosState: "online" | "offline" | "unauthorized" = "offline";
    let iosError: string | undefined;
    try {
      await new SwiptClient({ serial: rec.transportAddr, timeoutMs: 2_000 }).getInfo();
      iosState = "online";
    } catch (err) {
      if (err instanceof SwiptError && err.code === "SWIPT_UNAUTHORIZED") {
        iosState = "unauthorized";
      }
      iosError = err instanceof Error ? err.message : String(err);
    }
    if (iosState === "online") {
      dm.reportDeviceConnectionOk(deviceId);
    } else {
      dm.reportDeviceConnectionError(
        deviceId,
        iosError || `Swipt API unreachable: ${sanitizeSwiptAddress(rec.transportAddr)}`,
      );
    }
    return {
      deviceId,
      platform: "ios",
      transportAddr: sanitizeSwiptAddress(rec.transportAddr),
      adbState: iosState,
      ocrHost: "swipt-vision",
      ocrPort: 0,
      ocrOk: iosState === "online",
      ocrLatencyMs: Math.max(1, Date.now() - started),
      ocrError: iosError,
      lease: ctx.leaseRepo.getOwner(deviceId) ?? null,
      scrcpyRunning: false,
    };
  }

  let activeRec = rec;
  const androidAdapter = resolveAndroidAdapter(ctx);
  let adbState = await (androidAdapter
    ? androidAdapter.scanAdbDevices()
    : dm.platformAdapter.scanDevices()
  )
    .then((list) => {
      const st = list.find((d) => d.transportAddr === activeRec.transportAddr)?.state;
      return !st || st === "discovered" ? "offline" : st;
    })
    .catch(() => "unknown" as const);

  if (adbState === "offline" && androidAdapter) {
    const recovered = await dm.recoverDeviceAddress(deviceId, { allowMdns: true });
    if (recovered.ok && recovered.record) {
      activeRec = recovered.record;
      adbState = "online";
    }
  }

  const host = extractTransportHost(activeRec.transportAddr, activeRec.transportAddr);
  const ocrProbe = await probeTcpEndpoint(host, OCR_TCP_PORT, 2_000);
  if (adbState === "online") {
    dm.reportDeviceConnectionOk(deviceId);
    void dm.backfillHardwareSerialIfMissing(deviceId, activeRec.transportAddr);
  } else if (adbState === "unauthorized") {
    dm.reportDeviceConnectionError(
      deviceId,
      `Device is unauthorized for ADB debugging; tap Allow on the phone (${activeRec.transportAddr})`,
    );
  } else if (adbState === "offline") {
    dm.reportDeviceConnectionError(deviceId, `ADB device offline (${activeRec.transportAddr})`);
  }

  const baseScrcpy = ctx.configRepo.getConfig().scrcpy;
  const scrcpyOverride = extractDeviceScrcpyOverride(activeRec.metadata);
  const resolvedScrcpy = resolveDeviceScrcpyParams(baseScrcpy, scrcpyOverride);
  const policySnap = dm.getPolicySnapshot(deviceId);
  const channelDiag = dm.scrcpyHub.getChannelDiagnostics(deviceId);

  return {
    deviceId,
    platform: "android",
    transportAddr: activeRec.transportAddr,
    adbState,
    ocrHost: host,
    ocrPort: OCR_TCP_PORT,
    ocrOk: ocrProbe.ok,
    ocrLatencyMs: ocrProbe.latencyMs,
    ocrError: ocrProbe.error,
    lease: ctx.leaseRepo.getOwner(deviceId) ?? null,
    scrcpyRunning: channelDiag.running,
    scrcpy: {
      running: channelDiag.running,
      params: {
        source: scrcpyOverride ? "override" : "global",
        maxSize: resolvedScrcpy.maxSize,
        maxFps: resolvedScrcpy.maxFps,
        videoBitRate: resolvedScrcpy.videoBitRate,
        iFrameInterval: resolvedScrcpy.iFrameInterval,
        videoCodec: resolvedScrcpy.videoCodec,
        ...(resolvedScrcpy.newDisplay ? { newDisplay: resolvedScrcpy.newDisplay } : {}),
      },
      policy: {
        mode: policySnap.mode,
        wantConnect: policySnap.wantConnect,
        reason: policySnap.reason,
        holds: policySnap.holds,
        releaseAt: policySnap.releaseAt,
      },
      channel: channelDiag,
    },
  };
}

/**
 * 统一的 Android 端侧 OCR 拉起/重启入口（供 REST `POST /api/devices/:id/ocr/ensure` 与 MCP `pilot_device_diagnose` 共用）。
 */
export async function ensureDeviceOcr(
  ctx: ControlPlaneContext,
  deviceId: string,
  options?: { forceRestart?: boolean },
): Promise<{
  ok: true;
  deviceId: string;
  host: string;
  port: number;
  restarted: boolean;
  sha256: string;
}> {
  const dm = requireDeviceModule(ctx);
  const rec = ctx.deviceRepo.getById(deviceId);
  if (!rec) {
    throw new ValidationError(`Unregistered device: ${deviceId}`);
  }
  if (rec.platform !== "android") {
    throw new ValidationError(
      `Device ${deviceId} uses platform ${rec.platform}; on-device OCR recovery is not applicable`,
    );
  }
  const recovered = await dm.recoverDeviceAddress(deviceId, { allowMdns: true }).catch(() => null);
  const activeAddr =
    recovered?.ok && recovered.record ? recovered.record.transportAddr : rec.transportAddr;
  const reportConfig = dm.buildAgentReportConfig(rec.deviceId, activeAddr);
  const restarted = Boolean(options?.forceRestart);
  const host = restarted
    ? await dm.ocrManager.restart(rec.deviceId, activeAddr, reportConfig)
    : await dm.ocrManager.ensureRunning(rec.deviceId, activeAddr, reportConfig);
  const sha256 = await dm.ocrManager.localSha256().catch(() => "");
  return {
    ok: true,
    deviceId,
    host,
    port: dm.ocrManager.tcpPort,
    restarted,
    sha256,
  };
}

/**
 * 强停设备上的指定应用（Android `am force-stop`，iOS 明确提示平台限制）。
 */
export async function stopDeviceApp(
  ctx: ControlPlaneContext,
  deviceId: string,
  packageName: string,
): Promise<void> {
  const rec = ctx.deviceRepo.getById(deviceId);
  if (!rec) {
    throw new ValidationError(`Unregistered device: ${deviceId}`);
  }
  if (rec.platform !== "android") {
    throw new ValidationError(
      `Force-stopping apps is only supported on Android devices (device ${deviceId} is ${rec.platform})`,
    );
  }
  const safePkg = assertValidAndroidPackageName(packageName);
  const res = await new AdbCliRunner().run(
    ["-s", rec.transportAddr, "shell", `am force-stop ${escapeAndroidShellArg(safePkg)}`],
    8_000,
  );
  if (res.exitCode !== 0) {
    throw new Error(res.stderr.trim() || `am force-stop exited with code ${res.exitCode}`);
  }
}

/**
 * 唤醒设备屏幕（iOS Swipt 解锁唤醒；Android 幂等发送 KEYCODE_WAKEUP 并在投屏运行中点亮显示）。
 */
export async function wakeDeviceScreen(
  ctx: ControlPlaneContext,
  deviceId: string,
): Promise<Record<string, unknown>> {
  const dm = requireDeviceModule(ctx);
  const rec = ctx.deviceRepo.getById(deviceId);
  if (!rec) {
    throw new ValidationError(`Unregistered device: ${deviceId}`);
  }
  if (rec.platform === "ios") {
    const iosDevice = await resolveSwiptIosDevice(ctx, deviceId);
    iosDevice.setManualLocked(false);
    const unlocked = await iosDevice.ensureUnlocked();
    return {
      ok: unlocked.unlocked,
      deviceId,
      platform: "ios",
      ...unlocked,
    };
  }
  const res = await new AdbCliRunner().run(
    ["-s", rec.transportAddr, "shell", "input", "keyevent", "224"],
    5_000,
  );
  if (res.exitCode !== 0) {
    throw new Error(res.stderr.trim() || `KEYCODE_WAKEUP failed with code ${res.exitCode}`);
  }
  let scrcpyDisplayOn: boolean | undefined;
  if (dm.scrcpyHub.isStreamRunning(deviceId)) {
    await dm.scrcpyHub
      .setDeviceDisplayPower(deviceId, true)
      .then(() => {
        scrcpyDisplayOn = true;
      })
      .catch(() => {
        scrcpyDisplayOn = false;
      });
  }
  return {
    ok: true,
    deviceId,
    platform: "android",
    ...(scrcpyDisplayOn !== undefined ? { scrcpyDisplayOn } : {}),
  };
}
