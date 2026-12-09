import type { AppConfig, LogEvent } from "@pilot/contracts";
import {
  Activity,
  ClipboardCopy,
  History,
  Maximize2,
  Minimize2,
  Smartphone,
  Square,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api/client.js";
import type {
  ActiveRunItem,
  ActiveRunStepItem,
  IosSwiptStatePayload,
  RunSummaryItem,
  ScrcpyScreenSummary,
} from "../../lib/api/types.js";
import { type TranslateFn, useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { DeviceScreenConsole } from "../device/DeviceScreenConsole.js";
import {
  LOG_LEVEL_FILTER_OPTIONS,
  LiveLogViewer,
  type LogLevelFilter,
  matchesLogLevelFilter,
} from "../logs/LiveLogViewer.js";
import { Badge, Button, EmptyState, FilterChip } from "../ui/index.js";
import { DeviceQueuePanel } from "./DeviceQueuePanel.js";

function formatElapsed(startedAt: number, nowMs: number): string {
  const sec = Math.max(0, Math.floor((nowMs - startedAt) / 1000));
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return min > 0 ? `${min}m ${rem}s` : `${rem}s`;
}

function stepStatusMeta(
  status: ActiveRunStepItem["status"],
  t: TranslateFn,
): {
  label: string;
  tone: "neutral" | "success" | "warn" | "danger" | "info" | "amber";
} {
  switch (status) {
    case "running":
      return { label: t("monitor.stepStatus.running"), tone: "amber" };
    case "success":
      return { label: t("monitor.stepStatus.success"), tone: "success" };
    case "failed":
      return { label: t("monitor.stepStatus.failed"), tone: "danger" };
    case "stopped":
      return { label: t("monitor.stepStatus.stopped"), tone: "warn" };
    case "skipped":
      return { label: t("monitor.stepStatus.skipped"), tone: "neutral" };
    default:
      return { label: t("monitor.stepStatus.queued"), tone: "neutral" };
  }
}

function runOutcomeMeta(
  status: RunSummaryItem["status"],
  t: TranslateFn,
): {
  label: string;
  tone: "neutral" | "success" | "warn" | "danger" | "info" | "amber";
} {
  switch (status) {
    case "queued":
      return { label: t("labels.runStatus.queued"), tone: "info" };
    case "success":
      return { label: t("labels.runStatus.success"), tone: "success" };
    case "failed":
      return { label: t("labels.runStatus.failed"), tone: "danger" };
    case "stopped":
      return { label: t("labels.runStatus.stopped"), tone: "warn" };
    default:
      return { label: t("labels.runStatus.running"), tone: "amber" };
  }
}

function formatRunKind(kind: RunSummaryItem["runKind"], t: TranslateFn): string {
  switch (kind) {
    case "script":
      return t("monitor.runKind.script");
    case "queue":
      return t("monitor.runKind.queue");
    case "patrol":
      return t("monitor.runKind.patrol");
    default:
      return kind;
  }
}

function summarizeRunStep(
  run: {
    label: string;
    currentStepIndex?: number;
    steps?: Array<Pick<ActiveRunStepItem, "status" | "label">>;
  },
  t: TranslateFn,
): string {
  if (run.steps && run.steps.length > 0) {
    const idx =
      run.currentStepIndex !== undefined && run.currentStepIndex >= 0
        ? run.currentStepIndex
        : run.steps.findIndex((s) => s.status === "running");
    const activeStep = idx >= 0 ? run.steps[idx] : run.steps[run.steps.length - 1];
    const doneCount = run.steps.filter(
      (s) => s.status === "success" || s.status === "failed" || s.status === "skipped",
    ).length;
    const stepPos = idx >= 0 ? idx + 1 : Math.min(run.steps.length, doneCount || run.steps.length);
    return t("monitor.stepProgress", {
      pos: stepPos,
      total: run.steps.length,
      label: activeStep?.label ?? run.label,
    });
  }
  return run.label;
}

export function RunMonitorDock() {
  const { t } = useI18n();
  const {
    status,
    queuedRuns,
    liveLogs,
    clearLiveLogs,
    devices,
    tab,
    navigate,
    monitorOpen,
    monitorRunId,
    openMonitor,
    closeMonitor,
    floatingMonitorEnabled,
    pushToast,
    refreshStatus,
  } = useAppStore();

  const activeRuns = status?.activeRuns ?? [];
  const [pinnedRunId, setPinnedRunId] = useState<string | null>(null);
  const [finishedRun, setFinishedRun] = useState<RunSummaryItem | null>(null);
  const [persistedLogs, setPersistedLogs] = useState<LogEvent[]>([]);
  const [appConfig, setAppConfig] = useState<AppConfig | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [onlyCurrentRunLogs, setOnlyCurrentRunLogs] = useState(true);
  const [logLevelFilter, setLogLevelFilter] = useState<LogLevelFilter>("standard");
  const [streamStatus, setStreamStatus] = useState<string | null>(null);
  const [screenSummary, setScreenSummary] = useState<ScrcpyScreenSummary | null>(null);
  const [iosPowerState, setIosPowerState] = useState<IosSwiptStatePayload | null>(null);
  const [stoppingRunId, setStoppingRunId] = useState<string | null>(null);
  const [wasMonitorOpen, setWasMonitorOpen] = useState(false);
  const [floatingCollapsed, setFloatingCollapsed] = useState(false);

  // 无运行中任务时关闭实时监视舱，同步清空日志与现场状态，避免下次运行其他脚本时闪现上次日志
  useEffect(() => {
    if (monitorOpen) {
      setWasMonitorOpen(true);
      return;
    }
    if (wasMonitorOpen) {
      setWasMonitorOpen(false);
      if (activeRuns.length === 0) {
        setPinnedRunId(null);
        setFinishedRun(null);
        setPersistedLogs([]);
        clearLiveLogs();
      }
    }
  }, [monitorOpen, wasMonitorOpen, activeRuns.length, clearLiveLogs]);

  useEffect(() => {
    if (monitorRunId) {
      setPinnedRunId(monitorRunId);
    }
  }, [monitorRunId]);

  const selectedActiveRun: ActiveRunItem | null = useMemo(
    () =>
      activeRuns.find((r) => r.runId === (monitorRunId ?? pinnedRunId)) ??
      (activeRuns.length > 0 ? (activeRuns[0] ?? null) : null),
    [activeRuns, monitorRunId, pinnedRunId],
  );

  // 当有新活动任务被选中时锁定 pinnedRunId，并在任务结束后保留现场结果与日志
  useEffect(() => {
    if (selectedActiveRun) {
      setPinnedRunId(selectedActiveRun.runId);
      setFinishedRun(null);
      setPersistedLogs([]);
    }
  }, [selectedActiveRun]);

  useEffect(() => {
    if (!monitorOpen || selectedActiveRun) return;
    let cancelled = false;
    void api
      .listRuns(15)
      .then(async (res) => {
        if (cancelled) return;
        const targetId = monitorRunId ?? pinnedRunId;
        const matched =
          (targetId ? res.items.find((r) => r.runId === targetId) : undefined) ??
          res.items[0] ??
          null;
        setFinishedRun(matched);
        if (!matched) {
          setPersistedLogs([]);
          return;
        }
        if (!pinnedRunId) {
          setPinnedRunId(matched.runId);
        }
        const logsRes = await api
          .queryLogs({ runId: matched.runId, limit: 150, includeMachine: true })
          .catch(() => ({ items: [] as LogEvent[] }));
        if (!cancelled) {
          setPersistedLogs(logsRes.items);
        }
      })
      .catch(() => {
        // 忽略后台拉取异常
      });
    return () => {
      cancelled = true;
    };
  }, [monitorOpen, selectedActiveRun, monitorRunId, pinnedRunId]);

  const displayRun = useMemo(() => {
    if (selectedActiveRun) {
      return {
        kind: "active" as const,
        runId: selectedActiveRun.runId,
        deviceId: selectedActiveRun.deviceId,
        runKind: selectedActiveRun.runKind,
        label: selectedActiveRun.label,
        dryRun: selectedActiveRun.dryRun,
        startedAt: selectedActiveRun.startedAt,
        finishedAt: undefined,
        status: "running" as const,
        currentStepIndex: selectedActiveRun.currentStepIndex,
        steps: selectedActiveRun.steps ?? [],
      };
    }
    if (finishedRun) {
      return {
        kind: "finished" as const,
        runId: finishedRun.runId,
        deviceId: finishedRun.deviceId,
        runKind: finishedRun.runKind,
        label: finishedRun.label,
        dryRun: false,
        startedAt: finishedRun.startedAt,
        finishedAt: finishedRun.finishedAt,
        status: finishedRun.status,
        currentStepIndex: undefined,
        steps: finishedRun.summary?.steps ?? [],
      };
    }
    return null;
  }, [selectedActiveRun, finishedRun]);

  const selectedDevice = useMemo(() => {
    if (!displayRun) return null;
    return devices.find((d) => d.deviceId === displayRun.deviceId) ?? null;
  }, [devices, displayRun]);

  const activeDeviceId = displayRun?.deviceId ?? null;
  const activePlatform = selectedDevice?.platform ?? "android";

  useEffect(() => {
    setScreenSummary(null);
    setIosPowerState(null);
    if (!activeDeviceId) {
      setStreamStatus(null);
    }
  }, [activeDeviceId]);
  const iosCastMode =
    appConfig?.iosCast?.mode === "off"
      ? "off"
      : appConfig?.iosCast?.mode === "realtime"
        ? "realtime"
        : "poll";
  const iosAutoUnlock = appConfig?.iosCast?.autoUnlock !== false;

  // 刷新计时器：当监视舱处于运行态或悬浮小窗展示时每秒更新耗时显示
  useEffect(() => {
    const activeVisible =
      (monitorOpen && Boolean(selectedActiveRun)) ||
      (floatingMonitorEnabled && tab !== "devices" && activeRuns.length > 0);
    if (!activeVisible) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [monitorOpen, selectedActiveRun, floatingMonitorEnabled, tab, activeRuns.length]);

  // Esc 关闭监视舱，并在打开期间锁定背景滚动
  useEffect(() => {
    if (!monitorOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeMonitor();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [monitorOpen, closeMonitor]);

  // 打开监视舱时同步 iOS 投屏配置
  useEffect(() => {
    if (!monitorOpen) return;
    void api
      .getConfig()
      .then((cfg) => setAppConfig(cfg))
      .catch(() => {
        // 忽略后台拉取异常
      });
  }, [monitorOpen]);

  const filteredLogs = useMemo(() => {
    const basePool: LogEvent[] =
      !selectedActiveRun && persistedLogs.length > 0
        ? persistedLogs
        : (() => {
            if (persistedLogs.length === 0) return liveLogs;
            const seen = new Set<string>();
            const merged: LogEvent[] = [];
            for (const item of [...persistedLogs, ...liveLogs]) {
              const key = `${item.seq ?? ""}:${item.ts}:${item.line}`;
              if (!seen.has(key)) {
                seen.add(key);
                merged.push(item);
              }
            }
            return merged;
          })();
    let rows: LogEvent[] = basePool.filter((evt) => matchesLogLevelFilter(evt, logLevelFilter));
    if (onlyCurrentRunLogs && displayRun) {
      rows = rows.filter((evt) => evt.runId === displayRun.runId);
    }
    return rows.slice(-120);
  }, [liveLogs, persistedLogs, selectedActiveRun, onlyCurrentRunLogs, logLevelFilter, displayRun]);

  const handleStopRun = useCallback(
    async (runId: string) => {
      setStoppingRunId(runId);
      try {
        await api.stopRun(runId);
        pushToast(t("monitor.stopSent"), { tone: "info" });
        await refreshStatus();
      } catch (err) {
        pushToast(t("monitor.stopFailed"), {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setStoppingRunId(null);
      }
    },
    [pushToast, refreshStatus, t],
  );

  const handleCopyDiagnosticLogs = useCallback(async () => {
    if (!displayRun) return;
    try {
      const text = await api.getLogTailText({
        runId: displayRun.runId,
        evidence: true,
        limit: 120,
      });
      const stepSummary = summarizeRunStep(displayRun, t);
      const header = `# Pilotlight Run Diagnostic\nrunId: ${displayRun.runId}\ndeviceId: ${displayRun.deviceId}\nlabel: ${displayRun.label}\nstatus: ${displayRun.status}\nstep: ${stepSummary}\n\n`;
      await navigator.clipboard.writeText(header + text);
      pushToast(t("monitor.diagCopied"), { tone: "success" });
    } catch (err) {
      pushToast(t("monitor.copyFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }, [displayRun, pushToast, t]);

  const resolvedStreamStatus = streamStatus ?? t("monitor.statusConnecting");
  const isStreamConnected =
    resolvedStreamStatus === t("monitor.statusConnected") || resolvedStreamStatus === "已连接";

  return (
    <>
      {/* 右下角迷你悬浮监视器（设备工作台已直接展示画面和日志，自动隐藏避免重复） */}
      {floatingMonitorEnabled && !monitorOpen && tab !== "devices" && activeRuns.length > 0 && (
        <aside
          className="pl-floating-monitor"
          data-collapsed={floatingCollapsed ? "true" : undefined}
          aria-label={t("monitor.floatingAria")}
        >
          {floatingCollapsed ? (
            <>
              <Activity size={14} className="text-amber" />
              <strong style={{ fontSize: 12.5 }}>
                {t("monitor.runningShort", { count: activeRuns.length })}
                {queuedRuns.length > 0
                  ? ` · ${t("monitor.queuedShort", { count: queuedRuns.length })}`
                  : ""}
              </strong>
              <Button size="sm" variant="primary" onClick={() => openMonitor(activeRuns[0]?.runId)}>
                <Maximize2 size={12} /> {t("monitor.liveMonitor")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={t("monitor.expandFloatingAria")}
                title={t("monitor.expandFloatingAria")}
                onClick={() => setFloatingCollapsed(false)}
              >
                {t("common.expand")}
              </Button>
            </>
          ) : (
            <>
              <div className="pl-between">
                <div className="pl-row">
                  <Activity size={15} className="text-amber" />
                  <strong style={{ fontSize: 13 }}>
                    {t("monitor.runningHeader", { count: activeRuns.length })}
                    {queuedRuns.length > 0
                      ? ` · ${t("monitor.queuedShort", { count: queuedRuns.length })}`
                      : ""}
                  </strong>
                </div>
                <div className="pl-row" style={{ gap: 4 }}>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t("monitor.collapseFloatingAria")}
                    title={t("monitor.collapseFloatingTitle")}
                    onClick={() => setFloatingCollapsed(true)}
                  >
                    <Minimize2 size={13} />
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => openMonitor(activeRuns[0]?.runId)}
                  >
                    <Maximize2 size={13} /> {t("monitor.liveMonitor")}
                  </Button>
                </div>
              </div>
              {activeRuns.slice(0, 2).map((run) => {
                const devName =
                  devices.find((d) => d.deviceId === run.deviceId)?.name ?? run.deviceId;
                return (
                  <div
                    key={run.runId}
                    style={{
                      borderTop: "1px solid var(--border-subtle)",
                      paddingTop: 6,
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div
                        className="pl-row"
                        style={{ fontSize: 12, fontWeight: 600, gap: 6, flexWrap: "nowrap" }}
                      >
                        <span
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {summarizeRunStep(run, t)}
                        </span>
                      </div>
                      <div className="text-muted" style={{ fontSize: 11 }}>
                        {devName} · {formatElapsed(run.startedAt, nowMs)}
                        {run.dryRun ? ` · ${t("monitor.dryRunTag")}` : ""}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={stoppingRunId === run.runId}
                      onClick={() => void handleStopRun(run.runId)}
                      aria-label={t("monitor.stopRunAria", { label: run.label })}
                    >
                      <Square size={11} />
                    </Button>
                  </div>
                );
              })}
            </>
          )}
        </aside>
      )}

      {/* 宽屏同屏联动实时监视舱 */}
      {monitorOpen && (
        <div className="pl-backdrop">
          <button
            type="button"
            aria-label={t("monitor.closeBackdropAria")}
            onClick={closeMonitor}
            style={{ position: "absolute", inset: 0, background: "transparent", border: 0 }}
          />
          <dialog
            open
            className="pl-modal pl-monitor-modal"
            aria-label={t("monitor.liveMonitor")}
            style={{ position: "relative", margin: 0, color: "inherit" }}
          >
            <header className="pl-monitor-header">
              <div className="pl-row" style={{ gap: 8 }}>
                <Activity size={17} className={activeRuns.length > 0 ? "text-amber" : undefined} />
                <h3 className="pl-card-title">{t("monitor.liveMonitor")}</h3>
                <Badge
                  tone={activeRuns.length > 0 ? "amber" : "neutral"}
                  dot
                  pulse={activeRuns.length > 0}
                >
                  {activeRuns.length > 0
                    ? t("monitor.runningShort", { count: activeRuns.length })
                    : t("monitor.recentRecord")}
                </Badge>
                {queuedRuns.length > 0 && (
                  <Badge tone="info" dot>
                    {t("monitor.queuedShort", { count: queuedRuns.length })}
                  </Badge>
                )}
              </div>
              <div className="pl-row" style={{ gap: 6 }}>
                {displayRun &&
                  (displayRun.kind === "active" ? (
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={stoppingRunId === displayRun.runId}
                      onClick={() => void handleStopRun(displayRun.runId)}
                    >
                      <Square size={12} /> {t("monitor.stopRunBtn")}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      onClick={() => {
                        closeMonitor();
                        navigate("history");
                      }}
                    >
                      <History size={12} /> {t("monitor.viewFullHistory")}
                    </Button>
                  ))}
                {activeDeviceId && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      closeMonitor();
                      navigate("devices", activeDeviceId);
                    }}
                  >
                    <Smartphone size={12} /> {t("monitor.openWorkbench")}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={closeMonitor}
                  aria-label={t("monitor.closeAria")}
                >
                  <X size={16} />
                </Button>
              </div>
            </header>

            {!displayRun ? (
              <EmptyState title={t("monitor.emptyTitle")} detail={t("monitor.emptyDetail")} />
            ) : (
              <>
                {activeRuns.length > 1 && (
                  <div className="pl-row" style={{ flexWrap: "wrap", gap: 6 }}>
                    {activeRuns.map((run) => (
                      <Button
                        key={run.runId}
                        size="sm"
                        variant={run.runId === displayRun.runId ? "primary" : "default"}
                        onClick={() => openMonitor(run.runId)}
                      >
                        {devices.find((d) => d.deviceId === run.deviceId)?.name ?? run.deviceId} ·{" "}
                        {run.label}
                      </Button>
                    ))}
                  </div>
                )}

                <div className="pl-monitor-runbar">
                  <div className="pl-monitor-runbar-main">
                    <Badge tone={runOutcomeMeta(displayRun.status, t).tone}>
                      {runOutcomeMeta(displayRun.status, t).label}
                    </Badge>
                    <Badge tone="info">{formatRunKind(displayRun.runKind, t)}</Badge>
                    {displayRun.dryRun && <Badge tone="warn">{t("monitor.dryRunTag")}</Badge>}
                    <strong className="pl-monitor-runbar-label" title={displayRun.label}>
                      {displayRun.label}
                    </strong>
                  </div>
                  <div className="pl-monitor-runbar-meta">
                    <span className="mono">{selectedDevice?.name ?? displayRun.deviceId}</span>
                    <span>·</span>
                    <span className="tabular">
                      {displayRun.kind === "active"
                        ? t("monitor.elapsedRunning", {
                            time: formatElapsed(displayRun.startedAt, nowMs),
                          })
                        : t("monitor.elapsedFinished", {
                            time: formatElapsed(
                              displayRun.startedAt,
                              displayRun.finishedAt ?? displayRun.startedAt,
                            ),
                          })}
                    </span>
                  </div>
                </div>

                <div className="pl-monitor-grid">
                  {/* 左栏：步骤进度（多步才展开时间线）+ 等高自适应决策日志 */}
                  <section className="pl-monitor-left" aria-label={t("monitor.leftPaneAria")}>
                    {displayRun.steps && displayRun.steps.length > 1 ? (
                      <div>
                        <div className="pl-between" style={{ marginBottom: 6 }}>
                          <strong style={{ fontSize: 13 }}>
                            {displayRun.kind === "active"
                              ? t("monitor.liveStepsTitle")
                              : t("monitor.finishedStepsTitle")}
                          </strong>
                          <span className="text-muted" style={{ fontSize: 12 }}>
                            {summarizeRunStep(displayRun, t)}
                          </span>
                        </div>
                        <div className="pl-step-timeline">
                          {displayRun.steps.map((step) => {
                            const meta = stepStatusMeta(step.status, t);
                            return (
                              <div
                                key={`${step.index}:${step.activityId}`}
                                className="pl-step-row"
                                data-status={step.status}
                              >
                                <div style={{ minWidth: 0 }}>
                                  <div className="pl-row" style={{ gap: 6 }}>
                                    <span className="text-muted mono" style={{ fontSize: 11 }}>
                                      #{step.index + 1}
                                    </span>
                                    <strong style={{ fontSize: 13 }}>{step.label}</strong>
                                  </div>
                                  {(step.reason || step.error) && (
                                    <div className="text-muted" style={{ fontSize: 11 }}>
                                      {step.error ?? step.reason}
                                    </div>
                                  )}
                                </div>
                                <div className="pl-row" style={{ flexShrink: 0 }}>
                                  {step.durationMs !== undefined && (
                                    <span className="text-muted mono" style={{ fontSize: 11 }}>
                                      {(step.durationMs / 1000).toFixed(1)}s
                                    </span>
                                  )}
                                  <Badge tone={meta.tone}>{meta.label}</Badge>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      displayRun.steps?.[0] &&
                      (displayRun.steps[0].error || displayRun.steps[0].reason) && (
                        <div className="pl-monitor-step-chip">
                          <span style={{ fontWeight: 500 }}>{displayRun.steps[0].label}</span>
                          <span className="text-muted" style={{ minWidth: 0, flex: 1 }}>
                            {displayRun.steps[0].error ?? displayRun.steps[0].reason}
                          </span>
                          <Badge tone={stepStatusMeta(displayRun.steps[0].status, t).tone}>
                            {stepStatusMeta(displayRun.steps[0].status, t).label}
                          </Badge>
                        </div>
                      )
                    )}

                    {activeDeviceId && (
                      <DeviceQueuePanel
                        deviceId={activeDeviceId}
                        deviceName={selectedDevice?.name}
                        compact
                      />
                    )}

                    <div className="pl-monitor-logs-wrap">
                      <div className="pl-monitor-log-bar">
                        <div className="pl-row" style={{ flexWrap: "wrap", gap: 6 }}>
                          <strong style={{ fontSize: 13 }}>
                            {displayRun.kind === "active"
                              ? t("monitor.liveLogsTitle")
                              : t("monitor.runLogsTitle")}
                          </strong>
                          <FilterChip
                            active={onlyCurrentRunLogs}
                            onClick={() => setOnlyCurrentRunLogs((v) => !v)}
                          >
                            {t("monitor.onlyCurrentRun")}
                          </FilterChip>
                          <select
                            className="pl-select"
                            aria-label={t("monitor.logFilterAria")}
                            value={logLevelFilter}
                            onChange={(e) => setLogLevelFilter(e.target.value as LogLevelFilter)}
                            style={{
                              width: "auto",
                              minWidth: 112,
                              height: 28,
                              minHeight: 28,
                              padding: "0 8px",
                              fontSize: 12,
                            }}
                          >
                            {LOG_LEVEL_FILTER_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {t(opt.labelKey)}
                              </option>
                            ))}
                          </select>
                        </div>
                        <Button size="sm" onClick={() => void handleCopyDiagnosticLogs()}>
                          <ClipboardCopy size={13} /> {t("history.copyDiagLogs")}
                        </Button>
                      </div>
                      <LiveLogViewer
                        logs={filteredLogs}
                        showDetails={logLevelFilter === "debug"}
                        hideRedundantScriptTag={onlyCurrentRunLogs}
                        fillHeight
                        minHeight={280}
                        maxHeight="58dvh"
                        ariaLabel={t("monitor.dockLogsAria")}
                        emptyText={
                          displayRun.kind === "active"
                            ? t("monitor.waitingLogs")
                            : t("monitor.noRunLogs")
                        }
                      />
                    </div>
                  </section>

                  {/* 右栏：设备实时投屏与共享操控台（与工作台保持一致的卡片头部与画面容器） */}
                  <section className="pl-monitor-stage-card" aria-label={t("monitor.stageAria")}>
                    <header className="pl-stage-header">
                      <div className="pl-stage-identity">
                        <strong className="pl-stage-title">
                          {selectedDevice?.name ?? activeDeviceId ?? t("monitor.stageAria")}
                        </strong>
                        <Badge tone={isStreamConnected ? "success" : "amber"}>
                          {activePlatform === "ios" && iosCastMode === "off"
                            ? t("monitor.iosCastOff")
                            : resolvedStreamStatus}
                        </Badge>
                        {activePlatform === "android" &&
                          screenSummary &&
                          screenSummary.screenOn !== null && (
                            <Badge tone={screenSummary.screenOn === false ? "success" : "neutral"}>
                              {screenSummary.screenOn === false
                                ? t("monitor.physicalScreenOff")
                                : t("monitor.physicalScreenOn")}
                              {screenSummary.guardEnabled ? ` · ${t("monitor.guarding")}` : ""}
                            </Badge>
                          )}
                        {activePlatform === "ios" && iosPowerState && (
                          <Badge
                            tone={
                              !iosPowerState.isAwake ||
                              iosPowerState.locked ||
                              iosPowerState.manualLocked
                                ? "warn"
                                : "success"
                            }
                          >
                            {!iosPowerState.isAwake ||
                            iosPowerState.locked ||
                            iosPowerState.manualLocked
                              ? iosPowerState.manualLocked
                                ? t("monitor.iosManualLocked")
                                : t("monitor.iosLocked")
                              : t("monitor.iosUnlocked")}
                          </Badge>
                        )}
                      </div>
                    </header>
                    <DeviceScreenConsole
                      deviceId={activeDeviceId ?? ""}
                      platform={activePlatform}
                      active={monitorOpen && Boolean(activeDeviceId)}
                      variant="dock"
                      iosCastMode={iosCastMode}
                      iosAutoUnlock={iosAutoUnlock}
                      hasActiveRun={displayRun.kind === "active"}
                      stageClassName="pl-screen-stage pl-monitor-screen-stage"
                      onStatusChange={setStreamStatus}
                      onScreenSummaryChange={setScreenSummary}
                      onIosPowerChange={setIosPowerState}
                      onOpenSettings={() => {
                        closeMonitor();
                        navigate("settings", "casting");
                      }}
                      onNotify={pushToast}
                    />
                  </section>
                </div>
              </>
            )}
          </dialog>
        </div>
      )}
    </>
  );
}
