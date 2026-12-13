import type {
  DevicePlatform,
  ScheduleDefinition,
  TargetKind,
  TimeWindowRange,
} from "@pilot/contracts";
import type { ScriptPlatformItem, ScriptTaskKindItem } from "../../lib/api/client.js";
import type { FleetDeviceItem } from "../../lib/api/types.js";
import type { TranslateFn } from "../../lib/i18n/index.js";

export const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export type TriggerMode = "off" | "offset" | "window";

export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
export const INTERVAL_PRESETS = [5, 15, 30, 60, 120] as const;
export const CRON_PRESETS = [
  "*/15 * * * *",
  "0 * * * *",
  "0 9 * * *",
  "0 9 * * 1-5",
  "@daily",
] as const;

export interface ScriptTargetOption {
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
  accountEnv?: string;
}

export function addMinutesHHMM(hhmm: string, deltaMinutes: number): string {
  const m = HHMM_RE.exec(hhmm.trim());
  if (!m) return "09:30";
  const total = (Number(m[1]) * 60 + Number(m[2]) + deltaMinutes + 1440) % 1440;
  const hh = String(Math.floor(total / 60)).padStart(2, "0");
  const mm = String(total % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function getTriggerMode(w: ScheduleDefinition): TriggerMode {
  if (!w.jitter.enabled || w.jitter.mode === "off") return "off";
  return w.jitter.mode === "window" ? "window" : "offset";
}

export function parseMinutesHHMM(hhmm: string): number | null {
  const m = HHMM_RE.exec(hhmm.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function getEffectiveTimes(w: ScheduleDefinition): string[] {
  if (Array.isArray(w.times) && w.times.length > 0) {
    return w.times;
  }
  return [w.time || "09:00"];
}

export function getEffectiveWindows(w: ScheduleDefinition): TimeWindowRange[] {
  if (Array.isArray(w.jitter.windows) && w.jitter.windows.length > 0) {
    return w.jitter.windows;
  }
  const start = w.jitter.windowStart || w.time || "09:00";
  const end = w.jitter.windowEnd || addMinutesHHMM(start, 30);
  return [{ start, end }];
}

export function suggestNextTime(existing: string[]): string {
  if (existing.length === 0) return "09:00";
  if (existing.length === 1 && existing[0] === "09:00") return "21:00";
  const last = existing[existing.length - 1] ?? "09:00";
  const candidate = addMinutesHHMM(last, 240);
  return existing.includes(candidate) ? addMinutesHHMM(last, 60) : candidate;
}

export function suggestNextWindow(existing: TimeWindowRange[]): TimeWindowRange {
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

export function isTargetOptionCompatible(
  opt: Pick<ScriptTargetOption, "platforms"> | undefined,
  targetKind: TargetKind,
  devicePlatforms: ReadonlySet<DevicePlatform>,
): boolean {
  const plats = opt?.platforms;
  if (!plats || plats.length === 0) return true;
  if (targetKind === "headless") {
    return plats.includes("headless");
  }
  const deviceOnlyPlats = plats.filter((p) => p !== "headless");
  if (deviceOnlyPlats.length === 0) return false;
  if (devicePlatforms.size === 0) return true;
  return deviceOnlyPlats.some((p) => devicePlatforms.has(p as DevicePlatform));
}

export function makeDefaultDraft(
  devices: FleetDeviceItem[],
  availableTargetOptions: ScriptTargetOption[],
  defaultLabel: string,
  preset?: {
    steps?: string[];
    targetId?: string;
    targetIds?: string[];
    targetKind?: TargetKind;
  },
): ScheduleDefinition {
  const defaultTargets =
    preset?.targetIds && preset.targetIds.length > 0
      ? preset.targetIds
      : preset?.targetId
        ? [preset.targetId]
        : devices.filter((d) => d.enabled).map((d) => d.deviceId);
  const targetKind: TargetKind =
    preset?.targetKind ?? (defaultTargets.length === 0 ? "headless" : "device");
  const effectiveTargetIds = targetKind === "headless" ? [] : defaultTargets;
  const defaultDevicePlatforms = new Set<DevicePlatform>(
    devices.filter((d) => effectiveTargetIds.includes(d.deviceId)).map((d) => d.platform),
  );
  return {
    id: `sched-${Date.now().toString(36)}`,
    label: defaultLabel,
    enabled: true,
    scheduleType: "window",
    targetKind,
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
    taskTimeoutSeconds: targetKind === "headless" ? 300 : 1800,
    retryLimit: 1,
    retryDelaySeconds: 30,
    steps:
      preset?.steps && preset.steps.length > 0
        ? preset.steps
        : availableTargetOptions
            .filter((o) => isTargetOptionCompatible(o, targetKind, defaultDevicePlatforms))
            .slice(0, 3)
            .map((o) => o.id),
    targetIds: effectiveTargetIds,
    taskKinds: [],
  };
}

export function formatRemaining(
  nextRunAt: number | undefined,
  formatTime: (value?: string | number | Date | null) => string,
  t: TranslateFn,
  nowMs = Date.now(),
): string {
  if (!nextRunAt || nextRunAt <= 0) return t("schedules.remaining.ready");
  const diffSec = Math.round((nextRunAt - nowMs) / 1000);
  if (diffSec <= 0) return t("schedules.remaining.due");
  const timeStr = formatTime(nextRunAt);
  if (diffSec < 60) return t("schedules.remaining.sec", { sec: diffSec, time: timeStr });
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return t("schedules.remaining.min", { mins, time: timeStr });
  const hours = (mins / 60).toFixed(1);
  return t("schedules.remaining.hour", { hours, time: timeStr });
}
