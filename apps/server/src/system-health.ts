import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { TargetKind } from "@pilot/contracts";
import type { ControlPlaneContext } from "./context.js";
import { parseScriptTargetId } from "./scripts/script-entries.js";

const STALE_SCHEDULE_DAYS = 30;
const NEW_SCHEDULE_GRACE_DAYS = 7;

export interface DirectoryDiskUsage {
  path: string;
  bytes: number;
  fileCount: number;
}

export type ZombieScheduleReason =
  | "empty_steps"
  | "missing_script"
  | "disabled_script"
  | "missing_device"
  | "disabled_device"
  | "stale_no_runs";

export interface ZombieScheduleItem {
  scheduleId: string;
  label: string;
  targetKind: TargetKind;
  reason: ZombieScheduleReason;
  detail: string;
  lastFiredAt: number | null;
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
  schedules: {
    totalCount: number;
    enabledCount: number;
    zombieCount: number;
    zombies: ZombieScheduleItem[];
  };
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

function detectZombieSchedules(
  ctx: ControlPlaneContext,
  nowMs: number,
): StorageHealthReport["schedules"] {
  const schedules = ctx.scheduleRepo.listSchedules();
  const scriptsById = new Map(ctx.scriptRepo.list().map((s) => [s.scriptId, s]));
  const devicesById = new Map(ctx.deviceRepo.list().map((d) => [d.deviceId, d]));

  // 查询 schedules.updated_at 与 schedule_states.lastFiredAt 聚合，避免 N+1 查询
  const scheduleMetaRows = ctx.db.queryAll<{ schedule_id: string; updated_at: number }>(
    "SELECT schedule_id, updated_at FROM schedules",
  );
  const updatedAtById = new Map(
    scheduleMetaRows.map((r) => [r.schedule_id, Number(r.updated_at ?? 0)]),
  );

  const stateRows = ctx.db.queryAll<{ schedule_id: string; state_json: string }>(
    "SELECT schedule_id, state_json FROM schedule_states",
  );
  const lastFiredById = new Map<string, number>();
  for (const row of stateRows) {
    try {
      const parsed = JSON.parse(row.state_json) as { lastFiredAt?: unknown };
      if (typeof parsed.lastFiredAt === "number" && Number.isFinite(parsed.lastFiredAt)) {
        const prev = lastFiredById.get(row.schedule_id) ?? 0;
        if (parsed.lastFiredAt > prev) {
          lastFiredById.set(row.schedule_id, parsed.lastFiredAt);
        }
      }
    } catch {
      // ignore malformed state_json
    }
  }

  const zombies: ZombieScheduleItem[] = [];
  let enabledCount = 0;
  const staleCutoffMs = nowMs - STALE_SCHEDULE_DAYS * 86_400_000;
  const newGraceCutoffMs = nowMs - NEW_SCHEDULE_GRACE_DAYS * 86_400_000;

  for (const schedule of schedules) {
    if (!schedule.enabled) continue;
    enabledCount += 1;

    const targetKind: TargetKind = schedule.targetKind === "headless" ? "headless" : "device";
    const lastFiredAt = lastFiredById.get(schedule.id) ?? null;
    const updatedAt = updatedAtById.get(schedule.id) ?? nowMs;

    const steps = Array.isArray(schedule.steps) ? schedule.steps : [];
    if (steps.length === 0) {
      zombies.push({
        scheduleId: schedule.id,
        label: schedule.label,
        targetKind,
        reason: "empty_steps",
        detail: "",
        lastFiredAt,
      });
      continue;
    }

    const missingScripts: string[] = [];
    const disabledScripts: string[] = [];
    for (const step of steps) {
      const parsed = parseScriptTargetId(step);
      if (!parsed) continue;
      const rec = scriptsById.get(parsed.scriptId);
      if (!rec) {
        missingScripts.push(parsed.scriptId);
      } else if (!rec.enabled) {
        disabledScripts.push(rec.name || parsed.scriptId);
      }
    }

    if (missingScripts.length > 0) {
      zombies.push({
        scheduleId: schedule.id,
        label: schedule.label,
        targetKind,
        reason: "missing_script",
        detail: missingScripts.join(", "),
        lastFiredAt,
      });
      continue;
    }

    if (disabledScripts.length > 0) {
      zombies.push({
        scheduleId: schedule.id,
        label: schedule.label,
        targetKind,
        reason: "disabled_script",
        detail: disabledScripts.join(", "),
        lastFiredAt,
      });
      continue;
    }

    if (targetKind === "device") {
      const boundIds = Array.isArray(schedule.targetIds)
        ? schedule.targetIds.filter((id) => typeof id === "string" && id.trim().length > 0)
        : [];
      if (boundIds.length > 0) {
        const matched = boundIds
          .map((id) => devicesById.get(id))
          .filter((d): d is NonNullable<typeof d> => Boolean(d));
        if (matched.length === 0) {
          zombies.push({
            scheduleId: schedule.id,
            label: schedule.label,
            targetKind,
            reason: "missing_device",
            detail: boundIds.join(", "),
            lastFiredAt,
          });
          continue;
        }
        if (matched.every((d) => !d.enabled)) {
          zombies.push({
            scheduleId: schedule.id,
            label: schedule.label,
            targetKind,
            reason: "disabled_device",
            detail: matched.map((d) => d.name || d.deviceId).join(", "),
            lastFiredAt,
          });
          continue;
        }
      } else {
        const allDevices = [...devicesById.values()];
        if (allDevices.length === 0) {
          zombies.push({
            scheduleId: schedule.id,
            label: schedule.label,
            targetKind,
            reason: "missing_device",
            detail: "",
            lastFiredAt,
          });
          continue;
        }
        if (allDevices.every((d) => !d.enabled)) {
          zombies.push({
            scheduleId: schedule.id,
            label: schedule.label,
            targetKind,
            reason: "disabled_device",
            detail: "",
            lastFiredAt,
          });
          continue;
        }
      }
    }

    // 长期未触发（超过 30 天未运行，且配置已存在超过 7 天，避免刚创建即误报）
    if (
      (lastFiredAt !== null && lastFiredAt < staleCutoffMs) ||
      (lastFiredAt === null && updatedAt > 0 && updatedAt < newGraceCutoffMs)
    ) {
      zombies.push({
        scheduleId: schedule.id,
        label: schedule.label,
        targetKind,
        reason: "stale_no_runs",
        detail: "",
        lastFiredAt,
      });
    }
  }

  return {
    totalCount: schedules.length,
    enabledCount,
    zombieCount: zombies.length,
    zombies,
  };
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

  const schedules = detectZombieSchedules(ctx, nowMs);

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
    schedules,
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
