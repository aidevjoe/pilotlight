import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  type ApprovalActionSpec,
  type ApprovalAttachmentMeta,
  type ApprovalCallbackContext,
  type ApprovalFieldOption,
  type ApprovalFieldSpec,
  type ApprovalFieldType,
  type ApprovalPublicView,
  type ApprovalRecord,
  type ApprovalResolveResult,
  type ApprovalRunScriptSpec,
  type ApprovalStatus,
  type AuditActorType,
  isPlainObject,
  type NotificationAttachment,
  type NotificationSeverity,
  type TargetKind,
  toApprovalPublicView,
  ValidationError,
} from "@pilot/contracts";
import type { TypedEventBus } from "@pilot/core";
import { MAX_APPROVAL_NOTIFY_INLINE_IMAGE_BYTES } from "@pilot/script-runner/limits";
import type {
  ApprovalAsyncReceipt,
  ApprovalAsyncRequest,
  ApprovalWaitRequest,
  ApprovalWaitResult,
} from "@pilot/script-sdk";
import type { ApprovalRepository, AuditRepository } from "@pilot/storage";
import type { ApprovalAttachmentStore, ResolveRunArtifactFn } from "./approval-attachment-store.js";

const MIN_WAIT_TIMEOUT_MS = 5_000;
const DEFAULT_WAIT_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_WAIT_TIMEOUT_MS = 60 * 60 * 1000;

const MIN_ASYNC_TTL_MS = 60_000;
const DEFAULT_ASYNC_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ASYNC_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const MAX_ACTIONS = 5;
const MAX_FIELDS = 12;
const MAX_FIELD_OPTIONS = 50;
const MAX_FIELD_STRING_CHARS = 2_000;
const MAX_VALUES_BYTES = 16 * 1024;
const MAX_APPROVALS_PER_RUN = 3;
const PUSH_BODY_MAX_CHARS = 240;
const PUSH_BODY_WITH_ATTACHMENTS_MAX_CHARS = 512;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const VALID_FIELD_TYPES = new Set<ApprovalFieldType>([
  "text",
  "password",
  "textarea",
  "number",
  "boolean",
  "select",
  "multiselect",
]);

const FIELD_ID_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const RESERVED_FIELD_IDS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
]);

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hashesEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function mapLevelToSeverity(level?: "info" | "warn" | "error"): NotificationSeverity {
  if (level === "error") return "error";
  if (level === "warn") return "warn";
  return "info";
}

function truncateForPush(body: string, maxChars = PUSH_BODY_MAX_CHARS): string {
  const trimmed = body.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars - 1)}…`;
}

function validatePayload(raw: unknown): Record<string, unknown> | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    throw new ValidationError("Approval payload must be a plain object");
  }
  for (const key of Object.keys(raw)) {
    if (RESERVED_FIELD_IDS.has(key)) {
      throw new ValidationError(`Invalid approval payload key '${key}'`);
    }
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(raw);
  } catch {
    throw new ValidationError("Approval payload must be JSON-serializable");
  }
  if (Buffer.byteLength(serialized, "utf8") > MAX_VALUES_BYTES) {
    throw new ValidationError(
      `Approval payload exceeds maximum size (${Math.round(MAX_VALUES_BYTES / 1024)} KB)`,
    );
  }
  return JSON.parse(serialized) as Record<string, unknown>;
}

function validateActions(
  raw: readonly ApprovalActionSpec[],
  defaultTarget?: {
    scriptId?: string;
    targetKind?: TargetKind;
    targetId?: string;
  },
): ApprovalActionSpec[] {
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
    const confirm = typeof item.confirm === "boolean" ? item.confirm : undefined;
    const skipValidation =
      typeof item.skipValidation === "boolean" ? item.skipValidation : undefined;
    const callback = item.callback === true ? true : undefined;
    let runScript: ApprovalRunScriptSpec | undefined;
    if (item.runScript !== undefined) {
      if (!isPlainObject(item.runScript)) {
        throw new ValidationError("Approval action runScript must be a plain object");
      }
      const explicitScriptId =
        typeof item.runScript.scriptId === "string" ? item.runScript.scriptId.trim() : "";
      const resolvedScriptId = explicitScriptId || defaultTarget?.scriptId?.trim() || "";
      if (!resolvedScriptId) {
        throw new ValidationError(
          "Approval action runScript requires scriptId when originating scriptId is unavailable",
        );
      }
      const isSelfCallback = !explicitScriptId;
      const explicitTargetKind = item.runScript.targetKind;
      const explicitTargetId =
        typeof item.runScript.targetId === "string" ? item.runScript.targetId.trim() : "";
      const resolvedTargetKind =
        explicitTargetKind ??
        (!explicitTargetId && isSelfCallback ? defaultTarget?.targetKind : undefined);
      const resolvedTargetId =
        explicitTargetId ||
        (!explicitTargetKind && isSelfCallback ? defaultTarget?.targetId?.trim() : undefined);
      runScript = {
        scriptId: resolvedScriptId,
        ...(item.runScript.entryId?.trim() ? { entryId: item.runScript.entryId.trim() } : {}),
        ...(resolvedTargetKind ? { targetKind: resolvedTargetKind } : {}),
        ...(resolvedTargetId ? { targetId: resolvedTargetId } : {}),
        ...(item.runScript.params ? { params: item.runScript.params } : {}),
      };
    } else if (callback) {
      const resolvedScriptId = defaultTarget?.scriptId?.trim() || "";
      if (!resolvedScriptId) {
        throw new ValidationError(
          "Approval action callback requires originating scriptId to be available (save the script first)",
        );
      }
      runScript = {
        scriptId: resolvedScriptId,
        ...(defaultTarget?.targetKind ? { targetKind: defaultTarget.targetKind } : {}),
        ...(defaultTarget?.targetId?.trim() ? { targetId: defaultTarget.targetId.trim() } : {}),
      };
    }
    out.push({
      id,
      label,
      ...(style ? { style } : {}),
      ...(confirm !== undefined ? { confirm } : {}),
      ...(skipValidation !== undefined ? { skipValidation } : {}),
      ...(callback ? { callback } : {}),
      ...(runScript ? { runScript } : {}),
    });
  }
  return out;
}

function validateFields(
  raw: readonly ApprovalFieldSpec[] | undefined,
): ApprovalFieldSpec[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new ValidationError("Approval fields must be an array");
  }
  if (raw.length === 0) return undefined;
  if (raw.length > MAX_FIELDS) {
    throw new ValidationError(`Approval request supports at most ${MAX_FIELDS} fields`);
  }

  const seen = new Set<string>();
  const out: ApprovalFieldSpec[] = [];
  for (const item of raw) {
    const id = String(item?.id ?? "").trim();
    const label = String(item?.label ?? "").trim();
    if (!FIELD_ID_RE.test(id) || RESERVED_FIELD_IDS.has(id)) {
      throw new ValidationError(
        `Invalid approval field id '${id}': must match /^[A-Za-z_][A-Za-z0-9_]{0,63}$/ and not be a reserved property name`,
      );
    }
    if (!label || label.length > 120) {
      throw new ValidationError("Each approval field must have a non-empty label (max 120 chars)");
    }
    if (seen.has(id)) {
      throw new ValidationError(`Duplicate approval field id: ${id}`);
    }
    seen.add(id);

    const type = item?.type;
    if (!type || !VALID_FIELD_TYPES.has(type)) {
      throw new ValidationError(`Invalid approval field type for '${id}': ${String(type)}`);
    }

    const description =
      typeof item.description === "string" && item.description.trim()
        ? item.description.trim().slice(0, 500)
        : undefined;
    const placeholder =
      typeof item.placeholder === "string" && item.placeholder.trim()
        ? item.placeholder.trim().slice(0, 200)
        : undefined;
    const required = item.required === true ? true : undefined;

    let options: ApprovalFieldOption[] | undefined;
    if (type === "select" || type === "multiselect") {
      if (!Array.isArray(item.options) || item.options.length === 0) {
        throw new ValidationError(`Approval field '${id}' (${type}) requires non-empty options`);
      }
      if (item.options.length > MAX_FIELD_OPTIONS) {
        throw new ValidationError(
          `Approval field '${id}' supports at most ${MAX_FIELD_OPTIONS} options`,
        );
      }
      const optSeen = new Set<string>();
      options = [];
      for (const opt of item.options) {
        const value = String(opt?.value ?? "").trim();
        const optLabel = String(opt?.label ?? "").trim();
        if (!value || value.length > 128) {
          throw new ValidationError(`Approval field '${id}' option value must be 1..128 chars`);
        }
        if (!optLabel || optLabel.length > 128) {
          throw new ValidationError(`Approval field '${id}' option label must be 1..128 chars`);
        }
        if (optSeen.has(value)) {
          throw new ValidationError(`Duplicate option value '${value}' in approval field '${id}'`);
        }
        optSeen.add(value);
        options.push({ value, label: optLabel });
      }
    }

    let defaultVal: ApprovalFieldSpec["default"];
    if (item.default !== undefined) {
      if (type === "number") {
        if (typeof item.default !== "number" || !Number.isFinite(item.default)) {
          throw new ValidationError(
            `Default value for number field '${id}' must be a finite number`,
          );
        }
        defaultVal = item.default;
      } else if (type === "boolean") {
        if (typeof item.default !== "boolean") {
          throw new ValidationError(`Default value for boolean field '${id}' must be a boolean`);
        }
        defaultVal = item.default;
      } else if (type === "multiselect") {
        if (
          !Array.isArray(item.default) ||
          !item.default.every((v: unknown): v is string => typeof v === "string")
        ) {
          throw new ValidationError(
            `Default value for multiselect field '${id}' must be a string array`,
          );
        }
        const allowed = new Set(options?.map((o) => o.value) ?? []);
        for (const v of item.default) {
          if (!allowed.has(v)) {
            throw new ValidationError(
              `Default value '${v}' for multiselect field '${id}' is not in options`,
            );
          }
        }
        defaultVal = [...item.default];
      } else if (type === "select") {
        if (typeof item.default !== "string") {
          throw new ValidationError(`Default value for select field '${id}' must be a string`);
        }
        const allowed = new Set(options?.map((o) => o.value) ?? []);
        if (!allowed.has(item.default)) {
          throw new ValidationError(
            `Default value '${item.default}' for select field '${id}' is not in options`,
          );
        }
        defaultVal = item.default;
      } else if (type === "password") {
        throw new ValidationError(
          `Password field '${id}' cannot specify a default value (to avoid persisting plaintext secrets)`,
        );
      } else {
        if (typeof item.default !== "string") {
          throw new ValidationError(`Default value for '${id}' must be a string`);
        }
        if (item.default.length > MAX_FIELD_STRING_CHARS) {
          throw new ValidationError(
            `Default value for '${id}' exceeds ${MAX_FIELD_STRING_CHARS} characters`,
          );
        }
        defaultVal = item.default;
      }
    }

    out.push({
      id,
      label,
      type,
      ...(description ? { description } : {}),
      ...(placeholder ? { placeholder } : {}),
      ...(required ? { required } : {}),
      ...(defaultVal !== undefined ? { default: defaultVal } : {}),
      ...(options ? { options } : {}),
    });
  }

  return out;
}

function validateAndNormalizeValues(
  fields: readonly ApprovalFieldSpec[],
  rawInput: unknown,
): {
  rawValues: Record<string, unknown>;
  redactedValues: Record<string, unknown>;
  passwordSecrets: string[];
} {
  const inputMap: Record<string, unknown> = isPlainObject(rawInput) ? rawInput : {};
  const rawValues: Record<string, unknown> = {};
  const redactedValues: Record<string, unknown> = {};
  const passwordSecrets: string[] = [];

  for (const field of fields) {
    if (RESERVED_FIELD_IDS.has(field.id)) {
      throw new ValidationError(`Invalid approval field id '${field.id}'`);
    }
    const val = Object.hasOwn(inputMap, field.id) ? inputMap[field.id] : undefined;
    switch (field.type) {
      case "text":
      case "password":
      case "textarea": {
        if (val === undefined || val === null || val === "") {
          if (field.required) {
            throw new ValidationError(`Field "${field.label}" is required`);
          }
          break;
        }
        if (typeof val !== "string") {
          throw new ValidationError(`Field "${field.label}" must be a string`);
        }
        if (field.required && val.trim().length === 0) {
          throw new ValidationError(`Field "${field.label}" is required`);
        }
        if (val.length > MAX_FIELD_STRING_CHARS) {
          throw new ValidationError(
            `Field "${field.label}" exceeds maximum length (${MAX_FIELD_STRING_CHARS} chars)`,
          );
        }
        rawValues[field.id] = val;
        if (field.type === "password") {
          redactedValues[field.id] = val.length > 0 ? "***" : "";
          if (val.trim().length > 0) {
            passwordSecrets.push(val);
          }
        } else {
          redactedValues[field.id] = val;
        }
        break;
      }
      case "number": {
        if (val === undefined || val === null || val === "") {
          if (field.required) {
            throw new ValidationError(`Field "${field.label}" is required`);
          }
          break;
        }
        const num =
          typeof val === "number"
            ? val
            : typeof val === "string" && val.trim() !== ""
              ? Number(val.trim())
              : Number.NaN;
        if (!Number.isFinite(num)) {
          throw new ValidationError(`Field "${field.label}" must be a valid number`);
        }
        rawValues[field.id] = num;
        redactedValues[field.id] = num;
        break;
      }
      case "boolean": {
        const boolVal = val === undefined || val === null ? false : val;
        if (typeof boolVal !== "boolean") {
          throw new ValidationError(`Field "${field.label}" must be a boolean`);
        }
        if (field.required && !boolVal) {
          throw new ValidationError(`Field "${field.label}" is required`);
        }
        rawValues[field.id] = boolVal;
        redactedValues[field.id] = boolVal;
        break;
      }
      case "select": {
        if (val === undefined || val === null || val === "") {
          if (field.required) {
            throw new ValidationError(`Field "${field.label}" is required`);
          }
          break;
        }
        if (typeof val !== "string") {
          throw new ValidationError(`Field "${field.label}" must be a string`);
        }
        const allowed = new Set(field.options?.map((o) => o.value) ?? []);
        if (!allowed.has(val)) {
          throw new ValidationError(`Invalid option for field "${field.label}"`);
        }
        rawValues[field.id] = val;
        redactedValues[field.id] = val;
        break;
      }
      case "multiselect": {
        if (val === undefined || val === null) {
          if (field.required) {
            throw new ValidationError(`Field "${field.label}" is required`);
          }
          break;
        }
        if (!Array.isArray(val) || !val.every((v) => typeof v === "string")) {
          throw new ValidationError(`Field "${field.label}" must be an array of strings`);
        }
        const allowed = new Set(field.options?.map((o) => o.value) ?? []);
        const deduped: string[] = [];
        for (const item of val) {
          if (!allowed.has(item)) {
            throw new ValidationError(`Invalid option '${item}' for field "${field.label}"`);
          }
          if (!deduped.includes(item)) {
            deduped.push(item);
          }
        }
        if (field.required && deduped.length === 0) {
          throw new ValidationError(`Field "${field.label}" is required`);
        }
        rawValues[field.id] = deduped;
        redactedValues[field.id] = deduped;
        break;
      }
    }
  }

  if (Buffer.byteLength(JSON.stringify(rawValues), "utf8") > MAX_VALUES_BYTES) {
    throw new ValidationError(
      `Submitted form values exceed maximum size (${Math.round(MAX_VALUES_BYTES / 1024)} KB)`,
    );
  }

  return { rawValues, redactedValues, passwordSecrets };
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

export type ApprovalTriggerScriptHandler = (
  spec: ApprovalRunScriptSpec & { scriptId: string },
  options?: {
    redactSecrets?: string[];
    approvalContext?: ApprovalCallbackContext;
  },
) => Promise<{ runId: string }>;

export interface ApprovalManagerOptions {
  approvalRepo: ApprovalRepository;
  eventBus: TypedEventBus;
  auditRepo?: AuditRepository;
  onTriggerScript?: ApprovalTriggerScriptHandler;
  attachmentStore?: ApprovalAttachmentStore;
  resolveRunArtifact?: ResolveRunArtifactFn;
}

export type ApprovalAttachmentStreamTargetResult =
  | { status: "ok"; meta: ApprovalAttachmentMeta; absFile: string; sizeBytes: number }
  | { status: "redacted" }
  | { status: "not_found" };

function formatAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 交互式审批管理器：
 * - 模式 A（`waitForApproval`）：挂起当前脚本等待用户决策与可选表单提交，支持超时与运行中止双向联动；
 * - 模式 B（`requestApproval`）：发送异步审批并立即返回，用户点击含 `callback: true` 的动作时自动以 `onApproval(ctx, approval)` 回调原脚本（传入 `action` / `values` / `payload`，不污染 `ctx.params`），也支持通过 `runScript` 触发其他脚本；
 * - 所有审批通知通过 `bypassRules: true` 直通已启用渠道；带表单字段的审批省略通知栏快捷按钮，点击直达详情页填写；
 * - `password` 字段全链路脱敏：落库/SSE/审计仅保存 `"***"`，模式 A 与模式 B 均自动注册到沙箱脱敏器；
 * - 支持附带最多 4 个图片 / 文件 / 运行产物 / 二维码 / 外链附件，本地附件独立落盘并支持流式下载与 `redactOnResolve` 自动清理。
 */
export class ApprovalManager {
  private readonly waiters = new Map<string, PendingWaiter>();
  private triggerScriptHandler?: ApprovalTriggerScriptHandler;

  constructor(private readonly opts: ApprovalManagerOptions) {
    this.triggerScriptHandler = opts.onTriggerScript;
  }

  setTriggerScriptHandler(handler: ApprovalTriggerScriptHandler): void {
    this.triggerScriptHandler = handler;
  }

  list(opts?: { status?: ApprovalStatus; runId?: string; limit?: number }): ApprovalPublicView[] {
    return this.opts.approvalRepo.list(opts).map(toApprovalPublicView);
  }

  getById(approvalId: string): ApprovalPublicView | undefined {
    const rec = this.opts.approvalRepo.getById(approvalId);
    return rec ? toApprovalPublicView(rec) : undefined;
  }

  async getAttachmentStreamTarget(
    approvalId: string,
    attachmentId: string,
  ): Promise<ApprovalAttachmentStreamTargetResult> {
    const rec = this.opts.approvalRepo.getById(approvalId);
    const meta = rec?.attachments?.find((a) => a.attachmentId === attachmentId);
    if (!meta) {
      return { status: "not_found" };
    }
    if (meta.redacted) {
      return { status: "redacted" };
    }
    if (!meta.relPath || !this.opts.attachmentStore) {
      return { status: "not_found" };
    }
    const resolved = await this.opts.attachmentStore.resolveLocalFile(meta, approvalId);
    if (!resolved) {
      return { status: "not_found" };
    }
    return { status: "ok", meta, absFile: resolved.absFile, sizeBytes: resolved.sizeBytes };
  }

  async cleanupOrphanAttachments(opts?: { maxMtimeMs?: number }): Promise<number> {
    if (!this.opts.attachmentStore) return 0;
    const records = this.opts.approvalRepo.list({ limit: 100_000 });
    const existingIds = new Set(this.opts.approvalRepo.listAllIds());
    const validRelPaths = new Set<string>();
    for (const rec of records) {
      for (const att of rec.attachments ?? []) {
        if (!att.redacted && att.relPath) {
          validRelPaths.add(att.relPath);
        }
      }
    }
    return await this.opts.attachmentStore.cleanupOrphans(existingIds, {
      validRelPaths,
      maxMtimeMs: opts?.maxMtimeMs,
    });
  }

  private redactRecordAttachmentsImpl(record: ApprovalRecord): {
    record: ApprovalRecord;
    cleanupPromise: Promise<void>;
  } {
    if (!this.opts.attachmentStore || !record.attachments || record.attachments.length === 0) {
      return { record, cleanupPromise: Promise.resolve() };
    }
    const { updated, changed, cleanupPromise } = this.opts.attachmentStore.redactAttachments(
      record.attachments,
    );
    if (!changed) {
      return { record, cleanupPromise: Promise.resolve() };
    }
    this.opts.approvalRepo.updateAttachments(record.approvalId, updated);
    return { record: { ...record, attachments: updated }, cleanupPromise };
  }

  private redactRecordAttachments(record: ApprovalRecord): ApprovalRecord {
    const { record: updated, cleanupPromise } = this.redactRecordAttachmentsImpl(record);
    void cleanupPromise;
    return updated;
  }

  private async redactRecordAttachmentsAndWait(record: ApprovalRecord): Promise<ApprovalRecord> {
    const { record: updated, cleanupPromise } = this.redactRecordAttachmentsImpl(record);
    await cleanupPromise;
    return updated;
  }

  countPending(nowMs = Date.now()): number {
    return this.opts.approvalRepo.countPending(nowMs);
  }

  countFinished(): number {
    return this.opts.approvalRepo.countFinished();
  }

  async clearHistory(opts?: {
    status?: "resolved" | "expired" | "cancelled";
    actor?: string;
    actorType?: AuditActorType;
  }): Promise<number> {
    const deletedIds = this.opts.approvalRepo.clearFinishedReturningIds(opts?.status);
    const deleted = deletedIds.length;
    if (deleted > 0) {
      await this.opts.attachmentStore?.deleteApprovalDirs(deletedIds);
      this.appendAudit({
        actorType: opts?.actorType ?? "admin",
        actorLabel: opts?.actor ?? "admin",
        action: "approval.clear",
        approvalId: opts?.status ? `status:${opts.status}` : "all",
        summary: opts?.status
          ? `Cleared ${deleted} ${opts.status} approval record(s)`
          : `Cleared ${deleted} finished approval record(s)`,
        detail: {
          deleted,
          ...(opts?.status ? { status: opts.status } : {}),
        },
      });
    }
    return deleted;
  }

  private emitApprovalNotification(
    record: ApprovalRecord,
    rawToken: string,
    notificationAttachments?: NotificationAttachment[],
  ): void {
    const hashPath = `/#/approvals/${encodeURIComponent(record.approvalId)}`;
    const hasFields = Boolean(record.fields && record.fields.length > 0);
    const degradedLines: string[] = [];
    for (const att of record.attachments ?? []) {
      if (att.redacted) continue;
      if (att.url) {
        degradedLines.push(`- ${att.name}: ${att.url}`);
      } else if (
        att.kind === "file" ||
        (att.sizeBytes !== undefined && att.sizeBytes > MAX_APPROVAL_NOTIFY_INLINE_IMAGE_BYTES)
      ) {
        const sizePart =
          att.sizeBytes !== undefined ? ` (${formatAttachmentBytes(att.sizeBytes)})` : "";
        degradedLines.push(`- ${att.name}${sizePart}`);
      }
    }
    let body: string;
    if (degradedLines.length > 0) {
      const summary = degradedLines.join("\n");
      const baseBudget = Math.max(
        60,
        Math.min(PUSH_BODY_MAX_CHARS, PUSH_BODY_WITH_ATTACHMENTS_MAX_CHARS - summary.length - 2),
      );
      const baseBody = truncateForPush(record.body, baseBudget);
      body = truncateForPush(
        baseBody ? `${baseBody}\n\n${summary}` : summary,
        PUSH_BODY_WITH_ATTACHMENTS_MAX_CHARS,
      );
    } else {
      body = truncateForPush(record.body);
    }
    this.opts.eventBus.emit("notification:emit", {
      title: record.title,
      body,
      severity: record.severity,
      ...(record.runId ? { runId: record.runId } : {}),
      ...(record.targetKind ? { targetKind: record.targetKind } : {}),
      ...(record.targetId ? { targetId: record.targetId } : {}),
      actionUrl: hashPath,
      bypassRules: true,
      ...(!hasFields
        ? {
            actions: record.actions.slice(0, 3).map((a) => ({
              action: a.id,
              title: a.label,
              ...(a.style ? { style: a.style } : {}),
            })),
          }
        : {}),
      ...(notificationAttachments && notificationAttachments.length > 0
        ? { attachments: notificationAttachments }
        : {}),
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
        hasFields,
        ...(record.attachments?.length ? { attachmentCount: record.attachments.length } : {}),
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

  private async materializeAttachments(
    approvalId: string,
    attachments: ApprovalWaitRequest["attachments"],
    runId?: string,
  ): Promise<{
    metas: ApprovalAttachmentMeta[];
    notificationAttachments: NotificationAttachment[];
  }> {
    if (!this.opts.attachmentStore) {
      throw new ValidationError("Approval attachment storage is not configured");
    }
    return await this.opts.attachmentStore.materialize(approvalId, attachments ?? [], {
      runId,
      resolveRunArtifact: this.opts.resolveRunArtifact,
    });
  }

  private createRecordAndNotify(input: {
    approvalId: string;
    mode: "wait" | "async";
    title: string;
    body: string;
    level?: "info" | "warn" | "error";
    actions: ApprovalActionSpec[];
    fields?: ApprovalFieldSpec[];
    attachmentMetas?: ApprovalAttachmentMeta[];
    notificationAttachments?: NotificationAttachment[];
    payload?: Record<string, unknown>;
    scriptId?: string;
    runId?: string;
    targetKind?: TargetKind;
    targetId?: string;
    createdAt: number;
    expiresAt: number;
  }): ApprovalRecord {
    const rawToken = randomBytes(24).toString("base64url");
    let record: ApprovalRecord;
    try {
      record = this.opts.approvalRepo.create({
        approvalId: input.approvalId,
        mode: input.mode,
        title: input.title,
        body: input.body,
        severity: mapLevelToSeverity(input.level),
        actions: input.actions,
        fields: input.fields,
        attachments: input.attachmentMetas,
        payload: input.payload,
        scriptId: input.scriptId,
        runId: input.runId,
        targetKind: input.targetKind,
        targetId: input.targetId,
        tokenHash: sha256Hex(rawToken),
        createdAt: input.createdAt,
        expiresAt: input.expiresAt,
      });
    } catch (err) {
      if (input.attachmentMetas && input.attachmentMetas.length > 0) {
        // 建单失败无法等待：异步清理已落盘附件目录，失败不覆盖原始错误
        void this.opts.attachmentStore?.deleteApprovalDirs([input.approvalId]).catch(() => {});
      }
      throw err;
    }

    this.emitUpdated(record);
    this.emitApprovalNotification(record, rawToken, input.notificationAttachments);
    return record;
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
    const actions = validateActions(request.actions, {
      scriptId: context.scriptId,
      targetKind: context.targetKind,
      targetId: context.targetId,
    });
    const fields = validateFields(request.fields);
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
      return { approvalId: "", status: "cancelled", note: "Run already aborted", waitedMs: 0 };
    }

    const approvalId = `apr-${randomBytes(8).toString("hex")}`;
    let attachmentMetas: ApprovalAttachmentMeta[] | undefined;
    let notificationAttachments: NotificationAttachment[] | undefined;
    if (request.attachments && request.attachments.length > 0) {
      const materialized = await this.materializeAttachments(
        approvalId,
        request.attachments,
        context.runId,
      );
      if (context.signal?.aborted) {
        await this.opts.attachmentStore?.deleteApprovalDirs([approvalId]);
        return {
          approvalId: "",
          status: "cancelled",
          note: "Run already aborted",
          waitedMs: Math.max(0, Date.now() - startedAt),
        };
      }
      attachmentMetas = materialized.metas;
      notificationAttachments = materialized.notificationAttachments;
    }

    // 同步建单并紧接着注册 waiter，避免无附件场景下出现微任务窗口导致同步 cancel/resolve 竞态
    const record = this.createRecordAndNotify({
      approvalId,
      mode: "wait",
      title,
      body,
      level: request.level,
      actions,
      fields,
      attachmentMetas,
      notificationAttachments,
      scriptId: context.scriptId,
      runId: context.runId,
      targetKind: context.targetKind,
      targetId: context.targetId,
      createdAt: startedAt,
      expiresAt: startedAt + timeoutMs,
    });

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
        const nowMs = Date.now();
        const expired = this.opts.approvalRepo.expireOverdue(nowMs);
        for (const item of expired) {
          this.emitUpdated(this.redactRecordAttachments(item));
          if (item.approvalId !== record.approvalId) {
            const otherWaiter = this.waiters.get(item.approvalId);
            if (otherWaiter) {
              otherWaiter.settle({
                approvalId: item.approvalId,
                status: "timeout",
                waitedMs: Math.max(0, nowMs - otherWaiter.startedAt),
              });
            }
          }
        }
        settle({
          approvalId: record.approvalId,
          status: "timeout",
          waitedMs: Math.max(0, nowMs - startedAt),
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
            this.emitUpdated(this.redactRecordAttachments(cancelled));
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
    const actions = validateActions(request.actions, {
      scriptId: context.scriptId,
      targetKind: context.targetKind,
      targetId: context.targetId,
    });
    const fields = validateFields(request.fields);
    const payload = validatePayload(request.payload);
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

    const approvalId = `apr-${randomBytes(8).toString("hex")}`;
    let attachmentMetas: ApprovalAttachmentMeta[] | undefined;
    let notificationAttachments: NotificationAttachment[] | undefined;
    if (request.attachments && request.attachments.length > 0) {
      const materialized = await this.materializeAttachments(
        approvalId,
        request.attachments,
        context.runId,
      );
      attachmentMetas = materialized.metas;
      notificationAttachments = materialized.notificationAttachments;
    }

    const nowMs = Date.now();
    const record = this.createRecordAndNotify({
      approvalId,
      mode: "async",
      title,
      body,
      level: request.level,
      actions,
      fields,
      attachmentMetas,
      notificationAttachments,
      payload,
      scriptId: context.scriptId,
      runId: context.runId,
      targetKind: context.targetKind,
      targetId: context.targetId,
      createdAt: nowMs,
      expiresAt: nowMs + ttlMs,
    });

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
    values?: Record<string, unknown>;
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

    const nowMs = Date.now();
    const requireTokenHash = input.token !== undefined ? sha256Hex(input.token.trim()) : undefined;
    const actionId = String(input.action ?? "").trim();

    // 公开 Token 回调在待处理状态下必须先做常量时间 Token 校验，避免无效 Token 通过错误详情探测动作或表单字段定义
    if (
      requireTokenHash !== undefined &&
      existing.status === "pending" &&
      (!existing.tokenHash || !hashesEqual(existing.tokenHash, requireTokenHash))
    ) {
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
        status: existing.status,
        message: "Invalid approval token",
      };
    }

    const chosenSpec = existing.actions.find((a) => a.id === actionId);
    if (!chosenSpec) {
      throw new ValidationError(`Unknown approval action '${actionId}'`);
    }

    // 已处于终态（多设备重复点击）直接幂等返回“已由其他设备处理”
    if (existing.status !== "pending") {
      return {
        ok: true,
        alreadyResolved: true,
        approval: toApprovalPublicView(existing),
        status: existing.status,
        chosenAction: existing.chosenAction,
        ...(existing.responseValues ? { responseValues: existing.responseValues } : {}),
        triggeredRunId: existing.triggeredRunId,
        message: "Already handled",
      };
    }

    // 过期检查
    if (existing.expiresAt <= nowMs) {
      const expired = this.opts.approvalRepo.expireOverdue(nowMs);
      for (const item of expired) {
        this.emitUpdated(this.redactRecordAttachments(item));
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

    // 若定义了表单字段且当前动作未跳过校验，则先校验与规范化表单值（校验失败不消费审批）
    let rawValues: Record<string, unknown> | undefined;
    let redactedValues: Record<string, unknown> | undefined;
    let passwordSecrets: string[] = [];
    if (existing.fields && existing.fields.length > 0 && !chosenSpec.skipValidation) {
      const normalized = validateAndNormalizeValues(existing.fields, input.values);
      rawValues = normalized.rawValues;
      redactedValues = normalized.redactedValues;
      passwordSecrets = normalized.passwordSecrets;
    }

    const cas = this.opts.approvalRepo.resolveCas({
      approvalId: input.approvalId,
      chosenAction: actionId,
      resolvedBy: input.resolvedBy,
      responseValues: redactedValues,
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
          ...(latest.responseValues ? { responseValues: latest.responseValues } : {}),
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

    let finalRecord = await this.redactRecordAttachmentsAndWait(cas.record ?? existing);
    let triggeredRunId: string | undefined;
    let triggerWarning: string | undefined;

    // 唤醒模式 A 挂起的脚本（内存直传原始 values，由网关负责将 password 值注册进脱敏器）
    const waiter = this.waiters.get(input.approvalId);
    if (waiter) {
      waiter.settle({
        approvalId: input.approvalId,
        status: "resolved",
        action: actionId,
        ...(rawValues ? { values: rawValues } : {}),
        resolvedBy: input.resolvedBy,
        waitedMs: Math.max(0, nowMs - waiter.startedAt),
      });
    }

    // 模式 B：按选中动作配置触发回调脚本（通过 approval 上下文传入 action/values/payload，不污染 ctx.params）
    if (
      finalRecord.mode === "async" &&
      (chosenSpec.callback || chosenSpec.runScript) &&
      this.triggerScriptHandler
    ) {
      const targetScriptId = chosenSpec.runScript?.scriptId?.trim() || finalRecord.scriptId?.trim();
      if (!targetScriptId) {
        triggerWarning = "Follow-up scriptId is unavailable";
      } else {
        const mergedSpec: ApprovalRunScriptSpec & { scriptId: string } = {
          ...(chosenSpec.runScript ?? {}),
          scriptId: targetScriptId,
          ...((chosenSpec.runScript?.targetKind ?? finalRecord.targetKind)
            ? { targetKind: chosenSpec.runScript?.targetKind ?? finalRecord.targetKind }
            : {}),
          ...((chosenSpec.runScript?.targetId ?? finalRecord.targetId)
            ? { targetId: chosenSpec.runScript?.targetId ?? finalRecord.targetId }
            : {}),
          ...(chosenSpec.runScript?.params ? { params: chosenSpec.runScript.params } : {}),
        };
        const approvalContext: ApprovalCallbackContext = {
          approvalId: finalRecord.approvalId,
          action: actionId,
          ...(rawValues && Object.keys(rawValues).length > 0 ? { values: rawValues } : {}),
          ...(finalRecord.payload ? { payload: finalRecord.payload } : {}),
          resolvedBy: input.resolvedBy,
          ...(finalRecord.runId ? { sourceRunId: finalRecord.runId } : {}),
          ...(chosenSpec.callback ? { selfCallback: true } : {}),
        };
        try {
          const started = await this.triggerScriptHandler(mergedSpec, {
            ...(passwordSecrets.length > 0 ? { redactSecrets: passwordSecrets } : {}),
            approvalContext,
          });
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
            `[approval] Failed to trigger follow-up script ${targetScriptId} for ${input.approvalId}: ${triggerWarning}`,
          );
        }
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
        ...(redactedValues && Object.keys(redactedValues).length > 0
          ? { responseValues: redactedValues }
          : {}),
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
      ...(redactedValues ? { responseValues: redactedValues } : {}),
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
    const finalCancelled = this.redactRecordAttachments(cancelled);
    this.appendAudit({
      actorType,
      actorLabel: resolvedBy,
      action: "approval.cancel",
      approvalId,
      summary: `Cancelled approval '${finalCancelled.title}'`,
      detail: { ...(note ? { note } : {}) },
    });
    this.emitUpdated(finalCancelled);
    return toApprovalPublicView(finalCancelled);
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
      this.emitUpdated(this.redactRecordAttachments(item));
    }
    return cancelled.length;
  }

  /** 服务端启动时清理上次进程残留的 `mode = 'wait'` 审批，保留 `mode = 'async'` 异步审批。 */
  cancelOrphanedWaitApprovals(note = "Server restarted"): number {
    const cancelled = this.opts.approvalRepo.cancelOrphanedWaitApprovals(note);
    for (const item of cancelled) {
      this.emitUpdated(this.redactRecordAttachments(item));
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
      this.emitUpdated(this.redactRecordAttachments(item));
    }
    const prunedIds = this.opts.approvalRepo.pruneOldReturningIds(nowMs - RETENTION_MS);
    if (prunedIds.length > 0) {
      // tick 为同步定时回调，异步清理已删记录的附件目录
      void this.opts.attachmentStore?.deleteApprovalDirs(prunedIds).catch(() => {});
    }
    return { expired: expiredItems.length, pruned: prunedIds.length };
  }

  dispose(): void {
    for (const waiter of this.waiters.values()) {
      clearTimeout(waiter.timer);
      waiter.cleanupSignal?.();
    }
    this.waiters.clear();
  }
}
