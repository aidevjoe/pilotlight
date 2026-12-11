import { Activity, Layers, Play, Smartphone, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { type ScriptListItem, api } from "../../lib/api/client.js";
import type {
  FleetDeviceItem,
  QueuedRunItem,
  RunSummaryItem,
  StatusPayload,
} from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatPlatform, formatRunStatus, formatTimeShort } from "../../lib/labels.js";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  FilterChip,
  Skeleton,
} from "../ui/index.js";

export interface FleetBatchPanelProps {
  devices: FleetDeviceItem[];
  totalDeviceCount?: number;
  activeDeviceId?: string;
  devicesLoading?: boolean;
  activeRuns: StatusPayload["activeRuns"];
  queuedRuns: QueuedRunItem[];
  recentRuns: RunSummaryItem[];
  onRefresh: () => Promise<void>;
  onClearDeviceFilter?: () => void;
  onOpenMonitor: (runId?: string) => void;
  onOpenDevice: (deviceId: string) => void;
  onOpenRunForDevice?: (deviceId: string) => void;
  onOpenDevicesPage?: () => void;
  onOpenScriptsPage?: () => void;
  onNotify: (
    title: string,
    opts?: { tone?: "info" | "success" | "danger" | "warn"; detail?: string },
  ) => void;
}

interface TargetOption {
  key: string;
  label: string;
  scriptId?: string;
  entryId?: string;
  platforms?: ScriptListItem["platforms"];
}

export function FleetBatchPanel({
  devices,
  totalDeviceCount,
  activeDeviceId,
  devicesLoading,
  activeRuns,
  queuedRuns,
  recentRuns,
  onRefresh,
  onClearDeviceFilter,
  onOpenMonitor,
  onOpenDevice,
  onOpenRunForDevice,
  onOpenDevicesPage,
  onOpenScriptsPage,
  onNotify,
}: FleetBatchPanelProps) {
  const { t, formatTime } = useI18n();
  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [targetKey, setTargetKey] = useState<string>("__default_queue__");
  const [dryRun, setDryRun] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  useEffect(() => {
    void api
      .listScripts()
      .then((res) =>
        setScripts(Array.isArray(res?.items) ? res.items.filter((s) => s.enabled) : []),
      )
      .catch(() => setScripts([]));
  }, []);

  // 自动清理已不存在的设备选中项
  useEffect(() => {
    const valid = new Set(devices.map((d) => d.deviceId));
    setSelectedIds((prev) => prev.filter((id) => valid.has(id)));
  }, [devices]);

  const targetOptions = useMemo<TargetOption[]>(() => {
    const opts: TargetOption[] = [
      { key: "__default_queue__", label: t("fleetBatch.defaultQueueScript") },
    ];
    for (const s of scripts) {
      if (Array.isArray(s.entries) && s.entries.length > 0) {
        for (const e of s.entries) {
          if (!e.enabled) continue;
          opts.push({
            key: `${s.scriptId}::${e.id}`,
            label: `${s.name} · ${e.name}`,
            scriptId: s.scriptId,
            entryId: e.id,
            platforms: e.platforms ?? s.platforms,
          });
        }
      } else {
        opts.push({
          key: s.scriptId,
          label: s.name,
          scriptId: s.scriptId,
          platforms: s.platforms,
        });
      }
    }
    return opts;
  }, [scripts, t]);

  const latestRunByDevice = useMemo(() => {
    const map = new Map<string, RunSummaryItem>();
    for (const r of recentRuns) {
      if (r.targetKind === "device" && !map.has(r.targetId)) {
        map.set(r.targetId, r);
      }
    }
    return map;
  }, [recentRuns]);

  const toggleSelect = (deviceId: string) => {
    setSelectedIds((prev) =>
      prev.includes(deviceId) ? prev.filter((id) => id !== deviceId) : [...prev, deviceId],
    );
  };

  const toggleAllOnline = () => {
    const onlineIds = devices
      .filter((d) => d.enabled && d.connectionStatus !== "error")
      .map((d) => d.deviceId);
    const allSelected = onlineIds.length > 0 && onlineIds.every((id) => selectedIds.includes(id));
    setSelectedIds(allSelected ? [] : onlineIds);
  };

  const handleBatchRun = async () => {
    if (selectedIds.length === 0) {
      onNotify(t("fleetBatch.warnSelectDevice"), { tone: "warn" });
      return;
    }
    const target = targetOptions.find((opt) => opt.key === targetKey);
    if (!target) return;

    const selectedDevices = selectedIds
      .map((id) => devices.find((d) => d.deviceId === id))
      .filter((d): d is FleetDeviceItem => Boolean(d));
    const compatibleDevices = target.platforms?.length
      ? selectedDevices.filter((d) => target.platforms?.includes(d.platform))
      : selectedDevices;
    const skippedCount = selectedDevices.length - compatibleDevices.length;

    if (compatibleDevices.length === 0) {
      onNotify(t("fleetBatch.warnUnsupportedPlatform", { label: target.label }), { tone: "warn" });
      return;
    }

    setBusy(true);
    try {
      const results = await Promise.allSettled(
        compatibleDevices.map((dev) =>
          target.scriptId
            ? api.runScript(target.scriptId, {
                targetKind: "device",
                targetId: dev.deviceId,
                entryId: target.entryId,
                dryRun,
              })
            : api.startRun({ targetKind: "device", targetId: dev.deviceId, dryRun }),
        ),
      );
      let okCount = 0;
      const failed: string[] = [];
      for (let i = 0; i < results.length; i += 1) {
        const res = results[i];
        const dev = compatibleDevices[i];
        if (!res || !dev) continue;
        if (res.status === "fulfilled") {
          okCount += 1;
        } else {
          failed.push(
            `${dev.name}: ${res.reason instanceof Error ? res.reason.message : String(res.reason)}`,
          );
        }
      }
      await onRefresh();
      if (failed.length === 0 && skippedCount === 0) {
        onNotify(t("fleetBatch.toastDispatched", { count: okCount, label: target.label }), {
          tone: "success",
        });
      } else {
        const skipNote =
          skippedCount > 0 ? t("fleetBatch.skippedNote", { count: skippedCount }) : "";
        const detail = [skipNote, ...failed.slice(0, 2)].filter(Boolean).join("; ");
        onNotify(
          failed.length > 0
            ? t("fleetBatch.toastPartialWithFailed", { ok: okCount, failed: failed.length })
            : t("fleetBatch.toastPartial", { ok: okCount }),
          {
            tone: okCount > 0 ? "warn" : "danger",
            detail: detail || undefined,
          },
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const handleBatchClearQueues = async () => {
    if (selectedIds.length === 0) return;
    setBusy(true);
    try {
      const results = await Promise.all(
        selectedIds.map((deviceId) =>
          api
            .clearRunQueue({ targetKind: "device", targetId: deviceId })
            .catch(() => ({ cleared: 0 })),
        ),
      );
      const cleared = results.reduce((acc, r) => acc + (r.cleared ?? 0), 0);
      await onRefresh();
      onNotify(t("fleetBatch.toastCleared", { count: cleared }), { tone: "info" });
    } finally {
      setBusy(false);
    }
  };

  const allCount = totalDeviceCount ?? devices.length;

  return (
    <Card
      title={
        <span className="pl-row">
          <Layers size={15} /> {t("fleetBatch.title")}
          {activeDeviceId && onClearDeviceFilter && (
            <Button size="sm" onClick={onClearDeviceFilter}>
              {t("fleetBatch.viewAll", { count: allCount })}
            </Button>
          )}
          {selectedIds.length > 0 && (
            <Badge tone="info">
              {t("fleetBatch.selectedCount", { count: selectedIds.length })}
            </Badge>
          )}
        </span>
      }
      action={
        selectedIds.length > 0 ? (
          <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <select
              className="pl-select"
              style={{ width: 220 }}
              value={targetKey}
              onChange={(e) => setTargetKey(e.target.value)}
            >
              {targetOptions.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label}
                </option>
              ))}
            </select>
            <FilterChip active={dryRun} onClick={() => setDryRun((v) => !v)}>
              {t("fleetBatch.dryRun")}
            </FilterChip>
            <Button
              size="sm"
              variant="primary"
              disabled={busy}
              onClick={() => void handleBatchRun()}
            >
              <Play size={12} /> {t("fleetBatch.batchEnqueue")}
            </Button>
            <Button size="sm" disabled={busy} onClick={() => setConfirmClearOpen(true)}>
              <Trash2 size={12} /> {t("fleetBatch.clearQueue")}
            </Button>
          </div>
        ) : onOpenDevicesPage ? (
          <Button size="sm" onClick={onOpenDevicesPage}>
            {t("fleetBatch.openDevicesPage")}
          </Button>
        ) : undefined
      }
    >
      {devicesLoading ? (
        <Skeleton rows={3} />
      ) : devices.length === 0 ? (
        <EmptyState
          title={t("fleetBatch.emptyTitle")}
          detail={t("fleetBatch.emptyDetail")}
          action={
            onOpenDevicesPage || onOpenScriptsPage ? (
              <div
                className="pl-row"
                style={{ gap: 8, flexWrap: "wrap", justifyContent: "center" }}
              >
                {onOpenScriptsPage && (
                  <Button variant="primary" onClick={onOpenScriptsPage}>
                    {t("fleetBatch.runHeadlessScripts")}
                  </Button>
                )}
                {onOpenDevicesPage && (
                  <Button
                    variant={onOpenScriptsPage ? "default" : "primary"}
                    onClick={onOpenDevicesPage}
                  >
                    {t("fleetBatch.addDevice")}
                  </Button>
                )}
              </div>
            ) : undefined
          }
        />
      ) : (
        <div className="pl-table-wrap">
          <table className="pl-table">
            <thead>
              <tr>
                <th style={{ width: 34 }}>
                  <input
                    type="checkbox"
                    aria-label={t("fleetBatch.selectAllOnline")}
                    checked={
                      devices.length > 0 &&
                      devices
                        .filter((d) => d.enabled && d.connectionStatus !== "error")
                        .every((d) => selectedIds.includes(d.deviceId)) &&
                      selectedIds.length > 0
                    }
                    onChange={toggleAllOnline}
                  />
                </th>
                <th>{t("fleetBatch.colDevice")}</th>
                <th>{t("fleetBatch.colPlatform")}</th>
                <th>{t("fleetBatch.colStatus")}</th>
                <th>{t("fleetBatch.colQueue")}</th>
                <th>{t("fleetBatch.colLastRun")}</th>
                <th style={{ textAlign: "right" }}>{t("fleetBatch.colActions")}</th>
              </tr>
            </thead>
            <tbody>
              {devices.map((dev) => {
                const active = activeRuns.find(
                  (r) => r.targetKind === "device" && r.targetId === dev.deviceId,
                );
                const qCount = queuedRuns.filter(
                  (r) => r.targetKind === "device" && r.targetId === dev.deviceId,
                ).length;
                const last = latestRunByDevice.get(dev.deviceId);
                const lastSt = last ? formatRunStatus(last.status) : null;
                const runningLabel = active?.label ?? dev.lease?.ownerLabel ?? null;
                const hasErr = dev.connectionStatus === "error" && !runningLabel;
                return (
                  <tr key={dev.deviceId}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={t("fleetBatch.selectDeviceAria", { name: dev.name })}
                        checked={selectedIds.includes(dev.deviceId)}
                        onChange={() => toggleSelect(dev.deviceId)}
                      />
                    </td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{dev.name}</div>
                      {dev.transportAddr && dev.transportAddr !== dev.name && (
                        <div className="muted mono" style={{ fontSize: 11.5 }}>
                          {dev.transportAddr}
                        </div>
                      )}
                      {hasErr && dev.lastError && (
                        <div
                          className="pl-device-error-bar"
                          style={{ marginTop: 4, maxWidth: 260 }}
                          title={
                            dev.nextRetryAt
                              ? t("fleetBatch.retryTooltip", {
                                  error: dev.lastError,
                                  time: formatTime(dev.nextRetryAt),
                                })
                              : dev.lastError
                          }
                        >
                          {dev.lastError}
                        </div>
                      )}
                    </td>
                    <td>
                      <Badge tone={dev.platform === "ios" ? "info" : "amber"}>
                        {formatPlatform(dev.platform)}
                      </Badge>
                    </td>
                    <td>
                      <span
                        style={{ display: "inline-flex", maxWidth: 260 }}
                        title={
                          runningLabel
                            ? t("fleetBatch.runningWithLabel", { label: runningLabel })
                            : undefined
                        }
                      >
                        <Badge
                          tone={runningLabel ? "amber" : hasErr ? "danger" : "success"}
                          dot
                          pulse={Boolean(runningLabel)}
                        >
                          <span
                            style={{
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                              maxWidth: 220,
                            }}
                          >
                            {runningLabel
                              ? t("fleetBatch.runningWithLabel", { label: runningLabel })
                              : hasErr
                                ? t("fleetBatch.connectionError")
                                : t("common.idle")}
                          </span>
                        </Badge>
                      </span>
                    </td>
                    <td>
                      {qCount > 0 ? (
                        <Badge tone="info">{t("fleetBatch.queuedCount", { count: qCount })}</Badge>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      {last && lastSt ? (
                        <div
                          className="pl-row"
                          style={{ gap: 6, flexWrap: "nowrap", maxWidth: 280 }}
                          title={`${last.label} · ${formatTimeShort(last.startedAt)}`}
                        >
                          <Badge tone={lastSt.tone}>{lastSt.label}</Badge>
                          <span
                            className="muted"
                            style={{
                              fontSize: 12,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {last.label} · {formatTimeShort(last.startedAt)}
                          </span>
                        </div>
                      ) : (
                        <span className="muted">{t("common.none")}</span>
                      )}
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <div
                        className="pl-row"
                        style={{ gap: 6, flexWrap: "nowrap", justifyContent: "flex-end" }}
                      >
                        {active && (
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => onOpenMonitor(active.runId)}
                          >
                            <Activity size={12} /> {t("fleetBatch.monitor")}
                          </Button>
                        )}
                        <Button size="sm" onClick={() => onOpenDevice(dev.deviceId)}>
                          <Smartphone size={12} /> {t("fleetBatch.cast")}
                        </Button>
                        {onOpenRunForDevice && (
                          <Button
                            size="sm"
                            variant={active ? "default" : "primary"}
                            onClick={() => onOpenRunForDevice(dev.deviceId)}
                          >
                            <Play size={12} /> {t("fleetBatch.goRun")}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        open={confirmClearOpen}
        title={t("fleetBatch.confirmClearTitle")}
        message={t("fleetBatch.confirmClearMsg", { count: selectedIds.length })}
        danger
        confirmLabel={t("fleetBatch.confirmClearBtn")}
        onConfirm={() => void handleBatchClearQueues()}
        onClose={() => setConfirmClearOpen(false)}
      />
    </Card>
  );
}
