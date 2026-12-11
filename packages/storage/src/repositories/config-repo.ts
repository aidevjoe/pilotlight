import {
  type AppConfig,
  DEFAULT_APP_CONFIG,
  type OcrApiConfig,
  type OcrConfig,
} from "@pilot/contracts";
import { assertOcrConfigConsistent, assertValidConfigPatch } from "../config-schema.js";
import { type SqliteDatabase, parseJson } from "../db.js";

const APP_CONFIG_KEY = "app_config";

/** OCR 配置支持嵌套局部更新（api / platform / headers），避免覆盖未提交字段。 */
export interface OcrConfigPatch extends Partial<Omit<OcrConfig, "api" | "platform">> {
  platform?: Partial<OcrConfig["platform"]>;
  api?: Partial<OcrApiConfig>;
}

export interface DeepPartialAppConfig {
  version?: number;
  ocr?: OcrConfigPatch;
  scrcpy?: Partial<AppConfig["scrcpy"]>;
  iosCast?: Partial<AppConfig["iosCast"]>;
  queue?: Partial<AppConfig["queue"]>;
  patrol?: Partial<AppConfig["patrol"]>;
  console?: Partial<AppConfig["console"]>;
  scriptGateway?: Partial<AppConfig["scriptGateway"]>;
  retention?: Partial<AppConfig["retention"]>;
  watchdog?: Partial<AppConfig["watchdog"]>;
  headless?: Partial<AppConfig["headless"]>;
}

function mergeSection<T extends object>(base: T, patch?: Partial<T>): T {
  const merged = { ...base, ...patch } as Record<string, unknown>;
  const validKeys = new Set(Object.keys(base));
  for (const key of Object.keys(merged)) {
    if (!validKeys.has(key)) {
      delete merged[key];
    }
  }
  return merged as T;
}

function emptyToUndefined(
  value: string | undefined,
  fallback: string | undefined,
): string | undefined {
  if (value === undefined) {
    return fallback;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function mergeOcrConfig(base: OcrConfig, patch?: OcrConfigPatch): OcrConfig {
  if (!patch) {
    return structuredClone(base);
  }
  const apiPatch = patch.api ?? {};
  return {
    mode: patch.mode ?? base.mode,
    provider: patch.provider ?? base.provider,
    platform: { ...base.platform, ...(patch.platform ?? {}) },
    jpegQuality: patch.jpegQuality ?? base.jpegQuality,
    api: {
      url: apiPatch.url ?? base.api.url,
      headers: { ...base.api.headers, ...(apiPatch.headers ?? {}) },
      timeoutMs: apiPatch.timeoutMs ?? base.api.timeoutMs,
      coordSpace: apiPatch.coordSpace ?? base.api.coordSpace,
      maxResponseBytes: apiPatch.maxResponseBytes ?? base.api.maxResponseBytes,
      apiKey: emptyToUndefined(apiPatch.apiKey, base.api.apiKey),
      appCode: emptyToUndefined(apiPatch.appCode, base.api.appCode),
      secretKey: emptyToUndefined(apiPatch.secretKey, base.api.secretKey),
    },
  };
}

function mergeAppConfig(base: AppConfig, patch?: DeepPartialAppConfig): AppConfig {
  if (!patch) {
    return structuredClone(base);
  }
  return {
    version: patch.version ?? base.version,
    ocr: mergeOcrConfig(base.ocr, patch.ocr),
    scrcpy: mergeSection(base.scrcpy, patch.scrcpy),
    iosCast: mergeSection(base.iosCast, patch.iosCast),
    queue: mergeSection(base.queue, patch.queue),
    patrol: mergeSection(base.patrol, patch.patrol),
    console: mergeSection(base.console, patch.console),
    scriptGateway: mergeSection(base.scriptGateway, patch.scriptGateway),
    retention: mergeSection(base.retention, patch.retention),
    watchdog: mergeSection(base.watchdog, patch.watchdog),
    headless: mergeSection(base.headless, patch.headless),
  };
}

export class ConfigRepository {
  constructor(private readonly db: SqliteDatabase) {}

  getConfig(): AppConfig {
    const row = this.db.raw
      .prepare("SELECT value_json FROM app_config WHERE key = ?")
      .get(APP_CONFIG_KEY) as { value_json: string } | undefined;
    if (!row) {
      return structuredClone(DEFAULT_APP_CONFIG);
    }
    const stored = parseJson<DeepPartialAppConfig>(row.value_json, {});
    return mergeAppConfig(DEFAULT_APP_CONFIG, stored);
  }

  saveConfig(patch: DeepPartialAppConfig): AppConfig {
    assertValidConfigPatch(patch);
    const current = this.getConfig();
    const next = mergeAppConfig(current, patch);
    assertOcrConfigConsistent(next);
    this.setRaw(APP_CONFIG_KEY, next, next.version);
    return next;
  }

  getRaw<T>(key: string, fallback: T): T {
    const row = this.db.raw.prepare("SELECT value_json FROM app_config WHERE key = ?").get(key) as
      | { value_json: string }
      | undefined;
    return row ? parseJson<T>(row.value_json, fallback) : fallback;
  }

  setRaw<T>(key: string, value: T, version = 1): void {
    this.db.raw
      .prepare(`
        INSERT INTO app_config (key, version, value_json, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          version = excluded.version,
          value_json = excluded.value_json,
          updated_at = excluded.updated_at
      `)
      .run(key, version, JSON.stringify(value), Date.now());
  }
}
