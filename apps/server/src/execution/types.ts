import type {
  LeaseManagerContract,
  LiveStepProgress,
  PlatformAdapter,
  RunControl,
  TargetKind,
  TraceLoggerContract,
} from "@pilot/contracts";
import type { AiService, TypedEventBus } from "@pilot/core";
import type { AutomationSession, DeviceGateway, OcrServiceManager } from "@pilot/device-gateway";
import type { L2SubprocessDriver, ScriptInstaller } from "@pilot/script-runner";
import type { ScriptEnvStatus } from "@pilot/script-sdk";
import type {
  AuditRepository,
  ConfigRepository,
  DeviceRepository,
  EnvRepository,
  KvRepository,
  NotificationRepository,
  PatrolRepository,
  RunAccountMeta,
  RunRepository,
  ScriptMetaRepository,
  ScriptRepository,
  ScriptVersionRepository,
  SshProfileRepository,
} from "@pilot/storage";
import type { ApprovalManager } from "./approval-manager.js";
import type { RunArtifactStore } from "./artifact-store.js";
import type { DeviceSessionManager } from "./device-session.js";
import type { HumanInterventionManager } from "./intervention-manager.js";
import type { TargetRuntimeRegistry } from "./runtime/registry.js";

export type RunKind = "queue" | "patrol" | "script";
export type BusyPolicy = "queue" | "reject";
export type ActiveRunStatus = "running" | "queued";

export const DEFAULT_MAX_DEVICE_QUEUE_SIZE = 20;

/** 设备租约 TTL 与续期间隔：续期由独立定时器负责，不再依赖步骤边界。 */
export const LEASE_TTL_MS = 90_000;
export const LEASE_HEARTBEAT_INTERVAL_MS = Math.floor(LEASE_TTL_MS / 3);

const DEVICE_ACCESS_PERMISSIONS = new Set<string>([
  "device.read",
  "device.input",
  "ocr.read",
  "device.shell",
]);

/** 判断权限集合是否包含任意设备/屏幕交互权限；未传 permissions 时默认视为需要设备访问。 */
export function hasDevicePermissions(permissions?: readonly string[]): boolean {
  if (!permissions) return true;
  return permissions.some((p) => DEVICE_ACCESS_PERMISSIONS.has(p));
}

export interface SessionFactoryInput {
  deviceId: string;
  runId: string;
  activityId: string;
  dryRun: boolean;
  skipOcrEnsure?: boolean;
  skipAutoUnlock?: boolean;
  forceReconnect?: boolean;
  trace: TraceLoggerContract;
  control: RunControl;
}

export type SessionFactory = (
  input: SessionFactoryInput,
) => Promise<AutomationSession> | AutomationSession;

export interface ActiveRunSummary {
  runId: string;
  targetKind: TargetKind;
  targetId: string;
  runKind: RunKind;
  label: string;
  dryRun: boolean;
  startedAt: number;
  status?: ActiveRunStatus;
  queuedAt?: number;
  queuePosition?: number;
  currentStepIndex?: number;
  steps?: LiveStepProgress[];
  /** 关联的脚本 ID；跨多脚本的队列/巡检任务为 undefined。 */
  scriptId?: string;
  /** 关联的脚本入口 ID。 */
  entryId?: string;
  /** 多账号扇出批次 ID。 */
  batchId?: string;
  /** 多账号扇出批次内的总账号数（仅在启动多账号批次时返回）。 */
  batchSize?: number;
  /** 多账号扇出关联账号元数据。 */
  account?: RunAccountMeta;
}

export interface QueuedRunSummary {
  runId: string;
  targetKind: TargetKind;
  targetId: string;
  runKind: RunKind;
  label: string;
  dryRun: boolean;
  queuedAt: number;
  queuePosition: number;
  steps?: LiveStepProgress[];
  /** 关联的脚本 ID；跨多脚本的队列/巡检任务为 undefined。 */
  scriptId?: string;
  /** 关联的脚本入口 ID。 */
  entryId?: string;
  /** 多账号扇出批次 ID。 */
  batchId?: string;
  /** 多账号扇出关联账号元数据。 */
  account?: RunAccountMeta;
}

export interface ActiveRunHandle extends ActiveRunSummary {
  control: RunControl;
  promise: Promise<void>;
}

export interface QueuedRunHandle {
  runId: string;
  targetKind: TargetKind;
  targetId: string;
  runKind: RunKind;
  label: string;
  dryRun: boolean;
  queuedAt: number;
  steps?: LiveStepProgress[];
  scriptId?: string;
  entryId?: string;
  launch: (startedAt: number) => ActiveRunHandle;
  donePromise: Promise<void>;
  resolveDone: () => void;
}

export interface RecoveryRunRecord {
  runId: string;
  deviceId: string;
  target: string;
  status: string;
}

export interface ScriptExecutionResult {
  ok: boolean;
  output?: unknown;
  /** 通过 `ctx.run.setOutput` 或返回值 `data`/`output` 合并出的结构化运行产出（已脱敏且限制 64 KB）。 */
  structuredOutput?: Record<string, unknown>;
  error?: string;
  durationMs: number;
  claimed: boolean;
  recoveryRuns?: RecoveryRunRecord[];
  markedAccountStatus?: ScriptEnvStatus;
}

export interface RunManagerOptions {
  configRepo: ConfigRepository;
  patrolRepo: PatrolRepository;
  runRepo: RunRepository;
  artifactStore?: RunArtifactStore;
  scriptRepo: ScriptRepository;
  scriptVersionRepo?: ScriptVersionRepository;
  scriptMetaRepo?: ScriptMetaRepository;
  kvRepo?: KvRepository;
  envRepo?: EnvRepository;
  scriptInstaller?: ScriptInstaller;
  scriptDriver?: L2SubprocessDriver;
  aiService?: AiService;
  sshProfileRepo?: SshProfileRepository;
  auditRepo?: AuditRepository;
  notificationRepo: NotificationRepository;
  eventBus: TypedEventBus;
  /** 目标运行时注册表（生产环境由控制面按 mode 注入；测试也可省略由构造器按需装配）。 */
  runtimeRegistry?: TargetRuntimeRegistry;
  /** 可选设备依赖（仅在 full 模式或设备单测中提供；纯 headless 模式可完全省略）。 */
  deviceRepo?: DeviceRepository;
  leaseRepo?: LeaseManagerContract;
  gateway?: DeviceGateway;
  platformAdapter?: PlatformAdapter;
  ocrManager?: OcrServiceManager;
  deviceSessions?: DeviceSessionManager;
  interventions?: HumanInterventionManager;
  approvalManager?: ApprovalManager;
  mode?: "full" | "headless";
  sessionFactory?: SessionFactory;
  isDeviceCasting?: (deviceId: string) => boolean;
  textInput?: (deviceId: string, text: string) => Promise<void>;
  onDeviceStateChange?: (deviceId: string) => void;
  onDeviceConnectionOk?: (deviceId: string) => void;
  onDeviceConnectionError?: (deviceId: string, error: string) => void;
  onEnvUnhealthy?: (envId: string, status: "expired" | "invalid") => void;
  leaseHeartbeatIntervalMs?: number;
  /** 单台设备待执行队列上限，默认 20。 */
  maxDeviceQueueSize?: number;
}
