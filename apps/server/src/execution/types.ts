import type {
  DevicePlatform,
  DeviceRecord,
  HEADLESS_TARGET_ID,
  LeaseManagerContract,
  LiveStepProgress,
  PlatformAdapter,
  RunTargetType,
  TraceLoggerContract,
} from "@pilot/contracts";
import type { AutomationSession, RunControl, TypedEventBus } from "@pilot/core";
import type { DeviceGateway, OcrServiceManager } from "@pilot/device-gateway";
import type { L2SubprocessDriver, OnnxIconDetector, ScriptInstaller } from "@pilot/script-runner";
import type {
  ConfigRepository,
  DeviceRepository,
  EnvRepository,
  KvRepository,
  NotificationRepository,
  PatrolRepository,
  RunRepository,
  ScriptMetaRepository,
  ScriptRepository,
  ScriptVersionRepository,
} from "@pilot/storage";

export type RunKind = "queue" | "patrol" | "script";
export type BusyPolicy = "queue" | "reject";
export type ActiveRunStatus = "running" | "queued";

export const DEFAULT_MAX_DEVICE_QUEUE_SIZE = 20;

/** 设备租约 TTL 与续期间隔：续期由独立定时器负责，不再依赖步骤边界。 */
export const LEASE_TTL_MS = 90_000;
export const LEASE_HEARTBEAT_INTERVAL_MS = Math.floor(LEASE_TTL_MS / 3);

export interface SessionFactoryInput {
  deviceId: string;
  runId: string;
  activityId: string;
  dryRun: boolean;
  skipOcrEnsure?: boolean;
  trace: TraceLoggerContract;
  control: RunControl;
}

export type SessionFactory = (
  input: SessionFactoryInput,
) => Promise<AutomationSession> | AutomationSession;

export interface ActiveRunSummary {
  runId: string;
  targetType: RunTargetType;
  deviceId: string;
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
}

export interface QueuedRunSummary {
  runId: string;
  targetType: RunTargetType;
  deviceId: string;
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
}

export interface ActiveRunHandle extends ActiveRunSummary {
  control: RunControl;
  promise: Promise<void>;
}

export interface QueuedRunHandle {
  runId: string;
  targetType: RunTargetType;
  deviceId: string;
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

export type ExecutionTarget =
  | {
      targetType: "device";
      deviceId: string;
      platform: DevicePlatform;
      deviceRec: DeviceRecord;
    }
  | {
      targetType: "headless";
      deviceId: typeof HEADLESS_TARGET_ID;
      platform: "headless";
    };

export interface RecoveryRunRecord {
  runId: string;
  deviceId: string;
  target: string;
  status: string;
}

export interface ScriptExecutionResult {
  ok: boolean;
  output?: unknown;
  error?: string;
  durationMs: number;
  claimed: boolean;
  recoveryRuns?: RecoveryRunRecord[];
}

export interface RunManagerOptions {
  deviceRepo: DeviceRepository;
  leaseRepo: LeaseManagerContract;
  configRepo: ConfigRepository;
  patrolRepo: PatrolRepository;
  runRepo: RunRepository;
  scriptRepo: ScriptRepository;
  scriptVersionRepo?: ScriptVersionRepository;
  scriptMetaRepo?: ScriptMetaRepository;
  kvRepo?: KvRepository;
  envRepo?: EnvRepository;
  scriptInstaller?: ScriptInstaller;
  scriptDriver?: L2SubprocessDriver;
  iconDetector?: OnnxIconDetector;
  notificationRepo: NotificationRepository;
  gateway: DeviceGateway;
  platformAdapter: PlatformAdapter;
  ocrManager?: OcrServiceManager;
  eventBus: TypedEventBus;
  sessionFactory?: SessionFactory;
  isDeviceCasting?: (deviceId: string) => boolean;
  /**
   * 平台层统一的文本输入通道（Android 需要；iOS Swipt adapter 自带实现）。
   * 脚本层无需感知平台差异。
   */
  textInput?: (deviceId: string, text: string) => Promise<void>;
  onDeviceStateChange?: (deviceId: string) => void;
  onDeviceConnectionOk?: (deviceId: string) => void;
  onDeviceConnectionError?: (deviceId: string, error: string) => void;
  /** 租约续期间隔（毫秒），默认 TTL/3；测试可调小以加速验证。 */
  leaseHeartbeatIntervalMs?: number;
  /** 单台设备待执行队列上限，默认 20。 */
  maxDeviceQueueSize?: number;
}
