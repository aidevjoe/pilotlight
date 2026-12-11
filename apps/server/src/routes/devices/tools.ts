import fs from "node:fs/promises";
import path from "node:path";
import { ValidationError } from "@pilot/contracts";
import { ScreenReader, parseUiHierarchy } from "@pilot/core";
import {
  type AdbLogcatLevel,
  adbClearLogcat,
  adbGetForegroundInfo,
  adbGetPidOfPackage,
  adbInstallApk,
  adbPushFile,
  parseLogcatLine,
  spawnAdbLogcat,
} from "@pilot/device-gateway";
import { matchTemplateImage } from "@pilot/script-runner";
import type { ScriptPermission } from "@pilot/script-sdk";
import {
  applySecurityHeaders,
  assertOptionalBooleanField,
  assertOptionalStringField,
  assertStringField,
  readJsonBody,
  safeDecodeURIComponent,
  sendJson,
  writeRequestBodyToTempFile,
} from "../../http-utils.js";
import { Router } from "../../router.js";
import { toScreenNode } from "../../scripts/session-device-handle.js";
import {
  MAX_LOGCAT_STREAMS,
  activeDeviceStreamCleanups,
  activeLogcatCleanups,
  ensureConnectedSlot,
  resolveDeviceOcrBackend,
} from "./helpers.js";

export const devicesToolsRouter = new Router()
  // ---------- 设备 OCR 诊断与恢复 ----------
  .post("/api/devices/:id/ocr/ensure", async ({ req, res, ctx, params }) => {
    const deviceId = params.id ?? "";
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
  })
  .post("/api/devices/:id/ocr/test", async ({ res, ctx, params }) => {
    const deviceId = params.id ?? "";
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
  })
  // ---------- 页面检查器（UI 树 + OCR + ONNX 视觉）----------
  .post("/api/devices/:id/inspect", async ({ req, res, ctx, params }) => {
    const deviceId = params.id ?? "";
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
      return;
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
  })
  // ---------- 文件上传 / APK 安装 ----------
  .post("/api/devices/:id/files/upload", async ({ req, res, ctx, params }) => {
    const deviceId = params.id ?? "";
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
  })
  // ---------- 前台探针与 DeepLink ----------
  .get("/api/devices/:id/foreground", async ({ res, ctx, params }) => {
    const deviceId = params.id ?? "";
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
      return;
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
  })
  .post("/api/devices/:id/open-url", async ({ req, res, ctx, params }) => {
    const deviceId = params.id ?? "";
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
  })
  // ---------- 模板图像匹配测试 ----------
  .post("/api/devices/:id/match-template", async ({ req, res, ctx, params }) => {
    const deviceId = params.id ?? "";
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
  })
  // ---------- Android Logcat SSE 与清理 ----------
  .get("/api/devices/:id/logcat/stream", async ({ req, res, ctx, url, params }) => {
    const deviceId = params.id ?? "";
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
      return;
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
    res.on("error", cleanup);
  })
  .post("/api/devices/:id/logcat/clear", async ({ res, ctx, params }) => {
    const deviceId = params.id ?? "";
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
  })
  // ---------- IDE 分屏代码片段联调 ----------
  .post("/api/devices/:id/eval-snippet", async ({ req, res, ctx, params }) => {
    const deviceId = params.id ?? "";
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
    const paramsObj =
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
      params: paramsObj,
    });
    sendJson(res, 200, result);
  });
