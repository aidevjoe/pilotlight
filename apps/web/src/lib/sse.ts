import type {
  DeviceActionEvent,
  HumanInterventionEvent,
  LogEvent,
  TargetKind,
} from "@pilot/contracts";
import { useEffect, useState } from "react";

export function useSseLogStream(options: {
  enabled: boolean;
  targetKind?: TargetKind;
  targetId?: string;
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
    if (options.targetKind) q.set("targetKind", options.targetKind);
    if (options.targetId) q.set("targetId", options.targetId);
    if (options.runId) q.set("runId", options.runId);
    const qs = q.toString();
    const source = new EventSource(`/api/events/stream${qs ? `?${qs}` : ""}`);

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
    options.targetKind,
    options.targetId,
    options.runId,
    options.onLog,
    options.onRunUpdated,
    options.onDeviceAction,
    options.onHumanIntervention,
  ]);

  return connected;
}
