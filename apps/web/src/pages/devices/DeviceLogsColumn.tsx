import { formatLogEventText, type LogEvent } from "@pilot/contracts";
import {
  Activity,
  Check,
  ChevronDown,
  Eraser,
  Film,
  History,
  RotateCcw,
  Square,
  Terminal,
} from "lucide-react";
import {
  lazy,
  type PointerEvent as ReactPointerEvent,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { RunDetailDrawerTab } from "../../components/history/RunDetailDrawer.js";
import { canRerunRunSummary, rerunRunSummary } from "../../components/history/runRerun.js";
import {
  LiveLogViewer,
  LOG_LEVEL_FILTER_OPTIONS,
  matchesLogLevelFilter,
  useLogLevelFilter,
} from "../../components/logs/LiveLogViewer.js";
import { ExecutionQueuePanel } from "../../components/monitor/ExecutionQueuePanel.js";
import {
  Badge,
  Button,
  Card,
  CopyButton,
  Popover,
  PopoverMenuItem,
  Tabs,
} from "../../components/ui/index.js";
import { api } from "../../lib/api/client.js";
import type { ActiveRunItem, FleetDeviceItem, RunSummaryItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatActiveRunLabel, formatRunStatus } from "../../lib/labels.js";
import { useLiveLogs } from "../../lib/logs-context.js";
import { useAppStore } from "../../lib/store.js";
import { LiveText } from "../../lib/timers.js";
import { formatRunElapsed } from "./types.js";

const LazyDeviceLogcatPanel = lazy(() =>
  import("../../components/device/DeviceLogcatPanel.js").then((m) => ({
    default: m.DeviceLogcatPanel,
  })),
);

const LazyRunDetailDrawer = lazy(() =>
  import("../../components/history/RunDetailDrawer.js").then((m) => ({
    default: m.RunDetailDrawer,
  })),
);

export type DeviceLogsTab = "run" | "logcat";

interface DeviceLogsColumnProps {
  selectedDev: FleetDeviceItem;
  deviceActiveRun: ActiveRunItem | null;
  activeTab: DeviceLogsTab;
  isDragging?: boolean;
  isDropTarget?: boolean;
  dragOffset?: { x: number; y: number } | null;
  onColRef?: (el: HTMLElement | null) => void;
  onTabChange: (tab: DeviceLogsTab) => void;
  onCardPointerDown?: (e: ReactPointerEvent<HTMLElement>) => void;
}

export function DeviceLogsColumn({
  selectedDev,
  deviceActiveRun,
  activeTab,
  isDragging = false,
  isDropTarget = false,
  dragOffset = null,
  onColRef,
  onTabChange,
  onCardPointerDown,
}: DeviceLogsColumnProps) {
  const { t } = useI18n();
  const { getAllLiveLogs, getLogsForRun } = useLiveLogs();
  const { pushToast, refreshStatus, isHeadlessMode } = useAppStore();

  const [lastDeviceRun, setLastDeviceRun] = useState<RunSummaryItem | null>(null);
  const [persistedDeviceLogs, setPersistedDeviceLogs] = useState<LogEvent[]>([]);
  const [logClearedAt, setLogClearedAt] = useState(0);
  const [logLevelFilter, setLogLevelFilter] = useLogLevelFilter();
  const [logLevelMenuOpen, setLogLevelMenuOpen] = useState(false);
  const logLevelMenuRef = useRef<HTMLDivElement | null>(null);
  const [detailDrawerTab, setDetailDrawerTab] = useState<RunDetailDrawerTab | null>(null);
  const [stoppingRun, setStoppingRun] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const fetchedIdleKeyRef = useRef<string | null>(null);

  const supportsLogcat = selectedDev.platform === "android";
  const effectiveTab: DeviceLogsTab = supportsLogcat && activeTab === "logcat" ? "logcat" : "run";

  useEffect(() => {
    if (!selectedDev.deviceId) return;
    fetchedIdleKeyRef.current = null;
    setLogClearedAt(0);
    setLastDeviceRun(null);
    setPersistedDeviceLogs([]);
    setDetailDrawerTab(null);
  }, [selectedDev.deviceId]);

  const activeRunIdForDevice = deviceActiveRun?.runId ?? null;
  useEffect(() => {
    if (activeRunIdForDevice) {
      fetchedIdleKeyRef.current = null;
      setLastDeviceRun(null);
      setPersistedDeviceLogs([]);
      setDetailDrawerTab(null);
      return;
    }
    if (effectiveTab !== "run") {
      return;
    }
    const idleKey = `${selectedDev.deviceId}:idle`;
    if (fetchedIdleKeyRef.current === idleKey) {
      return;
    }
    fetchedIdleKeyRef.current = idleKey;
    let cancelled = false;
    let completed = false;
    void api
      .listRuns(3, selectedDev.deviceId, "device")
      .then(async (res) => {
        if (cancelled) return;
        const latest = res.items[0] ?? null;
        setLastDeviceRun(latest);
        if (!latest) {
          setPersistedDeviceLogs([]);
          completed = true;
          return;
        }
        const logsRes = await api
          .queryLogs({
            runId: latest.runId,
            targetKind: "device",
            targetId: selectedDev.deviceId,
            limit: 150,
            tail: true,
            includeDebug: true,
          })
          .catch(() => ({ items: [] as LogEvent[] }));
        if (!cancelled) {
          setPersistedDeviceLogs(logsRes.items);
          completed = true;
        }
      })
      .catch(() => {
        if (fetchedIdleKeyRef.current === idleKey) {
          fetchedIdleKeyRef.current = null;
        }
      });
    return () => {
      cancelled = true;
      if (!completed && fetchedIdleKeyRef.current === idleKey) {
        fetchedIdleKeyRef.current = null;
      }
    };
  }, [selectedDev.deviceId, activeRunIdForDevice, effectiveTab]);

  const scopedRunId = deviceActiveRun?.runId ?? lastDeviceRun?.runId ?? null;
  const scopedSteps = deviceActiveRun?.steps ?? lastDeviceRun?.summary?.steps;

  const deviceLogRows = useMemo(() => {
    const rawPool = scopedRunId ? getLogsForRun(scopedRunId) : getAllLiveLogs();
    const sseForDevice = rawPool.filter((evt) => {
      if (evt.targetKind === "headless" || evt.targetId !== selectedDev.deviceId) return false;
      if (scopedRunId && evt.runId && evt.runId !== scopedRunId) return false;
      return true;
    });
    const seen = new Set<string>();
    const combined: LogEvent[] = [];
    for (const evt of [...persistedDeviceLogs, ...sseForDevice]) {
      if (scopedRunId && evt.runId && evt.runId !== scopedRunId) continue;
      if (evt.ts <= logClearedAt) continue;
      if (!matchesLogLevelFilter(evt, logLevelFilter)) continue;
      const key = evt.seq !== undefined ? `seq:${evt.seq}` : `${evt.ts}:${evt.kind}:${evt.message}`;
      if (!seen.has(key)) {
        seen.add(key);
        combined.push(evt);
      }
    }
    return combined.slice(-200);
  }, [
    selectedDev.deviceId,
    scopedRunId,
    getAllLiveLogs,
    getLogsForRun,
    persistedDeviceLogs,
    logClearedAt,
    logLevelFilter,
  ]);

  const copiedLogsText = useMemo(
    () =>
      deviceLogRows.length > 0
        ? deviceLogRows.map((evt) => formatLogEventText(evt)).join("\n")
        : "",
    [deviceLogRows],
  );

  const runBannerLabel = deviceActiveRun
    ? (formatActiveRunLabel(deviceActiveRun) ?? deviceActiveRun.label.trim())
    : (lastDeviceRun?.label?.trim() ?? "");

  const runStatusMeta = deviceActiveRun
    ? formatRunStatus("running")
    : lastDeviceRun
      ? formatRunStatus(lastDeviceRun.status)
      : null;

  const canRerunLast = Boolean(
    !deviceActiveRun && canRerunRunSummary(lastDeviceRun, isHeadlessMode),
  );
  const hasFailureReplay = Boolean(!deviceActiveRun && lastDeviceRun?.summary.hasFailureSnapshot);

  const handleStopActiveRun = useCallback(async () => {
    if (!deviceActiveRun || stoppingRun) return;
    setStoppingRun(true);
    try {
      await api.stopRun(deviceActiveRun.runId);
      pushToast(t("monitor.stopSent"), { tone: "info" });
      await refreshStatus();
    } catch (err) {
      pushToast(t("devices.console.actionFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setStoppingRun(false);
    }
  }, [deviceActiveRun, pushToast, refreshStatus, stoppingRun, t]);

  const handleRerunLast = useCallback(async () => {
    if (!lastDeviceRun || !canRerunLast || rerunning) return;
    setRerunning(true);
    try {
      const submitted = await rerunRunSummary(lastDeviceRun, t);
      const isQueued = submitted.status === "queued";
      pushToast(
        isQueued
          ? t("history.requeuedToast", { label: lastDeviceRun.label })
          : t("history.reranToast", { label: lastDeviceRun.label }),
        { tone: isQueued ? "info" : "success" },
      );
      await refreshStatus();
    } catch (err) {
      pushToast(t("history.rerunFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRerunning(false);
    }
  }, [canRerunLast, lastDeviceRun, pushToast, refreshStatus, rerunning, t]);

  return (
    <section
      ref={onColRef}
      aria-label={t("devices.logs.title")}
      className="pl-device-logs-col"
      data-dragging={isDragging ? "true" : undefined}
      data-drop-target={isDropTarget ? "true" : undefined}
      style={
        isDragging && dragOffset
          ? { transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0) scale(0.985)` }
          : undefined
      }
      onPointerDown={onCardPointerDown}
    >
      <Card
        title={
          supportsLogcat ? (
            <Tabs<DeviceLogsTab>
              variant="underline"
              compact
              ariaLabel={t("devices.logs.tabSwitchAria")}
              value={effectiveTab}
              onChange={onTabChange}
              items={[
                {
                  id: "run",
                  label: (
                    <>
                      <Activity size={13} />
                      <span>{t("devices.logs.tabRun")}</span>
                    </>
                  ),
                },
                {
                  id: "logcat",
                  label: (
                    <>
                      <Terminal size={13} />
                      <span>{t("devices.logs.tabLogcat")}</span>
                    </>
                  ),
                },
              ]}
            />
          ) : (
            <span className="pl-row pl-flex-wrap pl-gap-1-5">
              <Activity size={15} />
              <span>{t("devices.logs.title")}</span>
            </span>
          )
        }
        action={
          effectiveTab === "run" ? (
            <div className="pl-stage-icon-group">
              <div className="pl-toolbox-wrap" ref={logLevelMenuRef}>
                <Button
                  variant="ghost"
                  size="sm"
                  className="pl-stage-pill-select-btn"
                  data-active={logLevelMenuOpen ? "true" : undefined}
                  aria-haspopup="menu"
                  aria-expanded={logLevelMenuOpen}
                  aria-label={t("devices.logs.levelFilterAria")}
                  title={t("devices.logs.levelFilterAria")}
                  onClick={() => setLogLevelMenuOpen((v) => !v)}
                >
                  <span>
                    {t(
                      LOG_LEVEL_FILTER_OPTIONS.find((o) => o.value === logLevelFilter)?.labelKey ??
                        "logs.filter.standard",
                    )}
                  </span>
                  <ChevronDown size={12} />
                </Button>
                <Popover
                  open={logLevelMenuOpen}
                  onClose={() => setLogLevelMenuOpen(false)}
                  containerRef={logLevelMenuRef}
                  mobileSheetTitle={t("devices.logs.levelFilterAria")}
                  style={{ minWidth: 140 }}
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
                        <span className="pl-flex-1">{t(opt.labelKey)}</span>
                        {active && <Check size={13} aria-hidden="true" />}
                      </PopoverMenuItem>
                    );
                  })}
                </Popover>
              </div>
              <CopyButton
                value={copiedLogsText}
                variant="ghost"
                size="sm"
                iconSize={14}
                disabled={deviceLogRows.length === 0}
                label={t("devices.logs.copyBtn")}
                onCopied={() => pushToast(t("devices.logs.copiedToast"), { tone: "success" })}
              />
              {deviceLogRows.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  title={t("devices.logs.clearBtn")}
                  aria-label={t("devices.logs.clearBtn")}
                  onClick={() => setLogClearedAt(Date.now())}
                >
                  <Eraser size={14} />
                </Button>
              )}
            </div>
          ) : undefined
        }
      >
        {effectiveTab === "logcat" ? (
          <Suspense fallback={<div className="muted pl-text-sm">{t("common.loading")}</div>}>
            <LazyDeviceLogcatPanel deviceId={selectedDev.deviceId} embedded onNotify={pushToast} />
          </Suspense>
        ) : (
          <>
            {(deviceActiveRun || lastDeviceRun) && (
              <div className="pl-log-run-banner">
                <div className="pl-log-run-banner-main" title={runBannerLabel}>
                  {runStatusMeta && (
                    <Badge tone={runStatusMeta.tone} dot pulse={Boolean(deviceActiveRun)}>
                      {runStatusMeta.label}
                    </Badge>
                  )}
                  <span className="pl-log-run-banner-text">
                    {runBannerLabel}
                    {deviceActiveRun ? (
                      <>
                        {" · "}
                        <span className="tabular">
                          <LiveText
                            render={(now) => formatRunElapsed(deviceActiveRun.startedAt, now)}
                          />
                        </span>
                      </>
                    ) : lastDeviceRun?.finishedAt ? (
                      t("devices.logs.elapsedPrefix", {
                        time: formatRunElapsed(lastDeviceRun.startedAt, lastDeviceRun.finishedAt),
                      })
                    ) : null}
                  </span>
                </div>
                <div className="pl-log-run-banner-actions">
                  {deviceActiveRun ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      loading={stoppingRun}
                      title={t("common.stop")}
                      aria-label={t("common.stop")}
                      onClick={() => void handleStopActiveRun()}
                    >
                      <Square size={12} className="pl-text-danger" />
                    </Button>
                  ) : lastDeviceRun ? (
                    <>
                      {hasFailureReplay && (
                        <Button
                          variant="ghost"
                          size="sm"
                          iconOnly
                          title={t("history.openReplay")}
                          aria-label={t("history.openReplay")}
                          onClick={() => setDetailDrawerTab("replay")}
                        >
                          <Film size={13} className="pl-text-danger" />
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        title={t("monitor.viewFullHistory")}
                        aria-label={t("monitor.viewFullHistory")}
                        onClick={() => setDetailDrawerTab("logs")}
                      >
                        <History size={13} />
                      </Button>
                      {canRerunLast && (
                        <Button
                          variant="ghost"
                          size="sm"
                          iconOnly
                          loading={rerunning}
                          title={t("history.rerun")}
                          aria-label={t("history.rerun")}
                          onClick={() => void handleRerunLast()}
                        >
                          <RotateCcw size={13} />
                        </Button>
                      )}
                    </>
                  ) : null}
                </div>
              </div>
            )}
            <ExecutionQueuePanel
              targetKind="device"
              targetId={selectedDev.deviceId}
              targetName={selectedDev.name}
              compact
              collapsible
            />
            <LiveLogViewer
              logs={deviceLogRows}
              steps={scopedSteps}
              fillHeight
              minHeight={360}
              maxHeight="58dvh"
              ariaLabel={t("devices.logs.viewerAria")}
              emptyText={
                deviceActiveRun ? t("devices.logs.emptyRunning") : t("devices.logs.emptyIdle")
              }
            />
          </>
        )}
      </Card>

      {detailDrawerTab !== null && lastDeviceRun && (
        <Suspense fallback={null}>
          <LazyRunDetailDrawer
            runId={lastDeviceRun.runId}
            initialRun={lastDeviceRun}
            initialTab={detailDrawerTab}
            onClose={() => setDetailDrawerTab(null)}
          />
        </Suspense>
      )}
    </section>
  );
}
