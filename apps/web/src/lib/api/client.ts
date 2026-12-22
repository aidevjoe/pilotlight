import type {
  AiCapabilitiesSummary,
  AiModelOption,
  AiProviderPublicView,
  AiProviderTestResult,
  AiReasoningMode,
  AiRoutingConfig,
  AiTier,
  AiUsageSummary,
  AiUsageWindowKey,
  AppConfigView,
  ApprovalPublicView,
  ApprovalResolveResult,
  ApprovalStatus,
  AuditActorType,
  AuditCategory,
  AuditLogEntry,
  AuditLogStats,
  AuditOutcome,
  DailyDigestReport,
  DeviceLeaseRecord,
  DevicePlatform,
  DeviceScrcpyOverride,
  LogLevel,
  LogQueryResult,
  NotificationChannelConfig,
  NotificationDeliveryLog,
  NotificationDigestConfig,
  NotificationDigestStatus,
  OcrEngineInfo,
  OcrWarning,
  PatrolEntryState,
  PipelineStep,
  ScheduleDefinition,
  ScreenEvidenceSnapshot,
  ScriptRecord,
  SshAccessMode,
  SshAuthType,
  SshProfilePublicView,
  SshProfileTestResult,
  TargetKind,
  WebhookCaptureState,
  WebhookParamMapping,
  WebhookResponseMode,
  WebPushSubscriptionPublicView,
} from "@pilot/contracts";
import type { ScriptParamsSchema } from "../../components/scripts/ScriptParamsForm.js";
import { translate } from "../i18n/index.js";
import type {
  AssetCheckReport,
  BroadcastGesturePayload,
  CookieSyncCaptureState,
  CookieSyncLastStats,
  CookieSyncMode,
  CookieSyncRule,
  CookieSyncSourceItem,
  DeviceBatteryPayload,
  DeviceEvalSnippetPayload,
  DeviceFileUploadPayload,
  DeviceForegroundPayload,
  DeviceHealthPayload,
  DeviceInspectPayload,
  DevicePairPayload,
  DeviceProbePayload,
  DeviceScreenStatePayload,
  DeviceShellPayload,
  DeviceTemplateMatchPayload,
  EnsureOcrPayload,
  EnvVarItem,
  EnvVarStatus,
  FleetDeviceItem,
  HumanInterventionEvent,
  IosSwiptStatePayload,
  OcrTestResult,
  QueuedRunItem,
  RecordedUserGesture,
  RunArtifactItem,
  RunFailureSnapshotPayload,
  RunHealthReport,
  RunSummaryItem,
  ScannedDeviceItem,
  ScrcpyScreenSummary,
  ScriptAssetItem,
  ScriptKvInspectorPayload,
  StatusPayload,
  StorageHealthReport,
  StorageReclaimResult,
  UpdateCheckPayload,
  WebhookItem,
} from "./types.js";

export class ApiError extends Error {
  public readonly code?: string;

  constructor(
    public readonly status: number,
    message: string,
    public readonly payload?: unknown,
    code?: string,
  ) {
    super(message);
    this.name = "ApiError";
    if (code) {
      this.code = code;
    } else if (
      payload &&
      typeof payload === "object" &&
      "error" in payload &&
      typeof (payload as { error?: unknown }).error === "string"
    ) {
      this.code = (payload as { error: string }).error;
    }
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && typeof init.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(path, { credentials: "same-origin", ...init, headers });
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = text;
  }

  if (res.status === 401 && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("pilot:unauthorized"));
  }

  if (!res.ok) {
    const errCode =
      parsed &&
      typeof parsed === "object" &&
      "error" in parsed &&
      typeof (parsed as { error?: unknown }).error === "string"
        ? (parsed as { error: string }).error
        : undefined;
    const errMsg =
      parsed && typeof parsed === "object" && "message" in parsed
        ? String((parsed as { message: unknown }).message)
        : (errCode ?? `HTTP ${res.status}`);
    throw new ApiError(res.status, errMsg, parsed, errCode);
  }
  return parsed as T;
}

export interface ScriptTemplateItem {
  id: string;
  manifest: {
    id: string;
    name: string;
    version: string;
    minPilotVersion?: string;
    description?: string;
    permissions: string[];
    platforms?: ScriptPlatformItem[];
    timeoutMs?: number;
  };
  entrySource: string;
}

export type ScriptTriggerModeItem = "standard" | "cooldown";

export interface ScriptTargetAppItem {
  id: string;
  name: string;
  androidPkg?: string;
  iosBundleId?: string;
}

export type ScriptPlatformItem = "android" | "ios" | "headless";

export interface ScriptTaskKindItem {
  id: string;
  label: string;
}

export interface ScriptEntryItem {
  id: string;
  name: string;
  exportName?: string;
  description?: string;
  triggerMode?: ScriptTriggerModeItem;
  defaultEnabled?: boolean;
  defaultInQueue?: boolean;
  platforms?: ScriptPlatformItem[];
  taskKinds?: ScriptTaskKindItem[];
  params?: ScriptParamsSchema;
  savedParams?: Record<string, unknown>;
  enabled: boolean;
}

export interface ScriptEnvBindingItem {
  targetName: string;
  targetEnvId?: string;
}

export type ScriptEnvSlotStatus = "matched" | "bound" | "missing" | "broken";

export interface ScriptEnvSlotItem {
  slotName: string;
  status: ScriptEnvSlotStatus;
  targetName: string;
  targetEnvId?: string;
  targetRemark?: string;
  matchCount: number;
}

export interface ScriptListItem extends ScriptRecord {
  minPilotVersion?: string;
  author?: string;
  authorUrl?: string;
  repository?: string;
  description?: string;
  envAllowlist?: string[];
  envBindings?: Record<string, ScriptEnvBindingItem>;
  envSlots?: ScriptEnvSlotItem[];
  targetApp?: ScriptTargetAppItem;
  tags?: string[];
  triggerMode?: ScriptTriggerModeItem;
  defaultInQueue?: boolean;
  platforms?: ScriptPlatformItem[];
  targetDevices?: string[];
  taskKinds?: ScriptTaskKindItem[];
  params?: ScriptParamsSchema;
  savedParams?: Record<string, unknown>;
  entries?: ScriptEntryItem[];
  permissions?: string[];
  versions?: Array<{
    version: string;
    isActive: boolean;
    packageSha256: string;
    installedAt: string;
  }>;
}

export type HttpImportFormatItem = "curl" | "har";
export type HttpImportScriptLanguage = "ts" | "js";
export type HttpImportImpersonateProfile = "chrome" | "firefox" | "okhttp" | "ios18";

export interface HttpImportCredentialPreview {
  kind: "cookie" | "authorization" | "header";
  headerName: string;
  origin: string;
  maskedValue: string;
  suggestedEnvName: string;
}

export interface HttpImportKeyValuePreview {
  name: string;
  value: string;
  sensitive?: boolean;
}

export interface HttpImportDynamicParamHint {
  location: "query" | "body" | "header";
  name: string;
  kind: "timestamp" | "signature" | "nonce";
}

export interface HttpImportTestResult {
  status: number;
  ok: boolean;
  durationMs: number;
  contentType?: string;
  bodyPreview?: string;
  bodyTruncated?: boolean;
  suggestedKeywords: string[];
  error?: string;
}

export interface HttpImportRequestPreview {
  index: number;
  method: string;
  url: string;
  origin: string;
  hostname: string;
  pathname: string;
  contentType?: string;
  hasBody: boolean;
  headerCount: number;
  hasCredential: boolean;
  queryParams?: HttpImportKeyValuePreview[];
  headers?: HttpImportKeyValuePreview[];
  bodyPreview?: string;
  dynamicParams?: HttpImportDynamicParamHint[];
  responseStatus?: number;
  responseMimeType?: string;
  isNoise: boolean;
  noiseReason?: string;
  warnings: string[];
}

export interface HttpImportParseResult {
  importId: string;
  format: HttpImportFormatItem;
  totalCount: number;
  noiseCount: number;
  requests: HttpImportRequestPreview[];
  primaryCredential?: HttpImportCredentialPreview;
  credentials: HttpImportCredentialPreview[];
  suggestedScriptId: string;
  suggestedName: string;
  suggestedEnvName?: string;
  suggestedImpersonate?: HttpImportImpersonateProfile;
  suggestedBaseUrl?: string;
  warnings: string[];
}

export interface HttpImportGeneratedDraft {
  manifest: {
    id: string;
    name: string;
    version: string;
    entry: string;
    platforms?: ScriptPlatformItem[];
    permissions: string[];
    envAllowlist?: string[];
    triggerMode?: ScriptTriggerModeItem;
    description?: string;
    timeoutMs?: number;
  };
  sourceCode: string;
  warnings: string[];
  selectedCount: number;
  createdEnvVar?: EnvVarItem;
}

export interface MarketSourceItem {
  id: string;
  name: string;
  kind: "local" | "http";
  location: string;
  enabled: boolean;
  updatedAt: number;
  status?: "ok" | "error" | "disabled";
  packageCount?: number;
  error?: string;
}

export interface MarketPackageReleaseItem {
  version: string;
  minPilotVersion?: string;
  sha256: string;
  downloadUrl: string;
  permissions?: string[];
  updatedAt?: string;
}

export interface MarketPackageCompatibilityItem {
  compatible: boolean;
  currentPilotVersion?: string;
  requiredPilotVersion?: string;
  fallbackRelease?: MarketPackageReleaseItem;
}

export interface MarketSearchHitItem {
  sourceId: string;
  sourceName: string;
  sourceKind: "local" | "http";
  entry: {
    id: string;
    name: string;
    version: string;
    minPilotVersion?: string;
    compatReleases?: MarketPackageReleaseItem[];
    description: string;
    author: string;
    authorUrl?: string;
    repository?: string;
    sha256: string;
    permissions: string[];
    updatedAt: string;
    tags?: string[];
    targetApp?: ScriptTargetAppItem;
    entriesCount?: number;
    triggerMode?: ScriptTriggerModeItem;
    platforms?: ScriptPlatformItem[];
    envAllowlist?: string[];
  };
  audit: {
    riskLevel: "low" | "medium" | "high";
    normalPermissions: string[];
    sensitivePermissions: string[];
    requiresConfirmation: boolean;
    reasons: string[];
  };
  compatibility?: MarketPackageCompatibilityItem;
}

export interface NotificationRuleItem {
  ruleId: string;
  name: string;
  enabled: boolean;
  events: string[];
  minSeverity: "info" | "warn" | "error" | "critical";
  targetIds: string[];
  channelIds: string[];
  cooldownSeconds: number;
  quietStart?: string;
  quietEnd?: string;
  titleTemplate?: string;
  bodyTemplate?: string;
  updatedAt: number;
}

export interface AuthTokenItem {
  tokenId: string;
  name: string;
  enabled: boolean;
  createdAt: number;
  lastUsedAt?: number;
}

export interface SchedulePreviewItem {
  scheduleId: string;
  label: string;
  enabled: boolean;
  scheduleType?: "window" | "interval" | "cron";
  targetKind: TargetKind;
  times?: string[];
  daysOfWeek?: number[];
  daysOfMonth?: number[];
  intervalMinutes?: number;
  intervalWindow?: { start: string; end: string };
  cronExpr?: string;
  jitter: ScheduleDefinition["jitter"];
  perTarget: Array<{
    targetKind: TargetKind;
    targetId: string;
    nextFireAt: number;
    lastFiredAt: number | null;
    upcomingFires?: number[];
  }>;
}

export interface RunListQueryParams {
  limit?: number;
  offset?: number;
  targetId?: string;
  targetKind?: TargetKind;
  status?: string;
  q?: string;
}

export interface RunListResponse {
  items: RunSummaryItem[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface AuditLogQueryParams {
  category?: AuditCategory;
  actorType?: AuditActorType;
  outcome?: AuditOutcome;
  outcomes?: AuditOutcome[];
  action?: string;
  resourceType?: string;
  resourceId?: string;
  q?: string;
  sinceMs?: number;
  untilMs?: number;
  limit?: number;
  offset?: number;
}

export interface AuditLogListResponse {
  items: AuditLogEntry[];
  total: number;
  hasMore: boolean;
  limit: number;
  offset: number;
  stats: AuditLogStats;
}

function buildAuditQueryParams(opts?: AuditLogQueryParams): URLSearchParams {
  const q = new URLSearchParams();
  if (!opts) return q;
  if (opts.category) q.set("category", opts.category);
  if (opts.actorType) q.set("actorType", opts.actorType);
  if (opts.outcomes && opts.outcomes.length > 0) {
    q.set("outcome", opts.outcomes.join(","));
  } else if (opts.outcome) {
    q.set("outcome", opts.outcome);
  }
  if (opts.action) q.set("action", opts.action);
  if (opts.resourceType) q.set("resourceType", opts.resourceType);
  if (opts.resourceId) q.set("resourceId", opts.resourceId);
  if (opts.q) q.set("q", opts.q);
  if (opts.sinceMs !== undefined) q.set("sinceMs", String(opts.sinceMs));
  if (opts.untilMs !== undefined) q.set("untilMs", String(opts.untilMs));
  if (opts.limit !== undefined) q.set("limit", String(opts.limit));
  if (opts.offset !== undefined) q.set("offset", String(opts.offset));
  return q;
}

export interface ConfigBackupImportResponse {
  ok: boolean;
  report: {
    dryRun: boolean;
    strategy: "merge" | "skip-existing";
    appliedAppConfig: boolean;
    counts: {
      devices: { created: number; updated: number; skipped: number };
      schedules: { created: number; updated: number; skipped: number };
      marketSources: { created: number; updated: number; skipped: number };
      notificationChannels: { created: number; updated: number; skipped: number };
      notificationRules: { created: number; updated: number; skipped: number };
      envVars: { created: number; updated: number; skipped: number };
      webhooks: { created: number; updated: number; skipped: number };
      cookieSyncSources?: { created: number; updated: number; skipped: number };
      aiProviders?: { created: number; updated: number; skipped: number };
      sshProfiles?: { created: number; updated: number; skipped: number };
      scripts: { created: number; updated: number; skipped: number };
    };
    warnings: string[];
  };
}

export const api = {
  getHealth: () => request<{ ok: boolean; node: string }>("/healthz"),
  getStatus: () => request<StatusPayload>("/api/status"),
  getAssets: () => request<AssetCheckReport>("/api/assets"),

  // Devices
  listDevices: () => request<{ items: FleetDeviceItem[] }>("/api/devices"),
  scanDevices: () => request<{ items: ScannedDeviceItem[] }>("/api/devices/scan"),
  probeDevice: (input: { platform: DevicePlatform; transportAddr: string }) =>
    request<DeviceProbePayload>("/api/devices/probe", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  pairDevice: (input: { pairAddr: string; pairingCode: string }) =>
    request<DevicePairPayload>("/api/devices/pair", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  createDevice: (input: {
    deviceId: string;
    name: string;
    platform: DevicePlatform;
    transportAddr: string;
    hardwareSerial?: string;
    enabled?: boolean;
    scrcpyOverride?: DeviceScrcpyOverride | null;
  }) =>
    request<{ item: FleetDeviceItem }>("/api/devices", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateDevice: (
    deviceId: string,
    input: Partial<{
      platform: DevicePlatform;
      name: string;
      transportAddr: string;
      enabled: boolean;
      scrcpyOverride: DeviceScrcpyOverride | null;
    }>,
  ) =>
    request<{ item: FleetDeviceItem }>(`/api/devices/${encodeURIComponent(deviceId)}`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  deleteDevice: (deviceId: string) =>
    request<{ deleted: boolean }>(`/api/devices/${encodeURIComponent(deviceId)}`, {
      method: "DELETE",
    }),
  getDeviceHealth: (deviceId: string) =>
    request<DeviceHealthPayload>(`/api/devices/${encodeURIComponent(deviceId)}/health`),
  connectDevice: (deviceId: string) =>
    request<{ ok: boolean; transportAddr: string }>(
      `/api/devices/${encodeURIComponent(deviceId)}/connect`,
      { method: "POST" },
    ),
  ensureDeviceOcr: (deviceId: string, forceRestart = false) =>
    request<EnsureOcrPayload>(`/api/devices/${encodeURIComponent(deviceId)}/ocr/ensure`, {
      method: "POST",
      body: JSON.stringify({ forceRestart }),
    }),
  testDeviceOcr: (deviceId: string) =>
    request<{
      ok: boolean;
      backend: string;
      engine?: OcrEngineInfo;
      nodeCount: number;
      unpositionedText?: string[];
      warnings?: OcrWarning[];
      latencyMs: number;
      nodes: Array<{ text: string }>;
    }>(`/api/devices/${encodeURIComponent(deviceId)}/inspect`, {
      method: "POST",
      body: JSON.stringify({ source: "full", includeScreenshot: false }),
    }),
  testOcr: (input: {
    url?: string;
    provider?: string;
    headers?: Record<string, string>;
    timeoutMs?: number;
    coordSpace?: string;
    deviceId?: string;
    imageBase64?: string;
  }) =>
    request<OcrTestResult>("/api/ocr/test", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  inspectDevice: (
    deviceId: string,
    opts?: {
      source?: "auto" | "tree" | "ocr" | "full";
      includeScreenshot?: boolean;
    },
  ) =>
    request<DeviceInspectPayload>(`/api/devices/${encodeURIComponent(deviceId)}/inspect`, {
      method: "POST",
      body: JSON.stringify(opts ?? {}),
    }),
  getScreenState: (deviceId: string) =>
    request<DeviceScreenStatePayload>(
      `/api/devices/${encodeURIComponent(deviceId)}/scrcpy/screen-state`,
    ),
  setScrcpyScreenPower: (deviceId: string, on: boolean) =>
    request<{ ok: boolean; deviceId: string } & ScrcpyScreenSummary>(
      `/api/devices/${encodeURIComponent(deviceId)}/scrcpy/screen`,
      {
        method: "POST",
        body: JSON.stringify({ on }),
      },
    ),
  screenshotUrl: (
    deviceId: string,
    opts?: { maxWidth?: number; quality?: number; format?: "webp" | "jpeg" },
  ) => {
    const base = `/api/devices/${encodeURIComponent(deviceId)}/screenshot`;
    if (opts && (opts.maxWidth || opts.quality || opts.format)) {
      const params = new URLSearchParams();
      if (opts.maxWidth) params.set("maxWidth", String(opts.maxWidth));
      if (opts.quality) params.set("quality", String(opts.quality));
      if (opts.format) params.set("format", opts.format);
      return `${base}?${params.toString()}`;
    }
    return `${base}?t=${Date.now()}`;
  },
  fetchScreenshotBlob: async (deviceId: string): Promise<{ blob: Blob; mime: string }> => {
    const res = await fetch(
      `/api/devices/${encodeURIComponent(deviceId)}/screenshot?t=${Date.now()}`,
      { credentials: "same-origin" },
    );
    if (res.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("pilot:unauthorized"));
    }
    if (!res.ok) {
      throw new ApiError(res.status, `HTTP ${res.status}`);
    }
    const blob = await res.blob();
    return { blob, mime: res.headers.get("content-type") || blob.type || "image/png" };
  },
  holdScrcpy: (deviceId: string, ttlSeconds = 300) =>
    request(`/api/devices/${encodeURIComponent(deviceId)}/scrcpy/hold`, {
      method: "POST",
      body: JSON.stringify({ ttlSeconds }),
    }),
  releaseScrcpy: (deviceId: string) =>
    request(`/api/devices/${encodeURIComponent(deviceId)}/scrcpy/release`, { method: "POST" }),
  swiptInput: (deviceId: string, payload: Record<string, unknown>) =>
    request<{ ok: boolean }>(`/api/devices/${encodeURIComponent(deviceId)}/swipt/input`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  swiptUnlock: (deviceId: string) =>
    request<{
      ok: boolean;
      deviceId: string;
      wasLocked: boolean;
      unlocked: boolean;
      manualLocked?: boolean;
      isAwake?: boolean;
      error?: string;
    }>(`/api/devices/${encodeURIComponent(deviceId)}/swipt/unlock`, { method: "POST" }),
  swiptLock: (deviceId: string) =>
    request<{
      ok: boolean;
      deviceId: string;
      locked: boolean;
      manualLocked?: boolean;
      isAwake?: boolean;
    }>(`/api/devices/${encodeURIComponent(deviceId)}/swipt/lock`, { method: "POST" }),
  getSwiptState: (deviceId: string, force = false) =>
    request<IosSwiptStatePayload>(
      `/api/devices/${encodeURIComponent(deviceId)}/swipt/state${force ? "?force=1" : ""}`,
    ),
  getDeviceBattery: (deviceId: string, force = false) =>
    request<DeviceBatteryPayload>(
      `/api/devices/${encodeURIComponent(deviceId)}/battery${force ? "?force=1" : ""}`,
    ),
  runDeviceShell: (deviceId: string, command: string, timeoutMs?: number) =>
    request<DeviceShellPayload>(`/api/devices/${encodeURIComponent(deviceId)}/shell`, {
      method: "POST",
      body: JSON.stringify({ command, ...(timeoutMs !== undefined ? { timeoutMs } : {}) }),
    }),
  deviceInput: (deviceId: string, payload: Record<string, unknown>) =>
    request<{ ok: boolean }>(`/api/devices/${encodeURIComponent(deviceId)}/input`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  listLeases: () => request<{ items: DeviceLeaseRecord[] }>("/api/leases"),
  broadcastDeviceGesture: (input: {
    targetDeviceIds: string[];
    gesture: Omit<RecordedUserGesture, "ts">;
  }) =>
    request<BroadcastGesturePayload>("/api/devices/broadcast-gesture", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  getDeviceForeground: (deviceId: string) =>
    request<DeviceForegroundPayload>(`/api/devices/${encodeURIComponent(deviceId)}/foreground`),
  openDeviceUrl: (deviceId: string, input: { url: string; packageName?: string }) =>
    request<{ ok: boolean; deviceId: string; url: string; packageName?: string }>(
      `/api/devices/${encodeURIComponent(deviceId)}/open-url`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ),
  uploadDeviceFile: async (deviceId: string, file: File): Promise<DeviceFileUploadPayload> => {
    const headers = new Headers();
    headers.set("X-File-Name", encodeURIComponent(file.name));
    headers.set("Content-Type", file.type || "application/octet-stream");
    const res = await fetch(`/api/devices/${encodeURIComponent(deviceId)}/files/upload`, {
      method: "POST",
      credentials: "same-origin",
      headers,
      body: file,
    });
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = text;
    }
    if (res.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("pilot:unauthorized"));
    }
    if (!res.ok) {
      const errMsg =
        parsed && typeof parsed === "object" && "message" in parsed
          ? String((parsed as { message: unknown }).message)
          : `HTTP ${res.status}`;
      throw new ApiError(res.status, errMsg, parsed);
    }
    return parsed as DeviceFileUploadPayload;
  },

  // Runs & Logs
  listRuns: (
    limitOrOpts: number | RunListQueryParams = 50,
    targetId?: string,
    targetKind?: TargetKind,
  ) => {
    const opts: RunListQueryParams =
      typeof limitOrOpts === "number" ? { limit: limitOrOpts, targetId, targetKind } : limitOrOpts;
    const q = new URLSearchParams({ limit: String(opts.limit ?? 50) });
    if (opts.offset !== undefined && opts.offset > 0) q.set("offset", String(opts.offset));
    if (opts.targetId) q.set("targetId", opts.targetId);
    if (opts.targetKind) q.set("targetKind", opts.targetKind);
    if (opts.status && opts.status !== "all") q.set("status", opts.status);
    if (opts.q) q.set("q", opts.q);
    return request<RunListResponse>(`/api/runs?${q.toString()}`);
  },
  getRun: (runId: string) =>
    request<{ item: RunSummaryItem; artifacts?: RunArtifactItem[] }>(
      `/api/runs/${encodeURIComponent(runId)}`,
    ),
  listRunArtifacts: (runId: string) =>
    request<{ items: RunArtifactItem[] }>(`/api/runs/${encodeURIComponent(runId)}/artifacts`),
  getRunFailureSnapshot: (runId: string) =>
    request<RunFailureSnapshotPayload>(`/api/runs/${encodeURIComponent(runId)}/failure-snapshot`),
  runFailureSnapshotImageUrl: (runId: string) =>
    `/api/runs/${encodeURIComponent(runId)}/failure-snapshot/image`,
  runFailureSnapshotClipUrl: (runId: string) =>
    `/api/runs/${encodeURIComponent(runId)}/failure-snapshot/clip`,
  clearRuns: (opts?: { targetId?: string; targetKind?: TargetKind }) => {
    const q = new URLSearchParams();
    if (opts?.targetId) q.set("targetId", opts.targetId);
    if (opts?.targetKind) q.set("targetKind", opts.targetKind);
    const qs = q.toString();
    return request<{ ok: boolean }>(`/api/runs${qs ? `?${qs}` : ""}`, { method: "DELETE" });
  },
  listActiveRuns: () =>
    request<{ items: StatusPayload["activeRuns"]; queued?: QueuedRunItem[] }>("/api/runs/active"),
  listHumanInterventions: () =>
    request<{ items: HumanInterventionEvent[] }>("/api/runs/interventions"),
  resumeHumanIntervention: (runId: string, action: "continue" | "abort", note?: string) =>
    request<{ ok: boolean; event: HumanInterventionEvent }>(
      `/api/runs/${encodeURIComponent(runId)}/human-resume`,
      {
        method: "POST",
        body: JSON.stringify({ action, note }),
      },
    ),
  listQueuedRuns: (opts?: string | { targetId?: string; targetKind?: TargetKind }) => {
    const q = new URLSearchParams();
    if (typeof opts === "string") {
      if (opts) q.set("targetId", opts);
    } else if (opts) {
      if (opts.targetId) q.set("targetId", opts.targetId);
      if (opts.targetKind) q.set("targetKind", opts.targetKind);
    }
    const qs = q.toString();
    return request<{ items: QueuedRunItem[] }>(`/api/runs/queue${qs ? `?${qs}` : ""}`);
  },
  clearRunQueue: (opts?: string | { targetId?: string; targetKind?: TargetKind }) => {
    const q = new URLSearchParams();
    if (typeof opts === "string") {
      if (opts) q.set("targetId", opts);
    } else if (opts) {
      if (opts.targetKind) q.set("targetKind", opts.targetKind);
      if (opts.targetId) q.set("targetId", opts.targetId);
    }
    const qs = q.toString();
    return request<{ ok: boolean; cleared: number; runIds: string[] }>(
      `/api/runs/queue${qs ? `?${qs}` : ""}`,
      {
        method: "DELETE",
      },
    );
  },
  reorderQueuedRun: (runId: string, targetIndex: number) =>
    request<{ ok: boolean; targetKind?: TargetKind; targetId?: string; items: QueuedRunItem[] }>(
      `/api/runs/${encodeURIComponent(runId)}/reorder`,
      {
        method: "POST",
        body: JSON.stringify({ targetIndex }),
      },
    ),
  startRun: (
    input: (
      | { targetKind: "headless"; targetId?: string }
      | { targetKind: "device"; targetId: string }
    ) & {
      steps?: PipelineStep[];
      activityId?: string;
      label?: string;
      dryRun?: boolean;
      orderMode?: string;
    },
  ) =>
    request<{ item: StatusPayload["activeRuns"][number] }>("/api/runs/start", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  startPatrol: (
    input: (
      | { targetKind: "headless"; targetId?: string }
      | { targetKind: "device"; targetId: string }
    ) & {
      activityIds?: string[];
      dryRun?: boolean;
    },
  ) =>
    request<{ item: StatusPayload["activeRuns"][number] }>("/api/runs/patrol", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  stopRun: (runId: string, reason = translate("common.stopFromConsole")) =>
    request(`/api/runs/${encodeURIComponent(runId)}/stop`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),
  queryLogs: (opts?: {
    runId?: string;
    targetId?: string;
    targetKind?: TargetKind;
    grep?: string;
    levels?: string;
    minLevel?: LogLevel;
    kinds?: string;
    includeDebug?: boolean;
    sinceSeq?: number;
    beforeSeq?: number;
    order?: "asc" | "desc";
    tail?: boolean;
    limit?: number;
    includeEvidence?: boolean;
  }) => {
    const q = new URLSearchParams();
    if (opts?.runId) q.set("runId", opts.runId);
    if (opts?.targetId) q.set("targetId", opts.targetId);
    if (opts?.targetKind) q.set("targetKind", opts.targetKind);
    if (opts?.grep) q.set("grep", opts.grep);
    if (opts?.levels) q.set("levels", opts.levels);
    if (opts?.minLevel) q.set("minLevel", opts.minLevel);
    if (opts?.kinds) q.set("kinds", opts.kinds);
    if (opts?.includeDebug) q.set("includeDebug", "1");
    if (opts?.sinceSeq !== undefined) q.set("sinceSeq", String(opts.sinceSeq));
    if (opts?.beforeSeq !== undefined) q.set("beforeSeq", String(opts.beforeSeq));
    if (opts?.order) q.set("order", opts.order);
    if (opts?.tail) q.set("tail", "1");
    if (opts?.limit) q.set("limit", String(opts.limit));
    if (opts?.includeEvidence) q.set("includeEvidence", "1");
    return request<LogQueryResult>(`/api/logs?${q.toString()}`);
  },
  getRunScreenFrame: (runId: string, frameSeq: number) =>
    request<{ item: ScreenEvidenceSnapshot }>(
      `/api/runs/${encodeURIComponent(runId)}/frames/${encodeURIComponent(String(frameSeq))}`,
    ),
  getRunLogDownloadUrl: (
    runId: string,
    opts?: {
      format?: "text" | "jsonl";
      includeDebug?: boolean;
      levels?: string;
      kinds?: string;
      grep?: string;
      evidence?: boolean;
    },
  ) => {
    const q = new URLSearchParams();
    if (opts?.format) q.set("format", opts.format);
    if (opts?.includeDebug) q.set("includeDebug", "1");
    if (opts?.levels) q.set("levels", opts.levels);
    if (opts?.kinds) q.set("kinds", opts.kinds);
    if (opts?.grep) q.set("grep", opts.grep);
    if (opts?.evidence) q.set("evidence", "1");
    const qs = q.toString();
    return `/api/runs/${encodeURIComponent(runId)}/logs/download${qs ? `?${qs}` : ""}`;
  },
  getLogTailText: async (opts?: {
    runId?: string;
    targetId?: string;
    targetKind?: TargetKind;
    grep?: string;
    levels?: string;
    kinds?: string;
    includeDebug?: boolean;
    sinceSeq?: number;
    limit?: number;
    evidence?: boolean;
    format?: "text" | "jsonl";
  }) => {
    const q = new URLSearchParams();
    if (opts?.runId) q.set("runId", opts.runId);
    if (opts?.targetId) q.set("targetId", opts.targetId);
    if (opts?.targetKind) q.set("targetKind", opts.targetKind);
    if (opts?.grep) q.set("grep", opts.grep);
    if (opts?.levels) q.set("levels", opts.levels);
    if (opts?.kinds) q.set("kinds", opts.kinds);
    if (opts?.includeDebug) q.set("includeDebug", "1");
    if (opts?.sinceSeq !== undefined) q.set("sinceSeq", String(opts.sinceSeq));
    if (opts?.limit) q.set("limit", String(opts.limit));
    if (opts?.evidence) q.set("evidence", "1");
    if (opts?.format) q.set("format", opts.format);
    const res = await fetch(`/api/logs/tail?${q.toString()}`, {
      credentials: "same-origin",
    });
    if (res.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("pilot:unauthorized"));
    }
    if (!res.ok) {
      throw new ApiError(res.status, `HTTP ${res.status}`);
    }
    return res.text();
  },
  clearLogs: (opts?: { targetId?: string; targetKind?: TargetKind }) => {
    const q = new URLSearchParams();
    if (opts?.targetId) q.set("targetId", opts.targetId);
    if (opts?.targetKind) q.set("targetKind", opts.targetKind);
    const qs = q.toString();
    return request<{ ok: boolean }>(`/api/logs${qs ? `?${qs}` : ""}`, { method: "DELETE" });
  },

  // Schedules & Patrols
  listSchedules: () => request<{ items: ScheduleDefinition[] }>("/api/schedules"),
  saveSchedule: (schedule: ScheduleDefinition) =>
    request<{ item: ScheduleDefinition }>("/api/schedules", {
      method: "POST",
      body: JSON.stringify(schedule),
    }),
  deleteSchedule: (scheduleId: string) =>
    request<{ deleted: boolean }>(`/api/schedules/${encodeURIComponent(scheduleId)}`, {
      method: "DELETE",
    }),
  getRunHealth: (days: 7 | 14 | 30 = 7) =>
    request<RunHealthReport>(`/api/runs/health?days=${days}`),
  batchSchedules: (ids: string[], action: "enable" | "disable" | "delete") =>
    request<{ action: string; updated?: number; deleted?: number }>("/api/schedules/batch", {
      method: "POST",
      body: JSON.stringify({ ids, action }),
    }),
  triggerSchedule: (scheduleId: string, targetId?: string) =>
    request(`/api/schedules/${encodeURIComponent(scheduleId)}/trigger`, {
      method: "POST",
      body: JSON.stringify({ targetId }),
    }),
  previewSchedules: () => request<{ items: SchedulePreviewItem[] }>("/api/schedules/preview"),
  previewCron: (cronExpr: string, count = 5) =>
    request<{ ok: boolean; fires: number[]; error: string | null }>("/api/schedules/cron-preview", {
      method: "POST",
      body: JSON.stringify({ cronExpr, count }),
    }),
  listPatrols: (opts?: string | { targetKind?: TargetKind; targetId?: string }) => {
    const q = new URLSearchParams();
    if (typeof opts === "string") {
      if (opts) q.set("targetId", opts);
    } else if (opts) {
      if (opts.targetKind) q.set("targetKind", opts.targetKind);
      if (opts.targetId) q.set("targetId", opts.targetId);
    }
    const qs = q.toString();
    return request<{ items: PatrolEntryState[]; patrolEnabled?: boolean }>(
      `/api/patrols${qs ? `?${qs}` : ""}`,
    );
  },
  resetPatrols: (targetId?: string, activityId?: string) =>
    request<{
      ok: boolean;
      targetId: string | null;
      activityId: string | null;
      resetCount: number;
    }>("/api/patrols/reset", {
      method: "POST",
      body: JSON.stringify({
        ...(targetId ? { targetId } : {}),
        ...(activityId ? { activityId } : {}),
      }),
    }),

  // Scripts
  listScripts: () => request<{ items: ScriptListItem[] }>("/api/scripts"),
  listTemplates: () => request<{ items: ScriptTemplateItem[] }>("/api/scripts/templates"),
  getSdkDts: async () => {
    const res = await fetch("/api/scripts/sdk.d.ts", {
      credentials: "same-origin",
    });
    if (res.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("pilot:unauthorized"));
    }
    if (!res.ok) {
      throw new ApiError(res.status, `HTTP ${res.status}`);
    }
    return res.text();
  },
  installTemplate: (templateId: string) =>
    request<{ item: ScriptListItem }>("/api/scripts/templates/install", {
      method: "POST",
      body: JSON.stringify({ templateId }),
    }),
  saveScript: (input: {
    scriptId: string;
    name: string;
    version: string;
    minPilotVersion?: string;
    entry?: string;
    runtime?: ScriptRecord["runtime"];
    sourceCode: string;
    files?: Array<{ path: string; content: string }>;
    permissions?: string[];
    timeoutMs?: number;
    description?: string;
    author?: string;
    authorUrl?: string;
    repository?: string;
    targetApp?: ScriptTargetAppItem;
    tags?: string[];
    triggerMode?: ScriptTriggerModeItem;
    defaultInQueue?: boolean;
    platforms?: ScriptPlatformItem[];
    taskKinds?: ScriptTaskKindItem[];
    envAllowlist?: string[];
    params?: ScriptParamsSchema;
    enabled?: boolean;
  }) =>
    request<{ item: ScriptListItem }>("/api/scripts", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  getScriptFiles: (scriptId: string) =>
    request<{
      scriptId: string;
      version: string;
      entry: string;
      files: Array<{ path: string; content: string }>;
      assets: Array<{ path: string; sizeBytes: number }>;
    }>(`/api/scripts/${encodeURIComponent(scriptId)}/files`),
  exportScriptZip: async (scriptId: string): Promise<{ blob: Blob; filename: string }> => {
    const res = await fetch(`/api/scripts/${encodeURIComponent(scriptId)}/export`, {
      credentials: "same-origin",
    });
    if (res.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("pilot:unauthorized"));
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new ApiError(res.status, text || `HTTP ${res.status}`);
    }
    const disposition = res.headers.get("content-disposition") ?? "";
    const match = /filename="?([^"]+)"?/i.exec(disposition);
    const filename = match?.[1] ?? `${scriptId}.zip`;
    return { blob: await res.blob(), filename };
  },
  installScriptZip: (zipBase64: string) =>
    request<{ item: ScriptListItem; upgraded?: boolean; previousVersion?: string }>(
      "/api/scripts/install-zip",
      {
        method: "POST",
        body: JSON.stringify({ zipBase64 }),
      },
    ),
  parseHttpImport: (input: { raw: string; format?: "auto" | HttpImportFormatItem }) =>
    request<HttpImportParseResult>("/api/scripts/import-http/parse", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  generateHttpImport: (input: {
    importId: string;
    selectedIndices?: number[];
    scriptId?: string;
    name?: string;
    description?: string;
    envName?: string;
    impersonate?: HttpImportImpersonateProfile | false;
    saveExtractedEnv?: boolean;
    envRemark?: string;
    authExpiredKeywords?: string[];
    successKeywords?: string[];
    language?: HttpImportScriptLanguage;
  }) =>
    request<HttpImportGeneratedDraft>("/api/scripts/import-http/generate", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  testHttpImport: (input: {
    importId: string;
    requestIndex: number;
    impersonate?: HttpImportImpersonateProfile | false;
  }) =>
    request<HttpImportTestResult>("/api/scripts/import-http/test", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  toggleScript: (scriptId: string, enabled?: boolean) =>
    request<{ item: ScriptListItem }>(`/api/scripts/${encodeURIComponent(scriptId)}/toggle`, {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),
  toggleScriptEntry: (scriptId: string, entryId: string, enabled?: boolean) =>
    request<{ scriptId: string; entryId: string; enabled: boolean; entries: ScriptEntryItem[] }>(
      `/api/scripts/${encodeURIComponent(scriptId)}/entries/${encodeURIComponent(entryId)}/toggle`,
      {
        method: "POST",
        body: JSON.stringify({ enabled }),
      },
    ),
  rollbackScript: (scriptId: string, targetVersion?: string) =>
    request<{ item: ScriptListItem; activeVersion: string }>(
      `/api/scripts/${encodeURIComponent(scriptId)}/rollback`,
      { method: "POST", body: JSON.stringify({ targetVersion }) },
    ),
  deleteScriptVersion: (scriptId: string, version: string) =>
    request<{ ok: boolean; deleted: boolean; item: ScriptListItem }>(
      `/api/scripts/${encodeURIComponent(scriptId)}/versions/${encodeURIComponent(version)}`,
      { method: "DELETE" },
    ),
  pruneScriptVersions: (scriptId: string) =>
    request<{ ok: boolean; removedVersions: string[]; item: ScriptListItem }>(
      `/api/scripts/${encodeURIComponent(scriptId)}/versions/prune`,
      { method: "POST" },
    ),
  runScript: (
    scriptId: string,
    input: (
      | { targetKind: "headless"; targetId?: string }
      | { targetKind: "device"; targetId: string }
    ) & {
      entryId?: string;
      dryRun?: boolean;
      params?: Record<string, unknown>;
    },
  ) =>
    request<{ item: StatusPayload["activeRuns"][number] }>(
      `/api/scripts/${encodeURIComponent(scriptId)}/run`,
      { method: "POST", body: JSON.stringify(input) },
    ),
  cancelScriptRun: (runId: string) =>
    request(`/api/scripts/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" }),
  setScriptTargetDevices: (scriptId: string, deviceIds: string[]) =>
    request<{ scriptId: string; targetDevices: string[] }>(
      `/api/scripts/${encodeURIComponent(scriptId)}/devices`,
      {
        method: "POST",
        body: JSON.stringify({ deviceIds }),
      },
    ),
  setScriptEnvBindings: (scriptId: string, bindings: Record<string, ScriptEnvBindingItem | null>) =>
    request<{
      scriptId: string;
      envBindings: Record<string, ScriptEnvBindingItem>;
      item: ScriptListItem;
    }>(`/api/scripts/${encodeURIComponent(scriptId)}/env-bindings`, {
      method: "POST",
      body: JSON.stringify({ bindings }),
    }),
  saveScriptParams: (
    scriptId: string,
    input: { entryId?: string; params: Record<string, unknown> | null },
  ) =>
    request<{ scriptId: string; entryId?: string; savedParams?: Record<string, unknown> }>(
      `/api/scripts/${encodeURIComponent(scriptId)}/params`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ),
  getScriptKv: (scriptId: string) =>
    request<ScriptKvInspectorPayload>(`/api/scripts/${encodeURIComponent(scriptId)}/kv`),
  setScriptKv: (scriptId: string, input: { key: string; value: unknown; ttlSec?: number | null }) =>
    request<{ ok: boolean; scriptId: string; namespace: string; key: string }>(
      `/api/scripts/${encodeURIComponent(scriptId)}/kv`,
      {
        method: "PUT",
        body: JSON.stringify(input),
      },
    ),
  deleteScriptKv: (scriptId: string, opts: { all?: boolean; key?: string }) => {
    const q = new URLSearchParams();
    if (opts.all) q.set("all", "1");
    if (opts.key) q.set("key", opts.key);
    const qs = q.toString();
    return request<{ ok: boolean; scriptId: string; deleted: number }>(
      `/api/scripts/${encodeURIComponent(scriptId)}/kv${qs ? `?${qs}` : ""}`,
      { method: "DELETE" },
    );
  },
  deleteScript: (scriptId: string) =>
    request<{ deleted: boolean }>(`/api/scripts/${encodeURIComponent(scriptId)}`, {
      method: "DELETE",
    }),

  // Market
  listMarketSources: (opts?: { refresh?: boolean; probe?: boolean }) => {
    const q = new URLSearchParams();
    if (opts?.refresh) q.set("refresh", "1");
    if (opts?.probe === false) q.set("probe", "0");
    const qs = q.toString();
    return request<{ items: MarketSourceItem[] }>(`/api/market/sources${qs ? `?${qs}` : ""}`);
  },
  saveMarketSource: (src: {
    id: string;
    name: string;
    kind: "local" | "http";
    location: string;
    enabled?: boolean;
  }) =>
    request<{ item: MarketSourceItem; autoResolvedDist?: boolean; autoResolvedUrl?: boolean }>(
      "/api/market/sources",
      {
        method: "POST",
        body: JSON.stringify(src),
      },
    ),
  deleteMarketSource: (id: string) =>
    request<{ deleted: boolean }>(`/api/market/sources/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  searchMarket: (opts?: {
    q?: string;
    sourceId?: string;
    permission?: string;
    maxRisk?: string;
    refresh?: boolean;
  }) => {
    const q = new URLSearchParams();
    if (opts?.q) q.set("q", opts.q);
    if (opts?.sourceId) q.set("sourceId", opts.sourceId);
    if (opts?.permission) q.set("permission", opts.permission);
    if (opts?.maxRisk) q.set("maxRisk", opts.maxRisk);
    if (opts?.refresh) q.set("refresh", "1");
    const qs = q.toString();
    return request<{ items: MarketSearchHitItem[] }>(`/api/market/search${qs ? `?${qs}` : ""}`);
  },
  installMarketPackage: (input: {
    packageId: string;
    version?: string;
    sourceId?: string;
    confirmUnsafe?: boolean;
  }) =>
    request<{ item: ScriptListItem; upgraded?: boolean; previousVersion?: string }>(
      "/api/market/install",
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ),

  // Notifications
  listChannels: () =>
    request<{ items: NotificationChannelConfig[] }>("/api/notifications/channels"),
  revealChannelSecrets: (channelId: string) =>
    request<{ channelId: string; secrets: Record<string, string> }>(
      `/api/notifications/channels/${encodeURIComponent(channelId)}/reveal`,
    ),
  saveChannel: (ch: Omit<NotificationChannelConfig, "updatedAt">) =>
    request<{ item: NotificationChannelConfig }>("/api/notifications/channels", {
      method: "POST",
      body: JSON.stringify(ch),
    }),
  deleteChannel: (channelId: string) =>
    request<{ deleted: boolean }>(`/api/notifications/channels/${encodeURIComponent(channelId)}`, {
      method: "DELETE",
    }),
  testChannel: (channelId: string, message?: string) =>
    request<{ result: { ok: boolean; error?: string } }>("/api/notifications/test", {
      method: "POST",
      body: JSON.stringify({ channelId, message }),
    }),
  listNotifyRules: () => request<{ items: NotificationRuleItem[] }>("/api/notifications/rules"),
  saveNotifyRule: (rule: Omit<NotificationRuleItem, "updatedAt">) =>
    request<{ item: NotificationRuleItem }>("/api/notifications/rules", {
      method: "POST",
      body: JSON.stringify(rule),
    }),
  deleteNotifyRule: (ruleId: string) =>
    request<{ deleted: boolean }>(`/api/notifications/rules/${encodeURIComponent(ruleId)}`, {
      method: "DELETE",
    }),
  listNotifyLogs: (limit = 100, runId?: string) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (runId) q.set("runId", runId);
    return request<{ items: NotificationDeliveryLog[] }>(`/api/notifications/logs?${q.toString()}`);
  },
  deleteNotifyLog: (id: number) =>
    request<{ deleted: boolean; id: number }>(
      `/api/notifications/logs/${encodeURIComponent(String(id))}`,
      { method: "DELETE" },
    ),
  clearNotifyLogs: () =>
    request<{ ok: boolean; deleted: number }>("/api/notifications/logs", {
      method: "DELETE",
    }),
  getNotifyDigest: () => request<NotificationDigestStatus>("/api/notifications/digest"),
  saveNotifyDigest: (patch: Partial<NotificationDigestConfig>) =>
    request<NotificationDigestStatus>("/api/notifications/digest", {
      method: "PUT",
      body: JSON.stringify(patch),
    }),
  previewNotifyDigest: () =>
    request<{ report: DailyDigestReport }>("/api/notifications/digest/preview", {
      method: "POST",
    }),
  sendNotifyDigest: (channelIds?: string[]) =>
    request<{
      sent: boolean;
      skippedReason?: string;
      report: DailyDigestReport;
      deliveredChannels: number;
      failedChannels: number;
    }>("/api/notifications/digest/send", {
      method: "POST",
      body: JSON.stringify(channelIds ? { channelIds } : {}),
    }),
  flushQuietDigest: () =>
    request<{
      flushedEntries: number;
      deliveredChannels: number;
      failedChannels: number;
    }>("/api/notifications/digest/flush-quiet", {
      method: "POST",
    }),
  getWebPushVapidKey: () => request<{ publicKey: string }>("/api/notifications/web-push/vapid-key"),
  listWebPushSubscriptions: () =>
    request<{ items: WebPushSubscriptionPublicView[] }>(
      "/api/notifications/web-push/subscriptions",
    ),
  subscribeWebPush: (input: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
    label?: string;
    userAgent?: string;
  }) =>
    request<{ item: WebPushSubscriptionPublicView }>("/api/notifications/web-push/subscriptions", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  renameWebPushSubscription: (id: string, label: string) =>
    request<{ item: WebPushSubscriptionPublicView }>(
      `/api/notifications/web-push/subscriptions/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ label }),
      },
    ),
  deleteWebPushSubscription: (id: string) =>
    request<{ deleted: boolean; subscriptionId: string }>(
      `/api/notifications/web-push/subscriptions/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
      },
    ),
  unsubscribeWebPush: (endpoint: string) =>
    request<{ deleted: boolean }>("/api/notifications/web-push/unsubscribe", {
      method: "POST",
      body: JSON.stringify({ endpoint }),
    }),

  // Approvals
  listApprovals: (opts?: { status?: ApprovalStatus; runId?: string; limit?: number }) => {
    const q = new URLSearchParams();
    if (opts?.status) q.set("status", opts.status);
    if (opts?.runId) q.set("runId", opts.runId);
    if (opts?.limit !== undefined) q.set("limit", String(opts.limit));
    const qs = q.toString();
    return request<{ items: ApprovalPublicView[]; pendingCount: number; finishedCount?: number }>(
      `/api/approvals${qs ? `?${qs}` : ""}`,
    );
  },
  clearApprovals: (status?: "resolved" | "expired" | "cancelled") => {
    const q = new URLSearchParams();
    if (status) q.set("status", status);
    const qs = q.toString();
    return request<{ ok: boolean; deleted: number }>(`/api/approvals${qs ? `?${qs}` : ""}`, {
      method: "DELETE",
    });
  },
  getApproval: (approvalId: string) =>
    request<{ approval: ApprovalPublicView }>(`/api/approvals/${encodeURIComponent(approvalId)}`),
  resolveApproval: (approvalId: string, action: string, values?: Record<string, unknown>) =>
    request<ApprovalResolveResult>(`/api/approvals/${encodeURIComponent(approvalId)}/resolve`, {
      method: "POST",
      body: JSON.stringify({
        action,
        ...(values && Object.keys(values).length > 0 ? { values } : {}),
      }),
    }),
  cancelApproval: (approvalId: string, note?: string) =>
    request<{ ok: boolean; approval: ApprovalPublicView }>(
      `/api/approvals/${encodeURIComponent(approvalId)}/cancel`,
      {
        method: "POST",
        body: JSON.stringify(note ? { note } : {}),
      },
    ),

  // Settings & Auth
  getConfig: () => request<AppConfigView>("/api/config"),
  revealConfigSecrets: () =>
    request<{ ocr: { apiKey?: string; appCode?: string; secretKey?: string } }>(
      "/api/config/secrets/reveal",
    ),
  saveConfig: (patch: Record<string, unknown>) =>
    request<AppConfigView>("/api/config", { method: "PUT", body: JSON.stringify(patch) }),
  pruneHistory: (opts?: { keepDays?: number; maxRuns?: number }) =>
    request<{ ok: boolean; deletedRuns: number; deletedEvents: number }>(
      "/api/system/prune-history",
      {
        method: "POST",
        body: JSON.stringify(opts ?? {}),
      },
    ),
  getStorageHealth: () => request<StorageHealthReport>("/api/system/storage-health"),
  reclaimStorage: (opts?: { pruneHistory?: boolean }) =>
    request<StorageReclaimResult>("/api/system/storage-reclaim", {
      method: "POST",
      body: JSON.stringify(opts ?? {}),
    }),
  testHttpProxy: (proxyUrl: string) =>
    request<{
      ok: boolean;
      latencyMs: number;
      protocol?: string;
      host?: string;
      port?: number;
      error?: string;
    }>("/api/system/test-proxy", {
      method: "POST",
      body: JSON.stringify({ proxyUrl }),
    }),
  exportConfigBackup: () => request<Record<string, unknown>>("/api/system/config-backup"),
  exportConfigBackupZip: async (): Promise<{ blob: Blob; filename: string }> => {
    const res = await fetch("/api/system/config-backup?includeScripts=1", {
      credentials: "same-origin",
    });
    if (res.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("pilot:unauthorized"));
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new ApiError(res.status, text || `HTTP ${res.status}`);
    }
    const disposition = res.headers.get("content-disposition") ?? "";
    const match = /filename="?([^"]+)"?/i.exec(disposition);
    const filename = match?.[1] ?? `pilotlight-backup-${new Date().toISOString().slice(0, 10)}.zip`;
    return { blob: await res.blob(), filename };
  },
  importConfigBackup: (input: {
    bundle: unknown;
    dryRun?: boolean;
    strategy?: "merge" | "skip-existing";
  }) =>
    request<ConfigBackupImportResponse>("/api/system/config-backup/import", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  importConfigBackupZip: async (
    file: File | Blob,
    opts?: { dryRun?: boolean; strategy?: "merge" | "skip-existing" },
  ): Promise<ConfigBackupImportResponse> => {
    const qs = new URLSearchParams();
    if (opts?.dryRun) qs.set("dryRun", "1");
    if (opts?.strategy) qs.set("strategy", opts.strategy);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const res = await fetch(`/api/system/config-backup/import${suffix}`, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/zip",
      },
      body: file,
    });
    if (res.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("pilot:unauthorized"));
    }
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const body = (await res.json()) as { message?: string; error?: string };
        if (body?.message) msg = body.message;
        else if (body?.error) msg = body.error;
      } catch {
        const text = await res.text().catch(() => "");
        if (text) msg = text;
      }
      throw new ApiError(res.status, msg);
    }
    return (await res.json()) as ConfigBackupImportResponse;
  },
  checkForUpdates: (force = false) =>
    request<UpdateCheckPayload>(`/api/system/update-check${force ? "?force=1" : ""}`),
  getAuthState: () =>
    request<{
      authRequired: boolean;
      authDisabled: boolean;
      hasAdmin: boolean;
      hasTokens: boolean;
      needsSetup: boolean;
      authenticated: boolean;
      username: string | null;
    }>("/api/auth/state"),
  setupAdmin: (username: string, password: string) =>
    request<{ ok: boolean; username: string }>("/api/auth/setup", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  login: (username: string, password: string) =>
    request<{ ok: boolean; username: string }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  logout: () => request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean; username: string }>("/api/auth/password", {
      method: "POST",
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  listTokens: () => request<{ authRequired: boolean; items: AuthTokenItem[] }>("/api/auth/tokens"),
  createToken: (name: string) =>
    request<{ token: string; record: AuthTokenItem }>("/api/auth/tokens", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  deleteToken: (tokenId: string) =>
    request<{ deleted: boolean }>(`/api/auth/tokens/${encodeURIComponent(tokenId)}`, {
      method: "DELETE",
    }),

  // Script Image Assets & Template Match
  listScriptAssets: (scriptId: string) =>
    request<{ scriptId: string; version: string; assets: ScriptAssetItem[] }>(
      `/api/scripts/${encodeURIComponent(scriptId)}/assets`,
    ),
  getScriptAssetUrl: (scriptId: string, assetPath: string) =>
    `/api/scripts/${encodeURIComponent(scriptId)}/assets?path=${encodeURIComponent(assetPath)}`,
  uploadScriptAsset: (scriptId: string, input: { assetPath: string; imageBase64: string }) =>
    request<{
      ok: boolean;
      scriptId: string;
      path: string;
      sizeBytes: number;
      assets: ScriptAssetItem[];
    }>(`/api/scripts/${encodeURIComponent(scriptId)}/assets`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  deleteScriptAsset: (scriptId: string, assetPath: string) =>
    request<{ ok: boolean; deleted: boolean; assets: ScriptAssetItem[] }>(
      `/api/scripts/${encodeURIComponent(scriptId)}/assets?path=${encodeURIComponent(assetPath)}`,
      { method: "DELETE" },
    ),
  matchDeviceTemplate: (
    deviceId: string,
    input: {
      imageBase64?: string;
      scriptId?: string;
      assetPath?: string;
      threshold?: number;
      mode?: "auto" | "pixel" | "edge" | "mask";
      region?: [number, number, number, number];
      grayscale?: boolean;
      screenshotBase64?: string;
      logicalSize?: { width: number; height: number };
    },
  ) =>
    request<DeviceTemplateMatchPayload>(
      `/api/devices/${encodeURIComponent(deviceId)}/match-template`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ),

  // Android Logcat
  getDeviceLogcatStreamUrl: (
    deviceId: string,
    opts?: { level?: string; tail?: number; packageName?: string; pid?: string },
  ) => {
    const q = new URLSearchParams();
    if (opts?.level) q.set("level", opts.level);
    if (opts?.tail) q.set("tail", String(opts.tail));
    if (opts?.packageName) q.set("packageName", opts.packageName);
    if (opts?.pid) q.set("pid", opts.pid);
    const qs = q.toString();
    return `/api/devices/${encodeURIComponent(deviceId)}/logcat/stream${qs ? `?${qs}` : ""}`;
  },
  clearDeviceLogcat: (deviceId: string) =>
    request<{ ok: boolean }>(`/api/devices/${encodeURIComponent(deviceId)}/logcat/clear`, {
      method: "POST",
    }),

  // Webhooks
  listWebhooks: () => request<{ items: WebhookItem[] }>("/api/webhooks"),
  createWebhook: (input: {
    name: string;
    actionKind: "script" | "schedule";
    targetKind: TargetKind;
    targetId: string;
    scriptId?: string;
    entryId?: string;
    scheduleId?: string;
    defaultParams?: Record<string, unknown>;
    paramMapping?: WebhookParamMapping;
    defaultWaitSec?: number;
    responseMode?: WebhookResponseMode;
    responseTemplate?: string;
    enabled?: boolean;
  }) =>
    request<{ item: WebhookItem }>("/api/webhooks", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateWebhook: (
    webhookId: string,
    patch: Partial<{
      name: string;
      enabled: boolean;
      targetKind: TargetKind;
      targetId: string;
      entryId: string | null;
      defaultParams: Record<string, unknown>;
      paramMapping: WebhookParamMapping;
      defaultWaitSec: number;
      responseMode: WebhookResponseMode;
      responseTemplate: string | null;
    }>,
  ) =>
    request<{ item: WebhookItem }>(`/api/webhooks/${encodeURIComponent(webhookId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  rotateWebhookSecret: (webhookId: string) =>
    request<{ item: WebhookItem }>(`/api/webhooks/${encodeURIComponent(webhookId)}/rotate`, {
      method: "POST",
    }),
  deleteWebhook: (webhookId: string) =>
    request<{ deleted: boolean }>(`/api/webhooks/${encodeURIComponent(webhookId)}`, {
      method: "DELETE",
    }),
  startWebhookCapture: (webhookId: string) =>
    request<WebhookCaptureState>(`/api/webhooks/${encodeURIComponent(webhookId)}/capture/start`, {
      method: "POST",
    }),
  getWebhookCapture: (webhookId: string) =>
    request<WebhookCaptureState>(`/api/webhooks/${encodeURIComponent(webhookId)}/capture`),
  stopWebhookCapture: (webhookId: string) =>
    request<WebhookCaptureState>(`/api/webhooks/${encodeURIComponent(webhookId)}/capture`, {
      method: "DELETE",
    }),
  evalDeviceSnippet: (
    deviceId: string,
    body: {
      mode?: "snippet" | "script";
      code?: string;
      entry?: string;
      files?: Array<{ path: string; content: string }>;
      language?: "ts" | "js";
      scriptId?: string;
      permissions?: string[];
      envAllowlist?: string[];
      timeoutMs?: number;
      dryRun?: boolean;
      params?: Record<string, unknown>;
    },
    opts?: { signal?: AbortSignal },
  ) =>
    request<DeviceEvalSnippetPayload>(`/api/devices/${encodeURIComponent(deviceId)}/eval-snippet`, {
      method: "POST",
      body: JSON.stringify(body),
      signal: opts?.signal,
    }),
  evalHeadlessSnippet: (
    body: {
      mode?: "snippet" | "script";
      code?: string;
      entry?: string;
      files?: Array<{ path: string; content: string }>;
      language?: "ts" | "js";
      scriptId?: string;
      permissions?: string[];
      envAllowlist?: string[];
      timeoutMs?: number;
      dryRun?: boolean;
      params?: Record<string, unknown>;
    },
    opts?: { signal?: AbortSignal },
  ) =>
    request<DeviceEvalSnippetPayload>("/api/runs/eval-snippet", {
      method: "POST",
      body: JSON.stringify({ targetKind: "headless", ...body }),
      signal: opts?.signal,
    }),

  // Env Vars & Credentials Center
  listEnvVars: (opts?: {
    name?: string;
    status?: EnvVarStatus;
    enabled?: boolean;
    search?: string;
  }) => {
    const q = new URLSearchParams();
    if (opts?.name) q.set("name", opts.name);
    if (opts?.status) q.set("status", opts.status);
    if (opts?.enabled !== undefined) q.set("enabled", String(opts.enabled));
    if (opts?.search) q.set("search", opts.search);
    const qs = q.toString();
    return request<{ items: EnvVarItem[] }>(`/api/env${qs ? `?${qs}` : ""}`);
  },
  revealEnvVar: (id: string) =>
    request<{ id: string; value: string }>(`/api/env/${encodeURIComponent(id)}/reveal`),
  createEnvVar: (input: {
    name: string;
    value: string;
    remark?: string;
    tags?: string[];
    enabled?: boolean;
  }) =>
    request<{ item: EnvVarItem }>("/api/env", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateEnvVar: (
    id: string,
    patch: Partial<{
      name: string;
      value: string;
      remark: string;
      tags: string[];
      enabled: boolean;
      sortOrder: number;
      status: EnvVarStatus;
      statusMessage: string;
    }>,
  ) =>
    request<{ item: EnvVarItem }>(`/api/env/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteEnvVar: (id: string) =>
    request<{ deleted: boolean; id: string }>(`/api/env/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  batchCreateEnvVars: (input: {
    items: Array<{
      name: string;
      value: string;
      remark?: string;
      tags?: string[];
      enabled?: boolean;
    }>;
    skipDuplicate?: boolean;
  }) =>
    request<{ created: number; skipped: number; items: EnvVarItem[] }>("/api/env/batch-create", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  batchToggleEnvVars: (ids: string[], enabled: boolean) =>
    request<{ updated: number }>("/api/env/batch-toggle", {
      method: "POST",
      body: JSON.stringify({ ids, enabled }),
    }),
  reorderEnvVars: (name: string, orderedIds: string[]) =>
    request<{ items: EnvVarItem[] }>("/api/env/reorder", {
      method: "POST",
      body: JSON.stringify({ name, orderedIds }),
    }),
  resetEnvVarStatus: (ids: string[]) =>
    request<{ updated: number }>("/api/env/reset-status", {
      method: "POST",
      body: JSON.stringify({ ids }),
    }),

  // CookieCloud Sync Sources
  listCookieSyncSources: () =>
    request<{ items: CookieSyncSourceItem[] }>("/api/cookie-sync/sources"),
  createCookieSyncSource: (input: {
    name: string;
    mode?: CookieSyncMode;
    remoteUrl?: string;
    pollIntervalMin?: number;
    uuid?: string;
    password?: string;
    enabled?: boolean;
    rules?: CookieSyncRule[];
  }) =>
    request<{ item: CookieSyncSourceItem }>("/api/cookie-sync/sources", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateCookieSyncSource: (
    sourceId: string,
    patch: Partial<{
      name: string;
      mode: CookieSyncMode;
      remoteUrl: string | null;
      pollIntervalMin: number;
      uuid: string;
      password: string;
      enabled: boolean;
      rules: CookieSyncRule[];
    }>,
  ) =>
    request<{ item: CookieSyncSourceItem }>(
      `/api/cookie-sync/sources/${encodeURIComponent(sourceId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    ),
  pullCookieSyncSource: (sourceId: string) =>
    request<{
      ok: boolean;
      item: CookieSyncSourceItem;
      message: string;
      stats?: CookieSyncLastStats;
      errorCode?: string;
    }>(`/api/cookie-sync/sources/${encodeURIComponent(sourceId)}/pull`, {
      method: "POST",
    }),
  rotateCookieSyncCredentials: (sourceId: string, rotatePassword = false) =>
    request<{ item: CookieSyncSourceItem }>(
      `/api/cookie-sync/sources/${encodeURIComponent(sourceId)}/rotate`,
      {
        method: "POST",
        body: JSON.stringify({ rotatePassword }),
      },
    ),
  deleteCookieSyncSource: (sourceId: string) =>
    request<{ deleted: boolean; sourceId: string }>(
      `/api/cookie-sync/sources/${encodeURIComponent(sourceId)}`,
      { method: "DELETE" },
    ),
  startCookieSyncCapture: (sourceId: string) =>
    request<{ capture: CookieSyncCaptureState }>(
      `/api/cookie-sync/sources/${encodeURIComponent(sourceId)}/capture/start`,
      { method: "POST" },
    ),
  getCookieSyncCapture: (sourceId: string) =>
    request<{ capture: CookieSyncCaptureState }>(
      `/api/cookie-sync/sources/${encodeURIComponent(sourceId)}/capture`,
    ),
  clearCookieSyncCapture: (sourceId: string) =>
    request<{ capture: CookieSyncCaptureState }>(
      `/api/cookie-sync/sources/${encodeURIComponent(sourceId)}/capture`,
      { method: "DELETE" },
    ),

  // Audit Logs
  listAuditLogs: (opts?: AuditLogQueryParams) => {
    const qs = buildAuditQueryParams(opts).toString();
    return request<AuditLogListResponse>(`/api/audit${qs ? `?${qs}` : ""}`);
  },
  exportAuditLogs: async (
    format: "json" | "csv",
    opts?: AuditLogQueryParams,
  ): Promise<{ blob: Blob; filename: string }> => {
    const q = buildAuditQueryParams(opts);
    q.set("format", format);
    const res = await fetch(`/api/audit/export?${q.toString()}`, {
      credentials: "same-origin",
    });
    if (res.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("pilot:unauthorized"));
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new ApiError(res.status, text || `HTTP ${res.status}`);
    }
    const disposition = res.headers.get("content-disposition") ?? "";
    const match = /filename="?([^"]+)"?/i.exec(disposition);
    const filename =
      match?.[1] ?? `pilotlight-audit-${new Date().toISOString().slice(0, 10)}.${format}`;
    return { blob: await res.blob(), filename };
  },

  // AI Providers & Routing (BYOK)
  listAiProviders: () =>
    request<{
      items: AiProviderPublicView[];
      routing: AiRoutingConfig;
      capabilities: AiCapabilitiesSummary;
      usage?: AiUsageSummary;
    }>("/api/ai/providers"),
  getAiUsage: (window?: AiUsageWindowKey) => {
    const qs = window ? `?window=${encodeURIComponent(window)}` : "";
    return request<{
      usage: AiUsageSummary;
    }>(`/api/ai/usage${qs}`);
  },
  fetchAiModels: (input: { providerId?: string; baseUrl?: string; apiKey?: string }) =>
    request<{
      models: AiModelOption[];
    }>("/api/ai/models", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  createAiProvider: (input: {
    providerId?: string;
    name: string;
    baseUrl: string;
    apiKey?: string;
    enabled?: boolean;
    timeoutMs?: number;
    models: Array<{
      id?: string;
      model: string;
      label?: string;
      supportsVision?: boolean;
      tier?: AiTier;
      reasoningMode?: AiReasoningMode;
      priority?: number;
      maxTokens?: number;
      enabled?: boolean;
      lastTestOk?: boolean;
      lastTestError?: string;
    }>;
  }) =>
    request<{
      item: AiProviderPublicView;
      routing: AiRoutingConfig;
      capabilities: AiCapabilitiesSummary;
    }>("/api/ai/providers", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateAiProvider: (
    providerId: string,
    patch: Partial<{
      name: string;
      baseUrl: string;
      apiKey: string;
      clearApiKey: boolean;
      enabled: boolean;
      timeoutMs: number;
      models: Array<{
        id?: string;
        model: string;
        label?: string;
        supportsVision?: boolean;
        tier?: AiTier;
        reasoningMode?: AiReasoningMode;
        priority?: number;
        maxTokens?: number | null;
        enabled?: boolean;
        lastTestOk?: boolean;
        lastTestError?: string;
      }>;
    }>,
  ) =>
    request<{
      item: AiProviderPublicView;
      routing: AiRoutingConfig;
      capabilities: AiCapabilitiesSummary;
    }>(`/api/ai/providers/${encodeURIComponent(providerId)}`, {
      method: "PUT",
      body: JSON.stringify(patch),
    }),
  deleteAiProvider: (providerId: string) =>
    request<{
      deleted: boolean;
      providerId: string;
      routing: AiRoutingConfig;
      capabilities: AiCapabilitiesSummary;
    }>(`/api/ai/providers/${encodeURIComponent(providerId)}`, {
      method: "DELETE",
    }),
  testAiProvider: (providerId: string, opts?: { modelId?: string; skipVision?: boolean }) =>
    request<{
      result: AiProviderTestResult;
      item?: AiProviderPublicView;
    }>(`/api/ai/providers/${encodeURIComponent(providerId)}/test`, {
      method: "POST",
      body: JSON.stringify(opts ?? {}),
    }),
  revealAiProviderKey: (providerId: string) =>
    request<{ providerId: string; apiKey: string }>(
      `/api/ai/providers/${encodeURIComponent(providerId)}/reveal`,
    ),
  testAiProviderDraft: (input: {
    providerId?: string;
    name?: string;
    baseUrl: string;
    apiKey?: string;
    clearApiKey?: boolean;
    model: string;
    supportsVision?: boolean;
    reasoningMode?: AiReasoningMode;
    timeoutMs?: number;
    skipVision?: boolean;
    probeVision?: boolean;
  }) =>
    request<{
      result: AiProviderTestResult;
    }>("/api/ai/providers/test", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  saveAiRouting: (patch: Partial<AiRoutingConfig>) =>
    request<{
      routing: AiRoutingConfig;
      capabilities: AiCapabilitiesSummary;
    }>("/api/ai/routing", {
      method: "PUT",
      body: JSON.stringify(patch),
    }),

  // SSH Hosts (Profiles)
  listSshProfiles: () => request<{ items: SshProfilePublicView[] }>("/api/ssh/profiles"),
  createSshProfile: (input: {
    profileId?: string;
    name: string;
    host: string;
    port?: number;
    username: string;
    authType: SshAuthType;
    secret: string;
    passphrase?: string;
    hostKeyFingerprint?: string;
    defaultTimeoutMs?: number;
    accessMode?: SshAccessMode;
    allowedScripts?: string[];
    enabled?: boolean;
    remark?: string;
  }) =>
    request<{ item: SshProfilePublicView }>("/api/ssh/profiles", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateSshProfile: (
    profileId: string,
    patch: Partial<{
      name: string;
      host: string;
      port: number;
      username: string;
      authType: SshAuthType;
      secret: string;
      passphrase: string;
      clearPassphrase: boolean;
      hostKeyFingerprint: string;
      defaultTimeoutMs: number;
      accessMode: SshAccessMode;
      allowedScripts: string[];
      enabled: boolean;
      remark: string;
    }>,
  ) =>
    request<{ item: SshProfilePublicView }>(`/api/ssh/profiles/${encodeURIComponent(profileId)}`, {
      method: "PUT",
      body: JSON.stringify(patch),
    }),
  deleteSshProfile: (profileId: string) =>
    request<{ deleted: boolean; profileId: string }>(
      `/api/ssh/profiles/${encodeURIComponent(profileId)}`,
      { method: "DELETE" },
    ),
  revealSshProfileSecret: (profileId: string) =>
    request<{ profileId: string; secret: string; passphrase: string }>(
      `/api/ssh/profiles/${encodeURIComponent(profileId)}/reveal`,
    ),
  testSshProfileDraft: (input: {
    profileId?: string;
    host: string;
    port?: number;
    username: string;
    authType: SshAuthType;
    secret?: string;
    passphrase?: string;
    clearPassphrase?: boolean;
    hostKeyFingerprint?: string;
    defaultTimeoutMs?: number;
  }) =>
    request<{ result: SshProfileTestResult }>("/api/ssh/profiles/test", {
      method: "POST",
      body: JSON.stringify(input),
    }),
};
