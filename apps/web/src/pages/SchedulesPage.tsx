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
import { type TranslateFn, useI18n } from "../lib/i18n/index.js";
import { formatPatrolState, formatPlatform } from "../lib/labels.js";
import { useAppStore } from "../lib/store.js";

function formatPlatformTag(platforms?: ScriptPlatformItem[]): string {
  if (!platforms || platforms.length === 0) return "";
  return ` [${platforms.map((p) => formatPlatform(p)).join("/")}]`;
}

function makeDefaultDraft(
  devices: FleetDeviceItem[],
  availableTargetOptions: Array<{ id: string; label: string }>,
  defaultLabel: string,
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
    label: defaultLabel,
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

function formatRemaining(
  nextRunAt: number | undefined,
  formatTime: (value?: string | number | Date | null) => string,
  t: TranslateFn,
): string {
  if (!nextRunAt || nextRunAt <= 0) return t("schedules.remaining.ready");
  const diffSec = Math.round((nextRunAt - Date.now()) / 1000);
  if (diffSec <= 0) return t("schedules.remaining.due");
  const timeStr = formatTime(nextRunAt);
  if (diffSec < 60) return t("schedules.remaining.sec", { sec: diffSec, time: timeStr });
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return t("schedules.remaining.min", { mins, time: timeStr });
  const hours = (mins / 60).toFixed(1);
  return t("schedules.remaining.hour", { hours, time: timeStr });
}

export function SchedulesPage() {
  const { t, formatDateTime, formatTime } = useI18n();
  const {
    devices,
    activeDeviceId,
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
  const [savingWindow, setSavingWindow] = useState(false);
  const [busyActionKey, setBusyActionKey] = useState<string | null>(null);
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
      pushToast(t("schedules.loadFailed"), { tone: "danger", detail: String(err) });
    } finally {
      setLoading(false);
    }
  }, [pushToast, t]);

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
    const next = makeDefaultDraft(
      devices,
      availableTargetOptions,
      t("schedules.defaultLabel"),
      scheduleDraftSteps,
    );
    setEditingWindow(false);
    setDraft(next);
    setModalOpen(true);
    clearScheduleDraftSteps();
  }, [scheduleDraftSteps, loading, devices, availableTargetOptions, clearScheduleDraftSteps, t]);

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
    const next = makeDefaultDraft(devices, availableTargetOptions, t("schedules.defaultLabel"), {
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
    if (!draft || savingWindow) return;
    if (devices.length > 0 && draft.devices.length === 0) {
      pushToast(t("schedules.errNoDevice"), { tone: "danger" });
      return;
    }
    if (draft.steps.length === 0) {
      pushToast(t("schedules.errNoSteps"), { tone: "danger" });
      return;
    }
    const cleanTime = draft.time.trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(cleanTime)) {
      pushToast(t("schedules.errTimeFormat"), { tone: "danger" });
      return;
    }
    setSavingWindow(true);
    try {
      const win: ScheduleWindow = {
        ...draft,
        id: draft.id.trim(),
        label: draft.label.trim() || draft.id.trim(),
        time: cleanTime,
      };
      await api.saveSchedule(win);
      pushToast(t("schedules.savedToast"), { tone: "success" });
      setModalOpen(false);
      await load();
    } catch (err) {
      pushToast(t("schedules.saveFailed"), { tone: "danger", detail: String(err) });
    } finally {
      setSavingWindow(false);
    }
  };

  const previewByWindowId = useMemo(
    () => new Map(preview.map((item) => [item.windowId, item])),
    [preview],
  );

  const toggleWindowEnabled = async (w: ScheduleWindow, next: boolean) => {
    try {
      await api.saveSchedule({ ...w, enabled: next });
      pushToast(
        next
          ? t("schedules.enabledToast", { label: w.label })
          : t("schedules.disabledToast", { label: w.label }),
        { tone: "info" },
      );
      await load();
    } catch (err) {
      pushToast(t("schedules.toggleFailed"), { tone: "danger", detail: String(err) });
    }
  };

  const visiblePatrols = patrols;

  return (
    <>
      <PageHeader
        title={t("schedules.title")}
        subtitle={t("schedules.subtitle")}
        actions={
          <Button variant="primary" onClick={openNew}>
            <Plus size={14} /> {t("schedules.newBtn")}
          </Button>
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
              <CalendarClock size={16} /> {t("schedules.dailyCardTitle", { count: windows.length })}
            </span>
          }
        >
          {windows.length === 0 ? (
            <EmptyState title={t("schedules.emptyTitle")} detail={t("schedules.emptyDetail")} />
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {windows.map((w) => {
                const pv = previewByWindowId.get(w.id);
                const perDev = pv ? pv.perDevice : [];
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
                        {!w.enabled && <Badge tone="warn">{t("schedules.disabledBadge")}</Badge>}
                      </div>
                      <div className="pl-row">
                        <ToggleSwitch
                          checked={w.enabled}
                          ariaLabel={
                            w.enabled
                              ? t("schedules.disableAria", { label: w.label })
                              : t("schedules.enableAria", { label: w.label })
                          }
                          onChange={(next) => void toggleWindowEnabled(w, next)}
                        />
                        <Button size="sm" onClick={() => openEdit(w)}>
                          <Edit3 size={12} /> {t("common.edit")}
                        </Button>
                        {(() => {
                          const triggerKey = `trigger:${w.id}`;
                          const isTriggering = busyActionKey === triggerKey;
                          return (
                            <Button
                              size="sm"
                              disabled={isTriggering}
                              onClick={() => {
                                if (busyActionKey) return;
                                setBusyActionKey(triggerKey);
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
                                      pushToast(
                                        t("schedules.triggeredMultiToast", {
                                          count,
                                          label: w.label,
                                        }),
                                        {
                                          tone: "success",
                                          detail:
                                            payload?.errors && payload.errors.length > 0
                                              ? t("schedules.triggeredSkippedDetail", {
                                                  count: payload.errors.length,
                                                  devices: payload.errors
                                                    .map((e) => e.deviceId)
                                                    .join(", "),
                                                })
                                              : undefined,
                                        },
                                      );
                                    } else {
                                      notifyRunStarted(
                                        t("schedules.triggeredNowToast", { label: w.label }),
                                        payload?.item?.runId,
                                      );
                                    }
                                    return refreshStatus();
                                  })
                                  .catch((e) =>
                                    pushToast(t("schedules.triggerFailed"), {
                                      tone: "danger",
                                      detail: String(e),
                                    }),
                                  )
                                  .finally(() => setBusyActionKey(null));
                              }}
                            >
                              <Play size={12} />{" "}
                              {isTriggering ? t("common.processing") : t("schedules.runNow")}
                            </Button>
                          );
                        })()}
                        <Button
                          size="sm"
                          variant="danger"
                          aria-label={t("schedules.deleteAria")}
                          onClick={() => setConfirmDeleteWindow(w)}
                        >
                          <Trash2 size={12} />
                        </Button>
                      </div>
                    </div>
                    <div className="muted" style={{ fontSize: 12.5, marginTop: 6 }}>
                      {t("schedules.tasksPrefix")}
                      {w.steps.map((s) => targetLabelMap.get(s) ?? s).join(" → ") ||
                        t("common.none")}
                    </div>
                    <div
                      className="pl-between muted"
                      style={{ fontSize: 11.5, marginTop: 4, gap: 8 }}
                    >
                      <span>
                        {t("schedules.devicesPrefix")}
                        {w.devices.length > 0
                          ? w.devices.map((id) => deviceNameMap.get(id) ?? id).join(", ")
                          : t("schedules.allEnabledDevices")}
                        {" · "}
                        {w.jitter.enabled
                          ? t("schedules.jitterEnabledTag")
                          : t("schedules.jitterOffTag")}
                      </span>
                      {w.enabled && perDev.length > 0 && (
                        <span className="tabular">
                          {t("schedules.nextFirePrefix")}
                          {perDev
                            .slice(0, 2)
                            .map(
                              (pd) =>
                                `${perDev.length > 1 ? `${deviceNameMap.get(pd.deviceId) ?? pd.deviceId} ` : ""}${formatDateTime(pd.nextFireAt)}`,
                            )
                            .join(" / ")}
                          {perDev.length > 2
                            ? t("schedules.moreDevicesSuffix", { count: perDev.length })
                            : ""}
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
        title={t("schedules.patrolCardTitle")}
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
              <RotateCcw size={13} />{" "}
              {t("schedules.resetDeviceCooldown", {
                device:
                  deviceNameMap.get(activeDeviceId || devices[0]?.deviceId || "") ??
                  t("schedules.defaultDeviceLabel"),
              })}
            </Button>
          ) : undefined
        }
      >
        {visiblePatrols.length === 0 ? (
          <EmptyState
            title={t("schedules.patrolEmptyTitle")}
            detail={t("schedules.patrolEmptyDetail")}
          />
        ) : (
          <div className="pl-table-wrap">
            <table className="pl-table">
              <thead>
                <tr>
                  <th>{t("schedules.colDevice")}</th>
                  <th>{t("schedules.colTaskName")}</th>
                  <th>{t("schedules.colStatus")}</th>
                  <th>{t("schedules.colStatusNote")}</th>
                  <th>{t("schedules.colNextRun")}</th>
                  <th>{t("schedules.colActions")}</th>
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
                      <td className="tabular muted">
                        {formatRemaining(p.nextRunAt, formatTime, t)}
                      </td>
                      <td>
                        {(() => {
                          const runKey = `patrol:${p.deviceId}:${p.activityId}`;
                          const resetKey = `reset:${p.deviceId}:${p.activityId}`;
                          return (
                            <div className="pl-row">
                              <Button
                                size="sm"
                                variant="primary"
                                disabled={busyActionKey === runKey}
                                onClick={() => {
                                  if (busyActionKey) return;
                                  setBusyActionKey(runKey);
                                  void api
                                    .startPatrol({
                                      deviceId: p.deviceId,
                                      activityIds: [p.activityId],
                                    })
                                    .then((res) => {
                                      notifyRunStarted(
                                        t("schedules.rerunTriggeredToast", {
                                          label: displayName ?? p.activityId,
                                        }),
                                        res.item?.runId,
                                        deviceNameMap.get(p.deviceId) ?? p.deviceId,
                                      );
                                      return refreshStatus();
                                    })
                                    .catch((e) =>
                                      pushToast(t("schedules.rerunFailed"), {
                                        tone: "danger",
                                        detail: String(e),
                                      }),
                                    )
                                    .finally(() => setBusyActionKey(null));
                                }}
                              >
                                <RefreshCw size={12} />{" "}
                                {busyActionKey === runKey
                                  ? t("common.processing")
                                  : t("schedules.runNow")}
                              </Button>
                              <Button
                                size="sm"
                                disabled={busyActionKey === resetKey}
                                onClick={() => {
                                  if (busyActionKey) return;
                                  setBusyActionKey(resetKey);
                                  void api
                                    .resetPatrols(p.deviceId, p.activityId)
                                    .then(() => {
                                      pushToast(
                                        t("schedules.patrolResetToast", {
                                          label: displayName ?? p.activityId,
                                        }),
                                        { tone: "info" },
                                      );
                                      return load();
                                    })
                                    .catch((e) =>
                                      pushToast(t("schedules.patrolResetFailed"), {
                                        tone: "danger",
                                        detail: String(e),
                                      }),
                                    )
                                    .finally(() => setBusyActionKey(null));
                                }}
                              >
                                {busyActionKey === resetKey
                                  ? t("common.processing")
                                  : t("schedules.resetBtn")}
                              </Button>
                            </div>
                          );
                        })()}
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
        title={
          editingWindow
            ? t("schedules.modalEditTitle", { label: draft?.label ?? "" })
            : t("schedules.modalNewTitle")
        }
        onClose={() => {
          if (!savingWindow) setModalOpen(false);
        }}
        footer={
          <>
            <Button disabled={savingWindow} onClick={() => setModalOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" disabled={savingWindow} onClick={() => void saveWindow()}>
              {savingWindow ? t("common.saving") : t("schedules.savePlanBtn")}
            </Button>
          </>
        }
      >
        {draft && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="pl-grid pl-grid-2">
              <label className="pl-field">
                <span className="pl-label">{t("schedules.fieldName")}</span>
                <input
                  className="pl-input"
                  value={draft.label}
                  onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                  placeholder={t("schedules.fieldNamePlaceholder")}
                />
              </label>
              <label className="pl-field">
                <span className="pl-label">{t("schedules.fieldTime")}</span>
                <input
                  type="time"
                  className="pl-input mono"
                  value={draft.time}
                  onChange={(e) => setDraft({ ...draft, time: e.target.value })}
                />
              </label>
            </div>

            <div className="pl-between">
              <span style={{ fontSize: 13.5, fontWeight: 500 }}>{t("schedules.fieldEnable")}</span>
              <ToggleSwitch
                checked={draft.enabled}
                ariaLabel={t("schedules.fieldEnable")}
                onChange={(next) => setDraft({ ...draft, enabled: next })}
              />
            </div>

            {devices.length > 0 && (
              <div className="pl-field">
                <span className="pl-label">{t("schedules.fieldDevices")}</span>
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
              <span className="pl-label">
                {t("schedules.fieldSteps", { count: draft.steps.length })}
              </span>
              {availableTargetOptions.length === 0 ? (
                <div className="muted" style={{ fontSize: 12.5 }}>
                  {t("schedules.noInstalledScripts")}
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
              title={t("schedules.advancedTitle")}
              subtitle={t("schedules.advancedSubtitle")}
              defaultOpen={false}
            >
              <label className="pl-field">
                <span className="pl-label">{t("schedules.fieldId")}</span>
                <input
                  className="pl-input mono"
                  disabled={editingWindow}
                  value={draft.id}
                  onChange={(e) => setDraft({ ...draft, id: e.target.value })}
                />
              </label>

              <div className="pl-grid pl-grid-3">
                <label className="pl-field">
                  <span className="pl-label">{t("schedules.fieldJitter")}</span>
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
                    <option value="offset">{t("schedules.jitterOffset")}</option>
                    <option value="window">{t("schedules.jitterWindow")}</option>
                    <option value="off">{t("schedules.jitterOff")}</option>
                  </select>
                </label>
                {draft.jitter.enabled && draft.jitter.mode === "offset" && (
                  <>
                    <label className="pl-field">
                      <span className="pl-label">{t("schedules.fieldOffsetMin")}</span>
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
                      <span className="pl-label">{t("schedules.fieldOffsetMax")}</span>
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
                      <span className="pl-label">{t("schedules.fieldWindowStart")}</span>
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
                      <span className="pl-label">{t("schedules.fieldWindowEnd")}</span>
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
                  <span className="pl-label">{t("schedules.fieldStagger")}</span>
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
                  <span className="pl-label">{t("schedules.fieldOverlap")}</span>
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
                    <option value="skip">{t("schedules.overlapSkip")}</option>
                    <option value="queue">{t("schedules.overlapQueue")}</option>
                  </select>
                </label>
                <label className="pl-field">
                  <span className="pl-label">{t("schedules.fieldTimeout")}</span>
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
                  <span className="pl-label">{t("schedules.fieldRetryLimit")}</span>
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
                  {t("schedules.fieldCatchup", { seconds: draft.catchupWindowSeconds })}
                </span>
                <ToggleSwitch
                  checked={draft.catchup}
                  ariaLabel={t("schedules.fieldCatchupAria")}
                  onChange={(next) => setDraft({ ...draft, catchup: next })}
                />
              </div>

              {availableTaskKinds.length > 0 && (
                <div className="pl-field">
                  <span className="pl-label">{t("schedules.fieldTaskKinds")}</span>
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
        title={t("schedules.confirmDeleteTitle", { label: confirmDeleteWindow?.label ?? "" })}
        message={t("schedules.confirmDeleteMsg")}
        danger
        confirmLabel={t("common.confirmDelete")}
        onConfirm={() => {
          const target = confirmDeleteWindow;
          if (!target) return;
          void api
            .deleteSchedule(target.id)
            .then(() => {
              pushToast(t("schedules.deletedToast", { label: target.label }), { tone: "info" });
              return load();
            })
            .catch((err) =>
              pushToast(t("schedules.deleteFailed"), {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            );
        }}
        onClose={() => setConfirmDeleteWindow(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmResetTarget)}
        title={t("schedules.confirmResetTitle", { device: confirmResetTarget?.label ?? "" })}
        message={t("schedules.confirmResetMsg")}
        confirmLabel={t("schedules.confirmResetBtn")}
        onConfirm={() => {
          const target = confirmResetTarget;
          if (!target) return;
          void api
            .resetPatrols(target.deviceId)
            .then(() => {
              pushToast(t("schedules.resetAllToast", { device: target.label }), { tone: "info" });
              return load();
            })
            .catch((err) =>
              pushToast(t("schedules.resetAllFailed"), {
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
