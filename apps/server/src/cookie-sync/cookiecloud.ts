import { createDecipheriv, createHash } from "node:crypto";
import {
  type CookieSyncCapturedDomain,
  type CookieSyncRule,
  type CookieSyncSource,
  DEFAULT_HEADLESS_POOL_ID,
  normalizeCookieSyncDomain,
} from "@pilot/contracts";
import type { ControlPlaneContext } from "../context.js";

const MAX_ENV_VALUE_LENGTH = 64 * 1024;
const SALTED_PREFIX = Buffer.from("Salted__", "ascii");

export interface CookieCloudCookieItem {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expirationDate?: number;
  hostOnly?: boolean;
  httpOnly?: boolean;
  secure?: boolean;
  session?: boolean;
}

export interface CookieCloudDecryptedPayload {
  cookie_data?: Record<string, CookieCloudCookieItem[]>;
  local_storage_data?: Record<string, Record<string, unknown>>;
  update_time?: string;
}

export interface CookieSyncApplyResult {
  domainCount: number;
  ruleCount: number;
  updated: number;
  unchanged: number;
  skipped: number;
  triggered: number;
  errors: string[];
}

function deriveCookieCloudPassphrase(uuid: string, password: string): string {
  return createHash("md5").update(`${uuid}-${password}`, "utf8").digest("hex").slice(0, 16);
}

/**
 * OpenSSL EVP_BytesToKey (MD5) 派生 32 字节 AES-256 密钥 + 16 字节 IV，
 * 与 CryptoJS.AES.encrypt(plaintext, passphrase) 默认格式兼容。
 */
function evpBytesToKeyMd5(
  passphrase: Buffer,
  salt: Buffer,
  keyLen: number,
  ivLen: number,
): { key: Buffer; iv: Buffer } {
  const totalLen = keyLen + ivLen;
  const blocks: Buffer[] = [];
  let prev = Buffer.alloc(0);
  let accLen = 0;
  while (accLen < totalLen) {
    const hash = createHash("md5");
    if (prev.length > 0) hash.update(prev);
    hash.update(passphrase);
    hash.update(salt);
    prev = hash.digest();
    blocks.push(prev);
    accLen += prev.length;
  }
  const derived = Buffer.concat(blocks, accLen);
  return {
    key: derived.subarray(0, keyLen),
    iv: derived.subarray(keyLen, totalLen),
  };
}

function decryptLegacyCryptoJs(rawBuf: Buffer, passphrase: string): string {
  if (rawBuf.length <= 16 || !rawBuf.subarray(0, 8).equals(SALTED_PREFIX)) {
    throw new Error("Invalid legacy CookieCloud ciphertext header");
  }
  const salt = rawBuf.subarray(8, 16);
  const ciphertext = rawBuf.subarray(16);
  const { key, iv } = evpBytesToKeyMd5(Buffer.from(passphrase, "utf8"), salt, 32, 16);
  const decipher = createDecipheriv("aes-256-cbc", key, iv);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

function decryptAes128CbcFixed(rawBuf: Buffer, passphrase: string): string {
  if (rawBuf.length === 0 || rawBuf.length % 16 !== 0) {
    throw new Error("Invalid aes-128-cbc-fixed ciphertext length");
  }
  const key = Buffer.from(passphrase, "utf8");
  const iv = Buffer.alloc(16, 0);
  const decipher = createDecipheriv("aes-128-cbc", key, iv);
  return Buffer.concat([decipher.update(rawBuf), decipher.final()]).toString("utf8");
}

function parseDecryptedJson(plaintext: string): CookieCloudDecryptedPayload {
  const parsed: unknown = JSON.parse(plaintext);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Decrypted CookieCloud payload is not a JSON object");
  }
  const obj = parsed as Record<string, unknown>;
  const cookieData =
    obj.cookie_data && typeof obj.cookie_data === "object" && !Array.isArray(obj.cookie_data)
      ? (obj.cookie_data as Record<string, CookieCloudCookieItem[]>)
      : undefined;
  const localStorageData =
    obj.local_storage_data &&
    typeof obj.local_storage_data === "object" &&
    !Array.isArray(obj.local_storage_data)
      ? (obj.local_storage_data as Record<string, Record<string, unknown>>)
      : undefined;
  return {
    ...(cookieData ? { cookie_data: cookieData } : {}),
    ...(localStorageData ? { local_storage_data: localStorageData } : {}),
    ...(typeof obj.update_time === "string" ? { update_time: obj.update_time } : {}),
  };
}

/**
 * 解密 CookieCloud 上传的密文，自动兼容：
 * - `legacy`（CryptoJS OpenSSL `Salted__` + AES-256-CBC）
 * - `aes-128-cbc-fixed`（CookieCloud v0.3+ 固定全零 IV + AES-128-CBC）
 */
export function decryptCookieCloudPayload(
  uuid: string,
  password: string,
  encrypted: string,
  cryptoType?: string,
): CookieCloudDecryptedPayload {
  const trimmed = encrypted.trim();
  if (!trimmed) {
    throw new Error("Empty encrypted payload");
  }
  const rawBuf = Buffer.from(trimmed, "base64");
  if (rawBuf.length < 16) {
    throw new Error("Encrypted payload is too short");
  }
  const passphrase = deriveCookieCloudPassphrase(uuid, password);
  const hasSaltedPrefix = rawBuf.subarray(0, 8).equals(SALTED_PREFIX);

  const strategies: Array<() => string> =
    cryptoType === "aes-128-cbc-fixed"
      ? [
          () => decryptAes128CbcFixed(rawBuf, passphrase),
          ...(hasSaltedPrefix ? [() => decryptLegacyCryptoJs(rawBuf, passphrase)] : []),
        ]
      : cryptoType === "legacy" || hasSaltedPrefix
        ? [
            () => decryptLegacyCryptoJs(rawBuf, passphrase),
            () => decryptAes128CbcFixed(rawBuf, passphrase),
          ]
        : [
            () => decryptAes128CbcFixed(rawBuf, passphrase),
            () => decryptLegacyCryptoJs(rawBuf, passphrase),
          ];

  let lastError: unknown;
  for (const run of strategies) {
    try {
      const plaintext = run();
      return parseDecryptedJson(plaintext);
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(
    `Failed to decrypt CookieCloud payload: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

function getCookieDomainMatchScore(
  ruleDomain: string,
  bucketDomain: string,
  cookie: CookieCloudCookieItem,
): number {
  const cookieDomain = normalizeCookieSyncDomain(cookie.domain || bucketDomain);
  if (!cookieDomain) return 0;
  if (cookieDomain === ruleDomain) return 300;
  // 子域名匹配（规则为 example.com，Cookie 为 sub.example.com）
  if (cookieDomain.endsWith(`.${ruleDomain}`)) return 200;
  // 父域通配 Cookie 匹配（规则为 app.example.com，Cookie 为 .example.com 且非 hostOnly）
  const isDomainWide =
    cookie.hostOnly === false ||
    (typeof cookie.domain === "string" && cookie.domain.trim().startsWith("."));
  if (isDomainWide && ruleDomain.endsWith(`.${cookieDomain}`)) {
    return 100 + cookieDomain.length;
  }
  return 0;
}

function extractCookiesForRule(
  payload: CookieCloudDecryptedPayload,
  rule: CookieSyncRule,
  nowMs: number,
): string | undefined {
  const cookieData = payload.cookie_data;
  if (!cookieData) return undefined;
  const ruleDomains = rule.domains.map((d) => normalizeCookieSyncDomain(d)).filter(Boolean);
  if (ruleDomains.length === 0) return undefined;

  const bestByName = new Map<
    string,
    { value: string; score: number; pathLen: number; exp: number }
  >();

  for (const [bucketKey, list] of Object.entries(cookieData)) {
    if (!Array.isArray(list)) continue;
    const bucketDomain = normalizeCookieSyncDomain(bucketKey);
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const name = typeof item.name === "string" ? item.name.trim() : "";
      if (!name) continue;
      const value = typeof item.value === "string" ? item.value : String(item.value ?? "");
      // 跳过已过期 Cookie（无 expirationDate 或 <= 0 表示会话 Cookie，保留）
      if (
        typeof item.expirationDate === "number" &&
        Number.isFinite(item.expirationDate) &&
        item.expirationDate > 0 &&
        item.expirationDate * 1000 <= nowMs
      ) {
        continue;
      }

      // 在多域名列表中取最高匹配分（列表越靠前在同分下优先级越高）
      let bestScore = 0;
      for (let idx = 0; idx < ruleDomains.length; idx++) {
        const rd = ruleDomains[idx];
        if (!rd) continue;
        const baseScore = getCookieDomainMatchScore(rd, bucketDomain, item);
        if (baseScore > 0) {
          const score = baseScore * 100 + Math.max(0, 99 - idx);
          if (score > bestScore) bestScore = score;
        }
      }
      if (bestScore <= 0) continue;

      const pathLen = typeof item.path === "string" ? item.path.length : 0;
      const exp = typeof item.expirationDate === "number" ? item.expirationDate : 0;
      const prev = bestByName.get(name);
      if (
        !prev ||
        bestScore > prev.score ||
        (bestScore === prev.score &&
          (pathLen > prev.pathLen || (pathLen === prev.pathLen && exp > prev.exp)))
      ) {
        bestByName.set(name, { value, score: bestScore, pathLen, exp });
      }
    }
  }

  if (bestByName.size === 0) return undefined;

  if (rule.keys.length > 0) {
    const matched: Array<{ name: string; value: string }> = [];
    for (const key of rule.keys) {
      const found = bestByName.get(key);
      if (found) {
        matched.push({ name: key, value: found.value });
      }
    }
    if (matched.length === 0) return undefined;
    // 防残缺覆盖：当 requireAllKeys 为 true（默认）且缺少任一白名单字段时跳过写入
    if (rule.requireAllKeys !== false && matched.length < rule.keys.length) {
      return undefined;
    }
    if (rule.valueMode === "raw" && rule.keys.length === 1) {
      return matched[0]?.value;
    }
    return matched.map((entry) => `${entry.name}=${entry.value}`).join("; ");
  }

  const allEntries = Array.from(bestByName.entries()).sort(([a], [b]) => a.localeCompare(b));
  return allEntries.map(([name, entry]) => `${name}=${entry.value}`).join("; ");
}

function extractLocalStorageForRule(
  payload: CookieCloudDecryptedPayload,
  rule: CookieSyncRule,
): string | undefined {
  const storageData = payload.local_storage_data;
  if (!storageData) return undefined;
  const ruleDomains = rule.domains.map((d) => normalizeCookieSyncDomain(d)).filter(Boolean);
  if (ruleDomains.length === 0) return undefined;

  const matchedBuckets: Array<{ score: number; data: Record<string, unknown> }> = [];
  for (const [bucketKey, data] of Object.entries(storageData)) {
    if (!data || typeof data !== "object" || Array.isArray(data)) continue;
    const domain = normalizeCookieSyncDomain(bucketKey);
    if (!domain) continue;
    let bestScore = 0;
    for (let idx = 0; idx < ruleDomains.length; idx++) {
      const rd = ruleDomains[idx];
      if (!rd) continue;
      if (domain === rd) {
        const s = 200 * 100 + Math.max(0, 99 - idx);
        if (s > bestScore) bestScore = s;
      } else if (domain.endsWith(`.${rd}`)) {
        const s = 100 * 100 + Math.max(0, 99 - idx);
        if (s > bestScore) bestScore = s;
      }
    }
    if (bestScore > 0) {
      matchedBuckets.push({ score: bestScore, data });
    }
  }
  if (matchedBuckets.length === 0) return undefined;
  matchedBuckets.sort((a, b) => b.score - a.score);

  const merged: Record<string, unknown> = {};
  for (let i = matchedBuckets.length - 1; i >= 0; i--) {
    const bucket = matchedBuckets[i];
    if (bucket) {
      Object.assign(merged, bucket.data);
    }
  }

  if (rule.keys.length === 1) {
    const key = rule.keys[0];
    if (!key || !(key in merged) || merged[key] === undefined || merged[key] === null) {
      return undefined;
    }
    const val = merged[key];
    if (rule.valueMode === "pair") {
      const str = typeof val === "string" ? val : JSON.stringify(val);
      return `${key}=${str}`;
    }
    return typeof val === "string" ? val : JSON.stringify(val);
  }

  if (rule.keys.length > 1) {
    const picked: Record<string, unknown> = {};
    let count = 0;
    for (const key of rule.keys) {
      if (key in merged && merged[key] !== undefined && merged[key] !== null) {
        picked[key] = merged[key];
        count += 1;
      }
    }
    if (count === 0) return undefined;
    if (rule.requireAllKeys !== false && count < rule.keys.length) {
      return undefined;
    }
    return JSON.stringify(picked);
  }

  if (Object.keys(merged).length === 0) return undefined;
  return JSON.stringify(merged);
}

const MAX_CAPTURED_DOMAINS = 60;
const MAX_CAPTURED_KEYS_PER_DOMAIN = 100;

/**
 * 提取脱敏后的推送结构（仅包含域名、未过期 Cookie 名称与 LocalStorage 键名，绝不含任何明文值），
 * 仅用于用户主动开启 2 分钟捕获调试时在内存中临时辅助生成规则。
 */
export function extractPayloadStructure(
  payload: CookieCloudDecryptedPayload,
  nowMs = Date.now(),
): { domains: CookieSyncCapturedDomain[]; totalDomainCount: number } {
  const byDomain = new Map<string, { cookieKeys: Set<string>; localStorageKeys: Set<string> }>();
  const ensure = (rawDomain: string) => {
    const d = normalizeCookieSyncDomain(rawDomain);
    if (!d) return undefined;
    let entry = byDomain.get(d);
    if (!entry) {
      entry = { cookieKeys: new Set(), localStorageKeys: new Set() };
      byDomain.set(d, entry);
    }
    return entry;
  };

  if (payload.cookie_data) {
    for (const [bucketKey, list] of Object.entries(payload.cookie_data)) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const name = typeof item.name === "string" ? item.name.trim() : "";
        if (!name) continue;
        if (
          typeof item.expirationDate === "number" &&
          Number.isFinite(item.expirationDate) &&
          item.expirationDate > 0 &&
          item.expirationDate * 1000 <= nowMs
        ) {
          continue;
        }
        const entry = ensure(item.domain || bucketKey);
        if (entry && entry.cookieKeys.size < MAX_CAPTURED_KEYS_PER_DOMAIN) {
          entry.cookieKeys.add(name);
        }
      }
    }
  }

  if (payload.local_storage_data) {
    for (const [bucketKey, data] of Object.entries(payload.local_storage_data)) {
      if (!data || typeof data !== "object" || Array.isArray(data)) continue;
      const entry = ensure(bucketKey);
      if (!entry) continue;
      for (const key of Object.keys(data)) {
        const trimmed = key.trim();
        if (trimmed && entry.localStorageKeys.size < MAX_CAPTURED_KEYS_PER_DOMAIN) {
          entry.localStorageKeys.add(trimmed);
        }
      }
    }
  }

  const sortedDomains = Array.from(byDomain.entries()).sort(([a], [b]) => a.localeCompare(b));
  const domains: CookieSyncCapturedDomain[] = sortedDomains
    .slice(0, MAX_CAPTURED_DOMAINS)
    .map(([domain, sets]) => ({
      domain,
      cookieKeys: Array.from(sets.cookieKeys).sort(),
      localStorageKeys: Array.from(sets.localStorageKeys).sort(),
    }));

  return { domains, totalDomainCount: sortedDomains.length };
}

/**
 * 按单条规则从解密后的 CookieCloud 数据中提取目标值。
 */
export function extractRuleValue(
  payload: CookieCloudDecryptedPayload,
  rule: CookieSyncRule,
  nowMs = Date.now(),
): string | undefined {
  const value =
    rule.sourceType === "localStorage"
      ? extractLocalStorageForRule(payload, rule)
      : extractCookiesForRule(payload, rule, nowMs);
  if (value === undefined || value.length === 0) return undefined;
  if (value.length > MAX_ENV_VALUE_LENGTH) return undefined;
  return value;
}

/**
 * 统计本次推送包含的去重域名总数（仅用于状态摘要计数，不持久化域名列表以保护隐私）。
 */
export function countPayloadDomains(payload: CookieCloudDecryptedPayload): number {
  const domains = new Set<string>();
  if (payload.cookie_data) {
    for (const key of Object.keys(payload.cookie_data)) {
      const d = normalizeCookieSyncDomain(key);
      if (d) domains.add(d);
    }
  }
  if (payload.local_storage_data) {
    for (const key of Object.keys(payload.local_storage_data)) {
      const d = normalizeCookieSyncDomain(key);
      if (d) domains.add(d);
    }
  }
  return domains.size;
}

/**
 * 将解密后的 CookieCloud 负载按源规则即时提取并写入环境变量，原包仅存在于内存、用完即弃。
 */
export async function applyCookieSyncPayload(
  ctx: ControlPlaneContext,
  source: CookieSyncSource,
  payload: CookieCloudDecryptedPayload,
  requestMeta?: { ip?: string; userAgent?: string },
): Promise<CookieSyncApplyResult> {
  const domainCount = countPayloadDomains(payload);
  const enabledRules = source.rules.filter((r) => r.enabled);
  const nowMs = Date.now();

  let updated = 0;
  let unchanged = 0;
  let skipped = 0;
  let triggered = 0;
  const errors: string[] = [];

  for (const rule of enabledRules) {
    const extracted = extractRuleValue(payload, rule, nowMs);
    if (extracted === undefined) {
      skipped += 1;
      continue;
    }

    const existing = ctx.envRepo
      .list({ name: rule.envName })
      .find((item) => item.remark === rule.envRemark);

    if (existing && existing.value === extracted && existing.status === "active") {
      unchanged += 1;
      continue;
    }

    const previousStatus = existing?.status;
    const wasUnhealthy = Boolean(existing && existing.status !== "active");

    const { record, created } = ctx.envRepo.upsertByNameAndRemark({
      id: existing?.id,
      name: rule.envName,
      value: extracted,
      remark: rule.envRemark,
      ...(rule.envTags.length > 0 ? { tags: rule.envTags } : {}),
    });

    updated += 1;

    ctx.auditRepo.append({
      actorType: "webhook",
      actorId: source.sourceId,
      actorLabel: `CookieCloud: ${source.name}`,
      ip: requestMeta?.ip,
      userAgent: requestMeta?.userAgent,
      category: "env",
      action: "env.cookie_sync",
      resourceType: "env_var",
      resourceId: record.id,
      resourceName: record.name,
      summary: `${created ? "Created" : "Synced"} env var "${record.name}" from CookieCloud (${rule.domains.join(", ")})`,
      detail: {
        sourceId: source.sourceId,
        ruleId: rule.id,
        domains: rule.domains,
        sourceType: rule.sourceType,
        remark: record.remark || undefined,
        created,
        ...(previousStatus && previousStatus !== "active" ? { previousStatus } : {}),
      },
    });

    const shouldTrigger =
      Boolean(rule.triggerScriptId) &&
      (rule.triggerMode === "on_change" || (rule.triggerMode === "on_recovery" && wasUnhealthy));

    if (shouldTrigger && rule.triggerScriptId) {
      try {
        await ctx.runManager.startScriptRun({
          targetKind: "headless",
          targetId: DEFAULT_HEADLESS_POOL_ID,
          scriptId: rule.triggerScriptId,
          entryId: rule.triggerEntryId,
          busyPolicy: "queue",
        });
        triggered += 1;
      } catch (err) {
        errors.push(
          `Rule ${rule.envName} trigger failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  return {
    domainCount,
    ruleCount: enabledRules.length,
    updated,
    unchanged,
    skipped,
    triggered,
    errors,
  };
}
