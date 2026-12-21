import {
  type DeviceScrcpyOverride,
  extractDeviceScrcpyOverride,
  isScrcpyQualityPresetKey,
  normalizeScrcpyNewDisplay,
  SCRCPY_QUALITY_PRESETS,
  ValidationError,
} from "@pilot/contracts";
import { SwiptClient, SwiptError, sanitizeSwiptAddress } from "@pilot/device-gateway";
import { recordAudit } from "../../audit.js";
import { cleanupDeviceReferences } from "../../cleanup-references.js";
import {
  assertOptionalBooleanField,
  assertOptionalStringField,
  assertStringField,
  readJsonBody,
  sendJson,
} from "../../http-utils.js";
import { Router } from "../../router.js";
import {
  assertDevicePlatform,
  ensureConnectedSlot,
  probeDeviceHealth,
  requireDeviceModule,
  resolveAndroidAdapter,
} from "./helpers.js";

function assertOptionalIntRange(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ValidationError(`Invalid ${field}: expected a number`);
  }
  const rounded = Math.round(value);
  if (rounded < min || rounded > max) {
    throw new ValidationError(`Invalid ${field}: must be between ${min} and ${max}`);
  }
  return rounded;
}

function parseScrcpyOverrideInput(raw: unknown): DeviceScrcpyOverride | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("scrcpyOverride must be an object or null");
  }
  const obj = raw as Record<string, unknown>;
  const out: DeviceScrcpyOverride = {};

  if (obj.preset !== undefined) {
    if (obj.preset === "custom") {
      out.preset = "custom";
    } else if (isScrcpyQualityPresetKey(obj.preset)) {
      out.preset = obj.preset;
      Object.assign(out, SCRCPY_QUALITY_PRESETS[obj.preset]);
    } else {
      throw new ValidationError(`Invalid scrcpyOverride.preset: ${String(obj.preset)}`);
    }
  }

  const maxSize = assertOptionalIntRange(obj.maxSize, "scrcpyOverride.maxSize", 320, 4096);
  if (maxSize !== undefined) out.maxSize = maxSize;

  const maxFps = assertOptionalIntRange(obj.maxFps, "scrcpyOverride.maxFps", 1, 120);
  if (maxFps !== undefined) out.maxFps = maxFps;

  const videoBitRate = assertOptionalIntRange(
    obj.videoBitRate,
    "scrcpyOverride.videoBitRate",
    100_000,
    50_000_000,
  );
  if (videoBitRate !== undefined) out.videoBitRate = videoBitRate;

  const iFrameInterval = assertOptionalIntRange(
    obj.iFrameInterval,
    "scrcpyOverride.iFrameInterval",
    1,
    60,
  );
  if (iFrameInterval !== undefined) out.iFrameInterval = iFrameInterval;

  if (obj.videoCodec !== undefined) {
    if (obj.videoCodec !== "auto" && obj.videoCodec !== "h264" && obj.videoCodec !== "h265") {
      throw new ValidationError(`Invalid scrcpyOverride.videoCodec: ${String(obj.videoCodec)}`);
    }
    out.videoCodec = obj.videoCodec;
  }

  if (obj.newDisplay !== undefined && obj.newDisplay !== null && obj.newDisplay !== "") {
    const normalized = normalizeScrcpyNewDisplay(obj.newDisplay);
    if (!normalized) {
      throw new ValidationError(`Invalid scrcpyOverride.newDisplay: ${String(obj.newDisplay)}`);
    }
    out.newDisplay = normalized;
  }

  return Object.keys(out).length > 0 ? out : null;
}

function applyScrcpyOverrideToMetadata(
  base: Record<string, unknown> | undefined,
  override: DeviceScrcpyOverride | null | undefined,
): Record<string, unknown> | undefined {
  if (override === undefined) return undefined;
  const next: Record<string, unknown> = { ...(base ?? {}) };
  if (override === null) {
    delete next.scrcpy;
  } else {
    next.scrcpy = override;
  }
  return next;
}

export const devicesCrudRouter = new Router()
  .get("/api/devices", ({ res, ctx }) => {
    const dm = requireDeviceModule(ctx);
    const devices = ctx.deviceRepo.list();
    const leases = new Map(ctx.leaseRepo.listActive().map((l) => [l.deviceId, l]));
    sendJson(res, 200, {
      items: devices.map((d) => {
        const conn = dm.getDeviceConnectionState(d.deviceId);
        return {
          ...d,
          lease: leases.get(d.deviceId) ?? null,
          scrcpyRunning: dm.scrcpyHub.isStreamRunning(d.deviceId),
          scrcpyViewers: dm.scrcpyHub.getViewerCount(d.deviceId),
          connectionStatus: conn?.status ?? "unknown",
          lastError: conn?.status === "error" ? conn.lastError : undefined,
          lastErrorAt: conn?.status === "error" ? conn.updatedAt : undefined,
          nextRetryAt: conn?.status === "error" ? conn.nextRetryAt : undefined,
          consecutiveFailures: conn?.status === "error" ? conn.consecutiveFailures : undefined,
        };
      }),
      slots: dm.gateway.listSlots(),
    });
  })
  .get("/api/devices/scan", async ({ res, ctx }) => {
    const dm = requireDeviceModule(ctx);
    const scanned = await dm.platformAdapter.scanDevices();
    const mapped = scanned.map((dev) => {
      const modelMatch = /model:([^\s]+)/.exec(dev.info);
      const iosNameMatch = /name:(.+?)(?:\s+https?:\/\/|\s*$)/.exec(dev.info);
      const suggestedName = modelMatch?.[1]
        ? modelMatch[1].replaceAll("_", " ")
        : iosNameMatch?.[1]?.trim() || dev.transportAddr;
      return {
        ...dev,
        suggestedName,
        resolvedDeviceId:
          ctx.deviceRepo.resolveDeviceId(dev.transportAddr, {
            platform: dev.platform,
            hardwareSerial: dev.hardwareSerial,
          }) ?? null,
      };
    });

    // 若同一已注册设备同时存在多条通道（如 IP:Port 与 mDNS 服务名），仅保留优先级最高的一条
    const stateRank = (state: string): number =>
      state === "online"
        ? 0
        : state === "unauthorized"
          ? 1
          : state === "discovered"
            ? 2
            : state === "offline"
              ? 3
              : 4;
    const deduped: typeof mapped = [];
    const byResolvedId = new Map<string, number>();

    for (const item of mapped) {
      if (!item.resolvedDeviceId) {
        deduped.push(item);
        continue;
      }
      const existingIdx = byResolvedId.get(item.resolvedDeviceId);
      if (existingIdx === undefined) {
        byResolvedId.set(item.resolvedDeviceId, deduped.length);
        deduped.push(item);
        continue;
      }
      const existing = deduped[existingIdx];
      if (!existing) {
        continue;
      }
      const registeredAddr = ctx.deviceRepo.getById(item.resolvedDeviceId)?.transportAddr;
      const score = (entry: (typeof mapped)[number]): [number, number, number] => [
        stateRank(entry.state),
        registeredAddr && entry.transportAddr === registeredAddr ? 0 : 1,
        entry.transportAddr.toLowerCase().includes("._adb") ? 1 : 0,
      ];
      const [a0, a1, a2] = score(existing);
      const [b0, b1, b2] = score(item);
      const pickItem = b0 < a0 || (b0 === a0 && (b1 < a1 || (b1 === a1 && b2 < a2)));
      const winner = pickItem ? { ...item } : { ...existing };
      const loser = pickItem ? existing : item;
      if (!winner.hardwareSerial && loser.hardwareSerial) {
        winner.hardwareSerial = loser.hardwareSerial;
      }
      if (!winner.pairAddr && loser.pairAddr) {
        winner.pairAddr = loser.pairAddr;
      }
      if (
        winner.suggestedName === winner.transportAddr &&
        loser.suggestedName !== loser.transportAddr
      ) {
        winner.suggestedName = loser.suggestedName;
      }
      if (!winner.info.includes("model:")) {
        const modelMatch = /model:[^\s]+/.exec(loser.info);
        if (modelMatch) {
          winner.info = [winner.info, modelMatch[0]].filter(Boolean).join(" ");
        }
      }
      deduped[existingIdx] = winner;
    }

    sendJson(res, 200, { items: deduped });
  })
  .post("/api/devices/probe", async ({ req, res, ctx }) => {
    const dm = requireDeviceModule(ctx);
    const started = Date.now();
    const body = await readJsonBody<Record<string, unknown>>(req);
    const platform = assertDevicePlatform(body.platform, "android");
    const transportAddr = assertStringField(body.transportAddr, "transportAddr", 256).trim();
    if (platform === "ios") {
      const safeAddr = sanitizeSwiptAddress(transportAddr) || transportAddr;
      try {
        const info = await new SwiptClient({ serial: transportAddr, timeoutMs: 3_000 }).getInfo();
        const suggestedName = info?.name?.trim() || undefined;
        sendJson(res, 200, {
          ok: true,
          platform: "ios",
          state: "online",
          resolvedAddr: safeAddr,
          suggestedName,
          latencyMs: Math.max(1, Date.now() - started),
          message: suggestedName
            ? `Connected (${suggestedName})`
            : "Connected; Swipt service is online",
        });
      } catch (err) {
        const unauthorized = err instanceof SwiptError && err.code === "SWIPT_UNAUTHORIZED";
        sendJson(res, 200, {
          ok: false,
          platform: "ios",
          state: unauthorized ? "unauthorized" : "offline",
          resolvedAddr: safeAddr,
          latencyMs: Math.max(1, Date.now() - started),
          message: unauthorized
            ? "Swipt requires a valid token; enter the address as http://<token>@host:port"
            : err instanceof Error
              ? err.message
              : `Swipt service unreachable (${safeAddr})`,
        });
      }
      return;
    }
    const androidAdapter = resolveAndroidAdapter(ctx);
    if (androidAdapter) {
      const result = await androidAdapter.probeDevice(transportAddr);
      sendJson(res, 200, {
        ...result,
        platform: "android",
        latencyMs: Math.max(1, Date.now() - started),
      });
      return;
    }
    const scanned = await dm.platformAdapter.scanDevices().catch(() => []);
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
  })
  .post("/api/devices/pair", async ({ req, res, ctx }) => {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const pairAddr = assertStringField(body.pairAddr, "pairAddr", 256).trim();
    const pairingCode = assertStringField(body.pairingCode, "pairingCode", 32).trim();
    const androidAdapter = resolveAndroidAdapter(ctx);
    if (!androidAdapter) {
      throw new ValidationError(
        "Android ADB adapter is not enabled in this environment; cannot perform wireless pairing",
      );
    }
    const result = await androidAdapter.pairDevice(pairAddr, pairingCode);
    recordAudit(ctx, req, {
      category: "device",
      action: "device.pair",
      outcome: result.ok ? "success" : "failure",
      resourceType: "device",
      resourceId: pairAddr,
      summary: result.ok
        ? `Paired wireless ADB device at ${pairAddr}`
        : `Failed to pair wireless ADB device at ${pairAddr}`,
      detail: { pairAddr, ok: result.ok },
    });
    sendJson(res, 200, result);
  })
  // 一控多群控同步：将主控机产生的归一化手势并发广播到多台目标设备（自动按各设备分辨率映射）
  .post("/api/devices/broadcast-gesture", async ({ req, res, ctx }) => {
    const dm = requireDeviceModule(ctx);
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
          const rec = ctx.deviceRepo.getById(deviceId);
          if (!rec) {
            return {
              deviceId,
              ok: false,
              error: `Unregistered device: ${deviceId}`,
            };
          }
          if (!rec.enabled) {
            return {
              deviceId,
              ok: false,
              skipped: "disabled" as const,
              error: "Device is disabled",
            };
          }
          const activeLease = ctx.leaseRepo.getOwner(deviceId);
          if (activeLease) {
            return {
              deviceId,
              ok: false,
              skipped: "busy" as const,
              error: `Device is busy running a script (${activeLease.ownerLabel})`,
            };
          }
          const connState = dm.getDeviceConnectionState(deviceId);
          if (connState?.status === "error") {
            return {
              deviceId,
              ok: false,
              skipped: "offline" as const,
              error: connState.lastError || "Device connection error",
            };
          }
          dm.markDeviceCastActivity(deviceId);
          const { slot } = await ensureConnectedSlot(ctx, deviceId);
          const size = await slot.adapter.getDisplaySize();
          const w = Math.max(1, size.width);
          const h = Math.max(1, size.height);
          const ts = Date.now();
          if (gesture.kind === "tap") {
            const nx = clamp01(gesture.nx);
            const ny = clamp01(gesture.ny);
            await slot.adapter.click(Math.round(nx * w), Math.round(ny * h));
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
            const durMs = Math.max(60, Math.min(2500, Number(gesture.durationMs ?? 300) || 300));
            await slot.adapter.swipe(
              Math.round(nx1 * w),
              Math.round(ny1 * h),
              Math.round(nx2 * w),
              Math.round(ny2 * h),
              durMs / 1000,
            );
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
  })
  .post("/api/devices", async ({ req, res, ctx }) => {
    const dm = requireDeviceModule(ctx);
    const body = await readJsonBody<Record<string, unknown>>(req);
    const deviceId = assertStringField(body.deviceId, "deviceId", 128);
    const transportAddr = assertStringField(body.transportAddr, "transportAddr", 256);
    const existed = ctx.deviceRepo.getById(deviceId);
    const scrcpyOverride = parseScrcpyOverrideInput(body.scrcpyOverride);
    const nextMetadata = applyScrcpyOverrideToMetadata(existed?.metadata, scrcpyOverride);
    const saved = ctx.deviceRepo.upsert({
      deviceId,
      platform: assertDevicePlatform(body.platform, "android"),
      name: assertOptionalStringField(body.name, "name", 128) || deviceId,
      transportAddr,
      hardwareSerial: assertOptionalStringField(body.hardwareSerial, "hardwareSerial", 128),
      enabled: assertOptionalBooleanField(body.enabled, "enabled") ?? true,
      metadata: nextMetadata,
    });
    if (saved.enabled && saved.platform === "android") {
      dm.getPolicy(saved.deviceId).evaluate();
    } else {
      dm.disposePolicy(saved.deviceId);
    }
    recordAudit(ctx, req, {
      category: "device",
      action: existed ? "device.update" : "device.register",
      resourceType: "device",
      resourceId: saved.deviceId,
      resourceName: saved.name,
      summary: `${existed ? "Updated" : "Registered"} ${saved.platform} device "${saved.name}"`,
      detail: {
        platform: saved.platform,
        transportAddr:
          saved.platform === "ios"
            ? sanitizeSwiptAddress(saved.transportAddr)
            : saved.transportAddr,
        enabled: saved.enabled,
      },
    });
    sendJson(res, 200, { item: saved });
  })
  .get("/api/leases", ({ res, ctx, url }) => {
    const deviceId = url.searchParams.get("deviceId")?.trim();
    if (deviceId) {
      const owner = ctx.leaseRepo.getOwner(deviceId);
      sendJson(res, 200, { items: owner ? [owner] : [] });
      return;
    }
    sendJson(res, 200, { items: ctx.leaseRepo.listActive() });
  })
  .get("/api/devices/:id/health", async ({ res, ctx, params }) => {
    const deviceId = params.id ?? "";
    const health = await probeDeviceHealth(ctx, deviceId);
    sendJson(res, 200, health);
  })
  .post("/api/devices/:id/connect", async ({ res, ctx, params }) => {
    const deviceId = params.id ?? "";
    const { rec, slot } = await ensureConnectedSlot(ctx, deviceId, true);
    sendJson(res, 200, {
      ok: true,
      deviceId,
      platform: rec.platform,
      transportAddr: slot.adapter.transportAddr,
    });
  })
  .put("/api/devices/:id", async ({ req, res, ctx, params }) => {
    const dm = requireDeviceModule(ctx);
    const deviceId = params.id ?? "";
    if (!deviceId) {
      throw new ValidationError("Invalid device ID");
    }
    const existing = ctx.deviceRepo.getById(deviceId);
    if (!existing) {
      throw new ValidationError(`Unregistered device: ${deviceId}`);
    }
    const body = await readJsonBody<Record<string, unknown>>(req);
    const prevOverride = extractDeviceScrcpyOverride(existing.metadata);
    const scrcpyOverride = parseScrcpyOverrideInput(body.scrcpyOverride);
    const nextMetadata = applyScrcpyOverrideToMetadata(existing.metadata, scrcpyOverride);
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
      metadata: nextMetadata,
    });
    const nextOverride = extractDeviceScrcpyOverride(saved.metadata);
    const scrcpyOverrideChanged =
      scrcpyOverride !== undefined && JSON.stringify(prevOverride) !== JSON.stringify(nextOverride);
    const addrChanged = saved.transportAddr !== existing.transportAddr;
    if (addrChanged) {
      dm.clearDeviceConnectionState(deviceId);
      dm.invalidateDeviceCache(deviceId);
      const staleSlot = dm.gateway.getSlot(deviceId);
      if (staleSlot && staleSlot.transportAddr !== saved.transportAddr) {
        await dm.gateway.unregister(deviceId).catch(() => {});
      }
    }
    if (!saved.enabled) {
      ctx.runManager.clearQueue("device", deviceId, "Device disabled; queued runs cancelled");
    }
    if (saved.enabled && saved.platform === "android") {
      dm.getPolicy(saved.deviceId).evaluate();
      if ((scrcpyOverrideChanged || addrChanged) && dm.scrcpyHub.isStreamRunning(saved.deviceId)) {
        await dm.scrcpyHub
          .restartDeviceStream(saved.deviceId, { resetFallback: true })
          .catch(() => {});
      } else if (addrChanged && dm.scrcpyHub.getViewerCount(saved.deviceId) > 0) {
        await dm.scrcpyHub.ensureDeviceStream(saved.deviceId).catch(() => {});
      }
    } else {
      dm.disposePolicy(saved.deviceId);
    }
    recordAudit(ctx, req, {
      category: "device",
      action: "device.update",
      resourceType: "device",
      resourceId: saved.deviceId,
      resourceName: saved.name,
      summary: `Updated ${saved.platform} device "${saved.name}"`,
      detail: {
        platform: saved.platform,
        transportAddr:
          saved.platform === "ios"
            ? sanitizeSwiptAddress(saved.transportAddr)
            : saved.transportAddr,
        enabled: saved.enabled,
      },
    });
    sendJson(res, 200, { item: saved });
  })
  .delete("/api/devices/:id", async ({ req, res, ctx, params }) => {
    const dm = requireDeviceModule(ctx);
    const deviceId = params.id ?? "";
    if (!deviceId) {
      throw new ValidationError("Invalid device ID");
    }
    const existing = ctx.deviceRepo.getById(deviceId);
    await ctx.runManager.stopTargetRuns("device", deviceId, "Device removed; active runs aborted");
    ctx.patrolRepo.deleteByTarget(deviceId);
    ctx.scheduleRepo.deleteStatesForTarget(deviceId);
    ctx.scriptMetaRepo.removeTargetFromAllScripts(deviceId);
    const refCleanup = cleanupDeviceReferences(ctx, deviceId);
    dm.disposePolicy(deviceId);
    await dm.scrcpyHub.stopDeviceStream(deviceId).catch(() => {});
    const deleted = ctx.deviceRepo.delete(deviceId);
    await dm.gateway.unregister(deviceId);
    dm.invalidateDeviceCache(deviceId);
    dm.clearDeviceConnectionState(deviceId);
    if (deleted) {
      recordAudit(ctx, req, {
        category: "device",
        action: "device.delete",
        resourceType: "device",
        resourceId: deviceId,
        resourceName: existing?.name ?? deviceId,
        summary: `Deleted device "${existing?.name ?? deviceId}"`,
        detail: { platform: existing?.platform },
      });
    }
    sendJson(res, 200, { deleted, deviceId, ...refCleanup });
  });
