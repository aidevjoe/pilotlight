import type { ApprovalPublicView, LogEvent, NotificationDeliveryLog } from "@pilot/contracts";
import {
  AlertTriangle,
  Bell,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  Eye,
  Play,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api/client.js";
import type { RunArtifactItem, RunSummaryItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import {
  formatDeliveryStatus,
  formatDuration,
  formatRunKind,
  formatRunStatus,
} from "../../lib/labels.js";
import { canUseWebShare, isTouchOrStandalone, shareFile } from "../../lib/pwa.js";
import { useAppStore } from "../../lib/store.js";
import {
  type ApprovalActionSubmitPayload,
  ApprovalItemContent,
} from "../approvals/ApprovalItemContent.js";
import { LiveLogViewer } from "../logs/LiveLogViewer.js";
import {
  Badge,
  Button,
  ConfirmDialog,
  Drawer,
  EmptyState,
  ErrorState,
  FormErrorBanner,
  InternalIdMeta,
  Popover,
  PopoverMenuDivider,
  PopoverMenuItem,
  PopoverMenuLabel,
  SearchInput,
  Skeleton,
  Tabs,
} from "../ui/index.js";
import { FailureReplayCard } from "./FailureReplayCard.js";
import { RunOutputPanel } from "./RunOutputPanel.js";
import { canRerunRunSummary, isHeadlessRunSummary, rerunRunSummary } from "./runRerun.js";

export type RunDetailDrawerTab = "overview" | "replay" | "steps" | "logs";

type HistoryLogLevelPreset = "standard" | "with-debug" | "warn-error" | "debug";

function resolveLogLevelQuery(preset: HistoryLogLevelPreset): {
  levels?: string;
  includeDebug: boolean;
} {
  if (preset === "with-debug") return { includeDebug: true };
  if (preset === "warn-error") return { levels: "warn,error", includeDebug: false };
  if (preset === "debug") return { levels: "debug", includeDebug: true };
  return { includeDebug: false };
}

export function RunDetailDrawer({
  runId,
  initialRun,
  initialTab = "overview",
  aboveModal = false,
  onClose,
  onSelectRunId,
  onAfterRerun,
}: {
  runId: string | null;
  initialRun?: RunSummaryItem | null;
  initialTab?: RunDetailDrawerTab;
  aboveModal?: boolean;
  onClose: () => void;
  onSelectRunId?: (runId: string) => void;
  onAfterRerun?: () => void | Promise<void>;
}) {
  const {
    isHeadlessMode,
    devices,
    approvalVersion,
    pushToast,
    notifyRunStarted,
    refreshStatus,
    navigate,
  } = useAppStore();
  const { t, formatDateTime } = useI18n();

  const [fetchedRun, setFetchedRun] = useState<RunSummaryItem | null>(null);
  const [activeArtifacts, setActiveArtifacts] = useState<RunArtifactItem[]>([]);
  const [runApprovals, setRunApprovals] = useState<ApprovalPublicView[]>([]);
  const [runNotifications, setRunNotifications] = useState<NotificationDeliveryLog[]>([]);
  const [notifyChannelNames, setNotifyChannelNames] = useState<Map<string, string>>(new Map());
  const notifyChannelsLoadedRef = useRef(false);
  const [expandedNotifyId, setExpandedNotifyId] = useState<number | null>(null);
  const [approvalBusyId, setApprovalBusyId] = useState<string | null>(null);
  const [confirmCancelApproval, setConfirmCancelApproval] = useState<ApprovalPublicView | null>(
    null,
  );
  const [confirmApprovalAction, setConfirmApprovalAction] =
    useState<ApprovalActionSubmitPayload | null>(null);
  const [approvalNowMs, setApprovalNowMs] = useState(() => Date.now());
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState<RunDetailDrawerTab>(initialTab);

  const [logs, setLogs] = useState<LogEvent[]>([]);
  const [logsTotalCount, setLogsTotalCount] = useState(0);
  const [logsHasMore, setLogsHasMore] = useState(false);
  const [logsFirstSeq, setLogsFirstSeq] = useState<number | undefined>(undefined);
  const [logsLoading, setLogsLoading] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);

  const [grep, setGrep] = useState("");
  const [levelPreset, setLevelPreset] = useState<HistoryLogLevelPreset>("standard");
  const [kinds, setKinds] = useState("");
  const [showDetails, setShowDetails] = useState(false);
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const filterMenuRef = useRef<HTMLDivElement | null>(null);
  const filterBtnRef = useRef<HTMLButtonElement | null>(null);
  const [logsCopied, setLogsCopied] = useState(false);
  const logsCopiedTimerRef = useRef<number | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [errorsCopied, setErrorsCopied] = useState(false);

  useEffect(() => {
    return () => {
      if (logsCopiedTimerRef.current !== null) {
        window.clearTimeout(logsCopiedTimerRef.current);
      }
    };
  }, []);

  const deviceNameMap = useMemo(() => new Map(devices.map((d) => [d.deviceId, d.name])), [devices]);

  const activeRun: RunSummaryItem | null = useMemo(() => {
    if (!runId) return null;
    if (fetchedRun && fetchedRun.runId === runId) return fetchedRun;
    if (initialRun && initialRun.runId === runId) return initialRun;
    return null;
  }, [runId, fetchedRun, initialRun]);

  const isHeadlessRun = isHeadlessRunSummary;

  const formatRunTarget = useCallback(
    (r: RunSummaryItem) =>
      isHeadlessRunSummary(r)
        ? t("schedules.headlessBadge")
        : (deviceNameMap.get(r.targetId) ?? r.targetId),
    [deviceNameMap, t],
  );

  // 切换 runId 或 initialTab 时重置 Tab 与筛选菜单
  useEffect(() => {
    if (!runId) return;
    setDrawerTab(initialTab);
    setFilterMenuOpen(false);
  }, [runId, initialTab]);

  // 加载完整 run 详情（含完整 output 与附件）
  const loadDetail = useCallback(async (targetRunId: string) => {
    setDetailLoading(true);
    setDetailError(null);
    try {
      const res = await api.getRun(targetRunId);
      setFetchedRun(res.item);
      setActiveArtifacts(res.artifacts ?? []);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : String(err));
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    setConfirmCancelApproval(null);
    setConfirmApprovalAction(null);
    if (!runId) {
      setFetchedRun(null);
      setActiveArtifacts([]);
      setDetailLoading(false);
      setDetailError(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);
    setActiveArtifacts([]);
    void api
      .getRun(runId)
      .then((res) => {
        if (cancelled) return;
        setFetchedRun(res.item);
        setActiveArtifacts(res.artifacts ?? []);
      })
      .catch((err) => {
        if (cancelled) return;
        setDetailError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [runId]);

  const activeRunIdRef = useRef<string | null>(runId);
  activeRunIdRef.current = runId;

  const loadRunApprovals = useCallback(async (targetRunId: string) => {
    try {
      const res = await api.listApprovals({ runId: targetRunId, limit: 20 });
      if (activeRunIdRef.current !== targetRunId) return;
      setRunApprovals(res.items);
      setApprovalNowMs(Date.now());
    } catch {
      if (activeRunIdRef.current !== targetRunId) return;
      setRunApprovals([]);
    }
  }, []);

  useEffect(() => {
    void approvalVersion;
    if (!runId) {
      setRunApprovals([]);
      setRunNotifications([]);
      setExpandedNotifyId(null);
      return;
    }
    void loadRunApprovals(runId);
  }, [runId, approvalVersion, loadRunApprovals]);

  useEffect(() => {
    if (!runId) return;
    let cancelled = false;
    setExpandedNotifyId(null);
    void api
      .listNotifyLogs(20, runId)
      .then(async (res) => {
        if (cancelled) return;
        setRunNotifications(res.items);
        if (res.items.length > 0 && !notifyChannelsLoadedRef.current) {
          try {
            const chRes = await api.listChannels();
            if (!cancelled) {
              notifyChannelsLoadedRef.current = true;
              setNotifyChannelNames(new Map(chRes.items.map((c) => [c.channelId, c.name])));
            }
          } catch {
            // 渠道名加载失败时退回显示 channelId
          }
        }
      })
      .catch(() => {
        if (!cancelled) setRunNotifications([]);
      });
    return () => {
      cancelled = true;
    };
  }, [runId]);

  useEffect(() => {
    if (!runApprovals.some((a) => a.status === "pending")) return;
    const timer = window.setInterval(() => setApprovalNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [runApprovals]);

  const handleResolveApproval = async ({ item, action, values }: ApprovalActionSubmitPayload) => {
    setApprovalBusyId(item.approvalId);
    try {
      const res = await api.resolveApproval(item.approvalId, action.id, values);
      if (res.alreadyResolved) {
        pushToast(t("approvals.toastAlreadyHandled"), { tone: "info" });
      } else if (res.ok) {
        pushToast(t("approvals.toastResolved"), { tone: "success", detail: res.message });
      } else {
        pushToast(t("approvals.toastActionFailed"), { tone: "warn", detail: res.message });
      }
      await Promise.all([runId ? loadRunApprovals(runId) : Promise.resolve(), refreshStatus()]);
    } catch (err) {
      pushToast(t("approvals.toastActionFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setApprovalBusyId(null);
    }
  };

  const handleCancelApproval = async (item: ApprovalPublicView) => {
    setApprovalBusyId(item.approvalId);
    try {
      await api.cancelApproval(item.approvalId);
      pushToast(t("approvals.toastCancelled"), { tone: "info" });
      await Promise.all([runId ? loadRunApprovals(runId) : Promise.resolve(), refreshStatus()]);
    } catch (err) {
      pushToast(t("approvals.toastActionFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setApprovalBusyId(null);
    }
  };

  const { levels: resolvedLevels, includeDebug: effectiveIncludeDebug } =
    resolveLogLevelQuery(levelPreset);

  const loadLogs = useCallback(
    async (targetRunId?: string) => {
      const id = targetRunId ?? runId;
      if (!id) return;
      setLogsLoading(true);
      try {
        const res = await api.queryLogs({
          runId: id,
          grep: grep.trim() || undefined,
          levels: resolvedLevels,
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
    [runId, effectiveIncludeDebug, grep, kinds, resolvedLevels, pushToast, t],
  );

  const loadEarlierLogs = useCallback(async () => {
    if (!runId || !logsHasMore || logsFirstSeq === undefined || loadingEarlier) return;
    setLoadingEarlier(true);
    try {
      const res = await api.queryLogs({
        runId,
        grep: grep.trim() || undefined,
        levels: resolvedLevels,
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
    runId,
    effectiveIncludeDebug,
    grep,
    kinds,
    resolvedLevels,
    loadingEarlier,
    logsFirstSeq,
    logsHasMore,
    pushToast,
    t,
  ]);

  // 关键字输入防抖 280ms，避免每敲一个字符就发请求
  useEffect(() => {
    if (!runId) {
      setLogs([]);
      setLogsTotalCount(0);
      setLogsHasMore(false);
      setLogsFirstSeq(undefined);
      return;
    }
    const timer = window.setTimeout(
      () => {
        void loadLogs(runId);
      },
      grep ? 280 : 0,
    );
    return () => window.clearTimeout(timer);
  }, [runId, grep, loadLogs]);

  const copyDiagnosticLogs = async () => {
    if (!runId) return;
    try {
      const text = await api.getLogTailText({
        runId,
        grep: grep.trim() || undefined,
        levels: resolvedLevels,
        kinds: kinds.trim() || undefined,
        includeDebug: effectiveIncludeDebug,
        evidence: showDetails,
        limit: 500,
      });
      await navigator.clipboard?.writeText(text);
      setLogsCopied(true);
      if (logsCopiedTimerRef.current !== null) {
        window.clearTimeout(logsCopiedTimerRef.current);
      }
      logsCopiedTimerRef.current = window.setTimeout(() => {
        logsCopiedTimerRef.current = null;
        setLogsCopied(false);
      }, 1500);
      pushToast(t("history.logsCopied"), { tone: "success" });
    } catch (err) {
      pushToast(t("history.logsCopyFailed"), { tone: "danger", detail: String(err) });
    }
  };

  const downloadRunLogs = async (format: "text" | "jsonl" = "text") => {
    if (!runId) return;
    const url = api.getRunLogDownloadUrl(runId, {
      format,
      includeDebug: effectiveIncludeDebug,
      levels: resolvedLevels,
      kinds: kinds.trim() || undefined,
      grep: grep.trim() || undefined,
      evidence: showDetails,
    });
    const filename = `run-${runId}.${format === "jsonl" ? "jsonl" : "log"}`;
    if (isTouchOrStandalone() && canUseWebShare()) {
      try {
        const res = await fetch(url, { credentials: "same-origin" });
        if (res.ok) {
          const blob = await res.blob();
          const file = new File([blob], filename, {
            type: format === "jsonl" ? "application/x-ndjson" : "text/plain;charset=utf-8",
          });
          const result = await shareFile(file, filename);
          if (result === "shared" || result === "cancelled") {
            return;
          }
        }
      } catch {
        // 系统分享不可用时降级为浏览器下载
      }
    }
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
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

  const canRerun = canRerunRunSummary(activeRun, isHeadlessMode);

  const handleRerun = async () => {
    if (!activeRun || !canRerun) return;
    setRetrying(true);
    try {
      const submitted = await rerunRunSummary(activeRun, t);
      onClose();
      const isQueued = submitted.status === "queued";
      notifyRunStarted(
        isQueued
          ? t("history.requeuedToast", { label: activeRun.label })
          : t("history.reranToast", { label: activeRun.label }),
        submitted.runId,
        formatRunTarget(activeRun),
        {
          status: submitted.status,
          queuePosition: submitted.queuePosition,
          targetKind: submitted.headless ? "headless" : "device",
        },
      );
      await Promise.all([refreshStatus(), onAfterRerun?.()]);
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

  const showDrawerDeviceBtn = Boolean(activeRun && !isHeadlessMode && !isHeadlessRun(activeRun));
  const hasDrawerFooter = Boolean(activeRun && (showDrawerDeviceBtn || canRerun));

  return (
    <Drawer
      open={Boolean(runId)}
      aboveModal={aboveModal}
      title={t("history.drawerTitle", { label: activeRun?.label ?? runId ?? "" })}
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
                    onClose();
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
      onClose={onClose}
    >
      {!activeRun ? (
        detailError ? (
          <ErrorState
            title={t("history.loadFailed")}
            detail={detailError}
            onRetry={runId ? () => void loadDetail(runId) : undefined}
          />
        ) : (
          <Skeleton rows={4} />
        )
      ) : (
        <>
          <Tabs<RunDetailDrawerTab>
            variant="underline"
            ariaLabel={t("history.drawerViewAria")}
            value={drawerTab}
            onChange={setDrawerTab}
            items={[
              { id: "overview", label: t("history.tabOverview") },
              ...(activeRun.status === "failed" || activeRun.summary.hasFailureSnapshot
                ? [{ id: "replay" as const, label: t("history.tabReplay") }]
                : []),
              {
                id: "steps",
                label: t("history.tabSteps", { count: activeRun.summary.steps?.length ?? 0 }),
              },
              {
                id: "logs",
                label: t("history.tabLogs", { count: logsTotalCount || logs.length }),
              },
            ]}
          />

          {drawerTab === "overview" && (
            <div className="pl-drawer-stack">
              {activeRun.summary.hasFailureSnapshot && (
                <FormErrorBanner
                  scrollIntoView={false}
                  icon={<Camera size={15} className="pl-diag-alert-icon" aria-hidden="true" />}
                  action={
                    <Button size="sm" variant="primary" onClick={() => setDrawerTab("replay")}>
                      {t("history.openReplay")}
                    </Button>
                  }
                >
                  <div className="pl-font-semibold pl-text-sm">{t("history.snapshotCaptured")}</div>
                  <div className="muted pl-text-xs">{t("history.snapshotCapturedDesc")}</div>
                </FormErrorBanner>
              )}

              <InternalIdMeta id={activeRun.runId} label={t("history.runIdLabel")} />

              {activeRun.summary.headline && (
                <section className="pl-drawer-section">
                  <div className="pl-drawer-section-head">
                    <strong>{t("history.headlineLabel")}</strong>
                  </div>
                  <div
                    style={{
                      fontSize: "var(--text-sm)",
                      lineHeight: 1.6,
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {activeRun.summary.headline}
                  </div>
                  {activeRun.summary.reason &&
                    activeRun.summary.reason !== activeRun.summary.headline && (
                      <div className="muted pl-text-xs" style={{ marginTop: 6 }}>
                        {activeRun.summary.reason}
                      </div>
                    )}
                </section>
              )}

              {runApprovals.length > 0 && (
                <section className="pl-drawer-section">
                  <div className="pl-drawer-section-head">
                    <div className="pl-row pl-gap-2 pl-flex-wrap">
                      <strong>{t("history.approvalsTitle", { count: runApprovals.length })}</strong>
                      {runApprovals.some((a) => a.status === "pending") && (
                        <Badge tone="warn">
                          {t("history.approvalsPendingBadge", {
                            count: runApprovals.filter((a) => a.status === "pending").length,
                          })}
                        </Badge>
                      )}
                    </div>
                  </div>
                  <div className="pl-flex-col pl-gap-3">
                    {runApprovals.map((apr, idx) => (
                      <div
                        key={apr.approvalId}
                        style={
                          idx > 0
                            ? {
                                paddingTop: 12,
                                borderTop: "1px solid var(--border-subtle)",
                              }
                            : undefined
                        }
                      >
                        {apr.triggeredRunId === activeRun.runId &&
                          apr.runId !== activeRun.runId && (
                            <div className="pl-mb-1-5">
                              <Badge tone="info">{t("history.approvalsTriggeredByBadge")}</Badge>
                            </div>
                          )}
                        <ApprovalItemContent
                          item={apr}
                          nowMs={approvalNowMs}
                          currentRunId={activeRun.runId}
                          showStatusBadge
                          busy={approvalBusyId === apr.approvalId}
                          onNavigateRun={(targetId) =>
                            onSelectRunId ? onSelectRunId(targetId) : navigate("history", targetId)
                          }
                          onSubmitAction={(payload) => void handleResolveApproval(payload)}
                          onRequestConfirmAction={setConfirmApprovalAction}
                          onRequestCancel={setConfirmCancelApproval}
                          onValidationError={(msg) => pushToast(msg, { tone: "warn" })}
                        />
                      </div>
                    ))}
                  </div>
                </section>
              )}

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
                    <span className="tabular pl-text-sm pl-font-semibold">{activeRunDuration}</span>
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

              {!activeRun.summary.headline && activeRun.summary.reason && (
                <section className="pl-drawer-section">
                  <div className="pl-drawer-section-head">
                    <strong>{t("history.reasonLabel")}</strong>
                  </div>
                  <div style={{ fontSize: "var(--text-sm)", lineHeight: 1.55 }}>
                    {activeRun.summary.reason}
                  </div>
                </section>
              )}

              <RunOutputPanel
                output={activeRun.output}
                artifacts={activeArtifacts}
                loading={detailLoading}
                onCopied={() => pushToast(t("history.outputCopiedToast"), { tone: "success" })}
              />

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

              {runNotifications.length > 0 && (
                <section className="pl-drawer-section">
                  <div className="pl-drawer-section-head">
                    <div className="pl-row pl-gap-1-5 pl-items-center">
                      <Bell size={13} className="muted" aria-hidden="true" />
                      <strong>
                        {t("history.notificationsTitle", { count: runNotifications.length })}
                      </strong>
                    </div>
                  </div>
                  <div className="pl-flex-col pl-gap-1-5">
                    {runNotifications.map((n) => {
                      const st = formatDeliveryStatus(n.status);
                      const chName = notifyChannelNames.get(n.channelId) ?? n.channelId;
                      const hasDetail = Boolean(n.body?.trim() || n.errorMessage?.trim());
                      const isExpanded = expandedNotifyId === n.id;
                      return (
                        <div
                          key={n.id}
                          style={{
                            padding: "8px 10px",
                            borderRadius: 6,
                            background: "var(--bg-elevated)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          <div className="pl-between pl-gap-2" style={{ alignItems: "flex-start" }}>
                            {hasDetail ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setExpandedNotifyId(isExpanded ? null : n.id)}
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  justifyContent: "flex-start",
                                  height: "auto",
                                  minHeight: 0,
                                  padding: "2px 4px",
                                  margin: "-2px -4px",
                                }}
                              >
                                {isExpanded ? (
                                  <ChevronDown size={13} className="muted pl-shrink-0" />
                                ) : (
                                  <ChevronRight size={13} className="muted pl-shrink-0" />
                                )}
                                <span
                                  className="truncate pl-text-sm pl-font-medium"
                                  title={n.title}
                                >
                                  {n.title}
                                </span>
                              </Button>
                            ) : (
                              <span className="truncate pl-text-sm pl-font-medium" title={n.title}>
                                {n.title}
                              </span>
                            )}
                            <div className="pl-row pl-gap-1-5 pl-shrink-0 pl-items-center">
                              <span className="muted pl-text-xs">{chName}</span>
                              <Badge tone={st.tone}>{st.label}</Badge>
                            </div>
                          </div>
                          <div className="muted tabular pl-text-2xs" style={{ marginTop: 3 }}>
                            {formatDateTime(n.createdAt)}
                          </div>
                          {isExpanded && (
                            <div style={{ marginTop: 6 }}>
                              {n.body?.trim() && (
                                <pre
                                  className="pl-pre-preview mono"
                                  style={{ margin: 0, maxHeight: 180 }}
                                >
                                  {n.body}
                                </pre>
                              )}
                              {n.errorMessage?.trim() && (
                                <div
                                  className="mono pl-text-xs"
                                  style={{
                                    marginTop: n.body?.trim() ? 6 : 0,
                                    color:
                                      n.status === "failed"
                                        ? "var(--status-danger)"
                                        : "var(--text-muted)",
                                    whiteSpace: "pre-wrap",
                                    wordBreak: "break-word",
                                  }}
                                >
                                  {n.errorMessage}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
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
                            onClick={() =>
                              onSelectRunId
                                ? onSelectRunId(rec.runId)
                                : navigate("history", rec.runId)
                            }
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
                <EmptyState title={t("history.noStepsTitle")} detail={t("history.noStepsDetail")} />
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
                            <td className="pl-text-xs">
                              {st.error || st.summary || st.reason || "—"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {drawerTab === "logs" &&
            (() => {
              const isRunActive = activeRun.status === "running" || activeRun.status === "queued";
              const activeFilterCount =
                (levelPreset !== "standard" ? 1 : 0) +
                (kinds !== "" ? 1 : 0) +
                (showDetails ? 1 : 0);
              const evidenceLabel =
                isHeadlessMode || isHeadlessRun(activeRun)
                  ? t("history.includeEvidenceHeadless")
                  : t("history.includeEvidence");
              const levelOptions: Array<{ value: HistoryLogLevelPreset; label: string }> = [
                { value: "standard", label: t("history.levelStandard") },
                { value: "with-debug", label: t("history.levelWithDebug") },
                { value: "warn-error", label: t("history.levelWarnError") },
                { value: "debug", label: t("history.levelDebug") },
              ];
              const kindOptions: Array<{ value: string; label: string }> = [
                { value: "", label: t("history.allKinds") },
                { value: "decision,action", label: t("history.kindActions") },
                { value: "step", label: t("history.kindSteps") },
                { value: "console", label: t("history.kindConsole") },
                { value: "lifecycle", label: t("history.kindLifecycle") },
              ];
              const activeTags: Array<{ key: string; label: string; onClear: () => void }> = [];
              if (levelPreset !== "standard") {
                const matched = levelOptions.find((o) => o.value === levelPreset);
                if (matched) {
                  activeTags.push({
                    key: "level",
                    label: matched.label,
                    onClear: () => setLevelPreset("standard"),
                  });
                }
              }
              if (kinds !== "") {
                const matched = kindOptions.find((o) => o.value === kinds);
                if (matched) {
                  activeTags.push({
                    key: "kind",
                    label: matched.label,
                    onClear: () => setKinds(""),
                  });
                }
              }
              if (showDetails) {
                activeTags.push({
                  key: "details",
                  label: evidenceLabel,
                  onClear: () => setShowDetails(false),
                });
              }
              const showRangeBar =
                logsTotalCount > 0 && (logsHasMore || logsTotalCount > logs.length);
              const showMetaBar = activeTags.length > 0 || showRangeBar;

              return (
                <div className="pl-history-log-panel">
                  <div className="pl-history-log-header">
                    <SearchInput
                      size="xs"
                      className="pl-history-log-search"
                      ariaLabel={t("history.logSearchAria")}
                      placeholder={t("history.grepPlaceholder")}
                      value={grep}
                      onChange={setGrep}
                    />
                    <div className="pl-history-log-controls">
                      <div className="pl-toolbox-wrap" ref={filterMenuRef}>
                        <Button
                          ref={filterBtnRef}
                          size="sm"
                          variant={activeFilterCount > 0 ? "accent-soft" : "ghost"}
                          className="pl-history-log-filter-btn"
                          data-active={filterMenuOpen || activeFilterCount > 0 ? "true" : undefined}
                          aria-haspopup="menu"
                          aria-expanded={filterMenuOpen}
                          aria-label={t("history.logFiltersAria")}
                          title={t("history.logFiltersAria")}
                          onClick={() => setFilterMenuOpen((v) => !v)}
                        >
                          <SlidersHorizontal size={13} />
                          <span>{t("history.logFiltersBtn")}</span>
                          {activeFilterCount > 0 && (
                            <span className="pl-history-log-filter-count tabular">
                              {activeFilterCount}
                            </span>
                          )}
                        </Button>
                        <Popover
                          open={filterMenuOpen}
                          onClose={() => setFilterMenuOpen(false)}
                          containerRef={filterMenuRef}
                          returnFocusRef={filterBtnRef}
                          mobileSheetTitle={t("history.logFiltersAria")}
                          style={{ minWidth: 210 }}
                        >
                          <PopoverMenuLabel>{t("history.logLevelAria")}</PopoverMenuLabel>
                          {levelOptions.map((opt) => {
                            const active = opt.value === levelPreset;
                            return (
                              <PopoverMenuItem
                                key={opt.value}
                                role="menuitemradio"
                                active={active}
                                onClick={() => setLevelPreset(opt.value)}
                              >
                                <span className="pl-flex-1">{opt.label}</span>
                                {active && <Check size={13} aria-hidden="true" />}
                              </PopoverMenuItem>
                            );
                          })}
                          <PopoverMenuDivider />
                          <PopoverMenuLabel>{t("history.logKindAria")}</PopoverMenuLabel>
                          {kindOptions.map((opt) => {
                            const active = opt.value === kinds;
                            return (
                              <PopoverMenuItem
                                key={opt.value || "all"}
                                role="menuitemradio"
                                active={active}
                                onClick={() => setKinds(opt.value)}
                              >
                                <span className="pl-flex-1">{opt.label}</span>
                                {active && <Check size={13} aria-hidden="true" />}
                              </PopoverMenuItem>
                            );
                          })}
                          <PopoverMenuDivider />
                          <PopoverMenuLabel>{t("history.displaySection")}</PopoverMenuLabel>
                          <PopoverMenuItem
                            role="menuitemcheckbox"
                            active={showDetails}
                            onClick={() => setShowDetails((v) => !v)}
                          >
                            <span className="pl-flex-1">{evidenceLabel}</span>
                            {showDetails && <Check size={13} aria-hidden="true" />}
                          </PopoverMenuItem>
                          {activeFilterCount > 0 && (
                            <>
                              <PopoverMenuDivider />
                              <PopoverMenuItem
                                onClick={() => {
                                  setLevelPreset("standard");
                                  setKinds("");
                                  setShowDetails(false);
                                  setFilterMenuOpen(false);
                                }}
                              >
                                <RotateCcw size={13} aria-hidden="true" />
                                <span className="pl-flex-1">{t("history.resetLogFilters")}</span>
                              </PopoverMenuItem>
                            </>
                          )}
                        </Popover>
                      </div>

                      <span className="pl-history-log-divider" aria-hidden="true" />

                      {isRunActive && (
                        <Button
                          size="sm"
                          variant="ghost"
                          iconOnly
                          disabled={logsLoading}
                          title={t("common.refresh")}
                          aria-label={t("common.refresh")}
                          onClick={() => void loadLogs()}
                        >
                          <RefreshCw size={13} className={logsLoading ? "pl-spin" : undefined} />
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        iconOnly
                        data-active={logsCopied ? "true" : undefined}
                        title={logsCopied ? t("common.copied") : t("history.copyDiagLogs")}
                        aria-label={t("history.copyDiagLogs")}
                        onClick={() => void copyDiagnosticLogs()}
                      >
                        {logsCopied ? <Check size={13} /> : <Copy size={13} />}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        iconOnly
                        title={t("history.downloadLogs")}
                        aria-label={t("history.downloadLogs")}
                        onClick={() => void downloadRunLogs("text")}
                      >
                        <Download size={13} />
                      </Button>
                    </div>
                  </div>

                  {showMetaBar && (
                    <div className="pl-history-log-meta-bar">
                      {activeTags.length > 0 && (
                        <div className="pl-history-log-active-tags">
                          {activeTags.map((tag) => (
                            <Button
                              key={tag.key}
                              size="sm"
                              variant="ghost"
                              className="pl-history-log-tag"
                              title={tag.label}
                              onClick={tag.onClear}
                            >
                              <span>{tag.label}</span>
                              <X size={11} aria-hidden="true" />
                            </Button>
                          ))}
                        </div>
                      )}
                      {showRangeBar && (
                        <div className="pl-history-log-range">
                          <span className="text-muted tabular">
                            {t("history.showingRange", {
                              shown: logs.length,
                              total: logsTotalCount,
                            })}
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
                    </div>
                  )}

                  {logsLoading && logs.length === 0 ? (
                    <div className="pl-history-log-skeleton">
                      <div className="muted pl-text-xs pl-mb-2">{t("history.logsLoading")}</div>
                      <Skeleton rows={4} />
                    </div>
                  ) : (
                    <LiveLogViewer
                      logs={logs}
                      embedded
                      showDetails={showDetails}
                      steps={activeRun?.summary.steps}
                      maxHeight="58dvh"
                      ariaLabel={t("history.logsAria")}
                      emptyText={t("history.logsEmpty")}
                    />
                  )}
                </div>
              );
            })()}
        </>
      )}

      <ConfirmDialog
        open={Boolean(confirmCancelApproval)}
        danger
        title={t("approvals.confirmCancelTitle", { title: confirmCancelApproval?.title ?? "" })}
        message={t("approvals.confirmCancelMsg")}
        confirmLabel={t("approvals.cancelBtn")}
        onClose={() => setConfirmCancelApproval(null)}
        onConfirm={() => {
          const target = confirmCancelApproval;
          setConfirmCancelApproval(null);
          if (target) void handleCancelApproval(target);
        }}
      />

      <ConfirmDialog
        open={Boolean(confirmApprovalAction)}
        danger={confirmApprovalAction?.action.style === "danger"}
        title={t("approvals.confirmActionTitle", {
          action: confirmApprovalAction?.action.label ?? "",
        })}
        message={t(
          confirmApprovalAction?.action.style === "danger"
            ? "approvals.confirmDangerActionMsg"
            : "approvals.confirmActionMsg",
          {
            title: confirmApprovalAction?.item.title ?? "",
            action: confirmApprovalAction?.action.label ?? "",
          },
        )}
        confirmLabel={confirmApprovalAction?.action.label ?? t("common.confirmAction")}
        onClose={() => setConfirmApprovalAction(null)}
        onConfirm={() => {
          const target = confirmApprovalAction;
          setConfirmApprovalAction(null);
          if (target) void handleResolveApproval(target);
        }}
      />
    </Drawer>
  );
}
