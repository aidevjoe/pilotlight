import type { NotificationSeverity } from "@pilot/contracts";
import { type SqliteDatabase, parseJson } from "../db.js";

export type NotifyRuleEventType =
  | "run.failed"
  | "run.finished"
  | "device.offline"
  | "patrol.blocked"
  | "asset.invalid"
  | "script.notify";

export interface NotificationRuleRecord {
  ruleId: string;
  name: string;
  enabled: boolean;
  events: NotifyRuleEventType[];
  minSeverity: NotificationSeverity;
  deviceIds: string[];
  channelIds: string[];
  cooldownSeconds: number;
  quietStart?: string;
  quietEnd?: string;
  updatedAt: number;
}

interface RawRow {
  rule_id: string;
  name: string;
  enabled: number;
  events_json: string;
  min_severity: string;
  device_ids_json: string;
  channel_ids_json: string;
  cooldown_seconds: number;
  quiet_start: string | null;
  quiet_end: string | null;
  updated_at: number;
}

function mapRow(row: RawRow): NotificationRuleRecord {
  return {
    ruleId: String(row.rule_id),
    name: String(row.name),
    enabled: Number(row.enabled) !== 0,
    events: parseJson<NotifyRuleEventType[]>(row.events_json, []),
    minSeverity: String(row.min_severity) as NotificationSeverity,
    deviceIds: parseJson<string[]>(row.device_ids_json, []),
    channelIds: parseJson<string[]>(row.channel_ids_json, []),
    cooldownSeconds: Number(row.cooldown_seconds),
    quietStart: row.quiet_start ? String(row.quiet_start) : undefined,
    quietEnd: row.quiet_end ? String(row.quiet_end) : undefined,
    updatedAt: Number(row.updated_at),
  };
}

export class NotificationRuleRepository {
  constructor(private readonly db: SqliteDatabase) {}

  upsert(input: Omit<NotificationRuleRecord, "updatedAt">): NotificationRuleRecord {
    const updatedAt = Date.now();
    this.db.raw
      .prepare(`
        INSERT INTO notification_rules (
          rule_id, name, enabled, events_json, min_severity, device_ids_json,
          channel_ids_json, cooldown_seconds, quiet_start, quiet_end, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(rule_id) DO UPDATE SET
          name = excluded.name,
          enabled = excluded.enabled,
          events_json = excluded.events_json,
          min_severity = excluded.min_severity,
          device_ids_json = excluded.device_ids_json,
          channel_ids_json = excluded.channel_ids_json,
          cooldown_seconds = excluded.cooldown_seconds,
          quiet_start = excluded.quiet_start,
          quiet_end = excluded.quiet_end,
          updated_at = excluded.updated_at
      `)
      .run(
        input.ruleId,
        input.name,
        input.enabled ? 1 : 0,
        JSON.stringify(input.events ?? []),
        input.minSeverity ?? "info",
        JSON.stringify(input.deviceIds ?? []),
        JSON.stringify(input.channelIds ?? []),
        input.cooldownSeconds ?? 60,
        input.quietStart ?? null,
        input.quietEnd ?? null,
        updatedAt,
      );
    return { ...input, updatedAt };
  }

  list(options?: { enabledOnly?: boolean }): NotificationRuleRecord[] {
    const sql = options?.enabledOnly
      ? "SELECT * FROM notification_rules WHERE enabled = 1 ORDER BY rule_id ASC"
      : "SELECT * FROM notification_rules ORDER BY rule_id ASC";
    const rows = this.db.raw.prepare(sql).all() as unknown as RawRow[];
    return rows.map(mapRow);
  }

  delete(ruleId: string): boolean {
    const res = this.db.raw.prepare("DELETE FROM notification_rules WHERE rule_id = ?").run(ruleId);
    return Number(res.changes) > 0;
  }
}
