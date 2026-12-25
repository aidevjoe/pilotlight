import {
  type DevicePlatform,
  isHeadlessTargetId,
  type PatrolEntryState,
  type ScheduleDefinition,
  type TargetKind,
  type TimeWindowRange,
} from "@pilot/contracts";
import type {
  ScriptListItem,
  ScriptPlatformItem,
  ScriptTaskKindItem,
} from "../../lib/api/client.js";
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

export type PatrolAutoStatus = "auto" | "global-off" | "manual-only";

export function resolvePatrolAutoStatus(
  patrol: Pick<PatrolEntryState, "targetKind" | "targetId" | "activityId">,
  opts: {
    patrolEnabled: boolean;
    isHeadlessMode?: boolean;
    scriptMap: ReadonlyMap<string, ScriptListItem>;
    deviceMap: ReadonlyMap<string, FleetDeviceItem>;
  },
): PatrolAutoStatus {
  if (!opts.patrolEnabled) return "global-off";
  const isHeadlessPatrol = patrol.targetKind === "headless" || isHeadlessTargetId(patrol.targetId);
  if (opts.isHeadlessMode && !isHeadlessPatrol) return "manual-only";
  if (!patrol.activityId.startsWith("script:")) return "manual-only";

  const rest = patrol.activityId.slice("script:".length);
  const sepIdx = rest.indexOf(":");
  const scriptId = sepIdx >= 0 ? rest.slice(0, sepIdx) : rest;
  const entryId = sepIdx >= 0 ? rest.slice(sepIdx + 1) : undefined;
  const script = opts.scriptMap.get(scriptId);
  if (!script?.enabled) return "manual-only";

  if (entryId) {
    const entry = script.entries?.find((e) => e.id === entryId);
    if (!entry?.enabled) return "manual-only";
    if ((entry.triggerMode ?? script.triggerMode) !== "cooldown") return "manual-only";
  } else if (script.triggerMode !== "cooldown") {
    return "manual-only";
  }

  const boundTargets = script.targetDevices ?? [];
  if (isHeadlessPatrol) {
    const explicitlyBound =
      boundTargets.includes(patrol.targetId) || boundTargets.some((id) => isHeadlessTargetId(id));
    return explicitlyBound ? "auto" : "manual-only";
  }
  const device = opts.deviceMap.get(patrol.targetId);
  if (!device?.enabled) return "manual-only";
  return boundTargets.includes(patrol.targetId) ? "auto" : "manual-only";
}

export function formatPatrolNextRun(
  nextRunAt: number | undefined,
  autoStatus: PatrolAutoStatus,
  formatTime: (value?: string | number | Date | null) => string,
  t: TranslateFn,
  nowMs = Date.now(),
  patrol?: Pick<PatrolEntryState, "state" | "suspendedReason" | "failStreak">,
): { text: string; title?: string } {
  if (patrol?.state === "suspended") {
    if (patrol.suspendedReason === "env_expired") {
      return {
        text: t("schedules.remaining.suspendedEnv"),
        title: t("schedules.remaining.suspendedEnvHint"),
      };
    }
    return {
      text: t("schedules.remaining.suspendedCircuit"),
      title: t("schedules.remaining.suspendedCircuitHint", {
        count: Math.max(1, patrol.failStreak ?? 0),
      }),
    };
  }
  if (autoStatus === "auto") {
    const text = formatRemaining(nextRunAt, formatTime, t, nowMs);
    if ((patrol?.failStreak ?? 0) > 0 && nextRunAt && nextRunAt > nowMs) {
      return {
        text,
        title: t("schedules.remaining.backoffHint", {
          count: patrol?.failStreak ?? 0,
        }),
      };
    }
    return { text };
  }
  const hint =
    autoStatus === "global-off"
      ? t("schedules.patrolGlobalOffHint")
      : t("schedules.patrolManualOnlyHint");
  if (!nextRunAt || nextRunAt <= 0 || Math.round((nextRunAt - nowMs) / 1000) <= 0) {
    return {
      text:
        autoStatus === "global-off"
          ? t("schedules.remaining.dueGlobalOff")
          : t("schedules.remaining.dueManualOnly"),
      title: hint,
    };
  }
  return {
    text: formatRemaining(nextRunAt, formatTime, t, nowMs),
    title: hint,
  };
}

export type ScheduleStepSegment =
  { kind: "group"; groupTitle: string; items: string[] } | { kind: "single"; label: string };

/**
 * 将连续属于同一脚本套件（`pkg:*`）的子任务归并前缀，避免卡片行内重复展示套件名。
 */
export function groupScheduleSteps(
  steps: string[],
  targetOptionMap: ReadonlyMap<string, ScriptTargetOption>,
  targetLabelMap?: ReadonlyMap<string, string>,
): ScheduleStepSegment[] {
  const segments: ScheduleStepSegment[] = [];
  let i = 0;
  while (i < steps.length) {
    const stepId = steps[i] ?? "";
    const opt = targetOptionMap.get(stepId);
    if (opt?.groupKey.startsWith("pkg:")) {
      const groupKey = opt.groupKey;
      const items: string[] = [opt.shortLabel];
      let j = i + 1;
      while (j < steps.length) {
        const nextOpt = targetOptionMap.get(steps[j] ?? "");
        if (nextOpt?.groupKey === groupKey) {
          items.push(nextOpt.shortLabel);
          j += 1;
        } else {
          break;
        }
      }
      if (items.length >= 2) {
        segments.push({ kind: "group", groupTitle: opt.groupTitle, items });
      } else {
        segments.push({ kind: "single", label: opt.label });
      }
      i = j;
    } else {
      segments.push({
        kind: "single",
        label: opt?.label ?? targetLabelMap?.get(stepId) ?? stepId,
      });
      i += 1;
    }
  }
  return segments;
}

/**
 * 将下次触发时间戳格式化为精简可读形式（1 小时内显示相对分钟，今/明日显示「今天/明天 HH:mm」，同年省略年份）。
 */
export function formatCompactNextFire(
  nextFireAt: number,
  t: TranslateFn,
  nowMs = Date.now(),
): string {
  const diffMs = nextFireAt - nowMs;
  if (diffMs <= 60_000) {
    return t("schedules.nextFireSoon");
  }
  const target = new Date(nextFireAt);
  const now = new Date(nowMs);
  const hh = String(target.getHours()).padStart(2, "0");
  const mm = String(target.getMinutes()).padStart(2, "0");
  const timeStr = `${hh}:${mm}`;

  const startOfNow = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfTarget = new Date(
    target.getFullYear(),
    target.getMonth(),
    target.getDate(),
  ).getTime();
  const dayDiff = Math.round((startOfTarget - startOfNow) / 86_400_000);

  if (dayDiff === 0) {
    if (diffMs < 60 * 60_000) {
      return t("schedules.nextFireInMin", { mins: Math.max(1, Math.round(diffMs / 60_000)) });
    }
    return t("schedules.nextFireToday", { time: timeStr });
  }
  if (dayDiff === 1) {
    return t("schedules.nextFireTomorrow", { time: timeStr });
  }
  const month = String(target.getMonth() + 1).padStart(2, "0");
  const day = String(target.getDate()).padStart(2, "0");
  if (target.getFullYear() === now.getFullYear()) {
    return `${month}/${day} ${timeStr}`;
  }
  return `${target.getFullYear()}/${month}/${day} ${timeStr}`;
}

/**
 * 将多设备的最早与最晚下次触发时间格式化为紧凑区间：
 * - 同一分钟内合并为单个时间（如 `明天 09:03`）；
 * - 同一自然日且非相对分钟格式时省略重复日期前缀（如 `明天 09:03–09:05`）；
 * - 跨天或 1 小时内相对分钟时以 `–` 连接（如 `今天 23:58 – 明天 00:02`）。
 */
export function formatCompactNextFireRange(
  earliestFireAt: number,
  latestFireAt: number,
  t: TranslateFn,
  nowMs = Date.now(),
): string {
  const earliestLabel = formatCompactNextFire(earliestFireAt, t, nowMs);
  if (latestFireAt <= earliestFireAt) {
    return earliestLabel;
  }
  const latestLabel = formatCompactNextFire(latestFireAt, t, nowMs);
  if (earliestLabel === latestLabel) {
    return earliestLabel;
  }
  const start = new Date(earliestFireAt);
  const end = new Date(latestFireAt);
  const sameDay =
    start.getFullYear() === end.getFullYear() &&
    start.getMonth() === end.getMonth() &&
    start.getDate() === end.getDate();
  if (sameDay && earliestFireAt - nowMs >= 60 * 60_000) {
    const endHH = String(end.getHours()).padStart(2, "0");
    const endMM = String(end.getMinutes()).padStart(2, "0");
    return `${earliestLabel}–${endHH}:${endMM}`;
  }
  return `${earliestLabel} – ${latestLabel}`;
}

/**
 * 将巡检任务名称拆分为主标题与弱化套件副标（例如「点淘 · 元宝任务套件 · 打工赚元宝 · 巡检」→ 主标题「打工赚元宝 · 巡检」+ 副标「点淘 · 元宝任务套件」）。
 */
export function splitPatrolTaskTitle(
  activityId: string,
  targetOptionMap?: ReadonlyMap<string, ScriptTargetOption>,
  targetLabelMap?: ReadonlyMap<string, string>,
): { title: string; suite?: string } {
  const opt = targetOptionMap?.get(activityId);
  if (opt?.groupKey.startsWith("pkg:") && opt.shortLabel && opt.groupTitle) {
    return { title: opt.shortLabel, suite: opt.groupTitle };
  }
  const label = opt?.label ?? targetLabelMap?.get(activityId) ?? activityId;
  return { title: label };
}

/** 巡检条目紧迫度分级：异常/熔断(0) > 运行中/可领(1) > 已到期(2) > 冷却等待(3)。 */
export function getPatrolUrgencyRank(
  patrol: Pick<PatrolEntryState, "state" | "nextRunAt">,
  nowMs = Date.now(),
): number {
  if (patrol.state === "blocked" || patrol.state === "suspended") return 0;
  if (patrol.state === "running" || patrol.state === "claimable") return 1;
  if (!patrol.nextRunAt || patrol.nextRunAt <= nowMs) return 2;
  return 3;
}

export function sortPatrolsByUrgency(
  patrols: readonly PatrolEntryState[],
  nowMs = Date.now(),
): PatrolEntryState[] {
  return [...patrols].sort((a, b) => {
    const rankDiff = getPatrolUrgencyRank(a, nowMs) - getPatrolUrgencyRank(b, nowMs);
    if (rankDiff !== 0) return rankDiff;
    const aNext = a.nextRunAt && a.nextRunAt > 0 ? a.nextRunAt : Number.MAX_SAFE_INTEGER;
    const bNext = b.nextRunAt && b.nextRunAt > 0 ? b.nextRunAt : Number.MAX_SAFE_INTEGER;
    if (aNext !== bNext) return aNext - bNext;
    return a.activityId.localeCompare(b.activityId);
  });
}

export interface PatrolTargetGroup {
  key: string;
  targetKind: TargetKind;
  targetId: string;
  targetName: string;
  isHeadless: boolean;
  items: PatrolEntryState[];
  alertCount: number;
  dueCount: number;
  earliestNextRunAt?: number;
}

/**
 * 按运行目标分组，组内按紧迫度（异常 → 到期 → 最快运行）升序排列，
 * 组间按「是否有异常 → 是否有到期 → 设备优先于 Headless → 最早下次运行时间」排序。
 */
export function groupPatrolsByTarget(
  patrols: readonly PatrolEntryState[],
  opts: {
    deviceNameMap: ReadonlyMap<string, string>;
    headlessLabel: string;
    nowMs?: number;
  },
): PatrolTargetGroup[] {
  const nowMs = opts.nowMs ?? Date.now();
  const buckets = new Map<string, PatrolEntryState[]>();

  for (const p of patrols) {
    const isHeadless = p.targetKind === "headless" || isHeadlessTargetId(p.targetId);
    const key = isHeadless
      ? `headless:${p.targetId || "headless:default"}`
      : `device:${p.targetId}`;
    const list = buckets.get(key);
    if (list) list.push(p);
    else buckets.set(key, [p]);
  }

  const groups: PatrolTargetGroup[] = [];
  for (const [key, rawItems] of buckets.entries()) {
    const items = sortPatrolsByUrgency(rawItems, nowMs);
    const first = items[0];
    if (!first) continue;
    const isHeadless = first.targetKind === "headless" || isHeadlessTargetId(first.targetId);
    let alertCount = 0;
    let dueCount = 0;
    let earliestNextRunAt: number | undefined;
    for (const item of items) {
      if (item.state === "blocked" || item.state === "suspended") {
        alertCount += 1;
      } else if (!item.nextRunAt || item.nextRunAt <= nowMs) {
        dueCount += 1;
      } else if (earliestNextRunAt === undefined || item.nextRunAt < earliestNextRunAt) {
        earliestNextRunAt = item.nextRunAt;
      }
    }
    groups.push({
      key,
      targetKind: isHeadless ? "headless" : "device",
      targetId: first.targetId,
      targetName: isHeadless
        ? opts.headlessLabel
        : (opts.deviceNameMap.get(first.targetId) ?? first.targetId),
      isHeadless,
      items,
      alertCount,
      dueCount,
      earliestNextRunAt,
    });
  }

  groups.sort((a, b) => {
    if (a.alertCount > 0 !== b.alertCount > 0) return a.alertCount > 0 ? -1 : 1;
    if (a.dueCount > 0 !== b.dueCount > 0) return a.dueCount > 0 ? -1 : 1;
    if (a.isHeadless !== b.isHeadless) return a.isHeadless ? 1 : -1;
    const aNext = a.earliestNextRunAt ?? Number.MAX_SAFE_INTEGER;
    const bNext = b.earliestNextRunAt ?? Number.MAX_SAFE_INTEGER;
    if (aNext !== bNext) return aNext - bNext;
    return a.targetName.localeCompare(b.targetName);
  });

  return groups;
}

export function formatShortCountdown(
  nextRunAt: number,
  t: TranslateFn,
  nowMs = Date.now(),
): string {
  const diffSec = Math.round((nextRunAt - nowMs) / 1000);
  if (diffSec <= 0) return t("schedules.remaining.due");
  if (diffSec < 60) return t("schedules.remaining.secShort", { sec: diffSec });
  const totalMins = Math.round(diffSec / 60);
  if (totalMins < 60) return t("schedules.remaining.minShort", { mins: totalMins });
  const totalHours = Math.floor(totalMins / 60);
  const remMins = totalMins % 60;
  if (totalHours < 24) {
    if (remMins === 0) return t("schedules.remaining.hourShort", { hours: totalHours });
    return t("schedules.remaining.hourMinShort", { hours: totalHours, mins: remMins });
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  if (remHours === 0) return t("schedules.remaining.dayShort", { days });
  return t("schedules.remaining.dayHourShort", { days, hours: remHours });
}

function formatHHMMSS(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

export interface PatrolNextRunParts {
  primary: string;
  secondary?: string;
  title?: string;
  tone: "danger" | "warn" | "soon" | "muted";
}

/**
 * 将巡检下次运行时间拆成两级排版：主文显示精简倒计时，次文显示 HH:mm:ss 时刻。
 */
export function formatPatrolNextRunParts(
  nextRunAt: number | undefined,
  autoStatus: PatrolAutoStatus,
  formatTime: (value?: string | number | Date | null) => string,
  t: TranslateFn,
  nowMs = Date.now(),
  patrol?: Pick<PatrolEntryState, "state" | "suspendedReason" | "failStreak">,
): PatrolNextRunParts {
  if (patrol?.state === "suspended") {
    const legacy = formatPatrolNextRun(nextRunAt, autoStatus, formatTime, t, nowMs, patrol);
    return { primary: legacy.text, title: legacy.title, tone: "danger" };
  }

  const hint =
    autoStatus === "global-off"
      ? t("schedules.patrolGlobalOffHint")
      : autoStatus === "manual-only"
        ? t("schedules.patrolManualOnlyHint")
        : (patrol?.failStreak ?? 0) > 0 && nextRunAt && nextRunAt > nowMs
          ? t("schedules.remaining.backoffHint", { count: patrol?.failStreak ?? 0 })
          : undefined;

  if (!nextRunAt || nextRunAt <= 0) {
    if (autoStatus === "global-off") {
      return {
        primary: t("schedules.remaining.dueShort"),
        secondary: t("schedules.remaining.dueGlobalOffSub"),
        title: hint,
        tone: "muted",
      };
    }
    if (autoStatus === "manual-only") {
      return {
        primary: t("schedules.remaining.dueShort"),
        secondary: t("schedules.remaining.dueManualOnlySub"),
        title: hint,
        tone: "muted",
      };
    }
    return {
      primary: t("schedules.remaining.ready"),
      title: hint,
      tone: "warn",
    };
  }

  const diffSec = Math.round((nextRunAt - nowMs) / 1000);
  if (diffSec <= 0) {
    return {
      primary: t("schedules.remaining.dueShort"),
      secondary:
        autoStatus === "global-off"
          ? t("schedules.remaining.dueGlobalOffSub")
          : autoStatus === "manual-only"
            ? t("schedules.remaining.dueManualOnlySub")
            : t("schedules.remaining.dueAutoSub"),
      title: hint,
      tone: autoStatus === "auto" ? "warn" : "muted",
    };
  }

  return {
    primary: formatShortCountdown(nextRunAt, t, nowMs),
    secondary: formatHHMMSS(nextRunAt),
    title: hint ?? formatTime(nextRunAt),
    tone: autoStatus === "auto" && diffSec <= 30 * 60 ? "soon" : "muted",
  };
}
