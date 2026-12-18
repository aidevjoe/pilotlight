import { randomUUID } from "node:crypto";
import {
  type AppLocale,
  type ExecutionTargetRef,
  type HumanInterventionEvent,
  isHeadlessTargetId,
  type LiveStepProgress,
  type PipelineStep,
  RunControl,
  type ScheduleAccountRunConfig,
  type ScheduleRecoveryConfig,
  type TargetKind,
  type TraceLoggerContract,
  ValidationError,
} from "@pilot/contracts";
import { planQueueOrder, TraceLogger } from "@pilot/core";
import type { AutomationSession } from "@pilot/device-gateway";
import { clampRunOutput } from "@pilot/script-runner";
import type {
  ApprovalCallbackContext,
  ScriptEnvStatus,
  ScriptRunAccountInfo,
} from "@pilot/script-sdk";
import type { RunAccountMeta, RunAccountOutcome } from "@pilot/storage";
import { formatScriptTargetId, parseScriptTargetId } from "../scripts/script-entries.js";
import { DeviceSessionManager } from "./device-session.js";
import { HumanInterventionManager } from "./intervention-manager.js";
import { ExecutionQueueManager } from "./queue-manager.js";
import { RecoveryOrchestrator } from "./recovery-orchestrator.js";
import {
  buildBatchFailedNotification,
  buildBatchFinishedNotification,
  buildPatrolFinishedNotification,
  buildPatrolStepFailedNotification,
  buildQueueFinishedNotification,
  buildQueueStepFailedNotification,
  buildScriptFailedNotification,
  buildScriptFinishedNotification,
  formatDefaultQueueLabel,
  formatOutputBrief,
  formatPatrolRunLabel,
  formatRetryBatchLabel,
  isConnectionErrorMessage,
  type NotificationTargetInfo,
  normalizeAppLocale,
  stripRetryBatchSuffix,
} from "./run-notifications.js";
import { DeviceTargetRuntime } from "./runtime/device-runtime.js";
import { HeadlessTargetRuntime } from "./runtime/headless-runtime.js";
import { TargetRuntimeRegistry } from "./runtime/registry.js";
import type { ResolvedExecutionTarget, RunExecutionLease } from "./runtime/types.js";
import { ScriptExecutor } from "./script-executor.js";
import {
  executeSnippetEval,
  type SnippetEvalInput,
  type SnippetEvalResult,
} from "./snippet-eval.js";
import {
  type ActiveRunHandle,
  type ActiveRunStatus,
  type ActiveRunSummary,
  type BusyPolicy,
  DEFAULT_MAX_DEVICE_QUEUE_SIZE,
  hasDevicePermissions,
  type QueuedRunSummary,
  type RecoveryRunRecord,
  type RunKind,
  type RunManagerOptions,
  type SessionFactory,
  type SessionFactoryInput,
} from "./types.js";

export {
  type ActiveRunStatus,
  type ActiveRunSummary,
  type BusyPolicy,
  DEFAULT_MAX_DEVICE_QUEUE_SIZE,
  type QueuedRunSummary,
  type RunKind,
  type RunManagerOptions,
  type SessionFactory,
  type SessionFactoryInput,
};

async function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) {
    return;
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function mergeRunOutputMap(
  target: Record<string, unknown>,
  incoming?: Record<string, unknown>,
): void {
  if (!incoming) return;
  Object.assign(target, incoming);
}

function finalizeRunOutput(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  if (Object.keys(raw).length === 0) return undefined;
  const clamped = clampRunOutput(raw);
  return Object.keys(clamped.data).length > 0 ? clamped.data : undefined;
}

export class RunManager {
  private readonly opts: RunManagerOptions;
  readonly runtimeRegistry: TargetRuntimeRegistry;
  private readonly interventions?: HumanInterventionManager;
  private readonly deviceSessions?: DeviceSessionManager;
  private readonly queues: ExecutionQueueManager;
  private readonly scripts: ScriptExecutor;
  private readonly recovery?: RecoveryOrchestrator;
  private readonly fanOutControllers = new Set<AbortController>();
  private readonly fanOutPromises = new Set<Promise<void>>();

  constructor(opts: RunManagerOptions) {
    this.opts = opts;

    if (opts.runtimeRegistry) {
      this.runtimeRegistry = opts.runtimeRegistry;
      this.deviceSessions = opts.deviceSessions;
      this.interventions = opts.interventions;
    } else {
      const registry = new TargetRuntimeRegistry();
      registry.register(
        new HeadlessTargetRuntime({
          configRepo: opts.configRepo,
          eventBus: opts.eventBus,
        }),
      );
      if (
        opts.mode !== "headless" &&
        opts.deviceRepo &&
        opts.leaseRepo &&
        opts.gateway &&
        opts.platformAdapter
      ) {
        this.deviceSessions =
          opts.deviceSessions ??
          new DeviceSessionManager({
            deviceRepo: opts.deviceRepo,
            leaseRepo: opts.leaseRepo,
            configRepo: opts.configRepo,
            runRepo: opts.runRepo,
            gateway: opts.gateway,
            platformAdapter: opts.platformAdapter,
            ocrManager: opts.ocrManager,
            eventBus: opts.eventBus,
            sessionFactory: opts.sessionFactory,
            isDeviceCasting: opts.isDeviceCasting,
            onDeviceConnectionOk: opts.onDeviceConnectionOk,
            onDeviceConnectionError: opts.onDeviceConnectionError,
            leaseHeartbeatIntervalMs: opts.leaseHeartbeatIntervalMs,
          });
        this.interventions =
          opts.interventions ??
          new HumanInterventionManager(opts.deviceRepo, opts.eventBus, () =>
            this.getNotificationLocale(),
          );
        registry.register(
          new DeviceTargetRuntime({
            deviceRepo: opts.deviceRepo,
            leaseRepo: opts.leaseRepo,
            configRepo: opts.configRepo,
            eventBus: opts.eventBus,
            deviceSessions: this.deviceSessions,
            interventions: this.interventions,
            textInput: opts.textInput,
            onDeviceStateChange: opts.onDeviceStateChange,
            onDeviceConnectionError: opts.onDeviceConnectionError,
          }),
        );
      }
      this.runtimeRegistry = registry;
    }

    this.queues = new ExecutionQueueManager(
      {
        runRepo: opts.runRepo,
        eventBus: opts.eventBus,
        runtimeRegistry: this.runtimeRegistry,
        maxDeviceQueueSize: opts.maxDeviceQueueSize,
      },
      (runId, targetKind, targetId, error) => this.onRunCrash(runId, targetKind, targetId, error),
    );

    this.scripts = new ScriptExecutor({
      configRepo: opts.configRepo,
      patrolRepo: opts.patrolRepo,
      scriptRepo: opts.scriptRepo,
      scriptVersionRepo: opts.scriptVersionRepo,
      scriptMetaRepo: opts.scriptMetaRepo,
      kvRepo: opts.kvRepo,
      envRepo: opts.envRepo,
      scriptInstaller: opts.scriptInstaller,
      scriptDriver: opts.scriptDriver,
      aiService: opts.aiService,
      sshProfileRepo: opts.sshProfileRepo,
      auditRepo: opts.auditRepo,
      artifactStore: opts.artifactStore,
      runtimeRegistry: this.runtimeRegistry,
      onEnvUnhealthy: opts.onEnvUnhealthy,
    });

    if (opts.deviceRepo && this.runtimeRegistry.has("device")) {
      this.recovery = new RecoveryOrchestrator({
        deviceRepo: opts.deviceRepo,
        runRepo: opts.runRepo,
        eventBus: opts.eventBus,
        hasDeviceRuntime: () => this.runtimeRegistry.has("device"),
        isDeviceConnected: opts.gateway
          ? (deviceId) => opts.gateway?.getSlot(deviceId) !== undefined
          : undefined,
        resolveScriptPlatforms: (scriptId, entryId) =>
          this.scripts.resolveAndValidateScriptTarget(scriptId, entryId).manifest?.platforms,
        getLocale: () => this.getNotificationLocale(),
      });
    }
  }

  // ── Human Intervention ──────────────────────────────────────────────────────

  listActiveInterventions(): HumanInterventionEvent[] {
    return this.interventions?.listActive() ?? [];
  }

  resolveHumanIntervention(
    runId: string,
    action: "continue" | "abort",
    note?: string,
  ): { ok: boolean; event?: HumanInterventionEvent } {
    if (!this.interventions) {
      return { ok: false };
    }
    return this.interventions.resolve(runId, action, note, (reason) => {
      const active = this.queues.getActiveHandle(runId);
      active?.control.stop(reason, "user");
    });
  }

  // ── Script / Device Cache Introspection ────────────────────────────────────

  isScriptVersionRunning(scriptId: string, version: string): boolean {
    return this.scripts.isScriptVersionRunning(scriptId, version);
  }

  isScriptInUse(scriptId: string): { activeRunIds: string[]; queuedRunIds: string[] } {
    return this.queues.isScriptInUse(scriptId);
  }

  invalidateDeviceCache(deviceId?: string): void {
    this.deviceSessions?.invalidateDeviceCache(deviceId);
  }

  // ── Active / Queued Run Queries & Controls ─────────────────────────────────

  listActiveRuns(filter?: { targetKind?: TargetKind; targetId?: string }): ActiveRunSummary[] {
    return this.queues.listActive(filter);
  }

  getActiveRun(runId: string): ActiveRunSummary | undefined {
    return this.queues.getActive(runId);
  }

  listQueuedRuns(filter?: { targetKind?: TargetKind; targetId?: string }): QueuedRunSummary[] {
    return this.queues.listQueued(filter);
  }

  getQueuedRun(runId: string): QueuedRunSummary | undefined {
    return this.queues.getQueued(runId);
  }

  hasQueuedRuns(targetKind: TargetKind, targetId: string): boolean {
    return this.queues.hasQueued(targetKind, targetId);
  }

  reorderQueuedRun(
    runId: string,
    targetIndex: number,
  ): { ok: boolean; targetKind?: TargetKind; targetId?: string; items: QueuedRunSummary[] } {
    return this.queues.reorder(runId, targetIndex);
  }

  clearQueue(
    targetKind: TargetKind,
    targetId: string,
    reason?: string,
  ): { cleared: number; runIds: string[] } {
    return this.queues.clearQueue(targetKind, targetId, reason);
  }

  clearQueuesByKind(
    targetKind: TargetKind,
    reason?: string,
  ): { cleared: number; runIds: string[] } {
    return this.queues.clearQueuesByKind(targetKind, reason);
  }

  clearAllQueues(reason = "All queues cleared"): { cleared: number; runIds: string[] } {
    return this.queues.clearAllQueues(reason);
  }

  async waitForRun(runId: string): Promise<void> {
    await this.queues.waitForRun(runId);
  }

  stopRun(
    runId: string,
    reason = "Stop requested from console",
  ): { stopped: boolean; runId: string; reason: string } {
    this.opts.approvalManager?.cancelByRunId(runId, reason);
    return this.queues.stopRun(runId, reason);
  }

  async stopTargetRuns(
    targetKind: TargetKind,
    targetId: string,
    reason = "Target removed",
  ): Promise<{ stoppedActive: number; clearedQueued: number }> {
    return this.queues.stopTargetRuns(targetKind, targetId, reason);
  }

  async stopAll(): Promise<void> {
    for (const ctrl of this.fanOutControllers) {
      ctrl.abort();
    }
    await this.queues.stopAll();
    if (this.fanOutPromises.size > 0) {
      await Promise.allSettled(Array.from(this.fanOutPromises));
    }
  }

  // ── Patrol Due Queries ─────────────────────────────────────────────────────

  listDuePatrolTargets(target: ExecutionTargetRef, nowMs = Date.now()): string[] {
    return this.scripts.listDuePatrolTargets(target, nowMs);
  }

  // ── Internal Lifecycle Helpers ─────────────────────────────────────────────

  private resolveExecutionTarget(
    targetKind: TargetKind | undefined,
    targetId: string | undefined,
  ): ResolvedExecutionTarget {
    const resolvedKind: TargetKind =
      targetKind ?? (targetId && !isHeadlessTargetId(targetId) ? "device" : "headless");
    const runtime = this.runtimeRegistry.require(resolvedKind);
    return runtime.resolveTarget(targetId);
  }

  private async executeStepScript(input: {
    runId: string;
    target: ResolvedExecutionTarget;
    lease: RunExecutionLease;
    scriptId: string;
    entryId?: string;
    dryRun: boolean;
    session?: AutomationSession;
    control: RunControl;
    trace: TraceLoggerContract;
    params?: Record<string, unknown>;
    timeoutMsOverride?: number;
    recovery?: ScheduleRecoveryConfig;
    recoveryBudget?: { remaining: number };
    account?: ScriptRunAccountInfo;
    isolateStore?: boolean;
    redactSecrets?: string[];
    approval?: ApprovalCallbackContext;
  }) {
    const runOnce = () =>
      this.scripts.executeInline({
        runId: input.runId,
        target: input.target,
        lease: input.lease,
        scriptId: input.scriptId,
        entryId: input.entryId,
        dryRun: input.dryRun,
        session: input.session,
        control: input.control,
        trace: input.trace,
        params: input.params,
        timeoutMsOverride: input.timeoutMsOverride,
        account: input.account,
        isolateStore: input.isolateStore,
        redactSecrets: input.redactSecrets,
        approval: input.approval,
      });

    if (input.target.kind === "headless" && this.recovery) {
      return this.recovery.executeWithRecovery(
        {
          runId: input.runId,
          targetId: input.target.id,
          scriptId: input.scriptId,
          entryId: input.entryId,
          dryRun: input.dryRun,
          control: input.control,
          trace: input.trace,
          recovery: input.recovery,
          recoveryBudget: input.recoveryBudget,
        },
        {
          executeAttempt: runOnce,
          startDeviceScriptRun: (recInput) =>
            this.startScriptRun({
              targetKind: "device",
              targetId: recInput.deviceId,
              scriptId: recInput.scriptId,
              entryId: recInput.entryId,
              dryRun: false,
              params: input.account
                ? {
                    ...(recInput.params ?? {}),
                    envId: input.account.envId,
                    envName: input.account.envName,
                    ...(input.account.remark ? { accountRemark: input.account.remark } : {}),
                  }
                : recInput.params,
              account: input.account
                ? {
                    envId: input.account.envId,
                    envName: input.account.envName,
                    ...(input.account.remark ? { remark: input.account.remark } : {}),
                    ...(input.account.tags ? { tags: [...input.account.tags] } : {}),
                  }
                : undefined,
              ...(input.redactSecrets?.length ? { redactSecrets: input.redactSecrets } : {}),
              busyPolicy: recInput.busyPolicy,
            }),
          waitForRun: (runId) => this.waitForRun(runId),
          stopRun: (runId, reason) => {
            this.stopRun(runId, reason);
          },
        },
      );
    }

    const res = await runOnce();
    if (
      input.target.kind === "headless" &&
      res.ok &&
      !input.control.shouldStop &&
      !input.dryRun &&
      res.output &&
      typeof res.output === "object" &&
      !Array.isArray(res.output) &&
      (res.output as { status?: unknown }).status === "blocked"
    ) {
      const rec = res.output as Record<string, unknown>;
      const reason =
        typeof rec.reason === "string" && rec.reason.trim()
          ? rec.reason
          : typeof rec.summary === "string" && rec.summary.trim()
            ? rec.summary
            : typeof rec.message === "string"
              ? rec.message
              : "Script blocked (recovery unavailable in headless mode)";
      return {
        ...res,
        ok: false,
        error: reason,
      };
    }
    return res;
  }

  private failRunBeforeExecution(
    runId: string,
    target: ResolvedExecutionTarget,
    reason: string,
  ): void {
    this.opts.runRepo.finishRun(runId, "failed", { reason });
    this.queues.deleteActive(runId);
    this.opts.eventBus.emit("run:updated", {
      runId,
      targetKind: target.kind,
      targetId: target.id,
      status: "failed",
    });
    this.runtimeRegistry.get(target.kind)?.notifyTargetStateChanged(target.id);
    this.queues.drain(target.kind, target.id);
  }

  private onRunCrash(
    runId: string,
    targetKind: TargetKind,
    targetId: string,
    error: unknown,
  ): Promise<void> {
    return this.handleRunCrash(runId, targetKind, targetId, error);
  }

  /**
   * 后台运行体（`handle.promise`）的统一兜底失败处理：
   * 防止未预期异常变为 unhandledRejection 或使 DB 永久滞留 `running`。
   */
  private async handleRunCrash(
    runId: string,
    targetKind: TargetKind,
    targetId: string,
    error: unknown,
  ): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `[pilotlight] Run ${runId} (${targetKind}:${targetId}) terminated with runtime error: ${message}`,
    );
    const runtime = this.runtimeRegistry.get(targetKind);
    try {
      const current = this.opts.runRepo.getRun(runId);
      const crashResult = runtime
        ? await runtime
            .onRunCrash(runId, targetId, error)
            .catch(() => ({ hasFailureSnapshot: false }))
        : { hasFailureSnapshot: false };
      if (!current || current.status === "running" || current.status === "queued") {
        this.opts.runRepo.finishRun(runId, "failed", {
          reason: `Uncaught runtime error: ${message}`,
          ...(crashResult.hasFailureSnapshot ? { hasFailureSnapshot: true } : {}),
        });
        this.opts.eventBus.emit("run:updated", {
          runId,
          targetKind,
          targetId,
          status: "failed",
        });
      }
    } catch (inner) {
      console.error(
        `[pilotlight] Failed to persist terminal failure state for run ${runId}: ${inner instanceof Error ? inner.message : String(inner)}`,
      );
    } finally {
      this.queues.deleteActive(runId);
      runtime?.notifyTargetStateChanged(targetId);
      this.queues.drain(targetKind, targetId);
    }
  }

  private getNotificationLocale(): AppLocale {
    return normalizeAppLocale(this.opts.configRepo.getConfig().console?.locale);
  }

  private resolveNotificationTarget(target: ResolvedExecutionTarget): NotificationTargetInfo {
    if (target.kind === "device") {
      const latest = this.opts.deviceRepo?.getById(target.id);
      return {
        kind: target.kind,
        id: target.id,
        name: latest?.name ?? target.displayName,
        transportAddr: latest?.transportAddr ?? target.deviceRec?.transportAddr,
      };
    }
    return {
      kind: target.kind,
      id: target.id,
      name: target.displayName,
    };
  }

  /**
   * 统一的目标无关运行生命周期：
   * TargetRuntime 租约 -> 会话准备 -> 执行体 -> 终态落库 -> 释放租约与队列派发。
   */
  private launchManagedRun(input: {
    runId: string;
    target: ResolvedExecutionTarget;
    runKind: RunKind;
    label: string;
    dryRun: boolean;
    startedAt: number;
    steps: LiveStepProgress[];
    scriptId?: string;
    entryId?: string;
    batchId?: string;
    account?: RunAccountMeta;
    firstActivityId: string;
    skipOcrEnsure?: boolean;
    skipAutoUnlock?: boolean;
    execute: (ctx: {
      handle: ActiveRunHandle;
      lease: RunExecutionLease;
      control: RunControl;
      trace: TraceLoggerContract;
      session?: AutomationSession;
      setSession: (next: AutomationSession | undefined) => void;
    }) => Promise<void>;
  }): ActiveRunHandle {
    const { runId, target, runKind, label, dryRun, startedAt, steps } = input;
    const runtime = this.runtimeRegistry.require(target.kind);
    const control = new RunControl();
    const trace = new TraceLogger({
      runId,
      targetKind: target.kind,
      targetId: target.id,
      runRepo: this.opts.runRepo,
      eventBus: this.opts.eventBus,
      minLevel: this.opts.configRepo.getConfig().scriptGateway.logLevel,
    });
    const handle: ActiveRunHandle = {
      runId,
      targetKind: target.kind,
      targetId: target.id,
      runKind,
      label,
      dryRun,
      startedAt,
      status: "running",
      currentStepIndex: 0,
      steps,
      scriptId: input.scriptId,
      entryId: input.entryId,
      batchId: input.batchId,
      account: input.account,
      control,
      promise: Promise.resolve(),
    };
    this.queues.registerActive(handle);

    handle.promise = (async () => {
      const lease = runtime.acquireRunLease({
        runId,
        target,
        label,
        control,
      });
      if (!lease) {
        this.failRunBeforeExecution(runId, target, "Failed to acquire execution lease");
        return;
      }

      let session: AutomationSession | undefined;
      try {
        session = await lease.prepareSession({
          runId,
          activityId: input.firstActivityId,
          dryRun,
          skipOcrEnsure: input.skipOcrEnsure,
          skipAutoUnlock: input.skipAutoUnlock,
          trace,
          control,
        });

        await input.execute({
          handle,
          lease,
          control,
          trace,
          session,
          setSession: (next) => {
            session = next;
          },
        });
      } finally {
        lease.release(runId);
        await lease.finalizeAfterRun({
          runId,
          session,
          trace,
          hasQueuedRuns: this.queues.hasQueued(target.kind, target.id),
        });
        this.queues.deleteActive(runId);
        runtime.notifyTargetStateChanged(target.id);
        this.queues.drain(target.kind, target.id);
      }
    })().catch((error) => this.onRunCrash(runId, target.kind, target.id, error));

    return handle;
  }

  // ── Public Run Entrypoints ─────────────────────────────────────────────────

  async startQueueRun(input: {
    targetKind?: TargetKind;
    targetId?: string;
    steps?: PipelineStep[];
    activityId?: string;
    label?: string;
    dryRun?: boolean;
    orderMode?: string;
    allowedTaskKinds?: string[];
    taskTimeoutSeconds?: number;
    retryLimit?: number;
    retryDelaySeconds?: number;
    busyPolicy?: BusyPolicy;
    recovery?: ScheduleRecoveryConfig;
    batchId?: string;
    account?: RunAccountMeta;
    isolateStore?: boolean;
    suppressIndividualNotification?: boolean;
    redactSecrets?: string[];
    approval?: ApprovalCallbackContext;
    batchRetryConfig?: {
      steps: PipelineStep[];
      taskTimeoutSeconds?: number;
      retryLimit?: number;
      retryDelaySeconds?: number;
      recovery?: ScheduleRecoveryConfig;
      concurrency: number;
      staggerSeconds: number;
      orderMode?: string;
      allowedTaskKinds?: string[];
    };
  }): Promise<ActiveRunSummary> {
    const target = this.resolveExecutionTarget(input.targetKind, input.targetId);

    let steps = input.steps ?? [];
    if (steps.length === 0 && input.activityId) {
      steps = [
        {
          activityId: input.activityId.trim(),
          label: input.label,
        },
      ];
    }
    if (steps.length === 0) {
      steps = this.scripts.collectDefaultQueueSteps(target.platform);
    }
    if (steps.length === 0) {
      throw new ValidationError(
        target.kind === "headless"
          ? "No runnable default headless queue scripts; select scripts or add them to the queue first"
          : "No runnable default queue scripts on this device; select scripts or add them to the queue first",
      );
    }

    const allowedKindsSet =
      input.allowedTaskKinds && input.allowedTaskKinds.length > 0
        ? new Set(input.allowedTaskKinds)
        : undefined;
    const stepLabels = new Map<string, string>();
    const filteredSteps: PipelineStep[] = [];
    let queueNeedsDeviceAccess = false;
    for (const step of steps) {
      const scriptTarget = parseScriptTargetId(step.activityId);
      if (!scriptTarget) {
        throw new ValidationError(`Unknown script step: ${step.activityId}`);
      }
      const resolved = this.scripts.resolveAndValidateScriptTarget(
        scriptTarget.scriptId,
        scriptTarget.entryId,
      );
      this.scripts.assertPlatformSupported(target.platform, resolved);
      if (
        allowedKindsSet &&
        resolved.taskKindIds &&
        resolved.taskKindIds.length > 0 &&
        !resolved.taskKindIds.some((k) => allowedKindsSet.has(k))
      ) {
        continue;
      }
      const stepPerms =
        (resolved.activeVersion?.manifest.permissions as string[] | undefined) ??
        resolved.script.manifest.permissions;
      if (hasDevicePermissions(stepPerms)) {
        queueNeedsDeviceAccess = true;
      }
      stepLabels.set(step.activityId, step.label || resolved.displayName);
      filteredSteps.push(step);
    }
    steps = filteredSteps;
    if (steps.length === 0) {
      throw new ValidationError("No runnable script steps match the current task filter");
    }

    const cfg = this.opts.configRepo.getConfig();
    const orderPlan = planQueueOrder(steps, {
      mode: input.orderMode ?? cfg.queue.orderMode,
      seed: cfg.queue.orderSeed,
    });
    const plannedSteps = [...orderPlan.steps];

    const dryRun = input.dryRun ?? false;
    const label =
      input.label?.trim() ||
      (plannedSteps.length === 1
        ? (stepLabels.get(plannedSteps[0]?.activityId ?? "") ??
          plannedSteps[0]?.activityId ??
          "Single step")
        : formatDefaultQueueLabel(target.kind, plannedSteps.length, this.getNotificationLocale()));
    const runId = `run-${Date.now()}-${randomUUID().slice(0, 6)}`;
    const initialLiveSteps: LiveStepProgress[] = plannedSteps.map((s, idx) => ({
      index: idx + 1,
      activityId: s.activityId,
      label: stepLabels.get(s.activityId) ?? s.label ?? s.activityId,
      status: "pending",
      completedCount: 0,
    }));
    const attribution = this.scripts.deriveScriptAttribution(plannedSteps.map((s) => s.activityId));

    return this.queues.submitOrEnqueue({
      runId,
      targetKind: target.kind,
      targetId: target.id,
      runKind: "queue",
      label,
      dryRun,
      steps: initialLiveSteps,
      scriptId: attribution.scriptId,
      entryId: attribution.entryId,
      batchId: input.batchId,
      account: input.account,
      busyPolicy: input.busyPolicy ?? "queue",
      launch: (startedAt) =>
        this.launchManagedRun({
          runId,
          target,
          runKind: "queue",
          label,
          dryRun,
          startedAt,
          steps: initialLiveSteps,
          scriptId: attribution.scriptId,
          entryId: attribution.entryId,
          batchId: input.batchId,
          account: input.account,
          firstActivityId: plannedSteps[0]?.activityId ?? "",
          skipAutoUnlock: !queueNeedsDeviceAccess,
          execute: async ({ handle, lease, control, trace, session, setSession }) => {
            let completedCount = 0;
            let failedCount = 0;
            let lastMarkedAccountStatus: ScriptEnvStatus | undefined;
            let sawBlockedOutcome = false;
            let capturedFailureSnapshot = false;
            const errors: string[] = [];
            const allRecoveryRuns: RecoveryRunRecord[] = [];
            const collectedOutput: Record<string, unknown> = {};
            if (orderPlan.note) {
              trace.lifecycle("info", orderPlan.note);
            }

            const timeoutMsOverride =
              input.taskTimeoutSeconds && input.taskTimeoutSeconds > 0
                ? Math.floor(input.taskTimeoutSeconds * 1000)
                : undefined;
            const maxRetries = Math.max(0, Math.min(10, Math.floor(input.retryLimit ?? 0)));
            const retryDelayMs = Math.max(0, Math.floor((input.retryDelaySeconds ?? 0) * 1000));
            let activeSession = session;
            let lastStepHadConnectionError = false;

            for (let idx = 0; idx < plannedSteps.length; idx++) {
              const step = plannedSteps[idx];
              if (!step) continue;
              if (control.shouldStop) {
                for (let rem = idx; rem < initialLiveSteps.length; rem++) {
                  const skippedStep = initialLiveSteps[rem];
                  if (skippedStep && skippedStep.status === "pending") {
                    skippedStep.status = "skipped";
                  }
                }
                break;
              }
              handle.currentStepIndex = idx;
              const liveStep = initialLiveSteps[idx];
              if (liveStep) {
                liveStep.status = "running";
              }

              const scriptTarget = parseScriptTargetId(step.activityId);
              if (!scriptTarget) {
                if (liveStep) {
                  liveStep.status = "failed";
                  liveStep.error = `Unknown script step: ${step.activityId}`;
                }
                failedCount += 1;
                errors.push(`${step.activityId}: Unknown script step`);
                continue;
              }

              let stepSession =
                idx === 0 && !lastStepHadConnectionError
                  ? activeSession
                  : await lease.createStepSession(activeSession, {
                      runId,
                      activityId: step.activityId,
                      dryRun,
                      forceReconnect: lastStepHadConnectionError,
                      trace,
                      control,
                    });
              activeSession = stepSession;
              setSession(stepSession);
              lastStepHadConnectionError = false;

              const stepStart = Date.now();
              let stepSucceeded = false;
              let stepBlocked = false;
              let lastError: string | undefined;
              let lastStepOutput: Record<string, unknown> | undefined;
              let attemptsUsed = 0;
              const recoveryBudget = {
                remaining: Math.max(
                  1,
                  Math.min(3, Math.floor(input.recovery?.maxAttempts ?? 1) || 1),
                ),
              };

              for (let attempt = 0; attempt <= maxRetries; attempt++) {
                if (attempt > 0) {
                  if (control.shouldStop) break;
                  await sleepAbortable(retryDelayMs, control.signal);
                  if (control.shouldStop) break;
                  stepSession = await lease.createStepSession(stepSession, {
                    runId,
                    activityId: step.activityId,
                    dryRun,
                    forceReconnect: isConnectionErrorMessage(lastError),
                    trace,
                    control,
                  });
                  activeSession = stepSession;
                  setSession(stepSession);
                }
                attemptsUsed = attempt + 1;
                try {
                  const stepRes = await this.executeStepScript({
                    runId,
                    target,
                    lease,
                    scriptId: scriptTarget.scriptId,
                    entryId: scriptTarget.entryId,
                    dryRun,
                    session: stepSession,
                    control,
                    trace,
                    params: step.params,
                    timeoutMsOverride,
                    recovery: input.recovery,
                    recoveryBudget,
                    account: input.account
                      ? {
                          envId: input.account.envId,
                          envName: input.account.envName,
                          ...(input.account.remark ? { remark: input.account.remark } : {}),
                          ...(input.account.tags ? { tags: input.account.tags } : {}),
                        }
                      : undefined,
                    isolateStore: input.isolateStore,
                    redactSecrets: input.redactSecrets,
                    approval: input.approval,
                  });
                  if ("markedAccountStatus" in stepRes && stepRes.markedAccountStatus) {
                    lastMarkedAccountStatus = stepRes.markedAccountStatus;
                  }
                  stepBlocked = Boolean(
                    stepRes.output &&
                      typeof stepRes.output === "object" &&
                      !Array.isArray(stepRes.output) &&
                      (stepRes.output as { status?: unknown }).status === "blocked",
                  );
                  if (stepRes.recoveryRuns?.length) {
                    allRecoveryRuns.push(...stepRes.recoveryRuns);
                  }
                  lastStepOutput = stepRes.structuredOutput;
                  if (stepRes.ok) {
                    stepSucceeded = true;
                    lastError = undefined;
                    break;
                  }
                  lastError = stepRes.error ?? "Script execution failed";
                } catch (error) {
                  stepBlocked = false;
                  lastError = error instanceof Error ? error.message : String(error);
                }
                if (control.shouldStop || control.stoppedByUser) break;
                if (attempt < maxRetries) {
                  trace.warn(
                    `Step ${stepLabels.get(step.activityId) ?? step.activityId} attempt ${attempt + 1} failed (${lastError ?? "Unknown error"}); retrying ${retryDelayMs > 0 ? `in ${Math.round(retryDelayMs / 1000)}s` : "immediately"} (${attempt + 1}/${maxRetries})`,
                  );
                }
              }
              if (stepBlocked && !control.stoppedByUser) {
                sawBlockedOutcome = true;
              }

              if (lastStepOutput) {
                mergeRunOutputMap(collectedOutput, lastStepOutput);
              }
              const durationMs = Math.max(0, Date.now() - stepStart);
              const stoppedByUser = control.stoppedByUser;
              if (liveStep) {
                liveStep.durationMs = durationMs;
                liveStep.completedCount = stepSucceeded ? 1 : 0;
                liveStep.status = stoppedByUser ? "stopped" : stepSucceeded ? "success" : "failed";
                liveStep.error = stoppedByUser ? undefined : lastError;
              }
              if (stepSucceeded) {
                completedCount += 1;
              } else if (!stoppedByUser) {
                failedCount += 1;
                const errText = lastError ?? "Script execution failed";
                lastStepHadConnectionError = isConnectionErrorMessage(errText);
                errors.push(`${step.activityId}: ${errText}`);
                let stepCapturedSnapshot = false;
                if (!capturedFailureSnapshot && !dryRun) {
                  stepCapturedSnapshot = await lease.captureFailureSnapshot({
                    runId,
                    session: stepSession,
                    errorMessage: errText,
                  });
                  capturedFailureSnapshot = stepCapturedSnapshot;
                }
                if (!input.suppressIndividualNotification) {
                  this.opts.eventBus.emit(
                    "notification:emit",
                    buildQueueStepFailedNotification({
                      locale: this.getNotificationLocale(),
                      target: this.resolveNotificationTarget(target),
                      runId,
                      runLabel: label,
                      stepIndex: idx + 1,
                      totalSteps: plannedSteps.length,
                      stepLabel: stepLabels.get(step.activityId) ?? step.activityId,
                      activityId: step.activityId,
                      scriptId: scriptTarget.scriptId,
                      entryId: scriptTarget.entryId,
                      durationMs,
                      attempts: attemptsUsed || 1,
                      maxRetries,
                      completedCount,
                      failedCount,
                      errorText: errText,
                      hasFailureSnapshot: stepCapturedSnapshot,
                      output: lastStepOutput,
                      account: input.account,
                    }),
                  );
                }
              }
            }

            const leaseLost = lease.isLeaseLost();
            const status = leaseLost
              ? "failed"
              : control.shouldStop
                ? "stopped"
                : failedCount > 0
                  ? "failed"
                  : "success";
            const reason = leaseLost
              ? "Device lease lost; run aborted"
              : control.shouldStop
                ? control.reason || "Stopped by user"
                : failedCount > 0
                  ? (errors[0] ?? "Some steps failed")
                  : "Queue completed";
            const hasFailureSnapshot =
              capturedFailureSnapshot ||
              (status === "failed" && !dryRun && !control.stoppedByUser
                ? await lease.captureFailureSnapshot({
                    runId,
                    session: activeSession,
                    errorMessage: reason,
                  })
                : false);

            let finalAccountMeta: RunAccountMeta | undefined;
            if (input.account) {
              const currentEnvStatus =
                lastMarkedAccountStatus ?? this.opts.envRepo?.getById(input.account.envId)?.status;
              let accountOutcome: RunAccountOutcome;
              if (currentEnvStatus === "expired" || currentEnvStatus === "invalid") {
                accountOutcome = "expired";
              } else if (sawBlockedOutcome && !leaseLost && !control.shouldStop) {
                accountOutcome = "blocked";
              } else if (status === "success") {
                accountOutcome = "success";
                // 若该账号此前被标为异常且本次未再标异常并成功跑通，自动恢复为 active
                if (
                  !dryRun &&
                  this.opts.envRepo &&
                  this.opts.envRepo.getById(input.account.envId)?.status !== "active"
                ) {
                  this.opts.envRepo.markStatus(input.account.envId, "active", "");
                }
              } else {
                accountOutcome = "failed";
              }
              finalAccountMeta = {
                ...input.account,
                accountOutcome,
              };
              this.opts.runRepo.updateRunAccount(runId, finalAccountMeta);
            }

            const finalOutput = finalizeRunOutput(collectedOutput);
            const finishedAt = Date.now();
            this.opts.runRepo.finishRun(
              runId,
              status,
              {
                completedCount,
                failedCount,
                reason,
                errors,
                steps: initialLiveSteps,
                ...(allRecoveryRuns.length > 0 ? { recoveryRuns: allRecoveryRuns } : {}),
                ...(hasFailureSnapshot ? { hasFailureSnapshot: true } : {}),
                ...(finalAccountMeta ? { accountOutcome: finalAccountMeta.accountOutcome } : {}),
                ...(input.batchRetryConfig ? { batchRetryConfig: input.batchRetryConfig } : {}),
              },
              finishedAt,
              finalOutput,
            );
            if (status === "success" && !dryRun && !input.suppressIndividualNotification) {
              const durationMs = Math.max(0, finishedAt - startedAt);
              this.opts.eventBus.emit(
                "notification:emit",
                buildQueueFinishedNotification({
                  locale: this.getNotificationLocale(),
                  target: this.resolveNotificationTarget(target),
                  runId,
                  runLabel: label,
                  completedCount,
                  totalSteps: plannedSteps.length,
                  durationMs,
                  reason,
                  scriptId: attribution.scriptId,
                  entryId: attribution.entryId,
                  output: finalOutput,
                  account: finalAccountMeta,
                  ts: finishedAt,
                }),
              );
            }
            this.opts.eventBus.emit("run:updated", {
              runId,
              targetKind: target.kind,
              targetId: target.id,
              status,
            });
          },
        }),
    });
  }

  /** 自动检测一组步骤是否包含声明了 `manifest.accountEnv` 的多账号脚本。 */
  assertStepsAccountEnvConsistent(steps: readonly PipelineStep[]): void {
    this.scripts.assertStepsAccountEnvConsistent(steps);
  }

  resolveStepsAccountEnv(steps: readonly PipelineStep[]): string | undefined {
    return this.scripts.resolveStepsAccountEnv(steps);
  }

  /**
   * 按脚本声明的 `accountEnv` 自动多账号执行：
   * - 1 个可用账号：按单账号上下文隔离执行（不包装 batchId，历史列表保持清爽）；
   * - 2 个及以上可用账号：自动创建批次（共享 `batchId`）、按并发/错峰调度，并在整批结束后合并发出 1 条异常汇总通知。
   */
  async startFanOutQueueRun(input: {
    targetKind?: TargetKind;
    targetId?: string;
    steps: PipelineStep[];
    label: string;
    envName: string;
    accountRun?: ScheduleAccountRunConfig;
    onlyEnvIds?: string[];
    forceBatch?: boolean;
    dryRun?: boolean;
    orderMode?: string;
    allowedTaskKinds?: string[];
    taskTimeoutSeconds?: number;
    retryLimit?: number;
    retryDelaySeconds?: number;
    recovery?: ScheduleRecoveryConfig;
    redactSecrets?: string[];
    approval?: ApprovalCallbackContext;
  }): Promise<{
    batchId?: string;
    envName: string;
    totalAccounts: number;
    items: ActiveRunSummary[];
  }> {
    if (!this.opts.envRepo) {
      throw new ValidationError("Environment variable repository is not configured");
    }
    const envName = input.envName.trim();
    if (!envName) {
      throw new ValidationError("Account envName cannot be empty");
    }
    // 检查步骤中的脚本是否对当前 accountEnv 槽位配置了 envBindings 映射
    let resolvedBinding: { targetName?: string; targetEnvId?: string } | undefined;
    if (this.opts.scriptMetaRepo && (!input.onlyEnvIds || input.onlyEnvIds.length === 0)) {
      let resolvedScriptId: string | undefined;
      for (const step of input.steps) {
        const parsed = parseScriptTargetId(step.activityId);
        if (!parsed) continue;
        const binding = this.opts.scriptMetaRepo.getEnvBindings(parsed.scriptId)?.[envName];
        if (!binding) continue;
        if (!resolvedBinding) {
          resolvedBinding = binding;
          resolvedScriptId = parsed.scriptId;
          continue;
        }
        const sameTarget =
          resolvedBinding.targetEnvId === binding.targetEnvId &&
          resolvedBinding.targetName === binding.targetName;
        if (!sameTarget) {
          throw new ValidationError(
            `Conflicting envBindings for accountEnv '${envName}' between scripts '${resolvedScriptId}' and '${parsed.scriptId}'; align bindings in the same multi-account plan`,
          );
        }
      }
    }
    const boundTargetRec = resolvedBinding?.targetEnvId
      ? this.opts.envRepo.getById(resolvedBinding.targetEnvId)
      : undefined;
    const effectiveEnvName = boundTargetRec?.name ?? resolvedBinding?.targetName ?? envName;
    const onlySet =
      input.onlyEnvIds && input.onlyEnvIds.length > 0 ? new Set(input.onlyEnvIds) : undefined;
    let allEnabled = resolvedBinding?.targetEnvId
      ? boundTargetRec?.enabled
        ? [boundTargetRec]
        : []
      : this.opts.envRepo.listByName(effectiveEnvName, { enabledOnly: true });
    if (onlySet && allEnabled.length === 0) {
      const byIds = Array.from(onlySet)
        .map((id) => this.opts.envRepo?.getById(id))
        .filter((rec): rec is NonNullable<typeof rec> => Boolean(rec?.enabled));
      if (byIds.length > 0) {
        allEnabled = byIds;
      }
    }
    const skipAbnormal = input.accountRun?.skipAbnormal !== false;
    const tagFilter =
      !onlySet && input.accountRun?.accountTags && input.accountRun.accountTags.length > 0
        ? new Set(input.accountRun.accountTags.map((t) => t.trim()).filter(Boolean))
        : undefined;
    const accounts = allEnabled.filter((entry) => {
      if (onlySet) return onlySet.has(entry.id);
      if (skipAbnormal && entry.status !== "active") return false;
      if (tagFilter && tagFilter.size > 0) {
        const entryTags = entry.tags ?? [];
        if (!entryTags.some((t) => tagFilter.has(t))) return false;
      }
      return true;
    });
    if (accounts.length === 0) {
      const displayEnvName =
        effectiveEnvName !== envName ? `${envName} -> ${effectiveEnvName}` : envName;
      throw new ValidationError(
        onlySet
          ? `No matching enabled env entries found for retry in '${displayEnvName}'`
          : tagFilter && tagFilter.size > 0
            ? `No eligible active env entries matching tags [${Array.from(tagFilter).join(", ")}] found for '${displayEnvName}'`
            : `No eligible active env entries found for '${displayEnvName}'; add or enable entries in Env Vars`,
      );
    }

    const useBatch = Boolean(input.forceBatch) || accounts.length > 1;
    const batchId = useBatch ? `batch-${Date.now()}-${randomUUID().slice(0, 6)}` : undefined;
    const concurrency = Math.max(
      1,
      Math.min(8, Math.floor(input.accountRun?.concurrency ?? 1) || 1),
    );
    const staggerSeconds = Math.max(
      0,
      Math.min(300, Math.floor(input.accountRun?.staggerSeconds ?? 0) || 0),
    );
    const staggerMs = staggerSeconds * 1000;
    const target = this.resolveExecutionTarget(input.targetKind, input.targetId);
    const batchRetryConfig = useBatch
      ? {
          steps: input.steps.map((s) => ({
            activityId: s.activityId,
            ...(s.label ? { label: s.label } : {}),
            ...(s.params ? { params: s.params } : {}),
          })),
          ...(input.taskTimeoutSeconds !== undefined
            ? { taskTimeoutSeconds: input.taskTimeoutSeconds }
            : {}),
          ...(input.retryLimit !== undefined ? { retryLimit: input.retryLimit } : {}),
          ...(input.retryDelaySeconds !== undefined
            ? { retryDelaySeconds: input.retryDelaySeconds }
            : {}),
          ...(input.recovery ? { recovery: input.recovery } : {}),
          concurrency,
          staggerSeconds,
          ...(input.orderMode ? { orderMode: input.orderMode } : {}),
          ...(input.allowedTaskKinds?.length ? { allowedTaskKinds: input.allowedTaskKinds } : {}),
        }
      : undefined;

    const launchAccount = async (entry: (typeof accounts)[number]): Promise<ActiveRunSummary> => {
      const accountLabel = entry.remark?.trim() || entry.id.slice(0, 8);
      return await this.startQueueRun({
        targetKind: target.kind,
        targetId: target.id,
        steps: input.steps,
        label: useBatch ? `${input.label} · ${accountLabel}` : input.label,
        dryRun: input.dryRun,
        orderMode: input.orderMode,
        allowedTaskKinds: input.allowedTaskKinds,
        taskTimeoutSeconds: input.taskTimeoutSeconds,
        retryLimit: input.retryLimit,
        retryDelaySeconds: input.retryDelaySeconds,
        busyPolicy: "queue",
        recovery: input.recovery,
        batchId,
        account: {
          envId: entry.id,
          envName: entry.name,
          ...(entry.remark ? { remark: entry.remark } : {}),
          ...(entry.tags.length > 0 ? { tags: [...entry.tags] } : {}),
        },
        isolateStore: true,
        suppressIndividualNotification: useBatch,
        redactSecrets: input.redactSecrets,
        approval: input.approval,
        batchRetryConfig,
      });
    };

    // 同步启动首批并发槽，确保调用方立即可拿到首批 runId
    const initialCount = Math.min(concurrency, accounts.length);
    const startedItems: ActiveRunSummary[] = [];
    const startedRunIds: string[] = [];
    let nextIdx = 0;

    for (let i = 0; i < initialCount; i++) {
      const entry = accounts[nextIdx++];
      if (!entry) break;
      const summary = await launchAccount(entry);
      startedItems.push(summary);
      startedRunIds.push(summary.runId);
    }

    // 多账号批次：后台按并发槽与错峰延迟拉起剩余账号，并在整批结束后发出 1 条合并通知
    if (useBatch && batchId) {
      const batchAbort = new AbortController();
      this.fanOutControllers.add(batchAbort);
      const runRemainingAndNotify = async () => {
        const allRunIds = [...startedRunIds];
        const runSlot = async (firstRunId: string) => {
          await this.waitForRun(firstRunId);
          while (!batchAbort.signal.aborted && nextIdx < accounts.length) {
            const idx = nextIdx++;
            const entry = accounts[idx];
            if (!entry) break;
            if (staggerMs > 0) {
              await sleepAbortable(staggerMs, batchAbort.signal);
              if (batchAbort.signal.aborted) break;
            }
            try {
              const summary = await launchAccount(entry);
              allRunIds.push(summary.runId);
              await this.waitForRun(summary.runId);
            } catch (err) {
              console.error(
                `[fan-out] Batch ${batchId} failed to launch account ${entry.id}: ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }
        };

        await Promise.allSettled(startedRunIds.map((rid) => runSlot(rid)));
        if (batchAbort.signal.aborted) {
          return;
        }

        const batchRuns = this.opts.runRepo.listRuns({ batchId, limit: 500 });
        let okCount = 0;
        const expiredRemarks: string[] = [];
        const blockedRemarks: string[] = [];
        const failedRemarks: string[] = [];
        for (const r of batchRuns) {
          const tag = r.account?.remark || r.account?.envId?.slice(0, 8) || r.label;
          const outcome = r.account?.accountOutcome;
          if (outcome === "expired") expiredRemarks.push(tag);
          else if (outcome === "blocked") blockedRemarks.push(tag);
          else if (outcome === "success" || r.status === "success") okCount += 1;
          else failedRemarks.push(tag);
        }
        const batchTotals: Record<string, number> = {};
        for (const r of batchRuns) {
          if (!r.output) continue;
          for (const [k, v] of Object.entries(r.output)) {
            if (typeof v === "number" && Number.isFinite(v)) {
              batchTotals[k] = (batchTotals[k] ?? 0) + v;
            }
          }
        }
        const batchOutput: Record<string, unknown> = {
          totalAccounts: batchRuns.length,
          successCount: okCount,
          failedCount: failedRemarks.length,
          expiredCount: expiredRemarks.length,
          blockedCount: blockedRemarks.length,
          ...batchTotals,
        };
        if (expiredRemarks.length > 0 || blockedRemarks.length > 0 || failedRemarks.length > 0) {
          const firstAbnormalRun = batchRuns.find((r) => {
            const outcome = r.account?.accountOutcome;
            return (
              outcome === "expired" ||
              outcome === "blocked" ||
              outcome === "failed" ||
              (!outcome && r.status !== "success")
            );
          });
          this.opts.eventBus.emit(
            "notification:emit",
            buildBatchFailedNotification({
              locale: this.getNotificationLocale(),
              target: this.resolveNotificationTarget(target),
              batchId,
              envName,
              runId: firstAbnormalRun?.runId ?? allRunIds[0],
              label: input.label,
              totalAccounts: batchRuns.length,
              successCount: okCount,
              expiredRemarks,
              blockedRemarks,
              failedRemarks,
              batchOutput,
            }),
          );
        } else if (!input.dryRun && batchRuns.length > 0) {
          const accountDetails: string[] = [];
          for (const r of batchRuns) {
            if (r.output && accountDetails.length < 10) {
              const tag = r.account?.remark || r.account?.envId?.slice(0, 8) || r.label;
              const brief = formatOutputBrief(r.output, 3);
              if (brief) accountDetails.push(`${tag}: ${brief}`);
            }
          }
          this.opts.eventBus.emit(
            "notification:emit",
            buildBatchFinishedNotification({
              locale: this.getNotificationLocale(),
              target: this.resolveNotificationTarget(target),
              batchId,
              envName,
              runId: allRunIds[0],
              label: input.label,
              totalAccounts: batchRuns.length,
              accountDetails,
              batchOutput,
            }),
          );
        }
      };

      const coordinatorPromise = runRemainingAndNotify()
        .catch((err) => {
          console.error(`[fan-out] Batch ${batchId} coordinator error:`, err);
        })
        .finally(() => {
          this.fanOutControllers.delete(batchAbort);
          this.fanOutPromises.delete(coordinatorPromise);
        });
      this.fanOutPromises.add(coordinatorPromise);
    }

    return {
      ...(batchId ? { batchId } : {}),
      envName,
      totalAccounts: accounts.length,
      items: startedItems,
    };
  }

  /**
   * 仅重跑指定多账号批次中失败/受阻的账号（默认跳过已过期账号，可通过 `includeExpired: true` 显式纳入）。
   * 优先还原原批次持久化的参数、超时、重试、恢复、并发与错峰配置。
   */
  async retryFailedFanOutBatch(
    batchId: string,
    options?: { includeBlocked?: boolean; includeExpired?: boolean },
  ): Promise<{
    batchId?: string;
    envName: string;
    totalAccounts: number;
    items: ActiveRunSummary[];
  }> {
    const runs = this.opts.runRepo.listRuns({ batchId, limit: 500 });
    if (runs.length === 0) {
      throw new ValidationError(`Batch not found: ${batchId}`);
    }
    const includeBlocked = options?.includeBlocked !== false;
    const includeExpired = options?.includeExpired === true;
    const retryRuns = runs.filter((r) => {
      if (!r.account?.envId) return false;
      const outcome = r.account.accountOutcome;
      if (outcome === "failed" || (!outcome && r.status === "failed")) return true;
      if (includeBlocked && outcome === "blocked") return true;
      if (includeExpired && outcome === "expired") return true;
      return false;
    });
    if (retryRuns.length === 0) {
      throw new ValidationError(`No retryable accounts found in batch: ${batchId}`);
    }
    const sample = retryRuns[0];
    if (!sample?.account) {
      throw new ValidationError(`Batch ${batchId} has no account metadata`);
    }
    const persistedCfg = (
      sample.summary as {
        batchRetryConfig?: {
          steps?: PipelineStep[];
          taskTimeoutSeconds?: number;
          retryLimit?: number;
          retryDelaySeconds?: number;
          recovery?: ScheduleRecoveryConfig;
          concurrency?: number;
          staggerSeconds?: number;
          orderMode?: string;
          allowedTaskKinds?: string[];
        };
      }
    ).batchRetryConfig;
    const rawSteps = Array.isArray(sample.summary.steps)
      ? (sample.summary.steps as Array<{ activityId?: string }>)
          .map((s) => s.activityId)
          .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : [];
    const steps: PipelineStep[] =
      persistedCfg?.steps && persistedCfg.steps.length > 0
        ? persistedCfg.steps
        : rawSteps.length > 0
          ? rawSteps.map((activityId) => ({ activityId }))
          : sample.scriptId
            ? [
                {
                  activityId: formatScriptTargetId(sample.scriptId, sample.entryId),
                },
              ]
            : [];
    if (steps.length === 0) {
      throw new ValidationError(`Cannot determine runnable steps for batch ${batchId}`);
    }
    const baseLabel =
      stripRetryBatchSuffix(sample.label.replace(/\s*·\s*[^·]+$/, "")) || sample.label;
    const envIds = Array.from(
      new Set(retryRuns.map((r) => r.account?.envId).filter((id): id is string => Boolean(id))),
    );
    return await this.startFanOutQueueRun({
      targetKind: sample.targetKind,
      targetId: sample.targetId,
      steps,
      label: formatRetryBatchLabel(baseLabel, this.getNotificationLocale()),
      envName: sample.account.envName,
      accountRun: {
        skipAbnormal: false,
        concurrency: persistedCfg?.concurrency ?? 2,
        staggerSeconds: persistedCfg?.staggerSeconds ?? 0,
      },
      orderMode: persistedCfg?.orderMode,
      allowedTaskKinds: persistedCfg?.allowedTaskKinds,
      taskTimeoutSeconds: persistedCfg?.taskTimeoutSeconds,
      retryLimit: persistedCfg?.retryLimit,
      retryDelaySeconds: persistedCfg?.retryDelaySeconds,
      recovery: persistedCfg?.recovery,
      onlyEnvIds: envIds,
      forceBatch: true,
    });
  }

  async startPatrolRun(input: {
    targetKind?: TargetKind;
    targetId?: string;
    activityIds?: string[];
    dryRun?: boolean;
    busyPolicy?: BusyPolicy;
  }): Promise<ActiveRunSummary> {
    const target = this.resolveExecutionTarget(input.targetKind, input.targetId);

    const targetIds =
      input.activityIds && input.activityIds.length > 0
        ? input.activityIds
        : this.scripts.collectEnabledPatrolScriptIds(
            target.platform,
            target.kind === "device" ? target.id : undefined,
          );

    if (targetIds.length === 0) {
      throw new ValidationError(
        target.kind === "headless"
          ? "No runnable headless patrol scripts; install and enable a cooldown headless script first"
          : "No runnable patrol scripts on this device; install and enable a cooldown script first",
      );
    }

    const targetLabels = new Map<string, string>();
    let patrolNeedsDeviceAccess = false;
    for (const id of targetIds) {
      const scriptTarget = parseScriptTargetId(id);
      if (!scriptTarget) {
        throw new ValidationError(`Unknown patrol script: ${id}`);
      }
      const resolved = this.scripts.resolveAndValidateScriptTarget(
        scriptTarget.scriptId,
        scriptTarget.entryId,
      );
      this.scripts.assertPlatformSupported(target.platform, resolved);
      const stepPerms =
        (resolved.activeVersion?.manifest.permissions as string[] | undefined) ??
        resolved.script.manifest.permissions;
      if (hasDevicePermissions(stepPerms)) {
        patrolNeedsDeviceAccess = true;
      }
      targetLabels.set(id, resolved.displayName);
    }

    const dryRun = input.dryRun ?? false;
    const resolvedNames = targetIds.map((id) => targetLabels.get(id) ?? id);
    const label = formatPatrolRunLabel(resolvedNames, this.getNotificationLocale());
    const runId = `patrol-${Date.now()}-${randomUUID().slice(0, 6)}`;
    const patrolLiveSteps: LiveStepProgress[] = targetIds.map((id, idx) => ({
      index: idx + 1,
      activityId: id,
      label: targetLabels.get(id) ?? id,
      status: "pending",
      completedCount: 0,
    }));
    const patrolAttribution = this.scripts.deriveScriptAttribution(targetIds);

    return this.queues.submitOrEnqueue({
      runId,
      targetKind: target.kind,
      targetId: target.id,
      runKind: "patrol",
      label,
      dryRun,
      steps: patrolLiveSteps,
      scriptId: patrolAttribution.scriptId,
      entryId: patrolAttribution.entryId,
      busyPolicy: input.busyPolicy ?? "queue",
      launch: (startedAt) =>
        this.launchManagedRun({
          runId,
          target,
          runKind: "patrol",
          label,
          dryRun,
          startedAt,
          steps: patrolLiveSteps,
          scriptId: patrolAttribution.scriptId,
          entryId: patrolAttribution.entryId,
          firstActivityId: targetIds[0] ?? "",
          skipAutoUnlock: !patrolNeedsDeviceAccess,
          execute: async ({ handle, lease, control, trace, session, setSession }) => {
            let claimedCount = 0;
            let capturedFailureSnapshot = false;
            const errors: string[] = [];
            const allRecoveryRuns: RecoveryRunRecord[] = [];
            const collectedOutput: Record<string, unknown> = {};
            let activeSession = session;
            let lastStepHadConnectionError = false;

            for (let idx = 0; idx < targetIds.length; idx++) {
              const id = targetIds[idx];
              if (!id) continue;
              if (control.shouldStop) {
                for (let rem = idx; rem < patrolLiveSteps.length; rem++) {
                  const skippedStep = patrolLiveSteps[rem];
                  if (skippedStep && skippedStep.status === "pending") {
                    skippedStep.status = "skipped";
                  }
                }
                break;
              }
              handle.currentStepIndex = idx;
              const liveStep = patrolLiveSteps[idx];
              const stepStart = Date.now();
              if (liveStep) liveStep.status = "running";
              const scriptTarget = parseScriptTargetId(id);

              if (idx > 0 || lastStepHadConnectionError) {
                activeSession = await lease.createStepSession(activeSession, {
                  runId,
                  activityId: id,
                  dryRun,
                  forceReconnect: lastStepHadConnectionError,
                  trace,
                  control,
                });
                setSession(activeSession);
                lastStepHadConnectionError = false;
              }

              try {
                if (scriptTarget) {
                  const res = await this.executeStepScript({
                    runId,
                    target,
                    lease,
                    scriptId: scriptTarget.scriptId,
                    entryId: scriptTarget.entryId,
                    dryRun,
                    session: activeSession,
                    control,
                    trace,
                  });
                  if (res.recoveryRuns && res.recoveryRuns.length > 0) {
                    allRecoveryRuns.push(...res.recoveryRuns);
                  }
                  if (res.structuredOutput) {
                    mergeRunOutputMap(collectedOutput, res.structuredOutput);
                  }
                  if (res.claimed) claimedCount += 1;
                  const stoppedByUser = control.stoppedByUser;
                  const stepDurationMs = Math.max(0, Date.now() - stepStart);
                  if (liveStep) {
                    liveStep.completedCount = res.claimed ? 1 : 0;
                    liveStep.durationMs = stepDurationMs;
                    liveStep.status = stoppedByUser ? "stopped" : res.ok ? "success" : "failed";
                    liveStep.error = stoppedByUser ? undefined : res.error;
                  }
                  if (!res.ok && !stoppedByUser) {
                    const errText = res.error ?? "Execution failed";
                    lastStepHadConnectionError = isConnectionErrorMessage(errText);
                    errors.push(`${id}: ${errText}`);
                    let stepCapturedSnapshot = false;
                    if (!capturedFailureSnapshot && !dryRun) {
                      stepCapturedSnapshot = await lease.captureFailureSnapshot({
                        runId,
                        session: activeSession,
                        errorMessage: errText,
                      });
                      capturedFailureSnapshot = stepCapturedSnapshot;
                    }
                    this.opts.eventBus.emit(
                      "notification:emit",
                      buildPatrolStepFailedNotification({
                        locale: this.getNotificationLocale(),
                        target: this.resolveNotificationTarget(target),
                        runId,
                        runLabel: label,
                        stepIndex: idx + 1,
                        totalSteps: targetIds.length,
                        stepLabel: targetLabels.get(id) ?? id,
                        activityId: id,
                        scriptId: scriptTarget.scriptId,
                        entryId: scriptTarget.entryId,
                        durationMs: stepDurationMs,
                        errorText: errText,
                        hasFailureSnapshot: stepCapturedSnapshot,
                        output: res.structuredOutput,
                      }),
                    );
                  }
                }
              } catch (error) {
                const msg = error instanceof Error ? error.message : String(error);
                const stoppedByUser = control.stoppedByUser;
                const stepDurationMs = Math.max(0, Date.now() - stepStart);
                if (liveStep) {
                  liveStep.status = stoppedByUser ? "stopped" : "failed";
                  liveStep.durationMs = stepDurationMs;
                  liveStep.error = stoppedByUser ? undefined : msg;
                }
                if (!stoppedByUser) {
                  lastStepHadConnectionError = isConnectionErrorMessage(msg);
                  errors.push(`${id}: ${msg}`);
                  let stepCapturedSnapshot = false;
                  if (!capturedFailureSnapshot && !dryRun) {
                    stepCapturedSnapshot = await lease.captureFailureSnapshot({
                      runId,
                      session: activeSession,
                      errorMessage: msg,
                    });
                    capturedFailureSnapshot = stepCapturedSnapshot;
                  }
                  this.opts.eventBus.emit(
                    "notification:emit",
                    buildPatrolStepFailedNotification({
                      locale: this.getNotificationLocale(),
                      target: this.resolveNotificationTarget(target),
                      runId,
                      runLabel: label,
                      stepIndex: idx + 1,
                      totalSteps: targetIds.length,
                      stepLabel: targetLabels.get(id) ?? id,
                      activityId: id,
                      scriptId: scriptTarget?.scriptId,
                      entryId: scriptTarget?.entryId,
                      durationMs: stepDurationMs,
                      errorText: msg,
                      hasFailureSnapshot: stepCapturedSnapshot,
                    }),
                  );
                }
              }
            }

            const leaseLost = lease.isLeaseLost();
            const status = leaseLost
              ? "failed"
              : control.shouldStop
                ? "stopped"
                : errors.length > 0
                  ? "failed"
                  : "success";
            const hasFailureSnapshot =
              capturedFailureSnapshot ||
              (status === "failed" && !dryRun && !control.stoppedByUser
                ? await lease.captureFailureSnapshot({
                    runId,
                    session: activeSession,
                    errorMessage:
                      errors[0] ?? (leaseLost ? "Device lease lost; run aborted" : undefined),
                  })
                : false);

            const finalOutput = finalizeRunOutput(collectedOutput);
            const finishedAt = Date.now();
            this.opts.runRepo.finishRun(
              runId,
              status,
              {
                claimedCount,
                checkedCount: targetIds.length,
                ...(leaseLost ? { reason: "Device lease lost; run aborted" } : {}),
                errors,
                steps: patrolLiveSteps,
                ...(allRecoveryRuns.length > 0 ? { recoveryRuns: allRecoveryRuns } : {}),
                ...(hasFailureSnapshot ? { hasFailureSnapshot: true } : {}),
              },
              finishedAt,
              finalOutput,
            );
            if (status === "success" && !dryRun) {
              const durationMs = Math.max(0, finishedAt - startedAt);
              this.opts.eventBus.emit(
                "notification:emit",
                buildPatrolFinishedNotification({
                  locale: this.getNotificationLocale(),
                  target: this.resolveNotificationTarget(target),
                  runId,
                  runLabel: label,
                  checkedCount: targetIds.length,
                  claimedCount,
                  durationMs,
                  scriptId: patrolAttribution.scriptId,
                  entryId: patrolAttribution.entryId,
                  output: finalOutput,
                  ts: finishedAt,
                }),
              );
            }
            this.opts.eventBus.emit("run:updated", {
              runId,
              targetKind: target.kind,
              targetId: target.id,
              status,
            });
          },
        }),
    });
  }

  async startScriptRun(input: {
    targetKind?: TargetKind;
    targetId?: string;
    scriptId: string;
    entryId?: string;
    dryRun?: boolean;
    params?: Record<string, unknown>;
    busyPolicy?: BusyPolicy;
    recovery?: ScheduleRecoveryConfig;
    account?: RunAccountMeta;
    redactSecrets?: string[];
    approval?: ApprovalCallbackContext;
  }): Promise<ActiveRunSummary> {
    const resolved = this.scripts.resolveAndValidateScriptTarget(input.scriptId, input.entryId);
    const { script, activeVersion } = resolved;
    const target = this.resolveExecutionTarget(input.targetKind, input.targetId);
    this.scripts.assertPlatformSupported(target.platform, resolved);

    // 声明了 manifest.accountEnv 的脚本在所有单脚本入口（手动运行/Webhook/MCP/OpenAPI）自动按账号隔离执行
    if (target.kind === "headless" && resolved.accountEnv && this.opts.envRepo && !input.account) {
      const activityId = formatScriptTargetId(script.scriptId, input.entryId);
      const batch = await this.startFanOutQueueRun({
        targetKind: target.kind,
        targetId: target.id,
        steps: [{ activityId, params: input.params }],
        label: resolved.displayName,
        envName: resolved.accountEnv,
        dryRun: input.dryRun,
        recovery: input.recovery,
        redactSecrets: input.redactSecrets,
        approval: input.approval,
      });
      const first = batch.items[0];
      if (!first) {
        throw new ValidationError(`No account run started for ${resolved.displayName}`);
      }
      return batch.totalAccounts > 1 ? { ...first, batchSize: batch.totalAccounts } : first;
    }

    const dryRun = input.dryRun ?? false;
    const label = resolved.displayName;
    const runId = `script-${Date.now()}-${randomUUID().slice(0, 6)}`;
    const activityId = formatScriptTargetId(script.scriptId, input.entryId);
    const scriptStep: LiveStepProgress = {
      index: 1,
      activityId,
      label: resolved.displayName,
      status: "pending",
      completedCount: 0,
    };

    const activePerms =
      (activeVersion?.manifest.permissions as string[] | undefined) ?? script.manifest.permissions;
    const needsOcr = activePerms.includes("ocr.read");
    const needsDeviceAccess = hasDevicePermissions(activePerms);

    return this.queues.submitOrEnqueue({
      runId,
      targetKind: target.kind,
      targetId: target.id,
      runKind: "script",
      label,
      dryRun,
      steps: [scriptStep],
      scriptId: script.scriptId,
      entryId: input.entryId,
      account: input.account,
      busyPolicy: input.busyPolicy ?? "queue",
      launch: (startedAt) => {
        scriptStep.status = "running";
        return this.launchManagedRun({
          runId,
          target,
          runKind: "script",
          label,
          dryRun,
          startedAt,
          steps: [scriptStep],
          scriptId: script.scriptId,
          entryId: input.entryId,
          account: input.account,
          firstActivityId: activityId,
          skipOcrEnsure: !needsOcr,
          skipAutoUnlock: !needsDeviceAccess,
          execute: async ({ lease, control, trace, session }) => {
            const res = await this.executeStepScript({
              runId,
              target,
              lease,
              scriptId: script.scriptId,
              entryId: input.entryId,
              dryRun,
              session,
              control,
              trace,
              params: input.params,
              recovery: input.recovery,
              redactSecrets: input.redactSecrets,
              approval: input.approval,
              account: input.account
                ? {
                    envId: input.account.envId,
                    envName: input.account.envName,
                    ...(input.account.remark ? { remark: input.account.remark } : {}),
                    ...(input.account.tags ? { tags: input.account.tags } : {}),
                  }
                : undefined,
            });

            const leaseLost = lease.isLeaseLost();
            const status = leaseLost
              ? "failed"
              : control.shouldStop
                ? "stopped"
                : res.ok
                  ? "success"
                  : "failed";
            const stoppedByUser = control.stoppedByUser;
            scriptStep.status = status;
            scriptStep.completedCount = res.ok ? 1 : 0;
            scriptStep.durationMs = res.durationMs;
            scriptStep.error = stoppedByUser ? undefined : res.error;

            const hasFailureSnapshot =
              status === "failed" && !dryRun && !stoppedByUser
                ? await lease.captureFailureSnapshot({
                    runId,
                    session,
                    errorMessage:
                      res.error ?? (leaseLost ? "Device lease lost; run aborted" : undefined),
                  })
                : false;

            if (!res.ok && !stoppedByUser) {
              this.opts.eventBus.emit(
                "notification:emit",
                buildScriptFailedNotification({
                  locale: this.getNotificationLocale(),
                  target: this.resolveNotificationTarget(target),
                  runId,
                  runLabel: label,
                  displayName: resolved.displayName,
                  activityId,
                  scriptId: script.scriptId,
                  entryId: input.entryId,
                  durationMs: res.durationMs,
                  errorText: res.error ?? "Unknown error",
                  hasFailureSnapshot,
                  output: res.structuredOutput,
                }),
              );
            }

            const finalOutput = res.structuredOutput
              ? finalizeRunOutput(res.structuredOutput)
              : undefined;
            const finishedAt = Date.now();
            this.opts.runRepo.finishRun(
              runId,
              status,
              {
                ok: res.ok,
                durationMs: res.durationMs,
                output: res.output,
                error: stoppedByUser ? undefined : res.error,
                entryId: input.entryId,
                reason: leaseLost
                  ? "Device lease lost; run aborted"
                  : stoppedByUser
                    ? control.reason || "Stopped by user"
                    : undefined,
                steps: [scriptStep],
                ...(res.recoveryRuns?.length ? { recoveryRuns: res.recoveryRuns } : {}),
                ...(hasFailureSnapshot ? { hasFailureSnapshot: true } : {}),
              },
              finishedAt,
              finalOutput,
            );
            if (status === "success" && !dryRun) {
              const summaryText =
                res.output &&
                typeof res.output === "object" &&
                !Array.isArray(res.output) &&
                typeof (res.output as { summary?: unknown }).summary === "string"
                  ? (res.output as { summary: string }).summary.trim() || undefined
                  : undefined;
              this.opts.eventBus.emit(
                "notification:emit",
                buildScriptFinishedNotification({
                  locale: this.getNotificationLocale(),
                  target: this.resolveNotificationTarget(target),
                  runId,
                  runLabel: label,
                  displayName: resolved.displayName,
                  scriptId: script.scriptId,
                  entryId: input.entryId,
                  durationMs: res.durationMs,
                  summaryText,
                  output: finalOutput,
                  ts: finishedAt,
                }),
              );
            }
            this.opts.eventBus.emit("run:updated", {
              runId,
              targetKind: target.kind,
              targetId: target.id,
              status,
            });
          },
        });
      },
    });
  }

  async runSnippetEval(input: SnippetEvalInput): Promise<SnippetEvalResult> {
    return executeSnippetEval(this.opts, this.runtimeRegistry, this.queues, input);
  }
}
