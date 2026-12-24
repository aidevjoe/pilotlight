import type { LogEvent } from "@pilot/contracts";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

export const MAX_LOGS_PER_RUN = 500;
export const MAX_RUN_BUCKETS = 30;
const GLOBAL_BUCKET_KEY = "__global__";
const HIDDEN_FLUSH_DELAY_MS = 32;
const EMPTY_LOGS: LogEvent[] = [];

interface LogsStateValue {
  buckets: Map<string, LogEvent[]>;
  getAllLiveLogs: () => LogEvent[];
  readonly liveLogs: LogEvent[];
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

/** 批量合并一批日志到分桶 Map，每个受影响的 run 桶每批仅分配一次数组。 */
function applyLogBatch(
  prev: Map<string, LogEvent[]>,
  batch: readonly LogEvent[],
): Map<string, LogEvent[]> {
  let next: Map<string, LogEvent[]> | null = null;
  const clonedBuckets = new Set<string>();

  for (const evt of batch) {
    const key = evt.runId || GLOBAL_BUCKET_KEY;
    const sourceMap = next ?? prev;
    const existing = sourceMap.get(key);
    if (existing && isDuplicateEvent(existing, evt)) {
      continue;
    }
    if (!next) {
      next = new Map(prev);
    }
    let bucket: LogEvent[];
    if (existing) {
      if (clonedBuckets.has(key)) {
        bucket = existing;
      } else {
        bucket = existing.slice();
        clonedBuckets.add(key);
      }
      bucket.push(evt);
    } else {
      bucket = [evt];
      clonedBuckets.add(key);
    }
    // LRU：刷新最近活跃桶到 Map 尾部
    next.delete(key);
    next.set(key, bucket);
  }

  if (!next) return prev;

  for (const key of clonedBuckets) {
    const bucket = next.get(key);
    if (bucket && bucket.length > MAX_LOGS_PER_RUN) {
      next.set(key, bucket.slice(-MAX_LOGS_PER_RUN));
    }
  }
  while (next.size > MAX_RUN_BUCKETS) {
    const oldestKey = next.keys().next().value;
    if (oldestKey === undefined) break;
    next.delete(oldestKey);
  }
  return next;
}

function mergeBucketsChronologically(buckets: Map<string, LogEvent[]>): LogEvent[] {
  if (buckets.size === 0) return EMPTY_LOGS;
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
}

/**
 * 独立于全局 AppStore 的实时日志上下文（按 runId 分桶 LRU + 帧级微批处理）：
 * - 写通道（useLogsActions）引用永久稳定，SSE 高频推送日志不会触发 AppStoreProvider 及无关页面重渲染；
 * - 同一帧（或后台 32ms 窗口）内到达的多条 SSE 日志合并为单次状态提交，避免断线补发 500 条时掉帧；
 * - 每个 runId 独立保留最近 500 条日志，最多保留最近活跃的 30 个 run 桶，多任务并发互不挤占；
 * - 全局合并排序（getAllLiveLogs / liveLogs）按需惰性计算并按 buckets 引用缓存。
 */
export function LogsProvider({ children }: { children: ReactNode }) {
  const [buckets, setBuckets] = useState<Map<string, LogEvent[]>>(() => new Map());
  const lastSeqRef = useRef(0);
  const pendingRef = useRef<LogEvent[]>([]);
  const rafIdRef = useRef<number | null>(null);
  const timerIdRef = useRef<number | null>(null);

  const cancelScheduledFlush = useCallback(() => {
    if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (timerIdRef.current !== null) {
      window.clearTimeout(timerIdRef.current);
      timerIdRef.current = null;
    }
  }, []);

  const flushPending = useCallback(() => {
    rafIdRef.current = null;
    timerIdRef.current = null;
    if (pendingRef.current.length === 0) return;
    const batch = pendingRef.current.splice(0);
    setBuckets((prev) => applyLogBatch(prev, batch));
  }, []);

  const scheduleFlush = useCallback(() => {
    if (rafIdRef.current !== null || timerIdRef.current !== null) return;
    const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
    if (!hidden && typeof requestAnimationFrame === "function") {
      rafIdRef.current = requestAnimationFrame(flushPending);
    } else {
      timerIdRef.current = window.setTimeout(flushPending, HIDDEN_FLUSH_DELAY_MS);
    }
  }, [flushPending]);

  useEffect(() => {
    return () => {
      cancelScheduledFlush();
      pendingRef.current = [];
    };
  }, [cancelScheduledFlush]);

  const appendLiveLog = useCallback(
    (evt: LogEvent) => {
      if (typeof evt.seq === "number" && evt.seq > lastSeqRef.current) {
        lastSeqRef.current = evt.seq;
      }
      pendingRef.current.push(evt);
      scheduleFlush();
    },
    [scheduleFlush],
  );

  const clearLiveLogs = useCallback(
    (runId?: string) => {
      if (!runId) {
        cancelScheduledFlush();
        pendingRef.current = [];
        setBuckets(new Map());
        return;
      }
      if (pendingRef.current.length > 0) {
        pendingRef.current = pendingRef.current.filter((evt) => evt.runId !== runId);
      }
      setBuckets((prev) => {
        if (!prev.has(runId)) return prev;
        const next = new Map(prev);
        next.delete(runId);
        return next;
      });
    },
    [cancelScheduledFlush],
  );

  const getLastSeq = useCallback(() => lastSeqRef.current, []);

  const stateValue = useMemo<LogsStateValue>(() => {
    let cachedMerged: LogEvent[] | null = null;
    const getAllLiveLogs = () => {
      if (cachedMerged === null) {
        cachedMerged = mergeBucketsChronologically(buckets);
      }
      return cachedMerged;
    };
    return {
      buckets,
      getAllLiveLogs,
      get liveLogs() {
        return getAllLiveLogs();
      },
    };
  }, [buckets]);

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
  readonly liveLogs: LogEvent[];
  getAllLiveLogs: () => LogEvent[];
  getLogsForRun: (runId?: string | null) => LogEvent[];
  clearLiveLogs: (runId?: string) => void;
} {
  const state = useContext(LogsStateContext);
  const actions = useContext(LogsActionsContext);
  if (!state || !actions) {
    throw new Error("useLiveLogs must be used inside LogsProvider");
  }
  const getLogsForRun = useCallback(
    (runId?: string | null) => {
      if (!runId) return state.getAllLiveLogs();
      return state.buckets.get(runId) ?? EMPTY_LOGS;
    },
    [state],
  );
  return useMemo(
    () => ({
      get liveLogs() {
        return state.getAllLiveLogs();
      },
      getAllLiveLogs: state.getAllLiveLogs,
      getLogsForRun,
      clearLiveLogs: actions.clearLiveLogs,
    }),
    [state, getLogsForRun, actions.clearLiveLogs],
  );
}
