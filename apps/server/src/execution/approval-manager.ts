import { createHash, randomBytes } from "node:crypto";
import {
  type ApprovalActionSpec,
  type ApprovalPublicView,
  type ApprovalRecord,
  type ApprovalResolveResult,
  type ApprovalRunScriptSpec,
  type ApprovalStatus,
  type AuditActorType,
  type NotificationSeverity,
  type TargetKind,
  toApprovalPublicView,
  ValidationError,
} from "@pilot/contracts";
import type { TypedEventBus } from "@pilot/core";
import type {
  ApprovalAsyncReceipt,
  ApprovalAsyncRequest,
  ApprovalWaitRequest,
  ApprovalWaitResult,
} from "@pilot/script-sdk";
import type { ApprovalRepository, AuditRepository } from "@pilot/storage";

const MIN_WAIT_TIMEOUT_MS = 5_000;
const DEFAULT_WAIT_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_WAIT_TIMEOUT_MS = 60 * 60 * 1000;

const MIN_ASYNC_TTL_MS = 60_000;
const DEFAULT_ASYNC_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ASYNC_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const MAX_ACTIONS = 5;
const MAX_APPROVALS_PER_RUN = 3;
const PUSH_BODY_MAX_CHARS = 240;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function mapLevelToSeverity(level?: "info" | "warn" | "error"): NotificationSeverity {
  if (level === "error") return "error";
  if (level === "warn") return "warn";
  return "info";
}

function truncateForPush(body: string): string {
  const trimmed = body.trim();
  if (trimmed.length <= PUSH_BODY_MAX_CHARS) return trimmed;
  return `${trimmed.slice(0, PUSH_BODY_MAX_CHARS - 1)}…`;
}

function validateActions(raw: readonly ApprovalActionSpec[]): ApprovalActionSpec[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ValidationError("Approval request must define at least 1 action");
  }
  if (raw.length > MAX_ACTIONS) {
    throw new ValidationError(`Approval request supports at most ${MAX_ACTIONS} actions`);
  }
  const seen = new Set<string>();
  const out: ApprovalActionSpec[] = [];
  for (const item of raw) {
    const id = String(item?.id ?? "").trim();
    const label = String(item?.label ?? "").trim();
    if (!id || id.length > 64) {
      throw new ValidationError("Each approval action must have a non-empty id (max 64 chars)");
    }
    if (!label || label.length > 64) {
      throw new ValidationError("Each approval action must have a non-empty label (max 64 chars)");
    }
    if (seen.has(id)) {
      throw new ValidationError(`Duplicate approval action id: ${id}`);
    }
    seen.add(id);
    const style =
      item.style === "primary" || item.style === "danger" || item.style === "default"
        ? item.style
        : undefined;
    const runScript =
      item.runScript &&
      typeof item.runScript.scriptId === "string" &&
      item.runScript.scriptId.trim()
        ? {
            scriptId: item.runScript.scriptId.trim(),
            ...(item.runScript.entryId?.trim() ? { entryId: item.runScript.entryId.trim() } : {}),
            ...(item.runScript.targetKind ? { targetKind: item.runScript.targetKind } : {}),
            ...(item.runScript.targetId?.trim()
              ? { targetId: item.runScript.targetId.trim() }
              : {}),
            ...(item.runScript.params ? { params: item.runScript.params } : {}),
          }
        : undefined;
    out.push({
      id,
      label,
      ...(style ? { style } : {}),
      ...(runScript ? { runScript } : {}),
    });
  }
  return out;
}

interface PendingWaiter {
  approvalId: string;
  runId?: string;
  startedAt: number;
  timer: NodeJS.Timeout;
  cleanupSignal?: () => void;
  settle: (result: ApprovalWaitResult) => void;
}

export interface ApprovalResolveOutcome extends ApprovalResolveResult {
  unauthorized?: boolean;
  notFound?: boolean;
}

export interface ApprovalManagerOptions {
  approvalRepo: ApprovalRepository;
  eventBus: TypedEventBus;
  auditRepo?: AuditRepository;
  onTriggerScript?: (spec: ApprovalRunScriptSpec) => Promise<{ runId: string }>;
}

/**
 * 交互式审批管理器：
 * - 模式 A（`waitForApproval`）：挂起当前脚本等待用户决策，支持超时与运行中止双向联动；
 * - 模式 B（`requestApproval`）：发送异步审批并立即返回，用户决策后按 `runScript` 触发目标脚本；
 * - 所有审批通知通过 `bypassRules: true` 直通已启用渠道，避免被静默时段或通知规则拦截；
 * - 免会话通知栏按钮通过一次性随机 Token（SHA-256 + `timingSafeEqual` + 原子 CAS）防重放。
 */
export class ApprovalManager {
  private readonly waiters = new Map<string, PendingWaiter>();
  private triggerScriptHandler?: (spec: ApprovalRunScriptSpec) => Promise<{ runId: string }>;

  constructor(private readonly opts: ApprovalManagerOptions) {
    this.triggerScriptHandler = opts.onTriggerScript;
  }

  setTriggerScriptHandler(
    handler: (spec: ApprovalRunScriptSpec) => Promise<{ runId: string }>,
  ): void {
    this.triggerScriptHandler = handler;
  }

  list(opts?: { status?: ApprovalStatus; limit?: number }): ApprovalPublicView[] {
    return this.opts.approvalRepo.list(opts).map(toApprovalPublicView);
  }

  getById(approvalId: string): ApprovalPublicView | undefined {
    const rec = this.opts.approvalRepo.getById(approvalId);
    return rec ? toApprovalPublicView(rec) : undefined;
  }

  countPending(nowMs = Date.now()): number {
    return this.opts.approvalRepo.countPending(nowMs);
  }

  private emitApprovalNotification(record: ApprovalRecord, rawToken: string): void {
    const hashPath = `/#/approvals/${encodeURIComponent(record.approvalId)}`;
    this.opts.eventBus.emit("notification:emit", {
      title: record.title,
      body: truncateForPush(record.body),
      severity: record.severity,
      ...(record.runId ? { runId: record.runId } : {}),
      ...(record.targetKind ? { targetKind: record.targetKind } : {}),
      ...(record.targetId ? { targetId: record.targetId } : {}),
      actionUrl: hashPath,
      bypassRules: true,
      actions: record.actions.slice(0, 3).map((a) => ({
        action: a.id,
        title: a.label,
      })),
      pushData: {
        approvalId: record.approvalId,
        token: rawToken,
        url: hashPath,
      },
      ts: Date.now(),
      metadata: {
        eventType: "approval.requested",
        approvalId: record.approvalId,
        mode: record.mode,
        ...(record.scriptId ? { scriptId: record.scriptId } : {}),
      },
    });
  }

  private emitUpdated(record: ApprovalRecord): void {
    this.opts.eventBus.emit("approval:updated", toApprovalPublicView(record));
  }

  private appendAudit(input: {
    actorType: AuditActorType;
    actorLabel: string;
    action: string;
    approvalId: string;
    outcome?: "success" | "failure" | "denied";
    summary: string;
    detail?: Record<string, unknown>;
  }): void {
    try {
      this.opts.auditRepo?.append({
        actorType: input.actorType,
        actorLabel: input.actorLabel,
        category: "system",
        action: input.action,
        resourceType: "approval",
        resourceId: input.approvalId,
        outcome: input.outcome ?? "success",
        summary: input.summary,
        detail: input.detail,
      });
    } catch {
      // fail-safe
    }
  }

  private assertRunApprovalQuota(runId?: string): void {
    if (!runId) return;
    const count = this.opts.approvalRepo.countByRunId(runId);
    if (count >= MAX_APPROVALS_PER_RUN) {
      throw new ValidationError(
        `Approval quota exceeded: at most ${MAX_APPROVALS_PER_RUN} approval requests per run`,
      );
    }
  }

  async waitForApproval(
    request: ApprovalWaitRequest,
    context: {
      scriptId?: string;
      runId?: string;
      targetKind?: TargetKind;
      targetId?: string;
      signal?: AbortSignal;
    },
  ): Promise<ApprovalWaitResult> {
    this.assertRunApprovalQuota(context.runId);
    const title = String(request.title ?? "").trim();
    const body = String(request.body ?? "").trim();
    if (!title) {
      throw new ValidationError("waitForApproval requires a non-empty title");
    }
    const actions = validateActions(request.actions);
    const timeoutMs = Math.max(
      MIN_WAIT_TIMEOUT_MS,
      Math.min(
        MAX_WAIT_TIMEOUT_MS,
        Math.floor(
          typeof request.timeoutMs === "number" && Number.isFinite(request.timeoutMs)
            ? request.timeoutMs
            : DEFAULT_WAIT_TIMEOUT_MS,
        ),
      ),
    );

    const startedAt = Date.now();
    if (context.signal?.aborted) {
      return {
        approvalId: "",
        status: "cancelled",
        note: "Run already aborted",
        waitedMs: 0,
      };
    }

    const rawToken = randomBytes(24).toString("base64url");
    const record = this.opts.approvalRepo.create({
      mode: "wait",
      title,
      body,
      severity: mapLevelToSeverity(request.level),
      actions,
      scriptId: context.scriptId,
      runId: context.runId,
      targetKind: context.targetKind,
      targetId: context.targetId,
      tokenHash: sha256Hex(rawToken),
      createdAt: startedAt,
      expiresAt: startedAt + timeoutMs,
    });

    this.emitUpdated(record);
    this.emitApprovalNotification(record, rawToken);

    return await new Promise<ApprovalWaitResult>((resolvePromise) => {
      let settled = false;
      const settle = (result: ApprovalWaitResult) => {
        if (settled) return;
        settled = true;
        const waiter = this.waiters.get(record.approvalId);
        if (waiter) {
          clearTimeout(waiter.timer);
          waiter.cleanupSignal?.();
          this.waiters.delete(record.approvalId);
        }
        resolvePromise(result);
      };

      const timer = setTimeout(() => {
        const expired = this.opts.approvalRepo.expireOverdue(Date.now());
        for (const item of expired) {
          this.emitUpdated(item);
        }
        settle({
          approvalId: record.approvalId,
          status: "timeout",
          waitedMs: Math.max(0, Date.now() - startedAt),
        });
      }, timeoutMs);
      timer.unref?.();

      let cleanupSignal: (() => void) | undefined;
      if (context.signal) {
        const onAbort = () => {
          const cancelled = this.opts.approvalRepo.cancelById(
            record.approvalId,
            "system",
            "Run aborted",
          );
          if (cancelled) {
            this.emitUpdated(cancelled);
          }
          settle({
            approvalId: record.approvalId,
            status: "cancelled",
            note: "Run aborted",
            waitedMs: Math.max(0, Date.now() - startedAt),
          });
        };
        context.signal.addEventListener("abort", onAbort, { once: true });
        cleanupSignal = () => context.signal?.removeEventListener("abort", onAbort);
      }

      this.waiters.set(record.approvalId, {
        approvalId: record.approvalId,
        runId: context.runId,
        startedAt,
        timer,
        cleanupSignal,
        settle,
      });
    });
  }

  async requestApproval(
    request: ApprovalAsyncRequest,
    context: {
      scriptId?: string;
      runId?: string;
      targetKind?: TargetKind;
      targetId?: string;
    },
  ): Promise<ApprovalAsyncReceipt> {
    this.assertRunApprovalQuota(context.runId);
    const title = String(request.title ?? "").trim();
    const body = String(request.body ?? "").trim();
    if (!title) {
      throw new ValidationError("requestApproval requires a non-empty title");
    }
    const actions = validateActions(request.actions);
    const ttlMs = Math.max(
      MIN_ASYNC_TTL_MS,
      Math.min(
        MAX_ASYNC_TTL_MS,
        Math.floor(
          typeof request.ttlMs === "number" && Number.isFinite(request.ttlMs)
            ? request.ttlMs
            : DEFAULT_ASYNC_TTL_MS,
        ),
      ),
    );

    const nowMs = Date.now();
    const rawToken = randomBytes(24).toString("base64url");
    const record = this.opts.approvalRepo.create({
      mode: "async",
      title,
      body,
      severity: mapLevelToSeverity(request.level),
      actions,
      scriptId: context.scriptId,
      runId: context.runId,
      targetKind: context.targetKind,
      targetId: context.targetId,
      tokenHash: sha256Hex(rawToken),
      createdAt: nowMs,
      expiresAt: nowMs + ttlMs,
    });

    this.emitUpdated(record);
    this.emitApprovalNotification(record, rawToken);

    return {
      approvalId: record.approvalId,
      expiresAt: record.expiresAt,
    };
  }

  async resolve(input: {
    approvalId: string;
    action: string;
    resolvedBy: string;
    actorType?: AuditActorType;
    note?: string;
    /** 仅当走免会话通知栏按钮回调时传入 */
    token?: string;
  }): Promise<ApprovalResolveOutcome> {
    const existing = this.opts.approvalRepo.getById(input.approvalId);
    if (!existing) {
      return {
        ok: false,
        notFound: true,
        alreadyResolved: false,
        status: "cancelled",
        message: "Approval request not found",
      };
    }

    const actionId = String(input.action ?? "").trim();
    const chosenSpec = existing.actions.find((a) => a.id === actionId);
    if (!chosenSpec) {
      throw new ValidationError(`Unknown approval action '${actionId}'`);
    }

    const nowMs = Date.now();
    const requireTokenHash = input.token !== undefined ? sha256Hex(input.token.trim()) : undefined;

    // 已处于终态（多设备重复点击）直接幂等返回“已由其他设备处理”
    if (existing.status !== "pending") {
      return {
        ok: true,
        alreadyResolved: true,
        approval: toApprovalPublicView(existing),
        status: existing.status,
        chosenAction: existing.chosenAction,
        triggeredRunId: existing.triggeredRunId,
        message: "Already handled",
      };
    }

    // 过期检查
    if (existing.expiresAt <= nowMs) {
      const expired = this.opts.approvalRepo.expireOverdue(nowMs);
      for (const item of expired) {
        this.emitUpdated(item);
        const waiter = this.waiters.get(item.approvalId);
        if (waiter) {
          waiter.settle({
            approvalId: item.approvalId,
            status: "timeout",
            waitedMs: Math.max(0, nowMs - waiter.startedAt),
          });
        }
      }
      const latest = this.opts.approvalRepo.getById(input.approvalId) ?? existing;
      return {
        ok: false,
        alreadyResolved: false,
        approval: toApprovalPublicView(latest),
        status: "expired",
        message: "Approval request has expired",
      };
    }

    const cas = this.opts.approvalRepo.resolveCas({
      approvalId: input.approvalId,
      chosenAction: actionId,
      resolvedBy: input.resolvedBy,
      note: input.note,
      nowMs,
      requireTokenHash,
    });

    if (!cas.updated) {
      const latest = cas.record;
      if (latest && latest.status === "pending" && requireTokenHash !== undefined) {
        this.appendAudit({
          actorType: input.actorType ?? "token",
          actorLabel: input.resolvedBy,
          action: "approval.resolve",
          approvalId: input.approvalId,
          outcome: "denied",
          summary: `Rejected invalid approval token for '${existing.title}'`,
          detail: { action: actionId },
        });
        return {
          ok: false,
          unauthorized: true,
          alreadyResolved: false,
          status: "pending",
          message: "Invalid approval token",
        };
      }
      if (latest) {
        return {
          ok: true,
          alreadyResolved: true,
          approval: toApprovalPublicView(latest),
          status: latest.status,
          chosenAction: latest.chosenAction,
          triggeredRunId: latest.triggeredRunId,
          message: "Already handled",
        };
      }
      return {
        ok: false,
        notFound: true,
        alreadyResolved: false,
        status: "cancelled",
        message: "Approval request not found",
      };
    }

    let finalRecord = cas.record ?? existing;
    let triggeredRunId: string | undefined;
    let triggerWarning: string | undefined;

    // 唤醒模式 A 挂起的脚本
    const waiter = this.waiters.get(input.approvalId);
    if (waiter) {
      waiter.settle({
        approvalId: input.approvalId,
        status: "resolved",
        action: actionId,
        ...(input.note ? { note: input.note } : {}),
        resolvedBy: input.resolvedBy,
        waitedMs: Math.max(0, nowMs - waiter.startedAt),
      });
    }

    // 模式 B：按选中动作配置触发后续脚本（包含写回补偿保护）
    if (finalRecord.mode === "async" && chosenSpec.runScript && this.triggerScriptHandler) {
      try {
        const started = await this.triggerScriptHandler(chosenSpec.runScript);
        triggeredRunId = started.runId;
        try {
          this.opts.approvalRepo.setTriggeredRunId(input.approvalId, triggeredRunId);
          finalRecord = this.opts.approvalRepo.getById(input.approvalId) ?? {
            ...finalRecord,
            triggeredRunId,
          };
        } catch (writeBackErr) {
          console.error(
            `[approval] Triggered run ${triggeredRunId} for ${input.approvalId}, but failed to persist triggeredRunId: ${writeBackErr instanceof Error ? writeBackErr.message : String(writeBackErr)}`,
          );
        }
      } catch (triggerErr) {
        triggerWarning = triggerErr instanceof Error ? triggerErr.message : String(triggerErr);
        console.error(
          `[approval] Failed to trigger follow-up script ${chosenSpec.runScript.scriptId} for ${input.approvalId}: ${triggerWarning}`,
        );
      }
    }

    this.appendAudit({
      actorType: input.actorType ?? (requireTokenHash ? "token" : "admin"),
      actorLabel: input.resolvedBy,
      action: "approval.resolve",
      approvalId: input.approvalId,
      outcome: triggerWarning ? "failure" : "success",
      summary: `Resolved approval '${finalRecord.title}' with action '${chosenSpec.label}' (${actionId})`,
      detail: {
        mode: finalRecord.mode,
        action: actionId,
        actionLabel: chosenSpec.label,
        ...(input.note ? { note: input.note } : {}),
        ...(triggeredRunId ? { triggeredRunId } : {}),
        ...(triggerWarning ? { triggerError: triggerWarning } : {}),
      },
    });

    this.emitUpdated(finalRecord);

    return {
      ok: true,
      alreadyResolved: false,
      approval: toApprovalPublicView(finalRecord),
      status: "resolved",
      chosenAction: actionId,
      ...(triggeredRunId ? { triggeredRunId } : {}),
      ...(triggerWarning
        ? { message: `Resolved, but follow-up script failed: ${triggerWarning}` }
        : {}),
    };
  }

  cancel(
    approvalId: string,
    resolvedBy: string,
    note?: string,
    actorType: AuditActorType = "admin",
  ): ApprovalPublicView | undefined {
    const cancelled = this.opts.approvalRepo.cancelById(approvalId, resolvedBy, note);
    if (!cancelled) {
      return undefined;
    }
    const waiter = this.waiters.get(approvalId);
    if (waiter) {
      waiter.settle({
        approvalId,
        status: "cancelled",
        ...(note ? { note } : {}),
        resolvedBy,
        waitedMs: Math.max(0, Date.now() - waiter.startedAt),
      });
    }
    this.appendAudit({
      actorType,
      actorLabel: resolvedBy,
      action: "approval.cancel",
      approvalId,
      summary: `Cancelled approval '${cancelled.title}'`,
      detail: { ...(note ? { note } : {}) },
    });
    this.emitUpdated(cancelled);
    return toApprovalPublicView(cancelled);
  }

  cancelByRunId(runId: string, note = "Run stopped"): number {
    const cancelled = this.opts.approvalRepo.cancelByRunId(runId, note);
    for (const item of cancelled) {
      const waiter = this.waiters.get(item.approvalId);
      if (waiter) {
        waiter.settle({
          approvalId: item.approvalId,
          status: "cancelled",
          note,
          resolvedBy: "system",
          waitedMs: Math.max(0, Date.now() - waiter.startedAt),
        });
      }
      this.emitUpdated(item);
    }
    return cancelled.length;
  }

  /** 服务端启动时清理上次进程残留的 `mode = 'wait'` 审批，保留 `mode = 'async'` 异步审批。 */
  cancelOrphanedWaitApprovals(note = "Server restarted"): number {
    const cancelled = this.opts.approvalRepo.cancelOrphanedWaitApprovals(note);
    for (const item of cancelled) {
      this.emitUpdated(item);
    }
    return cancelled.length;
  }

  /** 定期清理已过期审批与超期历史记录。 */
  tick(nowMs = Date.now()): { expired: number; pruned: number } {
    const expiredItems = this.opts.approvalRepo.expireOverdue(nowMs);
    for (const item of expiredItems) {
      const waiter = this.waiters.get(item.approvalId);
      if (waiter) {
        waiter.settle({
          approvalId: item.approvalId,
          status: "timeout",
          waitedMs: Math.max(0, nowMs - waiter.startedAt),
        });
      }
      this.emitUpdated(item);
    }
    const pruned = this.opts.approvalRepo.pruneOld(nowMs - RETENTION_MS);
    return { expired: expiredItems.length, pruned };
  }

  dispose(): void {
    for (const waiter of this.waiters.values()) {
      clearTimeout(waiter.timer);
      waiter.cleanupSignal?.();
    }
    this.waiters.clear();
  }
}
