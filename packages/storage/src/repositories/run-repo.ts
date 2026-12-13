import {
  type DeviceActionEvent,
  type LogEvent,
  type LogLevel,
  type LogQueryFilter,
  normalizeTargetId,
  type TargetKind,
  type TracePhase,
} from "@pilot/contracts";
import { parseJson, type SqliteDatabase } from "../db.js";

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

export type RunAccountOutcome = "success" | "expired" | "blocked" | "failed";

export interface RunAccountMeta {
  envId: string;
  envName: string;
  remark?: string;
  tags?: string[];
  accountOutcome?: RunAccountOutcome;
}

export interface RunArtifactRecord {
  artifactId: string;
  runId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  relPath: string;
  createdAt: number;
}

export interface RunRecord {
  runId: string;
  targetKind: TargetKind;
  targetId: string;
  runKind: string;
  label: string;
  status: RunStatus;
  startedAt: number;
  finishedAt?: number;
  summary: Record<string, unknown>;
  /** 脚本通过 `ctx.run.setOutput` 或返回值 `data`/`output` 产出的结构化数据（上限 64 KB）。 */
  output?: Record<string, unknown>;
  /** 关联附件数量（仅当存在附件或聚合查询时填充）。 */
  artifactCount?: number;
  /** 关联的脚本 ID；跨多脚本的队列任务为 undefined。 */
  scriptId?: string;
  /** 关联的脚本入口 ID。 */
  entryId?: string;
  /** 多账号扇出批次 ID；普通运行为 undefined。 */
  batchId?: string;
  /** 多账号扇出时关联的账号元数据与归类结果。 */
  account?: RunAccountMeta;
}

interface RunRow {
  run_id: string;
  target_kind: string;
  target_id: string;
  run_kind: string;
  label: string;
  status: string;
  started_at: number;
  finished_at: number | null;
  summary_json: string;
  output_json?: string | null;
  script_id?: string | null;
  entry_id?: string | null;
  batch_id?: string | null;
  account_json?: string | null;
}

interface RunArtifactRow {
  artifact_id: string;
  run_id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  rel_path: string;
  created_at: number;
}

interface RunEventRow {
  seq: number;
  run_id: string | null;
  target_kind: string | null;
  target_id: string | null;
  ts: number;
  level: string;
  phase: string;
  line: string;
  detail_json: string | null;
  machine_json: string | null;
}

function mapRunRow(row: RunRow, artifactCount?: number): RunRecord {
  const account = row.account_json
    ? parseJson<RunAccountMeta | undefined>(row.account_json, undefined)
    : undefined;
  const output = row.output_json
    ? parseJson<Record<string, unknown> | undefined>(row.output_json, undefined)
    : undefined;
  return {
    runId: String(row.run_id),
    targetKind: row.target_kind === "headless" ? "headless" : "device",
    targetId: String(row.target_id),
    runKind: String(row.run_kind),
    label: String(row.label),
    status: String(row.status) as RunStatus,
    startedAt: Number(row.started_at),
    finishedAt: row.finished_at !== null ? Number(row.finished_at) : undefined,
    summary: parseJson<Record<string, unknown>>(row.summary_json, {}),
    ...(output && typeof output === "object" && !Array.isArray(output) ? { output } : {}),
    ...(artifactCount && artifactCount > 0 ? { artifactCount } : {}),
    scriptId: row.script_id ? String(row.script_id) : undefined,
    entryId: row.entry_id ? String(row.entry_id) : undefined,
    batchId: row.batch_id ? String(row.batch_id) : undefined,
    account,
  };
}

function mapArtifactRow(row: RunArtifactRow): RunArtifactRecord {
  return {
    artifactId: String(row.artifact_id),
    runId: String(row.run_id),
    name: String(row.name),
    mimeType: String(row.mime_type),
    sizeBytes: Number(row.size_bytes),
    relPath: String(row.rel_path),
    createdAt: Number(row.created_at),
  };
}

export class RunRepository {
  constructor(private readonly db: SqliteDatabase) {}

  createRun(input: {
    runId: string;
    targetKind?: TargetKind;
    targetId?: string;
    runKind: string;
    label: string;
    status?: "queued" | "running";
    startedAt?: number;
    summary?: Record<string, unknown>;
    scriptId?: string;
    entryId?: string;
    batchId?: string;
    account?: RunAccountMeta;
  }): RunRecord {
    const targetKind: TargetKind = input.targetKind ?? "device";
    const targetId = normalizeTargetId(targetKind, input.targetId);
    const record: RunRecord = {
      runId: input.runId,
      targetKind,
      targetId,
      runKind: input.runKind,
      label: input.label,
      status: input.status ?? "running",
      startedAt: input.startedAt ?? Date.now(),
      summary: input.summary ?? {},
      scriptId: input.scriptId,
      entryId: input.entryId,
      batchId: input.batchId,
      account: input.account,
    };
    this.db.raw
      .prepare(`
        INSERT INTO runs (
          run_id, target_kind, target_id, run_kind, label, status, started_at, finished_at,
          summary_json, script_id, entry_id, batch_id, account_json
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
      `)
      .run(
        record.runId,
        record.targetKind,
        record.targetId,
        record.runKind,
        record.label,
        record.status,
        record.startedAt,
        JSON.stringify(record.summary),
        record.scriptId ?? null,
        record.entryId ?? null,
        record.batchId ?? null,
        record.account ? JSON.stringify(record.account) : null,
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
    output?: Record<string, unknown>,
  ): boolean {
    const outputJson =
      output &&
      typeof output === "object" &&
      !Array.isArray(output) &&
      Object.keys(output).length > 0
        ? JSON.stringify(output)
        : null;
    const res = this.db.raw
      .prepare(`
        UPDATE runs
        SET status = ?, finished_at = ?, summary_json = ?, output_json = COALESCE(?, output_json)
        WHERE run_id = ?
      `)
      .run(status, finishedAt, JSON.stringify(summary), outputJson, runId);
    return Number(res.changes) > 0;
  }

  updateRunOutput(runId: string, output: Record<string, unknown> | undefined): boolean {
    const outputJson =
      output &&
      typeof output === "object" &&
      !Array.isArray(output) &&
      Object.keys(output).length > 0
        ? JSON.stringify(output)
        : null;
    const res = this.db.raw
      .prepare(`
        UPDATE runs
        SET output_json = ?
        WHERE run_id = ?
      `)
      .run(outputJson, runId);
    return Number(res.changes) > 0;
  }

  updateRunAccount(runId: string, account: RunAccountMeta): boolean {
    const res = this.db.raw
      .prepare(`
        UPDATE runs
        SET account_json = ?
        WHERE run_id = ?
      `)
      .run(JSON.stringify(account), runId);
    return Number(res.changes) > 0;
  }

  getRun(runIdOrSuffix: string): RunRecord | undefined {
    const exact = this.db.raw.prepare("SELECT * FROM runs WHERE run_id = ?").get(runIdOrSuffix) as
      | RunRow
      | undefined;
    if (exact) {
      const counts = this.countArtifactsByRunIds([String(exact.run_id)]);
      return mapRunRow(exact, counts.get(String(exact.run_id)));
    }
    const suffixMatches = this.db.queryAll<RunRow>(
      "SELECT * FROM runs WHERE run_id LIKE ? ORDER BY started_at DESC LIMIT 2",
      `%${runIdOrSuffix}`,
    );
    if (suffixMatches.length === 1 && suffixMatches[0]) {
      const id = String(suffixMatches[0].run_id);
      const counts = this.countArtifactsByRunIds([id]);
      return mapRunRow(suffixMatches[0], counts.get(id));
    }
    return undefined;
  }

  listRuns(options?: {
    targetKind?: TargetKind;
    targetId?: string;
    scriptId?: string;
    batchId?: string;
    sinceMs?: number;
    limit?: number;
  }): RunRecord[] {
    const maxLimit = options?.sinceMs !== undefined ? 5000 : 500;
    const limit = Math.max(1, Math.min(maxLimit, options?.limit ?? 50));
    const conditions: string[] = [];
    const params: Array<string | number> = [];
    if (options?.targetKind) {
      conditions.push("target_kind = ?");
      params.push(options.targetKind);
    }
    if (options?.targetId) {
      conditions.push("target_id = ?");
      params.push(options.targetId);
    }
    if (options?.scriptId) {
      conditions.push("script_id = ?");
      params.push(options.scriptId);
    }
    if (options?.batchId) {
      conditions.push("batch_id = ?");
      params.push(options.batchId);
    }
    if (options?.sinceMs !== undefined && Number.isFinite(options.sinceMs)) {
      conditions.push("started_at >= ?");
      params.push(Math.floor(options.sinceMs));
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.db.queryAll<RunRow>(
      `SELECT * FROM runs ${where} ORDER BY started_at DESC LIMIT ?`,
      ...params,
      limit,
    );
    const counts = this.countArtifactsByRunIds(rows.map((r) => String(r.run_id)));
    return rows.map((row) => mapRunRow(row, counts.get(String(row.run_id))));
  }

  addArtifact(record: RunArtifactRecord): RunArtifactRecord {
    this.db.raw
      .prepare(`
        INSERT INTO run_artifacts (
          artifact_id, run_id, name, mime_type, size_bytes, rel_path, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        record.artifactId,
        record.runId,
        record.name,
        record.mimeType,
        record.sizeBytes,
        record.relPath,
        record.createdAt,
      );
    return record;
  }

  listArtifacts(runIdOrSuffix: string): RunArtifactRecord[] {
    const resolved = this.getRun(runIdOrSuffix);
    const targetId = resolved ? resolved.runId : runIdOrSuffix;
    const rows = this.db.queryAll<RunArtifactRow>(
      "SELECT * FROM run_artifacts WHERE run_id = ? ORDER BY created_at ASC",
      targetId,
    );
    return rows.map(mapArtifactRow);
  }

  getArtifact(runIdOrSuffix: string, artifactId: string): RunArtifactRecord | undefined {
    const resolved = this.getRun(runIdOrSuffix);
    const targetId = resolved ? resolved.runId : runIdOrSuffix;
    const row = this.db.raw
      .prepare("SELECT * FROM run_artifacts WHERE run_id = ? AND artifact_id = ?")
      .get(targetId, artifactId) as RunArtifactRow | undefined;
    return row ? mapArtifactRow(row) : undefined;
  }

  countArtifactsByRunIds(runIds: readonly string[]): Map<string, number> {
    const out = new Map<string, number>();
    if (runIds.length === 0) return out;
    const CHUNK = 400;
    for (let i = 0; i < runIds.length; i += CHUNK) {
      const batch = runIds.slice(i, i + CHUNK);
      const placeholders = batch.map(() => "?").join(", ");
      const rows = this.db.raw
        .prepare(
          `SELECT run_id, COUNT(*) AS cnt FROM run_artifacts WHERE run_id IN (${placeholders}) GROUP BY run_id`,
        )
        .all(...batch) as Array<{ run_id: string; cnt: number }>;
      for (const row of rows) {
        out.set(String(row.run_id), Number(row.cnt));
      }
    }
    return out;
  }

  listExistingRunIds(): Set<string> {
    const rows = this.db.raw.prepare("SELECT run_id FROM runs").all() as Array<{ run_id: string }>;
    return new Set(rows.map((r) => String(r.run_id)));
  }

  appendEvent(event: LogEvent): LogEvent {
    const res = this.db.raw
      .prepare(`
        INSERT INTO run_events (run_id, target_kind, target_id, ts, level, phase, line, detail_json, machine_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        event.runId ?? null,
        event.targetKind ?? null,
        event.targetId ?? null,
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
    if (filter.targetKind) {
      conditions.push("target_kind = ?");
      params.push(filter.targetKind);
    }
    if (filter.targetId) {
      conditions.push("target_id = ?");
      params.push(filter.targetId);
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

    const rows = this.db.queryAll<RunEventRow>(sql, ...params);
    return rows.map((row) => ({
      seq: Number(row.seq),
      runId: row.run_id ? String(row.run_id) : undefined,
      targetKind:
        row.target_kind === "headless" || row.target_kind === "device"
          ? row.target_kind
          : undefined,
      targetId: row.target_id ? String(row.target_id) : undefined,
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

  pruneHistory(options: { keepDays?: number; maxRuns?: number; nowMs?: number } = {}): {
    deletedRuns: number;
    deletedEvents: number;
    deletedRunIds: string[];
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
        return { deletedRuns: 0, deletedEvents: 0, deletedRunIds: [] as string[] };
      }

      const ids = Array.from(toDelete);
      let deletedEvents = 0;
      let deletedRuns = 0;
      const CHUNK_SIZE = 500;
      for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
        const batch = ids.slice(i, i + CHUNK_SIZE);
        const placeholders = batch.map(() => "?").join(", ");
        this.db.raw
          .prepare(`DELETE FROM run_artifacts WHERE run_id IN (${placeholders})`)
          .run(...batch);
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
        deletedRunIds: ids,
      };
    }, "IMMEDIATE");

    if (result.deletedRuns > 0 || result.deletedEvents > 0) {
      this.db.reclaimSpace();
    }
    return result;
  }

  /**
   * 清理已结束的历史 runs 及其关联 run_events，正在运行的记录会被保留。
   */
  clearRuns(options?: { targetKind?: TargetKind; targetId?: string }): {
    deletedRuns: number;
    deletedEvents: number;
    deletedRunIds: string[];
  } {
    const result = this.db.withTransaction(() => {
      const conditions = ["status NOT IN ('running', 'queued')"];
      const params: string[] = [];
      if (options?.targetKind) {
        conditions.push("target_kind = ?");
        params.push(options.targetKind);
      }
      if (options?.targetId) {
        conditions.push("target_id = ?");
        params.push(options.targetId);
      }
      const rows = this.db.raw
        .prepare(`SELECT run_id FROM runs WHERE ${conditions.join(" AND ")}`)
        .all(...params) as Array<{ run_id: string }>;

      if (rows.length === 0) {
        return { deletedRuns: 0, deletedEvents: 0, deletedRunIds: [] as string[] };
      }

      const ids = rows.map((row) => String(row.run_id));
      let deletedEvents = 0;
      let deletedRuns = 0;
      const CHUNK_SIZE = 500;
      for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
        const batch = ids.slice(i, i + CHUNK_SIZE);
        const placeholders = batch.map(() => "?").join(", ");
        this.db.raw
          .prepare(`DELETE FROM run_artifacts WHERE run_id IN (${placeholders})`)
          .run(...batch);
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
        deletedRunIds: ids,
      };
    }, "IMMEDIATE");

    if (result.deletedRuns > 0 || result.deletedEvents > 0) {
      this.db.reclaimSpace();
    }
    return result;
  }

  saveFailureSnapshot(input: RunFailureSnapshot, maxKeep = 100): void {
    const cap = Math.max(1, Math.floor(maxKeep));
    const pruned = this.db.withTransaction(() => {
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
      const delRes = this.db.raw
        .prepare(`
          DELETE FROM run_failure_snapshots
          WHERE run_id IN (
            SELECT run_id FROM run_failure_snapshots
            ORDER BY captured_at DESC
            LIMIT -1 OFFSET ?
          )
        `)
        .run(cap);
      return Number(delRes.changes);
    }, "IMMEDIATE");
    if (pruned > 0) {
      this.db.reclaimSpace();
    }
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
   * 清理非运行中任务的决策日志事件；可选按 targetKind / targetId 过滤。
   */
  clearEvents(options?: { targetKind?: TargetKind; targetId?: string }): number {
    const deleted = this.db.withTransaction(() => {
      const runConds = ["status IN ('running', 'queued')"];
      const runParams: string[] = [];
      if (options?.targetKind) {
        runConds.push("target_kind = ?");
        runParams.push(options.targetKind);
      }
      if (options?.targetId) {
        runConds.push("target_id = ?");
        runParams.push(options.targetId);
      }
      const runningRows = this.db.raw
        .prepare(`SELECT run_id FROM runs WHERE ${runConds.join(" AND ")}`)
        .all(...runParams) as Array<{ run_id: string }>;
      const runningIds = runningRows.map((row) => String(row.run_id));

      const delConds: string[] = [];
      const delParams: string[] = [];
      if (options?.targetKind) {
        delConds.push("target_kind = ?");
        delParams.push(options.targetKind);
      }
      if (options?.targetId) {
        delConds.push("target_id = ?");
        delParams.push(options.targetId);
      }
      if (runningIds.length > 0) {
        const placeholders = runningIds.map(() => "?").join(", ");
        delConds.push(`(run_id IS NULL OR run_id NOT IN (${placeholders}))`);
        delParams.push(...runningIds);
      }

      const where = delConds.length > 0 ? `WHERE ${delConds.join(" AND ")}` : "";
      const res = this.db.raw.prepare(`DELETE FROM run_events ${where}`).run(...delParams);
      return Number(res.changes);
    }, "IMMEDIATE");

    if (deleted > 0) {
      this.db.reclaimSpace();
    }
    return deleted;
  }
}
