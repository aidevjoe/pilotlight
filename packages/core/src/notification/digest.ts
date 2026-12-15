import type {
  DailyDigestReport,
  DailyDigestScriptSummary,
  NotificationEvent,
  NotificationSeverity,
  QuietDigestBufferEntry,
} from "@pilot/contracts";
import type { RunRecord } from "@pilot/storage";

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
  const parts: string[] = [];
  for (const [k, v] of Object.entries(run.output)) {
    const text = formatScalarPreview(v);
    if (text !== undefined) {
      parts.push(`${k}=${text}`);
      if (parts.length >= maxPairs) break;
    }
  }
  if (parts.length === 0) return undefined;
  const accountTag = run.account?.remark?.trim() || run.account?.envId?.slice(0, 8);
  return accountTag ? `[${accountTag}] ${parts.join(", ")}` : parts.join(", ");
}

function extractFailureReason(run: RunRecord): string {
  const summary = run.summary ?? {};
  if (typeof summary.reason === "string" && summary.reason.trim()) {
    return summary.reason.trim().slice(0, 140);
  }
  if (typeof summary.error === "string" && summary.error.trim()) {
    return summary.error.trim().slice(0, 140);
  }
  if (Array.isArray(summary.errors) && summary.errors.length > 0) {
    const first = summary.errors[0];
    if (typeof first === "string" && first.trim()) {
      return first.trim().slice(0, 140);
    }
  }
  return "Execution failed";
}

export interface BuildDailyDigestOptions {
  nowMs?: number;
  windowStartMs?: number;
  windowEndMs?: number;
  includeRunOutputs?: boolean;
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

    // 去掉多账号扇出附加的 " · 账号备注" 后缀以便同脚本归组
    const rawLabel = run.label || run.scriptId || run.runId;
    const cleanLabel = rawLabel.replace(/\s*·\s*[^·]+$/, "").trim() || rawLabel;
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
      failedHighlights.push({
        runId: run.runId,
        label: run.label,
        reason: extractFailureReason(run),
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
    `共执行 ${totalRuns} 次：成功 ${successCount} · 失败 ${failedCount}${stoppedCount > 0 ? ` · 停止 ${stoppedCount}` : ""}${runningCount > 0 ? ` · 进行中 ${runningCount}` : ""}`,
  );

  if (scripts.length > 0) {
    lines.push("");
    lines.push("任务明细：");
    for (const s of scripts.slice(0, 15)) {
      const statusText =
        s.failed > 0
          ? `成功 ${s.success}/${s.total}，失败 ${s.failed}`
          : `成功 ${s.success}/${s.total}`;
      const totalPairs = Object.entries(s.numericTotals)
        .slice(0, 4)
        .map(([k, v]) => `${k}=${v}`);
      const outputSuffix =
        includeRunOutputs && totalPairs.length > 0
          ? ` | 汇总: ${totalPairs.join(", ")}`
          : includeRunOutputs && s.sampleOutputs.length > 0
            ? ` | ${s.sampleOutputs[0]}`
            : "";
      lines.push(`- ${s.label}（${statusText}）${outputSuffix}`);
    }
    if (scripts.length > 15) {
      lines.push(`- …其余 ${scripts.length - 15} 项任务已省略`);
    }
  }

  if (failedHighlights.length > 0) {
    lines.push("");
    lines.push("失败摘要：");
    for (const item of failedHighlights.slice(0, 5)) {
      lines.push(`- [${formatLocalHm(item.finishedAt)}] ${item.label}: ${item.reason}`);
    }
  }

  const title = `Pilotlight 每日汇总 (${date})`;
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
): NotificationEvent {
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
    `免打扰期间共缓存 ${entries.length} 条通知（合并为 ${items.length} 项）：`,
  ];
  for (const item of items.slice(0, 15)) {
    const countSuffix = item.count > 1 ? ` (×${item.count})` : "";
    const briefBody = item.body.replace(/\s+/g, " ").trim().slice(0, 120);
    lines.push(
      `- [${formatLocalHm(item.firstTs)}][${item.severity.toUpperCase()}] ${item.title}${countSuffix}${briefBody ? ` — ${briefBody}` : ""}`,
    );
  }
  if (items.length > 15) {
    lines.push(`- …其余 ${items.length - 15} 项已省略`);
  }

  return {
    title: `免打扰汇总：共 ${entries.length} 条未读通知`,
    body: lines.join("\n"),
    severity: maxSeverity === "critical" ? "error" : maxSeverity,
    metadata: {
      eventType: "digest.quiet",
      bufferedCount: entries.length,
      groupedCount: items.length,
    },
    ts: nowMs,
  };
}
