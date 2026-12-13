import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementResultingChanges } from "node:sqlite";
import { initSchema } from "./schema.js";

export type TransactionMode = "DEFERRED" | "IMMEDIATE" | "EXCLUSIVE";

export class SqliteDatabase {
  readonly path: string;
  readonly raw: DatabaseSync;
  private transactionDepth = 0;

  constructor(dbPath: string) {
    this.path = dbPath;
    if (dbPath !== ":memory:") {
      mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.raw = new DatabaseSync(dbPath);

    this.raw.exec("PRAGMA foreign_keys = ON;");
    this.raw.exec("PRAGMA busy_timeout = 5000;");
    if (dbPath !== ":memory:") {
      this.raw.exec("PRAGMA auto_vacuum = INCREMENTAL;");
      this.raw.exec("PRAGMA journal_mode = WAL;");
    }

    initSchema(this.raw);
  }

  /** 执行返回多行的参数化只读查询，收口 node:sqlite 行类型断言。 */
  queryAll<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.raw.prepare(sql).all(...params) as unknown as T[];
  }

  /** 执行返回单行的参数化只读查询，收口 node:sqlite 行类型断言。 */
  queryGet<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.raw.prepare(sql).get(...params) as unknown as T | undefined;
  }

  /** 执行参数化写入语句并返回变更统计。 */
  execute(sql: string, ...params: SQLInputValue[]): StatementResultingChanges {
    return this.raw.prepare(sql).run(...params);
  }

  /**
   * 回收已删除记录释放的空闲页并截断 WAL，真正缩小磁盘上的 .sqlite / .sqlite-wal 文件体积。
   * - 新库（auto_vacuum = INCREMENTAL）：直接执行 incremental_vacuum，低开销原地收缩；
   * - 存量老库（auto_vacuum = NONE）：首次触发时切换为 INCREMENTAL 并执行一次 VACUUM 完成迁移与收缩。
   */
  reclaimSpace(): void {
    if (this.path === ":memory:") {
      return;
    }
    try {
      const row = this.queryGet<{ auto_vacuum?: number }>("PRAGMA auto_vacuum");
      if (Number(row?.auto_vacuum ?? 0) !== 2) {
        this.raw.exec("PRAGMA auto_vacuum = INCREMENTAL;");
        this.raw.exec("VACUUM;");
      } else {
        this.raw.exec("PRAGMA incremental_vacuum;");
      }
      this.raw.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      this.raw.exec("PRAGMA optimize;");
    } catch {
      // 忽略只读或锁忙等非致命回收异常，留待下次清理周期重试
    }
  }

  withTransaction<T>(fn: () => T, mode: TransactionMode = "DEFERRED"): T {
    if (this.transactionDepth === 0) {
      this.raw.exec(`BEGIN ${mode};`);
      this.transactionDepth = 1;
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
      } finally {
        this.transactionDepth = 0;
      }
    }

    const spName = `pilot_sp_${this.transactionDepth}`;
    this.raw.exec(`SAVEPOINT ${spName};`);
    this.transactionDepth += 1;
    try {
      const result = fn();
      this.raw.exec(`RELEASE SAVEPOINT ${spName};`);
      return result;
    } catch (error) {
      try {
        this.raw.exec(`ROLLBACK TO SAVEPOINT ${spName};`);
        this.raw.exec(`RELEASE SAVEPOINT ${spName};`);
      } catch {
        // Ignore rollback errors if the outer transaction was already rolled back by SQLite.
      }
      throw error;
    } finally {
      this.transactionDepth -= 1;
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
