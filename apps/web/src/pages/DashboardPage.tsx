import { Activity, CalendarClock, Code2, Play, RefreshCw, Smartphone, Square } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { FleetBatchPanel } from "../components/dashboard/FleetBatchPanel.js";
import { DeviceQueuePanel } from "../components/monitor/DeviceQueuePanel.js";
import { Badge, Button, Card, EmptyState, PageHeader, Skeleton } from "../components/ui/index.js";
import { api } from "../lib/api/client.js";
import type { RunSummaryItem } from "../lib/api/types.js";
import { formatDuration, formatRunKind, formatRunStatus, formatTimeShort } from "../lib/labels.js";
import { useAppStore } from "../lib/store.js";

export function DashboardPage() {
  const {
    status,
    activeRuns,
    queuedRuns,
    devices,
    devicesLoading,
    activeDeviceId,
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

  const load = useCallback(async () => {
    try {
      const [runRes, schedRes] = await Promise.all([
        api.listRuns(30),
        api.listSchedules().catch(() => ({ items: [] })),
      ]);
      setRuns(runRes.items);
      setScheduleCount(schedRes.items.filter((w) => w.enabled).length);
    } catch (err) {
      pushToast("加载概览数据失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleStop = async (runId: string) => {
    try {
      await api.stopRun(runId);
      pushToast("已发送停止信号", { tone: "info" });
      await Promise.all([refreshStatus(), refreshDevices(), load()]);
    } catch (err) {
      pushToast("停止失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const deviceNameMap = useMemo(() => new Map(devices.map((d) => [d.deviceId, d.name])), [devices]);

  const visibleDevices = useMemo(() => {
    if (!activeDeviceId) return devices;
    const hit = devices.filter((d) => d.deviceId === activeDeviceId);
    return hit.length > 0 ? hit : devices;
  }, [activeDeviceId, devices]);

  const busyCount = useMemo(
    () =>
      devices.filter((d) => Boolean(d.lease) || activeRuns.some((r) => r.deviceId === d.deviceId))
        .length,
    [devices, activeRuns],
  );
  const errorCount = useMemo(
    () =>
      devices.filter(
        (d) =>
          d.connectionStatus === "error" &&
          !d.lease &&
          !activeRuns.some((r) => r.deviceId === d.deviceId),
      ).length,
    [devices, activeRuns],
  );
  const queuedDeviceIds = useMemo(() => {
    const ids: string[] = [];
    for (const run of queuedRuns) {
      if (!ids.includes(run.deviceId)) {
        ids.push(run.deviceId);
      }
    }
    return ids;
  }, [queuedRuns]);
  const activeRunCount = status?.activeRuns.length ?? 0;

  return (
    <>
      <PageHeader
        title="概览"
        subtitle="实时掌握设备状态、运行队列与最近执行动态"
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
              <RefreshCw size={14} /> {refreshing ? "刷新中..." : "刷新"}
            </Button>
            <Button variant="primary" onClick={() => navigate("automation", "installed")}>
              <Play size={14} /> 发起任务
            </Button>
          </>
        }
      />

      {!loading &&
        !devicesLoading &&
        (devices.length === 0 || (status?.scripts.count ?? 0) === 0) && (
          <Card title="快速开始">
            <div className="pl-grid pl-grid-3">
              <div className="pl-onboard-step">
                <div className="pl-between">
                  <strong>1. 连接首台设备</strong>
                  <Badge tone={devices.length > 0 ? "success" : "amber"} dot>
                    {devices.length > 0 ? `已就绪 (${devices.length})` : "待配置"}
                  </Badge>
                </div>
                <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
                  扫描局域网 ADB 或添加 iOS 设备，确认实时投屏画面操作正常。
                </p>
                <Button
                  size="sm"
                  variant={devices.length === 0 ? "primary" : "default"}
                  onClick={() => navigate("devices")}
                >
                  前往设备工作台
                </Button>
              </div>

              <div className="pl-onboard-step">
                <div className="pl-between">
                  <strong>2. 安装或导入脚本</strong>
                  <Badge tone={(status?.scripts.count ?? 0) > 0 ? "success" : "amber"} dot>
                    {(status?.scripts.count ?? 0) > 0
                      ? `已安装 ${status?.scripts.count}`
                      : "待导入"}
                  </Badge>
                </div>
                <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
                  订阅脚本市场、上传 ZIP 脚本包，或直接安装入门示例模板试用。
                </p>
                <div className="pl-row">
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => navigate("automation", "market")}
                  >
                    前往脚本市场
                  </Button>
                  <Button size="sm" onClick={() => navigate("automation", "dev")}>
                    试用模板
                  </Button>
                </div>
              </div>

              <div className="pl-onboard-step">
                <div className="pl-between">
                  <strong>3. 立即执行或设定时</strong>
                  <Badge tone="neutral">就绪后触发</Badge>
                </div>
                <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
                  在「自动化」一键运行或批量编排，并在「定时计划」安排每日自动执行。
                </p>
                <Button size="sm" onClick={() => navigate("automation", "installed")}>
                  前往自动化
                </Button>
              </div>
            </div>
          </Card>
        )}

      <div className="pl-grid pl-grid-kpi">
        <Card className="pl-kpi-card">
          <div className="pl-kpi-head">
            <span className="pl-kpi-label">已接入设备</span>
            <span className="pl-kpi-icon" data-tone="success">
              <Smartphone size={14} />
            </span>
          </div>
          <div className="pl-kpi-val">{status?.devices.persistedCount ?? devices.length}</div>
          <div className="pl-kpi-foot">
            <Badge tone={busyCount > 0 ? "amber" : "success"} dot pulse={busyCount > 0}>
              {busyCount > 0 ? `${busyCount} 台工作中` : "全部空闲"}
            </Badge>
            {errorCount > 0 && (
              <Badge tone="danger" dot>
                {errorCount} 台异常
              </Badge>
            )}
          </div>
        </Card>

        <Card className="pl-kpi-card">
          <div className="pl-kpi-head">
            <span className="pl-kpi-label">正在运行</span>
            <span className="pl-kpi-icon" data-tone="amber">
              <Activity size={14} />
            </span>
          </div>
          <div className="pl-kpi-val">{activeRunCount}</div>
          <div className="pl-kpi-foot">
            <Button size="sm" onClick={() => openMonitor()}>
              <Activity size={12} /> 实时监视
            </Button>
            {queuedRuns.length > 0 && (
              <Badge tone="info" dot>
                排队 {queuedRuns.length}
              </Badge>
            )}
          </div>
        </Card>

        <Card className="pl-kpi-card">
          <div className="pl-kpi-head">
            <span className="pl-kpi-label">已安装脚本</span>
            <span className="pl-kpi-icon" data-tone="info">
              <Code2 size={14} />
            </span>
          </div>
          <div className="pl-kpi-val">{status?.scripts.count ?? 0}</div>
          <div className="pl-kpi-foot">
            <Button size="sm" onClick={() => navigate("automation", "installed")}>
              <Code2 size={12} /> 管理脚本
            </Button>
          </div>
        </Card>

        <Card className="pl-kpi-card">
          <div className="pl-kpi-head">
            <span className="pl-kpi-label">定时计划</span>
            <span className="pl-kpi-icon">
              <CalendarClock size={14} />
            </span>
          </div>
          <div className="pl-kpi-val">{scheduleCount}</div>
          <div className="pl-kpi-foot">
            <Button size="sm" onClick={() => setTab("schedules")}>
              <CalendarClock size={12} /> 查看日程
            </Button>
          </div>
        </Card>
      </div>

      {status && status.activeRuns.length > 0 && (
        <Card title={`正在运行 (${status.activeRuns.length})`}>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {status.activeRuns.map((run) => (
              <div key={run.runId} className="pl-active-run-row">
                <div>
                  <div style={{ fontWeight: 600 }}>{run.label}</div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {deviceNameMap.get(run.deviceId) ?? run.deviceId} · {formatRunKind(run.runKind)}{" "}
                    · 始于 {formatTimeShort(run.startedAt)}
                  </div>
                </div>
                <div className="pl-row">
                  <Button size="sm" variant="primary" onClick={() => openMonitor(run.runId)}>
                    <Activity size={12} /> 实时监视
                  </Button>
                  <Button variant="danger" size="sm" onClick={() => void handleStop(run.runId)}>
                    <Square size={12} /> 停止
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {queuedRuns.length > 0 && (
        <Card title={`待执行队列 (${queuedRuns.length})`}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {queuedDeviceIds.map((devId) => {
              const devName = deviceNameMap.get(devId) ?? devId;
              return (
                <div key={devId} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {queuedDeviceIds.length > 1 && (
                    <div className="muted" style={{ fontSize: 12, fontWeight: 600 }}>
                      {devName}
                    </div>
                  )}
                  <DeviceQueuePanel deviceId={devId} deviceName={devName} compact />
                </div>
              );
            })}
          </div>
        </Card>
      )}

      <FleetBatchPanel
        devices={visibleDevices}
        totalDeviceCount={devices.length}
        activeDeviceId={activeDeviceId}
        devicesLoading={devicesLoading}
        activeRuns={activeRuns}
        queuedRuns={queuedRuns}
        recentRuns={runs}
        onRefresh={async () => {
          await Promise.all([refreshStatus(), refreshDevices(), load()]);
        }}
        onClearDeviceFilter={() => setActiveDeviceId("")}
        onOpenMonitor={(runId) => openMonitor(runId)}
        onOpenDevice={(deviceId) => navigate("devices", deviceId)}
        onOpenRunForDevice={(deviceId) => {
          setActiveDeviceId(deviceId);
          navigate("automation", "installed");
        }}
        onOpenDevicesPage={() => setTab("devices")}
        onNotify={pushToast}
      />

      <Card
        title="最近运行记录"
        action={
          <Button size="sm" onClick={() => setTab("history")}>
            查看全部记录
          </Button>
        }
      >
        {loading ? (
          <Skeleton rows={3} />
        ) : runs.length === 0 ? (
          <EmptyState title="暂无历史运行记录" />
        ) : (
          <div className="pl-table-wrap">
            <table className="pl-table">
              <thead>
                <tr>
                  <th>任务名称</th>
                  <th>设备</th>
                  <th>类型</th>
                  <th>状态</th>
                  <th>耗时</th>
                  <th>开始时间</th>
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
                      title="点击查看运行复盘"
                      onClick={() => navigate("history", r.runId)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          navigate("history", r.runId);
                        }
                      }}
                    >
                      <td>{r.label}</td>
                      <td>{deviceNameMap.get(r.deviceId) ?? r.deviceId}</td>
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
