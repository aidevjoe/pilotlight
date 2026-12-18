import type {
  ApprovalPublicView,
  ApprovalResolveResult,
  ApprovalStatus,
  DeviceActionEvent,
  DeviceLeaseRecord,
  DevicePlatform,
  DeviceRecord,
  HumanInterventionEvent,
  LogKind,
  LogLevel,
  OcrEngineInfo,
  OcrWarning,
  TargetKind,
  WebhookCapturedRequest,
  WebhookCaptureState,
  WebhookParamMapping,
  WebhookResponseMode,
} from "@pilot/contracts";

export type {
  ApprovalPublicView,
  ApprovalResolveResult,
  ApprovalStatus,
  HumanInterventionEvent,
  WebhookCapturedRequest,
  WebhookCaptureState,
};

export interface RecordedUserGesture {
  kind: "tap" | "swipe" | "back" | "home" | "input_text";
  nx?: number;
  ny?: number;
  nx2?: number;
  ny2?: number;
  durationMs?: number;
  text?: string;
  ts: number;
}

export interface DeviceForegroundPayload {
  ok: boolean;
  deviceId: string;
  platform: DevicePlatform;
  packageName: string;
  activity: string;
  component: string;
  capturedAt: number;
}

export interface DeviceFileUploadPayload {
  ok: boolean;
  action: "install_apk" | "push_file";
  deviceId: string;
  fileName: string;
  remotePath?: string;
  bytes: number;
  message: string;
  output?: string;
}

export interface BroadcastGesturePayload {
  ok: boolean;
  results: Array<{
    deviceId: string;
    ok: boolean;
    error?: string;
    skipped?: "disabled" | "busy" | "offline";
  }>;
}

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
  hardwareSerial?: string | null;
  pairAddr?: string;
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

export interface DeviceBatteryPayload {
  supported: boolean;
  deviceId: string;
  level: number | null;
  charging: boolean;
  updatedAt: number;
}

export interface DeviceShellPayload {
  ok: boolean;
  deviceId: string;
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  durationMs: number;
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

export interface RunArtifactItem {
  artifactId: string;
  runId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: number;
  url: string;
}

export interface RunSummaryItem {
  runId: string;
  targetKind: TargetKind;
  targetId: string;
  runKind: string;
  label: string;
  status: "queued" | "running" | "success" | "failed" | "stopped";
  startedAt: number;
  finishedAt?: number;
  /** 结构化运行产出（列表接口在超长时仅返回预览并置 `outputTruncated: true`）。 */
  output?: Record<string, unknown>;
  outputTruncated?: boolean;
  /** 本次运行保存的附件数量。 */
  artifactCount?: number;
  /** 关联的脚本 ID；跨多脚本的队列/巡检任务未归因，为 undefined。 */
  scriptId?: string;
  /** 关联的脚本入口 ID。 */
  entryId?: string;
  /** 多账号扇出批次 ID。 */
  batchId?: string;
  /** 多账号扇出账号元数据与结果归类。 */
  account?: {
    envId: string;
    envName: string;
    remark?: string;
    tags?: string[];
    accountOutcome?: "success" | "expired" | "blocked" | "failed";
  };
  summary: Record<string, unknown> & {
    completedCount?: number;
    failedCount?: number;
    errors?: string[];
    reason?: string;
    steps?: RunStepSummary[];
    hasFailureSnapshot?: boolean;
    recoveryRuns?: Array<{
      runId: string;
      deviceId: string;
      target: string;
      status: string;
    }>;
  };
}

export interface RunHealthDailyPoint {
  date: string;
  total: number;
  success: number;
  failed: number;
  stopped: number;
  successRate: number | null;
}

export interface RunHealthFailingScript {
  key: string;
  label: string;
  scriptId?: string;
  totalRuns: number;
  failedRuns: number;
  successRate: number;
  lastFailedAt: number;
  lastError?: string;
  lastRunId: string;
}

export interface RunHealthFailedBatch {
  batchId: string;
  label: string;
  startedAt: number;
  totalAccounts: number;
  successCount: number;
  expiredCount: number;
  blockedCount: number;
  failedCount: number;
  retryableCount: number;
}

export interface RunHealthAbnormalEnv {
  id: string;
  name: string;
  remark?: string;
  status: "expired" | "invalid";
  statusMessage?: string;
  statusUpdatedAt?: number;
}

export interface RunHealthReport {
  days: 7 | 14 | 30;
  truncated?: boolean;
  totals: {
    totalRuns: number;
    successRuns: number;
    failedRuns: number;
    stoppedRuns: number;
    runningRuns: number;
    successRate: number;
    avgDurationMs: number;
    p95DurationMs: number;
    abnormalEnvCount: number;
    failedBatchCount: number;
  };
  dailyTrend: RunHealthDailyPoint[];
  failingScripts: RunHealthFailingScript[];
  failedBatches: RunHealthFailedBatch[];
  abnormalEnvs: RunHealthAbnormalEnv[];
}

export interface RunFailureSnapshotPayload {
  runId: string;
  deviceId: string;
  capturedAt: number;
  mime: string;
  width: number;
  height: number;
  actions: DeviceActionEvent[];
  errorMessage?: string;
  imageUrl: string;
}

export interface InspectNodeItem {
  text: string;
  bounds: [number, number, number, number];
  center: { x: number; y: number };
  source: "ui" | "ocr";
  score?: number;
  resourceId?: string;
  className?: string;
  contentDesc?: string;
  clickable?: boolean;
}

export interface DeviceInspectPayload {
  ok: boolean;
  deviceId: string;
  platform: DevicePlatform;
  requestedSource: "auto" | "tree" | "ocr" | "full";
  backend: string;
  width: number;
  height: number;
  packageName: string;
  source: "ui" | "ocr" | "mixed";
  capturedAt: number;
  latencyMs: number;
  nodeCount: number;
  nodes: InspectNodeItem[];
  engine?: OcrEngineInfo;
  unpositionedText?: string[];
  warnings?: OcrWarning[];
  screenshotMime?: string;
  screenshotBase64?: string;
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
  targetKind: TargetKind;
  targetId: string;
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
  /** 多账号扇出批次 ID。 */
  batchId?: string;
  /** 多账号扇出批次内的总账号数。 */
  batchSize?: number;
}

export interface QueuedRunItem {
  runId: string;
  targetKind: TargetKind;
  targetId: string;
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
  mode?: "full" | "headless";
  required?: boolean;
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
  mode?: "full" | "headless";
  node: string;
  dbPath: string;
  sseSubscribers: number;
  activeRuns: ActiveRunItem[];
  queuedRuns?: QueuedRunItem[];
  activeInterventions?: HumanInterventionEvent[];
  pendingApprovalsCount?: number;
  devices: {
    enabled?: boolean;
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
    required?: boolean;
  };
  headless?: {
    activeCount: number;
    queuedCount: number;
    maxConcurrency: number;
  };
  env?: {
    totalCount: number;
    expiredCount: number;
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

export interface TemplateMatchHitItem {
  bounds: [number, number, number, number];
  center: { x: number; y: number };
  score: number;
  scale: number;
  mode: "pixel" | "edge" | "mask";
}

export interface DeviceTemplateMatchPayload {
  ok: boolean;
  deviceId: string;
  source: "snapshot" | "live";
  width: number;
  height: number;
  elapsedMs: number;
  hits: TemplateMatchHitItem[];
  screenshotMime?: string;
  screenshotBase64?: string;
}

export interface ScriptAssetItem {
  path: string;
  sizeBytes: number;
}

export interface LogcatEntryItem {
  ts: string;
  level: "V" | "D" | "I" | "W" | "E" | "F";
  tag: string;
  pid: string;
  message: string;
  raw: string;
}

export interface WebhookItem {
  webhookId: string;
  name: string;
  secret: string;
  actionKind: "script" | "schedule";
  targetKind: TargetKind;
  targetId: string;
  scriptId?: string;
  entryId?: string;
  scheduleId?: string;
  defaultParams: Record<string, unknown>;
  paramMapping: WebhookParamMapping;
  defaultWaitSec: number;
  responseMode: WebhookResponseMode;
  responseTemplate?: string;
  enabled: boolean;
  triggerCount: number;
  lastTriggeredAt?: number;
  lastRunId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface DeviceEvalSnippetLogItem {
  ts: number;
  level: LogLevel;
  kind: LogKind;
  message: string;
  reason?: string;
  step?: string;
  meta?: Record<string, unknown>;
}

export interface DeviceEvalSnippetPayload {
  ok: boolean;
  output?: unknown;
  error?: string;
  errorCode?: string;
  stack?: string;
  durationMs: number;
  logs: DeviceEvalSnippetLogItem[];
}

export interface UpdateCheckPayload {
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  status: "up_to_date" | "update_available" | "no_release" | "offline" | "error";
  releaseUrl: string;
  releaseName: string | null;
  releaseNotes: string | null;
  publishedAt: string | null;
  checkedAt: number;
  cached: boolean;
  deployMode: "docker" | "source";
  upgradeCommand: string;
  repoUrl: string;
  releasesUrl: string;
  issuesUrl: string;
  license: string;
  rateLimitResetAt?: number;
  error?: string;
}

export type EnvVarStatus = "active" | "expired" | "invalid";

export interface EnvVarBoundScriptRef {
  scriptId: string;
  scriptName: string;
  slotName: string;
  mode: "id" | "name";
}

export interface EnvVarItem {
  id: string;
  name: string;
  value: string;
  masked?: boolean;
  remark: string;
  tags: string[];
  enabled: boolean;
  sortOrder: number;
  status: EnvVarStatus;
  statusMessage: string;
  createdAt: number;
  updatedAt: number;
  boundScripts?: EnvVarBoundScriptRef[];
}

export type CookieSyncMode = "push" | "pull";
export type CookieSyncSourceType = "cookie" | "localStorage";
export type CookieSyncValueMode = "pair" | "raw";
export type CookieSyncTriggerMode = "none" | "on_recovery" | "on_change";

export interface CookieSyncRule {
  id: string;
  enabled: boolean;
  domains: string[];
  sourceType: CookieSyncSourceType;
  keys: string[];
  requireAllKeys: boolean;
  valueMode: CookieSyncValueMode;
  envName: string;
  envRemark: string;
  envTags: string[];
  triggerMode: CookieSyncTriggerMode;
  triggerScriptId?: string;
  triggerEntryId?: string;
}

export interface CookieSyncLastStats {
  updated: number;
  unchanged: number;
  skipped: number;
  triggered: number;
  domainCount: number;
  errorCode?: string;
}

export interface CookieSyncSourceItem {
  sourceId: string;
  name: string;
  mode: CookieSyncMode;
  ingestKey: string;
  remoteUrl?: string;
  pollIntervalMin: number;
  uuid: string;
  password: string;
  enabled: boolean;
  rules: CookieSyncRule[];
  syncCount: number;
  lastSyncAt?: number;
  lastSyncStatus?: "ok" | "error";
  lastSyncMessage?: string;
  lastSyncStats?: CookieSyncLastStats;
  createdAt: number;
  updatedAt: number;
}

export interface CookieSyncCapturedDomain {
  domain: string;
  cookieKeys: string[];
  localStorageKeys: string[];
}

export interface CookieSyncCaptureState {
  status: "idle" | "listening" | "captured";
  expiresAt?: number;
  capturedAt?: number;
  domains?: CookieSyncCapturedDomain[];
  totalDomainCount?: number;
}

export interface ScriptKvEntryItem {
  key: string;
  value: unknown;
  updatedAt: number;
  sizeBytes: number;
  expiresAt?: number;
  expired: boolean;
}

export interface ScriptKvScopeItem {
  scopeId: string;
  scopeType: "shared" | "account";
  namespace: string;
  label?: string;
  envName?: string;
  envRemark?: string;
  orphaned?: boolean;
  entryCount: number;
  totalBytes: number;
  entries: ScriptKvEntryItem[];
}

export interface ScriptKvAvailableAccount {
  envId: string;
  envName: string;
  remark: string;
  enabled: boolean;
}

export interface ScriptKvInspectorPayload {
  scriptId: string;
  scriptName: string;
  accountEnv?: string;
  totalEntries: number;
  totalBytes: number;
  expiredCount: number;
  scopes: ScriptKvScopeItem[];
  availableAccounts: ScriptKvAvailableAccount[];
}

export interface DirectoryDiskUsageItem {
  path: string;
  bytes: number;
  fileCount: number;
}

export type ZombieScheduleReason =
  | "empty_steps"
  | "missing_script"
  | "disabled_script"
  | "missing_device"
  | "disabled_device"
  | "stale_no_runs";

export interface ZombieScheduleItem {
  scheduleId: string;
  label: string;
  targetKind: TargetKind;
  reason: ZombieScheduleReason;
  detail: string;
  lastFiredAt: number | null;
}

export interface StorageHealthReport {
  checkedAt: number;
  sqlite: {
    path: string;
    dbBytes: number;
    walBytes: number;
    shmBytes: number;
    totalBytes: number;
    pageSize: number;
    pageCount: number;
    freelistCount: number;
    reclaimableBytes: number;
  };
  tables: {
    runs: number;
    runEvents: number;
    runArtifacts: number;
    approvals: number;
    kvEntries: number;
    expiredKvEntries: number;
    auditLogs: number;
  };
  directories: {
    artifacts: DirectoryDiskUsageItem;
    approvalAttachments: DirectoryDiskUsageItem;
    scripts: DirectoryDiskUsageItem;
  };
  totalTrackedBytes: number;
  schedules: {
    totalCount: number;
    enabledCount: number;
    zombieCount: number;
    zombies: ZombieScheduleItem[];
  };
}

export interface StorageReclaimResult {
  ok: true;
  prunedRuns: number;
  prunedEvents: number;
  removedOrphanArtifacts: number;
  removedOrphanApprovals: number;
  prunedExpiredKv: number;
  reclaimedBytes: number;
  sqliteBeforeBytes: number;
  sqliteAfterBytes: number;
  health: StorageHealthReport;
}
