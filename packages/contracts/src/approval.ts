import type { NotificationSeverity } from "./notification.js";
import type { TargetKind } from "./target.js";

export type ApprovalMode = "wait" | "async";
export type ApprovalStatus = "pending" | "resolved" | "expired" | "cancelled";
export type ApprovalActionStyle = "primary" | "danger" | "default";

export type ApprovalFieldType =
  "text" | "password" | "textarea" | "number" | "boolean" | "select" | "multiselect";

export interface ApprovalFieldOption {
  value: string;
  label: string;
}

export interface ApprovalFieldSpec {
  /** 字段键名（1~64 字符，表单内唯一） */
  id: string;
  /** 字段显示标题 */
  label: string;
  /** 字段控件类型；`password` 会自动掩码输入并全链路脱敏（落库与审计仅存 "***"） */
  type: ApprovalFieldType;
  /** 可选辅助说明 */
  description?: string;
  /** 可选占位提示 */
  placeholder?: string;
  /** 是否必填（默认 false） */
  required?: boolean;
  /** 可选默认值 */
  default?: string | number | boolean | readonly string[];
  /** `select` / `multiselect` 选项列表 */
  options?: readonly ApprovalFieldOption[];
}

export interface ApprovalRunScriptSpec {
  /** 可选：目标脚本 ID；省略时默认回调发起审批的当前脚本 */
  scriptId?: string;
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
  /** 按钮视觉样式倾向 */
  style?: ApprovalActionStyle;
  /** 是否在点击前弹出二次确认框（不传时仅 `style === "danger"` 默认弹窗） */
  confirm?: boolean;
  /** 点击该动作时是否跳过表单必填与格式校验（适用于拒绝/跳过/忽略类动作） */
  skipValidation?: boolean;
  /** 仅模式 B（async）：设为 true 时自动回调发起审批的当前脚本（优先触发 `onApproval(ctx, approval)`） */
  callback?: boolean;
  /** 仅模式 B（async）：选中该动作时自动触发的目标脚本 */
  runScript?: ApprovalRunScriptSpec;
}

export interface ApprovalCallbackContext {
  approvalId: string;
  action: string;
  values?: Record<string, unknown>;
  payload?: Record<string, unknown>;
  resolvedBy?: string;
  sourceRunId?: string;
  /** 仅当由动作的 `callback: true` 触发原脚本自身回调时为 true */
  selfCallback?: boolean;
}

export type ApprovalAttachmentKind = "image" | "qrcode" | "file";

export type ApprovalAttachmentMimeType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export interface ApprovalAttachmentMeta {
  /** 附件唯一 ID */
  attachmentId: string;
  /** 展示文件名 */
  name: string;
  /** MIME 类型（本地附件必填；外链 `url` 附件可省略） */
  mimeType?: string;
  /** 字节大小（本地附件必填；外链 `url` 附件可省略） */
  sizeBytes?: number;
  /** 可选图注或说明（最多 200 字） */
  caption?: string;
  /** 附件类型：`qrcode` 在暗黑模式下添加白色静区与像素化渲染；`file` 仅提供下载不内联预览 */
  kind: ApprovalAttachmentKind;
  /** 外部直链 URL（仅外链附件使用，不落盘、不由服务端代理；审批结束后若 `redactOnResolve` 为 true 会移除） */
  url?: string;
  /** 审批结束后是否自动删除磁盘原图/临时文件或移除外链（默认 false；适合用完即删场景） */
  redactOnResolve?: boolean;
  /** 是否已在审批结束后被自动清除 */
  redacted?: boolean;
  /** 内部磁盘相对路径（仅服务端落库使用，不暴露给前端 API） */
  relPath?: string;
}

export type ApprovalAttachmentPublicView = Omit<ApprovalAttachmentMeta, "relPath">;

export interface ApprovalRecord {
  approvalId: string;
  mode: ApprovalMode;
  status: ApprovalStatus;
  title: string;
  body: string;
  severity: NotificationSeverity;
  actions: ApprovalActionSpec[];
  fields?: ApprovalFieldSpec[];
  attachments?: ApprovalAttachmentMeta[];
  /** 仅模式 B（async）：发起审批时保存的业务上下文快照，回调时透传到 `approval.payload` */
  payload?: Record<string, unknown>;
  scriptId?: string;
  runId?: string;
  targetKind?: TargetKind;
  targetId?: string;
  /** SHA-256 hex 摘要，仅用于校验通知栏免会话回调 Token；处理完成后立即置空防重放 */
  tokenHash?: string;
  chosenAction?: string;
  resolvedBy?: string;
  note?: string;
  /** 用户提交并已脱敏的表单值（`password` 字段统一存为 "***"） */
  responseValues?: Record<string, unknown>;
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
  fields?: ApprovalFieldSpec[];
  attachments?: ApprovalAttachmentPublicView[];
  payload?: Record<string, unknown>;
  scriptId?: string;
  runId?: string;
  targetKind?: TargetKind;
  targetId?: string;
  chosenAction?: string;
  resolvedBy?: string;
  note?: string;
  responseValues?: Record<string, unknown>;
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
  responseValues?: Record<string, unknown>;
  triggeredRunId?: string;
  message?: string;
}

export function toApprovalPublicView(record: ApprovalRecord): ApprovalPublicView {
  const publicAttachments: ApprovalAttachmentPublicView[] | undefined =
    record.attachments && record.attachments.length > 0
      ? record.attachments.map(({ relPath: _relPath, ...rest }) => rest)
      : undefined;
  return {
    approvalId: record.approvalId,
    mode: record.mode,
    status: record.status,
    title: record.title,
    body: record.body,
    severity: record.severity,
    actions: record.actions,
    ...(record.fields && record.fields.length > 0 ? { fields: record.fields } : {}),
    ...(publicAttachments ? { attachments: publicAttachments } : {}),
    ...(record.payload ? { payload: record.payload } : {}),
    ...(record.scriptId ? { scriptId: record.scriptId } : {}),
    ...(record.runId ? { runId: record.runId } : {}),
    ...(record.targetKind ? { targetKind: record.targetKind } : {}),
    ...(record.targetId ? { targetId: record.targetId } : {}),
    ...(record.chosenAction ? { chosenAction: record.chosenAction } : {}),
    ...(record.resolvedBy ? { resolvedBy: record.resolvedBy } : {}),
    ...(record.note ? { note: record.note } : {}),
    ...(record.responseValues ? { responseValues: record.responseValues } : {}),
    ...(record.triggeredRunId ? { triggeredRunId: record.triggeredRunId } : {}),
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    ...(record.resolvedAt !== undefined ? { resolvedAt: record.resolvedAt } : {}),
  };
}
