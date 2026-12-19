import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AI_REASONING_MODES,
  AI_TIERS,
  type AiProviderModel,
  type AiReasoningMode,
  type AiRoutingConfig,
  type AiTier,
  type AppConfig,
  type CookieSyncMode,
  type CookieSyncRule,
  DEFAULT_HEADLESS_POOL_ID,
  DEFAULT_SSH_PORT,
  DEFAULT_SSH_TIMEOUT_MS,
  type DevicePlatform,
  isPlainObject,
  MAX_SSH_TIMEOUT_MS,
  MIN_SSH_TIMEOUT_MS,
  makeAiModelEntryId,
  NOTIFICATION_EVENT_TYPES,
  type NotificationChannelConfig,
  type NotificationEventType,
  normalizeCookieSyncPollInterval,
  normalizeCookieSyncRules,
  normalizeWebhookParamMapping,
  normalizeWebhookResponseMode,
  normalizeWebhookWaitSec,
  type ScheduleDefinition,
  SSH_ACCESS_MODES,
  SSH_AUTH_TYPES,
  type SshAccessMode,
  type SshAuthType,
  ValidationError,
  type WebhookParamMapping,
  type WebhookResponseMode,
} from "@pilot/contracts";
import {
  checkMinPilotVersion,
  createZipBuffer,
  parseManifest,
  safeExtractZip,
} from "@pilot/script-runner";
import type {
  DeepPartialAppConfig,
  EnvVarRecord,
  MarketSourceRecord,
  NotificationRuleRecord,
  WebhookActionKind,
  WebhookRecord,
} from "@pilot/storage";
import type { ControlPlaneContext, PilotRuntimeMode } from "./context.js";
import { normalizeRemoteCookieCloudUrl } from "./cookie-sync/pull-sync.js";
import { assertAiBaseUrl } from "./routes/ai.js";
import { normalizeAndValidateSchedule, shouldResetNextFire } from "./schedules/schedule-service.js";
import {
  collectExportFiles,
  pruneOldScriptVersions,
  readEntrySource,
  syncInstalledVersionToRepos,
} from "./scripts/script-service.js";
import { readCurrentAppVersion } from "./update-checker.js";

export const CONFIG_BACKUP_FORMAT = "pilotlight-config-backup" as const;
export const CONFIG_BACKUP_SCHEMA_VERSION = 1 as const;

export interface BackupDeviceItem {
  deviceId: string;
  platform: DevicePlatform;
  name: string;
  transportAddr: string;
  hardwareSerial?: string;
  aliases: string[];
  enabled: boolean;
}

export interface BackupEnvVarItem {
  id: string;
  name: string;
  value: string;
  remark: string;
  tags: string[];
  enabled: boolean;
  sortOrder: number;
  status: EnvVarRecord["status"];
  statusMessage: string;
}

export interface BackupScriptEnvBinding {
  targetName: string;
  targetEnvId?: string;
  targetRemark?: string;
}

export interface BackupScriptItem {
  scriptId: string;
  enabled: boolean;
  /** ZIP 归档内的脚本包路径（如 `scripts/acme.demo.zip`）。 */
  zipFile: string;
  targetBindings?: string[];
  entryEnabled?: Record<string, boolean>;
  savedParams?: Record<string, Record<string, unknown>>;
  envBindings?: Record<string, BackupScriptEnvBinding>;
}

export interface BackupWebhookItem {
  webhookId: string;
  name: string;
  secret: string;
  actionKind: WebhookActionKind;
  targetKind: WebhookRecord["targetKind"];
  targetId: string;
  scriptId?: string;
  entryId?: string;
  scheduleId?: string;
  defaultParams: Record<string, unknown>;
  paramMapping?: WebhookParamMapping;
  defaultWaitSec?: number;
  responseMode?: WebhookResponseMode;
  responseTemplate?: string;
  enabled: boolean;
}

export interface BackupCookieSyncSourceItem {
  sourceId: string;
  name: string;
  mode: CookieSyncMode;
  ingestKey: string;
  remoteUrl?: string;
  pollIntervalMin: number;
  uuid: string;
  password: string;
  enabled: boolean;
  rules: CookieSyncRule[];
}

export interface BackupAiProviderModelItem {
  id: string;
  model: string;
  label?: string;
  supportsVision: boolean;
  tier: AiTier;
  reasoningMode?: AiReasoningMode;
  priority: number;
  maxTokens?: number;
  enabled: boolean;
}

export interface BackupAiProviderItem {
  providerId: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  enabled: boolean;
  models: BackupAiProviderModelItem[];
}

export interface BackupSshProfileItem {
  profileId: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: SshAuthType;
  secret: string;
  passphrase?: string;
  hostKeyFingerprint?: string;
  defaultTimeoutMs: number;
  accessMode: SshAccessMode;
  allowedScripts: string[];
  remark?: string;
  enabled: boolean;
}

export interface ConfigBackupBundle {
  format: typeof CONFIG_BACKUP_FORMAT;
  schemaVersion: typeof CONFIG_BACKUP_SCHEMA_VERSION;
  exportedAt: string;
  appVersion: string;
  mode: PilotRuntimeMode;
  includesScripts?: boolean;
  data: {
    appConfig: AppConfig;
    devices: BackupDeviceItem[];
    schedules: ScheduleDefinition[];
    marketSources: Omit<MarketSourceRecord, "updatedAt">[];
    notificationChannels: Omit<NotificationChannelConfig, "updatedAt">[];
    notificationRules: Omit<NotificationRuleRecord, "updatedAt">[];
    envVars: BackupEnvVarItem[];
    webhooks?: BackupWebhookItem[];
    cookieSyncSources?: BackupCookieSyncSourceItem[];
    aiProviders?: BackupAiProviderItem[];
    aiRouting?: AiRoutingConfig;
    sshProfiles?: BackupSshProfileItem[];
    scripts?: BackupScriptItem[];
  };
}

export type ConfigImportStrategy = "merge" | "skip-existing";

export interface SectionImportCounts {
  created: number;
  updated: number;
  skipped: number;
}

export interface ConfigBackupImportReport {
  dryRun: boolean;
  strategy: ConfigImportStrategy;
  appliedAppConfig: boolean;
  counts: {
    devices: SectionImportCounts;
    schedules: SectionImportCounts;
    marketSources: SectionImportCounts;
    notificationChannels: SectionImportCounts;
    notificationRules: SectionImportCounts;
    envVars: SectionImportCounts;
    webhooks: SectionImportCounts;
    cookieSyncSources: SectionImportCounts;
    aiProviders: SectionImportCounts;
    sshProfiles: SectionImportCounts;
    scripts: SectionImportCounts;
  };
  warnings: string[];
}

/**
 * 导出纯配置工作区备份（系统参数、设备、定时调度、市场源、通知渠道/规则、环境变量与 Webhook）。
 * 导出文件含完整密钥与凭据，可直接用于换机无损恢复，请妥善保管。
 */
export async function exportConfigBackup(ctx: ControlPlaneContext): Promise<ConfigBackupBundle> {
  const devices: BackupDeviceItem[] = ctx.deviceRepo.list().map((d) => ({
    deviceId: d.deviceId,
    platform: d.platform,
    name: d.name,
    transportAddr: d.transportAddr,
    ...(d.hardwareSerial ? { hardwareSerial: d.hardwareSerial } : {}),
    aliases: [...d.aliases],
    enabled: d.enabled,
  }));

  const schedules = ctx.scheduleRepo.listSchedules();
  const marketSources = ctx.marketSourceRepo.list().map(({ updatedAt: _u, ...rest }) => rest);
  const notificationChannels = ctx.notificationRepo
    .listChannels()
    .map(({ updatedAt: _u, ...rest }) => rest);
  const notificationRules = ctx.notificationRuleRepo
    .list()
    .map(({ updatedAt: _u, ...rest }) => rest);
  const envVars: BackupEnvVarItem[] = ctx.envRepo
    .list()
    .map(({ createdAt: _c, updatedAt: _u, ...rest }) => rest);
  const webhooks: BackupWebhookItem[] = ctx.webhookRepo.list().map((w) => ({
    webhookId: w.webhookId,
    name: w.name,
    secret: w.secret,
    actionKind: w.actionKind,
    targetKind: w.targetKind,
    targetId: w.targetId,
    ...(w.scriptId ? { scriptId: w.scriptId } : {}),
    ...(w.entryId ? { entryId: w.entryId } : {}),
    ...(w.scheduleId ? { scheduleId: w.scheduleId } : {}),
    defaultParams: { ...w.defaultParams },
    paramMapping: w.paramMapping,
    defaultWaitSec: w.defaultWaitSec,
    responseMode: w.responseMode,
    ...(w.responseTemplate ? { responseTemplate: w.responseTemplate } : {}),
    enabled: w.enabled,
  }));
  const cookieSyncSources: BackupCookieSyncSourceItem[] = ctx.cookieSyncRepo.list().map((s) => ({
    sourceId: s.sourceId,
    name: s.name,
    mode: s.mode,
    ingestKey: s.ingestKey,
    ...(s.remoteUrl ? { remoteUrl: s.remoteUrl } : {}),
    pollIntervalMin: s.pollIntervalMin,
    uuid: s.uuid,
    password: s.password,
    enabled: s.enabled,
    rules: s.rules,
  }));
  const aiProviders: BackupAiProviderItem[] = ctx.aiProviderRepo.list().map((p) => ({
    providerId: p.providerId,
    name: p.name,
    baseUrl: p.baseUrl,
    apiKey: p.apiKey,
    timeoutMs: p.timeoutMs,
    enabled: p.enabled,
    models: p.models.map((m) => ({
      id: m.id,
      model: m.model,
      ...(m.label ? { label: m.label } : {}),
      supportsVision: m.supportsVision,
      tier: m.tier,
      ...(m.reasoningMode ? { reasoningMode: m.reasoningMode } : {}),
      priority: m.priority,
      ...(m.maxTokens !== undefined ? { maxTokens: m.maxTokens } : {}),
      enabled: m.enabled,
    })),
  }));
  const aiRouting = ctx.aiProviderRepo.getRoutingConfig();
  const sshProfiles: BackupSshProfileItem[] = ctx.sshProfileRepo.list().map((p) => ({
    profileId: p.profileId,
    name: p.name,
    host: p.host,
    port: p.port,
    username: p.username,
    authType: p.authType,
    secret: p.secret,
    ...(p.passphrase ? { passphrase: p.passphrase } : {}),
    ...(p.hostKeyFingerprint ? { hostKeyFingerprint: p.hostKeyFingerprint } : {}),
    defaultTimeoutMs: p.defaultTimeoutMs,
    accessMode: p.accessMode,
    allowedScripts: [...p.allowedScripts],
    ...(p.remark ? { remark: p.remark } : {}),
    enabled: p.enabled,
  }));

  return {
    format: CONFIG_BACKUP_FORMAT,
    schemaVersion: CONFIG_BACKUP_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    appVersion: readCurrentAppVersion(),
    mode: ctx.mode,
    includesScripts: false,
    data: {
      appConfig: ctx.configRepo.getConfig(),
      devices,
      schedules,
      marketSources,
      notificationChannels,
      notificationRules,
      envVars,
      webhooks,
      cookieSyncSources,
      aiProviders,
      aiRouting,
      sshProfiles,
    },
  };
}

function buildSafeScriptArchivePath(scriptId: string, used: Set<string>): string {
  const base = scriptId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "script";
  let candidate = `scripts/${base}.zip`;
  let idx = 2;
  while (used.has(candidate)) {
    candidate = `scripts/${base}-${idx}.zip`;
    idx += 1;
  }
  used.add(candidate);
  return candidate;
}

/**
 * 导出标准 ZIP 归档备份（含全部已安装脚本与资产）：
 * - `backup.json`：纯配置与脚本元数据；
 * - `scripts/<scriptId>.zip`：各脚本原样二进制 ZIP 包。
 */
export async function exportConfigBackupZip(ctx: ControlPlaneContext): Promise<Buffer> {
  const bundle = await exportConfigBackup(ctx);
  const zipEntries: Array<{ name: string; content: string | Buffer }> = [];
  const usedPaths = new Set<string>();
  const archiveScripts: BackupScriptItem[] = [];

  for (const s of ctx.scriptRepo.list()) {
    const activeVer = ctx.scriptVersionRepo.getActive(s.scriptId);
    let scriptFiles: Array<{ name: string; content: string | Buffer }> = [];
    if (activeVer) {
      let installDir = activeVer.installDir;
      try {
        const onDisk = await ctx.scriptInstaller.getVersion(s.scriptId, activeVer.version);
        if (onDisk?.installDir) installDir = onDisk.installDir;
      } catch {
        // 回退使用 DB 中路径
      }
      scriptFiles = collectExportFiles(installDir);
    }
    if (scriptFiles.length === 0) {
      const entryFile = s.manifest.entry || "index.ts";
      scriptFiles = [
        { name: "manifest.json", content: JSON.stringify(s.manifest, null, 2) },
        { name: entryFile, content: s.sourceCode || "" },
      ];
    }
    const zipFile = buildSafeScriptArchivePath(s.scriptId, usedPaths);
    zipEntries.push({
      name: zipFile,
      content: createZipBuffer(scriptFiles),
    });
    const targetBindings = ctx.scriptMetaRepo.getTargetBindings(s.scriptId);
    const entryEnabled = ctx.scriptMetaRepo.getEntryEnabledMap(s.scriptId);
    const savedParams = ctx.scriptMetaRepo.getSavedParamsMap(s.scriptId);
    const rawEnvBindings = ctx.scriptMetaRepo.getEnvBindings(s.scriptId);
    const envBindings: Record<string, BackupScriptEnvBinding> = {};
    for (const [slotName, binding] of Object.entries(rawEnvBindings)) {
      const targetRec = binding.targetEnvId ? ctx.envRepo.getById(binding.targetEnvId) : undefined;
      const targetName = targetRec?.name ?? binding.targetName ?? slotName;
      envBindings[slotName] = {
        targetName,
        ...(binding.targetEnvId ? { targetEnvId: binding.targetEnvId } : {}),
        ...(targetRec?.remark ? { targetRemark: targetRec.remark } : {}),
      };
    }
    archiveScripts.push({
      scriptId: s.scriptId,
      enabled: s.enabled,
      zipFile,
      ...(targetBindings.length > 0 ? { targetBindings } : {}),
      ...(Object.keys(entryEnabled).length > 0 ? { entryEnabled } : {}),
      ...(Object.keys(savedParams).length > 0 ? { savedParams } : {}),
      ...(Object.keys(envBindings).length > 0 ? { envBindings } : {}),
    });
  }

  const manifestBundle: ConfigBackupBundle = {
    ...bundle,
    includesScripts: true,
    data: {
      ...bundle.data,
      scripts: archiveScripts,
    },
  };
  zipEntries.unshift({
    name: "backup.json",
    content: `${JSON.stringify(manifestBundle, null, 2)}\n`,
  });
  return createZipBuffer(zipEntries);
}

/**
 * 安全解包 ZIP 备份归档，返回 `backup.json` 对象及内嵌脚本包映射表。
 */
export async function parseConfigBackupZip(zipBytes: Uint8Array): Promise<{
  bundle: unknown;
  scriptZips: Map<string, Buffer>;
}> {
  const tempDir = path.join(
    os.tmpdir(),
    `pilotlight-backup-extract-${Date.now()}-${randomBytes(6).toString("hex")}`,
  );
  try {
    await safeExtractZip(zipBytes, tempDir, {
      maxFiles: 500,
      maxTotalBytes: 128 * 1024 * 1024,
    });
    const backupJsonPath = path.join(tempDir, "backup.json");
    if (!fs.existsSync(backupJsonPath)) {
      throw new ValidationError("Backup ZIP archive is missing backup.json");
    }
    let bundle: unknown;
    try {
      bundle = JSON.parse(fs.readFileSync(backupJsonPath, "utf8"));
    } catch {
      throw new ValidationError("backup.json inside ZIP archive is not valid JSON");
    }

    const scriptZips = new Map<string, Buffer>();
    if (isPlainObject(bundle) && isPlainObject(bundle.data) && Array.isArray(bundle.data.scripts)) {
      const rootReal = fs.realpathSync(tempDir);
      for (const item of bundle.data.scripts) {
        if (!isPlainObject(item) || typeof item.zipFile !== "string" || !item.zipFile.trim()) {
          continue;
        }
        const rel = item.zipFile.trim().replace(/^\/+/, "");
        const resolved = path.resolve(rootReal, rel);
        if (!resolved.startsWith(`${rootReal}${path.sep}`)) {
          throw new ValidationError(`Invalid script archive path in backup.json: ${item.zipFile}`);
        }
        if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
          scriptZips.set(item.zipFile, fs.readFileSync(resolved));
        }
      }
    }
    return { bundle, scriptZips };
  } catch (err) {
    if (err instanceof ValidationError) {
      throw err;
    }
    throw new ValidationError(
      `Invalid backup ZIP archive: ${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * 从脚本 ZIP 包中解包并校验 `manifest.json`，提取真实的 `id` 与 `version`。
 * 用于在写入数据库与安装脚本前做前置一致性校验（防止备份条目 scriptId 与归档内 manifest.id 不一致）。
 */
type ScriptZipManifestMeta =
  | { compatible: true; id: string; version: string }
  | {
      compatible: false;
      id?: string;
      version?: string;
      requiredPilotVersion: string;
      currentPilotVersion: string;
    };

async function readManifestMetaFromScriptZip(
  zipBytes: Uint8Array,
  currentPilotVersion: string,
): Promise<ScriptZipManifestMeta> {
  const tempDir = path.join(
    os.tmpdir(),
    `pilotlight-script-inspect-${Date.now()}-${randomBytes(6).toString("hex")}`,
  );
  try {
    await safeExtractZip(zipBytes, tempDir, {
      maxFiles: 500,
      maxTotalBytes: 64 * 1024 * 1024,
    });
    const manifestPath = path.join(tempDir, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      throw new ValidationError("Script archive is missing manifest.json");
    }
    let rawManifest: unknown;
    try {
      rawManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    } catch {
      throw new ValidationError("manifest.json inside script archive is not valid JSON");
    }
    if (isPlainObject(rawManifest) && typeof rawManifest.minPilotVersion === "string") {
      const compat = checkMinPilotVersion(rawManifest.minPilotVersion, currentPilotVersion);
      if (!compat.compatible && compat.requiredPilotVersion && compat.currentPilotVersion) {
        return {
          compatible: false,
          id: typeof rawManifest.id === "string" ? rawManifest.id.trim() : undefined,
          version: typeof rawManifest.version === "string" ? rawManifest.version.trim() : undefined,
          requiredPilotVersion: compat.requiredPilotVersion,
          currentPilotVersion: compat.currentPilotVersion,
        };
      }
    }
    const parsed = parseManifest(rawManifest);
    return { compatible: true, id: parsed.id, version: parsed.version };
  } catch (err) {
    if (err instanceof ValidationError) {
      throw err;
    }
    throw new ValidationError(
      `Invalid script archive: ${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * 校验并导入完整配置备份（支持 dryRun 确认统计、merge / skip-existing 策略，同时兼容 ZIP 归档与 JSON 格式）。
 * 所有数据库写入统一包在单个 SQLite 事务内，避免中途报错导致半导入脏状态。
 */
export async function importConfigBackup(
  ctx: ControlPlaneContext,
  rawBundle: unknown,
  options: {
    dryRun?: boolean;
    strategy?: ConfigImportStrategy;
    scriptZips?: ReadonlyMap<string, Buffer>;
  } = {},
): Promise<ConfigBackupImportReport> {
  const dryRun = Boolean(options.dryRun);
  const strategy: ConfigImportStrategy =
    options.strategy === "skip-existing" ? "skip-existing" : "merge";

  if (!isPlainObject(rawBundle)) {
    throw new ValidationError("Backup payload must be a JSON object");
  }
  if (rawBundle.format !== CONFIG_BACKUP_FORMAT) {
    throw new ValidationError(`Unsupported backup format: expected "${CONFIG_BACKUP_FORMAT}"`);
  }
  if (rawBundle.schemaVersion !== CONFIG_BACKUP_SCHEMA_VERSION) {
    throw new ValidationError(
      `Unsupported backup schemaVersion: ${String(rawBundle.schemaVersion)}`,
    );
  }
  if (!isPlainObject(rawBundle.data)) {
    throw new ValidationError("Backup payload is missing valid data object");
  }

  const data = rawBundle.data;
  const warnings: string[] = [];
  const counts: ConfigBackupImportReport["counts"] = {
    devices: { created: 0, updated: 0, skipped: 0 },
    schedules: { created: 0, updated: 0, skipped: 0 },
    marketSources: { created: 0, updated: 0, skipped: 0 },
    notificationChannels: { created: 0, updated: 0, skipped: 0 },
    notificationRules: { created: 0, updated: 0, skipped: 0 },
    envVars: { created: 0, updated: 0, skipped: 0 },
    webhooks: { created: 0, updated: 0, skipped: 0 },
    cookieSyncSources: { created: 0, updated: 0, skipped: 0 },
    aiProviders: { created: 0, updated: 0, skipped: 0 },
    sshProfiles: { created: 0, updated: 0, skipped: 0 },
    scripts: { created: 0, updated: 0, skipped: 0 },
  };

  // ======================== Phase 1: 预检与规划（dryRun 与正式导入共用） ========================

  // 1. appConfig
  const appConfigPatch = isPlainObject(data.appConfig)
    ? (structuredClone(data.appConfig) as DeepPartialAppConfig)
    : null;
  const appliedAppConfig = Boolean(appConfigPatch) && strategy === "merge";

  // 2. devices
  interface PlannedDevice {
    deviceId: string;
    platform: DevicePlatform;
    name: string;
    transportAddr: string;
    hardwareSerial?: string;
    aliases: string[];
    enabled: boolean;
    prevTransportAddr?: string;
  }
  const plannedDevices: PlannedDevice[] = [];
  const rawDevices = Array.isArray(data.devices) ? data.devices : [];
  for (const item of rawDevices) {
    if (!isPlainObject(item)) continue;
    const deviceId = typeof item.deviceId === "string" ? item.deviceId.trim() : "";
    const transportAddr = typeof item.transportAddr === "string" ? item.transportAddr.trim() : "";
    const platform: DevicePlatform = item.platform === "ios" ? "ios" : "android";
    if (!deviceId || !transportAddr) {
      warnings.push("Skipped invalid device entry (missing deviceId or transportAddr)");
      counts.devices.skipped += 1;
      continue;
    }
    const existing = ctx.deviceRepo.getById(deviceId);
    if (existing && strategy === "skip-existing") {
      counts.devices.skipped += 1;
      continue;
    }
    if (existing) {
      counts.devices.updated += 1;
    } else {
      counts.devices.created += 1;
    }
    plannedDevices.push({
      deviceId,
      platform,
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : deviceId,
      transportAddr,
      hardwareSerial:
        typeof item.hardwareSerial === "string" && item.hardwareSerial.trim()
          ? item.hardwareSerial.trim()
          : undefined,
      aliases: Array.isArray(item.aliases)
        ? item.aliases.filter((a): a is string => typeof a === "string" && a.trim().length > 0)
        : [],
      enabled: typeof item.enabled === "boolean" ? item.enabled : true,
      prevTransportAddr: existing?.transportAddr,
    });
  }

  // 3. schedules（走与 REST / MCP 共用的严格校验）
  const existingScheduleMap = new Map(ctx.scheduleRepo.listSchedules().map((s) => [s.id, s]));
  const plannedSchedules: Array<{ normalized: ScheduleDefinition; prev?: ScheduleDefinition }> = [];
  const rawSchedules = Array.isArray(data.schedules) ? data.schedules : [];
  for (const item of rawSchedules) {
    if (!isPlainObject(item) || typeof item.id !== "string" || !item.id.trim()) {
      warnings.push("Skipped invalid schedule entry (missing id)");
      counts.schedules.skipped += 1;
      continue;
    }
    const id = item.id.trim();
    const prev = existingScheduleMap.get(id);
    if (prev && strategy === "skip-existing") {
      counts.schedules.skipped += 1;
      continue;
    }
    let normalized: ScheduleDefinition;
    try {
      normalized = normalizeAndValidateSchedule({ ...item, id }, prev);
    } catch (err) {
      warnings.push(
        `Skipped invalid schedule '${id}': ${err instanceof Error ? err.message : String(err)}`,
      );
      counts.schedules.skipped += 1;
      continue;
    }
    if (prev) {
      counts.schedules.updated += 1;
    } else {
      counts.schedules.created += 1;
    }
    plannedSchedules.push({ normalized, prev });
    existingScheduleMap.set(id, normalized);
  }

  // 4. marketSources
  const plannedSources: Array<{
    id: string;
    name: string;
    kind: "local" | "http";
    location: string;
    enabled: boolean;
  }> = [];
  const rawSources = Array.isArray(data.marketSources) ? data.marketSources : [];
  for (const item of rawSources) {
    const rawId =
      isPlainObject(item) && typeof item.id === "string"
        ? item.id
        : isPlainObject(item) && typeof item.sourceId === "string"
          ? item.sourceId
          : "";
    if (
      !isPlainObject(item) ||
      !rawId.trim() ||
      typeof item.location !== "string" ||
      !item.location.trim()
    ) {
      warnings.push("Skipped invalid market source entry");
      counts.marketSources.skipped += 1;
      continue;
    }
    const id = rawId.trim();
    const existing = ctx.marketSourceRepo.getById(id);
    if (existing && strategy === "skip-existing") {
      counts.marketSources.skipped += 1;
      continue;
    }
    if (existing) {
      counts.marketSources.updated += 1;
    } else {
      counts.marketSources.created += 1;
    }
    plannedSources.push({
      id,
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : id,
      kind: item.kind === "local" ? "local" : "http",
      location: item.location.trim(),
      enabled: typeof item.enabled === "boolean" ? item.enabled : true,
    });
  }

  // 5. notificationChannels
  const existingChannels = ctx.notificationRepo.listChannels();
  const existingChannelIds = new Set(existingChannels.map((ch) => ch.channelId));
  const rawChannels = Array.isArray(data.notificationChannels) ? data.notificationChannels : [];
  const existingWebPushChannelId = existingChannels.find((ch) => ch.type === "web_push")?.channelId;
  const webPushReplacedByOtherType =
    strategy !== "skip-existing" &&
    existingWebPushChannelId !== undefined &&
    rawChannels.some(
      (item) =>
        isPlainObject(item) &&
        typeof item.channelId === "string" &&
        item.channelId.trim() === existingWebPushChannelId &&
        typeof item.type === "string" &&
        item.type.trim() !== "" &&
        item.type.trim() !== "web_push",
    );
  let activeWebPushChannelId = webPushReplacedByOtherType ? undefined : existingWebPushChannelId;
  const plannedChannels: Array<Omit<NotificationChannelConfig, "updatedAt">> = [];
  for (const item of rawChannels) {
    if (
      !isPlainObject(item) ||
      typeof item.channelId !== "string" ||
      !item.channelId.trim() ||
      typeof item.type !== "string"
    ) {
      warnings.push("Skipped invalid notification channel entry");
      counts.notificationChannels.skipped += 1;
      continue;
    }
    const channelId = item.channelId.trim();
    const channelType = item.type.trim() as NotificationChannelConfig["type"];
    const exists = existingChannelIds.has(channelId);
    if (exists && strategy === "skip-existing") {
      counts.notificationChannels.skipped += 1;
      continue;
    }
    if (
      channelType === "web_push" &&
      activeWebPushChannelId &&
      activeWebPushChannelId !== channelId
    ) {
      warnings.push(
        `Skipped duplicate PWA Web Push channel '${channelId}' (already have '${activeWebPushChannelId}')`,
      );
      counts.notificationChannels.skipped += 1;
      continue;
    }
    if (channelType === "web_push") {
      activeWebPushChannelId = channelId;
    }
    if (exists) {
      counts.notificationChannels.updated += 1;
    } else {
      counts.notificationChannels.created += 1;
    }
    plannedChannels.push({
      channelId,
      type: channelType,
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : channelId,
      enabled: typeof item.enabled === "boolean" ? item.enabled : true,
      config: isPlainObject(item.config) ? item.config : {},
    });
  }

  // 6. notificationRules
  const existingRuleIds = new Set(ctx.notificationRuleRepo.list().map((r) => r.ruleId));
  const validNotificationEvents = new Set<string>(NOTIFICATION_EVENT_TYPES);
  const plannedRules: Array<Omit<NotificationRuleRecord, "updatedAt">> = [];
  const rawRules = Array.isArray(data.notificationRules) ? data.notificationRules : [];
  for (const item of rawRules) {
    if (!isPlainObject(item) || typeof item.ruleId !== "string" || !item.ruleId.trim()) {
      warnings.push("Skipped invalid notification rule entry");
      counts.notificationRules.skipped += 1;
      continue;
    }
    const ruleId = item.ruleId.trim();
    const exists = existingRuleIds.has(ruleId);
    if (exists && strategy === "skip-existing") {
      counts.notificationRules.skipped += 1;
      continue;
    }
    if (exists) {
      counts.notificationRules.updated += 1;
    } else {
      counts.notificationRules.created += 1;
    }
    const validMinSeverity =
      item.minSeverity === "info" ||
      item.minSeverity === "warn" ||
      item.minSeverity === "error" ||
      item.minSeverity === "critical"
        ? item.minSeverity
        : "info";
    plannedRules.push({
      ruleId,
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : ruleId,
      enabled: typeof item.enabled === "boolean" ? item.enabled : true,
      events: Array.isArray(item.events)
        ? item.events
            .filter((e): e is string => typeof e === "string")
            .map((e) => e.trim())
            .filter((e): e is NotificationEventType => validNotificationEvents.has(e))
        : [],
      minSeverity: validMinSeverity,
      targetIds: Array.isArray(item.targetIds)
        ? item.targetIds.filter((id): id is string => typeof id === "string")
        : [],
      channelIds: Array.isArray(item.channelIds)
        ? item.channelIds.filter((id): id is string => typeof id === "string")
        : [],
      cooldownSeconds: typeof item.cooldownSeconds === "number" ? item.cooldownSeconds : 60,
      ...(typeof item.quietStart === "string" ? { quietStart: item.quietStart } : {}),
      ...(typeof item.quietEnd === "string" ? { quietEnd: item.quietEnd } : {}),
      ...(typeof item.titleTemplate === "string" ? { titleTemplate: item.titleTemplate } : {}),
      ...(typeof item.bodyTemplate === "string" ? { bodyTemplate: item.bodyTemplate } : {}),
    });
  }

  // 7. envVars
  const existingEnvById = new Map(ctx.envRepo.list().map((v) => [v.id, v]));
  interface PlannedEnvVar {
    existingId?: string;
    id?: string;
    name: string;
    value: string;
    remark: string;
    tags: string[];
    enabled: boolean;
    sortOrder: number;
    status: EnvVarRecord["status"];
    statusMessage: string;
  }
  const plannedEnvVars: PlannedEnvVar[] = [];
  const rawEnvVars = Array.isArray(data.envVars) ? data.envVars : [];
  for (const item of rawEnvVars) {
    if (!isPlainObject(item) || typeof item.name !== "string" || !item.name.trim()) {
      warnings.push("Skipped invalid env var entry");
      counts.envVars.skipped += 1;
      continue;
    }
    const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : undefined;
    const existing = id ? existingEnvById.get(id) : undefined;
    if (existing && strategy === "skip-existing") {
      counts.envVars.skipped += 1;
      continue;
    }
    if (existing) {
      counts.envVars.updated += 1;
    } else {
      counts.envVars.created += 1;
    }
    plannedEnvVars.push({
      existingId: existing?.id,
      id,
      name: item.name.trim(),
      value: typeof item.value === "string" ? item.value : "",
      remark: typeof item.remark === "string" ? item.remark : "",
      tags: Array.isArray(item.tags)
        ? item.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
        : [],
      enabled: typeof item.enabled === "boolean" ? item.enabled : true,
      sortOrder: typeof item.sortOrder === "number" ? item.sortOrder : 0,
      status: item.status === "expired" || item.status === "invalid" ? item.status : "active",
      statusMessage: typeof item.statusMessage === "string" ? item.statusMessage : "",
    });
  }

  // 8. webhooks
  const plannedWebhooks: Array<Parameters<ControlPlaneContext["webhookRepo"]["upsert"]>[0]> = [];
  const plannedWebhookSecrets = new Set<string>();
  const rawWebhooks = Array.isArray(data.webhooks) ? data.webhooks : [];
  for (const item of rawWebhooks) {
    if (
      !isPlainObject(item) ||
      typeof item.webhookId !== "string" ||
      !item.webhookId.trim() ||
      typeof item.secret !== "string" ||
      !item.secret.trim()
    ) {
      warnings.push("Skipped invalid webhook entry");
      counts.webhooks.skipped += 1;
      continue;
    }
    const webhookId = item.webhookId.trim();
    const secret = item.secret.trim();
    const existing = ctx.webhookRepo.getById(webhookId);
    if (existing && strategy === "skip-existing") {
      counts.webhooks.skipped += 1;
      continue;
    }
    const secretOwner = ctx.webhookRepo.getBySecret(secret);
    if ((secretOwner && secretOwner.webhookId !== webhookId) || plannedWebhookSecrets.has(secret)) {
      warnings.push(`Skipped webhook '${webhookId}': duplicate secret`);
      counts.webhooks.skipped += 1;
      continue;
    }
    plannedWebhookSecrets.add(secret);
    if (existing) {
      counts.webhooks.updated += 1;
    } else {
      counts.webhooks.created += 1;
    }
    const rawResponseMode = normalizeWebhookResponseMode(item.responseMode);
    const responseTemplate =
      typeof item.responseTemplate === "string" && item.responseTemplate.trim()
        ? item.responseTemplate.trim()
        : undefined;
    const responseMode =
      rawResponseMode === "template" && !responseTemplate ? "standard" : rawResponseMode;
    plannedWebhooks.push({
      webhookId,
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : webhookId,
      secret: item.secret.trim(),
      actionKind: item.actionKind === "schedule" ? "schedule" : "script",
      targetKind: item.targetKind === "headless" ? "headless" : "device",
      targetId: typeof item.targetId === "string" ? item.targetId : "",
      scriptId: typeof item.scriptId === "string" ? item.scriptId : undefined,
      entryId: typeof item.entryId === "string" ? item.entryId : undefined,
      scheduleId: typeof item.scheduleId === "string" ? item.scheduleId : undefined,
      defaultParams: isPlainObject(item.defaultParams) ? item.defaultParams : {},
      paramMapping: normalizeWebhookParamMapping(item.paramMapping),
      defaultWaitSec: normalizeWebhookWaitSec(item.defaultWaitSec),
      responseMode,
      responseTemplate: responseTemplate ?? null,
      enabled: typeof item.enabled === "boolean" ? item.enabled : true,
    });
  }

  // 8b. cookieSyncSources
  const plannedCookieSyncSources: Array<
    Parameters<ControlPlaneContext["cookieSyncRepo"]["upsert"]>[0]
  > = [];
  const plannedIngestKeys = new Set<string>();
  const rawCookieSyncSources = Array.isArray(data.cookieSyncSources) ? data.cookieSyncSources : [];
  for (const item of rawCookieSyncSources) {
    if (
      !isPlainObject(item) ||
      typeof item.sourceId !== "string" ||
      !item.sourceId.trim() ||
      typeof item.ingestKey !== "string" ||
      !item.ingestKey.trim() ||
      typeof item.uuid !== "string" ||
      !item.uuid.trim() ||
      typeof item.password !== "string" ||
      !item.password.trim()
    ) {
      warnings.push("Skipped invalid cookie sync source entry");
      counts.cookieSyncSources.skipped += 1;
      continue;
    }
    const sourceId = item.sourceId.trim();
    const ingestKey = item.ingestKey.trim();
    const existing = ctx.cookieSyncRepo.getById(sourceId);
    if (existing && strategy === "skip-existing") {
      counts.cookieSyncSources.skipped += 1;
      continue;
    }
    const keyOwner = ctx.cookieSyncRepo.getByIngestKey(ingestKey);
    if ((keyOwner && keyOwner.sourceId !== sourceId) || plannedIngestKeys.has(ingestKey)) {
      warnings.push(`Skipped cookie sync source '${sourceId}': duplicate ingestKey`);
      counts.cookieSyncSources.skipped += 1;
      continue;
    }
    const mode: CookieSyncMode = item.mode === "pull" ? "pull" : "push";
    let remoteUrl: string | undefined;
    if (mode === "pull") {
      const rawRemote = typeof item.remoteUrl === "string" ? item.remoteUrl.trim() : "";
      if (!rawRemote) {
        warnings.push(`Skipped pull-mode cookie sync source '${sourceId}': missing remoteUrl`);
        counts.cookieSyncSources.skipped += 1;
        continue;
      }
      try {
        remoteUrl = normalizeRemoteCookieCloudUrl(rawRemote);
      } catch (err) {
        warnings.push(
          `Skipped pull-mode cookie sync source '${sourceId}': ${err instanceof Error ? err.message : "invalid remoteUrl"}`,
        );
        counts.cookieSyncSources.skipped += 1;
        continue;
      }
    }
    plannedIngestKeys.add(ingestKey);
    if (existing) {
      counts.cookieSyncSources.updated += 1;
    } else {
      counts.cookieSyncSources.created += 1;
    }
    plannedCookieSyncSources.push({
      sourceId,
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : sourceId,
      mode,
      ingestKey,
      ...(remoteUrl ? { remoteUrl } : {}),
      pollIntervalMin: normalizeCookieSyncPollInterval(item.pollIntervalMin),
      uuid: item.uuid.trim(),
      password: item.password.trim(),
      enabled: typeof item.enabled === "boolean" ? item.enabled : true,
      rules: normalizeCookieSyncRules(item.rules),
    });
  }

  // 8c. aiProviders & aiRouting
  const plannedAiProviders: BackupAiProviderItem[] = [];
  const rawAiProviders = Array.isArray(data.aiProviders) ? data.aiProviders : [];
  for (const item of rawAiProviders) {
    if (
      !isPlainObject(item) ||
      typeof item.providerId !== "string" ||
      !item.providerId.trim() ||
      typeof item.baseUrl !== "string" ||
      !item.baseUrl.trim() ||
      !Array.isArray(item.models)
    ) {
      warnings.push("Skipped invalid AI provider entry");
      counts.aiProviders.skipped += 1;
      continue;
    }
    const providerId = item.providerId.trim();
    let normalizedBaseUrl: string;
    try {
      normalizedBaseUrl = assertAiBaseUrl(item.baseUrl);
    } catch (err) {
      warnings.push(
        `Skipped AI provider '${providerId}': ${err instanceof Error ? err.message : "invalid baseUrl"}`,
      );
      counts.aiProviders.skipped += 1;
      continue;
    }
    const normalizedModels: AiProviderModel[] = [];
    const seenModelIds = new Set<string>();
    for (const rawModel of item.models) {
      if (
        !isPlainObject(rawModel) ||
        typeof rawModel.model !== "string" ||
        !rawModel.model.trim()
      ) {
        continue;
      }
      const modelName = rawModel.model.trim();
      const id =
        typeof rawModel.id === "string" && rawModel.id.trim()
          ? rawModel.id.trim()
          : makeAiModelEntryId(providerId, modelName);
      if (seenModelIds.has(id)) continue;
      seenModelIds.add(id);
      const tier: AiTier =
        typeof rawModel.tier === "string" && (AI_TIERS as readonly string[]).includes(rawModel.tier)
          ? (rawModel.tier as AiTier)
          : "balanced";
      const reasoningMode: AiReasoningMode =
        typeof rawModel.reasoningMode === "string" &&
        (AI_REASONING_MODES as readonly string[]).includes(rawModel.reasoningMode)
          ? (rawModel.reasoningMode as AiReasoningMode)
          : "auto";
      normalizedModels.push({
        id,
        model: modelName,
        ...(typeof rawModel.label === "string" && rawModel.label.trim()
          ? { label: rawModel.label.trim() }
          : {}),
        supportsVision: Boolean(rawModel.supportsVision),
        tier,
        reasoningMode,
        priority:
          typeof rawModel.priority === "number" && Number.isFinite(rawModel.priority)
            ? rawModel.priority
            : 100,
        ...(typeof rawModel.maxTokens === "number" && Number.isFinite(rawModel.maxTokens)
          ? { maxTokens: rawModel.maxTokens }
          : {}),
        enabled: typeof rawModel.enabled === "boolean" ? rawModel.enabled : true,
      });
    }
    if (normalizedModels.length === 0) {
      warnings.push(`Skipped AI provider '${providerId}': no valid models`);
      counts.aiProviders.skipped += 1;
      continue;
    }
    const existing = ctx.aiProviderRepo.getById(providerId);
    if (existing && strategy === "skip-existing") {
      counts.aiProviders.skipped += 1;
      continue;
    }
    if (existing) {
      counts.aiProviders.updated += 1;
    } else {
      counts.aiProviders.created += 1;
    }
    plannedAiProviders.push({
      providerId,
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : providerId,
      baseUrl: normalizedBaseUrl,
      apiKey: typeof item.apiKey === "string" ? item.apiKey : "",
      timeoutMs:
        typeof item.timeoutMs === "number" && Number.isFinite(item.timeoutMs)
          ? item.timeoutMs
          : 30_000,
      enabled: typeof item.enabled === "boolean" ? item.enabled : true,
      models: normalizedModels,
    });
  }
  const plannedAiRouting: Partial<AiRoutingConfig> | null =
    isPlainObject(data.aiRouting) && strategy === "merge"
      ? {
          ...(Array.isArray(data.aiRouting.defaultTextModelIds)
            ? {
                defaultTextModelIds: data.aiRouting.defaultTextModelIds.filter(
                  (id): id is string => typeof id === "string" && id.trim().length > 0,
                ),
              }
            : {}),
          ...(Array.isArray(data.aiRouting.defaultVisionModelIds)
            ? {
                defaultVisionModelIds: data.aiRouting.defaultVisionModelIds.filter(
                  (id): id is string => typeof id === "string" && id.trim().length > 0,
                ),
              }
            : {}),
          ...(typeof data.aiRouting.enableFallback === "boolean"
            ? { enableFallback: data.aiRouting.enableFallback }
            : {}),
          ...(typeof data.aiRouting.maxCallsPerRun === "number"
            ? { maxCallsPerRun: data.aiRouting.maxCallsPerRun }
            : {}),
          ...(typeof data.aiRouting.defaultTimeoutMs === "number"
            ? { defaultTimeoutMs: data.aiRouting.defaultTimeoutMs }
            : {}),
        }
      : null;

  // 8d. sshProfiles
  const plannedSshProfiles: BackupSshProfileItem[] = [];
  const plannedSshNames = new Set<string>();
  const rawSshProfiles = Array.isArray(data.sshProfiles) ? data.sshProfiles : [];
  for (const item of rawSshProfiles) {
    if (
      !isPlainObject(item) ||
      typeof item.profileId !== "string" ||
      !item.profileId.trim() ||
      typeof item.name !== "string" ||
      !item.name.trim() ||
      typeof item.host !== "string" ||
      !item.host.trim() ||
      typeof item.username !== "string" ||
      !item.username.trim() ||
      typeof item.secret !== "string" ||
      !item.secret
    ) {
      warnings.push("Skipped invalid SSH profile entry");
      counts.sshProfiles.skipped += 1;
      continue;
    }
    const profileId = item.profileId.trim();
    const name = item.name.trim();
    const existing = ctx.sshProfileRepo.getById(profileId);
    if (existing && strategy === "skip-existing") {
      counts.sshProfiles.skipped += 1;
      continue;
    }
    const nameOwner = ctx.sshProfileRepo.getByName(name);
    if ((nameOwner && nameOwner.profileId !== profileId) || plannedSshNames.has(name)) {
      warnings.push(`Skipped SSH profile '${profileId}': duplicate name '${name}'`);
      counts.sshProfiles.skipped += 1;
      continue;
    }
    plannedSshNames.add(name);
    const authType: SshAuthType =
      typeof item.authType === "string" &&
      (SSH_AUTH_TYPES as readonly string[]).includes(item.authType)
        ? (item.authType as SshAuthType)
        : "privateKey";
    const accessMode: SshAccessMode =
      typeof item.accessMode === "string" &&
      (SSH_ACCESS_MODES as readonly string[]).includes(item.accessMode)
        ? (item.accessMode as SshAccessMode)
        : "all";
    const port =
      typeof item.port === "number" &&
      Number.isInteger(item.port) &&
      item.port >= 1 &&
      item.port <= 65535
        ? item.port
        : DEFAULT_SSH_PORT;
    const defaultTimeoutMs =
      typeof item.defaultTimeoutMs === "number" && Number.isFinite(item.defaultTimeoutMs)
        ? Math.max(
            MIN_SSH_TIMEOUT_MS,
            Math.min(MAX_SSH_TIMEOUT_MS, Math.floor(item.defaultTimeoutMs)),
          )
        : DEFAULT_SSH_TIMEOUT_MS;
    if (existing) {
      counts.sshProfiles.updated += 1;
    } else {
      counts.sshProfiles.created += 1;
    }
    plannedSshProfiles.push({
      profileId,
      name,
      host: item.host.trim(),
      port,
      username: item.username.trim(),
      authType,
      secret: item.secret,
      ...(typeof item.passphrase === "string" && item.passphrase
        ? { passphrase: item.passphrase }
        : {}),
      ...(typeof item.hostKeyFingerprint === "string" && item.hostKeyFingerprint.trim()
        ? { hostKeyFingerprint: item.hostKeyFingerprint.trim() }
        : {}),
      defaultTimeoutMs,
      accessMode,
      allowedScripts: Array.isArray(item.allowedScripts)
        ? item.allowedScripts.filter(
            (s): s is string => typeof s === "string" && s.trim().length > 0,
          )
        : [],
      ...(typeof item.remark === "string" && item.remark.trim()
        ? { remark: item.remark.trim() }
        : {}),
      enabled: typeof item.enabled === "boolean" ? item.enabled : true,
    });
  }

  // 9. scripts（前置校验脚本 ZIP 内 manifest.id 与 backup scriptId 一致）
  interface PlannedScript {
    scriptId: string;
    zipBuf: Buffer;
    manifestVersion: string;
    enabled: boolean;
    targetBindings?: string[];
    entryEnabled?: Record<string, boolean>;
    savedParams?: Record<string, Record<string, unknown>>;
    envBindings?: Record<string, BackupScriptEnvBinding>;
  }
  const plannedScripts: PlannedScript[] = [];
  const rawScripts = Array.isArray(data.scripts) ? data.scripts : [];
  for (const item of rawScripts) {
    if (
      !isPlainObject(item) ||
      typeof item.scriptId !== "string" ||
      !item.scriptId.trim() ||
      typeof item.zipFile !== "string" ||
      !item.zipFile.trim()
    ) {
      warnings.push("Skipped invalid script entry");
      counts.scripts.skipped += 1;
      continue;
    }
    const zipBuf = options.scriptZips?.get(item.zipFile);
    if (!zipBuf) {
      warnings.push(`Skipped script '${item.scriptId.trim()}': missing archive '${item.zipFile}'`);
      counts.scripts.skipped += 1;
      continue;
    }
    const scriptId = item.scriptId.trim();
    const existing = ctx.scriptRepo.getById(scriptId);
    if (existing && strategy === "skip-existing") {
      counts.scripts.skipped += 1;
      continue;
    }
    const manifestMeta = await readManifestMetaFromScriptZip(zipBuf, readCurrentAppVersion());
    if (!manifestMeta.compatible) {
      warnings.push(
        `Skipped script '${scriptId}'${manifestMeta.version ? ` (v${manifestMeta.version})` : ""}: requires Pilotlight >= ${manifestMeta.requiredPilotVersion}, current version is ${manifestMeta.currentPilotVersion}`,
      );
      counts.scripts.skipped += 1;
      continue;
    }
    if (manifestMeta.id !== scriptId) {
      throw new ValidationError(
        `Script archive '${item.zipFile}' manifest.id '${manifestMeta.id}' does not match backup scriptId '${scriptId}'`,
      );
    }
    if (existing) {
      counts.scripts.updated += 1;
    } else {
      counts.scripts.created += 1;
    }
    const targetBindings = Array.isArray(item.targetBindings)
      ? item.targetBindings.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      : undefined;
    const entryEnabled: Record<string, boolean> | undefined = isPlainObject(item.entryEnabled)
      ? Object.fromEntries(
          Object.entries(item.entryEnabled).filter(
            (pair): pair is [string, boolean] => typeof pair[1] === "boolean",
          ),
        )
      : undefined;
    const savedParams: Record<string, Record<string, unknown>> | undefined = isPlainObject(
      item.savedParams,
    )
      ? Object.fromEntries(
          Object.entries(item.savedParams).filter(
            (pair): pair is [string, Record<string, unknown>] => isPlainObject(pair[1]),
          ),
        )
      : undefined;
    const envBindings: Record<string, BackupScriptEnvBinding> | undefined = isPlainObject(
      item.envBindings,
    )
      ? Object.fromEntries(
          Object.entries(item.envBindings)
            .filter(
              (pair): pair is [string, Record<string, unknown>] =>
                Boolean(pair[0].trim()) &&
                isPlainObject(pair[1]) &&
                typeof pair[1].targetName === "string" &&
                pair[1].targetName.trim().length > 0,
            )
            .map(([slot, val]) => [
              slot.trim(),
              {
                targetName: String(val.targetName).trim(),
                ...(typeof val.targetEnvId === "string" && val.targetEnvId.trim()
                  ? { targetEnvId: val.targetEnvId.trim() }
                  : {}),
                ...(typeof val.targetRemark === "string" && val.targetRemark.trim()
                  ? { targetRemark: val.targetRemark.trim() }
                  : {}),
              },
            ]),
        )
      : undefined;
    plannedScripts.push({
      scriptId,
      zipBuf,
      manifestVersion: manifestMeta.version,
      enabled: typeof item.enabled === "boolean" ? item.enabled : true,
      targetBindings,
      entryEnabled,
      savedParams,
      ...(envBindings && Object.keys(envBindings).length > 0 ? { envBindings } : {}),
    });
  }

  if (dryRun) {
    return {
      dryRun,
      strategy,
      appliedAppConfig,
      counts,
      warnings,
    };
  }

  // ======================== Phase 2 + 3: 磁盘暂存 + 单事务提交（失败回滚） ========================
  type InstalledScript = Awaited<ReturnType<ControlPlaneContext["scriptInstaller"]["installZip"]>>;
  const stagedScripts: Array<{
    plan: PlannedScript;
    installed: InstalledScript;
    entrySource: string;
    existedBefore: boolean;
  }> = [];

  let prevConfig: AppConfig | undefined;
  let savedConfig: AppConfig | undefined;
  const deviceEffects: Array<{
    deviceId: string;
    prevTransportAddr?: string;
    saved: ReturnType<ControlPlaneContext["deviceRepo"]["upsert"]>;
  }> = [];

  try {
    // Phase 2: 先将脚本 ZIP 解包并构建至磁盘（不激活 active.json），便于事务失败时干净卸载
    for (const plan of plannedScripts) {
      const existedBefore = Boolean(
        await ctx.scriptInstaller.getVersion(plan.scriptId, plan.manifestVersion),
      );
      const installed = await ctx.scriptInstaller.installZip(plan.zipBuf, { activate: false });
      const entrySource = readEntrySource(installed.installDir, installed.manifest.entry);
      stagedScripts.push({ plan, installed, entrySource, existedBefore });
    }

    // Phase 3: 所有 SQLite 写入包在同一个事务内，任何错误均整批回滚
    ctx.db.withTransaction(() => {
      if (appliedAppConfig && appConfigPatch) {
        prevConfig = ctx.configRepo.getConfig();
        savedConfig = ctx.configRepo.saveConfig(appConfigPatch);
      }

      for (const dev of plannedDevices) {
        const saved = ctx.deviceRepo.upsert({
          deviceId: dev.deviceId,
          platform: dev.platform,
          name: dev.name,
          transportAddr: dev.transportAddr,
          hardwareSerial: dev.hardwareSerial,
          aliases: dev.aliases,
          enabled: dev.enabled,
        });
        deviceEffects.push({
          deviceId: dev.deviceId,
          prevTransportAddr: dev.prevTransportAddr,
          saved,
        });
      }

      for (const sched of plannedSchedules) {
        const saved = ctx.scheduleRepo.upsertSchedule(sched.normalized);
        if (sched.prev && shouldResetNextFire(sched.prev, saved)) {
          ctx.scheduleRepo.resetNextFireForSchedule(
            saved.id,
            saved.targetKind === "headless" ? [DEFAULT_HEADLESS_POOL_ID] : saved.targetIds,
            saved.targetKind === "headless" ? undefined : [DEFAULT_HEADLESS_POOL_ID],
          );
        }
      }

      for (const src of plannedSources) {
        ctx.marketSourceRepo.upsert(src);
      }

      for (const ch of plannedChannels) {
        ctx.notificationRepo.upsertChannel(ch);
      }

      for (const rule of plannedRules) {
        ctx.notificationRuleRepo.upsert(rule);
      }

      for (const envItem of plannedEnvVars) {
        if (envItem.existingId) {
          ctx.envRepo.update(envItem.existingId, {
            name: envItem.name,
            value: envItem.value,
            remark: envItem.remark,
            tags: envItem.tags,
            enabled: envItem.enabled,
            sortOrder: envItem.sortOrder,
            status: envItem.status,
            statusMessage: envItem.statusMessage,
          });
        } else {
          ctx.envRepo.create({
            ...(envItem.id ? { id: envItem.id } : {}),
            name: envItem.name,
            value: envItem.value,
            remark: envItem.remark,
            tags: envItem.tags,
            enabled: envItem.enabled,
            sortOrder: envItem.sortOrder,
            status: envItem.status,
            statusMessage: envItem.statusMessage,
          });
        }
      }

      for (const wh of plannedWebhooks) {
        ctx.webhookRepo.upsert(wh);
      }

      for (const cc of plannedCookieSyncSources) {
        ctx.cookieSyncRepo.upsert(cc);
        ctx.cookieSyncPullScheduler.clearSourceState(cc.sourceId);
      }

      for (const ai of plannedAiProviders) {
        ctx.aiProviderRepo.upsert(ai);
      }
      if (plannedAiRouting) {
        ctx.aiProviderRepo.saveRoutingConfig(plannedAiRouting);
      }

      for (const ssh of plannedSshProfiles) {
        ctx.sshProfileRepo.upsert(ssh);
      }

      for (const staged of stagedScripts) {
        syncInstalledVersionToRepos(ctx, staged.installed, staged.entrySource, staged.plan.enabled);
        if (staged.plan.targetBindings) {
          ctx.scriptMetaRepo.setTargetBindings(staged.installed.id, staged.plan.targetBindings);
        }
        if (staged.plan.entryEnabled) {
          for (const [entryId, en] of Object.entries(staged.plan.entryEnabled)) {
            ctx.scriptMetaRepo.setEntryEnabled(staged.installed.id, entryId, en);
          }
        }
        if (staged.plan.savedParams) {
          for (const [entryKey, paramsVal] of Object.entries(staged.plan.savedParams)) {
            ctx.scriptMetaRepo.setSavedParams(
              staged.installed.id,
              paramsVal,
              entryKey === "__default__" ? undefined : entryKey,
            );
          }
        }
        if (staged.plan.envBindings) {
          const resolvedBindings: Record<string, { targetName: string; targetEnvId?: string }> = {};
          for (const [slotName, binding] of Object.entries(staged.plan.envBindings)) {
            if (binding.targetEnvId) {
              const byId = ctx.envRepo.getById(binding.targetEnvId);
              if (byId) {
                resolvedBindings[slotName] = { targetName: byId.name, targetEnvId: byId.id };
                continue;
              }
              if (binding.targetRemark !== undefined) {
                const byRemark = ctx.envRepo
                  .listByName(binding.targetName)
                  .find((e) => e.remark === binding.targetRemark);
                if (byRemark) {
                  resolvedBindings[slotName] = {
                    targetName: byRemark.name,
                    targetEnvId: byRemark.id,
                  };
                  continue;
                }
              }
            }
            resolvedBindings[slotName] = { targetName: binding.targetName };
          }
          ctx.scriptMetaRepo.setEnvBindings(staged.installed.id, resolvedBindings);
        }
      }
    });
  } catch (err) {
    // 清理本次新写入磁盘但事务回滚的脚本版本目录
    for (const staged of stagedScripts) {
      if (!staged.existedBefore) {
        await ctx.scriptInstaller
          .uninstallVersion(staged.installed.id, staged.installed.version)
          .catch(() => undefined);
      }
    }
    throw err;
  }

  // ======================== Phase 4: 事务提交后的磁盘激活与运行时副作用 ========================
  for (const staged of stagedScripts) {
    try {
      await ctx.scriptInstaller.activateVersion(staged.installed.id, staged.installed.version);
      await pruneOldScriptVersions(ctx, staged.installed.id);
    } catch (err) {
      warnings.push(
        `Failed to activate script '${staged.installed.id}@${staged.installed.version}' on disk: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  if (prevConfig && savedConfig) {
    await ctx.applyConfigUpdate(prevConfig, savedConfig);
  }

  if (ctx.deviceModule) {
    for (const eff of deviceEffects) {
      if (eff.prevTransportAddr && eff.saved.transportAddr !== eff.prevTransportAddr) {
        ctx.deviceModule.clearDeviceConnectionState(eff.deviceId);
      }
      if (eff.saved.enabled && eff.saved.platform === "android") {
        ctx.deviceModule.getPolicy(eff.saved.deviceId).evaluate();
      } else {
        ctx.deviceModule.disposePolicy(eff.saved.deviceId);
      }
    }
  }

  return {
    dryRun,
    strategy,
    appliedAppConfig,
    counts,
    warnings,
  };
}
