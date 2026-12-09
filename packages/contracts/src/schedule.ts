export type JitterMode = "off" | "window" | "offset";
export type JitterGranularity = "second" | "minute";
export type OverlapPolicy = "skip" | "queue" | "concurrent";
export type TriggerStatus = "fired" | "skipped" | "busy" | "error";
export type FinalRunStatus = "success" | "failed" | "skipped" | "error" | "queued";

export interface JitterConfig {
  enabled: boolean;
  mode: JitterMode;
  windowStart: string;
  windowEnd: string;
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
  time: string;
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
