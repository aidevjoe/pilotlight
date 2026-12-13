import { DEFAULT_HEADLESS_POOL_ID, isHeadlessTargetId, type LogEvent } from "@pilot/contracts";
import { Camera, ClipboardCopy, Eye, Play, RefreshCw, Search, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { FailureReplayCard } from "../components/history/FailureReplayCard.js";
import { LiveLogViewer } from "../components/logs/LiveLogViewer.js";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Drawer,
  EmptyState,
  FilterChip,
  PageHeader,
  SegmentedControl,
  Skeleton,
} from "../components/ui/index.js";
import { api } from "../lib/api/client.js";
import type { RunSummaryItem } from "../lib/api/types.js";
import { useI18n } from "../lib/i18n/index.js";
import { formatDuration, formatRunKind, formatRunStatus } from "../lib/labels.js";
import { useAppStore } from "../lib/store.js";

type DrawerTab = "overview" | "replay" | "steps" | "logs";

export function HistoryPage() {
  const { isHeadlessMode, devices, subTab, pushToast, notifyRunStarted, refreshStatus, navigate } =
    useAppStore();
  const { t, formatDateTime } = useI18n();

  const [runs, setRuns] = useState<RunSummaryItem[]>([]);
  const [logs, setLogs] = useState<LogEvent[]>([]);
  const [deviceFilter, setDeviceFilter] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [runSearch, setRunSearch] = useState("");
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const [grep, setGrep] = useState("");
  const [levels, setLevels] = useState("");
  const [includeMachine, setIncludeMachine] = useState(false);
  const [activeRun, setActiveRun] = useState<RunSummaryItem | null>(null);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("overview");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const activeRunId = activeRun?.runId ?? null;

  const deviceNameMap = useMemo(() => new Map(devices.map((d) => [d.deviceId, d.name])), [devices]);

  const loadRuns = useCallback(
    async (manual = false) => {
      if (manual) setRefreshing(true);
      try {
        const res =
          deviceFilter === DEFAULT_HEADLESS_POOL_ID
            ? await api.listRuns(80, undefined, "headless")
            : await api.listRuns(80, deviceFilter || undefined);
        setRuns(res.items);
      } catch (err) {
        pushToast(t("history.loadFailed"), { tone: "danger", detail: String(err) });
      } finally {
        setLoading(false);
        if (manual) setRefreshing(false);
      }
    },
    [deviceFilter, pushToast, t],
  );

  const loadLogs = useCallback(
    async (runId?: string) => {
      try {
        const res = await api.queryLogs({
          runId: runId ?? (activeRunId || undefined),
          grep: grep.trim() || undefined,
          levels: levels.trim() || undefined,
          includeMachine,
          limit: 200,
        });
        setLogs(res.items);
      } catch (err) {
        pushToast(t("history.queryLogsFailed"), { tone: "danger", detail: String(err) });
      }
    },
    [activeRunId, grep, includeMachine, levels, pushToast, t],
  );

  useEffect(() => {
    if (isHeadlessMode && deviceFilter && deviceFilter !== DEFAULT_HEADLESS_POOL_ID) {
      setDeviceFilter("");
    }
  }, [isHeadlessMode, deviceFilter]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  // 从概览页点击行带入 #/history/<runId> 时，自动打开该次运行复盘抽屉
  useEffect(() => {
    if (!subTab || runs.length === 0) return;
    const matched = runs.find((r) => r.runId === subTab);
    if (matched) {
      setActiveRun(matched);
      setDrawerTab("overview");
    }
  }, [subTab, runs]);

  // 关键字输入防抖 280ms，避免每敲一个字符就发请求
  useEffect(() => {
    if (!activeRunId) return;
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
        evidence: includeMachine,
        limit: 500,
      });
      await navigator.clipboard?.writeText(text);
      pushToast(t("history.logsCopied"), { tone: "success" });
    } catch (err) {
      pushToast(t("history.logsCopyFailed"), { tone: "danger", detail: String(err) });
    }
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

  return (
    <>
      <PageHeader
        title={t("history.title")}
        subtitle={t("history.subtitle")}
        actions={
          <>
            <Button disabled={refreshing} onClick={() => void loadRuns(true)}>
              <RefreshCw size={14} /> {refreshing ? t("common.refreshing") : t("common.refresh")}
            </Button>
            <Button variant="danger" onClick={() => setConfirmClearOpen(true)}>
              <Trash2 size={14} /> {t("history.clearBtn")}
            </Button>
          </>
        }
      />

      <Card>
        <div className="pl-row" style={{ flexWrap: "wrap" }}>
          <input
            type="search"
            className="pl-input"
            style={{ flex: 1, minWidth: 180 }}
            placeholder={t("history.searchPlaceholder")}
            value={runSearch}
            onChange={(e) => setRunSearch(e.target.value)}
          />
          <select
            className="pl-select"
            style={{ width: "auto", minWidth: 150 }}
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

      <Card title={t("history.cardTitle", { count: filteredRuns.length })}>
        {loading ? (
          <Skeleton rows={4} />
        ) : filteredRuns.length === 0 ? (
          <EmptyState title={t("history.empty")} />
        ) : (
          <div className="pl-table-wrap">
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
                {filteredRuns.map((r) => {
                  const st = formatRunStatus(r.status);
                  const dur = r.finishedAt ? r.finishedAt - r.startedAt : undefined;
                  return (
                    <tr
                      key={r.runId}
                      tabIndex={0}
                      style={{ cursor: "pointer" }}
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
                      <td>{r.label}</td>
                      <td>{formatRunTarget(r)}</td>
                      <td>{formatRunKind(r.runKind)}</td>
                      <td>
                        <div className="pl-row" style={{ gap: 6 }}>
                          <Badge tone={st.tone}>{st.label}</Badge>
                          {r.summary.hasFailureSnapshot && (
                            <button
                              type="button"
                              className="pl-console-mini-icon"
                              title={t("history.viewReplayTitle")}
                              aria-label={t("history.viewReplayAria")}
                              style={{ color: "var(--status-danger)" }}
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
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Drawer
        open={Boolean(activeRun)}
        title={t("history.drawerTitle", { label: activeRun?.label ?? "" })}
        onClose={() => setActiveRun(null)}
      >
        {activeRun && (
          <>
            <div className="pl-between" style={{ flexWrap: "wrap", gap: 8 }}>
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
                  { value: "logs", label: t("history.tabLogs", { count: logs.length }) },
                ]}
              />
              <div className="pl-row">
                {!isHeadlessMode && !isHeadlessRun(activeRun) && (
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

            {drawerTab === "overview" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {activeRun.summary.hasFailureSnapshot && (
                  <div
                    className="pl-between"
                    style={{
                      padding: "10px 12px",
                      borderRadius: 8,
                      background: "rgba(244, 63, 94, 0.08)",
                      border: "1px solid rgba(244, 63, 94, 0.28)",
                      gap: 10,
                    }}
                  >
                    <div className="pl-row" style={{ gap: 8 }}>
                      <Camera size={15} style={{ color: "var(--status-danger)", flexShrink: 0 }} />
                      <div style={{ fontSize: 12.5 }}>
                        <strong>{t("history.snapshotCaptured")}</strong>
                        <span className="muted" style={{ marginLeft: 6 }}>
                          {t("history.snapshotCapturedDesc")}
                        </span>
                      </div>
                    </div>
                    <Button size="sm" variant="primary" onClick={() => setDrawerTab("replay")}>
                      {t("history.openReplay")}
                    </Button>
                  </div>
                )}

                <div className="pl-grid pl-grid-2">
                  <div style={{ padding: 10, borderRadius: 8, background: "var(--bg-elevated)" }}>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {t("history.metaDevice")}
                    </div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {formatRunTarget(activeRun)}
                    </div>
                  </div>
                  <div style={{ padding: 10, borderRadius: 8, background: "var(--bg-elevated)" }}>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {t("history.metaTriggerKind")}
                    </div>
                    <div style={{ fontSize: 13 }}>{formatRunKind(activeRun.runKind)}</div>
                  </div>
                  <div style={{ padding: 10, borderRadius: 8, background: "var(--bg-elevated)" }}>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {t("history.metaResultDuration")}
                    </div>
                    <div>
                      <Badge tone={formatRunStatus(activeRun.status).tone}>
                        {formatRunStatus(activeRun.status).label}
                      </Badge>{" "}
                      <span className="tabular">
                        {activeRun.finishedAt
                          ? formatDuration(activeRun.finishedAt - activeRun.startedAt)
                          : activeRun.status === "queued"
                            ? t("labels.runStatus.queued")
                            : t("store.running")}
                      </span>
                    </div>
                  </div>
                  <div style={{ padding: 10, borderRadius: 8, background: "var(--bg-elevated)" }}>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {t("history.metaCounts")}
                    </div>
                    <div className="tabular">
                      {t("history.countsValue", {
                        completed: activeRun.summary.completedCount ?? 0,
                        failed: activeRun.summary.failedCount ?? 0,
                      })}
                    </div>
                  </div>
                </div>

                {activeRun.summary.reason && (
                  <div style={{ padding: 10, borderRadius: 8, background: "var(--bg-elevated)" }}>
                    <strong>{t("history.reasonLabel")}</strong>
                    {activeRun.summary.reason}
                  </div>
                )}

                {activeRun.summary.errors && activeRun.summary.errors.length > 0 && (
                  <div
                    style={{
                      padding: 10,
                      borderRadius: 8,
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <strong>{t("history.errorsLabel")}</strong>
                    <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                      {(() => {
                        const counts = new Map<string, number>();
                        return activeRun.summary.errors.map((errMsg) => {
                          const n = (counts.get(errMsg) ?? 0) + 1;
                          counts.set(errMsg, n);
                          return (
                            <li
                              key={n === 1 ? errMsg : `${errMsg}#${n}`}
                              className="mono"
                              style={{ fontSize: 12 }}
                            >
                              {errMsg}
                            </li>
                          );
                        });
                      })()}
                    </ul>
                  </div>
                )}

                {activeRun.summary.recoveryRuns && activeRun.summary.recoveryRuns.length > 0 && (
                  <div
                    style={{
                      padding: 10,
                      borderRadius: 8,
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--border-subtle)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                    }}
                  >
                    <strong>{t("history.recoveryRunsLabel")}</strong>
                    {activeRun.summary.recoveryRuns.map((rec) => {
                      const recTone = formatRunStatus(rec.status);
                      return (
                        <div
                          key={rec.runId}
                          className="pl-between"
                          style={{ fontSize: 12.5, gap: 8 }}
                        >
                          <div className="pl-row" style={{ gap: 6 }}>
                            <Badge tone={recTone.tone}>{recTone.label}</Badge>
                            <span className="mono">{rec.target}</span>
                            <span className="muted">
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
                )}
              </div>
            )}

            {drawerTab === "replay" && (
              <FailureReplayCard runId={activeRun.runId} onNotify={pushToast} />
            )}

            {drawerTab === "steps" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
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
                                <div style={{ fontWeight: 600 }}>{st.label}</div>
                                <div className="mono muted" style={{ fontSize: 11 }}>
                                  {st.activityId}
                                </div>
                              </td>
                              <td>
                                <Badge tone={stepTone.tone}>{stepTone.label}</Badge>
                              </td>
                              <td className="tabular muted">{formatDuration(st.durationMs)}</td>
                              <td style={{ fontSize: 12 }}>{st.error || st.reason || "—"}</td>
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
              <>
                <div className="pl-row" style={{ flexWrap: "wrap" }}>
                  <input
                    className="pl-input"
                    style={{ flex: 1, minWidth: 140 }}
                    placeholder={t("history.grepPlaceholder")}
                    value={grep}
                    onChange={(e) => setGrep(e.target.value)}
                  />
                  <select
                    className="pl-select"
                    style={{ width: 140 }}
                    value={levels}
                    onChange={(e) => setLevels(e.target.value)}
                  >
                    <option value="">{t("history.allLevels")}</option>
                    <option value="decide,progress">{t("history.levelDecideProgress")}</option>
                    <option value="error,warn">{t("history.levelWarnError")}</option>
                    <option value="debug">{t("history.levelDebug")}</option>
                  </select>
                  <Button size="sm" variant="primary" onClick={() => void loadLogs()}>
                    <Search size={13} /> {t("history.filterBtn")}
                  </Button>
                  <Button size="sm" onClick={() => void copyDiagnosticLogs()}>
                    <ClipboardCopy size={13} /> {t("history.copyDiagLogs")}
                  </Button>
                </div>
                <div className="pl-row">
                  <FilterChip active={includeMachine} onClick={() => setIncludeMachine((v) => !v)}>
                    {isHeadlessMode || isHeadlessRun(activeRun)
                      ? t("history.includeMachineHeadless")
                      : t("history.includeMachine")}
                  </FilterChip>
                </div>

                <LiveLogViewer
                  logs={logs}
                  showDetails={includeMachine}
                  maxHeight="64dvh"
                  ariaLabel={t("history.logsAria")}
                  emptyText={t("history.logsEmpty")}
                />
              </>
            )}
          </>
        )}
      </Drawer>

      <ConfirmDialog
        open={Boolean(confirmClearOpen)}
        title={t("history.confirmClearTitle")}
        message={t("history.confirmClearMsg")}
        danger
        confirmLabel={t("history.confirmClearBtn")}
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
