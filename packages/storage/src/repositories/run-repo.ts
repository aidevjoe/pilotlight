import type {
  DeviceActionEvent,
  LogEvent,
  LogLevel,
  LogQueryFilter,
  TracePhase,
} from "@pilot/contracts";
import { type SqliteDatabase, parseJson } from "../db.js";

export type RunStatus = "queued" | "running" | "success" | "failed" | "stopped";

export interface RunFailureSnapshotMeta {
  runId: string;
  deviceId: string;
  capturedAt: number;
  mime: string;
  width: number;
  height: number;
  actions: DeviceActionEvent[];
  errorMessage?: string;
}

export interface RunFailureSnapshot extends RunFailureSnapshotMeta {
  image: Uint8Array;
}

export interface RunRecord {
  runId: string;
  deviceId: string;
  runKind: string;
  label: string;
  status: RunStatus;
  startedAt: number;
  finishedAt?: number;
  summary: Record<string, unknown>;
  /** 关联的脚本 ID；跨多脚本的队列任务为 undefined。 */
  scriptId?: string;
  /** 关联的脚本入口 ID。 */
  entryId?: string;
}

interface RunRow {
  run_id: string;
  device_id: string;
  run_kind: string;
  label: string;
  status: string;
  started_at: number;
  finished_at: number | null;
  summary_json: string;
  script_id?: string | null;
  entry_id?: string | null;
}

interface RunEventRow {
  seq: number;
  run_id: string | null;
  device_id: string | null;
  ts: number;
  level: string;
  phase: string;
  line: string;
  detail_json: string | null;
  machine_json: string | null;
}

function mapRunRow(row: RunRow): RunRecord {
  return {
    runId: String(row.run_id),
    deviceId: String(row.device_id),
    runKind: String(row.run_kind),
    label: String(row.label),
    status: String(row.status) as RunStatus,
    startedAt: Number(row.started_at),
    finishedAt: row.finished_at !== null ? Number(row.finished_at) : undefined,
    summary: parseJson<Record<string, unknown>>(row.summary_json, {}),
    scriptId: row.script_id ? String(row.script_id) : undefined,
    entryId: row.entry_id ? String(row.entry_id) : undefined,
  };
}

export class RunRepository {
  constructor(private readonly db: SqliteDatabase) {}

  createRun(input: {
    runId: string;
    deviceId: string;
    runKind: string;
    label: string;
    status?: "queued" | "running";
    startedAt?: number;
    summary?: Record<string, unknown>;
    scriptId?: string;
    entryId?: string;
  }): RunRecord {
    const record: RunRecord = {
      runId: input.runId,
      deviceId: input.deviceId,
      runKind: input.runKind,
      label: input.label,
      status: input.status ?? "running",
      startedAt: input.startedAt ?? Date.now(),
      summary: input.summary ?? {},
      scriptId: input.scriptId,
      entryId: input.entryId,
    };
    this.db.raw
      .prepare(`
        INSERT INTO runs (
          run_id, device_id, run_kind, label, status, started_at, finished_at,
          summary_json, script_id, entry_id
        )
        VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
      `)
      .run(
        record.runId,
        record.deviceId,
        record.runKind,
        record.label,
        record.status,
        record.startedAt,
        JSON.stringify(record.summary),
        record.scriptId ?? null,
        record.entryId ?? null,
      );
    return record;
  }

  markRunRunning(runId: string, startedAt = Date.now()): boolean {
    const res = this.db.raw
      .prepare(`
        UPDATE runs
        SET status = 'running', started_at = ?
        WHERE run_id = ? AND status = 'queued'
      `)
      .run(startedAt, runId);
    return Number(res.changes) > 0;
  }

  finishRun(
    runId: string,
    status: Exclude<RunStatus, "running" | "queued">,
    summary: Record<string, unknown> = {},
    finishedAt = Date.now(),
  ): boolean {
    const res = this.db.raw
      .prepare(`
        UPDATE runs
        SET status = ?, finished_at = ?, summary_json = ?
        WHERE run_id = ?
      `)
      .run(status, finishedAt, JSON.stringify(summary), runId);
    return Number(res.changes) > 0;
  }

  getRun(runIdOrSuffix: string): RunRecord | undefined {
    const exact = this.db.raw.prepare("SELECT * FROM runs WHERE run_id = ?").get(runIdOrSuffix) as
      | RunRow
      | undefined;
    if (exact) {
      return mapRunRow(exact);
    }
    const suffixMatches = this.db.raw
      .prepare("SELECT * FROM runs WHERE run_id LIKE ? ORDER BY started_at DESC LIMIT 2")
      .all(`%${runIdOrSuffix}`) as unknown as RunRow[];
    if (suffixMatches.length === 1 && suffixMatches[0]) {
      return mapRunRow(suffixMatches[0]);
    }
    return undefined;
  }

  listRuns(options?: {
    deviceId?: string;
    scriptId?: string;
    limit?: number;
  }): RunRecord[] {
    const limit = Math.max(1, Math.min(500, options?.limit ?? 50));
    const conditions: string[] = [];
    const params: Array<string | number> = [];
    if (options?.deviceId) {
      conditions.push("device_id = ?");
      params.push(options.deviceId);
    }
    if (options?.scriptId) {
      conditions.push("script_id = ?");
      params.push(options.scriptId);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.db.raw
      .prepare(`SELECT * FROM runs ${where} ORDER BY started_at DESC LIMIT ?`)
      .all(...params, limit) as unknown as RunRow[];
    return rows.map(mapRunRow);
  }

  appendEvent(event: LogEvent): LogEvent {
    const res = this.db.raw
      .prepare(`
        INSERT INTO run_events (run_id, device_id, ts, level, phase, line, detail_json, machine_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        event.runId ?? null,
        event.deviceId ?? null,
        event.ts,
        event.level,
        event.phase,
        event.line,
        event.detail ? JSON.stringify(event.detail) : null,
        event.machine ? JSON.stringify(event.machine) : null,
      );
    return {
      ...event,
      seq: Number(res.lastInsertRowid),
    };
  }

  queryEvents(filter: LogQueryFilter = {}): LogEvent[] {
    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (filter.runId) {
      const resolvedRun = this.getRun(filter.runId);
      conditions.push("run_id = ?");
      params.push(resolvedRun ? resolvedRun.runId : filter.runId);
    }
    if (filter.deviceId) {
      conditions.push("device_id = ?");
      params.push(filter.deviceId);
    }
    if (filter.sinceSeq !== undefined) {
      conditions.push("seq > ?");
      params.push(filter.sinceSeq);
    }
    if (filter.levels && filter.levels.length > 0) {
      const placeholders = filter.levels.map(() => "?").join(", ");
      conditions.push(`level IN (${placeholders})`);
      params.push(...filter.levels);
    }
    if (!filter.includeMachine && !filter.levels?.includes("debug")) {
      conditions.push("phase != 'machine'");
    }
    if (filter.grep) {
      conditions.push("line LIKE ?");
      params.push(`%${filter.grep}%`);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(2000, filter.limit ?? 200));
    const sql = `SELECT * FROM run_events ${where} ORDER BY seq ASC LIMIT ?`;
    params.push(limit);

    const rows = this.db.raw.prepare(sql).all(...params) as unknown as RunEventRow[];
    return rows.map((row) => ({
      seq: Number(row.seq),
      runId: row.run_id ? String(row.run_id) : undefined,
      deviceId: row.device_id ? String(row.device_id) : undefined,
      ts: Number(row.ts),
      level: String(row.level) as LogLevel,
      phase: String(row.phase) as TracePhase,
      line: String(row.line),
      detail: row.detail_json
        ? parseJson<Record<string, unknown> | undefined>(row.detail_json, undefined)
        : undefined,
      machine:
        filter.includeMachine && row.machine_json
          ? parseJson<Record<string, unknown> | undefined>(row.machine_json, undefined)
          : undefined,
    }));
  }

  /**
   * 把上次进程异常退出时残留的 `running` 记录收敛为 `failed`。
   *
   * 这些记录既没有运行句柄能推进（`activeRuns` 在内存里，进程一走就没了），
   * 也不会被 `clearRuns` 清理（其 SQL 明确排除 `status = 'running'`），
   * 于是会在历史页永久显示「运行中」。控制面启动时应调用一次。
   */
  markStaleRunning(reason = "Control plane exited unexpectedly; run interrupted"): number {
    const rows = this.db.raw
      .prepare("SELECT run_id, summary_json FROM runs WHERE status IN ('running', 'queued')")
      .all() as Array<{ run_id: string; summary_json: string }>;
    if (rows.length === 0) {
      return 0;
    }
    const now = Date.now();
    const update = this.db.raw.prepare(`
      UPDATE runs
      SET status = 'failed', finished_at = ?, summary_json = ?
      WHERE run_id = ? AND status IN ('running', 'queued')
    `);
    return this.db.withTransaction(() => {
      let recovered = 0;
      for (const row of rows) {
        const summary = parseJson<Record<string, unknown>>(row.summary_json, {});
        summary.reason = reason;
        summary.interrupted = true;
        const res = update.run(now, JSON.stringify(summary), row.run_id);
        if (Number(res.changes) > 0) {
          recovered += 1;
        }
      }
      return recovered;
    }, "IMMEDIATE");
  }

  pruneOldRuns(maxKeep: number): number {
    return this.pruneHistory({ maxRuns: maxKeep }).deletedRuns;
  }

  /**
   * 按保留天数（keepDays）与最大条数（maxRuns）清理已结束的历史 runs 及其关联 run_events，
   * 运行中（running）与排队中（queued）的记录始终保留。
   */
  pruneHistory(options: { keepDays?: number; maxRuns?: number; nowMs?: number } = {}): {
    deletedRuns: number;
    deletedEvents: number;
  } {
    const now = options.nowMs ?? Date.now();
    const keepDays =
      options.keepDays !== undefined && Number.isFinite(options.keepDays)
        ? Math.max(1, Math.floor(options.keepDays))
        : undefined;
    const maxRuns =
      options.maxRuns !== undefined && Number.isFinite(options.maxRuns)
        ? Math.max(1, Math.floor(options.maxRuns))
        : undefined;

    const result = this.db.withTransaction(() => {
      const toDelete = new Set<string>();

      if (keepDays !== undefined) {
        const cutoffMs = now - keepDays * 24 * 60 * 60 * 1000;
        const expired = this.db.raw
          .prepare(
            "SELECT run_id FROM runs WHERE status NOT IN ('running', 'queued') AND started_at < ?",
          )
          .all(cutoffMs) as Array<{ run_id: string }>;
        for (const row of expired) {
          toDelete.add(String(row.run_id));
        }
      }

      if (maxRuns !== undefined) {
        const overflow = this.db.raw
          .prepare(
            "SELECT run_id FROM runs WHERE status NOT IN ('running', 'queued') ORDER BY started_at DESC LIMIT -1 OFFSET ?",
          )
          .all(maxRuns) as Array<{ run_id: string }>;
        for (const row of overflow) {
          toDelete.add(String(row.run_id));
        }
      }

      if (toDelete.size === 0) {
        return { deletedRuns: 0, deletedEvents: 0 };
      }

      const ids = Array.from(toDelete);
      let deletedEvents = 0;
      let deletedRuns = 0;
      const CHUNK_SIZE = 500;
      for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
        const batch = ids.slice(i, i + CHUNK_SIZE);
        const placeholders = batch.map(() => "?").join(", ");
        this.db.raw
          .prepare(`DELETE FROM run_failure_snapshots WHERE run_id IN (${placeholders})`)
          .run(...batch);
        const evtRes = this.db.raw
          .prepare(`DELETE FROM run_events WHERE run_id IN (${placeholders})`)
          .run(...batch);
        const runRes = this.db.raw
          .prepare(`DELETE FROM runs WHERE run_id IN (${placeholders})`)
          .run(...batch);
        deletedEvents += Number(evtRes.changes);
        deletedRuns += Number(runRes.changes);
      }
      return {
        deletedRuns,
        deletedEvents,
      };
    }, "IMMEDIATE");

    if (result.deletedRuns > 0) {
      try {
        this.db.raw.exec("PRAGMA optimize");
      } catch {
        // 忽略只读或内存库下的 optimize 异常
      }
    }
    return result;
  }

  /**
   * 清理已结束的历史 runs 及其关联 run_events，正在运行的记录会被保留。
   */
  clearRuns(deviceId?: string): { deletedRuns: number; deletedEvents: number } {
    return this.db.withTransaction(() => {
      const rows = deviceId
        ? (this.db.raw
            .prepare(
              "SELECT run_id FROM runs WHERE status NOT IN ('running', 'queued') AND device_id = ?",
            )
            .all(deviceId) as Array<{ run_id: string }>)
        : (this.db.raw
            .prepare("SELECT run_id FROM runs WHERE status NOT IN ('running', 'queued')")
            .all() as Array<{
            run_id: string;
          }>);

      if (rows.length === 0) {
        return { deletedRuns: 0, deletedEvents: 0 };
      }

      const ids = rows.map((row) => String(row.run_id));
      let deletedEvents = 0;
      let deletedRuns = 0;
      const CHUNK_SIZE = 500;
      for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
        const batch = ids.slice(i, i + CHUNK_SIZE);
        const placeholders = batch.map(() => "?").join(", ");
        this.db.raw
          .prepare(`DELETE FROM run_failure_snapshots WHERE run_id IN (${placeholders})`)
          .run(...batch);
        const evtRes = this.db.raw
          .prepare(`DELETE FROM run_events WHERE run_id IN (${placeholders})`)
          .run(...batch);
        const runRes = this.db.raw
          .prepare(`DELETE FROM runs WHERE run_id IN (${placeholders})`)
          .run(...batch);
        deletedEvents += Number(evtRes.changes);
        deletedRuns += Number(runRes.changes);
      }

      return {
        deletedRuns,
        deletedEvents,
      };
    }, "IMMEDIATE");
  }

  saveFailureSnapshot(input: RunFailureSnapshot, maxKeep = 100): void {
    const cap = Math.max(1, Math.floor(maxKeep));
    this.db.withTransaction(() => {
      this.db.raw
        .prepare(`
          INSERT OR REPLACE INTO run_failure_snapshots (
            run_id, device_id, captured_at, mime, width, height, image_blob, actions_json, error_message
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          input.runId,
          input.deviceId,
          input.capturedAt,
          input.mime,
          input.width,
          input.height,
          input.image,
          JSON.stringify(input.actions),
          input.errorMessage ?? null,
        );
      this.db.raw
        .prepare(`
          DELETE FROM run_failure_snapshots
          WHERE run_id IN (
            SELECT run_id FROM run_failure_snapshots
            ORDER BY captured_at DESC
            LIMIT -1 OFFSET ?
          )
        `)
        .run(cap);
    }, "IMMEDIATE");
  }

  getFailureSnapshotMeta(runIdOrSuffix: string): RunFailureSnapshotMeta | undefined {
    const resolved = this.getRun(runIdOrSuffix);
    const targetId = resolved ? resolved.runId : runIdOrSuffix;
    const row = this.db.raw
      .prepare(`
        SELECT run_id, device_id, captured_at, mime, width, height, actions_json, error_message
        FROM run_failure_snapshots
        WHERE run_id = ?
      `)
      .get(targetId) as
      | {
          run_id: string;
          device_id: string;
          captured_at: number;
          mime: string;
          width: number;
          height: number;
          actions_json: string;
          error_message: string | null;
        }
      | undefined;
    if (!row) return undefined;
    return {
      runId: String(row.run_id),
      deviceId: String(row.device_id),
      capturedAt: Number(row.captured_at),
      mime: String(row.mime),
      width: Number(row.width),
      height: Number(row.height),
      actions: parseJson<DeviceActionEvent[]>(row.actions_json, []),
      errorMessage: row.error_message ? String(row.error_message) : undefined,
    };
  }

  getFailureSnapshot(runIdOrSuffix: string): RunFailureSnapshot | undefined {
    const resolved = this.getRun(runIdOrSuffix);
    const targetId = resolved ? resolved.runId : runIdOrSuffix;
    const row = this.db.raw
      .prepare("SELECT * FROM run_failure_snapshots WHERE run_id = ?")
      .get(targetId) as
      | {
          run_id: string;
          device_id: string;
          captured_at: number;
          mime: string;
          width: number;
          height: number;
          image_blob: Uint8Array;
          actions_json: string;
          error_message: string | null;
        }
      | undefined;
    if (!row) return undefined;
    return {
      runId: String(row.run_id),
      deviceId: String(row.device_id),
      capturedAt: Number(row.captured_at),
      mime: String(row.mime),
      width: Number(row.width),
      height: Number(row.height),
      image:
        row.image_blob instanceof Uint8Array
          ? row.image_blob
          : new Uint8Array(row.image_blob as ArrayBuffer),
      actions: parseJson<DeviceActionEvent[]>(row.actions_json, []),
      errorMessage: row.error_message ? String(row.error_message) : undefined,
    };
  }

  hasFailureSnapshot(runId: string): boolean {
    const row = this.db.raw
      .prepare("SELECT 1 AS ok FROM run_failure_snapshots WHERE run_id = ?")
      .get(runId) as { ok?: number } | undefined;
    return Boolean(row?.ok);
  }

  /**
   * 清理非运行中任务的决策日志事件；可选按 deviceId 过滤。
   */
  clearEvents(deviceId?: string): number {
    return this.db.withTransaction(() => {
      const runningRows = deviceId
        ? (this.db.raw
            .prepare(
              "SELECT run_id FROM runs WHERE status IN ('running', 'queued') AND device_id = ?",
            )
            .all(deviceId) as Array<{ run_id: string }>)
        : (this.db.raw
            .prepare("SELECT run_id FROM runs WHERE status IN ('running', 'queued')")
            .all() as Array<{
            run_id: string;
          }>);
      const runningIds = runningRows.map((row) => String(row.run_id));

      if (deviceId) {
        if (runningIds.length > 0) {
          const placeholders = runningIds.map(() => "?").join(", ");
          const res = this.db.raw
            .prepare(
              `DELETE FROM run_events WHERE device_id = ? AND (run_id IS NULL OR run_id NOT IN (${placeholders}))`,
            )
            .run(deviceId, ...runningIds);
          return Number(res.changes);
        }
        const res = this.db.raw.prepare("DELETE FROM run_events WHERE device_id = ?").run(deviceId);
        return Number(res.changes);
      }

      if (runningIds.length > 0) {
        const placeholders = runningIds.map(() => "?").join(", ");
        const res = this.db.raw
          .prepare(`DELETE FROM run_events WHERE run_id IS NULL OR run_id NOT IN (${placeholders})`)
          .run(...runningIds);
        return Number(res.changes);
      }
      const res = this.db.raw.prepare("DELETE FROM run_events").run();
      return Number(res.changes);
    }, "IMMEDIATE");
  }
}
