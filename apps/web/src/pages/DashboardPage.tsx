import { type ApprovalPublicView, DEFAULT_HEADLESS_POOL_ID } from "@pilot/contracts";
import {
  Activity,
  CalendarClock,
  Check,
  ChevronRight,
  Code2,
  Play,
  Smartphone,
  Square,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PendingApprovalsSection } from "../components/approvals/PendingApprovalsSection.js";
import { FleetBatchPanel } from "../components/dashboard/FleetBatchPanel.js";
import { TaskHealthBoard } from "../components/dashboard/TaskHealthBoard.js";
import { ExecutionQueuePanel } from "../components/monitor/ExecutionQueuePanel.js";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  PageHeader,
  Skeleton,
} from "../components/ui/index.js";
import { api } from "../lib/api/client.js";
import type { RunSummaryItem } from "../lib/api/types.js";
import { useI18n } from "../lib/i18n/index.js";
import {
  formatDuration,
  formatRunKind,
  formatRunStatus,
  formatRunTarget,
  formatTimeShort,
  isHeadlessTarget,
} from "../lib/labels.js";
import { useAppStore } from "../lib/store.js";

export function DashboardPage() {
  const { t } = useI18n();
  const {
    status,
    isHeadlessMode,
    activeRuns,
    queuedRuns,
    approvalVersion,
    devices,
    devicesLoading,
    setActiveDeviceId,
    refreshDevices,
    refreshStatus,
    pushToast,
    setTab,
    navigate,
    openMonitor,
  } = useAppStore();

  const [runs, setRuns] = useState<RunSummaryItem[]>([]);
  const [waitingApprovalRunIds, setWaitingApprovalRunIds] = useState<Set<string>>(() => new Set());
  const [scheduleCount, setScheduleCount] = useState<number>(0);
  const [nextSchedule, setNextSchedule] = useState<{ label: string; nextFireAt: number } | null>(
    null,
  );
  const [recentFilter, setRecentFilter] = useState<"all" | "failed">("all");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [healthRefreshKey, setHealthRefreshKey] = useState(0);
  const [stoppingRunId, setStoppingRunId] = useState<string | null>(null);
  const [confirmStopRun, setConfirmStopRun] = useState<{ runId: string; label: string } | null>(
    null,
  );
  const [quickStartDismissed, setQuickStartDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("pilot.quickStartDismissed") === "1";
    } catch {
      return false;
    }
  });

  const dismissQuickStart = () => {
    setQuickStartDismissed(true);
    try {
      localStorage.setItem("pilot.quickStartDismissed", "1");
    } catch {
      // ignore storage errors
    }
  };

  const load = useCallback(async () => {
    try {
      const [runRes, schedRes, previewRes] = await Promise.all([
        api.listRuns(40),
        api.listSchedules().catch(() => ({ items: [] })),
        api.previewSchedules().catch(() => ({ items: [] })),
      ]);
      setRuns(runRes.items);
      setLoadError(null);
      const enabledSchedules = schedRes.items.filter((w) => w.enabled);
      setScheduleCount(enabledSchedules.length);
      const nowMs = Date.now();
      let earliest: { label: string; nextFireAt: number } | null = null;
      for (const item of previewRes.items ?? []) {
        if (!item.enabled) continue;
        for (const t of item.perTarget ?? []) {
          if (typeof t.nextFireAt === "number" && t.nextFireAt > nowMs) {
            if (!earliest || t.nextFireAt < earliest.nextFireAt) {
              earliest = { label: item.label || item.scheduleId, nextFireAt: t.nextFireAt };
            }
          }
        }
      }
      setNextSchedule(earliest);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      setLoadError(detail);
      pushToast(t("dashboard.loadFailed"), {
        tone: "danger",
        detail,
      });
    } finally {
      setLoading(false);
    }
  }, [pushToast, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const handlePendingApprovalsChange = useCallback((items: ApprovalPublicView[]) => {
    const next = new Set<string>();
    for (const item of items) {
      if (item.status === "pending" && item.mode === "wait" && item.runId) {
        next.add(item.runId);
      }
    }
    setWaitingApprovalRunIds(next);
  }, []);

  const activeRunIdsKey = useMemo(
    () =>
      activeRuns
        .map((r) => r.runId)
        .sort()
        .join(","),
    [activeRuns],
  );
  const queuedRunIdsKey = useMemo(
    () =>
      queuedRuns
        .map((r) => r.runId)
        .sort()
        .join(","),
    [queuedRuns],
  );
  const prevRunStateRef = useRef<{
    activeIds: Set<string>;
    activeKey: string;
    queuedKey: string;
    approvalVersion: number;
  } | null>(null);

  useEffect(() => {
    const currentActiveIds = new Set(activeRuns.map((r) => r.runId));
    const prev = prevRunStateRef.current;
    prevRunStateRef.current = {
      activeIds: currentActiveIds,
      activeKey: activeRunIdsKey,
      queuedKey: queuedRunIdsKey,
      approvalVersion,
    };
    if (!prev) return;
    if (
      prev.activeKey === activeRunIdsKey &&
      prev.queuedKey === queuedRunIdsKey &&
      prev.approvalVersion === approvalVersion
    ) {
      return;
    }
    let runFinished = false;
    for (const id of prev.activeIds) {
      if (!currentActiveIds.has(id)) {
        runFinished = true;
        break;
      }
    }
    if (runFinished) {
      setHealthRefreshKey((k) => k + 1);
    }
    void load();
  }, [activeRuns, activeRunIdsKey, queuedRunIdsKey, approvalVersion, load]);

  useEffect(() => {
    const onPullRefresh = () => {
      setHealthRefreshKey((k) => k + 1);
      void load();
    };
    window.addEventListener("pilot:pull-refresh", onPullRefresh);
    return () => window.removeEventListener("pilot:pull-refresh", onPullRefresh);
  }, [load]);

  const handleStop = async (runId: string) => {
    if (stoppingRunId === runId) return;
    setStoppingRunId(runId);
    try {
      await api.stopRun(runId);
      pushToast(t("dashboard.stopSent"), { tone: "info" });
      await Promise.all([refreshStatus(), refreshDevices(), load()]);
    } catch (err) {
      pushToast(t("dashboard.stopFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setStoppingRunId(null);
    }
  };

  const deviceNameMap = useMemo(() => new Map(devices.map((d) => [d.deviceId, d.name])), [devices]);

  const busyCount = useMemo(
    () =>
      devices.filter(
        (d) =>
          Boolean(d.lease) ||
          activeRuns.some((r) => r.targetKind === "device" && r.targetId === d.deviceId),
      ).length,
    [devices, activeRuns],
  );
  const errorCount = useMemo(
    () =>
      devices.filter(
        (d) =>
          d.connectionStatus === "error" &&
          !d.lease &&
          !activeRuns.some((r) => r.targetKind === "device" && r.targetId === d.deviceId),
      ).length,
    [devices, activeRuns],
  );
  const queuedHeadlessRuns = useMemo(
    () => queuedRuns.filter((run) => isHeadlessTarget(run)),
    [queuedRuns],
  );
  const queuedDeviceIds = useMemo(() => {
    const ids: string[] = [];
    for (const run of queuedRuns) {
      if (isHeadlessTarget(run)) continue;
      if (!ids.includes(run.targetId)) {
        ids.push(run.targetId);
      }
    }
    return ids;
  }, [queuedRuns]);
  const activeRunCount = status?.activeRuns.length ?? 0;

  type RecentRow =
    | { kind: "single"; key: string; run: RunSummaryItem }
    | {
        kind: "batch";
        key: string;
        batchId: string;
        label: string;
        targetRun: RunSummaryItem;
        startedAt: number;
        finishedAt?: number;
        total: number;
        successCount: number;
        expiredCount: number;
        blockedCount: number;
        failedCount: number;
        runningCount: number;
        hasFailure: boolean;
      };

  const recentRows = useMemo<RecentRow[]>(() => {
    const rows: RecentRow[] = [];
    const batchIdxMap = new Map<string, number>();
    for (const r of runs) {
      if (r.batchId) {
        const existingIdx = batchIdxMap.get(r.batchId);
        const outcome = r.account?.accountOutcome;
        const isExpired = outcome === "expired";
        const isBlocked = outcome === "blocked";
        const isFailed =
          outcome === "failed" || (!isExpired && !isBlocked && r.status === "failed");
        const isRunning = r.status === "running" || r.status === "queued";
        const isSuccess =
          outcome === "success" ||
          (!isExpired && !isBlocked && !isFailed && r.status === "success");
        if (existingIdx !== undefined) {
          const row = rows[existingIdx];
          if (row && row.kind === "batch") {
            row.total += 1;
            if (isSuccess) row.successCount += 1;
            if (isExpired) row.expiredCount += 1;
            if (isBlocked) row.blockedCount += 1;
            if (isFailed) row.failedCount += 1;
            if (isRunning) row.runningCount += 1;
            if (isExpired || isBlocked || isFailed) {
              row.hasFailure = true;
              row.targetRun = r;
            }
            if (r.startedAt < row.startedAt) row.startedAt = r.startedAt;
            if (
              typeof r.finishedAt === "number" &&
              (row.finishedAt === undefined || r.finishedAt > row.finishedAt)
            ) {
              row.finishedAt = r.finishedAt;
            }
          }
        } else {
          batchIdxMap.set(r.batchId, rows.length);
          rows.push({
            kind: "batch",
            key: `batch:${r.batchId}`,
            batchId: r.batchId,
            label: r.label.replace(/\s*\[[^\]]+\]\s*$/, "").trim() || r.label,
            targetRun: r,
            startedAt: r.startedAt,
            finishedAt: r.finishedAt,
            total: 1,
            successCount: isSuccess ? 1 : 0,
            expiredCount: isExpired ? 1 : 0,
            blockedCount: isBlocked ? 1 : 0,
            failedCount: isFailed ? 1 : 0,
            runningCount: isRunning ? 1 : 0,
            hasFailure: isExpired || isBlocked || isFailed,
          });
        }
      } else {
        rows.push({ kind: "single", key: r.runId, run: r });
      }
    }
    const filtered =
      recentFilter === "failed"
        ? rows.filter((row) =>
            row.kind === "batch" ? row.hasFailure : row.run.status === "failed",
          )
        : rows;
    return filtered.slice(0, 8);
  }, [runs, recentFilter]);

  return (
    <>
      <div className="pl-dashboard-header">
        <PageHeader
          title={t("dashboard.title")}
          subtitle={isHeadlessMode ? t("dashboard.subtitleHeadless") : t("dashboard.subtitle")}
          actions={
            <Button variant="primary" onClick={() => navigate("automation", "installed")}>
              <Play size={14} /> {t("dashboard.startTask")}
            </Button>
          }
        />
      </div>

      <PendingApprovalsSection onPendingItemsChange={handlePendingApprovalsChange} />

      {!loading &&
        !devicesLoading &&
        !quickStartDismissed &&
        ((status?.scripts.count ?? 0) === 0 ||
          ((isHeadlessMode || devices.length === 0) && runs.length === 0 && scheduleCount === 0)) &&
        (() => {
          const scriptCount = status?.scripts.count ?? 0;
          const step1Done = devices.length > 0;
          const step2Done = scriptCount > 0;
          const step3Done = runs.length > 0 || scheduleCount > 0;
          const totalSteps = isHeadlessMode ? 2 : 3;
          const completedSteps =
            (isHeadlessMode ? 0 : step1Done ? 1 : 0) + (step2Done ? 1 : 0) + (step3Done ? 1 : 0);
          const activeStep: 1 | 2 | 3 | null = isHeadlessMode
            ? !step2Done
              ? 2
              : !step3Done
                ? 3
                : null
            : !step1Done
              ? 1
              : !step2Done
                ? 2
                : !step3Done
                  ? 3
                  : null;

          const step1State = step1Done ? "done" : activeStep === 1 ? "active" : "pending";
          const step2State = step2Done ? "done" : activeStep === 2 ? "active" : "pending";
          const step3State = step3Done ? "done" : activeStep === 3 ? "active" : "pending";

          return (
            <Card
              title={
                <span className="pl-row pl-gap-2">
                  <span>{t("dashboard.quickStart")}</span>
                  <span className="pl-onboard-progress tabular">
                    {t("dashboard.quickStartProgress", { done: completedSteps, total: totalSteps })}
                  </span>
                </span>
              }
              action={
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  title={t("common.close")}
                  aria-label={t("common.close")}
                  onClick={dismissQuickStart}
                >
                  <X size={14} />
                </Button>
              }
            >
              <div className={isHeadlessMode ? "pl-grid pl-grid-2" : "pl-grid pl-grid-3"}>
                {!isHeadlessMode && (
                  <div className="pl-onboard-step" data-state={step1State}>
                    <div className="pl-onboard-step-head">
                      <span className="pl-onboard-step-title">
                        <span className="pl-onboard-step-num" aria-hidden="true">
                          {step1Done ? <Check size={12} strokeWidth={2.4} /> : "1"}
                        </span>
                        <span className="truncate">{t("dashboard.step1Title")}</span>
                      </span>
                      <span className="pl-onboard-step-status" data-done={step1Done || undefined}>
                        {step1Done
                          ? t("dashboard.step1Ready", { count: devices.length })
                          : t("dashboard.step1Pending")}
                      </span>
                    </div>
                    <p className="pl-onboard-step-desc">{t("dashboard.step1Desc")}</p>
                    <div className="pl-onboard-step-foot">
                      <Button
                        size="sm"
                        variant={activeStep === 1 ? "primary" : "default"}
                        onClick={() => navigate("devices")}
                      >
                        {t("dashboard.step1Action")}
                      </Button>
                    </div>
                  </div>
                )}

                <div className="pl-onboard-step" data-state={step2State}>
                  <div className="pl-onboard-step-head">
                    <span className="pl-onboard-step-title">
                      <span className="pl-onboard-step-num" aria-hidden="true">
                        {step2Done ? (
                          <Check size={12} strokeWidth={2.4} />
                        ) : isHeadlessMode ? (
                          "1"
                        ) : (
                          "2"
                        )}
                      </span>
                      <span className="truncate">{t("dashboard.step2Title")}</span>
                    </span>
                    <span className="pl-onboard-step-status" data-done={step2Done || undefined}>
                      {step2Done
                        ? t("dashboard.step2Ready", { count: scriptCount })
                        : t("dashboard.step2Pending")}
                    </span>
                  </div>
                  <p className="pl-onboard-step-desc">{t("dashboard.step2Desc")}</p>
                  <div className="pl-onboard-step-foot">
                    <Button
                      size="sm"
                      variant={activeStep === 2 ? "primary" : "default"}
                      onClick={() => navigate("automation", "market")}
                    >
                      {t("dashboard.step2Market")}
                    </Button>
                    <Button size="sm" onClick={() => navigate("automation", "templates")}>
                      {t("dashboard.step2Template")}
                    </Button>
                  </div>
                </div>

                <div className="pl-onboard-step" data-state={step3State}>
                  <div className="pl-onboard-step-head">
                    <span className="pl-onboard-step-title">
                      <span className="pl-onboard-step-num" aria-hidden="true">
                        {step3Done ? (
                          <Check size={12} strokeWidth={2.4} />
                        ) : isHeadlessMode ? (
                          "2"
                        ) : (
                          "3"
                        )}
                      </span>
                      <span className="truncate">{t("dashboard.step3Title")}</span>
                    </span>
                    <span className="pl-onboard-step-status" data-done={step3Done || undefined}>
                      {step3Done ? t("dashboard.step3Ready") : t("dashboard.step3Badge")}
                    </span>
                  </div>
                  <p className="pl-onboard-step-desc">{t("dashboard.step3Desc")}</p>
                  <div className="pl-onboard-step-foot">
                    <Button
                      size="sm"
                      variant={activeStep === 3 ? "primary" : "default"}
                      onClick={() => navigate("automation", "installed")}
                    >
                      {t("dashboard.step3Action")}
                    </Button>
                  </div>
                </div>
              </div>
            </Card>
          );
        })()}

      <div className={isHeadlessMode ? "pl-grid pl-grid-3" : "pl-grid pl-grid-kpi"}>
        {!isHeadlessMode && (
          <button
            type="button"
            className="pl-card pl-kpi-card pl-kpi-card--interactive"
            onClick={() => setTab("devices")}
          >
            <span className="pl-kpi-head">
              <span className="pl-kpi-label">{t("dashboard.kpiDevices")}</span>
              <span className="pl-kpi-icon" data-tone="success">
                <Smartphone size={14} />
              </span>
            </span>
            <span className="pl-kpi-val">{status?.devices.persistedCount ?? devices.length}</span>
            <span className="pl-kpi-foot">
              <span className="pl-kpi-foot-main">
                <Badge tone={busyCount > 0 ? "amber" : "success"} dot pulse={busyCount > 0}>
                  {busyCount > 0
                    ? t("dashboard.kpiDevicesBusy", { count: busyCount })
                    : t("dashboard.kpiDevicesIdle")}
                </Badge>
                {errorCount > 0 && (
                  <Badge tone="danger" dot>
                    {t("dashboard.kpiDevicesError", { count: errorCount })}
                  </Badge>
                )}
              </span>
              <ChevronRight size={14} className="pl-kpi-chevron" aria-hidden="true" />
            </span>
          </button>
        )}

        <button
          type="button"
          className="pl-card pl-kpi-card pl-kpi-card--interactive"
          onClick={() => openMonitor()}
        >
          <span className="pl-kpi-head">
            <span className="pl-kpi-label">{t("dashboard.kpiRunning")}</span>
            <span className="pl-kpi-icon" data-tone="amber">
              <Activity size={14} />
            </span>
          </span>
          <span className="pl-kpi-val">{activeRunCount}</span>
          <span className="pl-kpi-foot">
            <span className="pl-kpi-foot-main">
              {queuedRuns.length > 0 ? (
                <Badge tone="info" dot>
                  {t("dashboard.kpiQueued", { count: queuedRuns.length })}
                </Badge>
              ) : (
                <span className="pl-kpi-link">{t("dashboard.kpiLiveMonitor")}</span>
              )}
            </span>
            <ChevronRight size={14} className="pl-kpi-chevron" aria-hidden="true" />
          </span>
        </button>

        <button
          type="button"
          className="pl-card pl-kpi-card pl-kpi-card--interactive"
          onClick={() => navigate("automation", "installed")}
        >
          <span className="pl-kpi-head">
            <span className="pl-kpi-label">{t("dashboard.kpiScripts")}</span>
            <span className="pl-kpi-icon" data-tone="info">
              <Code2 size={14} />
            </span>
          </span>
          <span className="pl-kpi-val">{status?.scripts.count ?? 0}</span>
          <span className="pl-kpi-foot">
            <span className="pl-kpi-link">{t("dashboard.kpiManageScripts")}</span>
            <ChevronRight size={14} className="pl-kpi-chevron" aria-hidden="true" />
          </span>
        </button>

        <button
          type="button"
          className="pl-card pl-kpi-card pl-kpi-card--interactive"
          onClick={() => setTab("schedules")}
        >
          <span className="pl-kpi-head">
            <span className="pl-kpi-label">{t("dashboard.kpiSchedules")}</span>
            <span className="pl-kpi-icon">
              <CalendarClock size={14} />
            </span>
          </span>
          <span className="pl-kpi-val">{scheduleCount}</span>
          <span className="pl-kpi-foot">
            {nextSchedule ? (
              <span
                className="muted truncate tabular pl-kpi-foot-main pl-text-xs"
                title={t("dashboard.kpiNextSchedule", {
                  time: formatTimeShort(nextSchedule.nextFireAt),
                  label: nextSchedule.label,
                })}
              >
                {t("dashboard.kpiNextSchedule", {
                  time: formatTimeShort(nextSchedule.nextFireAt),
                  label: nextSchedule.label,
                })}
              </span>
            ) : (
              <span className="pl-kpi-link">{t("dashboard.kpiViewSchedules")}</span>
            )}
            <ChevronRight size={14} className="pl-kpi-chevron" aria-hidden="true" />
          </span>
        </button>
      </div>

      <TaskHealthBoard
        refreshKey={healthRefreshKey}
        onInspectRun={(runId) => navigate("history", runId)}
        onOpenEnvPage={() => setTab("env")}
        onNotify={pushToast}
        onAfterRetry={async () => {
          await Promise.all([refreshStatus(), load()]);
        }}
      />

      {status && status.activeRuns.length > 0 && (
        <Card title={t("dashboard.activeRunsTitle", { count: status.activeRuns.length })}>
          <div className="pl-flex-col pl-gap-2">
            {status.activeRuns.map((run) => {
              const headless = isHeadlessTarget(run);
              const isWaitingApproval = waitingApprovalRunIds.has(run.runId);
              return (
                <div key={run.runId} className="pl-active-run-row">
                  <div>
                    <div className="pl-row pl-gap-1-5 pl-flex-wrap">
                      <span className="pl-font-semibold">{run.label}</span>
                      {headless && <Badge tone="info">{t("schedules.headlessBadge")}</Badge>}
                      {isWaitingApproval && (
                        <Badge tone="warn" dot pulse>
                          {t("dashboard.waitingApprovalBadge")}
                        </Badge>
                      )}
                    </div>
                    <div className="muted pl-text-xs">
                      {formatRunTarget(run, deviceNameMap)} · {formatRunKind(run.runKind)} ·{" "}
                      {t("dashboard.startedAt", { time: formatTimeShort(run.startedAt) })}
                    </div>
                  </div>
                  <div className="pl-row">
                    <Button size="sm" variant="default" onClick={() => openMonitor(run.runId)}>
                      <Activity size={12} /> {t("dashboard.kpiLiveMonitor")}
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={stoppingRunId === run.runId}
                      onClick={() => setConfirmStopRun({ runId: run.runId, label: run.label })}
                    >
                      <Square size={12} />{" "}
                      {stoppingRunId === run.runId ? t("common.stopping") : t("common.stop")}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {queuedRuns.length > 0 && (
        <Card title={t("dashboard.queuedRunsTitle", { count: queuedRuns.length })}>
          <div className="pl-flex-col pl-gap-2-5">
            {queuedHeadlessRuns.length > 0 && (
              <div className="pl-flex-col pl-gap-1-5">
                <div className="pl-row pl-gap-1-5">
                  <Badge tone="info">{t("schedules.headlessBadge")}</Badge>
                </div>
                <ExecutionQueuePanel
                  targetId={DEFAULT_HEADLESS_POOL_ID}
                  targetKind="headless"
                  targetName={t("schedules.headlessBadge")}
                  items={queuedHeadlessRuns}
                  compact
                />
              </div>
            )}
            {queuedDeviceIds.map((devId) => {
              const devName = deviceNameMap.get(devId) ?? devId;
              const showHeader =
                queuedDeviceIds.length + (queuedHeadlessRuns.length > 0 ? 1 : 0) > 1;
              return (
                <div key={devId} className="pl-flex-col pl-gap-1-5">
                  {showHeader && <div className="muted pl-text-xs pl-font-semibold">{devName}</div>}
                  <ExecutionQueuePanel
                    targetId={devId}
                    targetKind="device"
                    targetName={devName}
                    compact
                  />
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {!isHeadlessMode && (
        <FleetBatchPanel
          refreshKey={healthRefreshKey}
          devices={devices}
          totalDeviceCount={devices.length}
          devicesLoading={devicesLoading}
          activeRuns={activeRuns}
          queuedRuns={queuedRuns}
          recentRuns={runs}
          onRefresh={async () => {
            await Promise.all([refreshStatus(), refreshDevices(), load()]);
          }}
          onOpenMonitor={(runId) => openMonitor(runId)}
          onOpenDevice={(deviceId) => navigate("devices", deviceId)}
          onOpenRunForDevice={(deviceId) => {
            setActiveDeviceId(deviceId);
            navigate("automation", "installed");
          }}
          onOpenDevicesPage={() => setTab("devices")}
          onOpenScriptsPage={() => navigate("automation", "installed")}
          onNotify={pushToast}
        />
      )}

      <Card
        title={t("dashboard.recentRunsTitle")}
        action={
          <div className="pl-row pl-gap-2 pl-flex-nowrap">
            <fieldset
              className="pl-segmented pl-segmented--compact pl-m-0"
              aria-label={t("dashboard.recentRunsTitle")}
            >
              <button
                type="button"
                aria-pressed={recentFilter === "all"}
                className="pl-segmented-btn"
                data-active={recentFilter === "all" ? "true" : undefined}
                onClick={() => setRecentFilter("all")}
              >
                {t("dashboard.recentFilterAll")}
              </button>
              <button
                type="button"
                aria-pressed={recentFilter === "failed"}
                className="pl-segmented-btn"
                data-active={recentFilter === "failed" ? "true" : undefined}
                onClick={() => setRecentFilter("failed")}
              >
                {t("dashboard.recentFilterFailed")}
              </button>
            </fieldset>
            <Button size="sm" className="pl-hide-mobile" onClick={() => setTab("history")}>
              {t("dashboard.viewAllHistory")}
            </Button>
          </div>
        }
      >
        {loading ? (
          <Skeleton rows={3} />
        ) : loadError && runs.length === 0 ? (
          <ErrorState
            title={t("dashboard.loadFailed")}
            detail={loadError}
            onRetry={() => {
              setLoading(true);
              setLoadError(null);
              void load();
            }}
          />
        ) : recentRows.length === 0 ? (
          <EmptyState
            title={
              recentFilter === "failed" ? t("dashboard.noFailedRuns") : t("dashboard.noRecentRuns")
            }
            action={
              recentFilter === "failed" ? (
                <Button size="sm" onClick={() => setRecentFilter("all")}>
                  {t("common.all")}
                </Button>
              ) : (
                <Button size="sm" variant="primary" onClick={() => navigate("automation")}>
                  {t("nav.automation")}
                </Button>
              )
            }
          />
        ) : (
          <>
            {/* Desktop table view (>= 640px) */}
            <div className="pl-table-wrap pl-recent-run-desktop">
              <table className="pl-table">
                <thead>
                  <tr>
                    <th>{t("dashboard.colTask")}</th>
                    <th>{t("dashboard.colDevice")}</th>
                    <th>{t("dashboard.colKind")}</th>
                    <th>{t("dashboard.colStatus")}</th>
                    <th>{t("dashboard.colDuration")}</th>
                    <th>{t("dashboard.colStartedAt")}</th>
                  </tr>
                </thead>
                <tbody>
                  {recentRows.map((row) => {
                    if (row.kind === "batch") {
                      const dur = row.finishedAt ? row.finishedAt - row.startedAt : undefined;
                      return (
                        <tr
                          key={row.key}
                          tabIndex={0}
                          aria-label={`${row.label} - ${t("dashboard.clickToInspectRun")}`}
                          className="pl-pointer"
                          title={t("dashboard.clickToInspectRun")}
                          onClick={() => navigate("history", row.targetRun.runId)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              navigate("history", row.targetRun.runId);
                            }
                          }}
                        >
                          <td>
                            <span className="pl-row pl-gap-1-5 pl-flex-wrap">
                              <span>{row.label}</span>
                              <Badge tone="neutral">
                                {t("history.batchBadge", { count: row.total })}
                              </Badge>
                            </span>
                          </td>
                          <td>
                            <Badge tone="info">{t("schedules.headlessBadge")}</Badge>
                          </td>
                          <td>{formatRunKind(row.targetRun.runKind)}</td>
                          <td>
                            <span className="pl-row pl-gap-1 pl-flex-wrap">
                              {row.successCount > 0 && (
                                <Badge tone="success">
                                  {t("history.accountOutcomeSuccess", { count: row.successCount })}
                                </Badge>
                              )}
                              {row.expiredCount > 0 && (
                                <Badge tone="danger">
                                  {t("history.accountOutcomeExpired", { count: row.expiredCount })}
                                </Badge>
                              )}
                              {row.blockedCount > 0 && (
                                <Badge tone="warn">
                                  {t("history.accountOutcomeBlocked", { count: row.blockedCount })}
                                </Badge>
                              )}
                              {row.failedCount > 0 && (
                                <Badge tone="danger">
                                  {t("history.accountOutcomeFailed", { count: row.failedCount })}
                                </Badge>
                              )}
                              {row.runningCount > 0 && (
                                <Badge tone="info" dot pulse>
                                  {t("history.accountOutcomeRunning", { count: row.runningCount })}
                                </Badge>
                              )}
                            </span>
                          </td>
                          <td className="tabular muted">{formatDuration(dur)}</td>
                          <td className="tabular muted">{formatTimeShort(row.startedAt)}</td>
                        </tr>
                      );
                    }
                    const r = row.run;
                    const isWaitingApproval =
                      r.status === "running" && waitingApprovalRunIds.has(r.runId);
                    const st = isWaitingApproval
                      ? { tone: "warn" as const, label: t("dashboard.waitingApprovalBadge") }
                      : formatRunStatus(r.status);
                    const dur = r.finishedAt ? r.finishedAt - r.startedAt : undefined;
                    return (
                      <tr
                        key={row.key}
                        tabIndex={0}
                        aria-label={`${r.label} - ${t("dashboard.clickToInspectRun")}`}
                        className="pl-pointer"
                        title={t("dashboard.clickToInspectRun")}
                        onClick={() => navigate("history", r.runId)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            navigate("history", r.runId);
                          }
                        }}
                      >
                        <td>{r.label}</td>
                        <td>
                          {isHeadlessTarget(r) ? (
                            <Badge tone="info">{t("schedules.headlessBadge")}</Badge>
                          ) : (
                            formatRunTarget(r, deviceNameMap)
                          )}
                        </td>
                        <td>{formatRunKind(r.runKind)}</td>
                        <td>
                          <span className="pl-fleet-last-run-status" data-tone={st.tone}>
                            <span className="pl-fleet-last-run-dot" aria-hidden="true" />
                            <span>{st.label}</span>
                          </span>
                        </td>
                        <td className="tabular muted">{formatDuration(dur)}</td>
                        <td className="tabular muted">{formatTimeShort(r.startedAt)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile card list (< 640px) */}
            <div className="pl-recent-run-mobile">
              {recentRows.map((row) => {
                if (row.kind === "batch") {
                  const dur = row.finishedAt ? row.finishedAt - row.startedAt : undefined;
                  return (
                    <button
                      key={row.key}
                      type="button"
                      className="pl-recent-run-card"
                      onClick={() => navigate("history", row.targetRun.runId)}
                    >
                      <div className="pl-between pl-gap-2">
                        <span className="truncate pl-font-semibold pl-text-sm pl-min-w-0">
                          {row.label}
                        </span>
                        <Badge tone="neutral">
                          {t("history.batchBadge", { count: row.total })}
                        </Badge>
                      </div>
                      <div className="pl-row pl-gap-1 pl-flex-wrap">
                        {row.successCount > 0 && (
                          <Badge tone="success">
                            {t("history.accountOutcomeSuccess", { count: row.successCount })}
                          </Badge>
                        )}
                        {row.expiredCount > 0 && (
                          <Badge tone="danger">
                            {t("history.accountOutcomeExpired", { count: row.expiredCount })}
                          </Badge>
                        )}
                        {row.blockedCount > 0 && (
                          <Badge tone="warn">
                            {t("history.accountOutcomeBlocked", { count: row.blockedCount })}
                          </Badge>
                        )}
                        {row.failedCount > 0 && (
                          <Badge tone="danger">
                            {t("history.accountOutcomeFailed", { count: row.failedCount })}
                          </Badge>
                        )}
                      </div>
                      <div className="pl-between muted tabular pl-text-xs">
                        <span>{t("schedules.headlessBadge")}</span>
                        <span>
                          {formatDuration(dur)} · {formatTimeShort(row.startedAt)}
                        </span>
                      </div>
                    </button>
                  );
                }
                const r = row.run;
                const isWaitingApproval =
                  r.status === "running" && waitingApprovalRunIds.has(r.runId);
                const st = isWaitingApproval
                  ? { tone: "warn" as const, label: t("dashboard.waitingApprovalBadge") }
                  : formatRunStatus(r.status);
                const dur = r.finishedAt ? r.finishedAt - r.startedAt : undefined;
                return (
                  <button
                    key={row.key}
                    type="button"
                    className="pl-recent-run-card"
                    onClick={() => navigate("history", r.runId)}
                  >
                    <div className="pl-between pl-gap-2 pl-flex-nowrap">
                      <span className="truncate pl-font-semibold pl-text-sm pl-min-w-0">
                        {r.label}
                      </span>
                      <span className="pl-fleet-last-run-status pl-shrink-0" data-tone={st.tone}>
                        <span className="pl-fleet-last-run-dot" aria-hidden="true" />
                        <span>{st.label}</span>
                      </span>
                    </div>
                    <div className="pl-between muted tabular pl-text-xs pl-flex-nowrap">
                      <span className="truncate">
                        {isHeadlessTarget(r)
                          ? t("schedules.headlessBadge")
                          : formatRunTarget(r, deviceNameMap)}{" "}
                        · {formatRunKind(r.runKind)}
                      </span>
                      <span className="pl-shrink-0">
                        {formatDuration(dur)} · {formatTimeShort(r.startedAt)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </>
        )}
        <button type="button" className="pl-recent-run-more" onClick={() => setTab("history")}>
          <span>{t("dashboard.viewAllHistory")}</span>
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </Card>
      <ConfirmDialog
        open={Boolean(confirmStopRun)}
        title={t("common.confirmStopRunTitle")}
        message={t("common.confirmStopRunMsg", { label: confirmStopRun?.label ?? "" })}
        danger
        confirmLabel={t("common.confirmStopRunBtn")}
        onConfirm={() => {
          const target = confirmStopRun;
          setConfirmStopRun(null);
          if (target) void handleStop(target.runId);
        }}
        onClose={() => setConfirmStopRun(null)}
      />
    </>
  );
}
