import type { TargetKind } from "./target.js";

export type NotificationChannelType =
  | "bark"
  | "feishu"
  | "dingtalk"
  | "wecom"
  | "telegram"
  | "webhook";

export const NOTIFICATION_SEVERITIES = ["info", "warn", "error", "critical"] as const;
export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number];

export const NOTIFICATION_EVENT_TYPES = [
  "run.failed",
  "run.finished",
  "device.offline",
  "patrol.blocked",
  "asset.invalid",
  "script.notify",
  "recovery.skipped",
  "watchdog.stale",
] as const;

export type NotificationEventType = (typeof NOTIFICATION_EVENT_TYPES)[number];

export interface NotificationChannelConfig {
  channelId: string;
  type: NotificationChannelType;
  name: string;
  enabled: boolean;
  config: Record<string, unknown>;
  updatedAt: number;
}

export interface NotificationEvent {
  title: string;
  body: string;
  severity: NotificationSeverity;
  targetKind?: TargetKind;
  targetId?: string;
  runId?: string;
  dedupKey?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  ts: number;
}

export interface NotificationDeliveryLog {
  id: number;
  channelId: string;
  dedupKey?: string;
  severity: NotificationSeverity;
  title: string;
  status: "sent" | "failed" | "deduped" | "suppressed";
  errorMessage?: string;
  createdAt: number;
}

export interface NotificationChannelAdapter {
  readonly type: NotificationChannelType;
  send(channel: NotificationChannelConfig, event: NotificationEvent): Promise<void>;
}

export interface NotificationServiceContract {
  emit(event: NotificationEvent): Promise<void>;
}
