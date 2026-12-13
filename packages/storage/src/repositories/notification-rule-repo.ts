import type { NotificationEventType, NotificationSeverity } from "@pilot/contracts";
import { parseJson, type SqliteDatabase } from "../db.js";

export type NotifyRuleEventType = NotificationEventType;

export interface NotificationRuleRecord {
  ruleId: string;
  name: string;
  enabled: boolean;
  events: NotifyRuleEventType[];
  minSeverity: NotificationSeverity;
  targetIds: string[];
  channelIds: string[];
  cooldownSeconds: number;
  quietStart?: string;
  quietEnd?: string;
  /** 可选自定义标题模板（支持 `{{output.xxx}}`、`{{run.label}}`、`{{account.remark}}` 等占位符）。 */
  titleTemplate?: string;
  /** 可选自定义正文模板（支持 `{{output.xxx}}`、`{{run.label}}`、`{{body}}` 等占位符）。 */
  bodyTemplate?: string;
  updatedAt: number;
}

interface RawRow {
  rule_id: string;
  name: string;
  enabled: number;
  events_json: string;
  min_severity: string;
  target_ids_json: string;
  channel_ids_json: string;
  cooldown_seconds: number;
  quiet_start: string | null;
  quiet_end: string | null;
  title_template?: string | null;
  body_template?: string | null;
  updated_at: number;
}

function mapRow(row: RawRow): NotificationRuleRecord {
  return {
    ruleId: String(row.rule_id),
    name: String(row.name),
    enabled: Number(row.enabled) !== 0,
    events: parseJson<NotifyRuleEventType[]>(row.events_json, []),
    minSeverity: String(row.min_severity) as NotificationSeverity,
    targetIds: parseJson<string[]>(row.target_ids_json, []),
    channelIds: parseJson<string[]>(row.channel_ids_json, []),
    cooldownSeconds: Number(row.cooldown_seconds),
    quietStart: row.quiet_start ? String(row.quiet_start) : undefined,
    quietEnd: row.quiet_end ? String(row.quiet_end) : undefined,
    ...(row.title_template ? { titleTemplate: String(row.title_template) } : {}),
    ...(row.body_template ? { bodyTemplate: String(row.body_template) } : {}),
    updatedAt: Number(row.updated_at),
  };
}

export class NotificationRuleRepository {
  constructor(private readonly db: SqliteDatabase) {}

  upsert(input: Omit<NotificationRuleRecord, "updatedAt">): NotificationRuleRecord {
    const updatedAt = Date.now();
    const titleTemplate = input.titleTemplate?.trim() || undefined;
    const bodyTemplate = input.bodyTemplate?.trim() || undefined;
    this.db.raw
      .prepare(`
        INSERT INTO notification_rules (
          rule_id, name, enabled, events_json, min_severity, target_ids_json,
          channel_ids_json, cooldown_seconds, quiet_start, quiet_end,
          title_template, body_template, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(rule_id) DO UPDATE SET
          name = excluded.name,
          enabled = excluded.enabled,
          events_json = excluded.events_json,
          min_severity = excluded.min_severity,
          target_ids_json = excluded.target_ids_json,
          channel_ids_json = excluded.channel_ids_json,
          cooldown_seconds = excluded.cooldown_seconds,
          quiet_start = excluded.quiet_start,
          quiet_end = excluded.quiet_end,
          title_template = excluded.title_template,
          body_template = excluded.body_template,
          updated_at = excluded.updated_at
      `)
      .run(
        input.ruleId,
        input.name,
        input.enabled ? 1 : 0,
        JSON.stringify(input.events ?? []),
        input.minSeverity ?? "info",
        JSON.stringify(input.targetIds ?? []),
        JSON.stringify(input.channelIds ?? []),
        input.cooldownSeconds ?? 60,
        input.quietStart ?? null,
        input.quietEnd ?? null,
        titleTemplate ?? null,
        bodyTemplate ?? null,
        updatedAt,
      );
    return {
      ...input,
      ...(titleTemplate ? { titleTemplate } : { titleTemplate: undefined }),
      ...(bodyTemplate ? { bodyTemplate } : { bodyTemplate: undefined }),
      updatedAt,
    };
  }

  list(options?: { enabledOnly?: boolean }): NotificationRuleRecord[] {
    const sql = options?.enabledOnly
      ? "SELECT * FROM notification_rules WHERE enabled = 1 ORDER BY rule_id ASC"
      : "SELECT * FROM notification_rules ORDER BY rule_id ASC";
    const rows = this.db.queryAll<RawRow>(sql);
    return rows.map(mapRow);
  }

  delete(ruleId: string): boolean {
    const res = this.db.raw.prepare("DELETE FROM notification_rules WHERE rule_id = ?").run(ruleId);
    return Number(res.changes) > 0;
  }

  /** 删除通道后级联清理所有通知规则中的悬挂 channelId 引用。 */
  removeChannelFromAllRules(channelId: string): number {
    const rules = this.list();
    let updated = 0;
    for (const rule of rules) {
      if (!rule.channelIds.includes(channelId)) {
        continue;
      }
      const nextChannelIds = rule.channelIds.filter((id) => id !== channelId);
      this.upsert({
        ruleId: rule.ruleId,
        name: rule.name,
        enabled: rule.enabled,
        events: rule.events,
        minSeverity: rule.minSeverity,
        targetIds: rule.targetIds,
        channelIds: nextChannelIds,
        cooldownSeconds: rule.cooldownSeconds,
        quietStart: rule.quietStart,
        quietEnd: rule.quietEnd,
        titleTemplate: rule.titleTemplate,
        bodyTemplate: rule.bodyTemplate,
      });
      updated += 1;
    }
    return updated;
  }
}
