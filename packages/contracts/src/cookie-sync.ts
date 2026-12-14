import { ValidationError } from "./errors.js";

export const COOKIE_SYNC_MODES = ["push", "pull"] as const;
export type CookieSyncMode = (typeof COOKIE_SYNC_MODES)[number];

export const COOKIE_SYNC_SOURCE_TYPES = ["cookie", "localStorage"] as const;
export type CookieSyncSourceType = (typeof COOKIE_SYNC_SOURCE_TYPES)[number];

export const COOKIE_SYNC_VALUE_MODES = ["pair", "raw"] as const;
export type CookieSyncValueMode = (typeof COOKIE_SYNC_VALUE_MODES)[number];

export const COOKIE_SYNC_TRIGGER_MODES = ["none", "on_recovery", "on_change"] as const;
export type CookieSyncTriggerMode = (typeof COOKIE_SYNC_TRIGGER_MODES)[number];

export const MAX_COOKIE_SYNC_RULES = 100;
export const MAX_COOKIE_SYNC_KEYS_PER_RULE = 100;
export const MAX_COOKIE_SYNC_DOMAINS_PER_RULE = 20;
export const DEFAULT_COOKIE_SYNC_POLL_INTERVAL_MIN = 30;
export const MIN_COOKIE_SYNC_POLL_INTERVAL_MIN = 5;
export const MAX_COOKIE_SYNC_POLL_INTERVAL_MIN = 1440;
export const COOKIE_SYNC_CAPTURE_TTL_MS = 120_000;
export const COOKIE_SYNC_CAPTURE_RESULT_TTL_MS = 300_000;

const VALID_ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const VALID_DOMAIN_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

export interface CookieSyncRule {
  id: string;
  enabled: boolean;
  /** 匹配的域名列表（支持备用镜像域或跨主域合并提取，顺序即优先级）。 */
  domains: string[];
  sourceType: CookieSyncSourceType;
  keys: string[];
  /** 当配置了字段白名单 `keys` 时，是否要求所有白名单字段全部存在才覆盖写入（默认 true，防残缺覆盖）。 */
  requireAllKeys: boolean;
  valueMode: CookieSyncValueMode;
  envName: string;
  envRemark: string;
  envTags: string[];
  triggerMode: CookieSyncTriggerMode;
  triggerScriptId?: string;
  triggerEntryId?: string;
}

export interface CookieSyncLastStats {
  updated: number;
  unchanged: number;
  skipped: number;
  triggered: number;
  domainCount: number;
  errorCode?: string;
}

export interface CookieSyncSource {
  sourceId: string;
  name: string;
  /** `push`: Pilotlight 兼任单向接收端；`pull`: 订阅已有 CookieCloud 服务器定期/按需拉取。 */
  mode: CookieSyncMode;
  ingestKey: string;
  /** Pull 模式下的远端 CookieCloud 服务器地址（如 `https://ccc.ft07.com` 或局域网地址）。 */
  remoteUrl?: string;
  /** Pull 模式下的自动拉取间隔（分钟）；`0` 表示仅手动/失效按需拉取，合法范围 `0` 或 `5..1440`。 */
  pollIntervalMin: number;
  uuid: string;
  password: string;
  enabled: boolean;
  rules: CookieSyncRule[];
  syncCount: number;
  lastSyncAt?: number;
  lastSyncStatus?: "ok" | "error";
  lastSyncMessage?: string;
  lastSyncStats?: CookieSyncLastStats;
  createdAt: number;
  updatedAt: number;
}

export function normalizeCookieSyncPollInterval(raw: unknown): number {
  if (raw === undefined || raw === null || raw === "") {
    return DEFAULT_COOKIE_SYNC_POLL_INTERVAL_MIN;
  }
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(
    MAX_COOKIE_SYNC_POLL_INTERVAL_MIN,
    Math.max(MIN_COOKIE_SYNC_POLL_INTERVAL_MIN, n),
  );
}

export function validateCookieSyncPollInterval(raw: unknown): number {
  if (raw === undefined || raw === null) {
    return DEFAULT_COOKIE_SYNC_POLL_INTERVAL_MIN;
  }
  if (typeof raw !== "number" || !Number.isFinite(raw) || !Number.isInteger(raw)) {
    throw new ValidationError("pollIntervalMin must be an integer");
  }
  if (raw === 0) return 0;
  if (raw < MIN_COOKIE_SYNC_POLL_INTERVAL_MIN || raw > MAX_COOKIE_SYNC_POLL_INTERVAL_MIN) {
    throw new ValidationError(
      `pollIntervalMin must be 0 (manual only) or between ${MIN_COOKIE_SYNC_POLL_INTERVAL_MIN} and ${MAX_COOKIE_SYNC_POLL_INTERVAL_MIN} minutes`,
    );
  }
  return raw;
}

export interface CookieSyncCapturedDomain {
  domain: string;
  cookieKeys: string[];
  localStorageKeys: string[];
}

export interface CookieSyncCaptureState {
  status: "idle" | "listening" | "captured";
  expiresAt?: number;
  capturedAt?: number;
  domains?: CookieSyncCapturedDomain[];
  totalDomainCount?: number;
}

/**
 * 规范化单个域名：兼容用户粘贴完整 URL（如 `https://sub.example.com/path`）或带前导点（`.example.com`），
 * 统一提取纯小写主机名。
 */
export function normalizeCookieSyncDomain(raw: string): string {
  let s = raw.trim().toLowerCase();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) {
    try {
      s = new URL(s).hostname.toLowerCase();
    } catch {
      return "";
    }
  } else {
    s = s.split("/")[0]?.split("?")[0]?.split("#")[0] ?? "";
    const colonIdx = s.indexOf(":");
    if (colonIdx !== -1) {
      s = s.slice(0, colonIdx);
    }
  }
  s = s.replace(/^\.+|\.+$/g, "");
  return s;
}

/**
 * 解析多域名输入（支持数组或逗号/分号/空白分隔字符串），归一化并去重保序。
 */
export function normalizeCookieSyncDomains(rawDomains: unknown): string[] {
  const tokens: string[] = [];
  if (Array.isArray(rawDomains)) {
    for (const entry of rawDomains) {
      if (typeof entry === "string") {
        tokens.push(...entry.split(/[,，;\s]+/));
      }
    }
  } else if (typeof rawDomains === "string") {
    tokens.push(...rawDomains.split(/[,，;\s]+/));
  }

  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of tokens) {
    const d = normalizeCookieSyncDomain(token);
    if (!d || seen.has(d)) continue;
    seen.add(d);
    out.push(d);
    if (out.length >= MAX_COOKIE_SYNC_DOMAINS_PER_RULE) break;
  }
  return out;
}

function normalizeStringList(raw: unknown, maxItems: number): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const val = String(item ?? "").trim();
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * 宽容归一化（用于从数据库历史 JSON 读取，不抛出异常）。
 */
export function normalizeCookieSyncRules(raw: unknown): CookieSyncRule[] {
  if (!Array.isArray(raw)) return [];
  const out: CookieSyncRule[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < raw.length && out.length < MAX_COOKIE_SYNC_RULES; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const domains = normalizeCookieSyncDomains(obj.domains);
    const envName = String(obj.envName ?? "").trim();
    if (domains.length === 0 || !envName) continue;
    let id = String(obj.id ?? "").trim() || `rule_${i + 1}`;
    while (seenIds.has(id)) {
      id = `${id}_${out.length + 1}`;
    }
    seenIds.add(id);
    const sourceType: CookieSyncSourceType =
      obj.sourceType === "localStorage" ? "localStorage" : "cookie";
    const valueMode: CookieSyncValueMode = obj.valueMode === "raw" ? "raw" : "pair";
    const triggerMode: CookieSyncTriggerMode =
      obj.triggerMode === "on_recovery" || obj.triggerMode === "on_change"
        ? obj.triggerMode
        : "none";
    const triggerScriptId =
      typeof obj.triggerScriptId === "string" && obj.triggerScriptId.trim()
        ? obj.triggerScriptId.trim()
        : undefined;
    const triggerEntryId =
      typeof obj.triggerEntryId === "string" && obj.triggerEntryId.trim()
        ? obj.triggerEntryId.trim()
        : undefined;
    out.push({
      id,
      enabled: obj.enabled !== false,
      domains,
      sourceType,
      keys: normalizeStringList(obj.keys, MAX_COOKIE_SYNC_KEYS_PER_RULE),
      requireAllKeys: obj.requireAllKeys !== false,
      valueMode,
      envName,
      envRemark: typeof obj.envRemark === "string" ? obj.envRemark.trim() : "",
      envTags: normalizeStringList(obj.envTags, 20),
      triggerMode: triggerScriptId ? triggerMode : "none",
      ...(triggerScriptId ? { triggerScriptId } : {}),
      ...(triggerScriptId && triggerEntryId ? { triggerEntryId } : {}),
    });
  }
  return out;
}

/**
 * 严格校验管理端提交的同步规则数组。
 */
export function validateCookieSyncRules(raw: unknown): CookieSyncRule[] {
  if (!Array.isArray(raw)) {
    throw new ValidationError("rules must be an array");
  }
  if (raw.length > MAX_COOKIE_SYNC_RULES) {
    throw new ValidationError(`At most ${MAX_COOKIE_SYNC_RULES} cookie sync rules are allowed`);
  }
  const out: CookieSyncRule[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ValidationError(`rules[${i}] must be an object`);
    }
    const obj = item as Record<string, unknown>;
    if (!Array.isArray(obj.domains)) {
      throw new ValidationError(`rules[${i}].domains must be a non-empty array of strings`);
    }
    const rawTokens: string[] = [];
    for (const entry of obj.domains) {
      if (typeof entry !== "string") {
        throw new ValidationError(`rules[${i}].domains must contain only strings`);
      }
      rawTokens.push(...entry.split(/[,，;\s]+/).filter(Boolean));
    }
    if (rawTokens.length === 0) {
      throw new ValidationError(`rules[${i}].domains must contain at least one domain`);
    }
    if (rawTokens.length > MAX_COOKIE_SYNC_DOMAINS_PER_RULE) {
      throw new ValidationError(
        `rules[${i}].domains supports at most ${MAX_COOKIE_SYNC_DOMAINS_PER_RULE} domains`,
      );
    }
    const domains: string[] = [];
    const seenDomains = new Set<string>();
    for (const tok of rawTokens) {
      const normalized = normalizeCookieSyncDomain(tok);
      if (!normalized || normalized.length > 253 || !VALID_DOMAIN_RE.test(normalized)) {
        throw new ValidationError(`rules[${i}].domains contains invalid domain: "${tok}"`);
      }
      if (!seenDomains.has(normalized)) {
        seenDomains.add(normalized);
        domains.push(normalized);
      }
    }

    const envName = typeof obj.envName === "string" ? obj.envName.trim() : "";
    if (!envName || !VALID_ENV_NAME_RE.test(envName)) {
      throw new ValidationError(`rules[${i}].envName is invalid: "${envName}"`);
    }
    const sourceTypeRaw = obj.sourceType ?? "cookie";
    if (sourceTypeRaw !== "cookie" && sourceTypeRaw !== "localStorage") {
      throw new ValidationError(`rules[${i}].sourceType must be "cookie" or "localStorage"`);
    }
    const valueModeRaw = obj.valueMode ?? (sourceTypeRaw === "localStorage" ? "raw" : "pair");
    if (valueModeRaw !== "pair" && valueModeRaw !== "raw") {
      throw new ValidationError(`rules[${i}].valueMode must be "pair" or "raw"`);
    }
    const triggerModeRaw = obj.triggerMode ?? "none";
    if (
      triggerModeRaw !== "none" &&
      triggerModeRaw !== "on_recovery" &&
      triggerModeRaw !== "on_change"
    ) {
      throw new ValidationError(
        `rules[${i}].triggerMode must be "none", "on_recovery", or "on_change"`,
      );
    }
    const triggerScriptId =
      typeof obj.triggerScriptId === "string" && obj.triggerScriptId.trim()
        ? obj.triggerScriptId.trim()
        : undefined;
    const triggerEntryId =
      typeof obj.triggerEntryId === "string" && obj.triggerEntryId.trim()
        ? obj.triggerEntryId.trim()
        : undefined;
    if (triggerModeRaw !== "none" && !triggerScriptId) {
      throw new ValidationError(
        `rules[${i}].triggerScriptId is required when triggerMode is "${triggerModeRaw}"`,
      );
    }
    if (obj.keys !== undefined && !Array.isArray(obj.keys)) {
      throw new ValidationError(`rules[${i}].keys must be an array of strings`);
    }
    const keys = normalizeStringList(obj.keys, MAX_COOKIE_SYNC_KEYS_PER_RULE);
    if (obj.requireAllKeys !== undefined && typeof obj.requireAllKeys !== "boolean") {
      throw new ValidationError(`rules[${i}].requireAllKeys must be a boolean`);
    }
    if (obj.envTags !== undefined && !Array.isArray(obj.envTags)) {
      throw new ValidationError(`rules[${i}].envTags must be an array of strings`);
    }
    const envTags = normalizeStringList(obj.envTags, 20);
    const envRemark = typeof obj.envRemark === "string" ? obj.envRemark.trim().slice(0, 128) : "";
    let id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim().slice(0, 64) : "";
    if (!id) {
      id = `rule_${i + 1}`;
    }
    if (seenIds.has(id)) {
      id = `${id}_${i + 1}`;
    }
    seenIds.add(id);

    out.push({
      id,
      enabled: obj.enabled !== false,
      domains,
      sourceType: sourceTypeRaw,
      keys,
      requireAllKeys: obj.requireAllKeys !== false,
      valueMode: valueModeRaw,
      envName,
      envRemark,
      envTags,
      triggerMode: triggerModeRaw,
      ...(triggerScriptId ? { triggerScriptId } : {}),
      ...(triggerScriptId && triggerEntryId ? { triggerEntryId } : {}),
    });
  }
  return out;
}
