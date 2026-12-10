import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  type ScriptPermission,
  type ScriptRecord,
  type StoredScriptManifest,
  ValidationError,
} from "@pilot/contracts";
import {
  BUILTIN_TEMPLATES,
  L2SubprocessDriver,
  createZipBuffer,
  getTemplate,
  packageTemplate,
  parseManifest,
} from "@pilot/script-runner";
import {
  type ScriptManifest,
  type ScriptPlatform,
  type ScriptTargetApp,
  type ScriptTaskKindOption,
  type ScriptTriggerMode,
  type ScriptPermission as SdkPermission,
  getSdkDts,
} from "@pilot/script-sdk";
import type { ControlPlaneContext } from "../context.js";
import {
  PayloadTooLargeError,
  applySecurityHeaders,
  assertOptionalBooleanField,
  assertOptionalPlainObject,
  assertOptionalStringField,
  assertStringField,
  readJsonBody,
  safeDecodeURIComponent,
  sendJson,
} from "../http-utils.js";
import {
  SCRIPT_ENTRY_KV_NAMESPACE,
  SCRIPT_TARGET_DEVICES_KV_NAMESPACE,
  getScriptEntryEnabledMap,
  getScriptTargetDevices,
  mergeScriptEntriesState,
  setScriptEntryEnabled,
  setScriptTargetDevices,
} from "./script-entries.js";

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

/** 读取已安装版本的入口源码；失败时返回空串，避免因源码缺失阻塞安装/回滚流程。 */
function readEntrySource(installDir: string, entry: string): string {
  try {
    return readFileSync(path.join(installDir, entry), "utf8");
  } catch {
    return "";
  }
}

const EXPORT_SKIP_NAMES = new Set([
  "bundle.mjs",
  ".pilot-install.json",
  "node_modules",
  ".git",
  ".DS_Store",
]);

const EDITABLE_TEXT_EXT_RE = /\.(?:ts|mts|cts|js|mjs|cjs|json|md|txt|ya?ml)$/i;

function isEditableScriptTextFile(relPath: string): boolean {
  return EDITABLE_TEXT_EXT_RE.test(relPath) && relPath !== "manifest.json";
}

function normalizeEditorFilePath(rawPath: string): string {
  const normalized = rawPath.trim().replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || normalized.endsWith("/")) {
    throw new ValidationError(`Invalid script file path: ${rawPath}`);
  }
  const parts = normalized.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) {
    throw new ValidationError(`Script file path contains empty or traversal segments: ${rawPath}`);
  }
  if (
    normalized === "manifest.json" ||
    normalized === "bundle.mjs" ||
    normalized === ".pilot-install.json"
  ) {
    throw new ValidationError(`Reserved file cannot be overwritten directly: ${normalized}`);
  }
  return normalized;
}

function collectExportFiles(
  rootDir: string,
  prefix = "",
): Array<{ name: string; content: Buffer }> {
  if (!existsSync(rootDir)) {
    return [];
  }
  const entries = readdirSync(rootDir, { withFileTypes: true });
  const files: Array<{ name: string; content: Buffer }> = [];
  for (const entry of entries) {
    if (EXPORT_SKIP_NAMES.has(entry.name)) {
      continue;
    }
    const fullPath = path.join(rootDir, entry.name);
    const relName = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...collectExportFiles(fullPath, relName));
    } else if (entry.isFile()) {
      files.push({ name: relName, content: readFileSync(fullPath) });
    }
  }
  return files;
}

function toMarketSource(src: {
  id: string;
  name: string;
  kind: "local" | "http";
  location: string;
  resolvedLocation?: string;
  enabled: boolean;
}) {
  const effectiveLocation = src.resolvedLocation ?? src.location;
  return src.kind === "local"
    ? {
        id: src.id,
        name: src.name,
        kind: "local" as const,
        dirPath: effectiveLocation,
        enabled: src.enabled,
      }
    : {
        id: src.id,
        name: src.name,
        kind: "http" as const,
        indexUrl: effectiveLocation,
        enabled: src.enabled,
      };
}

function normalizeMarketLocation(kind: "local" | "http", rawLocation: string): string {
  const trimmed = rawLocation.trim();
  if (kind === "local") {
    return path.resolve(trimmed);
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    throw new ValidationError("HTTP market source location is not a valid URL");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new ValidationError("HTTP market source location must use http or https");
  }
  return parsedUrl.toString();
}

/** 识别 https://github.com/<owner>/<repo> 形式的仓库链接，用于自动探测 Release / Pages 索引。 */
function parseGitHubRepoUrl(rawUrl: string): { owner: string; repo: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.hostname !== "github.com" && parsed.hostname !== "www.github.com") {
    return null;
  }
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length !== 2) {
    return null;
  }
  const owner = segments[0] ?? "";
  const repo = (segments[1] ?? "").replace(/\.git$/i, "");
  if (!owner || !repo || !/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
    return null;
  }
  return { owner, repo };
}

function safeNormalizeStoredLocation(kind: "local" | "http", rawLocation: string): string {
  try {
    return normalizeMarketLocation(kind, rawLocation);
  } catch {
    return rawLocation.trim();
  }
}

type MarketProbeResult = { ok: true; packageCount: number } | { ok: false; error: string };

function probeLocalMarketDir(dirPath: string): MarketProbeResult {
  if (!existsSync(dirPath)) {
    return { ok: false, error: "Directory does not exist" };
  }
  try {
    if (!statSync(dirPath).isDirectory()) {
      return { ok: false, error: "Path is not a directory" };
    }
  } catch {
    return { ok: false, error: "Cannot access directory" };
  }
  const indexPath = path.join(dirPath, "index.json");
  if (!existsSync(indexPath)) {
    return { ok: false, error: "index.json not found" };
  }
  try {
    const raw = readFileSync(indexPath, "utf8");
    const parsed = JSON.parse(raw) as { packages?: unknown };
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.packages)) {
      return { ok: false, error: "index.json is missing a valid packages array" };
    }
    return { ok: true, packageCount: parsed.packages.length };
  } catch (err) {
    return {
      ok: false,
      error: `Failed to parse index.json: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function probeHttpMarketIndex(
  indexUrl: string,
  timeoutMs = 4000,
): Promise<MarketProbeResult> {
  try {
    const res = await fetch(indexUrl, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }
    const parsed = (await res.json()) as { packages?: unknown };
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.packages)) {
      return { ok: false, error: "Index JSON is missing a valid packages array" };
    }
    return { ok: true, packageCount: parsed.packages.length };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg || "Request failed" };
  }
}

function stripInternalMarketFields<
  T extends {
    resolvedLocation?: string;
  },
>(src: T): Omit<T, "resolvedLocation"> {
  const { resolvedLocation: _ignored, ...publicSrc } = src;
  return publicSrc;
}

async function enrichMarketSourceStatus<
  T extends {
    id: string;
    name: string;
    kind: "local" | "http";
    location: string;
    resolvedLocation?: string;
    enabled: boolean;
  },
>(
  ctx: ControlPlaneContext,
  src: T,
  opts?: { forceRefresh?: boolean },
): Promise<
  Omit<T, "resolvedLocation"> & {
    status: "ok" | "error" | "disabled";
    packageCount?: number;
    error?: string;
  }
> {
  const publicSrc = stripInternalMarketFields(src);
  const effectiveLocation = src.resolvedLocation ?? src.location;
  if (src.kind === "local") {
    const probe = probeLocalMarketDir(effectiveLocation);
    return probe.ok
      ? { ...publicSrc, status: "ok", packageCount: probe.packageCount }
      : { ...publicSrc, status: "error", packageCount: 0, error: probe.error };
  }
  if (!src.enabled) {
    return { ...publicSrc, status: "disabled" };
  }
  ctx.marketClient.addSource(toMarketSource(src));
  const probe = await ctx.marketClient.inspectSource(src.id, opts);
  return probe.ok
    ? { ...publicSrc, status: "ok", packageCount: probe.packageCount }
    : { ...publicSrc, status: "error", packageCount: 0, error: probe.error };
}

function buildScriptResponseItem(ctx: ControlPlaneContext, item: ScriptRecord) {
  const versions = ctx.scriptVersionRepo.listByScript(item.scriptId);
  const activeVer = versions.find((v) => v.isActive) ?? versions[0];
  const activeManifest = activeVer?.manifest as Partial<ScriptManifest> | undefined;
  const overrides = getScriptEntryEnabledMap(ctx.kvRepo, item.scriptId);
  const entries = mergeScriptEntriesState(activeManifest, overrides);
  return {
    ...item,
    author: activeManifest?.author,
    authorUrl: activeManifest?.authorUrl,
    repository: activeManifest?.repository,
    description: activeManifest?.description ?? item.manifest.description,
    targetApp: activeManifest?.targetApp,
    tags: activeManifest?.tags,
    triggerMode: activeManifest?.triggerMode,
    platforms: activeManifest?.platforms,
    targetDevices: getScriptTargetDevices(ctx.kvRepo, item.scriptId),
    taskKinds: activeManifest?.taskKinds,
    params: activeManifest?.params,
    entries,
    permissions:
      (activeVer?.manifest.permissions as string[] | undefined) ?? item.manifest.permissions,
    versions: versions.map((v) => ({
      version: v.version,
      isActive: v.isActive,
      packageSha256: v.packageSha256,
      installedAt: v.installedAt,
    })),
  };
}

function syncInstalledVersionToRepos(
  ctx: ControlPlaneContext,
  installed: {
    id: string;
    name: string;
    version: string;
    manifest: ScriptManifest;
    installDir: string;
    bundlePath: string;
    packageSha256: string;
    bundleSha256: string;
    installedAt: string;
  },
  sourceCode: string,
  enabled?: boolean,
): ScriptRecord {
  const existing = ctx.scriptRepo.getById(installed.id);
  const resolvedEnabled = enabled !== undefined ? enabled : (existing?.enabled ?? true);

  ctx.scriptVersionRepo.upsertVersion({
    scriptId: installed.id,
    version: installed.version,
    manifest: installed.manifest as unknown as Record<string, unknown>,
    installDir: installed.installDir,
    bundlePath: installed.bundlePath,
    packageSha256: installed.packageSha256,
    bundleSha256: installed.bundleSha256,
    isActive: true,
    installedAt: installed.installedAt,
  });

  const manifest: StoredScriptManifest = {
    scriptId: installed.id,
    name: installed.name,
    version: installed.version,
    entry: installed.manifest.entry,
    permissions: installed.manifest.permissions,
    timeoutMs: installed.manifest.timeoutMs,
    description: installed.manifest.description,
  };

  return ctx.scriptRepo.upsert({
    scriptId: installed.id,
    name: installed.name,
    version: installed.version,
    runtime: "L2-subprocess",
    sourceCode,
    manifest,
    enabled: resolvedEnabled,
  });
}

const MAX_SCRIPT_VERSIONS_KEPT = 3;

/**
 * 滚动保留最近 N 个脚本版本（含当前激活版本），自动淘汰更早的非激活版本。
 * 仅跳过正在被运行中任务实际占用的具体版本，不影响清理其他空闲历史版本。
 */
async function pruneOldScriptVersions(
  ctx: ControlPlaneContext,
  scriptId: string,
  keepCount = MAX_SCRIPT_VERSIONS_KEPT,
): Promise<string[]> {
  const versions = ctx.scriptVersionRepo.listByScript(scriptId);
  if (versions.length <= keepCount) {
    return [];
  }
  const active = versions.filter((v) => v.isActive);
  const inactive = versions.filter((v) => !v.isActive);
  const keepInactiveCount = Math.max(0, keepCount - active.length);
  const toRemove = inactive.slice(keepInactiveCount);
  const removed: string[] = [];
  for (const ver of toRemove) {
    if (ctx.runManager.isScriptVersionRunning(scriptId, ver.version)) {
      continue;
    }
    try {
      await ctx.scriptInstaller.uninstallVersion(scriptId, ver.version);
      ctx.scriptVersionRepo.deleteVersion(scriptId, ver.version);
      removed.push(ver.version);
    } catch (err) {
      console.warn(
        `[scripts] Failed to prune old version ${scriptId}@${ver.version}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return removed;
}

export async function routeScriptPlatformRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  const pathname = url.pathname;

  // ---------- 脚本 SDK 类型与内置模板 ----------

  if (method === "GET" && pathname === "/api/scripts/sdk.d.ts") {
    res.statusCode = 200;
    applySecurityHeaders(res);
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="pilot-script-sdk.d.ts"');
    res.setHeader("Cache-Control", "no-store");
    res.end(getSdkDts());
    return true;
  }

  if (method === "GET" && pathname === "/api/scripts/templates") {
    sendJson(res, 200, {
      items: BUILTIN_TEMPLATES.map((tpl) => ({
        id: tpl.id,
        manifest: tpl.manifest,
        entrySource: tpl.files[tpl.manifest.entry] ?? "",
      })),
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/scripts/templates/install") {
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
    sendJson(res, 200, { item: buildScriptResponseItem(ctx, record), version: installed });
    return true;
  }

  // ---------- 脚本安装（ZIP 上传）/ 列表 / 详情 / 启停 / 回滚 / 运行 ----------

  if (method === "POST" && pathname === "/api/scripts/install-zip") {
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
    sendJson(res, 200, {
      item: buildScriptResponseItem(ctx, record),
      version: installed,
      upgraded: Boolean(previousVersion),
      previousVersion,
    });
    return true;
  }

  if (method === "GET" && pathname === "/api/scripts") {
    const items = ctx.scriptRepo.list().map((item) => buildScriptResponseItem(ctx, item));
    sendJson(res, 200, { items });
    return true;
  }

  if (method === "POST" && pathname === "/api/scripts") {
    const body = await readJsonBody<{
      scriptId?: string;
      name?: string;
      version?: string;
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
    const entryPath = normalizeEditorFilePath(entryRaw);
    if (!/\.(?:ts|mts|js|mjs)$/i.test(entryPath)) {
      throw new ValidationError("Entry file must be .ts, .mts, .js, or .mjs");
    }
    const authorUrl = assertOptionalStringField(body.authorUrl, "authorUrl", 512);
    const repository = assertOptionalStringField(body.repository, "repository", 512);

    const existingActiveVer = ctx.scriptVersionRepo.getActive(scriptId);
    const existingActiveManifest = existingActiveVer?.manifest as
      | Partial<ScriptManifest>
      | undefined;

    const permissions: SdkPermission[] = body.permissions ??
      (body.manifest?.permissions as SdkPermission[] | undefined) ?? ["device.read", "ocr.read"];
    const manifest: ScriptManifest = {
      id: scriptId,
      name,
      version,
      entry: entryPath,
      permissions,
      timeoutMs: body.timeoutMs ?? body.manifest?.timeoutMs ?? 30_000,
      description: body.description ?? body.manifest?.description,
      author: body.author,
      ...(authorUrl ? { authorUrl } : {}),
      ...(repository ? { repository } : {}),
      targetApp: body.targetApp,
      tags: body.tags,
      triggerMode: body.triggerMode,
      platforms: body.platforms,
      taskKinds: body.taskKinds,
      params: (body.params ?? body.manifest?.params) as ScriptManifest["params"],
      ...(existingActiveManifest?.entries ? { entries: existingActiveManifest.entries } : {}),
    };

    const zipEntries: Array<{ name: string; content: string | Buffer }> = [
      { name: "manifest.json", content: JSON.stringify(manifest, null, 2) },
    ];
    const submittedNames = new Set<string>(["manifest.json"]);
    let entrySourceCode = body.sourceCode ?? "";

    if (Array.isArray(body.files) && body.files.length > 0) {
      if (body.files.length > 60) {
        throw new ValidationError("Online editor supports at most 60 source files at once");
      }
      let totalBytes = 0;
      for (const f of body.files) {
        if (!f || typeof f.path !== "string") {
          throw new ValidationError("One or more items in files are missing path");
        }
        const safePath = normalizeEditorFilePath(f.path);
        if (submittedNames.has(safePath)) {
          throw new ValidationError(`Duplicate file path: ${safePath}`);
        }
        const content = typeof f.content === "string" ? f.content : "";
        totalBytes += Buffer.byteLength(content, "utf8");
        if (totalBytes > 4 * 1024 * 1024) {
          throw new ValidationError("Total source size exceeds 4MB limit");
        }
        submittedNames.add(safePath);
        zipEntries.push({ name: safePath, content });
        if (safePath === entryPath) {
          entrySourceCode = content;
        }
      }
      if (!submittedNames.has(entryPath)) {
        submittedNames.add(entryPath);
        zipEntries.push({ name: entryPath, content: entrySourceCode });
      }
    } else {
      submittedNames.add(entryPath);
      zipEntries.push({ name: entryPath, content: entrySourceCode });
    }

    // 保留原激活版本目录中的二进制/非文本静态资源（如 assets/*.png 模板图），避免在线修改源码时丢失
    if (existingActiveVer) {
      let prevDir = existingActiveVer.installDir;
      try {
        const onDisk = await ctx.scriptInstaller.getVersion(scriptId, existingActiveVer.version);
        if (onDisk?.installDir) {
          prevDir = onDisk.installDir;
        }
      } catch {
        // 回退使用 DB 中记录的路径
      }
      for (const diskFile of collectExportFiles(prevDir)) {
        if (submittedNames.has(diskFile.name) || isEditableScriptTextFile(diskFile.name)) {
          continue;
        }
        submittedNames.add(diskFile.name);
        zipEntries.push(diskFile);
      }
    }

    const zipBuf = createZipBuffer(zipEntries);
    const installed = await ctx.scriptInstaller.installZip(zipBuf, { activate: true });
    const saved = syncInstalledVersionToRepos(ctx, installed, entrySourceCode, body.enabled);
    await pruneOldScriptVersions(ctx, installed.id);
    sendJson(res, 200, { item: buildScriptResponseItem(ctx, saved), version: installed });
    return true;
  }

  const scriptCancelMatch = /^\/api\/scripts\/runs\/([^/]+)\/cancel$/.exec(pathname);
  if (method === "POST" && scriptCancelMatch?.[1]) {
    const runId = safeDecodeURIComponent(scriptCancelMatch[1]).trim();
    const resStop = ctx.runManager.stopRun(runId, "Script run cancelled by user");
    sendJson(res, 200, resStop);
    return true;
  }

  const entryToggleMatch = /^\/api\/scripts\/([^/]+)\/entries\/([^/]+)\/toggle$/.exec(pathname);
  if (method === "POST" && entryToggleMatch?.[1] && entryToggleMatch[2]) {
    const scriptId = safeDecodeURIComponent(entryToggleMatch[1]).trim();
    const entryId = safeDecodeURIComponent(entryToggleMatch[2]).trim();
    const existing = ctx.scriptRepo.getById(scriptId);
    if (!existing) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return true;
    }
    const activeVer = ctx.scriptVersionRepo.getActive(scriptId);
    const activeManifest = activeVer?.manifest as Partial<ScriptManifest> | undefined;
    const targetEntry = activeManifest?.entries?.find((e) => e.id === entryId);
    if (!targetEntry) {
      sendJson(res, 404, { error: "SCRIPT_ENTRY_NOT_FOUND", scriptId, entryId });
      return true;
    }
    const body = await readJsonBody<{ enabled?: boolean }>(req).catch(() => ({
      enabled: undefined,
    }));
    const currentOverrides = getScriptEntryEnabledMap(ctx.kvRepo, scriptId);
    const currentEnabled =
      currentOverrides[entryId] !== undefined
        ? Boolean(currentOverrides[entryId])
        : (targetEntry.defaultEnabled ?? true);
    const nextEnabled = body.enabled !== undefined ? Boolean(body.enabled) : !currentEnabled;
    const updatedOverrides = setScriptEntryEnabled(ctx.kvRepo, scriptId, entryId, nextEnabled);
    const entries = mergeScriptEntriesState(activeManifest, updatedOverrides);
    sendJson(res, 200, { scriptId, entryId, enabled: nextEnabled, entries });
    return true;
  }

  const scriptActionMatch = /^\/api\/scripts\/([^/]+)\/(toggle|rollback|run|devices)$/.exec(
    pathname,
  );
  if (method === "POST" && scriptActionMatch?.[1] && scriptActionMatch[2]) {
    const scriptId = safeDecodeURIComponent(scriptActionMatch[1]).trim();
    const action = scriptActionMatch[2];
    const existing = ctx.scriptRepo.getById(scriptId);
    if (!existing) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return true;
    }

    if (action === "devices") {
      const body = await readJsonBody<{ deviceIds?: string[] }>(req).catch(() => ({
        deviceIds: [],
      }));
      const targetDevices = setScriptTargetDevices(
        ctx.kvRepo,
        scriptId,
        Array.isArray(body.deviceIds) ? body.deviceIds : [],
      );
      sendJson(res, 200, { scriptId, targetDevices });
      return true;
    }

    if (action === "toggle") {
      const body = await readJsonBody<{ enabled?: boolean }>(req).catch(() => ({
        enabled: undefined,
      }));
      const nextEnabled = body.enabled !== undefined ? Boolean(body.enabled) : !existing.enabled;
      const updated = ctx.scriptRepo.upsert({
        ...existing,
        enabled: nextEnabled,
      });
      sendJson(res, 200, { item: updated });
      return true;
    }

    if (action === "rollback") {
      const body = await readJsonBody<{ targetVersion?: string }>(req).catch(() => ({
        targetVersion: undefined,
      }));
      const rolled = await ctx.scriptInstaller.rollback(scriptId, body.targetVersion);
      if (!rolled) {
        throw new ValidationError(`Script ${scriptId} has no previous version to roll back to`);
      }
      ctx.scriptVersionRepo.setActive(scriptId, rolled.version);

      // 以目标版本的清单与入口源码重建记录。
      // 之前沿用 existing.sourceCode / existing.manifest，导致回滚后源码与描述仍停留在新版本。
      const rolledManifest: StoredScriptManifest = {
        scriptId: rolled.id,
        name: rolled.name,
        version: rolled.version,
        entry: rolled.manifest.entry,
        permissions: rolled.manifest.permissions,
        timeoutMs: rolled.manifest.timeoutMs,
        description: rolled.manifest.description,
      };
      const rolledSource = readEntrySource(rolled.installDir, rolled.manifest.entry);

      const updated = ctx.scriptRepo.upsert({
        scriptId,
        name: rolled.name,
        version: rolled.version,
        runtime: "L2-subprocess",
        sourceCode: rolledSource,
        manifest: rolledManifest,
        enabled: existing.enabled,
      });
      sendJson(res, 200, {
        item: buildScriptResponseItem(ctx, updated),
        activeVersion: rolled.version,
      });
      return true;
    }

    if (action === "run") {
      const body = await readJsonBody<Record<string, unknown>>(req);
      const deviceId = assertStringField(body.deviceId, "deviceId", 128);
      const busyPolicyRaw = assertOptionalStringField(body.busyPolicy, "busyPolicy", 16);
      const item = await ctx.runManager.startScriptRun({
        deviceId,
        scriptId,
        entryId: assertOptionalStringField(body.entryId, "entryId", 128),
        dryRun: assertOptionalBooleanField(body.dryRun, "dryRun"),
        params: assertOptionalPlainObject(body.params, "params"),
        busyPolicy: busyPolicyRaw === "reject" ? "reject" : "queue",
      });
      sendJson(res, 202, { item });
      return true;
    }
  }

  const pruneVersionsMatch = /^\/api\/scripts\/([^/]+)\/versions\/prune$/.exec(pathname);
  if (method === "POST" && pruneVersionsMatch?.[1]) {
    const scriptId = safeDecodeURIComponent(pruneVersionsMatch[1]).trim();
    const existing = ctx.scriptRepo.getById(scriptId);
    if (!existing) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return true;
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
      return true;
    }
    sendJson(res, 200, {
      ok: true,
      scriptId,
      removedVersions,
      skippedRunningVersions: runningInactive,
      item: buildScriptResponseItem(ctx, existing),
    });
    return true;
  }

  const deleteVersionMatch = /^\/api\/scripts\/([^/]+)\/versions\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && deleteVersionMatch?.[1] && deleteVersionMatch[2]) {
    const scriptId = safeDecodeURIComponent(deleteVersionMatch[1]).trim();
    const version = safeDecodeURIComponent(deleteVersionMatch[2]).trim();
    const existing = ctx.scriptRepo.getById(scriptId);
    if (!existing) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return true;
    }
    const versions = ctx.scriptVersionRepo.listByScript(scriptId);
    const target = versions.find((v) => v.version === version);
    if (!target) {
      sendJson(res, 404, { error: "SCRIPT_VERSION_NOT_FOUND", scriptId, version });
      return true;
    }
    if (target.isActive) {
      sendJson(res, 409, {
        error: "CANNOT_DELETE_ACTIVE_VERSION",
        message: `Version v${version} is currently active and cannot be deleted`,
      });
      return true;
    }
    if (ctx.runManager.isScriptVersionRunning(scriptId, version)) {
      sendJson(res, 409, {
        error: "SCRIPT_VERSION_IN_USE",
        message: `Version v${version} is in use by an active run; wait until it finishes`,
      });
      return true;
    }
    await ctx.scriptInstaller.uninstallVersion(scriptId, version);
    const deleted = ctx.scriptVersionRepo.deleteVersion(scriptId, version);
    sendJson(res, 200, {
      ok: true,
      deleted,
      scriptId,
      version,
      item: buildScriptResponseItem(ctx, existing),
    });
    return true;
  }

  const scriptAssetsMatch = /^\/api\/scripts\/([^/]+)\/assets$/.exec(pathname);
  if (scriptAssetsMatch?.[1]) {
    const scriptId = safeDecodeURIComponent(scriptAssetsMatch[1]).trim();
    const item = ctx.scriptRepo.getById(scriptId);
    if (!item) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return true;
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

    if (method === "GET") {
      const rawAssetPath = url.searchParams.get("path")?.trim() ?? "";
      if (!rawAssetPath) {
        const assets = collectExportFiles(rootReal)
          .filter((f) => f.name !== "manifest.json" && !isEditableScriptTextFile(f.name))
          .map((f) => ({ path: f.name, sizeBytes: f.content.byteLength }))
          .sort((a, b) => a.path.localeCompare(b.path));
        sendJson(res, 200, { scriptId, version: activeVer.version, assets });
        return true;
      }
      const { rel, full } = resolveSafeAssetTarget(rawAssetPath);
      if (!existsSync(full)) {
        sendJson(res, 404, { error: "ASSET_NOT_FOUND", path: rel });
        return true;
      }
      const realTarget = realpathSync(full);
      if (realTarget !== rootReal && !realTarget.startsWith(`${rootReal}${path.sep}`)) {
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
      return true;
    }

    if (method === "POST") {
      const body = await readJsonBody<{ assetPath?: string; imageBase64?: string }>(
        req,
        8 * 1024 * 1024,
      );
      const rawAssetPath = assertStringField(body.assetPath, "assetPath", 200).trim();
      const rawB64 = assertStringField(body.imageBase64, "imageBase64", 10 * 1024 * 1024).trim();
      const { rel, full } = resolveSafeAssetTarget(rawAssetPath);
      const cleanedB64 = rawB64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "");
      const bytes = Buffer.from(cleanedB64, "base64");
      if (bytes.byteLength < 16 || bytes.byteLength > 6 * 1024 * 1024) {
        throw new ValidationError("Image asset size must be between 16B and 6MB");
      }
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, bytes);
      const assets = collectExportFiles(rootReal)
        .filter((f) => f.name !== "manifest.json" && !isEditableScriptTextFile(f.name))
        .map((f) => ({ path: f.name, sizeBytes: f.content.byteLength }))
        .sort((a, b) => a.path.localeCompare(b.path));
      sendJson(res, 200, {
        ok: true,
        scriptId,
        path: rel,
        sizeBytes: bytes.byteLength,
        assets,
      });
      return true;
    }

    if (method === "DELETE") {
      const rawAssetPath = url.searchParams.get("path")?.trim() ?? "";
      if (!rawAssetPath) {
        throw new ValidationError("Missing asset path to delete");
      }
      const { rel, full } = resolveSafeAssetTarget(rawAssetPath);
      let deleted = false;
      if (existsSync(full)) {
        const realTarget = realpathSync(full);
        if (realTarget !== rootReal && !realTarget.startsWith(`${rootReal}${path.sep}`)) {
          throw new ValidationError(`Asset symlink escapes script directory: ${rel}`);
        }
        unlinkSync(realTarget);
        deleted = true;
      }
      const assets = collectExportFiles(rootReal)
        .filter((f) => f.name !== "manifest.json" && !isEditableScriptTextFile(f.name))
        .map((f) => ({ path: f.name, sizeBytes: f.content.byteLength }))
        .sort((a, b) => a.path.localeCompare(b.path));
      sendJson(res, 200, { ok: true, deleted, scriptId, path: rel, assets });
      return true;
    }
  }

  const scriptFilesMatch = /^\/api\/scripts\/([^/]+)\/files$/.exec(pathname);
  if (method === "GET" && scriptFilesMatch?.[1]) {
    const scriptId = safeDecodeURIComponent(scriptFilesMatch[1]).trim();
    const item = ctx.scriptRepo.getById(scriptId);
    if (!item) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return true;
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
    return true;
  }

  const exportScriptMatch = /^\/api\/scripts\/([^/]+)\/export$/.exec(pathname);
  if (method === "GET" && exportScriptMatch?.[1]) {
    const scriptId = safeDecodeURIComponent(exportScriptMatch[1]).trim();
    const item = ctx.scriptRepo.getById(scriptId);
    if (!item) {
      sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
      return true;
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
    return true;
  }

  const singleScriptMatch = /^\/api\/scripts\/([^/]+)$/.exec(pathname);
  if (singleScriptMatch?.[1]) {
    const scriptId = safeDecodeURIComponent(singleScriptMatch[1]).trim();
    if (method === "GET") {
      const item = ctx.scriptRepo.getById(scriptId);
      if (!item) {
        sendJson(res, 404, { error: "SCRIPT_NOT_FOUND", scriptId });
        return true;
      }
      const versions = ctx.scriptVersionRepo.listByScript(scriptId);
      // runs 表已带 script_id（迁移 002），按脚本精确过滤；
      // 跨多脚本的队列/巡检任务未归因，不会出现在任一脚本的运行记录里。
      const runs = ctx.runRepo.listRuns({ scriptId, limit: 30 });
      sendJson(res, 200, { item, versions, runs });
      return true;
    }
    if (method === "DELETE") {
      // 有运行中或排队中的任务时拒绝删除，避免任务的版本记录被抽空
      const activeRuns = ctx.runManager.listActiveRuns().filter((r) => r.scriptId === scriptId);
      const queuedRuns = ctx.runManager.listQueuedRuns().filter((r) => r.scriptId === scriptId);
      if (activeRuns.length > 0 || queuedRuns.length > 0) {
        const parts: string[] = [];
        if (activeRuns.length > 0) parts.push(`${activeRuns.length} running`);
        if (queuedRuns.length > 0) parts.push(`${queuedRuns.length} queued`);
        sendJson(res, 409, {
          error: "SCRIPT_IN_USE",
          message: `Script ${scriptId} still has ${parts.join(" and ")} run(s); stop or dequeue them before deleting`,
          runIds: [...activeRuns.map((r) => r.runId), ...queuedRuns.map((r) => r.runId)],
        });
        return true;
      }

      // 同步清理磁盘上的版本目录与 active.json，避免数据库删除后文件残留
      const removed = await ctx.scriptInstaller.uninstallScript(scriptId);
      const deleted = ctx.scriptRepo.delete(scriptId);
      ctx.scriptVersionRepo.deleteByScript(scriptId);
      ctx.patrolRepo.deleteByActivityPrefix(`script:${scriptId}`);
      ctx.kvRepo.delete(SCRIPT_ENTRY_KV_NAMESPACE, scriptId);
      ctx.kvRepo.delete(SCRIPT_TARGET_DEVICES_KV_NAMESPACE, scriptId);
      sendJson(res, 200, {
        deleted,
        scriptId,
        removedVersions: removed.removedVersions,
      });
      return true;
    }
  }

  // ---------- 脚本市场 ----------

  if (method === "GET" && pathname === "/api/market/sources") {
    const forceRefresh = url.searchParams.get("refresh") === "1";
    const skipProbe = url.searchParams.get("probe") === "0";
    const rawItems = ctx.marketSourceRepo.list();
    if (skipProbe) {
      const items = rawItems.map((src) => {
        const publicSrc = stripInternalMarketFields(src);
        if (!src.enabled) {
          return { ...publicSrc, status: "disabled" as const };
        }
        if (src.kind === "local") {
          const probe = probeLocalMarketDir(src.resolvedLocation ?? src.location);
          return probe.ok
            ? { ...publicSrc, status: "ok" as const, packageCount: probe.packageCount }
            : { ...publicSrc, status: "error" as const, packageCount: 0, error: probe.error };
        }
        return publicSrc;
      });
      sendJson(res, 200, { items });
      return true;
    }
    const items = await Promise.all(
      rawItems.map((src) => enrichMarketSourceStatus(ctx, src, { forceRefresh })),
    );
    sendJson(res, 200, { items });
    return true;
  }

  if (method === "POST" && pathname === "/api/market/sources") {
    const body = await readJsonBody<{
      id?: string;
      name?: string;
      kind?: "local" | "http";
      location?: string;
      enabled?: boolean;
    }>(req);
    if (!body.id || !body.name || !body.location) {
      throw new ValidationError("Market source is missing required fields: id / name / location");
    }
    if (
      body.kind !== undefined &&
      body.kind !== null &&
      body.kind !== "local" &&
      body.kind !== "http"
    ) {
      throw new ValidationError('Field kind must be "local" or "http"');
    }
    const sourceId = assertStringField(body.id, "id", 128);
    const sourceName = assertStringField(body.name, "name", 128);
    const kind = body.kind === "local" ? "local" : "http";
    const rawLocation = assertStringField(body.location, "location", 1024);
    const enabled = assertOptionalBooleanField(body.enabled, "enabled") ?? true;

    const existingSources = ctx.marketSourceRepo.list();
    const existingById = existingSources.find((s) => s.id === sourceId);
    const userLocation = normalizeMarketLocation(kind, rawLocation);
    let resolvedLocation = userLocation;
    let autoResolvedDist = false;
    let autoResolvedUrl = false;

    const isOnlyDisablingExisting =
      existingById !== undefined &&
      enabled === false &&
      existingById.kind === kind &&
      safeNormalizeStoredLocation(existingById.kind, existingById.location) === userLocation;

    if (isOnlyDisablingExisting) {
      resolvedLocation = existingById.resolvedLocation ?? userLocation;
    } else {
      if (kind === "local") {
        const baseProbe = probeLocalMarketDir(userLocation);
        if (!baseProbe.ok) {
          if (
            baseProbe.error === "Directory does not exist" ||
            baseProbe.error === "Path is not a directory"
          ) {
            throw new ValidationError(
              `Local market source error (${baseProbe.error}): ${userLocation}`,
            );
          }
          const distDir = path.join(userLocation, "dist");
          const distProbe = probeLocalMarketDir(distDir);
          if (distProbe.ok) {
            resolvedLocation = distDir;
            autoResolvedDist = true;
          } else {
            throw new ValidationError(
              `No valid index.json (with packages array) found in directory or dist/: ${userLocation}`,
            );
          }
        }
      } else {
        const ghRepo = parseGitHubRepoUrl(userLocation);
        if (ghRepo) {
          const candidates = [
            `https://github.com/${ghRepo.owner}/${ghRepo.repo}/releases/latest/download/index.json`,
            `https://${ghRepo.owner}.github.io/${ghRepo.repo}/index.json`,
            `https://raw.githubusercontent.com/${ghRepo.owner}/${ghRepo.repo}/main/dist/index.json`,
          ];
          let matchedUrl: string | null = null;
          const errors: string[] = [];
          for (const candidate of candidates) {
            const probe = await probeHttpMarketIndex(candidate, 8000);
            if (probe.ok) {
              matchedUrl = candidate;
              break;
            }
            errors.push(`${candidate} (${probe.error})`);
          }
          if (!matchedUrl) {
            throw new ValidationError(
              `No valid index.json found in GitHub repo ${ghRepo.owner}/${ghRepo.repo} (Releases, GitHub Pages, or main/dist): ${errors[0] ?? "probe failed"}`,
            );
          }
          resolvedLocation = matchedUrl;
          autoResolvedUrl = true;
        } else {
          const httpProbe = await probeHttpMarketIndex(userLocation, 6000);
          if (!httpProbe.ok) {
            throw new ValidationError(
              `Remote market index unavailable (${httpProbe.error}): ${userLocation}`,
            );
          }
        }
      }
    }

    const duplicate = existingSources.find((s) => {
      if (s.id === sourceId || s.kind !== kind) return false;
      const existingUserLoc = safeNormalizeStoredLocation(s.kind, s.location);
      const existingEffectiveLoc = safeNormalizeStoredLocation(
        s.kind,
        s.resolvedLocation ?? s.location,
      );
      return (
        existingUserLoc === userLocation ||
        existingEffectiveLoc === resolvedLocation ||
        existingUserLoc === resolvedLocation ||
        existingEffectiveLoc === userLocation
      );
    });
    if (duplicate) {
      throw new ValidationError(
        `Market source "${duplicate.name}" (${duplicate.location}) already exists`,
      );
    }

    const saved = ctx.marketSourceRepo.upsert({
      id: sourceId,
      name: sourceName,
      kind,
      location: userLocation,
      ...(resolvedLocation !== userLocation ? { resolvedLocation } : {}),
      enabled,
    });
    ctx.marketClient.addSource(toMarketSource(saved));
    ctx.marketClient.invalidateCache(saved.id);
    const enriched = await enrichMarketSourceStatus(ctx, saved);
    sendJson(res, 200, { item: enriched, autoResolvedDist, autoResolvedUrl });
    return true;
  }

  if (method === "DELETE" && pathname.startsWith("/api/market/sources/")) {
    const sourceId = safeDecodeURIComponent(pathname.slice("/api/market/sources/".length)).trim();
    const deleted = ctx.marketSourceRepo.delete(sourceId);
    ctx.marketClient.removeSource(sourceId);
    sendJson(res, 200, { deleted, sourceId });
    return true;
  }

  if (method === "GET" && pathname === "/api/market/search") {
    const text = url.searchParams.get("q")?.trim() || url.searchParams.get("text")?.trim();
    const sourceId = url.searchParams.get("sourceId")?.trim() || undefined;
    const permission = url.searchParams.get("permission")?.trim() as SdkPermission | undefined;
    const maxRisk = url.searchParams.get("maxRisk")?.trim() as
      | "low"
      | "medium"
      | "high"
      | undefined;
    const forceRefresh = url.searchParams.get("refresh") === "1";

    for (const src of ctx.marketSourceRepo.list({ enabledOnly: true })) {
      ctx.marketClient.addSource(toMarketSource(src));
    }
    const hits = await ctx.marketClient.search({
      text,
      sourceId,
      permission,
      maxRisk,
      forceRefresh,
    });
    sendJson(res, 200, { items: hits });
    return true;
  }

  if (method === "POST" && pathname === "/api/market/install") {
    const body = await readJsonBody<{
      packageId?: string;
      version?: string;
      sourceId?: string;
      confirmUnsafe?: boolean;
    }>(req);
    if (!body.packageId) {
      throw new ValidationError("Missing required field: packageId");
    }
    const packageId = assertStringField(body.packageId, "packageId", 128);
    for (const src of ctx.marketSourceRepo.list({ enabledOnly: true })) {
      ctx.marketClient.addSource(toMarketSource(src));
    }
    const prevRecord = ctx.scriptRepo.getById(packageId);
    const previousVersion = prevRecord?.version;
    const resInstall = await ctx.marketClient.install(packageId, {
      installer: ctx.scriptInstaller,
      version: assertOptionalStringField(body.version, "version", 64),
      sourceId: assertOptionalStringField(body.sourceId, "sourceId", 128),
      confirmUnsafe: assertOptionalBooleanField(body.confirmUnsafe, "confirmUnsafe") ?? false,
    });
    const record = syncInstalledVersionToRepos(ctx, resInstall.installed, "");
    await pruneOldScriptVersions(ctx, resInstall.installed.id);
    sendJson(res, 200, {
      item: buildScriptResponseItem(ctx, record),
      market: resInstall,
      upgraded: Boolean(previousVersion),
      previousVersion,
    });
    return true;
  }

  // ---------- 通知规则与投递历史 ----------

  if (method === "GET" && pathname === "/api/notifications/rules") {
    sendJson(res, 200, { items: ctx.notificationRuleRepo.list() });
    return true;
  }

  if (method === "POST" && pathname === "/api/notifications/rules") {
    const body = await readJsonBody<{
      ruleId?: string;
      id?: string;
      name?: string;
      enabled?: boolean;
      events?: string[];
      minSeverity?: "info" | "warn" | "error" | "critical";
      deviceIds?: string[];
      channelIds?: string[];
      cooldownSeconds?: number;
      quietStart?: string;
      quietEnd?: string;
      quietHours?: { start?: string; end?: string };
    }>(req);
    const ruleId =
      assertOptionalStringField(body.ruleId, "ruleId", 128) ??
      assertOptionalStringField(body.id, "id", 128) ??
      "";
    if (!ruleId || !body.name) {
      throw new ValidationError("Notification rule is missing required fields: ruleId / name");
    }
    const saved = ctx.notificationRuleRepo.upsert({
      ruleId,
      name: assertStringField(body.name, "name", 128),
      enabled: body.enabled ?? true,
      events: (body.events ?? []) as never[],
      minSeverity: body.minSeverity ?? "info",
      deviceIds: body.deviceIds ?? [],
      channelIds: body.channelIds ?? [],
      cooldownSeconds: body.cooldownSeconds ?? 60,
      quietStart: body.quietStart ?? body.quietHours?.start,
      quietEnd: body.quietEnd ?? body.quietHours?.end,
    });
    sendJson(res, 200, { item: saved });
    return true;
  }

  if (method === "DELETE" && pathname.startsWith("/api/notifications/rules/")) {
    const ruleId = safeDecodeURIComponent(
      pathname.slice("/api/notifications/rules/".length),
    ).trim();
    const deleted = ctx.notificationRuleRepo.delete(ruleId);
    sendJson(res, 200, { deleted, ruleId });
    return true;
  }

  if (method === "GET" && pathname === "/api/notifications/logs") {
    const limit = Number(url.searchParams.get("limit") ?? 100);
    sendJson(res, 200, {
      items: ctx.notificationRepo.listLogs(Number.isFinite(limit) ? limit : 100),
    });
    return true;
  }

  // ---------- 访问令牌管理 ----------

  if (method === "GET" && pathname === "/api/auth/tokens") {
    sendJson(res, 200, {
      authRequired: ctx.authTokenRepo.hasAnyEnabled(),
      items: ctx.authTokenRepo.list(),
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/auth/tokens") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const name = assertStringField(body.name, "name", 128);
    const roleRaw = assertOptionalStringField(body.role, "role", 16) ?? "admin";
    if (roleRaw !== "admin" && roleRaw !== "operator" && roleRaw !== "viewer") {
      throw new ValidationError('Field role must be "admin", "operator", or "viewer"');
    }
    const created = ctx.authTokenRepo.createToken({
      name,
      role: roleRaw,
    });
    sendJson(res, 200, created);
    return true;
  }

  if (method === "DELETE" && pathname.startsWith("/api/auth/tokens/")) {
    const tokenId = safeDecodeURIComponent(pathname.slice("/api/auth/tokens/".length)).trim();
    const deleted = ctx.authTokenRepo.delete(tokenId);
    sendJson(res, 200, { deleted, tokenId });
    return true;
  }

  return false;
}

export function createDefaultScriptDriver(): L2SubprocessDriver {
  return new L2SubprocessDriver({
    defaultTimeoutMs: 30_000,
    defaultMemoryLimitMb: 128,
  });
}
