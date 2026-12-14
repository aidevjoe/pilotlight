import type { AppConfig } from "@pilot/contracts";
import {
  Camera,
  CircleDot,
  Columns3,
  Compass,
  Crop,
  Crosshair,
  HeartPulse,
  Maximize2,
  PanelTop,
  Radio,
  ScanSearch,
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
import { Badge, Button, Card } from "../../components/ui/index.js";
import { api } from "../../lib/api/client.js";
import type {
  FleetDeviceItem,
  IosSwiptStatePayload,
  ScrcpyScreenSummary,
} from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { DeviceDiagnosticsDrawer } from "./DeviceDiagnosticsDrawer.js";

interface DeviceStageColumnProps {
  selectedDev: FleetDeviceItem;
  devices: FleetDeviceItem[];
  appConfig: AppConfig | null;
  monitorOpen: boolean;
  hasActiveRun: boolean;
  syncTargetIds: string[];
  streamPaused: boolean;
  logcatActive?: boolean;
  isWideLayout?: boolean;
  autoLandscape?: boolean;
  screenConsoleRef: RefObject<DeviceScreenConsoleHandle | null>;
  onPausedChange: (paused: boolean) => void;
  onToggleLogcat?: () => void;
  onToggleWideLayout?: () => void;
  onScreenSizeChange?: (size: { width: number; height: number }) => void;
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
  isWideLayout = false,
  autoLandscape = false,
  screenConsoleRef,
  onPausedChange,
  onToggleLogcat,
  onToggleWideLayout,
  onScreenSizeChange,
  onToggleSyncTarget,
  onClearSyncTargets,
  onOpenCastingSettings,
  onScriptCreated,
}: DeviceStageColumnProps) {
  const { t } = useI18n();
  const { pushToast, activeRuns } = useAppStore();

  const [diagOpen, setDiagOpen] = useState(false);
  const [ocrTriggerSeq, setOcrTriggerSeq] = useState(0);
  const [streamStatus, setStreamStatus] = useState("");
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
    if (iosCastDisabled) {
      setStreamStatus(t("devices.console.iosCastOff"));
    }
  }, [selectedDev.deviceId, iosCastDisabled, onPausedChange, t]);

  const clipboardSyncEnabled = appConfig?.scrcpy?.clipboardSync !== false;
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
              {onToggleWideLayout && (
                <button
                  type="button"
                  className="pl-stage-icon-btn pl-stage-wide-toggle"
                  data-active={isWideLayout ? "true" : undefined}
                  title={
                    isWideLayout
                      ? autoLandscape
                        ? `${t("devices.stage.wideLayoutDisable")} (${t("devices.stage.wideLayoutAutoTag")})`
                        : t("devices.stage.wideLayoutDisable")
                      : t("devices.stage.wideLayoutEnable")
                  }
                  aria-label={
                    isWideLayout
                      ? t("devices.stage.wideLayoutDisable")
                      : t("devices.stage.wideLayoutEnable")
                  }
                  onClick={onToggleWideLayout}
                >
                  {isWideLayout ? <Columns3 size={14} /> : <PanelTop size={14} />}
                </button>
              )}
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
          onSizeChange={onScreenSizeChange}
          onToolboxStateChange={setToolboxState}
          onScreenSummaryChange={setScreenSummary}
          onIosPowerChange={setIosPowerState}
          onOcrTest={() => {
            setDiagOpen(true);
            setOcrTriggerSeq((v) => v + 1);
          }}
          onOpenSettings={onOpenCastingSettings}
          onScriptCreated={onScriptCreated}
          onNotify={pushToast}
        />
      </Card>

      <DeviceDiagnosticsDrawer
        open={diagOpen}
        device={selectedDev}
        streamStatus={resolvedStreamStatus}
        ocrTriggerSeq={ocrTriggerSeq}
        onClose={() => setDiagOpen(false)}
        onOpenInspector={() => screenConsoleRef.current?.openTools("elements")}
      />
    </div>
  );
}
