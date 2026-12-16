import {
  type AppLocale,
  type DailyDigestReport,
  type DailyDigestScriptSummary,
  type NotificationEvent,
  type NotificationSeverity,
  normalizeAppLocale,
  type QuietDigestBufferEntry,
  type TargetKind,
} from "@pilot/contracts";
import type { RunRecord } from "@pilot/storage";
import { createMessageCatalog } from "../i18n.js";

const t = createMessageCatalog({
  "zh-CN": {
    defaultError: "执行失败",
    headlessTarget: "无设备池",
    statusStoppedOnly: "已停止 {count}/{total}",
    statusRunningOnly: "进行中 {count}/{total}",
    statusOk: "成功 {ok}/{total}",
    statusFailedPart: "失败 {count}",
    statusStoppedPart: "停止 {count}",
    statusRunningPart: "进行中 {count}",
    statusJoiner: "，",
    overviewLine: "共执行 {total} 次：✅ 成功 {ok} · ❌ 失败 {failed}{stoppedPart}{runningPart}",
    overviewStoppedPart: " · ⏹️ 停止 {count}",
    overviewRunningPart: " · ⏳ 进行中 {count}",
    tasksHeading: "任务明细：",
    taskLine: "{icon} {label}（{status}）",
    taskSummaryLine: "   汇总：{pairs}",
    tasksOmitted: "…其余 {count} 项任务已省略",
    failuresHeading: "失败摘要：",
    dailyTitle: "Pilotlight 每日汇总 ({date})",
    quietHeader: "免打扰期间共缓存 {total} 条通知（合并为 {unique} 项）：",
    quietOmitted: "- …其余 {count} 项已省略",
    quietTitle: "免打扰汇总：共 {total} 条未读通知",
  },
  "en-US": {
    defaultError: "Execution failed",
    headlessTarget: "Headless",
    statusStoppedOnly: "stopped {count}/{total}",
    statusRunningOnly: "running {count}/{total}",
    statusOk: "ok {ok}/{total}",
    statusFailedPart: "failed {count}",
    statusStoppedPart: "stopped {count}",
    statusRunningPart: "running {count}",
    statusJoiner: ", ",
    overviewLine: "Total {total} run(s): ✅ {ok} ok · ❌ {failed} failed{stoppedPart}{runningPart}",
    overviewStoppedPart: " · ⏹️ {count} stopped",
    overviewRunningPart: " · ⏳ {count} running",
    tasksHeading: "Tasks:",
    taskLine: "{icon} {label} ({status})",
    taskSummaryLine: "   Summary: {pairs}",
    tasksOmitted: "…and {count} more task(s)",
    failuresHeading: "Failures:",
    dailyTitle: "Pilotlight Daily Digest ({date})",
    quietHeader: "Buffered {total} notification(s) during quiet hours ({unique} unique):",
    quietOmitted: "- …and {count} more item(s)",
    quietTitle: "Quiet-hours digest: {total} notification(s)",
  },
});

const SEVERITY_ORDER: Readonly<Record<NotificationSeverity, number>> = {
  info: 0,
  warn: 1,
  error: 2,
  critical: 3,
};

/** 格式化本地日期 YYYY-MM-DD */
export function formatLocalDateKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** 获取指定时间戳所在本地自然日的起止毫秒区间 [00:00:00.000, nowMs] */
export function resolveLocalDayWindow(nowMs: number): {
  date: string;
  windowStartMs: number;
  windowEndMs: number;
} {
  const d = new Date(nowMs);
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
  return {
    date: formatLocalDateKey(nowMs),
    windowStartMs: start,
    windowEndMs: nowMs,
  };
}

function formatLocalHm(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function formatScalarPreview(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    return trimmed.length > 40 ? `${trimmed.slice(0, 40)}…` : trimmed;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, "");
  }
  if (typeof value === "boolean") {
    return String(value);
  }
  return undefined;
}

function formatRunOutputSnippet(run: RunRecord, maxPairs = 4): string | undefined {
  if (!run.output) return undefined;
  const entries = Object.entries(run.output);
  if (entries.length === 0) return undefined;

  // 优先展示 summary / message 等人类可读结论，其余脚本返回字段保持原始 key=value
  const priorityKeys = new Set(["summary", "message"]);
  const ordered = [
    ...entries.filter(([k]) => priorityKeys.has(k)),
    ...entries.filter(([k]) => !priorityKeys.has(k)),
  ];

  const parts: string[] = [];
  for (const [k, v] of ordered) {
    const text = formatScalarPreview(v);
    if (text !== undefined) {
      parts.push(priorityKeys.has(k) ? text : `${k}=${text}`);
      if (parts.length >= maxPairs) break;
    }
  }
  if (parts.length === 0) return undefined;
  const accountTag = run.account?.remark?.trim() || run.account?.envId?.slice(0, 8);
  return accountTag ? `[${accountTag}] ${parts.join(", ")}` : parts.join(", ");
}

function cleanFailureReason(run: RunRecord, rawReason: string): string {
  const trimmed = rawReason.trim();
  const prefixMatch = /^(script:[^:\s]+(?::[^:\s]+)?):\s*(.+)$/.exec(trimmed);
  if (!prefixMatch) {
    return trimmed.slice(0, 160);
  }
  const activityId = prefixMatch[1];
  const rest = prefixMatch[2] ?? "";
  const steps = Array.isArray(run.summary?.steps)
    ? (run.summary.steps as Array<{ activityId?: unknown; label?: unknown }>)
    : [];
  const matchedStep = steps.find(
    (s) => s && s.activityId === activityId && typeof s.label === "string" && s.label.trim(),
  );
  if (matchedStep && typeof matchedStep.label === "string") {
    return `${matchedStep.label.trim()} — ${rest}`.slice(0, 160);
  }
  return rest.slice(0, 160);
}

function extractFailureReason(run: RunRecord, locale: AppLocale): string {
  const summary = run.summary ?? {};
  if (typeof summary.reason === "string" && summary.reason.trim()) {
    return cleanFailureReason(run, summary.reason);
  }
  if (typeof summary.error === "string" && summary.error.trim()) {
    return cleanFailureReason(run, summary.error);
  }
  if (Array.isArray(summary.errors) && summary.errors.length > 0) {
    const first = summary.errors[0];
    if (typeof first === "string" && first.trim()) {
      return cleanFailureReason(run, first);
    }
  }
  return t(locale, "defaultError");
}

function stripFanoutAccountSuffix(rawLabel: string, run: RunRecord): string {
  const remark = run.account?.remark?.trim();
  if (!remark) {
    return rawLabel;
  }
  const escaped = remark.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stripped = rawLabel.replace(new RegExp(`\\s*·\\s*${escaped}$`), "").trim();
  return stripped || rawLabel;
}

function formatScriptStatusText(s: DailyDigestScriptSummary, locale: AppLocale): string {
  const running = Math.max(0, s.total - s.success - s.failed - s.stopped);
  if (s.success === 0 && s.failed === 0 && s.stopped === s.total) {
    return t(locale, "statusStoppedOnly", { count: s.stopped, total: s.total });
  }
  if (s.success === 0 && s.failed === 0 && running === s.total) {
    return t(locale, "statusRunningOnly", { count: running, total: s.total });
  }
  const parts = [t(locale, "statusOk", { ok: s.success, total: s.total })];
  if (s.failed > 0) parts.push(t(locale, "statusFailedPart", { count: s.failed }));
  if (s.stopped > 0) parts.push(t(locale, "statusStoppedPart", { count: s.stopped }));
  if (running > 0) parts.push(t(locale, "statusRunningPart", { count: running }));
  return parts.join(t(locale, "statusJoiner"));
}

function resolveScriptStatusIcon(s: DailyDigestScriptSummary): string {
  const running = Math.max(0, s.total - s.success - s.failed - s.stopped);
  if (s.failed > 0) return "❌";
  if (running > 0) return "⏳";
  if (s.stopped > 0 && s.success === 0) return "⏹️";
  return "✅";
}

export interface BuildDailyDigestOptions {
  nowMs?: number;
  windowStartMs?: number;
  windowEndMs?: number;
  includeRunOutputs?: boolean;
  locale?: AppLocale;
  resolveTargetName?: (targetKind: TargetKind, targetId: string) => string | undefined;
}

/**
 * 将当天（或指定时间窗口内）的运行记录与结构化 output 聚合为一条可读的日报。
 */
export function buildDailyDigestReport(
  runs: readonly RunRecord[],
  options: BuildDailyDigestOptions = {},
): DailyDigestReport {
  const nowMs = options.nowMs ?? Date.now();
  const defaultWindow = resolveLocalDayWindow(nowMs);
  const windowStartMs = options.windowStartMs ?? defaultWindow.windowStartMs;
  const windowEndMs = options.windowEndMs ?? defaultWindow.windowEndMs;
  const date = formatLocalDateKey(windowEndMs);
  const includeRunOutputs = options.includeRunOutputs !== false;
  const locale = normalizeAppLocale(options.locale);

  let successCount = 0;
  let failedCount = 0;
  let stoppedCount = 0;
  let runningCount = 0;

  const byScript = new Map<string, DailyDigestScriptSummary>();
  const failedHighlights: DailyDigestReport["failedHighlights"] = [];

  for (const run of runs) {
    if (run.status === "success") successCount += 1;
    else if (run.status === "failed") failedCount += 1;
    else if (run.status === "stopped") stoppedCount += 1;
    else runningCount += 1;

    // 仅在多账号扇出记录上剥离对应的 " · 账号备注" 后缀，避免误删多入口脚本的 " · 入口名"
    const rawLabel = run.label || run.scriptId || run.runId;
    const cleanLabel = stripFanoutAccountSuffix(rawLabel, run);
    const key = run.scriptId
      ? run.entryId
        ? `${run.scriptId}:${run.entryId}`
        : run.scriptId
      : cleanLabel;
    let group = byScript.get(key);
    if (!group) {
      group = {
        key,
        label: cleanLabel,
        total: 0,
        success: 0,
        failed: 0,
        stopped: 0,
        numericTotals: {},
        sampleOutputs: [],
      };
      byScript.set(key, group);
    }
    group.total += 1;
    if (run.status === "success") group.success += 1;
    else if (run.status === "failed") group.failed += 1;
    else if (run.status === "stopped") group.stopped += 1;

    if (includeRunOutputs && run.output) {
      for (const [k, v] of Object.entries(run.output)) {
        if (typeof v === "number" && Number.isFinite(v)) {
          group.numericTotals[k] = Number(((group.numericTotals[k] ?? 0) + v).toFixed(4));
        }
      }
      if (group.sampleOutputs.length < 3) {
        const snippet = formatRunOutputSnippet(run);
        if (snippet) {
          group.sampleOutputs.push(snippet);
        }
      }
    }

    if (run.status === "failed" && failedHighlights.length < 10) {
      const targetName =
        run.targetKind === "headless"
          ? t(locale, "headlessTarget")
          : options.resolveTargetName?.(run.targetKind, run.targetId) || run.targetId;
      const highlightLabel = targetName ? `[${targetName}] ${run.label}` : run.label;
      failedHighlights.push({
        runId: run.runId,
        label: highlightLabel,
        reason: extractFailureReason(run, locale),
        finishedAt: run.finishedAt ?? run.startedAt,
      });
    }
  }

  const scripts = Array.from(byScript.values()).sort(
    (a, b) => b.failed - a.failed || b.total - a.total || a.label.localeCompare(b.label),
  );

  const lines: string[] = [];
  const totalRuns = runs.length;
  lines.push(
    t(locale, "overviewLine", {
      total: totalRuns,
      ok: successCount,
      failed: failedCount,
      stoppedPart:
        stoppedCount > 0 ? t(locale, "overviewStoppedPart", { count: stoppedCount }) : "",
      runningPart:
        runningCount > 0 ? t(locale, "overviewRunningPart", { count: runningCount }) : "",
    }),
  );

  if (scripts.length > 0) {
    lines.push("");
    lines.push(t(locale, "tasksHeading"));
    for (const s of scripts.slice(0, 15)) {
      lines.push(
        t(locale, "taskLine", {
          icon: resolveScriptStatusIcon(s),
          label: s.label,
          status: formatScriptStatusText(s, locale),
        }),
      );
      const totalPairs = Object.entries(s.numericTotals)
        .slice(0, 4)
        .map(([k, v]) => `${k}=${v}`);
      if (includeRunOutputs && totalPairs.length > 0) {
        lines.push(t(locale, "taskSummaryLine", { pairs: totalPairs.join(", ") }));
      } else if (includeRunOutputs && s.sampleOutputs.length > 0) {
        lines.push(`   ${s.sampleOutputs[0]}`);
      }
    }
    if (scripts.length > 15) {
      lines.push(t(locale, "tasksOmitted", { count: scripts.length - 15 }));
    }
  }

  if (failedHighlights.length > 0) {
    lines.push("");
    lines.push(t(locale, "failuresHeading"));
    for (const item of failedHighlights.slice(0, 5)) {
      lines.push(`- [${formatLocalHm(item.finishedAt)}] ${item.label}: ${item.reason}`);
    }
  }

  const title = t(locale, "dailyTitle", { date });
  const body = lines.join("\n");

  return {
    date,
    windowStartMs,
    windowEndMs,
    totalRuns,
    successCount,
    failedCount,
    stoppedCount,
    runningCount,
    scripts,
    failedHighlights,
    title,
    body,
  };
}

/**
 * 将免打扰时段内缓存的多条告警折叠为一条汇总通知事件。
 */
export function buildQuietDigestEvent(
  entries: readonly QuietDigestBufferEntry[],
  nowMs = Date.now(),
  locale?: AppLocale,
): NotificationEvent {
  const resolvedLocale = normalizeAppLocale(locale);
  let maxSeverity: NotificationSeverity = "info";
  const grouped = new Map<
    string,
    {
      title: string;
      body: string;
      severity: NotificationSeverity;
      count: number;
      firstTs: number;
      lastTs: number;
    }
  >();

  for (const entry of entries) {
    if (SEVERITY_ORDER[entry.severity] > SEVERITY_ORDER[maxSeverity]) {
      maxSeverity = entry.severity;
    }
    const key = `${entry.severity}\0${entry.title}\0${entry.body}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.count += 1;
      existing.firstTs = Math.min(existing.firstTs, entry.createdAt);
      existing.lastTs = Math.max(existing.lastTs, entry.createdAt);
    } else {
      grouped.set(key, {
        title: entry.title,
        body: entry.body,
        severity: entry.severity,
        count: 1,
        firstTs: entry.createdAt,
        lastTs: entry.createdAt,
      });
    }
  }

  const items = Array.from(grouped.values()).sort((a, b) => a.firstTs - b.firstTs);
  const lines: string[] = [
    t(resolvedLocale, "quietHeader", { total: entries.length, unique: items.length }),
  ];
  for (const item of items.slice(0, 15)) {
    const countSuffix = item.count > 1 ? ` (×${item.count})` : "";
    const briefBody = item.body.replace(/\s+/g, " ").trim().slice(0, 120);
    lines.push(
      `- [${formatLocalHm(item.firstTs)}][${item.severity.toUpperCase()}] ${item.title}${countSuffix}${briefBody ? ` — ${briefBody}` : ""}`,
    );
  }
  if (items.length > 15) {
    lines.push(t(resolvedLocale, "quietOmitted", { count: items.length - 15 }));
  }

  const runIds = entries.map((e) => e.runId?.trim() || "");
  const firstRunId = runIds[0];
  const singleRunId =
    firstRunId && runIds.every((id) => id === firstRunId) ? firstRunId : undefined;
  const actionUrl = singleRunId
    ? `/#/history/${encodeURIComponent(singleRunId)}`
    : "/#/settings/notifications";

  return {
    title: t(resolvedLocale, "quietTitle", { total: entries.length }),
    body: lines.join("\n"),
    severity: maxSeverity === "critical" ? "error" : maxSeverity,
    dedupKey: `digest.quiet:${Math.floor(nowMs / 60_000)}`,
    actionUrl,
    metadata: {
      eventType: "digest.quiet",
      totalEntries: entries.length,
      groupedItems: items.length,
    },
    ts: nowMs,
  };
}
