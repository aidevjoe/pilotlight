import {
  type DeviceActionEvent,
  LOG_LEVELS,
  type LogEvent,
  type LogKind,
  type LogLevel,
  type LogQueryFilter,
  type LogQueryResult,
  meetsLogLevel,
  normalizeTargetId,
  type ScreenEvidenceNode,
  type ScreenEvidenceSnapshot,
  type TargetKind,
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
}

export interface RunListOptions {
  targetKind?: TargetKind;
  targetId?: string;
  scriptId?: string;
  status?: string;
  q?: string;
  sinceMs?: number;
  limit?: number;
  offset?: number;
}

export interface RunListPage {
  items: RunRecord[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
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
  kind: string;
  message: string;
  reason: string | null;
  step: string | null;
  meta_json: string | null;
  frame_seq: number | null;
}

interface RunScreenFrameRow {
  run_id: string;
  frame_seq: number;
  captured_at: number;
  package_name: string;
  source: string;
  screen_size: string;
  node_count: number;
  payload_json: string;
}

interface ScreenFramePayload {
  nodes: ScreenEvidenceNode[];
  unpositionedText?: string[];
}

function mapRunRow(row: RunRow, artifactCount?: number): RunRecord {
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

function mapScreenFrameRow(row: RunScreenFrameRow): ScreenEvidenceSnapshot {
  const payload = parseJson<ScreenFramePayload>(row.payload_json, { nodes: [] });
  return {
    frameSeq: Number(row.frame_seq),
    capturedAt: Number(row.captured_at),
    packageName: String(row.package_name),
    source: String(row.source),
    screenSize: String(row.screen_size),
    nodeCount: Number(row.node_count),
    nodes: Array.isArray(payload.nodes) ? payload.nodes : [],
    ...(Array.isArray(payload.unpositionedText) && payload.unpositionedText.length > 0
      ? { unpositionedText: payload.unpositionedText }
      : {}),
  };
}

function mapEventRow(row: RunEventRow): LogEvent {
  const meta = row.meta_json
    ? parseJson<Record<string, unknown> | undefined>(row.meta_json, undefined)
    : undefined;
  return {
    seq: Number(row.seq),
    runId: row.run_id ? String(row.run_id) : undefined,
    targetKind:
      row.target_kind === "headless" || row.target_kind === "device" ? row.target_kind : undefined,
    targetId: row.target_id ? String(row.target_id) : undefined,
    ts: Number(row.ts),
    level: String(row.level) as LogLevel,
    kind: (row.kind ? String(row.kind) : "log") as LogKind,
    message: String(row.message),
    ...(row.reason !== null ? { reason: String(row.reason) } : {}),
    ...(row.step !== null ? { step: String(row.step) } : {}),
    ...(meta ? { meta } : {}),
    ...(row.frame_seq !== null ? { frameSeq: Number(row.frame_seq) } : {}),
  };
}

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, "\\$&");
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
    };
    this.db.raw
      .prepare(`
        INSERT INTO runs (
          run_id, target_kind, target_id, run_kind, label, status, started_at, finished_at,
          summary_json, script_id, entry_id
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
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

  resolveRunId(runIdOrSuffix: string): string | undefined {
    const exact = this.db.raw
      .prepare("SELECT run_id FROM runs WHERE run_id = ?")
      .get(runIdOrSuffix) as { run_id: string } | undefined;
    if (exact) {
      return String(exact.run_id);
    }
    const suffixMatches = this.db.queryAll<{ run_id: string }>(
      "SELECT run_id FROM runs WHERE run_id LIKE ? ESCAPE '\\' ORDER BY started_at DESC LIMIT 2",
      `%${escapeLikePattern(runIdOrSuffix)}`,
    );
    if (suffixMatches.length === 1 && suffixMatches[0]) {
      return String(suffixMatches[0].run_id);
    }
    return undefined;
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
      "SELECT * FROM runs WHERE run_id LIKE ? ESCAPE '\\' ORDER BY started_at DESC LIMIT 2",
      `%${escapeLikePattern(runIdOrSuffix)}`,
    );
    if (suffixMatches.length === 1 && suffixMatches[0]) {
      const id = String(suffixMatches[0].run_id);
      const counts = this.countArtifactsByRunIds([id]);
      return mapRunRow(suffixMatches[0], counts.get(id));
    }
    return undefined;
  }

  private buildRunWhere(options?: RunListOptions): {
    where: string;
    params: Array<string | number>;
  } {
    const conditions: string[] = [];
    const params: Array<string | number> = [];
    if (options?.targetKind) {
      conditions.push("runs.target_kind = ?");
      params.push(options.targetKind);
    }
    if (options?.targetId) {
      conditions.push("runs.target_id = ?");
      params.push(options.targetId);
    }
    if (options?.scriptId) {
      conditions.push("runs.script_id = ?");
      params.push(options.scriptId);
    }
    if (options?.status) {
      conditions.push("runs.status = ?");
      params.push(options.status);
    }
    if (options?.sinceMs !== undefined && Number.isFinite(options.sinceMs)) {
      conditions.push("runs.started_at >= ?");
      params.push(Math.floor(options.sinceMs));
    }
    const q = options?.q?.trim();
    if (q) {
      const pattern = `%${escapeLikePattern(q)}%`;
      conditions.push(
        "(runs.label LIKE ? ESCAPE '\\' OR runs.target_id LIKE ? ESCAPE '\\' OR runs.target_kind LIKE ? ESCAPE '\\' OR runs.run_id LIKE ? ESCAPE '\\' OR runs.summary_json LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM devices d WHERE d.device_id = runs.target_id AND d.name LIKE ? ESCAPE '\\'))",
      );
      params.push(pattern, pattern, pattern, pattern, pattern, pattern);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    return { where, params };
  }

  private prepareRunListQuery(options?: RunListOptions): {
    where: string;
    params: Array<string | number>;
    limit: number;
    offset: number;
  } {
    const maxLimit = options?.sinceMs !== undefined ? 5000 : 500;
    const rawLimit =
      options?.limit !== undefined && Number.isFinite(options.limit) ? options.limit : 50;
    const rawOffset =
      options?.offset !== undefined && Number.isFinite(options.offset) ? options.offset : 0;
    const limit = Math.max(1, Math.min(maxLimit, Math.floor(rawLimit)));
    const offset = Math.max(0, Math.floor(rawOffset));
    const { where, params } = this.buildRunWhere(options);
    return { where, params, limit, offset };
  }

  private fetchRunRows(
    where: string,
    params: ReadonlyArray<string | number>,
    limit: number,
    offset: number,
  ): RunRecord[] {
    const rows = this.db.queryAll<RunRow>(
      `SELECT * FROM runs ${where} ORDER BY started_at DESC, rowid DESC LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    );
    const counts = this.countArtifactsByRunIds(rows.map((r) => String(r.run_id)));
    return rows.map((row) => mapRunRow(row, counts.get(String(row.run_id))));
  }

  listRunsPage(options?: RunListOptions): RunListPage {
    const { where, params, limit, offset } = this.prepareRunListQuery(options);
    const countRow = this.db.raw
      .prepare(`SELECT COUNT(*) AS cnt FROM runs ${where}`)
      .get(...params) as { cnt?: number } | undefined;
    const total = Number(countRow?.cnt ?? 0);
    const items = this.fetchRunRows(where, params, limit, offset);
    return {
      items,
      total,
      limit,
      offset,
      hasMore: offset + items.length < total,
    };
  }

  listRuns(options?: RunListOptions): RunRecord[] {
    const { where, params, limit, offset } = this.prepareRunListQuery(options);
    return this.fetchRunRows(where, params, limit, offset);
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

  // ── Deduplicated Screen Evidence Frames ────────────────────────────────────

  saveScreenFrame(runId: string, snapshot: ScreenEvidenceSnapshot): void {
    const payload: ScreenFramePayload = {
      nodes: snapshot.nodes,
      ...(snapshot.unpositionedText && snapshot.unpositionedText.length > 0
        ? { unpositionedText: snapshot.unpositionedText }
        : {}),
    };
    this.db.raw
      .prepare(`
        INSERT OR IGNORE INTO run_screen_frames (
          run_id, frame_seq, captured_at, package_name, source, screen_size, node_count, payload_json
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        runId,
        snapshot.frameSeq,
        snapshot.capturedAt,
        snapshot.packageName,
        snapshot.source,
        snapshot.screenSize,
        snapshot.nodeCount,
        JSON.stringify(payload),
      );
  }

  getScreenFrame(runIdOrSuffix: string, frameSeq: number): ScreenEvidenceSnapshot | undefined {
    const resolved = this.getRun(runIdOrSuffix);
    const targetId = resolved ? resolved.runId : runIdOrSuffix;
    const row = this.db.raw
      .prepare("SELECT * FROM run_screen_frames WHERE run_id = ? AND frame_seq = ?")
      .get(targetId, frameSeq) as RunScreenFrameRow | undefined;
    return row ? mapScreenFrameRow(row) : undefined;
  }

  getScreenFrames(
    runId: string,
    frameSeqs: readonly number[],
  ): Map<number, ScreenEvidenceSnapshot> {
    const out = new Map<number, ScreenEvidenceSnapshot>();
    const unique = Array.from(new Set(frameSeqs));
    if (unique.length === 0) return out;
    const CHUNK = 400;
    for (let i = 0; i < unique.length; i += CHUNK) {
      const batch = unique.slice(i, i + CHUNK);
      const placeholders = batch.map(() => "?").join(", ");
      const rows = this.db.queryAll<RunScreenFrameRow>(
        `SELECT * FROM run_screen_frames WHERE run_id = ? AND frame_seq IN (${placeholders})`,
        runId,
        ...batch,
      );
      for (const row of rows) {
        const mapped = mapScreenFrameRow(row);
        out.set(mapped.frameSeq, mapped);
      }
    }
    return out;
  }

  // ── Structured Log Events ──────────────────────────────────────────────────

  appendEvent(event: LogEvent): LogEvent {
    const res = this.db.raw
      .prepare(`
        INSERT INTO run_events (
          run_id, target_kind, target_id, ts, level, kind, message, reason, step, meta_json, frame_seq
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        event.runId ?? null,
        event.targetKind ?? null,
        event.targetId ?? null,
        event.ts,
        event.level,
        event.kind,
        event.message,
        event.reason ?? null,
        event.step ?? null,
        event.meta ? JSON.stringify(event.meta) : null,
        event.frameSeq ?? null,
      );
    return {
      ...event,
      seq: Number(res.lastInsertRowid),
    };
  }

  private buildEventConditions(
    filter: LogQueryFilter,
    includeCursors: boolean,
    preResolvedRunId?: string,
  ): { where: string; params: Array<string | number> } {
    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (filter.runId) {
      const resolvedId = preResolvedRunId ?? this.resolveRunId(filter.runId) ?? filter.runId;
      conditions.push("run_id = ?");
      params.push(resolvedId);
    }
    if (filter.targetKind) {
      conditions.push("target_kind = ?");
      params.push(filter.targetKind);
    }
    if (filter.targetId) {
      conditions.push("target_id = ?");
      params.push(filter.targetId);
    }
    if (includeCursors) {
      if (filter.sinceSeq !== undefined && Number.isFinite(filter.sinceSeq)) {
        conditions.push("seq > ?");
        params.push(Math.floor(filter.sinceSeq));
      }
      if (filter.beforeSeq !== undefined && Number.isFinite(filter.beforeSeq)) {
        conditions.push("seq < ?");
        params.push(Math.floor(filter.beforeSeq));
      }
    }

    const effectiveLevels: LogLevel[] | undefined = (() => {
      const minLevel = filter.minLevel;
      if (filter.levels && filter.levels.length > 0) {
        if (minLevel) {
          return filter.levels.filter((lv) => meetsLogLevel(lv, minLevel));
        }
        return filter.levels;
      }
      if (minLevel) {
        return LOG_LEVELS.filter((lv) => meetsLogLevel(lv, minLevel));
      }
      return undefined;
    })();

    if (effectiveLevels) {
      if (effectiveLevels.length === 0) {
        conditions.push("1 = 0");
      } else {
        const placeholders = effectiveLevels.map(() => "?").join(", ");
        conditions.push(`level IN (${placeholders})`);
        params.push(...effectiveLevels);
      }
    } else if (!filter.includeDebug) {
      conditions.push("level != 'debug'");
    }

    if (filter.kinds && filter.kinds.length > 0) {
      const placeholders = filter.kinds.map(() => "?").join(", ");
      conditions.push(`kind IN (${placeholders})`);
      params.push(...filter.kinds);
    }

    if (filter.grep) {
      const pattern = `%${escapeLikePattern(filter.grep)}%`;
      conditions.push(
        "(message LIKE ? ESCAPE '\\' OR reason LIKE ? ESCAPE '\\' OR step LIKE ? ESCAPE '\\' OR meta_json LIKE ? ESCAPE '\\')",
      );
      params.push(pattern, pattern, pattern, pattern);
    }

    if (filter.minFrameSeq !== undefined && Number.isFinite(filter.minFrameSeq)) {
      conditions.push("frame_seq >= ?");
      params.push(Math.floor(filter.minFrameSeq));
    }

    if (filter.maxFrameSeq !== undefined && Number.isFinite(filter.maxFrameSeq)) {
      conditions.push("frame_seq <= ?");
      params.push(Math.floor(filter.maxFrameSeq));
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    return { where, params };
  }

  private hydrateScreenEvidence(items: LogEvent[]): void {
    const byRun = new Map<string, number[]>();
    for (const evt of items) {
      if (evt.runId && evt.frameSeq !== undefined) {
        let list = byRun.get(evt.runId);
        if (!list) {
          list = [];
          byRun.set(evt.runId, list);
        }
        list.push(evt.frameSeq);
      }
    }
    if (byRun.size === 0) return;

    const loaded = new Map<string, Map<number, ScreenEvidenceSnapshot>>();
    for (const [runId, seqs] of byRun.entries()) {
      loaded.set(runId, this.getScreenFrames(runId, seqs));
    }
    for (const evt of items) {
      if (evt.runId && evt.frameSeq !== undefined) {
        const snap = loaded.get(evt.runId)?.get(evt.frameSeq);
        if (snap) {
          evt.screen = snap;
        }
      }
    }
  }

  queryEventsPage(filter: LogQueryFilter = {}): LogQueryResult {
    const limit = Math.max(1, Math.min(2000, Math.floor(filter.limit ?? 200)));
    const order = filter.order === "desc" ? "DESC" : "ASC";
    const resolvedRunId = filter.runId
      ? (this.resolveRunId(filter.runId) ?? filter.runId)
      : undefined;

    const countSpec = this.buildEventConditions(filter, false, resolvedRunId);
    const countRow = this.db.raw
      .prepare(`SELECT COUNT(*) AS cnt FROM run_events ${countSpec.where}`)
      .get(...countSpec.params) as { cnt?: number } | undefined;
    const totalCount = Number(countRow?.cnt ?? 0);

    const pageSpec = this.buildEventConditions(filter, true, resolvedRunId);
    const rows = this.db.queryAll<RunEventRow>(
      `SELECT * FROM run_events ${pageSpec.where} ORDER BY seq ${order} LIMIT ?`,
      ...pageSpec.params,
      limit + 1,
    );

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const items = sliced.map(mapEventRow);

    if (filter.includeEvidence) {
      this.hydrateScreenEvidence(items);
    }

    const firstSeq = items[0]?.seq;
    const lastSeq = items[items.length - 1]?.seq;
    return {
      items,
      totalCount,
      hasMore,
      ...(firstSeq !== undefined ? { firstSeq } : {}),
      ...(lastSeq !== undefined ? { lastSeq } : {}),
    };
  }

  /**
   * 真正的尾部日志查询：取满足条件（含可选 `beforeSeq` 游标）的最新 N 条事件，
   * 并按时间正序（`seq ASC`）返回，便于直接展示或向上翻页拼接。
   */
  tailEvents(filter: Omit<LogQueryFilter, "order"> = {}): LogQueryResult {
    const page = this.queryEventsPage({ ...filter, order: "desc" });
    const items = page.items.slice().reverse();
    const firstSeq = items[0]?.seq;
    const lastSeq = items[items.length - 1]?.seq;
    return {
      items,
      totalCount: page.totalCount,
      hasMore: page.hasMore,
      ...(firstSeq !== undefined ? { firstSeq } : {}),
      ...(lastSeq !== undefined ? { lastSeq } : {}),
    };
  }

  queryEvents(filter: LogQueryFilter = {}): LogEvent[] {
    return this.queryEventsPage(filter).items;
  }

  /**
   * 分批按 `sinceSeq` 拉取指定过滤条件下的全量日志（用于完整日志导出/下载，不受单页 2000 条限制）。
   */
  exportEvents(
    filter: Omit<LogQueryFilter, "order" | "limit" | "beforeSeq"> = {},
    maxTotal = 50_000,
  ): LogEvent[] {
    const out: LogEvent[] = [];
    let cursor = filter.sinceSeq ?? 0;
    const batchSize = 1000;
    while (out.length < maxTotal) {
      const remaining = maxTotal - out.length;
      const page = this.queryEventsPage({
        ...filter,
        sinceSeq: cursor,
        order: "asc",
        limit: Math.min(batchSize, remaining),
      });
      if (page.items.length === 0) break;
      out.push(...page.items);
      const last = page.items[page.items.length - 1]?.seq;
      if (last === undefined || !page.hasMore) break;
      cursor = last;
    }
    return out;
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

      let deletedEvents = 0;
      if (keepDays !== undefined) {
        const cutoffMs = now - keepDays * 24 * 60 * 60 * 1000;
        const orphanEvtRes = this.db.raw
          .prepare("DELETE FROM run_events WHERE run_id IS NULL AND ts < ?")
          .run(cutoffMs);
        deletedEvents += Number(orphanEvtRes.changes);
      }

      if (toDelete.size === 0) {
        return { deletedRuns: 0, deletedEvents, deletedRunIds: [] as string[] };
      }

      const ids = Array.from(toDelete);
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
        this.db.raw
          .prepare(`DELETE FROM run_screen_frames WHERE run_id IN (${placeholders})`)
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
   * 清理已结束的历史 runs 及其关联 run_events / run_screen_frames，正在运行的记录会被保留。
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
        this.db.raw
          .prepare(`DELETE FROM run_screen_frames WHERE run_id IN (${placeholders})`)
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
   * 清理非运行中任务的日志事件及孤立的屏幕观测帧；可选按 targetKind / targetId 过滤。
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
      // 同步清理已无关联日志事件的孤立屏幕帧（排除运行中任务）
      if (runningIds.length > 0) {
        const placeholders = runningIds.map(() => "?").join(", ");
        this.db.raw
          .prepare(
            `DELETE FROM run_screen_frames WHERE run_id NOT IN (${placeholders}) AND NOT EXISTS (SELECT 1 FROM run_events WHERE run_events.run_id = run_screen_frames.run_id AND run_events.frame_seq = run_screen_frames.frame_seq)`,
          )
          .run(...runningIds);
      } else {
        this.db.raw
          .prepare(
            "DELETE FROM run_screen_frames WHERE NOT EXISTS (SELECT 1 FROM run_events WHERE run_events.run_id = run_screen_frames.run_id AND run_events.frame_seq = run_screen_frames.frame_seq)",
          )
          .run();
      }
      return Number(res.changes);
    }, "IMMEDIATE");

    if (deleted > 0) {
      this.db.reclaimSpace();
    }
    return deleted;
  }
}
