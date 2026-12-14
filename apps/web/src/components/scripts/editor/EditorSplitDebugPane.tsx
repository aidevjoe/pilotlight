import type { AppConfigView } from "@pilot/contracts";
import {
  CircleDot,
  Compass,
  Crop,
  Crosshair,
  PanelRightClose,
  PanelRightOpen,
  ScanSearch,
  Terminal,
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

  const debugDeviceId = debugDevice?.deviceId ?? "";
  useEffect(() => {
    if (!debugDeviceId) {
      onLandscapeChange?.(false);
      return;
    }
    onLandscapeChange?.(false);
  }, [debugDeviceId, onLandscapeChange]);

  return (
    <aside className="pl-editor-device-pane" aria-label={t("scripts.editor.devicePaneAria")}>
      <div className="pl-between" style={{ gap: 8 }}>
        <div className="pl-row" style={{ gap: 6, minWidth: 0, flex: 1 }}>
          <strong style={{ fontSize: 12.5, flexShrink: 0 }}>
            {t("scripts.editor.debugDevice")}
          </strong>
          <select
            className="pl-select"
            style={{ height: 28, fontSize: 12, flex: 1, minWidth: 120 }}
            value={debugDevice?.deviceId ?? ""}
            onChange={(e) => onSelectDevice(e.target.value)}
            aria-label={t("scripts.editor.selectDebugDeviceAria")}
          >
            {devices.length === 0 ? (
              <option value="">{t("scripts.editor.noConnectedDevice")}</option>
            ) : (
              devices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.name} ({d.platform} ·{" "}
                  {d.connectionStatus === "online"
                    ? t("scripts.editor.deviceOnline")
                    : t("scripts.editor.deviceOffline")}
                  )
                </option>
              ))
            )}
          </select>
        </div>
        {onToggleWidePreview && (
          <button
            type="button"
            className="pl-editor-debug-tool-btn pl-editor-wide-toggle"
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
            {widePreview ? <PanelRightClose size={13} /> : <PanelRightOpen size={13} />}
          </button>
        )}
      </div>

      {debugDevice && (
        <div
          className="pl-editor-debug-tools"
          role="toolbar"
          aria-label={t("devices.toolbox.title")}
        >
          <button
            type="button"
            className="pl-editor-debug-tool-btn"
            title={t("devices.toolbox.inspect")}
            onClick={() => consoleRef.current?.openTools("elements")}
          >
            <Crosshair size={12} />
            <span>{t("devices.tools.tabInspect")}</span>
          </button>
          <button
            type="button"
            className="pl-editor-debug-tool-btn"
            title={t("devices.toolbox.template")}
            onClick={() => consoleRef.current?.openTools("template")}
          >
            <Crop size={12} />
            <span>{t("devices.toolbox.template")}</span>
          </button>
          <button
            type="button"
            className="pl-editor-debug-tool-btn"
            data-active={toolboxState.xrayActive ? "true" : undefined}
            disabled={toolboxState.xrayLoading}
            title={t("devices.toolbox.xray")}
            onClick={() => consoleRef.current?.toggleXray()}
          >
            <ScanSearch size={12} />
            <span>X-Ray</span>
          </button>
          <button
            type="button"
            className="pl-editor-debug-tool-btn"
            data-active={toolboxState.recording || toolboxState.recorderOpen ? "true" : undefined}
            title={
              toolboxState.recording ? t("devices.toolbox.recordStop") : t("devices.toolbox.record")
            }
            onClick={() => consoleRef.current?.toggleRecorder()}
          >
            <CircleDot
              size={12}
              style={toolboxState.recording ? { color: "var(--status-danger)" } : undefined}
            />
            <span>
              {toolboxState.recording
                ? t("devices.toolbox.recordStop")
                : t("devices.toolbox.record")}
            </span>
          </button>
          <button
            type="button"
            className="pl-editor-debug-tool-btn"
            data-active={toolboxState.probeOpen ? "true" : undefined}
            title={t("devices.toolbox.probe")}
            onClick={() => consoleRef.current?.toggleProbe()}
          >
            <Compass size={12} />
            <span>{t("devices.toolbox.probe")}</span>
          </button>
          {debugDevice.platform === "android" && (
            <button
              type="button"
              className="pl-editor-debug-tool-btn"
              data-active={toolboxState.logcatOpen ? "true" : undefined}
              title={t("devices.toolbox.logcat")}
              onClick={() => consoleRef.current?.toggleLogcat()}
            >
              <Terminal size={12} />
              <span>Logcat</span>
            </button>
          )}
        </div>
      )}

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
          onToolboxStateChange={setToolboxState}
          onSizeChange={(sz) => onLandscapeChange?.(sz.width > sz.height)}
          onInsertCode={onInsertCode}
          onAssetsChanged={onAssetsChanged}
          onNotify={onNotify}
        />
      ) : (
        <div className="muted" style={{ fontSize: 12, padding: 16, textAlign: "center" }}>
          {t("scripts.editor.noDevicePlaceholder")}
        </div>
      )}
    </aside>
  );
}
