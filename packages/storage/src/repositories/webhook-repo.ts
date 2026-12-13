import { randomBytes, randomUUID } from "node:crypto";
import {
  DEFAULT_WEBHOOK_PARAM_MAPPING,
  normalizeTargetId,
  normalizeWebhookParamMapping,
  normalizeWebhookResponseMode,
  normalizeWebhookWaitSec,
  type TargetKind,
  type WebhookActionKind,
  type WebhookParamMapping,
  type WebhookResponseMode,
} from "@pilot/contracts";
import type { SqliteDatabase } from "../db.js";

export type { WebhookActionKind };

export interface WebhookRecord {
  webhookId: string;
  name: string;
  secret: string;
  actionKind: WebhookActionKind;
  targetKind: TargetKind;
  targetId: string;
  scriptId?: string;
  entryId?: string;
  scheduleId?: string;
  defaultParams: Record<string, unknown>;
  paramMapping: WebhookParamMapping;
  defaultWaitSec: number;
  responseMode: WebhookResponseMode;
  responseTemplate?: string;
  enabled: boolean;
  triggerCount: number;
  lastTriggeredAt?: number;
  lastRunId?: string;
  createdAt: number;
  updatedAt: number;
}

interface WebhookRow {
  webhook_id: string;
  name: string;
  secret: string;
  action_kind: string;
  target_kind: string;
  target_id: string;
  script_id: string | null;
  entry_id: string | null;
  schedule_id: string | null;
  default_params_json: string;
  param_mapping_json?: string | null;
  default_wait_sec?: number | null;
  response_mode?: string | null;
  response_template?: string | null;
  enabled: number;
  trigger_count: number;
  last_triggered_at: number | null;
  last_run_id: string | null;
  created_at: number;
  updated_at: number;
}

function parseJsonObj(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseParamMapping(raw: string | null | undefined): WebhookParamMapping {
  if (!raw) return { ...DEFAULT_WEBHOOK_PARAM_MAPPING, rules: [] };
  try {
    return normalizeWebhookParamMapping(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_WEBHOOK_PARAM_MAPPING, rules: [] };
  }
}

function rowToRecord(row: WebhookRow): WebhookRecord {
  const responseTemplate =
    typeof row.response_template === "string" && row.response_template.trim()
      ? row.response_template.trim()
      : undefined;
  return {
    webhookId: row.webhook_id,
    name: row.name,
    secret: row.secret,
    actionKind: row.action_kind === "schedule" ? "schedule" : "script",
    targetKind: row.target_kind === "headless" ? "headless" : "device",
    targetId: row.target_id,
    scriptId: row.script_id ?? undefined,
    entryId: row.entry_id ?? undefined,
    scheduleId: row.schedule_id ?? undefined,
    defaultParams: parseJsonObj(row.default_params_json),
    paramMapping: parseParamMapping(row.param_mapping_json),
    defaultWaitSec: normalizeWebhookWaitSec(row.default_wait_sec ?? 0),
    responseMode: normalizeWebhookResponseMode(row.response_mode),
    ...(responseTemplate ? { responseTemplate } : {}),
    enabled: Boolean(row.enabled),
    triggerCount: row.trigger_count,
    lastTriggeredAt: row.last_triggered_at ?? undefined,
    lastRunId: row.last_run_id ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class WebhookRepository {
  constructor(private readonly db: SqliteDatabase) {}

  list(): WebhookRecord[] {
    const rows = this.db.queryAll<WebhookRow>("SELECT * FROM webhooks ORDER BY created_at DESC");
    return rows.map(rowToRecord);
  }

  getById(webhookId: string): WebhookRecord | undefined {
    const row = this.db.queryGet<WebhookRow>(
      "SELECT * FROM webhooks WHERE webhook_id = ?",
      webhookId,
    );
    return row ? rowToRecord(row) : undefined;
  }

  getBySecret(secret: string): WebhookRecord | undefined {
    const row = this.db.queryGet<WebhookRow>("SELECT * FROM webhooks WHERE secret = ?", secret);
    return row ? rowToRecord(row) : undefined;
  }

  create(input: {
    name: string;
    actionKind: WebhookActionKind;
    targetKind?: TargetKind;
    targetId?: string;
    scriptId?: string;
    entryId?: string;
    scheduleId?: string;
    defaultParams?: Record<string, unknown>;
    paramMapping?: WebhookParamMapping;
    defaultWaitSec?: number;
    responseMode?: WebhookResponseMode;
    responseTemplate?: string;
    enabled?: boolean;
  }): WebhookRecord {
    const now = Date.now();
    const webhookId = `wh_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const secret = `plwh_${randomBytes(20).toString("hex")}`;
    const enabled = input.enabled ?? true;
    const defaultParams = input.defaultParams ?? {};
    const paramMapping = normalizeWebhookParamMapping(input.paramMapping);
    const defaultWaitSec = normalizeWebhookWaitSec(input.defaultWaitSec ?? 0);
    const responseMode = normalizeWebhookResponseMode(input.responseMode);
    const responseTemplate = input.responseTemplate?.trim() || null;
    const targetKind: TargetKind = input.targetKind === "headless" ? "headless" : "device";
    const targetId = normalizeTargetId(targetKind, input.targetId);

    this.db.raw
      .prepare(
        `INSERT INTO webhooks
          (webhook_id, name, secret, action_kind, target_kind, target_id, script_id, entry_id, schedule_id, default_params_json, param_mapping_json, default_wait_sec, response_mode, response_template, enabled, trigger_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        webhookId,
        input.name,
        secret,
        input.actionKind,
        targetKind,
        targetId,
        input.scriptId ?? null,
        input.entryId ?? null,
        input.scheduleId ?? null,
        JSON.stringify(defaultParams),
        JSON.stringify(paramMapping),
        defaultWaitSec,
        responseMode,
        responseTemplate,
        enabled ? 1 : 0,
        now,
        now,
      );

    const created = this.getById(webhookId);
    if (!created) {
      throw new Error(`Failed to read webhook after creation: ${webhookId}`);
    }
    return created;
  }

  upsert(input: {
    webhookId: string;
    name: string;
    secret: string;
    actionKind: WebhookActionKind;
    targetKind?: TargetKind;
    targetId?: string;
    scriptId?: string;
    entryId?: string;
    scheduleId?: string;
    defaultParams?: Record<string, unknown>;
    paramMapping?: WebhookParamMapping;
    defaultWaitSec?: number;
    responseMode?: WebhookResponseMode;
    responseTemplate?: string | null;
    enabled?: boolean;
  }): WebhookRecord {
    const now = Date.now();
    const existing = this.getById(input.webhookId);
    const targetKind: TargetKind = input.targetKind === "headless" ? "headless" : "device";
    const targetId = normalizeTargetId(targetKind, input.targetId);
    const enabled = input.enabled ?? existing?.enabled ?? true;
    const defaultParams = input.defaultParams ?? existing?.defaultParams ?? {};
    const paramMapping =
      input.paramMapping !== undefined
        ? normalizeWebhookParamMapping(input.paramMapping)
        : (existing?.paramMapping ?? { ...DEFAULT_WEBHOOK_PARAM_MAPPING, rules: [] });
    const defaultWaitSec =
      input.defaultWaitSec !== undefined
        ? normalizeWebhookWaitSec(input.defaultWaitSec)
        : (existing?.defaultWaitSec ?? 0);
    const responseMode =
      input.responseMode !== undefined
        ? normalizeWebhookResponseMode(input.responseMode)
        : (existing?.responseMode ?? "standard");
    const responseTemplate =
      input.responseTemplate === undefined
        ? (existing?.responseTemplate ?? null)
        : input.responseTemplate?.trim() || null;

    this.db.raw
      .prepare(
        `INSERT INTO webhooks
          (webhook_id, name, secret, action_kind, target_kind, target_id, script_id, entry_id, schedule_id, default_params_json, param_mapping_json, default_wait_sec, response_mode, response_template, enabled, trigger_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
         ON CONFLICT(webhook_id) DO UPDATE SET
           name = excluded.name,
           secret = excluded.secret,
           action_kind = excluded.action_kind,
           target_kind = excluded.target_kind,
           target_id = excluded.target_id,
           script_id = excluded.script_id,
           entry_id = excluded.entry_id,
           schedule_id = excluded.schedule_id,
           default_params_json = excluded.default_params_json,
           param_mapping_json = excluded.param_mapping_json,
           default_wait_sec = excluded.default_wait_sec,
           response_mode = excluded.response_mode,
           response_template = excluded.response_template,
           enabled = excluded.enabled,
           updated_at = excluded.updated_at`,
      )
      .run(
        input.webhookId,
        input.name,
        input.secret,
        input.actionKind,
        targetKind,
        targetId,
        input.scriptId ?? null,
        input.entryId ?? null,
        input.scheduleId ?? null,
        JSON.stringify(defaultParams),
        JSON.stringify(paramMapping),
        defaultWaitSec,
        responseMode,
        responseTemplate,
        enabled ? 1 : 0,
        existing?.createdAt ?? now,
        now,
      );

    const saved = this.getById(input.webhookId);
    if (!saved) {
      throw new Error(`Failed to read webhook after upsert: ${input.webhookId}`);
    }
    return saved;
  }

  update(
    webhookId: string,
    patch: {
      name?: string;
      actionKind?: WebhookActionKind;
      targetKind?: TargetKind;
      targetId?: string;
      scriptId?: string | null;
      entryId?: string | null;
      scheduleId?: string | null;
      defaultParams?: Record<string, unknown>;
      paramMapping?: WebhookParamMapping;
      defaultWaitSec?: number;
      responseMode?: WebhookResponseMode;
      responseTemplate?: string | null;
      enabled?: boolean;
    },
  ): WebhookRecord | undefined {
    const existing = this.getById(webhookId);
    if (!existing) return undefined;

    const now = Date.now();
    const nextName = patch.name ?? existing.name;
    const nextActionKind = patch.actionKind ?? existing.actionKind;
    const nextTargetKind = patch.targetKind ?? existing.targetKind;
    const nextTargetId =
      patch.targetId !== undefined
        ? normalizeTargetId(nextTargetKind, patch.targetId)
        : nextTargetKind === "headless"
          ? normalizeTargetId("headless", existing.targetId)
          : existing.targetId;
    const nextScriptId =
      patch.scriptId === undefined ? (existing.scriptId ?? null) : patch.scriptId;
    const nextEntryId = patch.entryId === undefined ? (existing.entryId ?? null) : patch.entryId;
    const nextScheduleId =
      patch.scheduleId === undefined ? (existing.scheduleId ?? null) : patch.scheduleId;
    const nextParams = patch.defaultParams ?? existing.defaultParams;
    const nextParamMapping =
      patch.paramMapping !== undefined
        ? normalizeWebhookParamMapping(patch.paramMapping)
        : existing.paramMapping;
    const nextDefaultWaitSec =
      patch.defaultWaitSec !== undefined
        ? normalizeWebhookWaitSec(patch.defaultWaitSec)
        : existing.defaultWaitSec;
    const nextResponseMode =
      patch.responseMode !== undefined
        ? normalizeWebhookResponseMode(patch.responseMode)
        : existing.responseMode;
    const nextResponseTemplate =
      patch.responseTemplate === undefined
        ? (existing.responseTemplate ?? null)
        : patch.responseTemplate?.trim() || null;
    const nextEnabled = patch.enabled ?? existing.enabled;

    this.db.raw
      .prepare(
        `UPDATE webhooks
         SET name = ?, action_kind = ?, target_kind = ?, target_id = ?, script_id = ?, entry_id = ?, schedule_id = ?, default_params_json = ?, param_mapping_json = ?, default_wait_sec = ?, response_mode = ?, response_template = ?, enabled = ?, updated_at = ?
         WHERE webhook_id = ?`,
      )
      .run(
        nextName,
        nextActionKind,
        nextTargetKind,
        nextTargetId,
        nextScriptId,
        nextEntryId,
        nextScheduleId,
        JSON.stringify(nextParams),
        JSON.stringify(nextParamMapping),
        nextDefaultWaitSec,
        nextResponseMode,
        nextResponseTemplate,
        nextEnabled ? 1 : 0,
        now,
        webhookId,
      );

    return this.getById(webhookId);
  }

  rotateSecret(webhookId: string): WebhookRecord | undefined {
    const existing = this.getById(webhookId);
    if (!existing) return undefined;
    const secret = `plwh_${randomBytes(20).toString("hex")}`;
    const now = Date.now();
    this.db.raw
      .prepare("UPDATE webhooks SET secret = ?, updated_at = ? WHERE webhook_id = ?")
      .run(secret, now, webhookId);
    return this.getById(webhookId);
  }

  markTriggered(webhookId: string, runId?: string): void {
    const now = Date.now();
    this.db.raw
      .prepare(
        `UPDATE webhooks
         SET trigger_count = trigger_count + 1, last_triggered_at = ?, last_run_id = ?, updated_at = ?
         WHERE webhook_id = ?`,
      )
      .run(now, runId ?? null, now, webhookId);
  }

  delete(webhookId: string): boolean {
    const res = this.db.raw.prepare("DELETE FROM webhooks WHERE webhook_id = ?").run(webhookId);
    return Number(res.changes) > 0;
  }
}
