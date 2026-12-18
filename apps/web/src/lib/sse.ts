import type {
  ApprovalPublicView,
  DeviceActionEvent,
  HumanInterventionEvent,
  LogEvent,
  TargetKind,
} from "@pilot/contracts";
import { useEffect, useRef, useState } from "react";

export interface ScriptUpdatedEvent {
  scriptId: string;
  action: "installed" | "rolled_back" | "deleted";
  version?: string;
}

export function useSseLogStream(options: {
  enabled: boolean;
  targetKind?: TargetKind;
  targetId?: string;
  runId?: string;
  /** 可选：读取已收到的最大日志序号，重建连接时通过 sinceSeq 补拉断线期间遗漏的日志。 */
  getLastSeq?: () => number;
  onLog: (evt: LogEvent) => void;
  onRunUpdated?: () => void;
  onDeviceAction?: (evt: DeviceActionEvent) => void;
  onHumanIntervention?: (evt: HumanInterventionEvent) => void;
  onApprovalUpdated?: (evt: ApprovalPublicView) => void;
  onScriptUpdated?: (evt: ScriptUpdatedEvent) => void;
  onReconnected?: () => void;
}): boolean {
  const [connected, setConnected] = useState(false);
  const [reconnectTick, setReconnectTick] = useState(0);
  const connectedRef = useRef(false);
  const hasConnectedOnceRef = useRef(false);
  const sourceRef = useRef<EventSource | null>(null);
  const hiddenAtRef = useRef<number | null>(null);
  const lastSeenSeqRef = useRef(0);
  const prevScopeRef = useRef("");
  const getLastSeqRef = useRef(options.getLastSeq);
  getLastSeqRef.current = options.getLastSeq;
  const callbacksRef = useRef({
    onLog: options.onLog,
    onRunUpdated: options.onRunUpdated,
    onDeviceAction: options.onDeviceAction,
    onHumanIntervention: options.onHumanIntervention,
    onApprovalUpdated: options.onApprovalUpdated,
    onScriptUpdated: options.onScriptUpdated,
    onReconnected: options.onReconnected,
  });
  callbacksRef.current = {
    onLog: options.onLog,
    onRunUpdated: options.onRunUpdated,
    onDeviceAction: options.onDeviceAction,
    onHumanIntervention: options.onHumanIntervention,
    onApprovalUpdated: options.onApprovalUpdated,
    onScriptUpdated: options.onScriptUpdated,
    onReconnected: options.onReconnected,
  };

  useEffect(() => {
    if (!options.enabled || typeof window === "undefined") return;
    const onVisibilityChange = () => {
      if (document.hidden) {
        hiddenAtRef.current = Date.now();
        return;
      }
      const hiddenFor = hiddenAtRef.current ? Date.now() - hiddenAtRef.current : 0;
      hiddenAtRef.current = null;
      const closed = sourceRef.current?.readyState === EventSource.CLOSED;
      if (!connectedRef.current || closed || hiddenFor > 15_000) {
        setReconnectTick((n) => n + 1);
      }
    };
    const onOnline = () => {
      setReconnectTick((n) => n + 1);
    };
    const onOffline = () => {
      connectedRef.current = false;
      setConnected(false);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [options.enabled]);

  useEffect(() => {
    void reconnectTick;
    const scopeKey = `${options.targetKind ?? ""}|${options.targetId ?? ""}|${options.runId ?? ""}`;
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      lastSeenSeqRef.current = 0;
    }
    if (!options.enabled) {
      connectedRef.current = false;
      hasConnectedOnceRef.current = false;
      setConnected(false);
      return;
    }
    const q = new URLSearchParams();
    if (options.targetKind) q.set("targetKind", options.targetKind);
    if (options.targetId) q.set("targetId", options.targetId);
    if (options.runId) q.set("runId", options.runId);
    const lastSeq = Math.max(getLastSeqRef.current?.() ?? 0, lastSeenSeqRef.current);
    if (lastSeq > 0) {
      q.set("sinceSeq", String(lastSeq));
    }
    const qs = q.toString();
    const source = new EventSource(`/api/events/stream${qs ? `?${qs}` : ""}`);
    sourceRef.current = source;

    let lastActivityAt = Date.now();
    const markActivity = () => {
      lastActivityAt = Date.now();
    };

    source.addEventListener("connected", () => {
      markActivity();
      const isReconnect = hasConnectedOnceRef.current;
      hasConnectedOnceRef.current = true;
      connectedRef.current = true;
      setConnected(true);
      if (isReconnect) {
        callbacksRef.current.onReconnected?.();
      }
    });
    source.addEventListener("heartbeat", () => {
      markActivity();
      if (!connectedRef.current) {
        connectedRef.current = true;
        setConnected(true);
      }
    });
    source.addEventListener("log", (ev) => {
      markActivity();
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as LogEvent;
        if (typeof parsed.seq === "number" && parsed.seq > lastSeenSeqRef.current) {
          lastSeenSeqRef.current = parsed.seq;
        }
        callbacksRef.current.onLog(parsed);
      } catch {
        // Ignore parse error
      }
    });
    source.addEventListener("device:action", (ev) => {
      markActivity();
      const cb = callbacksRef.current.onDeviceAction;
      if (!cb) return;
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as DeviceActionEvent;
        cb(parsed);
      } catch {
        // Ignore parse error
      }
    });
    source.addEventListener("human:intervention", (ev) => {
      markActivity();
      const cb = callbacksRef.current.onHumanIntervention;
      if (!cb) return;
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as HumanInterventionEvent;
        cb(parsed);
      } catch {
        // Ignore parse error
      }
    });
    source.addEventListener("approval:updated", (ev) => {
      markActivity();
      const cb = callbacksRef.current.onApprovalUpdated;
      if (!cb) return;
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as ApprovalPublicView;
        cb(parsed);
      } catch {
        // Ignore parse error
      }
    });
    source.addEventListener("script:updated", (ev) => {
      markActivity();
      const cb = callbacksRef.current.onScriptUpdated;
      if (!cb) return;
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as ScriptUpdatedEvent;
        cb(parsed);
      } catch {
        // Ignore parse error
      }
    });
    const handleStateEvent = () => {
      markActivity();
      callbacksRef.current.onRunUpdated?.();
    };
    source.addEventListener("run:updated", handleStateEvent);
    source.addEventListener("device:updated", handleStateEvent);
    source.onerror = () => {
      connectedRef.current = false;
      setConnected(false);
    };

    // Watchdog: server emits heartbeat every 20s; if silent >55s while visible & online, force reconnect
    const watchdogTimer = window.setInterval(() => {
      if (document.hidden || navigator.onLine === false) return;
      if (Date.now() - lastActivityAt > 55_000) {
        connectedRef.current = false;
        setConnected(false);
        setReconnectTick((n) => n + 1);
      }
    }, 15_000);

    return () => {
      window.clearInterval(watchdogTimer);
      source.close();
      if (sourceRef.current === source) {
        sourceRef.current = null;
      }
      connectedRef.current = false;
      setConnected(false);
    };
  }, [options.enabled, options.targetKind, options.targetId, options.runId, reconnectTick]);

  return connected;
}
