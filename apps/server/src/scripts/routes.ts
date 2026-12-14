import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  DEFAULT_HEADLESS_POOL_ID,
  isHeadlessTargetId,
  type ScriptRecord,
  type TargetKind,
  ValidationError,
} from "@pilot/contracts";
import {
  BUILTIN_TEMPLATES,
  createZipBuffer,
  getTemplate,
  packageTemplate,
} from "@pilot/script-runner";
import {
  getSdkDts,
  type ScriptManifest,
  type ScriptPlatform,
  type ScriptTargetApp,
  type ScriptTaskKindOption,
  type ScriptTriggerMode,
  type ScriptPermission as SdkPermission,
} from "@pilot/script-sdk";
import { recordAudit } from "../audit.js";
import { cleanupScriptReferences } from "../cleanup-references.js";
import type { ControlPlaneContext } from "../context.js";
import {
  applySecurityHeaders,
  assertOptionalBooleanField,
  assertOptionalPlainObject,
  assertOptionalStringField,
  assertStringField,
  PayloadTooLargeError,
  readJsonBody,
  sendJson,
} from "../http-utils.js";
import { Router } from "../router.js";
import { parseOptionalRecovery } from "../validation/recovery.js";
import { mergeScriptEntriesState } from "./script-entries.js";
import {
  buildScriptResponseItem,
  collectExportFiles,
  isEditableScriptTextFile,
  normalizeEditorFilePath,
  pruneOldScriptVersions,
  readEntrySource,
  rollbackScriptVersion,
  saveEditableScript,
  syncInstalledVersionToRepos,
} from "./script-service.js";

async function readBinaryBody(req: IncomingMessage, maxBytes = 12 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new PayloadTooLargeError(`Uploaded package exceeds size limit (${maxBytes} bytes)`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function resolveScriptAssetContext(ctx: ControlPlaneContext, scriptId: string) {
  const item = ctx.scriptRepo.getById(scriptId);
  if (!item) {
    return null;
  }
  const activeVer = ctx.scriptVersionRepo.getActive(scriptId);
  if (!activeVer) {
    throw new ValidationError(
      `Script ${scriptId} has no active version directory yet; save the script first`,
    );
  }
  let installDir = activeVer.installDir;
  try {
    const onDisk = await ctx.scriptInstaller.getVersion(scriptId, activeVer.version);
    if (onDisk?.installDir) installDir = onDisk.installDir;
  } catch {
    // 回退使用 DB 中记录的路径
  }
  const rootReal = realpathSync(installDir);

  const resolveSafeAssetTarget = (rawPath: string) => {
    const rel = normalizeEditorFilePath(rawPath);
    if (!/\.(?:png|jpe?g|webp)$/i.test(rel)) {
      throw new ValidationError("Image assets must be .png, .jpg, .jpeg, or .webp");
    }
    const full = path.resolve(rootReal, rel);
    if (full !== rootReal && !full.startsWith(`${rootReal}${path.sep}`)) {
      throw new ValidationError(`Asset path escapes script directory: ${rawPath}`);
    }
    return { rel, full };
  };

  const listAssets = () =>
    collectExportFiles(rootReal)
      .filter((f) => f.name !== "manifest.json" && !isEditableScriptTextFile(f.name))
      .map((f) => ({ path: f.name, sizeBytes: f.content.byteLength }))
      .sort((a, b) => a.path.localeCompare(b.path));

  return { activeVer, rootReal, resolveSafeAssetTarget, listAssets };
}

const scriptRouter = new Router()
  // ---------- 脚本 SDK 类型与内置模板 ----------
  .get("/api/scripts/sdk.d.ts", ({ res }) => {
    res.statusCode = 200;
    applySecurityHeaders(res);
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="pilot-script-sdk.d.ts"');
    res.setHeader("Cache-Control", "no-store");
    res.end(getSdkDts());
  })
  .get("/api/scripts/templates", ({ res }) => {
    sendJson(res, 200, {
      items: BUILTIN_TEMPLATES.map((tpl) => ({
        id: tpl.id,
        manifest: tpl.manifest,
        entrySource: tpl.files[tpl.manifest.entry] ?? "",
      })),
    });
  })
  .post("/api/scripts/templates/install", async ({ req, res, ctx }) => {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const templateId = assertStringField(body.templateId, "templateId", 128);
    const tpl = getTemplate(templateId);
    if (!tpl) {
      throw new ValidationError(`Template not found: ${templateId}`);
    }
    const zipBuf = packageTemplate(tpl.id);
    const installed = await ctx.scriptInstaller.installZip(zipBuf, { activate: true });
    const record = syncInstalledVersionToRepos(
      ctx,
      installed,
      tpl.files[tpl.manifest.entry] ?? "",
      true,
    );
    await pruneOldScriptVersions(ctx, installed.id);
    recordAudit(ctx, req, {
      category: "script",
      action: "script.install_template",
      resourceType: "script",
      resourceId: record.scriptId,
      resourceName: record.name,
      summary: `Installed template script "${record.name}" (v${record.version})`,
      detail: { templateId: tpl.id, version: record.version },
    });
    sendJson(res, 200, { item: buildScriptResponseItem(ctx, record), version: installed });
  })
  // ---------- 脚本安装（ZIP 上传）/ 列表 / 创建与更新 ----------
  .post("/api/scripts/install-zip", async ({ req, res, ctx, url }) => {
    const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
    let zipBuffer: Buffer;
    let expectedSha256: string | undefined;

    if (contentType.includes("application/json")) {
      const body = await readJsonBody<Record<string, unknown>>(req, 14 * 1024 * 1024);
      const zipBase64 = assertStringField(body.zipBase64, "zipBase64", 18 * 1024 * 1024);
      zipBuffer = Buffer.from(zipBase64, "base64");
      expectedSha256 = assertOptionalStringField(body.expectedSha256, "expectedSha256", 128);
    } else {
      zipBuffer = await readBinaryBody(req);
      expectedSha256 = url.searchParams.get("expectedSha256")?.trim() || undefined;
    }

    const installed = await ctx.scriptInstaller.installZip(zipBuffer, {
      expectedSha256,
      activate: true,
    });
    const prevRecord = ctx.scriptRepo.getById(installed.id);
    const previousVersion = prevRecord?.version;
    const entrySource = readEntrySource(installed.installDir, installed.manifest.entry);
    const record = syncInstalledVersionToRepos(ctx, installed, entrySource);
    await pruneOldScriptVersions(ctx, installed.id);
    recordAudit(ctx, req, {
      category: "script",
      action: "script.install_zip",
      resourceType: "script",
      resourceId: record.scriptId,
      resourceName: record.name,
      summary: `${previousVersion ? "Upgraded" : "Installed"} script "${record.name}" from ZIP (v${record.version})`,
      detail: {
        version: record.version,
        upgraded: Boolean(previousVersion),
        previousVersion,
        permissions: record.manifest.permissions,
      },
    });
    sendJson(res, 200, {
      item: buildScriptResponseItem(ctx, record),
      version: installed,
      upgraded: Boolean(previousVersion),
      previousVersion,
    });
  })
  .get("/api/scripts", ({ res, ctx }) => {
    const items = ctx.scriptRepo.list().map((item) => buildScriptResponseItem(ctx, item));
    sendJson(res, 200, { items });
  })
  .post("/api/scripts", async ({ req, res, ctx }) => {
    const body = await readJsonBody<{
      scriptId?: string;
      name?: string;
      version?: string;
      minPilotVersion?: string;
      entry?: string;
      runtime?: ScriptRecord["runtime"];
      sourceCode?: string;
      files?: Array<{ path?: string; content?: string }>;
      manifest?: ScriptManifest & {
        permissions?: SdkPermission[];
        params?: Record<string, unknown>;
      };
      permissions?: SdkPermission[];
      timeoutMs?: number;
      description?: string;
      author?: string;
      authorUrl?: string;
      repository?: string;
      targetApp?: ScriptTargetApp;
      tags?: string[];
      triggerMode?: ScriptTriggerMode;
      platforms?: ScriptPlatform[];
      taskKinds?: ScriptTaskKindOption[];
      accountEnv?: string;
      allowedEnv?: string[];
      params?: ScriptManifest["params"];
      enabled?: boolean;
    }>(req);
    if (!body.scriptId || !body.name) {
      throw new ValidationError("Script is missing required fields: scriptId / name");
    }
    const scriptId = assertStringField(body.scriptId, "scriptId", 64);
    const name = assertStringField(body.name, "name", 100);
    const version =
      assertOptionalStringField(body.version, "version", 64) ??
      assertOptionalStringField(body.manifest?.version, "manifest.version", 64) ??
      "1.0.0";
    const entryRaw =
      assertOptionalStringField(body.entry, "entry", 128) ??
      assertOptionalStringField(body.manifest?.entry, "manifest.entry", 128) ??
      "index.ts";
    const authorUrl = assertOptionalStringField(body.authorUrl, "authorUrl", 512);
    const repository = assertOptionalStringField(body.repository, "repository", 512);
    const files = Array.isArray(body.files)
      ? body.files.map((f) => {
          if (!f || typeof f.path !== "string") {
            throw new ValidationError("One or more items in files are missing path");
          }
          return { path: f.path, content: typeof f.content === "string" ? f.content : "" };
        })
      : undefined;

    const prevScript = ctx.scriptRepo.getById(scriptId);
    const minPilotVersion =
      body.minPilotVersion !== undefined
        ? (assertOptionalStringField(body.minPilotVersion, "minPilotVersion", 64) ?? "")
        : assertOptionalStringField(body.manifest?.minPilotVersion, "manifest.minPilotVersion", 64);
    const { item, installed } = await saveEditableScript(ctx, {
      scriptId,
      name,
      version,
      minPilotVersion,
      entry: entryRaw,
      sourceCode: body.sourceCode,
      files,
      permissions: body.permissions ?? (body.manifest?.permissions as SdkPermission[] | undefined),
      timeoutMs: body.timeoutMs ?? body.manifest?.timeoutMs,
      description: body.description ?? body.manifest?.description,
      author: body.author,
      authorUrl,
      repository,
      targetApp: body.targetApp,
      tags: body.tags,
      triggerMode: body.triggerMode,
      platforms: body.platforms,
      taskKinds: body.taskKinds,
      accountEnv: body.accountEnv !== undefined ? body.accountEnv : body.manifest?.accountEnv,
      allowedEnv: body.allowedEnv !== undefined ? body.allowedEnv : body.manifest?.allowedEnv,
      params: (body.params ?? body.manifest?.params) as ScriptManifest["params"],
      enabled: body.enabled,
    });
    recordAudit(ctx, req, {
      category: "script",
      action: "script.save",
      resourceType: "script",
      resourceId: scriptId,
      resourceName: name,
      summary: `${prevScript ? "Updated" : "Created"} script "${name}" (v${installed.version})`,
      detail: {
        isNew: !prevScript,
        version: installed.version,
        permissions: installed.manifest.permissions,
        accountEnv: installed.manifest.accountEnv,
      },
    });
    sendJson(res, 200, { item, version: installed });
  })
  // ---------- 脚本运行取消、子入口开关、参数/设备/启停/回滚/运行 ----------
  .post("/api/scripts/runs/:runId/cancel", ({ res, ctx, params }) => {
    const runId = params.runId ?? "";
    const resStop = ctx.runManager.stopRun(runId, "Script run cancelled by user");
    sendJson(res, 200, resStop);
  })
  .post("/api/scripts/:id/entries/:entryId/toggle", async ({ req, res, ctx, params }) => {
    const scriptId = params.id ?? "";
    const entryId = params.entryId ?? "";
    const existing = ctx.scriptRepo.getById(scriptId);
    if (!existing) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return;
    }
    const activeVer = ctx.scriptVersionRepo.getActive(scriptId);
    const activeManifest = activeVer?.manifest as Partial<ScriptManifest> | undefined;
    const targetEntry = activeManifest?.entries?.find((e) => e.id === entryId);
    if (!targetEntry) {
      sendJson(res, 404, { error: "SCRIPT_ENTRY_NOT_FOUND", scriptId, entryId });
      return;
    }
    const body = await readJsonBody<{ enabled?: boolean }>(req).catch(() => ({
      enabled: undefined,
    }));
    const currentOverrides = ctx.scriptMetaRepo.getEntryEnabledMap(scriptId);
    const currentEnabled =
      currentOverrides[entryId] !== undefined
        ? Boolean(currentOverrides[entryId])
        : (targetEntry.defaultEnabled ?? true);
    const nextEnabled = body.enabled !== undefined ? Boolean(body.enabled) : !currentEnabled;
    const updatedOverrides = ctx.scriptMetaRepo.setEntryEnabled(scriptId, entryId, nextEnabled);
    const savedParamsMap = ctx.scriptMetaRepo.getSavedParamsMap(scriptId);
    const entries = mergeScriptEntriesState(activeManifest, updatedOverrides, savedParamsMap);
    recordAudit(ctx, req, {
      category: "script",
      action: "script.entry_toggle",
      resourceType: "script",
      resourceId: scriptId,
      resourceName: existing.name,
      summary: `${nextEnabled ? "Enabled" : "Disabled"} entry "${entryId}" on script "${existing.name}"`,
      detail: { entryId, enabled: nextEnabled },
    });
    sendJson(res, 200, { scriptId, entryId, enabled: nextEnabled, entries });
  })
  .post("/api/scripts/:id/params", async ({ req, res, ctx, params }) => {
    const scriptId = params.id ?? "";
    if (!ctx.scriptRepo.getById(scriptId)) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return;
    }
    const body = await readJsonBody<Record<string, unknown>>(req);
    const entryId = assertOptionalStringField(body.entryId, "entryId", 128);
    if (entryId) {
      const activeVer = ctx.scriptVersionRepo.getActive(scriptId);
      const activeManifest = activeVer?.manifest as Partial<ScriptManifest> | undefined;
      const targetEntry = activeManifest?.entries?.find((e) => e.id === entryId);
      if (!targetEntry) {
        sendJson(res, 404, { error: "SCRIPT_ENTRY_NOT_FOUND", scriptId, entryId });
        return;
      }
    }
    const paramValues =
      body.params === null || body.params === undefined
        ? null
        : assertOptionalPlainObject(body.params, "params");
    const savedParams = ctx.scriptMetaRepo.setSavedParams(scriptId, paramValues, entryId);
    sendJson(res, 200, { scriptId, entryId, savedParams });
  })
  .post("/api/scripts/:id/devices", async ({ req, res, ctx, params }) => {
    const scriptId = params.id ?? "";
    if (!ctx.scriptRepo.getById(scriptId)) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return;
    }
    const body = await readJsonBody<{ deviceIds?: string[] }>(req).catch(() => ({
      deviceIds: [],
    }));
    const targetDevices = ctx.scriptMetaRepo.setTargetBindings(
      scriptId,
      Array.isArray(body.deviceIds) ? body.deviceIds : [],
    );
    recordAudit(ctx, req, {
      category: "script",
      action: "script.target_devices",
      resourceType: "script",
      resourceId: scriptId,
      summary: `Updated target devices for script "${scriptId}" (${targetDevices.length} device(s))`,
      detail: { targetDevices },
    });
    sendJson(res, 200, { scriptId, targetDevices });
  })
  .post("/api/scripts/:id/toggle", async ({ req, res, ctx, params }) => {
    const scriptId = params.id ?? "";
    const existing = ctx.scriptRepo.getById(scriptId);
    if (!existing) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return;
    }
    const body = await readJsonBody<{ enabled?: boolean }>(req).catch(() => ({
      enabled: undefined,
    }));
    const nextEnabled = body.enabled !== undefined ? Boolean(body.enabled) : !existing.enabled;
    const updated = ctx.scriptRepo.upsert({
      ...existing,
      enabled: nextEnabled,
    });
    recordAudit(ctx, req, {
      category: "script",
      action: "script.toggle",
      resourceType: "script",
      resourceId: scriptId,
      resourceName: existing.name,
      summary: `${nextEnabled ? "Enabled" : "Disabled"} script "${existing.name}"`,
      detail: { enabled: nextEnabled },
    });
    sendJson(res, 200, { item: updated });
  })
  .post("/api/scripts/:id/rollback", async ({ req, res, ctx, params }) => {
    const scriptId = params.id ?? "";
    const fromVersion = ctx.scriptRepo.getById(scriptId)?.version;
    const body = await readJsonBody<{ targetVersion?: string }>(req).catch(() => ({
      targetVersion: undefined,
    }));
    const result = await rollbackScriptVersion(ctx, scriptId, body.targetVersion);
    if (!result) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return;
    }
    recordAudit(ctx, req, {
      category: "script",
      action: "script.rollback",
      resourceType: "script",
      resourceId: scriptId,
      resourceName: result.item.name,
      summary: `Rolled back script "${result.item.name}" from v${fromVersion} to v${result.rolled.version}`,
      detail: { fromVersion, toVersion: result.rolled.version },
    });
    sendJson(res, 200, {
      item: result.item,
      activeVersion: result.rolled.version,
    });
  })
  .post("/api/scripts/:id/run", async ({ req, res, ctx, params }) => {
    const scriptId = params.id ?? "";
    if (!ctx.scriptRepo.getById(scriptId)) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return;
    }
    const body = await readJsonBody<Record<string, unknown>>(req);
    const targetKindRaw = assertOptionalStringField(body.targetKind, "targetKind", 16);
    if (targetKindRaw && targetKindRaw !== "device" && targetKindRaw !== "headless") {
      throw new ValidationError(
        `Invalid targetKind: ${targetKindRaw} (expected "device" or "headless")`,
      );
    }
    const rawTargetId = assertOptionalStringField(body.targetId, "targetId", 128)?.trim();
    const targetKind: TargetKind =
      (targetKindRaw as TargetKind | undefined) ??
      (rawTargetId && isHeadlessTargetId(rawTargetId) ? "headless" : "device");
    const targetId =
      targetKind === "headless"
        ? rawTargetId || DEFAULT_HEADLESS_POOL_ID
        : assertStringField(body.targetId, "targetId", 128).trim();
    const busyPolicyRaw = assertOptionalStringField(body.busyPolicy, "busyPolicy", 16);
    const recovery = targetKind === "headless" ? parseOptionalRecovery(body.recovery) : undefined;
    const item = await ctx.runManager.startScriptRun({
      targetKind,
      targetId,
      scriptId,
      entryId: assertOptionalStringField(body.entryId, "entryId", 128),
      dryRun: assertOptionalBooleanField(body.dryRun, "dryRun"),
      params: assertOptionalPlainObject(body.params, "params"),
      busyPolicy: busyPolicyRaw === "reject" ? "reject" : "queue",
      recovery,
    });
    sendJson(res, 202, { item });
  })
  // ---------- 版本管理 ----------
  .post("/api/scripts/:id/versions/prune", async ({ req, res, ctx, params }) => {
    const scriptId = params.id ?? "";
    const existing = ctx.scriptRepo.getById(scriptId);
    if (!existing) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return;
    }
    const inactiveBefore = ctx.scriptVersionRepo.listByScript(scriptId).filter((v) => !v.isActive);
    const removedVersions = await pruneOldScriptVersions(ctx, scriptId, 1);
    const runningInactive = inactiveBefore
      .filter((v) => ctx.runManager.isScriptVersionRunning(scriptId, v.version))
      .map((v) => v.version);
    if (inactiveBefore.length > 0 && removedVersions.length === 0 && runningInactive.length > 0) {
      sendJson(res, 409, {
        error: "SCRIPT_VERSION_IN_USE",
        message: `Older version(s) (${runningInactive.map((v) => `v${v}`).join(", ")}) are currently in use by active runs; wait until they finish`,
      });
      return;
    }
    if (removedVersions.length > 0) {
      recordAudit(ctx, req, {
        category: "script",
        action: "script.versions_prune",
        resourceType: "script",
        resourceId: scriptId,
        resourceName: existing.name,
        summary: `Pruned ${removedVersions.length} old version(s) of script "${existing.name}"`,
        detail: { removedVersions },
      });
    }
    sendJson(res, 200, {
      ok: true,
      scriptId,
      removedVersions,
      skippedRunningVersions: runningInactive,
      item: buildScriptResponseItem(ctx, existing),
    });
  })
  .delete("/api/scripts/:id/versions/:version", async ({ req, res, ctx, params }) => {
    const scriptId = params.id ?? "";
    const version = params.version ?? "";
    const existing = ctx.scriptRepo.getById(scriptId);
    if (!existing) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return;
    }
    const versions = ctx.scriptVersionRepo.listByScript(scriptId);
    const target = versions.find((v) => v.version === version);
    if (!target) {
      sendJson(res, 404, { error: "SCRIPT_VERSION_NOT_FOUND", scriptId, version });
      return;
    }
    if (target.isActive) {
      sendJson(res, 409, {
        error: "CANNOT_DELETE_ACTIVE_VERSION",
        message: `Version v${version} is currently active and cannot be deleted`,
      });
      return;
    }
    if (ctx.runManager.isScriptVersionRunning(scriptId, version)) {
      sendJson(res, 409, {
        error: "SCRIPT_VERSION_IN_USE",
        message: `Version v${version} is in use by an active run; wait until it finishes`,
      });
      return;
    }
    await ctx.scriptInstaller.uninstallVersion(scriptId, version);
    const deleted = ctx.scriptVersionRepo.deleteVersion(scriptId, version);
    if (deleted) {
      recordAudit(ctx, req, {
        category: "script",
        action: "script.version_delete",
        resourceType: "script",
        resourceId: scriptId,
        resourceName: existing.name,
        summary: `Deleted version v${version} of script "${existing.name}"`,
        detail: { version },
      });
    }
    sendJson(res, 200, {
      ok: true,
      deleted,
      scriptId,
      version,
      item: buildScriptResponseItem(ctx, existing),
    });
  })
  // ---------- 脚本静态资源（模板图）----------
  .get("/api/scripts/:id/assets", async ({ res, ctx, url, params }) => {
    const scriptId = params.id ?? "";
    const assetCtx = await resolveScriptAssetContext(ctx, scriptId);
    if (!assetCtx) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return;
    }
    const rawAssetPath = url.searchParams.get("path")?.trim() ?? "";
    if (!rawAssetPath) {
      sendJson(res, 200, {
        scriptId,
        version: assetCtx.activeVer.version,
        assets: assetCtx.listAssets(),
      });
      return;
    }
    const { rel, full } = assetCtx.resolveSafeAssetTarget(rawAssetPath);
    if (!existsSync(full)) {
      sendJson(res, 404, { error: "ASSET_NOT_FOUND", path: rel });
      return;
    }
    const realTarget = realpathSync(full);
    if (
      realTarget !== assetCtx.rootReal &&
      !realTarget.startsWith(`${assetCtx.rootReal}${path.sep}`)
    ) {
      throw new ValidationError(`Asset symlink escapes script directory: ${rel}`);
    }
    const buf = readFileSync(realTarget);
    const ext = path.extname(rel).toLowerCase();
    const mime =
      ext === ".jpg" || ext === ".jpeg"
        ? "image/jpeg"
        : ext === ".webp"
          ? "image/webp"
          : "image/png";
    res.statusCode = 200;
    applySecurityHeaders(res);
    res.setHeader("Content-Type", mime);
    res.setHeader("Cache-Control", "no-store");
    res.end(buf);
  })
  .post("/api/scripts/:id/assets", async ({ req, res, ctx, params }) => {
    const scriptId = params.id ?? "";
    const assetCtx = await resolveScriptAssetContext(ctx, scriptId);
    if (!assetCtx) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return;
    }
    const body = await readJsonBody<{ assetPath?: string; imageBase64?: string }>(
      req,
      8 * 1024 * 1024,
    );
    const rawAssetPath = assertStringField(body.assetPath, "assetPath", 200).trim();
    const rawB64 = assertStringField(body.imageBase64, "imageBase64", 10 * 1024 * 1024).trim();
    const { rel, full } = assetCtx.resolveSafeAssetTarget(rawAssetPath);
    const cleanedB64 = rawB64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "");
    const bytes = Buffer.from(cleanedB64, "base64");
    if (bytes.byteLength < 16 || bytes.byteLength > 6 * 1024 * 1024) {
      throw new ValidationError("Image asset size must be between 16B and 6MB");
    }
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, bytes);
    sendJson(res, 200, {
      ok: true,
      scriptId,
      path: rel,
      sizeBytes: bytes.byteLength,
      assets: assetCtx.listAssets(),
    });
  })
  .delete("/api/scripts/:id/assets", async ({ res, ctx, url, params }) => {
    const scriptId = params.id ?? "";
    const assetCtx = await resolveScriptAssetContext(ctx, scriptId);
    if (!assetCtx) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return;
    }
    const rawAssetPath = url.searchParams.get("path")?.trim() ?? "";
    if (!rawAssetPath) {
      throw new ValidationError("Missing asset path to delete");
    }
    const { rel, full } = assetCtx.resolveSafeAssetTarget(rawAssetPath);
    let deleted = false;
    if (existsSync(full)) {
      const realTarget = realpathSync(full);
      if (
        realTarget !== assetCtx.rootReal &&
        !realTarget.startsWith(`${assetCtx.rootReal}${path.sep}`)
      ) {
        throw new ValidationError(`Asset symlink escapes script directory: ${rel}`);
      }
      unlinkSync(realTarget);
      deleted = true;
    }
    sendJson(res, 200, { ok: true, deleted, scriptId, path: rel, assets: assetCtx.listAssets() });
  })
  // ---------- 脚本文件列表与导出 ----------
  .get("/api/scripts/:id/files", async ({ res, ctx, params }) => {
    const scriptId = params.id ?? "";
    const item = ctx.scriptRepo.getById(scriptId);
    if (!item) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return;
    }
    const activeVer = ctx.scriptVersionRepo.getActive(scriptId);
    const entryFile = item.manifest.entry || "index.ts";
    const files: Array<{ path: string; content: string }> = [];
    const assets: Array<{ path: string; sizeBytes: number }> = [];

    if (activeVer) {
      let installDir = activeVer.installDir;
      try {
        const onDisk = await ctx.scriptInstaller.getVersion(scriptId, activeVer.version);
        if (onDisk?.installDir) {
          installDir = onDisk.installDir;
        }
      } catch {
        // 回退使用 DB 中记录的安装路径
      }
      for (const diskFile of collectExportFiles(installDir)) {
        if (diskFile.name === "manifest.json") {
          continue;
        }
        if (isEditableScriptTextFile(diskFile.name)) {
          files.push({ path: diskFile.name, content: diskFile.content.toString("utf8") });
        } else {
          assets.push({ path: diskFile.name, sizeBytes: diskFile.content.byteLength });
        }
      }
    }

    if (files.length === 0) {
      files.push({ path: entryFile, content: item.sourceCode || "" });
    }
    files.sort((a, b) => {
      if (a.path === entryFile) return -1;
      if (b.path === entryFile) return 1;
      return a.path.localeCompare(b.path);
    });
    assets.sort((a, b) => a.path.localeCompare(b.path));

    sendJson(res, 200, {
      scriptId,
      version: activeVer?.version ?? item.version,
      entry: entryFile,
      files,
      assets,
    });
  })
  .get("/api/scripts/:id/export", async ({ res, ctx, params }) => {
    const scriptId = params.id ?? "";
    const item = ctx.scriptRepo.getById(scriptId);
    if (!item) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return;
    }
    const activeVer = ctx.scriptVersionRepo.getActive(scriptId);
    const exportFiles: Array<{ name: string; content: string | Buffer }> = [];

    if (activeVer) {
      let installDir = activeVer.installDir;
      try {
        const onDisk = await ctx.scriptInstaller.getVersion(scriptId, activeVer.version);
        if (onDisk?.installDir) {
          installDir = onDisk.installDir;
        }
      } catch {
        // 回退使用 DB 中记录的安装路径
      }
      exportFiles.push(...collectExportFiles(installDir));
    }

    const existingNames = new Set(exportFiles.map((f) => f.name));
    if (!existingNames.has("manifest.json")) {
      const fallbackManifest = activeVer?.manifest ?? {
        id: item.scriptId,
        name: item.name,
        version: item.version,
        ...(item.manifest.minPilotVersion
          ? { minPilotVersion: item.manifest.minPilotVersion }
          : {}),
        entry: item.manifest.entry || "index.ts",
        permissions: item.manifest.permissions,
        timeoutMs: item.manifest.timeoutMs,
        description: item.manifest.description,
      };
      exportFiles.push({
        name: "manifest.json",
        content: JSON.stringify(fallbackManifest, null, 2),
      });
    }
    const entryFile = item.manifest.entry || "index.ts";
    if (!existingNames.has(entryFile) && item.sourceCode) {
      exportFiles.push({ name: entryFile, content: item.sourceCode });
    }
    if (!existingNames.has("pilot-script-sdk.d.ts")) {
      exportFiles.push({ name: "pilot-script-sdk.d.ts", content: getSdkDts() });
    }
    if (!existingNames.has("tsconfig.json")) {
      exportFiles.push({
        name: "tsconfig.json",
        content: JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              module: "ESNext",
              moduleResolution: "Bundler",
              strict: true,
              noEmit: true,
              skipLibCheck: true,
            },
            include: ["./**/*.ts", "./**/*.mts", "./pilot-script-sdk.d.ts"],
          },
          null,
          2,
        ),
      });
    }

    const zipBuf = createZipBuffer(exportFiles);
    const safeId = scriptId.replace(/[^a-zA-Z0-9._-]+/g, "_");
    const safeVer = (activeVer?.version ?? item.version).replace(/[^a-zA-Z0-9._-]+/g, "_");
    res.statusCode = 200;
    applySecurityHeaders(res);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${safeId}-v${safeVer}.zip"`);
    res.setHeader("Cache-Control", "no-store");
    res.end(zipBuf);
  })
  // ---------- 单脚本详情与删除 ----------
  .get("/api/scripts/:id", ({ res, ctx, params }) => {
    const scriptId = params.id ?? "";
    const item = ctx.scriptRepo.getById(scriptId);
    if (!item) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return;
    }
    const versions = ctx.scriptVersionRepo.listByScript(scriptId);
    const runs = ctx.runRepo.listRuns({ scriptId, limit: 30 });
    sendJson(res, 200, { item, versions, runs });
  })
  .delete("/api/scripts/:id", async ({ req, res, ctx, params }) => {
    const scriptId = params.id ?? "";
    const { activeRunIds, queuedRunIds } = ctx.runManager.isScriptInUse(scriptId);
    if (activeRunIds.length > 0 || queuedRunIds.length > 0) {
      const parts: string[] = [];
      if (activeRunIds.length > 0) parts.push(`${activeRunIds.length} running`);
      if (queuedRunIds.length > 0) parts.push(`${queuedRunIds.length} queued`);
      sendJson(res, 409, {
        error: "SCRIPT_IN_USE",
        message: `Script ${scriptId} still has ${parts.join(" and ")} run(s); stop or dequeue them before deleting`,
        runIds: [...activeRunIds, ...queuedRunIds],
      });
      return;
    }

    const existing = ctx.scriptRepo.getById(scriptId);
    // 同步清理磁盘上的版本目录与 active.json；script_versions / script_entry_settings / script_target_bindings 由外键 ON DELETE CASCADE 自动级联清理
    const removed = await ctx.scriptInstaller.uninstallScript(scriptId);
    const deleted = ctx.scriptRepo.delete(scriptId);
    ctx.patrolRepo.deleteByActivityPrefix(`script:${scriptId}`);
    const clearedKvEntries = ctx.kvRepo.deleteByNamespacePrefix(`script:${scriptId}`);
    const refCleanup = cleanupScriptReferences(ctx, scriptId);
    if (deleted) {
      recordAudit(ctx, req, {
        category: "script",
        action: "script.delete",
        resourceType: "script",
        resourceId: scriptId,
        resourceName: existing?.name ?? scriptId,
        summary: `Deleted script "${existing?.name ?? scriptId}"`,
        detail: {
          removedVersions: removed.removedVersions,
          clearedKvEntries,
        },
      });
    }
    sendJson(res, 200, {
      deleted,
      scriptId,
      removedVersions: removed.removedVersions,
      clearedKvEntries,
      ...refCleanup,
    });
  });

export function routeScriptPlatformRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  return scriptRouter.handle(req, res, ctx, method, url);
}
