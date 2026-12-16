import {
  type AppLocale,
  type NotificationEvent,
  normalizeAppLocale,
  type TargetKind,
} from "@pilot/contracts";
import { createMessageCatalog } from "@pilot/core";
import type { RunAccountMeta } from "@pilot/storage";

export { normalizeAppLocale };

const t = createMessageCatalog({
  "zh-CN": {
    patrolFallback: "冷却巡检",
    patrolTwoItems: "{first}、{second}",
    patrolManyItems: "{first} 等 {count} 项",
    headlessQueueLabel: "无设备队列（{count} 项）",
    deviceQueueLabel: "任务队列（{count} 项）",
    retryBatchLabel: "{label} (重试)",
    durationHours: "{hours}小时{minutes}分{seconds}秒",
    durationMinutesSeconds: "{minutes}分{seconds}秒",
    durationMinutes: "{minutes}分",
    headlessName: "无设备池",
    targetHeadlessLine: "运行目标：{name}",
    targetDeviceLine: "设备：{name}{addrSuffix}",
    accountLine: "账号：{label}",
    connHintWithAddr:
      "提示：设备连接异常（当前登记地址 {addr}），可能因设备关机、断网或无线调试端口变更导致",
    connHintNoAddr: "提示：设备连接异常，请检查设备电源、网络或无线调试连接状态",
    snapshotCaptured: "现场快照：已自动保存",
    runIdLine: "运行 ID：{runId}",
    batchIdLine: "批次 ID：{batchId}",
    durationLine: "耗时：{duration}{retryPart}",
    outputLine: "输出：{output}",
    resultLine: "结果：{result}",
    summaryLine: "说明：{summary}",
    errorLine: "错误：{error}",
    retryPart: " · 重试：{used}/{max}",
    queueStepFailedTitle: "[{target}] 步骤失败：{stepLabel}",
    queueStepProgress: " · 步骤 {index}/{total}（成功 {ok} / 失败 {failed}）",
    queueTaskLine: "任务：{label}{progressPart}",
    queueFinishedTitle: "[{target}] 任务完成：{label}",
    queueFinishedProgress: "进度：已完成 {ok}/{total} 步 · 耗时：{duration}",
    batchFailedTitle: "[{target}] 多账号批次异常：{label}",
    batchFailedSummary:
      "汇总：共 {total} 个账号（成功 {ok}，过期 {expired}，受阻 {blocked}，失败 {failed}）",
    batchExpiredLine: "已过期：{names}",
    batchBlockedLine: "受阻：{names}",
    batchFailedLine: "失败：{names}",
    listJoiner: "、",
    batchFinishedTitle: "[{target}] 多账号批次完成：{label}",
    batchFinishedSummary: "汇总：共 {total} 个账号全部成功",
    patrolStepFailedTitle: "[{target}] 巡检失败：{stepLabel}",
    patrolStepLine: "巡检：{label} · 项 {index}/{total}",
    patrolFinishedTitle: "[{target}] 巡检完成：{label}",
    patrolFinishedResult: "结果：检查 {checked} 项，触发 {claimed} 项 · 耗时：{duration}",
    scriptFailedTitle: "[{target}] 脚本失败：{displayName}",
    scriptLine: "脚本：{displayName}",
    scriptFinishedTitle: "[{target}] 脚本完成：{displayName}",
    scriptFinishedLine: "脚本：{displayName} · 耗时：{duration}",
    recoverySkippedTitle: "[无设备池] 恢复脚本已跳过：{recoveryTarget}",
    recoverySkippedBody:
      "无设备脚本触发受阻（{reason}），当前无可用的已启用物理设备执行恢复脚本 {recoveryTarget}",
    interventionDefaultTitle: "需要人工介入",
    interventionTitle: "[{target}] {title}",
    interventionBody: "{message}\n打开实时投屏：{deepLink}",
    watchdogTitle: "[{target}] 画面停滞告警",
    watchdogBody: "设备 {target} 画面已连续 {elapsedSec} 秒无变化{abortedPart}",
    watchdogAbortedPart: "，已自动中止当前任务",
  },
  "en-US": {
    patrolFallback: "Patrol",
    patrolTwoItems: "{first}, {second}",
    patrolManyItems: "{first} +{rest} more",
    headlessQueueLabel: "Headless queue ({count} item(s))",
    deviceQueueLabel: "Task queue ({count} item(s))",
    retryBatchLabel: "{label} (Retry)",
    durationHours: "{hours}h {minutes}m {seconds}s",
    durationMinutesSeconds: "{minutes}m {seconds}s",
    durationMinutes: "{minutes}m",
    headlessName: "Headless Pool",
    targetHeadlessLine: "Target: {name}",
    targetDeviceLine: "Device: {name}{addrSuffix}",
    accountLine: "Account: {label}",
    connHintWithAddr:
      "Hint: Device connection error (current address {addr}); device may be powered off, offline, or wireless ADB port changed",
    connHintNoAddr:
      "Hint: Device connection error; check device power, network, or wireless ADB status",
    snapshotCaptured: "Failure snapshot: captured",
    runIdLine: "Run ID: {runId}",
    batchIdLine: "Batch ID: {batchId}",
    durationLine: "Duration: {duration}{retryPart}",
    outputLine: "Output: {output}",
    resultLine: "Result: {result}",
    summaryLine: "Summary: {summary}",
    errorLine: "Error: {error}",
    retryPart: " · Retries: {used}/{max}",
    queueStepFailedTitle: "[{target}] Step failed: {stepLabel}",
    queueStepProgress: " · Step {index}/{total} (ok {ok} / failed {failed})",
    queueTaskLine: "Task: {label}{progressPart}",
    queueFinishedTitle: "[{target}] Run finished: {label}",
    queueFinishedProgress: "Progress: {ok}/{total} steps completed · Duration: {duration}",
    batchFailedTitle: "[{target}] Multi-account batch issues: {label}",
    batchFailedSummary:
      "Summary: {total} accounts (ok {ok}, expired {expired}, blocked {blocked}, failed {failed})",
    batchExpiredLine: "Expired: {names}",
    batchBlockedLine: "Blocked: {names}",
    batchFailedLine: "Failed: {names}",
    listJoiner: ", ",
    batchFinishedTitle: "[{target}] Multi-account batch finished: {label}",
    batchFinishedSummary: "Summary: all {total} accounts succeeded",
    patrolStepFailedTitle: "[{target}] Patrol failed: {stepLabel}",
    patrolStepLine: "Patrol: {label} · Item {index}/{total}",
    patrolFinishedTitle: "[{target}] Patrol finished: {label}",
    patrolFinishedResult: "Result: checked {checked}, claimed {claimed} · Duration: {duration}",
    scriptFailedTitle: "[{target}] Script failed: {displayName}",
    scriptLine: "Script: {displayName}",
    scriptFinishedTitle: "[{target}] Script finished: {displayName}",
    scriptFinishedLine: "Script: {displayName} · Duration: {duration}",
    recoverySkippedTitle: "[Headless Pool] Recovery skipped: {recoveryTarget}",
    recoverySkippedBody:
      "Headless script blocked ({reason}); no enabled physical device available for recovery {recoveryTarget}",
    interventionDefaultTitle: "Manual intervention required",
    interventionTitle: "[{target}] {title}",
    interventionBody: "{message}\nOpen live cast: {deepLink}",
    watchdogTitle: "[{target}] Stagnant Screen Watchdog Alert",
    watchdogBody: "Device {target} screen unchanged for {elapsedSec}s{abortedPart}",
    watchdogAbortedPart: "; current run aborted automatically",
  },
});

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
    const trimmed = value.trim();
    return trimmed.length > 48 ? `${trimmed.slice(0, 48)}…` : trimmed;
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

/**
 * 生成巡检任务的展示名称：优先使用已解析的脚本/入口名，避免重复显示 "Headless patrol (N item(s))"。
 */
export function formatPatrolRunLabel(names: readonly string[], locale?: AppLocale): string {
  const loc = normalizeAppLocale(locale);
  const cleaned = names.map((n) => n.trim()).filter(Boolean);
  if (cleaned.length === 0) {
    return t(loc, "patrolFallback");
  }
  if (cleaned.length === 1) {
    return cleaned[0] ?? "";
  }
  if (cleaned.length === 2) {
    return t(loc, "patrolTwoItems", { first: cleaned[0] ?? "", second: cleaned[1] ?? "" });
  }
  return t(loc, "patrolManyItems", {
    first: cleaned[0] ?? "",
    count: cleaned.length,
    rest: cleaned.length - 1,
  });
}

export function formatDefaultQueueLabel(
  targetKind: TargetKind,
  count: number,
  locale?: AppLocale,
): string {
  const loc = normalizeAppLocale(locale);
  return targetKind === "headless"
    ? t(loc, "headlessQueueLabel", { count })
    : t(loc, "deviceQueueLabel", { count });
}

export function stripRetryBatchSuffix(label: string): string {
  return label.replace(/\s*\((?:重试|Retry)\)$/i, "").trim();
}

export function formatRetryBatchLabel(baseLabel: string, locale?: AppLocale): string {
  return t(normalizeAppLocale(locale), "retryBatchLabel", { label: baseLabel });
}

export function formatNotificationDuration(durationMs: number, locale?: AppLocale): string {
  const loc = normalizeAppLocale(locale);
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
  if (hours > 0) {
    return t(loc, "durationHours", { hours, minutes, seconds });
  }
  return seconds > 0
    ? t(loc, "durationMinutesSeconds", { minutes, seconds })
    : t(loc, "durationMinutes", { minutes });
}

export interface NotificationTargetInfo {
  kind: TargetKind;
  id: string;
  name: string;
  transportAddr?: string;
}

function resolveTargetDisplayName(target: NotificationTargetInfo, locale: AppLocale): string {
  if (target.kind === "headless") {
    return t(locale, "headlessName");
  }
  return target.name || target.id;
}

function formatTargetLine(target: NotificationTargetInfo, locale: AppLocale): string {
  const displayName = resolveTargetDisplayName(target, locale);
  if (target.kind === "headless") {
    return t(locale, "targetHeadlessLine", { name: displayName });
  }
  const addrSuffix = target.transportAddr ? ` (${target.transportAddr})` : "";
  return t(locale, "targetDeviceLine", { name: displayName, addrSuffix });
}

function formatAccountLine(
  account: Pick<RunAccountMeta, "envName" | "remark"> | undefined,
  locale: AppLocale,
): string | undefined {
  if (!account) return undefined;
  const label = account.remark ? `${account.remark} (${account.envName})` : account.envName;
  return t(locale, "accountLine", { label });
}

function formatConnectionHint(
  errorText: string,
  target: NotificationTargetInfo,
  locale: AppLocale,
): string | undefined {
  if (target.kind !== "device" || !isConnectionErrorMessage(errorText)) {
    return undefined;
  }
  return target.transportAddr
    ? t(locale, "connHintWithAddr", { addr: target.transportAddr })
    : t(locale, "connHintNoAddr");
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
  const loc = normalizeAppLocale(input.locale);
  const { target } = input;
  const targetName = resolveTargetDisplayName(target, loc);
  const duration = formatNotificationDuration(input.durationMs, loc);
  const retryPart =
    input.maxRetries > 0
      ? t(loc, "retryPart", { used: Math.max(0, input.attempts - 1), max: input.maxRetries })
      : "";
  const progressPart =
    input.totalSteps > 1
      ? t(loc, "queueStepProgress", {
          index: input.stepIndex,
          total: input.totalSteps,
          ok: input.completedCount,
          failed: input.failedCount,
        })
      : "";

  const lines: string[] = [
    formatTargetLine(target, loc),
    t(loc, "queueTaskLine", { label: input.runLabel, progressPart }),
  ];
  const accountLine = formatAccountLine(input.account, loc);
  if (accountLine) lines.push(accountLine);
  lines.push(t(loc, "durationLine", { duration, retryPart }));
  const outputBrief = formatOutputBrief(input.output);
  if (outputBrief) {
    lines.push(t(loc, "outputLine", { output: outputBrief }));
  }
  lines.push(t(loc, "errorLine", { error: truncateErrorText(input.errorText) }));
  const hint = formatConnectionHint(input.errorText, target, loc);
  if (hint) lines.push(hint);
  if (input.hasFailureSnapshot) {
    lines.push(t(loc, "snapshotCaptured"));
  }
  lines.push(t(loc, "runIdLine", { runId: input.runId }));

  return {
    title: t(loc, "queueStepFailedTitle", { target: targetName, stepLabel: input.stepLabel }),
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
      target: buildTargetMetadata(target, loc),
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
  const loc = normalizeAppLocale(input.locale);
  const { target } = input;
  const targetName = resolveTargetDisplayName(target, loc);
  const duration = formatNotificationDuration(input.durationMs, loc);
  const lines: string[] = [
    formatTargetLine(target, loc),
    t(loc, "queueFinishedProgress", {
      ok: input.completedCount,
      total: input.totalSteps,
      duration,
    }),
  ];
  const accountLine = formatAccountLine(input.account, loc);
  if (accountLine) lines.push(accountLine);
  const outputBrief = formatOutputBrief(input.output);
  if (outputBrief) {
    lines.push(t(loc, "outputLine", { output: outputBrief }));
  } else if (input.reason && input.reason !== "Queue completed") {
    lines.push(t(loc, "summaryLine", { summary: input.reason }));
  }
  lines.push(t(loc, "runIdLine", { runId: input.runId }));

  return {
    title: t(loc, "queueFinishedTitle", { target: targetName, label: input.runLabel }),
    body: lines.join("\n"),
    severity: "info",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `run.finished:${input.runId}`,
    metadata: {
      eventType: "run.finished",
      target: buildTargetMetadata(target, loc),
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
  const loc = normalizeAppLocale(input.locale);
  const { target } = input;
  const targetName = resolveTargetDisplayName(target, loc);
  const joiner = t(loc, "listJoiner");
  const lines: string[] = [
    formatTargetLine(target, loc),
    t(loc, "batchFailedSummary", {
      total: input.totalAccounts,
      ok: input.successCount,
      expired: input.expiredRemarks.length,
      blocked: input.blockedRemarks.length,
      failed: input.failedRemarks.length,
    }),
  ];
  if (input.expiredRemarks.length > 0) {
    lines.push(t(loc, "batchExpiredLine", { names: input.expiredRemarks.join(joiner) }));
  }
  if (input.blockedRemarks.length > 0) {
    lines.push(t(loc, "batchBlockedLine", { names: input.blockedRemarks.join(joiner) }));
  }
  if (input.failedRemarks.length > 0) {
    lines.push(t(loc, "batchFailedLine", { names: input.failedRemarks.join(joiner) }));
  }
  lines.push(t(loc, "batchIdLine", { batchId: input.batchId }));

  return {
    title: t(loc, "batchFailedTitle", { target: targetName, label: input.label }),
    body: lines.join("\n"),
    severity: input.failedRemarks.length > 0 || input.expiredRemarks.length > 0 ? "error" : "warn",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    actionUrl: `/#/history/${encodeURIComponent(input.batchId)}`,
    dedupKey: `fanout.batch:${input.batchId}`,
    metadata: {
      eventType: "run.failed",
      batchId: input.batchId,
      envName: input.envName,
      target: buildTargetMetadata(target, loc),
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
  const loc = normalizeAppLocale(input.locale);
  const { target } = input;
  const targetName = resolveTargetDisplayName(target, loc);
  const lines: string[] = [
    formatTargetLine(target, loc),
    t(loc, "batchFinishedSummary", { total: input.totalAccounts }),
    ...input.accountDetails,
    t(loc, "batchIdLine", { batchId: input.batchId }),
  ];
  return {
    title: t(loc, "batchFinishedTitle", { target: targetName, label: input.label }),
    body: lines.join("\n"),
    severity: "info",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    actionUrl: `/#/history/${encodeURIComponent(input.batchId)}`,
    dedupKey: `fanout.batch.finished:${input.batchId}`,
    metadata: {
      eventType: "run.finished",
      batchId: input.batchId,
      envName: input.envName,
      target: buildTargetMetadata(target, loc),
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
  const loc = normalizeAppLocale(input.locale);
  const { target } = input;
  const targetName = resolveTargetDisplayName(target, loc);
  const duration = formatNotificationDuration(input.durationMs, loc);
  const lines: string[] = [
    formatTargetLine(target, loc),
    t(loc, "patrolStepLine", {
      label: input.runLabel,
      index: input.stepIndex,
      total: input.totalSteps,
    }),
    t(loc, "durationLine", { duration, retryPart: "" }),
    t(loc, "errorLine", { error: truncateErrorText(input.errorText) }),
  ];
  const hint = formatConnectionHint(input.errorText, target, loc);
  if (hint) lines.push(hint);
  if (input.hasFailureSnapshot) {
    lines.push(t(loc, "snapshotCaptured"));
  }
  lines.push(t(loc, "runIdLine", { runId: input.runId }));

  return {
    title: t(loc, "patrolStepFailedTitle", { target: targetName, stepLabel: input.stepLabel }),
    body: lines.join("\n"),
    severity: "error",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `run.failed:${input.activityId}:${target.id}`,
    metadata: {
      eventType: "run.failed",
      target: buildTargetMetadata(target, loc),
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
  const loc = normalizeAppLocale(input.locale);
  const { target } = input;
  const targetName = resolveTargetDisplayName(target, loc);
  const duration = formatNotificationDuration(input.durationMs, loc);
  const lines: string[] = [
    formatTargetLine(target, loc),
    t(loc, "patrolFinishedResult", {
      checked: input.checkedCount,
      claimed: input.claimedCount,
      duration,
    }),
  ];
  const outputBrief = formatOutputBrief(input.output);
  if (outputBrief) {
    lines.push(t(loc, "outputLine", { output: outputBrief }));
  }
  lines.push(t(loc, "runIdLine", { runId: input.runId }));

  return {
    title: t(loc, "patrolFinishedTitle", { target: targetName, label: input.runLabel }),
    body: lines.join("\n"),
    severity: "info",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `run.finished:${input.runId}`,
    metadata: {
      eventType: "run.finished",
      target: buildTargetMetadata(target, loc),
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
  const loc = normalizeAppLocale(input.locale);
  const { target } = input;
  const targetName = resolveTargetDisplayName(target, loc);
  const duration = formatNotificationDuration(input.durationMs, loc);
  const lines: string[] = [
    formatTargetLine(target, loc),
    t(loc, "scriptLine", { displayName: input.displayName }),
    t(loc, "durationLine", { duration, retryPart: "" }),
  ];
  const outputBrief = formatOutputBrief(input.output);
  if (outputBrief) {
    lines.push(t(loc, "outputLine", { output: outputBrief }));
  }
  lines.push(t(loc, "errorLine", { error: truncateErrorText(input.errorText) }));
  const hint = formatConnectionHint(input.errorText, target, loc);
  if (hint) lines.push(hint);
  if (input.hasFailureSnapshot) {
    lines.push(t(loc, "snapshotCaptured"));
  }
  lines.push(t(loc, "runIdLine", { runId: input.runId }));

  return {
    title: t(loc, "scriptFailedTitle", { target: targetName, displayName: input.displayName }),
    body: lines.join("\n"),
    severity: "error",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `run.failed:${input.activityId}:${target.id}`,
    metadata: {
      eventType: "run.failed",
      target: buildTargetMetadata(target, loc),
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
  const loc = normalizeAppLocale(input.locale);
  const { target } = input;
  const targetName = resolveTargetDisplayName(target, loc);
  const duration = formatNotificationDuration(input.durationMs, loc);
  const lines: string[] = [
    formatTargetLine(target, loc),
    t(loc, "scriptFinishedLine", { displayName: input.displayName, duration }),
  ];
  const outputBrief = formatOutputBrief(input.output);
  const detail = [input.summaryText, outputBrief].filter(Boolean).join(" · ");
  if (detail) {
    lines.push(t(loc, "resultLine", { result: detail }));
  }
  lines.push(t(loc, "runIdLine", { runId: input.runId }));

  return {
    title: t(loc, "scriptFinishedTitle", { target: targetName, displayName: input.displayName }),
    body: lines.join("\n"),
    severity: "info",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `run.finished:${input.runId}`,
    metadata: {
      eventType: "run.finished",
      target: buildTargetMetadata(target, loc),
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

export function buildRecoverySkippedNotification(input: {
  locale?: AppLocale;
  targetId: string;
  runId: string;
  scriptId: string;
  recoveryTarget: string;
  reason?: string;
  ts?: number;
}): NotificationEvent {
  const loc = normalizeAppLocale(input.locale);
  return {
    title: t(loc, "recoverySkippedTitle", { recoveryTarget: input.recoveryTarget }),
    body: t(loc, "recoverySkippedBody", {
      reason: input.reason || "blocked",
      recoveryTarget: input.recoveryTarget,
    }),
    severity: "warn",
    targetKind: "headless",
    targetId: input.targetId,
    runId: input.runId,
    ts: input.ts ?? Date.now(),
    metadata: {
      eventType: "recovery.skipped",
      target: buildTargetMetadata({ kind: "headless", id: input.targetId, name: "" }, loc),
      scriptId: input.scriptId,
      recoveryTarget: input.recoveryTarget,
    },
  };
}

export function formatInterventionNotification(input: {
  locale?: AppLocale;
  customTitle?: string;
  deviceName: string;
  message: string;
  deepLink: string;
}): { title: string; body: string; eventTitle: string } {
  const loc = normalizeAppLocale(input.locale);
  const eventTitle = input.customTitle?.trim() || t(loc, "interventionDefaultTitle");
  return {
    eventTitle,
    title: t(loc, "interventionTitle", { target: input.deviceName, title: eventTitle }),
    body: t(loc, "interventionBody", { message: input.message, deepLink: input.deepLink }),
  };
}

export function formatWatchdogAlertNotification(input: {
  locale?: AppLocale;
  deviceName: string;
  elapsedSec: number;
  aborted: boolean;
}): { title: string; body: string } {
  const loc = normalizeAppLocale(input.locale);
  return {
    title: t(loc, "watchdogTitle", { target: input.deviceName }),
    body: t(loc, "watchdogBody", {
      target: input.deviceName,
      elapsedSec: input.elapsedSec,
      abortedPart: input.aborted ? t(loc, "watchdogAbortedPart") : "",
    }),
  };
}
