import type { LogEvent, ScreenEvidenceSnapshot } from "@pilot/contracts";
import { Activity, ArrowDown, Check, ChevronDown, ChevronRight, Copy } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type StaticMessageKey, type TranslateFn, useI18n } from "../../lib/i18n/index.js";
import { type BadgeTone, formatTimeShort } from "../../lib/labels.js";
import { Badge, Button } from "../ui/index.js";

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

function parseScreenEvidence(
  machine: Record<string, unknown> | undefined,
): ScreenEvidenceSnapshot | null {
  if (!machine) return null;
  const raw = machine.screen;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const s = raw as Partial<ScreenEvidenceSnapshot>;
  if (!Array.isArray(s.nodes) && typeof s.packageName !== "string") {
    return null;
  }
  return {
    frameSeq: Number(s.frameSeq ?? 0),
    capturedAt: Number(s.capturedAt ?? 0),
    packageName: String(s.packageName ?? ""),
    source: String(s.source ?? ""),
    screenSize: String(s.screenSize ?? ""),
    nodeCount: Number(s.nodeCount ?? (Array.isArray(s.nodes) ? s.nodes.length : 0)),
    nodes: Array.isArray(s.nodes) ? s.nodes : [],
    unpositionedText: Array.isArray(s.unpositionedText) ? s.unpositionedText : undefined,
  };
}

function logLevelBadge(
  level: LogEvent["level"],
  phase: LogEvent["phase"],
  t: TranslateFn,
): {
  label: string;
  tone: BadgeTone;
} {
  if (phase === "decide" || level === "decide") {
    return { label: t("logs.level.decide"), tone: "info" };
  }
  switch (level) {
    case "progress":
    case "task":
      return { label: t("logs.level.action"), tone: "amber" };
    case "success":
      return { label: t("logs.level.success"), tone: "success" };
    case "skip":
      return { label: t("logs.level.skip"), tone: "neutral" };
    case "warn":
      return { label: t("logs.level.warn"), tone: "warn" };
    case "error":
    case "interrupt":
      return { label: t("logs.level.error"), tone: "danger" };
    case "debug":
      return { label: t("logs.level.debug"), tone: "neutral" };
    default:
      return { label: t("logs.level.info"), tone: "neutral" };
  }
}

export type LogLevelFilter = "standard" | "debug" | "actions" | "errors";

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
      return (
        evt.phase === "decide" ||
        String(evt.phase) === "act" ||
        evt.level === "decide" ||
        evt.level === "progress" ||
        evt.level === "task" ||
        evt.level === "success"
      );
    case "errors":
      return evt.level === "warn" || evt.level === "error" || evt.level === "interrupt";
    default:
      return evt.phase !== "machine" && evt.level !== "debug";
  }
}

function eventKey(evt: LogEvent, index: number): string {
  return `${evt.seq ?? index}:${evt.ts}:${evt.line}`;
}

const LEADING_LOG_EMOJI_RE =
  /^(?:[\u2139\u26a0\u2705\u274c\p{Extended_Pictographic}]\ufe0f?)?\s*·\s*/u;

function stripLeadingLogEmoji(line: string): string {
  return line.replace(LEADING_LOG_EMOJI_RE, "");
}

/**
 * 通用实时决策日志视图：
 * 1. 每行显示精确时间 (HH:MM:SS)、日志序号、决策/动作级别徽章与脚本来源；
 * 2. 支持查看决策详情与 OCR/控件树现场证据（全局开关或单条展开）；
 * 3. 智能吸底滚动：默认跟随最新日志，用户手动上滑翻看时自动暂停，回到底部或点按钮恢复。
 */
export function LiveLogViewer({
  logs,
  emptyText,
  maxHeight = 260,
  minHeight,
  fillHeight = false,
  showDetails = false,
  hideRedundantScriptTag = false,
  ariaLabel,
}: {
  logs: LogEvent[];
  emptyText: string;
  maxHeight?: number | string;
  minHeight?: number | string;
  fillHeight?: boolean;
  showDetails?: boolean;
  /** 当日志列表全部归属同一个脚本且未开启详情时，隐藏每行重复的 scriptId 胶囊。 */
  hideRedundantScriptTag?: boolean;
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
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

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

  const scrollToBottom = useCallback((resetUnread = true) => {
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
        }
        requestAnimationFrame(() => {
          autoScrollingRef.current = false;
        });
      });
    } else {
      autoScrollingRef.current = false;
    }
  }, []);

  const handleScroll = useCallback(() => {
    const el = boxRef.current;
    if (!el) return;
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
      // 内容高度增长或裁剪旧日志导致偏离底部，而非用户主动上滑：立即重新吸底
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
  }, []);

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
      pinnedRef.current = true;
      setPinnedToBottom(true);
      return;
    }

    const lastEvt = logs[logs.length - 1];
    const lastKey = lastEvt ? eventKey(lastEvt, logs.length - 1) : null;
    const delta = logs.length > prevLenRef.current ? logs.length - prevLenRef.current : 1;
    const changed = lastKey !== prevLastKeyRef.current || logs.length !== prevLenRef.current;
    prevLenRef.current = logs.length;
    prevLastKeyRef.current = lastKey;

    if (!changed) return;

    if (pinnedRef.current) {
      scrollToBottom(true);
    } else {
      setUnreadCount((c) => c + delta);
    }
  }, [logs, scrollToBottom]);

  useEffect(() => {
    if (typeof ResizeObserver !== "function") return;
    const box = boxRef.current;
    const content = contentRef.current;
    if (!box && !content) return;
    const observer = new ResizeObserver(() => {
      if (pinnedRef.current) {
        scrollToBottom(false);
      }
    });
    if (box) observer.observe(box);
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, [scrollToBottom]);

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const { suppressScriptTag, singleScriptTag } = useMemo(() => {
    if (!hideRedundantScriptTag) {
      return { suppressScriptTag: false, singleScriptTag: null as string | null };
    }
    const distinct = new Set<string>();
    for (const evt of logs) {
      const detail = evt.detail;
      if (typeof detail?.scriptId === "string") {
        distinct.add(
          `${detail.scriptId}${typeof detail.entryId === "string" ? `:${detail.entryId}` : ""}`,
        );
        if (distinct.size > 1) {
          return { suppressScriptTag: false, singleScriptTag: null as string | null };
        }
      }
    }
    const only = distinct.size === 1 ? (Array.from(distinct)[0] ?? null) : null;
    return { suppressScriptTag: true, singleScriptTag: only };
  }, [hideRedundantScriptTag, logs]);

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
          {showDetails && singleScriptTag && logs.length > 0 && (
            <div
              className="pl-row"
              style={{
                gap: 6,
                paddingBottom: 6,
                marginBottom: 6,
                borderBottom: "1px dashed var(--border-subtle)",
                fontSize: 11.5,
              }}
            >
              <span className="text-muted">{t("logs.scriptSource")}</span>
              <Badge tone="info">{singleScriptTag}</Badge>
            </div>
          )}
          {logs.length === 0 ? (
            <div className="pl-log-empty">
              <Activity size={20} aria-hidden="true" />
              <span>{emptyText}</span>
            </div>
          ) : (
            logs.map((evt, idx) => {
              const key = eventKey(evt, idx);
              const lvlMeta = logLevelBadge(evt.level, evt.phase, t);
              const detail = evt.detail;
              const scriptTag =
                typeof detail?.scriptId === "string"
                  ? `${detail.scriptId}${typeof detail.entryId === "string" ? `:${detail.entryId}` : ""}`
                  : null;
              const extraDetail = detail
                ? Object.fromEntries(
                    Object.entries(detail).filter(([k]) => k !== "scriptId" && k !== "entryId"),
                  )
                : {};
              const hasExtra = Object.keys(extraDetail).length > 0;
              const screenEvidence = parseScreenEvidence(evt.machine);
              const otherMachine = evt.machine
                ? Object.fromEntries(
                    Object.entries(evt.machine).filter(([k]) => k !== "rawText" && k !== "screen"),
                  )
                : {};
              const hasOtherMachine = Object.keys(otherMachine).length > 0;
              const hasDecisionContext = hasExtra || Boolean(screenEvidence) || hasOtherMachine;
              const isExpanded = showDetails || Boolean(expandedKeys[key]);

              return (
                <div key={key} className="pl-log-line">
                  <span
                    className="text-muted mono tabular"
                    style={{ flexShrink: 0, fontSize: 11.5 }}
                  >
                    {formatTimeShort(evt.ts)}
                  </span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
                      <Badge tone={lvlMeta.tone}>{lvlMeta.label}</Badge>
                      {scriptTag && !suppressScriptTag && <Badge tone="info">{scriptTag}</Badge>}
                      <span
                        style={{
                          color:
                            evt.level === "error" || evt.level === "interrupt"
                              ? "var(--status-danger)"
                              : evt.level === "warn"
                                ? "var(--status-amber, #f59e0b)"
                                : evt.level === "debug"
                                  ? "var(--text-muted)"
                                  : "inherit",
                        }}
                      >
                        {stripLeadingLogEmoji(evt.line)}
                      </span>
                      {hasDecisionContext && !showDetails && (
                        <button
                          type="button"
                          className="pl-log-ctx-btn"
                          data-open={isExpanded || undefined}
                          aria-expanded={isExpanded}
                          onClick={() => toggleExpand(key)}
                        >
                          {isExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                          {t("logs.decisionContext")}
                        </button>
                      )}
                    </div>
                    {isExpanded && hasExtra && (
                      <div className="text-muted mono" style={{ fontSize: 11, marginTop: 3 }}>
                        {t("logs.detailPrefix")} {JSON.stringify(extraDetail)}
                      </div>
                    )}
                    {isExpanded && screenEvidence && (
                      <div className="pl-log-evidence-card">
                        <div className="pl-between" style={{ gap: 8, flexWrap: "wrap" }}>
                          <span className="mono" style={{ fontSize: 11.5, fontWeight: 600 }}>
                            {t("logs.snapshotTitle", {
                              pkg: screenEvidence.packageName || t("logs.unknownApp"),
                            })}
                          </span>
                          <div className="pl-row" style={{ gap: 6 }}>
                            <span className="text-muted mono" style={{ fontSize: 11 }}>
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
                          <div className="text-muted" style={{ fontSize: 11 }}>
                            {t("logs.noTextNodes")}
                          </div>
                        ) : (
                          <div className="pl-log-evidence-nodes">
                            {(() => {
                              const nodeKeyCounts = new Map<string, number>();
                              return screenEvidence.nodes.map((node) => {
                                const cx = Math.round((node.bounds[0] + node.bounds[2]) / 2);
                                const cy = Math.round((node.bounds[1] + node.bounds[3]) / 2);
                                const baseKey = `${node.source}:${node.text}:${cx}:${cy}:${node.resourceId ?? ""}`;
                                const occ = (nodeKeyCounts.get(baseKey) ?? 0) + 1;
                                nodeKeyCounts.set(baseKey, occ);
                                return (
                                  <div
                                    key={`${baseKey}#${occ}`}
                                    className="pl-row"
                                    style={{ gap: 6, fontSize: 11, alignItems: "baseline" }}
                                  >
                                    <Badge tone={node.source === "ocr" ? "amber" : "info"}>
                                      {node.source === "ocr" ? "OCR" : "UI"}
                                    </Badge>
                                    <span style={{ fontWeight: 500 }}>{node.text}</span>
                                    <span className="text-muted mono">
                                      ({cx}, {cy})
                                    </span>
                                    {node.resourceId && (
                                      <span className="text-muted mono">{node.resourceId}</span>
                                    )}
                                  </div>
                                );
                              });
                            })()}
                            {screenEvidence.unpositionedText &&
                              screenEvidence.unpositionedText.length > 0 && (
                                <div className="text-muted" style={{ fontSize: 11, marginTop: 4 }}>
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
                                    style={{ gap: 6, fontSize: 11, alignItems: "baseline" }}
                                  >
                                    <Badge tone="amber">{t("logs.plainTextBadge")}</Badge>
                                    <span style={{ fontWeight: 500 }}>{text}</span>
                                  </div>
                                );
                              });
                            })()}
                          </div>
                        )}
                      </div>
                    )}
                    {isExpanded && hasOtherMachine && (
                      <div className="pl-log-json-wrap">
                        <div className="pl-log-json-head">
                          <span>{t("logs.structuredData")}</span>
                          <button
                            type="button"
                            className="pl-diag-copy-btn"
                            title={t("common.copy")}
                            aria-label={t("common.copy")}
                            onClick={() =>
                              copyPayload(`${key}:machine`, JSON.stringify(otherMachine, null, 2))
                            }
                          >
                            {copiedKey === `${key}:machine` ? (
                              <Check size={12} />
                            ) : (
                              <Copy size={12} />
                            )}
                          </button>
                        </div>
                        <pre className="pl-log-json-pre mono">
                          {JSON.stringify(otherMachine, null, 2)}
                        </pre>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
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
