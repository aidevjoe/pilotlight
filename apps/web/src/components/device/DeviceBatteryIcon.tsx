import { Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../../lib/api/client.js";
import type { DeviceBatteryPayload } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";

export function useDeviceBattery(
  deviceId: string | null,
  enabled: boolean,
): DeviceBatteryPayload | null {
  const [battery, setBattery] = useState<DeviceBatteryPayload | null>(null);

  useEffect(() => {
    setBattery(null);
    if (!deviceId || !enabled) return;

    let cancelled = false;
    const load = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void api
        .getDeviceBattery(deviceId)
        .then((res) => {
          if (!cancelled) setBattery(res);
        })
        .catch(() => {
          // ignore transient battery fetch failures
        });
    };
    load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [deviceId, enabled]);

  return battery;
}

interface DeviceBatteryIconProps {
  level: number;
  charging?: boolean;
}

/**
 * 仿 iOS / Flyme 状态栏纯色电池胶囊：统一柔和底色 + 清晰居中电量数字 + 右侧正极凸点；
 * 充电态为绿色并内置小闪电，低电量（≤20%）为红色。
 */
export function DeviceBatteryIcon({ level, charging = false }: DeviceBatteryIconProps) {
  const { t } = useI18n();
  const clamped = Math.max(0, Math.min(100, Math.round(level)));
  const state = charging ? "charging" : clamped <= 20 ? "low" : "normal";
  const label = charging
    ? t("devices.stage.batteryChargingAria", { level: clamped })
    : t("devices.stage.batteryAria", { level: clamped });

  return (
    <span
      role="img"
      className="pl-phone-battery"
      data-state={state}
      title={label}
      aria-label={label}
    >
      <span className="pl-phone-battery-body" aria-hidden="true">
        <span className="pl-phone-battery-num">{clamped}</span>
        {charging && <Zap size={9} strokeWidth={2.4} className="pl-phone-battery-bolt" />}
      </span>
      <span className="pl-phone-battery-cap" aria-hidden="true" />
    </span>
  );
}
