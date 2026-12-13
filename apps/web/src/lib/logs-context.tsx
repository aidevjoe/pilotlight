import type { LogEvent } from "@pilot/contracts";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";

export const MAX_LOGS_PER_RUN = 500;
export const MAX_RUN_BUCKETS = 30;
const GLOBAL_BUCKET_KEY = "__global__";

interface LogsStateValue {
  buckets: Map<string, LogEvent[]>;
  liveLogs: LogEvent[];
}

interface LogsActionsValue {
  appendLiveLog: (evt: LogEvent) => void;
  clearLiveLogs: (runId?: string) => void;
  getLastSeq: () => number;
}

const LogsStateContext = createContext<LogsStateValue | null>(null);
const LogsActionsContext = createContext<LogsActionsValue | null>(null);

function isDuplicateEvent(bucket: readonly LogEvent[], evt: LogEvent): boolean {
  if (evt.seq !== undefined) {
    for (let i = bucket.length - 1; i >= Math.max(0, bucket.length - 40); i -= 1) {
      if (bucket[i]?.seq === evt.seq) return true;
    }
    return false;
  }
  const last = bucket[bucket.length - 1];
  return Boolean(
    last &&
      last.ts === evt.ts &&
      last.level === evt.level &&
      last.kind === evt.kind &&
      last.message === evt.message,
  );
}

/**
 * 独立于全局 AppStore 的实时日志上下文（按 runId 分桶 LRU）：
 * - 写通道（useLogsActions）引用永久稳定，SSE 高频推送日志不会触发 AppStoreProvider 及无关页面重渲染；
 * - 每个 runId 独立保留最近 500 条日志，最多保留最近活跃的 30 个 run 桶，多任务并发互不挤占；
 * - 读通道（useLiveLogs / useRunLiveLogs）仅由 RunMonitorDock 与 DevicesPage 订阅。
 */
export function LogsProvider({ children }: { children: ReactNode }) {
  const [buckets, setBuckets] = useState<Map<string, LogEvent[]>>(() => new Map());
  const lastSeqRef = useRef(0);

  const appendLiveLog = useCallback((evt: LogEvent) => {
    if (typeof evt.seq === "number" && evt.seq > lastSeqRef.current) {
      lastSeqRef.current = evt.seq;
    }
    const key = evt.runId || GLOBAL_BUCKET_KEY;
    setBuckets((prev) => {
      const existing = prev.get(key);
      if (existing && isDuplicateEvent(existing, evt)) {
        return prev;
      }
      const next = new Map(prev);
      const updated = existing
        ? existing.length >= MAX_LOGS_PER_RUN
          ? [...existing.slice(-(MAX_LOGS_PER_RUN - 1)), evt]
          : [...existing, evt]
        : [evt];
      // LRU：刷新最近活跃桶到 Map 尾部
      next.delete(key);
      next.set(key, updated);
      while (next.size > MAX_RUN_BUCKETS) {
        const oldestKey = next.keys().next().value;
        if (oldestKey === undefined) break;
        next.delete(oldestKey);
      }
      return next;
    });
  }, []);

  const clearLiveLogs = useCallback((runId?: string) => {
    if (!runId) {
      setBuckets(new Map());
      return;
    }
    setBuckets((prev) => {
      if (!prev.has(runId)) return prev;
      const next = new Map(prev);
      next.delete(runId);
      return next;
    });
  }, []);

  const getLastSeq = useCallback(() => lastSeqRef.current, []);

  const liveLogs = useMemo(() => {
    if (buckets.size === 0) return [];
    const merged: LogEvent[] = [];
    for (const list of buckets.values()) {
      for (const item of list) {
        merged.push(item);
      }
    }
    merged.sort((a, b) => {
      if (a.seq !== undefined && b.seq !== undefined && a.seq !== b.seq) {
        return a.seq - b.seq;
      }
      return a.ts - b.ts;
    });
    return merged.slice(-MAX_LOGS_PER_RUN);
  }, [buckets]);

  const stateValue = useMemo<LogsStateValue>(() => ({ buckets, liveLogs }), [buckets, liveLogs]);
  const actions = useMemo<LogsActionsValue>(
    () => ({ appendLiveLog, clearLiveLogs, getLastSeq }),
    [appendLiveLog, clearLiveLogs, getLastSeq],
  );

  return (
    <LogsActionsContext.Provider value={actions}>
      <LogsStateContext.Provider value={stateValue}>{children}</LogsStateContext.Provider>
    </LogsActionsContext.Provider>
  );
}

export function useLogsActions(): LogsActionsValue {
  const ctx = useContext(LogsActionsContext);
  if (!ctx) throw new Error("useLogsActions must be used inside LogsProvider");
  return ctx;
}

export function useLiveLogs(): {
  liveLogs: LogEvent[];
  getLogsForRun: (runId: string) => LogEvent[];
  clearLiveLogs: (runId?: string) => void;
} {
  const state = useContext(LogsStateContext);
  const actions = useContext(LogsActionsContext);
  if (state === null || !actions) {
    throw new Error("useLiveLogs must be used inside LogsProvider");
  }
  const getLogsForRun = useCallback(
    (runId: string) => state.buckets.get(runId) ?? [],
    [state.buckets],
  );
  return {
    liveLogs: state.liveLogs,
    getLogsForRun,
    clearLiveLogs: actions.clearLiveLogs,
  };
}
