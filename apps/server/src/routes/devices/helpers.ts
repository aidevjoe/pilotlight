import net from "node:net";
import { type DevicePlatform, type OcrBackend, ValidationError } from "@pilot/contracts";
import {
  AndroidPlatformAdapter,
  CompositePlatformAdapter,
  type DeviceSlot,
  SwiptIOSDevice,
  createOcrBackend,
  resolveOcrMode,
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
  const rec = ctx.deviceRepo.getById(deviceId);
  if (!rec) {
    throw new ValidationError(`Unregistered device: ${deviceId}`);
  }
  let slot = dm.gateway.getSlot(deviceId);
  if (forceReconnect || !slot || slot.transportAddr !== rec.transportAddr) {
    let adapter: Awaited<ReturnType<DeviceModule["platformAdapter"]["connect"]>>;
    try {
      adapter =
        dm.platformAdapter instanceof CompositePlatformAdapter
          ? await dm.platformAdapter.connect(rec.deviceId, rec.transportAddr, rec.platform)
          : await dm.platformAdapter.connect(rec.deviceId, rec.transportAddr);
    } catch (err) {
      dm.reportDeviceConnectionError(deviceId, err);
      throw err;
    }
    slot = dm.gateway.registerAdapter(adapter);
    // 新 adapter 已替换旧连接，DeviceModule 缓存的 device/screen 必须同步作废
    dm.invalidateDeviceCache(deviceId);
    dm.reportDeviceConnectionOk(deviceId);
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
