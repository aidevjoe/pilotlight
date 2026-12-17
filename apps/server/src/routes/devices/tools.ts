import fs from "node:fs/promises";
import path from "node:path";
import { ValidationError } from "@pilot/contracts";
import {
  AdbCliRunner,
  type AdbLogcatLevel,
  adbClearLogcat,
  adbGetForegroundInfo,
  adbGetPidOfPackage,
  adbInstallApk,
  adbPushFile,
  parseLogcatLine,
  parseUiHierarchy,
  ScreenReader,
  spawnAdbLogcat,
} from "@pilot/device-gateway";
import type { ScriptPermission } from "@pilot/script-sdk";
import { recordAudit } from "../../audit.js";
import {
  applySecurityHeaders,
  assertOptionalBooleanField,
  assertOptionalObjectArray,
  assertOptionalStringField,
  assertStringField,
  readJsonBody,
  safeDecodeURIComponent,
  sendJson,
  writeRequestBodyToTempFile,
} from "../../http-utils.js";
import { Router } from "../../router.js";
import { toScreenNode } from "../../scripts/session-device-handle.js";
import { executeTemplateMatch } from "../../vision/template-match-service.js";
import {
  activeDeviceStreamCleanups,
  activeLogcatCleanups,
  ensureConnectedSlot,
  ensureDeviceOcr,
  MAX_LOGCAT_STREAMS,
  resolveDeviceOcrBackend,
} from "./helpers.js";

export const devicesToolsRouter = new Router()
  // ---------- 设备 OCR 诊断与恢复 ----------
  .post("/api/devices/:id/ocr/ensure", async ({ req, res, ctx, params }) => {
    const deviceId = params.id ?? "";
    const body = await readJsonBody<{ forceRestart?: boolean }>(req).catch(() => ({
      forceRestart: false,
    }));
    const result = await ensureDeviceOcr(ctx, deviceId, {
      forceRestart: Boolean(body.forceRestart),
    });
    sendJson(res, 200, result);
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
  // ---------- 页面检查器（UI 树 + OCR）----------
  .post("/api/devices/:id/inspect", async ({ req, res, ctx, params }) => {
    const deviceId = params.id ?? "";
    const started = Date.now();
    const body = await readJsonBody<{
      source?: "auto" | "tree" | "ocr" | "full";
      includeScreenshot?: boolean;
    }>(req).catch(() => ({
      source: undefined,
      includeScreenshot: undefined,
    }));
    const source = (body.source ?? "auto") as string;
    if (source !== "auto" && source !== "tree" && source !== "ocr" && source !== "full") {
      throw new ValidationError(`Unsupported inspect source: ${source}`);
    }
    const includeScreenshot = Boolean(body.includeScreenshot);
    const { rec, slot } = await ensureConnectedSlot(ctx, deviceId);

    if (source === "tree") {
      const size = await slot.adapter.getDisplaySize();
      const xml = await slot.adapter.dumpHierarchy();
      const parsed = parseUiHierarchy(xml, size.width, size.height);
      const packageName = parsed.packageName || (await slot.adapter.currentApp().catch(() => ""));
      const nodes = parsed.nodes.map(toScreenNode);
      const image = includeScreenshot ? await slot.adapter.screenshot() : undefined;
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
    const image = includeScreenshot ? (obs.image ?? (await slot.adapter.screenshot())) : undefined;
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
      screenshotBase64?: string;
      logicalSize?: { width?: number; height?: number };
      threshold?: number;
      mode?: "auto" | "pixel" | "edge" | "mask";
      region?: [number, number, number, number];
      scales?: number[];
      templateBaseWidth?: number;
      grayscale?: boolean;
      maxResults?: number;
    }>(req, 16 * 1024 * 1024);

    const result = await executeTemplateMatch(ctx, {
      ...body,
      deviceId,
    });
    sendJson(res, 200, {
      ok: true,
      deviceId,
      source: result.source,
      width: result.width,
      height: result.height,
      elapsedMs: result.elapsedMs,
      hits: result.hits,
      ...(result.source === "live"
        ? {
            screenshotMime: result.screenshotMime,
            screenshotBase64: Buffer.from(result.screenshotBytes).toString("base64"),
          }
        : {}),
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
  // ---------- Android ADB Shell 快速执行 ----------
  .post("/api/devices/:id/shell", async ({ req, res, ctx, params }) => {
    const deviceId = params.id ?? "";
    const body = await readJsonBody<{ command?: unknown; timeoutMs?: unknown }>(req);
    const command = assertStringField(body.command, "command", 4096).trim();
    if (!command) {
      throw new ValidationError("Shell command cannot be empty");
    }
    const rawTimeout = Number(body.timeoutMs ?? 15_000);
    const timeoutMs = Number.isFinite(rawTimeout)
      ? Math.min(30_000, Math.max(1_000, Math.round(rawTimeout)))
      : 15_000;
    const existing = ctx.deviceRepo.getById(deviceId);
    if (!existing) {
      throw new ValidationError(`Unregistered device: ${deviceId}`);
    }
    if (existing.platform !== "android") {
      throw new ValidationError(
        `Device ${deviceId} uses platform ${existing.platform}; ADB Shell is only supported on Android`,
      );
    }
    const { rec } = await ensureConnectedSlot(ctx, deviceId);
    const started = Date.now();
    const shellArgs = command.startsWith("-")
      ? ["-s", rec.transportAddr, "shell", "--", command]
      : ["-s", rec.transportAddr, "shell", command];
    const result = await new AdbCliRunner().run(shellArgs, timeoutMs);
    const maxChars = 65_536;
    const stdoutTruncated = result.stdout.length > maxChars;
    const stderrTruncated = result.stderr.length > maxChars;
    const stdout = stdoutTruncated ? result.stdout.slice(0, maxChars) : result.stdout;
    const stderr = stderrTruncated ? result.stderr.slice(0, maxChars) : result.stderr;
    const durationMs = Math.max(1, Date.now() - started);
    const truncated = stdoutTruncated || stderrTruncated;
    const summaryCmd = command.length > 120 ? `${command.slice(0, 120)}…` : command;
    recordAudit(ctx, req, {
      category: "device",
      action: "device.shell",
      outcome: result.exitCode === 0 ? "success" : "failure",
      resourceType: "device",
      resourceId: deviceId,
      resourceName: rec.name,
      summary: `ADB shell on ${rec.name}: ${summaryCmd} (exit ${result.exitCode})`,
      detail: {
        command: summaryCmd,
        exitCode: result.exitCode,
        durationMs,
        truncated,
      },
    });
    sendJson(res, 200, {
      ok: result.exitCode === 0,
      deviceId,
      command,
      exitCode: result.exitCode,
      stdout,
      stderr,
      truncated,
      durationMs,
    });
  })
  // ---------- IDE 分屏代码片段 / 草稿脚本联调 ----------
  .post("/api/devices/:id/eval-snippet", async ({ req, res, ctx, params }) => {
    const deviceId = params.id ?? "";
    const body = await readJsonBody<{
      mode?: unknown;
      code?: unknown;
      entry?: unknown;
      files?: unknown;
      language?: unknown;
      scriptId?: unknown;
      permissions?: unknown;
      accountEnv?: unknown;
      allowedEnv?: unknown;
      timeoutMs?: unknown;
      dryRun?: unknown;
      params?: unknown;
    }>(req, 3 * 1024 * 1024);
    const mode = body.mode === "script" ? "script" : "snippet";
    const language = body.language === "js" ? "js" : "ts";
    let code: string | undefined;
    if (mode === "script") {
      code = assertOptionalStringField(body.code, "code", 512_000);
    } else {
      code = assertStringField(body.code, "code", 64_000);
      if (!code.trim()) {
        throw new ValidationError("Snippet code cannot be empty");
      }
    }
    const entry = assertOptionalStringField(body.entry, "entry", 256)?.trim();
    const rawFiles = assertOptionalObjectArray(body.files, "files", 100);
    const files = rawFiles?.map((rec, idx) => ({
      path: assertStringField(rec.path, `files[${idx}].path`, 256),
      content: typeof rec.content === "string" ? rec.content : "",
    }));
    const scriptId = assertOptionalStringField(body.scriptId, "scriptId", 128)?.trim();
    const permissions = Array.isArray(body.permissions)
      ? body.permissions.filter((p): p is ScriptPermission => typeof p === "string")
      : undefined;
    const accountEnv = assertOptionalStringField(body.accountEnv, "accountEnv", 128)?.trim();
    const allowedEnv = Array.isArray(body.allowedEnv)
      ? body.allowedEnv
          .filter((v): v is string => typeof v === "string")
          .map((v) => v.trim())
          .filter(Boolean)
      : undefined;
    const defaultTimeout = mode === "script" ? 60_000 : 20_000;
    const timeoutRaw = Number(body.timeoutMs ?? defaultTimeout);
    const timeoutMs = Number.isFinite(timeoutRaw) ? timeoutRaw : defaultTimeout;
    const dryRun = assertOptionalBooleanField(body.dryRun, "dryRun") ?? false;
    const paramsObj =
      body.params && typeof body.params === "object" && !Array.isArray(body.params)
        ? (body.params as Record<string, unknown>)
        : undefined;

    const abortController = new AbortController();
    const onAbort = () => abortController.abort();
    req.on("aborted", onAbort);
    const onClose = () => {
      if (!res.writableEnded) abortController.abort();
    };
    res.on("close", onClose);

    let result: Awaited<ReturnType<typeof ctx.runManager.runSnippetEval>>;
    try {
      result = await ctx.runManager.runSnippetEval({
        targetKind: "device",
        targetId: deviceId,
        mode,
        code,
        entry,
        files,
        language,
        scriptId,
        permissions,
        accountEnv,
        allowedEnv,
        timeoutMs,
        dryRun,
        params: paramsObj,
        signal: abortController.signal,
      });
    } finally {
      req.off("aborted", onAbort);
      res.off("close", onClose);
    }
    sendJson(res, 200, result);
  });
