import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { initSchema } from "./schema.js";

export type TransactionMode = "DEFERRED" | "IMMEDIATE" | "EXCLUSIVE";

export class SqliteDatabase {
  readonly path: string;
  readonly raw: DatabaseSync;

  constructor(dbPath: string) {
    this.path = dbPath;
    if (dbPath !== ":memory:") {
      mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.raw = new DatabaseSync(dbPath);

    this.raw.exec("PRAGMA foreign_keys = ON;");
    this.raw.exec("PRAGMA busy_timeout = 5000;");
    if (dbPath !== ":memory:") {
      this.raw.exec("PRAGMA journal_mode = WAL;");
    }

    initSchema(this.raw);
  }

  withTransaction<T>(fn: () => T, mode: TransactionMode = "DEFERRED"): T {
    this.raw.exec(`BEGIN ${mode};`);
    try {
      const result = fn();
      this.raw.exec("COMMIT;");
      return result;
    } catch (error) {
      try {
        this.raw.exec("ROLLBACK;");
      } catch {
        // Ignore rollback errors if the transaction was already rolled back by SQLite.
      }
      throw error;
    }
  }

  close(): void {
    this.raw.close();
  }
}

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
