import type {
  DevicePlatform,
  ScheduleDefinition,
  TargetKind,
  TimeWindowRange,
} from "@pilot/contracts";
import type { ScriptPlatformItem, ScriptTaskKindItem } from "../../lib/api/client.js";
import type { FleetDeviceItem } from "../../lib/api/types.js";
import type { TranslateFn } from "../../lib/i18n/index.js";

export const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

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
  const total = (((Number(m[1]) * 60 + Number(m[2]) + deltaMinutes) % 1440) + 1440) % 1440;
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
  return ["09:00"];
}

export function getEffectiveWindows(w: ScheduleDefinition): TimeWindowRange[] {
  if (Array.isArray(w.jitter.windows) && w.jitter.windows.length > 0) {
    return w.jitter.windows;
  }
  const start = w.times?.[0] || "09:00";
  return [{ start, end: addMinutesHHMM(start, 30) }];
}

function pickNextStartHHMM(existingStarts: string[]): string {
  const normalized = existingStarts.map((s) => s.trim());
  const existingSet = new Set(normalized);
  if (normalized.length === 0) return "09:00";
  const last = normalized[normalized.length - 1] || "09:00";
  if (normalized.length === 1 && last === "09:00") return "21:00";

  // 已有 2 个及以上时间点时，优先沿用相邻两个时间点的步长（例如 08:00、10:00 → 12:00）
  const deltas: number[] = [];
  if (normalized.length >= 2) {
    const prevMin = parseMinutesHHMM(normalized[normalized.length - 2] ?? "");
    const lastMin = parseMinutesHHMM(last);
    if (prevMin !== null && lastMin !== null) {
      const diff = (lastMin - prevMin + 1440) % 1440;
      if (diff > 0 && diff < 1440) {
        deltas.push(diff);
      }
    }
  }
  deltas.push(240, 60, 30);

  for (const delta of deltas) {
    const candidate = addMinutesHHMM(last, delta);
    if (!existingSet.has(candidate)) {
      return candidate;
    }
  }
  // 候选步长均冲突时，以 30 分钟步进扫描全天寻找未占用时间点
  for (let offset = 30; offset < 1440; offset += 30) {
    const candidate = addMinutesHHMM(last, offset);
    if (!existingSet.has(candidate)) {
      return candidate;
    }
  }
  return addMinutesHHMM(last, 60);
}

export function suggestNextTime(existing: string[]): string {
  return pickNextStartHHMM(existing);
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
  const nextStart = pickNextStartHHMM(existing.map((item) => item.start));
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
    times: ["09:00"],
    jitter: {
      enabled: true,
      mode: "offset",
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
