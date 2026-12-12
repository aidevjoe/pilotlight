import { DEFAULT_HEADLESS_POOL_ID } from "@pilot/contracts";
import {
  Activity,
  AlertTriangle,
  CalendarClock,
  Check,
  Code2,
  KeyRound,
  Play,
  RefreshCw,
  Smartphone,
  Square,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { FleetBatchPanel } from "../components/dashboard/FleetBatchPanel.js";
import { ExecutionQueuePanel } from "../components/monitor/ExecutionQueuePanel.js";
import { Badge, Button, Card, EmptyState, PageHeader, Skeleton } from "../components/ui/index.js";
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
  const [scheduleCount, setScheduleCount] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [stoppingRunId, setStoppingRunId] = useState<string | null>(null);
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
      const [runRes, schedRes] = await Promise.all([
        api.listRuns(30),
        api.listSchedules().catch(() => ({ items: [] })),
      ]);
      setRuns(runRes.items);
      setScheduleCount(schedRes.items.filter((w) => w.enabled).length);
    } catch (err) {
      pushToast(t("dashboard.loadFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }, [pushToast, t]);

  useEffect(() => {
    void load();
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
  const expiredEnvCount = status?.env?.expiredCount ?? 0;

  return (
    <>
      <PageHeader
        title={t("dashboard.title")}
        subtitle={isHeadlessMode ? t("dashboard.subtitleHeadless") : t("dashboard.subtitle")}
        actions={
          <>
            <Button
              disabled={refreshing}
              onClick={() => {
                setRefreshing(true);
                void Promise.all([refreshStatus(), refreshDevices(), load()]).finally(() =>
                  setRefreshing(false),
                );
              }}
            >
              <RefreshCw size={14} /> {refreshing ? t("common.refreshing") : t("common.refresh")}
            </Button>
            <Button variant="primary" onClick={() => navigate("automation", "installed")}>
              <Play size={14} /> {t("dashboard.startTask")}
            </Button>
          </>
        }
      />

      {expiredEnvCount > 0 && (
        <Card>
          <div className="pl-between" style={{ flexWrap: "wrap", gap: 10 }}>
            <div className="pl-row" style={{ gap: 8 }}>
              <AlertTriangle size={16} style={{ color: "var(--status-danger)", flexShrink: 0 }} />
              <span style={{ fontSize: 13.5, fontWeight: 500 }}>
                {t("dashboard.envExpiredAlert", { count: expiredEnvCount })}
              </span>
            </div>
            <Button size="sm" variant="danger" onClick={() => setTab("env")}>
              <KeyRound size={12} /> {t("dashboard.envExpiredAction")}
            </Button>
          </div>
        </Card>
      )}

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
                <span className="pl-row" style={{ gap: 8 }}>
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
                    <Button size="sm" onClick={() => navigate("automation", "dev")}>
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
          <Card className="pl-kpi-card">
            <div className="pl-kpi-head">
              <span className="pl-kpi-label">{t("dashboard.kpiDevices")}</span>
              <span className="pl-kpi-icon" data-tone="success">
                <Smartphone size={14} />
              </span>
            </div>
            <div className="pl-kpi-val">{status?.devices.persistedCount ?? devices.length}</div>
            <div className="pl-kpi-foot">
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
            </div>
          </Card>
        )}

        <Card className="pl-kpi-card">
          <div className="pl-kpi-head">
            <span className="pl-kpi-label">{t("dashboard.kpiRunning")}</span>
            <span className="pl-kpi-icon" data-tone="amber">
              <Activity size={14} />
            </span>
          </div>
          <div className="pl-kpi-val">{activeRunCount}</div>
          <div className="pl-kpi-foot">
            <Button size="sm" onClick={() => openMonitor()}>
              <Activity size={12} /> {t("dashboard.kpiLiveMonitor")}
            </Button>
            {queuedRuns.length > 0 && (
              <Badge tone="info" dot>
                {t("dashboard.kpiQueued", { count: queuedRuns.length })}
              </Badge>
            )}
          </div>
        </Card>

        <Card className="pl-kpi-card">
          <div className="pl-kpi-head">
            <span className="pl-kpi-label">{t("dashboard.kpiScripts")}</span>
            <span className="pl-kpi-icon" data-tone="info">
              <Code2 size={14} />
            </span>
          </div>
          <div className="pl-kpi-val">{status?.scripts.count ?? 0}</div>
          <div className="pl-kpi-foot">
            <Button size="sm" onClick={() => navigate("automation", "installed")}>
              <Code2 size={12} /> {t("dashboard.kpiManageScripts")}
            </Button>
          </div>
        </Card>

        <Card className="pl-kpi-card">
          <div className="pl-kpi-head">
            <span className="pl-kpi-label">{t("dashboard.kpiSchedules")}</span>
            <span className="pl-kpi-icon">
              <CalendarClock size={14} />
            </span>
          </div>
          <div className="pl-kpi-val">{scheduleCount}</div>
          <div className="pl-kpi-foot">
            <Button size="sm" onClick={() => setTab("schedules")}>
              <CalendarClock size={12} /> {t("dashboard.kpiViewSchedules")}
            </Button>
          </div>
        </Card>
      </div>

      {status && status.activeRuns.length > 0 && (
        <Card title={t("dashboard.activeRunsTitle", { count: status.activeRuns.length })}>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {status.activeRuns.map((run) => {
              const headless = isHeadlessTarget(run);
              return (
                <div key={run.runId} className="pl-active-run-row">
                  <div>
                    <div className="pl-row" style={{ gap: 6 }}>
                      <span style={{ fontWeight: 600 }}>{run.label}</span>
                      {headless && <Badge tone="info">{t("schedules.headlessBadge")}</Badge>}
                    </div>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {formatRunTarget(run, deviceNameMap)} · {formatRunKind(run.runKind)} ·{" "}
                      {t("dashboard.startedAt", { time: formatTimeShort(run.startedAt) })}
                    </div>
                  </div>
                  <div className="pl-row">
                    <Button size="sm" variant="primary" onClick={() => openMonitor(run.runId)}>
                      <Activity size={12} /> {t("dashboard.kpiLiveMonitor")}
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={stoppingRunId === run.runId}
                      onClick={() => void handleStop(run.runId)}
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
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {queuedHeadlessRuns.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <div className="pl-row" style={{ gap: 6 }}>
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
                <div key={devId} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {showHeader && (
                    <div className="muted" style={{ fontSize: 12, fontWeight: 600 }}>
                      {devName}
                    </div>
                  )}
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
          <Button size="sm" onClick={() => setTab("history")}>
            {t("dashboard.viewAllHistory")}
          </Button>
        }
      >
        {loading ? (
          <Skeleton rows={3} />
        ) : runs.length === 0 ? (
          <EmptyState title={t("dashboard.noRecentRuns")} />
        ) : (
          <div className="pl-table-wrap">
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
                {runs.slice(0, 8).map((r) => {
                  const st = formatRunStatus(r.status);
                  const dur = r.finishedAt ? r.finishedAt - r.startedAt : undefined;
                  return (
                    <tr
                      key={r.runId}
                      tabIndex={0}
                      style={{ cursor: "pointer" }}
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
                        <Badge tone={st.tone} dot pulse={r.status === "running"}>
                          {st.label}
                        </Badge>
                      </td>
                      <td className="tabular muted">{formatDuration(dur)}</td>
                      <td className="tabular muted">{formatTimeShort(r.startedAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
