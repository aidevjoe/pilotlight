import type { NotificationSeverity } from "./notification.js";
import type { TargetKind } from "./target.js";

export type ApprovalMode = "wait" | "async";
export type ApprovalStatus = "pending" | "resolved" | "expired" | "cancelled";
export type ApprovalActionStyle = "primary" | "danger" | "default";

export interface ApprovalRunScriptSpec {
  scriptId: string;
  entryId?: string;
  targetKind?: TargetKind;
  targetId?: string;
  params?: Record<string, unknown>;
}

export interface ApprovalActionSpec {
  /** 动作唯一标识（如 "approve" / "cancel" / "update"） */
  id: string;
  /** 按钮显示文案（如 "确认执行" / "取消"） */
  label: string;
  /** 按钮样式倾向 */
  style?: ApprovalActionStyle;
  /** 仅模式 B（async）：选中该动作时自动触发的目标脚本 */
  runScript?: ApprovalRunScriptSpec;
}

export interface ApprovalRecord {
  approvalId: string;
  mode: ApprovalMode;
  status: ApprovalStatus;
  title: string;
  body: string;
  severity: NotificationSeverity;
  actions: ApprovalActionSpec[];
  scriptId?: string;
  runId?: string;
  targetKind?: TargetKind;
  targetId?: string;
  /** SHA-256 hex 摘要，仅用于校验通知栏免会话回调 Token；处理完成后立即置空防重放 */
  tokenHash?: string;
  chosenAction?: string;
  resolvedBy?: string;
  note?: string;
  triggeredRunId?: string;
  createdAt: number;
  expiresAt: number;
  resolvedAt?: number;
}

export interface ApprovalPublicView {
  approvalId: string;
  mode: ApprovalMode;
  status: ApprovalStatus;
  title: string;
  body: string;
  severity: NotificationSeverity;
  actions: ApprovalActionSpec[];
  scriptId?: string;
  runId?: string;
  targetKind?: TargetKind;
  targetId?: string;
  chosenAction?: string;
  resolvedBy?: string;
  note?: string;
  triggeredRunId?: string;
  createdAt: number;
  expiresAt: number;
  resolvedAt?: number;
}

export interface ApprovalResolveResult {
  ok: boolean;
  alreadyResolved: boolean;
  approval?: ApprovalPublicView;
  status: ApprovalStatus;
  chosenAction?: string;
  triggeredRunId?: string;
  message?: string;
}

export function toApprovalPublicView(record: ApprovalRecord): ApprovalPublicView {
  return {
    approvalId: record.approvalId,
    mode: record.mode,
    status: record.status,
    title: record.title,
    body: record.body,
    severity: record.severity,
    actions: record.actions,
    ...(record.scriptId ? { scriptId: record.scriptId } : {}),
    ...(record.runId ? { runId: record.runId } : {}),
    ...(record.targetKind ? { targetKind: record.targetKind } : {}),
    ...(record.targetId ? { targetId: record.targetId } : {}),
    ...(record.chosenAction ? { chosenAction: record.chosenAction } : {}),
    ...(record.resolvedBy ? { resolvedBy: record.resolvedBy } : {}),
    ...(record.note ? { note: record.note } : {}),
    ...(record.triggeredRunId ? { triggeredRunId: record.triggeredRunId } : {}),
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    ...(record.resolvedAt !== undefined ? { resolvedAt: record.resolvedAt } : {}),
  };
}
