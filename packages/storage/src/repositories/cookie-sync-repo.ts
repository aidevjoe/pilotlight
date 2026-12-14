import { randomBytes, randomUUID } from "node:crypto";
import {
  type CookieSyncLastStats,
  type CookieSyncRule,
  type CookieSyncSource,
  normalizeCookieSyncRules,
} from "@pilot/contracts";
import type { SqliteDatabase } from "../db.js";

export type CookieSyncSourceRecord = CookieSyncSource;

interface CookieSyncSourceRow {
  source_id: string;
  name: string;
  ingest_key: string;
  uuid: string;
  password: string;
  enabled: number;
  rules_json: string;
  sync_count: number;
  last_sync_at: number | null;
  last_sync_status: string | null;
  last_sync_message: string | null;
  last_sync_stats_json?: string | null;
  created_at: number;
  updated_at: number;
}

function parseRules(raw: string): CookieSyncRule[] {
  try {
    return normalizeCookieSyncRules(JSON.parse(raw));
  } catch {
    return [];
  }
}

function parseStats(raw: string | null | undefined): CookieSyncLastStats | undefined {
  if (!raw) return undefined;
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return undefined;
    return {
      updated: Number(obj.updated ?? 0) || 0,
      unchanged: Number(obj.unchanged ?? 0) || 0,
      skipped: Number(obj.skipped ?? 0) || 0,
      triggered: Number(obj.triggered ?? 0) || 0,
      domainCount: Number(obj.domainCount ?? 0) || 0,
      ...(typeof obj.errorCode === "string" && obj.errorCode ? { errorCode: obj.errorCode } : {}),
    };
  } catch {
    return undefined;
  }
}

function rowToRecord(row: CookieSyncSourceRow): CookieSyncSourceRecord {
  const lastSyncStatus =
    row.last_sync_status === "ok" || row.last_sync_status === "error"
      ? row.last_sync_status
      : undefined;
  const lastSyncStats = parseStats(row.last_sync_stats_json);
  return {
    sourceId: row.source_id,
    name: row.name,
    ingestKey: row.ingest_key,
    uuid: row.uuid,
    password: row.password,
    enabled: Boolean(row.enabled),
    rules: parseRules(row.rules_json),
    syncCount: row.sync_count,
    lastSyncAt: row.last_sync_at ?? undefined,
    lastSyncStatus,
    lastSyncMessage: row.last_sync_message ?? undefined,
    ...(lastSyncStats ? { lastSyncStats } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function generateIngestKey(): string {
  return `plcc_${randomBytes(20).toString("hex")}`;
}

function generateCookieCloudUuid(): string {
  return randomBytes(11).toString("base64url");
}

function generateCookieCloudPassword(): string {
  return randomBytes(16).toString("base64url");
}

export class CookieSyncRepository {
  constructor(private readonly db: SqliteDatabase) {}

  list(): CookieSyncSourceRecord[] {
    const rows = this.db.queryAll<CookieSyncSourceRow>(
      "SELECT * FROM cookie_sync_sources ORDER BY created_at DESC",
    );
    return rows.map(rowToRecord);
  }

  getById(sourceId: string): CookieSyncSourceRecord | undefined {
    const row = this.db.queryGet<CookieSyncSourceRow>(
      "SELECT * FROM cookie_sync_sources WHERE source_id = ?",
      sourceId,
    );
    return row ? rowToRecord(row) : undefined;
  }

  getByIngestKey(ingestKey: string): CookieSyncSourceRecord | undefined {
    const row = this.db.queryGet<CookieSyncSourceRow>(
      "SELECT * FROM cookie_sync_sources WHERE ingest_key = ?",
      ingestKey,
    );
    return row ? rowToRecord(row) : undefined;
  }

  create(input: {
    name: string;
    uuid?: string;
    password?: string;
    enabled?: boolean;
    rules?: CookieSyncRule[];
  }): CookieSyncSourceRecord {
    const now = Date.now();
    const sourceId = `cc_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const ingestKey = generateIngestKey();
    const uuid = input.uuid?.trim() || generateCookieCloudUuid();
    const password = input.password?.trim() || generateCookieCloudPassword();
    const enabled = input.enabled ?? true;
    const rules = normalizeCookieSyncRules(input.rules ?? []);

    this.db.raw
      .prepare(
        `INSERT INTO cookie_sync_sources
          (source_id, name, ingest_key, uuid, password, enabled, rules_json, sync_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        sourceId,
        input.name.trim(),
        ingestKey,
        uuid,
        password,
        enabled ? 1 : 0,
        JSON.stringify(rules),
        now,
        now,
      );

    const created = this.getById(sourceId);
    if (!created) {
      throw new Error(`Failed to reload created cookie sync source: ${sourceId}`);
    }
    return created;
  }

  /**
   * 备份恢复专用幂等写入：按 `sourceId` 插入或更新（保留原 `ingestKey`、`uuid` 与 `password`）。
   */
  upsert(input: {
    sourceId: string;
    name: string;
    ingestKey: string;
    uuid: string;
    password: string;
    enabled?: boolean;
    rules?: CookieSyncRule[];
  }): CookieSyncSourceRecord {
    const now = Date.now();
    const existing = this.getById(input.sourceId);
    const rules = normalizeCookieSyncRules(input.rules ?? []);
    const enabled = input.enabled ?? true;

    if (existing) {
      this.db.raw
        .prepare(
          `UPDATE cookie_sync_sources
           SET name = ?, ingest_key = ?, uuid = ?, password = ?, enabled = ?, rules_json = ?, updated_at = ?
           WHERE source_id = ?`,
        )
        .run(
          input.name.trim(),
          input.ingestKey.trim(),
          input.uuid.trim(),
          input.password.trim(),
          enabled ? 1 : 0,
          JSON.stringify(rules),
          now,
          input.sourceId,
        );
    } else {
      this.db.raw
        .prepare(
          `INSERT INTO cookie_sync_sources
            (source_id, name, ingest_key, uuid, password, enabled, rules_json, sync_count, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        )
        .run(
          input.sourceId,
          input.name.trim(),
          input.ingestKey.trim(),
          input.uuid.trim(),
          input.password.trim(),
          enabled ? 1 : 0,
          JSON.stringify(rules),
          now,
          now,
        );
    }
    const saved = this.getById(input.sourceId);
    if (!saved) {
      throw new Error(`Failed to reload upserted cookie sync source: ${input.sourceId}`);
    }
    return saved;
  }

  update(
    sourceId: string,
    patch: {
      name?: string;
      uuid?: string;
      password?: string;
      enabled?: boolean;
      rules?: CookieSyncRule[];
    },
  ): CookieSyncSourceRecord | undefined {
    const existing = this.getById(sourceId);
    if (!existing) return undefined;
    const now = Date.now();
    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
    const nextUuid = patch.uuid !== undefined ? patch.uuid.trim() : existing.uuid;
    const nextPassword = patch.password !== undefined ? patch.password.trim() : existing.password;
    const nextEnabled = patch.enabled !== undefined ? patch.enabled : existing.enabled;
    const nextRules =
      patch.rules !== undefined ? normalizeCookieSyncRules(patch.rules) : existing.rules;

    this.db.raw
      .prepare(
        `UPDATE cookie_sync_sources
         SET name = ?, uuid = ?, password = ?, enabled = ?, rules_json = ?, updated_at = ?
         WHERE source_id = ?`,
      )
      .run(
        nextName,
        nextUuid,
        nextPassword,
        nextEnabled ? 1 : 0,
        JSON.stringify(nextRules),
        now,
        sourceId,
      );

    return this.getById(sourceId);
  }

  rotateCredentials(
    sourceId: string,
    options?: { rotatePassword?: boolean },
  ): CookieSyncSourceRecord | undefined {
    const existing = this.getById(sourceId);
    if (!existing) return undefined;
    const now = Date.now();
    const nextIngestKey = generateIngestKey();
    const nextPassword = options?.rotatePassword
      ? generateCookieCloudPassword()
      : existing.password;

    this.db.raw
      .prepare(
        `UPDATE cookie_sync_sources
         SET ingest_key = ?, password = ?, updated_at = ?
         WHERE source_id = ?`,
      )
      .run(nextIngestKey, nextPassword, now, sourceId);

    return this.getById(sourceId);
  }

  recordSyncResult(
    sourceId: string,
    result: {
      status: "ok" | "error";
      message: string;
      stats?: CookieSyncLastStats;
      incrementCount?: boolean;
    },
  ): void {
    const now = Date.now();
    const delta = result.incrementCount ? 1 : 0;
    this.db.raw
      .prepare(
        `UPDATE cookie_sync_sources
         SET sync_count = sync_count + ?,
             last_sync_at = ?,
             last_sync_status = ?,
             last_sync_message = ?,
             last_sync_stats_json = ?,
             updated_at = ?
         WHERE source_id = ?`,
      )
      .run(
        delta,
        now,
        result.status,
        result.message.slice(0, 500),
        result.stats ? JSON.stringify(result.stats) : null,
        now,
        sourceId,
      );
  }

  delete(sourceId: string): boolean {
    const info = this.db.raw
      .prepare("DELETE FROM cookie_sync_sources WHERE source_id = ?")
      .run(sourceId);
    return Number(info.changes ?? 0) > 0;
  }
}
