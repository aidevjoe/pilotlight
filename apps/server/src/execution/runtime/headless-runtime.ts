import {
  DEFAULT_HEADLESS_POOL_ID,
  type ExecutionTargetRef,
  headlessTarget,
  isHeadlessTargetId,
  type PatrolEntryState,
  ValidationError,
} from "@pilot/contracts";
import type { TypedEventBus } from "@pilot/core";
import type { ScriptPermission, ScriptPlatform } from "@pilot/script-sdk";
import type { ConfigRepository } from "@pilot/storage";
import { isPatrolStateDue } from "../../scripts/script-entries.js";
import {
  ApprovalInteractHandle,
  TraceLogHandle,
  TraceNotifyHandle,
} from "../../scripts/session-device-handle.js";
import type { ApprovalManager } from "../approval-manager.js";
import type {
  ResolvedExecutionTarget,
  RunExecutionLease,
  SnippetExecutionLease,
  TargetRuntime,
} from "./types.js";

export interface HeadlessTargetRuntimeOptions {
  configRepo: ConfigRepository;
  eventBus: TypedEventBus;
  approvalManager?: ApprovalManager;
}

/**
 * Headless 执行池运行时：
 * - 无物理设备、无租约、无锁屏/截图/人工接管；
 * - 并发上限由 `config.headless.maxConcurrency` 动态决定（1..64）。
 */
export class HeadlessTargetRuntime implements TargetRuntime {
  readonly kind = "headless" as const;

  constructor(private readonly opts: HeadlessTargetRuntimeOptions) {}

  getMaxConcurrency(): number {
    const raw = this.opts.configRepo.getConfig().headless?.maxConcurrency ?? 4;
    return Math.max(1, Math.min(64, Math.floor(raw) || 4));
  }

  getMaxQueueSize(baseQueueSize: number): number {
    return Math.max(baseQueueSize, this.getMaxConcurrency() * 4);
  }

  getDefaultSnippetPermissions(): ScriptPermission[] {
    return ["http.outbound", "kv.rw", "notify.send"];
  }

  resolveTarget(targetId?: string): ResolvedExecutionTarget {
    const trimmed = targetId?.trim();
    if (trimmed && !isHeadlessTargetId(trimmed)) {
      throw new ValidationError(`Headless targetId must start with "headless:" (got "${trimmed}")`);
    }
    const normalized = trimmed || DEFAULT_HEADLESS_POOL_ID;
    return {
      kind: "headless",
      id: normalized,
      platform: "headless",
      displayName: normalized === DEFAULT_HEADLESS_POOL_ID ? "Headless Pool" : normalized,
    };
  }

  listSchedulableTargets(): ExecutionTargetRef[] {
    return [headlessTarget()];
  }

  isTargetBusy(
    _targetId: string,
    activeCount: number,
    queuedCount: number,
  ): { busy: boolean; reason?: string } {
    const maxConcurrency = this.getMaxConcurrency();
    if (activeCount >= maxConcurrency || queuedCount > 0) {
      return {
        busy: true,
        reason: `Headless concurrency limit reached (${maxConcurrency}); try again later`,
      };
    }
    return { busy: false };
  }

  isBlockedForDrain(_targetId: string): boolean {
    return false;
  }

  validateQueuedTarget(_targetId: string): { valid: boolean; cancelReason?: string } {
    return { valid: true };
  }

  async ensureReadyForBackgroundTask(_targetId: string, _nowMs: number): Promise<boolean> {
    return true;
  }

  isPatrolEntryDue(input: {
    targetId: string;
    scriptId: string;
    existing?: PatrolEntryState;
    boundDevices: readonly string[];
    platforms?: readonly ScriptPlatform[];
    nowMs: number;
  }): boolean {
    const explicitlyBound =
      input.boundDevices.includes(input.targetId) ||
      input.boundDevices.some((id) => isHeadlessTargetId(id));
    if (!explicitlyBound) {
      return false;
    }
    return isPatrolStateDue(input.existing, input.nowMs);
  }

  notifyTargetStateChanged(_targetId: string): void {
    // Headless pool does not maintain per-device Scrcpy or transport state.
  }

  async onRunCrash(): Promise<{ hasFailureSnapshot: boolean }> {
    return { hasFailureSnapshot: false };
  }

  acquireRunLease(input: { runId: string; target: ResolvedExecutionTarget }): RunExecutionLease {
    const targetId = input.target.id;
    return {
      isLeaseLost: () => false,
      prepareSession: async () => undefined,
      createStepSession: async () => undefined,
      createCapabilities: async ({ runId, scriptId, entryId, runMode, control, trace }) => ({
        notify: new TraceNotifyHandle(
          trace,
          (evt) => this.opts.eventBus.emit("notification:emit", evt),
          { runId, scriptId, targetKind: "headless", targetId },
          runMode,
        ),
        interact: new ApprovalInteractHandle({
          runMode,
          trace,
          manager: this.opts.approvalManager,
          scriptId,
          runId,
          targetKind: "headless",
          targetId,
          signal: control.signal,
        }),
        logger: new TraceLogHandle(trace, { scriptId, entryId }),
      }),
      captureFailureSnapshot: async () => false,
      finalizeAfterRun: async () => undefined,
      release: () => undefined,
    };
  }

  acquireSnippetLease(input: { target: ResolvedExecutionTarget }): SnippetExecutionLease {
    const targetId = input.target.id;
    return {
      createCapabilities: async ({ evalRunId, scriptId, runMode, control, trace }) => ({
        notify: new TraceNotifyHandle(
          trace,
          (evt) => this.opts.eventBus.emit("notification:emit", evt),
          {
            runId: evalRunId,
            ...(scriptId ? { scriptId } : {}),
            targetKind: "headless",
            targetId,
          },
          runMode,
        ),
        interact: new ApprovalInteractHandle({
          runMode,
          trace,
          manager: this.opts.approvalManager,
          ...(scriptId ? { scriptId } : {}),
          runId: evalRunId,
          targetKind: "headless",
          targetId,
          signal: control.signal,
        }),
      }),
      release: () => undefined,
    };
  }
}
