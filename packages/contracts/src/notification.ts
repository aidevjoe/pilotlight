import type { TargetKind } from "./target.js";

export type NotificationChannelType =
  "bark" | "feishu" | "dingtalk" | "wecom" | "telegram" | "webhook" | "web_push";

export const NOTIFICATION_SEVERITIES = ["info", "warn", "error", "critical"] as const;
export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number];

export const NOTIFICATION_EVENT_TYPES = [
  "run.failed",
  "run.finished",
  "script.notify",
  "recovery.skipped",
  "watchdog.stale",
  "digest.daily",
  "digest.quiet",
  "approval.requested",
] as const;

export type NotificationEventType = (typeof NOTIFICATION_EVENT_TYPES)[number];

export const DEFAULT_NOTIFICATION_RULE_ID = "default-alerts";

export const DEFAULT_ALERT_EVENTS: readonly NotificationEventType[] = [
  "run.failed",
  "run.finished",
  "script.notify",
  "recovery.skipped",
  "watchdog.stale",
];

export const DEFAULT_HEADLESS_ALERT_EVENTS: readonly NotificationEventType[] = [
  "run.failed",
  "run.finished",
  "script.notify",
  "recovery.skipped",
];

export interface NotificationChannelConfig {
  channelId: string;
  type: NotificationChannelType;
  name: string;
  enabled: boolean;
  config: Record<string, unknown>;
  updatedAt: number;
}

export interface NotificationAttachment {
  /** 文件名（如 failure-screenshot.png） */
  name: string;
  /** MIME 类型（如 image/png、image/jpeg、image/webp） */
  mimeType: string;
  /** 二进制内容（仅在内存投递期间携带，不落库） */
  bytes?: Uint8Array;
  /** 可选 Base64 编码内容（bytes 缺省时使用） */
  base64?: string;
  /** 可选外链 URL（供钉钉 Markdown / Bark 富推送图 / 飞书降级链接使用） */
  url?: string;
  /** 字节大小 */
  sizeBytes?: number;
  /** 可选图片说明（用于审批多图推送的图注展示） */
  caption?: string;
}

export interface NotificationEvent {
  title: string;
  body: string;
  severity: NotificationSeverity;
  targetKind?: TargetKind;
  targetId?: string;
  runId?: string;
  dedupKey?: string;
  /** 可选跳转路径（如 /#/history/<runId>、/#/devices/<deviceId>、/#/approvals/<approvalId>） */
  actionUrl?: string;
  /** 必达直通标记：绕过规则匹配、免打扰、冷却与去重窗口（用于审批等强交互请求） */
  bypassRules?: boolean;
  /** 可选通知栏快捷操作按钮（Web Push SW / Telegram Inline Keyboard / 飞书卡片展示，通常最多显示 2~3 个） */
  actions?: Array<{ action: string; title: string; style?: "primary" | "default" | "danger" }>;
  /** 附带给 Web Push Service Worker 的结构化上下文（如 approvalId / approvalToken） */
  pushData?: Record<string, unknown>;
  tags?: string[];
  metadata?: Record<string, unknown>;
  /** 随告警直达的附件列表（如失败现场截图 Artifact / 失败快照） */
  attachments?: NotificationAttachment[];
  ts: number;
}

export interface WebPushVapidKeyPair {
  publicKey: string;
  privateKey: string;
  subject: string;
  createdAt: number;
}

export interface WebPushSubscriptionRecord {
  subscriptionId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string;
  userAgent: string;
  createdAt: number;
  lastUsedAt?: number;
}

export interface WebPushSubscriptionPublicView {
  subscriptionId: string;
  endpointPreview: string;
  label: string;
  userAgent: string;
  createdAt: number;
  lastUsedAt?: number;
}

export interface NotificationDeliveryLog {
  id: number;
  channelId: string;
  dedupKey?: string;
  severity: NotificationSeverity;
  title: string;
  body?: string;
  runId?: string;
  status: "sent" | "failed" | "deduped" | "suppressed" | "queued";
  errorMessage?: string;
  createdAt: number;
}

export interface NotificationDigestConfig {
  /** 是否开启每日定时汇总推送（日报） */
  enabled: boolean;
  /** 每日推送时间（本地时区 HH:MM，如 "21:00"） */
  dailyTime: string;
  /** 目标渠道 ID 列表；为空表示推送到全部已启用渠道 */
  channelIds: string[];
  /** 免打扰时段内被拦截的非 critical 告警是否缓存，并在免打扰结束后汇总补发 */
  bufferQuietHours: boolean;
  /** run.failed 告警是否自动附带失败截图 Artifact 或失败快照 */
  attachFailureScreenshots: boolean;
  /** 每日汇总是否聚合各脚本/账号的结构化 output 指标 */
  includeRunOutputs: boolean;
  /** 当天无任何运行记录时是否跳过发送日报 */
  skipIfEmpty: boolean;
  /** 免打扰缓存队列最大条数（超出后淘汰最早记录） */
  maxQuietItems: number;
}

export const DEFAULT_NOTIFICATION_DIGEST_CONFIG: NotificationDigestConfig = {
  enabled: false,
  dailyTime: "21:00",
  channelIds: [],
  bufferQuietHours: true,
  attachFailureScreenshots: true,
  includeRunOutputs: true,
  skipIfEmpty: true,
  maxQuietItems: 100,
};

export interface QuietDigestBufferEntry {
  id: number;
  channelId: string;
  ruleId?: string;
  quietEnd?: string;
  severity: NotificationSeverity;
  title: string;
  body: string;
  eventType?: string;
  targetKind?: TargetKind;
  targetId?: string;
  runId?: string;
  dedupKey?: string;
  createdAt: number;
}

export interface DailyDigestScriptSummary {
  key: string;
  label: string;
  total: number;
  success: number;
  failed: number;
  stopped: number;
  numericTotals: Record<string, number>;
  sampleOutputs: string[];
}

export interface DailyDigestReport {
  date: string;
  windowStartMs: number;
  windowEndMs: number;
  totalRuns: number;
  successCount: number;
  failedCount: number;
  stoppedCount: number;
  runningCount: number;
  scripts: DailyDigestScriptSummary[];
  failedHighlights: Array<{
    runId: string;
    label: string;
    reason: string;
    finishedAt: number;
  }>;
  title: string;
  body: string;
}

export interface NotificationDigestStatus {
  config: NotificationDigestConfig;
  queuedQuietCount: number;
  lastDailyDigestDate?: string;
  lastDailyDigestSentAt?: number;
  lastQuietFlushAt?: number;
}

export interface NotificationChannelAdapter {
  readonly type: NotificationChannelType;
  send(channel: NotificationChannelConfig, event: NotificationEvent): Promise<void>;
}

export interface NotificationServiceContract {
  emit(event: NotificationEvent): Promise<void>;
}
