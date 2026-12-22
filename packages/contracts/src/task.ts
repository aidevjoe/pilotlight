import type { DeviceAdapter } from "./device.js";
import type { TraceLoggerContract } from "./logging.js";
import type { NotificationEvent } from "./notification.js";
import type { ScreenReaderContract } from "./screen.js";
import type { TargetKind } from "./target.js";

export type ClaimState = "claimable" | "running" | "waiting" | "blocked" | "suspended" | "unknown";

export type PatrolSuspendReason = "circuit_open" | "env_expired";

export interface PatrolEntryState {
  targetKind: TargetKind;
  targetId: string;
  activityId: string;
  state: ClaimState;
  reason: string;
  nextRunAt?: number;
  lastRunAt?: number;
  failStreak: number;
  dayKey: string;
  /** 当 state === "suspended" 时，标记自动暂停原因（连续失败熔断 / 凭据过期）。 */
  suspendedReason?: PatrolSuspendReason;
  /** 因凭据过期暂停时记录关联的环境变量 ID，凭据恢复为 active 后自动解冻。 */
  blockedEnvIds?: string[];
  metadata?: Record<string, unknown>;
}

export interface PatrolOutcome {
  claimed: boolean;
  state: ClaimState;
  reason: string;
  nextRunAt?: number;
  summary?: string;
}

export interface ScopedKvStore {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set<T = unknown>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface SessionContext {
  readonly deviceId: string;
  readonly runId: string;
  readonly device: DeviceAdapter;
  readonly screen: ScreenReaderContract;
  readonly trace: TraceLoggerContract;
  readonly signal: AbortSignal;
  readonly kv: ScopedKvStore;
  readonly dryRun?: boolean;
  notify(event: Omit<NotificationEvent, "targetKind" | "targetId" | "runId" | "ts">): Promise<void>;
  sleep(ms: number): Promise<void>;
}

export interface PipelineStep {
  activityId: string;
  label?: string;
  params?: Record<string, unknown>;
}

export interface PipelineStepSummary {
  index: number;
  activityId: string;
  label: string;
  status: "success" | "failed" | "stopped" | "skipped";
  completedCount: number;
  durationMs: number;
  summary?: string;
  reason?: string;
  error?: string;
}

export interface LiveStepProgress {
  index: number;
  activityId: string;
  label: string;
  status: "pending" | "running" | "success" | "failed" | "stopped" | "skipped";
  completedCount: number;
  durationMs?: number;
  summary?: string;
  reason?: string;
  error?: string;
}

export type HumanInterventionStatus = "waiting" | "resumed" | "aborted" | "timeout";

export interface HumanInterventionEvent {
  id: string;
  runId: string;
  deviceId: string;
  title: string;
  message: string;
  requestedAt: number;
  expiresAt: number;
  status: HumanInterventionStatus;
  note?: string;
}
