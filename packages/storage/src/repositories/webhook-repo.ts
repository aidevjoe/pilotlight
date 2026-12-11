import { randomBytes, randomUUID } from "node:crypto";
import type { RunTargetType } from "@pilot/contracts";
import type { SqliteDatabase } from "../db.js";

export type WebhookTargetType = "script" | "schedule";

export interface WebhookRecord {
  webhookId: string;
  name: string;
  secret: string;
  targetType: WebhookTargetType;
  runTargetType: RunTargetType;
  scriptId?: string;
  entryId?: string;
  scheduleWindowId?: string;
  deviceId: string;
  defaultParams: Record<string, unknown>;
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
  target_type: string;
  run_target_type: string | null;
  script_id: string | null;
  entry_id: string | null;
  schedule_window_id: string | null;
  device_id: string;
  default_params_json: string;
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

function rowToRecord(row: WebhookRow): WebhookRecord {
  return {
    webhookId: row.webhook_id,
    name: row.name,
    secret: row.secret,
    targetType: row.target_type === "schedule" ? "schedule" : "script",
    runTargetType: row.run_target_type === "headless" ? "headless" : "device",
    scriptId: row.script_id ?? undefined,
    entryId: row.entry_id ?? undefined,
    scheduleWindowId: row.schedule_window_id ?? undefined,
    deviceId: row.device_id,
    defaultParams: parseJsonObj(row.default_params_json),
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
    targetType: WebhookTargetType;
    runTargetType?: RunTargetType;
    scriptId?: string;
    entryId?: string;
    scheduleWindowId?: string;
    deviceId: string;
    defaultParams?: Record<string, unknown>;
    enabled?: boolean;
  }): WebhookRecord {
    const now = Date.now();
    const webhookId = `wh_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const secret = `plwh_${randomBytes(20).toString("hex")}`;
    const enabled = input.enabled ?? true;
    const defaultParams = input.defaultParams ?? {};
    const runTargetType: RunTargetType = input.runTargetType === "headless" ? "headless" : "device";

    this.db.raw
      .prepare(
        `INSERT INTO webhooks
          (webhook_id, name, secret, target_type, run_target_type, script_id, entry_id, schedule_window_id, device_id, default_params_json, enabled, trigger_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        webhookId,
        input.name,
        secret,
        input.targetType,
        runTargetType,
        input.scriptId ?? null,
        input.entryId ?? null,
        input.scheduleWindowId ?? null,
        input.deviceId,
        JSON.stringify(defaultParams),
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

  update(
    webhookId: string,
    patch: {
      name?: string;
      targetType?: WebhookTargetType;
      runTargetType?: RunTargetType;
      scriptId?: string | null;
      entryId?: string | null;
      scheduleWindowId?: string | null;
      deviceId?: string;
      defaultParams?: Record<string, unknown>;
      enabled?: boolean;
    },
  ): WebhookRecord | undefined {
    const existing = this.getById(webhookId);
    if (!existing) return undefined;

    const now = Date.now();
    const nextName = patch.name ?? existing.name;
    const nextTargetType = patch.targetType ?? existing.targetType;
    const nextRunTargetType = patch.runTargetType ?? existing.runTargetType;
    const nextScriptId =
      patch.scriptId === undefined ? (existing.scriptId ?? null) : patch.scriptId;
    const nextEntryId = patch.entryId === undefined ? (existing.entryId ?? null) : patch.entryId;
    const nextScheduleId =
      patch.scheduleWindowId === undefined
        ? (existing.scheduleWindowId ?? null)
        : patch.scheduleWindowId;
    const nextDeviceId = patch.deviceId ?? existing.deviceId;
    const nextParams = patch.defaultParams ?? existing.defaultParams;
    const nextEnabled = patch.enabled ?? existing.enabled;

    this.db.raw
      .prepare(
        `UPDATE webhooks
         SET name = ?, target_type = ?, run_target_type = ?, script_id = ?, entry_id = ?, schedule_window_id = ?, device_id = ?, default_params_json = ?, enabled = ?, updated_at = ?
         WHERE webhook_id = ?`,
      )
      .run(
        nextName,
        nextTargetType,
        nextRunTargetType,
        nextScriptId,
        nextEntryId,
        nextScheduleId,
        nextDeviceId,
        JSON.stringify(nextParams),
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
