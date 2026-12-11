import type { AppConfigView } from "@pilot/contracts";
import { useEffect, useState } from "react";
import { api } from "../../../lib/api/client.js";
import type { FleetDeviceItem } from "../../../lib/api/types.js";
import { useI18n } from "../../../lib/i18n/index.js";
import { DeviceScreenConsole } from "../../device/DeviceScreenConsole.js";

export interface EditorSplitDebugPaneProps {
  active: boolean;
  devices: FleetDeviceItem[];
  debugDevice: FleetDeviceItem | null;
  editingExisting: boolean;
  scriptId: string;
  onSelectDevice: (deviceId: string) => void;
  onInsertCode: (snippet: string, label?: string) => void;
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
  onSelectDevice,
  onInsertCode,
  onNotify,
}: EditorSplitDebugPaneProps) {
  const { t } = useI18n();
  const [appConfig, setAppConfig] = useState<AppConfigView | null>(null);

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
      </div>
      {debugDevice ? (
        <DeviceScreenConsole
          deviceId={debugDevice.deviceId}
          platform={debugDevice.platform}
          active={active}
          variant="workbench"
          iosCastMode={appConfig?.iosCast.mode ?? "poll"}
          iosAutoUnlock={appConfig?.iosCast.autoUnlock ?? true}
          clipboardSyncEnabled={appConfig?.scrcpy.clipboardSync ?? true}
          defaultScriptId={editingExisting ? scriptId : undefined}
          onInsertCode={onInsertCode}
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
