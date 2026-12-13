import type { AppConfig } from "@pilot/contracts";
import {
  Camera,
  CircleDot,
  Compass,
  Crop,
  Crosshair,
  HeartPulse,
  Maximize2,
  Radio,
  RefreshCw,
  ScanSearch,
  Search,
  Sparkles,
  Terminal,
  Wrench,
} from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import {
  type ConsoleToolboxState,
  DeviceScreenConsole,
  type DeviceScreenConsoleHandle,
} from "../../components/device/DeviceScreenConsole.js";
import { HAS_WEBCODECS } from "../../components/device/DeviceScreenPlayer.js";
import { Badge, Button, Card, Drawer } from "../../components/ui/index.js";
import { api } from "../../lib/api/client.js";
import type {
  DeviceHealthPayload,
  FleetDeviceItem,
  IosSwiptStatePayload,
  ScrcpyScreenSummary,
} from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";

interface DeviceStageColumnProps {
  selectedDev: FleetDeviceItem;
  devices: FleetDeviceItem[];
  appConfig: AppConfig | null;
  monitorOpen: boolean;
  hasActiveRun: boolean;
  syncTargetIds: string[];
  streamPaused: boolean;
  logcatActive?: boolean;
  screenConsoleRef: RefObject<DeviceScreenConsoleHandle | null>;
  onPausedChange: (paused: boolean) => void;
  onToggleLogcat?: () => void;
  onToggleSyncTarget: (id: string) => void;
  onClearSyncTargets: () => void;
  onOpenCastingSettings: () => void;
  onScriptCreated: () => void;
}

export function DeviceStageColumn({
  selectedDev,
  devices,
  appConfig,
  monitorOpen,
  hasActiveRun,
  syncTargetIds,
  streamPaused,
  logcatActive,
  screenConsoleRef,
  onPausedChange,
  onToggleLogcat,
  onToggleSyncTarget,
  onClearSyncTargets,
  onOpenCastingSettings,
  onScriptCreated,
}: DeviceStageColumnProps) {
  const { t } = useI18n();
  const { refreshDevices, pushToast, activeRuns } = useAppStore();

  const [diagOpen, setDiagOpen] = useState(false);
  const [diagBusy, setDiagBusy] = useState<"health" | "ocrTest" | "ensureOcr" | "updateOcr" | null>(
    null,
  );
  const [healthMap, setHealthMap] = useState<Record<string, DeviceHealthPayload>>({});
  const [streamStatus, setStreamStatus] = useState("");
  const [ocrResult, setOcrResult] = useState("");
  const [screenSummary, setScreenSummary] = useState<ScrcpyScreenSummary | null>(null);
  const [iosPowerState, setIosPowerState] = useState<IosSwiptStatePayload | null>(null);

  const [toolboxOpen, setToolboxOpen] = useState(false);
  const [capturingScreenshot, setCapturingScreenshot] = useState(false);
  const toolboxRef = useRef<HTMLDivElement | null>(null);
  const [toolboxState, setToolboxState] = useState<ConsoleToolboxState>({
    recording: false,
    recorderOpen: false,
    probeOpen: false,
    xrayActive: false,
    xrayLoading: false,
    logcatOpen: false,
  });

  const iosCastDisabled = selectedDev.platform === "ios" && appConfig?.iosCast?.mode === "off";
  const effectiveLogcatOpen = Boolean(logcatActive ?? toolboxState.logcatOpen);
  const hasActiveTool =
    toolboxState.recording ||
    toolboxState.recorderOpen ||
    toolboxState.probeOpen ||
    toolboxState.xrayActive ||
    effectiveLogcatOpen ||
    diagOpen;

  useEffect(() => {
    if (!toolboxOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (toolboxRef.current && !toolboxRef.current.contains(e.target as Node)) {
        setToolboxOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setToolboxOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [toolboxOpen]);

  useEffect(() => {
    if (!selectedDev.deviceId) return;
    setScreenSummary(null);
    setIosPowerState(null);
    onPausedChange(false);
    setOcrResult("");
    if (iosCastDisabled) {
      setStreamStatus(t("devices.console.iosCastOff"));
    }
  }, [selectedDev.deviceId, iosCastDisabled, onPausedChange, t]);

  const checkHealth = async (id: string) => {
    if (diagBusy) return;
    setDiagBusy("health");
    try {
      const h = await api.getDeviceHealth(id);
      setHealthMap((prev) => ({ ...prev, [id]: h }));
      void refreshDevices();
      if (h.adbState === "unauthorized") {
        pushToast(t("devices.diag.healthUnauthorized"), { tone: "warn" });
      } else {
        pushToast(
          t("devices.diag.healthStatus", {
            state: h.adbState === "online" ? t("devices.diag.online") : h.adbState,
          }),
          {
            tone: h.adbState === "online" ? "success" : "danger",
          },
        );
      }
    } catch (err) {
      pushToast(t("devices.diag.healthFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDiagBusy(null);
    }
  };

  const runOcrTest = async (id: string) => {
    if (diagBusy) return;
    setDiagBusy("ocrTest");
    try {
      const res = await api.testDeviceOcr(id);
      setDiagOpen(true);
      const degraded = res.warnings?.find((w) => w.code === "NO_COORDINATES");
      const engine = res.engine ? `${res.engine.provider}/${res.engine.name}` : res.backend;
      const header = degraded
        ? t("devices.diag.ocrNoCoordsHeader", {
            engine,
            ms: res.latencyMs,
            count: res.unpositionedText?.length ?? 0,
          })
        : t("devices.diag.ocrHeader", {
            engine,
            ms: res.latencyMs,
            count: res.nodeCount,
          });
      setOcrResult(
        `${header}\n${res.nodes
          .slice(0, 12)
          .map((n) => n.text)
          .join(
            " | ",
          )}${res.unpositionedText?.length ? `\n${t("devices.diag.ocrTextOnlyPrefix")}${res.unpositionedText.slice(0, 12).join(" | ")}` : ""}`,
      );
      if (degraded) {
        pushToast(t("devices.diag.ocrNoCoordsToast"), { tone: "warn" });
      } else {
        pushToast(t("devices.diag.ocrSuccessToast", { count: res.nodeCount }), { tone: "success" });
      }
    } catch (err) {
      pushToast(t("devices.diag.ocrFailedToast"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDiagBusy(null);
    }
  };

  const clipboardSyncEnabled = appConfig?.scrcpy?.clipboardSync !== false;
  const selectedHealth = healthMap[selectedDev.deviceId];
  const resolvedStreamStatus = streamStatus || t("devices.stream.notConnected");
  const isStreamConnected = resolvedStreamStatus === t("monitor.statusConnected");
  const isStreamOffline =
    resolvedStreamStatus === t("devices.stream.error") ||
    resolvedStreamStatus === t("devices.stream.disconnected");

  return (
    <div className="pl-device-stage-col">
      <Card>
        <header className="pl-stage-header">
          <div className="pl-stage-identity">
            <span
              role="img"
              className="pl-status-dot"
              data-state={isStreamConnected ? "online" : isStreamOffline ? "offline" : undefined}
              title={t("devices.stage.statusAria", { status: resolvedStreamStatus })}
              aria-label={t("devices.stage.statusAria", { status: resolvedStreamStatus })}
            />
            <h2 className="pl-stage-title" title={selectedDev.name}>
              {selectedDev.name}
            </h2>
            {!isStreamConnected && <Badge tone="amber">{resolvedStreamStatus}</Badge>}
            {selectedDev.platform === "android" &&
              screenSummary &&
              screenSummary.screenOn !== null && (
                <Badge tone={screenSummary.screenOn === false ? "success" : "neutral"} dot>
                  {screenSummary.screenOn === false
                    ? t("devices.stage.screenOff")
                    : t("devices.stage.screenOn")}
                  {screenSummary.guardEnabled ? t("devices.stage.guarding") : ""}
                </Badge>
              )}
            {selectedDev.platform === "ios" && iosPowerState && (
              <Badge
                tone={
                  !iosPowerState.isAwake || iosPowerState.locked || iosPowerState.manualLocked
                    ? "warn"
                    : "success"
                }
                dot
              >
                {!iosPowerState.isAwake || iosPowerState.locked || iosPowerState.manualLocked
                  ? iosPowerState.manualLocked
                    ? t("devices.stage.iosManualLocked")
                    : t("devices.stage.iosLocked")
                  : t("devices.stage.iosUnlocked")}
              </Badge>
            )}
          </div>
          <div className="pl-stage-actions">
            <div className="pl-stage-icon-group">
              <div className="pl-toolbox-wrap" ref={toolboxRef}>
                <button
                  type="button"
                  className="pl-stage-icon-btn"
                  data-active={toolboxOpen || hasActiveTool ? "true" : undefined}
                  aria-haspopup="menu"
                  aria-expanded={toolboxOpen}
                  title={t("devices.toolbox.title")}
                  aria-label={t("devices.toolbox.title")}
                  onClick={() => setToolboxOpen((v) => !v)}
                >
                  <Wrench size={14} />
                  {hasActiveTool && <span className="pl-toolbox-dot" aria-hidden="true" />}
                </button>
                {toolboxOpen && (
                  <div className="pl-toolbox-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      className="pl-toolbox-item"
                      onClick={() => {
                        setToolboxOpen(false);
                        screenConsoleRef.current?.openTools("elements");
                      }}
                    >
                      <Crosshair size={14} />
                      <span>{t("devices.toolbox.inspect")}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="pl-toolbox-item"
                      onClick={() => {
                        setToolboxOpen(false);
                        screenConsoleRef.current?.openTools("template");
                      }}
                    >
                      <Crop size={14} />
                      <span>{t("devices.toolbox.template")}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="pl-toolbox-item"
                      disabled={capturingScreenshot}
                      onClick={() => {
                        setToolboxOpen(false);
                        if (capturingScreenshot) return;
                        setCapturingScreenshot(true);
                        void api
                          .fetchScreenshotBlob(selectedDev.deviceId)
                          .then(({ blob, mime }) => {
                            const ext = mime.includes("png") ? "png" : "jpg";
                            const safeId = selectedDev.deviceId.replace(/[^a-zA-Z0-9._-]/g, "_");
                            const stamp = new Date()
                              .toISOString()
                              .replace(/[:.]/g, "-")
                              .slice(0, 19);
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement("a");
                            a.href = url;
                            a.download = `pilotlight-${safeId}-${stamp}.${ext}`;
                            a.click();
                            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                            pushToast(t("devices.tools.savedFullToast"), {
                              tone: "success",
                              detail: a.download,
                            });
                          })
                          .catch((err) =>
                            pushToast(t("devices.toolbox.screenshotFailed"), {
                              tone: "danger",
                              detail: err instanceof Error ? err.message : String(err),
                            }),
                          )
                          .finally(() => setCapturingScreenshot(false));
                      }}
                    >
                      <Camera size={14} />
                      <span>{t("devices.toolbox.screenshot")}</span>
                    </button>
                    <div className="pl-toolbox-divider" aria-hidden="true" />
                    <button
                      type="button"
                      role="menuitem"
                      className="pl-toolbox-item"
                      disabled={streamPaused}
                      data-active={
                        toolboxState.recording || toolboxState.recorderOpen ? "true" : undefined
                      }
                      onClick={() => {
                        setToolboxOpen(false);
                        screenConsoleRef.current?.toggleRecorder();
                      }}
                    >
                      <CircleDot
                        size={14}
                        style={
                          toolboxState.recording
                            ? { color: "var(--status-danger, #ef4444)" }
                            : undefined
                        }
                      />
                      <span>
                        {toolboxState.recording
                          ? t("devices.toolbox.recordStop")
                          : t("devices.toolbox.record")}
                      </span>
                      {(toolboxState.recording || toolboxState.recorderOpen) && (
                        <span className="pl-toolbox-item-badge">
                          {t("devices.toolbox.activeTag")}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="pl-toolbox-item"
                      disabled={streamPaused || toolboxState.xrayLoading}
                      data-active={toolboxState.xrayActive ? "true" : undefined}
                      onClick={() => {
                        setToolboxOpen(false);
                        screenConsoleRef.current?.toggleXray();
                      }}
                    >
                      <ScanSearch size={14} />
                      <span>{t("devices.toolbox.xray")}</span>
                      {toolboxState.xrayActive && (
                        <span className="pl-toolbox-item-badge">
                          {t("devices.toolbox.activeTag")}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="pl-toolbox-item"
                      disabled={streamPaused}
                      data-active={toolboxState.probeOpen ? "true" : undefined}
                      onClick={() => {
                        setToolboxOpen(false);
                        screenConsoleRef.current?.toggleProbe();
                      }}
                    >
                      <Compass size={14} />
                      <span>{t("devices.toolbox.probe")}</span>
                      {toolboxState.probeOpen && (
                        <span className="pl-toolbox-item-badge">
                          {t("devices.toolbox.activeTag")}
                        </span>
                      )}
                    </button>
                    {selectedDev.platform === "android" && (
                      <button
                        type="button"
                        role="menuitem"
                        className="pl-toolbox-item"
                        data-active={effectiveLogcatOpen ? "true" : undefined}
                        onClick={() => {
                          setToolboxOpen(false);
                          if (onToggleLogcat) {
                            onToggleLogcat();
                          } else {
                            screenConsoleRef.current?.toggleLogcat();
                          }
                        }}
                      >
                        <Terminal size={14} />
                        <span>{t("devices.toolbox.logcat")}</span>
                        {effectiveLogcatOpen && (
                          <span className="pl-toolbox-item-badge">
                            {t("devices.toolbox.activeTag")}
                          </span>
                        )}
                      </button>
                    )}
                    <div className="pl-toolbox-divider" aria-hidden="true" />
                    <button
                      type="button"
                      role="menuitem"
                      className="pl-toolbox-item"
                      data-active={diagOpen ? "true" : undefined}
                      onClick={() => {
                        setToolboxOpen(false);
                        setDiagOpen((v) => !v);
                      }}
                    >
                      <HeartPulse size={14} />
                      <span>
                        {diagOpen ? t("devices.stage.diagCollapse") : t("devices.stage.diagLabel")}
                      </span>
                      {diagOpen && (
                        <span className="pl-toolbox-item-badge">
                          {t("devices.toolbox.activeTag")}
                        </span>
                      )}
                    </button>
                  </div>
                )}
              </div>
              <button
                type="button"
                className="pl-stage-icon-btn"
                title={t("devices.stage.fullscreenTitle")}
                aria-label={t("devices.console.fullscreenTitle")}
                onClick={() => screenConsoleRef.current?.enterFullscreen()}
              >
                <Maximize2 size={14} />
              </button>
            </div>
          </div>
        </header>

        {selectedDev.platform === "android" && !HAS_WEBCODECS && (
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
            {t("devices.stage.noWebCodecsNotice")}
          </p>
        )}

        {devices.length > 1 && (
          <div role="toolbar" className="pl-sync-bar" aria-label={t("devices.stage.syncAria")}>
            <span className="pl-row" style={{ gap: 4, color: "var(--text-secondary)" }}>
              <Radio size={12} />
              <span>{t("devices.stage.syncTo")}</span>
            </span>
            {devices
              .filter((d) => d.deviceId !== selectedDev.deviceId)
              .map((d) => {
                const checked = syncTargetIds.includes(d.deviceId);
                const isOffline = d.connectionStatus === "error" || !d.enabled;
                const isBusy =
                  Boolean(d.lease) ||
                  activeRuns.some((r) => r.targetKind === "device" && r.targetId === d.deviceId);
                const disabledAdd = !checked && (isOffline || isBusy);
                const chipTitle = isOffline
                  ? t("devices.stage.syncOfflineHint")
                  : isBusy
                    ? t("devices.stage.syncBusyHint")
                    : undefined;
                return (
                  <button
                    key={d.deviceId}
                    type="button"
                    className="pl-filter-chip"
                    data-active={checked ? "true" : undefined}
                    disabled={disabledAdd}
                    title={chipTitle}
                    onClick={() => onToggleSyncTarget(d.deviceId)}
                  >
                    {(isOffline || isBusy) && (
                      <span
                        className="pl-sync-chip-dot"
                        data-status={isOffline ? "offline" : "busy"}
                        aria-hidden="true"
                      />
                    )}
                    <span>{d.name}</span>
                  </button>
                );
              })}
            {syncTargetIds.filter((id) => id !== selectedDev.deviceId).length > 0 && (
              <Button
                size="sm"
                variant="ghost"
                style={{ height: 24, minHeight: 24, padding: "0 6px" }}
                onClick={onClearSyncTargets}
              >
                {t("devices.stage.clearSync")}
              </Button>
            )}
          </div>
        )}

        <DeviceScreenConsole
          ref={screenConsoleRef}
          deviceId={selectedDev.deviceId}
          platform={selectedDev.platform}
          active={!monitorOpen}
          variant="workbench"
          iosCastMode={appConfig?.iosCast?.mode ?? "poll"}
          iosAutoUnlock={appConfig?.iosCast?.autoUnlock !== false}
          clipboardSyncEnabled={clipboardSyncEnabled}
          holdScrcpy
          hasActiveRun={hasActiveRun}
          syncTargetIds={syncTargetIds}
          externalLogcatOpen={logcatActive}
          onToggleExternalLogcat={onToggleLogcat}
          onStatusChange={setStreamStatus}
          onPausedChange={onPausedChange}
          onToolboxStateChange={setToolboxState}
          onScreenSummaryChange={setScreenSummary}
          onIosPowerChange={setIosPowerState}
          onOcrTest={(id) => void runOcrTest(id)}
          onOpenSettings={onOpenCastingSettings}
          onScriptCreated={onScriptCreated}
          onNotify={pushToast}
        />
      </Card>

      <Drawer
        open={diagOpen}
        title={t("devices.stage.diagExpandTitle")}
        elevated
        onClose={() => setDiagOpen(false)}
      >
        <div className="pl-diag-drawer-body">
          <div className="pl-row" style={{ flexWrap: "wrap", gap: 6 }}>
            <span className="muted mono" style={{ fontSize: 12 }}>
              {selectedDev.deviceId} · {selectedDev.transportAddr}
            </span>
            {selectedHealth && (
              <>
                <Badge
                  tone={
                    selectedHealth.adbState === "online"
                      ? "success"
                      : selectedHealth.adbState === "unauthorized"
                        ? "warn"
                        : "danger"
                  }
                >
                  {t("devices.diag.connLabel")}
                  {selectedHealth.adbState === "online"
                    ? t("devices.diag.online")
                    : selectedHealth.adbState === "unauthorized"
                      ? t("devices.diag.unauthorized")
                      : selectedHealth.adbState === "offline"
                        ? t("devices.diag.offline")
                        : selectedHealth.adbState}
                </Badge>
                <Badge tone={selectedHealth.ocrOk ? "success" : "danger"}>
                  {t("devices.diag.ocrLabel")}
                  {selectedHealth.ocrOk
                    ? `${selectedHealth.ocrLatencyMs}ms`
                    : t("devices.diag.offline")}
                </Badge>
              </>
            )}
          </div>

          <div className="pl-row" style={{ flexWrap: "wrap", gap: 6 }}>
            <Button
              size="sm"
              disabled={diagBusy !== null}
              onClick={() => void checkHealth(selectedDev.deviceId)}
            >
              <HeartPulse size={12} />{" "}
              {diagBusy === "health" ? t("common.processing") : t("devices.diag.checkConn")}
            </Button>
            <Button
              size="sm"
              disabled={diagBusy !== null}
              onClick={() => void runOcrTest(selectedDev.deviceId)}
            >
              <Search size={12} />{" "}
              {diagBusy === "ocrTest" ? t("common.processing") : t("devices.diag.testOcr")}
            </Button>
            {selectedDev.platform === "android" && (
              <>
                <Button
                  size="sm"
                  disabled={diagBusy !== null}
                  onClick={() => {
                    if (diagBusy) return;
                    setDiagBusy("ensureOcr");
                    void api
                      .ensureDeviceOcr(selectedDev.deviceId, false)
                      .then(() => pushToast(t("devices.diag.ocrReady"), { tone: "success" }))
                      .catch((e) =>
                        pushToast(t("devices.diag.ocrStartFailed"), {
                          tone: "danger",
                          detail: String(e),
                        }),
                      )
                      .finally(() => setDiagBusy(null));
                  }}
                >
                  <Sparkles size={12} />{" "}
                  {diagBusy === "ensureOcr" ? t("common.processing") : t("devices.diag.ensureOcr")}
                </Button>
                <Button
                  size="sm"
                  disabled={diagBusy !== null}
                  onClick={() => {
                    if (diagBusy) return;
                    setDiagBusy("updateOcr");
                    void api
                      .ensureDeviceOcr(selectedDev.deviceId, true)
                      .then((res) =>
                        pushToast(t("devices.diag.ocrUpdated"), {
                          tone: "success",
                          detail: res.host,
                        }),
                      )
                      .catch((e) =>
                        pushToast(t("devices.diag.ocrRestartFailed"), {
                          tone: "danger",
                          detail: String(e),
                        }),
                      )
                      .finally(() => setDiagBusy(null));
                  }}
                >
                  <RefreshCw size={12} />{" "}
                  {diagBusy === "updateOcr" ? t("common.processing") : t("devices.diag.updateOcr")}
                </Button>
              </>
            )}
          </div>

          {ocrResult && (
            <pre className="pl-log-box" style={{ whiteSpace: "pre-wrap", margin: 0 }}>
              {ocrResult}
            </pre>
          )}
        </div>
      </Drawer>
    </div>
  );
}
