import type { SqliteDatabase } from "../db.js";

export interface MarketSourceRecord {
  id: string;
  name: string;
  kind: "local" | "http";
  location: string;
  enabled: boolean;
  updatedAt: number;
}

interface RawRow {
  source_id: string;
  name: string;
  kind: string;
  location: string;
  enabled: number;
  updated_at: number;
}

function mapRow(row: RawRow): MarketSourceRecord {
  return {
    id: String(row.source_id),
    name: String(row.name),
    kind: row.kind === "local" ? "local" : "http",
    location: String(row.location),
    enabled: Number(row.enabled) !== 0,
    updatedAt: Number(row.updated_at),
  };
}

export class MarketSourceRepository {
  constructor(private readonly db: SqliteDatabase) {}

  upsert(input: Omit<MarketSourceRecord, "updatedAt">): MarketSourceRecord {
    const updatedAt = Date.now();
    this.db.raw
      .prepare(`
        INSERT INTO market_sources (source_id, name, kind, location, enabled, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_id) DO UPDATE SET
          name = excluded.name,
          kind = excluded.kind,
          location = excluded.location,
          enabled = excluded.enabled,
          updated_at = excluded.updated_at
      `)
      .run(input.id, input.name, input.kind, input.location, input.enabled ? 1 : 0, updatedAt);
    return { ...input, updatedAt };
  }

  list(options?: { enabledOnly?: boolean }): MarketSourceRecord[] {
    const sql = options?.enabledOnly
      ? "SELECT * FROM market_sources WHERE enabled = 1 ORDER BY source_id ASC"
      : "SELECT * FROM market_sources ORDER BY source_id ASC";
    const rows = this.db.raw.prepare(sql).all() as unknown as RawRow[];
    return rows.map(mapRow);
  }

  getById(sourceId: string): MarketSourceRecord | undefined {
    const row = this.db.raw
      .prepare("SELECT * FROM market_sources WHERE source_id = ?")
      .get(sourceId) as RawRow | undefined;
    return row ? mapRow(row) : undefined;
  }

  delete(sourceId: string): boolean {
    const res = this.db.raw.prepare("DELETE FROM market_sources WHERE source_id = ?").run(sourceId);
    return Number(res.changes) > 0;
  }
}
