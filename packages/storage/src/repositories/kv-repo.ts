import type { ScopedKvStore } from "@pilot/contracts";
import { parseJson, type SqliteDatabase } from "../db.js";

export interface KvEntryRow {
  key: string;
  value: unknown;
  updatedAt: number;
  sizeBytes: number;
}

export class KvRepository {
  constructor(private readonly db: SqliteDatabase) {}

  get<T = unknown>(namespace: string, key: string): T | undefined {
    const row = this.db.raw
      .prepare("SELECT value_json FROM kv_store WHERE namespace = ? AND key = ?")
      .get(namespace, key) as { value_json: string } | undefined;
    return row ? parseJson<T | undefined>(row.value_json, undefined) : undefined;
  }

  set<T = unknown>(namespace: string, key: string, value: T): void {
    this.db.raw
      .prepare(`
        INSERT INTO kv_store (namespace, key, value_json, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(namespace, key) DO UPDATE SET
          value_json = excluded.value_json,
          updated_at = excluded.updated_at
      `)
      .run(namespace, key, JSON.stringify(value), Date.now());
  }

  delete(namespace: string, key: string): boolean {
    const res = this.db.raw
      .prepare("DELETE FROM kv_store WHERE namespace = ? AND key = ?")
      .run(namespace, key);
    return Number(res.changes) > 0;
  }

  deleteByNamespace(namespace: string): number {
    const res = this.db.raw.prepare("DELETE FROM kv_store WHERE namespace = ?").run(namespace);
    return Number(res.changes);
  }

  /**
   * 清理指定命名空间及其子命名空间（`<namespace>:*`，如多账号隔离的 `script:<id>:<envId>`）。
   */
  deleteByNamespacePrefix(namespace: string): number {
    const escaped = namespace.replace(/[\\%_]/g, "\\$&");
    const res = this.db.raw
      .prepare("DELETE FROM kv_store WHERE namespace = ? OR namespace LIKE ? ESCAPE '\\'")
      .run(namespace, `${escaped}:%`);
    return Number(res.changes);
  }

  /**
   * 列出指定命名空间及其子命名空间（`<namespace>:*`，如多账号隔离的 `script:<id>:env:<envId>`）。
   */
  listNamespacesByPrefix(namespace: string): string[] {
    const escaped = namespace.replace(/[\\%_]/g, "\\$&");
    const rows = this.db.raw
      .prepare(
        "SELECT DISTINCT namespace FROM kv_store WHERE namespace = ? OR namespace LIKE ? ESCAPE '\\' ORDER BY namespace ASC",
      )
      .all(namespace, `${escaped}:%`) as Array<{ namespace: string }>;
    return rows.map((r) => String(r.namespace));
  }

  listByNamespace(namespace: string): Record<string, unknown> {
    const rows = this.db.raw
      .prepare("SELECT key, value_json FROM kv_store WHERE namespace = ? ORDER BY key ASC")
      .all(namespace) as Array<{ key: string; value_json: string }>;
    const out: Record<string, unknown> = {};
    for (const row of rows) {
      out[String(row.key)] = parseJson(row.value_json, null);
    }
    return out;
  }

  /** 列出指定命名空间下的完整键值条目（含更新时间与序列化字节数），供 KV Inspector 使用。 */
  listEntriesByNamespace(namespace: string): KvEntryRow[] {
    const rows = this.db.raw
      .prepare(
        "SELECT key, value_json, updated_at FROM kv_store WHERE namespace = ? ORDER BY key ASC",
      )
      .all(namespace) as Array<{ key: string; value_json: string; updated_at: number }>;
    return rows.map((row) => {
      const rawJson = String(row.value_json ?? "");
      return {
        key: String(row.key),
        value: parseJson(rawJson, null),
        updatedAt: Number(row.updated_at ?? 0),
        sizeBytes: Buffer.byteLength(rawJson, "utf8"),
      };
    });
  }

  /** 统计已过期的 TTL 包装键值数量（`{"__pilotTtl":1,"exp":...}`）。 */
  countExpiredTtlEntries(nowMs = Date.now()): number {
    const rows = this.db.raw
      .prepare("SELECT value_json FROM kv_store WHERE value_json LIKE '%\"__pilotTtl\":1%'")
      .all() as Array<{ value_json: string }>;
    let count = 0;
    for (const row of rows) {
      const parsed = parseJson<{ __pilotTtl?: unknown; exp?: unknown } | null>(
        row.value_json,
        null,
      );
      if (
        parsed &&
        parsed.__pilotTtl === 1 &&
        typeof parsed.exp === "number" &&
        nowMs >= parsed.exp
      ) {
        count += 1;
      }
    }
    return count;
  }

  /** 清理已过期的 TTL 包装键值，返回实际删除条数。 */
  pruneExpiredTtlEntries(nowMs = Date.now()): number {
    const rows = this.db.raw
      .prepare(
        "SELECT namespace, key, value_json FROM kv_store WHERE value_json LIKE '%\"__pilotTtl\":1%'",
      )
      .all() as Array<{ namespace: string; key: string; value_json: string }>;
    const toDelete: Array<{ namespace: string; key: string }> = [];
    for (const row of rows) {
      const parsed = parseJson<{ __pilotTtl?: unknown; exp?: unknown } | null>(
        row.value_json,
        null,
      );
      if (
        parsed &&
        parsed.__pilotTtl === 1 &&
        typeof parsed.exp === "number" &&
        nowMs >= parsed.exp
      ) {
        toDelete.push({ namespace: String(row.namespace), key: String(row.key) });
      }
    }
    if (toDelete.length === 0) return 0;
    return this.db.withTransaction(() => {
      const stmt = this.db.raw.prepare("DELETE FROM kv_store WHERE namespace = ? AND key = ?");
      let removed = 0;
      for (const item of toDelete) {
        const res = stmt.run(item.namespace, item.key);
        removed += Number(res.changes);
      }
      return removed;
    }, "IMMEDIATE");
  }

  scope(namespace: string): ScopedKvStore {
    return {
      get: async <T = unknown>(key: string) => this.get<T>(namespace, key),
      set: async <T = unknown>(key: string, value: T) => {
        this.set(namespace, key, value);
      },
      delete: async (key: string) => {
        this.delete(namespace, key);
      },
    };
  }
}
