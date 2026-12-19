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
import { Select } from "../../ui/index.js";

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
                      {t("devices.toolbox.groupDev")}
                    </div>
                    <button
                      type="button"
                      role="menuitem"
                      className="pl-toolbox-item"
                      onClick={() => {
                        setToolboxOpen(false);
                        consoleRef.current?.openTools("elements");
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
                        consoleRef.current?.openTools("template");
                      }}
                    >
                      <Crop size={14} />
                      <span>{t("devices.toolbox.template")}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="pl-toolbox-item"
                      data-active={
                        toolboxState.recording || toolboxState.recorderOpen ? "true" : undefined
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
                      disabled={toolboxState.xrayLoading}
                      data-active={toolboxState.xrayActive ? "true" : undefined}
                      onClick={() => {
                        setToolboxOpen(false);
                        consoleRef.current?.toggleXray();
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
                      data-active={toolboxState.probeOpen ? "true" : undefined}
                      onClick={() => {
                        setToolboxOpen(false);
                        consoleRef.current?.toggleProbe();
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
                    {debugDevice.platform === "android" && (
                      <button
                        type="button"
                        role="menuitem"
                        className="pl-toolbox-item"
                        data-active={toolboxState.logcatOpen ? "true" : undefined}
                        onClick={() => {
                          setToolboxOpen(false);
                          consoleRef.current?.toggleLogcat();
                        }}
                      >
                        <Terminal size={14} />
                        <span>{t("devices.toolbox.logcat")}</span>
                        {toolboxState.logcatOpen && (
                          <span className="pl-toolbox-item-badge">
                            {t("devices.toolbox.activeTag")}
                          </span>
                        )}
                      </button>
                    )}
                  </div>
                )}
              </div>
              {onToggleWidePreview && (
                <button
                  type="button"
                  className="pl-stage-icon-btn pl-editor-wide-toggle"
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
                </button>
              )}
              <button
                type="button"
                className="pl-stage-icon-btn"
                title={t("devices.stage.fullscreenTitle")}
                aria-label={t("devices.console.fullscreenTitle")}
                onClick={() => consoleRef.current?.enterFullscreen()}
              >
                <Maximize2 size={14} />
              </button>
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
