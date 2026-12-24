import { formatLogEventText, type LogEvent } from "@pilot/contracts";
import { Activity, Check, ChevronDown, ClipboardCopy, Eraser, Terminal } from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { DeviceLogcatPanel } from "../../components/device/DeviceLogcatPanel.js";
import {
  LiveLogViewer,
  LOG_LEVEL_FILTER_OPTIONS,
  matchesLogLevelFilter,
  useLogLevelFilter,
} from "../../components/logs/LiveLogViewer.js";
import { ExecutionQueuePanel } from "../../components/monitor/ExecutionQueuePanel.js";
import { Button, Card, Popover, PopoverMenuItem, Tabs } from "../../components/ui/index.js";
import { api } from "../../lib/api/client.js";
import type { ActiveRunItem, FleetDeviceItem, RunSummaryItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatActiveRunLabel } from "../../lib/labels.js";
import { useLiveLogs } from "../../lib/logs-context.js";
import { useAppStore } from "../../lib/store.js";
import { formatRunElapsed } from "./types.js";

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
  const { pushToast } = useAppStore();

  const [lastDeviceRun, setLastDeviceRun] = useState<RunSummaryItem | null>(null);
  const [persistedDeviceLogs, setPersistedDeviceLogs] = useState<LogEvent[]>([]);
  const [logClearedAt, setLogClearedAt] = useState(0);
  const [logLevelFilter, setLogLevelFilter] = useLogLevelFilter();
  const [logLevelMenuOpen, setLogLevelMenuOpen] = useState(false);
  const logLevelMenuRef = useRef<HTMLDivElement | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [logsCopied, setLogsCopied] = useState(false);

  const supportsLogcat = selectedDev.platform === "android";
  const effectiveTab: DeviceLogsTab = supportsLogcat && activeTab === "logcat" ? "logcat" : "run";

  useEffect(() => {
    if (!deviceActiveRun) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [deviceActiveRun]);

  useEffect(() => {
    if (!selectedDev.deviceId) return;
    setLogClearedAt(0);
    setLastDeviceRun(null);
    setPersistedDeviceLogs([]);
  }, [selectedDev.deviceId]);

  const activeRunIdForDevice = deviceActiveRun?.runId ?? null;
  useEffect(() => {
    if (activeRunIdForDevice) {
      setLastDeviceRun(null);
      setPersistedDeviceLogs([]);
      return;
    }
    let cancelled = false;
    void api
      .listRuns(3, selectedDev.deviceId, "device")
      .then(async (res) => {
        if (cancelled) return;
        const latest = res.items[0] ?? null;
        setLastDeviceRun(latest);
        if (!latest) {
          setPersistedDeviceLogs([]);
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
        }
      })
      .catch(() => {
        // 忽略后台拉取失败
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDev.deviceId, activeRunIdForDevice]);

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

  const runBannerLabel = deviceActiveRun
    ? (formatActiveRunLabel(deviceActiveRun) ?? deviceActiveRun.label.trim())
    : (lastDeviceRun?.label?.trim() ?? "");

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
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                disabled={deviceLogRows.length === 0}
                data-active={logsCopied ? "true" : undefined}
                title={t("devices.logs.copyBtn")}
                aria-label={t("devices.logs.copyBtn")}
                onClick={() => {
                  const text = deviceLogRows.map((evt) => formatLogEventText(evt)).join("\n");
                  if (!text) return;
                  void navigator.clipboard
                    ?.writeText(text)
                    .then(() => {
                      setLogsCopied(true);
                      pushToast(t("devices.logs.copiedToast"), { tone: "success" });
                      window.setTimeout(() => setLogsCopied(false), 1400);
                    })
                    .catch(() => {});
                }}
              >
                {logsCopied ? <Check size={14} /> : <ClipboardCopy size={14} />}
              </Button>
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
          <DeviceLogcatPanel deviceId={selectedDev.deviceId} embedded onNotify={pushToast} />
        ) : (
          <>
            {(deviceActiveRun || lastDeviceRun) && (
              <div className="pl-log-run-banner" title={runBannerLabel}>
                {deviceActiveRun
                  ? `${runBannerLabel} · ${formatRunElapsed(deviceActiveRun.startedAt, nowMs)}`
                  : `${runBannerLabel}${
                      lastDeviceRun?.finishedAt
                        ? t("devices.logs.elapsedPrefix", {
                            time: formatRunElapsed(
                              lastDeviceRun.startedAt,
                              lastDeviceRun.finishedAt,
                            ),
                          })
                        : ""
                    }`}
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
    </section>
  );
}
