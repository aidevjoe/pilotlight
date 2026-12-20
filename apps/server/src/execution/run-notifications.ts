import {
  type AppLocale,
  type NotificationEvent,
  normalizeAppLocale,
  type TargetKind,
} from "@pilot/contracts";
import { createMessageCatalog } from "@pilot/core";

export { normalizeAppLocale };

const t = createMessageCatalog({
  "en-US": {
    "notify.run.patrolFallback": "Patrol",
    "notify.run.patrolTwoItems": "{first}, {second}",
    "notify.run.patrolManyItems": "{first} +{rest} more",
    "notify.run.headlessQueueLabel": "Headless queue ({count} item(s))",
    "notify.run.deviceQueueLabel": "Task queue ({count} item(s))",
    "notify.run.durationHours": "{hours}h {minutes}m {seconds}s",
    "notify.run.durationMinutesSeconds": "{minutes}m {seconds}s",
    "notify.run.durationMinutes": "{minutes}m",
    "notify.run.headlessName": "Headless Pool",
    "notify.run.connHintWithAddr":
      "Hint: Device connection error (current address {addr}); device may be powered off, offline, or wireless ADB port changed",
    "notify.run.connHintNoAddr":
      "Hint: Device connection error; check device power, network, or wireless ADB status",
    "notify.run.snapshotCaptured": "Failure snapshot: captured",
    "notify.run.durationLine": "Duration: {duration}{retryPart}",
    "notify.run.outputLine": "Output: {output}",
    "notify.run.resultLine": "Result: {result}",
    "notify.run.errorLine": "Error: {error}",
    "notify.run.retryPart": " · Retries: {used}/{max}",
    "notify.run.queueStepFailedTitle": "Run failed: {stepLabel}",
    "notify.run.queueStepProgress": " · Step {index}/{total} (ok {ok} / failed {failed})",
    "notify.run.queueTaskLine": "Task: {label}{progressPart}",
    "notify.run.queueFinishedTitle": "Run finished: {label}",
    "notify.run.queueFinishedProgress":
      "Progress: {ok}/{total} steps completed · Duration: {duration}",
    "notify.run.patrolStepFailedTitle": "Patrol failed: {stepLabel}",
    "notify.run.patrolStepLine": "Patrol: {label} · Item {index}/{total}",
    "notify.run.patrolFinishedTitle": "Patrol finished: {label}",
    "notify.run.patrolFinishedResult":
      "Stats: checked {checked}, claimed {claimed} · Duration: {duration}",
    "notify.run.scriptFailedTitle": "Script failed: {displayName}",
    "notify.run.scriptFinishedTitle": "Script finished: {displayName}",
    "notify.run.scriptFinishedLine": "Duration: {duration}",
    "notify.run.recoverySkippedTitle": "Recovery skipped: {recoveryTarget}",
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
    "notify.run.durationHours": "{hours}小时{minutes}分{seconds}秒",
    "notify.run.durationMinutesSeconds": "{minutes}分{seconds}秒",
    "notify.run.durationMinutes": "{minutes}分",
    "notify.run.headlessName": "无设备池",
    "notify.run.connHintWithAddr":
      "提示：设备连接异常（当前登记地址 {addr}），可能因设备关机、断网或无线调试端口变更导致",
    "notify.run.connHintNoAddr": "提示：设备连接异常，请检查设备电源、网络或无线调试连接状态",
    "notify.run.snapshotCaptured": "现场快照：已自动保存",
    "notify.run.durationLine": "耗时：{duration}{retryPart}",
    "notify.run.outputLine": "输出：{output}",
    "notify.run.resultLine": "结果：{result}",
    "notify.run.errorLine": "错误：{error}",
    "notify.run.retryPart": " · 重试：{used}/{max}",
    "notify.run.queueStepFailedTitle": "任务失败：{stepLabel}",
    "notify.run.queueStepProgress": " · 步骤 {index}/{total}（成功 {ok} / 失败 {failed}）",
    "notify.run.queueTaskLine": "任务：{label}{progressPart}",
    "notify.run.queueFinishedTitle": "任务完成：{label}",
    "notify.run.queueFinishedProgress": "进度：已完成 {ok}/{total} 步 · 耗时：{duration}",
    "notify.run.patrolStepFailedTitle": "巡检失败：{stepLabel}",
    "notify.run.patrolStepLine": "巡检：{label} · 项 {index}/{total}",
    "notify.run.patrolFinishedTitle": "巡检完成：{label}",
    "notify.run.patrolFinishedResult":
      "统计：检查 {checked} 项，触发 {claimed} 项 · 耗时：{duration}",
    "notify.run.scriptFailedTitle": "脚本失败：{displayName}",
    "notify.run.scriptFinishedTitle": "脚本完成：{displayName}",
    "notify.run.scriptFinishedLine": "耗时：{duration}",
    "notify.run.recoverySkippedTitle": "恢复脚本已跳过：{recoveryTarget}",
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

function formatTargetTitlePrefix(target: NotificationTargetInfo, locale: AppLocale): string {
  if (target.kind === "headless") {
    return "";
  }
  return `[${resolveTargetDisplayName(target, locale)}] `;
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
  ts?: number;
}): NotificationEvent {
  const loc = normalizeAppLocale(input.locale);
  const { target } = input;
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
    t(loc, "notify.run.errorLine", { error: truncateErrorText(input.errorText) }),
    t(loc, "notify.run.queueTaskLine", { label: input.runLabel, progressPart }),
    t(loc, "notify.run.durationLine", { duration, retryPart }),
  ];
  const outputBrief = formatOutputBrief(input.output);
  if (outputBrief) {
    lines.push(t(loc, "notify.run.outputLine", { output: outputBrief }));
  }
  const hint = formatConnectionHint(input.errorText, target, loc);
  if (hint) lines.push(hint);
  if (input.hasFailureSnapshot) {
    lines.push(t(loc, "notify.run.snapshotCaptured"));
  }

  return {
    title: `${formatTargetTitlePrefix(target, loc)}${t(loc, "notify.run.queueStepFailedTitle", {
      stepLabel: input.stepLabel,
    })}`,
    body: lines.join("\n"),
    severity: "error",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `run.failed:${input.activityId}:${target.id}`,
    metadata: {
      eventType: "run.failed",
      error: truncateErrorText(input.errorText),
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
        duration,
        scriptId: input.scriptId,
        ...(input.entryId ? { entryId: input.entryId } : {}),
      },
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
  summaryText?: string;
  reason?: string;
  scriptId?: string;
  entryId?: string;
  output?: Record<string, unknown>;
  ts?: number;
}): NotificationEvent {
  const loc = normalizeAppLocale(input.locale);
  const { target } = input;
  const duration = formatNotificationDuration(input.durationMs, loc);
  const lines: string[] = [];
  const summary = input.summaryText?.trim();
  if (summary) {
    lines.push(t(loc, "notify.run.resultLine", { result: summary }));
  } else {
    const outputBrief = formatOutputBrief(input.output);
    if (outputBrief) {
      lines.push(t(loc, "notify.run.outputLine", { output: outputBrief }));
    } else if (input.reason && input.reason !== "Queue completed") {
      lines.push(t(loc, "notify.run.resultLine", { result: input.reason }));
    }
  }
  lines.push(
    t(loc, "notify.run.queueFinishedProgress", {
      ok: input.completedCount,
      total: input.totalSteps,
      duration,
    }),
  );

  return {
    title: `${formatTargetTitlePrefix(target, loc)}${t(loc, "notify.run.queueFinishedTitle", { label: input.runLabel })}`,
    body: lines.join("\n"),
    severity: "info",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `run.finished:${input.runId}`,
    metadata: {
      eventType: "run.finished",
      target: buildTargetMetadata(target, loc),
      ...(summary ? { summary } : {}),
      ...(input.scriptId ? { scriptId: input.scriptId } : {}),
      ...(input.entryId ? { entryId: input.entryId } : {}),
      ...(input.output ? { output: input.output } : {}),
      run: {
        id: input.runId,
        label: input.runLabel,
        status: "success",
        durationMs: input.durationMs,
        duration,
        ...(summary ? { summary } : {}),
        ...(input.scriptId ? { scriptId: input.scriptId } : {}),
        ...(input.entryId ? { entryId: input.entryId } : {}),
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
  const duration = formatNotificationDuration(input.durationMs, loc);
  const lines: string[] = [
    t(loc, "notify.run.errorLine", { error: truncateErrorText(input.errorText) }),
    t(loc, "notify.run.patrolStepLine", {
      label: input.runLabel,
      index: input.stepIndex,
      total: input.totalSteps,
    }),
    t(loc, "notify.run.durationLine", { duration, retryPart: "" }),
  ];
  const hint = formatConnectionHint(input.errorText, target, loc);
  if (hint) lines.push(hint);
  if (input.hasFailureSnapshot) {
    lines.push(t(loc, "notify.run.snapshotCaptured"));
  }

  return {
    title: `${formatTargetTitlePrefix(target, loc)}${t(loc, "notify.run.patrolStepFailedTitle", {
      stepLabel: input.stepLabel,
    })}`,
    body: lines.join("\n"),
    severity: "error",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `run.failed:${input.activityId}:${target.id}`,
    metadata: {
      eventType: "run.failed",
      error: truncateErrorText(input.errorText),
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
        duration,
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
  summaryText?: string;
  scriptId?: string;
  entryId?: string;
  output?: Record<string, unknown>;
  ts?: number;
}): NotificationEvent {
  const loc = normalizeAppLocale(input.locale);
  const { target } = input;
  const duration = formatNotificationDuration(input.durationMs, loc);
  const lines: string[] = [];
  const summary = input.summaryText?.trim();
  if (summary) {
    lines.push(t(loc, "notify.run.resultLine", { result: summary }));
  } else {
    const outputBrief = formatOutputBrief(input.output);
    if (outputBrief) {
      lines.push(t(loc, "notify.run.outputLine", { output: outputBrief }));
    }
  }
  lines.push(
    t(loc, "notify.run.patrolFinishedResult", {
      checked: input.checkedCount,
      claimed: input.claimedCount,
      duration,
    }),
  );

  return {
    title: `${formatTargetTitlePrefix(target, loc)}${t(loc, "notify.run.patrolFinishedTitle", { label: input.runLabel })}`,
    body: lines.join("\n"),
    severity: "info",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `run.finished:${input.runId}`,
    metadata: {
      eventType: "run.finished",
      target: buildTargetMetadata(target, loc),
      ...(summary ? { summary } : {}),
      ...(input.scriptId ? { scriptId: input.scriptId } : {}),
      ...(input.entryId ? { entryId: input.entryId } : {}),
      ...(input.output ? { output: input.output } : {}),
      run: {
        id: input.runId,
        label: input.runLabel,
        status: "success",
        durationMs: input.durationMs,
        duration,
        ...(summary ? { summary } : {}),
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
  const duration = formatNotificationDuration(input.durationMs, loc);
  const lines: string[] = [
    t(loc, "notify.run.errorLine", { error: truncateErrorText(input.errorText) }),
    t(loc, "notify.run.durationLine", { duration, retryPart: "" }),
  ];
  const outputBrief = formatOutputBrief(input.output);
  if (outputBrief) {
    lines.push(t(loc, "notify.run.outputLine", { output: outputBrief }));
  }
  const hint = formatConnectionHint(input.errorText, target, loc);
  if (hint) lines.push(hint);
  if (input.hasFailureSnapshot) {
    lines.push(t(loc, "notify.run.snapshotCaptured"));
  }

  return {
    title: `${formatTargetTitlePrefix(target, loc)}${t(loc, "notify.run.scriptFailedTitle", {
      displayName: input.displayName,
    })}`,
    body: lines.join("\n"),
    severity: "error",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `run.failed:${input.activityId}:${target.id}`,
    metadata: {
      eventType: "run.failed",
      error: truncateErrorText(input.errorText),
      target: buildTargetMetadata(target, loc),
      scriptId: input.scriptId,
      entryId: input.entryId,
      ...(input.output ? { output: input.output } : {}),
      run: {
        id: input.runId,
        label: input.runLabel,
        status: "failed",
        durationMs: input.durationMs,
        duration,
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
  const duration = formatNotificationDuration(input.durationMs, loc);
  const lines: string[] = [];
  const summary = input.summaryText?.trim();
  if (summary) {
    lines.push(t(loc, "notify.run.resultLine", { result: summary }));
  } else {
    const outputBrief = formatOutputBrief(input.output);
    if (outputBrief) {
      lines.push(t(loc, "notify.run.outputLine", { output: outputBrief }));
    }
  }
  lines.push(t(loc, "notify.run.scriptFinishedLine", { duration }));

  return {
    title: `${formatTargetTitlePrefix(target, loc)}${t(loc, "notify.run.scriptFinishedTitle", {
      displayName: input.displayName,
    })}`,
    body: lines.join("\n"),
    severity: "info",
    targetKind: target.kind,
    targetId: target.id,
    runId: input.runId,
    dedupKey: `run.finished:${input.runId}`,
    metadata: {
      eventType: "run.finished",
      target: buildTargetMetadata(target, loc),
      ...(summary ? { summary } : {}),
      scriptId: input.scriptId,
      entryId: input.entryId,
      ...(input.output ? { output: input.output } : {}),
      run: {
        id: input.runId,
        label: input.runLabel,
        status: "success",
        durationMs: input.durationMs,
        duration,
        ...(summary ? { summary } : {}),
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

export interface RunNotificationOutcomeLog {
  level: "info" | "warn";
  message: string;
  meta: Record<string, unknown>;
}

/**
 * Formats a concise lifecycle/warn trace log summarizing where a script run's
 * notifications went (or would go in dry-run), flagging double-alerts
 * (`script.notify` + `run.failed`) and silent `blocked` outcomes.
 */
export function formatRunNotificationOutcomeLog(input: {
  dryRun: boolean;
  status: "success" | "failed" | "stopped";
  scriptNotifyCount: number;
  hasSummary: boolean;
  hasOutput: boolean;
  scriptStatus?: string;
  hasRecovery?: boolean;
}): RunNotificationOutcomeLog {
  const { dryRun, status, scriptNotifyCount, hasSummary, hasOutput, scriptStatus, hasRecovery } =
    input;
  const meta: Record<string, unknown> = {
    dryRun,
    status,
    scriptNotifyCount,
    hasSummary,
    hasOutput,
    ...(scriptStatus ? { scriptStatus } : {}),
  };

  if (dryRun) {
    const wouldEmit = status === "failed" ? "run.failed" : "run.finished";
    return {
      level: status === "failed" && scriptNotifyCount > 0 ? "warn" : "info",
      message:
        status === "failed" && scriptNotifyCount > 0
          ? `[dry-run] Notifications suppressed: would emit both script.notify (${scriptNotifyCount}) and run.failed — pick one to avoid double alerts`
          : `[dry-run] Notifications suppressed: would emit ${wouldEmit}${scriptNotifyCount > 0 ? ` (script.notify: ${scriptNotifyCount})` : ""}`,
      meta: { ...meta, wouldEmit },
    };
  }

  if (status === "failed") {
    if (scriptNotifyCount > 0) {
      return {
        level: "warn",
        message: `Double-alert detected: run emitted script.notify (${scriptNotifyCount}) and also failed (run.failed). Call ctx.notify.send() and return { summary }, or throw without calling send().`,
        meta: { ...meta, emittedEvent: "run.failed", doubleAlert: true },
      };
    }
    return {
      level: "info",
      message:
        "Notification dispatched: run.failed (severity: error, no auto-retry, 10m dedup window)",
      meta: { ...meta, emittedEvent: "run.failed" },
    };
  }

  if (
    status === "success" &&
    scriptStatus === "blocked" &&
    scriptNotifyCount === 0 &&
    !hasRecovery
  ) {
    return {
      level: "warn",
      message:
        'Script returned status "blocked" without recovery hint or ctx.notify.send(); notify rules only push run.finished if explicitly subscribed.',
      meta: { ...meta, emittedEvent: "run.finished" },
    };
  }

  const summaryNote = hasSummary
    ? "summary provided"
    : hasOutput
      ? "no summary (fallback to output)"
      : "no summary";
  const notifyPart = scriptNotifyCount > 0 ? `; script.notify emitted: ${scriptNotifyCount}` : "";
  return {
    level: "info",
    message: `Notification emitted: run.finished (info, ${summaryNote}${notifyPart}; delivered only if a notification rule subscribes to run.finished)`,
    meta: { ...meta, emittedEvent: "run.finished" },
  };
}
