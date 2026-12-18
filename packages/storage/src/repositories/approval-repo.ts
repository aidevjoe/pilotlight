import { randomBytes, timingSafeEqual } from "node:crypto";
import type {
  ApprovalActionSpec,
  ApprovalAttachmentMeta,
  ApprovalFieldSpec,
  ApprovalMode,
  ApprovalRecord,
  ApprovalStatus,
  NotificationSeverity,
  TargetKind,
} from "@pilot/contracts";
import type { SqliteDatabase } from "../db.js";

interface ApprovalRow {
  approval_id: string;
  mode: string;
  status: string;
  title: string;
  body: string;
  severity: string;
  actions_json: string;
  fields_json: string | null;
  attachments_json: string | null;
  payload_json: string | null;
  script_id: string | null;
  run_id: string | null;
  target_kind: string | null;
  target_id: string | null;
  token_hash: string | null;
  chosen_action: string | null;
  resolved_by: string | null;
  note: string | null;
  response_values_json: string | null;
  triggered_run_id: string | null;
  created_at: number;
  expires_at: number;
  resolved_at: number | null;
}

function rowToRecord(row: ApprovalRow): ApprovalRecord {
  let actions: ApprovalActionSpec[] = [];
  try {
    const parsed = JSON.parse(row.actions_json) as unknown;
    if (Array.isArray(parsed)) {
      actions = parsed as ApprovalActionSpec[];
    }
  } catch {
    actions = [];
  }

  let fields: ApprovalFieldSpec[] | undefined;
  if (row.fields_json) {
    try {
      const parsed = JSON.parse(row.fields_json) as unknown;
      if (Array.isArray(parsed) && parsed.length > 0) {
        fields = parsed as ApprovalFieldSpec[];
      }
    } catch {
      fields = undefined;
    }
  }

  let attachments: ApprovalAttachmentMeta[] | undefined;
  if (row.attachments_json) {
    try {
      const parsed = JSON.parse(row.attachments_json) as unknown;
      if (Array.isArray(parsed) && parsed.length > 0) {
        attachments = parsed as ApprovalAttachmentMeta[];
      }
    } catch {
      attachments = undefined;
    }
  }

  let payload: Record<string, unknown> | undefined;
  if (row.payload_json) {
    try {
      const parsed = JSON.parse(row.payload_json) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        payload = parsed as Record<string, unknown>;
      }
    } catch {
      payload = undefined;
    }
  }

  let responseValues: Record<string, unknown> | undefined;
  if (row.response_values_json) {
    try {
      const parsed = JSON.parse(row.response_values_json) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        responseValues = parsed as Record<string, unknown>;
      }
    } catch {
      responseValues = undefined;
    }
  }

  return {
    approvalId: row.approval_id,
    mode: row.mode as ApprovalMode,
    status: row.status as ApprovalStatus,
    title: row.title,
    body: row.body,
    severity: (row.severity || "info") as NotificationSeverity,
    actions,
    ...(fields ? { fields } : {}),
    ...(attachments ? { attachments } : {}),
    ...(payload ? { payload } : {}),
    ...(row.script_id ? { scriptId: row.script_id } : {}),
    ...(row.run_id ? { runId: row.run_id } : {}),
    ...(row.target_kind ? { targetKind: row.target_kind as TargetKind } : {}),
    ...(row.target_id ? { targetId: row.target_id } : {}),
    ...(row.token_hash ? { tokenHash: row.token_hash } : {}),
    ...(row.chosen_action ? { chosenAction: row.chosen_action } : {}),
    ...(row.resolved_by ? { resolvedBy: row.resolved_by } : {}),
    ...(row.note ? { note: row.note } : {}),
    ...(responseValues ? { responseValues } : {}),
    ...(row.triggered_run_id ? { triggeredRunId: row.triggered_run_id } : {}),
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
    ...(row.resolved_at !== null && row.resolved_at !== undefined
      ? { resolvedAt: Number(row.resolved_at) }
      : {}),
  };
}

export function safeHexEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export interface CreateApprovalInput {
  approvalId?: string;
  mode: ApprovalMode;
  title: string;
  body: string;
  severity?: NotificationSeverity;
  actions: ApprovalActionSpec[];
  fields?: ApprovalFieldSpec[];
  attachments?: ApprovalAttachmentMeta[];
  payload?: Record<string, unknown>;
  scriptId?: string;
  runId?: string;
  targetKind?: TargetKind;
  targetId?: string;
  tokenHash?: string;
  createdAt?: number;
  expiresAt: number;
}

export interface ResolveApprovalCasInput {
  approvalId: string;
  chosenAction: string;
  resolvedBy: string;
  responseValues?: Record<string, unknown>;
  nowMs?: number;
  /** 若提供，则额外要求 token_hash 精确匹配（用于免会话 Token 回调防重放） */
  requireTokenHash?: string;
}

export class ApprovalRepository {
  constructor(private readonly db: SqliteDatabase) {}

  create(input: CreateApprovalInput): ApprovalRecord {
    const approvalId = input.approvalId?.trim() || `apr-${randomBytes(8).toString("hex")}`;
    const createdAt = input.createdAt ?? Date.now();
    const severity: NotificationSeverity = input.severity ?? "info";
    const fieldsJson =
      input.fields && input.fields.length > 0 ? JSON.stringify(input.fields) : null;
    const attachmentsJson =
      input.attachments && input.attachments.length > 0 ? JSON.stringify(input.attachments) : null;
    const payloadJson = input.payload ? JSON.stringify(input.payload) : null;
    this.db.raw
      .prepare(
        `INSERT INTO approvals (
           approval_id, mode, status, title, body, severity, actions_json, fields_json, attachments_json, payload_json,
           script_id, run_id, target_kind, target_id, token_hash,
           created_at, expires_at
         ) VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        approvalId,
        input.mode,
        input.title,
        input.body,
        severity,
        JSON.stringify(input.actions),
        fieldsJson,
        attachmentsJson,
        payloadJson,
        input.scriptId ?? null,
        input.runId ?? null,
        input.targetKind ?? null,
        input.targetId ?? null,
        input.tokenHash ?? null,
        createdAt,
        input.expiresAt,
      );
    const saved = this.getById(approvalId);
    if (!saved) {
      throw new Error(`Failed to persist approval ${approvalId}`);
    }
    return saved;
  }

  updateAttachments(approvalId: string, attachments: ApprovalAttachmentMeta[]): void {
    const attachmentsJson = attachments.length > 0 ? JSON.stringify(attachments) : null;
    this.db.raw
      .prepare("UPDATE approvals SET attachments_json = ? WHERE approval_id = ?")
      .run(attachmentsJson, approvalId);
  }

  listAllIds(): string[] {
    const rows = this.db.raw.prepare("SELECT approval_id FROM approvals").all() as Array<{
      approval_id: string;
    }>;
    return rows.map((r) => r.approval_id);
  }

  clearFinishedReturningIds(status?: "resolved" | "expired" | "cancelled"): string[] {
    if (status) {
      const rows = this.db.raw
        .prepare("DELETE FROM approvals WHERE status = ? RETURNING approval_id")
        .all(status) as Array<{ approval_id: string }>;
      return rows.map((r) => r.approval_id);
    }
    const rows = this.db.raw
      .prepare("DELETE FROM approvals WHERE status != 'pending' RETURNING approval_id")
      .all() as Array<{ approval_id: string }>;
    return rows.map((r) => r.approval_id);
  }

  pruneOldReturningIds(cutoffMs: number): string[] {
    const rows = this.db.raw
      .prepare(
        "DELETE FROM approvals WHERE status != 'pending' AND created_at < ? RETURNING approval_id",
      )
      .all(cutoffMs) as Array<{ approval_id: string }>;
    return rows.map((r) => r.approval_id);
  }

  getById(approvalId: string): ApprovalRecord | undefined {
    const row = this.db.raw
      .prepare("SELECT * FROM approvals WHERE approval_id = ?")
      .get(approvalId) as ApprovalRow | undefined;
    return row ? rowToRecord(row) : undefined;
  }

  list(opts?: { status?: ApprovalStatus; runId?: string; limit?: number }): ApprovalRecord[] {
    const limit = Math.max(1, Math.min(200, Math.floor(opts?.limit ?? 50)));
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (opts?.status) {
      where.push("status = ?");
      params.push(opts.status);
    }
    if (opts?.runId) {
      where.push("(run_id = ? OR triggered_run_id = ?)");
      params.push(opts.runId, opts.runId);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const orderSql = opts?.status
      ? "ORDER BY created_at DESC"
      : "ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END ASC, created_at DESC";
    const rows = this.db.raw
      .prepare(`SELECT * FROM approvals ${whereSql} ${orderSql} LIMIT ?`)
      .all(...params, limit) as unknown as ApprovalRow[];
    return rows.map(rowToRecord);
  }

  countPending(nowMs = Date.now()): number {
    const row = this.db.raw
      .prepare("SELECT COUNT(*) AS cnt FROM approvals WHERE status = 'pending' AND expires_at > ?")
      .get(nowMs) as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  countFinished(): number {
    const row = this.db.raw
      .prepare("SELECT COUNT(*) AS cnt FROM approvals WHERE status != 'pending'")
      .get() as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  countByRunId(runId: string): number {
    const row = this.db.raw
      .prepare("SELECT COUNT(*) AS cnt FROM approvals WHERE run_id = ?")
      .get(runId) as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  /**
   * 原子 CAS 决策：仅当状态仍为 pending、未过期（以及可选 token_hash 匹配）时生效，
   * 成功后立即清空 token_hash 防止重放。
   */
  resolveCas(input: ResolveApprovalCasInput): { updated: boolean; record?: ApprovalRecord } {
    const nowMs = input.nowMs ?? Date.now();
    const responseValuesJson = input.responseValues ? JSON.stringify(input.responseValues) : null;
    if (input.requireTokenHash !== undefined) {
      const existing = this.getById(input.approvalId);
      if (!existing) return { updated: false };
      if (
        existing.status !== "pending" ||
        !existing.tokenHash ||
        !safeHexEquals(existing.tokenHash, input.requireTokenHash)
      ) {
        return { updated: false, record: existing };
      }
      const res = this.db.raw
        .prepare(
          `UPDATE approvals
             SET status = 'resolved',
                 chosen_action = ?,
                 resolved_by = ?,
                 response_values_json = ?,
                 resolved_at = ?,
                 token_hash = NULL
           WHERE approval_id = ?
             AND status = 'pending'
             AND expires_at > ?
             AND token_hash = ?`,
        )
        .run(
          input.chosenAction,
          input.resolvedBy,
          responseValuesJson,
          nowMs,
          input.approvalId,
          nowMs,
          input.requireTokenHash,
        );
      return {
        updated: Number(res.changes ?? 0) > 0,
        record: this.getById(input.approvalId),
      };
    }

    const res = this.db.raw
      .prepare(
        `UPDATE approvals
           SET status = 'resolved',
               chosen_action = ?,
               resolved_by = ?,
               response_values_json = ?,
               resolved_at = ?,
               token_hash = NULL
         WHERE approval_id = ?
           AND status = 'pending'
           AND expires_at > ?`,
      )
      .run(
        input.chosenAction,
        input.resolvedBy,
        responseValuesJson,
        nowMs,
        input.approvalId,
        nowMs,
      );
    return {
      updated: Number(res.changes ?? 0) > 0,
      record: this.getById(input.approvalId),
    };
  }

  setTriggeredRunId(approvalId: string, triggeredRunId: string): void {
    this.db.raw
      .prepare("UPDATE approvals SET triggered_run_id = ? WHERE approval_id = ?")
      .run(triggeredRunId, approvalId);
  }

  cancelById(
    approvalId: string,
    resolvedBy: string,
    note?: string,
    nowMs = Date.now(),
  ): ApprovalRecord | undefined {
    const res = this.db.raw
      .prepare(
        `UPDATE approvals
           SET status = 'cancelled',
               resolved_by = ?,
               note = ?,
               resolved_at = ?,
               token_hash = NULL
         WHERE approval_id = ? AND status = 'pending'`,
      )
      .run(resolvedBy, note ?? null, nowMs, approvalId);
    if (Number(res.changes ?? 0) === 0) {
      return undefined;
    }
    return this.getById(approvalId);
  }

  cancelByRunId(runId: string, note = "Run stopped", nowMs = Date.now()): ApprovalRecord[] {
    return this.db.withTransaction(() => {
      const rows = this.db.raw
        .prepare(
          `UPDATE approvals
             SET status = 'cancelled',
                 resolved_by = 'system',
                 note = ?,
                 resolved_at = ?,
                 token_hash = NULL
           WHERE run_id = ? AND status = 'pending'
           RETURNING *`,
        )
        .all(note, nowMs, runId) as unknown as ApprovalRow[];
      return rows.map(rowToRecord);
    }, "IMMEDIATE");
  }

  /**
   * 服务端重启清扫：仅取消 `mode = 'wait'` 且仍为 `pending` 的挂起审批（对应内存中的脚本进程已不存在），
   * 保留 `mode = 'async'` 异步审批以便用户重启后继续决策。
   */
  cancelOrphanedWaitApprovals(note = "Server restarted", nowMs = Date.now()): ApprovalRecord[] {
    return this.db.withTransaction(() => {
      const rows = this.db.raw
        .prepare(
          `UPDATE approvals
             SET status = 'cancelled',
                 resolved_by = 'system',
                 note = ?,
                 resolved_at = ?,
                 token_hash = NULL
           WHERE mode = 'wait' AND status = 'pending'
           RETURNING *`,
        )
        .all(note, nowMs) as unknown as ApprovalRow[];
      return rows.map(rowToRecord);
    }, "IMMEDIATE");
  }

  expireOverdue(nowMs = Date.now()): ApprovalRecord[] {
    return this.db.withTransaction(() => {
      const rows = this.db.raw
        .prepare(
          `UPDATE approvals
             SET status = 'expired',
                 resolved_at = ?,
                 token_hash = NULL
           WHERE status = 'pending' AND expires_at <= ?
           RETURNING *`,
        )
        .all(nowMs, nowMs) as unknown as ApprovalRow[];
      return rows.map(rowToRecord);
    }, "IMMEDIATE");
  }
}
