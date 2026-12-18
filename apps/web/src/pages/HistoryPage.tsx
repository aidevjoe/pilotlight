import { DEFAULT_HEADLESS_POOL_ID, isHeadlessTargetId } from "@pilot/contracts";
import { Camera, ChevronDown, ChevronRight, Paperclip, RotateCcw, Trash2 } from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { RunDetailDrawer, type RunDetailDrawerTab } from "../components/history/RunDetailDrawer.js";
import {
  BatchOutputTable,
  extractInlineOutputEntries,
} from "../components/history/RunOutputPanel.js";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  PageHeader,
  SearchInput,
  Skeleton,
} from "../components/ui/index.js";
import { api } from "../lib/api/client.js";
import type { RunSummaryItem } from "../lib/api/types.js";
import { readHashQuery, writeHashQuery } from "../lib/hash-query.js";
import { useI18n } from "../lib/i18n/index.js";
import { formatDuration, formatRunKind, formatRunStatus } from "../lib/labels.js";
import { useAppStore } from "../lib/store.js";

const VALID_HISTORY_STATUSES = new Set(["all", "queued", "success", "failed", "stopped"]);

export function HistoryPage() {
  const { isHeadlessMode, devices, subTab, pushToast, refreshStatus, navigate } = useAppStore();
  const { t, formatDateTime } = useI18n();

  const [runs, setRuns] = useState<RunSummaryItem[]>([]);
  const [deviceFilter, setDeviceFilter] = useState<string>(
    () => readHashQuery().get("device") ?? "",
  );
  const [statusFilter, setStatusFilter] = useState<string>(() => {
    const raw = readHashQuery().get("status") ?? "all";
    return VALID_HISTORY_STATUSES.has(raw) ? raw : "all";
  });
  const [runSearch, setRunSearch] = useState(() => readHashQuery().get("q") ?? "");
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const [activeRun, setActiveRun] = useState<RunSummaryItem | null>(null);
  const [drawerTab, setDrawerTab] = useState<RunDetailDrawerTab>("overview");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryingBatchId, setRetryingBatchId] = useState<string | null>(null);
  const [expandedBatches, setExpandedBatches] = useState<Record<string, boolean>>({});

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

  return (
    <>
      <PageHeader title={t("history.title")} subtitle={t("history.subtitle")} />

      <Card>
        <div className="pl-filter-bar">
          <SearchInput
            style={{ flex: 1, minWidth: 180 }}
            ariaLabel={t("history.searchAria")}
            placeholder={t("history.searchPlaceholder")}
            value={runSearch}
            onChange={setRunSearch}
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
          !loading && runs.length > 0 ? (
            <div className="pl-row pl-gap-2 pl-items-center">
              {runs.length >= 80 && (
                <span className="muted pl-text-xs">
                  {t("history.latestLimitHint", { limit: 80 })}
                </span>
              )}
              <Button size="sm" variant="danger" onClick={() => setConfirmClearOpen(true)}>
                <Trash2 size={12} /> {t("history.clearBtn")}
              </Button>
            </div>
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

      <RunDetailDrawer
        runId={activeRun?.runId ?? null}
        initialRun={activeRun}
        initialTab={drawerTab}
        onClose={() => setActiveRun(null)}
        onSelectRunId={(id) => navigate("history", id)}
        onAfterRerun={loadRuns}
      />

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
