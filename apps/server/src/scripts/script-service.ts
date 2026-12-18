import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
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
import { SCRIPT_ROOT_ENTRY_KEY, type ScriptEnvBindingMap } from "@pilot/storage";
import type { ControlPlaneContext } from "../context.js";
import { collectCooldownActivityIds, mergeScriptEntriesState } from "./script-entries.js";

const EXPORT_SKIP_NAMES = new Set([
  "bundle.mjs",
  ".pilot-install.json",
  "node_modules",
  ".git",
  ".DS_Store",
]);

const EDITABLE_TEXT_EXT_RE = /\.(?:ts|mts|cts|js|mjs|cjs|json|md|txt|ya?ml)$/i;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;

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

export type ScriptEnvSlotStatus = "matched" | "bound" | "missing" | "broken";

export interface ScriptEnvSlotInfo {
  slotName: string;
  isAccountEnv: boolean;
  status: ScriptEnvSlotStatus;
  targetName: string;
  targetEnvId?: string;
  targetRemark?: string;
  matchCount: number;
}

export interface EnvSlotLookup {
  getById(id: string): { id: string; name: string; remark: string; enabled: boolean } | undefined;
  listEnabledByName(
    name: string,
  ): Array<{ id: string; name: string; remark: string; enabled: boolean }>;
}

/**
 * 预加载环境变量索引供列表接口复用，避免 `GET /api/scripts` 按脚本 × 槽位触发 N+1 查询。
 */
export function createEnvSlotLookup(envRepo: ControlPlaneContext["envRepo"]): EnvSlotLookup {
  const all = envRepo.list();
  const byId = new Map<string, (typeof all)[number]>();
  const enabledByName = new Map<string, Array<(typeof all)[number]>>();
  for (const rec of all) {
    byId.set(rec.id, rec);
    if (rec.enabled) {
      const list = enabledByName.get(rec.name);
      if (list) {
        list.push(rec);
      } else {
        enabledByName.set(rec.name, [rec]);
      }
    }
  }
  return {
    getById: (id) => byId.get(id),
    listEnabledByName: (name) => enabledByName.get(name) ?? [],
  };
}

/**
 * 汇总脚本（含激活版本 manifest 及多入口 `entries[]`）声明的全部环境变量槽位。
 */
export function collectDeclaredEnvSlots(
  ctx: ControlPlaneContext,
  item: ScriptRecord,
  preloaded?: {
    activeManifest?: Partial<ScriptManifest>;
    entries?: ReturnType<typeof mergeScriptEntriesState>;
  },
): { accountEnv?: string; allowedEnv: string[]; entryAccountEnvs: Set<string> } {
  const activeManifest =
    preloaded?.activeManifest ??
    (ctx.scriptVersionRepo.getActive(item.scriptId)?.manifest as
      | Partial<ScriptManifest>
      | undefined);
  const entries =
    preloaded?.entries ??
    mergeScriptEntriesState(
      activeManifest,
      ctx.scriptMetaRepo.getEntryEnabledMap(item.scriptId),
      ctx.scriptMetaRepo.getSavedParamsMap(item.scriptId),
    );
  const accountEnv =
    activeManifest?.accountEnv ?? (item.manifest as { accountEnv?: string }).accountEnv;
  const entryAccountEnvs = new Set<string>();
  for (const entry of entries) {
    if (entry.accountEnv) entryAccountEnvs.add(entry.accountEnv);
  }
  const allowedEnv = Array.from(
    new Set([
      ...(accountEnv ? [accountEnv] : []),
      ...(activeManifest?.allowedEnv ?? []),
      ...entries.flatMap((e) => [...(e.accountEnv ? [e.accountEnv] : []), ...(e.allowedEnv ?? [])]),
    ]),
  );
  return { accountEnv, allowedEnv, entryAccountEnvs };
}

/**
 * 校验并归一化脚本级环境变量槽位绑定（`POST /api/scripts/:id/env-bindings`）：
 * - 槽位必须由脚本声明（含多入口 `accountEnv` / `allowedEnv`）；
 * - `targetEnvId` 必须指向存在的环境变量条目，并回填其当前 `targetName`；
 * - `targetName` 与槽位同名视为默认映射，不落库；
 * - 目标为 `null` / `undefined` 表示清除该槽位绑定。
 */
export function normalizeScriptEnvBindings(
  ctx: ControlPlaneContext,
  item: ScriptRecord,
  rawBindings: unknown,
): ScriptEnvBindingMap {
  if (typeof rawBindings !== "object" || rawBindings === null || Array.isArray(rawBindings)) {
    throw new ValidationError("bindings must be a plain object");
  }
  const declaredSlotSet = new Set(collectDeclaredEnvSlots(ctx, item).allowedEnv);
  const normalized: ScriptEnvBindingMap = {};
  for (const [rawSlot, rawTarget] of Object.entries(rawBindings as Record<string, unknown>)) {
    const slotName = rawSlot.trim();
    if (!slotName || slotName.length > 128) {
      throw new ValidationError(`Invalid env slot name: ${rawSlot}`);
    }
    if (rawTarget === null || rawTarget === undefined) {
      continue;
    }
    if (!declaredSlotSet.has(slotName)) {
      throw new ValidationError(
        `Env slot '${slotName}' is not declared by script '${item.scriptId}'`,
      );
    }
    if (typeof rawTarget !== "object" || Array.isArray(rawTarget)) {
      throw new ValidationError(`Invalid binding value for slot '${slotName}'`);
    }
    const target = rawTarget as { targetEnvId?: unknown; targetName?: unknown };
    const targetEnvId =
      typeof target.targetEnvId === "string" && target.targetEnvId.trim()
        ? target.targetEnvId.trim()
        : undefined;
    if (targetEnvId) {
      const envRec = ctx.envRepo.getById(targetEnvId);
      if (!envRec) {
        throw new ValidationError(
          `Target env entry '${targetEnvId}' for slot '${slotName}' not found`,
        );
      }
      normalized[slotName] = { targetName: envRec.name, targetEnvId: envRec.id };
      continue;
    }
    const targetName = typeof target.targetName === "string" ? target.targetName.trim() : "";
    if (!targetName || targetName === slotName) {
      // 同名变量组映射为默认行为，无需持久化冗余绑定
      continue;
    }
    if (!ENV_NAME_RE.test(targetName)) {
      throw new ValidationError(`Invalid target env name '${targetName}' for slot '${slotName}'`);
    }
    normalized[slotName] = { targetName };
  }
  return normalized;
}

export function buildScriptResponseItem(
  ctx: ControlPlaneContext,
  item: ScriptRecord,
  options?: { includeSource?: boolean; envLookup?: EnvSlotLookup },
) {
  const versions = ctx.scriptVersionRepo.listByScript(item.scriptId);
  const activeVer = versions.find((v) => v.isActive) ?? versions[0];
  const activeManifest = activeVer?.manifest as Partial<ScriptManifest> | undefined;
  const overrides = ctx.scriptMetaRepo.getEntryEnabledMap(item.scriptId);
  const savedParamsMap = ctx.scriptMetaRepo.getSavedParamsMap(item.scriptId);
  const entries = mergeScriptEntriesState(activeManifest, overrides, savedParamsMap);
  const includeSource = options?.includeSource !== false;
  const { sourceCode, ...itemWithoutSource } = item;
  const { accountEnv, allowedEnv, entryAccountEnvs } = collectDeclaredEnvSlots(ctx, item, {
    activeManifest,
    entries,
  });
  const envLookup = options?.envLookup;
  const getEnvById = (id: string) => (envLookup ? envLookup.getById(id) : ctx.envRepo.getById(id));
  const listEnabledByName = (name: string) =>
    envLookup
      ? envLookup.listEnabledByName(name)
      : ctx.envRepo.listByName(name, { enabledOnly: true });
  const envBindings = ctx.scriptMetaRepo.getEnvBindings(item.scriptId);
  const envSlots: ScriptEnvSlotInfo[] = allowedEnv.map((slotName) => {
    const isAccountEnv = slotName === accountEnv || entryAccountEnvs.has(slotName);
    const binding = envBindings[slotName];
    if (binding?.targetEnvId) {
      const rec = getEnvById(binding.targetEnvId);
      if (rec?.enabled) {
        return {
          slotName,
          isAccountEnv,
          status: "bound",
          targetName: rec.name,
          targetEnvId: rec.id,
          ...(rec.remark ? { targetRemark: rec.remark } : {}),
          matchCount: 1,
        };
      }
      return {
        slotName,
        isAccountEnv,
        status: "broken",
        targetName: rec?.name ?? binding.targetName ?? slotName,
        targetEnvId: binding.targetEnvId,
        ...(rec?.remark ? { targetRemark: rec.remark } : {}),
        matchCount: 0,
      };
    }
    if (binding?.targetName) {
      const matches = listEnabledByName(binding.targetName);
      return {
        slotName,
        isAccountEnv,
        status: matches.length > 0 ? "bound" : "broken",
        targetName: binding.targetName,
        matchCount: matches.length,
      };
    }
    const matches = listEnabledByName(slotName);
    return {
      slotName,
      isAccountEnv,
      status: matches.length > 0 ? "matched" : "missing",
      targetName: slotName,
      matchCount: matches.length,
    };
  });

  return {
    ...itemWithoutSource,
    ...(includeSource ? { sourceCode } : {}),
    minPilotVersion: activeManifest?.minPilotVersion ?? item.manifest.minPilotVersion,
    author: activeManifest?.author,
    authorUrl: activeManifest?.authorUrl,
    repository: activeManifest?.repository,
    description: activeManifest?.description ?? item.manifest.description,
    targetApp: activeManifest?.targetApp,
    tags: activeManifest?.tags,
    triggerMode: activeManifest?.triggerMode,
    defaultInQueue: activeManifest?.defaultInQueue,
    platforms: activeManifest?.platforms,
    accountEnv,
    allowedEnv,
    envBindings,
    envSlots,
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

  const cooldownActivityIds = collectCooldownActivityIds(installed.id, installed.manifest);
  ctx.patrolRepo.pruneByActivityPrefix(`script:${installed.id}`, cooldownActivityIds);
  ctx.eventBus.emit("script:updated", {
    scriptId: installed.id,
    action: "installed",
    version: installed.version,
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
  defaultInQueue?: boolean;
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
  const resolvedTriggerMode =
    input.triggerMode !== undefined ? input.triggerMode : existingActiveManifest?.triggerMode;
  const resolvedDefaultInQueue =
    input.defaultInQueue !== undefined
      ? input.defaultInQueue
      : existingActiveManifest?.defaultInQueue;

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
    ...(resolvedTriggerMode !== undefined ? { triggerMode: resolvedTriggerMode } : {}),
    ...(resolvedDefaultInQueue !== undefined ? { defaultInQueue: resolvedDefaultInQueue } : {}),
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

export interface InstallScriptZipInput {
  zipBuffer: Buffer;
  expectedSha256?: string;
  activate?: boolean;
  includeSource?: boolean;
}

/**
 * 统一的脚本 ZIP 整包安装入口（供 REST `POST /api/scripts/install-zip` 与 MCP `pilot_install_zip` 共用），
 * 负责 ZIP 校验安装、数据库同步、历史版本淘汰与升级态判定。
 */
export async function installScriptZip(ctx: ControlPlaneContext, input: InstallScriptZipInput) {
  const activate = input.activate !== false;
  const installed = await ctx.scriptInstaller.installZip(input.zipBuffer, {
    expectedSha256: input.expectedSha256,
    activate,
  });
  const prevRecord = ctx.scriptRepo.getById(installed.id);
  const previousVersion = prevRecord?.version;
  const activeVersionBefore = ctx.scriptVersionRepo.getActive(installed.id);
  const overwritingActive =
    activeVersionBefore !== undefined && activeVersionBefore.version === installed.version;
  const effectiveActivate = activate || overwritingActive;

  let record: ScriptRecord;
  if (effectiveActivate) {
    const entrySource = readEntrySource(installed.installDir, installed.manifest.entry);
    record = syncInstalledVersionToRepos(ctx, installed, entrySource);
  } else {
    if (!prevRecord) {
      await ctx.scriptInstaller.uninstallVersion(installed.id, installed.version).catch(() => {});
      throw new ValidationError(
        `Script "${installed.id}" is not yet installed; first-time installation requires activate: true`,
      );
    }
    ctx.scriptVersionRepo.upsertVersion({
      scriptId: installed.id,
      version: installed.version,
      manifest: installed.manifest as unknown as Record<string, unknown>,
      installDir: installed.installDir,
      bundlePath: installed.bundlePath,
      packageSha256: installed.packageSha256,
      bundleSha256: installed.bundleSha256,
      isActive: false,
      installedAt: installed.installedAt,
    });
    record = prevRecord;
  }

  await pruneOldScriptVersions(ctx, installed.id);
  return {
    item: buildScriptResponseItem(ctx, record, { includeSource: input.includeSource }),
    record,
    installed,
    upgraded: Boolean(previousVersion),
    previousVersion,
    activated: effectiveActivate,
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

  const cooldownActivityIds = collectCooldownActivityIds(scriptId, rolled.manifest);
  ctx.patrolRepo.pruneByActivityPrefix(`script:${scriptId}`, cooldownActivityIds);
  ctx.eventBus.emit("script:updated", {
    scriptId,
    action: "rolled_back",
    version: rolled.version,
  });

  return {
    item: buildScriptResponseItem(ctx, updated),
    rolled,
  };
}

export interface ScriptAssetSummary {
  path: string;
  sizeBytes: number;
}

export interface ScriptAssetReadResult {
  path: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  sizeBytes: number;
  bytes: Buffer;
}

/**
 * 统一的脚本静态图片资产操作上下文（供 REST `/api/scripts/:id/assets` 与 MCP 资产工具共用），
 * 保证路径遍历防护、符号链接逃逸校验、扩展名白名单与体积上限完全一致。
 */
export async function resolveScriptAssetContext(ctx: ControlPlaneContext, scriptId: string) {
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

  const listAssets = (): ScriptAssetSummary[] =>
    collectExportFiles(rootReal)
      .filter((f) => f.name !== "manifest.json" && !isEditableScriptTextFile(f.name))
      .map((f) => ({ path: f.name, sizeBytes: f.content.byteLength }))
      .sort((a, b) => a.path.localeCompare(b.path));

  const readAsset = (rawPath: string): ScriptAssetReadResult | null => {
    const { rel, full } = resolveSafeAssetTarget(rawPath);
    if (!existsSync(full)) {
      return null;
    }
    const realTarget = realpathSync(full);
    if (realTarget !== rootReal && !realTarget.startsWith(`${rootReal}${path.sep}`)) {
      throw new ValidationError(`Asset symlink escapes script directory: ${rel}`);
    }
    const bytes = readFileSync(realTarget);
    const ext = path.extname(rel).toLowerCase();
    const mimeType =
      ext === ".jpg" || ext === ".jpeg"
        ? "image/jpeg"
        : ext === ".webp"
          ? "image/webp"
          : "image/png";
    return { path: rel, mimeType, sizeBytes: bytes.byteLength, bytes };
  };

  const writeAsset = (
    rawPath: string,
    rawBase64: string,
  ): { path: string; sizeBytes: number; assets: ScriptAssetSummary[] } => {
    const { rel, full } = resolveSafeAssetTarget(rawPath);
    const cleanedB64 = rawBase64.trim().replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "");
    const bytes = Buffer.from(cleanedB64, "base64");
    if (bytes.byteLength < 16 || bytes.byteLength > 6 * 1024 * 1024) {
      throw new ValidationError("Image asset size must be between 16B and 6MB");
    }
    const parentDir = path.dirname(full);
    mkdirSync(parentDir, { recursive: true });
    const realParent = realpathSync(parentDir);
    if (realParent !== rootReal && !realParent.startsWith(`${rootReal}${path.sep}`)) {
      throw new ValidationError(`Asset directory symlink escapes script directory: ${rel}`);
    }
    if (existsSync(full)) {
      if (lstatSync(full).isSymbolicLink()) {
        throw new ValidationError(`Refusing to overwrite symlinked asset: ${rel}`);
      }
      const realTarget = realpathSync(full);
      if (realTarget !== rootReal && !realTarget.startsWith(`${rootReal}${path.sep}`)) {
        throw new ValidationError(`Asset symlink escapes script directory: ${rel}`);
      }
    }
    writeFileSync(full, bytes);
    return { path: rel, sizeBytes: bytes.byteLength, assets: listAssets() };
  };

  const deleteAsset = (
    rawPath: string,
  ): { path: string; deleted: boolean; assets: ScriptAssetSummary[] } => {
    const { rel, full } = resolveSafeAssetTarget(rawPath);
    let deleted = false;
    if (existsSync(full)) {
      const realTarget = realpathSync(full);
      if (realTarget !== rootReal && !realTarget.startsWith(`${rootReal}${path.sep}`)) {
        throw new ValidationError(`Asset symlink escapes script directory: ${rel}`);
      }
      unlinkSync(realTarget);
      deleted = true;
    }
    return { path: rel, deleted, assets: listAssets() };
  };

  return {
    item,
    activeVer,
    rootReal,
    resolveSafeAssetTarget,
    listAssets,
    readAsset,
    writeAsset,
    deleteAsset,
  };
}
