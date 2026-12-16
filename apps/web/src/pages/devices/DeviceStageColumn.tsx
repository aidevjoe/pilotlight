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
  PanelLeftClose,
  PanelLeftOpen,
  PanelTop,
  ScanSearch,
  SquareTerminal,
  Terminal,
  Wrench,
} from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { DeviceBatteryIcon, useDeviceBattery } from "../../components/device/DeviceBatteryIcon.js";
import {
  type ConsoleToolboxState,
  DeviceScreenConsole,
  type DeviceScreenConsoleHandle,
} from "../../components/device/DeviceScreenConsole.js";
import { HAS_WEBCODECS } from "../../components/device/DeviceScreenPlayer.js";
import { DeviceShellDrawer } from "../../components/device/DeviceShellDrawer.js";
import { Badge, Card } from "../../components/ui/index.js";
import { api } from "../../lib/api/client.js";
import type { FleetDeviceItem, IosSwiptStatePayload } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { DeviceDiagnosticsDrawer } from "./DeviceDiagnosticsDrawer.js";

interface DeviceStageColumnProps {
  selectedDev: FleetDeviceItem;
  appConfig: AppConfig | null;
  monitorOpen: boolean;
  hasActiveRun: boolean;
  streamPaused: boolean;
  logcatActive?: boolean;
  isWideLayout?: boolean;
  autoLandscape?: boolean;
  railCollapsed?: boolean;
  isDragging?: boolean;
  isDropTarget?: boolean;
  dragOffset?: { x: number; y: number } | null;
  onColRef?: (el: HTMLElement | null) => void;
  screenConsoleRef: RefObject<DeviceScreenConsoleHandle | null>;
  onPausedChange: (paused: boolean) => void;
  onToggleLogcat?: () => void;
  onToggleWideLayout?: () => void;
  onToggleRailCollapsed?: () => void;
  onCardPointerDown?: (e: ReactPointerEvent<HTMLElement>) => void;
  onScreenSizeChange?: (size: { width: number; height: number }) => void;
  onOpenCastingSettings: () => void;
  onScriptCreated: () => void;
}

export function DeviceStageColumn({
  selectedDev,
  appConfig,
  monitorOpen,
  hasActiveRun,
  streamPaused,
  logcatActive,
  isWideLayout = false,
  autoLandscape = false,
  railCollapsed = false,
  isDragging = false,
  isDropTarget = false,
  dragOffset = null,
  onColRef,
  screenConsoleRef,
  onPausedChange,
  onToggleLogcat,
  onToggleWideLayout,
  onToggleRailCollapsed,
  onCardPointerDown,
  onScreenSizeChange,
  onOpenCastingSettings,
  onScriptCreated,
}: DeviceStageColumnProps) {
  const { t } = useI18n();
  const { pushToast } = useAppStore();

  const [diagOpen, setDiagOpen] = useState(false);
  const [shellOpen, setShellOpen] = useState(false);
  const [ocrTriggerSeq, setOcrTriggerSeq] = useState(0);
  const [streamStatus, setStreamStatus] = useState("");
  const [iosPowerState, setIosPowerState] = useState<IosSwiptStatePayload | null>(null);

  const [toolboxOpen, setToolboxOpen] = useState(false);
  const [capturingScreenshot, setCapturingScreenshot] = useState(false);
  const toolboxRef = useRef<HTMLDivElement | null>(null);
  const toolboxBtnRef = useRef<HTMLButtonElement | null>(null);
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
    shellOpen ||
    diagOpen;

  useEffect(() => {
    if (!toolboxOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (toolboxRef.current && !toolboxRef.current.contains(e.target as Node)) {
        setToolboxOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setToolboxOpen(false);
        toolboxBtnRef.current?.focus();
      }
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
    setShellOpen(false);
    setIosPowerState(null);
    onPausedChange(false);
    if (iosCastDisabled) {
      setStreamStatus(t("devices.console.iosCastOff"));
    }
  }, [selectedDev.deviceId, iosCastDisabled, onPausedChange, t]);

  const battery = useDeviceBattery(
    selectedDev.deviceId || null,
    selectedDev.platform === "android" &&
      !monitorOpen &&
      selectedDev.enabled &&
      selectedDev.connectionStatus !== "error",
  );

  const clipboardSyncEnabled = appConfig?.scrcpy?.clipboardSync !== false;
  const resolvedStreamStatus = streamStatus || t("devices.stream.notConnected");
  const isStreamConnected = resolvedStreamStatus === t("monitor.statusConnected");
  const isStreamOffline =
    resolvedStreamStatus === t("devices.stream.error") ||
    resolvedStreamStatus === t("devices.stream.disconnected");

  return (
    <section
      ref={onColRef}
      aria-label={selectedDev.name}
      className="pl-device-stage-col"
      data-dragging={isDragging ? "true" : undefined}
      data-drop-target={isDropTarget ? "true" : undefined}
      style={
        isDragging && dragOffset
          ? { transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0) scale(0.985)` }
          : undefined
      }
      onPointerDown={onCardPointerDown}
    >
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
            {battery?.level !== null && battery?.level !== undefined && (
              <DeviceBatteryIcon level={battery.level} charging={battery.charging} />
            )}
            {!isStreamConnected && <Badge tone="amber">{resolvedStreamStatus}</Badge>}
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
              {onToggleRailCollapsed && (
                <button
                  type="button"
                  className="pl-stage-icon-btn pl-stage-rail-toggle"
                  data-active={railCollapsed ? "true" : undefined}
                  title={
                    railCollapsed ? t("devices.stage.railExpand") : t("devices.stage.railCollapse")
                  }
                  aria-label={
                    railCollapsed ? t("devices.stage.railExpand") : t("devices.stage.railCollapse")
                  }
                  onClick={onToggleRailCollapsed}
                >
                  {railCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
                </button>
              )}
              <div className="pl-toolbox-wrap" ref={toolboxRef}>
                <button
                  ref={toolboxBtnRef}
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
                    <div className="pl-toolbox-group-label" role="presentation">
                      {t("devices.toolbox.groupOps")}
                    </div>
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
                    <div className="pl-toolbox-divider" aria-hidden="true" />
                    <div className="pl-toolbox-group-label" role="presentation">
                      {t("devices.toolbox.groupDev")}
                    </div>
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
                        className={toolboxState.recording ? "pl-text-danger" : undefined}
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
                      <>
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
                        <button
                          type="button"
                          role="menuitem"
                          className="pl-toolbox-item"
                          data-active={shellOpen ? "true" : undefined}
                          onClick={() => {
                            setToolboxOpen(false);
                            setShellOpen((v) => !v);
                          }}
                        >
                          <SquareTerminal size={14} />
                          <span>{t("devices.toolbox.shell")}</span>
                          {shellOpen && (
                            <span className="pl-toolbox-item-badge">
                              {t("devices.toolbox.activeTag")}
                            </span>
                          )}
                        </button>
                      </>
                    )}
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
          <p className="muted pl-m-0 pl-text-xs">{t("devices.stage.noWebCodecsNotice")}</p>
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
          externalLogcatOpen={logcatActive}
          onToggleExternalLogcat={onToggleLogcat}
          onStatusChange={setStreamStatus}
          onPausedChange={onPausedChange}
          onSizeChange={onScreenSizeChange}
          onToolboxStateChange={setToolboxState}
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

      {selectedDev.platform === "android" && (
        <DeviceShellDrawer
          open={shellOpen}
          deviceId={selectedDev.deviceId}
          deviceName={selectedDev.name}
          onClose={() => setShellOpen(false)}
        />
      )}
    </section>
  );
}
