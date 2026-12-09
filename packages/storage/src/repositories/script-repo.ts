import type { ScriptRecord, StoredScriptManifest } from "@pilot/contracts";
import { type SqliteDatabase, parseJson } from "../db.js";

interface ScriptRow {
  script_id: string;
  name: string;
  version: string;
  runtime: string;
  source_code: string;
  manifest_json: string;
  enabled: number;
  created_at: number;
  updated_at: number;
}

function mapScriptRow(row: ScriptRow): ScriptRecord {
  return {
    scriptId: String(row.script_id),
    name: String(row.name),
    version: String(row.version),
    runtime: String(row.runtime) as ScriptRecord["runtime"],
    sourceCode: String(row.source_code),
    manifest: parseJson<StoredScriptManifest>(row.manifest_json, {
      scriptId: String(row.script_id),
      name: String(row.name),
      version: String(row.version),
      entry: "default",
      permissions: [],
    }),
    enabled: Number(row.enabled) !== 0,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export class ScriptRepository {
  constructor(private readonly db: SqliteDatabase) {}

  upsert(input: {
    scriptId: string;
    name: string;
    version: string;
    runtime: ScriptRecord["runtime"];
    sourceCode: string;
    manifest: StoredScriptManifest;
    enabled?: boolean;
  }): ScriptRecord {
    const now = Date.now();
    const existing = this.getById(input.scriptId);
    const record: ScriptRecord = {
      scriptId: input.scriptId,
      name: input.name,
      version: input.version,
      runtime: input.runtime,
      sourceCode: input.sourceCode,
      manifest: input.manifest,
      enabled: input.enabled ?? existing?.enabled ?? true,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    this.db.raw
      .prepare(`
        INSERT INTO scripts (
          script_id, name, version, runtime, source_code, manifest_json, enabled, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(script_id) DO UPDATE SET
          name = excluded.name,
          version = excluded.version,
          runtime = excluded.runtime,
          source_code = excluded.source_code,
          manifest_json = excluded.manifest_json,
          enabled = excluded.enabled,
          updated_at = excluded.updated_at
      `)
      .run(
        record.scriptId,
        record.name,
        record.version,
        record.runtime,
        record.sourceCode,
        JSON.stringify(record.manifest),
        record.enabled ? 1 : 0,
        record.createdAt,
        record.updatedAt,
      );

    return record;
  }

  getById(scriptId: string): ScriptRecord | undefined {
    const row = this.db.raw.prepare("SELECT * FROM scripts WHERE script_id = ?").get(scriptId) as
      | ScriptRow
      | undefined;
    return row ? mapScriptRow(row) : undefined;
  }

  list(options?: { enabledOnly?: boolean }): ScriptRecord[] {
    const sql = options?.enabledOnly
      ? "SELECT * FROM scripts WHERE enabled = 1 ORDER BY updated_at DESC"
      : "SELECT * FROM scripts ORDER BY updated_at DESC";
    const rows = this.db.raw.prepare(sql).all() as unknown as ScriptRow[];
    return rows.map(mapScriptRow);
  }

  delete(scriptId: string): boolean {
    const res = this.db.raw.prepare("DELETE FROM scripts WHERE script_id = ?").run(scriptId);
    return Number(res.changes) > 0;
  }
}
