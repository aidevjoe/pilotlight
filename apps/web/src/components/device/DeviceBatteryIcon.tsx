import { Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../../lib/api/client.js";
import type { DeviceBatteryPayload } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";

const BATTERY_CACHE_TTL_MS = 30_000;
const BATTERY_REFRESH_INTERVAL_MS = 60_000;
const BATTERY_MAX_CONCURRENCY = 4;

type BatteryListener = (payload: DeviceBatteryPayload) => void;

const batteryCache = new Map<string, { payload: DeviceBatteryPayload; fetchedAt: number }>();
const batteryInFlight = new Map<string, Promise<DeviceBatteryPayload | null>>();
const batteryListeners = new Map<string, Set<BatteryListener>>();
const pendingBatteryQueue: Array<() => void> = [];
let activeBatteryRequests = 0;
let sharedRefreshTimer: number | null = null;

function runWithBatteryConcurrency<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      activeBatteryRequests += 1;
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          activeBatteryRequests = Math.max(0, activeBatteryRequests - 1);
          const next = pendingBatteryQueue.shift();
          next?.();
        });
    };
    if (activeBatteryRequests < BATTERY_MAX_CONCURRENCY) {
      start();
    } else {
      pendingBatteryQueue.push(start);
    }
  });
}

function readFreshCachedBattery(
  deviceId: string | null,
  enabled: boolean,
): DeviceBatteryPayload | null {
  if (!deviceId || !enabled) return null;
  const cached = batteryCache.get(deviceId);
  if (!cached) return null;
  if (Date.now() - cached.fetchedAt > BATTERY_CACHE_TTL_MS) return null;
  return cached.payload;
}

function notifyBatteryListeners(deviceId: string, payload: DeviceBatteryPayload): void {
  const listeners = batteryListeners.get(deviceId);
  if (!listeners) return;
  for (const listener of listeners) {
    listener(payload);
  }
}

function fetchDeviceBatteryShared(
  deviceId: string,
  force = false,
): Promise<DeviceBatteryPayload | null> {
  if (!force) {
    const cached = batteryCache.get(deviceId);
    if (cached && Date.now() - cached.fetchedAt <= BATTERY_CACHE_TTL_MS) {
      return Promise.resolve(cached.payload);
    }
  }
  const existing = batteryInFlight.get(deviceId);
  if (existing) return existing;

  const pending = runWithBatteryConcurrency(() => api.getDeviceBattery(deviceId))
    .then((res) => {
      batteryCache.set(deviceId, { payload: res, fetchedAt: Date.now() });
      notifyBatteryListeners(deviceId, res);
      return res;
    })
    .catch(() => null)
    .finally(() => {
      if (batteryInFlight.get(deviceId) === pending) {
        batteryInFlight.delete(deviceId);
      }
    });
  batteryInFlight.set(deviceId, pending);
  return pending;
}

async function refreshSubscribedBatteries(): Promise<void> {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  const ids = Array.from(batteryListeners.keys());
  await Promise.all(ids.map((id) => fetchDeviceBatteryShared(id, true)));
}

function ensureSharedRefreshTimer(): void {
  if (sharedRefreshTimer !== null || batteryListeners.size === 0) return;
  sharedRefreshTimer = window.setInterval(() => {
    void refreshSubscribedBatteries();
  }, BATTERY_REFRESH_INTERVAL_MS);
}

function cleanupSharedRefreshTimer(): void {
  if (batteryListeners.size === 0 && sharedRefreshTimer !== null) {
    window.clearInterval(sharedRefreshTimer);
    sharedRefreshTimer = null;
  }
}

/** 仅供单元测试重置模块级电量缓存与订阅定时器的辅助方法。 */
export function resetDeviceBatteryCache(): void {
  batteryCache.clear();
  batteryInFlight.clear();
  batteryListeners.clear();
  pendingBatteryQueue.length = 0;
  activeBatteryRequests = 0;
  if (sharedRefreshTimer !== null) {
    window.clearInterval(sharedRefreshTimer);
    sharedRefreshTimer = null;
  }
}

export function useDeviceBattery(
  deviceId: string | null,
  enabled: boolean,
): DeviceBatteryPayload | null {
  const [battery, setBattery] = useState<DeviceBatteryPayload | null>(() =>
    readFreshCachedBattery(deviceId, enabled),
  );

  useEffect(() => {
    if (!deviceId || !enabled) {
      setBattery(null);
      return;
    }

    const fresh = readFreshCachedBattery(deviceId, true);
    setBattery(fresh);

    let cancelled = false;
    const listener: BatteryListener = (payload) => {
      if (!cancelled) setBattery(payload);
    };

    let set = batteryListeners.get(deviceId);
    if (!set) {
      set = new Set();
      batteryListeners.set(deviceId, set);
    }
    set.add(listener);
    ensureSharedRefreshTimer();

    if (!fresh && !(typeof document !== "undefined" && document.visibilityState === "hidden")) {
      void fetchDeviceBatteryShared(deviceId, false).then((res) => {
        if (!cancelled && res) setBattery(res);
      });
    }

    return () => {
      cancelled = true;
      const listeners = batteryListeners.get(deviceId);
      if (listeners) {
        listeners.delete(listener);
        if (listeners.size === 0) {
          batteryListeners.delete(deviceId);
        }
      }
      cleanupSharedRefreshTimer();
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
