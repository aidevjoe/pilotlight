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
  "en-US": {
    "notify.run.patrolFallback": "Patrol",
    "notify.run.patrolTwoItems": "{first}, {second}",
    "notify.run.patrolManyItems": "{first} +{rest} more",
    "notify.run.headlessQueueLabel": "Headless queue ({count} item(s))",
    "notify.run.deviceQueueLabel": "Task queue ({count} item(s))",
    "notify.run.retryBatchLabel": "{label} (Retry)",
    "notify.run.durationHours": "{hours}h {minutes}m {seconds}s",
    "notify.run.durationMinutesSeconds": "{minutes}m {seconds}s",
    "notify.run.durationMinutes": "{minutes}m",
    "notify.run.headlessName": "Headless Pool",
    "notify.run.targetHeadlessLine": "Target: {name}",
    "notify.run.targetDeviceLine": "Device: {name}{addrSuffix}",
    "notify.run.accountLine": "Account: {label}",
    "notify.run.connHintWithAddr":
      "Hint: Device connection error (current address {addr}); device may be powered off, offline, or wireless ADB port changed",
    "notify.run.connHintNoAddr":
      "Hint: Device connection error; check device power, network, or wireless ADB status",
    "notify.run.snapshotCaptured": "Failure snapshot: captured",
    "notify.run.runIdLine": "Run ID: {runId}",
    "notify.run.batchIdLine": "Batch ID: {batchId}",
    "notify.run.durationLine": "Duration: {duration}{retryPart}",
    "notify.run.outputLine": "Output: {output}",
    "notify.run.resultLine": "Result: {result}",
    "notify.run.summaryLine": "Summary: {summary}",
    "notify.run.errorLine": "Error: {error}",
    "notify.run.retryPart": " · Retries: {used}/{max}",
    "notify.run.queueStepFailedTitle": "[{target}] Step failed: {stepLabel}",
    "notify.run.queueStepProgress": " · Step {index}/{total} (ok {ok} / failed {failed})",
    "notify.run.queueTaskLine": "Task: {label}{progressPart}",
    "notify.run.queueFinishedTitle": "[{target}] Run finished: {label}",
    "notify.run.queueFinishedProgress":
      "Progress: {ok}/{total} steps completed · Duration: {duration}",
    "notify.run.batchFailedTitle": "[{target}] Multi-account batch issues: {label}",
    "notify.run.batchFailedSummary":
      "Summary: {total} accounts (ok {ok}, expired {expired}, blocked {blocked}, failed {failed})",
    "notify.run.batchExpiredLine": "Expired: {names}",
    "notify.run.batchBlockedLine": "Blocked: {names}",
    "notify.run.batchFailedLine": "Failed: {names}",
    "notify.run.listJoiner": ", ",
    "notify.run.batchFinishedTitle": "[{target}] Multi-account batch finished: {label}",
    "notify.run.batchFinishedSummary": "Summary: all {total} accounts succeeded",
    "notify.run.patrolStepFailedTitle": "[{target}] Patrol failed: {stepLabel}",
    "notify.run.patrolStepLine": "Patrol: {label} · Item {index}/{total}",
    "notify.run.patrolFinishedTitle": "[{target}] Patrol finished: {label}",
    "notify.run.patrolFinishedResult":
      "Result: checked {checked}, claimed {claimed} · Duration: {duration}",
    "notify.run.scriptFailedTitle": "[{target}] Script failed: {displayName}",
    "notify.run.scriptLine": "Script: {displayName}",
    "notify.run.scriptFinishedTitle": "[{target}] Script finished: {displayName}",
    "notify.run.scriptFinishedLine": "Script: {displayName} · Duration: {duration}",
    "notify.run.recoverySkippedTitle": "[Headless Pool] Recovery skipped: {recoveryTarget}",
    "notify.run.recoverySkippedBody":
      "Headless script blocked ({reason}); no enabled physical device available for recovery {recoveryTarget}",
    "notify.run.interventionDefaultTitle": "Manual intervention required",
    "notify.run.interventionTitle": "[{target}] {title}",
    "notify.run.interventionBody": "{message}\nOpen live cast: {deepLink}",
    "notify.run.watchdogTitle": "[{target}] Stagnant Screen Watchdog Alert",
    "notify.run.watchdogBody": "Device {target} screen unchanged for {elapsedSec}s{abortedPart}",
    "notify.run.watchdogAbortedPart": "; current run aborted automatically",
  },
  "zh-CN": {
    "notify.run.patrolFallback": "冷却巡检",
    "notify.run.patrolTwoItems": "{first}、{second}",
    "notify.run.patrolManyItems": "{first} 及另外 {rest} 项",
    "notify.run.headlessQueueLabel": "无设备队列（{count} 项）",
    "notify.run.deviceQueueLabel": "任务队列（{count} 项）",
    "notify.run.retryBatchLabel": "{label} (重试)",
    "notify.run.durationHours": "{hours}小时{minutes}分{seconds}秒",
    "notify.run.durationMinutesSeconds": "{minutes}分{seconds}秒",
    "notify.run.durationMinutes": "{minutes}分",
    "notify.run.headlessName": "无设备池",
    "notify.run.targetHeadlessLine": "运行目标：{name}",
    "notify.run.targetDeviceLine": "设备：{name}{addrSuffix}",
    "notify.run.accountLine": "账号：{label}",
    "notify.run.connHintWithAddr":
      "提示：设备连接异常（当前登记地址 {addr}），可能因设备关机、断网或无线调试端口变更导致",
    "notify.run.connHintNoAddr": "提示：设备连接异常，请检查设备电源、网络或无线调试连接状态",
    "notify.run.snapshotCaptured": "现场快照：已自动保存",
    "notify.run.runIdLine": "运行 ID：{runId}",
    "notify.run.batchIdLine": "批次 ID：{batchId}",
    "notify.run.durationLine": "耗时：{duration}{retryPart}",
    "notify.run.outputLine": "输出：{output}",
    "notify.run.resultLine": "结果：{result}",
    "notify.run.summaryLine": "说明：{summary}",
    "notify.run.errorLine": "错误：{error}",
    "notify.run.retryPart": " · 重试：{used}/{max}",
    "notify.run.queueStepFailedTitle": "[{target}] 步骤失败：{stepLabel}",
    "notify.run.queueStepProgress": " · 步骤 {index}/{total}（成功 {ok} / 失败 {failed}）",
    "notify.run.queueTaskLine": "任务：{label}{progressPart}",
    "notify.run.queueFinishedTitle": "[{target}] 任务完成：{label}",
    "notify.run.queueFinishedProgress": "进度：已完成 {ok}/{total} 步 · 耗时：{duration}",
    "notify.run.batchFailedTitle": "[{target}] 多账号批次异常：{label}",
    "notify.run.batchFailedSummary":
      "汇总：共 {total} 个账号（成功 {ok}，过期 {expired}，受阻 {blocked}，失败 {failed}）",
    "notify.run.batchExpiredLine": "已过期：{names}",
    "notify.run.batchBlockedLine": "受阻：{names}",
    "notify.run.batchFailedLine": "失败：{names}",
    "notify.run.listJoiner": "、",
    "notify.run.batchFinishedTitle": "[{target}] 多账号批次完成：{label}",
    "notify.run.batchFinishedSummary": "汇总：共 {total} 个账号全部成功",
    "notify.run.patrolStepFailedTitle": "[{target}] 巡检失败：{stepLabel}",
    "notify.run.patrolStepLine": "巡检：{label} · 项 {index}/{total}",
    "notify.run.patrolFinishedTitle": "[{target}] 巡检完成：{label}",
    "notify.run.patrolFinishedResult":
      "结果：检查 {checked} 项，触发 {claimed} 项 · 耗时：{duration}",
    "notify.run.scriptFailedTitle": "[{target}] 脚本失败：{displayName}",
    "notify.run.scriptLine": "脚本：{displayName}",
    "notify.run.scriptFinishedTitle": "[{target}] 脚本完成：{displayName}",
    "notify.run.scriptFinishedLine": "脚本：{displayName} · 耗时：{duration}",
    "notify.run.recoverySkippedTitle": "[无设备池] 恢复脚本已跳过：{recoveryTarget}",
    "notify.run.recoverySkippedBody":
      "无设备脚本触发受阻（{reason}），当前无可用的已启用物理设备执行恢复脚本 {recoveryTarget}",
    "notify.run.interventionDefaultTitle": "需要人工介入",
    "notify.run.interventionTitle": "[{target}] {title}",
    "notify.run.interventionBody": "{message}\n打开实时投屏：{deepLink}",
    "notify.run.watchdogTitle": "[{target}] 画面停滞告警",
    "notify.run.watchdogBody": "设备 {target} 画面已连续 {elapsedSec} 秒无变化{abortedPart}",
    "notify.run.watchdogAbortedPart": "，已自动中止当前任务",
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
    return t(loc, "notify.run.patrolFallback");
  }
  if (cleaned.length === 1) {
    return cleaned[0] ?? "";
  }
  if (cleaned.length === 2) {
    return t(loc, "notify.run.patrolTwoItems", {
      first: cleaned[0] ?? "",
      second: cleaned[1] ?? "",
    });
  }
  return t(loc, "notify.run.patrolManyItems", {
    first: cleaned[0] ?? "",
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
    ? t(loc, "notify.run.headlessQueueLabel", { count })
    : t(loc, "notify.run.deviceQueueLabel", { count });
}

export function stripRetryBatchSuffix(label: string): string {
  return label.replace(/\s*\((?:重试|Retry)\)$/i, "").trim();
}

export function formatRetryBatchLabel(baseLabel: string, locale?: AppLocale): string {
  return t(normalizeAppLocale(locale), "notify.run.retryBatchLabel", { label: baseLabel });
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
    return t(loc, "notify.run.durationHours", { hours, minutes, seconds });
  }
  return seconds > 0
    ? t(loc, "notify.run.durationMinutesSeconds", { minutes, seconds })
    : t(loc, "notify.run.durationMinutes", { minutes });
}

export interface NotificationTargetInfo {
  kind: TargetKind;
  id: string;
  name: string;
  transportAddr?: string;
}

function resolveTargetDisplayName(target: NotificationTargetInfo, locale: AppLocale): string {
  if (target.kind === "headless") {
    return t(locale, "notify.run.headlessName");
  }
  return target.name || target.id;
}

function formatTargetLine(target: NotificationTargetInfo, locale: AppLocale): string {
  const displayName = resolveTargetDisplayName(target, locale);
  if (target.kind === "headless") {
    return t(locale, "notify.run.targetHeadlessLine", { name: displayName });
  }
  const addrSuffix = target.transportAddr ? ` (${target.transportAddr})` : "";
  return t(locale, "notify.run.targetDeviceLine", { name: displayName, addrSuffix });
}

function formatAccountLine(
  account: Pick<RunAccountMeta, "envName" | "remark"> | undefined,
  locale: AppLocale,
): string | undefined {
  if (!account) return undefined;
  const label = account.remark ? `${account.remark} (${account.envName})` : account.envName;
  return t(locale, "notify.run.accountLine", { label });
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
    ? t(locale, "notify.run.connHintWithAddr", { addr: target.transportAddr })
    : t(locale, "notify.run.connHintNoAddr");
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
      ? t(loc, "notify.run.retryPart", {
          used: Math.max(0, input.attempts - 1),
          max: input.maxRetries,
        })
      : "";
  const progressPart =
    input.totalSteps > 1
      ? t(loc, "notify.run.queueStepProgress", {
          index: input.stepIndex,
          total: input.totalSteps,
          ok: input.completedCount,
          failed: input.failedCount,
        })
      : "";

  const lines: string[] = [
    formatTargetLine(target, loc),
    t(loc, "notify.run.queueTaskLine", { label: input.runLabel, progressPart }),
  ];
  const accountLine = formatAccountLine(input.account, loc);
  if (accountLine) lines.push(accountLine);
  lines.push(t(loc, "notify.run.durationLine", { duration, retryPart }));
  const outputBrief = formatOutputBrief(input.output);
  if (outputBrief) {
    lines.push(t(loc, "notify.run.outputLine", { output: outputBrief }));
  }
  lines.push(t(loc, "notify.run.errorLine", { error: truncateErrorText(input.errorText) }));
  const hint = formatConnectionHint(input.errorText, target, loc);
  if (hint) lines.push(hint);
  if (input.hasFailureSnapshot) {
    lines.push(t(loc, "notify.run.snapshotCaptured"));
  }
  lines.push(t(loc, "notify.run.runIdLine", { runId: input.runId }));

  return {
    title: t(loc, "notify.run.queueStepFailedTitle", {
      target: targetName,
      stepLabel: input.stepLabel,
    }),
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
    t(loc, "notify.run.queueFinishedProgress", {
      ok: input.completedCount,
      total: input.totalSteps,
      duration,
    }),
  ];
  const accountLine = formatAccountLine(input.account, loc);
  if (accountLine) lines.push(accountLine);
  const outputBrief = formatOutputBrief(input.output);
  if (outputBrief) {
    lines.push(t(loc, "notify.run.outputLine", { output: outputBrief }));
  } else if (input.reason && input.reason !== "Queue completed") {
    lines.push(t(loc, "notify.run.summaryLine", { summary: input.reason }));
  }
  lines.push(t(loc, "notify.run.runIdLine", { runId: input.runId }));

  return {
    title: t(loc, "notify.run.queueFinishedTitle", { target: targetName, label: input.runLabel }),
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
  const joiner = t(loc, "notify.run.listJoiner");
  const lines: string[] = [
    formatTargetLine(target, loc),
    t(loc, "notify.run.batchFailedSummary", {
      total: input.totalAccounts,
      ok: input.successCount,
      expired: input.expiredRemarks.length,
      blocked: input.blockedRemarks.length,
      failed: input.failedRemarks.length,
    }),
  ];
  if (input.expiredRemarks.length > 0) {
    lines.push(t(loc, "notify.run.batchExpiredLine", { names: input.expiredRemarks.join(joiner) }));
  }
  if (input.blockedRemarks.length > 0) {
    lines.push(t(loc, "notify.run.batchBlockedLine", { names: input.blockedRemarks.join(joiner) }));
  }
  if (input.failedRemarks.length > 0) {
    lines.push(t(loc, "notify.run.batchFailedLine", { names: input.failedRemarks.join(joiner) }));
  }
  lines.push(t(loc, "notify.run.batchIdLine", { batchId: input.batchId }));

  return {
    title: t(loc, "notify.run.batchFailedTitle", { target: targetName, label: input.label }),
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
    t(loc, "notify.run.batchFinishedSummary", { total: input.totalAccounts }),
    ...input.accountDetails,
    t(loc, "notify.run.batchIdLine", { batchId: input.batchId }),
  ];
  return {
    title: t(loc, "notify.run.batchFinishedTitle", { target: targetName, label: input.label }),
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
    t(loc, "notify.run.patrolStepLine", {
      label: input.runLabel,
      index: input.stepIndex,
      total: input.totalSteps,
    }),
    t(loc, "notify.run.durationLine", { duration, retryPart: "" }),
    t(loc, "notify.run.errorLine", { error: truncateErrorText(input.errorText) }),
  ];
  const hint = formatConnectionHint(input.errorText, target, loc);
  if (hint) lines.push(hint);
  if (input.hasFailureSnapshot) {
    lines.push(t(loc, "notify.run.snapshotCaptured"));
  }
  lines.push(t(loc, "notify.run.runIdLine", { runId: input.runId }));

  return {
    title: t(loc, "notify.run.patrolStepFailedTitle", {
      target: targetName,
      stepLabel: input.stepLabel,
    }),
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
    t(loc, "notify.run.patrolFinishedResult", {
      checked: input.checkedCount,
      claimed: input.claimedCount,
      duration,
    }),
  ];
  const outputBrief = formatOutputBrief(input.output);
  if (outputBrief) {
    lines.push(t(loc, "notify.run.outputLine", { output: outputBrief }));
  }
  lines.push(t(loc, "notify.run.runIdLine", { runId: input.runId }));

  return {
    title: t(loc, "notify.run.patrolFinishedTitle", { target: targetName, label: input.runLabel }),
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
    t(loc, "notify.run.scriptLine", { displayName: input.displayName }),
    t(loc, "notify.run.durationLine", { duration, retryPart: "" }),
  ];
  const outputBrief = formatOutputBrief(input.output);
  if (outputBrief) {
    lines.push(t(loc, "notify.run.outputLine", { output: outputBrief }));
  }
  lines.push(t(loc, "notify.run.errorLine", { error: truncateErrorText(input.errorText) }));
  const hint = formatConnectionHint(input.errorText, target, loc);
  if (hint) lines.push(hint);
  if (input.hasFailureSnapshot) {
    lines.push(t(loc, "notify.run.snapshotCaptured"));
  }
  lines.push(t(loc, "notify.run.runIdLine", { runId: input.runId }));

  return {
    title: t(loc, "notify.run.scriptFailedTitle", {
      target: targetName,
      displayName: input.displayName,
    }),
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
    t(loc, "notify.run.scriptFinishedLine", { displayName: input.displayName, duration }),
  ];
  const outputBrief = formatOutputBrief(input.output);
  const detail = [input.summaryText, outputBrief].filter(Boolean).join(" · ");
  if (detail) {
    lines.push(t(loc, "notify.run.resultLine", { result: detail }));
  }
  lines.push(t(loc, "notify.run.runIdLine", { runId: input.runId }));

  return {
    title: t(loc, "notify.run.scriptFinishedTitle", {
      target: targetName,
      displayName: input.displayName,
    }),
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
    title: t(loc, "notify.run.recoverySkippedTitle", { recoveryTarget: input.recoveryTarget }),
    body: t(loc, "notify.run.recoverySkippedBody", {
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
  const eventTitle = input.customTitle?.trim() || t(loc, "notify.run.interventionDefaultTitle");
  return {
    eventTitle,
    title: t(loc, "notify.run.interventionTitle", { target: input.deviceName, title: eventTitle }),
    body: t(loc, "notify.run.interventionBody", {
      message: input.message,
      deepLink: input.deepLink,
    }),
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
    title: t(loc, "notify.run.watchdogTitle", { target: input.deviceName }),
    body: t(loc, "notify.run.watchdogBody", {
      target: input.deviceName,
      elapsedSec: input.elapsedSec,
      abortedPart: input.aborted ? t(loc, "notify.run.watchdogAbortedPart") : "",
    }),
  };
}
