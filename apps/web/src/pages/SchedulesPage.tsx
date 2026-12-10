import type {
  DevicePlatform,
  PatrolEntryState,
  ScheduleWindow,
  TimeWindowRange,
} from "@pilot/contracts";
import {
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Edit3,
  GripVertical,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  SegmentedControl,
  Skeleton,
  TimeInput,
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

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

type TriggerMode = "off" | "offset" | "window";

interface ScriptTargetOption {
  id: string;
  /** 列表展示用的完整名称（含套件前缀） */
  label: string;
  /** 分组内展示用的精简名称 */
  shortLabel: string;
  /** 分组键（按脚本套件或目标 App 分组） */
  groupKey: string;
  groupTitle: string;
  appKey: string;
  appLabel: string;
  platforms?: ScriptPlatformItem[];
  taskKinds?: ScriptTaskKindItem[];
}

function addMinutesHHMM(hhmm: string, deltaMinutes: number): string {
  const m = HHMM_RE.exec(hhmm.trim());
  if (!m) return "09:30";
  const total = (Number(m[1]) * 60 + Number(m[2]) + deltaMinutes + 1440) % 1440;
  const hh = String(Math.floor(total / 60)).padStart(2, "0");
  const mm = String(total % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

function getTriggerMode(w: ScheduleWindow): TriggerMode {
  if (!w.jitter.enabled || w.jitter.mode === "off") return "off";
  return w.jitter.mode === "window" ? "window" : "offset";
}

function parseMinutesHHMM(hhmm: string): number | null {
  const m = HHMM_RE.exec(hhmm.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function getEffectiveTimes(w: ScheduleWindow): string[] {
  if (Array.isArray(w.times) && w.times.length > 0) {
    return w.times;
  }
  return [w.time || "09:00"];
}

function getEffectiveWindows(w: ScheduleWindow): TimeWindowRange[] {
  if (Array.isArray(w.jitter.windows) && w.jitter.windows.length > 0) {
    return w.jitter.windows;
  }
  const start = w.jitter.windowStart || w.time || "09:00";
  const end = w.jitter.windowEnd || addMinutesHHMM(start, 30);
  return [{ start, end }];
}

function suggestNextTime(existing: string[]): string {
  if (existing.length === 0) return "09:00";
  if (existing.length === 1 && existing[0] === "09:00") return "21:00";
  const last = existing[existing.length - 1] ?? "09:00";
  const candidate = addMinutesHHMM(last, 240);
  return existing.includes(candidate) ? addMinutesHHMM(last, 60) : candidate;
}

function suggestNextWindow(existing: TimeWindowRange[]): TimeWindowRange {
  if (existing.length === 0) return { start: "09:00", end: "09:30" };
  const last = existing[existing.length - 1] ?? { start: "09:00", end: "09:30" };
  const startMin = parseMinutesHHMM(last.start);
  const endMin = parseMinutesHHMM(last.end);
  let duration = 30;
  if (startMin !== null && endMin !== null) {
    const diff = endMin >= startMin ? endMin - startMin : 1440 - startMin + endMin;
    duration = diff > 0 ? diff : 30;
  }
  if (existing.length === 1 && last.start === "09:00") {
    return { start: "21:00", end: addMinutesHHMM("21:00", duration) };
  }
  const candidateStart = addMinutesHHMM(last.start, 240);
  const exists = existing.some((item) => item.start === candidateStart);
  const nextStart = exists ? addMinutesHHMM(last.start, 60) : candidateStart;
  return { start: nextStart, end: addMinutesHHMM(nextStart, duration) };
}

function makeDefaultDraft(
  devices: FleetDeviceItem[],
  availableTargetOptions: ScriptTargetOption[],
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
    times: ["09:00"],
    jitter: {
      enabled: true,
      mode: "offset",
      windowStart: "09:00",
      windowEnd: "09:30",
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
  const slotKeySeqRef = useRef(0);
  const makeSlotKeys = useCallback(
    (count: number) => Array.from({ length: count }, () => `slot-${++slotKeySeqRef.current}`),
    [],
  );
  const [timeSlotKeys, setTimeSlotKeys] = useState<string[]>([]);
  const [windowSlotKeys, setWindowSlotKeys] = useState<string[]>([]);
  const [savingWindow, setSavingWindow] = useState(false);
  const [busyActionKey, setBusyActionKey] = useState<string | null>(null);
  const [confirmDeleteWindow, setConfirmDeleteWindow] = useState<ScheduleWindow | null>(null);
  const [confirmResetTarget, setConfirmResetTarget] = useState<{
    deviceId: string;
    label: string;
  } | null>(null);

  // 双栏脚本选择器状态
  const [scriptSearch, setScriptSearch] = useState("");
  const [scriptAppFilter, setScriptAppFilter] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<{ index: number; pos: "before" | "after" } | null>(
    null,
  );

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
    setTimeSlotKeys(makeSlotKeys(getEffectiveTimes(next).length));
    setWindowSlotKeys(makeSlotKeys(getEffectiveWindows(next).length));
    setScriptSearch("");
    setScriptAppFilter("");
    setCollapsedGroups(new Set());
    setModalOpen(true);
    clearScheduleDraftSteps();
  }, [
    scheduleDraftSteps,
    loading,
    devices,
    availableTargetOptions,
    clearScheduleDraftSteps,
    makeSlotKeys,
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

  const appFilterOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const opt of availableTargetOptions) {
      if (!map.has(opt.appKey)) {
        map.set(opt.appKey, opt.appLabel);
      }
    }
    return Array.from(map.entries()).map(([key, label]) => ({ key, label }));
  }, [availableTargetOptions]);

  const groupedScriptOptions = useMemo(() => {
    const needle = scriptSearch.trim().toLowerCase();
    const groups = new Map<
      string,
      { groupKey: string; groupTitle: string; appLabel: string; items: ScriptTargetOption[] }
    >();
    for (const opt of availableTargetOptions) {
      if (scriptAppFilter && opt.appKey !== scriptAppFilter) continue;
      if (needle) {
        const hay =
          `${opt.label} ${opt.shortLabel} ${opt.groupTitle} ${opt.appLabel}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      let g = groups.get(opt.groupKey);
      if (!g) {
        g = {
          groupKey: opt.groupKey,
          groupTitle: opt.groupTitle,
          appLabel: opt.appLabel,
          items: [],
        };
        groups.set(opt.groupKey, g);
      }
      g.items.push(opt);
    }
    return Array.from(groups.values());
  }, [availableTargetOptions, scriptAppFilter, scriptSearch]);

  const selectedDevicePlatforms = useMemo<Set<DevicePlatform>>(() => {
    const set = new Set<DevicePlatform>();
    for (const devId of draft?.devices ?? []) {
      const dev = deviceMap.get(devId);
      if (dev) set.add(dev.platform);
    }
    return set;
  }, [draft?.devices, deviceMap]);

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

  const resetPickerUi = () => {
    setScriptSearch("");
    setScriptAppFilter("");
    setCollapsedGroups(new Set());
    setDragIndex(null);
    setDropTarget(null);
  };

  const openNew = () => {
    const next = makeDefaultDraft(devices, availableTargetOptions, t("schedules.defaultLabel"), {
      deviceId: activeDeviceId || undefined,
    });
    setEditingWindow(false);
    setDraft(next);
    setTimeSlotKeys(makeSlotKeys(getEffectiveTimes(next).length));
    setWindowSlotKeys(makeSlotKeys(getEffectiveWindows(next).length));
    resetPickerUi();
    setModalOpen(true);
  };

  const openEdit = (w: ScheduleWindow) => {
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
    setEditingWindow(true);
    setDraft(cloned);
    setTimeSlotKeys(makeSlotKeys(getEffectiveTimes(cloned).length));
    setWindowSlotKeys(makeSlotKeys(getEffectiveWindows(cloned).length));
    resetPickerUi();
    setModalOpen(true);
  };

  const openDuplicate = (w: ScheduleWindow) => {
    const cloned = structuredClone(w);
    cloned.id = `win-${Date.now().toString(36)}`;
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
    setEditingWindow(false);
    setDraft(cloned);
    setTimeSlotKeys(makeSlotKeys(getEffectiveTimes(cloned).length));
    setWindowSlotKeys(makeSlotKeys(getEffectiveWindows(cloned).length));
    resetPickerUi();
    setModalOpen(true);
  };

  const setDraftTriggerMode = (mode: TriggerMode) => {
    if (!draft) return;
    const prevMode = getTriggerMode(draft);
    if (mode === "off" || mode === "offset") {
      const times =
        prevMode === "window"
          ? getEffectiveWindows(draft).map((item) => item.start)
          : getEffectiveTimes(draft);
      setTimeSlotKeys(makeSlotKeys(times.length));
      setDraft({
        ...draft,
        time: times[0] ?? "09:00",
        times,
        jitter: {
          ...draft.jitter,
          enabled: mode === "offset",
          mode,
        },
      });
    } else {
      const existingWindows =
        Array.isArray(draft.jitter.windows) && draft.jitter.windows.length > 0
          ? draft.jitter.windows
          : null;
      const isLegacyDefault =
        draft.jitter.windowStart === "00:00" && draft.jitter.windowEnd === "00:10";
      const curTimes = getEffectiveTimes(draft);
      let nextWindows: TimeWindowRange[];
      if (existingWindows) {
        nextWindows = existingWindows;
      } else if (
        !isLegacyDefault &&
        HHMM_RE.test(draft.jitter.windowStart) &&
        HHMM_RE.test(draft.jitter.windowEnd) &&
        curTimes.length <= 1 &&
        curTimes[0] === draft.jitter.windowStart
      ) {
        nextWindows = [{ start: draft.jitter.windowStart, end: draft.jitter.windowEnd }];
      } else {
        nextWindows = curTimes.map((tVal) => {
          const start = HHMM_RE.test(tVal) ? tVal : "09:00";
          return { start, end: addMinutesHHMM(start, 30) };
        });
      }
      const first = nextWindows[0] ?? { start: "09:00", end: "09:30" };
      setWindowSlotKeys(makeSlotKeys(nextWindows.length));
      setDraft({
        ...draft,
        time: first.start,
        jitter: {
          ...draft.jitter,
          enabled: true,
          mode: "window",
          windowStart: first.start,
          windowEnd: first.end,
          windows: nextWindows,
        },
      });
    }
  };

  const updateDraftTimeAt = (index: number, value: string) => {
    if (!draft) return;
    const next = [...getEffectiveTimes(draft)];
    next[index] = value;
    setDraft({
      ...draft,
      time: next[0] ?? draft.time,
      times: next,
    });
  };

  const addDraftTime = () => {
    if (!draft) return;
    const cur = getEffectiveTimes(draft);
    if (cur.length >= 12) return;
    const next = [...cur, suggestNextTime(cur)];
    setTimeSlotKeys((prev) => [...prev, ...makeSlotKeys(1)]);
    setDraft({
      ...draft,
      time: next[0] ?? draft.time,
      times: next,
    });
  };

  const removeDraftTimeAt = (index: number) => {
    if (!draft) return;
    const cur = getEffectiveTimes(draft);
    if (cur.length <= 1) return;
    const next = cur.filter((_, idx) => idx !== index);
    setTimeSlotKeys((prev) => prev.filter((_, idx) => idx !== index));
    setDraft({
      ...draft,
      time: next[0] ?? "09:00",
      times: next,
    });
  };

  const updateDraftWindowAt = (index: number, field: "start" | "end", value: string) => {
    if (!draft) return;
    const next = getEffectiveWindows(draft).map((item, idx) =>
      idx === index ? { ...item, [field]: value } : item,
    );
    const first = next[0] ?? { start: "09:00", end: "09:30" };
    setDraft({
      ...draft,
      time: first.start,
      jitter: {
        ...draft.jitter,
        windowStart: first.start,
        windowEnd: first.end,
        windows: next,
      },
    });
  };

  const addDraftWindow = () => {
    if (!draft) return;
    const cur = getEffectiveWindows(draft);
    if (cur.length >= 12) return;
    const next = [...cur, suggestNextWindow(cur)];
    const first = next[0] ?? { start: "09:00", end: "09:30" };
    setWindowSlotKeys((prev) => [...prev, ...makeSlotKeys(1)]);
    setDraft({
      ...draft,
      time: first.start,
      jitter: {
        ...draft.jitter,
        windowStart: first.start,
        windowEnd: first.end,
        windows: next,
      },
    });
  };

  const removeDraftWindowAt = (index: number) => {
    if (!draft) return;
    const cur = getEffectiveWindows(draft);
    if (cur.length <= 1) return;
    const next = cur.filter((_, idx) => idx !== index);
    const first = next[0] ?? { start: "09:00", end: "09:30" };
    setWindowSlotKeys((prev) => prev.filter((_, idx) => idx !== index));
    setDraft({
      ...draft,
      time: first.start,
      jitter: {
        ...draft.jitter,
        windowStart: first.start,
        windowEnd: first.end,
        windows: next,
      },
    });
  };

  const toggleDraftStep = (stepId: string) => {
    if (!draft) return;
    const exists = draft.steps.includes(stepId);
    setDraft({
      ...draft,
      steps: exists ? draft.steps.filter((s) => s !== stepId) : [...draft.steps, stepId],
    });
  };

  const toggleGroupSteps = (groupItems: ScriptTargetOption[]) => {
    if (!draft) return;
    const ids = groupItems.map((i) => i.id);
    const allSelected = ids.every((id) => draft.steps.includes(id));
    if (allSelected) {
      const idSet = new Set(ids);
      setDraft({ ...draft, steps: draft.steps.filter((s) => !idSet.has(s)) });
    } else {
      const existing = new Set(draft.steps);
      const toAdd = ids.filter((id) => !existing.has(id));
      setDraft({ ...draft, steps: [...draft.steps, ...toAdd] });
    }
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

  const toggleGroupCollapse = (groupKey: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  };

  const copyInternalId = (id: string) => {
    void navigator.clipboard?.writeText(id).then(() => {
      pushToast(t("schedules.copiedIdToast"), { tone: "info" });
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
    const mode = getTriggerMode(draft);
    let cleanTime = draft.time.trim();
    let cleanTimes: string[] | undefined;
    let cleanWindows: TimeWindowRange[] | undefined;

    if (mode === "window") {
      const rawWindows = getEffectiveWindows(draft).map((item) => ({
        start: item.start.trim(),
        end: item.end.trim(),
      }));
      for (const item of rawWindows) {
        if (!HHMM_RE.test(item.start) || !HHMM_RE.test(item.end)) {
          pushToast(t("schedules.errWindowFormat"), { tone: "danger" });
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
      cleanTime = deduped[0]?.start ?? "09:00";
      cleanTimes = undefined;
    } else {
      const rawTimes = getEffectiveTimes(draft).map((item) => item.trim());
      for (const item of rawTimes) {
        if (!HHMM_RE.test(item)) {
          pushToast(t("schedules.errTimeFormat"), { tone: "danger" });
          return;
        }
      }
      const deduped = Array.from(new Set(rawTimes)).sort();
      cleanTimes = deduped;
      cleanTime = deduped[0] ?? "09:00";
    }

    setSavingWindow(true);
    try {
      const win: ScheduleWindow = {
        ...draft,
        id: draft.id.trim() || `win-${Date.now().toString(36)}`,
        label: draft.label.trim() || t("schedules.defaultLabel"),
        time: cleanTime,
        times: cleanTimes,
        jitter:
          mode === "window" && cleanWindows
            ? {
                ...draft.jitter,
                windowStart: cleanWindows[0]?.start ?? "09:00",
                windowEnd: cleanWindows[0]?.end ?? "09:30",
                windows: cleanWindows,
              }
            : draft.jitter,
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
  const draftMode = draft ? getTriggerMode(draft) : "offset";
  const draftTimes = draft ? getEffectiveTimes(draft) : ["09:00"];
  const draftWindows = draft ? getEffectiveWindows(draft) : [{ start: "09:00", end: "09:30" }];
  const crossDayWindows =
    draft && draftMode === "window"
      ? draftWindows.filter(
          (item) => HHMM_RE.test(item.start) && HHMM_RE.test(item.end) && item.end < item.start,
        )
      : [];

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
                const mode = getTriggerMode(w);
                const slots = getEffectiveTimes(w);
                const winRanges = getEffectiveWindows(w);
                const jitterSummary =
                  mode === "window"
                    ? winRanges.length > 1
                      ? t("schedules.windowsSummaryTag", { count: winRanges.length })
                      : t("schedules.windowSummaryTag", {
                          start: winRanges[0]?.start ?? w.jitter.windowStart,
                          end: winRanges[0]?.end ?? w.jitter.windowEnd,
                        })
                    : mode === "offset"
                      ? t("schedules.offsetSummaryTag", {
                          min: w.jitter.offsetMin,
                          max: w.jitter.offsetMax,
                        })
                      : t("schedules.jitterOffTag");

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
                        {mode === "window"
                          ? winRanges.map((win) => (
                              <Badge key={`${win.start}-${win.end}`} tone="amber">
                                {win.start}–{win.end}
                              </Badge>
                            ))
                          : slots.map((slot) => (
                              <Badge key={slot} tone="amber">
                                {slot}
                              </Badge>
                            ))}
                        {!w.enabled && <Badge tone="warn">{t("schedules.disabledBadge")}</Badge>}
                      </div>
                      <div className="pl-row" style={{ flexShrink: 0, flexWrap: "nowrap" }}>
                        <ToggleSwitch
                          checked={w.enabled}
                          ariaLabel={
                            w.enabled
                              ? t("schedules.disableAria", { label: w.label })
                              : t("schedules.enableAria", { label: w.label })
                          }
                          onChange={(next) => void toggleWindowEnabled(w, next)}
                        />
                        <Button size="sm" onClick={() => openDuplicate(w)}>
                          <Copy size={12} /> {t("schedules.duplicateBtn")}
                        </Button>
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
                          iconOnly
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
                        {jitterSummary}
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
        size="lg"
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
            {/* 计划名称 + 启用开关 */}
            <div className="pl-row" style={{ alignItems: "flex-end", gap: 12 }}>
              <label className="pl-field" style={{ flex: 1 }}>
                <span className="pl-label">{t("schedules.fieldName")}</span>
                <input
                  className="pl-input"
                  value={draft.label}
                  onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                  placeholder={t("schedules.fieldNamePlaceholder")}
                />
              </label>
              <div
                className="pl-row"
                style={{ minHeight: 38, gap: 8, paddingBottom: 1, flexShrink: 0 }}
              >
                <span style={{ fontSize: 13, fontWeight: 500 }}>{t("schedules.fieldEnable")}</span>
                <ToggleSwitch
                  checked={draft.enabled}
                  ariaLabel={t("schedules.fieldEnable")}
                  onChange={(next) => setDraft({ ...draft, enabled: next })}
                />
              </div>
            </div>

            {/* 统一触发时间区（固定时间 / 固定+偏移 / 时间段内随机） */}
            <div className="pl-schedule-trigger-box">
              <div className="pl-between" style={{ gap: 8 }}>
                <span
                  className="pl-label"
                  style={{ color: "var(--text-primary)", fontWeight: 600 }}
                >
                  {t("schedules.triggerMode")}
                </span>
                <SegmentedControl<TriggerMode>
                  value={draftMode}
                  ariaLabel={t("schedules.triggerMode")}
                  onChange={setDraftTriggerMode}
                  options={[
                    { value: "off", label: t("schedules.modeFixed") },
                    { value: "offset", label: t("schedules.modeOffset") },
                    { value: "window", label: t("schedules.modeWindow") },
                  ]}
                />
              </div>

              {draftMode === "window" ? (
                <>
                  <div className="pl-field">
                    <span className="pl-label">{t("schedules.fieldWindows")}</span>
                    <div className="pl-schedule-time-list">
                      {draftWindows.map((win, idx) => (
                        <div
                          key={windowSlotKeys[idx] ?? `win-${win.start}-${win.end}`}
                          className="pl-schedule-time-pill"
                        >
                          <TimeInput
                            ariaLabel={t("schedules.fieldWindowStart")}
                            value={win.start}
                            onChange={(val) => updateDraftWindowAt(idx, "start", val)}
                          />
                          <span className="muted" style={{ fontSize: 12 }}>
                            ~
                          </span>
                          <TimeInput
                            ariaLabel={t("schedules.fieldWindowEnd")}
                            value={win.end}
                            onChange={(val) => updateDraftWindowAt(idx, "end", val)}
                          />
                          {draftWindows.length > 1 && (
                            <button
                              type="button"
                              className="pl-sortable-chip-remove"
                              aria-label={t("schedules.removeWindowAria", {
                                start: win.start,
                                end: win.end,
                              })}
                              onClick={() => removeDraftWindowAt(idx)}
                            >
                              <X size={12} />
                            </button>
                          )}
                        </div>
                      ))}
                      {draftWindows.length < 12 && (
                        <Button size="sm" onClick={addDraftWindow}>
                          <Plus size={12} /> {t("schedules.addWindowBtn")}
                        </Button>
                      )}
                    </div>
                  </div>
                  {crossDayWindows.map((win) => (
                    <div key={`${win.start}-${win.end}`} className="pl-schedule-warn-note">
                      {t("schedules.windowCrossDayHint", {
                        start: win.start,
                        end: win.end,
                      })}
                    </div>
                  ))}
                </>
              ) : (
                <>
                  <div className="pl-field">
                    <span className="pl-label">{t("schedules.fieldTimes")}</span>
                    <div className="pl-schedule-time-list">
                      {draftTimes.map((timeVal, idx) => (
                        <div
                          key={timeSlotKeys[idx] ?? `time-${timeVal}`}
                          className="pl-schedule-time-pill"
                        >
                          <TimeInput
                            ariaLabel={t("schedules.fieldTimes")}
                            value={timeVal}
                            onChange={(val) => updateDraftTimeAt(idx, val)}
                          />
                          {draftTimes.length > 1 && (
                            <button
                              type="button"
                              className="pl-sortable-chip-remove"
                              aria-label={t("schedules.removeTimeAria", { time: timeVal })}
                              onClick={() => removeDraftTimeAt(idx)}
                            >
                              <X size={12} />
                            </button>
                          )}
                        </div>
                      ))}
                      {draftTimes.length < 12 && (
                        <Button size="sm" onClick={addDraftTime}>
                          <Plus size={12} /> {t("schedules.addTimeBtn")}
                        </Button>
                      )}
                    </div>
                  </div>
                  {draftMode === "offset" && (
                    <div className="pl-grid pl-grid-2">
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
                    </div>
                  )}
                </>
              )}
            </div>

            {/* 执行设备 */}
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

            {/* 双栏脚本任务选择器：左栏分组勾选 + 右栏拖拽队列 */}
            <div className="pl-field">
              <span className="pl-label">
                {t("schedules.fieldSteps", { count: draft.steps.length })}
              </span>
              {availableTargetOptions.length === 0 ? (
                <div className="muted" style={{ fontSize: 12.5 }}>
                  {t("schedules.noInstalledScripts")}
                </div>
              ) : (
                <div className="pl-schedule-picker">
                  {/* 左栏：可选脚本库 */}
                  <div className="pl-schedule-picker-pane">
                    <div className="pl-schedule-picker-head">
                      <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                        {t("schedules.pickerLibraryTitle", {
                          count: availableTargetOptions.length,
                        })}
                      </span>
                    </div>
                    <div className="pl-schedule-picker-toolbar">
                      <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
                        <Search
                          size={13}
                          className="muted"
                          style={{
                            position: "absolute",
                            left: 8,
                            top: "50%",
                            transform: "translateY(-50%)",
                            pointerEvents: "none",
                          }}
                        />
                        <input
                          className="pl-input"
                          style={{ paddingLeft: 26 }}
                          value={scriptSearch}
                          onChange={(e) => setScriptSearch(e.target.value)}
                          placeholder={t("schedules.pickerSearchPlaceholder")}
                        />
                      </div>
                      {appFilterOptions.length > 1 && (
                        <select
                          className="pl-select"
                          style={{ width: "auto", maxWidth: 128 }}
                          value={scriptAppFilter}
                          onChange={(e) => setScriptAppFilter(e.target.value)}
                        >
                          <option value="">{t("schedules.pickerAllApps")}</option>
                          {appFilterOptions.map((opt) => (
                            <option key={opt.key} value={opt.key}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                    <div className="pl-schedule-picker-body">
                      {groupedScriptOptions.length === 0 ? (
                        <div
                          className="muted"
                          style={{ fontSize: 12, padding: "12px 6px", textAlign: "center" }}
                        >
                          {t("schedules.pickerNoMatch")}
                        </div>
                      ) : (
                        groupedScriptOptions.map((group) => {
                          const collapsed = collapsedGroups.has(group.groupKey);
                          const selectedCount = group.items.filter((i) =>
                            draft.steps.includes(i.id),
                          ).length;
                          const allSelected =
                            group.items.length > 0 && selectedCount === group.items.length;
                          return (
                            <div key={group.groupKey} className="pl-schedule-group">
                              <div className="pl-schedule-group-head">
                                <button
                                  type="button"
                                  className="pl-schedule-group-toggle"
                                  aria-expanded={!collapsed}
                                  onClick={() => toggleGroupCollapse(group.groupKey)}
                                >
                                  {collapsed ? (
                                    <ChevronRight size={13} style={{ flexShrink: 0 }} />
                                  ) : (
                                    <ChevronDown size={13} style={{ flexShrink: 0 }} />
                                  )}
                                  <span className="truncate">{group.groupTitle}</span>
                                  <span
                                    className="muted tabular"
                                    style={{ fontSize: 11, fontWeight: 400 }}
                                  >
                                    ({selectedCount}/{group.items.length})
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  className="pl-btn pl-btn-ghost pl-btn-sm"
                                  style={{
                                    height: 22,
                                    minHeight: 22,
                                    padding: "0 6px",
                                    fontSize: 11,
                                  }}
                                  onClick={() => toggleGroupSteps(group.items)}
                                >
                                  {allSelected
                                    ? t("schedules.pickerClearGroup")
                                    : t("schedules.pickerSelectAll")}
                                </button>
                              </div>
                              {!collapsed && (
                                <div className="pl-schedule-group-items">
                                  {group.items.map((opt) => {
                                    const selected = draft.steps.includes(opt.id);
                                    const incompatible =
                                      selectedDevicePlatforms.size > 0 &&
                                      Boolean(opt.platforms && opt.platforms.length > 0) &&
                                      !opt.platforms?.some((p) => selectedDevicePlatforms.has(p));
                                    return (
                                      <button
                                        key={opt.id}
                                        type="button"
                                        className="pl-schedule-item-row"
                                        data-selected={selected || undefined}
                                        data-incompatible={incompatible || undefined}
                                        onClick={() => toggleDraftStep(opt.id)}
                                      >
                                        <span className="pl-schedule-item-check" aria-hidden="true">
                                          {selected && <Check size={11} strokeWidth={3} />}
                                        </span>
                                        <span className="truncate" style={{ flex: 1 }}>
                                          {opt.shortLabel}
                                        </span>
                                        {incompatible && opt.platforms && (
                                          <Badge tone="warn">
                                            {t("schedules.pickerIncompatibleHint", {
                                              platforms: opt.platforms
                                                .map((p) => formatPlatform(p))
                                                .join("/"),
                                            })}
                                          </Badge>
                                        )}
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* 右栏：已选执行队列（拖拽排序） */}
                  <div className="pl-schedule-picker-pane">
                    <div className="pl-schedule-picker-head">
                      <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                        {t("schedules.pickerQueueTitle", { count: draft.steps.length })}
                      </span>
                      <div className="pl-row" style={{ gap: 6 }}>
                        {draft.steps.length > 1 && (
                          <span className="muted" style={{ fontSize: 11 }}>
                            {t("schedules.pickerDragHint")}
                          </span>
                        )}
                        {draft.steps.length > 0 && (
                          <button
                            type="button"
                            className="pl-btn pl-btn-ghost pl-btn-sm"
                            style={{ height: 22, minHeight: 22, padding: "0 6px", fontSize: 11 }}
                            onClick={() => setDraft({ ...draft, steps: [] })}
                          >
                            {t("schedules.pickerClearAll")}
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="pl-schedule-picker-body">
                      {draft.steps.length === 0 ? (
                        <div
                          className="muted"
                          style={{ fontSize: 12, padding: "24px 8px", textAlign: "center" }}
                        >
                          {t("schedules.pickerQueueEmpty")}
                        </div>
                      ) : (
                        draft.steps.map((stepId, idx) => {
                          const opt = targetOptionMap.get(stepId);
                          const isDragging = dragIndex === idx;
                          const dropPos =
                            dropTarget && dropTarget.index === idx ? dropTarget.pos : undefined;
                          return (
                            <div
                              key={stepId}
                              draggable
                              className="pl-schedule-queue-item"
                              data-dragging={isDragging || undefined}
                              data-drop={dropPos}
                              onDragStart={(e) => {
                                setDragIndex(idx);
                                e.dataTransfer.effectAllowed = "move";
                                e.dataTransfer.setData("text/plain", String(idx));
                              }}
                              onDragOver={(e) => {
                                e.preventDefault();
                                if (dragIndex === null || dragIndex === idx) return;
                                const rect = e.currentTarget.getBoundingClientRect();
                                const pos =
                                  e.clientY - rect.top < rect.height / 2 ? "before" : "after";
                                setDropTarget({ index: idx, pos });
                              }}
                              onDrop={(e) => {
                                e.preventDefault();
                                if (dragIndex === null || !dropTarget) return;
                                let targetIdx = dropTarget.index;
                                if (dropTarget.pos === "after") targetIdx += 1;
                                if (dragIndex < targetIdx) targetIdx -= 1;
                                reorderDraftStep(dragIndex, targetIdx);
                                setDragIndex(null);
                                setDropTarget(null);
                              }}
                              onDragEnd={() => {
                                setDragIndex(null);
                                setDropTarget(null);
                              }}
                            >
                              <GripVertical size={13} className="muted pl-drag-handle" />
                              <span className="pl-schedule-queue-idx tabular">{idx + 1}</span>
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div
                                  className="truncate"
                                  style={{ fontSize: 12.5, fontWeight: 500 }}
                                >
                                  {opt?.shortLabel ?? stepId}
                                </div>
                                {opt && opt.groupTitle !== opt.shortLabel && (
                                  <div className="muted truncate" style={{ fontSize: 11 }}>
                                    {opt.groupTitle}
                                  </div>
                                )}
                              </div>
                              <button
                                type="button"
                                className="pl-sortable-chip-remove"
                                aria-label={t("ui.sortableRemove", {
                                  label: opt?.shortLabel ?? stepId,
                                })}
                                onClick={() => toggleDraftStep(stepId)}
                              >
                                <X size={13} />
                              </button>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* 高级调度策略（整齐 2×2 网格） */}
            <CollapsibleSection
              title={t("schedules.advancedTitle")}
              subtitle={t("schedules.advancedSubtitle")}
              defaultOpen={false}
            >
              <div className="pl-grid pl-grid-2">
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
                <CollapsibleSection
                  title={t("schedules.taskKindsTitle")}
                  subtitle={
                    draft.taskKinds.length === 0
                      ? t("schedules.taskKindsAll")
                      : t("schedules.taskKindsSelected", { count: draft.taskKinds.length })
                  }
                  defaultOpen={draft.taskKinds.length > 0}
                >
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
                </CollapsibleSection>
              )}
            </CollapsibleSection>

            {/* 编辑态底部只读内部 ID + 复制按钮 */}
            {editingWindow && (
              <div className="pl-id-meta">
                <span className="pl-id-meta-val mono">
                  <span>{t("schedules.internalIdLabel")}:</span>
                  <span>{draft.id}</span>
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  style={{ height: 24, minHeight: 24, padding: "0 8px", fontSize: 11.5 }}
                  onClick={() => copyInternalId(draft.id)}
                >
                  <Copy size={11} /> {t("schedules.copyIdBtn")}
                </Button>
              </div>
            )}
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
