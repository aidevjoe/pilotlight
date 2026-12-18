import type { SQLInputValue } from "node:sqlite";
import type {
  AuditActorType,
  AuditCategory,
  AuditLogEntry,
  AuditLogStats,
  AuditOutcome,
} from "@pilot/contracts";
import { parseJson, type SqliteDatabase } from "../db.js";

export interface AppendAuditLogInput {
  ts?: number;
  actorType: AuditActorType;
  actorId?: string;
  actorLabel: string;
  ip?: string;
  userAgent?: string;
  category: AuditCategory;
  action: string;
  resourceType?: string;
  resourceId?: string;
  resourceName?: string;
  outcome?: AuditOutcome;
  summary: string;
  detail?: Record<string, unknown>;
}

export interface AuditLogQuery {
  category?: AuditCategory;
  actorType?: AuditActorType;
  outcome?: AuditOutcome;
  outcomes?: AuditOutcome[];
  action?: string;
  resourceType?: string;
  resourceId?: string;
  q?: string;
  sinceMs?: number;
  untilMs?: number;
  limit?: number;
  offset?: number;
}

export interface AuditLogQueryResult {
  items: AuditLogEntry[];
  total: number;
  hasMore: boolean;
}

interface RawAuditRow {
  id: number;
  ts: number;
  actor_type: string;
  actor_id: string | null;
  actor_label: string;
  ip: string | null;
  user_agent: string | null;
  category: string;
  action: string;
  resource_type: string | null;
  resource_id: string | null;
  resource_name: string | null;
  outcome: string;
  summary: string;
  detail_json: string | null;
}

const MAX_UA_LEN = 256;
const MAX_SUMMARY_LEN = 500;
const MAX_LABEL_LEN = 128;
const MAX_DETAIL_JSON_LEN = 4096;
const MAX_SANITIZE_DEPTH = 4;

/**
 * 兜底脱敏字段匹配：即使调用方不小心把凭据字段塞进 detail，
 * 存储层也会自动替换为 `[REDACTED]`，从结构上杜绝敏感信息落入审计日志。
 */
const SENSITIVE_KEY_RE =
  /password|passwd|secret|token|cookie|authorization|apikey|api_key|appcode|app_code|privatekey|private_key|credential|rawvalue|raw_value/i;

/** 白名单元数据键：虽然名字含 token/secret，但只记录非敏感标识、布尔开关或 LLM Token 计数。 */
const SAFE_METADATA_KEYS = new Set([
  "tokenId",
  "tokenName",
  "includeSecrets",
  "secretRotated",
  "hasSecret",
  "changedFields",
  "promptTokens",
  "completionTokens",
  "totalTokens",
  "maxTokens",
  "prompt_tokens",
  "completion_tokens",
  "total_tokens",
  "max_tokens",
]);

function truncateString(raw: string | undefined, maxLen: number): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") {
    return value.length > 512 ? `${value.slice(0, 511)}…` : value;
  }
  if (depth >= MAX_SANITIZE_DEPTH) {
    return "[Truncated]";
  }
  if (Array.isArray(value)) {
    const sliced = value.slice(0, 50).map((item) => sanitizeValue(item, depth + 1));
    if (value.length > 50) {
      sliced.push(`…+${value.length - 50} more`);
    }
    return sliced;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      count += 1;
      if (count > 50) {
        out._truncated = true;
        break;
      }
      if (!SAFE_METADATA_KEYS.has(k) && SENSITIVE_KEY_RE.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export function sanitizeAuditDetail(
  detail: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!detail) return undefined;
  const sanitized = sanitizeValue(detail, 0);
  if (!sanitized || typeof sanitized !== "object" || Array.isArray(sanitized)) {
    return undefined;
  }
  const obj = sanitized as Record<string, unknown>;
  if (Object.keys(obj).length === 0) {
    return undefined;
  }
  return obj;
}

function serializeDetail(detail: Record<string, unknown> | undefined): string | null {
  const sanitized = sanitizeAuditDetail(detail);
  if (!sanitized) return null;
  const raw = JSON.stringify(sanitized);
  if (raw.length <= MAX_DETAIL_JSON_LEN) {
    return raw;
  }
  return JSON.stringify({
    _truncated: true,
    preview: `${raw.slice(0, MAX_DETAIL_JSON_LEN - 64)}…`,
  });
}

function mapRow(row: RawAuditRow): AuditLogEntry {
  const parsedDetail = row.detail_json
    ? parseJson<Record<string, unknown> | undefined>(row.detail_json, undefined)
    : undefined;
  return {
    id: Number(row.id),
    ts: Number(row.ts),
    actorType: row.actor_type as AuditActorType,
    actorId: row.actor_id ?? undefined,
    actorLabel: String(row.actor_label),
    ip: row.ip ?? undefined,
    userAgent: row.user_agent ?? undefined,
    category: row.category as AuditCategory,
    action: String(row.action),
    resourceType: row.resource_type ?? undefined,
    resourceId: row.resource_id ?? undefined,
    resourceName: row.resource_name ?? undefined,
    outcome: row.outcome as AuditOutcome,
    summary: String(row.summary),
    detail: parsedDetail,
  };
}

/**
 * 仅追加（Append-Only）安全审计日志仓库：
 * - 不提供单条更新或删除接口，防止事后篡改；
 * - 仅允许按保留策略（天数 + 条数上限）自动淘汰最旧记录。
 */
export class AuditRepository {
  constructor(private readonly db: SqliteDatabase) {}

  append(input: AppendAuditLogInput): AuditLogEntry {
    const ts = input.ts ?? Date.now();
    const actorId = truncateString(input.actorId, MAX_LABEL_LEN);
    const actorLabel = truncateString(input.actorLabel, MAX_LABEL_LEN) ?? "unknown";
    const ip = truncateString(input.ip, 128);
    const userAgent = truncateString(input.userAgent, MAX_UA_LEN);
    const resourceType = truncateString(input.resourceType, 64);
    const resourceId = truncateString(input.resourceId, MAX_LABEL_LEN);
    const resourceName = truncateString(input.resourceName, MAX_LABEL_LEN);
    const outcome: AuditOutcome = input.outcome ?? "success";
    const summary = truncateString(input.summary, MAX_SUMMARY_LEN) ?? input.action;
    const detailJson = serializeDetail(input.detail);

    const res = this.db.execute(
      `
        INSERT INTO audit_logs (
          ts, actor_type, actor_id, actor_label, ip, user_agent,
          category, action, resource_type, resource_id, resource_name,
          outcome, summary, detail_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      ts,
      input.actorType,
      actorId ?? null,
      actorLabel,
      ip ?? null,
      userAgent ?? null,
      input.category,
      input.action,
      resourceType ?? null,
      resourceId ?? null,
      resourceName ?? null,
      outcome,
      summary,
      detailJson,
    );

    const id = Number(res.lastInsertRowid);
    const parsedDetail = detailJson
      ? parseJson<Record<string, unknown> | undefined>(detailJson, undefined)
      : undefined;
    return {
      id,
      ts,
      actorType: input.actorType,
      actorId,
      actorLabel,
      ip,
      userAgent,
      category: input.category,
      action: input.action,
      resourceType,
      resourceId,
      resourceName,
      outcome,
      summary,
      detail: parsedDetail,
    };
  }

  query(filter: AuditLogQuery = {}): AuditLogQueryResult {
    const where: string[] = [];
    const params: SQLInputValue[] = [];

    if (filter.category) {
      where.push("category = ?");
      params.push(filter.category);
    }
    if (filter.actorType) {
      where.push("actor_type = ?");
      params.push(filter.actorType);
    }
    if (filter.outcomes && filter.outcomes.length > 0) {
      const placeholders = filter.outcomes.map(() => "?").join(", ");
      where.push(`outcome IN (${placeholders})`);
      params.push(...filter.outcomes);
    } else if (filter.outcome) {
      where.push("outcome = ?");
      params.push(filter.outcome);
    }
    if (filter.action) {
      where.push("action = ?");
      params.push(filter.action);
    }
    if (filter.resourceType) {
      where.push("resource_type = ?");
      params.push(filter.resourceType);
    }
    if (filter.resourceId) {
      where.push("resource_id = ?");
      params.push(filter.resourceId);
    }
    if (typeof filter.sinceMs === "number" && Number.isFinite(filter.sinceMs)) {
      where.push("ts >= ?");
      params.push(Math.floor(filter.sinceMs));
    }
    if (typeof filter.untilMs === "number" && Number.isFinite(filter.untilMs)) {
      where.push("ts <= ?");
      params.push(Math.floor(filter.untilMs));
    }
    const q = filter.q?.trim();
    if (q) {
      const escaped = q.toLowerCase().replace(/[\\%_]/g, "\\$&");
      const pattern = `%${escaped}%`;
      where.push(
        "(LOWER(action) LIKE ? ESCAPE '\\' OR LOWER(actor_label) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(actor_id, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(resource_name, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(resource_id, '')) LIKE ? ESCAPE '\\' OR LOWER(summary) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(ip, '')) LIKE ? ESCAPE '\\')",
      );
      params.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const countRow = this.db.queryGet<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM audit_logs ${whereSql}`,
      ...params,
    );
    const total = Number(countRow?.cnt ?? 0);

    const limit = Math.max(1, Math.min(10_000, Math.floor(filter.limit ?? 50)));
    const offset = Math.max(0, Math.floor(filter.offset ?? 0));

    const rows = this.db.queryAll<RawAuditRow>(
      `SELECT * FROM audit_logs ${whereSql} ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    );

    const items = rows.map(mapRow);
    return {
      items,
      total,
      hasMore: offset + items.length < total,
    };
  }

  getStats(now = Date.now()): AuditLogStats {
    const since24h = now - 24 * 60 * 60 * 1000;
    const row = this.db.queryGet<{
      total: number;
      last24h: number;
      failures24h: number;
    }>(
      `
        SELECT
          COUNT(*) AS total,
          COALESCE(SUM(CASE WHEN ts >= ? THEN 1 ELSE 0 END), 0) AS last24h,
          COALESCE(SUM(CASE WHEN ts >= ? AND outcome != 'success' THEN 1 ELSE 0 END), 0) AS failures24h
        FROM audit_logs
      `,
      since24h,
      since24h,
    );
    return {
      total: Number(row?.total ?? 0),
      last24h: Number(row?.last24h ?? 0),
      failures24h: Number(row?.failures24h ?? 0),
    };
  }

  prune(options: { keepDays?: number; maxEntries?: number; now?: number } = {}): number {
    const now = options.now ?? Date.now();
    let deleted = 0;

    if (
      typeof options.keepDays === "number" &&
      Number.isFinite(options.keepDays) &&
      options.keepDays > 0
    ) {
      const cutoff = now - Math.floor(options.keepDays * 24 * 60 * 60 * 1000);
      const res = this.db.execute("DELETE FROM audit_logs WHERE ts < ?", cutoff);
      deleted += Number(res.changes);
    }

    if (
      typeof options.maxEntries === "number" &&
      Number.isFinite(options.maxEntries) &&
      options.maxEntries >= 0
    ) {
      const keep = Math.max(0, Math.floor(options.maxEntries));
      const res = this.db.execute(
        `
          DELETE FROM audit_logs
          WHERE id NOT IN (
            SELECT id FROM audit_logs ORDER BY ts DESC, id DESC LIMIT ?
          )
        `,
        keep,
      );
      deleted += Number(res.changes);
    }

    if (deleted > 0) {
      this.db.reclaimSpace();
    }
    return deleted;
  }
}
