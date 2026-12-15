import { Activity, Layers, Play, Smartphone, Trash2 } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { api, type ScriptListItem } from "../../lib/api/client.js";
import type {
  FleetDeviceItem,
  QueuedRunItem,
  RunSummaryItem,
  StatusPayload,
} from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import {
  formatActiveRunLabel,
  formatPlatform,
  formatRunStatus,
  formatTimeShort,
} from "../../lib/labels.js";
import {
  Badge,
  Button,
  Card,
  Checkbox,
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
  scriptId: string;
  entryId?: string;
  platforms?: ScriptListItem["platforms"];
}

function isDeviceCompatible(
  platforms: ScriptListItem["platforms"],
  device: FleetDeviceItem,
): boolean {
  return !platforms?.length || platforms.includes(device.platform);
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
  const selectAllOnlineId = useId();
  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [scriptsLoading, setScriptsLoading] = useState(true);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [targetKey, setTargetKey] = useState<string>("");
  const [dryRun, setDryRun] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setScriptsLoading(true);
    void api
      .listScripts()
      .then((res) => {
        if (!cancelled) {
          setScripts(Array.isArray(res?.items) ? res.items.filter((s) => s.enabled) : []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setScripts([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setScriptsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 自动清理已不存在的设备选中项
  useEffect(() => {
    const valid = new Set(devices.map((d) => d.deviceId));
    setSelectedIds((prev) => prev.filter((id) => valid.has(id)));
  }, [devices]);

  const targetOptions = useMemo<TargetOption[]>(() => {
    const isHeadlessOnly = (plats?: ScriptListItem["platforms"]) =>
      Array.isArray(plats) && plats.length > 0 && plats.every((p) => p === "headless");
    const opts: TargetOption[] = [];
    for (const s of scripts) {
      if (Array.isArray(s.entries) && s.entries.length > 0) {
        for (const e of s.entries) {
          if (!e.enabled) continue;
          const effPlatforms = e.platforms ?? s.platforms;
          if (isHeadlessOnly(effPlatforms)) continue;
          opts.push({
            key: `${s.scriptId}::${e.id}`,
            label: `${s.name} · ${e.name}`,
            scriptId: s.scriptId,
            entryId: e.id,
            platforms: effPlatforms,
          });
        }
      } else {
        if (isHeadlessOnly(s.platforms)) continue;
        opts.push({
          key: s.scriptId,
          label: s.name,
          scriptId: s.scriptId,
          platforms: s.platforms,
        });
      }
    }
    return opts;
  }, [scripts]);

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedDevices = useMemo(
    () => devices.filter((d) => selectedIdSet.has(d.deviceId)),
    [devices, selectedIdSet],
  );

  const effectiveTargetKey = useMemo(() => {
    if (targetOptions.length === 0) return "";
    if (targetKey && targetOptions.some((opt) => opt.key === targetKey)) {
      return targetKey;
    }
    if (selectedDevices.length > 0) {
      const firstCompatible = targetOptions.find((opt) =>
        selectedDevices.some((dev) => isDeviceCompatible(opt.platforms, dev)),
      );
      if (firstCompatible) return firstCompatible.key;
    }
    return targetOptions[0]?.key ?? "";
  }, [selectedDevices, targetKey, targetOptions]);

  const selectedTarget = useMemo(
    () => targetOptions.find((opt) => opt.key === effectiveTargetKey) ?? null,
    [effectiveTargetKey, targetOptions],
  );

  const compatibleDevices = useMemo(() => {
    if (!selectedTarget) return [];
    return selectedDevices.filter((dev) => isDeviceCompatible(selectedTarget.platforms, dev));
  }, [selectedDevices, selectedTarget]);

  const skippedCount = selectedDevices.length - compatibleDevices.length;

  const allCompatibleBusy = useMemo(() => {
    if (compatibleDevices.length === 0) return false;
    return compatibleDevices.every(
      (dev) =>
        Boolean(dev.lease) ||
        activeRuns.some((r) => r.targetKind === "device" && r.targetId === dev.deviceId),
    );
  }, [activeRuns, compatibleDevices]);

  const selectedQueuedCount = useMemo(
    () =>
      queuedRuns.filter((r) => r.targetKind === "device" && selectedIdSet.has(r.targetId)).length,
    [queuedRuns, selectedIdSet],
  );

  const latestRunByDevice = useMemo(() => {
    const map = new Map<string, RunSummaryItem>();
    for (const r of recentRuns) {
      if (r.targetKind === "device" && !map.has(r.targetId)) {
        map.set(r.targetId, r);
      }
    }
    return map;
  }, [recentRuns]);

  const allOnlineSelected = useMemo(() => {
    if (devices.length === 0 || selectedIds.length === 0) return false;
    const online = devices.filter((d) => d.enabled && d.connectionStatus !== "error");
    return online.length > 0 && online.every((d) => selectedIdSet.has(d.deviceId));
  }, [devices, selectedIds.length, selectedIdSet]);

  const deviceRows = useMemo(
    () =>
      devices.map((dev) => {
        const active = activeRuns.find(
          (r) => r.targetKind === "device" && r.targetId === dev.deviceId,
        );
        const qCount = queuedRuns.filter(
          (r) => r.targetKind === "device" && r.targetId === dev.deviceId,
        ).length;
        const last = latestRunByDevice.get(dev.deviceId);
        const lastSt = last ? formatRunStatus(last.status) : null;
        const runningLabel = formatActiveRunLabel(active, dev.lease?.ownerLabel);
        const hasErr = dev.connectionStatus === "error" && !runningLabel;
        const errorTooltip =
          hasErr && dev.lastError
            ? dev.nextRetryAt
              ? t("fleetBatch.retryTooltip", {
                  error: dev.lastError,
                  time: formatTime(dev.nextRetryAt),
                })
              : dev.lastError
            : undefined;
        return { dev, active, qCount, last, lastSt, runningLabel, hasErr, errorTooltip };
      }),
    [devices, activeRuns, queuedRuns, latestRunByDevice, t, formatTime],
  );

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
    if (!selectedTarget) return;

    if (compatibleDevices.length === 0) {
      onNotify(t("fleetBatch.warnUnsupportedPlatform", { label: selectedTarget.label }), {
        tone: "warn",
      });
      return;
    }

    setBusy(true);
    try {
      const results = await Promise.allSettled(
        compatibleDevices.map((dev) =>
          api.runScript(selectedTarget.scriptId, {
            targetKind: "device",
            targetId: dev.deviceId,
            entryId: selectedTarget.entryId,
            dryRun,
          }),
        ),
      );
      let startedCount = 0;
      let queuedCount = 0;
      const failuresByMsg = new Map<string, string[]>();
      let failedCount = 0;
      for (let i = 0; i < results.length; i += 1) {
        const res = results[i];
        const dev = compatibleDevices[i];
        if (!res || !dev) continue;
        if (res.status === "fulfilled") {
          if (res.value.item?.status === "queued") {
            queuedCount += 1;
          } else {
            startedCount += 1;
          }
        } else {
          failedCount += 1;
          const msg = res.reason instanceof Error ? res.reason.message : String(res.reason);
          const list = failuresByMsg.get(msg) ?? [];
          list.push(dev.name);
          failuresByMsg.set(msg, list);
        }
      }
      const okCount = startedCount + queuedCount;
      await onRefresh();
      if (failedCount === 0 && skippedCount === 0) {
        const title =
          queuedCount === 0
            ? t("fleetBatch.toastStarted", { count: startedCount, label: selectedTarget.label })
            : startedCount === 0
              ? t("fleetBatch.toastQueued", { count: queuedCount, label: selectedTarget.label })
              : t("fleetBatch.toastMixed", {
                  label: selectedTarget.label,
                  started: startedCount,
                  queued: queuedCount,
                });
        onNotify(title, { tone: startedCount > 0 ? "success" : "info" });
      } else {
        const skipNote =
          skippedCount > 0 ? t("fleetBatch.skippedNote", { count: skippedCount }) : "";
        const groupedErrors = Array.from(failuresByMsg.entries())
          .slice(0, 2)
          .map(([msg, devNames]) => `${devNames.join(", ")}: ${msg}`);
        const detail = [skipNote, ...groupedErrors].filter(Boolean).join("; ");
        onNotify(
          failedCount > 0
            ? t("fleetBatch.toastPartialWithFailed", { ok: okCount, failed: failedCount })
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
    if (selectedIds.length === 0 || selectedQueuedCount === 0) return;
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
  const runActionBaseLabel = allCompatibleBusy
    ? t("fleetBatch.batchEnqueue")
    : t("fleetBatch.batchRun");
  const runActionLabel =
    compatibleDevices.length > 0 && skippedCount > 0
      ? `${runActionBaseLabel} (${compatibleDevices.length}/${selectedDevices.length})`
      : runActionBaseLabel;
  const canSubmitBatchRun = !busy && Boolean(selectedTarget) && compatibleDevices.length > 0;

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
            {scriptsLoading ? (
              <span className="muted" style={{ fontSize: 12.5 }}>
                {t("common.loading")}
              </span>
            ) : targetOptions.length === 0 ? (
              <>
                <Badge tone="neutral">{t("fleetBatch.noDeviceScripts")}</Badge>
                {onOpenScriptsPage && (
                  <Button size="sm" variant="primary" onClick={onOpenScriptsPage}>
                    {t("fleetBatch.goManageScripts")}
                  </Button>
                )}
              </>
            ) : (
              <>
                <select
                  className="pl-select pl-fleet-batch-select"
                  aria-label={t("fleetBatch.selectScriptAria")}
                  value={effectiveTargetKey}
                  onChange={(e) => setTargetKey(e.target.value)}
                >
                  {targetOptions.map((opt) => {
                    const hasMatch = selectedDevices.some((dev) =>
                      isDeviceCompatible(opt.platforms, dev),
                    );
                    return (
                      <option key={opt.key} value={opt.key}>
                        {hasMatch
                          ? opt.label
                          : `${opt.label} (${t("fleetBatch.incompatiblePlatformShort")})`}
                      </option>
                    );
                  })}
                </select>
                {selectedTarget && compatibleDevices.length === 0 && (
                  <Badge tone="warn">{t("fleetBatch.incompatiblePlatformShort")}</Badge>
                )}
                <FilterChip active={dryRun} onClick={() => setDryRun((v) => !v)}>
                  {t("fleetBatch.dryRun")}
                </FilterChip>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!canSubmitBatchRun}
                  title={
                    selectedTarget && compatibleDevices.length === 0
                      ? t("fleetBatch.warnUnsupportedPlatform", { label: selectedTarget.label })
                      : undefined
                  }
                  onClick={() => void handleBatchRun()}
                >
                  <Play size={12} /> {runActionLabel}
                </Button>
              </>
            )}
            {(targetOptions.length > 0 || selectedQueuedCount > 0) && (
              <Button
                size="sm"
                disabled={busy || selectedQueuedCount === 0}
                title={selectedQueuedCount === 0 ? t("fleetBatch.noQueuedTasks") : undefined}
                onClick={() => setConfirmClearOpen(true)}
              >
                <Trash2 size={12} />{" "}
                {selectedQueuedCount > 0
                  ? t("fleetBatch.clearQueueWithCount", { count: selectedQueuedCount })
                  : t("fleetBatch.clearQueue")}
              </Button>
            )}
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
        <>
          <div className="pl-table-wrap pl-desktop-table">
            <table className="pl-table">
              <thead>
                <tr>
                  <th style={{ width: 34 }}>
                    <Checkbox
                      aria-label={t("fleetBatch.selectAllOnline")}
                      checked={allOnlineSelected}
                      onChange={toggleAllOnline}
                    />
                  </th>
                  <th>{t("fleetBatch.colDevice")}</th>
                  <th>{t("fleetBatch.colStatus")}</th>
                  <th>{t("fleetBatch.colQueue")}</th>
                  <th>{t("fleetBatch.colLastRun")}</th>
                  <th style={{ textAlign: "right" }}>{t("fleetBatch.colActions")}</th>
                </tr>
              </thead>
              <tbody>
                {deviceRows.map(
                  ({ dev, active, qCount, last, lastSt, runningLabel, hasErr, errorTooltip }) => (
                    <tr key={dev.deviceId}>
                      <td>
                        <Checkbox
                          aria-label={t("fleetBatch.selectDeviceAria", { name: dev.name })}
                          checked={selectedIdSet.has(dev.deviceId)}
                          onChange={() => toggleSelect(dev.deviceId)}
                        />
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{dev.name}</div>
                        <div className="muted mono" style={{ fontSize: 11.5 }}>
                          {dev.transportAddr && dev.transportAddr !== dev.name
                            ? `${formatPlatform(dev.platform)} · ${dev.transportAddr}`
                            : formatPlatform(dev.platform)}
                        </div>
                        {hasErr && dev.lastError && (
                          <div
                            className="pl-device-error-bar"
                            style={{ marginTop: 4, maxWidth: 260 }}
                            title={errorTooltip}
                          >
                            {dev.lastError}
                          </div>
                        )}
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
                          <Badge tone="info">
                            {t("fleetBatch.queuedCount", { count: qCount })}
                          </Badge>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        {last && lastSt ? (
                          <div
                            className="pl-fleet-last-run-inline"
                            title={`${lastSt.label} · ${last.label} · ${formatTimeShort(last.startedAt)}`}
                          >
                            <span
                              className="pl-fleet-last-run-status"
                              data-tone={lastSt.tone}
                              style={{ flexShrink: 0 }}
                            >
                              <span className="pl-fleet-last-run-dot" aria-hidden="true" />
                              <span>{lastSt.label}</span>
                            </span>
                            <span className="pl-fleet-last-run-inline-label truncate">
                              {last.label}
                            </span>
                            <span
                              className="muted mono tabular"
                              style={{ fontSize: 11.5, flexShrink: 0 }}
                            >
                              {formatTimeShort(last.startedAt)}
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
                  ),
                )}
              </tbody>
            </table>
          </div>

          <div className="pl-mobile-cards">
            <div className="pl-between" style={{ padding: "2px 2px 6px" }}>
              <label
                htmlFor={selectAllOnlineId}
                className="pl-row"
                style={{
                  gap: 8,
                  fontSize: 12.5,
                  color: "var(--text-secondary)",
                  cursor: "pointer",
                }}
              >
                <Checkbox
                  id={selectAllOnlineId}
                  aria-label={t("fleetBatch.selectAllOnline")}
                  checked={allOnlineSelected}
                  onChange={toggleAllOnline}
                />
                <span>{t("fleetBatch.selectAllOnline")}</span>
              </label>
              <span className="muted tabular" style={{ fontSize: 12 }}>
                {devices.length}
              </span>
            </div>
            {deviceRows.map(
              ({ dev, active, qCount, last, lastSt, runningLabel, hasErr, errorTooltip }) => (
                <div key={dev.deviceId} className="pl-mobile-card">
                  <div className="pl-mobile-card-head">
                    <div className="pl-row" style={{ gap: 8, minWidth: 0, flex: 1 }}>
                      <Checkbox
                        aria-label={t("fleetBatch.selectDeviceAria", { name: dev.name })}
                        checked={selectedIdSet.has(dev.deviceId)}
                        onChange={() => toggleSelect(dev.deviceId)}
                      />
                      <div style={{ minWidth: 0 }}>
                        <div className="pl-mobile-card-title truncate">{dev.name}</div>
                        <div className="muted mono truncate" style={{ fontSize: 11.5 }}>
                          {dev.transportAddr && dev.transportAddr !== dev.name
                            ? `${formatPlatform(dev.platform)} · ${dev.transportAddr}`
                            : formatPlatform(dev.platform)}
                        </div>
                      </div>
                    </div>
                    <div
                      className="pl-row"
                      style={{
                        gap: 6,
                        flexShrink: 0,
                        maxWidth: "52%",
                        justifyContent: "flex-end",
                        flexWrap: "wrap",
                      }}
                    >
                      <span
                        style={{ display: "inline-flex", maxWidth: "100%" }}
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
                              maxWidth: 140,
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
                      {qCount > 0 && (
                        <Badge tone="info">{t("fleetBatch.queuedCount", { count: qCount })}</Badge>
                      )}
                    </div>
                  </div>

                  {hasErr && dev.lastError && (
                    <div className="pl-device-error-bar" title={errorTooltip}>
                      {dev.lastError}
                    </div>
                  )}

                  {last && lastSt && (
                    <div
                      className="pl-fleet-last-run"
                      title={`${last.label} · ${formatTimeShort(last.startedAt)}`}
                    >
                      <div className="pl-fleet-last-run-top">
                        <span className="pl-fleet-last-run-status" data-tone={lastSt.tone}>
                          <span className="pl-fleet-last-run-dot" aria-hidden="true" />
                          <span>
                            {t("fleetBatch.colLastRun")} · {lastSt.label}
                          </span>
                        </span>
                        <span className="muted mono tabular" style={{ fontSize: 11 }}>
                          {formatTimeShort(last.startedAt)}
                        </span>
                      </div>
                      <div className="pl-fleet-last-run-label truncate">{last.label}</div>
                    </div>
                  )}

                  <div className="pl-mobile-card-foot">
                    <div className="pl-mobile-card-actions pl-fleet-mobile-actions">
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
                  </div>
                </div>
              ),
            )}
          </div>
        </>
      )}

      <ConfirmDialog
        open={confirmClearOpen}
        title={t("fleetBatch.confirmClearTitle")}
        message={t("fleetBatch.confirmClearMsg", {
          devices: selectedIds.length,
          count: selectedQueuedCount,
        })}
        danger
        confirmLabel={t("fleetBatch.confirmClearBtn")}
        onConfirm={() => void handleBatchClearQueues()}
        onClose={() => setConfirmClearOpen(false)}
      />
    </Card>
  );
}
