import fs from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import net from "node:net";
import path from "node:path";
import { type DevicePlatform, type OcrBackend, ValidationError } from "@pilot/contracts";
import { ScreenReader, parseUiHierarchy } from "@pilot/core";
import {
  type AdbLogcatLevel,
  AndroidPlatformAdapter,
  CompositePlatformAdapter,
  type DeviceSlot,
  OCR_TCP_PORT,
  SwiptClient,
  SwiptIOSDevice,
  adbClearLogcat,
  adbGetForegroundInfo,
  adbGetPidOfPackage,
  adbInstallApk,
  adbPushFile,
  createOcrBackend,
  parseLogcatLine,
  resolveOcrMode,
  spawnAdbLogcat,
} from "@pilot/device-gateway";
import { matchTemplateImage } from "@pilot/script-runner";
import type { ScriptPermission } from "@pilot/script-sdk";
import type { ControlPlaneContext } from "../context.js";
import {
  applySecurityHeaders,
  assertOptionalBooleanField,
  assertOptionalStringField,
  assertStringField,
  readJsonBody,
  safeDecodeURIComponent,
  sendJson,
  writeRequestBodyToTempFile,
} from "../http-utils.js";
import { removeDeviceFromAllScriptTargets } from "../scripts/script-entries.js";
import { toScreenNode } from "../scripts/session-device-handle.js";

const MAX_SWIPT_STREAMS = 16;
const MAX_LOGCAT_STREAMS = 8;

let activeSwiptStreamCount = 0;
const activeDeviceStreamCleanups = new Set<() => void>();
const activeLogcatCleanups = new Set<() => void>();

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
}

/** 平台字段只接受 android / ios，避免非法值一路写进 DB 后在适配器侧才炸。 */
function assertDevicePlatform(value: unknown, fallback: DevicePlatform): DevicePlatform {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (value !== "android" && value !== "ios") {
    throw new ValidationError('Field platform must be "android" or "ios"');
  }
  return value;
}

function assertFiniteCoord(value: unknown, field: string): number {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) {
    throw new ValidationError(`Coordinate field ${field} must be a valid number`);
  }
  return num;
}

async function probeTcpEndpoint(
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

async function resolveSwiptIosDevice(
  ctx: ControlPlaneContext,
  deviceId: string,
): Promise<SwiptIOSDevice> {
  const rec = ctx.deviceRepo.getById(deviceId);
  if (!rec) {
    throw new ValidationError(`Unregistered device: ${deviceId}`);
  }
  if (rec.platform !== "ios") {
    throw new ValidationError(
      `Device ${deviceId} uses platform ${rec.platform} and does not support Swipt casting`,
    );
  }
  const slot = ctx.gateway.getSlot(deviceId);
  if (slot?.adapter instanceof SwiptIOSDevice) {
    return slot.adapter;
  }
  let adapter: Awaited<ReturnType<ControlPlaneContext["platformAdapter"]["connect"]>>;
  try {
    adapter =
      ctx.platformAdapter instanceof CompositePlatformAdapter
        ? await ctx.platformAdapter.connect(rec.deviceId, rec.transportAddr, "ios")
        : await ctx.platformAdapter.connect(rec.deviceId, rec.transportAddr);
  } catch (err) {
    ctx.reportDeviceConnectionError(deviceId, err);
    throw err;
  }
  if (!(adapter instanceof SwiptIOSDevice)) {
    throw new ValidationError(`Device ${deviceId} adapter is not SwiptIOSDevice`);
  }
  ctx.gateway.registerAdapter(adapter, { ocr: adapter.ocrBackend() });
  ctx.runManager.invalidateDeviceCache(deviceId);
  ctx.reportDeviceConnectionOk(deviceId);
  return adapter;
}

async function ensureConnectedSlot(
  ctx: ControlPlaneContext,
  deviceId: string,
  forceReconnect = false,
): Promise<{
  rec: NonNullable<ReturnType<ControlPlaneContext["deviceRepo"]["getById"]>>;
  slot: DeviceSlot;
}> {
  const rec = ctx.deviceRepo.getById(deviceId);
  if (!rec) {
    throw new ValidationError(`Unregistered device: ${deviceId}`);
  }
  let slot = ctx.gateway.getSlot(deviceId);
  if (forceReconnect || !slot || slot.transportAddr !== rec.transportAddr) {
    let adapter: Awaited<ReturnType<ControlPlaneContext["platformAdapter"]["connect"]>>;
    try {
      adapter =
        ctx.platformAdapter instanceof CompositePlatformAdapter
          ? await ctx.platformAdapter.connect(rec.deviceId, rec.transportAddr, rec.platform)
          : await ctx.platformAdapter.connect(rec.deviceId, rec.transportAddr);
    } catch (err) {
      ctx.reportDeviceConnectionError(deviceId, err);
      throw err;
    }
    slot = ctx.gateway.registerAdapter(adapter);
    // 新 adapter 已替换旧连接，RunManager 缓存的 device/screen 必须同步作废
    ctx.runManager.invalidateDeviceCache(deviceId);
    ctx.reportDeviceConnectionOk(deviceId);
  }
  return { rec, slot };
}

function resolveDeviceOcrBackend(
  ctx: ControlPlaneContext,
  rec: NonNullable<ReturnType<ControlPlaneContext["deviceRepo"]["getById"]>>,
  slot: DeviceSlot,
): OcrBackend {
  const cfg = ctx.configRepo.getConfig();
  const platform = rec.platform === "ios" ? "ios" : "android";
  const host = rec.transportAddr.includes(":")
    ? (rec.transportAddr.split(":")[0] ?? "127.0.0.1")
    : rec.transportAddr;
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

export async function routeDeviceRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/api/devices") {
    const devices = ctx.deviceRepo.list();
    const leases = new Map(ctx.leaseRepo.listActive().map((l) => [l.deviceId, l]));
    sendJson(res, 200, {
      items: devices.map((d) => {
        const conn = ctx.getDeviceConnectionState(d.deviceId);
        return {
          ...d,
          lease: leases.get(d.deviceId) ?? null,
          scrcpyRunning: ctx.scrcpyHub.isStreamRunning(d.deviceId),
          scrcpyViewers: ctx.scrcpyHub.getViewerCount(d.deviceId),
          connectionStatus: conn?.status ?? "unknown",
          lastError: conn?.status === "error" ? conn.lastError : undefined,
          lastErrorAt: conn?.status === "error" ? conn.updatedAt : undefined,
          nextRetryAt: conn?.status === "error" ? conn.nextRetryAt : undefined,
          consecutiveFailures: conn?.status === "error" ? conn.consecutiveFailures : undefined,
        };
      }),
      slots: ctx.gateway.listSlots(),
    });
    return true;
  }

  const resolveAndroidAdapter = (): AndroidPlatformAdapter | undefined =>
    ctx.platformAdapter instanceof AndroidPlatformAdapter
      ? ctx.platformAdapter
      : ctx.platformAdapter instanceof CompositePlatformAdapter &&
          ctx.platformAdapter.android instanceof AndroidPlatformAdapter
        ? ctx.platformAdapter.android
        : undefined;

  if (method === "GET" && pathname === "/api/devices/scan") {
    const scanned = await ctx.platformAdapter.scanDevices();
    sendJson(res, 200, {
      items: scanned.map((dev) => {
        const modelMatch = /model:([^\s]+)/.exec(dev.info);
        const suggestedName = modelMatch?.[1]
          ? modelMatch[1].replaceAll("_", " ")
          : dev.transportAddr;
        return {
          ...dev,
          suggestedName,
          resolvedDeviceId: ctx.deviceRepo.resolveDeviceId(dev.transportAddr) ?? null,
        };
      }),
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/devices/probe") {
    const started = Date.now();
    const body = await readJsonBody<Record<string, unknown>>(req);
    const platform = assertDevicePlatform(body.platform, "android");
    const transportAddr = assertStringField(body.transportAddr, "transportAddr", 256).trim();
    if (platform === "ios") {
      try {
        const info = await new SwiptClient({ serial: transportAddr, timeoutMs: 3_000 }).getInfo();
        const suggestedName = info?.name?.trim() || undefined;
        sendJson(res, 200, {
          ok: true,
          platform: "ios",
          state: "online",
          resolvedAddr: transportAddr,
          suggestedName,
          latencyMs: Math.max(1, Date.now() - started),
          message: suggestedName
            ? `Connected (${suggestedName})`
            : "Connected; Swipt service is online",
        });
      } catch (err) {
        sendJson(res, 200, {
          ok: false,
          platform: "ios",
          state: "offline",
          resolvedAddr: transportAddr,
          latencyMs: Math.max(1, Date.now() - started),
          message:
            err instanceof Error ? err.message : `Swipt service unreachable (${transportAddr})`,
        });
      }
      return true;
    }
    const androidAdapter = resolveAndroidAdapter();
    if (androidAdapter) {
      const result = await androidAdapter.probeDevice(transportAddr);
      sendJson(res, 200, {
        ...result,
        platform: "android",
        latencyMs: Math.max(1, Date.now() - started),
      });
      return true;
    }
    const scanned = await ctx.platformAdapter.scanDevices().catch(() => []);
    const found = scanned.find((d) => d.transportAddr === transportAddr);
    const state = found?.state ?? "offline";
    const modelMatch = found ? /model:([^\s]+)/.exec(found.info) : null;
    const suggestedName = modelMatch?.[1] ? modelMatch[1].replaceAll("_", " ") : undefined;
    sendJson(res, 200, {
      ok: state === "online",
      platform: "android",
      state,
      resolvedAddr: transportAddr,
      suggestedName,
      latencyMs: Math.max(1, Date.now() - started),
      message:
        state === "online"
          ? "Connected; device is online"
          : state === "unauthorized"
            ? "Debugging connection initiated; tap Allow on the phone (check Always allow from this computer)"
            : `Connection failed (state: ${state})`,
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/devices/pair") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const pairAddr = assertStringField(body.pairAddr, "pairAddr", 256).trim();
    const pairingCode = assertStringField(body.pairingCode, "pairingCode", 32).trim();
    const androidAdapter = resolveAndroidAdapter();
    if (!androidAdapter) {
      throw new ValidationError(
        "Android ADB adapter is not enabled in this environment; cannot perform wireless pairing",
      );
    }
    const result = await androidAdapter.pairDevice(pairAddr, pairingCode);
    sendJson(res, 200, result);
    return true;
  }

  // 一控多群控同步：将主控机产生的归一化手势并发广播到多台目标设备（自动按各设备分辨率映射）
  if (method === "POST" && pathname === "/api/devices/broadcast-gesture") {
    const body = await readJsonBody<{
      targetDeviceIds?: unknown;
      gesture?: {
        kind?: string;
        nx?: number;
        ny?: number;
        nx2?: number;
        ny2?: number;
        durationMs?: number;
        text?: string;
      };
    }>(req);
    const rawTargets = Array.isArray(body.targetDeviceIds) ? body.targetDeviceIds : [];
    const targetDeviceIds = Array.from(
      new Set(
        rawTargets
          .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
          .map((v) => v.trim()),
      ),
    ).slice(0, 32);
    if (targetDeviceIds.length === 0) {
      throw new ValidationError("targetDeviceIds cannot be empty");
    }
    const gesture = body.gesture;
    if (!gesture || typeof gesture !== "object" || typeof gesture.kind !== "string") {
      throw new ValidationError("Missing valid gesture parameter");
    }
    const clamp01 = (n: unknown) => Math.max(0, Math.min(1, Number(n ?? 0) || 0));

    const results = await Promise.all(
      targetDeviceIds.map(async (deviceId) => {
        try {
          ctx.markDeviceCastActivity(deviceId);
          const { slot } = await ensureConnectedSlot(ctx, deviceId);
          const size = await slot.adapter.getDisplaySize();
          const w = Math.max(1, size.width);
          const h = Math.max(1, size.height);
          const ts = Date.now();
          if (gesture.kind === "tap") {
            const nx = clamp01(gesture.nx);
            const ny = clamp01(gesture.ny);
            const x = Math.round(nx * w);
            const y = Math.round(ny * h);
            await slot.adapter.click(x, y);
            ctx.eventBus.emit("device:action", {
              deviceId,
              kind: "click",
              nx,
              ny,
              label: "Broadcast tap",
              ts,
            });
          } else if (gesture.kind === "swipe") {
            const nx1 = clamp01(gesture.nx);
            const ny1 = clamp01(gesture.ny);
            const nx2 = clamp01(gesture.nx2);
            const ny2 = clamp01(gesture.ny2);
            const x1 = Math.round(nx1 * w);
            const y1 = Math.round(ny1 * h);
            const x2 = Math.round(nx2 * w);
            const y2 = Math.round(ny2 * h);
            const durMs = Math.max(60, Math.min(2500, Number(gesture.durationMs ?? 300) || 300));
            await slot.adapter.swipe(x1, y1, x2, y2, durMs / 1000);
            ctx.eventBus.emit("device:action", {
              deviceId,
              kind: "swipe",
              nx: nx1,
              ny: ny1,
              nx2,
              ny2,
              durationMs: durMs,
              label: "Broadcast swipe",
              ts,
            });
          } else if (gesture.kind === "back") {
            await slot.adapter.back();
            ctx.eventBus.emit("device:action", {
              deviceId,
              kind: "back",
              label: "Broadcast back",
              ts,
            });
          } else if (gesture.kind === "home") {
            await slot.adapter.pressKey("home");
            ctx.eventBus.emit("device:action", {
              deviceId,
              kind: "home",
              label: "Broadcast home",
              ts,
            });
          } else if (gesture.kind === "input_text") {
            const text = typeof gesture.text === "string" ? gesture.text : "";
            if (text) {
              await slot.adapter.inputText(text);
              ctx.eventBus.emit("device:action", {
                deviceId,
                kind: "input_text",
                label: "Broadcast text input",
                ts,
              });
            }
          } else {
            throw new ValidationError(`Unsupported broadcast gesture kind: ${gesture.kind}`);
          }
          return { deviceId, ok: true };
        } catch (err) {
          return {
            deviceId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }),
    );
    sendJson(res, 200, { ok: true, results });
    return true;
  }

  if (method === "POST" && pathname === "/api/devices") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const deviceId = assertStringField(body.deviceId, "deviceId", 128);
    const transportAddr = assertStringField(body.transportAddr, "transportAddr", 256);
    const saved = ctx.deviceRepo.upsert({
      deviceId,
      platform: assertDevicePlatform(body.platform, "android"),
      name: assertOptionalStringField(body.name, "name", 128) || deviceId,
      transportAddr,
      hardwareSerial: assertOptionalStringField(body.hardwareSerial, "hardwareSerial", 128),
      enabled: assertOptionalBooleanField(body.enabled, "enabled") ?? true,
    });
    if (saved.enabled && saved.platform === "android") {
      ctx.getPolicy(saved.deviceId).evaluate();
    } else {
      ctx.disposePolicy(saved.deviceId);
    }
    sendJson(res, 200, { item: saved });
    return true;
  }

  if (method === "PUT" && pathname.startsWith("/api/devices/")) {
    const deviceId = safeDecodeURIComponent(pathname.slice("/api/devices/".length)).trim();
    if (!deviceId || deviceId.includes("/")) {
      throw new ValidationError("Invalid device ID");
    }
    const existing = ctx.deviceRepo.getById(deviceId);
    if (!existing) {
      throw new ValidationError(`Unregistered device: ${deviceId}`);
    }
    const body = await readJsonBody<Record<string, unknown>>(req);
    const saved = ctx.deviceRepo.upsert({
      deviceId,
      platform:
        body.platform === undefined
          ? existing.platform
          : assertDevicePlatform(body.platform, existing.platform),
      name: assertOptionalStringField(body.name, "name", 128) || existing.name,
      transportAddr:
        assertOptionalStringField(body.transportAddr, "transportAddr", 256) ||
        existing.transportAddr,
      hardwareSerial:
        body.hardwareSerial === undefined
          ? existing.hardwareSerial
          : (assertOptionalStringField(body.hardwareSerial, "hardwareSerial", 128) ?? ""),
      enabled: assertOptionalBooleanField(body.enabled, "enabled") ?? existing.enabled,
    });
    if (saved.transportAddr !== existing.transportAddr) {
      ctx.clearDeviceConnectionState(deviceId);
    }
    if (!saved.enabled) {
      ctx.runManager.clearDeviceQueue(deviceId, "Device disabled; queued runs cancelled");
    }
    if (saved.enabled && saved.platform === "android") {
      ctx.getPolicy(saved.deviceId).evaluate();
    } else {
      ctx.disposePolicy(saved.deviceId);
    }
    sendJson(res, 200, { item: saved });
    return true;
  }

  const healthMatch = /^\/api\/devices\/([^/]+)\/health$/.exec(pathname);
  if (method === "GET" && healthMatch?.[1]) {
    const deviceId = safeDecodeURIComponent(healthMatch[1]).trim();
    const rec = ctx.deviceRepo.getById(deviceId);
    if (!rec) {
      throw new ValidationError(`Unregistered device: ${deviceId}`);
    }
    if (rec.platform === "ios") {
      const started = Date.now();
      let iosState: "online" | "offline" = "offline";
      let iosError: string | undefined;
      try {
        const scanned = await ctx.platformAdapter.scanDevices();
        const found = scanned.find(
          (d) => d.platform === "ios" && d.transportAddr === rec.transportAddr,
        );
        if (found) {
          iosState = found.state === "online" ? "online" : "offline";
        } else {
          await new SwiptClient({ serial: rec.transportAddr, timeoutMs: 2_000 }).getInfo();
          iosState = "online";
        }
      } catch (err) {
        iosError = err instanceof Error ? err.message : String(err);
      }
      if (iosState === "online") {
        ctx.reportDeviceConnectionOk(deviceId);
      } else {
        ctx.reportDeviceConnectionError(
          deviceId,
          iosError || `Swipt API unreachable: ${rec.transportAddr}`,
        );
      }
      sendJson(res, 200, {
        deviceId,
        platform: "ios",
        transportAddr: rec.transportAddr,
        adbState: iosState,
        ocrHost: "swipt-vision",
        ocrPort: 0,
        ocrOk: iosState === "online",
        ocrLatencyMs: Math.max(1, Date.now() - started),
        ocrError: iosError,
        lease: ctx.leaseRepo.getOwner(deviceId) ?? null,
        scrcpyRunning: false,
      });
      return true;
    }

    const cfg = ctx.configRepo.getConfig();
    const host = rec.transportAddr.includes(":")
      ? (rec.transportAddr.split(":")[0] ?? "127.0.0.1")
      : rec.transportAddr;

    const [adbState, ocrProbe] = await Promise.all([
      ctx.platformAdapter
        .scanDevices()
        .then((list) => list.find((d) => d.transportAddr === rec.transportAddr)?.state ?? "offline")
        .catch(() => "unknown" as const),
      probeTcpEndpoint(host, OCR_TCP_PORT, 2_000),
    ]);
    if (adbState === "online") {
      ctx.reportDeviceConnectionOk(deviceId);
    } else if (adbState === "unauthorized") {
      ctx.reportDeviceConnectionError(
        deviceId,
        `Device is unauthorized for ADB debugging; tap Allow on the phone (${rec.transportAddr})`,
      );
    } else if (adbState === "offline") {
      ctx.reportDeviceConnectionError(deviceId, `ADB device offline (${rec.transportAddr})`);
    }

    sendJson(res, 200, {
      deviceId,
      platform: "android",
      transportAddr: rec.transportAddr,
      adbState,
      ocrHost: host,
      ocrPort: OCR_TCP_PORT,
      ocrOk: ocrProbe.ok,
      ocrLatencyMs: ocrProbe.latencyMs,
      ocrError: ocrProbe.error,
      lease: ctx.leaseRepo.getOwner(deviceId) ?? null,
      scrcpyRunning: ctx.scrcpyHub.isStreamRunning(deviceId),
    });
    return true;
  }

  if (method === "DELETE" && pathname.startsWith("/api/devices/")) {
    const deviceId = safeDecodeURIComponent(pathname.slice("/api/devices/".length)).trim();
    if (!deviceId || deviceId.includes("/")) {
      throw new ValidationError("Invalid device ID");
    }
    ctx.runManager.stopDeviceRuns(deviceId, "Device removed; active runs aborted");
    ctx.runManager.clearDeviceQueue(deviceId, "Device removed; queued runs cancelled");
    ctx.patrolRepo.deleteByDevice(deviceId);
    ctx.scheduleRepo.deleteStatesForDevice(deviceId);
    removeDeviceFromAllScriptTargets(ctx.kvRepo, deviceId);
    ctx.disposePolicy(deviceId);
    const deleted = ctx.deviceRepo.delete(deviceId);
    await ctx.gateway.unregister(deviceId);
    ctx.runManager.invalidateDeviceCache(deviceId);
    ctx.clearDeviceConnectionState(deviceId);
    sendJson(res, 200, { deleted, deviceId });
    return true;
  }

  if (method === "GET" && pathname === "/api/leases") {
    const deviceId = url.searchParams.get("deviceId")?.trim();
    if (deviceId) {
      const owner = ctx.leaseRepo.getOwner(deviceId);
      sendJson(res, 200, { items: owner ? [owner] : [] });
      return true;
    }
    sendJson(res, 200, { items: ctx.leaseRepo.listActive() });
    return true;
  }

  const ocrEnsureMatch = /^\/api\/devices\/([^/]+)\/ocr\/ensure$/.exec(pathname);
  if (method === "POST" && ocrEnsureMatch?.[1]) {
    const deviceId = safeDecodeURIComponent(ocrEnsureMatch[1]).trim();
    const rec = ctx.deviceRepo.getById(deviceId);
    if (!rec) {
      throw new ValidationError(`Unregistered device: ${deviceId}`);
    }
    if (rec.platform !== "android") {
      throw new ValidationError(
        `Device ${deviceId} uses platform ${rec.platform}; on-device OCR recovery is not applicable`,
      );
    }
    const body = await readJsonBody<{ forceRestart?: boolean }>(req).catch(() => ({
      forceRestart: false,
    }));
    const restarted = Boolean(body.forceRestart);
    const host = restarted
      ? await ctx.ocrManager.restart(rec.deviceId, rec.transportAddr)
      : await ctx.ocrManager.ensureRunning(rec.deviceId, rec.transportAddr);
    const sha256 = await ctx.ocrManager.localSha256().catch(() => "");
    sendJson(res, 200, {
      ok: true,
      deviceId,
      host,
      port: ctx.ocrManager.tcpPort,
      restarted,
      sha256,
    });
    return true;
  }

  const scrcpyScreenMatch = /^\/api\/devices\/([^/]+)\/scrcpy\/screen$/.exec(pathname);
  if (method === "POST" && scrcpyScreenMatch?.[1]) {
    const deviceId = safeDecodeURIComponent(scrcpyScreenMatch[1]).trim();
    const rec = ctx.deviceRepo.getById(deviceId);
    if (!rec) {
      throw new ValidationError(`Unregistered device: ${deviceId}`);
    }
    const body = await readJsonBody<{ on?: boolean }>(req);
    try {
      const summary = await ctx.scrcpyHub.setDeviceDisplayPower(deviceId, Boolean(body.on));
      sendJson(res, 200, { ok: true, deviceId, ...summary });
    } catch (err) {
      sendJson(res, 409, {
        error: "SCRCPY_NOT_RUNNING",
        message: err instanceof Error ? err.message : String(err),
      });
    }
    return true;
  }

  const scrcpyScreenStateMatch = /^\/api\/devices\/([^/]+)\/scrcpy\/screen-state$/.exec(pathname);
  if (method === "GET" && scrcpyScreenStateMatch?.[1]) {
    const deviceId = safeDecodeURIComponent(scrcpyScreenStateMatch[1]).trim();
    const rec = ctx.deviceRepo.getById(deviceId);
    if (!rec) {
      throw new ValidationError(`Unregistered device: ${deviceId}`);
    }
    const guardSummary = ctx.scrcpyHub.getScreenSummary(deviceId);
    const androidAdapter =
      ctx.platformAdapter instanceof AndroidPlatformAdapter
        ? ctx.platformAdapter
        : ctx.platformAdapter instanceof CompositePlatformAdapter &&
            ctx.platformAdapter.android instanceof AndroidPlatformAdapter
          ? ctx.platformAdapter.android
          : undefined;
    if (rec.platform === "android" && androidAdapter) {
      const state = await androidAdapter.readPowerState(rec.transportAddr);
      sendJson(res, 200, {
        supported: true,
        deviceId,
        ...guardSummary,
        ...state,
      });
      return true;
    }
    sendJson(res, 200, { supported: false, deviceId, ...guardSummary });
    return true;
  }

  const deviceSwiptStateMatch = /^\/api\/devices\/([^/]+)\/swipt\/state$/.exec(pathname);
  if (method === "GET" && deviceSwiptStateMatch?.[1]) {
    const deviceId = safeDecodeURIComponent(deviceSwiptStateMatch[1]).trim();
    const iosDevice = await resolveSwiptIosDevice(ctx, deviceId);
    const force = url.searchParams.get("force") === "1";
    try {
      const state = await iosDevice.readPowerState({ force });
      ctx.reportDeviceConnectionOk(deviceId);
      sendJson(res, 200, { supported: true, deviceId, ...state });
    } catch (err) {
      ctx.reportDeviceConnectionError(deviceId, err);
      sendJson(res, 200, {
        supported: true,
        deviceId,
        screenOn: false,
        locked: true,
        isAwake: false,
        manualLocked: iosDevice.isManualLocked(),
        updatedAt: Date.now(),
      });
    }
    return true;
  }

  const deviceSwiptPowerMatch = /^\/api\/devices\/([^/]+)\/swipt\/(unlock|lock)$/.exec(pathname);
  if (method === "POST" && deviceSwiptPowerMatch?.[1] && deviceSwiptPowerMatch[2]) {
    const action = deviceSwiptPowerMatch[2] as "unlock" | "lock";
    const deviceId = safeDecodeURIComponent(deviceSwiptPowerMatch[1]).trim();
    const iosDevice = await resolveSwiptIosDevice(ctx, deviceId);
    if (action === "unlock") {
      iosDevice.setManualLocked(false);
      const result = await iosDevice.ensureUnlocked();
      sendJson(res, 200, {
        ok: result.unlocked,
        deviceId,
        ...result,
        manualLocked: iosDevice.isManualLocked(),
        isAwake: result.unlocked,
      });
    } else {
      iosDevice.setManualLocked(true);
      const locked = await iosDevice.lockIfNeeded();
      iosDevice.setManualLocked(true);
      sendJson(res, 200, {
        ok: true,
        deviceId,
        locked,
        manualLocked: true,
        isAwake: false,
      });
    }
    return true;
  }

  const deviceSwiptMatch = /^\/api\/devices\/([^/]+)\/swipt\/(frame|stream|input)$/.exec(pathname);
  if (deviceSwiptMatch) {
    if (ctx.configRepo.getConfig().iosCast.mode === "off") {
      sendJson(res, 409, {
        error: "IOS_CAST_OFF",
        message: "iOS casting is disabled; enable it in Settings",
      });
      return true;
    }
    const action = deviceSwiptMatch[2] as "frame" | "stream" | "input";
    let requestedId = safeDecodeURIComponent(deviceSwiptMatch[1] ?? "").trim();
    if (!requestedId) {
      const firstIos = ctx.deviceRepo.list().find((d) => d.platform === "ios");
      requestedId = firstIos?.deviceId ?? "";
    }
    if (!requestedId) {
      throw new ValidationError("No available iOS device found");
    }
    const iosDevice = await resolveSwiptIosDevice(ctx, requestedId);

    if (method === "GET" && action === "frame") {
      ctx.markDeviceCastActivity(requestedId);
      const autoUnlock =
        ctx.configRepo.getConfig().iosCast.autoUnlock !== false && !iosDevice.isManualLocked();
      let frame: Uint8Array;
      try {
        frame = await iosDevice.screenshotFrame({ autoUnlock });
      } catch (err) {
        if (autoUnlock && !iosDevice.isManualLocked()) {
          const resUnlock = await iosDevice.ensureUnlocked().catch(() => ({
            wasLocked: false,
            unlocked: false,
          }));
          if (resUnlock.wasLocked && resUnlock.unlocked) {
            frame = await iosDevice.screenshotFrame({ autoUnlock: false });
          } else {
            ctx.reportDeviceConnectionError(requestedId, err);
            throw err;
          }
        } else {
          ctx.reportDeviceConnectionError(requestedId, err);
          throw err;
        }
      }
      ctx.reportDeviceConnectionOk(requestedId);
      const isJpeg = frame[0] === 0xff && frame[1] === 0xd8;
      res.statusCode = 200;
      applySecurityHeaders(res);
      res.setHeader("Content-Type", isJpeg ? "image/jpeg" : "image/png");
      res.setHeader("Cache-Control", "no-store");
      res.end(Buffer.from(frame));
      return true;
    }

    if (method === "GET" && action === "stream") {
      if (activeSwiptStreamCount >= MAX_SWIPT_STREAMS) {
        sendJson(res, 429, {
          error: "TOO_MANY_STREAMS",
          message: `iOS live stream limit reached (${MAX_SWIPT_STREAMS}); close other tabs and retry`,
        });
        return true;
      }
      activeSwiptStreamCount += 1;
      let released = false;
      const releaseCast = ctx.beginDeviceCastStream(requestedId);
      let closed = false;
      const closeStream = () => {
        closed = true;
        if (!released) {
          released = true;
          activeSwiptStreamCount = Math.max(0, activeSwiptStreamCount - 1);
          activeDeviceStreamCleanups.delete(closeStream);
          releaseCast();
        }
        if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
      };
      activeDeviceStreamCleanups.add(closeStream);
      req.on("close", closeStream);
      res.on("close", closeStream);
      try {
        if (
          ctx.configRepo.getConfig().iosCast.autoUnlock !== false &&
          !iosDevice.isManualLocked()
        ) {
          await iosDevice.ensureUnlocked().catch(() => undefined);
        }
        if (closed || res.destroyed || res.writableEnded) {
          return true;
        }
        const boundary = "pilotlight-swipt-frame";
        res.statusCode = 200;
        applySecurityHeaders(res);
        res.setHeader("Content-Type", `multipart/x-mixed-replace; boundary=${boundary}`);
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Accel-Buffering", "no");
        const intervalRaw = Number(url.searchParams.get("intervalMs") ?? 250) || 250;
        const intervalMs = Math.max(80, Math.min(5000, intervalRaw));
        while (!closed && !res.destroyed && !res.writableEnded) {
          try {
            ctx.markDeviceCastActivity(requestedId);
            const autoUnlock =
              ctx.configRepo.getConfig().iosCast.autoUnlock !== false &&
              !iosDevice.isManualLocked();
            let frame: Uint8Array;
            try {
              frame = await iosDevice.screenshotFrame({ autoUnlock });
            } catch (frameErr) {
              if (autoUnlock && !iosDevice.isManualLocked()) {
                const resUnlock = await iosDevice.ensureUnlocked().catch(() => ({
                  wasLocked: false,
                  unlocked: false,
                }));
                if (resUnlock.wasLocked && resUnlock.unlocked) {
                  frame = await iosDevice.screenshotFrame({ autoUnlock: false });
                } else {
                  throw frameErr;
                }
              } else {
                throw frameErr;
              }
            }
            if (closed || res.destroyed || res.writableEnded) {
              break;
            }
            const isJpeg = frame[0] === 0xff && frame[1] === 0xd8;
            const mime = isJpeg ? "image/jpeg" : "image/png";
            ctx.reportDeviceConnectionOk(requestedId);
            const header = `--${boundary}\r\nContent-Type: ${mime}\r\nContent-Length: ${frame.byteLength}\r\n\r\n`;
            const ok1 = res.write(header);
            const ok2 = res.write(Buffer.from(frame));
            const ok3 = res.write("\r\n");
            if (!ok1 || !ok2 || !ok3) {
              await new Promise<void>((resolve) => {
                const onDone = () => {
                  res.off("drain", onDone);
                  res.off("close", onDone);
                  resolve();
                };
                res.once("drain", onDone);
                res.once("close", onDone);
              });
            }
          } catch (streamErr) {
            ctx.reportDeviceConnectionError(requestedId, streamErr);
            break;
          }
          if (closed || res.destroyed || res.writableEnded) {
            break;
          }
          await new Promise((r) => setTimeout(r, intervalMs));
        }
      } finally {
        closeStream();
      }
      return true;
    }

    if (method === "POST" && action === "input") {
      ctx.markDeviceCastActivity(requestedId);
      const body = await readJsonBody<{
        kind?: string;
        x?: number;
        y?: number;
        x1?: number;
        y1?: number;
        x2?: number;
        y2?: number;
        duration?: number;
        text?: string;
      }>(req);
      const kind = assertOptionalStringField(body.kind, "kind", 16) ?? "tap";
      if (kind === "tap") {
        await iosDevice.click(assertFiniteCoord(body.x, "x"), assertFiniteCoord(body.y, "y"));
      } else if (kind === "swipe") {
        const dur = Math.max(0.05, Math.min(2.0, Number(body.duration ?? 0.3) || 0.3));
        await iosDevice.swipe(
          assertFiniteCoord(body.x1, "x1"),
          assertFiniteCoord(body.y1, "y1"),
          assertFiniteCoord(body.x2, "x2"),
          assertFiniteCoord(body.y2, "y2"),
          dur,
        );
      } else if (kind === "back") {
        await iosDevice.back();
      } else if (kind === "text") {
        await iosDevice.inputText(
          typeof body.text === "string" ? body.text : String(body.text ?? ""),
        );
      } else {
        throw new ValidationError(`Unsupported Swipt cast action: ${kind}`);
      }
      sendJson(res, 200, { ok: true, kind });
      return true;
    }
  }

  const scrcpyMatch = /^\/api\/devices\/([^/]+)\/scrcpy\/(status|hold|release)$/.exec(pathname);
  if (scrcpyMatch?.[1] && scrcpyMatch[2]) {
    const deviceId = safeDecodeURIComponent(scrcpyMatch[1]);
    const action = scrcpyMatch[2];
    const policy = ctx.getPolicy(deviceId);
    if (method === "GET" && action === "status") {
      sendJson(res, 200, {
        ...policy.evaluate(),
        running: ctx.scrcpyHub.isStreamRunning(deviceId),
        viewers: ctx.scrcpyHub.getViewerCount(deviceId),
      });
      return true;
    }
    if (method === "POST" && action === "hold") {
      const body = await readJsonBody<{ ttlSeconds?: number }>(req);
      sendJson(res, 200, policy.acquireManualHold(body.ttlSeconds));
      return true;
    }
    if (method === "POST" && action === "release") {
      sendJson(res, 200, policy.releaseManualHold());
      return true;
    }
  }

  const deviceConnectMatch = /^\/api\/devices\/([^/]+)\/connect$/.exec(pathname);
  if (method === "POST" && deviceConnectMatch?.[1]) {
    const deviceId = safeDecodeURIComponent(deviceConnectMatch[1]).trim();
    const { rec, slot } = await ensureConnectedSlot(ctx, deviceId, true);
    sendJson(res, 200, {
      ok: true,
      deviceId,
      platform: rec.platform,
      transportAddr: slot.adapter.transportAddr,
    });
    return true;
  }

  const deviceShotMatch = /^\/api\/devices\/([^/]+)\/screenshot$/.exec(pathname);
  if ((method === "POST" || method === "GET") && deviceShotMatch?.[1]) {
    const deviceId = safeDecodeURIComponent(deviceShotMatch[1]).trim();
    ctx.markDeviceCastActivity(deviceId);
    const { slot } = await ensureConnectedSlot(ctx, deviceId);
    let img: Uint8Array;
    try {
      img = await slot.adapter.screenshot();
    } catch (err) {
      ctx.reportDeviceConnectionError(deviceId, err);
      throw err;
    }
    ctx.reportDeviceConnectionOk(deviceId);
    const isJpeg = img[0] === 0xff && img[1] === 0xd8;
    if (url.searchParams.get("format") === "json") {
      sendJson(res, 200, {
        ok: true,
        deviceId,
        mime: isJpeg ? "image/jpeg" : "image/png",
        base64: Buffer.from(img).toString("base64"),
      });
      return true;
    }
    res.statusCode = 200;
    applySecurityHeaders(res);
    res.setHeader("Content-Type", isJpeg ? "image/jpeg" : "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.end(Buffer.from(img));
    return true;
  }

  // 非安全上下文（http://局域网IP）下浏览器没有 WebCodecs，前端降级为截图轮询，
  // 触控需要一个与 scrcpy 无关的通用输入通道。
  const deviceInputMatch = /^\/api\/devices\/([^/]+)\/input$/.exec(pathname);
  if (method === "POST" && deviceInputMatch?.[1]) {
    const deviceId = safeDecodeURIComponent(deviceInputMatch[1]).trim();
    ctx.markDeviceCastActivity(deviceId);
    const { slot } = await ensureConnectedSlot(ctx, deviceId);
    const body = await readJsonBody<{
      kind?: string;
      x?: number;
      y?: number;
      x1?: number;
      y1?: number;
      x2?: number;
      y2?: number;
      duration?: number;
    }>(req);
    const kind = assertOptionalStringField(body.kind, "kind", 16) ?? "tap";
    if (kind === "tap") {
      await slot.adapter.click(assertFiniteCoord(body.x, "x"), assertFiniteCoord(body.y, "y"));
    } else if (kind === "swipe") {
      const dur = Math.max(0.05, Math.min(2, Number(body.duration ?? 0.3) || 0.3));
      await slot.adapter.swipe(
        assertFiniteCoord(body.x1, "x1"),
        assertFiniteCoord(body.y1, "y1"),
        assertFiniteCoord(body.x2, "x2"),
        assertFiniteCoord(body.y2, "y2"),
        dur,
      );
    } else if (kind === "back") {
      await slot.adapter.back();
    } else {
      throw new ValidationError(`Unsupported input kind: ${kind}`);
    }
    sendJson(res, 200, { ok: true, kind });
    return true;
  }

  const deviceOcrTestMatch = /^\/api\/devices\/([^/]+)\/ocr\/test$/.exec(pathname);
  if (method === "POST" && deviceOcrTestMatch?.[1]) {
    const deviceId = safeDecodeURIComponent(deviceOcrTestMatch[1]).trim();
    const started = Date.now();
    const { rec, slot } = await ensureConnectedSlot(ctx, deviceId);
    const shot = await slot.adapter.screenshot();
    const size = await slot.adapter.getDisplaySize();
    const ocrBackend = resolveDeviceOcrBackend(ctx, rec, slot);
    const recResult = await ocrBackend.recognize(shot, { width: size.width, height: size.height });
    sendJson(res, 200, {
      ok: true,
      deviceId,
      backend: ocrBackend.name,
      engine: recResult.engine,
      nodeCount: recResult.nodes.length,
      unpositionedCount: recResult.unpositioned.length,
      hasCoordinates: recResult.nodes.length > 0,
      warnings: recResult.warnings,
      nodes: recResult.nodes,
      unpositioned: recResult.unpositioned,
      latencyMs: Math.max(1, Date.now() - started),
    });
    return true;
  }

  const deviceInspectMatch = /^\/api\/devices\/([^/]+)\/inspect$/.exec(pathname);
  if (method === "POST" && deviceInspectMatch?.[1]) {
    const deviceId = safeDecodeURIComponent(deviceInspectMatch[1]).trim();
    const started = Date.now();
    const body = await readJsonBody<{
      source?: "auto" | "tree" | "ocr" | "full";
      includeScreenshot?: boolean;
      includeVision?: boolean;
    }>(req).catch(() => ({
      source: undefined,
      includeScreenshot: undefined,
      includeVision: undefined,
    }));
    const source = (body.source ?? "auto") as string;
    if (source !== "auto" && source !== "tree" && source !== "ocr" && source !== "full") {
      throw new ValidationError(`Unsupported inspect source: ${source}`);
    }
    const includeScreenshot = Boolean(body.includeScreenshot);
    const includeVision = Boolean(body.includeVision);
    const { rec, slot } = await ensureConnectedSlot(ctx, deviceId);

    const runVisionDetect = async (
      shot: Uint8Array | undefined,
      logicalW: number,
      logicalH: number,
    ): Promise<{
      visionAvailable: boolean;
      visionLatencyMs?: number;
      visionIcons: Array<{
        label: string;
        bounds: [number, number, number, number];
        center: { x: number; y: number };
        score: number;
      }>;
    }> => {
      if (!includeVision || !ctx.iconDetector || !shot) {
        return { visionAvailable: false, visionIcons: [] };
      }
      const hasModel = Boolean(
        ctx.visionModelManager.resolveModelPath("ui-icons.onnx") ??
          ctx.visionModelManager.resolveModelPath("omniparser-icon-detect.onnx"),
      );
      if (!hasModel) {
        return { visionAvailable: false, visionIcons: [] };
      }
      const vStart = Date.now();
      try {
        const hits = await ctx.iconDetector.detectIcons(shot, undefined, {
          threshold: 0.35,
          maxResults: 30,
          logicalSize: { width: logicalW, height: logicalH },
        });
        return {
          visionAvailable: true,
          visionLatencyMs: Math.max(1, Date.now() - vStart),
          visionIcons: hits.map((h) => ({
            label: h.label,
            bounds: [h.bounds[0], h.bounds[1], h.bounds[2], h.bounds[3]],
            center: h.center,
            score: h.score,
          })),
        };
      } catch {
        return { visionAvailable: false, visionIcons: [] };
      }
    };

    if (source === "tree") {
      const size = await slot.adapter.getDisplaySize();
      const xml = await slot.adapter.dumpHierarchy();
      const parsed = parseUiHierarchy(xml, size.width, size.height);
      const packageName = parsed.packageName || (await slot.adapter.currentApp().catch(() => ""));
      const nodes = parsed.nodes.map(toScreenNode);
      const image =
        includeScreenshot || includeVision ? await slot.adapter.screenshot() : undefined;
      const vision = await runVisionDetect(image, size.width, size.height);
      sendJson(res, 200, {
        ok: true,
        deviceId,
        platform: rec.platform,
        requestedSource: source,
        backend: "ui-only",
        width: size.width,
        height: size.height,
        packageName,
        source: "ui",
        capturedAt: Date.now(),
        latencyMs: Math.max(1, Date.now() - started),
        nodeCount: nodes.length,
        nodes,
        ...(includeVision ? vision : {}),
        ...(includeScreenshot && image
          ? {
              screenshotMime: image[0] === 0xff && image[1] === 0xd8 ? "image/jpeg" : "image/png",
              screenshotBase64: Buffer.from(image).toString("base64"),
            }
          : {}),
      });
      return true;
    }

    const ocrBackend = resolveDeviceOcrBackend(ctx, rec, slot);
    const reader = new ScreenReader(slot.adapter, ocrBackend);
    const obs = await reader.read({ source });
    const nodes = obs.nodes.map(toScreenNode);
    const image =
      includeScreenshot || includeVision
        ? (obs.image ?? (await slot.adapter.screenshot()))
        : undefined;
    const vision = await runVisionDetect(image, obs.width, obs.height);
    sendJson(res, 200, {
      ok: true,
      deviceId,
      platform: rec.platform,
      requestedSource: source,
      backend: ocrBackend.name,
      width: obs.width,
      height: obs.height,
      packageName: obs.packageName,
      source: obs.source,
      capturedAt: obs.capturedAt,
      latencyMs: Math.max(1, Date.now() - started),
      nodeCount: nodes.length,
      nodes,
      engine: obs.ocrEngine,
      unpositionedText: obs.unpositionedText ?? [],
      warnings: obs.ocrWarnings ?? [],
      ...(includeVision ? vision : {}),
      ...(includeScreenshot && image
        ? {
            screenshotMime: image[0] === 0xff && image[1] === 0xd8 ? "image/jpeg" : "image/png",
            screenshotBase64: Buffer.from(image).toString("base64"),
          }
        : {}),
    });
    return true;
  }

  // 拖拽直装 APK / 推送文件到设备下载目录
  const deviceFileUploadMatch = /^\/api\/devices\/([^/]+)\/files\/upload$/.exec(pathname);
  if (method === "POST" && deviceFileUploadMatch?.[1]) {
    const deviceId = safeDecodeURIComponent(deviceFileUploadMatch[1]).trim();
    const rec = ctx.deviceRepo.getById(deviceId);
    if (!rec) {
      throw new ValidationError(`Unregistered device: ${deviceId}`);
    }
    if (rec.platform !== "android") {
      throw new ValidationError(
        `Device ${deviceId} uses platform ${rec.platform}; APK install and file push are only supported on Android`,
      );
    }
    const rawNameHeader = req.headers["x-file-name"];
    const encodedName = Array.isArray(rawNameHeader) ? rawNameHeader[0] : rawNameHeader;
    const decodedName = encodedName ? safeDecodeURIComponent(encodedName).trim() : "upload.bin";
    const baseName = path.basename(decodedName || "upload.bin").replaceAll(/[\\/\0:*?"<>|]/g, "_");
    const safeName = baseName && baseName !== "." && baseName !== ".." ? baseName : "upload.bin";
    const ext = path.extname(safeName).toLowerCase();
    const isApk = ext === ".apk";

    const { filePath, sizeBytes } = await writeRequestBodyToTempFile(req, ext || ".bin");
    try {
      if (isApk) {
        const resInstall = await adbInstallApk(rec.transportAddr, filePath);
        sendJson(res, 200, {
          ok: true,
          action: "install_apk",
          deviceId,
          fileName: safeName,
          bytes: sizeBytes,
          message: `APK installed: ${safeName}`,
          output: resInstall.output,
        });
      } else {
        const remotePath = `/sdcard/Download/${safeName}`;
        const resPush = await adbPushFile(rec.transportAddr, filePath, remotePath);
        sendJson(res, 200, {
          ok: true,
          action: "push_file",
          deviceId,
          fileName: safeName,
          remotePath,
          bytes: sizeBytes,
          message: `File pushed to ${remotePath}`,
          output: resPush.output,
        });
      }
    } finally {
      await fs.unlink(filePath).catch(() => undefined);
    }
    return true;
  }

  // 前台页面探针：一键获取当前前台包名、Activity、Component
  const deviceForegroundMatch = /^\/api\/devices\/([^/]+)\/foreground$/.exec(pathname);
  if (method === "GET" && deviceForegroundMatch?.[1]) {
    const deviceId = safeDecodeURIComponent(deviceForegroundMatch[1]).trim();
    const rec = ctx.deviceRepo.getById(deviceId);
    if (!rec) {
      throw new ValidationError(`Unregistered device: ${deviceId}`);
    }
    if (rec.platform === "android") {
      const info = await adbGetForegroundInfo(rec.transportAddr);
      sendJson(res, 200, {
        ok: true,
        deviceId,
        platform: "android",
        ...info,
        capturedAt: Date.now(),
      });
      return true;
    }
    const { slot } = await ensureConnectedSlot(ctx, deviceId);
    const bundleId = await slot.adapter.currentApp().catch(() => "");
    sendJson(res, 200, {
      ok: true,
      deviceId,
      platform: "ios",
      packageName: bundleId,
      activity: "",
      component: bundleId,
      capturedAt: Date.now(),
    });
    return true;
  }

  // 快捷打开指定 DeepLink / URL
  const deviceOpenUrlMatch = /^\/api\/devices\/([^/]+)\/open-url$/.exec(pathname);
  if (method === "POST" && deviceOpenUrlMatch?.[1]) {
    const deviceId = safeDecodeURIComponent(deviceOpenUrlMatch[1]).trim();
    const body = await readJsonBody<{ url?: string; packageName?: string }>(req);
    const targetUrl = assertStringField(body.url, "url", 2048).trim();
    const packageName = assertOptionalStringField(body.packageName, "packageName", 256)?.trim();
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(targetUrl)) {
      throw new ValidationError(
        "URL or deep link must include a valid scheme (e.g. https:// or myapp://)",
      );
    }
    const { slot } = await ensureConnectedSlot(ctx, deviceId);
    await slot.adapter.startUrl(targetUrl, packageName || undefined);
    sendJson(res, 200, {
      ok: true,
      deviceId,
      url: targetUrl,
      packageName: packageName || undefined,
    });
    return true;
  }

  // 可视化框选截图标找图：实时在当前设备上测试模板匹配
  const deviceMatchTemplateMatch = /^\/api\/devices\/([^/]+)\/match-template$/.exec(pathname);
  if (method === "POST" && deviceMatchTemplateMatch?.[1]) {
    const deviceId = safeDecodeURIComponent(deviceMatchTemplateMatch[1]).trim();
    const body = await readJsonBody<{
      imageBase64?: string;
      scriptId?: string;
      assetPath?: string;
      threshold?: number;
      mode?: "auto" | "pixel" | "edge" | "mask";
      region?: [number, number, number, number];
      grayscale?: boolean;
    }>(req, 8 * 1024 * 1024);

    let tplBytes: Uint8Array | null = null;
    if (typeof body.imageBase64 === "string" && body.imageBase64.trim()) {
      const cleaned = body.imageBase64.trim().replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "");
      tplBytes = new Uint8Array(Buffer.from(cleaned, "base64"));
    } else if (body.scriptId && body.assetPath) {
      const scriptId = assertStringField(body.scriptId, "scriptId", 128).trim();
      const assetPath = assertStringField(body.assetPath, "assetPath", 200)
        .trim()
        .replace(/\\/g, "/");
      if (
        assetPath.startsWith("/") ||
        assetPath.split("/").some((p) => !p || p === "." || p === "..")
      ) {
        throw new ValidationError(`Invalid asset path: ${assetPath}`);
      }
      const activeVer = ctx.scriptVersionRepo.getActive(scriptId);
      if (!activeVer) {
        throw new ValidationError(`Script ${scriptId} has no active version`);
      }
      let installDir = activeVer.installDir;
      try {
        const onDisk = await ctx.scriptInstaller.getVersion(scriptId, activeVer.version);
        if (onDisk?.installDir) installDir = onDisk.installDir;
      } catch {
        // ignore
      }
      const rootReal = await fs.realpath(installDir);
      const candidate = path.resolve(rootReal, assetPath);
      if (candidate !== rootReal && !candidate.startsWith(`${rootReal}${path.sep}`)) {
        throw new ValidationError(`Asset path escapes script directory: ${assetPath}`);
      }
      const realTarget = await fs.realpath(candidate);
      if (realTarget !== rootReal && !realTarget.startsWith(`${rootReal}${path.sep}`)) {
        throw new ValidationError(`Asset symlink escapes script directory: ${assetPath}`);
      }
      tplBytes = new Uint8Array(await fs.readFile(realTarget));
    }
    if (!tplBytes || tplBytes.byteLength < 16) {
      throw new ValidationError(
        "Missing valid template image data (imageBase64 or scriptId + assetPath)",
      );
    }

    const started = Date.now();
    const { slot } = await ensureConnectedSlot(ctx, deviceId);
    const [shotBytes, logicalSize] = await Promise.all([
      slot.adapter.screenshot(),
      slot.adapter.getDisplaySize(),
    ]);
    const thresholdRaw = Number(body.threshold ?? 0.85);
    const threshold = Number.isFinite(thresholdRaw)
      ? Math.max(0.1, Math.min(0.99, thresholdRaw))
      : 0.85;
    const mode =
      body.mode === "pixel" || body.mode === "edge" || body.mode === "mask" ? body.mode : "auto";
    let region: [number, number, number, number] | undefined;
    if (Array.isArray(body.region) && body.region.length === 4) {
      const nums = body.region.map((v) => Math.max(0, Math.min(1, Number(v) || 0)));
      if ((nums[2] ?? 0) > (nums[0] ?? 0) && (nums[3] ?? 0) > (nums[1] ?? 0)) {
        region = [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 1, nums[3] ?? 1];
      }
    }
    const hits = await matchTemplateImage(shotBytes, tplBytes, {
      threshold,
      mode,
      region,
      grayscale: body.grayscale ?? true,
      maxResults: 10,
      logicalSize,
    });
    sendJson(res, 200, {
      ok: true,
      deviceId,
      width: logicalSize.width,
      height: logicalSize.height,
      elapsedMs: Math.max(1, Date.now() - started),
      hits,
    });
    return true;
  }

  // Android 实时 Logcat SSE 流
  const deviceLogcatStreamMatch = /^\/api\/devices\/([^/]+)\/logcat\/stream$/.exec(pathname);
  if (method === "GET" && deviceLogcatStreamMatch?.[1]) {
    const deviceId = safeDecodeURIComponent(deviceLogcatStreamMatch[1]).trim();
    const rec = ctx.deviceRepo.getById(deviceId);
    if (!rec) {
      throw new ValidationError(`Unregistered device: ${deviceId}`);
    }
    if (rec.platform !== "android") {
      throw new ValidationError(
        `Device ${deviceId} uses platform ${rec.platform}; live Logcat is only supported on Android`,
      );
    }
    const rawLevel = (url.searchParams.get("level") ?? "V").toUpperCase();
    const level: AdbLogcatLevel =
      rawLevel === "D" ||
      rawLevel === "I" ||
      rawLevel === "W" ||
      rawLevel === "E" ||
      rawLevel === "F"
        ? rawLevel
        : "V";
    const tailRaw = Number(url.searchParams.get("tail") ?? 120);
    const tail = Number.isFinite(tailRaw) ? Math.max(10, Math.min(500, Math.floor(tailRaw))) : 120;
    const packageName = url.searchParams.get("packageName")?.trim() || undefined;
    let pid = url.searchParams.get("pid")?.trim() || undefined;
    if (!pid && packageName) {
      pid = await adbGetPidOfPackage(rec.transportAddr, packageName).catch(() => undefined);
    }

    if (activeLogcatCleanups.size >= MAX_LOGCAT_STREAMS) {
      sendJson(res, 429, {
        error: "TOO_MANY_STREAMS",
        message: `Live Logcat stream limit reached (${MAX_LOGCAT_STREAMS}); close other Logcat panels and retry`,
      });
      return true;
    }

    res.statusCode = 200;
    applySecurityHeaders(res);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");

    const sendEvent = (event: string, data: unknown) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    sendEvent("status", {
      state: "connected",
      deviceId,
      level,
      pid: pid ?? null,
      packageName: packageName ?? null,
    });

    const child = spawnAdbLogcat(rec.transportAddr, { tail, pid, level });
    let remainder = "";
    const decoder = new TextDecoder();
    const heartbeat = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) res.write(": ping\n\n");
    }, 15_000);
    heartbeat.unref?.();

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      activeLogcatCleanups.delete(cleanup);
      activeDeviceStreamCleanups.delete(cleanup);
      clearInterval(heartbeat);
      if (!child.killed) {
        child.kill("SIGTERM");
      }
      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    };
    activeLogcatCleanups.add(cleanup);
    activeDeviceStreamCleanups.add(cleanup);

    child.stdout?.on("data", (chunk: Uint8Array) => {
      remainder += decoder.decode(chunk, { stream: true });
      const lines = remainder.split("\n");
      remainder = lines.pop() ?? "";
      for (const raw of lines) {
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith("--------- beginning of")) continue;
        sendEvent("log", parseLogcatLine(trimmed));
      }
    });

    child.stderr?.on("data", (chunk: Uint8Array) => {
      const msg = decoder.decode(chunk, { stream: true }).trim();
      if (msg) {
        sendEvent("status", { state: "warn", message: msg });
      }
    });

    child.once("close", (code) => {
      if (!res.writableEnded && !res.destroyed) {
        sendEvent("status", { state: "closed", code: code ?? 0 });
      }
      cleanup();
    });

    child.once("error", (err) => {
      if (!res.writableEnded && !res.destroyed) {
        sendEvent("status", { state: "error", message: err.message });
      }
      cleanup();
    });

    req.on("close", cleanup);
    res.on("close", cleanup);
    return true;
  }

  // 清空 Android 设备 Logcat 缓存
  const deviceLogcatClearMatch = /^\/api\/devices\/([^/]+)\/logcat\/clear$/.exec(pathname);
  if (method === "POST" && deviceLogcatClearMatch?.[1]) {
    const deviceId = safeDecodeURIComponent(deviceLogcatClearMatch[1]).trim();
    const rec = ctx.deviceRepo.getById(deviceId);
    if (!rec) {
      throw new ValidationError(`Unregistered device: ${deviceId}`);
    }
    if (rec.platform !== "android") {
      throw new ValidationError(
        `Device ${deviceId} uses platform ${rec.platform}; clearing Logcat is only supported on Android`,
      );
    }
    await adbClearLogcat(rec.transportAddr);
    sendJson(res, 200, { ok: true, deviceId });
    return true;
  }

  // IDE 分屏联调：在 L2 沙箱中即时试跑选中代码片段
  const deviceEvalSnippetMatch = /^\/api\/devices\/([^/]+)\/eval-snippet$/.exec(pathname);
  if (method === "POST" && deviceEvalSnippetMatch?.[1]) {
    const deviceId = safeDecodeURIComponent(deviceEvalSnippetMatch[1]).trim();
    const body = await readJsonBody<{
      code?: unknown;
      language?: unknown;
      scriptId?: unknown;
      permissions?: unknown;
      timeoutMs?: unknown;
      dryRun?: unknown;
      params?: unknown;
    }>(req);
    const code = assertStringField(body.code, "code", 64_000);
    if (!code.trim()) {
      throw new ValidationError("Snippet code cannot be empty");
    }
    const language = body.language === "js" ? "js" : "ts";
    const scriptId = assertOptionalStringField(body.scriptId, "scriptId", 128)?.trim();
    const permissions = Array.isArray(body.permissions)
      ? body.permissions.filter((p): p is ScriptPermission => typeof p === "string")
      : undefined;
    const timeoutRaw = Number(body.timeoutMs ?? 20_000);
    const timeoutMs = Number.isFinite(timeoutRaw) ? timeoutRaw : 20_000;
    const dryRun = assertOptionalBooleanField(body.dryRun, "dryRun") ?? false;
    const params =
      body.params && typeof body.params === "object" && !Array.isArray(body.params)
        ? (body.params as Record<string, unknown>)
        : undefined;

    const result = await ctx.runManager.runSnippetEval({
      deviceId,
      code,
      language,
      scriptId,
      permissions,
      timeoutMs,
      dryRun,
      params,
    });
    sendJson(res, 200, result);
    return true;
  }

  return false;
}
