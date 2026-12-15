import type { HumanInterventionEvent } from "@pilot/contracts";
import { Edit3, Pause, Play, Plus, SlidersHorizontal, Square, Trash2, X } from "lucide-react";
import { hasScriptParams } from "../../components/scripts/ScriptParamsForm.js";
import { Badge, Button, Card, EmptyState } from "../../components/ui/index.js";
import type { ActiveRunItem, FleetDeviceItem, QueuedRunItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatActiveRunLabel, formatPlatform } from "../../lib/labels.js";
import type { QuickRunEntry, QuickRunGroup, QuickRunState } from "./types.js";

interface DeviceListRailProps {
  devices: FleetDeviceItem[];
  selectedDev: FleetDeviceItem | null;
  activeRuns: ActiveRunItem[];
  queuedRuns: QueuedRunItem[];
  activeInterventions: HumanInterventionEvent[];
  streamPaused: boolean;
  quickRunGroups: QuickRunGroup[];
  stoppingKey: string | null;
  getQuickRunState: (
    item: Pick<QuickRunEntry, "scriptId" | "entryId">,
    baseLabel?: string,
  ) => QuickRunState;
  onAddDevice: () => void;
  onSelectDevice: (dev: FleetDeviceItem) => void;
  onTogglePause: () => void;
  onEditDevice: (dev: FleetDeviceItem) => void;
  onDeleteDevice: (dev: FleetDeviceItem) => void;
  onNavigateAutomation: (deviceId?: string) => void;
  onQuickRun: (item: QuickRunEntry, forceParamsModal?: boolean) => void;
  onStopQuickRuns: (key: string, runIds: string[], name: string, isQueued?: boolean) => void;
}

export function DeviceListRail({
  devices,
  selectedDev,
  activeRuns,
  queuedRuns,
  activeInterventions,
  streamPaused,
  quickRunGroups,
  stoppingKey,
  getQuickRunState,
  onAddDevice,
  onSelectDevice,
  onTogglePause,
  onEditDevice,
  onDeleteDevice,
  onNavigateAutomation,
  onQuickRun,
  onStopQuickRuns,
}: DeviceListRailProps) {
  const { t, locale } = useI18n();

  return (
    <div className="pl-workbench-rail">
      <Card
        className="pl-device-list-card"
        title={t("devices.list.title", { count: devices.length })}
        action={
          <Button
            size="sm"
            variant="primary"
            title={t("devices.list.addTitle")}
            onClick={onAddDevice}
          >
            <Plus size={12} /> {t("devices.list.addShort")}
          </Button>
        }
      >
        <section className="pl-device-list-col" aria-label={t("devices.list.aria")}>
          {devices.map((dev) => {
            const isSelected = selectedDev?.deviceId === dev.deviceId;
            const devActiveRun = activeRuns.find(
              (r) => r.targetKind === "device" && r.targetId === dev.deviceId,
            );
            const devQueuedCount = queuedRuns.filter(
              (r) => r.targetKind === "device" && r.targetId === dev.deviceId,
            ).length;
            const devIntervention = activeInterventions.find(
              (item) => item.deviceId === dev.deviceId && item.status === "waiting",
            );
            const runningLabel = formatActiveRunLabel(devActiveRun, dev.lease?.ownerLabel);
            const isRunning = Boolean(runningLabel);
            const hasConnError = dev.connectionStatus === "error" && !isRunning;
            return (
              <div
                key={dev.deviceId}
                className="pl-device-list-item"
                data-active={isSelected}
                data-error={hasConnError}
              >
                <div className="pl-between" style={{ gap: 6, flexWrap: "nowrap" }}>
                  <button
                    type="button"
                    onClick={() => onSelectDevice(dev)}
                    style={{
                      all: "unset",
                      flex: 1,
                      minWidth: 0,
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                    }}
                  >
                    <strong className="pl-device-name" title={dev.name}>
                      {dev.name}
                    </strong>
                  </button>
                  <div className="pl-row" style={{ gap: 6, flexShrink: 0, flexWrap: "nowrap" }}>
                    {devIntervention ? (
                      <Badge tone="warn" dot pulse>
                        {t("devices.wall.pendingHuman")}
                      </Badge>
                    ) : !isRunning ? (
                      <span
                        className="pl-fleet-last-run-status"
                        data-tone={hasConnError ? "danger" : "success"}
                      >
                        <span className="pl-fleet-last-run-dot" aria-hidden="true" />
                        <span>
                          {hasConnError ? t("devices.wall.connError") : t("devices.wall.idle")}
                        </span>
                      </span>
                    ) : null}
                    {devQueuedCount > 0 && (
                      <Badge tone="info" dot>
                        {t("devices.list.queuedBadge", { count: devQueuedCount })}
                      </Badge>
                    )}
                  </div>
                </div>
                <div className="pl-between" style={{ gap: 6, flexWrap: "nowrap" }}>
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => onSelectDevice(dev)}
                    style={{
                      all: "unset",
                      flex: 1,
                      minWidth: 0,
                      fontSize: 11.5,
                      color: "var(--text-muted)",
                      fontFamily: "var(--font-mono)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      cursor: "pointer",
                    }}
                    title={
                      dev.transportAddr
                        ? `${formatPlatform(dev.platform)} · ${dev.transportAddr}`
                        : formatPlatform(dev.platform)
                    }
                  >
                    {dev.transportAddr && dev.transportAddr !== dev.name
                      ? `${formatPlatform(dev.platform)} · ${dev.transportAddr}`
                      : formatPlatform(dev.platform)}
                  </button>
                  <div className="pl-row" style={{ gap: 2, flexShrink: 0 }}>
                    {isSelected && (
                      <Button
                        size="sm"
                        variant="ghost"
                        title={
                          streamPaused
                            ? t("devices.console.resumeTitle")
                            : t("devices.console.pauseTitle")
                        }
                        aria-label={
                          streamPaused
                            ? t("devices.console.connectAria")
                            : t("devices.console.pauseAria")
                        }
                        style={{
                          padding: "2px 6px",
                          minHeight: 24,
                          ...(streamPaused ? { color: "var(--accent-primary)" } : {}),
                        }}
                        onClick={onTogglePause}
                      >
                        {streamPaused ? <Play size={12} /> : <Pause size={12} />}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      title={t("devices.list.editAria", { name: dev.name })}
                      aria-label={t("devices.list.editAria", { name: dev.name })}
                      style={{ padding: "2px 6px", minHeight: 24 }}
                      onClick={() => onEditDevice(dev)}
                    >
                      <Edit3 size={12} />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      title={t("devices.list.deleteAria", { name: dev.name })}
                      aria-label={t("devices.list.deleteAria", { name: dev.name })}
                      style={{
                        padding: "2px 6px",
                        minHeight: 24,
                        color: "var(--status-danger)",
                      }}
                      onClick={() => onDeleteDevice(dev)}
                    >
                      <Trash2 size={12} />
                    </Button>
                  </div>
                </div>
                {runningLabel ? (
                  <div
                    className="pl-device-running-bar"
                    title={`${t("devices.runStatus.running")} · ${runningLabel}`}
                  >
                    <span className="pl-device-running-dot" aria-hidden="true" />
                    <span className="truncate">{runningLabel}</span>
                  </div>
                ) : hasConnError && dev.lastError ? (
                  <div
                    className="pl-device-error-bar"
                    title={
                      dev.nextRetryAt
                        ? t("devices.list.retryHint", {
                            error: dev.lastError,
                            time: new Date(dev.nextRetryAt).toLocaleTimeString(locale, {
                              hour12: false,
                            }),
                          })
                        : dev.lastError
                    }
                  >
                    {dev.lastError}
                  </div>
                ) : null}
              </div>
            );
          })}
        </section>
      </Card>

      {selectedDev && (
        <Card
          className="pl-quickrun-card"
          title={t("devices.quickRun.title", { name: selectedDev.name })}
          action={
            <Button size="sm" onClick={() => onNavigateAutomation(selectedDev.deviceId)}>
              {t("devices.quickRun.goAutomation")}
            </Button>
          }
        >
          {quickRunGroups.length === 0 ? (
            <EmptyState
              title={t("devices.quickRun.emptyTitle")}
              detail={t("devices.quickRun.emptyDetail")}
              action={
                <Button size="sm" variant="primary" onClick={() => onNavigateAutomation()}>
                  {t("devices.quickRun.goAutomationBtn")}
                </Button>
              }
            />
          ) : (
            <div className="pl-quickrun-list">
              {quickRunGroups.map((group) => (
                <div key={group.key} className="pl-quickrun-group">
                  {group.groupTitle && (
                    <div className="pl-quickrun-group-head">
                      <div className="pl-quickrun-group-title">{group.groupTitle}</div>
                      {group.appName && <Badge tone="neutral">{group.appName}</Badge>}
                    </div>
                  )}
                  {group.items.map((item) => {
                    const st = getQuickRunState(item);
                    const key = `quick:${item.key}`;
                    return (
                      <div key={item.key} className="pl-quickrun-row">
                        <div className="pl-quickrun-row-main">
                          <div className="pl-quickrun-row-head">
                            <div className="pl-quickrun-row-name" title={item.name}>
                              {item.title}
                            </div>
                          </div>
                          {(st.queuedCount > 0 || (!group.groupTitle && item.subtitle)) && (
                            <div className="pl-quickrun-row-meta">
                              {!group.groupTitle && item.subtitle && (
                                <span className="pl-quickrun-row-sub">{item.subtitle}</span>
                              )}
                              {st.queuedCount > 0 && (
                                <Badge tone="info" dot>
                                  <span className="tabular">
                                    {t("devices.quickRun.queuePos", {
                                      pos: st.queuePosition ?? 1,
                                    })}
                                  </span>
                                </Badge>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="pl-row" style={{ gap: 4, flexShrink: 0 }}>
                          {hasScriptParams(item.schema) && (
                            <Button
                              size="sm"
                              className="pl-quickrun-icon-btn"
                              title={t("devices.quickRun.adjustParamsTitle")}
                              aria-label={t("devices.quickRun.adjustParamsAria", {
                                name: item.name,
                              })}
                              onClick={() => onQuickRun(item, true)}
                            >
                              <SlidersHorizontal size={13} />
                            </Button>
                          )}
                          {st.runningCount > 0 ? (
                            <Button
                              size="sm"
                              variant="danger"
                              className="pl-quickrun-icon-btn"
                              title={st.stopLabel}
                              aria-label={`${st.stopLabel} ${item.name}`}
                              disabled={stoppingKey === key}
                              onClick={() => onStopQuickRuns(key, st.runIds, item.name)}
                            >
                              <Square size={13} />
                            </Button>
                          ) : st.queuedCount > 0 ? (
                            <Button
                              size="sm"
                              className="pl-quickrun-icon-btn"
                              title={t("devices.quickRun.removeFromQueueTitle")}
                              aria-label={`${st.cancelQueueLabel} ${item.name}`}
                              disabled={stoppingKey === key}
                              onClick={() => onStopQuickRuns(key, st.queuedRunIds, item.name, true)}
                            >
                              <X size={13} />
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="primary"
                              className="pl-quickrun-icon-btn"
                              title={st.label}
                              aria-label={`${st.label} ${item.name}`}
                              disabled={st.busy}
                              onClick={() => onQuickRun(item)}
                            >
                              <Play size={13} />
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
