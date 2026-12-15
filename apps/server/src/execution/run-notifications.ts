import type { AppLocale, NotificationEvent, TargetKind } from "@pilot/contracts";
import type { RunAccountMeta } from "@pilot/storage";

const MAX_ERROR_BODY_CHARS = 500;

function truncateErrorText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_ERROR_BODY_CHARS) {
    return trimmed;
  }
  return `${trimmed.slice(0, MAX_ERROR_BODY_CHARS)}…`;
}

function formatScalarPreview(value: unknown): string | undefined {
  if (typeof value === "string") {
    const t = value.trim();
    return t.length > 48 ? `${t.slice(0, 48)}…` : t;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return undefined;
}

export function formatOutputBrief(output?: Record<string, unknown>, maxItems = 5): string {
  if (!output) return "";
  const parts: string[] = [];
  for (const [k, v] of Object.entries(output)) {
    const text = formatScalarPreview(v);
    if (text !== undefined) {
      parts.push(`${k}: ${text}`);
      if (parts.length >= maxItems) break;
    }
  }
  return parts.join(" · ");
}

const CONNECTION_ERROR_PATTERNS: readonly RegExp[] = [
  /device\s+['"]?[^'"]+['"]?\s+not found/i,
  /device offline/i,
  /device unauthorized/i,
  /adb\s+push\s+failed/i,
  /adb\s+.*failed/i,
  /u2\s+json-rpc\b.*timed?\s*out/i,
  /takeScreenshot\s+timed?\s*out/i,
  /\b(ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|EPIPE)\b/i,
  /socket hang up/i,
  /transport\s+.*(closed|disconnected|lost)/i,
  /DEVICE_OFFLINE|DEVICE_CONNECTION_ERROR/,
];

/**
 * 判断错误文本是否属于设备传输/连接层异常（如 ADB 掉线、无线调试端口变更、u2 通信超时）。
 */
export function isConnectionErrorMessage(message?: string): boolean {
  if (!message) return false;
  return CONNECTION_ERROR_PATTERNS.some((re) => re.test(message));
}

export function normalizeAppLocale(locale?: string): AppLocale {
  return locale === "en-US" ? "en-US" : "zh-CN";
}

/**
 * 生成巡检任务的展示名称：优先使用已解析的脚本/入口名，避免重复显示 "Headless patrol (N item(s))"。
 */
export function formatPatrolRunLabel(names: readonly string[], locale: AppLocale): string {
  const cleaned = names.map((n) => n.trim()).filter(Boolean);
  if (cleaned.length === 0) {
    return locale === "zh-CN" ? "冷却巡检" : "Patrol";
  }
  if (cleaned.length === 1) {
    return cleaned[0] ?? "";
  }
  if (cleaned.length === 2) {
    return locale === "zh-CN" ? `${cleaned[0]}、${cleaned[1]}` : `${cleaned[0]}, ${cleaned[1]}`;
  }
  return locale === "zh-CN"
    ? `${cleaned[0]} 等 ${cleaned.length} 项`
    : `${cleaned[0]} +${cleaned.length - 1} more`;
}

export function formatNotificationDuration(durationMs: number, locale: AppLocale): string {
  const safeMs = Math.max(0, Math.round(durationMs));
  if (safeMs < 1000) {
    return `${safeMs}ms`;
  }
  const totalSeconds = safeMs / 1000;
  if (totalSeconds < 60) {
    return `${totalSeconds.toFixed(1)}s`;
  }
  const totalSecInt = Math.round(totalSeconds);
  const hours = Math.floor(totalSecInt / 3600);
  const minutes = Math.floor((totalSecInt % 3600) / 60);
  const seconds = totalSecInt % 60;
  if (locale === "zh-CN") {
    if (hours > 0) return `${hours}小时${minutes}分${seconds}秒`;
    return seconds > 0 ? `${minutes}分${seconds}秒` : `${minutes}分`;
  }
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

export interface NotificationTargetInfo {
  kind: TargetKind;
  id: string;
  name: string;
  transportAddr?: string;
}

function resolveTargetDisplayName(target: NotificationTargetInfo, locale: AppLocale): string {
  if (target.kind === "headless") {
    return locale === "zh-CN" ? "无设备池" : "Headless Pool";
  }
  return target.name || target.id;
}

function formatTargetLine(target: NotificationTargetInfo, locale: AppLocale): string {
  const displayName = resolveTargetDisplayName(target, locale);
  if (target.kind === "headless") {
    return locale === "zh-CN" ? `运行目标：${displayName}` : `Target: ${displayName}`;
  }
  const addrSuffix = target.transportAddr ? ` (${target.transportAddr})` : "";
  return locale === "zh-CN"
    ? `设备：${displayName}${addrSuffix}`
    : `Device: ${displayName}${addrSuffix}`;
}

function formatAccountLine(
  account: Pick<RunAccountMeta, "envName" | "remark"> | undefined,
  locale: AppLocale,
): string | undefined {
  if (!account) return undefined;
  const label = account.remark ? `${account.remark} (${account.envName})` : account.envName;
  return locale === "zh-CN" ? `账号：${label}` : `Account: ${label}`;
}

function formatConnectionHint(
  errorText: string,
  target: NotificationTargetInfo,
  locale: AppLocale,
): string | undefined {
  if (target.kind !== "device" || !isConnectionErrorMessage(errorText)) {
    return undefined;
  }
  if (locale === "zh-CN") {
    return target.transportAddr
      ? `提示：设备连接异常（当前登记地址 ${target.transportAddr}），可能因设备关机、断网或无线调试端口变更导致`
      : "提示：设备连接异常，请检查设备电源、网络或无线调试连接状态";
  }
  return target.transportAddr
    ? `Hint: Device connection error (current address ${target.transportAddr}); device may be powered off, offline, or wireless ADB port changed`
    : "Hint: Device connection error; check device power, network, or wireless ADB status";
}

function buildTargetMetadata(target: NotificationTargetInfo, locale: AppLocale) {
  return {
    id: target.id,
    kind: target.kind,
    name: resolveTargetDisplayName(target, locale),
    ...(target.transportAddr ? { transportAddr: target.transportAddr } : {}),
  };
}

export function buildQueueStepFailedNotification(input: {
  locale: AppLocale;
  target: NotificationTargetInfo;
  runId: string;
  runLabel: string;
  stepIndex: number;
  totalSteps: number;
  stepLabel: string;
  activityId: string;
  scriptId: string;
  entryId?: string;
  durationMs: number;
  attempts: number;
  maxRetries: number;
  completedCount: number;
  failedCount: number;
  errorText: string;
  hasFailureSnapshot?: boolean;
  output?: Record<string, unknown>;
  account?: RunAccountMeta;
  ts?: number;
}): NotificationEvent {
  const { locale, target } = input;
  const targetName = resolveTargetDisplayName(target, locale);
  const title =
    locale === "zh-CN"
      ? `[${targetName}] 步骤失败：${input.stepLabel}`
      : `[${targetName}] Step failed: ${input.stepLabel}`;

  const duration = formatNotificationDuration(input.durationMs, locale);
  const retryPart =
    input.maxRetries > 0
      ? locale === "zh-CN"
        ? ` · 重试：${Math.max(0, input.attempts - 1)}/${input.maxRetries}`
        : ` · Retries: ${Math.max(0, input.attempts - 1)}/${input.maxRetries}`
      : "";
  const progressPart =
    input.totalSteps > 1
      ? locale === "zh-CN"
        ? ` · 步骤 ${input.stepIndex}/${input.totalSteps}（成功 ${input.completedCount} / 失败 ${input.failedCount}）`
        : ` · Step ${input.stepIndex}/${input.totalSteps} (ok ${input.completedCount} / failed ${input.failedCount})`
      : "";

  const lines: string[] = [
    formatTargetLine(target, locale),
    locale === "zh-CN"
      ? `任务：${input.runLabel}${progressPart}`
      : `Task: ${input.runLabel}${progressPart}`,
  ];
  const accountLine = formatAccountLine(input.account, locale);
  if (accountLine) lines.push(accountLine);
  lines.push(
    locale === "zh-CN" ? `耗时：${duration}${retryPart}` : `Duration: ${duration}${retryPart}`,
  );
  const outputBrief = formatOutputBrief(input.output);
  if (outputBrief) {
    lines.push(locale === "zh-CN" ? `输出：${outputBrief}` : `Output: ${outputBrief}`);
  }
  const errorPreview = truncateErrorText(input.errorText);
  lines.push(locale === "zh-CN" ? `错误：${errorPreview}` : `Error: ${errorPreview}`);
  const hint = formatConnectionHint(input.errorText, target, locale);
  if (hint) lines.push(hint);
  if (input.hasFailureSnapshot) {
    lines.push(locale === "zh-CN" ? "现场快照：已自动保存" : "Failure snapshot: captured");
  }
  lines.push(locale === "zh-CN" ? `运行 ID：${input.runId}` : `Run ID: ${input.runId}`);

  return {
    title,
    body: lines.join("\n"),
    severity: "error",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `run.failed:${input.activityId}:${target.id}`,
    metadata: {
      eventType: "run.failed",
      scriptId: input.scriptId,
      entryId: input.entryId,
      target: buildTargetMetadata(target, locale),
      step: {
        index: input.stepIndex,
        total: input.totalSteps,
        label: input.stepLabel,
        activityId: input.activityId,
        attempts: input.attempts,
        maxRetries: input.maxRetries,
      },
      ...(input.output ? { output: input.output } : {}),
      run: {
        id: input.runId,
        label: input.runLabel,
        status: "failed",
        durationMs: input.durationMs,
        scriptId: input.scriptId,
        ...(input.entryId ? { entryId: input.entryId } : {}),
      },
      ...(input.account
        ? {
            account: {
              envId: input.account.envId,
              envName: input.account.envName,
              remark: input.account.remark ?? "",
              outcome: "failed",
            },
          }
        : {}),
    },
    ts: input.ts ?? Date.now(),
  };
}

export function buildQueueFinishedNotification(input: {
  locale: AppLocale;
  target: NotificationTargetInfo;
  runId: string;
  runLabel: string;
  completedCount: number;
  totalSteps: number;
  durationMs: number;
  reason?: string;
  scriptId?: string;
  entryId?: string;
  output?: Record<string, unknown>;
  account?: RunAccountMeta;
  ts?: number;
}): NotificationEvent {
  const { locale, target } = input;
  const targetName = resolveTargetDisplayName(target, locale);
  const title =
    locale === "zh-CN"
      ? `[${targetName}] 任务完成：${input.runLabel}`
      : `[${targetName}] Run finished: ${input.runLabel}`;

  const duration = formatNotificationDuration(input.durationMs, locale);
  const lines: string[] = [
    formatTargetLine(target, locale),
    locale === "zh-CN"
      ? `进度：已完成 ${input.completedCount}/${input.totalSteps} 步 · 耗时：${duration}`
      : `Progress: ${input.completedCount}/${input.totalSteps} steps completed · Duration: ${duration}`,
  ];
  const accountLine = formatAccountLine(input.account, locale);
  if (accountLine) lines.push(accountLine);
  const outputBrief = formatOutputBrief(input.output);
  if (outputBrief) {
    lines.push(locale === "zh-CN" ? `结果：${outputBrief}` : `Output: ${outputBrief}`);
  } else if (input.reason && input.reason !== "Queue completed") {
    lines.push(locale === "zh-CN" ? `说明：${input.reason}` : `Summary: ${input.reason}`);
  }
  lines.push(locale === "zh-CN" ? `运行 ID：${input.runId}` : `Run ID: ${input.runId}`);

  return {
    title,
    body: lines.join("\n"),
    severity: "info",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `run.finished:${input.runId}`,
    metadata: {
      eventType: "run.finished",
      target: buildTargetMetadata(target, locale),
      ...(input.scriptId ? { scriptId: input.scriptId } : {}),
      ...(input.entryId ? { entryId: input.entryId } : {}),
      ...(input.output ? { output: input.output } : {}),
      run: {
        id: input.runId,
        label: input.runLabel,
        status: "success",
        durationMs: input.durationMs,
        ...(input.scriptId ? { scriptId: input.scriptId } : {}),
        ...(input.entryId ? { entryId: input.entryId } : {}),
      },
      ...(input.account
        ? {
            account: {
              envId: input.account.envId,
              envName: input.account.envName,
              remark: input.account.remark ?? "",
              outcome: input.account.accountOutcome ?? "success",
            },
          }
        : {}),
    },
    ts: input.ts ?? Date.now(),
  };
}

export function buildBatchFailedNotification(input: {
  locale: AppLocale;
  target: NotificationTargetInfo;
  batchId: string;
  envName: string;
  runId?: string;
  label: string;
  totalAccounts: number;
  successCount: number;
  expiredRemarks: string[];
  blockedRemarks: string[];
  failedRemarks: string[];
  batchOutput: Record<string, unknown>;
  ts?: number;
}): NotificationEvent {
  const { locale, target } = input;
  const targetName = resolveTargetDisplayName(target, locale);
  const title =
    locale === "zh-CN"
      ? `[${targetName}] 多账号批次异常：${input.label}`
      : `[${targetName}] Multi-account batch issues: ${input.label}`;
  const lines: string[] = [
    formatTargetLine(target, locale),
    locale === "zh-CN"
      ? `汇总：共 ${input.totalAccounts} 个账号（成功 ${input.successCount}，过期 ${input.expiredRemarks.length}，受阻 ${input.blockedRemarks.length}，失败 ${input.failedRemarks.length}）`
      : `Summary: ${input.totalAccounts} accounts (ok ${input.successCount}, expired ${input.expiredRemarks.length}, blocked ${input.blockedRemarks.length}, failed ${input.failedRemarks.length})`,
  ];
  if (input.expiredRemarks.length > 0) {
    lines.push(
      locale === "zh-CN"
        ? `已过期：${input.expiredRemarks.join("、")}`
        : `Expired: ${input.expiredRemarks.join(", ")}`,
    );
  }
  if (input.blockedRemarks.length > 0) {
    lines.push(
      locale === "zh-CN"
        ? `受阻：${input.blockedRemarks.join("、")}`
        : `Blocked: ${input.blockedRemarks.join(", ")}`,
    );
  }
  if (input.failedRemarks.length > 0) {
    lines.push(
      locale === "zh-CN"
        ? `失败：${input.failedRemarks.join("、")}`
        : `Failed: ${input.failedRemarks.join(", ")}`,
    );
  }
  lines.push(locale === "zh-CN" ? `批次 ID：${input.batchId}` : `Batch ID: ${input.batchId}`);

  return {
    title,
    body: lines.join("\n"),
    severity: input.failedRemarks.length > 0 || input.expiredRemarks.length > 0 ? "error" : "warn",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `fanout.batch:${input.batchId}`,
    metadata: {
      eventType: "run.failed",
      batchId: input.batchId,
      envName: input.envName,
      target: buildTargetMetadata(target, locale),
      output: input.batchOutput,
      run: {
        id: input.runId ?? input.batchId,
        label: input.label,
        status: "failed",
      },
    },
    ts: input.ts ?? Date.now(),
  };
}

export function buildBatchFinishedNotification(input: {
  locale: AppLocale;
  target: NotificationTargetInfo;
  batchId: string;
  envName: string;
  runId?: string;
  label: string;
  totalAccounts: number;
  accountDetails: string[];
  batchOutput: Record<string, unknown>;
  ts?: number;
}): NotificationEvent {
  const { locale, target } = input;
  const targetName = resolveTargetDisplayName(target, locale);
  const title =
    locale === "zh-CN"
      ? `[${targetName}] 多账号批次完成：${input.label}`
      : `[${targetName}] Multi-account batch finished: ${input.label}`;
  const lines: string[] = [
    formatTargetLine(target, locale),
    locale === "zh-CN"
      ? `汇总：共 ${input.totalAccounts} 个账号全部成功`
      : `Summary: all ${input.totalAccounts} accounts succeeded`,
    ...input.accountDetails,
    locale === "zh-CN" ? `批次 ID：${input.batchId}` : `Batch ID: ${input.batchId}`,
  ];
  return {
    title,
    body: lines.join("\n"),
    severity: "info",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `fanout.batch.finished:${input.batchId}`,
    metadata: {
      eventType: "run.finished",
      batchId: input.batchId,
      envName: input.envName,
      target: buildTargetMetadata(target, locale),
      output: input.batchOutput,
      run: {
        id: input.runId ?? input.batchId,
        label: input.label,
        status: "success",
      },
    },
    ts: input.ts ?? Date.now(),
  };
}

export function buildPatrolStepFailedNotification(input: {
  locale: AppLocale;
  target: NotificationTargetInfo;
  runId: string;
  runLabel: string;
  stepIndex: number;
  totalSteps: number;
  stepLabel: string;
  activityId: string;
  scriptId?: string;
  entryId?: string;
  durationMs: number;
  errorText: string;
  hasFailureSnapshot?: boolean;
  output?: Record<string, unknown>;
  ts?: number;
}): NotificationEvent {
  const { locale, target } = input;
  const targetName = resolveTargetDisplayName(target, locale);
  const title =
    locale === "zh-CN"
      ? `[${targetName}] 巡检失败：${input.stepLabel}`
      : `[${targetName}] Patrol failed: ${input.stepLabel}`;
  const duration = formatNotificationDuration(input.durationMs, locale);
  const lines: string[] = [
    formatTargetLine(target, locale),
    locale === "zh-CN"
      ? `巡检：${input.runLabel} · 项 ${input.stepIndex}/${input.totalSteps}`
      : `Patrol: ${input.runLabel} · Item ${input.stepIndex}/${input.totalSteps}`,
    locale === "zh-CN" ? `耗时：${duration}` : `Duration: ${duration}`,
    locale === "zh-CN" ? `错误：${input.errorText}` : `Error: ${input.errorText}`,
  ];
  const hint = formatConnectionHint(input.errorText, target, locale);
  if (hint) lines.push(hint);
  if (input.hasFailureSnapshot) {
    lines.push(locale === "zh-CN" ? "现场快照：已自动保存" : "Failure snapshot: captured");
  }
  lines.push(locale === "zh-CN" ? `运行 ID：${input.runId}` : `Run ID: ${input.runId}`);

  return {
    title,
    body: lines.join("\n"),
    severity: "error",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `run.failed:${input.activityId}:${target.id}`,
    metadata: {
      eventType: "run.failed",
      target: buildTargetMetadata(target, locale),
      ...(input.scriptId ? { scriptId: input.scriptId } : {}),
      ...(input.entryId ? { entryId: input.entryId } : {}),
      ...(input.output ? { output: input.output } : {}),
      step: {
        index: input.stepIndex,
        total: input.totalSteps,
        label: input.stepLabel,
        activityId: input.activityId,
      },
      run: {
        id: input.runId,
        label: input.runLabel,
        status: "failed",
        durationMs: input.durationMs,
        ...(input.scriptId ? { scriptId: input.scriptId } : {}),
        ...(input.entryId ? { entryId: input.entryId } : {}),
      },
    },
    ts: input.ts ?? Date.now(),
  };
}

export function buildPatrolFinishedNotification(input: {
  locale: AppLocale;
  target: NotificationTargetInfo;
  runId: string;
  runLabel: string;
  checkedCount: number;
  claimedCount: number;
  durationMs: number;
  scriptId?: string;
  entryId?: string;
  output?: Record<string, unknown>;
  ts?: number;
}): NotificationEvent {
  const { locale, target } = input;
  const targetName = resolveTargetDisplayName(target, locale);
  const title =
    locale === "zh-CN"
      ? `[${targetName}] 巡检完成：${input.runLabel}`
      : `[${targetName}] Patrol finished: ${input.runLabel}`;
  const duration = formatNotificationDuration(input.durationMs, locale);
  const lines: string[] = [
    formatTargetLine(target, locale),
    locale === "zh-CN"
      ? `结果：检查 ${input.checkedCount} 项，触发 ${input.claimedCount} 项 · 耗时：${duration}`
      : `Result: checked ${input.checkedCount}, claimed ${input.claimedCount} · Duration: ${duration}`,
  ];
  const outputBrief = formatOutputBrief(input.output);
  if (outputBrief) {
    lines.push(locale === "zh-CN" ? `输出：${outputBrief}` : `Output: ${outputBrief}`);
  }
  lines.push(locale === "zh-CN" ? `运行 ID：${input.runId}` : `Run ID: ${input.runId}`);

  return {
    title,
    body: lines.join("\n"),
    severity: "info",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `run.finished:${input.runId}`,
    metadata: {
      eventType: "run.finished",
      target: buildTargetMetadata(target, locale),
      ...(input.scriptId ? { scriptId: input.scriptId } : {}),
      ...(input.entryId ? { entryId: input.entryId } : {}),
      ...(input.output ? { output: input.output } : {}),
      run: {
        id: input.runId,
        label: input.runLabel,
        status: "success",
        durationMs: input.durationMs,
        ...(input.scriptId ? { scriptId: input.scriptId } : {}),
        ...(input.entryId ? { entryId: input.entryId } : {}),
      },
    },
    ts: input.ts ?? Date.now(),
  };
}

export function buildScriptFailedNotification(input: {
  locale: AppLocale;
  target: NotificationTargetInfo;
  runId: string;
  runLabel: string;
  displayName: string;
  activityId: string;
  scriptId: string;
  entryId?: string;
  durationMs: number;
  errorText: string;
  hasFailureSnapshot?: boolean;
  output?: Record<string, unknown>;
  ts?: number;
}): NotificationEvent {
  const { locale, target } = input;
  const targetName = resolveTargetDisplayName(target, locale);
  const title =
    locale === "zh-CN"
      ? `[${targetName}] 脚本失败：${input.displayName}`
      : `[${targetName}] Script failed: ${input.displayName}`;
  const duration = formatNotificationDuration(input.durationMs, locale);
  const lines: string[] = [
    formatTargetLine(target, locale),
    locale === "zh-CN" ? `脚本：${input.displayName}` : `Script: ${input.displayName}`,
    locale === "zh-CN" ? `耗时：${duration}` : `Duration: ${duration}`,
  ];
  const outputBrief = formatOutputBrief(input.output);
  if (outputBrief) {
    lines.push(locale === "zh-CN" ? `输出：${outputBrief}` : `Output: ${outputBrief}`);
  }
  const errorPreview = truncateErrorText(input.errorText);
  lines.push(locale === "zh-CN" ? `错误：${errorPreview}` : `Error: ${errorPreview}`);
  const hint = formatConnectionHint(input.errorText, target, locale);
  if (hint) lines.push(hint);
  if (input.hasFailureSnapshot) {
    lines.push(locale === "zh-CN" ? "现场快照：已自动保存" : "Failure snapshot: captured");
  }
  lines.push(locale === "zh-CN" ? `运行 ID：${input.runId}` : `Run ID: ${input.runId}`);

  return {
    title,
    body: lines.join("\n"),
    severity: "error",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `run.failed:${input.activityId}:${target.id}`,
    metadata: {
      eventType: "run.failed",
      target: buildTargetMetadata(target, locale),
      scriptId: input.scriptId,
      entryId: input.entryId,
      ...(input.output ? { output: input.output } : {}),
      run: {
        id: input.runId,
        label: input.runLabel,
        status: "failed",
        durationMs: input.durationMs,
        scriptId: input.scriptId,
        ...(input.entryId ? { entryId: input.entryId } : {}),
      },
    },
    ts: input.ts ?? Date.now(),
  };
}

export function buildScriptFinishedNotification(input: {
  locale: AppLocale;
  target: NotificationTargetInfo;
  runId: string;
  runLabel: string;
  displayName: string;
  scriptId: string;
  entryId?: string;
  durationMs: number;
  summaryText?: string;
  output?: Record<string, unknown>;
  ts?: number;
}): NotificationEvent {
  const { locale, target } = input;
  const targetName = resolveTargetDisplayName(target, locale);
  const title =
    locale === "zh-CN"
      ? `[${targetName}] 脚本完成：${input.displayName}`
      : `[${targetName}] Script finished: ${input.displayName}`;
  const duration = formatNotificationDuration(input.durationMs, locale);
  const lines: string[] = [
    formatTargetLine(target, locale),
    locale === "zh-CN"
      ? `脚本：${input.displayName} · 耗时：${duration}`
      : `Script: ${input.displayName} · Duration: ${duration}`,
  ];
  const outputBrief = formatOutputBrief(input.output);
  const detail = [input.summaryText, outputBrief].filter(Boolean).join(" · ");
  if (detail) {
    lines.push(locale === "zh-CN" ? `结果：${detail}` : `Result: ${detail}`);
  }
  lines.push(locale === "zh-CN" ? `运行 ID：${input.runId}` : `Run ID: ${input.runId}`);

  return {
    title,
    body: lines.join("\n"),
    severity: "info",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `run.finished:${input.runId}`,
    metadata: {
      eventType: "run.finished",
      target: buildTargetMetadata(target, locale),
      scriptId: input.scriptId,
      entryId: input.entryId,
      ...(input.output ? { output: input.output } : {}),
      run: {
        id: input.runId,
        label: input.runLabel,
        status: "success",
        durationMs: input.durationMs,
        scriptId: input.scriptId,
        ...(input.entryId ? { entryId: input.entryId } : {}),
      },
    },
    ts: input.ts ?? Date.now(),
  };
}
