import {
  type PatrolEntryState,
  type ScheduleDefinition,
  isHeadlessTargetId,
} from "@pilot/contracts";
import { CalendarClock, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  PageHeader,
  Skeleton,
} from "../components/ui/index.js";
import { type SchedulePreviewItem, type ScriptListItem, api } from "../lib/api/client.js";
import { useI18n } from "../lib/i18n/index.js";
import { useAppStore } from "../lib/store.js";
import { PatrolTasksCard } from "./schedules/PatrolTasksCard.js";
import { ScheduleFormModal } from "./schedules/ScheduleFormModal.js";
import { ScheduleWindowCard } from "./schedules/ScheduleWindowCard.js";
import {
  type ScriptTargetOption,
  getEffectiveWindows,
  getTriggerMode,
  makeDefaultDraft,
} from "./schedules/helpers.js";

export function SchedulesPage() {
  const { t } = useI18n();
  const {
    isHeadlessMode,
    devices,
    activeDeviceId,
    activeRuns,
    monitorOpen,
    scheduleDraftSteps,
    clearScheduleDraftSteps,
    pushToast,
    notifyRunStarted,
    refreshStatus,
  } = useAppStore();

  const [windows, setWindows] = useState<ScheduleDefinition[]>([]);
  const [preview, setPreview] = useState<SchedulePreviewItem[]>([]);
  const [patrols, setPatrols] = useState<PatrolEntryState[]>([]);
  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [loading, setLoading] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingWindow, setEditingWindow] = useState(false);
  const [initialDraft, setInitialDraft] = useState<ScheduleDefinition | null>(null);
  const [modalSessionKey, setModalSessionKey] = useState(0);
  const [busyActionKey, setBusyActionKey] = useState<string | null>(null);
  const [confirmDeleteWindow, setConfirmDeleteWindow] = useState<ScheduleDefinition | null>(null);
  const [confirmResetAll, setConfirmResetAll] = useState(false);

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

  const prevActiveRunIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const currentIds = new Set(activeRuns.map((r) => r.runId));
    let finishedAny = false;
    for (const id of prevActiveRunIdsRef.current) {
      if (!currentIds.has(id)) {
        finishedAny = true;
        break;
      }
    }
    prevActiveRunIdsRef.current = currentIds;
    if (finishedAny) {
      void load();
    }
  }, [activeRuns, load]);

  const prevMonitorOpenRef = useRef(monitorOpen);
  useEffect(() => {
    const wasOpen = prevMonitorOpenRef.current;
    prevMonitorOpenRef.current = monitorOpen;
    if (wasOpen && !monitorOpen) {
      void load();
    }
  }, [monitorOpen, load]);

  const deviceMap = useMemo(() => new Map(devices.map((d) => [d.deviceId, d])), [devices]);
  const deviceNameMap = useMemo(() => new Map(devices.map((d) => [d.deviceId, d.name])), [devices]);

  const availableTargetOptions = useMemo<ScriptTargetOption[]>(() => {
    const otherAppLabel = t("schedules.pickerOtherApp");
    const list: ScriptTargetOption[] = [];
    for (const sc of scripts) {
      if (!sc.enabled) continue;
      const appKey = sc.targetApp?.id || sc.targetApp?.name || "__other__";
      const appLabel = sc.targetApp?.name || otherAppLabel;
      if (sc.entries && sc.entries.length > 0) {
        for (const entry of sc.entries) {
          if (entry.enabled) {
            list.push({
              id: `script:${sc.scriptId}:${entry.id}`,
              label: `${sc.name} · ${entry.name}`,
              shortLabel: entry.name,
              groupKey: `pkg:${sc.scriptId}`,
              groupTitle: sc.name,
              appKey,
              appLabel,
              platforms: entry.platforms ?? sc.platforms,
              taskKinds: entry.taskKinds ?? sc.taskKinds,
            });
          }
        }
      } else {
        list.push({
          id: `script:${sc.scriptId}`,
          label: sc.name,
          shortLabel: sc.name,
          groupKey: `app:${appKey}`,
          groupTitle: appLabel,
          appKey,
          appLabel,
          platforms: sc.platforms,
          taskKinds: sc.taskKinds,
        });
      }
    }
    return list;
  }, [scripts, t]);

  const openModalWithDraft = useCallback((nextDraft: ScheduleDefinition, editing: boolean) => {
    setEditingWindow(editing);
    setInitialDraft(nextDraft);
    setModalSessionKey((k) => k + 1);
    setModalOpen(true);
  }, []);

  // 接收来自「自动化」页批量勾选栏传入的「存为定时计划」草稿
  useEffect(() => {
    if (!scheduleDraftSteps || loading) return;
    const next = makeDefaultDraft(
      isHeadlessMode ? [] : devices,
      availableTargetOptions,
      t("schedules.defaultLabel"),
      isHeadlessMode
        ? { steps: scheduleDraftSteps.steps, targetKind: "headless" }
        : scheduleDraftSteps,
    );
    openModalWithDraft(next, false);
    clearScheduleDraftSteps();
  }, [
    scheduleDraftSteps,
    loading,
    isHeadlessMode,
    devices,
    availableTargetOptions,
    clearScheduleDraftSteps,
    openModalWithDraft,
    t,
  ]);

  const targetOptionMap = useMemo(
    () => new Map(availableTargetOptions.map((opt) => [opt.id, opt])),
    [availableTargetOptions],
  );

  const targetLabelMap = useMemo(
    () => new Map(availableTargetOptions.map((opt) => [opt.id, opt.label])),
    [availableTargetOptions],
  );

  const previewByScheduleId = useMemo(
    () => new Map(preview.map((item) => [item.scheduleId, item])),
    [preview],
  );

  const openNew = () => {
    const next = makeDefaultDraft(
      isHeadlessMode ? [] : devices,
      availableTargetOptions,
      t("schedules.defaultLabel"),
      isHeadlessMode ? { targetKind: "headless" } : { targetId: activeDeviceId || undefined },
    );
    openModalWithDraft(next, false);
  };

  const openEdit = (w: ScheduleDefinition) => {
    const cloned = structuredClone(w);
    if (!cloned.times || cloned.times.length === 0) {
      cloned.times = [cloned.time || "09:00"];
    }
    if (
      getTriggerMode(cloned) === "window" &&
      (!cloned.jitter.windows || cloned.jitter.windows.length === 0)
    ) {
      cloned.jitter.windows = getEffectiveWindows(cloned);
    }
    openModalWithDraft(cloned, true);
  };

  const openDuplicate = (w: ScheduleDefinition) => {
    const cloned = structuredClone(w);
    cloned.id = `sched-${Date.now().toString(36)}`;
    cloned.label = `${w.label}${t("schedules.duplicateSuffix")}`;
    if (!cloned.times || cloned.times.length === 0) {
      cloned.times = [cloned.time || "09:00"];
    }
    if (
      getTriggerMode(cloned) === "window" &&
      (!cloned.jitter.windows || cloned.jitter.windows.length === 0)
    ) {
      cloned.jitter.windows = getEffectiveWindows(cloned);
    }
    openModalWithDraft(cloned, false);
  };

  const toggleWindowEnabled = async (w: ScheduleDefinition, next: boolean) => {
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

  const triggerWindow = (w: ScheduleDefinition) => {
    const triggerKey = `trigger:${w.id}`;
    if (busyActionKey) return;
    const isHeadless = w.targetKind === "headless";
    setBusyActionKey(triggerKey);
    void api
      .triggerSchedule(w.id)
      .then((res) => {
        const payload = res as {
          item?: { runId?: string };
          items?: Array<{ runId?: string }>;
          errors?: Array<{ targetId: string; error: string }>;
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
                        .map((e) =>
                          !e.targetId || isHeadlessTargetId(e.targetId)
                            ? t("schedules.headlessBadge")
                            : (deviceNameMap.get(e.targetId) ?? e.targetId),
                        )
                        .join(", "),
                    })
                  : undefined,
            },
          );
        } else {
          notifyRunStarted(
            t("schedules.triggeredNowToast", { label: w.label }),
            payload?.item?.runId,
            undefined,
            { targetKind: isHeadless ? "headless" : "device" },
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
  };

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
              {windows.map((w) => (
                <ScheduleWindowCard
                  key={w.id}
                  window={w}
                  preview={previewByScheduleId.get(w.id)}
                  deviceNameMap={deviceNameMap}
                  targetLabelMap={targetLabelMap}
                  isTriggering={busyActionKey === `trigger:${w.id}`}
                  isHeadlessMode={isHeadlessMode}
                  onToggleEnabled={(win, next) => void toggleWindowEnabled(win, next)}
                  onDuplicate={openDuplicate}
                  onEdit={openEdit}
                  onTrigger={triggerWindow}
                  onDelete={setConfirmDeleteWindow}
                />
              ))}
            </div>
          )}
        </Card>
      )}

      <PatrolTasksCard
        patrols={patrols}
        deviceNameMap={deviceNameMap}
        targetLabelMap={targetLabelMap}
        busyActionKey={busyActionKey}
        isHeadlessMode={isHeadlessMode}
        setBusyActionKey={setBusyActionKey}
        onRequestResetAll={() => setConfirmResetAll(true)}
        onReload={load}
      />

      <ScheduleFormModal
        open={modalOpen}
        editing={editingWindow}
        initialDraft={initialDraft}
        sessionKey={modalSessionKey}
        devices={isHeadlessMode ? [] : devices}
        deviceMap={deviceMap}
        availableTargetOptions={availableTargetOptions}
        targetOptionMap={targetOptionMap}
        onClose={() => setModalOpen(false)}
        onSaved={load}
      />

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
        open={confirmResetAll}
        title={t("schedules.confirmResetAllTitle")}
        message={t("schedules.confirmResetAllMsg")}
        confirmLabel={t("schedules.confirmResetBtn")}
        onConfirm={() => {
          void api
            .resetPatrols()
            .then((res) => {
              pushToast(
                res.resetCount > 0
                  ? t("schedules.resetAllCountToast", { count: res.resetCount })
                  : t("schedules.resetNoneToast"),
                { tone: "info" },
              );
              return load();
            })
            .catch((err) =>
              pushToast(t("schedules.resetAllFailed"), {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            );
        }}
        onClose={() => setConfirmResetAll(false)}
      />
    </>
  );
}
