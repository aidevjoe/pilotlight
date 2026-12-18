import {
  AI_REASONING_MODES,
  AI_TIERS,
  type AiProviderModel,
  type AiProviderRecord,
  type AiReasoningMode,
  type AiResolvedModelTarget,
  type AiRoutingConfig,
  type AiTier,
  type AiUsageMethod,
  type AiUsageProviderBreakdown,
  type AiUsageScriptBreakdown,
  type AiUsageSummary,
  type AiUsageWindowKey,
  type AiUsageWindowStats,
  DEFAULT_AI_ROUTING_CONFIG,
  makeAiModelEntryId,
} from "@pilot/contracts";
import { parseJson, type SqliteDatabase } from "../db.js";

const AI_ROUTING_KV_NAMESPACE = "__pilot_ai_routing__";
const AI_ROUTING_CONFIG_KEY = "config";
const VALID_TIERS = new Set<string>(AI_TIERS);
const VALID_REASONING_MODES = new Set<string>(AI_REASONING_MODES);
const MAX_USAGE_RETENTION_DAYS = 30;

interface AiProviderRow {
  provider_id: string;
  name: string;
  base_url: string;
  api_key: string;
  timeout_ms: number;
  enabled: number;
  models_json: string;
  created_at: number;
  updated_at: number;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function dedupeStringIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function normalizeProviderModels(
  providerId: string,
  rawModels: unknown,
  existingModels?: AiProviderModel[],
  options?: { invalidatePriorTests?: boolean },
): AiProviderModel[] {
  if (!Array.isArray(rawModels)) return [];
  const existingById = new Map<string, AiProviderModel>();
  const existingByModel = new Map<string, AiProviderModel>();
  for (const m of existingModels ?? []) {
    existingById.set(m.id, m);
    existingByModel.set(m.model, m);
  }

  const out: AiProviderModel[] = [];
  const seenIds = new Set<string>();
  for (const item of rawModels) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Partial<AiProviderModel>;
    const model = typeof obj.model === "string" ? obj.model.trim() : "";
    if (!model) continue;
    const rawId = typeof obj.id === "string" ? obj.id.trim() : "";
    const id = rawId || makeAiModelEntryId(providerId, model);
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const prev = existingById.get(id) ?? existingByModel.get(model);
    const tier: AiTier =
      typeof obj.tier === "string" && VALID_TIERS.has(obj.tier) ? (obj.tier as AiTier) : "balanced";
    const reasoningMode: AiReasoningMode =
      typeof obj.reasoningMode === "string" && VALID_REASONING_MODES.has(obj.reasoningMode)
        ? (obj.reasoningMode as AiReasoningMode)
        : (prev?.reasoningMode ?? "auto");
    const priority = clampInt(obj.priority, 0, 10_000, 100);
    const maxTokens =
      obj.maxTokens !== undefined && obj.maxTokens !== null
        ? clampInt(obj.maxTokens, 64, 32_768, 2048)
        : undefined;
    const label = typeof obj.label === "string" && obj.label.trim() ? obj.label.trim() : undefined;
    const supportsVision = Boolean(obj.supportsVision);

    const modelConfigChanged =
      Boolean(options?.invalidatePriorTests) ||
      (prev !== undefined &&
        (prev.supportsVision !== supportsVision ||
          (prev.reasoningMode ?? "auto") !== reasoningMode));

    let lastTestAt: number | undefined;
    let lastTestOk: boolean | undefined;
    let lastTestError: string | undefined;
    if (obj.lastTestOk !== undefined) {
      lastTestOk = obj.lastTestOk;
      lastTestAt = obj.lastTestAt ?? Date.now();
      lastTestError = obj.lastTestOk ? undefined : obj.lastTestError?.slice(0, 500);
    } else if (!modelConfigChanged) {
      lastTestAt = obj.lastTestAt !== undefined ? obj.lastTestAt : prev?.lastTestAt;
      lastTestOk = prev?.lastTestOk;
      lastTestError = obj.lastTestError !== undefined ? obj.lastTestError : prev?.lastTestError;
    }

    out.push({
      id,
      model,
      ...(label ? { label } : {}),
      supportsVision,
      tier,
      reasoningMode,
      priority,
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      enabled: typeof obj.enabled === "boolean" ? obj.enabled : true,
      ...(lastTestAt !== undefined ? { lastTestAt } : {}),
      ...(lastTestOk !== undefined ? { lastTestOk } : {}),
      ...(lastTestError !== undefined ? { lastTestError } : {}),
    });
  }
  out.sort((a, b) => a.priority - b.priority || a.model.localeCompare(b.model));
  return out;
}

function mapProviderRow(row: AiProviderRow): AiProviderRecord {
  const providerId = String(row.provider_id);
  const rawModels = parseJson<unknown[]>(row.models_json, []);
  return {
    providerId,
    name: String(row.name),
    baseUrl: String(row.base_url),
    apiKey: String(row.api_key ?? ""),
    timeoutMs: Number.isFinite(Number(row.timeout_ms)) ? Number(row.timeout_ms) : 30_000,
    enabled: Number(row.enabled) !== 0,
    models: normalizeProviderModels(providerId, rawModels),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function toResolvedTarget(
  provider: AiProviderRecord,
  model: AiProviderModel,
): AiResolvedModelTarget {
  return {
    id: model.id,
    providerId: provider.providerId,
    providerName: provider.name,
    displayName: `${provider.name} / ${model.label ?? model.model}`,
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
    timeoutMs: provider.timeoutMs,
    model: model.model,
    ...(model.label ? { label: model.label } : {}),
    supportsVision: model.supportsVision,
    tier: model.tier,
    reasoningMode: model.reasoningMode ?? "auto",
    priority: model.priority,
    ...(model.maxTokens !== undefined ? { maxTokens: model.maxTokens } : {}),
    enabled: provider.enabled && model.enabled,
  };
}

export interface RecordAiUsageInput {
  providerId: string;
  providerName: string;
  model: string;
  method: AiUsageMethod;
  runId?: string;
  scriptId?: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  durationMs: number;
  ok: boolean;
  errorCode?: string;
  createdAt?: number;
}

interface UsageAggRow {
  calls: number | null;
  ok_calls: number | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
}

function toWindowStats(row?: UsageAggRow): AiUsageWindowStats {
  return {
    calls: Number(row?.calls ?? 0),
    okCalls: Number(row?.ok_calls ?? 0),
    promptTokens: Number(row?.prompt_tokens ?? 0),
    completionTokens: Number(row?.completion_tokens ?? 0),
    totalTokens: Number(row?.total_tokens ?? 0),
  };
}

function formatLocalDay(tsMs: number): string {
  const d = new Date(tsMs);
  const yyyy = String(d.getFullYear());
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export class AiProviderRepository {
  private usageWriteCount = 0;

  constructor(private readonly db: SqliteDatabase) {}

  list(options?: { enabledOnly?: boolean }): AiProviderRecord[] {
    const where = options?.enabledOnly ? "WHERE enabled = 1" : "";
    const rows = this.db.queryAll<AiProviderRow>(
      `SELECT * FROM ai_providers ${where} ORDER BY created_at ASC, provider_id ASC`,
    );
    return rows.map(mapProviderRow);
  }

  listResolvedModels(options?: {
    enabledOnly?: boolean;
    visionOnly?: boolean;
  }): AiResolvedModelTarget[] {
    const providers = this.list({ enabledOnly: options?.enabledOnly });
    const entries: Array<{ target: AiResolvedModelTarget; createdAt: number }> = [];
    for (const p of providers) {
      for (const m of p.models) {
        if (options?.enabledOnly && (!p.enabled || !m.enabled)) continue;
        if (options?.visionOnly && !m.supportsVision) continue;
        entries.push({ target: toResolvedTarget(p, m), createdAt: p.createdAt });
      }
    }
    entries.sort(
      (a, b) =>
        a.target.priority - b.target.priority ||
        a.createdAt - b.createdAt ||
        a.target.model.localeCompare(b.target.model),
    );
    return entries.map((e) => e.target);
  }

  getById(providerId: string): AiProviderRecord | undefined {
    const row = this.db.raw
      .prepare("SELECT * FROM ai_providers WHERE provider_id = ?")
      .get(providerId) as AiProviderRow | undefined;
    return row ? mapProviderRow(row) : undefined;
  }

  getResolvedModel(modelEntryId: string): AiResolvedModelTarget | undefined {
    const providers = this.list();
    for (const p of providers) {
      const m = p.models.find((item) => item.id === modelEntryId);
      if (m) return toResolvedTarget(p, m);
    }
    return undefined;
  }

  upsert(
    input: Omit<AiProviderRecord, "createdAt" | "updatedAt"> & {
      createdAt?: number;
      updatedAt?: number;
    },
  ): AiProviderRecord {
    return this.db.withTransaction(() => {
      const now = Date.now();
      const existing = this.getById(input.providerId);
      const createdAt = existing?.createdAt ?? input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? now;
      const timeoutMs = clampInt(input.timeoutMs, 3_000, 120_000, 30_000);
      const invalidatePriorTests =
        existing !== undefined &&
        (existing.baseUrl !== input.baseUrl || existing.apiKey !== input.apiKey);
      const models = normalizeProviderModels(input.providerId, input.models, existing?.models, {
        invalidatePriorTests,
      });

      this.db.raw
        .prepare(`
          INSERT INTO ai_providers (
            provider_id, name, base_url, api_key, timeout_ms, enabled, models_json, created_at, updated_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(provider_id) DO UPDATE SET
            name = excluded.name,
            base_url = excluded.base_url,
            api_key = excluded.api_key,
            timeout_ms = excluded.timeout_ms,
            enabled = excluded.enabled,
            models_json = excluded.models_json,
            updated_at = excluded.updated_at
        `)
        .run(
          input.providerId,
          input.name,
          input.baseUrl,
          input.apiKey,
          timeoutMs,
          input.enabled ? 1 : 0,
          JSON.stringify(models),
          createdAt,
          updatedAt,
        );

      // 清理路由中已被移除或关闭视觉的模型条目 ID
      if (existing) {
        const prevIds = new Set(existing.models.map((m) => m.id));
        const nextIds = new Set(models.map((m) => m.id));
        const nextVisionIds = new Set(models.filter((m) => m.supportsVision).map((m) => m.id));
        const routing = this.getRoutingConfig();
        const nextText = routing.defaultTextModelIds.filter(
          (id) => !prevIds.has(id) || nextIds.has(id),
        );
        const nextVision = routing.defaultVisionModelIds.filter(
          (id) => !prevIds.has(id) || nextVisionIds.has(id),
        );
        if (
          nextText.length !== routing.defaultTextModelIds.length ||
          nextVision.length !== routing.defaultVisionModelIds.length
        ) {
          this.saveRoutingConfig({
            defaultTextModelIds: nextText,
            defaultVisionModelIds: nextVision,
          });
        }
      }

      return this.getById(input.providerId) as AiProviderRecord;
    }, "IMMEDIATE");
  }

  updateModelTestStatus(
    providerId: string,
    modelEntryIdOrModel: string,
    ok: boolean,
    error?: string,
  ): boolean {
    const existing = this.getById(providerId);
    if (!existing) return false;
    const now = Date.now();
    let matched = false;
    const nextModels = existing.models.map((m) => {
      if (m.id === modelEntryIdOrModel || m.model === modelEntryIdOrModel) {
        matched = true;
        return {
          ...m,
          lastTestAt: now,
          lastTestOk: ok,
          lastTestError: ok ? undefined : (error ?? "Test failed").slice(0, 500),
        };
      }
      return m;
    });
    if (!matched) return false;
    this.db.raw
      .prepare("UPDATE ai_providers SET models_json = ?, updated_at = ? WHERE provider_id = ?")
      .run(JSON.stringify(nextModels), now, providerId);
    return true;
  }

  delete(providerId: string): boolean {
    return this.db.withTransaction(() => {
      const existing = this.getById(providerId);
      const res = this.db.raw
        .prepare("DELETE FROM ai_providers WHERE provider_id = ?")
        .run(providerId);
      if (Number(res.changes) > 0) {
        const removedIds = new Set((existing?.models ?? []).map((m) => m.id));
        const cur = this.getRoutingConfig();
        const nextText = cur.defaultTextModelIds.filter((id) => !removedIds.has(id));
        const nextVision = cur.defaultVisionModelIds.filter((id) => !removedIds.has(id));
        if (
          nextText.length !== cur.defaultTextModelIds.length ||
          nextVision.length !== cur.defaultVisionModelIds.length
        ) {
          this.saveRoutingConfig({
            defaultTextModelIds: nextText,
            defaultVisionModelIds: nextVision,
          });
        }
        return true;
      }
      return false;
    }, "IMMEDIATE");
  }

  getRoutingConfig(): AiRoutingConfig {
    const row = this.db.raw
      .prepare("SELECT value_json FROM kv_store WHERE namespace = ? AND key = ?")
      .get(AI_ROUTING_KV_NAMESPACE, AI_ROUTING_CONFIG_KEY) as { value_json?: string } | undefined;
    const raw = parseJson<Partial<AiRoutingConfig>>(row?.value_json, {});
    return {
      defaultTextModelIds: dedupeStringIds(raw.defaultTextModelIds),
      defaultVisionModelIds: dedupeStringIds(raw.defaultVisionModelIds),
      maxCallsPerRun: clampInt(
        raw.maxCallsPerRun,
        1,
        200,
        DEFAULT_AI_ROUTING_CONFIG.maxCallsPerRun,
      ),
      defaultTimeoutMs: clampInt(
        raw.defaultTimeoutMs,
        3_000,
        120_000,
        DEFAULT_AI_ROUTING_CONFIG.defaultTimeoutMs,
      ),
      enableFallback:
        typeof raw.enableFallback === "boolean"
          ? raw.enableFallback
          : DEFAULT_AI_ROUTING_CONFIG.enableFallback,
    };
  }

  saveRoutingConfig(patch: Partial<AiRoutingConfig>): AiRoutingConfig {
    const cur = this.getRoutingConfig();
    const next: AiRoutingConfig = {
      defaultTextModelIds:
        patch.defaultTextModelIds !== undefined
          ? dedupeStringIds(patch.defaultTextModelIds)
          : cur.defaultTextModelIds,
      defaultVisionModelIds:
        patch.defaultVisionModelIds !== undefined
          ? dedupeStringIds(patch.defaultVisionModelIds)
          : cur.defaultVisionModelIds,
      maxCallsPerRun:
        patch.maxCallsPerRun !== undefined
          ? clampInt(patch.maxCallsPerRun, 1, 200, cur.maxCallsPerRun)
          : cur.maxCallsPerRun,
      defaultTimeoutMs:
        patch.defaultTimeoutMs !== undefined
          ? clampInt(patch.defaultTimeoutMs, 3_000, 120_000, cur.defaultTimeoutMs)
          : cur.defaultTimeoutMs,
      enableFallback: patch.enableFallback ?? cur.enableFallback,
    };
    this.db.raw
      .prepare(`
        INSERT INTO kv_store (namespace, key, value_json, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(namespace, key) DO UPDATE SET
          value_json = excluded.value_json,
          updated_at = excluded.updated_at
      `)
      .run(AI_ROUTING_KV_NAMESPACE, AI_ROUTING_CONFIG_KEY, JSON.stringify(next), Date.now());
    return next;
  }

  recordUsage(input: RecordAiUsageInput): void {
    const promptTokens = Math.max(0, Math.floor(input.promptTokens ?? 0));
    const completionTokens = Math.max(0, Math.floor(input.completionTokens ?? 0));
    const totalTokens = Math.max(
      promptTokens + completionTokens,
      Math.floor(input.totalTokens ?? 0),
    );
    const createdAt = input.createdAt ?? Date.now();
    const okInt = input.ok ? 1 : 0;
    const day = formatLocalDay(createdAt);
    const scriptKey = input.scriptId?.trim() ?? "";

    this.db.withTransaction(() => {
      this.db.raw
        .prepare(`
          INSERT INTO ai_usage_logs (
            provider_id, provider_name, model, method, run_id, script_id,
            prompt_tokens, completion_tokens, total_tokens, duration_ms, ok, error_code, created_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          input.providerId,
          input.providerName,
          input.model,
          input.method,
          input.runId ?? null,
          scriptKey || null,
          promptTokens,
          completionTokens,
          totalTokens,
          Math.max(0, Math.floor(input.durationMs)),
          okInt,
          input.errorCode ?? null,
          createdAt,
        );

      this.db.raw
        .prepare(`
          INSERT INTO ai_usage_daily (
            day, provider_id, provider_name, model, script_id,
            calls, ok_calls, prompt_tokens, completion_tokens, total_tokens, updated_at
          )
          VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
          ON CONFLICT(day, provider_id, model, script_id) DO UPDATE SET
            provider_name = excluded.provider_name,
            calls = ai_usage_daily.calls + 1,
            ok_calls = ai_usage_daily.ok_calls + excluded.ok_calls,
            prompt_tokens = ai_usage_daily.prompt_tokens + excluded.prompt_tokens,
            completion_tokens = ai_usage_daily.completion_tokens + excluded.completion_tokens,
            total_tokens = ai_usage_daily.total_tokens + excluded.total_tokens,
            updated_at = MAX(ai_usage_daily.updated_at, excluded.updated_at)
        `)
        .run(
          day,
          input.providerId,
          input.providerName,
          input.model,
          scriptKey,
          okInt,
          promptTokens,
          completionTokens,
          totalTokens,
          createdAt,
        );
    }, "IMMEDIATE");

    this.usageWriteCount += 1;
    if (this.usageWriteCount % 100 === 0) {
      this.pruneOldUsage(MAX_USAGE_RETENTION_DAYS);
    }
  }

  pruneOldUsage(retentionDays = MAX_USAGE_RETENTION_DAYS): number {
    const cutoff = Date.now() - Math.max(1, retentionDays) * 86_400_000;
    const res = this.db.raw.prepare("DELETE FROM ai_usage_logs WHERE created_at < ?").run(cutoff);
    return Number(res.changes ?? 0);
  }

  getRunUsageStats(runId: string): AiUsageWindowStats {
    const row = this.db.raw
      .prepare(`
        SELECT
          COUNT(*) AS calls,
          SUM(CASE WHEN ok = 1 THEN 1 ELSE 0 END) AS ok_calls,
          COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
          COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
          COALESCE(SUM(total_tokens), 0) AS total_tokens
        FROM ai_usage_logs
        WHERE run_id = ?
      `)
      .get(runId) as UsageAggRow | undefined;
    return toWindowStats(row);
  }

  getUsageSummary(nowMs = Date.now(), window: AiUsageWindowKey = "allTime"): AiUsageSummary {
    const startOfToday = new Date(nowMs);
    startOfToday.setHours(0, 0, 0, 0);
    const startOfTodayMs = startOfToday.getTime();
    const y = startOfToday.getFullYear();
    const m = startOfToday.getMonth();
    const d = startOfToday.getDate();
    const todayDay = formatLocalDay(startOfTodayMs);
    const last7dDay = formatLocalDay(new Date(y, m, d - 6).getTime());
    const last30dDay = formatLocalDay(new Date(y, m, d - 29).getTime());

    const queryWindow = (sinceDay?: string): AiUsageWindowStats => {
      const sql =
        sinceDay !== undefined
          ? `SELECT
               COALESCE(SUM(calls), 0) AS calls,
               COALESCE(SUM(ok_calls), 0) AS ok_calls,
               COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
               COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
               COALESCE(SUM(total_tokens), 0) AS total_tokens
             FROM ai_usage_daily WHERE day >= ?`
          : `SELECT
               COALESCE(SUM(calls), 0) AS calls,
               COALESCE(SUM(ok_calls), 0) AS ok_calls,
               COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
               COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
               COALESCE(SUM(total_tokens), 0) AS total_tokens
             FROM ai_usage_daily`;
      const row = (
        sinceDay !== undefined
          ? this.db.raw.prepare(sql).get(sinceDay)
          : this.db.raw.prepare(sql).get()
      ) as UsageAggRow | undefined;
      return toWindowStats(row);
    };

    const breakdownSinceDay =
      window === "today"
        ? todayDay
        : window === "last7d"
          ? last7dDay
          : window === "last30d"
            ? last30dDay
            : undefined;

    const providerSql = breakdownSinceDay
      ? `SELECT provider_id, MAX(provider_name) AS provider_name, model,
           COALESCE(SUM(calls), 0) AS calls,
           COALESCE(SUM(ok_calls), 0) AS ok_calls,
           COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
           COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
           COALESCE(SUM(total_tokens), 0) AS total_tokens
         FROM ai_usage_daily
         WHERE day >= ?
         GROUP BY provider_id, model
         ORDER BY total_tokens DESC, calls DESC
         LIMIT 10`
      : `SELECT provider_id, MAX(provider_name) AS provider_name, model,
           COALESCE(SUM(calls), 0) AS calls,
           COALESCE(SUM(ok_calls), 0) AS ok_calls,
           COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
           COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
           COALESCE(SUM(total_tokens), 0) AS total_tokens
         FROM ai_usage_daily
         GROUP BY provider_id, model
         ORDER BY total_tokens DESC, calls DESC
         LIMIT 10`;

    const providerRows = breakdownSinceDay
      ? this.db.queryAll<
          UsageAggRow & { provider_id: string; provider_name: string; model: string }
        >(providerSql, breakdownSinceDay)
      : this.db.queryAll<
          UsageAggRow & { provider_id: string; provider_name: string; model: string }
        >(providerSql);

    const scriptSql = breakdownSinceDay
      ? `SELECT u.script_id,
           MAX(s.name) AS script_name,
           COALESCE(SUM(u.calls), 0) AS calls,
           COALESCE(SUM(u.ok_calls), 0) AS ok_calls,
           COALESCE(SUM(u.prompt_tokens), 0) AS prompt_tokens,
           COALESCE(SUM(u.completion_tokens), 0) AS completion_tokens,
           COALESCE(SUM(u.total_tokens), 0) AS total_tokens
         FROM ai_usage_daily u
         LEFT JOIN scripts s ON s.script_id = u.script_id
         WHERE u.day >= ? AND u.script_id != ''
         GROUP BY u.script_id
         ORDER BY total_tokens DESC, calls DESC
         LIMIT 10`
      : `SELECT u.script_id,
           MAX(s.name) AS script_name,
           COALESCE(SUM(u.calls), 0) AS calls,
           COALESCE(SUM(u.ok_calls), 0) AS ok_calls,
           COALESCE(SUM(u.prompt_tokens), 0) AS prompt_tokens,
           COALESCE(SUM(u.completion_tokens), 0) AS completion_tokens,
           COALESCE(SUM(u.total_tokens), 0) AS total_tokens
         FROM ai_usage_daily u
         LEFT JOIN scripts s ON s.script_id = u.script_id
         WHERE u.script_id != ''
         GROUP BY u.script_id
         ORDER BY total_tokens DESC, calls DESC
         LIMIT 10`;

    const scriptRows = breakdownSinceDay
      ? this.db.queryAll<UsageAggRow & { script_id: string; script_name: string | null }>(
          scriptSql,
          breakdownSinceDay,
        )
      : this.db.queryAll<UsageAggRow & { script_id: string; script_name: string | null }>(
          scriptSql,
        );

    const sinceRow = this.db.raw
      .prepare("SELECT MIN(day) AS first_day FROM ai_usage_daily")
      .get() as { first_day?: string | null } | undefined;
    const sinceDate =
      typeof sinceRow?.first_day === "string" && sinceRow.first_day.trim()
        ? sinceRow.first_day.trim()
        : undefined;

    const byProvider: AiUsageProviderBreakdown[] = providerRows.map((r) => ({
      providerId: String(r.provider_id),
      providerName: String(r.provider_name),
      model: String(r.model),
      ...toWindowStats(r),
    }));

    const byScript: AiUsageScriptBreakdown[] = scriptRows.map((r) => {
      const scriptName =
        typeof r.script_name === "string" && r.script_name.trim()
          ? r.script_name.trim()
          : undefined;
      return {
        scriptId: String(r.script_id),
        ...(scriptName ? { scriptName } : {}),
        ...toWindowStats(r),
      };
    });

    return {
      today: queryWindow(todayDay),
      last7d: queryWindow(last7dDay),
      last30d: queryWindow(last30dDay),
      allTime: queryWindow(),
      window,
      ...(sinceDate ? { sinceDate } : {}),
      byProvider,
      byScript,
    };
  }
}
