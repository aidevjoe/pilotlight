import type { HumanInterventionEvent } from "@pilot/contracts";
import { Edit3, Play, Plus, SlidersHorizontal, Smartphone, Square, X } from "lucide-react";
import { type KeyboardEvent, useMemo, useState } from "react";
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
  quickRunGroups: QuickRunGroup[];
  stoppingKey: string | null;
  getQuickRunState: (
    item: Pick<QuickRunEntry, "scriptId" | "entryId">,
    baseLabel?: string,
  ) => QuickRunState;
  onAddDevice: () => void;
  onSelectDevice: (dev: FleetDeviceItem) => void;
  onEditDevice: (dev: FleetDeviceItem) => void;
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
  quickRunGroups,
  stoppingKey,
  getQuickRunState,
  onAddDevice,
  onSelectDevice,
  onEditDevice,
  onNavigateAutomation,
  onQuickRun,
  onStopQuickRuns,
}: DeviceListRailProps) {
  const { t, locale } = useI18n();
  const [quickRunFilter, setQuickRunFilter] = useState("");

  const totalQuickRunCount = useMemo(
    () => quickRunGroups.reduce((sum, g) => sum + g.items.length, 0),
    [quickRunGroups],
  );

  const filteredQuickRunGroups = useMemo(() => {
    const q = quickRunFilter.trim().toLowerCase();
    if (!q) return quickRunGroups;
    const out: QuickRunGroup[] = [];
    for (const g of quickRunGroups) {
      const groupMatch =
        (g.groupTitle?.toLowerCase().includes(q) ?? false) ||
        (g.appName?.toLowerCase().includes(q) ?? false);
      const items = groupMatch
        ? g.items
        : g.items.filter(
            (it) =>
              it.title.toLowerCase().includes(q) ||
              it.name.toLowerCase().includes(q) ||
              (it.subtitle?.toLowerCase().includes(q) ?? false),
          );
      if (items.length > 0) out.push({ ...g, items });
    }
    return out;
  }, [quickRunGroups, quickRunFilter]);

  const handleDeviceKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    if (devices.length <= 1) return;
    e.preventDefault();
    const nextIdx = (idx + (e.key === "ArrowDown" ? 1 : -1) + devices.length) % devices.length;
    const nextDev = devices[nextIdx];
    if (nextDev) onSelectDevice(nextDev);
  };

  return (
    <div className="pl-workbench-rail">
      <Card
        className="pl-device-list-card"
        title={t("devices.list.title", { count: devices.length })}
        action={
          <Button
            size="sm"
            variant={devices.length === 0 ? "primary" : "default"}
            title={t("devices.list.addTitle")}
            onClick={onAddDevice}
          >
            <Plus size={12} /> {t("devices.list.addShort")}
          </Button>
        }
      >
        <section className="pl-device-list-col" aria-label={t("devices.list.aria")}>
          {devices.map((dev, idx) => {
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
            const platformLabel = formatPlatform(dev.platform);
            const itemTooltip = dev.transportAddr
              ? `${dev.name} · ${platformLabel} · ${dev.transportAddr}`
              : `${dev.name} · ${platformLabel}`;
            return (
              <div
                key={dev.deviceId}
                className="pl-device-list-item"
                data-active={isSelected}
                data-error={hasConnError}
              >
                <div className="pl-device-list-row">
                  <button
                    type="button"
                    className="pl-device-list-select"
                    aria-current={isSelected ? "true" : undefined}
                    title={itemTooltip}
                    onClick={() => onSelectDevice(dev)}
                    onKeyDown={(e) => handleDeviceKeyDown(e, idx)}
                  >
                    <span className="pl-device-icon" aria-hidden="true">
                      <Smartphone size={14} />
                    </span>
                    <span className="pl-device-meta-stack">
                      <strong className="pl-device-name">{dev.name}</strong>
                      <span className="pl-device-platform">{platformLabel}</span>
                    </span>
                  </button>
                  <div className="pl-device-list-right">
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
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      className="pl-device-edit-btn"
                      title={t("devices.list.editAria", { name: dev.name })}
                      aria-label={t("devices.list.editAria", { name: dev.name })}
                      onClick={() => onEditDevice(dev)}
                    >
                      <Edit3 size={13} />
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
            <>
              {totalQuickRunCount >= 6 && (
                <input
                  type="search"
                  className="pl-input pl-quickrun-filter"
                  value={quickRunFilter}
                  onChange={(e) => setQuickRunFilter(e.target.value)}
                  placeholder={t("devices.quickRun.filterPlaceholder")}
                  aria-label={t("devices.quickRun.filterPlaceholder")}
                />
              )}
              {filteredQuickRunGroups.length === 0 ? (
                <div className="pl-quickrun-empty-filter muted">
                  {t("devices.quickRun.filterEmpty")}
                </div>
              ) : (
                <div className="pl-quickrun-list">
                  {filteredQuickRunGroups.map((group) => (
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
                            <div className="pl-row pl-gap-1 pl-shrink-0">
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
                                  loading={stoppingKey === key}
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
                                  loading={stoppingKey === key}
                                  onClick={() =>
                                    onStopQuickRuns(key, st.queuedRunIds, item.name, true)
                                  }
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
            </>
          )}
        </Card>
      )}
    </div>
  );
}
