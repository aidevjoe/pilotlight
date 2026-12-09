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

function stepStatusMeta(status: ActiveRunStepItem["status"]): {
  label: string;
  tone: "neutral" | "success" | "warn" | "danger" | "info" | "amber";
} {
  switch (status) {
    case "running":
      return { label: "运行中", tone: "amber" };
    case "success":
      return { label: "已完成", tone: "success" };
    case "failed":
      return { label: "失败", tone: "danger" };
    case "stopped":
      return { label: "已停止", tone: "warn" };
    case "skipped":
      return { label: "已跳过", tone: "neutral" };
    default:
      return { label: "排队中", tone: "neutral" };
  }
}

function runOutcomeMeta(status: RunSummaryItem["status"]): {
  label: string;
  tone: "neutral" | "success" | "warn" | "danger" | "info" | "amber";
} {
  switch (status) {
    case "queued":
      return { label: "排队中", tone: "info" };
    case "success":
      return { label: "已完成", tone: "success" };
    case "failed":
      return { label: "执行失败", tone: "danger" };
    case "stopped":
      return { label: "已停止", tone: "warn" };
    default:
      return { label: "运行中", tone: "amber" };
  }
}

function formatRunKind(kind: RunSummaryItem["runKind"]): string {
  switch (kind) {
    case "script":
      return "脚本";
    case "queue":
      return "队列";
    case "patrol":
      return "巡检";
    default:
      return kind;
  }
}

function summarizeRunStep(run: {
  label: string;
  currentStepIndex?: number;
  steps?: Array<Pick<ActiveRunStepItem, "status" | "label">>;
}): string {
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
    return `第 ${stepPos}/${run.steps.length} 步 · ${activeStep?.label ?? run.label}`;
  }
  return run.label;
}

export function RunMonitorDock() {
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
  const [streamStatus, setStreamStatus] = useState("待连接");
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
      setStreamStatus("待连接");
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
        pushToast("已发送停止信号", { tone: "info" });
        await refreshStatus();
      } catch (err) {
        pushToast("停止失败", {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setStoppingRunId(null);
      }
    },
    [pushToast, refreshStatus],
  );

  const handleCopyDiagnosticLogs = useCallback(async () => {
    if (!displayRun) return;
    try {
      const text = await api.getLogTailText({
        runId: displayRun.runId,
        evidence: true,
        limit: 120,
      });
      const stepSummary = summarizeRunStep(displayRun);
      const header = `# Pilotlight Run Diagnostic\nrunId: ${displayRun.runId}\ndeviceId: ${displayRun.deviceId}\nlabel: ${displayRun.label}\nstatus: ${displayRun.status}\nstep: ${stepSummary}\n\n`;
      await navigator.clipboard.writeText(header + text);
      pushToast("已复制带现场证据的日志", { tone: "success" });
    } catch (err) {
      pushToast("复制失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }, [displayRun, pushToast]);

  return (
    <>
      {/* 右下角迷你悬浮监视器（设备工作台已直接展示画面和日志，自动隐藏避免重复） */}
      {floatingMonitorEnabled && !monitorOpen && tab !== "devices" && activeRuns.length > 0 && (
        <aside
          className="pl-floating-monitor"
          data-collapsed={floatingCollapsed ? "true" : undefined}
          aria-label="实时运行悬浮监视器"
        >
          {floatingCollapsed ? (
            <>
              <Activity size={14} className="text-amber" />
              <strong style={{ fontSize: 12.5 }}>
                运行中 {activeRuns.length}
                {queuedRuns.length > 0 ? ` · 排队 ${queuedRuns.length}` : ""}
              </strong>
              <Button size="sm" variant="primary" onClick={() => openMonitor(activeRuns[0]?.runId)}>
                <Maximize2 size={12} /> 实时监视
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label="展开悬浮监视器"
                title="展开悬浮监视器"
                onClick={() => setFloatingCollapsed(false)}
              >
                展开
              </Button>
            </>
          ) : (
            <>
              <div className="pl-between">
                <div className="pl-row">
                  <Activity size={15} className="text-amber" />
                  <strong style={{ fontSize: 13 }}>
                    运行中 ({activeRuns.length})
                    {queuedRuns.length > 0 ? ` · 排队 ${queuedRuns.length}` : ""}
                  </strong>
                </div>
                <div className="pl-row" style={{ gap: 4 }}>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label="收起悬浮监视器"
                    title="收起为胶囊"
                    onClick={() => setFloatingCollapsed(true)}
                  >
                    <Minimize2 size={13} />
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => openMonitor(activeRuns[0]?.runId)}
                  >
                    <Maximize2 size={13} /> 实时监视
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
                          {summarizeRunStep(run)}
                        </span>
                      </div>
                      <div className="text-muted" style={{ fontSize: 11 }}>
                        {devName} · {formatElapsed(run.startedAt, nowMs)}
                        {run.dryRun ? " · 演练" : ""}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={stoppingRunId === run.runId}
                      onClick={() => void handleStopRun(run.runId)}
                      aria-label={`停止 ${run.label}`}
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
            aria-label="关闭实时监视遮罩"
            onClick={closeMonitor}
            style={{ position: "absolute", inset: 0, background: "transparent", border: 0 }}
          />
          <dialog
            open
            className="pl-modal pl-monitor-modal"
            aria-label="实时监视"
            style={{ position: "relative", margin: 0, color: "inherit" }}
          >
            <header className="pl-monitor-header">
              <div className="pl-row" style={{ gap: 8 }}>
                <Activity size={17} className={activeRuns.length > 0 ? "text-amber" : undefined} />
                <h3 className="pl-card-title">实时监视</h3>
                <Badge
                  tone={activeRuns.length > 0 ? "amber" : "neutral"}
                  dot
                  pulse={activeRuns.length > 0}
                >
                  {activeRuns.length > 0 ? `运行中 ${activeRuns.length}` : "最近记录"}
                </Badge>
                {queuedRuns.length > 0 && (
                  <Badge tone="info" dot>
                    排队 {queuedRuns.length}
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
                      <Square size={12} /> 停止运行
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      onClick={() => {
                        closeMonitor();
                        navigate("history");
                      }}
                    >
                      <History size={12} /> 查看完整记录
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
                    <Smartphone size={12} /> 打开工作台
                  </Button>
                )}
                <Button variant="ghost" size="sm" onClick={closeMonitor} aria-label="关闭实时监视">
                  <X size={16} />
                </Button>
              </div>
            </header>

            {!displayRun ? (
              <EmptyState
                title="暂无运行记录"
                detail="从「设备工作台」或「自动化」触发任务后，可在此查看步骤时间线、决策日志与实时设备画面。"
              />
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
                    <Badge tone={runOutcomeMeta(displayRun.status).tone}>
                      {runOutcomeMeta(displayRun.status).label}
                    </Badge>
                    <Badge tone="info">{formatRunKind(displayRun.runKind)}</Badge>
                    {displayRun.dryRun && <Badge tone="warn">演练</Badge>}
                    <strong className="pl-monitor-runbar-label" title={displayRun.label}>
                      {displayRun.label}
                    </strong>
                  </div>
                  <div className="pl-monitor-runbar-meta">
                    <span className="mono">{selectedDevice?.name ?? displayRun.deviceId}</span>
                    <span>·</span>
                    <span className="tabular">
                      {displayRun.kind === "active"
                        ? `已运行 ${formatElapsed(displayRun.startedAt, nowMs)}`
                        : `耗时 ${formatElapsed(displayRun.startedAt, displayRun.finishedAt ?? displayRun.startedAt)}`}
                    </span>
                  </div>
                </div>

                <div className="pl-monitor-grid">
                  {/* 左栏：步骤进度（多步才展开时间线）+ 等高自适应决策日志 */}
                  <section className="pl-monitor-left" aria-label="任务步骤与日志">
                    {displayRun.steps && displayRun.steps.length > 1 ? (
                      <div>
                        <div className="pl-between" style={{ marginBottom: 6 }}>
                          <strong style={{ fontSize: 13 }}>
                            {displayRun.kind === "active" ? "实时步骤进度" : "任务步骤结果"}
                          </strong>
                          <span className="text-muted" style={{ fontSize: 12 }}>
                            {summarizeRunStep(displayRun)}
                          </span>
                        </div>
                        <div className="pl-step-timeline">
                          {displayRun.steps.map((step) => {
                            const meta = stepStatusMeta(step.status);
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
                          <Badge tone={stepStatusMeta(displayRun.steps[0].status).tone}>
                            {stepStatusMeta(displayRun.steps[0].status).label}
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
                            {displayRun.kind === "active" ? "实时决策日志" : "本次任务日志"}
                          </strong>
                          <FilterChip
                            active={onlyCurrentRunLogs}
                            onClick={() => setOnlyCurrentRunLogs((v) => !v)}
                          >
                            仅看本任务
                          </FilterChip>
                          <select
                            className="pl-select"
                            aria-label="日志级别筛选"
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
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <Button size="sm" onClick={() => void handleCopyDiagnosticLogs()}>
                          <ClipboardCopy size={13} /> 复制诊断日志
                        </Button>
                      </div>
                      <LiveLogViewer
                        logs={filteredLogs}
                        showDetails={logLevelFilter === "debug"}
                        hideRedundantScriptTag={onlyCurrentRunLogs}
                        fillHeight
                        minHeight={280}
                        maxHeight="58dvh"
                        ariaLabel="监视舱实时日志"
                        emptyText={
                          displayRun.kind === "active"
                            ? "等待新日志流入…"
                            : "本次运行暂无可展示的决策日志"
                        }
                      />
                    </div>
                  </section>

                  {/* 右栏：设备实时投屏与共享操控台（与工作台保持一致的卡片头部与画面容器） */}
                  <section className="pl-monitor-stage-card" aria-label="设备实时画面">
                    <header className="pl-stage-header">
                      <div className="pl-stage-identity">
                        <strong className="pl-stage-title">
                          {selectedDevice?.name ?? activeDeviceId ?? "设备实时画面"}
                        </strong>
                        <Badge tone={streamStatus === "已连接" ? "success" : "amber"}>
                          {activePlatform === "ios" && iosCastMode === "off"
                            ? "iOS 投屏已关闭"
                            : streamStatus}
                        </Badge>
                        {activePlatform === "android" &&
                          screenSummary &&
                          screenSummary.screenOn !== null && (
                            <Badge tone={screenSummary.screenOn === false ? "success" : "neutral"}>
                              {screenSummary.screenOn === false ? "物理屏已熄" : "物理屏点亮"}
                              {screenSummary.guardEnabled ? " · 看护中" : ""}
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
                                ? "已手动锁屏"
                                : "已锁屏"
                              : "已解锁"}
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
