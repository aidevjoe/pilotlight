import type { TargetKind } from "./target.js";

export type NotificationChannelType =
  | "bark"
  | "feishu"
  | "dingtalk"
  | "wecom"
  | "telegram"
  | "webhook";

export type NotificationSeverity = "info" | "warn" | "error" | "critical";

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
