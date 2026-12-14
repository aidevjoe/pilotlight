import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { type ScriptRecord, type StoredScriptManifest, ValidationError } from "@pilot/contracts";
import { createZipBuffer } from "@pilot/script-runner";
import type {
  ScriptManifest,
  ScriptPermission,
  ScriptPlatform,
  ScriptTargetApp,
  ScriptTaskKindOption,
  ScriptTriggerMode,
} from "@pilot/script-sdk";
import { SCRIPT_ROOT_ENTRY_KEY } from "@pilot/storage";
import type { ControlPlaneContext } from "../context.js";
import { mergeScriptEntriesState } from "./script-entries.js";

const EXPORT_SKIP_NAMES = new Set([
  "bundle.mjs",
  ".pilot-install.json",
  "node_modules",
  ".git",
  ".DS_Store",
]);

const EDITABLE_TEXT_EXT_RE = /\.(?:ts|mts|cts|js|mjs|cjs|json|md|txt|ya?ml)$/i;

export const MAX_SCRIPT_VERSIONS_KEPT = 3;

/** 读取已安装版本的入口源码；失败时返回空串，避免因源码缺失阻塞安装/回滚流程。 */
export function readEntrySource(installDir: string, entry: string): string {
  try {
    return readFileSync(path.join(installDir, entry), "utf8");
  } catch {
    return "";
  }
}

export function isEditableScriptTextFile(relPath: string): boolean {
  return EDITABLE_TEXT_EXT_RE.test(relPath) && relPath !== "manifest.json";
}

export function normalizeEditorFilePath(rawPath: string): string {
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

export function collectExportFiles(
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

export function buildScriptResponseItem(ctx: ControlPlaneContext, item: ScriptRecord) {
  const versions = ctx.scriptVersionRepo.listByScript(item.scriptId);
  const activeVer = versions.find((v) => v.isActive) ?? versions[0];
  const activeManifest = activeVer?.manifest as Partial<ScriptManifest> | undefined;
  const overrides = ctx.scriptMetaRepo.getEntryEnabledMap(item.scriptId);
  const savedParamsMap = ctx.scriptMetaRepo.getSavedParamsMap(item.scriptId);
  const entries = mergeScriptEntriesState(activeManifest, overrides, savedParamsMap);
  return {
    ...item,
    minPilotVersion: activeManifest?.minPilotVersion ?? item.manifest.minPilotVersion,
    author: activeManifest?.author,
    authorUrl: activeManifest?.authorUrl,
    repository: activeManifest?.repository,
    description: activeManifest?.description ?? item.manifest.description,
    targetApp: activeManifest?.targetApp,
    tags: activeManifest?.tags,
    triggerMode: activeManifest?.triggerMode,
    platforms: activeManifest?.platforms,
    accountEnv: activeManifest?.accountEnv ?? (item.manifest as { accountEnv?: string }).accountEnv,
    allowedEnv: Array.from(
      new Set([
        ...(activeManifest?.accountEnv ? [activeManifest.accountEnv] : []),
        ...(activeManifest?.allowedEnv ?? []),
        ...entries.flatMap((e) => [
          ...(e.accountEnv ? [e.accountEnv] : []),
          ...(e.allowedEnv ?? []),
        ]),
      ]),
    ),
    targetDevices: ctx.scriptMetaRepo.getTargetBindings(item.scriptId),
    taskKinds: activeManifest?.taskKinds,
    params: activeManifest?.params,
    savedParams: savedParamsMap[SCRIPT_ROOT_ENTRY_KEY],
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

export function syncInstalledVersionToRepos(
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

  const manifest: StoredScriptManifest = {
    scriptId: installed.id,
    name: installed.name,
    version: installed.version,
    ...(installed.manifest.minPilotVersion
      ? { minPilotVersion: installed.manifest.minPilotVersion }
      : {}),
    entry: installed.manifest.entry,
    permissions: installed.manifest.permissions,
    timeoutMs: installed.manifest.timeoutMs,
    description: installed.manifest.description,
  };

  const saved = ctx.scriptRepo.upsert({
    scriptId: installed.id,
    name: installed.name,
    version: installed.version,
    runtime: "L2-subprocess",
    sourceCode,
    manifest,
    enabled: resolvedEnabled,
  });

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

  return saved;
}

/**
 * 滚动保留最近 N 个脚本版本（含当前激活版本），自动淘汰更早的非激活版本。
 * 仅跳过正在被运行中任务实际占用的具体版本，不影响清理其他空闲历史版本。
 */
export async function pruneOldScriptVersions(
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

export interface SaveEditableScriptInput {
  scriptId: string;
  name: string;
  version?: string;
  minPilotVersion?: string;
  entry?: string;
  sourceCode?: string;
  files?: Array<{ path: string; content: string }>;
  permissions?: ScriptPermission[];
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
}

/**
 * 统一的可编辑脚本保存入口（供 REST `POST /api/scripts` 与 MCP `pilot_save_script` 共用），
 * 确保 manifest 字段组装、白名单保留、二进制资源保留、打包安装与版本淘汰在所有入口完全一致。
 */
export async function saveEditableScript(ctx: ControlPlaneContext, input: SaveEditableScriptInput) {
  const entryPath = normalizeEditorFilePath(input.entry?.trim() || "index.ts");
  if (!/\.(?:ts|mts|js|mjs)$/i.test(entryPath)) {
    throw new ValidationError("Entry file must be .ts, .mts, .js, or .mjs");
  }
  const existingActiveVer = ctx.scriptVersionRepo.getActive(input.scriptId);
  const existingActiveManifest = existingActiveVer?.manifest as Partial<ScriptManifest> | undefined;

  const permissions: ScriptPermission[] = input.permissions ?? ["device.read", "ocr.read"];
  const resolvedMinPilotVersion =
    input.minPilotVersion !== undefined
      ? input.minPilotVersion.trim() || undefined
      : existingActiveManifest?.minPilotVersion;
  const resolvedAccountEnv =
    input.accountEnv !== undefined
      ? input.accountEnv.trim() || undefined
      : existingActiveManifest?.accountEnv;
  const rawAllowedEnv =
    input.allowedEnv !== undefined ? input.allowedEnv : existingActiveManifest?.allowedEnv;
  const resolvedAllowedEnv = Array.isArray(rawAllowedEnv)
    ? Array.from(new Set(rawAllowedEnv.map((v) => String(v).trim()).filter(Boolean)))
    : undefined;

  const manifest: ScriptManifest = {
    id: input.scriptId,
    name: input.name,
    version: input.version?.trim() || "1.0.0",
    entry: entryPath,
    permissions,
    ...(resolvedMinPilotVersion ? { minPilotVersion: resolvedMinPilotVersion } : {}),
    timeoutMs: input.timeoutMs ?? 30_000,
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(existingActiveManifest?.icon ? { icon: existingActiveManifest.icon } : {}),
    ...(input.author !== undefined ? { author: input.author } : {}),
    ...(input.authorUrl ? { authorUrl: input.authorUrl } : {}),
    ...(input.repository ? { repository: input.repository } : {}),
    ...(input.targetApp !== undefined ? { targetApp: input.targetApp } : {}),
    ...(input.tags !== undefined ? { tags: input.tags } : {}),
    ...(input.triggerMode !== undefined ? { triggerMode: input.triggerMode } : {}),
    ...(input.platforms && input.platforms.length > 0 ? { platforms: input.platforms } : {}),
    ...(input.taskKinds !== undefined ? { taskKinds: input.taskKinds } : {}),
    ...(resolvedAccountEnv ? { accountEnv: resolvedAccountEnv } : {}),
    ...(resolvedAllowedEnv && resolvedAllowedEnv.length > 0
      ? { allowedEnv: resolvedAllowedEnv }
      : {}),
    ...(input.params !== undefined ? { params: input.params } : {}),
    ...(existingActiveManifest?.entries ? { entries: existingActiveManifest.entries } : {}),
  };

  const zipEntries: Array<{ name: string; content: string | Buffer }> = [
    { name: "manifest.json", content: JSON.stringify(manifest, null, 2) },
  ];
  const submittedNames = new Set<string>(["manifest.json"]);
  let entrySourceCode = input.sourceCode ?? "";

  if (Array.isArray(input.files) && input.files.length > 0) {
    if (input.files.length > 60) {
      throw new ValidationError("Online editor supports at most 60 source files at once");
    }
    let totalBytes = 0;
    for (const f of input.files) {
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

  // 保留原激活版本目录中的二进制/非文本静态资源（如 assets/*.png 模板图），避免在线/MCP 修改源码时丢失
  if (existingActiveVer) {
    let prevDir = existingActiveVer.installDir;
    try {
      const onDisk = await ctx.scriptInstaller.getVersion(
        input.scriptId,
        existingActiveVer.version,
      );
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
  const saved = syncInstalledVersionToRepos(ctx, installed, entrySourceCode, input.enabled);
  await pruneOldScriptVersions(ctx, installed.id);
  return {
    item: buildScriptResponseItem(ctx, saved),
    saved,
    installed,
  };
}

/**
 * 统一的脚本版本回滚入口（供 REST `POST /api/scripts/:id/rollback` 与 MCP `pilot_rollback_script` 共用）。
 */
export async function rollbackScriptVersion(
  ctx: ControlPlaneContext,
  scriptId: string,
  targetVersion?: string,
) {
  const existing = ctx.scriptRepo.getById(scriptId);
  if (!existing) {
    return null;
  }
  const rolled = await ctx.scriptInstaller.rollback(scriptId, targetVersion);
  if (!rolled) {
    throw new ValidationError(`Script ${scriptId} has no previous version to roll back to`);
  }
  ctx.scriptVersionRepo.setActive(scriptId, rolled.version);

  const rolledManifest: StoredScriptManifest = {
    scriptId: rolled.id,
    name: rolled.name,
    version: rolled.version,
    ...(rolled.manifest.minPilotVersion
      ? { minPilotVersion: rolled.manifest.minPilotVersion }
      : {}),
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

  return {
    item: buildScriptResponseItem(ctx, updated),
    rolled,
  };
}
