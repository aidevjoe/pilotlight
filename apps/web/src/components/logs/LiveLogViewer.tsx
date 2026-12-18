import type { LogEvent, ScreenEvidenceSnapshot } from "@pilot/contracts";
import { Activity, ArrowDown, Camera, Check, ChevronDown, ChevronRight, Copy } from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { api } from "../../lib/api/client.js";
import { type StaticMessageKey, type TranslateFn, useI18n } from "../../lib/i18n/index.js";
import { type BadgeTone, formatTimeShort } from "../../lib/labels.js";
import { Badge, Button } from "../ui/index.js";

/** 模块级帧快照 LRU 缓存（按 `${runId}:${frameSeq}` 去重，避免同帧反复请求）。 */
const MAX_CACHED_FRAMES = 100;
const screenFrameCache = new Map<string, ScreenEvidenceSnapshot>();

function getCachedFrame(cacheKey: string): ScreenEvidenceSnapshot | undefined {
  const hit = screenFrameCache.get(cacheKey);
  if (hit) {
    screenFrameCache.delete(cacheKey);
    screenFrameCache.set(cacheKey, hit);
  }
  return hit;
}

function setCachedFrame(cacheKey: string, frame: ScreenEvidenceSnapshot): void {
  screenFrameCache.delete(cacheKey);
  screenFrameCache.set(cacheKey, frame);
  while (screenFrameCache.size > MAX_CACHED_FRAMES) {
    const oldest = screenFrameCache.keys().next().value;
    if (oldest === undefined) break;
    screenFrameCache.delete(oldest);
  }
}

function formatScreenSource(src: string, t: TranslateFn): string {
  switch (src) {
    case "ocr":
      return "OCR";
    case "ui":
      return t("logs.source.ui");
    case "mixed":
      return t("logs.source.mixed");
    default:
      return src || t("logs.source.unknown");
  }
}

function levelBadgeMeta(
  level: LogEvent["level"],
  t: TranslateFn,
): { label: string; tone: BadgeTone } {
  switch (level) {
    case "error":
      return { label: t("logs.level.error"), tone: "danger" };
    case "warn":
      return { label: t("logs.level.warn"), tone: "warn" };
    case "debug":
      return { label: t("logs.level.debug"), tone: "neutral" };
    default:
      return { label: t("logs.level.info"), tone: "neutral" };
  }
}

function kindBadgeMeta(
  kind: LogEvent["kind"],
  t: TranslateFn,
): { label: string; tone: BadgeTone } | null {
  switch (kind) {
    case "decision":
      return { label: t("logs.kind.decision"), tone: "info" };
    case "action":
      return { label: t("logs.kind.action"), tone: "amber" };
    case "step":
      return { label: t("logs.kind.step"), tone: "info" };
    case "lifecycle":
      return { label: t("logs.kind.lifecycle"), tone: "neutral" };
    case "console":
      return { label: t("logs.kind.console"), tone: "neutral" };
    default:
      return null;
  }
}

export type LogLevelFilter = "standard" | "debug" | "actions" | "errors";

const LOG_LEVEL_FILTER_STORAGE_KEY = "pl.logs.levelFilter";
const VALID_LOG_LEVEL_FILTERS = new Set<LogLevelFilter>(["standard", "debug", "actions", "errors"]);
const logLevelFilterListeners = new Set<(next: LogLevelFilter) => void>();

export function readStoredLogLevelFilter(): LogLevelFilter {
  try {
    const raw = window.localStorage.getItem(LOG_LEVEL_FILTER_STORAGE_KEY);
    if (raw && VALID_LOG_LEVEL_FILTERS.has(raw as LogLevelFilter)) {
      return raw as LogLevelFilter;
    }
  } catch {
    // ignore storage errors
  }
  return "standard";
}

export function writeStoredLogLevelFilter(filter: LogLevelFilter): void {
  try {
    window.localStorage.setItem(LOG_LEVEL_FILTER_STORAGE_KEY, filter);
  } catch {
    // ignore storage errors
  }
  for (const listener of logLevelFilterListeners) {
    listener(filter);
  }
}

export function useLogLevelFilter(): readonly [LogLevelFilter, (next: LogLevelFilter) => void] {
  const [filter, setFilter] = useState<LogLevelFilter>(readStoredLogLevelFilter);

  useEffect(() => {
    const onLocalChange = (next: LogLevelFilter) => setFilter(next);
    logLevelFilterListeners.add(onLocalChange);
    const onStorage = (e: StorageEvent) => {
      if (e.key === LOG_LEVEL_FILTER_STORAGE_KEY) {
        setFilter(readStoredLogLevelFilter());
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      logLevelFilterListeners.delete(onLocalChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const update = useCallback((next: LogLevelFilter) => {
    setFilter(next);
    writeStoredLogLevelFilter(next);
  }, []);

  return [filter, update] as const;
}

export const LOG_LEVEL_FILTER_OPTIONS: ReadonlyArray<{
  value: LogLevelFilter;
  labelKey: StaticMessageKey;
}> = [
  { value: "standard", labelKey: "logs.filter.standard" },
  { value: "debug", labelKey: "logs.filter.debug" },
  { value: "actions", labelKey: "logs.filter.actions" },
  { value: "errors", labelKey: "logs.filter.errors" },
];

export function matchesLogLevelFilter(evt: LogEvent, filter: LogLevelFilter): boolean {
  switch (filter) {
    case "debug":
      return true;
    case "actions":
      return evt.kind === "decision" || evt.kind === "action" || evt.kind === "step";
    case "errors":
      return evt.level === "warn" || evt.level === "error";
    default:
      return evt.level !== "debug";
  }
}

interface ScriptSourceInfo {
  scriptId: string;
  entryId: string | null;
  fullTag: string;
  activityId: string;
}

function extractScriptSource(evt: LogEvent): ScriptSourceInfo | null {
  const meta = evt.meta;
  const rawScriptId = typeof meta?.scriptId === "string" ? meta.scriptId.trim() : "";
  if (!rawScriptId) return null;
  const rawEntryId = typeof meta?.entryId === "string" ? meta.entryId.trim() : "";
  const entryId = rawEntryId || null;
  const fullTag = entryId ? `${rawScriptId}:${entryId}` : rawScriptId;
  return {
    scriptId: rawScriptId,
    entryId,
    fullTag,
    activityId: `script:${fullTag}`,
  };
}

function eventKey(evt: LogEvent, index: number): string {
  return evt.seq !== undefined ? `seq:${evt.seq}` : `${index}:${evt.ts}:${evt.kind}:${evt.message}`;
}

function formatReadableDurationMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 59_950) {
    const sec = Math.round(ms / 100) / 10;
    return `${Number.isInteger(sec) ? sec.toFixed(0) : sec.toFixed(1)}s`;
  }
  const totalSec = Math.round(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return s > 0 ? `${h}h ${m}m ${s}s` : m > 0 ? `${h}h ${m}m` : `${h}h`;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

function formatLogMessage(message: string): string {
  return message.replace(/\((\d{4,})ms\)/g, (_m, digits: string) => {
    const ms = Number(digits);
    return Number.isFinite(ms) ? `(${formatReadableDurationMs(ms)})` : `(${digits}ms)`;
  });
}

function getDebugPollSignature(evt: LogEvent): string | null {
  if (
    evt.level !== "debug" ||
    evt.kind !== "log" ||
    evt.reason ||
    evt.frameSeq !== undefined ||
    evt.screen
  ) {
    return null;
  }
  const normalized = evt.message.replace(/\b\d+(?:\.\d+)?\s*(?:ms|s)\b/gi, "<dur>").trim();
  if (!normalized || normalized === evt.message.trim()) {
    // Only collapse noisy polling logs that vary only by timing (e.g. "in 263ms")
    return null;
  }
  const src = extractScriptSource(evt)?.fullTag ?? "";
  return `${src}|${evt.step ?? ""}|${normalized}`;
}

function extractDurationMs(message: string): number | null {
  const m = message.match(/\b(\d+(?:\.\d+)?)\s*(ms|s)\b/i);
  if (!m) return null;
  const val = Number(m[1]);
  if (!Number.isFinite(val)) return null;
  return m[2]?.toLowerCase() === "s" ? Math.round(val * 1000) : Math.round(val);
}

type RenderEntry =
  | { kind: "single"; evt: LogEvent; rawIndex: number; key: string }
  | {
      kind: "repeat-debug";
      evt: LogEvent;
      items: Array<{ evt: LogEvent; rawIndex: number; key: string }>;
      rawIndex: number;
      key: string;
      minMs: number | null;
      maxMs: number | null;
    };

const LONG_REASON_THRESHOLD = 96;
const VIRTUALIZE_THRESHOLD = 200;
const ESTIMATED_ROW_HEIGHT = 36;
const OVERSCAN_ROWS = 24;

/**
 * 通用实时决策日志视图：
 * 1. 正交渲染 `level` (debug/info/warn/error) 与 `kind` (log/action/decision/lifecycle/console/step)；
 * 2. 原生呈现结构化 `step` 路径、`reason` 依据与 `meta` 数据；
 * 3. 屏幕证据帧按 `frameSeq` 懒加载并做客户端 LRU 缓存；
 * 4. 智能吸底滚动：默认跟随最新日志，用户手动上滑翻看时自动暂停，回到底部或点按钮恢复。
 */
export function LiveLogViewer({
  logs,
  emptyText,
  maxHeight = 260,
  minHeight,
  fillHeight = false,
  showDetails = false,
  hideRedundantScriptTag = true,
  steps,
  ariaLabel,
}: {
  logs: LogEvent[];
  emptyText: string;
  maxHeight?: number | string;
  minHeight?: number | string;
  fillHeight?: boolean;
  showDetails?: boolean;
  /** 默认折叠每行重复的 scriptId:entryId 胶囊；多来源日志在来源切换处展示轻量分组分隔条。 */
  hideRedundantScriptTag?: boolean;
  /** 当前运行步骤列表，用于多来源日志切换分隔条显示人类可读步骤名。 */
  steps?: ReadonlyArray<{ activityId: string; label?: string }>;
  ariaLabel?: string;
}) {
  const { t } = useI18n();
  const boxRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(true);
  const autoScrollingRef = useRef(false);
  const autoScrollFrameRef = useRef<number | null>(null);
  const userInteractingRef = useRef(false);
  const userInteractTimerRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);
  const prevLenRef = useRef(0);
  const prevLastKeyRef = useRef<string | null>(null);

  const [pinnedToBottom, setPinnedToBottom] = useState(true);
  const [unreadCount, setUnreadCount] = useState(0);
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [expandedReasonKeys, setExpandedReasonKeys] = useState<Record<string, boolean>>({});
  const [expandedGroupKeys, setExpandedGroupKeys] = useState<Record<string, boolean>>({});
  const [frameState, setFrameState] = useState<
    Record<string, { loading?: boolean; error?: boolean; data?: ScreenEvidenceSnapshot }>
  >({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [viewportMetrics, setViewportMetrics] = useState({ scrollTop: 0, height: 0 });

  const syncViewportMetrics = useCallback(() => {
    const el = boxRef.current;
    if (!el) return;
    const nextScrollTop = el.scrollTop;
    const nextHeight = el.clientHeight;
    setViewportMetrics((prev) =>
      Math.abs(prev.scrollTop - nextScrollTop) < 12 && prev.height === nextHeight
        ? prev
        : { scrollTop: nextScrollTop, height: nextHeight },
    );
  }, []);

  const copyPayload = useCallback((key: string, text: string) => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopiedKey(key);
        window.setTimeout(() => {
          setCopiedKey((prev) => (prev === key ? null : prev));
        }, 1400);
      })
      .catch(() => {});
  }, []);

  const ensureScreenFrame = useCallback((runId: string, frameSeq: number) => {
    const cacheKey = `${runId}:${frameSeq}`;
    const cached = getCachedFrame(cacheKey);
    if (cached) {
      setFrameState((prev) =>
        prev[cacheKey]?.data ? prev : { ...prev, [cacheKey]: { data: cached } },
      );
      return;
    }
    setFrameState((prev) => {
      if (prev[cacheKey]?.loading || prev[cacheKey]?.data) return prev;
      return { ...prev, [cacheKey]: { loading: true } };
    });
    void api
      .getRunScreenFrame(runId, frameSeq)
      .then((res) => {
        if (res?.item) {
          setCachedFrame(cacheKey, res.item);
          setFrameState((prev) => ({ ...prev, [cacheKey]: { data: res.item } }));
        } else {
          setFrameState((prev) => ({ ...prev, [cacheKey]: { error: true } }));
        }
      })
      .catch(() => {
        setFrameState((prev) => ({ ...prev, [cacheKey]: { error: true } }));
      });
  }, []);

  const markUserInteracting = useCallback(() => {
    userInteractingRef.current = true;
    if (userInteractTimerRef.current !== null) {
      window.clearTimeout(userInteractTimerRef.current);
    }
    userInteractTimerRef.current = window.setTimeout(() => {
      userInteractingRef.current = false;
      userInteractTimerRef.current = null;
    }, 350);
  }, []);

  const scrollToBottom = useCallback(
    (resetUnread = true) => {
      const el = boxRef.current;
      pinnedRef.current = true;
      setPinnedToBottom(true);
      if (resetUnread) {
        setUnreadCount(0);
      }
      if (!el) return;

      autoScrollingRef.current = true;
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
      syncViewportMetrics();

      if (autoScrollFrameRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(autoScrollFrameRef.current);
      }
      if (typeof requestAnimationFrame === "function") {
        autoScrollFrameRef.current = requestAnimationFrame(() => {
          autoScrollFrameRef.current = null;
          const current = boxRef.current;
          if (current && pinnedRef.current) {
            current.scrollTop = current.scrollHeight;
            lastScrollTopRef.current = current.scrollTop;
            syncViewportMetrics();
          }
          requestAnimationFrame(() => {
            autoScrollingRef.current = false;
          });
        });
      } else {
        autoScrollingRef.current = false;
      }
    },
    [syncViewportMetrics],
  );

  const handleScroll = useCallback(() => {
    const el = boxRef.current;
    if (!el) return;
    syncViewportMetrics();
    const prevTop = lastScrollTopRef.current;
    const currentTop = el.scrollTop;
    lastScrollTopRef.current = currentTop;

    const distanceToBottom = el.scrollHeight - currentTop - el.clientHeight;
    const atBottom = distanceToBottom <= 40;

    if (atBottom) {
      if (!pinnedRef.current) {
        pinnedRef.current = true;
        setPinnedToBottom(true);
        setUnreadCount(0);
      }
      return;
    }

    if (autoScrollingRef.current) {
      return;
    }

    const scrolledUp = currentTop < prevTop - 2;
    if (scrolledUp || userInteractingRef.current) {
      if (pinnedRef.current) {
        pinnedRef.current = false;
        setPinnedToBottom(false);
      }
    } else if (pinnedRef.current) {
      autoScrollingRef.current = true;
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          autoScrollingRef.current = false;
        });
      } else {
        autoScrollingRef.current = false;
      }
    }
  }, [syncViewportMetrics]);

  useEffect(() => {
    return () => {
      if (autoScrollFrameRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(autoScrollFrameRef.current);
      }
      if (userInteractTimerRef.current !== null) {
        window.clearTimeout(userInteractTimerRef.current);
      }
    };
  }, []);

  useLayoutEffect(() => {
    if (logs.length === 0) {
      prevLenRef.current = 0;
      prevLastKeyRef.current = null;
      lastScrollTopRef.current = 0;
      setUnreadCount(0);
      setExpandedKeys({});
      setExpandedReasonKeys({});
      setExpandedGroupKeys({});
      setFrameState({});
      pinnedRef.current = true;
      setPinnedToBottom(true);
      return;
    }

    const lastEvt = logs[logs.length - 1];
    const lastKey = lastEvt ? eventKey(lastEvt, logs.length - 1) : null;
    const prevLen = prevLenRef.current;
    const prevLastKey = prevLastKeyRef.current;
    prevLenRef.current = logs.length;
    prevLastKeyRef.current = lastKey;

    // 若尾部日志未变（例如向上翻页加载更早日志 prepend），保持当前阅读位置不强制吸底、不误报未读数
    if (lastKey === prevLastKey) return;

    const delta = logs.length > prevLen ? logs.length - prevLen : 1;
    if (pinnedRef.current) {
      scrollToBottom(true);
    } else {
      setUnreadCount((c) => c + delta);
    }
  }, [logs, scrollToBottom]);

  useEffect(() => {
    syncViewportMetrics();
    if (typeof ResizeObserver !== "function") return;
    const box = boxRef.current;
    const content = contentRef.current;
    if (!box && !content) return;
    const observer = new ResizeObserver(() => {
      syncViewportMetrics();
      if (pinnedRef.current) {
        scrollToBottom(false);
      }
    });
    if (box) observer.observe(box);
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, [scrollToBottom, syncViewportMetrics]);

  // 全局展开详情时，对带 frameSeq 但尚未内联 screen 的可见帧做去重预拉（上限 10 帧防风暴）
  useEffect(() => {
    if (!showDetails) return;
    let fetched = 0;
    for (const evt of logs) {
      if (evt.screen || evt.frameSeq === undefined || !evt.runId) continue;
      const cacheKey = `${evt.runId}:${evt.frameSeq}`;
      if (getCachedFrame(cacheKey) || frameState[cacheKey]) continue;
      ensureScreenFrame(evt.runId, evt.frameSeq);
      fetched += 1;
      if (fetched >= 10) break;
    }
  }, [showDetails, logs, frameState, ensureScreenFrame]);

  const toggleExpand = (key: string, evt: LogEvent) => {
    const nextOpen = !expandedKeys[key];
    setExpandedKeys((prev) => ({ ...prev, [key]: nextOpen }));
    if (nextOpen && !evt.screen && evt.frameSeq !== undefined && evt.runId) {
      ensureScreenFrame(evt.runId, evt.frameSeq);
    }
  };

  const sourceAnalysis = useMemo(() => {
    const distinctFullTags = new Set<string>();
    const distinctScriptIds = new Set<string>();
    const sourceMetaByTag = new Map<string, ScriptSourceInfo>();

    for (const evt of logs) {
      const src = extractScriptSource(evt);
      if (!src) continue;
      distinctFullTags.add(src.fullTag);
      distinctScriptIds.add(src.scriptId);
      if (!sourceMetaByTag.has(src.fullTag)) {
        sourceMetaByTag.set(src.fullTag, src);
      }
    }

    const hasMultipleSources = distinctFullTags.size > 1;
    const singleScriptTag =
      distinctFullTags.size === 1 ? (Array.from(distinctFullTags)[0] ?? null) : null;
    const sameScriptSuite = hasMultipleSources && distinctScriptIds.size === 1;

    const stepLabelByActivityId = new Map<string, string>();
    if (steps) {
      for (const step of steps) {
        const id = step.activityId.trim();
        const label = step.label?.trim();
        if (id && label) {
          stepLabelByActivityId.set(id, label);
        }
      }
    }

    const rawDisplayMap = new Map<string, string>();
    for (const [fullTag, src] of sourceMetaByTag.entries()) {
      const mapped = stepLabelByActivityId.get(src.activityId);
      if (mapped) {
        rawDisplayMap.set(fullTag, mapped);
      } else if (sameScriptSuite && src.entryId) {
        rawDisplayMap.set(fullTag, src.entryId);
      } else {
        rawDisplayMap.set(fullTag, fullTag);
      }
    }

    // 同一任务套装内的多入口步骤标签通常共享 "<套装名> · <子任务名>" 前缀，自动去重只保留子任务名
    const displayLabels = new Map<string, string>(rawDisplayMap);
    if (sameScriptSuite && rawDisplayMap.size > 1) {
      const values = Array.from(rawDisplayMap.values());
      const firstValue = values[0];
      const firstSep = firstValue?.indexOf(" · ") ?? -1;
      if (firstValue && firstSep > 0) {
        const prefix = firstValue.slice(0, firstSep + 3);
        if (values.every((v) => v.startsWith(prefix) && v.length > prefix.length)) {
          for (const [tag, label] of rawDisplayMap.entries()) {
            displayLabels.set(tag, label.slice(prefix.length));
          }
        }
      }
    }

    return {
      hasMultipleSources,
      singleScriptTag,
      displayLabels,
    };
  }, [logs, steps]);

  const renderEntries = useMemo<RenderEntry[]>(() => {
    const result: RenderEntry[] = [];
    let i = 0;
    while (i < logs.length) {
      const evt = logs[i];
      if (!evt) {
        i += 1;
        continue;
      }
      const sig = showDetails ? null : getDebugPollSignature(evt);
      if (sig) {
        let j = i + 1;
        while (j < logs.length) {
          const nextEvt = logs[j];
          if (!nextEvt || getDebugPollSignature(nextEvt) !== sig) break;
          j += 1;
        }
        if (j - i >= 2) {
          const groupKey = `grp:${eventKey(evt, i)}`;
          const groupItems: Array<{ evt: LogEvent; rawIndex: number; key: string }> = [];
          let minMs: number | null = null;
          let maxMs: number | null = null;
          for (let k = i; k < j; k += 1) {
            const itemEvt = logs[k];
            if (!itemEvt) continue;
            groupItems.push({ evt: itemEvt, rawIndex: k, key: eventKey(itemEvt, k) });
            const dur = extractDurationMs(itemEvt.message);
            if (dur !== null) {
              minMs = minMs === null ? dur : Math.min(minMs, dur);
              maxMs = maxMs === null ? dur : Math.max(maxMs, dur);
            }
          }
          if (expandedGroupKeys[groupKey]) {
            for (const item of groupItems) {
              result.push({
                kind: "single",
                evt: item.evt,
                rawIndex: item.rawIndex,
                key: item.key,
              });
            }
          } else {
            const latest = groupItems[groupItems.length - 1];
            result.push({
              kind: "repeat-debug",
              evt: latest ? latest.evt : evt,
              items: groupItems,
              rawIndex: i,
              key: groupKey,
              minMs,
              maxMs,
            });
          }
          i = j;
          continue;
        }
      }
      result.push({ kind: "single", evt, rawIndex: i, key: eventKey(evt, i) });
      i += 1;
    }
    return result;
  }, [logs, showDetails, expandedGroupKeys]);

  const rowMetrics = useMemo(() => {
    if (renderEntries.length <= VIRTUALIZE_THRESHOLD) {
      return null;
    }
    const offsets = new Float64Array(renderEntries.length + 1);
    let acc = 0;
    for (let i = 0; i < renderEntries.length; i += 1) {
      offsets[i] = acc;
      const entry = renderEntries[i];
      if (!entry) {
        acc += ESTIMATED_ROW_HEIGHT;
        continue;
      }
      if (entry.kind === "repeat-debug") {
        acc += ESTIMATED_ROW_HEIGHT;
        continue;
      }
      const evt = entry.evt;
      const key = entry.key;
      let h = ESTIMATED_ROW_HEIGHT;
      if (evt.message && evt.message.length > 90) {
        h += Math.min(80, Math.floor(evt.message.length / 90) * 20);
      }
      if (evt.reason) {
        const reasonOpen = showDetails || Boolean(expandedReasonKeys[key]);
        h += reasonOpen ? 44 : 22;
      }
      const isExpanded = showDetails || Boolean(expandedKeys[key]);
      if (isExpanded) {
        const hasExtra =
          evt.meta && Object.keys(evt.meta).some((k) => k !== "scriptId" && k !== "entryId");
        if (hasExtra) h += 120;
        if (evt.screen || evt.frameSeq !== undefined) h += 160;
      }
      acc += h;
    }
    offsets[renderEntries.length] = acc;
    return offsets;
  }, [renderEntries, showDetails, expandedKeys, expandedReasonKeys]);

  const windowRange = useMemo(() => {
    if (!rowMetrics || viewportMetrics.height <= 0) {
      return { start: 0, end: renderEntries.length, topSpacer: 0, bottomSpacer: 0 };
    }
    const totalHeight = rowMetrics[renderEntries.length] ?? 0;
    const targetTop = Math.max(0, viewportMetrics.scrollTop);
    const targetBottom = targetTop + viewportMetrics.height;

    let lo = 0;
    let hi = renderEntries.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((rowMetrics[mid + 1] ?? totalHeight) < targetTop) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    const startIdx = Math.max(0, lo - OVERSCAN_ROWS);

    let endLo = lo;
    let endHi = renderEntries.length;
    while (endLo < endHi) {
      const mid = (endLo + endHi) >>> 1;
      if ((rowMetrics[mid] ?? totalHeight) < targetBottom) {
        endLo = mid + 1;
      } else {
        endHi = mid;
      }
    }
    const endIdx = Math.min(renderEntries.length, endLo + OVERSCAN_ROWS);

    return {
      start: startIdx,
      end: endIdx,
      topSpacer: rowMetrics[startIdx] ?? 0,
      bottomSpacer: Math.max(0, totalHeight - (rowMetrics[endIdx] ?? totalHeight)),
    };
  }, [renderEntries.length, rowMetrics, viewportMetrics.height, viewportMetrics.scrollTop]);

  return (
    <div
      style={{
        position: "relative",
        ...(fillHeight ? { flex: 1, display: "flex", flexDirection: "column", minHeight: 0 } : {}),
      }}
    >
      <div
        ref={boxRef}
        role="log"
        className="pl-log-box"
        style={{
          maxHeight,
          ...(minHeight !== undefined ? { minHeight } : {}),
          ...(fillHeight ? { flex: 1 } : {}),
        }}
        aria-label={ariaLabel ?? t("logs.defaultAria")}
        onScroll={handleScroll}
        onWheel={markUserInteracting}
        onTouchStart={markUserInteracting}
        onPointerDown={markUserInteracting}
        onKeyDown={markUserInteracting}
      >
        <div ref={contentRef} className={logs.length === 0 ? "pl-log-content--empty" : undefined}>
          {hideRedundantScriptTag &&
            showDetails &&
            sourceAnalysis.singleScriptTag &&
            logs.length > 0 && (
              <div
                className="pl-row"
                style={{
                  gap: 6,
                  paddingBottom: 6,
                  marginBottom: 6,
                  borderBottom: "1px dashed var(--border-subtle)",
                  fontSize: "var(--text-xs)",
                }}
              >
                <span className="text-muted">{t("logs.scriptSource")}</span>
                <Badge tone="info">{sourceAnalysis.singleScriptTag}</Badge>
              </div>
            )}
          {logs.length === 0 ? (
            <div className="pl-log-empty">
              <Activity size={20} aria-hidden="true" />
              <span>{emptyText}</span>
            </div>
          ) : (
            (() => {
              let lastRenderedSourceTag: string | null = null;
              let activeStepContext: string | null = null;
              for (let i = windowRange.start - 1; i >= 0; i -= 1) {
                const prevEntry = renderEntries[i];
                if (!prevEntry) continue;
                const prevSrc = extractScriptSource(prevEntry.evt);
                if (prevSrc && lastRenderedSourceTag === null) {
                  lastRenderedSourceTag = prevSrc.fullTag;
                }
                if (activeStepContext === null && prevEntry.evt.kind === "step") {
                  activeStepContext = (prevEntry.evt.step ?? prevEntry.evt.message).trim() || null;
                }
                if (lastRenderedSourceTag !== null && activeStepContext !== null) break;
              }
              const visibleEntries = renderEntries.slice(windowRange.start, windowRange.end);
              return (
                <>
                  {windowRange.topSpacer > 0 && (
                    <div
                      data-log-spacer="top"
                      aria-hidden="true"
                      style={{ height: windowRange.topSpacer }}
                    />
                  )}
                  {visibleEntries.map((entry) => {
                    const evt = entry.evt;
                    const key = entry.key;
                    const scriptSource = extractScriptSource(evt);
                    const showDivider =
                      hideRedundantScriptTag &&
                      sourceAnalysis.hasMultipleSources &&
                      scriptSource !== null &&
                      scriptSource.fullTag !== lastRenderedSourceTag;
                    if (showDivider) {
                      activeStepContext = null;
                    }
                    if (scriptSource !== null) {
                      lastRenderedSourceTag = scriptSource.fullTag;
                    }
                    const dividerLabel = scriptSource
                      ? (sourceAnalysis.displayLabels.get(scriptSource.fullTag) ??
                        scriptSource.fullTag)
                      : null;

                    if (entry.kind === "repeat-debug") {
                      const matchesActiveStep =
                        Boolean(evt.step) &&
                        Boolean(activeStepContext) &&
                        (evt.step?.trim() === activeStepContext ||
                          activeStepContext?.includes(evt.step?.trim() ?? ""));
                      const rangeLabel =
                        entry.minMs !== null && entry.maxMs !== null
                          ? entry.minMs === entry.maxMs
                            ? formatReadableDurationMs(entry.minMs)
                            : `${formatReadableDurationMs(entry.minMs)}–${formatReadableDurationMs(entry.maxMs)}`
                          : null;
                      return (
                        <Fragment key={key}>
                          {showDivider && scriptSource && dividerLabel && (
                            <div className="pl-log-group-divider" title={scriptSource.fullTag}>
                              <span className="pl-log-group-divider-label">{dividerLabel}</span>
                              {showDetails && dividerLabel !== scriptSource.fullTag && (
                                <span className="pl-log-group-divider-raw mono">
                                  {scriptSource.fullTag}
                                </span>
                              )}
                            </div>
                          )}
                          <div
                            className={
                              matchesActiveStep
                                ? "pl-log-line pl-log-line--under-step"
                                : "pl-log-line"
                            }
                          >
                            <span className="text-muted mono tabular pl-shrink-0 pl-text-xs">
                              {formatTimeShort(evt.ts)}
                            </span>
                            <div className="pl-min-w-0 pl-flex-1">
                              <div className="pl-row pl-gap-1-5 pl-flex-wrap">
                                <Badge tone="neutral">{t("logs.level.debug")}</Badge>
                                {evt.step && !matchesActiveStep && (
                                  <span className="pl-log-step-tag text-muted mono">
                                    {evt.step}
                                  </span>
                                )}
                                <span style={{ color: "var(--text-muted)" }}>
                                  {formatLogMessage(evt.message)}
                                </span>
                                <button
                                  type="button"
                                  className="pl-log-collapse-pill"
                                  aria-label={t("logs.collapsedRepeatAria", {
                                    count: entry.items.length,
                                  })}
                                  onClick={() =>
                                    setExpandedGroupKeys((prev) => ({
                                      ...prev,
                                      [key]: true,
                                    }))
                                  }
                                >
                                  <ChevronRight size={10} />×{entry.items.length}
                                  {rangeLabel ? ` · ${rangeLabel}` : ""}
                                </button>
                              </div>
                            </div>
                          </div>
                        </Fragment>
                      );
                    }

                    const kindBadge = kindBadgeMeta(evt.kind, t);
                    const lvlBadge = levelBadgeMeta(evt.level, t);
                    const showSeparateLevel =
                      !kindBadge ||
                      evt.level === "error" ||
                      evt.level === "warn" ||
                      evt.level === "debug";

                    const isStepBanner = evt.kind === "step";
                    if (isStepBanner) {
                      activeStepContext = (evt.step ?? evt.message).trim() || null;
                    }
                    const matchesActiveStep =
                      !isStepBanner &&
                      Boolean(evt.step) &&
                      Boolean(activeStepContext) &&
                      (evt.step?.trim() === activeStepContext ||
                        activeStepContext?.includes(evt.step?.trim() ?? ""));

                    const meta = evt.meta;
                    const extraMeta = meta
                      ? Object.fromEntries(
                          Object.entries(meta).filter(([k]) => k !== "scriptId" && k !== "entryId"),
                        )
                      : {};
                    const hasExtraMeta = Object.keys(extraMeta).length > 0;

                    const frameCacheKey =
                      evt.frameSeq !== undefined && evt.runId
                        ? `${evt.runId}:${evt.frameSeq}`
                        : null;
                    const cachedOrStateFrame = frameCacheKey
                      ? (frameState[frameCacheKey]?.data ?? getCachedFrame(frameCacheKey))
                      : undefined;
                    const screenEvidence: ScreenEvidenceSnapshot | undefined =
                      evt.screen ?? cachedOrStateFrame;
                    const hasFrameRef = Boolean(screenEvidence || frameCacheKey);
                    const frameLoading = Boolean(
                      frameCacheKey && !screenEvidence && frameState[frameCacheKey]?.loading,
                    );
                    const frameError = Boolean(
                      frameCacheKey && !screenEvidence && frameState[frameCacheKey]?.error,
                    );

                    const hasExpandable = hasExtraMeta || hasFrameRef;
                    const isExpanded = showDetails || Boolean(expandedKeys[key]);

                    return (
                      <Fragment key={key}>
                        {showDivider && scriptSource && dividerLabel && (
                          <div className="pl-log-group-divider" title={scriptSource.fullTag}>
                            <span className="pl-log-group-divider-label">{dividerLabel}</span>
                            {showDetails && dividerLabel !== scriptSource.fullTag && (
                              <span className="pl-log-group-divider-raw mono">
                                {scriptSource.fullTag}
                              </span>
                            )}
                          </div>
                        )}
                        <div
                          className={
                            isStepBanner
                              ? "pl-log-line pl-log-line--step"
                              : matchesActiveStep
                                ? "pl-log-line pl-log-line--under-step"
                                : "pl-log-line"
                          }
                        >
                          <span className="text-muted mono tabular pl-shrink-0 pl-text-xs">
                            {formatTimeShort(evt.ts)}
                          </span>
                          <div className="pl-min-w-0 pl-flex-1">
                            <div className="pl-row pl-gap-1-5 pl-flex-wrap">
                              {kindBadge && <Badge tone={kindBadge.tone}>{kindBadge.label}</Badge>}
                              {showSeparateLevel && (
                                <Badge tone={lvlBadge.tone}>{lvlBadge.label}</Badge>
                              )}
                              {evt.step && !isStepBanner && !matchesActiveStep && (
                                <span className="pl-log-step-tag text-muted mono">{evt.step}</span>
                              )}
                              {scriptSource && !hideRedundantScriptTag && (
                                <Badge tone="info">{scriptSource.fullTag}</Badge>
                              )}
                              <span
                                style={{
                                  fontWeight: evt.kind === "step" ? 600 : undefined,
                                  color:
                                    evt.level === "error"
                                      ? "var(--status-danger)"
                                      : evt.level === "warn"
                                        ? "var(--status-warn)"
                                        : evt.level === "debug"
                                          ? "var(--text-muted)"
                                          : "inherit",
                                }}
                              >
                                {formatLogMessage(evt.message)}
                              </span>
                              {hasExpandable && !showDetails && (
                                <button
                                  type="button"
                                  className="pl-log-ctx-btn"
                                  data-open={isExpanded || undefined}
                                  aria-expanded={isExpanded}
                                  title={
                                    evt.frameSeq !== undefined && !hasExtraMeta
                                      ? t("logs.viewSnapshot", { seq: evt.frameSeq })
                                      : t("logs.decisionContext")
                                  }
                                  aria-label={
                                    evt.frameSeq !== undefined && !hasExtraMeta
                                      ? t("logs.viewSnapshot", { seq: evt.frameSeq })
                                      : t("logs.decisionContext")
                                  }
                                  onClick={() => toggleExpand(key, evt)}
                                >
                                  {isExpanded ? (
                                    <ChevronDown size={11} />
                                  ) : (
                                    <ChevronRight size={11} />
                                  )}
                                  {evt.frameSeq !== undefined && !hasExtraMeta ? (
                                    <>
                                      <Camera size={10} /> #{evt.frameSeq}
                                    </>
                                  ) : (
                                    t("logs.decisionContext")
                                  )}
                                </button>
                              )}
                            </div>

                            {evt.reason &&
                              (() => {
                                const isLongReason =
                                  !showDetails &&
                                  (evt.reason.length > LONG_REASON_THRESHOLD ||
                                    evt.reason.includes("\n"));
                                if (!isLongReason) {
                                  return <div className="pl-log-reason">{evt.reason}</div>;
                                }
                                const reasonOpen = Boolean(expandedReasonKeys[key]);
                                return (
                                  <button
                                    type="button"
                                    className="pl-log-reason pl-log-reason--collapsible"
                                    data-expanded={reasonOpen || undefined}
                                    aria-expanded={reasonOpen}
                                    onClick={() =>
                                      setExpandedReasonKeys((prev) => ({
                                        ...prev,
                                        [key]: !prev[key],
                                      }))
                                    }
                                  >
                                    {evt.reason}
                                  </button>
                                );
                              })()}

                            {isExpanded && hasExtraMeta && (
                              <div className="pl-log-json-wrap pl-mt-1">
                                <div className="pl-log-json-head">
                                  <span>{t("logs.detailPrefix")}</span>
                                  <button
                                    type="button"
                                    className="pl-diag-copy-btn"
                                    title={t("common.copy")}
                                    aria-label={t("common.copy")}
                                    onClick={() =>
                                      copyPayload(`${key}:meta`, JSON.stringify(extraMeta, null, 2))
                                    }
                                  >
                                    {copiedKey === `${key}:meta` ? (
                                      <Check size={12} />
                                    ) : (
                                      <Copy size={12} />
                                    )}
                                  </button>
                                </div>
                                <pre className="pl-log-json-pre mono">
                                  {JSON.stringify(extraMeta, null, 2)}
                                </pre>
                              </div>
                            )}

                            {isExpanded && frameLoading && (
                              <div className="text-muted pl-text-2xs pl-mt-1">
                                {t("logs.frameLoading")}
                              </div>
                            )}

                            {isExpanded && frameError && (
                              <div className="text-muted pl-text-2xs pl-mt-1">
                                {t("logs.frameLoadFailed")}
                              </div>
                            )}

                            {isExpanded && screenEvidence && (
                              <div className="pl-log-evidence-card">
                                <div className="pl-between pl-gap-2 pl-flex-wrap">
                                  <span className="mono pl-text-xs pl-font-semibold">
                                    {t("logs.snapshotTitle", {
                                      pkg: screenEvidence.packageName || t("logs.unknownApp"),
                                    })}
                                  </span>
                                  <div className="pl-row pl-gap-1-5">
                                    <span className="text-muted mono pl-text-2xs">
                                      {formatScreenSource(screenEvidence.source, t)} ·{" "}
                                      {screenEvidence.screenSize} ·{" "}
                                      {t("logs.nodeCount", { count: screenEvidence.nodeCount })}
                                      {screenEvidence.frameSeq > 0
                                        ? ` · ${t("logs.frameSeq", { seq: screenEvidence.frameSeq })}`
                                        : ""}
                                    </span>
                                    <button
                                      type="button"
                                      className="pl-diag-copy-btn"
                                      title={t("common.copy")}
                                      aria-label={t("common.copy")}
                                      onClick={() =>
                                        copyPayload(
                                          `${key}:screen`,
                                          JSON.stringify(screenEvidence, null, 2),
                                        )
                                      }
                                    >
                                      {copiedKey === `${key}:screen` ? (
                                        <Check size={12} />
                                      ) : (
                                        <Copy size={12} />
                                      )}
                                    </button>
                                  </div>
                                </div>
                                {screenEvidence.nodes.length === 0 &&
                                !screenEvidence.unpositionedText?.length ? (
                                  <div className="text-muted pl-text-2xs">
                                    {t("logs.noTextNodes")}
                                  </div>
                                ) : (
                                  <div className="pl-log-evidence-nodes">
                                    {(() => {
                                      const nodeKeyCounts = new Map<string, number>();
                                      return screenEvidence.nodes.map((node) => {
                                        const cx = Math.round(
                                          (node.bounds[0] + node.bounds[2]) / 2,
                                        );
                                        const cy = Math.round(
                                          (node.bounds[1] + node.bounds[3]) / 2,
                                        );
                                        const baseKey = `${node.source}:${node.text}:${cx}:${cy}:${node.resourceId ?? ""}`;
                                        const occ = (nodeKeyCounts.get(baseKey) ?? 0) + 1;
                                        nodeKeyCounts.set(baseKey, occ);
                                        return (
                                          <div
                                            key={`${baseKey}#${occ}`}
                                            className="pl-row"
                                            style={{
                                              gap: 6,
                                              fontSize: "var(--text-2xs)",
                                              alignItems: "baseline",
                                            }}
                                          >
                                            <Badge tone={node.source === "ocr" ? "amber" : "info"}>
                                              {node.source === "ocr" ? "OCR" : "UI"}
                                            </Badge>
                                            <span className="pl-font-medium">{node.text}</span>
                                            <span className="text-muted mono">
                                              ({cx}, {cy})
                                            </span>
                                            {node.resourceId && (
                                              <span className="text-muted mono">
                                                {node.resourceId}
                                              </span>
                                            )}
                                          </div>
                                        );
                                      });
                                    })()}
                                    {screenEvidence.unpositionedText &&
                                      screenEvidence.unpositionedText.length > 0 && (
                                        <div className="text-muted pl-text-2xs pl-mt-1">
                                          {t("logs.unpositionedOnly")}
                                        </div>
                                      )}
                                    {(() => {
                                      const textKeyCounts = new Map<string, number>();
                                      return screenEvidence.unpositionedText?.map((text) => {
                                        const occ = (textKeyCounts.get(text) ?? 0) + 1;
                                        textKeyCounts.set(text, occ);
                                        return (
                                          <div
                                            key={`u:${text}#${occ}`}
                                            className="pl-row"
                                            style={{
                                              gap: 6,
                                              fontSize: "var(--text-2xs)",
                                              alignItems: "baseline",
                                            }}
                                          >
                                            <Badge tone="amber">{t("logs.plainTextBadge")}</Badge>
                                            <span className="pl-font-medium">{text}</span>
                                          </div>
                                        );
                                      });
                                    })()}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </Fragment>
                    );
                  })}
                  {windowRange.bottomSpacer > 0 && (
                    <div
                      data-log-spacer="bottom"
                      aria-hidden="true"
                      style={{ height: windowRange.bottomSpacer }}
                    />
                  )}
                </>
              );
            })()
          )}
        </div>
      </div>

      {!pinnedToBottom && logs.length > 0 && (
        <div
          style={{
            position: "absolute",
            right: 12,
            bottom: 10,
            zIndex: 2,
          }}
        >
          <Button size="sm" variant="primary" onClick={() => scrollToBottom(true)}>
            <ArrowDown size={12} /> {t("logs.scrollToLatest")}
            {unreadCount > 0 ? ` (+${unreadCount})` : ""}
          </Button>
        </div>
      )}
    </div>
  );
}
