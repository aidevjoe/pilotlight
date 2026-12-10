export type JitterMode = "off" | "window" | "offset";
export type JitterGranularity = "second" | "minute";
export type OverlapPolicy = "skip" | "queue" | "concurrent";
export type TriggerStatus = "fired" | "skipped" | "busy" | "error";
export type FinalRunStatus = "success" | "failed" | "skipped" | "error" | "queued";

export interface TimeWindowRange {
  start: string;
  end: string;
}

export interface JitterConfig {
  enabled: boolean;
  mode: JitterMode;
  windowStart: string;
  windowEnd: string;
  /** 可选：按时间段随机模式下的多个时间段（如 [{ start: "09:00", end: "09:30" }, { start: "21:00", end: "21:30" }]）。 */
  windows?: TimeWindowRange[];
  offsetMin: number;
  offsetMax: number;
  granularity: JitterGranularity;
  deviceStagger: boolean;
  staggerSeconds: number;
}

export interface ScheduleWindow {
  id: string;
  label: string;
  enabled: boolean;
  /** 主触发时间（HH:MM）；多时间点模式下同步保存为 times[0]，按时间段随机模式下同步保存为 windowStart。 */
  time: string;
  /** 可选：每日多个触发时间点（HH:MM 数组，如 ["09:00", "21:00"]）。 */
  times?: string[];
  jitter: JitterConfig;
  overlap: OverlapPolicy;
  catchup: boolean;
  catchupWindowSeconds: number;
  taskTimeoutSeconds: number;
  retryLimit: number;
  retryDelaySeconds: number;
  steps: string[];
  devices: string[];
  taskKinds: string[];
}

export interface ScheduleHistoryRecord {
  dayKey: string;
  plannedAt: number;
  firedAt?: number;
  finishedAt?: number;
  triggerStatus: TriggerStatus;
  finalStatus?: FinalRunStatus;
  runId?: string;
  message?: string;
}

export interface ScheduleWindowState {
  windowId: string;
  deviceId: string;
  lastDayKey?: string;
  nextFireAt?: number;
  lastFiredAt?: number;
  history: ScheduleHistoryRecord[];
}

export interface ScheduleTrigger {
  window: ScheduleWindow;
  deviceId: string;
  plannedAt: number;
  catchup: boolean;
}
