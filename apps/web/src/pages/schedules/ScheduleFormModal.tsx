import type {
  DevicePlatform,
  ScheduleDefinition,
  ScheduleType,
  TargetKind,
  TimeWindowRange,
} from "@pilot/contracts";
import { Server, Smartphone } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  CollapsibleSection,
  FilterChip,
  InternalIdMeta,
  Modal,
  ToggleSwitch,
} from "../../components/ui/index.js";
import { api, type ScriptTaskKindItem } from "../../lib/api/client.js";
import type { FleetDeviceItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatDuration, formatPlatform } from "../../lib/labels.js";
import { useAppStore } from "../../lib/store.js";
import {
  getEffectiveTimes,
  getEffectiveWindows,
  getTriggerMode,
  HHMM_RE,
  isTargetOptionCompatible,
  type ScriptTargetOption,
} from "./helpers.js";
import { ScheduleScriptPicker } from "./ScheduleScriptPicker.js";
import { ScheduleTriggerSection } from "./ScheduleTriggerSection.js";

type FormErrorField = "devices" | "steps" | "trigger" | "recovery";

export interface ScheduleFormModalProps {
  open: boolean;
  editing: boolean;
  initialDraft: ScheduleDefinition | null;
  sessionKey: number;
  devices: FleetDeviceItem[];
  deviceMap: ReadonlyMap<string, FleetDeviceItem>;
  availableTargetOptions: ScriptTargetOption[];
  targetOptionMap: ReadonlyMap<string, ScriptTargetOption>;
  existingTags?: string[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}

export function ScheduleFormModal({
  open,
  editing,
  initialDraft,
  sessionKey,
  devices,
  deviceMap,
  availableTargetOptions,
  targetOptionMap,
  existingTags = [],
  onClose,
  onSaved,
}: ScheduleFormModalProps) {
  const { t } = useI18n();
  const { isHeadlessMode, pushToast } = useAppStore();

  const [draft, setDraft] = useState<ScheduleDefinition | null>(initialDraft);
  const [tagsInput, setTagsInput] = useState("");
  const [accountTagsInput, setAccountTagsInput] = useState("");
  const [savingWindow, setSavingWindow] = useState(false);
  const [cronError, setCronError] = useState<string | null>(null);
  const [formError, setFormError] = useState<{ field: FormErrorField; message: string } | null>(
    null,
  );

  const triggerRef = useRef<HTMLDivElement | null>(null);
  const devicesRef = useRef<HTMLDivElement | null>(null);
  const stepsRef = useRef<HTMLDivElement | null>(null);
  const recoveryRef = useRef<HTMLDivElement | null>(null);

  const reportFieldError = useCallback(
    (field: FormErrorField, message: string) => {
      setFormError({ field, message });
      pushToast(message, { tone: "danger" });
      const refMap: Record<FormErrorField, React.RefObject<HTMLDivElement | null>> = {
        trigger: triggerRef,
        devices: devicesRef,
        steps: stepsRef,
        recovery: recoveryRef,
      };
      refMap[field].current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    },
    [pushToast],
  );

  useEffect(() => {
    if (!open || !initialDraft) return;
    setDraft(initialDraft);
    setTagsInput((initialDraft.tags ?? []).join(", "));
    setAccountTagsInput((initialDraft.accountRun?.accountTags ?? []).join(", "));
    setCronError(null);
    setFormError(null);
  }, [open, initialDraft]);

  const detectedAccountEnv = useMemo(() => {
    if (!draft || (draft.targetKind ?? "device") !== "headless") return undefined;
    for (const stepId of draft.steps) {
      const env = targetOptionMap.get(stepId)?.accountEnv;
      if (env) return env;
    }
    return undefined;
  }, [draft, targetOptionMap]);

  const deviceRecoveryOptions = useMemo(
    () =>
      availableTargetOptions.filter(
        (opt) =>
          !opt.platforms ||
          opt.platforms.length === 0 ||
          opt.platforms.some((p) => p !== "headless"),
      ),
    [availableTargetOptions],
  );

  const selectedDevicePlatforms = useMemo<Set<DevicePlatform>>(() => {
    const set = new Set<DevicePlatform>();
    for (const devId of draft?.targetIds ?? []) {
      const dev = deviceMap.get(devId);
      if (dev) set.add(dev.platform);
    }
    return set;
  }, [draft?.targetIds, deviceMap]);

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

  const getDevicePlatformsForIds = useCallback(
    (deviceIds: string[]) => {
      const set = new Set<DevicePlatform>();
      for (const devId of deviceIds) {
        const dev = deviceMap.get(devId);
        if (dev) set.add(dev.platform);
      }
      return set;
    },
    [deviceMap],
  );

  const toggleDraftDevice = (deviceId: string) => {
    if (!draft) return;
    const exists = draft.targetIds.includes(deviceId);
    const nextTargetIds = exists
      ? draft.targetIds.filter((d) => d !== deviceId)
      : [...draft.targetIds, deviceId];
    const targetKind: TargetKind = draft.targetKind ?? "device";
    const nextPlatforms = getDevicePlatformsForIds(nextTargetIds);
    const nextSteps = draft.steps.filter((id) =>
      isTargetOptionCompatible(targetOptionMap.get(id), targetKind, nextPlatforms),
    );
    const removedCount = draft.steps.length - nextSteps.length;
    if (removedCount > 0) {
      pushToast(t("schedules.removedIncompatibleSteps", { count: removedCount }), { tone: "info" });
    }
    setDraft({
      ...draft,
      targetIds: nextTargetIds,
      steps: nextSteps,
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

  const saveWindow = async (asNew = false) => {
    if (!draft || savingWindow) return;
    setFormError(null);
    const targetKind: TargetKind = draft.targetKind ?? "device";
    const scheduleType: ScheduleType = draft.scheduleType ?? "window";
    if (targetKind === "device" && devices.length > 0 && draft.targetIds.length === 0) {
      reportFieldError("devices", t("schedules.errNoDevice"));
      return;
    }
    if (draft.steps.length === 0) {
      reportFieldError("steps", t("schedules.errNoSteps"));
      return;
    }
    const hasIncompatibleStep = draft.steps.some(
      (stepId) =>
        !isTargetOptionCompatible(targetOptionMap.get(stepId), targetKind, selectedDevicePlatforms),
    );
    if (hasIncompatibleStep) {
      reportFieldError("steps", t("schedules.errIncompatibleSteps"));
      return;
    }
    const mode = getTriggerMode(draft);
    let cleanTimes: string[] | undefined;
    let cleanWindows: TimeWindowRange[] | undefined;
    let cleanIntervalMinutes: number | undefined;
    let cleanIntervalWindow: TimeWindowRange | undefined;
    let cleanCronExpr: string | undefined;

    if (scheduleType === "interval") {
      const mins = Math.floor(Number(draft.intervalMinutes ?? 0));
      if (!Number.isFinite(mins) || mins < 1 || mins > 10_080) {
        reportFieldError("trigger", t("schedules.errIntervalMinutes"));
        return;
      }
      cleanIntervalMinutes = mins;
      const ws = draft.intervalWindow?.start?.trim() ?? "";
      const we = draft.intervalWindow?.end?.trim() ?? "";
      if (ws || we) {
        if (!HHMM_RE.test(ws) || !HHMM_RE.test(we)) {
          reportFieldError("trigger", t("schedules.errWindowFormat"));
          return;
        }
        cleanIntervalWindow = { start: ws, end: we };
      }
      cleanTimes = undefined;
    } else if (scheduleType === "cron") {
      cleanCronExpr = (draft.cronExpr ?? "").trim();
      if (!cleanCronExpr) {
        reportFieldError("trigger", t("schedules.errCronRequired"));
        return;
      }
      if (cronError) {
        reportFieldError("trigger", t("schedules.errCronInvalid"));
        return;
      }
      cleanTimes = undefined;
    } else if (mode === "window") {
      const rawWindows = getEffectiveWindows(draft).map((item) => ({
        start: item.start.trim(),
        end: item.end.trim(),
      }));
      for (const item of rawWindows) {
        if (!HHMM_RE.test(item.start) || !HHMM_RE.test(item.end)) {
          reportFieldError("trigger", t("schedules.errWindowFormat"));
          return;
        }
      }
      const seen = new Set<string>();
      const deduped: TimeWindowRange[] = [];
      for (const item of rawWindows) {
        const key = `${item.start}-${item.end}`;
        if (!seen.has(key)) {
          seen.add(key);
          deduped.push(item);
        }
      }
      deduped.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
      cleanWindows = deduped;
      cleanTimes = undefined;
    } else {
      const rawTimes = getEffectiveTimes(draft).map((item) => item.trim());
      for (const item of rawTimes) {
        if (!HHMM_RE.test(item)) {
          reportFieldError("trigger", t("schedules.errTimeFormat"));
          return;
        }
      }
      const deduped = Array.from(new Set(rawTimes)).sort();
      cleanTimes = deduped;
    }

    let cleanRecovery: ScheduleDefinition["recovery"];
    if (targetKind === "headless" && draft.recovery?.enabled) {
      const recoveryStep = draft.recovery.recoveryStep.trim();
      if (!recoveryStep) {
        reportFieldError("recovery", t("schedules.errRecoveryStep"));
        return;
      }
      cleanRecovery = {
        enabled: true,
        recoveryStep,
        deviceId: draft.recovery.deviceId?.trim() || undefined,
        retryAfterRecovery: draft.recovery.retryAfterRecovery !== false,
        maxAttempts: draft.recovery.maxAttempts ?? 1,
      };
    }

    const parsedAccountTags = Array.from(
      new Set(
        accountTagsInput
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => s.slice(0, 32)),
      ),
    ).slice(0, 20);

    const cleanAccountRun: ScheduleDefinition["accountRun"] =
      detectedAccountEnv && (draft.accountRun || parsedAccountTags.length > 0)
        ? {
            concurrency: Math.max(
              1,
              Math.min(8, Math.floor(draft.accountRun?.concurrency ?? 1) || 1),
            ),
            staggerSeconds: Math.max(
              0,
              Math.min(300, Math.floor(draft.accountRun?.staggerSeconds ?? 0) || 0),
            ),
            skipAbnormal: draft.accountRun?.skipAbnormal !== false,
            ...(parsedAccountTags.length > 0 ? { accountTags: parsedAccountTags } : {}),
          }
        : undefined;

    setSavingWindow(true);
    try {
      const parsedTags = Array.from(
        new Set(
          tagsInput
            .split(/[,，]/)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => s.slice(0, 32)),
        ),
      ).slice(0, 20);
      const { windows: _dropWindows, ...restJitter } = draft.jitter;
      const rawLabel = draft.label.trim() || t("schedules.defaultLabel");
      const initialLabel = (initialDraft?.label ?? "").trim();
      const resolvedLabel =
        asNew && rawLabel === initialLabel
          ? `${rawLabel}${t("schedules.duplicateSuffix")}`
          : rawLabel;
      const win: ScheduleDefinition = {
        ...draft,
        id: asNew
          ? `sched-${Date.now().toString(36)}`
          : draft.id.trim() || `sched-${Date.now().toString(36)}`,
        label: resolvedLabel,
        tags: parsedTags.length > 0 ? parsedTags : undefined,
        scheduleType,
        targetKind,
        times: cleanTimes,
        intervalMinutes: cleanIntervalMinutes,
        intervalWindow: cleanIntervalWindow,
        cronExpr: cleanCronExpr,
        targetIds: targetKind === "headless" ? [] : draft.targetIds,
        recovery: cleanRecovery,
        accountRun: cleanAccountRun,
        jitter:
          scheduleType === "window" && mode === "window" && cleanWindows
            ? {
                ...restJitter,
                windows: cleanWindows,
              }
            : restJitter,
      };
      await api.saveSchedule(win);
      pushToast(asNew ? t("schedules.savedAsNewToast") : t("schedules.savedToast"), {
        tone: "success",
      });
      onClose();
      await onSaved();
    } catch (err) {
      pushToast(t("schedules.saveFailed"), { tone: "danger", detail: String(err) });
    } finally {
      setSavingWindow(false);
    }
  };

  return (
    <Modal
      open={open}
      size="lg"
      title={
        editing
          ? t("schedules.modalEditTitle", { label: draft?.label ?? "" })
          : t("schedules.modalNewTitle")
      }
      onClose={() => {
        if (!savingWindow) onClose();
      }}
      footer={
        <>
          {editing && (
            <Button disabled={savingWindow} onClick={() => void saveWindow(true)}>
              {t("schedules.saveAsNewBtn")}
            </Button>
          )}
          <Button variant="primary" disabled={savingWindow} onClick={() => void saveWindow(false)}>
            {savingWindow ? t("common.saving") : t("common.save")}
          </Button>
        </>
      }
    >
      {draft && (
        <div className="pl-flex-col pl-gap-3-5">
          {/* 基础信息：计划名称 + 分组标签同行排布 */}
          <div className="pl-schedule-form-basics">
            <label className="pl-field">
              <span className="pl-label">{t("schedules.fieldName")}</span>
              <input
                className="pl-input"
                value={draft.label}
                onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                placeholder={t("schedules.fieldNamePlaceholder")}
              />
            </label>

            <div className="pl-field">
              <span className="pl-label">{t("schedules.fieldTags")}</span>
              <input
                className="pl-input"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                placeholder={t("schedules.fieldTagsPlaceholder")}
              />
            </div>
          </div>

          {existingTags.length > 0 && (
            <div className="pl-row pl-flex-wrap pl-gap-1-5" style={{ marginTop: -6 }}>
              {existingTags.map((tag) => {
                const currentList = tagsInput
                  .split(/[,，]/)
                  .map((s) => s.trim())
                  .filter(Boolean);
                const active = currentList.includes(tag);
                return (
                  <FilterChip
                    key={tag}
                    active={active}
                    onClick={() => {
                      const next = active
                        ? currentList.filter((item) => item !== tag)
                        : [...currentList, tag];
                      setTagsInput(next.join(", "));
                    }}
                  >
                    #{tag}
                  </FilterChip>
                );
              })}
            </div>
          )}

          {/* 统一触发调度区（时间点/窗口 | 固定间隔 | Cron 表达式） */}
          <div ref={triggerRef}>
            <ScheduleTriggerSection
              key={`trigger-${sessionKey}`}
              open={open}
              draft={draft}
              onChangeDraft={(next) => {
                if (formError?.field === "trigger") setFormError(null);
                setDraft(next);
              }}
              onCronErrorChange={setCronError}
            />
            {formError?.field === "trigger" && (
              <div role="alert" className="pl-text-xs pl-text-danger pl-mt-1">
                {formError.message}
              </div>
            )}
          </div>

          {/* 运行目标与脚本任务区：左对齐底边线 Tab 切换目标，下方承接设备与脚本队列 */}
          <div className="pl-flex-col pl-gap-3">
            {(!isHeadlessMode || (editing && (draft.targetKind ?? "device") === "device")) && (
              <div
                className="pl-schedule-target-tabs"
                role="tablist"
                aria-label={t("schedules.targetTypeLabel")}
              >
                {(
                  [
                    {
                      value: "device" as const,
                      label: t("schedules.targetDevice"),
                      icon: Smartphone,
                    },
                    {
                      value: "headless" as const,
                      label: t("schedules.targetHeadless"),
                      icon: Server,
                    },
                  ] as const
                ).map((tab) => {
                  const active = (draft.targetKind ?? "device") === tab.value;
                  const Icon = tab.icon;
                  return (
                    <button
                      key={tab.value}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-active={active ? "true" : undefined}
                      className="pl-schedule-trigger-tab"
                      onClick={() => {
                        const nextTarget: TargetKind = tab.value;
                        if ((draft.targetKind ?? "device") === nextTarget) return;
                        const nextTargetIds =
                          nextTarget === "headless"
                            ? []
                            : draft.targetIds.length > 0
                              ? draft.targetIds
                              : devices.filter((d) => d.enabled).map((d) => d.deviceId);
                        const nextPlatforms = getDevicePlatformsForIds(nextTargetIds);
                        const nextSteps = draft.steps.filter((id) =>
                          isTargetOptionCompatible(
                            targetOptionMap.get(id),
                            nextTarget,
                            nextPlatforms,
                          ),
                        );
                        const removedCount = draft.steps.length - nextSteps.length;
                        if (removedCount > 0) {
                          pushToast(
                            t("schedules.removedIncompatibleSteps", { count: removedCount }),
                            { tone: "info" },
                          );
                        }
                        const nextTaskTimeoutSeconds =
                          !editing && nextTarget === "headless" && draft.taskTimeoutSeconds === 1800
                            ? 300
                            : !editing &&
                                nextTarget === "device" &&
                                draft.taskTimeoutSeconds === 300
                              ? 1800
                              : draft.taskTimeoutSeconds;
                        setDraft({
                          ...draft,
                          targetKind: nextTarget,
                          targetIds: nextTargetIds,
                          steps: nextSteps,
                          taskTimeoutSeconds: nextTaskTimeoutSeconds,
                          ...(nextTarget === "device" ? { recovery: undefined } : {}),
                        });
                      }}
                    >
                      <Icon size={13} aria-hidden="true" />
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            )}

            {/* 执行设备（仅实体设备模式展示） */}
            {!isHeadlessMode &&
              (draft.targetKind ?? "device") === "device" &&
              devices.length > 0 && (
                <div ref={devicesRef} className="pl-field">
                  <span className="pl-label">{t("schedules.fieldDevices")}</span>
                  <div className="pl-row pl-flex-wrap">
                    {devices.map((dev) => (
                      <FilterChip
                        key={dev.deviceId}
                        active={draft.targetIds.includes(dev.deviceId)}
                        title={`${dev.name} · ${formatPlatform(dev.platform)}`}
                        onClick={() => {
                          if (formError?.field === "devices") setFormError(null);
                          toggleDraftDevice(dev.deviceId);
                        }}
                      >
                        {dev.name}
                      </FilterChip>
                    ))}
                  </div>
                  {formError?.field === "devices" && (
                    <div role="alert" className="pl-text-xs pl-text-danger pl-mt-1">
                      {formError.message}
                    </div>
                  )}
                </div>
              )}

            {/* 双栏脚本任务选择器：左栏分组勾选 + 右栏拖拽队列 */}
            <div ref={stepsRef}>
              <ScheduleScriptPicker
                key={`picker-${sessionKey}`}
                steps={draft.steps}
                targetKind={draft.targetKind ?? "device"}
                availableTargetOptions={availableTargetOptions}
                targetOptionMap={targetOptionMap}
                selectedDevicePlatforms={selectedDevicePlatforms}
                onChangeSteps={(nextSteps) => {
                  if (formError?.field === "steps") setFormError(null);
                  setDraft({ ...draft, steps: nextSteps });
                }}
              />
              {formError?.field === "steps" && (
                <div role="alert" className="pl-text-xs pl-text-danger pl-mt-1">
                  {formError.message}
                </div>
              )}
            </div>
          </div>

          {/* 多账号脚本自动识别提示（仅当所选脚本声明了 manifest.accountEnv 时展示，普通脚本零噪音） */}
          {detectedAccountEnv && (
            <div
              style={{
                padding: 12,
                borderRadius: 10,
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <div>
                <div className="pl-text-base pl-font-semibold">
                  {t("schedules.accountRunTitle", { envName: detectedAccountEnv })}
                </div>
                <div className="muted pl-text-xs pl-mt-0-5">
                  {t("schedules.accountRunSubtitle")}
                </div>
              </div>
              <div className="pl-grid pl-grid-2">
                <label className="pl-field">
                  <span className="pl-label">{t("schedules.accountRunConcurrency")}</span>
                  <input
                    type="number"
                    min={1}
                    max={8}
                    className="pl-input mono"
                    value={draft.accountRun?.concurrency ?? 1}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        accountRun: {
                          ...draft.accountRun,
                          concurrency: Math.max(
                            1,
                            Math.min(8, Math.floor(Number(e.target.value) || 1)),
                          ),
                        },
                      })
                    }
                  />
                </label>
                <label className="pl-field">
                  <span className="pl-label">{t("schedules.accountRunStagger")}</span>
                  <input
                    type="number"
                    min={0}
                    max={300}
                    className="pl-input mono"
                    value={draft.accountRun?.staggerSeconds ?? 0}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        accountRun: {
                          ...draft.accountRun,
                          staggerSeconds: Math.max(
                            0,
                            Math.min(300, Math.floor(Number(e.target.value) || 0)),
                          ),
                        },
                      })
                    }
                  />
                </label>
              </div>
              <div className="pl-between">
                <span className="pl-text-sm">{t("schedules.accountRunSkipAbnormal")}</span>
                <ToggleSwitch
                  checked={draft.accountRun?.skipAbnormal !== false}
                  ariaLabel={t("schedules.accountRunSkipAbnormal")}
                  onChange={(next) =>
                    setDraft({
                      ...draft,
                      accountRun: {
                        ...draft.accountRun,
                        skipAbnormal: next,
                      },
                    })
                  }
                />
              </div>
              <label className="pl-field pl-mt-1">
                <span className="pl-label">{t("schedules.accountRunTags")}</span>
                <input
                  className="pl-input"
                  value={accountTagsInput}
                  onChange={(e) => setAccountTagsInput(e.target.value)}
                  placeholder={t("schedules.accountRunTagsPlaceholder")}
                />
              </label>
            </div>
          )}

          {/* 异常时真机接管恢复（仅完整模式展示） */}
          {!isHeadlessMode && (draft.targetKind ?? "device") === "headless" && (
            <div ref={recoveryRef} className="pl-schedule-recovery-box">
              <div className="pl-between pl-gap-3 pl-items-center">
                <div className="pl-min-w-0 pl-flex-1">
                  <div className="pl-text-base pl-font-semibold">
                    {t("schedules.recoveryTitle")}
                  </div>
                  <div className="muted pl-text-xs pl-mt-0-5">
                    {t("schedules.recoverySubtitle")}
                  </div>
                </div>
                <ToggleSwitch
                  checked={Boolean(draft.recovery?.enabled)}
                  ariaLabel={t("schedules.recoveryEnable")}
                  onChange={(next) =>
                    setDraft({
                      ...draft,
                      recovery: next
                        ? {
                            enabled: true,
                            recoveryStep:
                              draft.recovery?.recoveryStep || deviceRecoveryOptions[0]?.id || "",
                            deviceId: draft.recovery?.deviceId,
                            retryAfterRecovery: draft.recovery?.retryAfterRecovery ?? true,
                            maxAttempts: draft.recovery?.maxAttempts ?? 1,
                          }
                        : undefined,
                    })
                  }
                />
              </div>
              {draft.recovery?.enabled &&
                (() => {
                  const rec = draft.recovery;
                  return (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                        marginTop: 12,
                        paddingTop: 12,
                        borderTop: "1px solid var(--border-subtle)",
                      }}
                    >
                      <div className="pl-grid pl-grid-2">
                        <label className="pl-field">
                          <span className="pl-label">{t("schedules.recoveryScript")}</span>
                          <select
                            className="pl-select"
                            value={rec.recoveryStep}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                recovery: {
                                  ...rec,
                                  recoveryStep: e.target.value,
                                },
                              })
                            }
                          >
                            <option value="">{t("schedules.recoveryScriptPlaceholder")}</option>
                            {deviceRecoveryOptions.map((opt) => (
                              <option key={opt.id} value={opt.id}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="pl-field">
                          <span className="pl-label">{t("schedules.recoveryDevice")}</span>
                          <select
                            className="pl-select"
                            value={rec.deviceId ?? ""}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                recovery: {
                                  ...rec,
                                  deviceId: e.target.value || undefined,
                                },
                              })
                            }
                          >
                            <option value="">{t("schedules.recoveryAutoDevice")}</option>
                            {devices.map((dev) => (
                              <option key={dev.deviceId} value={dev.deviceId}>
                                {dev.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <div className="pl-between">
                        <span className="pl-text-sm">{t("schedules.recoveryRetry")}</span>
                        <ToggleSwitch
                          checked={rec.retryAfterRecovery !== false}
                          ariaLabel={t("schedules.recoveryRetry")}
                          onChange={(next) =>
                            setDraft({
                              ...draft,
                              recovery: {
                                ...rec,
                                retryAfterRecovery: next,
                              },
                            })
                          }
                        />
                      </div>
                    </div>
                  );
                })()}
              {formError?.field === "recovery" && (
                <div role="alert" className="pl-text-xs pl-text-danger pl-mt-1-5">
                  {formError.message}
                </div>
              )}
            </div>
          )}

          {/* 高级调度策略 */}
          {(() => {
            const isHeadlessTarget =
              isHeadlessMode || (draft.targetKind ?? "device") === "headless";
            return (
              <CollapsibleSection
                title={t("schedules.advancedTitle")}
                subtitle={
                  isHeadlessTarget
                    ? t("schedules.advancedSubtitleHeadless")
                    : t("schedules.advancedSubtitle")
                }
                defaultOpen={false}
              >
                <div className={isHeadlessTarget ? "pl-grid pl-grid-3" : "pl-grid pl-grid-2"}>
                  {!isHeadlessTarget && (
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
                  )}
                  <label className="pl-field">
                    <span className="pl-label">
                      {isHeadlessTarget
                        ? t("schedules.fieldOverlapHeadless")
                        : t("schedules.fieldOverlap")}
                    </span>
                    <select
                      className="pl-select"
                      value={draft.overlap}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          overlap: e.target.value as ScheduleDefinition["overlap"],
                        })
                      }
                    >
                      <option value="skip">{t("schedules.overlapSkip")}</option>
                      <option value="queue">
                        {isHeadlessTarget
                          ? t("schedules.overlapQueueHeadless")
                          : t("schedules.overlapQueue")}
                      </option>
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
                  <span className="pl-text-sm">
                    {t("schedules.fieldCatchup", {
                      window: formatDuration(draft.catchupWindowSeconds * 1000),
                    })}
                  </span>
                  <ToggleSwitch
                    checked={draft.catchup}
                    ariaLabel={t("schedules.fieldCatchupAria")}
                    onChange={(next) => setDraft({ ...draft, catchup: next })}
                  />
                </div>

                {availableTaskKinds.length > 0 && (
                  <div
                    className="pl-field"
                    style={{ paddingTop: 8, borderTop: "1px solid var(--border-subtle)" }}
                  >
                    <div className="pl-between">
                      <span className="pl-label">{t("schedules.taskKindsTitle")}</span>
                      <span className="muted pl-text-xs">
                        {draft.taskKinds.length === 0
                          ? t("schedules.taskKindsAll")
                          : t("schedules.taskKindsSelected", { count: draft.taskKinds.length })}
                      </span>
                    </div>
                    <div className="pl-row pl-flex-wrap">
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
            );
          })()}

          {/* 编辑态底部只读内部 ID + 复制按钮 */}
          {editing && (
            <InternalIdMeta
              id={draft.id}
              onCopied={() => pushToast(t("schedules.copiedIdToast"), { tone: "info" })}
            />
          )}
        </div>
      )}
    </Modal>
  );
}
