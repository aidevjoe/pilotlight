import type { LogEvent } from "@pilot/contracts";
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
import { formatDuration, formatRunKind, formatRunStatus } from "../lib/labels.js";
import { useAppStore } from "../lib/store.js";

type DrawerTab = "overview" | "replay" | "steps" | "logs";

export function HistoryPage() {
  const { devices, subTab, pushToast, notifyRunStarted, refreshStatus, navigate } = useAppStore();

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
  const [retrying, setRetrying] = useState(false);

  const activeRunId = activeRun?.runId ?? null;

  const deviceNameMap = useMemo(() => new Map(devices.map((d) => [d.deviceId, d.name])), [devices]);

  const loadRuns = useCallback(async () => {
    try {
      const res = await api.listRuns(80, deviceFilter || undefined);
      setRuns(res.items);
    } catch (err) {
      pushToast("加载运行记录失败", { tone: "danger", detail: String(err) });
    } finally {
      setLoading(false);
    }
  }, [deviceFilter, pushToast]);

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
        pushToast("检索日志失败", { tone: "danger", detail: String(err) });
      }
    },
    [activeRunId, grep, includeMachine, levels, pushToast],
  );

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

  const filteredRuns = useMemo(() => {
    const q = runSearch.trim().toLowerCase();
    return runs.filter((r) => {
      if (statusFilter !== "all" && r.status !== statusFilter) return false;
      if (q) {
        const devName = (deviceNameMap.get(r.deviceId) ?? "").toLowerCase();
        if (
          !r.label.toLowerCase().includes(q) &&
          !r.deviceId.toLowerCase().includes(q) &&
          !devName.includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [deviceNameMap, runSearch, runs, statusFilter]);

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
      pushToast("已复制排障日志", { tone: "success" });
    } catch (err) {
      pushToast("复制排障日志失败", { tone: "danger", detail: String(err) });
    }
  };

  const canRerun = Boolean(
    (activeRun?.summary.steps && activeRun.summary.steps.length > 0) || activeRun?.scriptId,
  );

  const handleRerun = async () => {
    if (!activeRun || !canRerun) return;
    setRetrying(true);
    try {
      const steps = activeRun.summary.steps ?? [];
      let submitted:
        | { runId?: string; status?: "running" | "queued"; queuePosition?: number }
        | undefined;
      if (activeRun.runKind === "patrol" && steps.length > 0) {
        const res = await api.startPatrol({
          deviceId: activeRun.deviceId,
          activityIds: steps.map((s) => s.activityId),
        });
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
          throw new Error("该运行记录缺少脚本标识，无法重新执行");
        }
        const res = await api.runScript(scriptId, {
          deviceId: activeRun.deviceId,
          entryId,
        });
        submitted = res.item;
      } else {
        const res = await api.startRun({
          deviceId: activeRun.deviceId,
          steps: steps.map((s) => ({ activityId: s.activityId, label: s.label })),
          label: activeRun.label,
        });
        submitted = res.item;
      }
      setActiveRun(null);
      const isQueued = submitted?.status === "queued";
      notifyRunStarted(
        isQueued ? `已加入队列「${activeRun.label}」` : `已重新执行「${activeRun.label}」`,
        submitted?.runId,
        deviceNameMap.get(activeRun.deviceId) ?? activeRun.deviceId,
        { status: submitted?.status, queuePosition: submitted?.queuePosition },
      );
      await Promise.all([refreshStatus(), loadRuns()]);
    } catch (err) {
      pushToast("重新执行失败", {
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
        title="运行记录"
        subtitle="查看任务步骤耗时、执行结果与完整运行日志"
        actions={
          <>
            <Button onClick={() => void loadRuns()}>
              <RefreshCw size={14} /> 刷新
            </Button>
            <Button variant="danger" onClick={() => setConfirmClearOpen(true)}>
              <Trash2 size={14} /> 清空记录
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
            placeholder="搜索任务名称或设备..."
            value={runSearch}
            onChange={(e) => setRunSearch(e.target.value)}
          />
          <select
            className="pl-select"
            style={{ width: "auto", minWidth: 150 }}
            value={deviceFilter}
            onChange={(e) => setDeviceFilter(e.target.value)}
          >
            <option value="">全部设备</option>
            {devices.map((d) => (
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
            <option value="all">全部状态</option>
            <option value="queued">排队中</option>
            <option value="success">仅成功</option>
            <option value="failed">仅失败</option>
            <option value="stopped">已中止</option>
          </select>
        </div>
      </Card>

      <Card title={`历史记录 (${filteredRuns.length})`}>
        {loading ? (
          <Skeleton rows={4} />
        ) : filteredRuns.length === 0 ? (
          <EmptyState title="暂无符合条件的运行记录" />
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
                  <th>操作</th>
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
                      <td>{deviceNameMap.get(r.deviceId) ?? r.deviceId}</td>
                      <td>{formatRunKind(r.runKind)}</td>
                      <td>
                        <div className="pl-row" style={{ gap: 6 }}>
                          <Badge tone={st.tone}>{st.label}</Badge>
                          {r.summary.hasFailureSnapshot && (
                            <button
                              type="button"
                              className="pl-console-mini-icon"
                              title="查看失败现场回放（截图 + 轨迹）"
                              aria-label="查看失败现场回放"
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
                      <td className="tabular muted">
                        {new Date(r.startedAt).toLocaleString("zh-CN", { hour12: false })}
                      </td>
                      <td>
                        <Button
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            setActiveRun(r);
                            setDrawerTab("overview");
                          }}
                        >
                          查看详情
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
        title={`运行复盘 · ${activeRun?.label ?? ""}`}
        onClose={() => setActiveRun(null)}
      >
        {activeRun && (
          <>
            <div className="pl-between" style={{ flexWrap: "wrap", gap: 8 }}>
              <SegmentedControl<DrawerTab>
                ariaLabel="运行复盘视图"
                value={drawerTab}
                onChange={setDrawerTab}
                options={[
                  { value: "overview", label: "概览" },
                  ...(activeRun.status === "failed" || activeRun.summary.hasFailureSnapshot
                    ? [{ value: "replay" as const, label: "现场回放" }]
                    : []),
                  { value: "steps", label: `步骤 (${activeRun.summary.steps?.length ?? 0})` },
                  { value: "logs", label: `详细日志 (${logs.length})` },
                ]}
              />
              <div className="pl-row">
                <Button
                  size="sm"
                  onClick={() => {
                    const devId = activeRun.deviceId;
                    setActiveRun(null);
                    navigate("devices", devId);
                  }}
                >
                  <Eye size={12} /> 看设备画面
                </Button>
                {canRerun && (
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={retrying}
                    onClick={() => void handleRerun()}
                  >
                    <Play size={12} /> {retrying ? "提交中..." : "重新执行"}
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
                        <strong>已自动捕获失败现场</strong>
                        <span className="muted" style={{ marginLeft: 6 }}>
                          包含失败瞬间截图与最近操作轨迹
                        </span>
                      </div>
                    </div>
                    <Button size="sm" variant="primary" onClick={() => setDrawerTab("replay")}>
                      打开现场回放
                    </Button>
                  </div>
                )}

                <div className="pl-grid pl-grid-2">
                  <div style={{ padding: 10, borderRadius: 8, background: "var(--bg-elevated)" }}>
                    <div className="muted" style={{ fontSize: 12 }}>
                      执行设备
                    </div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {deviceNameMap.get(activeRun.deviceId) ?? activeRun.deviceId}
                    </div>
                  </div>
                  <div style={{ padding: 10, borderRadius: 8, background: "var(--bg-elevated)" }}>
                    <div className="muted" style={{ fontSize: 12 }}>
                      触发类型
                    </div>
                    <div style={{ fontSize: 13 }}>{formatRunKind(activeRun.runKind)}</div>
                  </div>
                  <div style={{ padding: 10, borderRadius: 8, background: "var(--bg-elevated)" }}>
                    <div className="muted" style={{ fontSize: 12 }}>
                      结果 / 耗时
                    </div>
                    <div>
                      <Badge tone={formatRunStatus(activeRun.status).tone}>
                        {formatRunStatus(activeRun.status).label}
                      </Badge>{" "}
                      <span className="tabular">
                        {activeRun.finishedAt
                          ? formatDuration(activeRun.finishedAt - activeRun.startedAt)
                          : activeRun.status === "queued"
                            ? "排队中"
                            : "执行中"}
                      </span>
                    </div>
                  </div>
                  <div style={{ padding: 10, borderRadius: 8, background: "var(--bg-elevated)" }}>
                    <div className="muted" style={{ fontSize: 12 }}>
                      完成 / 失败统计
                    </div>
                    <div className="tabular">
                      成功 {activeRun.summary.completedCount ?? 0} · 失败{" "}
                      {activeRun.summary.failedCount ?? 0}
                    </div>
                  </div>
                </div>

                {activeRun.summary.reason && (
                  <div style={{ padding: 10, borderRadius: 8, background: "var(--bg-elevated)" }}>
                    <strong>结束说明：</strong>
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
                    <strong>异常明细：</strong>
                    <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                      {activeRun.summary.errors.map((errMsg, i) => (
                        <li key={`${i}-${errMsg}`} className="mono" style={{ fontSize: 12 }}>
                          {errMsg}
                        </li>
                      ))}
                    </ul>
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
                  <EmptyState title="暂无步骤明细" detail="请切换「详细日志」查看完整执行记录。" />
                ) : (
                  <div className="pl-table-wrap">
                    <table className="pl-table">
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>脚本步骤</th>
                          <th>状态</th>
                          <th>耗时</th>
                          <th>备注 / 错误</th>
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
                    placeholder="关键字筛选..."
                    value={grep}
                    onChange={(e) => setGrep(e.target.value)}
                  />
                  <select
                    className="pl-select"
                    style={{ width: 140 }}
                    value={levels}
                    onChange={(e) => setLevels(e.target.value)}
                  >
                    <option value="">全部级别</option>
                    <option value="decide,progress">判定与动作</option>
                    <option value="error,warn">仅告警/错误</option>
                    <option value="debug">仅调试日志</option>
                  </select>
                  <Button size="sm" variant="primary" onClick={() => void loadLogs()}>
                    <Search size={13} /> 筛选
                  </Button>
                  <Button size="sm" onClick={() => void copyDiagnosticLogs()}>
                    <ClipboardCopy size={13} /> 复制诊断日志
                  </Button>
                </div>
                <div className="pl-row">
                  <FilterChip active={includeMachine} onClick={() => setIncludeMachine((v) => !v)}>
                    包含界面控件树 / OCR 识别快照
                  </FilterChip>
                </div>

                <LiveLogViewer
                  logs={logs}
                  showDetails={includeMachine}
                  maxHeight="64dvh"
                  ariaLabel="历史运行详细日志"
                  emptyText="该次运行暂无匹配日志"
                />
              </>
            )}
          </>
        )}
      </Drawer>

      <ConfirmDialog
        open={Boolean(confirmClearOpen)}
        title="确认清空运行记录？"
        message="将删除全部历史运行记录与决策日志，此操作不可撤销。"
        danger
        confirmLabel="清空全部"
        onConfirm={() =>
          void api
            .clearRuns()
            .then(() => {
              pushToast("运行记录已清空", { tone: "info" });
              return loadRuns();
            })
            .catch((err) =>
              pushToast("清空运行记录失败", {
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
