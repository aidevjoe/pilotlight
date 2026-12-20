import {
  DEFAULT_NOTIFICATION_DIGEST_CONFIG,
  type NotificationChannelConfig,
  type NotificationChannelType,
  type NotificationDeliveryLog,
  type NotificationDigestConfig,
  type NotificationSeverity,
  type QuietDigestBufferEntry,
  type TargetKind,
} from "@pilot/contracts";
import { parseJson, type SqliteDatabase } from "../db.js";

const DIGEST_KV_NAMESPACE = "__pilot_notification_digest__";
const DIGEST_CONFIG_KEY = "config";
const DIGEST_STATE_KEY = "state";

export interface NotificationDigestState {
  lastDailyDigestDate?: string;
  lastDailyDigestSentAt?: number;
  lastQuietFlushAt?: number;
}

interface ChannelRow {
  channel_id: string;
  type: string;
  name: string;
  enabled: number;
  config_json: string;
  updated_at: number;
}

interface LogRow {
  id: number;
  channel_id: string;
  dedup_key: string | null;
  severity: string;
  title: string;
  body: string | null;
  run_id: string | null;
  status: string;
  error_message: string | null;
  created_at: number;
}

const MAX_STORED_LOG_BODY_CHARS = 2000;

function truncateLogBody(body?: string): string | undefined {
  if (!body) return undefined;
  if (body.length <= MAX_STORED_LOG_BODY_CHARS) return body;
  return `${body.slice(0, MAX_STORED_LOG_BODY_CHARS)}…`;
}

function mapLogRow(row: LogRow): NotificationDeliveryLog {
  return {
    id: Number(row.id),
    channelId: String(row.channel_id),
    dedupKey: row.dedup_key ? String(row.dedup_key) : undefined,
    severity: String(row.severity) as NotificationSeverity,
    title: String(row.title),
    ...(row.body ? { body: String(row.body) } : {}),
    ...(row.run_id ? { runId: String(row.run_id) } : {}),
    status: String(row.status) as NotificationDeliveryLog["status"],
    errorMessage: row.error_message ? String(row.error_message) : undefined,
    createdAt: Number(row.created_at),
  };
}

interface DigestQueueRow {
  id: number;
  channel_id: string;
  rule_id: string | null;
  quiet_end: string | null;
  severity: string;
  title: string;
  body: string;
  event_type: string | null;
  target_kind: string | null;
  target_id: string | null;
  run_id: string | null;
  dedup_key: string | null;
  created_at: number;
}

function mapDigestQueueRow(row: DigestQueueRow): QuietDigestBufferEntry {
  return {
    id: Number(row.id),
    channelId: String(row.channel_id),
    ...(row.rule_id ? { ruleId: String(row.rule_id) } : {}),
    ...(row.quiet_end ? { quietEnd: String(row.quiet_end) } : {}),
    severity: String(row.severity) as NotificationSeverity,
    title: String(row.title),
    body: String(row.body),
    ...(row.event_type ? { eventType: String(row.event_type) } : {}),
    ...(row.target_kind === "headless" || row.target_kind === "device"
      ? { targetKind: row.target_kind as TargetKind }
      : {}),
    ...(row.target_id ? { targetId: String(row.target_id) } : {}),
    ...(row.run_id ? { runId: String(row.run_id) } : {}),
    ...(row.dedup_key ? { dedupKey: String(row.dedup_key) } : {}),
    createdAt: Number(row.created_at),
  };
}

const DEFAULT_NOTIFICATION_LOG_KEEP_DAYS = 30;
const DEFAULT_NOTIFICATION_LOG_MAX_ENTRIES = 5_000;

export class NotificationRepository {
  private logWriteCount = 0;

  constructor(private readonly db: SqliteDatabase) {}

  upsertChannel(input: Omit<NotificationChannelConfig, "updatedAt">): NotificationChannelConfig {
    const updatedAt = Date.now();
    this.db.raw
      .prepare(`
        INSERT INTO notification_channels (channel_id, type, name, enabled, config_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(channel_id) DO UPDATE SET
          type = excluded.type,
          name = excluded.name,
          enabled = excluded.enabled,
          config_json = excluded.config_json,
          updated_at = excluded.updated_at
      `)
      .run(
        input.channelId,
        input.type,
        input.name,
        input.enabled ? 1 : 0,
        JSON.stringify(input.config),
        updatedAt,
      );

    return {
      ...input,
      updatedAt,
    };
  }

  listChannels(options?: { enabledOnly?: boolean }): NotificationChannelConfig[] {
    const sql = options?.enabledOnly
      ? "SELECT * FROM notification_channels WHERE enabled = 1 ORDER BY channel_id ASC"
      : "SELECT * FROM notification_channels ORDER BY channel_id ASC";
    const rows = this.db.queryAll<ChannelRow>(sql);
    return rows.map((row) => ({
      channelId: String(row.channel_id),
      type: String(row.type) as NotificationChannelType,
      name: String(row.name),
      enabled: Number(row.enabled) !== 0,
      config: parseJson<Record<string, unknown>>(row.config_json, {}),
      updatedAt: Number(row.updated_at),
    }));
  }

  deleteChannel(channelId: string): boolean {
    return this.db.withTransaction(() => {
      const res = this.db.raw
        .prepare("DELETE FROM notification_channels WHERE channel_id = ?")
        .run(channelId);
      if (Number(res.changes) > 0) {
        this.db.raw
          .prepare("DELETE FROM notification_digest_queue WHERE channel_id = ?")
          .run(channelId);
        const curDigest = this.getDigestConfig();
        if (curDigest.channelIds.includes(channelId)) {
          this.saveDigestConfig({
            channelIds: curDigest.channelIds.filter((id) => id !== channelId),
          });
        }
        return true;
      }
      return false;
    }, "IMMEDIATE");
  }

  appendLog(
    entry: Omit<NotificationDeliveryLog, "id" | "createdAt"> & { createdAt?: number },
  ): NotificationDeliveryLog {
    const createdAt = entry.createdAt ?? Date.now();
    const body = truncateLogBody(entry.body);
    const runId = entry.runId?.trim() || undefined;
    const res = this.db.raw
      .prepare(`
        INSERT INTO notification_logs (channel_id, dedup_key, severity, title, body, run_id, status, error_message, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        entry.channelId,
        entry.dedupKey ?? null,
        entry.severity,
        entry.title,
        body ?? null,
        runId ?? null,
        entry.status,
        entry.errorMessage ?? null,
        createdAt,
      );
    this.logWriteCount += 1;
    if (this.logWriteCount % 100 === 0) {
      this.pruneLogs();
    }
    return {
      id: Number(res.lastInsertRowid),
      channelId: entry.channelId,
      dedupKey: entry.dedupKey,
      severity: entry.severity,
      title: entry.title,
      ...(body ? { body } : {}),
      ...(runId ? { runId } : {}),
      status: entry.status,
      errorMessage: entry.errorMessage,
      createdAt,
    };
  }

  findRecentByDedupKey(dedupKey: string, sinceMs: number): NotificationDeliveryLog | undefined {
    const row = this.db.raw
      .prepare(`
        SELECT * FROM notification_logs
        WHERE dedup_key = ? AND status = 'sent' AND created_at >= ?
        ORDER BY created_at DESC LIMIT 1
      `)
      .get(dedupKey, sinceMs) as LogRow | undefined;
    if (!row) {
      return undefined;
    }
    return mapLogRow(row);
  }

  listLogs(limit = 100, options?: { runId?: string }): NotificationDeliveryLog[] {
    const capped = Math.max(1, Math.min(500, limit));
    const runId = options?.runId?.trim();
    const rows = runId
      ? this.db.queryAll<LogRow>(
          "SELECT * FROM notification_logs WHERE run_id = ? ORDER BY id DESC LIMIT ?",
          runId,
          capped,
        )
      : this.db.queryAll<LogRow>(
          "SELECT * FROM notification_logs ORDER BY id DESC LIMIT ?",
          capped,
        );
    return rows.map(mapLogRow);
  }

  deleteLog(id: number): boolean {
    const res = this.db.raw.prepare("DELETE FROM notification_logs WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  clearLogs(): number {
    const res = this.db.raw.prepare("DELETE FROM notification_logs").run();
    return Number(res.changes);
  }

  pruneLogs(options: { keepDays?: number; maxEntries?: number; nowMs?: number } = {}): number {
    const nowMs = options.nowMs ?? Date.now();
    const keepDays = Math.max(
      1,
      Math.floor(options.keepDays ?? DEFAULT_NOTIFICATION_LOG_KEEP_DAYS),
    );
    const maxEntries = Math.max(
      100,
      Math.floor(options.maxEntries ?? DEFAULT_NOTIFICATION_LOG_MAX_ENTRIES),
    );
    const cutoff = nowMs - keepDays * 86_400_000;
    return this.db.withTransaction(() => {
      let deleted = 0;
      const ageRes = this.db.raw
        .prepare("DELETE FROM notification_logs WHERE created_at < ?")
        .run(cutoff);
      deleted += Number(ageRes.changes ?? 0);
      const capRes = this.db.raw
        .prepare(
          `DELETE FROM notification_logs
           WHERE id IN (
             SELECT id FROM notification_logs ORDER BY id DESC LIMIT -1 OFFSET ?
           )`,
        )
        .run(maxEntries);
      deleted += Number(capRes.changes ?? 0);
      return deleted;
    }, "IMMEDIATE");
  }

  // ── Digest Config & State ──────────────────────────────────────────────────

  getDigestConfig(): NotificationDigestConfig {
    const row = this.db.raw
      .prepare("SELECT value_json FROM kv_store WHERE namespace = ? AND key = ?")
      .get(DIGEST_KV_NAMESPACE, DIGEST_CONFIG_KEY) as { value_json?: string } | undefined;
    const raw = parseJson<Partial<NotificationDigestConfig>>(row?.value_json, {});
    return {
      enabled:
        typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_NOTIFICATION_DIGEST_CONFIG.enabled,
      dailyTime:
        typeof raw.dailyTime === "string" && raw.dailyTime.trim()
          ? raw.dailyTime.trim()
          : DEFAULT_NOTIFICATION_DIGEST_CONFIG.dailyTime,
      channelIds: Array.isArray(raw.channelIds)
        ? raw.channelIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        : [...DEFAULT_NOTIFICATION_DIGEST_CONFIG.channelIds],
      bufferQuietHours:
        typeof raw.bufferQuietHours === "boolean"
          ? raw.bufferQuietHours
          : DEFAULT_NOTIFICATION_DIGEST_CONFIG.bufferQuietHours,
      attachFailureScreenshots:
        typeof raw.attachFailureScreenshots === "boolean"
          ? raw.attachFailureScreenshots
          : DEFAULT_NOTIFICATION_DIGEST_CONFIG.attachFailureScreenshots,
      includeRunOutputs:
        typeof raw.includeRunOutputs === "boolean"
          ? raw.includeRunOutputs
          : DEFAULT_NOTIFICATION_DIGEST_CONFIG.includeRunOutputs,
      skipIfEmpty:
        typeof raw.skipIfEmpty === "boolean"
          ? raw.skipIfEmpty
          : DEFAULT_NOTIFICATION_DIGEST_CONFIG.skipIfEmpty,
      maxQuietItems:
        typeof raw.maxQuietItems === "number" && Number.isInteger(raw.maxQuietItems)
          ? Math.max(10, Math.min(1000, raw.maxQuietItems))
          : DEFAULT_NOTIFICATION_DIGEST_CONFIG.maxQuietItems,
    };
  }

  saveDigestConfig(patch: Partial<NotificationDigestConfig>): NotificationDigestConfig {
    const cur = this.getDigestConfig();
    const next: NotificationDigestConfig = {
      enabled: patch.enabled ?? cur.enabled,
      dailyTime: patch.dailyTime ?? cur.dailyTime,
      channelIds: patch.channelIds ?? cur.channelIds,
      bufferQuietHours: patch.bufferQuietHours ?? cur.bufferQuietHours,
      attachFailureScreenshots: patch.attachFailureScreenshots ?? cur.attachFailureScreenshots,
      includeRunOutputs: patch.includeRunOutputs ?? cur.includeRunOutputs,
      skipIfEmpty: patch.skipIfEmpty ?? cur.skipIfEmpty,
      maxQuietItems:
        patch.maxQuietItems !== undefined
          ? Math.max(10, Math.min(1000, Math.floor(patch.maxQuietItems)))
          : cur.maxQuietItems,
    };
    this.db.raw
      .prepare(`
        INSERT INTO kv_store (namespace, key, value_json, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(namespace, key) DO UPDATE SET
          value_json = excluded.value_json,
          updated_at = excluded.updated_at
      `)
      .run(DIGEST_KV_NAMESPACE, DIGEST_CONFIG_KEY, JSON.stringify(next), Date.now());
    return next;
  }

  getDigestState(): NotificationDigestState {
    const row = this.db.raw
      .prepare("SELECT value_json FROM kv_store WHERE namespace = ? AND key = ?")
      .get(DIGEST_KV_NAMESPACE, DIGEST_STATE_KEY) as { value_json?: string } | undefined;
    return parseJson<NotificationDigestState>(row?.value_json, {});
  }

  saveDigestState(patch: Partial<NotificationDigestState>): NotificationDigestState {
    const cur = this.getDigestState();
    const next: NotificationDigestState = {
      ...cur,
      ...patch,
    };
    this.db.raw
      .prepare(`
        INSERT INTO kv_store (namespace, key, value_json, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(namespace, key) DO UPDATE SET
          value_json = excluded.value_json,
          updated_at = excluded.updated_at
      `)
      .run(DIGEST_KV_NAMESPACE, DIGEST_STATE_KEY, JSON.stringify(next), Date.now());
    return next;
  }

  // ── Quiet-Hours Digest Buffer Queue ────────────────────────────────────────

  enqueueQuietDigest(
    entry: Omit<QuietDigestBufferEntry, "id">,
    maxItems = DEFAULT_NOTIFICATION_DIGEST_CONFIG.maxQuietItems,
  ): QuietDigestBufferEntry {
    const cap = Math.max(10, Math.min(1000, Math.floor(maxItems)));
    const id = this.db.withTransaction(() => {
      const res = this.db.raw
        .prepare(`
          INSERT INTO notification_digest_queue (
            channel_id, rule_id, quiet_end, severity, title, body,
            event_type, target_kind, target_id, run_id, dedup_key, created_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          entry.channelId,
          entry.ruleId ?? null,
          entry.quietEnd ?? null,
          entry.severity,
          entry.title,
          entry.body,
          entry.eventType ?? null,
          entry.targetKind ?? null,
          entry.targetId ?? null,
          entry.runId ?? null,
          entry.dedupKey ?? null,
          entry.createdAt,
        );
      this.db.raw
        .prepare(`
          DELETE FROM notification_digest_queue
          WHERE id IN (
            SELECT id FROM notification_digest_queue
            ORDER BY id DESC
            LIMIT -1 OFFSET ?
          )
        `)
        .run(cap);
      return Number(res.lastInsertRowid);
    }, "IMMEDIATE");
    return {
      ...entry,
      id,
    };
  }

  listQuietDigest(options?: { channelId?: string; limit?: number }): QuietDigestBufferEntry[] {
    const limit = Math.max(1, Math.min(1000, options?.limit ?? 500));
    if (options?.channelId) {
      const rows = this.db.queryAll<DigestQueueRow>(
        "SELECT * FROM notification_digest_queue WHERE channel_id = ? ORDER BY created_at ASC, id ASC LIMIT ?",
        options.channelId,
        limit,
      );
      return rows.map(mapDigestQueueRow);
    }
    const rows = this.db.queryAll<DigestQueueRow>(
      "SELECT * FROM notification_digest_queue ORDER BY created_at ASC, id ASC LIMIT ?",
      limit,
    );
    return rows.map(mapDigestQueueRow);
  }

  countQuietDigest(): number {
    const row = this.db.raw
      .prepare("SELECT COUNT(*) AS cnt FROM notification_digest_queue")
      .get() as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  deleteQuietDigestByIds(ids: readonly number[]): number {
    if (ids.length === 0) return 0;
    return this.db.withTransaction(() => {
      let deleted = 0;
      const CHUNK = 400;
      for (let i = 0; i < ids.length; i += CHUNK) {
        const batch = ids.slice(i, i + CHUNK);
        const placeholders = batch.map(() => "?").join(", ");
        const res = this.db.raw
          .prepare(`DELETE FROM notification_digest_queue WHERE id IN (${placeholders})`)
          .run(...batch);
        deleted += Number(res.changes);
      }
      return deleted;
    }, "IMMEDIATE");
  }

  clearQuietDigest(): number {
    const res = this.db.raw.prepare("DELETE FROM notification_digest_queue").run();
    return Number(res.changes);
  }
}
