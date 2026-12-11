import type {
  NotificationChannelConfig,
  NotificationChannelType,
  NotificationDeliveryLog,
  NotificationSeverity,
} from "@pilot/contracts";
import { type SqliteDatabase, parseJson } from "../db.js";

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
  status: string;
  error_message: string | null;
  created_at: number;
}

export class NotificationRepository {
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
    const res = this.db.raw
      .prepare("DELETE FROM notification_channels WHERE channel_id = ?")
      .run(channelId);
    return Number(res.changes) > 0;
  }

  appendLog(
    entry: Omit<NotificationDeliveryLog, "id" | "createdAt"> & { createdAt?: number },
  ): NotificationDeliveryLog {
    const createdAt = entry.createdAt ?? Date.now();
    const res = this.db.raw
      .prepare(`
        INSERT INTO notification_logs (channel_id, dedup_key, severity, title, status, error_message, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        entry.channelId,
        entry.dedupKey ?? null,
        entry.severity,
        entry.title,
        entry.status,
        entry.errorMessage ?? null,
        createdAt,
      );
    return {
      id: Number(res.lastInsertRowid),
      channelId: entry.channelId,
      dedupKey: entry.dedupKey,
      severity: entry.severity,
      title: entry.title,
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
    return {
      id: Number(row.id),
      channelId: String(row.channel_id),
      dedupKey: row.dedup_key ? String(row.dedup_key) : undefined,
      severity: String(row.severity) as NotificationSeverity,
      title: String(row.title),
      status: String(row.status) as NotificationDeliveryLog["status"],
      errorMessage: row.error_message ? String(row.error_message) : undefined,
      createdAt: Number(row.created_at),
    };
  }

  listLogs(limit = 100): NotificationDeliveryLog[] {
    const rows = this.db.queryAll<LogRow>(
      "SELECT * FROM notification_logs ORDER BY id DESC LIMIT ?",
      Math.max(1, Math.min(500, limit)),
    );
    return rows.map((row) => ({
      id: Number(row.id),
      channelId: String(row.channel_id),
      dedupKey: row.dedup_key ? String(row.dedup_key) : undefined,
      severity: String(row.severity) as NotificationSeverity,
      title: String(row.title),
      status: String(row.status) as NotificationDeliveryLog["status"],
      errorMessage: row.error_message ? String(row.error_message) : undefined,
      createdAt: Number(row.created_at),
    }));
  }

  deleteLog(id: number): boolean {
    const res = this.db.raw.prepare("DELETE FROM notification_logs WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  clearLogs(): number {
    const res = this.db.raw.prepare("DELETE FROM notification_logs").run();
    return Number(res.changes);
  }
}
