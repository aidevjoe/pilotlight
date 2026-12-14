import type { AppConfig } from "@pilot/contracts";
import { LayoutGrid, Monitor, Plus, Scan } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DeviceScreenConsoleHandle } from "../components/device/DeviceScreenConsole.js";
import { DeviceWallView } from "../components/device/DeviceWallView.js";
import {
  buildDefaultScriptParams,
  hasMissingRequiredParams,
  hasScriptParams,
  resolveScriptParams,
} from "../components/scripts/ScriptParamsForm.js";
import { Button, Card, ConfirmDialog, EmptyState, PageHeader } from "../components/ui/index.js";
import { api, type ScriptListItem } from "../lib/api/client.js";
import type { FleetDeviceItem, ScannedDeviceItem } from "../lib/api/types.js";
import { useI18n } from "../lib/i18n/index.js";
import {
  cancelQueueButtonLabel,
  findScopeQueuedRuns,
  findScopeRuns,
  type RunScope,
  runButtonLabel,
  stopButtonLabel,
  useAppStore,
} from "../lib/store.js";
import { DeviceFormModal, type DeviceFormTarget } from "./devices/DeviceFormModal.js";
import { DeviceListRail } from "./devices/DeviceListRail.js";
import { DeviceLogsColumn, type DeviceLogsTab } from "./devices/DeviceLogsColumn.js";
import { DeviceParamRunModal } from "./devices/DeviceParamRunModal.js";
import { DeviceScanModal } from "./devices/DeviceScanModal.js";
import { DeviceStageColumn } from "./devices/DeviceStageColumn.js";
import type {
  ParamRunTarget,
  QuickRunEntry,
  QuickRunGroup,
  QuickRunState,
} from "./devices/types.js";

const STAGE_LAYOUT_STORAGE_KEY = "pilotlight.devices.stageLayout";

type StageLayoutPref = "auto" | "wide" | "split";

function loadStageLayoutPref(): StageLayoutPref {
  try {
    const raw = window.localStorage.getItem(STAGE_LAYOUT_STORAGE_KEY);
    if (raw === "wide" || raw === "split" || raw === "auto") return raw;
  } catch {
    // ignore storage errors
  }
  return "auto";
}

export function DevicesPage() {
  const { t } = useI18n();
  const {
    devices,
    devicesLoading,
    refreshDevices,
    activeDeviceId,
    setActiveDeviceId,
    syncTargetIds,
    setSyncTargetIds,
    toggleSyncTarget,
    clearSyncTargets,
    status,
    monitorOpen,
    pushToast,
    refreshStatus,
    navigate,
    subTab,
    activeRuns,
    queuedRuns,
    activeInterventions,
    isRunPending,
    markRunsPending,
    clearRunsPending,
    stopScopeRuns,
  } = useAppStore();

  const [viewMode, setViewMode] = useState<"workbench" | "wall">("workbench");
  const [scanned, setScanned] = useState<ScannedDeviceItem[]>([]);
  const [scanModalOpen, setScanModalOpen] = useState(false);
  const [appConfig, setAppConfig] = useState<AppConfig | null>(null);
  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [scanning, setScanning] = useState(false);

  const [selectedId, setSelectedId] = useState<string>("");
  const [streamPaused, setStreamPaused] = useState(false);
  const [logsTab, setLogsTab] = useState<DeviceLogsTab>("run");
  const [stageScreenSize, setStageScreenSize] = useState<{ width: number; height: number } | null>(
    null,
  );
  const [stageLayoutPref, setStageLayoutPref] = useState<StageLayoutPref>(loadStageLayoutPref);
  const screenConsoleRef = useRef<DeviceScreenConsoleHandle | null>(null);

  const [formTarget, setFormTarget] = useState<DeviceFormTarget | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<FleetDeviceItem | null>(null);
  const [paramRunModal, setParamRunModal] = useState<ParamRunTarget | null>(null);
  const [paramRunValues, setParamRunValues] = useState<Record<string, unknown>>({});
  const [paramRunning, setParamRunning] = useState(false);
  const [stoppingKey, setStoppingKey] = useState<string | null>(null);

  // 在单机控台取消某个同步目标时，若列表中仅剩当前主控机自身（幽灵选中态），一并清空
  const handleWorkbenchToggleSync = useCallback(
    (id: string) => {
      setSyncTargetIds((prev) => {
        const next = prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id];
        if (selectedId && next.length === 1 && next[0] === selectedId) {
          return [];
        }
        return next;
      });
    },
    [selectedId, setSyncTargetIds],
  );

  const loadAux = useCallback(async () => {
    const [cfg, scRes] = await Promise.all([
      api.getConfig().catch(() => null),
      api.listScripts().catch(() => ({ items: [] as ScriptListItem[] })),
    ]);
    if (cfg) {
      setAppConfig(cfg);
    }
    setScripts(scRes.items);
  }, []);

  useEffect(() => {
    void refreshDevices();
    void loadAux();
  }, [refreshDevices, loadAux]);

  useEffect(() => {
    if (subTab && devices.some((d) => d.deviceId === subTab)) {
      setSelectedId(subTab);
      setViewMode("workbench");
      return;
    }
    setSelectedId((prev) => {
      if (prev && devices.some((d) => d.deviceId === prev)) return prev;
      if (activeDeviceId && devices.some((d) => d.deviceId === activeDeviceId)) {
        return activeDeviceId;
      }
      return devices[0]?.deviceId ?? "";
    });
  }, [subTab, devices, activeDeviceId]);

  useEffect(() => {
    if (selectedId && selectedId !== activeDeviceId) {
      setActiveDeviceId(selectedId);
    }
  }, [selectedId, activeDeviceId, setActiveDeviceId]);

  const selectedDev = useMemo(
    () => devices.find((d) => d.deviceId === selectedId) ?? null,
    [devices, selectedId],
  );

  useEffect(() => {
    if (selectedDev?.platform !== "android" && logsTab === "logcat") {
      setLogsTab("run");
    }
  }, [selectedDev?.platform, logsTab]);

  const selectedDeviceId = selectedDev?.deviceId ?? "";
  useEffect(() => {
    if (!selectedDeviceId) {
      setStageScreenSize(null);
      return;
    }
    setStageScreenSize(null);
  }, [selectedDeviceId]);

  const isStageLandscape = Boolean(
    stageScreenSize && stageScreenSize.width > stageScreenSize.height,
  );
  const isWideStageLayout =
    stageLayoutPref === "wide" || (stageLayoutPref === "auto" && isStageLandscape);

  const handleToggleWideLayout = useCallback(() => {
    const next: StageLayoutPref = isWideStageLayout
      ? isStageLandscape
        ? "split"
        : "auto"
      : isStageLandscape
        ? "auto"
        : "wide";
    setStageLayoutPref(next);
    try {
      window.localStorage.setItem(STAGE_LAYOUT_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  }, [isStageLandscape, isWideStageLayout]);

  const deviceActiveRun = useMemo(() => {
    if (!selectedDev) return null;
    return (
      status?.activeRuns.find(
        (r) => r.targetKind === "device" && r.targetId === selectedDev.deviceId,
      ) ?? null
    );
  }, [selectedDev, status?.activeRuns]);

  const selectDevice = useCallback(
    (dev: FleetDeviceItem) => {
      setSelectedId(dev.deviceId);
      setActiveDeviceId(dev.deviceId);
      navigate("devices", dev.deviceId);
    },
    [navigate, setActiveDeviceId],
  );

  const handleScan = useCallback(async () => {
    setScanning(true);
    try {
      const res = await api.scanDevices();
      setScanned(res.items);
      setScanModalOpen(true);
      pushToast(t("devices.scan.foundToast", { count: res.items.length }), { tone: "info" });
    } catch (err) {
      pushToast(t("devices.scan.failedToast"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setScanning(false);
    }
  }, [pushToast, t]);

  const openCreate = useCallback((preset?: ScannedDeviceItem) => {
    setScanModalOpen(false);
    setFormTarget({ mode: "create", preset });
  }, []);

  const openEdit = useCallback((dev: FleetDeviceItem) => {
    setFormTarget({ mode: "edit", device: dev });
  }, []);

  // 为当前选中设备筛选可快捷运行的脚本列表，并按所属脚本套件分组展示
  const quickRunGroups = useMemo<QuickRunGroup[]>(() => {
    if (!selectedDev) return [];
    const groups: QuickRunGroup[] = [];
    for (const sc of scripts) {
      if (!sc.enabled) continue;
      if (sc.entries && sc.entries.length > 0) {
        const groupItems: QuickRunEntry[] = [];
        for (const entry of sc.entries) {
          if (!entry.enabled) continue;
          const plats = entry.platforms ?? sc.platforms;
          if (plats && plats.length > 0 && !plats.includes(selectedDev.platform)) continue;
          groupItems.push({
            key: `${sc.scriptId}:${entry.id}`,
            scriptId: sc.scriptId,
            entryId: entry.id,
            title: entry.name,
            name: `${sc.name} · ${entry.name}`,
            schema: entry.params ?? sc.params,
            savedParams: entry.savedParams,
          });
        }
        if (groupItems.length > 0) {
          groups.push({
            key: sc.scriptId,
            groupTitle: sc.name,
            appName: sc.targetApp?.name,
            items: groupItems,
          });
        }
      } else {
        if (
          sc.platforms &&
          sc.platforms.length > 0 &&
          !sc.platforms.includes(selectedDev.platform)
        ) {
          continue;
        }
        groups.push({
          key: sc.scriptId,
          appName: sc.targetApp?.name,
          items: [
            {
              key: sc.scriptId,
              scriptId: sc.scriptId,
              title: sc.name,
              subtitle: sc.targetApp?.name,
              name: sc.name,
              schema: sc.params,
              savedParams: sc.savedParams,
            },
          ],
        });
      }
    }
    return groups;
  }, [scripts, selectedDev]);

  const quickRunState = useCallback(
    (item: Pick<QuickRunEntry, "scriptId" | "entryId">, baseLabel?: string): QuickRunState => {
      const resolvedBase = baseLabel ?? t("devices.quickRun.runBtn");
      if (!selectedDev) {
        return {
          busy: false,
          label: resolvedBase,
          runIds: [],
          runningCount: 0,
          queuedRunIds: [],
          queuedCount: 0,
          queuePosition: undefined,
          stopLabel: resolvedBase,
          cancelQueueLabel: t("devices.quickRun.cancelShort"),
        };
      }
      const scope: RunScope = {
        scriptId: item.scriptId,
        entryId: item.entryId,
        targetIds: [selectedDev.deviceId],
      };
      const scopeRuns = findScopeRuns(activeRuns, scope);
      const scopeQueued = findScopeQueuedRuns(queuedRuns, scope);
      const runningCount = scopeRuns.length;
      const queuedCount = scopeQueued.length;
      const pending = isRunPending(scope);
      return {
        busy: runningCount > 0 || queuedCount > 0 || pending,
        runningCount,
        runIds: scopeRuns.map((r) => r.runId),
        queuedCount,
        queuedRunIds: scopeQueued.map((r) => r.runId),
        queuePosition: scopeQueued[0]?.queuePosition,
        label: runButtonLabel({
          runningCount,
          pending,
          deviceCount: 1,
          baseLabel: resolvedBase,
        }),
        stopLabel: stopButtonLabel(runningCount),
        cancelQueueLabel: cancelQueueButtonLabel({
          queuedCount,
          singleDevice: true,
        }),
      };
    },
    [activeRuns, queuedRuns, isRunPending, selectedDev, t],
  );

  const stopQuickRuns = useCallback(
    async (key: string, runIds: string[], name: string, isQueued = false) => {
      if (runIds.length === 0) return;
      setStoppingKey(key);
      try {
        const { stopped, failed } = await stopScopeRuns(
          runIds,
          isQueued ? t("devices.quickRun.stopReasonQueued") : t("devices.quickRun.stopReasonUser"),
        );
        if (failed > 0) {
          pushToast(
            isQueued ? t("devices.quickRun.cancelQueuePartial") : t("devices.quickRun.stopPartial"),
            {
              tone: "warn",
              detail: t("devices.quickRun.stopPartialDetail", { stopped, failed, name }),
            },
          );
        } else {
          pushToast(
            isQueued
              ? t("devices.quickRun.cancelledQueue", { name })
              : t("devices.quickRun.stopped", { name }),
            { tone: "info" },
          );
        }
      } finally {
        setStoppingKey(null);
      }
    },
    [pushToast, stopScopeRuns, t],
  );

  const launchQuickRun = async (
    item: Pick<QuickRunEntry, "scriptId" | "entryId" | "name">,
    params?: Record<string, unknown>,
  ) => {
    if (!selectedDev) return;
    const scope: RunScope = {
      scriptId: item.scriptId,
      entryId: item.entryId,
      targetIds: [selectedDev.deviceId],
    };
    markRunsPending(scope);
    try {
      const res = await api.runScript(item.scriptId, {
        targetKind: "device",
        targetId: selectedDev.deviceId,
        entryId: item.entryId,
        ...(params ? { params } : {}),
      });
      if (res.item?.status === "queued") {
        const pos = res.item.queuePosition
          ? t("devices.quickRun.queuedPosDetail", { pos: res.item.queuePosition })
          : t("devices.quickRun.queuedDetail");
        pushToast(t("devices.quickRun.queuedToast", { name: item.name }), {
          tone: "info",
          detail: `${selectedDev.name} · ${pos}`,
        });
      } else {
        pushToast(t("devices.quickRun.startedToast", { name: item.name }), {
          tone: "success",
          detail: selectedDev.name,
        });
      }
      await refreshStatus();
    } catch (err) {
      pushToast(t("devices.quickRun.startFailed"), { tone: "danger", detail: String(err) });
    } finally {
      clearRunsPending(scope);
    }
  };

  const handleQuickRun = (item: QuickRunEntry, forceParamsModal = false) => {
    if (!selectedDev) return;
    const hasParams = Boolean(hasScriptParams(item.schema) && item.schema);
    const savedParams = hasParams ? resolveScriptParams(item.schema, item.savedParams) : undefined;
    if (
      (forceParamsModal || (hasParams && hasMissingRequiredParams(item.schema, savedParams))) &&
      item.schema
    ) {
      setParamRunValues(savedParams ?? buildDefaultScriptParams(item.schema));
      setParamRunModal({
        scriptId: item.scriptId,
        entryId: item.entryId,
        displayName: item.name,
        schema: item.schema,
      });
      return;
    }
    void launchQuickRun(item, savedParams);
  };

  const confirmParameterizedRun = async () => {
    if (!paramRunModal || !selectedDev) return;
    setParamRunning(true);
    try {
      const res = await api.saveScriptParams(paramRunModal.scriptId, {
        entryId: paramRunModal.entryId,
        params: paramRunValues,
      });
      setScripts((prev) =>
        prev.map((sc) => {
          if (sc.scriptId !== paramRunModal.scriptId) return sc;
          if (paramRunModal.entryId && sc.entries) {
            return {
              ...sc,
              entries: sc.entries.map((entry) =>
                entry.id === paramRunModal.entryId
                  ? { ...entry, savedParams: res.savedParams }
                  : entry,
              ),
            };
          }
          return { ...sc, savedParams: res.savedParams };
        }),
      );
      await launchQuickRun(
        {
          scriptId: paramRunModal.scriptId,
          entryId: paramRunModal.entryId,
          name: paramRunModal.displayName,
        },
        paramRunValues,
      );
      setParamRunModal(null);
    } catch (e) {
      pushToast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    } finally {
      setParamRunning(false);
    }
  };

  return (
    <>
      <PageHeader
        title={t("devices.page.title")}
        subtitle={t("devices.page.subtitle")}
        actions={
          devices.length > 0 ? (
            <div
              className="pl-segmented"
              role="tablist"
              aria-label={t("devices.page.viewSwitchAria")}
            >
              <button
                type="button"
                role="tab"
                className="pl-segmented-btn"
                aria-selected={viewMode === "workbench"}
                data-active={viewMode === "workbench" ? "true" : undefined}
                onClick={() => setViewMode("workbench")}
              >
                <span className="pl-row" style={{ gap: 5 }}>
                  <Monitor size={13} /> {t("devices.page.viewWorkbench")}
                </span>
              </button>
              <button
                type="button"
                role="tab"
                className="pl-segmented-btn"
                aria-selected={viewMode === "wall"}
                data-active={viewMode === "wall" ? "true" : undefined}
                onClick={() => setViewMode("wall")}
              >
                <span className="pl-row" style={{ gap: 5 }}>
                  <LayoutGrid size={13} /> {t("devices.page.viewWall", { count: devices.length })}
                </span>
              </button>
            </div>
          ) : undefined
        }
      />

      {devicesLoading ? (
        <div className="pl-split-workbench" aria-busy="true">
          <div className="pl-workbench-rail">
            <Card className="pl-device-list-card">
              <div className="pl-between">
                <div className="pl-skeleton" style={{ width: 96, height: 16 }} />
                <div className="pl-row" style={{ gap: 6 }}>
                  <div className="pl-skeleton" style={{ width: 54, height: 28, borderRadius: 7 }} />
                  <div className="pl-skeleton" style={{ width: 28, height: 28, borderRadius: 7 }} />
                </div>
              </div>
              <div className="pl-device-list-col">
                {[0, 1].map((idx) => (
                  <div key={`sk-dev-${idx}`} className="pl-skeleton-item">
                    <div style={{ display: "flex", flexDirection: "column", gap: 7, flex: 1 }}>
                      <div
                        className="pl-skeleton"
                        style={{ width: idx === 0 ? "64%" : "52%", height: 15 }}
                      />
                      <div
                        className="pl-skeleton"
                        style={{ width: idx === 0 ? "82%" : "70%", height: 12 }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </Card>
            <Card className="pl-quickrun-card">
              <div className="pl-between">
                <div className="pl-skeleton" style={{ width: 112, height: 16 }} />
                <div className="pl-skeleton" style={{ width: 52, height: 22, borderRadius: 999 }} />
              </div>
              <div className="pl-skeleton-list">
                {[0, 1, 2].map((idx) => (
                  <div key={`sk-qr-${idx}`} className="pl-skeleton-item">
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: 1 }}>
                      <div
                        className="pl-skeleton"
                        style={{ width: `${68 - idx * 10}%`, height: 14 }}
                      />
                      <div className="pl-skeleton" style={{ width: "44%", height: 11 }} />
                    </div>
                    <div
                      className="pl-skeleton"
                      style={{ width: 56, height: 28, borderRadius: 7 }}
                    />
                  </div>
                ))}
              </div>
            </Card>
          </div>
          <div className="pl-device-stage-col">
            <Card>
              <div className="pl-stage-header">
                <div className="pl-row" style={{ gap: 8 }}>
                  <div className="pl-skeleton" style={{ width: 120, height: 18 }} />
                  <div
                    className="pl-skeleton"
                    style={{ width: 56, height: 20, borderRadius: 999 }}
                  />
                </div>
                <div
                  className="pl-skeleton"
                  style={{ width: 132, height: 30, borderRadius: 999 }}
                />
              </div>
              <div className="pl-screen-stage">
                <div className="pl-skeleton pl-skeleton-phone-screen" />
              </div>
              <div
                className="pl-skeleton"
                style={{ width: "100%", height: 36, borderRadius: 10 }}
              />
            </Card>
          </div>
          <div className="pl-device-logs-col">
            <Card>
              <div className="pl-between">
                <div className="pl-skeleton" style={{ width: 116, height: 16 }} />
                <div className="pl-row" style={{ gap: 6 }}>
                  <div className="pl-skeleton" style={{ width: 64, height: 28, borderRadius: 7 }} />
                  <div className="pl-skeleton" style={{ width: 64, height: 28, borderRadius: 7 }} />
                </div>
              </div>
              <div className="pl-skeleton" style={{ width: "100%", height: 34, borderRadius: 8 }} />
              <div className="pl-skeleton-log-box">
                {[0, 1, 2, 3, 4, 5, 6].map((idx) => (
                  <div
                    key={`sk-dlog-${idx}`}
                    className="pl-skeleton"
                    style={{ width: `${92 - (idx % 3) * 14}%`, height: 13 }}
                  />
                ))}
              </div>
            </Card>
          </div>
        </div>
      ) : devices.length === 0 ? (
        <Card>
          <EmptyState
            title={t("devices.page.emptyTitle")}
            detail={t("devices.page.emptyDetail")}
            action={
              <div className="pl-row">
                <Button onClick={() => void handleScan()} disabled={scanning}>
                  <Scan size={14} />{" "}
                  {scanning ? t("devices.page.scanning") : t("devices.page.scanDevices")}
                </Button>
                <Button variant="primary" onClick={() => openCreate()}>
                  <Plus size={14} /> {t("devices.page.addManual")}
                </Button>
              </div>
            }
          />
        </Card>
      ) : viewMode === "wall" ? (
        <DeviceWallView
          devices={devices}
          activeRuns={activeRuns}
          activeInterventions={activeInterventions}
          syncTargetIds={syncTargetIds}
          onToggleSyncTarget={toggleSyncTarget}
          onClearSyncTargets={clearSyncTargets}
          onOpenDevice={(dev) => {
            selectDevice(dev);
            setViewMode("workbench");
          }}
        />
      ) : (
        <div className="pl-split-workbench" data-layout={isWideStageLayout ? "wide" : "split"}>
          <DeviceListRail
            devices={devices}
            selectedDev={selectedDev}
            activeRuns={activeRuns}
            queuedRuns={queuedRuns}
            activeInterventions={activeInterventions}
            scanning={scanning}
            streamPaused={streamPaused}
            quickRunGroups={quickRunGroups}
            stoppingKey={stoppingKey}
            getQuickRunState={quickRunState}
            onScan={() => void handleScan()}
            onOpenCreate={() => openCreate()}
            onSelectDevice={selectDevice}
            onTogglePause={() => screenConsoleRef.current?.togglePause()}
            onEditDevice={openEdit}
            onDeleteDevice={setConfirmDelete}
            onNavigateAutomation={(deviceId) => {
              if (deviceId) setActiveDeviceId(deviceId);
              navigate("automation", "installed");
            }}
            onQuickRun={handleQuickRun}
            onStopQuickRuns={(key, runIds, name, isQueued) =>
              void stopQuickRuns(key, runIds, name, isQueued)
            }
          />

          {selectedDev && (
            <DeviceStageColumn
              selectedDev={selectedDev}
              devices={devices}
              appConfig={appConfig}
              monitorOpen={monitorOpen}
              hasActiveRun={Boolean(deviceActiveRun)}
              syncTargetIds={syncTargetIds}
              streamPaused={streamPaused}
              logcatActive={logsTab === "logcat"}
              onToggleLogcat={() => setLogsTab((prev) => (prev === "logcat" ? "run" : "logcat"))}
              isWideLayout={isWideStageLayout}
              autoLandscape={stageLayoutPref === "auto" && isStageLandscape}
              onToggleWideLayout={handleToggleWideLayout}
              onScreenSizeChange={setStageScreenSize}
              screenConsoleRef={screenConsoleRef}
              onPausedChange={setStreamPaused}
              onToggleSyncTarget={handleWorkbenchToggleSync}
              onClearSyncTargets={clearSyncTargets}
              onOpenCastingSettings={() => navigate("settings", "casting")}
              onScriptCreated={() => void loadAux()}
            />
          )}

          {selectedDev && (
            <DeviceLogsColumn
              selectedDev={selectedDev}
              deviceActiveRun={deviceActiveRun}
              activeTab={logsTab}
              onTabChange={setLogsTab}
            />
          )}
        </div>
      )}

      <DeviceScanModal
        open={scanModalOpen}
        scanned={scanned}
        scanning={scanning}
        onRescan={() => void handleScan()}
        onSelectScanned={openCreate}
        onAddManual={() => openCreate()}
        onClose={() => setScanModalOpen(false)}
      />

      <DeviceFormModal
        target={formTarget}
        onClose={() => setFormTarget(null)}
        onSaved={async (createdId) => {
          if (createdId) setSelectedId(createdId);
          await refreshDevices();
        }}
        onRequestDelete={setConfirmDelete}
      />

      <DeviceParamRunModal
        target={paramRunModal}
        values={paramRunValues}
        running={paramRunning}
        stoppingKey={stoppingKey}
        getQuickRunState={quickRunState}
        onChangeValues={setParamRunValues}
        onConfirm={() => void confirmParameterizedRun()}
        onStopQuickRuns={(key, runIds, name, isQueued) =>
          void stopQuickRuns(key, runIds, name, isQueued)
        }
        onClose={() => setParamRunModal(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title={t("devices.confirm.deleteTitle")}
        message={t("devices.confirm.deleteMessage", {
          name: confirmDelete?.name ?? "",
          id: confirmDelete?.deviceId ?? "",
        })}
        danger
        confirmLabel={t("devices.confirm.deleteConfirm")}
        onConfirm={() => {
          if (!confirmDelete) return;
          void api
            .deleteDevice(confirmDelete.deviceId)
            .then(() => {
              pushToast(t("devices.confirm.deletedToast"), { tone: "info" });
              return refreshDevices();
            })
            .catch((err) =>
              pushToast(t("devices.confirm.deleteFailedToast"), {
                tone: "danger",
                detail: String(err),
              }),
            );
        }}
        onClose={() => setConfirmDelete(null)}
      />
    </>
  );
}
