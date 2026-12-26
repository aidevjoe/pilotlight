import { chmodSync, closeSync, constants, mkdirSync, openSync } from "node:fs";
import path from "node:path";
import {
  DatabaseSync,
  type SQLInputValue,
  type StatementResultingChanges,
  type StatementSync,
} from "node:sqlite";
import { initSchema } from "./schema.js";

export type TransactionMode = "DEFERRED" | "IMMEDIATE" | "EXCLUSIVE";

function precreateDatabaseFile(resolvedPath: string): void {
  if (process.platform === "win32") {
    return;
  }
  try {
    const fd = openSync(
      resolvedPath,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
      0o600,
    );
    closeSync(fd);
  } catch {
    // Ignore EEXIST (already created) or unsupported filesystems
  }
}

function hardenDatabaseFilePermissions(resolvedPath: string): void {
  if (process.platform === "win32") {
    return;
  }
  for (const target of [resolvedPath, `${resolvedPath}-wal`, `${resolvedPath}-shm`]) {
    try {
      chmodSync(target, 0o600);
    } catch {
      // Ignore ENOENT (file not created yet) or unsupported filesystems (e.g. SMB/CIFS mounts)
    }
  }
}

const MAX_PREPARED_STATEMENTS = 256;

export class SqliteDatabase {
  readonly path: string;
  readonly raw: DatabaseSync;
  private readonly stmtCache = new Map<string, StatementSync>();
  private transactionDepth = 0;

  constructor(dbPath: string) {
    this.path = dbPath;
    const resolvedPath = dbPath === ":memory:" ? null : path.resolve(dbPath);
    if (resolvedPath) {
      mkdirSync(path.dirname(resolvedPath), { recursive: true, mode: 0o700 });
      precreateDatabaseFile(resolvedPath);
    }
    this.raw = new DatabaseSync(dbPath);

    this.raw.exec("PRAGMA foreign_keys = ON;");
    this.raw.exec("PRAGMA busy_timeout = 5000;");
    this.raw.exec("PRAGMA temp_store = MEMORY;");
    if (resolvedPath) {
      this.raw.exec("PRAGMA auto_vacuum = INCREMENTAL;");
      this.raw.exec("PRAGMA journal_mode = WAL;");
      // WAL 模式下使用 NORMAL 同步级别，显著减少高频日志写入的 fsync 开销
      this.raw.exec("PRAGMA synchronous = NORMAL;");
      // 8 MiB 页缓存，覆盖热表索引的同时避免历史截图 Blob 长期占用过多常驻内存
      this.raw.exec("PRAGMA cache_size = -8000;");
    }

    initSchema(this.raw);
    if (resolvedPath) {
      hardenDatabaseFilePermissions(resolvedPath);
    }
  }

  /** 获取或缓存预编译语句（LRU），避免高频固定 SQL 反复解析编译，同时防止冷门动态 SQL 长期占满槽位。 */
  prepare(sql: string): StatementSync {
    const cached = this.stmtCache.get(sql);
    if (cached) {
      this.stmtCache.delete(sql);
      this.stmtCache.set(sql, cached);
      return cached;
    }
    const stmt = this.raw.prepare(sql);
    if (this.stmtCache.size >= MAX_PREPARED_STATEMENTS) {
      const oldestKey = this.stmtCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.stmtCache.delete(oldestKey);
      }
    }
    this.stmtCache.set(sql, stmt);
    return stmt;
  }

  /** 当前连接是否正处于 `withTransaction` 事务内。 */
  isInTransaction(): boolean {
    return this.transactionDepth > 0;
  }

  /** 执行返回多行的参数化只读查询，收口 node:sqlite 行类型断言。 */
  queryAll<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.prepare(sql).all(...params) as unknown as T[];
  }

  /** 执行返回单行的参数化只读查询，收口 node:sqlite 行类型断言。 */
  queryGet<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.prepare(sql).get(...params) as unknown as T | undefined;
  }

  /** 执行参数化写入语句并返回变更统计。 */
  execute(sql: string, ...params: SQLInputValue[]): StatementResultingChanges {
    return this.prepare(sql).run(...params);
  }

  /**
   * 回收已删除记录释放的空闲页并截断 WAL，真正缩小磁盘上的 .sqlite / .sqlite-wal 文件体积。
   */
  reclaimSpace(): void {
    if (this.path === ":memory:") {
      return;
    }
    try {
      this.raw.exec("PRAGMA incremental_vacuum;");
      this.raw.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      this.raw.exec("PRAGMA optimize;");
    } catch {
      // 忽略只读或锁忙等非致命回收异常，留待下次清理周期重试
    }
    hardenDatabaseFilePermissions(path.resolve(this.path));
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
    this.stmtCache.clear();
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
