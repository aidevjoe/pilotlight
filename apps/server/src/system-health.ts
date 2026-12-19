import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { ControlPlaneContext } from "./context.js";

export interface DirectoryDiskUsage {
  path: string;
  bytes: number;
  fileCount: number;
}

export interface StorageHealthReport {
  checkedAt: number;
  sqlite: {
    path: string;
    dbBytes: number;
    walBytes: number;
    shmBytes: number;
    totalBytes: number;
    pageSize: number;
    pageCount: number;
    freelistCount: number;
    reclaimableBytes: number;
  };
  tables: {
    runs: number;
    runEvents: number;
    runArtifacts: number;
    approvals: number;
    kvEntries: number;
    expiredKvEntries: number;
    auditLogs: number;
  };
  directories: {
    artifacts: DirectoryDiskUsage;
    approvalAttachments: DirectoryDiskUsage;
    scripts: DirectoryDiskUsage;
  };
  totalTrackedBytes: number;
}

export interface StorageReclaimResult {
  ok: true;
  prunedRuns: number;
  prunedEvents: number;
  removedOrphanArtifacts: number;
  removedOrphanApprovals: number;
  prunedExpiredKv: number;
  reclaimedBytes: number;
  sqliteBeforeBytes: number;
  sqliteAfterBytes: number;
  health: StorageHealthReport;
}

function statSizeSafe(filePath: string): number {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() ? stat.size : 0;
  } catch {
    return 0;
  }
}

async function measureDirectoryUsage(dirPath: string): Promise<DirectoryDiskUsage> {
  let bytes = 0;
  let fileCount = 0;

  async function walk(current: string, depth: number): Promise<void> {
    if (depth > 8) return;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        try {
          const st = await fsp.stat(fullPath);
          bytes += st.size;
          fileCount += 1;
        } catch {
          // 忽略并发删除的文件
        }
      }
    }
  }

  await walk(dirPath, 0);
  return { path: dirPath, bytes, fileCount };
}

function queryScalarNumber(ctx: ControlPlaneContext, sql: string): number {
  try {
    const row = ctx.db.raw.prepare(sql).get() as Record<string, unknown> | undefined;
    if (!row) return 0;
    const first = Object.values(row)[0];
    return Number(first ?? 0) || 0;
  } catch {
    return 0;
  }
}

async function measureTrackedStorage(ctx: ControlPlaneContext): Promise<{
  dbPath: string;
  dbBytes: number;
  walBytes: number;
  shmBytes: number;
  totalSqliteBytes: number;
  directories: StorageHealthReport["directories"];
  totalTrackedBytes: number;
}> {
  const isMemory = ctx.db.path === ":memory:";
  const dbPath = isMemory ? ":memory:" : path.resolve(ctx.db.path);
  const dbBytes = isMemory ? 0 : statSizeSafe(dbPath);
  const walBytes = isMemory ? 0 : statSizeSafe(`${dbPath}-wal`);
  const shmBytes = isMemory ? 0 : statSizeSafe(`${dbPath}-shm`);
  const totalSqliteBytes = dbBytes + walBytes + shmBytes;

  const [artifacts, approvalAttachments, scripts] = await Promise.all([
    measureDirectoryUsage(ctx.artifactStore.rootDir),
    measureDirectoryUsage(path.resolve(ctx.runtimeDir, "approval-artifacts")),
    measureDirectoryUsage(path.resolve(ctx.runtimeDir, "scripts")),
  ]);

  return {
    dbPath,
    dbBytes,
    walBytes,
    shmBytes,
    totalSqliteBytes,
    directories: {
      artifacts,
      approvalAttachments,
      scripts,
    },
    totalTrackedBytes:
      totalSqliteBytes + artifacts.bytes + approvalAttachments.bytes + scripts.bytes,
  };
}

export async function inspectStorageAndRuntimeHealth(
  ctx: ControlPlaneContext,
): Promise<StorageHealthReport> {
  const nowMs = Date.now();
  const storage = await measureTrackedStorage(ctx);

  const pageSize = queryScalarNumber(ctx, "PRAGMA page_size");
  const pageCount = queryScalarNumber(ctx, "PRAGMA page_count");
  const freelistCount = queryScalarNumber(ctx, "PRAGMA freelist_count");
  const reclaimableBytes = freelistCount * pageSize;

  const tables = {
    runs: queryScalarNumber(ctx, "SELECT COUNT(*) AS cnt FROM runs"),
    runEvents: queryScalarNumber(ctx, "SELECT COUNT(*) AS cnt FROM run_events"),
    runArtifacts: queryScalarNumber(ctx, "SELECT COUNT(*) AS cnt FROM run_artifacts"),
    approvals: queryScalarNumber(ctx, "SELECT COUNT(*) AS cnt FROM approvals"),
    kvEntries: queryScalarNumber(ctx, "SELECT COUNT(*) AS cnt FROM kv_store"),
    expiredKvEntries: ctx.kvRepo.countExpiredTtlEntries(nowMs),
    auditLogs: queryScalarNumber(ctx, "SELECT COUNT(*) AS cnt FROM audit_logs"),
  };

  return {
    checkedAt: nowMs,
    sqlite: {
      path: storage.dbPath,
      dbBytes: storage.dbBytes,
      walBytes: storage.walBytes,
      shmBytes: storage.shmBytes,
      totalBytes: storage.totalSqliteBytes,
      pageSize,
      pageCount,
      freelistCount,
      reclaimableBytes,
    },
    tables,
    directories: storage.directories,
    totalTrackedBytes: storage.totalTrackedBytes,
  };
}

export async function reclaimStorageSpace(
  ctx: ControlPlaneContext,
  opts?: { pruneHistory?: boolean },
): Promise<StorageReclaimResult> {
  // 清理前仅统计磁盘体积快照，避免重复执行全表 COUNT 与定时计划扫描
  const before = await measureTrackedStorage(ctx);

  let prunedRuns = 0;
  let prunedEvents = 0;
  if (opts?.pruneHistory !== false) {
    const retention = ctx.configRepo.getConfig().retention;
    const keepDays = retention?.keepDays ?? 14;
    const maxRuns = retention?.maxRuns ?? 300;
    const resData = ctx.runRepo.pruneHistory({ keepDays, maxRuns });
    prunedRuns = resData.deletedRuns;
    prunedEvents = resData.deletedEvents;
    if (resData.deletedRunIds.length > 0) {
      ctx.artifactStore.deleteRunArtifacts(resData.deletedRunIds);
    }
  }

  const removedOrphanArtifacts = ctx.artifactStore.cleanupOrphans();
  const removedOrphanApprovals = await ctx.approvalManager.cleanupOrphanAttachments({
    maxMtimeMs: Date.now() - 60_000,
  });
  const prunedExpiredKv = ctx.kvRepo.pruneExpiredTtlEntries();

  ctx.db.reclaimSpace();

  const after = await inspectStorageAndRuntimeHealth(ctx);
  const reclaimedBytes = Math.max(0, before.totalTrackedBytes - after.totalTrackedBytes);

  return {
    ok: true,
    prunedRuns,
    prunedEvents,
    removedOrphanArtifacts,
    removedOrphanApprovals,
    prunedExpiredKv,
    reclaimedBytes,
    sqliteBeforeBytes: before.totalSqliteBytes,
    sqliteAfterBytes: after.sqlite.totalBytes,
    health: after,
  };
}
