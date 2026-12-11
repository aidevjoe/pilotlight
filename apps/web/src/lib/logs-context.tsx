import type { LogEvent } from "@pilot/contracts";
import { type ReactNode, createContext, useCallback, useContext, useMemo, useState } from "react";

const MAX_LIVE_LOGS = 200;

interface LogsActionsValue {
  appendLiveLog: (evt: LogEvent) => void;
  clearLiveLogs: () => void;
}

const LogsStateContext = createContext<LogEvent[] | null>(null);
const LogsActionsContext = createContext<LogsActionsValue | null>(null);

/**
 * 独立于全局 AppStore 的实时日志上下文：
 * - 写通道（useLogsActions）引用永久稳定，SSE 高频推送日志不会触发 AppStoreProvider 及无关页面重渲染；
 * - 读通道（useLiveLogs）仅由 RunMonitorDock 与 DevicesPage 订阅。
 */
export function LogsProvider({ children }: { children: ReactNode }) {
  const [liveLogs, setLiveLogs] = useState<LogEvent[]>([]);

  const appendLiveLog = useCallback((evt: LogEvent) => {
    setLiveLogs((prev) => [...prev.slice(-(MAX_LIVE_LOGS - 1)), evt]);
  }, []);

  const clearLiveLogs = useCallback(() => {
    setLiveLogs([]);
  }, []);

  const actions = useMemo(() => ({ appendLiveLog, clearLiveLogs }), [appendLiveLog, clearLiveLogs]);

  return (
    <LogsActionsContext.Provider value={actions}>
      <LogsStateContext.Provider value={liveLogs}>{children}</LogsStateContext.Provider>
    </LogsActionsContext.Provider>
  );
}

export function useLogsActions(): LogsActionsValue {
  const ctx = useContext(LogsActionsContext);
  if (!ctx) throw new Error("useLogsActions must be used inside LogsProvider");
  return ctx;
}

export function useLiveLogs(): { liveLogs: LogEvent[]; clearLiveLogs: () => void } {
  const liveLogs = useContext(LogsStateContext);
  const actions = useContext(LogsActionsContext);
  if (liveLogs === null || !actions) {
    throw new Error("useLiveLogs must be used inside LogsProvider");
  }
  return { liveLogs, clearLiveLogs: actions.clearLiveLogs };
}
