import type { ControlPlaneContext } from "../context.js";

export interface RunHealthDailyPoint {
  date: string;
  total: number;
  success: number;
  failed: number;
  stopped: number;
  successRate: number | null;
}

export interface RunHealthFailingScript {
  key: string;
  label: string;
  scriptId?: string;
  totalRuns: number;
  failedRuns: number;
  successRate: number;
  lastFailedAt: number;
  lastError?: string;
  lastRunId: string;
}

export interface RunHealthFailedBatch {
  batchId: string;
  label: string;
  startedAt: number;
  totalAccounts: number;
  successCount: number;
  expiredCount: number;
  blockedCount: number;
  failedCount: number;
  retryableCount: number;
}

export interface RunHealthAbnormalEnv {
  id: string;
  name: string;
  remark?: string;
  status: "expired" | "invalid";
  statusMessage?: string;
  statusUpdatedAt?: number;
}

export interface RunHealthReport {
  days: 7 | 14 | 30;
  truncated: boolean;
  totals: {
    totalRuns: number;
    successRuns: number;
    failedRuns: number;
    stoppedRuns: number;
    runningRuns: number;
    successRate: number;
    avgDurationMs: number;
    p95DurationMs: number;
    abnormalEnvCount: number;
    failedBatchCount: number;
  };
  dailyTrend: RunHealthDailyPoint[];
  failingScripts: RunHealthFailingScript[];
  failedBatches: RunHealthFailedBatch[];
  abnormalEnvs: RunHealthAbnormalEnv[];
}

const RUN_HEALTH_QUERY_LIMIT = 5000;

/**
 * 计算近 7 / 14 / 30 天任务健康度趋势与异常汇总报告（供 REST `GET /api/runs/health` 与 MCP `pilot_get_run_health` 共用）。
 */
export function computeRunHealthReport(ctx: ControlPlaneContext, rawDays = 7): RunHealthReport {
  const days: 7 | 14 | 30 = rawDays >= 30 ? 30 : rawDays >= 14 ? 14 : 7;
  const now = new Date();
  const todayY = now.getFullYear();
  const todayM = now.getMonth();
  const todayD = now.getDate();
  const sinceMs = new Date(todayY, todayM, todayD - (days - 1)).getTime();
  const toLocalDateKey = (ts: number) => {
    const d = new Date(ts);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  };

  const dailyMap = new Map<
    string,
    { date: string; total: number; success: number; failed: number; stopped: number }
  >();
  for (let i = days - 1; i >= 0; i--) {
    const key = toLocalDateKey(new Date(todayY, todayM, todayD - i).getTime());
    dailyMap.set(key, { date: key, total: 0, success: 0, failed: 0, stopped: 0 });
  }

  const runs = ctx.runRepo.listRuns({ sinceMs, limit: RUN_HEALTH_QUERY_LIMIT });
  const truncated = runs.length >= RUN_HEALTH_QUERY_LIMIT;
  let successRuns = 0;
  let failedRuns = 0;
  let stoppedRuns = 0;
  let runningRuns = 0;
  const durations: number[] = [];

  const scriptStats = new Map<
    string,
    {
      key: string;
      label: string;
      scriptId?: string;
      totalRuns: number;
      successRuns: number;
      failedRuns: number;
      lastFailedAt: number;
      lastError?: string;
      lastRunId: string;
    }
  >();
  const batchMap = new Map<string, RunHealthFailedBatch>();

  for (const run of runs) {
    const bucket = dailyMap.get(toLocalDateKey(run.startedAt));
    if (bucket) {
      bucket.total += 1;
      if (run.status === "success") bucket.success += 1;
      else if (run.status === "failed") bucket.failed += 1;
      else if (run.status === "stopped") bucket.stopped += 1;
    }
    if (run.status === "success") successRuns += 1;
    else if (run.status === "failed") failedRuns += 1;
    else if (run.status === "stopped") stoppedRuns += 1;
    else runningRuns += 1;

    if (typeof run.finishedAt === "number" && run.finishedAt >= run.startedAt) {
      durations.push(run.finishedAt - run.startedAt);
    }

    const statKey = run.scriptId ? `script:${run.scriptId}` : `label:${run.label}`;
    const existing = scriptStats.get(statKey) ?? {
      key: statKey,
      label: run.label,
      ...(run.scriptId ? { scriptId: run.scriptId } : {}),
      totalRuns: 0,
      successRuns: 0,
      failedRuns: 0,
      lastFailedAt: 0,
      lastRunId: run.runId,
    };
    existing.totalRuns += 1;
    if (run.status === "success") {
      existing.successRuns += 1;
    } else if (run.status === "failed") {
      existing.failedRuns += 1;
      if (run.startedAt >= existing.lastFailedAt) {
        existing.lastFailedAt = run.startedAt;
        existing.lastRunId = run.runId;
        const summary = run.summary as { errors?: string[]; reason?: string } | undefined;
        existing.lastError = summary?.errors?.[0] ?? summary?.reason ?? undefined;
      }
    }
    scriptStats.set(statKey, existing);

    if (run.batchId) {
      const b = batchMap.get(run.batchId) ?? {
        batchId: run.batchId,
        label: run.label.replace(/\s*(?:·\s*[^·]+|\[[^\]]+\])\s*$/, "").trim() || run.label,
        startedAt: run.startedAt,
        totalAccounts: 0,
        successCount: 0,
        expiredCount: 0,
        blockedCount: 0,
        failedCount: 0,
        retryableCount: 0,
      };
      if (run.startedAt < b.startedAt) b.startedAt = run.startedAt;
      b.totalAccounts += 1;
      const outcome = run.account?.accountOutcome;
      if (outcome === "expired") {
        b.expiredCount += 1;
      } else if (outcome === "blocked") {
        b.blockedCount += 1;
        b.retryableCount += 1;
      } else if (outcome === "failed" || (!outcome && run.status === "failed")) {
        b.failedCount += 1;
        b.retryableCount += 1;
      } else if (outcome === "success" || run.status === "success") {
        b.successCount += 1;
      }
      batchMap.set(run.batchId, b);
    }
  }

  durations.sort((a, b) => a - b);
  const avgDurationMs =
    durations.length > 0
      ? Math.round(durations.reduce((acc, d) => acc + d, 0) / durations.length)
      : 0;
  const p95DurationMs =
    durations.length > 0
      ? (durations[Math.min(durations.length - 1, Math.floor(durations.length * 0.95))] ?? 0)
      : 0;
  const completedRuns = successRuns + failedRuns;
  const successRate =
    completedRuns > 0 ? Math.round((successRuns / completedRuns) * 1000) / 10 : 100;

  const dailyTrend: RunHealthDailyPoint[] = Array.from(dailyMap.values()).map((d) => {
    const done = d.success + d.failed;
    return {
      ...d,
      successRate: done > 0 ? Math.round((d.success / done) * 1000) / 10 : null,
    };
  });

  const failingScripts: RunHealthFailingScript[] = Array.from(scriptStats.values())
    .filter((s) => s.failedRuns > 0)
    .sort((a, b) => b.failedRuns - a.failedRuns || b.lastFailedAt - a.lastFailedAt)
    .slice(0, 5)
    .map(({ successRuns: scriptSuccess, ...s }) => {
      const done = scriptSuccess + s.failedRuns;
      return {
        ...s,
        successRate: done > 0 ? Math.round((scriptSuccess / done) * 1000) / 10 : 0,
      };
    });

  const allFailedBatches = Array.from(batchMap.values())
    .filter((b) => b.failedCount > 0 || b.blockedCount > 0 || b.expiredCount > 0)
    .sort((a, b) => b.startedAt - a.startedAt);
  const failedBatches = allFailedBatches.slice(0, 6);

  const allAbnormalEnvs = ctx.envRepo
    .list({ enabled: true })
    .filter(
      (e): e is typeof e & { status: "expired" | "invalid" } =>
        e.status === "expired" || e.status === "invalid",
    );
  const abnormalEnvs: RunHealthAbnormalEnv[] = allAbnormalEnvs.slice(0, 10).map((e) => ({
    id: e.id,
    name: e.name,
    ...(e.remark ? { remark: e.remark } : {}),
    status: e.status,
    ...(e.statusMessage ? { statusMessage: e.statusMessage } : {}),
    ...(e.updatedAt ? { statusUpdatedAt: e.updatedAt } : {}),
  }));

  return {
    days,
    truncated,
    totals: {
      totalRuns: runs.length,
      successRuns,
      failedRuns,
      stoppedRuns,
      runningRuns,
      successRate,
      avgDurationMs,
      p95DurationMs,
      abnormalEnvCount: allAbnormalEnvs.length,
      failedBatchCount: allFailedBatches.length,
    },
    dailyTrend,
    failingScripts,
    failedBatches,
    abnormalEnvs,
  };
}
