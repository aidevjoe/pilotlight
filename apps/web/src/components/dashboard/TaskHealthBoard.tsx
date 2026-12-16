import { AlertTriangle, CheckCircle2, KeyRound, RotateCcw, TrendingUp } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api/client.js";
import type { RunHealthReport } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatDuration, formatTimeShort } from "../../lib/labels.js";
import { Badge, Button, Card, EmptyState, Skeleton } from "../ui/index.js";

interface TaskHealthBoardProps {
  refreshKey: number;
  onInspectRun: (runId: string) => void;
  onOpenEnvPage: () => void;
  onNotify: (
    msg: string,
    opts?: { tone?: "info" | "success" | "warn" | "danger"; detail?: string },
  ) => void;
  onAfterRetry?: () => Promise<void>;
}

const DAY_OPTIONS: readonly (7 | 14 | 30)[] = [7, 14, 30];

export function TaskHealthBoard({
  refreshKey,
  onInspectRun,
  onOpenEnvPage,
  onNotify,
  onAfterRetry,
}: TaskHealthBoardProps) {
  const { t } = useI18n();
  const [days, setDays] = useState<7 | 14 | 30>(7);
  const [report, setReport] = useState<RunHealthReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [pinnedIdx, setPinnedIdx] = useState<number | null>(null);
  const [retryingBatchId, setRetryingBatchId] = useState<string | null>(null);

  useEffect(() => {
    void days;
    setHoveredIdx(null);
    setPinnedIdx(null);
  }, [days]);

  const loadHealth = useCallback(async () => {
    try {
      const data = await api.getRunHealth(days);
      if (data?.totals && Array.isArray(data.dailyTrend)) {
        setReport(data);
        setLoadError(null);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    void refreshKey;
    void loadHealth();
  }, [loadHealth, refreshKey]);

  const handleRetryBatch = async (batchId: string) => {
    if (retryingBatchId === batchId) return;
    setRetryingBatchId(batchId);
    try {
      const res = await api.retryFailedFanOutBatch(batchId);
      onNotify(t("dashboard.health.retryBatchSuccess", { count: res.totalAccounts }), {
        tone: "success",
      });
      await loadHealth();
      if (onAfterRetry) await onAfterRetry();
    } catch (err) {
      onNotify(t("dashboard.health.retryBatchFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRetryingBatchId(null);
    }
  };

  const healthTone = useMemo((): {
    tone: "success" | "warn" | "danger" | "neutral";
    label: string;
  } => {
    if (!report || report.totals.totalRuns === 0) {
      return { tone: "neutral", label: t("dashboard.health.statusIdle") };
    }
    if (report.totals.successRate >= 90 && report.totals.abnormalEnvCount === 0) {
      return { tone: "success", label: t("dashboard.health.statusHealthy") };
    }
    if (report.totals.successRate >= 70) {
      return { tone: "warn", label: t("dashboard.health.statusWarn") };
    }
    return { tone: "danger", label: t("dashboard.health.statusDanger") };
  }, [report, t]);

  const maxDailyTotal = useMemo(() => {
    if (!report) return 1;
    return Math.max(1, ...report.dailyTrend.map((d) => d.total));
  }, [report]);

  const activeIdx = pinnedIdx ?? hoveredIdx;
  const hoveredPoint = activeIdx !== null && report ? (report.dailyTrend[activeIdx] ?? null) : null;

  const anomalyTotal =
    (report?.totals.abnormalEnvCount ?? 0) + (report?.totals.failedBatchCount ?? 0);

  const hasAnyAnomalySection = Boolean(
    report &&
      (report.failingScripts.length > 0 ||
        report.failedBatches.length > 0 ||
        report.abnormalEnvs.length > 0),
  );

  return (
    <Card
      title={
        <span className="pl-row pl-gap-2 pl-flex-wrap">
          <TrendingUp size={15} style={{ color: "var(--accent-primary)" }} aria-hidden="true" />
          <span>{t("dashboard.health.title")}</span>
          {!loading && (
            <Badge tone={healthTone.tone} dot>
              {healthTone.label}
            </Badge>
          )}
        </span>
      }
      action={
        <fieldset
          className="pl-segmented pl-segmented--compact pl-health-range-tabs pl-m-0"
          aria-label={t("dashboard.health.title")}
        >
          {DAY_OPTIONS.map((opt) => (
            <button
              key={opt}
              type="button"
              aria-pressed={days === opt}
              className="pl-segmented-btn"
              data-active={days === opt ? "true" : undefined}
              onClick={() => setDays(opt)}
            >
              {t(`dashboard.health.range${opt}d`)}
            </button>
          ))}
        </fieldset>
      }
    >
      {loading && !report ? (
        <Skeleton rows={3} />
      ) : !report ? (
        <EmptyState
          title={t("dashboard.health.loadFailed")}
          detail={loadError ?? undefined}
          action={
            <Button
              size="sm"
              onClick={() => {
                setLoading(true);
                setLoadError(null);
                void loadHealth();
              }}
            >
              <RotateCcw size={12} /> {t("common.retry")}
            </Button>
          }
        />
      ) : (
        <div className="pl-stack">
          {/* Compact inline 4-column stat strip (2x2 on mobile) */}
          <div className="pl-health-stat-strip">
            <div className="pl-health-stat-cell">
              <div className="muted pl-text-xs pl-font-medium">
                {t("dashboard.health.metricSuccessRate")}
              </div>
              <div
                className="tabular"
                style={{
                  fontSize: "var(--text-lg)",
                  fontWeight: 700,
                  letterSpacing: "-0.02em",
                  marginTop: 3,
                  color:
                    report.totals.totalRuns > 0 && report.totals.successRate < 70
                      ? "var(--status-danger)"
                      : report.totals.totalRuns > 0 && report.totals.successRate < 90
                        ? "var(--status-warn)"
                        : "var(--text-primary)",
                }}
              >
                {report.totals.totalRuns > 0 ? `${report.totals.successRate}%` : "—"}
              </div>
              <div className="muted pl-health-stat-sub">
                {t(`dashboard.health.range${report.days}d`)}
              </div>
            </div>

            <div className="pl-health-stat-cell">
              <div className="muted pl-text-xs pl-font-medium">
                {t("dashboard.health.metricTotalRuns")}
              </div>
              <div
                className="tabular"
                style={{
                  fontSize: "var(--text-lg)",
                  fontWeight: 700,
                  letterSpacing: "-0.02em",
                  marginTop: 3,
                  color: "var(--text-primary)",
                }}
              >
                {report.totals.totalRuns}
              </div>
              <div className="muted tabular pl-health-stat-sub">
                {t("dashboard.health.metricRunsBreakdown", {
                  success: report.totals.successRuns,
                  failed: report.totals.failedRuns,
                  stopped: report.totals.stoppedRuns,
                })}
              </div>
            </div>

            <div className="pl-health-stat-cell">
              <div className="muted pl-text-xs pl-font-medium">
                {t("dashboard.health.metricDuration")}
              </div>
              <div
                className="tabular"
                style={{
                  fontSize: "var(--text-lg)",
                  fontWeight: 700,
                  letterSpacing: "-0.02em",
                  marginTop: 3,
                  color: "var(--text-primary)",
                }}
              >
                {report.totals.avgDurationMs > 0
                  ? formatDuration(report.totals.avgDurationMs)
                  : "—"}
              </div>
              <div className="muted tabular pl-health-stat-sub">
                {report.totals.p95DurationMs > 0
                  ? `P95 ${formatDuration(report.totals.p95DurationMs)}`
                  : t("dashboard.health.metricDurationShort")}
              </div>
            </div>

            <div
              className={
                anomalyTotal > 0
                  ? "pl-health-stat-cell pl-health-stat-cell--alert"
                  : "pl-health-stat-cell"
              }
            >
              <div className="muted pl-text-xs pl-font-medium">
                {t("dashboard.health.metricAnomalies")}
              </div>
              <div
                className="tabular"
                style={{
                  fontSize: "var(--text-lg)",
                  fontWeight: 700,
                  letterSpacing: "-0.02em",
                  marginTop: 3,
                  color: anomalyTotal > 0 ? "var(--status-danger)" : "var(--text-primary)",
                }}
              >
                {anomalyTotal}
              </div>
              <div className="muted tabular pl-health-stat-sub">
                {t("dashboard.health.metricAnomaliesDetail", {
                  envs: report.totals.abnormalEnvCount,
                  batches: report.totals.failedBatchCount,
                })}
              </div>
            </div>
          </div>

          {/* Daily stacked bar chart (horizontally scrollable on narrow mobile screens for 30d) */}
          <div className="pl-health-trend-box">
            <div className="pl-between pl-mb-2 pl-flex-wrap pl-gap-2">
              <div className="pl-row pl-gap-2-5 pl-min-w-0 pl-flex-wrap">
                <span className="pl-text-sm pl-font-semibold">
                  {t("dashboard.health.trendTitle")}
                </span>
                {hoveredPoint && (
                  <span className="muted tabular pl-text-xs">
                    {t("dashboard.health.tooltipSummary", {
                      date: hoveredPoint.date,
                      total: hoveredPoint.total,
                      success: hoveredPoint.success,
                      failed: hoveredPoint.failed,
                      stopped: hoveredPoint.stopped,
                    })}
                  </span>
                )}
              </div>
              <div className="pl-row pl-gap-3 pl-text-xs">
                <span className="pl-row" style={{ gap: 5 }}>
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 2,
                      background:
                        "color-mix(in srgb, var(--status-success) 75%, var(--bg-surface))",
                      display: "inline-block",
                    }}
                  />
                  <span className="muted">{t("dashboard.health.legendSuccess")}</span>
                </span>
                <span className="pl-row" style={{ gap: 5 }}>
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 2,
                      background: "color-mix(in srgb, var(--status-danger) 82%, var(--bg-surface))",
                      display: "inline-block",
                    }}
                  />
                  <span className="muted">{t("dashboard.health.legendFailed")}</span>
                </span>
                <span className="pl-row" style={{ gap: 5 }}>
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 2,
                      background: "color-mix(in srgb, var(--text-muted) 45%, transparent)",
                      display: "inline-block",
                    }}
                  />
                  <span className="muted">{t("dashboard.health.legendStopped")}</span>
                </span>
              </div>
            </div>

            {report.totals.totalRuns === 0 ? (
              <div
                className="muted"
                style={{ fontSize: "var(--text-sm)", textAlign: "center", padding: "18px 0" }}
              >
                {t("dashboard.health.noTrendData")}
              </div>
            ) : (
              <div className="pl-health-trend-scroll">
                <div
                  style={{
                    position: "relative",
                    paddingTop: 4,
                    minWidth: report.days >= 30 ? 480 : undefined,
                  }}
                >
                  <div
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      left: 0,
                      right: 0,
                      top: 16,
                      height: 60,
                      pointerEvents: "none",
                      display: "flex",
                      flexDirection: "column",
                      justifyContent: "space-between",
                    }}
                  >
                    <div style={{ borderTop: "1px dashed var(--border-subtle)" }} />
                    <div style={{ borderTop: "1px dashed var(--border-subtle)" }} />
                    <div style={{ borderTop: "1px solid var(--border-subtle)" }} />
                  </div>

                  <div
                    style={{
                      position: "relative",
                      display: "grid",
                      gridTemplateColumns: `repeat(${report.dailyTrend.length}, minmax(0, 1fr))`,
                      gap: report.days >= 30 ? 3 : 8,
                      alignItems: "end",
                      height: 94,
                    }}
                  >
                    {report.dailyTrend.map((point, idx) => {
                      const isHovered = activeIdx === idx;
                      const barHeight = Math.max(
                        point.total > 0 ? 6 : 2,
                        Math.round((point.total / maxDailyTotal) * 58),
                      );
                      const successH =
                        point.total > 0 ? Math.round((point.success / point.total) * barHeight) : 0;
                      const failedH =
                        point.total > 0 ? Math.round((point.failed / point.total) * barHeight) : 0;
                      const stoppedH = Math.max(0, barHeight - successH - failedH);
                      const showLabel =
                        report.days <= 7 ||
                        idx === 0 ||
                        idx === report.dailyTrend.length - 1 ||
                        idx % (report.days === 14 ? 2 : 5) === 0;
                      return (
                        <button
                          key={point.date}
                          type="button"
                          aria-label={t("dashboard.health.tooltipSummary", {
                            date: point.date,
                            total: point.total,
                            success: point.success,
                            failed: point.failed,
                            stopped: point.stopped,
                          })}
                          aria-pressed={pinnedIdx === idx}
                          onClick={() => setPinnedIdx((prev) => (prev === idx ? null : idx))}
                          onPointerEnter={(e) => {
                            if (e.pointerType === "mouse") setHoveredIdx(idx);
                          }}
                          onPointerLeave={(e) => {
                            if (e.pointerType === "mouse") {
                              setHoveredIdx((prev) => (prev === idx ? null : prev));
                            }
                          }}
                          onFocus={(e) => {
                            if (e.currentTarget.matches?.(":focus-visible")) {
                              setHoveredIdx(idx);
                            }
                          }}
                          onBlur={() => setHoveredIdx((prev) => (prev === idx ? null : prev))}
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "center",
                            gap: 4,
                            cursor: "default",
                            background: "transparent",
                            border: "none",
                            padding: 0,
                            color: "inherit",
                          }}
                        >
                          <span
                            className="muted tabular"
                            style={{
                              fontSize: "var(--text-2xs)",
                              height: 12,
                              lineHeight: "12px",
                              opacity:
                                point.total > 0 && (isHovered || report.days <= 14) ? 0.9 : 0,
                              transition: "opacity 120ms ease",
                            }}
                          >
                            {point.total > 0 ? point.total : ""}
                          </span>
                          <div
                            style={{
                              width: "100%",
                              maxWidth: report.days <= 7 ? 24 : 18,
                              height: 60,
                              display: "flex",
                              flexDirection: "column",
                              justifyContent: "flex-end",
                              opacity: hoveredIdx === null || isHovered ? 1 : 0.48,
                              transition: "opacity 120ms ease",
                            }}
                          >
                            {point.total === 0 ? (
                              <div
                                style={{
                                  height: 2,
                                  borderRadius: 2,
                                  background: "var(--border-default)",
                                  opacity: 0.45,
                                }}
                              />
                            ) : (
                              <div
                                style={{
                                  display: "flex",
                                  flexDirection: "column",
                                  borderRadius: "4px 4px 1px 1px",
                                  overflow: "hidden",
                                  height: barHeight,
                                }}
                              >
                                {failedH > 0 && (
                                  <div
                                    style={{
                                      height: failedH,
                                      background: isHovered
                                        ? "var(--status-danger)"
                                        : "color-mix(in srgb, var(--status-danger) 82%, var(--bg-surface))",
                                    }}
                                  />
                                )}
                                {stoppedH > 0 && (
                                  <div
                                    style={{
                                      height: stoppedH,
                                      background:
                                        "color-mix(in srgb, var(--text-muted) 45%, transparent)",
                                    }}
                                  />
                                )}
                                {successH > 0 && (
                                  <div
                                    style={{
                                      height: successH,
                                      background: isHovered
                                        ? "var(--status-success)"
                                        : "color-mix(in srgb, var(--status-success) 75%, var(--bg-surface))",
                                      flex: 1,
                                    }}
                                  />
                                )}
                              </div>
                            )}
                          </div>
                          <span
                            className="muted tabular"
                            style={{
                              fontSize: "var(--text-2xs)",
                              visibility: showLabel ? "visible" : "hidden",
                              color: isHovered ? "var(--text-primary)" : undefined,
                            }}
                          >
                            {point.date.slice(5)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Progressive disclosure: 1-line calm bar when all healthy; only expand active anomaly sections */}
          {!hasAnyAnomalySection ? (
            <div className="pl-health-ok-bar">
              <span className="pl-health-ok-inline">
                <CheckCircle2 size={14} className="pl-health-ok-icon" />
                <span>{t("dashboard.health.allClearBar")}</span>
              </span>
            </div>
          ) : (
            <div className="pl-health-anomaly-grid">
              {report.failingScripts.length > 0 && (
                <div className="pl-health-anomaly-card">
                  <div className="pl-between">
                    <strong className="pl-text-sm">
                      {t("dashboard.health.failingScriptsTitle")}
                    </strong>
                    <Badge tone="danger">{report.failingScripts.length}</Badge>
                  </div>
                  <div className="pl-stack pl-stack-sm">
                    {report.failingScripts.map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        className="pl-health-anomaly-item"
                        onClick={() => onInspectRun(item.lastRunId)}
                      >
                        <div className="pl-between pl-gap-1-5">
                          <span className="truncate pl-text-sm pl-font-semibold pl-min-w-0">
                            {item.label}
                          </span>
                          <Badge tone="danger">
                            {t("dashboard.health.failingCount", {
                              failed: item.failedRuns,
                              total: item.totalRuns,
                            })}
                          </Badge>
                        </div>
                        {item.lastError && (
                          <div
                            className="muted truncate"
                            style={{ fontSize: "var(--text-2xs)", marginTop: 3 }}
                            title={item.lastError}
                          >
                            {item.lastError}
                          </div>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {report.failedBatches.length > 0 && (
                <div className="pl-health-anomaly-card">
                  <div className="pl-between">
                    <strong className="pl-text-sm">
                      {t("dashboard.health.failedBatchesTitle")}
                    </strong>
                    <Badge tone="warn">{report.failedBatches.length}</Badge>
                  </div>
                  <div className="pl-stack pl-stack-sm">
                    {report.failedBatches.map((batch) => (
                      <div
                        key={batch.batchId}
                        style={{
                          padding: "7px 9px",
                          borderRadius: "var(--radius-xs)",
                          border: "1px solid var(--border-subtle)",
                          background: "var(--bg-surface)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 5,
                        }}
                      >
                        <div className="pl-between pl-gap-1-5">
                          <span className="truncate pl-text-sm pl-font-semibold pl-min-w-0">
                            {batch.label}
                          </span>
                          <span className="muted tabular pl-text-2xs pl-shrink-0">
                            {formatTimeShort(batch.startedAt)}
                          </span>
                        </div>
                        <div className="pl-between pl-gap-1-5 pl-flex-wrap">
                          <div className="pl-row pl-gap-1 pl-flex-wrap">
                            {batch.expiredCount > 0 && (
                              <Badge tone="danger">
                                {t("history.accountOutcomeExpired", { count: batch.expiredCount })}
                              </Badge>
                            )}
                            {batch.blockedCount > 0 && (
                              <Badge tone="warn">
                                {t("history.accountOutcomeBlocked", { count: batch.blockedCount })}
                              </Badge>
                            )}
                            {batch.failedCount > 0 && (
                              <Badge tone="danger">
                                {t("history.accountOutcomeFailed", { count: batch.failedCount })}
                              </Badge>
                            )}
                          </div>
                          {batch.retryableCount > 0 && (
                            <Button
                              size="sm"
                              disabled={retryingBatchId === batch.batchId}
                              onClick={() => void handleRetryBatch(batch.batchId)}
                            >
                              <RotateCcw size={11} />{" "}
                              {t("dashboard.health.retryBatchBtn", { count: batch.retryableCount })}
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {report.abnormalEnvs.length > 0 && (
                <div className="pl-health-anomaly-card">
                  <div className="pl-between">
                    <strong className="pl-text-sm">
                      {t("dashboard.health.abnormalEnvsTitle")}
                    </strong>
                    <div className="pl-row pl-gap-1-5">
                      <Badge tone="danger">{report.abnormalEnvs.length}</Badge>
                      <Button size="sm" variant="ghost" onClick={onOpenEnvPage}>
                        <KeyRound size={11} /> {t("dashboard.health.abnormalEnvsManage")}
                      </Button>
                    </div>
                  </div>
                  <div className="pl-stack pl-stack-sm">
                    {report.abnormalEnvs.map((env) => (
                      <button
                        key={env.id}
                        type="button"
                        className="pl-health-anomaly-item"
                        onClick={onOpenEnvPage}
                      >
                        <div className="pl-between pl-gap-1-5">
                          <span
                            className="pl-row truncate"
                            style={{
                              gap: 5,
                              fontSize: "var(--text-xs)",
                              fontWeight: 600,
                              minWidth: 0,
                            }}
                          >
                            <AlertTriangle
                              size={12}
                              style={{ color: "var(--status-danger)", flexShrink: 0 }}
                            />
                            <code className="mono">{env.name}</code>
                            {env.remark && <span className="muted truncate">· {env.remark}</span>}
                          </span>
                          <Badge tone="danger">
                            {env.status === "expired"
                              ? t("dashboard.health.envExpired")
                              : t("dashboard.health.envInvalid")}
                          </Badge>
                        </div>
                        {env.statusMessage && (
                          <div
                            className="muted truncate"
                            style={{ fontSize: "var(--text-2xs)", marginTop: 3 }}
                            title={env.statusMessage}
                          >
                            {env.statusMessage}
                          </div>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
