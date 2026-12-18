import type { IncomingMessage, ServerResponse } from "node:http";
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
import {
  generateHttpImportSession,
  parseHttpImportSession,
  testHttpImportRequest,
} from "./http-import-service.js";
import { mergeScriptEntriesState } from "./script-entries.js";
import {
  buildScriptResponseItem,
  collectExportFiles,
  createEnvSlotLookup,
  installScriptZip,
  isEditableScriptTextFile,
  normalizeScriptEnvBindings,
  pruneOldScriptVersions,
  resolveScriptAssetContext,
  rollbackScriptVersion,
  saveEditableScript,
  syncInstalledVersionToRepos,
} from "./script-service.js";
import { unwrapTtlValue, wrapTtlValue } from "./session-device-handle.js";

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
  // ---------- HAR / cURL 导入生成 Headless 脚本 ----------
  .post("/api/scripts/import-http/parse", async ({ req, res, ctx }) => {
    const body = await readJsonBody<{ raw?: unknown; format?: unknown }>(req, 12 * 1024 * 1024);
    const result = parseHttpImportSession(ctx, req, body);
    res.setHeader("Cache-Control", "no-store");
    sendJson(res, 200, result);
  })
  .post("/api/scripts/import-http/generate", async ({ req, res, ctx }) => {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const result = generateHttpImportSession(ctx, req, body);
    res.setHeader("Cache-Control", "no-store");
    sendJson(res, 200, result);
  })
  .post("/api/scripts/import-http/test", async ({ req, res, ctx }) => {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const result = await testHttpImportRequest(ctx, req, body);
    res.setHeader("Cache-Control", "no-store");
    sendJson(res, 200, result);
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

    const { item, record, installed, upgraded, previousVersion } = await installScriptZip(ctx, {
      zipBuffer,
      expectedSha256,
      activate: true,
    });
    recordAudit(ctx, req, {
      category: "script",
      action: "script.install_zip",
      resourceType: "script",
      resourceId: record.scriptId,
      resourceName: record.name,
      summary: `${upgraded ? "Upgraded" : "Installed"} script "${record.name}" from ZIP (v${record.version})`,
      detail: {
        version: record.version,
        upgraded,
        previousVersion,
        permissions: record.manifest.permissions,
      },
    });
    sendJson(res, 200, {
      item,
      version: installed,
      upgraded,
      previousVersion,
    });
  })
  .get("/api/scripts", ({ res, ctx }) => {
    const envLookup = createEnvSlotLookup(ctx.envRepo);
    const items = ctx.scriptRepo
      .list()
      .map((item) => buildScriptResponseItem(ctx, item, { envLookup }));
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
      defaultInQueue?: boolean;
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
      defaultInQueue:
        body.defaultInQueue !== undefined
          ? assertOptionalBooleanField(body.defaultInQueue, "defaultInQueue")
          : assertOptionalBooleanField(body.manifest?.defaultInQueue, "manifest.defaultInQueue"),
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
  .post("/api/scripts/:id/env-bindings", async ({ req, res, ctx, params }) => {
    const scriptId = params.id ?? "";
    const existing = ctx.scriptRepo.getById(scriptId);
    if (!existing) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return;
    }
    const body = await readJsonBody<{ bindings?: unknown }>(req);
    const normalized = normalizeScriptEnvBindings(ctx, existing, body.bindings ?? {});
    const envBindings = ctx.scriptMetaRepo.setEnvBindings(scriptId, normalized);
    recordAudit(ctx, req, {
      category: "script",
      action: "script.env_bindings",
      resourceType: "script",
      resourceId: scriptId,
      resourceName: existing.name,
      summary: `Updated env bindings for script "${existing.name}" (${Object.keys(envBindings).length} binding(s))`,
      detail: { envBindings },
    });
    sendJson(res, 200, {
      scriptId,
      envBindings,
      item: buildScriptResponseItem(ctx, existing),
    });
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
      ctx.eventBus.emit("script:updated", {
        scriptId,
        action: "deleted",
      });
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
    const asset = assetCtx.readAsset(rawAssetPath);
    if (!asset) {
      sendJson(res, 404, { error: "ASSET_NOT_FOUND", path: rawAssetPath });
      return;
    }
    res.statusCode = 200;
    applySecurityHeaders(res);
    res.setHeader("Content-Type", asset.mimeType);
    res.setHeader("Cache-Control", "no-store");
    res.end(asset.bytes);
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
    const saved = assetCtx.writeAsset(rawAssetPath, rawB64);
    sendJson(res, 200, {
      ok: true,
      scriptId,
      ...saved,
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
    const removed = assetCtx.deleteAsset(rawAssetPath);
    sendJson(res, 200, { ok: true, scriptId, ...removed });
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
  // ---------- 脚本私有 KV 存储面板（按账号分组查看 / 编辑 / 清空）----------
  .get("/api/scripts/:id/kv", ({ res, ctx, params }) => {
    const scriptId = params.id ?? "";
    const item = ctx.scriptRepo.getById(scriptId);
    if (!item) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return;
    }
    const baseNs = `script:${scriptId}`;
    const envNsPrefix = `${baseNs}:env:`;
    const now = Date.now();
    const namespaces = ctx.kvRepo.listNamespacesByPrefix(baseNs);

    const scopes: Array<{
      scopeId: string;
      scopeType: "shared" | "account";
      namespace: string;
      label?: string;
      envName?: string;
      envRemark?: string;
      orphaned?: boolean;
      entryCount: number;
      totalBytes: number;
      entries: Array<{
        key: string;
        value: unknown;
        updatedAt: number;
        sizeBytes: number;
        expiresAt?: number;
        expired: boolean;
      }>;
    }> = [];

    let totalEntries = 0;
    let totalBytes = 0;
    let expiredCount = 0;

    for (const ns of namespaces) {
      const rows = ctx.kvRepo.listEntriesByNamespace(ns);
      const entries = rows.map((row) => {
        const unwrapped = unwrapTtlValue(row.value, now);
        const rawObj =
          row.value && typeof row.value === "object"
            ? (row.value as { __pilotTtl?: unknown; v?: unknown })
            : null;
        const displayValue = unwrapped.expired
          ? rawObj?.__pilotTtl === 1
            ? rawObj.v
            : undefined
          : unwrapped.value;
        if (unwrapped.expired) {
          expiredCount += 1;
        }
        return {
          key: row.key,
          value: displayValue,
          updatedAt: row.updatedAt,
          sizeBytes: row.sizeBytes,
          ...(unwrapped.expiresAt !== undefined ? { expiresAt: unwrapped.expiresAt } : {}),
          expired: unwrapped.expired,
        };
      });
      const scopeBytes = entries.reduce((sum, e) => sum + e.sizeBytes, 0);
      totalEntries += entries.length;
      totalBytes += scopeBytes;

      if (ns === baseNs) {
        scopes.push({
          scopeId: "shared",
          scopeType: "shared",
          namespace: ns,
          entryCount: entries.length,
          totalBytes: scopeBytes,
          entries,
        });
      } else if (ns.startsWith(envNsPrefix)) {
        const envId = ns.slice(envNsPrefix.length);
        const envRec = ctx.envRepo.getById(envId);
        scopes.push({
          scopeId: envId,
          scopeType: "account",
          namespace: ns,
          label: envRec ? envRec.remark || envRec.name : envId,
          ...(envRec ? { envName: envRec.name, envRemark: envRec.remark } : {}),
          orphaned: !envRec,
          entryCount: entries.length,
          totalBytes: scopeBytes,
          entries,
        });
      }
    }

    scopes.sort((a, b) => {
      if (a.scopeType !== b.scopeType) return a.scopeType === "shared" ? -1 : 1;
      return (a.label ?? a.scopeId).localeCompare(b.label ?? b.scopeId);
    });

    // 解析当前脚本关联的多账号环境变量，供前端新增指定账号的 KV 时下拉选择
    const activeVer = ctx.scriptVersionRepo.getActive(scriptId);
    const activeManifest = (activeVer?.manifest ?? item.manifest) as Partial<ScriptManifest>;
    const accountEnvSlot = activeManifest.accountEnv?.trim() || undefined;
    const availableAccounts: Array<{
      envId: string;
      envName: string;
      remark: string;
      enabled: boolean;
    }> = [];
    if (accountEnvSlot) {
      const bindings = ctx.scriptMetaRepo.getEnvBindings(scriptId);
      const binding = bindings[accountEnvSlot];
      if (binding?.targetEnvId) {
        const rec = ctx.envRepo.getById(binding.targetEnvId);
        if (rec) {
          availableAccounts.push({
            envId: rec.id,
            envName: rec.name,
            remark: rec.remark,
            enabled: rec.enabled,
          });
        }
      } else {
        const physicalName = binding?.targetName || accountEnvSlot;
        for (const rec of ctx.envRepo.listByName(physicalName)) {
          availableAccounts.push({
            envId: rec.id,
            envName: rec.name,
            remark: rec.remark,
            enabled: rec.enabled,
          });
        }
      }
    }

    sendJson(res, 200, {
      scriptId,
      scriptName: item.name,
      ...(accountEnvSlot ? { accountEnv: accountEnvSlot } : {}),
      totalEntries,
      totalBytes,
      expiredCount,
      scopes,
      availableAccounts,
    });
  })
  .put("/api/scripts/:id/kv", async ({ req, res, ctx, params }) => {
    const scriptId = params.id ?? "";
    const existing = ctx.scriptRepo.getById(scriptId);
    if (!existing) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return;
    }
    const body = await readJsonBody<{
      scope?: unknown;
      key?: unknown;
      value?: unknown;
      ttlSec?: unknown;
    }>(req, 2 * 1024 * 1024);
    const rawScope = assertOptionalStringField(body.scope, "scope", 128)?.trim() || "shared";
    if (rawScope !== "shared" && (/[:\r\n\s]/.test(rawScope) || rawScope.length === 0)) {
      throw new ValidationError("Invalid KV scope identifier");
    }
    const key = assertStringField(body.key, "key", 256).trim();
    if (!key) {
      throw new ValidationError("KV key must not be empty");
    }
    if (!("value" in body) || body.value === undefined) {
      throw new ValidationError("KV value is required");
    }
    let ttlSec: number | undefined;
    if (body.ttlSec !== undefined && body.ttlSec !== null && body.ttlSec !== "") {
      const n = Number(body.ttlSec);
      if (!Number.isFinite(n) || n <= 0 || n > 315_360_000) {
        throw new ValidationError("ttlSec must be a positive number of seconds (<= 10 years)");
      }
      ttlSec = Math.floor(n);
    }
    const stored = ttlSec ? wrapTtlValue(body.value, { ttlSec }) : body.value;
    const serialized = JSON.stringify(stored);
    if (Buffer.byteLength(serialized, "utf8") > 1024 * 1024) {
      throw new PayloadTooLargeError("KV value exceeds 1 MiB limit");
    }
    const namespace =
      rawScope === "shared" ? `script:${scriptId}` : `script:${scriptId}:env:${rawScope}`;
    ctx.kvRepo.set(namespace, key, stored);
    recordAudit(ctx, req, {
      category: "script",
      action: "script.store_set",
      resourceType: "script",
      resourceId: scriptId,
      resourceName: existing.name,
      summary: `Updated KV key "${key}" (${rawScope}) for script "${existing.name}"`,
      detail: { scope: rawScope, key, ...(ttlSec ? { ttlSec } : {}) },
    });
    sendJson(res, 200, { ok: true, scriptId, scope: rawScope, namespace, key });
  })
  .delete("/api/scripts/:id/kv", async ({ req, res, ctx, url, params }) => {
    const scriptId = params.id ?? "";
    const existing = ctx.scriptRepo.getById(scriptId);
    if (!existing) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return;
    }
    const body = await readJsonBody<{
      all?: unknown;
      scope?: unknown;
      key?: unknown;
    }>(req).catch(() => ({}) as { all?: unknown; scope?: unknown; key?: unknown });

    const clearAll =
      url.searchParams.get("all") === "1" ||
      url.searchParams.get("all") === "true" ||
      body.all === true;
    const baseNs = `script:${scriptId}`;

    if (clearAll) {
      const deleted = ctx.kvRepo.deleteByNamespacePrefix(baseNs);
      recordAudit(ctx, req, {
        category: "script",
        action: "script.store_clear",
        resourceType: "script",
        resourceId: scriptId,
        resourceName: existing.name,
        summary: `Cleared all KV entries (${deleted}) for script "${existing.name}"`,
        detail: { all: true, deleted },
      });
      sendJson(res, 200, { ok: true, scriptId, all: true, deleted });
      return;
    }

    const rawScope =
      url.searchParams.get("scope")?.trim() ||
      assertOptionalStringField(body.scope, "scope", 128)?.trim() ||
      "shared";
    if (rawScope !== "shared" && /[:\r\n\s]/.test(rawScope)) {
      throw new ValidationError("Invalid KV scope identifier");
    }
    const namespace = rawScope === "shared" ? baseNs : `${baseNs}:env:${rawScope}`;
    const rawKey = url.searchParams.get("key") ?? assertOptionalStringField(body.key, "key", 256);
    const key = rawKey?.trim();

    if (key) {
      const deleted = ctx.kvRepo.delete(namespace, key) ? 1 : 0;
      recordAudit(ctx, req, {
        category: "script",
        action: "script.store_delete",
        resourceType: "script",
        resourceId: scriptId,
        resourceName: existing.name,
        summary: `Deleted KV key "${key}" (${rawScope}) for script "${existing.name}"`,
        detail: { scope: rawScope, key, deleted },
      });
      sendJson(res, 200, { ok: true, scriptId, scope: rawScope, key, deleted });
      return;
    }

    const deleted = ctx.kvRepo.deleteByNamespace(namespace);
    recordAudit(ctx, req, {
      category: "script",
      action: "script.store_clear",
      resourceType: "script",
      resourceId: scriptId,
      resourceName: existing.name,
      summary: `Cleared KV scope "${rawScope}" (${deleted} entries) for script "${existing.name}"`,
      detail: { scope: rawScope, deleted },
    });
    sendJson(res, 200, { ok: true, scriptId, scope: rawScope, deleted });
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
