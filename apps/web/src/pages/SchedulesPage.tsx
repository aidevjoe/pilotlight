import {
  isHeadlessTargetId,
  type PatrolEntryState,
  type ScheduleDefinition,
} from "@pilot/contracts";
import { CalendarClock, Layers, Play, Plus, Power, PowerOff, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  FilterChip,
  PageHeader,
  SearchInput,
  SegmentedControl,
  Skeleton,
} from "../components/ui/index.js";
import { api, type SchedulePreviewItem, type ScriptListItem } from "../lib/api/client.js";
import { useI18n } from "../lib/i18n/index.js";
import { useAppStore } from "../lib/store.js";
import { makeDefaultDraft, type ScriptTargetOption } from "./schedules/helpers.js";
import { PatrolTasksCard } from "./schedules/PatrolTasksCard.js";
import { ScheduleFormModal } from "./schedules/ScheduleFormModal.js";
import { ScheduleWindowCard } from "./schedules/ScheduleWindowCard.js";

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
  const [loadError, setLoadError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingWindow, setEditingWindow] = useState(false);
  const [initialDraft, setInitialDraft] = useState<ScheduleDefinition | null>(null);
  const [modalSessionKey, setModalSessionKey] = useState(0);
  const [busyActionKey, setBusyActionKey] = useState<string | null>(null);
  const [confirmDeleteWindow, setConfirmDeleteWindow] = useState<ScheduleDefinition | null>(null);
  const [confirmResetAll, setConfirmResetAll] = useState(false);

  // Filter & batch selection state
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "enabled" | "disabled">("all");
  const [tagFilter, setTagFilter] = useState<string>("__all__");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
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
      const msg = err instanceof Error ? err.message : String(err);
      setLoadError(msg);
      pushToast(t("schedules.loadFailed"), { tone: "danger", detail: msg });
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
              accountEnv: entry.accountEnv ?? sc.accountEnv,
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
          accountEnv: sc.accountEnv,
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

  const tagCounts = useMemo(() => {
    const counts = new Map<string, number>();
    let untagged = 0;
    for (const w of windows) {
      if (!w.tags || w.tags.length === 0) {
        untagged += 1;
      } else {
        for (const tag of w.tags) {
          counts.set(tag, (counts.get(tag) ?? 0) + 1);
        }
      }
    }
    return {
      tags: Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0])),
      untagged,
    };
  }, [windows]);

  const filteredWindows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return windows.filter((w) => {
      if (statusFilter === "enabled" && !w.enabled) return false;
      if (statusFilter === "disabled" && w.enabled) return false;
      if (tagFilter === "__untagged__") {
        if (w.tags && w.tags.length > 0) return false;
      } else if (tagFilter !== "__all__") {
        if (!w.tags?.includes(tagFilter)) return false;
      }
      if (!q) return true;
      return (
        w.label.toLowerCase().includes(q) ||
        w.id.toLowerCase().includes(q) ||
        (w.tags ?? []).some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [windows, searchQuery, statusFilter, tagFilter]);

  useEffect(() => {
    if (tagFilter === "__all__") return;
    if (tagFilter === "__untagged__") {
      if (tagCounts.untagged === 0) setTagFilter("__all__");
      return;
    }
    if (!tagCounts.tags.some(([tag]) => tag === tagFilter)) {
      setTagFilter("__all__");
    }
  }, [tagCounts, tagFilter]);

  useEffect(() => {
    if (windows.length <= 1) {
      setSelectedIds((prev) => (prev.size > 0 ? new Set() : prev));
      return;
    }
    const validIds = new Set(windows.map((w) => w.id));
    setSelectedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [windows]);

  const toggleSelectSchedule = useCallback((scheduleId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(scheduleId)) {
        next.delete(scheduleId);
      } else {
        next.add(scheduleId);
      }
      return next;
    });
  }, []);

  const showSelection = windows.length > 1 && filteredWindows.length > 0;
  const allFilteredSelected =
    filteredWindows.length > 0 && filteredWindows.every((w) => selectedIds.has(w.id));
  const someFilteredSelected =
    !allFilteredSelected && filteredWindows.some((w) => selectedIds.has(w.id));

  const toggleSelectAllFiltered = () => {
    if (allFilteredSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const w of filteredWindows) {
          next.delete(w.id);
        }
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const w of filteredWindows) {
          next.add(w.id);
        }
        return next;
      });
    }
  };

  const handleBatchStatus = async (action: "enable" | "disable") => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0 || batchBusy) return;
    setBatchBusy(true);
    try {
      const res = await api.batchSchedules(ids, action);
      const count = res.updated ?? ids.length;
      pushToast(
        action === "enable"
          ? t("schedules.batchEnabledToast", { count })
          : t("schedules.batchDisabledToast", { count }),
        { tone: "success" },
      );
      setSelectedIds(new Set());
      await load();
    } catch (err) {
      pushToast(t("schedules.batchActionFailed"), { tone: "danger", detail: String(err) });
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchRun = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0 || batchBusy) return;
    setBatchBusy(true);
    let ok = 0;
    let failed = 0;
    try {
      for (const id of ids) {
        try {
          await api.triggerSchedule(id);
          ok += 1;
        } catch {
          failed += 1;
        }
      }
      pushToast(
        failed > 0
          ? t("schedules.batchTriggeredToast", { ok, failed })
          : t("schedules.batchTriggeredOkToast", { ok }),
        {
          tone: failed > 0 && ok === 0 ? "danger" : failed > 0 ? "warn" : "success",
        },
      );
      setSelectedIds(new Set());
      await refreshStatus();
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchDelete = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0 || batchBusy) return;
    setBatchBusy(true);
    try {
      const res = await api.batchSchedules(ids, "delete");
      pushToast(t("schedules.batchDeletedToast", { count: res.deleted ?? ids.length }), {
        tone: "info",
      });
      setSelectedIds(new Set());
      await load();
    } catch (err) {
      pushToast(t("schedules.batchActionFailed"), { tone: "danger", detail: String(err) });
    } finally {
      setBatchBusy(false);
    }
  };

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
    openModalWithDraft(structuredClone(w), true);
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
      ) : loadError && windows.length === 0 ? (
        <Card>
          <ErrorState
            title={t("schedules.loadFailed")}
            detail={loadError}
            onRetry={() => void load()}
          />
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
            <EmptyState
              title={t("schedules.emptyTitle")}
              detail={t("schedules.emptyDetail")}
              action={
                <Button variant="primary" size="sm" onClick={openNew}>
                  <Plus size={14} /> {t("schedules.newBtn")}
                </Button>
              }
            />
          ) : (
            <div className="pl-flex-col pl-gap-2-5">
              <div className="pl-row pl-flex-wrap pl-gap-2">
                <SearchInput
                  className="pl-toolbar-search"
                  ariaLabel={t("schedules.searchPlaceholder")}
                  placeholder={t("schedules.searchPlaceholder")}
                  value={searchQuery}
                  onChange={setSearchQuery}
                />
                <SegmentedControl<"all" | "enabled" | "disabled">
                  ariaLabel={t("schedules.filterStatusAria")}
                  value={statusFilter}
                  onChange={setStatusFilter}
                  options={[
                    { value: "all", label: t("schedules.filterStatusAll") },
                    { value: "enabled", label: t("schedules.filterStatusEnabled") },
                    { value: "disabled", label: t("schedules.filterStatusDisabled") },
                  ]}
                />
              </div>

              {tagCounts.tags.length > 0 && (
                <div className="pl-row pl-flex-wrap pl-gap-1-5">
                  <FilterChip
                    active={tagFilter === "__all__"}
                    onClick={() => setTagFilter("__all__")}
                  >
                    {t("schedules.filterAllTags", { count: windows.length })}
                  </FilterChip>
                  {tagCounts.tags.map(([tag, count]) => (
                    <FilterChip
                      key={tag}
                      active={tagFilter === tag}
                      onClick={() => setTagFilter(tagFilter === tag ? "__all__" : tag)}
                    >
                      #{tag} ({count})
                    </FilterChip>
                  ))}
                  {tagCounts.untagged > 0 && (
                    <FilterChip
                      active={tagFilter === "__untagged__"}
                      onClick={() =>
                        setTagFilter(tagFilter === "__untagged__" ? "__all__" : "__untagged__")
                      }
                    >
                      {t("schedules.filterUntagged", { count: tagCounts.untagged })}
                    </FilterChip>
                  )}
                </div>
              )}

              {showSelection && selectedIds.size === 0 && (
                <div className="pl-schedule-select-row">
                  <label className="pl-row pl-gap-2 pl-text-xs muted pl-pointer">
                    <input
                      type="checkbox"
                      className="pl-env-checkbox"
                      checked={allFilteredSelected}
                      ref={(el) => {
                        if (el) el.indeterminate = someFilteredSelected;
                      }}
                      onChange={toggleSelectAllFiltered}
                    />
                    <span>{t("schedules.selectAll")}</span>
                  </label>
                </div>
              )}

              {selectedIds.size > 0 && (
                <section className="pl-env-batch-bar">
                  <label className="pl-row pl-gap-2 pl-pointer">
                    <input
                      type="checkbox"
                      className="pl-env-checkbox"
                      checked={allFilteredSelected}
                      ref={(el) => {
                        if (el) el.indeterminate = someFilteredSelected;
                      }}
                      onChange={toggleSelectAllFiltered}
                    />
                    <Layers size={14} />
                    <strong>{t("schedules.batchSelected", { count: selectedIds.size })}</strong>
                  </label>
                  <div className="pl-row pl-flex-wrap pl-gap-1-5">
                    <Button
                      size="sm"
                      disabled={batchBusy}
                      onClick={() => void handleBatchStatus("enable")}
                    >
                      <Power size={12} /> {t("schedules.batchEnable")}
                    </Button>
                    <Button
                      size="sm"
                      disabled={batchBusy}
                      onClick={() => void handleBatchStatus("disable")}
                    >
                      <PowerOff size={12} /> {t("schedules.batchDisable")}
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={batchBusy}
                      onClick={() => void handleBatchRun()}
                    >
                      <Play size={12} /> {t("schedules.batchRun")}
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={batchBusy}
                      onClick={() => setConfirmBatchDelete(true)}
                    >
                      <Trash2 size={12} /> {t("schedules.batchDelete")}
                    </Button>
                  </div>
                </section>
              )}

              {filteredWindows.length === 0 ? (
                <EmptyState
                  title={t("schedules.emptyFilteredTitle")}
                  detail={t("schedules.emptyFilteredDetail")}
                  action={
                    <Button
                      size="sm"
                      onClick={() => {
                        setSearchQuery("");
                        setStatusFilter("all");
                        setTagFilter("__all__");
                      }}
                    >
                      {t("schedules.resetFilters")}
                    </Button>
                  }
                />
              ) : (
                filteredWindows.map((w) => {
                  const accountEnv = w.steps
                    .map((stepId) => targetOptionMap.get(stepId)?.accountEnv)
                    .find(Boolean);
                  return (
                    <ScheduleWindowCard
                      key={w.id}
                      window={w}
                      preview={previewByScheduleId.get(w.id)}
                      deviceNameMap={deviceNameMap}
                      targetOptionMap={targetOptionMap}
                      targetLabelMap={targetLabelMap}
                      accountEnv={accountEnv}
                      isTriggering={busyActionKey === `trigger:${w.id}`}
                      isHeadlessMode={isHeadlessMode}
                      selected={showSelection && selectedIds.has(w.id)}
                      onToggleSelect={showSelection ? toggleSelectSchedule : undefined}
                      onTagClick={(tag) => setTagFilter(tagFilter === tag ? "__all__" : tag)}
                      onToggleEnabled={(win, next) => void toggleWindowEnabled(win, next)}
                      onEdit={openEdit}
                      onTrigger={triggerWindow}
                      onDelete={setConfirmDeleteWindow}
                    />
                  );
                })
              )}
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
        existingTags={tagCounts.tags.map(([tag]) => tag)}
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
        open={confirmBatchDelete}
        title={t("schedules.batchDeleteConfirmTitle", { count: selectedIds.size })}
        message={t("schedules.batchDeleteConfirmMsg")}
        danger
        confirmLabel={t("common.confirmDelete")}
        onConfirm={() => {
          setConfirmBatchDelete(false);
          void handleBatchDelete();
        }}
        onClose={() => setConfirmBatchDelete(false)}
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
