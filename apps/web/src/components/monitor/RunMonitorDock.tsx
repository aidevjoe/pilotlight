import { type AppConfig, DEFAULT_HEADLESS_POOL_ID, type LogEvent } from "@pilot/contracts";
import {
  Activity,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ClipboardCopy,
  ExternalLink,
  Hand,
  History,
  Play,
  ScrollText,
  Smartphone,
  Square,
  X,
  XCircle,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../../lib/api/client.js";
import type {
  ActiveRunItem,
  ActiveRunStepItem,
  IosSwiptStatePayload,
  RunSummaryItem,
} from "../../lib/api/types.js";
import { type TranslateFn, useI18n } from "../../lib/i18n/index.js";
import { useLiveLogs } from "../../lib/logs-context.js";
import { useWakeLock } from "../../lib/pwa.js";
import { useAppStore } from "../../lib/store.js";
import { LiveText } from "../../lib/timers.js";
import { DeviceBatteryIcon, useDeviceBattery } from "../device/DeviceBatteryIcon.js";
import { DeviceScreenConsole } from "../device/DeviceScreenConsole.js";
import type { RunDetailDrawerTab } from "../history/RunDetailDrawer.js";
import { canRerunRunSummary, rerunRunSummary } from "../history/runRerun.js";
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
  Modal,
  Popover,
  PopoverMenuDivider,
  PopoverMenuItem,
  Tabs,
} from "../ui/index.js";
import { ExecutionQueuePanel } from "./ExecutionQueuePanel.js";

const RunDetailDrawer = lazy(() =>
  import("../history/RunDetailDrawer.js").then((m) => ({ default: m.RunDetailDrawer })),
);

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

type MobileMonitorTab = "stage" | "logs";

function getStepProgressInfo(run: {
  label: string;
  currentStepIndex?: number;
  steps?: Array<Pick<ActiveRunStepItem, "status" | "label">>;
}): {
  pos: number;
  total: number;
  activeStep?: Pick<ActiveRunStepItem, "status" | "label">;
} | null {
  if (!run.steps || run.steps.length === 0) return null;
  const idx =
    run.currentStepIndex !== undefined && run.currentStepIndex >= 0
      ? run.currentStepIndex
      : run.steps.findIndex((s) => s.status === "running");
  const activeStep = idx >= 0 ? run.steps[idx] : run.steps[run.steps.length - 1];
  const doneCount = run.steps.filter(
    (s) => s.status === "success" || s.status === "failed" || s.status === "skipped",
  ).length;
  const pos = idx >= 0 ? idx + 1 : Math.min(run.steps.length, doneCount || run.steps.length);
  return { pos, total: run.steps.length, activeStep };
}

function summarizeRunStep(
  run: {
    label: string;
    currentStepIndex?: number;
    steps?: Array<Pick<ActiveRunStepItem, "status" | "label">>;
  },
  t: TranslateFn,
): string {
  const info = getStepProgressInfo(run);
  if (info) {
    return t("monitor.stepProgress", {
      pos: info.pos,
      total: info.total,
      label: info.activeStep?.label ?? run.label,
    });
  }
  return run.label;
}

export function RunMonitorDock() {
  const { t } = useI18n();
  const { getAllLiveLogs, getLogsForRun, clearLiveLogs } = useLiveLogs();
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
  useWakeLock(monitorOpen && activeRuns.length > 0);
  const [pinnedRunId, setPinnedRunId] = useState<string | null>(null);
  const [lastActiveRun, setLastActiveRun] = useState<ActiveRunItem | null>(null);
  const [finishedRun, setFinishedRun] = useState<RunSummaryItem | null>(null);
  const [missingRunId, setMissingRunId] = useState<string | null>(null);
  const [historyResolved, setHistoryResolved] = useState(false);
  const [persistedLogs, setPersistedLogs] = useState<LogEvent[]>([]);
  const [appConfig, setAppConfig] = useState<AppConfig | null>(null);
  const [onlyCurrentRunLogs, setOnlyCurrentRunLogs] = useState(true);
  const [logLevelFilter, setLogLevelFilter] = useLogLevelFilter();
  const [logLevelMenuOpen, setLogLevelMenuOpen] = useState(false);
  const logLevelMenuRef = useRef<HTMLDivElement | null>(null);
  const [logsCopied, setLogsCopied] = useState(false);
  const logsCopiedTimerRef = useRef<number | null>(null);
  const [streamStatus, setStreamStatus] = useState<string | null>(null);
  const [iosPowerState, setIosPowerState] = useState<IosSwiptStatePayload | null>(null);
  const [stoppingRunId, setStoppingRunId] = useState<string | null>(null);
  const [rerunning, setRerunning] = useState(false);
  const [detailDrawerTab, setDetailDrawerTab] = useState<RunDetailDrawerTab | null>(null);
  const [confirmStopRun, setConfirmStopRun] = useState<{ runId: string; label: string } | null>(
    null,
  );
  const [interventionBusy, setInterventionBusy] = useState(false);
  const [wasMonitorOpen, setWasMonitorOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<MobileMonitorTab>("stage");
  const [stepsExpandedMobile, setStepsExpandedMobile] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 1023px)").matches
      : false,
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia("(max-width: 1023px)");
    const onChange = (e: MediaQueryListEvent) => setIsMobileViewport(e.matches);
    setIsMobileViewport(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  // 关闭实时监视舱时清空固定目标；每次重新打开默认回到「实时画面」Tab；无运行中任务时同步清空日志与现场状态
  useEffect(() => {
    if (monitorOpen) {
      if (!wasMonitorOpen) {
        setMobileTab("stage");
        setStepsExpandedMobile(false);
      }
      setWasMonitorOpen(true);
      return;
    }
    if (wasMonitorOpen) {
      setWasMonitorOpen(false);
      setPinnedRunId(null);
      setLastActiveRun(null);
      setMissingRunId(null);
      setHistoryResolved(false);
      setStepsExpandedMobile(false);
      setLogLevelMenuOpen(false);
      setLogsCopied(false);
      setDetailDrawerTab(null);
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

  const baseLogPool = useMemo(() => {
    const scopedLiveLogs =
      onlyCurrentRunLogs && displayRun ? getLogsForRun(displayRun.runId) : getAllLiveLogs();
    if (!selectedActiveRun && persistedLogs.length > 0) {
      return persistedLogs;
    }
    if (persistedLogs.length === 0) return scopedLiveLogs;
    const seen = new Set<string>();
    const merged: LogEvent[] = [];
    for (const item of [...persistedLogs, ...scopedLiveLogs]) {
      const key =
        item.seq !== undefined ? `seq:${item.seq}` : `${item.ts}:${item.kind}:${item.message}`;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(item);
      }
    }
    return merged;
  }, [
    getAllLiveLogs,
    getLogsForRun,
    persistedLogs,
    selectedActiveRun,
    onlyCurrentRunLogs,
    displayRun,
  ]);

  const filteredLogs = useMemo(() => {
    let rows: LogEvent[] = baseLogPool.filter((evt) => matchesLogLevelFilter(evt, logLevelFilter));
    if (onlyCurrentRunLogs && displayRun) {
      rows = rows.filter((evt) => evt.runId === displayRun.runId);
    }
    return rows.slice(-200);
  }, [baseLogPool, onlyCurrentRunLogs, logLevelFilter, displayRun]);

  const currentRunLogs = useMemo(() => {
    if (!displayRun) return [];
    const scoped = getLogsForRun(displayRun.runId);
    if (!selectedActiveRun && persistedLogs.length > 0) return persistedLogs;
    if (persistedLogs.length === 0) return scoped;
    const seen = new Set<string>();
    const merged: LogEvent[] = [];
    for (const item of [...persistedLogs, ...scoped]) {
      if (item.runId && item.runId !== displayRun.runId) continue;
      const key =
        item.seq !== undefined ? `seq:${item.seq}` : `${item.ts}:${item.kind}:${item.message}`;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(item);
      }
    }
    return merged;
  }, [displayRun, getLogsForRun, persistedLogs, selectedActiveRun]);

  const hasIssueLog = useMemo(
    () => currentRunLogs.some((evt) => evt.level === "error" || evt.level === "warn"),
    [currentRunLogs],
  );

  const stepProgressInfo = useMemo(
    () => (displayRun ? getStepProgressInfo(displayRun) : null),
    [displayRun],
  );

  // 移动端「投屏」Tab 底部 1 行实时日志/步骤字幕条数据（优先展示业务/动作/异常日志，跳过非异常 lifecycle 噪音）
  const latestLogTicker = useMemo(() => {
    if (!displayRun) return null;
    let latestEvt: LogEvent | null = null;
    let fallbackNonDebug: LogEvent | null = null;
    for (let i = currentRunLogs.length - 1; i >= 0; i -= 1) {
      const evt = currentRunLogs[i];
      if (!evt || evt.level === "debug") continue;
      if (!fallbackNonDebug) {
        fallbackNonDebug = evt;
      }
      const isAlert = evt.level === "error" || evt.level === "warn";
      if (isAlert || evt.kind !== "lifecycle") {
        latestEvt = evt;
        break;
      }
    }
    if (!latestEvt) {
      latestEvt = fallbackNonDebug ?? currentRunLogs[currentRunLogs.length - 1] ?? null;
    }

    const stepBadge =
      stepProgressInfo && stepProgressInfo.total > 1
        ? `${stepProgressInfo.pos}/${stepProgressInfo.total}`
        : null;

    if (latestEvt) {
      const tone: "danger" | "warn" | "info" | "neutral" =
        latestEvt.level === "error"
          ? "danger"
          : latestEvt.level === "warn"
            ? "warn"
            : displayRun.kind === "active"
              ? "info"
              : "neutral";
      return {
        tone,
        stepBadge,
        text: latestEvt.message || summarizeRunStep(displayRun, t),
      };
    }

    return {
      tone: (displayRun.kind === "active" ? "info" : "neutral") as
        | "danger"
        | "warn"
        | "info"
        | "neutral",
      stepBadge,
      text:
        stepProgressInfo?.activeStep?.label ??
        (displayRun.kind === "active" ? t("monitor.waitingLogs") : t("monitor.noRunLogs")),
    };
  }, [displayRun, currentRunLogs, stepProgressInfo, t]);

  // 切换查看任务时在移动端默认收起多步骤列表并关闭详情抽屉，避免状态残留
  const displayRunId = displayRun?.runId ?? null;
  useEffect(() => {
    if (displayRunId) {
      setStepsExpandedMobile(false);
      setDetailDrawerTab(null);
    }
  }, [displayRunId]);

  const canRerunFinished = Boolean(
    displayRun?.kind === "finished" && canRerunRunSummary(finishedRun, isHeadlessMode),
  );
  const hasFailureReplay = Boolean(
    displayRun?.kind === "finished" && finishedRun?.summary.hasFailureSnapshot && !hideDeviceStage,
  );

  const handleRerunFinished = useCallback(async () => {
    if (!finishedRun || !canRerunFinished || rerunning) return;
    setRerunning(true);
    try {
      const submitted = await rerunRunSummary(finishedRun, t);
      const isQueued = submitted.status === "queued";
      pushToast(
        isQueued
          ? t("history.requeuedToast", { label: finishedRun.label })
          : t("history.reranToast", { label: finishedRun.label }),
        { tone: isQueued ? "info" : "success" },
      );
      if (!isQueued && submitted.runId) {
        setDetailDrawerTab(null);
        openMonitor(submitted.runId);
      }
      await refreshStatus();
    } catch (err) {
      pushToast(t("history.rerunFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRerunning(false);
    }
  }, [finishedRun, canRerunFinished, rerunning, t, pushToast, openMonitor, refreshStatus]);

  const effectiveMobileTab: MobileMonitorTab = hideDeviceStage ? "logs" : mobileTab;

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

  useEffect(() => {
    return () => {
      if (logsCopiedTimerRef.current !== null) {
        window.clearTimeout(logsCopiedTimerRef.current);
      }
    };
  }, []);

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
      setLogsCopied(true);
      if (logsCopiedTimerRef.current !== null) {
        window.clearTimeout(logsCopiedTimerRef.current);
      }
      logsCopiedTimerRef.current = window.setTimeout(() => {
        setLogsCopied(false);
        logsCopiedTimerRef.current = null;
      }, 1400);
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
      <Modal
        open={monitorOpen}
        bare
        className="pl-modal pl-monitor-modal"
        ariaLabel={t("monitor.liveMonitor")}
        backdropAriaLabel={t("monitor.closeBackdropAria")}
        onClose={closeMonitor}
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
            {displayRun &&
              (displayRun.kind === "active" ? (
                <Button
                  size="sm"
                  variant="danger"
                  className="pl-monitor-header-mobile-action"
                  disabled={stoppingRunId === displayRun.runId}
                  onClick={() =>
                    setConfirmStopRun({ runId: displayRun.runId, label: displayRun.label })
                  }
                >
                  <Square size={11} /> {t("monitor.stopRunBtn")}
                </Button>
              ) : (
                <>
                  {hasFailureReplay && (
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      className="pl-monitor-header-mobile-action"
                      title={t("history.openReplay")}
                      aria-label={t("history.openReplay")}
                      onClick={() => setDetailDrawerTab("replay")}
                    >
                      <Camera size={15} />
                    </Button>
                  )}
                  {canRerunFinished && (
                    <Button
                      size="sm"
                      variant="primary"
                      iconOnly
                      className="pl-monitor-header-mobile-action"
                      disabled={rerunning}
                      title={t("history.rerun")}
                      aria-label={t("history.rerun")}
                      onClick={() => void handleRerunFinished()}
                    >
                      <Play size={14} />
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    iconOnly
                    className="pl-monitor-header-mobile-action"
                    title={t("monitor.viewFullHistory")}
                    aria-label={t("monitor.viewFullHistory")}
                    onClick={() => {
                      closeMonitor();
                      navigate("history");
                    }}
                  >
                    <History size={15} />
                  </Button>
                </>
              ))}
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              onClick={closeMonitor}
              title={t("monitor.closeAria")}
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
            <div className="pl-monitor-grid" data-mobile-tab="stage">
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
                    className="pl-monitor-icon-compact-btn"
                    title={t("monitor.openWorkbench")}
                    aria-label={t("monitor.openWorkbench")}
                    onClick={() => {
                      closeMonitor();
                      navigate("devices", idleSelectedDevice.deviceId);
                    }}
                  >
                    <ExternalLink size={13} />{" "}
                    <span className="pl-monitor-btn-label">{t("monitor.openWorkbench")}</span>
                  </Button>
                </header>
                <DeviceScreenConsole
                  deviceId={idleSelectedDevice.deviceId}
                  platform={activePlatform}
                  active={monitorOpen}
                  variant="dock"
                  scrcpyMode={appConfig?.scrcpy?.mode}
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
              detail={isHeadlessMode ? t("monitor.emptyDetailHeadless") : t("monitor.emptyDetail")}
            />
          )
        ) : (
          <>
            {activeRuns.length > 1 && (
              <Tabs
                variant="pills"
                value={displayRun.runId}
                onChange={(runId) => openMonitor(runId)}
                ariaLabel={t("monitor.liveMonitor")}
                items={activeRuns.map((run) => {
                  const isHeadlessTab = run.targetKind === "headless" || !run.targetId;
                  const targetLabel = isHeadlessTab
                    ? t("schedules.headlessBadge")
                    : (devices.find((d) => d.deviceId === run.targetId)?.name ?? run.targetId);
                  return {
                    id: run.runId,
                    title: `${targetLabel} · ${run.label}`,
                    label: (
                      <>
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
                      </>
                    ),
                  };
                })}
              />
            )}

            <div className="pl-monitor-runbar">
              <div className="pl-monitor-runbar-main">
                <Badge tone={runOutcomeMeta(displayRun.status, t).tone}>
                  {runOutcomeMeta(displayRun.status, t).label}
                </Badge>
                <Badge tone="info" className="pl-monitor-kind-badge">
                  {formatRunKind(displayRun.runKind, t)}
                </Badge>
                {isHeadlessDisplay && <Badge tone="info">{t("schedules.headlessBadge")}</Badge>}
                {displayRun.dryRun && <Badge tone="warn">{t("monitor.dryRunTag")}</Badge>}
                <strong className="pl-monitor-runbar-label" title={displayRun.label}>
                  {displayRun.label}
                </strong>
              </div>
              <div className="pl-monitor-runbar-meta">
                {hideDeviceStage && (
                  <>
                    <span className="mono pl-monitor-runbar-target">
                      {isHeadlessDisplay
                        ? t("schedules.headlessBadge")
                        : (selectedDevice?.name ?? displayRun.targetId)}
                    </span>
                    <span className="pl-monitor-runbar-target">·</span>
                  </>
                )}
                <span className="tabular">
                  {displayRun.kind === "active" ? (
                    <LiveText
                      render={(now) =>
                        t("monitor.elapsedRunning", {
                          time: formatElapsed(displayRun.startedAt, now),
                        })
                      }
                    />
                  ) : (
                    t("monitor.elapsedFinished", {
                      time: formatElapsed(
                        displayRun.startedAt,
                        displayRun.finishedAt ?? displayRun.startedAt,
                      ),
                    })
                  )}
                </span>
                {displayRun.kind === "active" ? (
                  <Button
                    size="sm"
                    variant="danger"
                    className="pl-monitor-runbar-action"
                    disabled={stoppingRunId === displayRun.runId}
                    onClick={() =>
                      setConfirmStopRun({ runId: displayRun.runId, label: displayRun.label })
                    }
                  >
                    <Square size={12} /> {t("monitor.stopRunBtn")}
                  </Button>
                ) : (
                  <>
                    {hasFailureReplay && (
                      <Button
                        size="sm"
                        className="pl-monitor-runbar-action"
                        onClick={() => setDetailDrawerTab("replay")}
                      >
                        <Camera size={12} /> {t("history.openReplay")}
                      </Button>
                    )}
                    {canRerunFinished && (
                      <Button
                        size="sm"
                        variant="primary"
                        className="pl-monitor-runbar-action"
                        disabled={rerunning}
                        onClick={() => void handleRerunFinished()}
                      >
                        <Play size={12} />{" "}
                        {rerunning ? t("history.submitting") : t("history.rerun")}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      className="pl-monitor-runbar-action"
                      onClick={() => {
                        closeMonitor();
                        navigate("history");
                      }}
                    >
                      <History size={12} /> {t("monitor.viewFullHistory")}
                    </Button>
                  </>
                )}
              </div>
            </div>

            {/* 移动端人工接管置顶横幅：无论停留在画面还是日志 Tab 均可见 */}
            {isMobileViewport && displayIntervention && (
              <div className="pl-human-banner pl-monitor-mobile-human" role="alert">
                <div className="pl-between pl-gap-2 pl-flex-wrap">
                  <div className="pl-row pl-gap-1-5 pl-min-w-0">
                    <Hand size={14} style={{ color: "var(--status-warn)", flexShrink: 0 }} />
                    <strong className="truncate">
                      {displayIntervention.title || t("devices.console.humanTitleFallback")}
                    </strong>
                    <Badge tone="warn" dot pulse>
                      <LiveText
                        render={(now) =>
                          t("devices.console.humanRemaining", {
                            time: formatElapsed(now, displayIntervention.expiresAt),
                          })
                        }
                      />
                    </Badge>
                  </div>
                </div>
                <div className="pl-human-banner-msg">{displayIntervention.message}</div>
                <div className="pl-row pl-gap-1-5 pl-flex-wrap">
                  {!hideDeviceStage && effectiveMobileTab !== "stage" && (
                    <Button size="sm" onClick={() => setMobileTab("stage")}>
                      <Smartphone size={12} /> {t("monitor.switchToScreen")}
                    </Button>
                  )}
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

            {/* 移动端「实时画面 / 日志与步骤」单屏切换栏 */}
            {!hideDeviceStage && (
              <Tabs<MobileMonitorTab>
                variant="underline"
                className="pl-monitor-mobile-tabs"
                ariaLabel={t("monitor.mobileTabAria")}
                value={effectiveMobileTab}
                onChange={setMobileTab}
                items={[
                  {
                    id: "stage",
                    label: (
                      <>
                        <Smartphone size={13} style={{ flexShrink: 0 }} />
                        <span>{t("monitor.mobileTabStage")}</span>
                        {displayRun.kind === "active" && (
                          <span
                            className="pl-monitor-tab-dot"
                            data-tone={isStreamConnected ? "success" : "amber"}
                            aria-hidden="true"
                          />
                        )}
                      </>
                    ),
                  },
                  {
                    id: "logs",
                    label: (
                      <>
                        <ScrollText size={13} style={{ flexShrink: 0 }} />
                        <span>{t("monitor.mobileTabLogs")}</span>
                        {hasIssueLog && (
                          <span
                            className="pl-monitor-tab-dot"
                            data-tone="danger"
                            aria-hidden="true"
                          />
                        )}
                      </>
                    ),
                  },
                ]}
              />
            )}

            <div
              className="pl-monitor-grid"
              data-mobile-tab={effectiveMobileTab}
              style={hideDeviceStage ? { gridTemplateColumns: "1fr" } : undefined}
            >
              {/* 左栏：人工接管（桌面 headless 态）+ 步骤进度 + 等高自适应决策日志 */}
              <section className="pl-monitor-left" aria-label={t("monitor.leftPaneAria")}>
                {!isMobileViewport && displayIntervention && hideDeviceStage && (
                  <div className="pl-human-banner" role="alert">
                    <div className="pl-between pl-gap-2 pl-flex-wrap">
                      <div className="pl-row pl-gap-1-5">
                        <Hand size={14} />
                        <strong>
                          {displayIntervention.title || t("devices.console.humanTitleFallback")}
                        </strong>
                        <Badge tone="warn" dot pulse>
                          <LiveText
                            render={(now) =>
                              t("devices.console.humanRemaining", {
                                time: formatElapsed(now, displayIntervention.expiresAt),
                              })
                            }
                          />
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
                  <div
                    className="pl-monitor-steps"
                    data-expanded-mobile={stepsExpandedMobile ? "true" : undefined}
                  >
                    <div className="pl-between pl-mb-1-5 pl-monitor-steps-head">
                      <strong className="pl-text-sm">
                        {displayRun.kind === "active"
                          ? t("monitor.liveStepsTitle")
                          : t("monitor.finishedStepsTitle")}
                      </strong>
                      <span className="text-muted pl-text-xs">
                        {summarizeRunStep(displayRun, t)}
                      </span>
                    </div>
                    <Button
                      variant="ghost"
                      className="pl-monitor-steps-toggle"
                      aria-expanded={stepsExpandedMobile}
                      aria-label={t("monitor.toggleStepsAria")}
                      onClick={() => setStepsExpandedMobile((v) => !v)}
                    >
                      <span className="pl-monitor-steps-toggle-text truncate">
                        {summarizeRunStep(displayRun, t)}
                      </span>
                      <span className="pl-row pl-gap-1 pl-shrink-0">
                        {stepProgressInfo?.activeStep && (
                          <Badge tone={stepStatusMeta(stepProgressInfo.activeStep.status, t).tone}>
                            {stepStatusMeta(stepProgressInfo.activeStep.status, t).label}
                          </Badge>
                        )}
                        {stepsExpandedMobile ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                      </span>
                    </Button>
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
                    <strong className="pl-text-sm">
                      {displayRun.kind === "active"
                        ? t("monitor.liveLogsTitle")
                        : t("monitor.runLogsTitle")}
                    </strong>
                    <div className="pl-stage-icon-group">
                      <div className="pl-toolbox-wrap" ref={logLevelMenuRef}>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="pl-stage-pill-select-btn"
                          data-active={logLevelMenuOpen ? "true" : undefined}
                          aria-haspopup="menu"
                          aria-expanded={logLevelMenuOpen}
                          aria-label={t("monitor.logFilterAria")}
                          title={t("monitor.logFilterAria")}
                          onClick={() => setLogLevelMenuOpen((v) => !v)}
                        >
                          <span>
                            {t(
                              hideDeviceStage && logLevelFilter === "debug"
                                ? "logs.filter.debugHeadless"
                                : (LOG_LEVEL_FILTER_OPTIONS.find((o) => o.value === logLevelFilter)
                                    ?.labelKey ?? "logs.filter.standard"),
                            )}
                          </span>
                          <ChevronDown size={12} />
                        </Button>
                        <Popover
                          open={logLevelMenuOpen}
                          onClose={() => setLogLevelMenuOpen(false)}
                          containerRef={logLevelMenuRef}
                          mobileSheetTitle={t("monitor.logFilterAria")}
                          style={{ minWidth: 152 }}
                        >
                          {LOG_LEVEL_FILTER_OPTIONS.map((opt) => {
                            const active = opt.value === logLevelFilter;
                            return (
                              <PopoverMenuItem
                                key={opt.value}
                                role="menuitemradio"
                                active={active}
                                onClick={() => {
                                  setLogLevelFilter(opt.value);
                                  setLogLevelMenuOpen(false);
                                }}
                              >
                                <span className="pl-flex-1">
                                  {hideDeviceStage && opt.value === "debug"
                                    ? t("logs.filter.debugHeadless")
                                    : t(opt.labelKey)}
                                </span>
                                {active && <Check size={13} aria-hidden="true" />}
                              </PopoverMenuItem>
                            );
                          })}
                          <PopoverMenuDivider />
                          <PopoverMenuItem
                            role="menuitemcheckbox"
                            aria-checked={onlyCurrentRunLogs}
                            active={onlyCurrentRunLogs}
                            onClick={() => setOnlyCurrentRunLogs((v) => !v)}
                          >
                            <span className="pl-flex-1">{t("monitor.onlyCurrentRun")}</span>
                            {onlyCurrentRunLogs && <Check size={13} aria-hidden="true" />}
                          </PopoverMenuItem>
                        </Popover>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        data-active={logsCopied ? "true" : undefined}
                        title={t("history.copyDiagLogs")}
                        aria-label={t("history.copyDiagLogs")}
                        onClick={() => void handleCopyDiagnosticLogs()}
                      >
                        {logsCopied ? <Check size={14} /> : <ClipboardCopy size={14} />}
                      </Button>
                    </div>
                  </div>
                  <LiveLogViewer
                    logs={filteredLogs}
                    steps={displayRun?.steps}
                    fillHeight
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
                        className="pl-monitor-icon-compact-btn"
                        title={t("monitor.openWorkbench")}
                        aria-label={t("monitor.openWorkbench")}
                        onClick={() => {
                          closeMonitor();
                          navigate("devices", activeDeviceId);
                        }}
                      >
                        <ExternalLink size={13} />{" "}
                        <span className="pl-monitor-btn-label">{t("monitor.openWorkbench")}</span>
                      </Button>
                    )}
                  </header>
                  <DeviceScreenConsole
                    deviceId={activeDeviceId ?? ""}
                    platform={activePlatform}
                    active={
                      monitorOpen &&
                      Boolean(activeDeviceId) &&
                      (!isMobileViewport || effectiveMobileTab === "stage")
                    }
                    variant="dock"
                    scrcpyMode={appConfig?.scrcpy?.mode}
                    iosCastMode={iosCastMode}
                    iosAutoUnlock={iosAutoUnlock}
                    hasActiveRun={displayRun.kind === "active"}
                    defaultInteractive={!(isMobileViewport && displayRun.kind === "active")}
                    suppressInterventionBanner={isMobileViewport}
                    stageClassName="pl-screen-stage pl-monitor-screen-stage"
                    onStatusChange={setStreamStatus}
                    onIosPowerChange={setIosPowerState}
                    onOpenSettings={() => {
                      closeMonitor();
                      navigate("settings", "casting");
                    }}
                    onNotify={pushToast}
                  />
                  {/* 移动端画面底部 1 行实时日志/步骤字幕条，点击直达日志与步骤 */}
                  {latestLogTicker && (
                    <Button
                      variant="ghost"
                      className="pl-monitor-live-ticker"
                      data-tone={latestLogTicker.tone}
                      aria-label={t("monitor.tickerAria")}
                      onClick={() => setMobileTab("logs")}
                    >
                      <span className="pl-monitor-live-ticker-dot" aria-hidden="true" />
                      {latestLogTicker.stepBadge && (
                        <span className="pl-monitor-live-ticker-step mono tabular">
                          {latestLogTicker.stepBadge}
                        </span>
                      )}
                      <span className="pl-monitor-live-ticker-msg">{latestLogTicker.text}</span>
                      <ChevronRight
                        size={13}
                        className="pl-monitor-live-ticker-arrow"
                        aria-hidden="true"
                      />
                    </Button>
                  )}
                </section>
              )}
            </div>
          </>
        )}
      </Modal>
      {detailDrawerTab && finishedRun && (
        <Suspense fallback={null}>
          <RunDetailDrawer
            aboveModal
            runId={finishedRun.runId}
            initialRun={finishedRun}
            initialTab={detailDrawerTab}
            onClose={() => setDetailDrawerTab(null)}
            onSelectRunId={(id) => {
              setDetailDrawerTab(null);
              openMonitor(id);
            }}
            onAfterRerun={() => void refreshStatus()}
          />
        </Suspense>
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
