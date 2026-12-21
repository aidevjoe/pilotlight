import type { AppConfigView } from "@pilot/contracts";
import {
  CircleDot,
  Columns3,
  Compass,
  Crop,
  Crosshair,
  Maximize2,
  PanelTop,
  ScanSearch,
  Terminal,
  Wrench,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../../../lib/api/client.js";
import type { FleetDeviceItem, ScriptAssetItem } from "../../../lib/api/types.js";
import { useI18n } from "../../../lib/i18n/index.js";
import {
  type ConsoleToolboxState,
  DeviceScreenConsole,
  type DeviceScreenConsoleHandle,
} from "../../device/DeviceScreenConsole.js";
import { Button, Popover, PopoverMenuItem, PopoverMenuLabel, Select } from "../../ui/index.js";

export interface EditorSplitDebugPaneProps {
  active: boolean;
  devices: FleetDeviceItem[];
  debugDevice: FleetDeviceItem | null;
  editingExisting: boolean;
  scriptId: string;
  widePreview?: boolean;
  onToggleWidePreview?: () => void;
  onLandscapeChange?: (landscape: boolean) => void;
  onSelectDevice: (deviceId: string) => void;
  onInsertCode: (snippet: string, label?: string) => void;
  onAssetsChanged?: (scriptId: string, assets: ScriptAssetItem[]) => void;
  onNotify: (
    msg: string,
    opts?: { tone?: "info" | "success" | "warn" | "danger"; detail?: string },
  ) => void;
}

export function EditorSplitDebugPane({
  active,
  devices,
  debugDevice,
  editingExisting,
  scriptId,
  widePreview = false,
  onToggleWidePreview,
  onLandscapeChange,
  onSelectDevice,
  onInsertCode,
  onAssetsChanged,
  onNotify,
}: EditorSplitDebugPaneProps) {
  const { t } = useI18n();
  const [appConfig, setAppConfig] = useState<AppConfigView | null>(null);
  const consoleRef = useRef<DeviceScreenConsoleHandle | null>(null);
  const [toolboxOpen, setToolboxOpen] = useState(false);
  const toolboxRef = useRef<HTMLDivElement | null>(null);
  const toolboxBtnRef = useRef<HTMLButtonElement | null>(null);
  const [streamStatus, setStreamStatus] = useState("");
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

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void api
      .getConfig()
      .then((cfg) => {
        if (!cancelled) setAppConfig(cfg);
      })
      .catch(() => {
        // 使用默认配置回退
      });
    return () => {
      cancelled = true;
    };
  }, [active]);

  const debugDeviceId = debugDevice?.deviceId ?? "";
  useEffect(() => {
    setStreamStatus("");
    if (!debugDeviceId) {
      onLandscapeChange?.(false);
      return;
    }
    onLandscapeChange?.(false);
  }, [debugDeviceId, onLandscapeChange]);

  const hasActiveTool =
    toolboxState.recording ||
    toolboxState.recorderOpen ||
    toolboxState.probeOpen ||
    toolboxState.xrayActive ||
    toolboxState.logcatOpen;

  const resolvedStreamStatus = streamStatus || t("devices.stream.notConnected");
  const isStreamConnected = resolvedStreamStatus === t("monitor.statusConnected");
  const isStreamOffline =
    resolvedStreamStatus === t("devices.stream.error") ||
    resolvedStreamStatus === t("devices.stream.disconnected");

  return (
    <aside className="pl-editor-device-pane" aria-label={t("scripts.editor.devicePaneAria")}>
      <header className="pl-stage-header">
        <div className="pl-stage-identity">
          {debugDevice && (
            <span
              role="img"
              className="pl-status-dot"
              data-state={isStreamConnected ? "online" : isStreamOffline ? "offline" : undefined}
              title={t("devices.stage.statusAria", { status: resolvedStreamStatus })}
              aria-label={t("devices.stage.statusAria", { status: resolvedStreamStatus })}
            />
          )}
          <Select
            className="pl-editor-device-select"
            style={{ flex: 1, minWidth: 120, maxWidth: "none" }}
            value={debugDevice?.deviceId ?? ""}
            onChange={(e) => onSelectDevice(e.target.value)}
            aria-label={t("scripts.editor.selectDebugDeviceAria")}
            title={t("scripts.editor.debugDevice")}
          >
            {devices.length === 0 ? (
              <option value="">{t("scripts.editor.noConnectedDevice")}</option>
            ) : (
              devices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.name}
                  {d.connectionStatus === "error" ? ` (${t("scripts.editor.deviceOffline")})` : ""}
                </option>
              ))
            )}
          </Select>
        </div>

        {debugDevice && (
          <div className="pl-stage-actions">
            <div className="pl-stage-icon-group">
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
                  <PopoverMenuLabel>{t("devices.toolbox.groupDev")}</PopoverMenuLabel>
                  <PopoverMenuItem
                    onClick={() => {
                      setToolboxOpen(false);
                      consoleRef.current?.openTools("elements");
                    }}
                  >
                    <Crosshair size={14} />
                    <span>{t("devices.toolbox.inspect")}</span>
                  </PopoverMenuItem>
                  <PopoverMenuItem
                    onClick={() => {
                      setToolboxOpen(false);
                      consoleRef.current?.openTools("template");
                    }}
                  >
                    <Crop size={14} />
                    <span>{t("devices.toolbox.template")}</span>
                  </PopoverMenuItem>
                  <PopoverMenuItem
                    active={toolboxState.recording || toolboxState.recorderOpen}
                    badge={
                      toolboxState.recording || toolboxState.recorderOpen
                        ? t("devices.toolbox.activeTag")
                        : undefined
                    }
                    onClick={() => {
                      setToolboxOpen(false);
                      consoleRef.current?.toggleRecorder();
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
                    disabled={toolboxState.xrayLoading}
                    active={toolboxState.xrayActive}
                    badge={toolboxState.xrayActive ? t("devices.toolbox.activeTag") : undefined}
                    onClick={() => {
                      setToolboxOpen(false);
                      consoleRef.current?.toggleXray();
                    }}
                  >
                    <ScanSearch size={14} />
                    <span>{t("devices.toolbox.xray")}</span>
                  </PopoverMenuItem>
                  <PopoverMenuItem
                    active={toolboxState.probeOpen}
                    badge={toolboxState.probeOpen ? t("devices.toolbox.activeTag") : undefined}
                    onClick={() => {
                      setToolboxOpen(false);
                      consoleRef.current?.toggleProbe();
                    }}
                  >
                    <Compass size={14} />
                    <span>{t("devices.toolbox.probe")}</span>
                  </PopoverMenuItem>
                  {debugDevice.platform === "android" && (
                    <PopoverMenuItem
                      active={toolboxState.logcatOpen}
                      badge={toolboxState.logcatOpen ? t("devices.toolbox.activeTag") : undefined}
                      onClick={() => {
                        setToolboxOpen(false);
                        consoleRef.current?.toggleLogcat();
                      }}
                    >
                      <Terminal size={14} />
                      <span>{t("devices.toolbox.logcat")}</span>
                    </PopoverMenuItem>
                  )}
                </Popover>
              </div>
              {onToggleWidePreview && (
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  className="pl-editor-wide-toggle"
                  data-active={widePreview ? "true" : undefined}
                  title={
                    widePreview
                      ? t("devices.stage.widePreviewDisable")
                      : t("devices.stage.widePreviewEnable")
                  }
                  aria-label={
                    widePreview
                      ? t("devices.stage.widePreviewDisable")
                      : t("devices.stage.widePreviewEnable")
                  }
                  onClick={onToggleWidePreview}
                >
                  {widePreview ? <Columns3 size={14} /> : <PanelTop size={14} />}
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                title={t("devices.stage.fullscreenTitle")}
                aria-label={t("devices.console.fullscreenTitle")}
                onClick={() => consoleRef.current?.enterFullscreen()}
              >
                <Maximize2 size={14} />
              </Button>
            </div>
          </div>
        )}
      </header>

      {debugDevice ? (
        <DeviceScreenConsole
          ref={consoleRef}
          deviceId={debugDevice.deviceId}
          platform={debugDevice.platform}
          active={active}
          variant="workbench"
          scrcpyMode={appConfig?.scrcpy?.mode}
          iosCastMode={appConfig?.iosCast.mode ?? "poll"}
          iosAutoUnlock={appConfig?.iosCast.autoUnlock ?? true}
          clipboardSyncEnabled={appConfig?.scrcpy.clipboardSync ?? true}
          defaultScriptId={editingExisting ? scriptId : undefined}
          onStatusChange={setStreamStatus}
          onToolboxStateChange={setToolboxState}
          onSizeChange={(sz) => onLandscapeChange?.(sz.width > sz.height)}
          onInsertCode={onInsertCode}
          onAssetsChanged={onAssetsChanged}
          onNotify={onNotify}
        />
      ) : (
        <div
          className="muted"
          style={{ fontSize: "var(--text-xs)", padding: 16, textAlign: "center" }}
        >
          {t("scripts.editor.noDevicePlaceholder")}
        </div>
      )}
    </aside>
  );
}
