import { type AppConfig, LOG_LEVELS, SUPPORTED_LOCALES, ValidationError } from "@pilot/contracts";
import type { DeepPartialAppConfig } from "./repositories/config-repo.js";

/**
 * 配置写入校验。
 *
 * 只校验 patch 中**显式提供**的字段，不校验合并后的完整配置，
 * 这样历史遗留的脏值不会阻塞其它字段的正常更新；
 * 同时网关侧对非法数值有独立兜底（见 `CapabilityGateway` 的 `toPositiveInt`）。
 */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(path: string, message: string): never {
  throw new ValidationError(`Config field ${path} ${message}`);
}

function assertInt(value: unknown, path: string, min: number, max: number): void {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    fail(path, "must be an integer");
  }
  if (value < min || value > max) {
    fail(path, `must be between ${min} and ${max} (got ${value})`);
  }
}

function assertNumber(value: unknown, path: string, min: number, max: number): void {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail(path, "must be a finite number");
  }
  if (value < min || value > max) {
    fail(path, `must be between ${min} and ${max} (got ${value})`);
  }
}

function assertBoolean(value: unknown, path: string): void {
  if (typeof value !== "boolean") {
    fail(path, "must be a boolean");
  }
}

function assertString(value: unknown, path: string, maxLen: number): void {
  if (typeof value !== "string") {
    fail(path, "must be a string");
  }
  if (value.length > maxLen) {
    fail(path, `must be at most ${maxLen} characters`);
  }
}

function assertEnum(value: unknown, path: string, allowed: readonly string[]): void {
  if (typeof value !== "string" || !allowed.includes(value)) {
    fail(path, `must be one of ${allowed.join(" | ")}`);
  }
}

function assertStringArray(
  value: unknown,
  path: string,
  maxItems: number,
  maxItemLen: number,
): void {
  if (!Array.isArray(value)) {
    fail(path, "must be an array of strings");
  }
  if (value.length > maxItems) {
    fail(path, `must have at most ${maxItems} items`);
  }
  value.forEach((item, idx) => {
    assertString(item, `${path}[${idx}]`, maxItemLen);
  });
}

function assertSection(value: unknown, path: string): Record<string, unknown> {
  if (!isPlainObject(value)) {
    fail(path, "must be an object");
  }
  return value;
}

function assertStringRecord(
  value: unknown,
  path: string,
  maxItems: number,
  maxKeyLen: number,
  maxValueLen: number,
): void {
  if (!isPlainObject(value)) {
    fail(path, "must be a string key-value map");
  }
  const entries = Object.entries(value);
  if (entries.length > maxItems) {
    fail(path, `must have at most ${maxItems} entries`);
  }
  for (const [key, item] of entries) {
    if (!key || key.length > maxKeyLen) {
      fail(path, `key length must be between 1 and ${maxKeyLen}`);
    }
    if (typeof item !== "string" || item.length > maxValueLen) {
      fail(`${path}.${key}`, `must be a string of at most ${maxValueLen} characters`);
    }
    if (/[\r\n]/.test(key) || /[\r\n]/.test(item)) {
      fail(`${path}.${key}`, "cannot contain newlines");
    }
  }
}

/** 逐字段校验：仅当 patch 中存在该键时才检查其值。 */
function checkSection(
  section: Record<string, unknown>,
  path: string,
  rules: Record<string, (value: unknown, fieldPath: string) => void>,
): void {
  for (const [key, rule] of Object.entries(rules)) {
    if (section[key] === undefined) {
      continue;
    }
    rule(section[key], `${path}.${key}`);
  }
}

const OCR_API_RULES = {
  // 允许空串：表示「未配置外部服务」，切回端侧模式时不必强制清空
  url: (v: unknown, p: string) => assertString(v, p, 2_048),
  headers: (v: unknown, p: string) => assertStringRecord(v, p, 32, 256, 2_048),
  timeoutMs: (v: unknown, p: string) => assertInt(v, p, 500, 120_000),
  coordSpace: (v: unknown, p: string) => assertEnum(v, p, ["auto", "pixel", "normalized"]),
  maxResponseBytes: (v: unknown, p: string) => assertInt(v, p, 1_024, 64 * 1024 * 1024),
  // 凭据：空串表示清空，非空表示写入；读取时永远不回显
  apiKey: (v: unknown, p: string) => assertString(v, p, 4_096),
  appCode: (v: unknown, p: string) => assertString(v, p, 4_096),
  secretKey: (v: unknown, p: string) => assertString(v, p, 4_096),
} as const;

const OCR_PLATFORM_RULES = {
  android: (v: unknown, p: string) => assertEnum(v, p, ["inherit", "device", "api"]),
  ios: (v: unknown, p: string) => assertEnum(v, p, ["inherit", "device", "api"]),
} as const;

const OCR_RULES = {
  mode: (v: unknown, p: string) => assertEnum(v, p, ["device", "api"]),
  provider: (v: unknown, p: string) => assertEnum(v, p, ["native", "custom"]),
  platform: (v: unknown, p: string) => checkSection(assertSection(v, p), p, OCR_PLATFORM_RULES),
  jpegQuality: (v: unknown, p: string) => assertInt(v, p, 1, 100),
  api: (v: unknown, p: string) => checkSection(assertSection(v, p), p, OCR_API_RULES),
} as const;

const SCRCPY_RULES = {
  mode: (v: unknown, p: string) => assertEnum(v, p, ["on_demand", "resident", "off"]),
  preconnectLeadSeconds: (v: unknown, p: string) => assertNumber(v, p, 0, 86_400),
  releaseIdleSeconds: (v: unknown, p: string) => assertNumber(v, p, 0, 604_800),
  policyIntervalSeconds: (v: unknown, p: string) => assertNumber(v, p, 0.1, 3_600),
  idleReleaseDelaySeconds: (v: unknown, p: string) => assertNumber(v, p, 0, 86_400),
  manualHoldTtlSeconds: (v: unknown, p: string) => assertNumber(v, p, 0, 86_400),
  deviceLeaseCountsAsHold: (v: unknown, p: string) => assertBoolean(v, p),
  // 0 在 scrcpy 中表示「不限制」，因此下限取 0
  maxSize: (v: unknown, p: string) => assertInt(v, p, 0, 8_192),
  maxFps: (v: unknown, p: string) => assertInt(v, p, 0, 240),
  videoBitRate: (v: unknown, p: string) => assertInt(v, p, 1, 100_000_000),
  iFrameInterval: (v: unknown, p: string) => assertInt(v, p, 0, 60),
  videoCodec: (v: unknown, p: string) => assertEnum(v, p, ["auto", "h264", "h265"]),
  clipboardSync: (v: unknown, p: string) => assertBoolean(v, p),
  turnScreenOffOnConnect: (v: unknown, p: string) => assertBoolean(v, p),
  powerOffOnClose: (v: unknown, p: string) => assertBoolean(v, p),
  autoUnlock: (v: unknown, p: string) => assertBoolean(v, p),
  screenGuard: (v: unknown, p: string) => assertBoolean(v, p),
  screenGuardInterval: (v: unknown, p: string) => assertNumber(v, p, 1, 3_600),
  screenGuardHold: (v: unknown, p: string) => assertNumber(v, p, 0, 3_600),
} as const;

const IOS_CAST_RULES = {
  mode: (v: unknown, p: string) => assertEnum(v, p, ["off", "poll", "realtime"]),
  autoUnlock: (v: unknown, p: string) => assertBoolean(v, p),
  autoLockAfterRun: (v: unknown, p: string) => assertBoolean(v, p),
} as const;

const QUEUE_RULES = {
  orderMode: (v: unknown, p: string) => assertEnum(v, p, ["fixed", "random", "seeded"]),
  orderSeed: (v: unknown, p: string) =>
    assertNumber(v, p, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
} as const;

const PATROL_RULES = {
  enabled: (v: unknown, p: string) => assertBoolean(v, p),
} as const;

function assertOptionalHttpBaseUrl(value: unknown, path: string): void {
  assertString(value, path, 512);
  const trimmed = (value as string).trim();
  if (!trimmed) return;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    fail(path, "must be a valid http:// or https:// URL (e.g. https://pilot.example.com)");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    fail(path, "protocol must be http: or https:");
  }
  if (!parsed.hostname) {
    fail(path, "must include a hostname");
  }
}

const CONSOLE_RULES = {
  host: (v: unknown, p: string) => assertString(v, p, 255),
  port: (v: unknown, p: string) => assertInt(v, p, 1, 65_535),
  allowedHosts: (v: unknown, p: string) => assertStringArray(v, p, 64, 255),
  maxHistoryRecords: (v: unknown, p: string) => assertInt(v, p, 1, 100_000),
  statusPushIntervalMs: (v: unknown, p: string) => assertInt(v, p, 50, 60_000),
  autoCheckUpdates: (v: unknown, p: string) => assertBoolean(v, p),
  ignoredUpdateVersion: (v: unknown, p: string) => assertString(v, p, 64),
  locale: (v: unknown, p: string) => assertEnum(v, p, SUPPORTED_LOCALES),
  publicBaseUrl: (v: unknown, p: string) => assertOptionalHttpBaseUrl(v, p),
} as const;

function assertOptionalProxyUrl(value: unknown, path: string): void {
  assertString(value, path, 512);
  const trimmed = (value as string).trim();
  if (!trimmed) return;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    fail(path, "must be a valid proxy URL (e.g. http://127.0.0.1:7890 or socks5://127.0.0.1:7891)");
  }
  if (
    parsed.protocol !== "http:" &&
    parsed.protocol !== "https:" &&
    parsed.protocol !== "socks5:" &&
    parsed.protocol !== "socks5h:"
  ) {
    fail(path, "protocol must be http:, https:, socks5:, or socks5h:");
  }
  if (!parsed.hostname) {
    fail(path, "must include a hostname");
  }
  if (parsed.port) {
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      fail(path, "port must be between 1 and 65535");
    }
  }
}

const SCRIPT_GATEWAY_RULES = {
  maxCallsPerSecond: (v: unknown, p: string) => assertInt(v, p, 1, 100_000),
  maxCallsTotal: (v: unknown, p: string) => assertInt(v, p, 1, 100_000_000),
  maxLogEntries: (v: unknown, p: string) => assertInt(v, p, 1, 1_000_000),
  logLevel: (v: unknown, p: string) => assertEnum(v, p, LOG_LEVELS),
  httpMaxTimeoutMs: (v: unknown, p: string) => assertInt(v, p, 1_000, 300_000),
  httpProxy: (v: unknown, p: string) => assertOptionalProxyUrl(v, p),
  httpNoProxy: (v: unknown, p: string) => assertString(v, p, 1024),
  allowProxyFakeIp: (v: unknown, p: string) => assertBoolean(v, p),
} as const;

const RETENTION_RULES = {
  enabled: (v: unknown, p: string) => assertBoolean(v, p),
  keepDays: (v: unknown, p: string) => assertInt(v, p, 1, 3650),
  maxRuns: (v: unknown, p: string) => assertInt(v, p, 10, 100_000),
  auditKeepDays: (v: unknown, p: string) => assertInt(v, p, 1, 3650),
  auditMaxEntries: (v: unknown, p: string) => assertInt(v, p, 100, 500_000),
} as const;

const WATCHDOG_RULES = {
  enabled: (v: unknown, p: string) => assertBoolean(v, p),
  maxStaleScreenSeconds: (v: unknown, p: string) => assertInt(v, p, 15, 7200),
  action: (v: unknown, p: string) => assertEnum(v, p, ["warn", "stop"]),
} as const;

const HEADLESS_RULES = {
  maxConcurrency: (v: unknown, p: string) => assertInt(v, p, 1, 64),
} as const;

/** 校验配置补丁；不合法时抛出 `ValidationError`（映射为 HTTP 400）。 */
export function assertValidConfigPatch(patch: DeepPartialAppConfig): void {
  if (!isPlainObject(patch)) {
    fail("(root)", "must be an object");
  }

  if (patch.version !== undefined) {
    assertInt(patch.version, "version", 1, 1_000_000);
  }
  if (patch.ocr !== undefined) {
    checkSection(assertSection(patch.ocr, "ocr"), "ocr", OCR_RULES);
  }
  if (patch.scrcpy !== undefined) {
    checkSection(assertSection(patch.scrcpy, "scrcpy"), "scrcpy", SCRCPY_RULES);
  }
  if (patch.iosCast !== undefined) {
    checkSection(assertSection(patch.iosCast, "iosCast"), "iosCast", IOS_CAST_RULES);
  }
  if (patch.queue !== undefined) {
    checkSection(assertSection(patch.queue, "queue"), "queue", QUEUE_RULES);
  }
  if (patch.patrol !== undefined) {
    checkSection(assertSection(patch.patrol, "patrol"), "patrol", PATROL_RULES);
  }
  if (patch.console !== undefined) {
    checkSection(assertSection(patch.console, "console"), "console", CONSOLE_RULES);
  }
  if (patch.scriptGateway !== undefined) {
    checkSection(
      assertSection(patch.scriptGateway, "scriptGateway"),
      "scriptGateway",
      SCRIPT_GATEWAY_RULES,
    );
  }
  if (patch.retention !== undefined) {
    checkSection(assertSection(patch.retention, "retention"), "retention", RETENTION_RULES);
  }
  if (patch.watchdog !== undefined) {
    checkSection(assertSection(patch.watchdog, "watchdog"), "watchdog", WATCHDOG_RULES);
  }
  if (patch.headless !== undefined) {
    checkSection(assertSection(patch.headless, "headless"), "headless", HEADLESS_RULES);
  }
}

/**
 * 合并后的配置一致性校验。
 *
 * 单字段规则允许地址留空（默认走端侧识别），但只要有任一后端被指向 OCR API，
 * 就必须先填好服务地址，否则保存出来的配置必然在运行时失败——这种"看似保存成功、
 * 实际跑不通"的结果比直接报错更难排查。
 */
export function assertOcrConfigConsistent(config: AppConfig): void {
  const usesApi =
    config.ocr.mode === "api" ||
    config.ocr.platform.android === "api" ||
    config.ocr.platform.ios === "api";
  if (!usesApi) {
    return;
  }
  if (config.ocr.api.url.trim()) {
    return;
  }
  fail("ocr.api.url", "cannot be empty when OCR API backend is selected");
}
