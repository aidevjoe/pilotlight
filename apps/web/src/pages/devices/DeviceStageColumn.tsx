import type { AppConfig, HumanInterventionEvent } from "@pilot/contracts";
import {
  Camera,
  Check,
  ChevronDown,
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
  Square,
  SquareTerminal,
  Video,
  Wrench,
} from "lucide-react";
import {
  lazy,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  Suspense,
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
import {
  copyImageBlobToClipboard,
  HAS_WEBCODECS,
} from "../../components/device/DeviceScreenPlayer.js";
import {
  Badge,
  Button,
  Card,
  Popover,
  PopoverMenuDivider,
  PopoverMenuItem,
  PopoverMenuLabel,
} from "../../components/ui/index.js";
import { api } from "../../lib/api/client.js";
import type {
  ActiveRunItem,
  FleetDeviceItem,
  IosSwiptStatePayload,
  ScrcpyScreenSummary,
} from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import type { ScrcpyTelemetry } from "../../lib/scrcpy-player.js";
import { useAppStore } from "../../lib/store.js";

const LazyDeviceDiagnosticsDrawer = lazy(() =>
  import("./DeviceDiagnosticsDrawer.js").then((m) => ({ default: m.DeviceDiagnosticsDrawer })),
);
const LazyDeviceShellDrawer = lazy(() =>
  import("../../components/device/DeviceShellDrawer.js").then((m) => ({
    default: m.DeviceShellDrawer,
  })),
);

interface DeviceStageColumnProps {
  selectedDev: FleetDeviceItem;
  devices?: FleetDeviceItem[];
  activeRuns?: ActiveRunItem[];
  activeInterventions?: HumanInterventionEvent[];
  onSelectDevice?: (dev: FleetDeviceItem) => void;
  appConfig: AppConfig | null;
  monitorOpen: boolean;
  stageHiddenOnMobile?: boolean;
  hasActiveRun: boolean;
  streamPaused: boolean;
  isWideLayout?: boolean;
  autoLandscape?: boolean;
  railCollapsed?: boolean;
  isDragging?: boolean;
  isDropTarget?: boolean;
  dragOffset?: { x: number; y: number } | null;
  onColRef?: (el: HTMLElement | null) => void;
  screenConsoleRef: RefObject<DeviceScreenConsoleHandle | null>;
  onPausedChange: (paused: boolean) => void;
  onToggleWideLayout?: () => void;
  onToggleRailCollapsed?: () => void;
  onCardPointerDown?: (e: ReactPointerEvent<HTMLElement>) => void;
  onScreenSizeChange?: (size: { width: number; height: number }) => void;
  onOpenCastingSettings: () => void;
  onScriptCreated: () => void;
}

export function DeviceStageColumn({
  selectedDev,
  devices = [],
  activeRuns = [],
  activeInterventions = [],
  onSelectDevice,
  appConfig,
  monitorOpen,
  stageHiddenOnMobile = false,
  hasActiveRun,
  streamPaused,
  isWideLayout = false,
  autoLandscape = false,
  railCollapsed = false,
  isDragging = false,
  isDropTarget = false,
  dragOffset = null,
  onColRef,
  screenConsoleRef,
  onPausedChange,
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
  const [diagEverOpened, setDiagEverOpened] = useState(false);
  const [shellOpen, setShellOpen] = useState(false);
  const [shellEverOpened, setShellEverOpened] = useState(false);

  useEffect(() => {
    if (diagOpen) setDiagEverOpened(true);
  }, [diagOpen]);

  useEffect(() => {
    if (shellOpen) setShellEverOpened(true);
  }, [shellOpen]);

  useEffect(() => {
    if (!railCollapsed) {
      setDeviceSwitcherOpen(false);
    }
  }, [railCollapsed]);
  const [ocrTriggerSeq, setOcrTriggerSeq] = useState(0);
  const [streamStatus, setStreamStatus] = useState("");
  const [scrcpyTelemetry, setScrcpyTelemetry] = useState<ScrcpyTelemetry | null>(null);
  const [screenSummary, setScreenSummary] = useState<ScrcpyScreenSummary | null>(null);
  const [iosPowerState, setIosPowerState] = useState<IosSwiptStatePayload | null>(null);

  const [toolboxOpen, setToolboxOpen] = useState(false);
  const [deviceSwitcherOpen, setDeviceSwitcherOpen] = useState(false);
  const [capturingScreenshot, setCapturingScreenshot] = useState(false);
  const toolboxRef = useRef<HTMLDivElement | null>(null);
  const toolboxBtnRef = useRef<HTMLButtonElement | null>(null);
  const switcherRef = useRef<HTMLDivElement | null>(null);
  const switcherBtnRef = useRef<HTMLButtonElement | null>(null);
  const [toolboxState, setToolboxState] = useState<ConsoleToolboxState>({
    recording: false,
    recorderOpen: false,
    probeOpen: false,
    xrayActive: false,
    xrayLoading: false,
    logcatOpen: false,
    videoRecording: false,
    videoElapsedSec: 0,
  });

  const iosCastDisabled = selectedDev.platform === "ios" && appConfig?.iosCast?.mode === "off";
  const hasActiveTool =
    toolboxState.recording ||
    toolboxState.recorderOpen ||
    toolboxState.probeOpen ||
    toolboxState.xrayActive ||
    toolboxState.videoRecording ||
    shellOpen ||
    diagOpen;

  useEffect(() => {
    if (!selectedDev.deviceId) return;
    setShellOpen(false);
    setDeviceSwitcherOpen(false);
    setIosPowerState(null);
    setScrcpyTelemetry(null);
    setScreenSummary(null);
    onPausedChange(false);
    if (iosCastDisabled) {
      setStreamStatus(t("devices.console.iosCastOff"));
    }
  }, [selectedDev.deviceId, iosCastDisabled, onPausedChange, t]);

  const stageActive = !monitorOpen && !stageHiddenOnMobile;

  const battery = useDeviceBattery(
    selectedDev.deviceId || null,
    selectedDev.platform === "android" &&
      stageActive &&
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
            {railCollapsed && devices.length >= 2 && onSelectDevice ? (
              <div className="pl-toolbox-wrap" ref={switcherRef}>
                <h2 className="pl-stage-title-heading">
                  <Button
                    ref={switcherBtnRef}
                    variant="ghost"
                    size="sm"
                    className="pl-stage-device-switcher"
                    data-active={deviceSwitcherOpen ? "true" : undefined}
                    aria-haspopup="menu"
                    aria-expanded={deviceSwitcherOpen}
                    aria-label={t("devices.stage.switchDeviceAria")}
                    title={t("devices.stage.switchDeviceAria")}
                    onClick={() => setDeviceSwitcherOpen((v) => !v)}
                  >
                    <span className="pl-stage-title">{selectedDev.name}</span>
                    <ChevronDown size={13} aria-hidden="true" />
                  </Button>
                </h2>
                <Popover
                  open={deviceSwitcherOpen}
                  onClose={() => setDeviceSwitcherOpen(false)}
                  containerRef={switcherRef}
                  returnFocusRef={switcherBtnRef}
                  align="start"
                  mobileSheetTitle={t("devices.stage.switchDeviceAria")}
                  style={{ minWidth: 210 }}
                >
                  {devices.map((dev) => {
                    const isCurrent = dev.deviceId === selectedDev.deviceId;
                    const devRunning = activeRuns.some(
                      (r) => r.targetKind === "device" && r.targetId === dev.deviceId,
                    );
                    const devIntervention = activeInterventions.some(
                      (it) => it.deviceId === dev.deviceId && it.status === "waiting",
                    );
                    const dotState = devRunning
                      ? "running"
                      : dev.connectionStatus === "error" || !dev.enabled
                        ? "offline"
                        : "online";
                    return (
                      <PopoverMenuItem
                        key={dev.deviceId}
                        role="menuitemradio"
                        active={isCurrent}
                        badge={devIntervention ? t("devices.wall.pendingHuman") : undefined}
                        onClick={() => {
                          setDeviceSwitcherOpen(false);
                          if (!isCurrent) onSelectDevice(dev);
                        }}
                      >
                        <span className="pl-status-dot" data-state={dotState} aria-hidden="true" />
                        <span className="pl-flex-1 truncate">{dev.name}</span>
                        {isCurrent && <Check size={13} aria-hidden="true" />}
                      </PopoverMenuItem>
                    );
                  })}
                </Popover>
              </div>
            ) : (
              <h2 className="pl-stage-title" title={selectedDev.name}>
                {selectedDev.name}
              </h2>
            )}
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
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  className="pl-stage-rail-toggle"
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
                </Button>
              )}
              <div className="pl-toolbox-wrap" ref={toolboxRef}>
                <Button
                  ref={toolboxBtnRef}
                  variant="ghost"
                  size="sm"
                  iconOnly
                  data-active={toolboxOpen || hasActiveTool ? "true" : undefined}
                  aria-haspopup="menu"
                  aria-expanded={toolboxOpen}
                  title={t("devices.toolbox.title")}
                  aria-label={t("devices.toolbox.title")}
                  onClick={() => setToolboxOpen((v) => !v)}
                >
                  <Wrench size={14} />
                  {hasActiveTool && <span className="pl-toolbox-dot" aria-hidden="true" />}
                </Button>
                <Popover
                  open={toolboxOpen}
                  onClose={() => setToolboxOpen(false)}
                  containerRef={toolboxRef}
                  returnFocusRef={toolboxBtnRef}
                  mobileSheetTitle={t("devices.toolbox.title")}
                >
                  <PopoverMenuLabel>{t("devices.toolbox.groupOps")}</PopoverMenuLabel>
                  <PopoverMenuItem
                    disabled={capturingScreenshot}
                    onClick={() => {
                      setToolboxOpen(false);
                      if (capturingScreenshot) return;
                      setCapturingScreenshot(true);
                      void api
                        .fetchScreenshotBlob(selectedDev.deviceId)
                        .then(async ({ blob, mime }) => {
                          const ext = mime.includes("png") ? "png" : "jpg";
                          const safeId = selectedDev.deviceId.replace(/[^a-zA-Z0-9._-]/g, "_");
                          const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement("a");
                          a.href = url;
                          a.download = `pilotlight-${safeId}-${stamp}.${ext}`;
                          a.click();
                          window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                          const copied = await copyImageBlobToClipboard(blob);
                          pushToast(
                            copied
                              ? t("devices.tools.savedFullAndCopiedToast")
                              : t("devices.tools.savedFullToast"),
                            {
                              tone: "success",
                              detail: a.download,
                            },
                          );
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
                  </PopoverMenuItem>
                  {selectedDev.platform === "android" && (
                    <PopoverMenuItem
                      disabled={streamPaused && !toolboxState.videoRecording}
                      active={toolboxState.videoRecording}
                      badge={
                        toolboxState.videoRecording ? `${toolboxState.videoElapsedSec}s` : undefined
                      }
                      onClick={() => {
                        setToolboxOpen(false);
                        screenConsoleRef.current?.toggleVideoRecord();
                      }}
                    >
                      {toolboxState.videoRecording ? (
                        <Square size={13} className="pl-text-danger" />
                      ) : (
                        <Video size={14} />
                      )}
                      <span>
                        {toolboxState.videoRecording
                          ? t("devices.console.mp4RecordStopTitle")
                          : t("devices.console.mp4RecordStartTitle")}
                      </span>
                    </PopoverMenuItem>
                  )}
                  <PopoverMenuItem
                    active={diagOpen}
                    badge={diagOpen ? t("devices.toolbox.activeTag") : undefined}
                    onClick={() => {
                      setToolboxOpen(false);
                      setDiagOpen((v) => !v);
                    }}
                  >
                    <HeartPulse size={14} />
                    <span>
                      {diagOpen ? t("devices.stage.diagCollapse") : t("devices.stage.diagLabel")}
                    </span>
                  </PopoverMenuItem>
                  <PopoverMenuDivider />
                  <PopoverMenuLabel>{t("devices.toolbox.groupDev")}</PopoverMenuLabel>
                  <PopoverMenuItem
                    onClick={() => {
                      setToolboxOpen(false);
                      screenConsoleRef.current?.openTools("elements");
                    }}
                  >
                    <Crosshair size={14} />
                    <span>{t("devices.toolbox.inspect")}</span>
                  </PopoverMenuItem>
                  <PopoverMenuItem
                    onClick={() => {
                      setToolboxOpen(false);
                      screenConsoleRef.current?.openTools("template");
                    }}
                  >
                    <Crop size={14} />
                    <span>{t("devices.toolbox.template")}</span>
                  </PopoverMenuItem>
                  <PopoverMenuItem
                    disabled={streamPaused}
                    active={toolboxState.recording || toolboxState.recorderOpen}
                    badge={
                      toolboxState.recording || toolboxState.recorderOpen
                        ? t("devices.toolbox.activeTag")
                        : undefined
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
                  </PopoverMenuItem>
                  <PopoverMenuItem
                    disabled={streamPaused || toolboxState.xrayLoading}
                    active={toolboxState.xrayActive}
                    badge={toolboxState.xrayActive ? t("devices.toolbox.activeTag") : undefined}
                    onClick={() => {
                      setToolboxOpen(false);
                      screenConsoleRef.current?.toggleXray();
                    }}
                  >
                    <ScanSearch size={14} />
                    <span>{t("devices.toolbox.xray")}</span>
                  </PopoverMenuItem>
                  <PopoverMenuItem
                    disabled={streamPaused}
                    active={toolboxState.probeOpen}
                    badge={toolboxState.probeOpen ? t("devices.toolbox.activeTag") : undefined}
                    onClick={() => {
                      setToolboxOpen(false);
                      screenConsoleRef.current?.toggleProbe();
                    }}
                  >
                    <Compass size={14} />
                    <span>{t("devices.toolbox.probe")}</span>
                  </PopoverMenuItem>
                  {selectedDev.platform === "android" && (
                    <PopoverMenuItem
                      active={shellOpen}
                      badge={shellOpen ? t("devices.toolbox.activeTag") : undefined}
                      onClick={() => {
                        setToolboxOpen(false);
                        setShellOpen((v) => !v);
                      }}
                    >
                      <SquareTerminal size={14} />
                      <span>{t("devices.toolbox.shell")}</span>
                    </PopoverMenuItem>
                  )}
                </Popover>
              </div>
              {onToggleWideLayout && (
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  className="pl-stage-wide-toggle"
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
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                title={t("devices.stage.fullscreenTitle")}
                aria-label={t("devices.console.fullscreenTitle")}
                onClick={() => screenConsoleRef.current?.enterFullscreen()}
              >
                <Maximize2 size={14} />
              </Button>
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
          active={stageActive}
          variant="workbench"
          scrcpyMode={appConfig?.scrcpy?.mode}
          iosCastMode={appConfig?.iosCast?.mode ?? "poll"}
          iosAutoUnlock={appConfig?.iosCast?.autoUnlock !== false}
          clipboardSyncEnabled={clipboardSyncEnabled}
          holdScrcpy
          hasActiveRun={hasActiveRun}
          onStatusChange={setStreamStatus}
          onPausedChange={onPausedChange}
          onSizeChange={onScreenSizeChange}
          onTelemetryChange={setScrcpyTelemetry}
          onScreenSummaryChange={setScreenSummary}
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

      {(diagEverOpened || diagOpen) && (
        <Suspense fallback={null}>
          <LazyDeviceDiagnosticsDrawer
            open={diagOpen}
            device={selectedDev}
            streamStatus={resolvedStreamStatus}
            telemetry={scrcpyTelemetry}
            screenSummary={screenSummary}
            ocrTriggerSeq={ocrTriggerSeq}
            onClose={() => setDiagOpen(false)}
            onOpenInspector={() => screenConsoleRef.current?.openTools("elements")}
          />
        </Suspense>
      )}

      {selectedDev.platform === "android" && (shellEverOpened || shellOpen) && (
        <Suspense fallback={null}>
          <LazyDeviceShellDrawer
            open={shellOpen}
            deviceId={selectedDev.deviceId}
            deviceName={selectedDev.name}
            onClose={() => setShellOpen(false)}
          />
        </Suspense>
      )}
    </section>
  );
}
