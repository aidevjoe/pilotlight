import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { type ScriptRecord, type StoredScriptManifest, ValidationError } from "@pilot/contracts";
import type { ScriptManifest } from "@pilot/script-sdk";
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
