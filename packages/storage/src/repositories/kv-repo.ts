import type { ScopedKvStore } from "@pilot/contracts";
import { parseJson, type SqliteDatabase } from "../db.js";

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
