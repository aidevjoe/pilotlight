import { DEFAULT_HEADLESS_POOL_ID, isHeadlessTargetId, type LogEvent } from "@pilot/contracts";
import {
  AlertTriangle,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ClipboardCopy,
  Copy,
  Download,
  Eye,
  Paperclip,
  Play,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { FailureReplayCard } from "../components/history/FailureReplayCard.js";
import {
  BatchOutputTable,
  extractInlineOutputEntries,
  RunOutputPanel,
} from "../components/history/RunOutputPanel.js";
import { LiveLogViewer } from "../components/logs/LiveLogViewer.js";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Drawer,
  EmptyState,
  ErrorState,
  FilterChip,
  InternalIdMeta,
  PageHeader,
  SegmentedControl,
  Skeleton,
} from "../components/ui/index.js";
import { api } from "../lib/api/client.js";
import type { RunArtifactItem, RunSummaryItem } from "../lib/api/types.js";
import { readHashQuery, writeHashQuery } from "../lib/hash-query.js";
import { useI18n } from "../lib/i18n/index.js";
import { formatDuration, formatRunKind, formatRunStatus } from "../lib/labels.js";
import { useAppStore } from "../lib/store.js";

const VALID_HISTORY_STATUSES = new Set(["all", "queued", "success", "failed", "stopped"]);

type DrawerTab = "overview" | "replay" | "steps" | "logs";

export function HistoryPage() {
  const { isHeadlessMode, devices, subTab, pushToast, notifyRunStarted, refreshStatus, navigate } =
    useAppStore();
  const { t, formatDateTime } = useI18n();

  const [runs, setRuns] = useState<RunSummaryItem[]>([]);
  const [logs, setLogs] = useState<LogEvent[]>([]);
  const [logsTotalCount, setLogsTotalCount] = useState(0);
  const [logsHasMore, setLogsHasMore] = useState(false);
  const [logsFirstSeq, setLogsFirstSeq] = useState<number | undefined>(undefined);
  const [logsLoading, setLogsLoading] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [deviceFilter, setDeviceFilter] = useState<string>(
    () => readHashQuery().get("device") ?? "",
  );
  const [statusFilter, setStatusFilter] = useState<string>(() => {
    const raw = readHashQuery().get("status") ?? "all";
    return VALID_HISTORY_STATUSES.has(raw) ? raw : "all";
  });
  const [runSearch, setRunSearch] = useState(() => readHashQuery().get("q") ?? "");
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const [grep, setGrep] = useState("");
  const [levels, setLevels] = useState("");
  const [kinds, setKinds] = useState("");
  const [includeDebug, setIncludeDebug] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [activeRun, setActiveRun] = useState<RunSummaryItem | null>(null);
  const [activeArtifacts, setActiveArtifacts] = useState<RunArtifactItem[]>([]);
  const [activeFullOutput, setActiveFullOutput] = useState<Record<string, unknown> | undefined>(
    undefined,
  );
  const [detailLoading, setDetailLoading] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("overview");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryingBatchId, setRetryingBatchId] = useState<string | null>(null);
  const [expandedBatches, setExpandedBatches] = useState<Record<string, boolean>>({});
  const [errorsCopied, setErrorsCopied] = useState(false);

  const activeRunId = activeRun?.runId ?? null;

  const deviceNameMap = useMemo(() => new Map(devices.map((d) => [d.deviceId, d.name])), [devices]);

  const loadRuns = useCallback(async () => {
    try {
      const res =
        deviceFilter === DEFAULT_HEADLESS_POOL_ID
          ? await api.listRuns(80, undefined, "headless")
          : await api.listRuns(80, deviceFilter || undefined);
      setLoadError(null);
      setRuns(res.items);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLoadError(msg);
      pushToast(t("history.loadFailed"), { tone: "danger", detail: msg });
    } finally {
      setLoading(false);
    }
  }, [deviceFilter, pushToast, t]);

  const effectiveIncludeDebug = includeDebug || levels === "debug";

  const loadLogs = useCallback(
    async (runId?: string) => {
      setLogsLoading(true);
      try {
        const res = await api.queryLogs({
          runId: runId ?? (activeRunId || undefined),
          grep: grep.trim() || undefined,
          levels: levels.trim() || undefined,
          kinds: kinds.trim() || undefined,
          includeDebug: effectiveIncludeDebug,
          tail: true,
          limit: 200,
        });
        setLogs(res.items);
        setLogsTotalCount(res.totalCount ?? res.items.length);
        setLogsHasMore(Boolean(res.hasMore));
        setLogsFirstSeq(res.firstSeq);
      } catch (err) {
        pushToast(t("history.queryLogsFailed"), { tone: "danger", detail: String(err) });
      } finally {
        setLogsLoading(false);
      }
    },
    [activeRunId, effectiveIncludeDebug, grep, kinds, levels, pushToast, t],
  );

  const loadEarlierLogs = useCallback(async () => {
    if (!activeRunId || !logsHasMore || logsFirstSeq === undefined || loadingEarlier) return;
    setLoadingEarlier(true);
    try {
      const res = await api.queryLogs({
        runId: activeRunId,
        grep: grep.trim() || undefined,
        levels: levels.trim() || undefined,
        kinds: kinds.trim() || undefined,
        includeDebug: effectiveIncludeDebug,
        tail: true,
        beforeSeq: logsFirstSeq,
        limit: 200,
      });
      setLogs((prev) => {
        const seen = new Set(prev.map((item) => item.seq));
        const prepended = res.items.filter((item) => !seen.has(item.seq));
        return [...prepended, ...prev];
      });
      setLogsHasMore(Boolean(res.hasMore));
      if (res.firstSeq !== undefined) {
        setLogsFirstSeq(res.firstSeq);
      }
    } catch (err) {
      pushToast(t("history.queryLogsFailed"), { tone: "danger", detail: String(err) });
    } finally {
      setLoadingEarlier(false);
    }
  }, [
    activeRunId,
    effectiveIncludeDebug,
    grep,
    kinds,
    levels,
    loadingEarlier,
    logsFirstSeq,
    logsHasMore,
    pushToast,
    t,
  ]);

  useEffect(() => {
    if (isHeadlessMode && deviceFilter && deviceFilter !== DEFAULT_HEADLESS_POOL_ID) {
      setDeviceFilter("");
    }
  }, [isHeadlessMode, deviceFilter]);

  useEffect(() => {
    writeHashQuery({ q: runSearch, device: deviceFilter, status: statusFilter }, { status: "all" });
  }, [runSearch, deviceFilter, statusFilter]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  // 从概览页或通知深链带入 #/history/<runId> 或 #/history/<batchId> 时：
  // - batch-* 自动展开对应多账号批次；
  // - 其余 runId 自动打开该次运行复盘抽屉（不在当前 80 条记录内时按 runId 回退拉取详情）。
  useEffect(() => {
    if (!subTab) return;
    if (subTab.startsWith("batch-")) {
      setExpandedBatches((prev) => (prev[subTab] ? prev : { ...prev, [subTab]: true }));
      return;
    }
    const matched = runs.find((r) => r.runId === subTab);
    if (matched) {
      setActiveRun(matched);
      setDrawerTab("overview");
      return;
    }
    if (loading) return;
    let cancelled = false;
    void api
      .getRun(subTab)
      .then((res) => {
        if (cancelled || !res.item) return;
        setActiveRun(res.item);
        setDrawerTab("overview");
      })
      .catch(() => {
        // 运行可能已清理，忽略静默失败
      });
    return () => {
      cancelled = true;
    };
  }, [subTab, runs, loading]);

  // 打开详情抽屉时加载完整 output 与运行附件
  useEffect(() => {
    if (!activeRunId) {
      setActiveArtifacts([]);
      setActiveFullOutput(undefined);
      setDetailLoading(false);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setActiveArtifacts([]);
    setActiveFullOutput(undefined);
    void api
      .getRun(activeRunId)
      .then((res) => {
        if (cancelled) return;
        setActiveFullOutput(res.item.output);
        setActiveArtifacts(res.artifacts ?? []);
      })
      .catch(() => {
        // 保留列表已带有的预览 output
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeRunId]);

  // 关键字输入防抖 280ms，避免每敲一个字符就发请求
  useEffect(() => {
    if (!activeRunId) {
      setLogs([]);
      setLogsTotalCount(0);
      setLogsHasMore(false);
      setLogsFirstSeq(undefined);
      return;
    }
    const timer = window.setTimeout(
      () => {
        void loadLogs(activeRunId);
      },
      grep ? 280 : 0,
    );
    return () => window.clearTimeout(timer);
  }, [activeRunId, grep, loadLogs]);

  const isHeadlessRun = useCallback(
    (r: RunSummaryItem) => r.targetKind === "headless" || isHeadlessTargetId(r.targetId),
    [],
  );

  const formatRunTarget = useCallback(
    (r: RunSummaryItem) =>
      isHeadlessRun(r)
        ? t("schedules.headlessBadge")
        : (deviceNameMap.get(r.targetId) ?? r.targetId),
    [deviceNameMap, isHeadlessRun, t],
  );

  const filteredRuns = useMemo(() => {
    const q = runSearch.trim().toLowerCase();
    return runs.filter((r) => {
      if (statusFilter !== "all" && r.status !== statusFilter) return false;
      if (q) {
        const targetName = formatRunTarget(r).toLowerCase();
        if (
          !r.label.toLowerCase().includes(q) &&
          !r.targetId.toLowerCase().includes(q) &&
          !targetName.includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [formatRunTarget, runSearch, runs, statusFilter]);

  const copyDiagnosticLogs = async () => {
    if (!activeRunId) return;
    try {
      const text = await api.getLogTailText({
        runId: activeRunId,
        grep: grep.trim() || undefined,
        levels: levels.trim() || undefined,
        kinds: kinds.trim() || undefined,
        includeDebug: effectiveIncludeDebug,
        evidence: showDetails,
        limit: 500,
      });
      await navigator.clipboard?.writeText(text);
      pushToast(t("history.logsCopied"), { tone: "success" });
    } catch (err) {
      pushToast(t("history.logsCopyFailed"), { tone: "danger", detail: String(err) });
    }
  };

  const downloadRunLogs = (format: "text" | "jsonl" = "text") => {
    if (!activeRunId) return;
    const url = api.getRunLogDownloadUrl(activeRunId, {
      format,
      includeDebug: effectiveIncludeDebug,
      levels: levels.trim() || undefined,
      kinds: kinds.trim() || undefined,
      grep: grep.trim() || undefined,
      evidence: showDetails,
    });
    const a = document.createElement("a");
    a.href = url;
    a.download = `run-${activeRunId}.${format === "jsonl" ? "jsonl" : "log"}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const copyRunErrors = () => {
    if (!activeRun) return;
    const parts: string[] = [];
    if (activeRun.summary.reason) parts.push(activeRun.summary.reason);
    if (activeRun.summary.errors?.length) parts.push(...activeRun.summary.errors);
    if (parts.length === 0) return;
    void navigator.clipboard?.writeText(parts.join("\n")).then(() => {
      setErrorsCopied(true);
      pushToast(t("history.errorsCopiedToast"), { tone: "success" });
      window.setTimeout(() => setErrorsCopied(false), 1500);
    });
  };

  const canRerun = Boolean(
    ((activeRun?.summary.steps && activeRun.summary.steps.length > 0) || activeRun?.scriptId) &&
      (!isHeadlessMode || (activeRun ? isHeadlessRun(activeRun) : false)),
  );

  const handleRerun = async () => {
    if (!activeRun || !canRerun) return;
    setRetrying(true);
    try {
      const headless = isHeadlessRun(activeRun);
      const steps = activeRun.summary.steps ?? [];
      let submitted:
        | { runId?: string; status?: "running" | "queued"; queuePosition?: number }
        | undefined;
      if (activeRun.runKind === "patrol" && steps.length > 0) {
        const res = await api.startPatrol(
          headless
            ? {
                targetKind: "headless",
                targetId: activeRun.targetId || DEFAULT_HEADLESS_POOL_ID,
                activityIds: steps.map((s) => s.activityId),
              }
            : {
                targetKind: "device",
                targetId: activeRun.targetId,
                activityIds: steps.map((s) => s.activityId),
              },
        );
        submitted = res.item;
      } else if (activeRun.runKind === "script" || activeRun.scriptId) {
        let scriptId = activeRun.scriptId ?? "";
        let entryId = activeRun.entryId;
        if (!scriptId && steps[0]?.activityId) {
          const target = steps[0].activityId;
          const clean = target.startsWith("script:") ? target.slice(7) : target;
          const idx = clean.indexOf(":");
          scriptId = idx >= 0 ? clean.slice(0, idx) : clean;
          entryId = idx >= 0 ? clean.slice(idx + 1) : undefined;
        }
        if (!scriptId) {
          throw new Error(t("history.missingScriptId"));
        }
        const res = await api.runScript(
          scriptId,
          headless
            ? {
                targetKind: "headless",
                targetId: activeRun.targetId || DEFAULT_HEADLESS_POOL_ID,
                entryId,
              }
            : { targetKind: "device", targetId: activeRun.targetId, entryId },
        );
        submitted = res.item;
      } else {
        const res = await api.startRun({
          ...(headless
            ? {
                targetKind: "headless" as const,
                targetId: activeRun.targetId || DEFAULT_HEADLESS_POOL_ID,
              }
            : { targetKind: "device" as const, targetId: activeRun.targetId }),
          steps: steps.map((s) => ({ activityId: s.activityId, label: s.label })),
          label: activeRun.label,
        });
        submitted = res.item;
      }
      setActiveRun(null);
      const isQueued = submitted?.status === "queued";
      notifyRunStarted(
        isQueued
          ? t("history.requeuedToast", { label: activeRun.label })
          : t("history.reranToast", { label: activeRun.label }),
        submitted?.runId,
        formatRunTarget(activeRun),
        {
          status: submitted?.status,
          queuePosition: submitted?.queuePosition,
          targetKind: headless ? "headless" : "device",
        },
      );
      await Promise.all([refreshStatus(), loadRuns()]);
    } catch (err) {
      pushToast(t("history.rerunFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRetrying(false);
    }
  };

  const activeRunStatus = activeRun ? formatRunStatus(activeRun.status) : null;
  const activeRunDuration = activeRun
    ? activeRun.finishedAt
      ? formatDuration(activeRun.finishedAt - activeRun.startedAt)
      : activeRun.status === "queued"
        ? t("labels.runStatus.queued")
        : t("store.running")
    : "";

  type HistoryRowEntry =
    | { kind: "single"; run: RunSummaryItem }
    | {
        kind: "batch";
        batchId: string;
        baseLabel: string;
        envName: string;
        targetKind: RunSummaryItem["targetKind"];
        targetId: string;
        startedAt: number;
        totalDurationMs?: number;
        runs: RunSummaryItem[];
        counts: {
          success: number;
          expired: number;
          blocked: number;
          failed: number;
          running: number;
        };
      };

  const groupedRows = useMemo<HistoryRowEntry[]>(() => {
    const entries: HistoryRowEntry[] = [];
    const batchMap = new Map<string, Extract<HistoryRowEntry, { kind: "batch" }>>();
    for (const r of filteredRuns) {
      if (!r.batchId) {
        entries.push({ kind: "single", run: r });
        continue;
      }
      let batch = batchMap.get(r.batchId);
      if (!batch) {
        batch = {
          kind: "batch",
          batchId: r.batchId,
          baseLabel: r.label.replace(/\s*·\s*[^·]+$/, "").trim() || r.label,
          envName: r.account?.envName ?? "",
          targetKind: r.targetKind,
          targetId: r.targetId,
          startedAt: r.startedAt,
          runs: [],
          counts: { success: 0, expired: 0, blocked: 0, failed: 0, running: 0 },
        };
        batchMap.set(r.batchId, batch);
        entries.push(batch);
      }
      batch.runs.push(r);
      if (r.startedAt < batch.startedAt) batch.startedAt = r.startedAt;
      if (r.status === "running" || r.status === "queued") {
        batch.counts.running += 1;
      } else {
        const outcome = r.account?.accountOutcome;
        if (outcome === "expired") batch.counts.expired += 1;
        else if (outcome === "blocked") batch.counts.blocked += 1;
        else if (outcome === "success" || r.status === "success") batch.counts.success += 1;
        else batch.counts.failed += 1;
      }
    }
    for (const batch of batchMap.values()) {
      const finished = batch.runs
        .map((r) => r.finishedAt)
        .filter((ts): ts is number => typeof ts === "number");
      if (finished.length === batch.runs.length && finished.length > 0) {
        batch.totalDurationMs = Math.max(0, Math.max(...finished) - batch.startedAt);
      }
    }
    return entries;
  }, [filteredRuns]);

  const handleRetryBatchFailed = async (batchId: string) => {
    if (retryingBatchId) return;
    setRetryingBatchId(batchId);
    try {
      const res = await api.retryFailedFanOutBatch(batchId);
      pushToast(t("history.batchRetriedToast", { count: res.totalAccounts }), { tone: "success" });
      await Promise.all([loadRuns(), refreshStatus()]);
    } catch (err) {
      pushToast(t("history.batchRetryFailedToast"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRetryingBatchId(null);
    }
  };

  const renderRunRow = (r: RunSummaryItem, nested = false) => {
    const st = formatRunStatus(r.status);
    const dur = r.finishedAt ? r.finishedAt - r.startedAt : undefined;
    const outcome = r.account?.accountOutcome;
    return (
      <tr
        key={r.runId}
        tabIndex={0}
        style={{
          cursor: "pointer",
          ...(nested ? { background: "var(--bg-subtle)" } : {}),
        }}
        onClick={() => {
          setActiveRun(r);
          setDrawerTab("overview");
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setActiveRun(r);
            setDrawerTab("overview");
          }
        }}
      >
        <td style={nested ? { paddingLeft: 28 } : undefined}>
          <div className="pl-row pl-gap-1-5 pl-flex-wrap">
            <span>
              {nested ? r.account?.remark || r.account?.envId?.slice(0, 8) || r.label : r.label}
            </span>
            {nested &&
              r.account?.tags?.map((tag) => (
                <Badge key={tag} tone="neutral">
                  #{tag}
                </Badge>
              ))}
            {r.artifactCount ? (
              <Badge tone="neutral">
                <Paperclip size={10} /> {r.artifactCount}
              </Badge>
            ) : null}
          </div>
          {(() => {
            const kvs = extractInlineOutputEntries(r.output, 4);
            if (kvs.length === 0) return null;
            return (
              <div className="pl-output-inline-list">
                {kvs.map(([k, v]) => (
                  <span key={k} className="pl-output-pill mono">
                    <span className="pl-output-pill-key">{k}</span>
                    <span className="pl-output-pill-val">{v}</span>
                  </span>
                ))}
              </div>
            );
          })()}
        </td>
        <td>{formatRunTarget(r)}</td>
        <td>{formatRunKind(r.runKind)}</td>
        <td>
          <div className="pl-row pl-gap-1-5 pl-flex-wrap">
            {outcome === "expired" ? (
              <Badge tone="warn">{t("history.outcomeBadgeExpired")}</Badge>
            ) : outcome === "blocked" ? (
              <Badge tone="amber">{t("history.outcomeBadgeBlocked")}</Badge>
            ) : (
              <Badge tone={st.tone}>{st.label}</Badge>
            )}
            {r.summary.hasFailureSnapshot && (
              <button
                type="button"
                className="pl-console-mini-icon pl-text-danger"
                title={t("history.viewReplayTitle")}
                aria-label={t("history.viewReplayAria")}
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveRun(r);
                  setDrawerTab("replay");
                }}
              >
                <Camera size={13} />
              </button>
            )}
          </div>
        </td>
        <td className="tabular muted">{formatDuration(dur)}</td>
        <td className="tabular muted">{formatDateTime(r.startedAt)}</td>
        <td>
          <Button
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              setActiveRun(r);
              setDrawerTab("overview");
            }}
          >
            {t("history.viewDetails")}
          </Button>
        </td>
      </tr>
    );
  };

  const renderMobileRunCard = (r: RunSummaryItem, nested: boolean) => {
    const st = formatRunStatus(r.status);
    const outcome = r.account?.accountOutcome;
    const dur = r.finishedAt ? r.finishedAt - r.startedAt : undefined;
    const kvs = extractInlineOutputEntries(r.output, 3);
    return (
      <div
        key={r.runId}
        className={nested ? "pl-mobile-card pl-mobile-card--nested" : "pl-mobile-card"}
      >
        <div className="pl-mobile-card-head">
          <button
            type="button"
            className="pl-mobile-card-title"
            style={{
              background: "transparent",
              border: 0,
              padding: 0,
              textAlign: "left",
              cursor: "pointer",
              flex: 1,
            }}
            onClick={() => {
              setActiveRun(r);
              setDrawerTab("overview");
            }}
          >
            {nested ? r.account?.remark || r.account?.envId?.slice(0, 8) || r.label : r.label}
          </button>
          <div className="pl-row pl-gap-1 pl-shrink-0">
            {outcome === "expired" ? (
              <Badge tone="warn">{t("history.outcomeBadgeExpired")}</Badge>
            ) : outcome === "blocked" ? (
              <Badge tone="amber">{t("history.outcomeBadgeBlocked")}</Badge>
            ) : (
              <Badge tone={st.tone}>{st.label}</Badge>
            )}
            {r.summary.hasFailureSnapshot && (
              <button
                type="button"
                className="pl-console-mini-icon pl-text-danger"
                title={t("history.viewReplayTitle")}
                aria-label={t("history.viewReplayAria")}
                onClick={() => {
                  setActiveRun(r);
                  setDrawerTab("replay");
                }}
              >
                <Camera size={13} />
              </button>
            )}
          </div>
        </div>

        <div className="pl-mobile-card-meta">
          <span>{formatRunTarget(r)}</span>
          <span>·</span>
          <span>{formatRunKind(r.runKind)}</span>
          {nested &&
            r.account?.tags?.map((tag) => (
              <Badge key={tag} tone="neutral">
                #{tag}
              </Badge>
            ))}
          {r.artifactCount ? (
            <Badge tone="neutral">
              <Paperclip size={10} /> {r.artifactCount}
            </Badge>
          ) : null}
        </div>

        {kvs.length > 0 && (
          <div className="pl-output-inline-list">
            {kvs.map(([k, v]) => (
              <span key={k} className="pl-output-pill mono">
                <span className="pl-output-pill-key">{k}</span>
                <span className="pl-output-pill-val">{v}</span>
              </span>
            ))}
          </div>
        )}

        <div className="pl-mobile-card-foot">
          <span className="muted tabular pl-text-xs">
            {formatDuration(dur)} · {formatDateTime(r.startedAt)}
          </span>
          <Button
            size="sm"
            onClick={() => {
              setActiveRun(r);
              setDrawerTab("overview");
            }}
          >
            {t("history.viewDetails")}
          </Button>
        </div>
      </div>
    );
  };

  const showDrawerDeviceBtn = Boolean(activeRun && !isHeadlessMode && !isHeadlessRun(activeRun));
  const hasDrawerFooter = Boolean(activeRun && (showDrawerDeviceBtn || canRerun));

  return (
    <>
      <PageHeader
        title={t("history.title")}
        subtitle={t("history.subtitle")}
        actions={
          <Button
            variant="danger"
            disabled={runs.length === 0}
            onClick={() => setConfirmClearOpen(true)}
          >
            <Trash2 size={14} /> {t("history.clearBtn")}
          </Button>
        }
      />

      <Card>
        <div className="pl-filter-bar">
          <input
            type="search"
            className="pl-input"
            style={{ flex: 1, minWidth: 180 }}
            aria-label={t("history.searchAria")}
            placeholder={t("history.searchPlaceholder")}
            value={runSearch}
            onChange={(e) => setRunSearch(e.target.value)}
          />
          <select
            className="pl-select"
            style={{ width: "auto", minWidth: 150 }}
            aria-label={t("history.deviceFilterAria")}
            value={deviceFilter}
            onChange={(e) => setDeviceFilter(e.target.value)}
          >
            <option value="">
              {isHeadlessMode ? t("history.allTargetsHeadless") : t("history.allDevices")}
            </option>
            <option value={DEFAULT_HEADLESS_POOL_ID}>{t("history.headlessOnly")}</option>
            {!isHeadlessMode &&
              devices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.name}
                </option>
              ))}
          </select>
          <select
            className="pl-select"
            style={{ width: "auto", minWidth: 130 }}
            aria-label={t("history.statusFilterAria")}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">{t("history.allStatuses")}</option>
            <option value="queued">{t("history.statusQueued")}</option>
            <option value="success">{t("history.statusSuccessOnly")}</option>
            <option value="failed">{t("history.statusFailedOnly")}</option>
            <option value="stopped">{t("history.statusStopped")}</option>
          </select>
        </div>
      </Card>

      <Card
        title={t("history.cardTitle", { count: filteredRuns.length })}
        action={
          runs.length >= 80 ? (
            <span className="muted pl-text-xs">{t("history.latestLimitHint", { limit: 80 })}</span>
          ) : undefined
        }
      >
        {loading ? (
          <Skeleton rows={4} />
        ) : loadError && runs.length === 0 ? (
          <ErrorState
            title={t("history.loadFailed")}
            detail={loadError}
            onRetry={() => void loadRuns()}
          />
        ) : runs.length === 0 ? (
          <EmptyState
            title={t("history.emptyTitle")}
            detail={t("history.emptyDetail")}
            action={
              <Button size="sm" variant="primary" onClick={() => navigate("automation")}>
                {t("nav.automation")}
              </Button>
            }
          />
        ) : filteredRuns.length === 0 ? (
          <EmptyState
            title={t("history.emptyFilteredTitle")}
            detail={t("history.emptyFilteredDetail")}
            action={
              <Button
                onClick={() => {
                  setRunSearch("");
                  setStatusFilter("all");
                  setDeviceFilter("");
                }}
              >
                {t("history.resetFilters")}
              </Button>
            }
          />
        ) : (
          <>
            <div className="pl-table-wrap pl-desktop-table">
              <table className="pl-table">
                <thead>
                  <tr>
                    <th>{t("history.colTask")}</th>
                    <th>{t("history.colDevice")}</th>
                    <th>{t("history.colKind")}</th>
                    <th>{t("history.colStatus")}</th>
                    <th>{t("history.colDuration")}</th>
                    <th>{t("history.colStartedAt")}</th>
                    <th>{t("history.colActions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {groupedRows.map((entry) => {
                    if (entry.kind === "single") {
                      return renderRunRow(entry.run, false);
                    }
                    const expanded = Boolean(expandedBatches[entry.batchId]);
                    return (
                      <Fragment key={entry.batchId}>
                        <tr
                          tabIndex={0}
                          aria-expanded={expanded}
                          className="pl-pointer pl-font-medium"
                          onClick={() =>
                            setExpandedBatches((prev) => ({
                              ...prev,
                              [entry.batchId]: !prev[entry.batchId],
                            }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setExpandedBatches((prev) => ({
                                ...prev,
                                [entry.batchId]: !prev[entry.batchId],
                              }));
                            }
                          }}
                        >
                          <td>
                            <div className="pl-row pl-gap-1-5 pl-flex-wrap">
                              {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                              <strong>{entry.baseLabel}</strong>
                              <Badge tone="info">
                                {t("history.batchBadge", { count: entry.runs.length })}
                              </Badge>
                              {entry.envName && <Badge tone="neutral">{entry.envName}</Badge>}
                            </div>
                          </td>
                          <td>{entry.runs[0] ? formatRunTarget(entry.runs[0]) : ""}</td>
                          <td>{formatRunKind("queue")}</td>
                          <td>
                            <div className="pl-row pl-gap-1 pl-flex-wrap">
                              {entry.counts.success > 0 && (
                                <Badge tone="success">
                                  {t("history.accountOutcomeSuccess", {
                                    count: entry.counts.success,
                                  })}
                                </Badge>
                              )}
                              {entry.counts.expired > 0 && (
                                <Badge tone="warn">
                                  {t("history.accountOutcomeExpired", {
                                    count: entry.counts.expired,
                                  })}
                                </Badge>
                              )}
                              {entry.counts.blocked > 0 && (
                                <Badge tone="amber">
                                  {t("history.accountOutcomeBlocked", {
                                    count: entry.counts.blocked,
                                  })}
                                </Badge>
                              )}
                              {entry.counts.failed > 0 && (
                                <Badge tone="danger">
                                  {t("history.accountOutcomeFailed", {
                                    count: entry.counts.failed,
                                  })}
                                </Badge>
                              )}
                              {entry.counts.running > 0 && (
                                <Badge tone="info">
                                  {t("history.accountOutcomeRunning", {
                                    count: entry.counts.running,
                                  })}
                                </Badge>
                              )}
                            </div>
                          </td>
                          <td className="tabular muted">{formatDuration(entry.totalDurationMs)}</td>
                          <td className="tabular muted">{formatDateTime(entry.startedAt)}</td>
                          <td>
                            {entry.counts.failed + entry.counts.blocked > 0 && (
                              <Button
                                size="sm"
                                disabled={retryingBatchId === entry.batchId}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleRetryBatchFailed(entry.batchId);
                                }}
                              >
                                <RotateCcw size={12} />{" "}
                                {t("history.batchRetryFailed", {
                                  count: entry.counts.failed + entry.counts.blocked,
                                })}
                              </Button>
                            )}
                          </td>
                        </tr>
                        {expanded &&
                          (entry.runs.some(
                            (sub) => sub.output && Object.keys(sub.output).length > 0,
                          ) ? (
                            <BatchOutputTable
                              runs={entry.runs}
                              onSelectRun={(sub) => {
                                setActiveRun(sub);
                                setDrawerTab("overview");
                              }}
                            />
                          ) : (
                            entry.runs.map((sub) => renderRunRow(sub, true))
                          ))}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="pl-mobile-cards">
              {groupedRows.map((entry) => {
                if (entry.kind === "single") {
                  return renderMobileRunCard(entry.run, false);
                }

                const expanded = Boolean(expandedBatches[entry.batchId]);
                return (
                  <div key={entry.batchId} className="pl-mobile-card">
                    <div className="pl-mobile-card-head">
                      <button
                        type="button"
                        className="pl-row"
                        aria-expanded={expanded}
                        style={{
                          gap: 6,
                          background: "transparent",
                          border: 0,
                          padding: 0,
                          textAlign: "left",
                          cursor: "pointer",
                          flex: 1,
                          minWidth: 0,
                          color: "inherit",
                        }}
                        onClick={() =>
                          setExpandedBatches((prev) => ({
                            ...prev,
                            [entry.batchId]: !prev[entry.batchId],
                          }))
                        }
                      >
                        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        <span className="pl-mobile-card-title truncate">{entry.baseLabel}</span>
                      </button>
                      <Badge tone="info">
                        {t("history.batchBadge", { count: entry.runs.length })}
                      </Badge>
                    </div>

                    <div className="pl-mobile-card-meta">
                      {entry.envName && <Badge tone="neutral">{entry.envName}</Badge>}
                      {entry.counts.success > 0 && (
                        <Badge tone="success">
                          {t("history.accountOutcomeSuccess", { count: entry.counts.success })}
                        </Badge>
                      )}
                      {entry.counts.expired > 0 && (
                        <Badge tone="warn">
                          {t("history.accountOutcomeExpired", { count: entry.counts.expired })}
                        </Badge>
                      )}
                      {entry.counts.blocked > 0 && (
                        <Badge tone="amber">
                          {t("history.accountOutcomeBlocked", { count: entry.counts.blocked })}
                        </Badge>
                      )}
                      {entry.counts.failed > 0 && (
                        <Badge tone="danger">
                          {t("history.accountOutcomeFailed", { count: entry.counts.failed })}
                        </Badge>
                      )}
                      {entry.counts.running > 0 && (
                        <Badge tone="info">
                          {t("history.accountOutcomeRunning", { count: entry.counts.running })}
                        </Badge>
                      )}
                    </div>

                    <div className="pl-mobile-card-foot">
                      <span className="muted tabular pl-text-xs">
                        {formatDuration(entry.totalDurationMs)} · {formatDateTime(entry.startedAt)}
                      </span>
                      {entry.counts.failed + entry.counts.blocked > 0 && (
                        <Button
                          size="sm"
                          disabled={retryingBatchId === entry.batchId}
                          onClick={() => void handleRetryBatchFailed(entry.batchId)}
                        >
                          <RotateCcw size={12} />{" "}
                          {t("history.batchRetryFailed", {
                            count: entry.counts.failed + entry.counts.blocked,
                          })}
                        </Button>
                      )}
                    </div>

                    {expanded && (
                      <div className="pl-stack pl-stack-sm pl-mt-1">
                        {entry.runs.map((sub) => renderMobileRunCard(sub, true))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </Card>

      <Drawer
        open={Boolean(activeRun)}
        title={t("history.drawerTitle", { label: activeRun?.label ?? "" })}
        subtitle={
          activeRun && activeRunStatus ? (
            <span className="pl-row pl-gap-1-5 pl-flex-wrap">
              <Badge tone={activeRunStatus.tone} dot>
                {activeRunStatus.label}
              </Badge>
              <span className="tabular">{activeRunDuration}</span>
              <span>·</span>
              <span className="tabular">{formatDateTime(activeRun.startedAt)}</span>
            </span>
          ) : undefined
        }
        footer={
          hasDrawerFooter && activeRun ? (
            <div className="pl-between pl-w-full pl-gap-2 pl-flex-wrap">
              <div className="pl-row pl-gap-2 pl-flex-wrap">
                {showDrawerDeviceBtn && (
                  <Button
                    size="sm"
                    onClick={() => {
                      const devId = activeRun.targetId;
                      setActiveRun(null);
                      navigate("devices", devId);
                    }}
                  >
                    <Eye size={12} /> {t("history.viewDeviceScreen")}
                  </Button>
                )}
              </div>
              <div className="pl-row pl-gap-2">
                {canRerun && (
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={retrying}
                    onClick={() => void handleRerun()}
                  >
                    <Play size={12} /> {retrying ? t("history.submitting") : t("history.rerun")}
                  </Button>
                )}
              </div>
            </div>
          ) : undefined
        }
        wide
        onClose={() => setActiveRun(null)}
      >
        {activeRun && (
          <>
            <SegmentedControl<DrawerTab>
              ariaLabel={t("history.drawerViewAria")}
              value={drawerTab}
              onChange={setDrawerTab}
              options={[
                { value: "overview", label: t("history.tabOverview") },
                ...(activeRun.status === "failed" || activeRun.summary.hasFailureSnapshot
                  ? [{ value: "replay" as const, label: t("history.tabReplay") }]
                  : []),
                {
                  value: "steps",
                  label: t("history.tabSteps", { count: activeRun.summary.steps?.length ?? 0 }),
                },
                {
                  value: "logs",
                  label: t("history.tabLogs", { count: logsTotalCount || logs.length }),
                },
              ]}
            />

            {drawerTab === "overview" && (
              <div className="pl-drawer-stack">
                {activeRun.summary.hasFailureSnapshot && (
                  <div className="pl-diag-alert" data-tone="danger">
                    <Camera size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                    <div className="pl-flex-1 pl-min-w-0">
                      <div className="pl-font-semibold pl-text-sm">
                        {t("history.snapshotCaptured")}
                      </div>
                      <div className="muted pl-text-xs">{t("history.snapshotCapturedDesc")}</div>
                    </div>
                    <Button size="sm" variant="primary" onClick={() => setDrawerTab("replay")}>
                      {t("history.openReplay")}
                    </Button>
                  </div>
                )}

                <InternalIdMeta id={activeRun.runId} label={t("history.runIdLabel")} />

                <RunOutputPanel
                  output={activeFullOutput ?? activeRun.output}
                  artifacts={activeArtifacts}
                  loading={detailLoading}
                  onCopied={() => pushToast(t("history.outputCopiedToast"), { tone: "success" })}
                />

                <div className="pl-drawer-kv-grid">
                  <div className="pl-drawer-kv-cell">
                    <div className="pl-drawer-kv-label">{t("history.metaDevice")}</div>
                    <div className="pl-drawer-kv-val">{formatRunTarget(activeRun)}</div>
                  </div>
                  <div className="pl-drawer-kv-cell">
                    <div className="pl-drawer-kv-label">{t("history.metaTriggerKind")}</div>
                    <div className="pl-drawer-kv-val">{formatRunKind(activeRun.runKind)}</div>
                  </div>
                  <div className="pl-drawer-kv-cell">
                    <div className="pl-drawer-kv-label">{t("history.metaResultDuration")}</div>
                    <div className="pl-row pl-gap-1-5 pl-flex-wrap">
                      <Badge tone={formatRunStatus(activeRun.status).tone}>
                        {formatRunStatus(activeRun.status).label}
                      </Badge>
                      <span className="tabular pl-text-sm pl-font-semibold">
                        {activeRunDuration}
                      </span>
                    </div>
                  </div>
                  <div className="pl-drawer-kv-cell">
                    <div className="pl-drawer-kv-label">{t("history.metaCounts")}</div>
                    <div className="pl-drawer-kv-val tabular">
                      {t("history.countsValue", {
                        completed: activeRun.summary.completedCount ?? 0,
                        failed: activeRun.summary.failedCount ?? 0,
                      })}
                    </div>
                  </div>
                </div>

                {activeRun.summary.reason && (
                  <section className="pl-drawer-section">
                    <div className="pl-drawer-section-head">
                      <strong>{t("history.reasonLabel")}</strong>
                    </div>
                    <div style={{ fontSize: "var(--text-sm)", lineHeight: 1.55 }}>
                      {activeRun.summary.reason}
                    </div>
                  </section>
                )}

                {activeRun.summary.errors && activeRun.summary.errors.length > 0 && (
                  <section className="pl-diag-card" data-tone="danger">
                    <div className="pl-diag-card-head">
                      <div className="pl-row" style={{ gap: 7 }}>
                        <span className="pl-diag-card-icon" data-tone="danger">
                          <AlertTriangle size={13} />
                        </span>
                        <strong className="pl-text-sm">{t("history.errorsLabel")}</strong>
                      </div>
                      <Button size="sm" variant="ghost" onClick={copyRunErrors}>
                        {errorsCopied ? <Check size={12} /> : <Copy size={12} />}
                        {t("history.copyErrorsBtn")}
                      </Button>
                    </div>
                    <ul className="pl-history-error-list mono">
                      {(() => {
                        const counts = new Map<string, number>();
                        return activeRun.summary.errors.map((errMsg) => {
                          const n = (counts.get(errMsg) ?? 0) + 1;
                          counts.set(errMsg, n);
                          return <li key={n === 1 ? errMsg : `${errMsg}#${n}`}>{errMsg}</li>;
                        });
                      })()}
                    </ul>
                  </section>
                )}

                {activeRun.summary.recoveryRuns && activeRun.summary.recoveryRuns.length > 0 && (
                  <section className="pl-drawer-section">
                    <div className="pl-drawer-section-head">
                      <strong>{t("history.recoveryRunsLabel")}</strong>
                    </div>
                    <div className="pl-drawer-stack pl-gap-1-5">
                      {activeRun.summary.recoveryRuns.map((rec) => {
                        const recTone = formatRunStatus(rec.status);
                        return (
                          <div key={rec.runId} className="pl-history-recovery-row">
                            <div className="pl-row pl-gap-1-5 pl-min-w-0 pl-flex-wrap">
                              <Badge tone={recTone.tone}>{recTone.label}</Badge>
                              <span className="mono pl-text-xs">{rec.target}</span>
                              <span className="muted pl-text-xs">
                                ({deviceNameMap.get(rec.deviceId) ?? rec.deviceId})
                              </span>
                            </div>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => navigate("history", rec.runId)}
                            >
                              {t("history.viewRecoveryRun")}
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}
              </div>
            )}

            {drawerTab === "replay" && (
              <FailureReplayCard runId={activeRun.runId} onNotify={pushToast} />
            )}

            {drawerTab === "steps" && (
              <div className="pl-drawer-stack">
                {!activeRun.summary.steps || activeRun.summary.steps.length === 0 ? (
                  <EmptyState
                    title={t("history.noStepsTitle")}
                    detail={t("history.noStepsDetail")}
                  />
                ) : (
                  <div className="pl-table-wrap">
                    <table className="pl-table">
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>{t("history.colStep")}</th>
                          <th>{t("history.colStatus")}</th>
                          <th>{t("history.colDuration")}</th>
                          <th>{t("history.colNoteError")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeRun.summary.steps.map((st) => {
                          const stepTone = formatRunStatus(st.status);
                          return (
                            <tr key={`${st.index}-${st.activityId}`}>
                              <td className="tabular muted">{st.index}</td>
                              <td>
                                <div className="pl-font-semibold">{st.label}</div>
                                <div className="mono muted pl-text-2xs">{st.activityId}</div>
                              </td>
                              <td>
                                <Badge tone={stepTone.tone}>{stepTone.label}</Badge>
                              </td>
                              <td className="tabular muted">{formatDuration(st.durationMs)}</td>
                              <td className="pl-text-xs">{st.error || st.reason || "—"}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {drawerTab === "logs" && (
              <div className="pl-drawer-stack">
                <div className="pl-history-log-toolbar">
                  <div className="pl-history-log-filters">
                    <input
                      type="search"
                      className="pl-input pl-history-log-search"
                      aria-label={t("history.logSearchAria")}
                      placeholder={t("history.grepPlaceholder")}
                      value={grep}
                      onChange={(e) => setGrep(e.target.value)}
                    />
                    <select
                      className="pl-select pl-history-log-select"
                      aria-label={t("history.logLevelAria")}
                      value={levels}
                      onChange={(e) => setLevels(e.target.value)}
                    >
                      <option value="">{t("history.allLevels")}</option>
                      <option value="info,warn,error">{t("history.levelInfoUp")}</option>
                      <option value="warn,error">{t("history.levelWarnError")}</option>
                      <option value="debug">{t("history.levelDebug")}</option>
                    </select>
                    <select
                      className="pl-select pl-history-log-select"
                      aria-label={t("history.logKindAria")}
                      value={kinds}
                      onChange={(e) => setKinds(e.target.value)}
                    >
                      <option value="">{t("history.allKinds")}</option>
                      <option value="decision,action">{t("history.kindActions")}</option>
                      <option value="step">{t("history.kindSteps")}</option>
                      <option value="console">{t("history.kindConsole")}</option>
                      <option value="lifecycle">{t("history.kindLifecycle")}</option>
                    </select>
                  </div>
                  <div className="pl-history-log-actions">
                    <div className="pl-history-log-chips">
                      <FilterChip
                        active={effectiveIncludeDebug}
                        disabled={levels === "debug"}
                        title={levels === "debug" ? t("history.includeDebugAutoTitle") : undefined}
                        onClick={() => setIncludeDebug((v) => !v)}
                      >
                        {t("history.includeDebug")}
                      </FilterChip>
                      <FilterChip active={showDetails} onClick={() => setShowDetails((v) => !v)}>
                        {isHeadlessMode || isHeadlessRun(activeRun)
                          ? t("history.includeEvidenceHeadless")
                          : t("history.includeEvidence")}
                      </FilterChip>
                    </div>
                    <div className="pl-history-log-btns">
                      <Button size="sm" disabled={logsLoading} onClick={() => void loadLogs()}>
                        <RefreshCw size={12} className={logsLoading ? "pl-spin" : undefined} />{" "}
                        {t("common.refresh")}
                      </Button>
                      <Button size="sm" onClick={() => void copyDiagnosticLogs()}>
                        <ClipboardCopy size={12} /> {t("history.copyDiagLogs")}
                      </Button>
                      <Button size="sm" onClick={() => downloadRunLogs("text")}>
                        <Download size={12} /> {t("history.downloadLogs")}
                      </Button>
                    </div>
                  </div>
                </div>

                {logsTotalCount > 0 && (logsHasMore || logsTotalCount > logs.length) && (
                  <div className="pl-between pl-gap-2 pl-text-xs">
                    <span className="text-muted tabular">
                      {t("history.showingRange", { shown: logs.length, total: logsTotalCount })}
                    </span>
                    {logsHasMore && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={loadingEarlier}
                        onClick={() => void loadEarlierLogs()}
                      >
                        <ChevronUp size={12} /> {t("history.loadEarlier")}
                      </Button>
                    )}
                  </div>
                )}

                {logsLoading && logs.length === 0 ? (
                  <div className="pl-drawer-section">
                    <div className="muted pl-text-xs pl-mb-2">{t("history.logsLoading")}</div>
                    <Skeleton rows={4} />
                  </div>
                ) : (
                  <LiveLogViewer
                    logs={logs}
                    showDetails={showDetails}
                    steps={activeRun?.summary.steps}
                    maxHeight="58dvh"
                    ariaLabel={t("history.logsAria")}
                    emptyText={t("history.logsEmpty")}
                  />
                )}
              </div>
            )}
          </>
        )}
      </Drawer>

      <ConfirmDialog
        open={Boolean(confirmClearOpen)}
        title={
          deviceFilter
            ? t("history.confirmClearTargetTitle", {
                target:
                  deviceFilter === DEFAULT_HEADLESS_POOL_ID
                    ? t("schedules.headlessBadge")
                    : (deviceNameMap.get(deviceFilter) ?? deviceFilter),
              })
            : t("history.confirmClearTitle")
        }
        message={
          deviceFilter
            ? t("history.confirmClearTargetMsg", {
                target:
                  deviceFilter === DEFAULT_HEADLESS_POOL_ID
                    ? t("schedules.headlessBadge")
                    : (deviceNameMap.get(deviceFilter) ?? deviceFilter),
              })
            : t("history.confirmClearMsg")
        }
        danger
        confirmLabel={
          deviceFilter ? t("history.confirmClearTargetBtn") : t("history.confirmClearBtn")
        }
        onConfirm={() =>
          void api
            .clearRuns(
              deviceFilter === DEFAULT_HEADLESS_POOL_ID
                ? { targetKind: "headless" }
                : deviceFilter
                  ? { targetId: deviceFilter }
                  : undefined,
            )
            .then(() => {
              pushToast(t("history.clearedToast"), { tone: "info" });
              return loadRuns();
            })
            .catch((err) =>
              pushToast(t("history.clearFailed"), {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            )
        }
        onClose={() => setConfirmClearOpen(false)}
      />
    </>
  );
}
