import type {
  AppConfig,
  DeviceLeaseRecord,
  DevicePlatform,
  DeviceRecord,
  LogEvent,
  NotificationChannelConfig,
  NotificationDeliveryLog,
  OcrEngineInfo,
  PatrolEntryState,
  PipelineStep,
  ScheduleWindow,
  ScriptRecord,
} from "@pilot/contracts";

export interface FleetDeviceItem extends DeviceRecord {
  lease: DeviceLeaseRecord | null;
  scrcpyRunning: boolean;
  scrcpyViewers: number;
  connectionStatus?: "unknown" | "online" | "error";
  lastError?: string;
  lastErrorAt?: number;
  nextRetryAt?: number;
  consecutiveFailures?: number;
}

export interface OcrTestSampleNode {
  text: string;
  bounds?: [number, number, number, number];
  score?: number;
}

/** `POST /api/ocr/test` 的返回：用于设置页「测试连接」展示。 */
export interface OcrTestResult {
  ok: boolean;
  endpoint: string;
  engine?: OcrEngineInfo;
  hasCoordinates?: boolean;
  nodeCount?: number;
  unpositionedCount?: number;
  warnings?: Array<{ code: string; message: string; count?: number }>;
  sample?: OcrTestSampleNode[];
  unpositionedSample?: string[];
  device?: string;
  latencyMs: number;
  error?: { code: string; message: string; retryable: boolean };
}

export interface ScannedDeviceItem {
  transportAddr: string;
  state: string;
  platform: DevicePlatform;
  info: string;
  suggestedName: string;
  resolvedDeviceId: string | null;
}

export interface DeviceHealthPayload {
  deviceId: string;
  transportAddr: string;
  adbState: string;
  ocrHost: string;
  ocrPort: number;
  ocrOk: boolean;
  ocrLatencyMs?: number;
  ocrError?: string;
  lease: DeviceLeaseRecord | null;
  scrcpyRunning: boolean;
}

export interface DeviceProbePayload {
  ok: boolean;
  platform: DevicePlatform;
  state: "online" | "unauthorized" | "offline" | "unknown";
  resolvedAddr: string;
  suggestedName?: string;
  latencyMs: number;
  message: string;
  rawOutput?: string;
}

export interface DevicePairPayload {
  ok: boolean;
  pairAddr: string;
  message: string;
  rawOutput?: string;
}

export interface ScrcpyScreenSummary {
  screenOn: boolean | null;
  awake: boolean | null;
  locked: boolean | null;
  known: boolean;
  guardEnabled: boolean;
  manualOnUntil: number;
  note: string;
  recoveries: number;
}

export interface DeviceScreenStatePayload extends Partial<ScrcpyScreenSummary> {
  supported: boolean;
  deviceId: string;
  wakefulness?: string;
  isAwake?: boolean;
  isKeyguardShowing?: boolean | null;
  displayState?: string | null;
  rawOk?: boolean;
}

export interface IosSwiptStatePayload {
  supported: boolean;
  deviceId: string;
  screenOn: boolean;
  locked: boolean;
  isAwake: boolean;
  manualLocked: boolean;
  updatedAt: number;
}

export interface EnsureOcrPayload {
  ok: boolean;
  deviceId: string;
  host: string;
  port: number;
  restarted: boolean;
  sha256: string;
}

export interface RunStepSummary {
  index: number;
  activityId: string;
  label: string;
  status: "success" | "failed" | "stopped" | "skipped";
  completedCount: number;
  durationMs: number;
  reason?: string;
  error?: string;
}

export interface RunSummaryItem {
  runId: string;
  deviceId: string;
  runKind: string;
  label: string;
  status: "queued" | "running" | "success" | "failed" | "stopped";
  startedAt: number;
  finishedAt?: number;
  /** 关联的脚本 ID；跨多脚本的队列/巡检任务未归因，为 undefined。 */
  scriptId?: string;
  /** 关联的脚本入口 ID。 */
  entryId?: string;
  summary: Record<string, unknown> & {
    completedCount?: number;
    failedCount?: number;
    errors?: string[];
    reason?: string;
    steps?: RunStepSummary[];
  };
}

export interface ActiveRunStepItem {
  index: number;
  activityId: string;
  label: string;
  status: "pending" | "running" | "success" | "failed" | "stopped" | "skipped";
  completedCount: number;
  durationMs?: number;
  reason?: string;
  error?: string;
}

export interface ActiveRunItem {
  runId: string;
  deviceId: string;
  runKind: string;
  label: string;
  dryRun: boolean;
  startedAt: number;
  status?: "running" | "queued";
  queuedAt?: number;
  queuePosition?: number;
  currentStepIndex?: number;
  steps?: ActiveRunStepItem[];
  /** 关联的脚本 ID；跨多脚本的队列/巡检任务为 undefined。 */
  scriptId?: string;
  /** 关联的脚本入口 ID。 */
  entryId?: string;
}

export interface QueuedRunItem {
  runId: string;
  deviceId: string;
  runKind: string;
  label: string;
  dryRun: boolean;
  queuedAt: number;
  queuePosition: number;
  steps?: ActiveRunStepItem[];
  /** 关联的脚本 ID；跨多脚本的队列/巡检任务为 undefined。 */
  scriptId?: string;
  /** 关联的脚本入口 ID。 */
  entryId?: string;
}

export interface AssetCheckReport {
  assetsDir: string;
  allValid: boolean;
  items: Array<{
    id: string;
    filename: string;
    version: string;
    expectedSha256: string;
    actualSha256?: string;
    expectedSize: number;
    actualSize?: number;
    ok: boolean;
    reason?: string;
  }>;
}

export interface StatusPayload {
  version: string;
  node: string;
  dbPath: string;
  sseSubscribers: number;
  activeRuns: ActiveRunItem[];
  queuedRuns?: QueuedRunItem[];
  devices: {
    persistedCount: number;
    activeLeases: number;
    activeSlots?: ActiveSlot[];
  };
  scripts: {
    count: number;
  };
  assets: {
    dir: string;
    allValid: boolean;
  };
}

// ---- 扩展视图类型 ----

export interface ActiveSlot {
  deviceId: string;
  platform: DevicePlatform;
  transportAddr: string;
  status: string;
  activeRunId?: string;
}

export interface MarketScript {
  id: string;
  name: string;
  author: string;
  version: string;
  summary: string;
  description: string;
  tags: string[];
  permissions: string[];
  downloads: number;
  size: number;
  updatedAt: number;
  platforms: DevicePlatform[];
}

export type NotifyRuleEvent =
  | "run.failed"
  | "run.finished"
  | "device.offline"
  | "patrol.blocked"
  | "asset.invalid";

export interface NotifyRule {
  id: string;
  name: string;
  enabled: boolean;
  events: NotifyRuleEvent[];
  minSeverity: "info" | "warn" | "error" | "critical";
  channelIds: string[];
  quietHours?: { start: string; end: string };
}
