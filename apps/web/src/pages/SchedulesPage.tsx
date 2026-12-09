import type { PatrolEntryState, ScheduleWindow } from "@pilot/contracts";
import { CalendarClock, Edit3, Play, Plus, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Badge,
  Button,
  Card,
  CollapsibleSection,
  ConfirmDialog,
  EmptyState,
  FilterChip,
  Modal,
  PageHeader,
  Skeleton,
  SortableChips,
  ToggleSwitch,
} from "../components/ui/index.js";
import {
  type SchedulePreviewItem,
  type ScriptListItem,
  type ScriptPlatformItem,
  type ScriptTaskKindItem,
  api,
} from "../lib/api/client.js";
import type { FleetDeviceItem } from "../lib/api/types.js";
import { formatPatrolState, formatPlatform } from "../lib/labels.js";
import { useAppStore } from "../lib/store.js";

function formatPlatformTag(platforms?: ScriptPlatformItem[]): string {
  if (!platforms || platforms.length === 0) return "";
  return ` [${platforms.map((p) => formatPlatform(p)).join("/")}]`;
}

function makeDefaultDraft(
  devices: FleetDeviceItem[],
  availableTargetOptions: Array<{ id: string; label: string }>,
  preset?: { steps?: string[]; deviceId?: string; deviceIds?: string[] },
): ScheduleWindow {
  const defaultDevices =
    preset?.deviceIds && preset.deviceIds.length > 0
      ? preset.deviceIds
      : preset?.deviceId
        ? [preset.deviceId]
        : devices.filter((d) => d.enabled).map((d) => d.deviceId);
  return {
    id: `win-${Date.now().toString(36)}`,
    label: "每日自动任务",
    enabled: true,
    time: "09:00",
    jitter: {
      enabled: true,
      mode: "offset",
      windowStart: "00:00",
      windowEnd: "00:10",
      offsetMin: 0,
      offsetMax: 300,
      granularity: "second",
      deviceStagger: true,
      staggerSeconds: 60,
    },
    overlap: "skip",
    catchup: true,
    catchupWindowSeconds: 1800,
    taskTimeoutSeconds: 1800,
    retryLimit: 1,
    retryDelaySeconds: 30,
    steps:
      preset?.steps && preset.steps.length > 0
        ? preset.steps
        : availableTargetOptions.slice(0, 3).map((o) => o.id),
    devices: defaultDevices,
    taskKinds: [],
  };
}

function formatRemaining(nextRunAt?: number): string {
  if (!nextRunAt || nextRunAt <= 0) return "已就绪";
  const diffSec = Math.round((nextRunAt - Date.now()) / 1000);
  if (diffSec <= 0) return "已到期（待巡检）";
  const timeStr = new Date(nextRunAt).toLocaleTimeString("zh-CN", { hour12: false });
  if (diffSec < 60) return `还剩 ${diffSec}s (${timeStr})`;
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `还剩 ${mins} 分钟 (${timeStr})`;
  const hours = (mins / 60).toFixed(1);
  return `还剩 ${hours} 小时 (${timeStr})`;
}

export function SchedulesPage() {
  const {
    devices,
    activeDeviceId,
    setActiveDeviceId,
    scheduleDraftSteps,
    clearScheduleDraftSteps,
    pushToast,
    notifyRunStarted,
    refreshStatus,
  } = useAppStore();

  const [windows, setWindows] = useState<ScheduleWindow[]>([]);
  const [preview, setPreview] = useState<SchedulePreviewItem[]>([]);
  const [patrols, setPatrols] = useState<PatrolEntryState[]>([]);
  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [loading, setLoading] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingWindow, setEditingWindow] = useState(false);
  const [draft, setDraft] = useState<ScheduleWindow | null>(null);
  const [confirmDeleteWindow, setConfirmDeleteWindow] = useState<ScheduleWindow | null>(null);
  const [confirmResetTarget, setConfirmResetTarget] = useState<{
    deviceId: string;
    label: string;
  } | null>(null);

  const load = useCallback(async () => {
    try {
      const [wRes, pRes, patRes, sRes] = await Promise.all([
        api.listSchedules(),
        api.previewSchedules(),
        api.listPatrols(),
        api.listScripts(),
      ]);
      setWindows(wRes.items);
      setPreview(pRes.items);
      setPatrols(patRes.items);
      setScripts(sRes.items);
    } catch (err) {
      pushToast("加载定时计划失败", { tone: "danger", detail: String(err) });
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const deviceNameMap = useMemo(() => new Map(devices.map((d) => [d.deviceId, d.name])), [devices]);

  const availableTargetOptions = useMemo(() => {
    const list: Array<{
      id: string;
      label: string;
      platforms?: ScriptPlatformItem[];
      taskKinds?: ScriptTaskKindItem[];
    }> = [];
    for (const sc of scripts) {
      if (!sc.enabled) continue;
      if (sc.entries && sc.entries.length > 0) {
        for (const entry of sc.entries) {
          if (entry.enabled) {
            list.push({
              id: `script:${sc.scriptId}:${entry.id}`,
              label: `${sc.name} · ${entry.name}`,
              platforms: entry.platforms ?? sc.platforms,
              taskKinds: entry.taskKinds ?? sc.taskKinds,
            });
          }
        }
      } else {
        list.push({
          id: `script:${sc.scriptId}`,
          label: sc.name,
          platforms: sc.platforms,
          taskKinds: sc.taskKinds,
        });
      }
    }
    return list;
  }, [scripts]);

  // 接收来自「自动化」页批量勾选栏传入的「存为定时计划」草稿
  useEffect(() => {
    if (!scheduleDraftSteps || loading) return;
    const next = makeDefaultDraft(devices, availableTargetOptions, scheduleDraftSteps);
    setEditingWindow(false);
    setDraft(next);
    setModalOpen(true);
    clearScheduleDraftSteps();
  }, [scheduleDraftSteps, loading, devices, availableTargetOptions, clearScheduleDraftSteps]);

  const targetOptionMap = useMemo(
    () => new Map(availableTargetOptions.map((opt) => [opt.id, opt])),
    [availableTargetOptions],
  );

  const targetLabelMap = useMemo(
    () => new Map(availableTargetOptions.map((opt) => [opt.id, opt.label])),
    [availableTargetOptions],
  );

  const availableTaskKinds = useMemo<ScriptTaskKindItem[]>(() => {
    const selectedSteps = draft?.steps ?? [];
    const kindMap = new Map<string, string>();
    for (const stepId of selectedSteps) {
      const opt = targetOptionMap.get(stepId);
      for (const tk of opt?.taskKinds ?? []) {
        if (!kindMap.has(tk.id)) {
          kindMap.set(tk.id, tk.label);
        }
      }
    }
    for (const selectedId of draft?.taskKinds ?? []) {
      if (!kindMap.has(selectedId)) {
        kindMap.set(selectedId, selectedId);
      }
    }
    return Array.from(kindMap.entries()).map(([id, label]) => ({ id, label }));
  }, [draft?.steps, draft?.taskKinds, targetOptionMap]);

  const openNew = () => {
    const next = makeDefaultDraft(devices, availableTargetOptions, {
      deviceId: activeDeviceId || undefined,
    });
    setEditingWindow(false);
    setDraft(next);
    setModalOpen(true);
  };

  const openEdit = (w: ScheduleWindow) => {
    setEditingWindow(true);
    setDraft(structuredClone(w));
    setModalOpen(true);
  };

  const toggleDraftStep = (stepId: string) => {
    if (!draft) return;
    const exists = draft.steps.includes(stepId);
    setDraft({
      ...draft,
      steps: exists ? draft.steps.filter((s) => s !== stepId) : [...draft.steps, stepId],
    });
  };

  const reorderDraftStep = (fromIndex: number, toIndex: number) => {
    if (!draft) return;
    if (
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= draft.steps.length ||
      toIndex >= draft.steps.length ||
      fromIndex === toIndex
    ) {
      return;
    }
    const next = [...draft.steps];
    const [moved] = next.splice(fromIndex, 1);
    if (!moved) return;
    next.splice(toIndex, 0, moved);
    setDraft({ ...draft, steps: next });
  };

  const toggleDraftDevice = (deviceId: string) => {
    if (!draft) return;
    const exists = draft.devices.includes(deviceId);
    setDraft({
      ...draft,
      devices: exists ? draft.devices.filter((d) => d !== deviceId) : [...draft.devices, deviceId],
    });
  };

  const toggleDraftTaskKind = (kind: string) => {
    if (!draft) return;
    const exists = draft.taskKinds.includes(kind);
    setDraft({
      ...draft,
      taskKinds: exists ? draft.taskKinds.filter((k) => k !== kind) : [...draft.taskKinds, kind],
    });
  };

  const saveWindow = async () => {
    if (!draft) return;
    if (devices.length > 0 && draft.devices.length === 0) {
      pushToast("请至少选择一台执行设备", { tone: "danger" });
      return;
    }
    if (draft.steps.length === 0) {
      pushToast("请至少选择一个执行脚本", { tone: "danger" });
      return;
    }
    const cleanTime = draft.time.trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(cleanTime)) {
      pushToast("执行时间格式需为 HH:MM（如 09:00）", { tone: "danger" });
      return;
    }
    try {
      const win: ScheduleWindow = {
        ...draft,
        id: draft.id.trim(),
        label: draft.label.trim() || draft.id.trim(),
        time: cleanTime,
      };
      await api.saveSchedule(win);
      pushToast("定时计划已保存", { tone: "success" });
      setModalOpen(false);
      await load();
    } catch (err) {
      pushToast("保存失败", { tone: "danger", detail: String(err) });
    }
  };

  const previewByWindowId = useMemo(
    () => new Map(preview.map((item) => [item.windowId, item])),
    [preview],
  );

  const toggleWindowEnabled = async (w: ScheduleWindow, next: boolean) => {
    try {
      await api.saveSchedule({ ...w, enabled: next });
      pushToast(next ? `已启用计划「${w.label}」` : `已停用计划「${w.label}」`, { tone: "info" });
      await load();
    } catch (err) {
      pushToast("更新计划状态失败", { tone: "danger", detail: String(err) });
    }
  };

  const visiblePatrols = useMemo(() => {
    if (!activeDeviceId) return patrols;
    return patrols.filter((p) => p.deviceId === activeDeviceId);
  }, [activeDeviceId, patrols]);

  return (
    <>
      <PageHeader
        title="定时计划与冷却任务"
        subtitle="配置每日定时队列，追踪自动冷却脚本的下次执行时间"
        actions={
          <>
            {activeDeviceId && (
              <Button onClick={() => setActiveDeviceId("")}>
                按「{deviceNameMap.get(activeDeviceId) ?? activeDeviceId}」筛选 · 显示全部
              </Button>
            )}
            <Button variant="primary" onClick={openNew}>
              <Plus size={14} /> 新建定时计划
            </Button>
          </>
        }
      />

      {loading ? (
        <Card>
          <Skeleton rows={4} />
        </Card>
      ) : (
        <Card
          title={
            <span className="pl-row">
              <CalendarClock size={16} /> 每日定时计划 ({windows.length})
            </span>
          }
        >
          {windows.length === 0 ? (
            <EmptyState
              title="暂无定时计划"
              detail="点击右上角「新建定时计划」，或在「自动化」页勾选脚本后点击「存为定时计划」。"
            />
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {windows.map((w) => {
                const pv = previewByWindowId.get(w.id);
                const perDev = pv
                  ? activeDeviceId
                    ? pv.perDevice.filter((pd) => pd.deviceId === activeDeviceId)
                    : pv.perDevice
                  : [];
                return (
                  <div
                    key={w.id}
                    style={{
                      padding: 12,
                      borderRadius: 10,
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div className="pl-between" style={{ flexWrap: "wrap", gap: 8 }}>
                      <div className="pl-row" style={{ flexWrap: "wrap" }}>
                        <strong>{w.label}</strong>
                        <Badge tone="amber">{w.time}</Badge>
                        {!w.enabled && <Badge tone="warn">已停用</Badge>}
                      </div>
                      <div className="pl-row">
                        <ToggleSwitch
                          checked={w.enabled}
                          ariaLabel={
                            w.enabled ? `停用定时计划 ${w.label}` : `启用定时计划 ${w.label}`
                          }
                          onChange={(next) => void toggleWindowEnabled(w, next)}
                        />
                        <Button size="sm" onClick={() => openEdit(w)}>
                          <Edit3 size={12} /> 编辑
                        </Button>
                        <Button
                          size="sm"
                          onClick={() =>
                            void api
                              .triggerSchedule(w.id)
                              .then((res) => {
                                const payload = res as {
                                  item?: { runId?: string };
                                  items?: Array<{ runId?: string }>;
                                  errors?: Array<{ deviceId: string; error: string }>;
                                } | null;
                                const count = payload?.items?.length ?? (payload?.item ? 1 : 0);
                                if (count > 1) {
                                  pushToast(`已同时在 ${count} 台设备触发「${w.label}」`, {
                                    tone: "success",
                                    detail:
                                      payload?.errors && payload.errors.length > 0
                                        ? `${payload.errors.length} 台跳过: ${payload.errors.map((e) => e.deviceId).join("、")}`
                                        : undefined,
                                  });
                                } else {
                                  notifyRunStarted(
                                    `已立即执行「${w.label}」`,
                                    payload?.item?.runId,
                                  );
                                }
                                return refreshStatus();
                              })
                              .catch((e) =>
                                pushToast("触发失败", { tone: "danger", detail: String(e) }),
                              )
                          }
                        >
                          <Play size={12} /> 立即执行
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          aria-label="删除定时计划"
                          onClick={() => setConfirmDeleteWindow(w)}
                        >
                          <Trash2 size={12} />
                        </Button>
                      </div>
                    </div>
                    <div className="muted" style={{ fontSize: 12.5, marginTop: 6 }}>
                      任务：{w.steps.map((s) => targetLabelMap.get(s) ?? s).join(" → ") || "无"}
                    </div>
                    <div
                      className="pl-between muted"
                      style={{ fontSize: 11.5, marginTop: 4, gap: 8 }}
                    >
                      <span>
                        设备：
                        {w.devices.length > 0
                          ? w.devices.map((id) => deviceNameMap.get(id) ?? id).join("、")
                          : "全部启用设备"}
                        {w.jitter.enabled ? " · 防撞随机抖动" : " · 固定准点触发"}
                      </span>
                      {w.enabled && perDev.length > 0 && (
                        <span className="tabular">
                          下次触发：
                          {perDev
                            .slice(0, 2)
                            .map(
                              (pd) =>
                                `${perDev.length > 1 ? `${deviceNameMap.get(pd.deviceId) ?? pd.deviceId} ` : ""}${new Date(pd.nextFireAt).toLocaleString("zh-CN", { hour12: false })}`,
                            )
                            .join(" / ")}
                          {perDev.length > 2 ? ` 等 ${perDev.length} 台` : ""}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      <Card
        title="自动冷却与周期复跑任务"
        action={
          devices[0] ? (
            <Button
              size="sm"
              onClick={() => {
                const targetId = activeDeviceId || devices[0]?.deviceId;
                if (!targetId) return;
                const devLabel = deviceNameMap.get(targetId) ?? targetId;
                setConfirmResetTarget({ deviceId: targetId, label: devLabel });
              }}
            >
              <RotateCcw size={13} /> 重置「
              {deviceNameMap.get(activeDeviceId || devices[0]?.deviceId || "") ?? "设备"}」冷却
            </Button>
          ) : undefined
        }
      >
        {visiblePatrols.length === 0 ? (
          <EmptyState
            title="暂无冷却中的任务"
            detail="支持动态冷却的脚本运行完成后，会自动记录倒计时并按点唤醒复跑。"
          />
        ) : (
          <div className="pl-table-wrap">
            <table className="pl-table">
              <thead>
                <tr>
                  <th>设备</th>
                  <th>任务名称</th>
                  <th>状态</th>
                  <th>状态说明</th>
                  <th>下次执行</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {visiblePatrols.map((p) => {
                  const displayName = targetLabelMap.get(p.activityId);
                  const st = formatPatrolState(p.state);
                  return (
                    <tr key={`${p.deviceId}-${p.activityId}`}>
                      <td>{deviceNameMap.get(p.deviceId) ?? p.deviceId}</td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{displayName ?? p.activityId}</div>
                        {displayName && (
                          <div className="mono muted" style={{ fontSize: 11.5 }}>
                            {p.activityId}
                          </div>
                        )}
                      </td>
                      <td>
                        <Badge tone={st.tone}>{st.label}</Badge>
                      </td>
                      <td>{p.reason}</td>
                      <td className="tabular muted">{formatRemaining(p.nextRunAt)}</td>
                      <td>
                        <div className="pl-row">
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() =>
                              void api
                                .startPatrol({ deviceId: p.deviceId, activityIds: [p.activityId] })
                                .then((res) => {
                                  notifyRunStarted(
                                    `已触发复跑 ${displayName ?? p.activityId}`,
                                    res.item?.runId,
                                    deviceNameMap.get(p.deviceId) ?? p.deviceId,
                                  );
                                  return refreshStatus();
                                })
                                .catch((e) =>
                                  pushToast("复跑失败", { tone: "danger", detail: String(e) }),
                                )
                            }
                          >
                            <RefreshCw size={12} /> 立即执行
                          </Button>
                          <Button
                            size="sm"
                            onClick={() =>
                              void api
                                .resetPatrols(p.deviceId, p.activityId)
                                .then(() => {
                                  pushToast(`已重置「${displayName ?? p.activityId}」冷却状态`, {
                                    tone: "info",
                                  });
                                  return load();
                                })
                                .catch((e) =>
                                  pushToast("重置冷却失败", { tone: "danger", detail: String(e) }),
                                )
                            }
                          >
                            重置
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={modalOpen}
        title={editingWindow ? `编辑定时计划 · ${draft?.label ?? ""}` : "新建定时计划"}
        onClose={() => setModalOpen(false)}
        footer={
          <>
            <Button onClick={() => setModalOpen(false)}>取消</Button>
            <Button variant="primary" onClick={() => void saveWindow()}>
              保存计划
            </Button>
          </>
        }
      >
        {draft && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="pl-grid pl-grid-2">
              <label className="pl-field">
                <span className="pl-label">计划名称</span>
                <input
                  className="pl-input"
                  value={draft.label}
                  onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                  placeholder="例如：早间签到"
                />
              </label>
              <label className="pl-field">
                <span className="pl-label">每天执行时间 (HH:MM)</span>
                <input
                  type="time"
                  className="pl-input mono"
                  value={draft.time}
                  onChange={(e) => setDraft({ ...draft, time: e.target.value })}
                />
              </label>
            </div>

            <div className="pl-between">
              <span style={{ fontSize: 13.5, fontWeight: 500 }}>启用此定时计划</span>
              <ToggleSwitch
                checked={draft.enabled}
                ariaLabel="启用此定时计划"
                onChange={(next) => setDraft({ ...draft, enabled: next })}
              />
            </div>

            {devices.length > 0 && (
              <div className="pl-field">
                <span className="pl-label">执行设备（必选，可多选）</span>
                <div className="pl-row" style={{ flexWrap: "wrap" }}>
                  {devices.map((dev) => (
                    <FilterChip
                      key={dev.deviceId}
                      active={draft.devices.includes(dev.deviceId)}
                      onClick={() => toggleDraftDevice(dev.deviceId)}
                    >
                      {dev.name} ({formatPlatform(dev.platform)})
                    </FilterChip>
                  ))}
                </div>
              </div>
            )}

            <div className="pl-field">
              <span className="pl-label">选择执行的脚本任务 ({draft.steps.length})</span>
              {availableTargetOptions.length === 0 ? (
                <div className="muted" style={{ fontSize: 12.5 }}>
                  尚未安装可用脚本，请先在「自动化」中安装脚本。
                </div>
              ) : (
                <div className="pl-row" style={{ flexWrap: "wrap" }}>
                  {availableTargetOptions.map((opt) => (
                    <FilterChip
                      key={opt.id}
                      active={draft.steps.includes(opt.id)}
                      onClick={() => toggleDraftStep(opt.id)}
                    >
                      {opt.label}
                      {formatPlatformTag(opt.platforms)}
                    </FilterChip>
                  ))}
                </div>
              )}

              {draft.steps.length > 0 && (
                <div style={{ marginTop: 8 }}>
                  <SortableChips
                    items={draft.steps.map((stepId) => ({
                      id: stepId,
                      label: targetLabelMap.get(stepId) ?? stepId,
                    }))}
                    onReorder={reorderDraftStep}
                    onRemove={toggleDraftStep}
                  />
                </div>
              )}
            </div>

            <CollapsibleSection
              title="高级调度策略"
              subtitle="随机防撞抖动、多设备错峰、失败重试与超时"
              defaultOpen={false}
            >
              <label className="pl-field">
                <span className="pl-label">计划标识 ID</span>
                <input
                  className="pl-input mono"
                  disabled={editingWindow}
                  value={draft.id}
                  onChange={(e) => setDraft({ ...draft, id: e.target.value })}
                />
              </label>

              <div className="pl-grid pl-grid-3">
                <label className="pl-field">
                  <span className="pl-label">随机时间抖动</span>
                  <select
                    className="pl-select"
                    value={draft.jitter.enabled ? draft.jitter.mode : "off"}
                    onChange={(e) => {
                      const mode = e.target.value;
                      if (mode === "off") {
                        setDraft({
                          ...draft,
                          jitter: { ...draft.jitter, enabled: false, mode: "off" },
                        });
                      } else {
                        setDraft({
                          ...draft,
                          jitter: {
                            ...draft.jitter,
                            enabled: true,
                            mode: mode as ScheduleWindow["jitter"]["mode"],
                          },
                        });
                      }
                    }}
                  >
                    <option value="offset">按偏移秒数随机</option>
                    <option value="window">按时间段随机</option>
                    <option value="off">准点触发不随机</option>
                  </select>
                </label>
                {draft.jitter.enabled && draft.jitter.mode === "offset" && (
                  <>
                    <label className="pl-field">
                      <span className="pl-label">最小偏移 (秒)</span>
                      <input
                        type="number"
                        className="pl-input mono"
                        value={draft.jitter.offsetMin}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            jitter: { ...draft.jitter, offsetMin: Number(e.target.value) || 0 },
                          })
                        }
                      />
                    </label>
                    <label className="pl-field">
                      <span className="pl-label">最大偏移 (秒)</span>
                      <input
                        type="number"
                        className="pl-input mono"
                        value={draft.jitter.offsetMax}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            jitter: { ...draft.jitter, offsetMax: Number(e.target.value) || 0 },
                          })
                        }
                      />
                    </label>
                  </>
                )}
                {draft.jitter.enabled && draft.jitter.mode === "window" && (
                  <>
                    <label className="pl-field">
                      <span className="pl-label">时间段起点</span>
                      <input
                        type="time"
                        className="pl-input mono"
                        value={draft.jitter.windowStart}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            jitter: { ...draft.jitter, windowStart: e.target.value },
                          })
                        }
                      />
                    </label>
                    <label className="pl-field">
                      <span className="pl-label">时间段终点</span>
                      <input
                        type="time"
                        className="pl-input mono"
                        value={draft.jitter.windowEnd}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            jitter: { ...draft.jitter, windowEnd: e.target.value },
                          })
                        }
                      />
                    </label>
                  </>
                )}
                <label className="pl-field">
                  <span className="pl-label">多设备错峰 (秒)</span>
                  <input
                    type="number"
                    className="pl-input mono"
                    value={draft.jitter.staggerSeconds}
                    onChange={(e) => {
                      const sec = Math.max(0, Number(e.target.value) || 0);
                      setDraft({
                        ...draft,
                        jitter: {
                          ...draft.jitter,
                          deviceStagger: sec > 0,
                          staggerSeconds: sec,
                        },
                      });
                    }}
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">设备忙碌时处理</span>
                  <select
                    className="pl-select"
                    value={draft.overlap}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        overlap: e.target.value as ScheduleWindow["overlap"],
                      })
                    }
                  >
                    <option value="skip">跳过本次</option>
                    <option value="queue">等待空闲后排队</option>
                  </select>
                </label>
                <label className="pl-field">
                  <span className="pl-label">超时上限 (秒，0=自动)</span>
                  <input
                    type="number"
                    className="pl-input mono"
                    value={draft.taskTimeoutSeconds}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        taskTimeoutSeconds: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">失败重试次数</span>
                  <input
                    type="number"
                    className="pl-input mono"
                    min={0}
                    max={10}
                    value={draft.retryLimit}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        retryLimit: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                  />
                </label>
              </div>

              <div className="pl-between">
                <span style={{ fontSize: 13 }}>
                  允许开机补跑（错过触发点后 {draft.catchupWindowSeconds} 秒内自动补发）
                </span>
                <ToggleSwitch
                  checked={draft.catchup}
                  ariaLabel="允许开机补跑"
                  onChange={(next) => setDraft({ ...draft, catchup: next })}
                />
              </div>

              {availableTaskKinds.length > 0 && (
                <div className="pl-field">
                  <span className="pl-label">仅执行指定子任务类型（全不选 = 全部执行）</span>
                  <div className="pl-row" style={{ flexWrap: "wrap" }}>
                    {availableTaskKinds.map((tk) => (
                      <FilterChip
                        key={tk.id}
                        active={draft.taskKinds.includes(tk.id)}
                        onClick={() => toggleDraftTaskKind(tk.id)}
                      >
                        {tk.label}
                      </FilterChip>
                    ))}
                  </div>
                </div>
              )}
            </CollapsibleSection>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(confirmDeleteWindow)}
        title={`删除定时计划「${confirmDeleteWindow?.label ?? ""}」？`}
        message="删除后该计划将不再自动触发，此操作不可撤销。"
        danger
        confirmLabel="确认删除"
        onConfirm={() => {
          const target = confirmDeleteWindow;
          if (!target) return;
          void api
            .deleteSchedule(target.id)
            .then(() => {
              pushToast(`已删除定时计划「${target.label}」`, { tone: "info" });
              return load();
            })
            .catch((err) =>
              pushToast("删除定时计划失败", {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            );
        }}
        onClose={() => setConfirmDeleteWindow(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmResetTarget)}
        title={`重置「${confirmResetTarget?.label ?? ""}」全部冷却任务？`}
        message="重置后该设备上所有等待中的冷却脚本将立刻进入可调度状态。"
        confirmLabel="确认重置"
        onConfirm={() => {
          const target = confirmResetTarget;
          if (!target) return;
          void api
            .resetPatrols(target.deviceId)
            .then(() => {
              pushToast(`已重置「${target.label}」的冷却状态`, { tone: "info" });
              return load();
            })
            .catch((err) =>
              pushToast("重置冷却状态失败", {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            );
        }}
        onClose={() => setConfirmResetTarget(null)}
      />
    </>
  );
}
