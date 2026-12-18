import { type AppConfig, DEFAULT_HEADLESS_POOL_ID, type LogEvent } from "@pilot/contracts";
import {
  Activity,
  CheckCircle2,
  ClipboardCopy,
  Hand,
  History,
  Smartphone,
  Square,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../../lib/api/client.js";
import type {
  ActiveRunItem,
  ActiveRunStepItem,
  IosSwiptStatePayload,
  RunSummaryItem,
} from "../../lib/api/types.js";
import { type TranslateFn, useI18n } from "../../lib/i18n/index.js";
import { useLiveLogs } from "../../lib/logs-context.js";
import { useAppStore } from "../../lib/store.js";
import { DeviceBatteryIcon, useDeviceBattery } from "../device/DeviceBatteryIcon.js";
import { DeviceScreenConsole } from "../device/DeviceScreenConsole.js";
import {
  LiveLogViewer,
  LOG_LEVEL_FILTER_OPTIONS,
  matchesLogLevelFilter,
  useLogLevelFilter,
} from "../logs/LiveLogViewer.js";
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  FilterChip,
  useDialogLayer,
  useSheetSwipeDismiss,
} from "../ui/index.js";
import { ExecutionQueuePanel } from "./ExecutionQueuePanel.js";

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
  const { liveLogs, getLogsForRun, clearLiveLogs } = useLiveLogs();
  const {
    status,
    isHeadlessMode,
    queuedRuns,
    activeInterventions,
    devices,
    activeDeviceId: storeActiveDeviceId,
    navigate,
    monitorOpen,
    monitorRunId,
    openMonitor,
    closeMonitor,
    pushToast,
    refreshStatus,
  } = useAppStore();

  const activeRuns = status?.activeRuns ?? [];
  const dockDialogRef = useRef<HTMLDialogElement | null>(null);
  const [pinnedRunId, setPinnedRunId] = useState<string | null>(null);
  const [lastActiveRun, setLastActiveRun] = useState<ActiveRunItem | null>(null);
  const [finishedRun, setFinishedRun] = useState<RunSummaryItem | null>(null);
  const [missingRunId, setMissingRunId] = useState<string | null>(null);
  const [historyResolved, setHistoryResolved] = useState(false);
  const [persistedLogs, setPersistedLogs] = useState<LogEvent[]>([]);
  const [appConfig, setAppConfig] = useState<AppConfig | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [onlyCurrentRunLogs, setOnlyCurrentRunLogs] = useState(true);
  const [logLevelFilter, setLogLevelFilter] = useLogLevelFilter();
  const [streamStatus, setStreamStatus] = useState<string | null>(null);
  const [iosPowerState, setIosPowerState] = useState<IosSwiptStatePayload | null>(null);
  const [stoppingRunId, setStoppingRunId] = useState<string | null>(null);
  const [confirmStopRun, setConfirmStopRun] = useState<{ runId: string; label: string } | null>(
    null,
  );
  const [interventionBusy, setInterventionBusy] = useState(false);
  const [wasMonitorOpen, setWasMonitorOpen] = useState(false);

  // 关闭实时监视舱时清空固定目标；无运行中任务时同步清空日志与现场状态，避免下次运行其他脚本时闪现上次日志
  useEffect(() => {
    if (monitorOpen) {
      setWasMonitorOpen(true);
      return;
    }
    if (wasMonitorOpen) {
      setWasMonitorOpen(false);
      setPinnedRunId(null);
      setLastActiveRun(null);
      setMissingRunId(null);
      setHistoryResolved(false);
      if (activeRuns.length === 0) {
        setFinishedRun(null);
        setPersistedLogs([]);
        clearLiveLogs();
      }
    }
  }, [monitorOpen, wasMonitorOpen, activeRuns.length, clearLiveLogs]);

  useEffect(() => {
    if (monitorRunId) {
      setPinnedRunId(monitorRunId);
      setMissingRunId(null);
      setLastActiveRun((prev) => (prev && prev.runId === monitorRunId ? prev : null));
    }
  }, [monitorRunId]);

  const requestedRunId = monitorRunId ?? pinnedRunId;

  const selectedActiveRun: ActiveRunItem | null = useMemo(() => {
    if (requestedRunId) {
      return activeRuns.find((r) => r.runId === requestedRunId) ?? null;
    }
    if (activeRuns.length === 0) return null;
    if (storeActiveDeviceId) {
      const forSelectedDevice = activeRuns.find(
        (r) => r.targetKind === "device" && r.targetId === storeActiveDeviceId,
      );
      if (forSelectedDevice) return forSelectedDevice;
    }
    return activeRuns[0] ?? null;
  }, [activeRuns, requestedRunId, storeActiveDeviceId]);

  // 当有新活动任务被选中时锁定 pinnedRunId，并在任务结束后保留快照，避免切换空窗闪现物理设备投屏
  useEffect(() => {
    if (selectedActiveRun) {
      setPinnedRunId(selectedActiveRun.runId);
      setLastActiveRun(selectedActiveRun);
      setFinishedRun(null);
      setMissingRunId(null);
      setPersistedLogs([]);
    }
  }, [selectedActiveRun]);

  const hasScopedDevice = useMemo(
    () => Boolean(storeActiveDeviceId && devices.some((d) => d.deviceId === storeActiveDeviceId)),
    [storeActiveDeviceId, devices],
  );

  useEffect(() => {
    if (!monitorOpen || selectedActiveRun) return;
    let cancelled = false;
    const loadRunAndLogs = async () => {
      try {
        if (requestedRunId) {
          let matched: RunSummaryItem | null = null;
          try {
            const res = await api.getRun(requestedRunId);
            if (res?.item) {
              matched = res.item;
            } else {
              const listRes = await api.listRuns(15);
              matched = listRes.items.find((r) => r.runId === requestedRunId) ?? null;
            }
          } catch (err) {
            if (err instanceof ApiError && err.status === 404) {
              matched = null;
            } else {
              throw err;
            }
          }
          if (cancelled) return;
          setFinishedRun(matched);
          setLastActiveRun(null);
          setHistoryResolved(true);
          if (!matched) {
            setPersistedLogs([]);
            setMissingRunId(requestedRunId);
            return;
          }
          setMissingRunId(null);
          const logsRes = await api
            .queryLogs({ runId: matched.runId, limit: 200, tail: true, includeDebug: true })
            .catch(() => ({ items: [] as LogEvent[] }));
          if (!cancelled) {
            setPersistedLogs(logsRes.items);
          }
          return;
        }

        const res = hasScopedDevice
          ? await api.listRuns(15, storeActiveDeviceId, "device")
          : await api.listRuns(15);
        if (cancelled) return;
        const matched = res.items[0] ?? null;
        setFinishedRun(matched);
        setLastActiveRun(null);
        setHistoryResolved(true);
        setMissingRunId(null);
        if (!matched) {
          setPersistedLogs([]);
          return;
        }
        setPinnedRunId(matched.runId);
        const logsRes = await api
          .queryLogs({ runId: matched.runId, limit: 200, tail: true, includeDebug: true })
          .catch(() => ({ items: [] as LogEvent[] }));
        if (!cancelled) {
          setPersistedLogs(logsRes.items);
        }
      } catch {
        if (!cancelled) {
          setHistoryResolved(true);
        }
      }
    };
    void loadRunAndLogs();
    return () => {
      cancelled = true;
    };
  }, [monitorOpen, selectedActiveRun, requestedRunId, storeActiveDeviceId, hasScopedDevice]);

  const displayRun = useMemo(() => {
    if (selectedActiveRun) {
      return {
        kind: "active" as const,
        runId: selectedActiveRun.runId,
        targetKind: selectedActiveRun.targetKind,
        targetId: selectedActiveRun.targetId,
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
        targetKind: finishedRun.targetKind,
        targetId: finishedRun.targetId,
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
    if (
      lastActiveRun &&
      !missingRunId &&
      (!requestedRunId || lastActiveRun.runId === requestedRunId)
    ) {
      return {
        kind: "active" as const,
        runId: lastActiveRun.runId,
        targetKind: lastActiveRun.targetKind,
        targetId: lastActiveRun.targetId,
        runKind: lastActiveRun.runKind,
        label: lastActiveRun.label,
        dryRun: lastActiveRun.dryRun,
        startedAt: lastActiveRun.startedAt,
        finishedAt: undefined,
        status: "running" as const,
        currentStepIndex: lastActiveRun.currentStepIndex,
        steps: lastActiveRun.steps ?? [],
      };
    }
    return null;
  }, [selectedActiveRun, finishedRun, lastActiveRun, missingRunId, requestedRunId]);

  const isHeadlessDisplay = Boolean(
    displayRun && (displayRun.targetKind === "headless" || !displayRun.targetId),
  );
  const hideDeviceStage = isHeadlessMode || isHeadlessDisplay;

  const displayIntervention = useMemo(
    () =>
      displayRun?.kind === "active"
        ? (activeInterventions.find(
            (it) => it.runId === displayRun.runId && it.status === "waiting",
          ) ?? null)
        : null,
    [activeInterventions, displayRun],
  );

  const handleResolveIntervention = useCallback(
    async (action: "continue" | "abort") => {
      if (!displayIntervention || interventionBusy) return;
      setInterventionBusy(true);
      try {
        await api.resumeHumanIntervention(displayIntervention.runId, action);
        pushToast(
          action === "continue"
            ? t("devices.console.interventionResumed")
            : t("devices.console.interventionAborted"),
          { tone: action === "continue" ? "success" : "info" },
        );
        await refreshStatus();
      } catch (err) {
        pushToast(t("devices.console.actionFailed"), {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setInterventionBusy(false);
      }
    },
    [displayIntervention, interventionBusy, pushToast, refreshStatus, t],
  );

  const awaitingRunLookup = Boolean(
    monitorOpen && !displayRun && !missingRunId && (Boolean(requestedRunId) || !historyResolved),
  );

  const idleSelectedDevice = useMemo(() => {
    if (displayRun || awaitingRunLookup || isHeadlessMode || !storeActiveDeviceId) return null;
    return devices.find((d) => d.deviceId === storeActiveDeviceId) ?? null;
  }, [displayRun, awaitingRunLookup, isHeadlessMode, storeActiveDeviceId, devices]);

  const selectedDevice = useMemo(() => {
    if (displayRun?.targetKind === "device" && displayRun.targetId) {
      return devices.find((d) => d.deviceId === displayRun.targetId) ?? null;
    }
    return idleSelectedDevice;
  }, [devices, displayRun, idleSelectedDevice]);

  const activeDeviceId = hideDeviceStage
    ? null
    : displayRun?.targetKind === "device"
      ? displayRun.targetId || null
      : (idleSelectedDevice?.deviceId ?? null);
  const activePlatform = selectedDevice?.platform ?? "android";

  useEffect(() => {
    setIosPowerState(null);
    if (!activeDeviceId) {
      setStreamStatus(null);
    }
  }, [activeDeviceId]);

  const battery = useDeviceBattery(
    activeDeviceId ?? null,
    Boolean(
      monitorOpen &&
        activeDeviceId &&
        activePlatform === "android" &&
        selectedDevice?.enabled !== false &&
        selectedDevice?.connectionStatus !== "error",
    ),
  );
  const iosCastMode =
    appConfig?.iosCast?.mode === "off"
      ? "off"
      : appConfig?.iosCast?.mode === "realtime"
        ? "realtime"
        : "poll";
  const iosAutoUnlock = appConfig?.iosCast?.autoUnlock !== false;

  // 刷新计时器：当监视舱处于运行态时每秒更新耗时显示
  useEffect(() => {
    if (!monitorOpen || !selectedActiveRun) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [monitorOpen, selectedActiveRun]);

  // 接入全局弹窗层级栈，统一管理 body 滚动锁、栈顶 Esc 关闭与焦点循环
  useDialogLayer(monitorOpen, dockDialogRef, closeMonitor);
  useSheetSwipeDismiss(dockDialogRef, closeMonitor, monitorOpen);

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
    const scopedLiveLogs =
      onlyCurrentRunLogs && displayRun ? getLogsForRun(displayRun.runId) : liveLogs;
    const basePool: LogEvent[] =
      !selectedActiveRun && persistedLogs.length > 0
        ? persistedLogs
        : (() => {
            if (persistedLogs.length === 0) return scopedLiveLogs;
            const seen = new Set<string>();
            const merged: LogEvent[] = [];
            for (const item of [...persistedLogs, ...scopedLiveLogs]) {
              const key =
                item.seq !== undefined
                  ? `seq:${item.seq}`
                  : `${item.ts}:${item.kind}:${item.message}`;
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
    return rows.slice(-200);
  }, [
    liveLogs,
    getLogsForRun,
    persistedLogs,
    selectedActiveRun,
    onlyCurrentRunLogs,
    logLevelFilter,
    displayRun,
  ]);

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
        includeDebug: logLevelFilter === "debug",
        evidence: true,
        limit: 200,
      });
      const stepSummary = summarizeRunStep(displayRun, t);
      const targetLabel = isHeadlessDisplay
        ? displayRun.targetId || DEFAULT_HEADLESS_POOL_ID
        : displayRun.targetId;
      const header = `# Pilotlight Run Diagnostic\nrunId: ${displayRun.runId}\ntarget: ${targetLabel}\nlabel: ${displayRun.label}\nstatus: ${displayRun.status}\nstep: ${stepSummary}\n\n`;
      await navigator.clipboard.writeText(header + text);
      pushToast(t("monitor.diagCopied"), { tone: "success" });
    } catch (err) {
      pushToast(t("monitor.copyFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }, [displayRun, isHeadlessDisplay, logLevelFilter, pushToast, t]);

  const resolvedStreamStatus = streamStatus ?? t("monitor.statusConnecting");
  const isStreamConnected = resolvedStreamStatus === t("monitor.statusConnected");

  if (!monitorOpen) return null;

  return (
    <>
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
            ref={dockDialogRef}
            open
            tabIndex={-1}
            aria-modal="true"
            className="pl-modal pl-monitor-modal"
            aria-label={t("monitor.liveMonitor")}
            style={{ position: "relative", margin: 0, color: "inherit", outline: "none" }}
          >
            <header className="pl-monitor-header">
              <div className="pl-row pl-gap-2">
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
              <div className="pl-row pl-gap-1-5">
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
              missingRunId ? (
                <EmptyState
                  title={t("monitor.notFoundTitle")}
                  detail={t("monitor.notFoundDetail", { runId: missingRunId })}
                  action={
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => {
                        setPinnedRunId(null);
                        setMissingRunId(null);
                        openMonitor();
                      }}
                    >
                      {activeRuns.length > 0
                        ? t("monitor.switchToActiveRun")
                        : t("monitor.viewLatestRun")}
                    </Button>
                  }
                />
              ) : idleSelectedDevice ? (
                <div className="pl-monitor-grid">
                  <section className="pl-monitor-left" aria-label={t("monitor.leftPaneAria")}>
                    <EmptyState title={t("monitor.emptyTitle")} detail={t("monitor.emptyDetail")} />
                  </section>
                  <section className="pl-monitor-stage-card" aria-label={t("monitor.stageAria")}>
                    <header className="pl-stage-header">
                      <div className="pl-stage-identity">
                        <strong className="pl-stage-title">{idleSelectedDevice.name}</strong>
                        {battery?.level !== null && battery?.level !== undefined && (
                          <DeviceBatteryIcon level={battery.level} charging={battery.charging} />
                        )}
                        <Badge tone={isStreamConnected ? "success" : "amber"}>
                          {activePlatform === "ios" && iosCastMode === "off"
                            ? t("monitor.iosCastOff")
                            : resolvedStreamStatus}
                        </Badge>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          closeMonitor();
                          navigate("devices", idleSelectedDevice.deviceId);
                        }}
                      >
                        <Smartphone size={12} /> {t("monitor.openWorkbench")}
                      </Button>
                    </header>
                    <DeviceScreenConsole
                      deviceId={idleSelectedDevice.deviceId}
                      platform={activePlatform}
                      active={monitorOpen}
                      variant="dock"
                      iosCastMode={iosCastMode}
                      iosAutoUnlock={iosAutoUnlock}
                      hasActiveRun={false}
                      stageClassName="pl-screen-stage pl-monitor-screen-stage"
                      onStatusChange={setStreamStatus}
                      onIosPowerChange={setIosPowerState}
                      onOpenSettings={() => {
                        closeMonitor();
                        navigate("settings", "casting");
                      }}
                      onNotify={pushToast}
                    />
                  </section>
                </div>
              ) : (
                <EmptyState
                  title={t("monitor.emptyTitle")}
                  detail={
                    isHeadlessMode ? t("monitor.emptyDetailHeadless") : t("monitor.emptyDetail")
                  }
                />
              )
            ) : (
              <>
                {activeRuns.length > 1 && (
                  <div
                    className="pl-monitor-run-tabs"
                    role="tablist"
                    aria-label={t("monitor.liveMonitor")}
                  >
                    {activeRuns.map((run) => {
                      const isHeadlessTab = run.targetKind === "headless" || !run.targetId;
                      const targetLabel = isHeadlessTab
                        ? t("schedules.headlessBadge")
                        : (devices.find((d) => d.deviceId === run.targetId)?.name ?? run.targetId);
                      const fullTabLabel = `${targetLabel} · ${run.label}`;
                      const isSelected = run.runId === displayRun.runId;
                      return (
                        <button
                          key={run.runId}
                          type="button"
                          role="tab"
                          aria-selected={isSelected}
                          className="pl-monitor-run-tab"
                          data-active={isSelected || undefined}
                          title={fullTabLabel}
                          onClick={() => openMonitor(run.runId)}
                        >
                          <span className="pl-monitor-run-tab-dot" aria-hidden="true" />
                          <span className="pl-monitor-run-tab-target">{targetLabel}</span>
                          {isHeadlessTab && (
                            <>
                              <span className="pl-monitor-run-tab-sep" aria-hidden="true">
                                ·
                              </span>
                              <span className="pl-monitor-run-tab-label">{run.label}</span>
                            </>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="pl-monitor-runbar">
                  <div className="pl-monitor-runbar-main">
                    <Badge tone={runOutcomeMeta(displayRun.status, t).tone}>
                      {runOutcomeMeta(displayRun.status, t).label}
                    </Badge>
                    <Badge tone="info">{formatRunKind(displayRun.runKind, t)}</Badge>
                    {isHeadlessDisplay && <Badge tone="info">{t("schedules.headlessBadge")}</Badge>}
                    {displayRun.dryRun && <Badge tone="warn">{t("monitor.dryRunTag")}</Badge>}
                    <strong className="pl-monitor-runbar-label" title={displayRun.label}>
                      {displayRun.label}
                    </strong>
                  </div>
                  <div className="pl-monitor-runbar-meta">
                    {hideDeviceStage && (
                      <>
                        <span className="mono">
                          {isHeadlessDisplay
                            ? t("schedules.headlessBadge")
                            : (selectedDevice?.name ?? displayRun.targetId)}
                        </span>
                        <span>·</span>
                      </>
                    )}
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
                    {displayRun.kind === "active" ? (
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={stoppingRunId === displayRun.runId}
                        onClick={() =>
                          setConfirmStopRun({ runId: displayRun.runId, label: displayRun.label })
                        }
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
                    )}
                  </div>
                </div>

                <div
                  className="pl-monitor-grid"
                  style={hideDeviceStage ? { gridTemplateColumns: "1fr" } : undefined}
                >
                  {/* 左栏：人工接管（无设备或当前任务等待干预）+ 步骤进度 + 等高自适应决策日志 */}
                  <section className="pl-monitor-left" aria-label={t("monitor.leftPaneAria")}>
                    {displayIntervention && hideDeviceStage && (
                      <div className="pl-human-banner" role="alert">
                        <div className="pl-between pl-gap-2 pl-flex-wrap">
                          <div className="pl-row pl-gap-1-5">
                            <Hand size={14} />
                            <strong>
                              {displayIntervention.title || t("devices.console.humanTitleFallback")}
                            </strong>
                            <Badge tone="warn" dot pulse>
                              {t("devices.console.humanRemaining", {
                                time: formatElapsed(nowMs, displayIntervention.expiresAt),
                              })}
                            </Badge>
                          </div>
                        </div>
                        <div className="pl-human-banner-msg">{displayIntervention.message}</div>
                        <div className="pl-row pl-gap-1-5 pl-flex-wrap">
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={interventionBusy}
                            onClick={() => void handleResolveIntervention("continue")}
                          >
                            <CheckCircle2 size={13} /> {t("devices.console.humanContinue")}
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={interventionBusy}
                            onClick={() => void handleResolveIntervention("abort")}
                          >
                            <XCircle size={13} /> {t("devices.console.humanAbort")}
                          </Button>
                        </div>
                      </div>
                    )}
                    {displayRun.steps && displayRun.steps.length > 1 ? (
                      <div>
                        <div className="pl-between pl-mb-1-5">
                          <strong className="pl-text-sm">
                            {displayRun.kind === "active"
                              ? t("monitor.liveStepsTitle")
                              : t("monitor.finishedStepsTitle")}
                          </strong>
                          <span className="text-muted pl-text-xs">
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
                                <div className="pl-min-w-0">
                                  <div className="pl-row pl-gap-1-5">
                                    <span className="text-muted mono pl-text-2xs">
                                      #{step.index + 1}
                                    </span>
                                    <strong className="pl-text-sm">{step.label}</strong>
                                  </div>
                                  {(step.reason || step.error) && (
                                    <div className="text-muted pl-text-2xs">
                                      {step.error ?? step.reason}
                                    </div>
                                  )}
                                </div>
                                <div className="pl-row pl-shrink-0">
                                  {step.durationMs !== undefined && (
                                    <span className="text-muted mono pl-text-2xs">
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
                          <span className="pl-font-medium">{displayRun.steps[0].label}</span>
                          <span className="text-muted pl-min-w-0 pl-flex-1">
                            {displayRun.steps[0].error ?? displayRun.steps[0].reason}
                          </span>
                          <Badge tone={stepStatusMeta(displayRun.steps[0].status, t).tone}>
                            {stepStatusMeta(displayRun.steps[0].status, t).label}
                          </Badge>
                        </div>
                      )
                    )}

                    {isHeadlessDisplay ? (
                      <ExecutionQueuePanel
                        targetKind="headless"
                        targetId={displayRun.targetId || DEFAULT_HEADLESS_POOL_ID}
                        targetName={t("schedules.headlessBadge")}
                        compact
                        collapsible
                      />
                    ) : (
                      !isHeadlessMode &&
                      activeDeviceId && (
                        <ExecutionQueuePanel
                          targetKind="device"
                          targetId={activeDeviceId}
                          targetName={selectedDevice?.name}
                          compact
                          collapsible
                        />
                      )
                    )}

                    <div className="pl-monitor-logs-wrap">
                      <div className="pl-monitor-log-bar">
                        <div className="pl-row pl-flex-wrap pl-gap-1-5">
                          <strong className="pl-text-sm">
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
                          <fieldset
                            className="pl-log-level-seg"
                            aria-label={t("monitor.logFilterAria")}
                          >
                            {LOG_LEVEL_FILTER_OPTIONS.map((opt) => {
                              const active = logLevelFilter === opt.value;
                              const label =
                                hideDeviceStage && opt.value === "debug"
                                  ? t("logs.filter.debugHeadless")
                                  : t(opt.labelKey);
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  className="pl-log-level-seg-btn"
                                  aria-pressed={active}
                                  data-active={active || undefined}
                                  onClick={() => setLogLevelFilter(opt.value)}
                                >
                                  {label}
                                </button>
                              );
                            })}
                          </fieldset>
                        </div>
                        <Button size="sm" onClick={() => void handleCopyDiagnosticLogs()}>
                          <ClipboardCopy size={13} /> {t("history.copyDiagLogs")}
                        </Button>
                      </div>
                      <LiveLogViewer
                        logs={filteredLogs}
                        steps={displayRun?.steps}
                        fillHeight
                        minHeight={280}
                        maxHeight="none"
                        ariaLabel={t("monitor.dockLogsAria")}
                        emptyText={
                          displayRun.kind === "active"
                            ? t("monitor.waitingLogs")
                            : t("monitor.noRunLogs")
                        }
                      />
                    </div>
                  </section>

                  {/* 右栏：设备实时投屏与共享操控台（headless 模式或无设备任务不渲染物理投屏） */}
                  {!hideDeviceStage && (
                    <section className="pl-monitor-stage-card" aria-label={t("monitor.stageAria")}>
                      <header className="pl-stage-header">
                        <div className="pl-stage-identity">
                          <strong className="pl-stage-title">
                            {selectedDevice?.name ?? activeDeviceId ?? t("monitor.stageAria")}
                          </strong>
                          {battery?.level !== null && battery?.level !== undefined && (
                            <DeviceBatteryIcon level={battery.level} charging={battery.charging} />
                          )}
                          <Badge tone={isStreamConnected ? "success" : "amber"}>
                            {activePlatform === "ios" && iosCastMode === "off"
                              ? t("monitor.iosCastOff")
                              : resolvedStreamStatus}
                          </Badge>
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
                        onIosPowerChange={setIosPowerState}
                        onOpenSettings={() => {
                          closeMonitor();
                          navigate("settings", "casting");
                        }}
                        onNotify={pushToast}
                      />
                    </section>
                  )}
                </div>
              </>
            )}
          </dialog>
        </div>
      )}
      <ConfirmDialog
        open={Boolean(confirmStopRun)}
        title={t("common.confirmStopRunTitle")}
        message={t("common.confirmStopRunMsg", { label: confirmStopRun?.label ?? "" })}
        danger
        confirmLabel={t("common.confirmStopRunBtn")}
        onConfirm={() => {
          const target = confirmStopRun;
          setConfirmStopRun(null);
          if (target) void handleStopRun(target.runId);
        }}
        onClose={() => setConfirmStopRun(null)}
      />
    </>
  );
}
