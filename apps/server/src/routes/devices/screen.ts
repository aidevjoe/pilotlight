import { ValidationError } from "@pilot/contracts";
import type { ControlPlaneContext } from "../../context.js";
import {
  applySecurityHeaders,
  assertOptionalStringField,
  readJsonBody,
  sendJson,
} from "../../http-utils.js";
import { type RouteContext, Router } from "../../router.js";
import {
  activeDeviceStreamCleanups,
  assertFiniteCoord,
  ensureConnectedSlot,
  MAX_SWIPT_STREAMS,
  releaseSwiptStreamSlot,
  requireDeviceModule,
  resolveAndroidAdapter,
  resolveSwiptIosDevice,
  tryAcquireSwiptStreamSlot,
} from "./helpers.js";
import {
  buildScreenshotThumbnail,
  captureScreenshotCached,
  computeRawEtag,
  detectRawMime,
} from "./screenshot-cache.js";

function assertIosCastEnabled(ctx: ControlPlaneContext, res: RouteContext["res"]): boolean {
  if (ctx.configRepo.getConfig().iosCast.mode === "off") {
    sendJson(res, 409, {
      error: "IOS_CAST_OFF",
      message: "iOS casting is disabled; enable it in Settings",
    });
    return false;
  }
  return true;
}

function resolveSwiptTargetId(ctx: ControlPlaneContext, rawId: string): string {
  if (rawId) {
    return rawId;
  }
  const firstIos = ctx.deviceRepo.list().find((d) => d.platform === "ios");
  if (!firstIos?.deviceId) {
    throw new ValidationError("No available iOS device found");
  }
  return firstIos.deviceId;
}

interface BatteryPayload {
  supported: boolean;
  deviceId: string;
  level: number | null;
  charging: boolean;
  updatedAt: number;
}

interface CachedBatteryPayload {
  fetchedAt: number;
  ttlMs: number;
  payload: BatteryPayload;
}

const BATTERY_CACHE_TTL_MS = 25_000;
const BATTERY_ERROR_CACHE_TTL_MS = 10_000;
const BATTERY_CACHE_MAX_ENTRIES = 128;
const batteryCache = new Map<string, CachedBatteryPayload>();
const batteryInFlight = new Map<string, Promise<BatteryPayload>>();

export function clearBatteryCacheForTests(): void {
  batteryCache.clear();
  batteryInFlight.clear();
}

function setBatteryCache(cacheKey: string, payload: BatteryPayload, ttlMs: number): void {
  batteryCache.delete(cacheKey);
  if (batteryCache.size >= BATTERY_CACHE_MAX_ENTRIES) {
    const now = Date.now();
    for (const [key, entry] of batteryCache) {
      if (now - entry.fetchedAt >= entry.ttlMs) {
        batteryCache.delete(key);
      }
    }
    if (batteryCache.size >= BATTERY_CACHE_MAX_ENTRIES) {
      const oldestKey = batteryCache.keys().next().value;
      if (oldestKey) batteryCache.delete(oldestKey);
    }
  }
  batteryCache.set(cacheKey, { fetchedAt: payload.updatedAt, ttlMs, payload });
}

function parseClampedInt(raw: string | null, min: number, max: number): number | null {
  if (!raw) return null;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(min, Math.min(max, parsed));
}

async function handleScreenshot({ req, res, ctx, url, params }: RouteContext): Promise<void> {
  const dm = requireDeviceModule(ctx);
  const deviceId = params.id ?? "";
  dm.markDeviceCastActivity(deviceId);
  const { slot } = await ensureConnectedSlot(ctx, deviceId);

  const formatParam = url.searchParams.get("format");
  const maxWidth = parseClampedInt(url.searchParams.get("maxWidth"), 120, 1440);
  const quality = parseClampedInt(url.searchParams.get("quality"), 30, 95) ?? 72;

  let rawBytes: Uint8Array;
  let rawEtag: string;
  try {
    if (maxWidth !== null && formatParam !== "json") {
      const entry = await captureScreenshotCached(deviceId, () => slot.adapter.screenshot(), 300);
      rawBytes = entry.bytes;
      rawEtag = entry.rawEtag;
    } else {
      rawBytes = await slot.adapter.screenshot();
      rawEtag = computeRawEtag(rawBytes);
    }
  } catch (err) {
    dm.reportDeviceConnectionError(deviceId, err);
    throw err;
  }
  dm.reportDeviceConnectionOk(deviceId);

  if (formatParam === "json") {
    const mime = detectRawMime(rawBytes);
    sendJson(res, 200, {
      ok: true,
      deviceId,
      mime,
      base64: Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength).toString(
        "base64",
      ),
    });
    return;
  }

  let outBytes = rawBytes;
  let outMime: "image/webp" | "image/jpeg" | "image/png" = detectRawMime(rawBytes);
  let etag = `W/"${rawEtag}"`;

  if (maxWidth !== null) {
    const acceptHeader = String(req.headers.accept ?? "");
    const targetFormat: "webp" | "jpeg" =
      formatParam === "jpeg"
        ? "jpeg"
        : formatParam === "webp" || acceptHeader.includes("image/webp")
          ? "webp"
          : "jpeg";
    const expectedEtag = `W/"${rawEtag}-${maxWidth}-${quality}-${targetFormat}"`;
    const ifNoneMatch = req.headers["if-none-match"];
    if (typeof ifNoneMatch === "string" && ifNoneMatch === expectedEtag) {
      res.statusCode = 304;
      applySecurityHeaders(res);
      res.setHeader("ETag", expectedEtag);
      res.setHeader("Cache-Control", "no-cache");
      res.end();
      return;
    }

    const thumb = await buildScreenshotThumbnail(
      { bytes: rawBytes, rawEtag, capturedAt: Date.now() },
      { maxWidth, quality, format: targetFormat },
    );
    outBytes = thumb.bytes;
    outMime = thumb.mime;
    etag = thumb.etag;
  }

  const ifNoneMatch = req.headers["if-none-match"];
  if (typeof ifNoneMatch === "string" && ifNoneMatch === etag) {
    res.statusCode = 304;
    applySecurityHeaders(res);
    res.setHeader("ETag", etag);
    res.setHeader("Cache-Control", "no-cache");
    res.end();
    return;
  }

  res.statusCode = 200;
  applySecurityHeaders(res);
  res.setHeader("Content-Type", outMime);
  res.setHeader("ETag", etag);
  res.setHeader("Cache-Control", "no-cache");
  res.end(outBytes);
}

export const devicesScreenRouter = new Router()
  // ---------- Scrcpy 投屏与息屏控制 ----------
  .post("/api/devices/:id/scrcpy/screen", async ({ req, res, ctx, params }) => {
    const dm = requireDeviceModule(ctx);
    const deviceId = params.id ?? "";
    const rec = ctx.deviceRepo.getById(deviceId);
    if (!rec) {
      throw new ValidationError(`Unregistered device: ${deviceId}`);
    }
    const body = await readJsonBody<{ on?: boolean }>(req);
    try {
      const summary = await dm.scrcpyHub.setDeviceDisplayPower(deviceId, Boolean(body.on));
      sendJson(res, 200, { ok: true, deviceId, ...summary });
    } catch (err) {
      sendJson(res, 409, {
        error: "SCRCPY_NOT_RUNNING",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  })
  .get("/api/devices/:id/scrcpy/screen-state", async ({ res, ctx, params }) => {
    const dm = requireDeviceModule(ctx);
    const deviceId = params.id ?? "";
    const rec = ctx.deviceRepo.getById(deviceId);
    if (!rec) {
      throw new ValidationError(`Unregistered device: ${deviceId}`);
    }
    const guardSummary = dm.scrcpyHub.getScreenSummary(deviceId);
    const androidAdapter = resolveAndroidAdapter(ctx);
    if (rec.platform === "android" && androidAdapter) {
      const state = await androidAdapter.readPowerState(rec.transportAddr);
      sendJson(res, 200, {
        supported: true,
        deviceId,
        ...guardSummary,
        ...state,
      });
      return;
    }
    sendJson(res, 200, { supported: false, deviceId, ...guardSummary });
  })
  .get("/api/devices/:id/battery", async ({ res, ctx, url, params }) => {
    const deviceId = params.id ?? "";
    const rec = ctx.deviceRepo.getById(deviceId);
    if (!rec) {
      throw new ValidationError(`Unregistered device: ${deviceId}`);
    }
    const cacheKey = `${deviceId}\0${rec.transportAddr}`;
    const force = url.searchParams.get("force") === "1";
    const now = Date.now();
    const cached = batteryCache.get(cacheKey);
    if (!force && cached && now - cached.fetchedAt < cached.ttlMs) {
      sendJson(res, 200, cached.payload);
      return;
    }
    const androidAdapter = resolveAndroidAdapter(ctx);
    if (rec.platform === "android" && androidAdapter) {
      let pending = !force ? batteryInFlight.get(cacheKey) : undefined;
      if (!pending) {
        pending = androidAdapter
          .readBatteryState(rec.transportAddr)
          .then((state) => {
            const payload: BatteryPayload = {
              supported: true,
              deviceId,
              level: state.level,
              charging: state.charging,
              updatedAt: Date.now(),
            };
            setBatteryCache(
              cacheKey,
              payload,
              state.rawOk ? BATTERY_CACHE_TTL_MS : BATTERY_ERROR_CACHE_TTL_MS,
            );
            return payload;
          })
          .finally(() => {
            if (batteryInFlight.get(cacheKey) === pending) {
              batteryInFlight.delete(cacheKey);
            }
          });
        batteryInFlight.set(cacheKey, pending);
      }
      sendJson(res, 200, await pending);
      return;
    }
    sendJson(res, 200, {
      supported: false,
      deviceId,
      level: null,
      charging: false,
      updatedAt: now,
    });
  })
  .get("/api/devices/:id/scrcpy/status", ({ res, ctx, params }) => {
    const dm = requireDeviceModule(ctx);
    const deviceId = params.id ?? "";
    const policy = dm.getPolicy(deviceId);
    sendJson(res, 200, {
      ...policy.evaluate(),
      running: dm.scrcpyHub.isStreamRunning(deviceId),
      viewers: dm.scrcpyHub.getViewerCount(deviceId),
    });
  })
  .post("/api/devices/:id/scrcpy/hold", async ({ req, res, ctx, params }) => {
    const dm = requireDeviceModule(ctx);
    const deviceId = params.id ?? "";
    const policy = dm.getPolicy(deviceId);
    const body = await readJsonBody<{ ttlSeconds?: number }>(req);
    sendJson(res, 200, policy.acquireManualHold(body.ttlSeconds));
  })
  .post("/api/devices/:id/scrcpy/release", ({ res, ctx, params }) => {
    const dm = requireDeviceModule(ctx);
    const deviceId = params.id ?? "";
    const policy = dm.getPolicy(deviceId);
    sendJson(res, 200, policy.releaseManualHold());
  })
  // ---------- Swipt iOS 投屏、解锁与输入 ----------
  .get("/api/devices/:id/swipt/state", async ({ res, ctx, url, params }) => {
    const dm = requireDeviceModule(ctx);
    const deviceId = params.id ?? "";
    const iosDevice = await resolveSwiptIosDevice(ctx, deviceId);
    const force = url.searchParams.get("force") === "1";
    try {
      const state = await iosDevice.readPowerState({ force });
      dm.reportDeviceConnectionOk(deviceId);
      sendJson(res, 200, { supported: true, deviceId, ...state });
    } catch (err) {
      dm.reportDeviceConnectionError(deviceId, err);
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
  })
  .post("/api/devices/:id/swipt/unlock", async ({ res, ctx, params }) => {
    const deviceId = params.id ?? "";
    const iosDevice = await resolveSwiptIosDevice(ctx, deviceId);
    iosDevice.setManualLocked(false);
    const result = await iosDevice.ensureUnlocked();
    sendJson(res, 200, {
      ok: result.unlocked,
      deviceId,
      ...result,
      manualLocked: iosDevice.isManualLocked(),
      isAwake: result.unlocked,
    });
  })
  .post("/api/devices/:id/swipt/lock", async ({ res, ctx, params }) => {
    const deviceId = params.id ?? "";
    const iosDevice = await resolveSwiptIosDevice(ctx, deviceId);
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
  })
  .get("/api/devices/:id/swipt/frame", async ({ res, ctx, params }) => {
    if (!assertIosCastEnabled(ctx, res)) return;
    const dm = requireDeviceModule(ctx);
    const requestedId = resolveSwiptTargetId(ctx, params.id ?? "");
    const iosDevice = await resolveSwiptIosDevice(ctx, requestedId);
    dm.markDeviceCastActivity(requestedId);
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
          dm.reportDeviceConnectionError(requestedId, err);
          throw err;
        }
      } else {
        dm.reportDeviceConnectionError(requestedId, err);
        throw err;
      }
    }
    dm.reportDeviceConnectionOk(requestedId);
    const isJpeg = frame[0] === 0xff && frame[1] === 0xd8;
    res.statusCode = 200;
    applySecurityHeaders(res);
    res.setHeader("Content-Type", isJpeg ? "image/jpeg" : "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.end(Buffer.from(frame));
  })
  .get("/api/devices/:id/swipt/stream", async ({ req, res, ctx, url, params }) => {
    if (!assertIosCastEnabled(ctx, res)) return;
    const dm = requireDeviceModule(ctx);
    const requestedId = resolveSwiptTargetId(ctx, params.id ?? "");
    const iosDevice = await resolveSwiptIosDevice(ctx, requestedId);
    if (!tryAcquireSwiptStreamSlot()) {
      sendJson(res, 429, {
        error: "TOO_MANY_STREAMS",
        message: `iOS live stream limit reached (${MAX_SWIPT_STREAMS}); close other tabs and retry`,
      });
      return;
    }
    let released = false;
    const releaseCast = dm.beginDeviceCastStream(requestedId);
    let closed = false;
    const closeStream = () => {
      closed = true;
      if (!released) {
        released = true;
        releaseSwiptStreamSlot();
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
    res.on("error", closeStream);
    try {
      if (ctx.configRepo.getConfig().iosCast.autoUnlock !== false && !iosDevice.isManualLocked()) {
        await iosDevice.ensureUnlocked().catch(() => undefined);
      }
      if (closed || res.destroyed || res.writableEnded) {
        return;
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
          dm.markDeviceCastActivity(requestedId);
          const autoUnlock =
            ctx.configRepo.getConfig().iosCast.autoUnlock !== false && !iosDevice.isManualLocked();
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
          dm.reportDeviceConnectionOk(requestedId);
          const header = `--${boundary}\r\nContent-Type: ${mime}\r\nContent-Length: ${frame.byteLength}\r\n\r\n`;
          const ok1 = res.write(header);
          const ok2 = res.write(Buffer.from(frame));
          const ok3 = res.write("\r\n");
          if (!ok1 || !ok2 || !ok3) {
            await new Promise<void>((resolve) => {
              const onDone = () => {
                res.off("drain", onDone);
                res.off("close", onDone);
                res.off("error", onDone);
                resolve();
              };
              res.once("drain", onDone);
              res.once("close", onDone);
              res.once("error", onDone);
            });
          }
        } catch (streamErr) {
          dm.reportDeviceConnectionError(requestedId, streamErr);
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
  })
  .post("/api/devices/:id/swipt/input", async ({ req, res, ctx, params }) => {
    if (!assertIosCastEnabled(ctx, res)) return;
    const dm = requireDeviceModule(ctx);
    const requestedId = resolveSwiptTargetId(ctx, params.id ?? "");
    const iosDevice = await resolveSwiptIosDevice(ctx, requestedId);
    dm.markDeviceCastActivity(requestedId);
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
    } else if (kind === "home") {
      await iosDevice.pressKey("home");
    } else if (kind === "text") {
      await iosDevice.inputText(
        typeof body.text === "string" ? body.text : String(body.text ?? ""),
      );
    } else {
      throw new ValidationError(`Unsupported Swipt cast action: ${kind}`);
    }
    sendJson(res, 200, { ok: true, kind });
  })
  // ---------- 通用截图与触控输入（非安全上下文 WebCodecs 降级通道）----------
  .get("/api/devices/:id/screenshot", handleScreenshot)
  .post("/api/devices/:id/screenshot", handleScreenshot)
  .post("/api/devices/:id/input", async ({ req, res, ctx, params }) => {
    const dm = requireDeviceModule(ctx);
    const deviceId = params.id ?? "";
    dm.markDeviceCastActivity(deviceId);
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
    } else if (kind === "home") {
      await slot.adapter.pressKey("home");
    } else {
      throw new ValidationError(`Unsupported input kind: ${kind}`);
    }
    sendJson(res, 200, { ok: true, kind });
  });
