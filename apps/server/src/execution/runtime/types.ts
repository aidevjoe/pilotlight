import type {
  DeviceRecord,
  ExecutionTargetRef,
  PatrolEntryState,
  RunControl,
  TargetKind,
  TraceLoggerContract,
} from "@pilot/contracts";
import type { AutomationSession } from "@pilot/device-gateway";
import type {
  DeviceHandle,
  HumanInterventionHandle,
  InteractHandle,
  LogHandle,
  NotifyHandle,
  RunMode,
} from "@pilot/script-runner";
import type { ScriptPermission, ScriptPlatform } from "@pilot/script-sdk";

export interface ResolvedExecutionTarget extends ExecutionTargetRef {
  readonly platform: ScriptPlatform;
  readonly displayName: string;
  readonly deviceRec?: DeviceRecord;
}

export interface TargetRuntimeCapabilities {
  device?: DeviceHandle;
  human?: HumanInterventionHandle;
  notify: NotifyHandle;
  interact?: InteractHandle;
  logger: LogHandle;
}

export interface RunExecutionLease {
  isLeaseLost(): boolean;
  prepareSession(input: {
    runId: string;
    activityId: string;
    dryRun: boolean;
    skipOcrEnsure?: boolean;
    skipAutoUnlock?: boolean;
    trace: TraceLoggerContract;
    control: RunControl;
  }): Promise<AutomationSession | undefined>;
  createStepSession(
    baseSession: AutomationSession | undefined,
    input: {
      runId: string;
      activityId?: string;
      dryRun: boolean;
      forceReconnect?: boolean;
      trace: TraceLoggerContract;
      control: RunControl;
    },
  ): Promise<AutomationSession | undefined>;
  createCapabilities(input: {
    runId: string;
    scriptId: string;
    entryId?: string;
    permissions?: readonly ScriptPermission[];
    runMode: RunMode;
    session?: AutomationSession;
    control: RunControl;
    trace: TraceLoggerContract;
  }): Promise<TargetRuntimeCapabilities>;
  captureFailureSnapshot(input: {
    runId: string;
    session?: AutomationSession;
    errorMessage?: string;
  }): Promise<boolean>;
  finalizeAfterRun(input: {
    runId: string;
    session?: AutomationSession;
    trace: TraceLoggerContract;
    hasQueuedRuns: boolean;
  }): Promise<void>;
  release(runId: string): void;
}

export interface SnippetExecutionLease {
  createCapabilities(input: {
    evalRunId: string;
    scriptId?: string;
    permissions: ScriptPermission[];
    dryRun: boolean;
    runMode: RunMode;
    control: RunControl;
    trace: TraceLoggerContract;
  }): Promise<{
    device?: DeviceHandle;
    notify: NotifyHandle;
    interact?: InteractHandle;
  }>;
  release(): void;
}

export interface TargetRuntime {
  readonly kind: TargetKind;

  getMaxConcurrency(): number;
  getMaxQueueSize(baseQueueSize: number): number;
  getDefaultSnippetPermissions(): ScriptPermission[];

  resolveTarget(targetId?: string): ResolvedExecutionTarget;
  listSchedulableTargets(): ExecutionTargetRef[];

  isTargetBusy(
    targetId: string,
    activeCount: number,
    queuedCount: number,
  ): { busy: boolean; reason?: string };

  isBlockedForDrain(targetId: string): boolean;
  validateQueuedTarget(targetId: string): { valid: boolean; cancelReason?: string };
  ensureReadyForBackgroundTask(targetId: string, nowMs: number): Promise<boolean>;

  isPatrolEntryDue(input: {
    targetId: string;
    scriptId: string;
    existing?: PatrolEntryState;
    boundDevices: readonly string[];
    platforms?: readonly ScriptPlatform[];
    nowMs: number;
  }): boolean;

  notifyTargetStateChanged(targetId: string): void;

  onRunCrash(
    runId: string,
    targetId: string,
    error: unknown,
  ): Promise<{ hasFailureSnapshot: boolean }>;

  acquireRunLease(input: {
    runId: string;
    target: ResolvedExecutionTarget;
    label: string;
    control: RunControl;
  }): RunExecutionLease | null;

  acquireSnippetLease(input: {
    target: ResolvedExecutionTarget;
    timeoutMs: number;
    isBusy: () => { busy: boolean; reason?: string };
  }): SnippetExecutionLease;
}
