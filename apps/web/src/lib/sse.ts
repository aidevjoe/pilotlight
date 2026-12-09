import type { DeviceActionEvent, HumanInterventionEvent, LogEvent } from "@pilot/contracts";
import { useEffect, useState } from "react";
import { getStoredToken } from "./api/client.js";

export function useSseLogStream(options: {
  enabled: boolean;
  deviceId?: string;
  runId?: string;
  onLog: (evt: LogEvent) => void;
  onRunUpdated?: () => void;
  onDeviceAction?: (evt: DeviceActionEvent) => void;
  onHumanIntervention?: (evt: HumanInterventionEvent) => void;
}): boolean {
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!options.enabled) {
      setConnected(false);
      return;
    }
    const q = new URLSearchParams();
    if (options.deviceId) q.set("deviceId", options.deviceId);
    if (options.runId) q.set("runId", options.runId);
    // 浏览器 EventSource 无法附带 Authorization 头，仅 Token 鉴权模式下通过 query 携带
    const token = getStoredToken();
    if (token) q.set("token", token);
    const source = new EventSource(`/api/events/stream?${q.toString()}`);

    source.addEventListener("connected", () => setConnected(true));
    source.addEventListener("log", (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as LogEvent;
        options.onLog(parsed);
      } catch {
        // Ignore parse error
      }
    });
    source.addEventListener("device:action", (ev) => {
      if (!options.onDeviceAction) return;
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as DeviceActionEvent;
        options.onDeviceAction(parsed);
      } catch {
        // Ignore parse error
      }
    });
    source.addEventListener("human:intervention", (ev) => {
      if (!options.onHumanIntervention) return;
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as HumanInterventionEvent;
        options.onHumanIntervention(parsed);
      } catch {
        // Ignore parse error
      }
    });
    const handleStateEvent = () => {
      options.onRunUpdated?.();
    };
    source.addEventListener("run:updated", handleStateEvent);
    source.addEventListener("device:updated", handleStateEvent);
    source.onerror = () => setConnected(false);

    return () => {
      source.close();
      setConnected(false);
    };
  }, [
    options.enabled,
    options.deviceId,
    options.runId,
    options.onLog,
    options.onRunUpdated,
    options.onDeviceAction,
    options.onHumanIntervention,
  ]);

  return connected;
}
