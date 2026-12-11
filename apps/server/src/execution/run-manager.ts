import { randomUUID } from "node:crypto";
import {
  HEADLESS_TARGET_ID,
  type HumanInterventionEvent,
  type LiveStepProgress,
  type PipelineStep,
  type RunTargetType,
  type ScheduleRecoveryConfig,
  type TraceLoggerContract,
  ValidationError,
  isDeviceConnectionError,
} from "@pilot/contracts";
import { AutomationSession, RunControl, TraceLogger, planQueueOrder } from "@pilot/core";
import { formatScriptTargetId, parseScriptTargetId } from "../scripts/script-entries.js";
import { DeviceSessionManager } from "./device-session.js";
import { HumanInterventionManager } from "./intervention-manager.js";
import { ExecutionQueueManager } from "./queue-manager.js";
import { ScriptExecutor } from "./script-executor.js";
import {
  type SnippetEvalInput,
  type SnippetEvalResult,
  executeSnippetEval,
} from "./snippet-eval.js";
import {
  type ActiveRunHandle,
  type ActiveRunStatus,
  type ActiveRunSummary,
  type BusyPolicy,
  DEFAULT_MAX_DEVICE_QUEUE_SIZE,
  type ExecutionTarget,
  LEASE_TTL_MS,
  type QueuedRunSummary,
  type RecoveryRunRecord,
  type RunKind,
  type RunManagerOptions,
  type SessionFactory,
  type SessionFactoryInput,
} from "./types.js";

export {
  DEFAULT_MAX_DEVICE_QUEUE_SIZE,
  type ActiveRunStatus,
  type ActiveRunSummary,
  type BusyPolicy,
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

export class RunManager {
  private readonly opts: RunManagerOptions;
  private readonly interventions: HumanInterventionManager;
  private readonly queues: ExecutionQueueManager;
  private readonly deviceSessions: DeviceSessionManager;
  private readonly scripts: ScriptExecutor;

  constructor(opts: RunManagerOptions) {
    this.opts = opts;
    this.interventions = new HumanInterventionManager(opts.deviceRepo, opts.eventBus);
    this.queues = new ExecutionQueueManager(opts, (runId, targetType, deviceId, error) =>
      this.onRunCrash(runId, targetType, deviceId, error),
    );
    this.deviceSessions = new DeviceSessionManager(opts, (deviceId) =>
      this.queues.hasQueued(deviceId),
    );
    this.scripts = new ScriptExecutor(opts, this.deviceSessions, this.interventions);
  }

  // ── Human Intervention ──────────────────────────────────────────────────────

  listActiveInterventions(): HumanInterventionEvent[] {
    return this.interventions.listActive();
  }

  resolveHumanIntervention(
    runId: string,
    action: "continue" | "abort",
    note?: string,
  ): { ok: boolean; event?: HumanInterventionEvent } {
    return this.interventions.resolve(runId, action, note, (reason) => {
      const active = this.queues.getActiveHandle(runId);
      active?.control.stop(reason, "user");
    });
  }

  // ── Script / Device Cache Introspection ────────────────────────────────────

  isScriptVersionRunning(scriptId: string, version: string): boolean {
    return this.scripts.isScriptVersionRunning(scriptId, version);
  }

  invalidateDeviceCache(deviceId?: string): void {
    this.deviceSessions.invalidateDeviceCache(deviceId);
  }

  // ── Active / Queued Run Queries & Controls ─────────────────────────────────

  listActiveRuns(): ActiveRunSummary[] {
    return this.queues.listActive();
  }

  getActiveRun(runId: string): ActiveRunSummary | undefined {
    return this.queues.getActive(runId);
  }

  listQueuedRuns(deviceId?: string, targetType?: RunTargetType): QueuedRunSummary[] {
    return this.queues.listQueued(deviceId, targetType);
  }

  getQueuedRun(runId: string): QueuedRunSummary | undefined {
    return this.queues.getQueued(runId);
  }

  hasQueuedRuns(deviceId: string): boolean {
    return this.queues.hasQueued(deviceId);
  }

  reorderQueuedRun(
    runId: string,
    targetIndex: number,
  ): { ok: boolean; deviceId?: string; items: QueuedRunSummary[] } {
    return this.queues.reorder(runId, targetIndex);
  }

  clearDeviceQueue(
    deviceId: string,
    reason = "Device queue cleared",
  ): { cleared: number; runIds: string[] } {
    return this.queues.clearQueue(deviceId, reason);
  }

  clearHeadlessQueue(reason = "Headless queue cleared"): { cleared: number; runIds: string[] } {
    return this.queues.clearQueue(HEADLESS_TARGET_ID, reason);
  }

  clearDeviceQueues(reason = "Device queues cleared"): { cleared: number; runIds: string[] } {
    return this.queues.clearDeviceQueues(reason);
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
    return this.queues.stopRun(runId, reason);
  }

  async stopDeviceRuns(
    deviceId: string,
    reason = "Device removed",
  ): Promise<{ stoppedActive: number; clearedQueued: number }> {
    return this.queues.stopDeviceRuns(deviceId, reason);
  }

  async stopAll(): Promise<void> {
    await this.queues.stopAll();
  }

  // ── Patrol Due Queries ─────────────────────────────────────────────────────

  listDuePatrolTargetsForHeadless(nowMs = Date.now()): string[] {
    return this.scripts.listDuePatrolTargetsForHeadless(nowMs);
  }

  listDuePatrolTargetsForDevice(deviceId: string, nowMs = Date.now()): string[] {
    return this.scripts.listDuePatrolTargetsForDevice(deviceId, nowMs);
  }

  // ── Internal Lifecycle Helpers ─────────────────────────────────────────────

  private resolveExecutionTarget(
    targetType: RunTargetType | undefined,
    deviceId: string | undefined,
    missingDeviceMessage: string,
  ): ExecutionTarget {
    const resolvedType: RunTargetType = targetType ?? (deviceId ? "device" : "headless");
    if (resolvedType === "headless") {
      return {
        targetType: "headless",
        deviceId: HEADLESS_TARGET_ID,
        platform: "headless",
      };
    }
    if (!deviceId) {
      throw new ValidationError(missingDeviceMessage);
    }
    const deviceRec = this.deviceSessions.getDeviceOrThrow(deviceId);
    return {
      targetType: "device",
      deviceId,
      platform: deviceRec.platform,
      deviceRec,
    };
  }

  private getRecoveryHooks() {
    return {
      startDeviceScriptRun: (input: {
        deviceId: string;
        scriptId: string;
        entryId?: string;
        params?: Record<string, unknown>;
        busyPolicy: BusyPolicy;
      }) =>
        this.startScriptRun({
          targetType: "device",
          deviceId: input.deviceId,
          scriptId: input.scriptId,
          entryId: input.entryId,
          dryRun: false,
          params: input.params,
          busyPolicy: input.busyPolicy,
        }),
      waitForRun: (runId: string) => this.waitForRun(runId),
      stopRun: (runId: string, reason: string) => {
        this.stopRun(runId, reason);
      },
    };
  }

  private failRunBeforeExecution(runId: string, target: ExecutionTarget, reason: string): void {
    this.opts.runRepo.finishRun(runId, "failed", { reason });
    this.queues.deleteActive(runId);
    this.opts.eventBus.emit("run:updated", {
      runId,
      deviceId: target.deviceId,
      status: "failed",
    });
    if (target.targetType === "device") {
      this.opts.onDeviceStateChange?.(target.deviceId);
    }
    this.queues.drain(target.targetType, target.deviceId);
  }

  private onRunCrash(
    runId: string,
    targetType: RunTargetType,
    deviceId: string,
    error: unknown,
  ): void {
    void this.handleRunCrash(runId, targetType, deviceId, error);
  }

  /**
   * 后台运行体（`handle.promise`）的统一兜底失败处理：
   * 防止未预期异常变为 unhandledRejection 或使 DB 永久滞留 `running`。
   */
  private async handleRunCrash(
    runId: string,
    targetType: RunTargetType,
    deviceId: string,
    error: unknown,
  ): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    const isDevice = targetType === "device";
    console.error(
      `[pilotlight] ${isDevice ? "Run" : "Headless run"} ${runId} terminated with runtime error: ${message}`,
    );
    const isConnErr = isDevice && isDeviceConnectionError(error);
    if (isConnErr) {
      this.opts.onDeviceConnectionError?.(deviceId, message);
    }
    try {
      const current = this.opts.runRepo.getRun(runId);
      if (!current || current.status === "running" || current.status === "queued") {
        const adapter = isDevice ? this.deviceSessions.getCachedAdapter(deviceId) : undefined;
        const hasFailureSnapshot =
          isDevice && !isConnErr && adapter
            ? await this.deviceSessions
                .captureFailureSnapshotIfNeeded({
                  runId,
                  deviceId,
                  device: adapter,
                  errorMessage: `Uncaught runtime error: ${message}`,
                })
                .catch(() => false)
            : false;
        this.opts.runRepo.finishRun(runId, "failed", {
          reason: `Uncaught runtime error: ${message}`,
          ...(hasFailureSnapshot ? { hasFailureSnapshot: true } : {}),
        });
        this.opts.eventBus.emit("run:updated", {
          runId,
          deviceId,
          status: "failed",
        });
      }
    } catch (inner) {
      console.error(
        `[pilotlight] Failed to persist terminal failure state for run ${runId}: ${inner instanceof Error ? inner.message : String(inner)}`,
      );
    } finally {
      if (isDevice) {
        this.interventions.abortForRun(runId, "Run finished");
        this.deviceSessions.clearRunActions(runId);
      }
      this.queues.deleteActive(runId);
      if (isDevice) {
        this.opts.onDeviceStateChange?.(deviceId);
      }
      this.queues.drain(targetType, deviceId);
    }
  }

  /**
   * 统一封装设备与 Headless 任务的生命周期：
   * 租约申请与心跳 -> 设备会话初始化 -> 执行体 -> 终态落库 -> 释放租约、锁屏与队列派发。
   */
  private launchManagedRun(input: {
    runId: string;
    target: ExecutionTarget;
    runKind: RunKind;
    label: string;
    dryRun: boolean;
    startedAt: number;
    steps: LiveStepProgress[];
    scriptId?: string;
    entryId?: string;
    firstActivityId: string;
    skipOcrEnsure?: boolean;
    execute: (ctx: {
      handle: ActiveRunHandle;
      control: RunControl;
      trace: TraceLoggerContract;
      session?: AutomationSession;
      isLeaseLost: () => boolean;
    }) => Promise<void>;
  }): ActiveRunHandle {
    const { runId, target, runKind, label, dryRun, startedAt, steps } = input;
    const control = new RunControl();
    const trace = new TraceLogger({
      runId,
      deviceId: target.deviceId,
      runRepo: this.opts.runRepo,
      eventBus: this.opts.eventBus,
    });
    const handle: ActiveRunHandle = {
      runId,
      targetType: target.targetType,
      deviceId: target.deviceId,
      runKind,
      label,
      dryRun,
      startedAt,
      status: "running",
      currentStepIndex: 0,
      steps,
      scriptId: input.scriptId,
      entryId: input.entryId,
      control,
      promise: Promise.resolve(),
    };
    this.queues.registerActive(handle);

    handle.promise = (async () => {
      let leaseToken: string | undefined;
      let leaseLost = false;
      let stopHeartbeat: (() => void) | undefined;
      let session: AutomationSession | undefined;

      if (target.targetType === "device") {
        const lease = this.opts.leaseRepo.tryAcquire({
          deviceId: target.deviceId,
          ownerLabel: label,
          ttlMs: LEASE_TTL_MS,
        });
        if (!lease.acquired || !lease.lease) {
          this.failRunBeforeExecution(runId, target, "Failed to acquire device lease");
          return;
        }
        leaseToken = lease.lease.leaseToken;
        stopHeartbeat = this.deviceSessions.startLeaseHeartbeat(
          target.deviceId,
          leaseToken,
          control,
          () => {
            leaseLost = true;
          },
        );
        this.opts.onDeviceStateChange?.(target.deviceId);
      }

      try {
        if (target.targetType === "device") {
          session = await this.deviceSessions.resolveDeviceSession({
            deviceId: target.deviceId,
            runId,
            activityId: input.firstActivityId,
            dryRun,
            skipOcrEnsure: input.skipOcrEnsure,
            trace,
            control,
          });
        }

        await input.execute({
          handle,
          control,
          trace,
          session,
          isLeaseLost: () => leaseLost,
        });
      } finally {
        stopHeartbeat?.();
        if (target.targetType === "device" && leaseToken) {
          this.opts.leaseRepo.release(target.deviceId, leaseToken);
        }
        if (target.targetType === "device" && session) {
          await this.deviceSessions.finalizeDeviceAfterRun(target.deviceId, session.device, trace);
        }
        if (target.targetType === "device") {
          this.interventions.abortForRun(runId, "Run finished");
          this.deviceSessions.clearRunActions(runId);
        }
        this.queues.deleteActive(runId);
        if (target.targetType === "device") {
          this.opts.onDeviceStateChange?.(target.deviceId);
        }
        this.queues.drain(target.targetType, target.deviceId);
      }
    })().catch((error) => this.onRunCrash(runId, target.targetType, target.deviceId, error));

    return handle;
  }

  // ── Public Run Entrypoints ─────────────────────────────────────────────────

  async startQueueRun(input: {
    targetType?: RunTargetType;
    deviceId?: string;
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
  }): Promise<ActiveRunSummary> {
    const target = this.resolveExecutionTarget(
      input.targetType,
      input.deviceId,
      "deviceId is required for device runs",
    );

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
        target.targetType === "headless"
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
        : target.targetType === "headless"
          ? `Headless queue (${plannedSteps.length} item(s))`
          : `Task queue (${plannedSteps.length} item(s))`);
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
      targetType: target.targetType,
      deviceId: target.deviceId,
      runKind: "queue",
      label,
      dryRun,
      steps: initialLiveSteps,
      scriptId: attribution.scriptId,
      entryId: attribution.entryId,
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
          firstActivityId: plannedSteps[0]?.activityId ?? "",
          execute: async ({ handle, control, trace, session, isLeaseLost }) => {
            let completedCount = 0;
            let failedCount = 0;
            const errors: string[] = [];
            const allRecoveryRuns: RecoveryRunRecord[] = [];
            if (orderPlan.note) {
              trace.note(orderPlan.note);
            }

            const timeoutMsOverride =
              input.taskTimeoutSeconds && input.taskTimeoutSeconds > 0
                ? Math.floor(input.taskTimeoutSeconds * 1000)
                : undefined;
            const maxRetries = Math.max(0, Math.min(10, Math.floor(input.retryLimit ?? 0)));
            const retryDelayMs = Math.max(0, Math.floor((input.retryDelaySeconds ?? 0) * 1000));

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

              const stepSession =
                target.targetType === "device" && session
                  ? idx === 0
                    ? session
                    : new AutomationSession({
                        deviceId: target.deviceId,
                        runId,
                        device: session.device,
                        screen: session.screen,
                        trace,
                        control,
                        dryRun,
                        humanLike: session.humanLike,
                        kv: session.kv,
                      })
                  : undefined;

              const stepStart = Date.now();
              let stepSucceeded = false;
              let lastError: string | undefined;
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
                }
                try {
                  const stepRes =
                    target.targetType === "headless"
                      ? await this.scripts.executeHeadlessWithRecovery(
                          {
                            runId,
                            scriptId: scriptTarget.scriptId,
                            entryId: scriptTarget.entryId,
                            dryRun,
                            control,
                            trace,
                            params: step.params,
                            timeoutMsOverride,
                            recovery: input.recovery,
                            recoveryBudget,
                          },
                          this.getRecoveryHooks(),
                        )
                      : await this.scripts.executeInline({
                          runId,
                          deviceId: target.deviceId,
                          scriptId: scriptTarget.scriptId,
                          entryId: scriptTarget.entryId,
                          dryRun,
                          session: stepSession,
                          control,
                          trace,
                          params: step.params,
                          timeoutMsOverride,
                        });
                  if (stepRes.recoveryRuns?.length) {
                    allRecoveryRuns.push(...stepRes.recoveryRuns);
                  }
                  if (stepRes.ok) {
                    stepSucceeded = true;
                    lastError = undefined;
                    break;
                  }
                  lastError = stepRes.error ?? "Script execution failed";
                } catch (error) {
                  lastError = error instanceof Error ? error.message : String(error);
                }
                if (control.shouldStop || control.stoppedByUser) break;
                if (attempt < maxRetries) {
                  trace.warn(
                    `Step ${stepLabels.get(step.activityId) ?? step.activityId} attempt ${attempt + 1} failed (${lastError ?? "Unknown error"}); retrying ${retryDelayMs > 0 ? `in ${Math.round(retryDelayMs / 1000)}s` : "immediately"} (${attempt + 1}/${maxRetries})`,
                  );
                }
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
                errors.push(`${step.activityId}: ${errText}`);
                this.opts.eventBus.emit("notification:emit", {
                  title: `Step failed: ${stepLabels.get(step.activityId) ?? step.activityId}`,
                  body: errText,
                  severity: "error",
                  deviceId: target.deviceId,
                  runId,
                  dedupKey: `run.failed:${step.activityId}:${target.deviceId}`,
                  metadata: {
                    eventType: "run.failed",
                    scriptId: scriptTarget.scriptId,
                    entryId: scriptTarget.entryId,
                  },
                  ts: Date.now(),
                });
              }
            }

            const leaseLost = isLeaseLost();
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
              target.targetType === "device" &&
              status === "failed" &&
              !dryRun &&
              !control.stoppedByUser &&
              session
                ? await this.deviceSessions.captureFailureSnapshotIfNeeded({
                    runId,
                    deviceId: target.deviceId,
                    device: session.device,
                    errorMessage: reason,
                  })
                : false;

            this.opts.runRepo.finishRun(runId, status, {
              completedCount,
              failedCount,
              reason,
              errors,
              steps: initialLiveSteps,
              ...(allRecoveryRuns.length > 0 ? { recoveryRuns: allRecoveryRuns } : {}),
              ...(hasFailureSnapshot ? { hasFailureSnapshot: true } : {}),
            });
            this.opts.eventBus.emit("run:updated", {
              runId,
              deviceId: target.deviceId,
              status,
            });
          },
        }),
    });
  }

  async startPatrolRun(input: {
    targetType?: RunTargetType;
    deviceId?: string;
    activityIds?: string[];
    dryRun?: boolean;
    busyPolicy?: BusyPolicy;
  }): Promise<ActiveRunSummary> {
    const target = this.resolveExecutionTarget(
      input.targetType,
      input.deviceId,
      "deviceId is required for device patrol runs",
    );

    const targetIds =
      input.activityIds && input.activityIds.length > 0
        ? input.activityIds
        : this.scripts.collectEnabledPatrolScriptIds(
            target.platform,
            target.targetType === "device" ? target.deviceId : undefined,
          );

    if (targetIds.length === 0) {
      throw new ValidationError(
        target.targetType === "headless"
          ? "No runnable headless patrol scripts; install and enable a cooldown or hybrid headless script first"
          : "No runnable patrol scripts on this device; install and enable a cooldown or hybrid script first",
      );
    }

    const targetLabels = new Map<string, string>();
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
      targetLabels.set(id, resolved.displayName);
    }

    const dryRun = input.dryRun ?? false;
    const label =
      target.targetType === "headless"
        ? `Headless patrol (${targetIds.length} item(s))`
        : `Patrol (${targetIds.length} item(s))`;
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
      targetType: target.targetType,
      deviceId: target.deviceId,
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
          execute: async ({ handle, control, trace, session, isLeaseLost }) => {
            let claimedCount = 0;
            const errors: string[] = [];
            const allRecoveryRuns: RecoveryRunRecord[] = [];

            for (let idx = 0; idx < targetIds.length; idx++) {
              const id = targetIds[idx];
              if (!id || control.shouldStop) break;
              handle.currentStepIndex = idx;
              const liveStep = patrolLiveSteps[idx];
              const stepStart = Date.now();
              if (liveStep) liveStep.status = "running";
              const scriptTarget = parseScriptTargetId(id);

              try {
                if (scriptTarget) {
                  const res =
                    target.targetType === "headless"
                      ? await this.scripts.executeHeadlessWithRecovery(
                          {
                            runId,
                            scriptId: scriptTarget.scriptId,
                            entryId: scriptTarget.entryId,
                            dryRun,
                            control,
                            trace,
                          },
                          this.getRecoveryHooks(),
                        )
                      : await this.scripts.executeInline({
                          runId,
                          deviceId: target.deviceId,
                          scriptId: scriptTarget.scriptId,
                          entryId: scriptTarget.entryId,
                          dryRun,
                          session,
                          control,
                          trace,
                        });
                  if (res.recoveryRuns && res.recoveryRuns.length > 0) {
                    allRecoveryRuns.push(...res.recoveryRuns);
                  }
                  if (res.claimed) claimedCount += 1;
                  if (liveStep) {
                    liveStep.completedCount = res.claimed ? 1 : 0;
                    liveStep.durationMs = Math.max(0, Date.now() - stepStart);
                    liveStep.status = res.ok ? "success" : "failed";
                    liveStep.error = res.error;
                  }
                  if (!res.ok) {
                    errors.push(`${id}: ${res.error ?? "Execution failed"}`);
                  }
                }
              } catch (error) {
                const msg = error instanceof Error ? error.message : String(error);
                if (liveStep) {
                  liveStep.status = "failed";
                  liveStep.durationMs = Math.max(0, Date.now() - stepStart);
                  liveStep.error = msg;
                }
                errors.push(`${id}: ${msg}`);
              }
            }

            const leaseLost = isLeaseLost();
            const status = leaseLost
              ? "failed"
              : control.shouldStop
                ? "stopped"
                : errors.length > 0
                  ? "failed"
                  : "success";
            const hasFailureSnapshot =
              target.targetType === "device" &&
              status === "failed" &&
              !dryRun &&
              !control.stoppedByUser &&
              session
                ? await this.deviceSessions.captureFailureSnapshotIfNeeded({
                    runId,
                    deviceId: target.deviceId,
                    device: session.device,
                    errorMessage:
                      errors[0] ?? (leaseLost ? "Device lease lost; run aborted" : undefined),
                  })
                : false;

            this.opts.runRepo.finishRun(runId, status, {
              claimedCount,
              checkedCount: targetIds.length,
              ...(leaseLost ? { reason: "Device lease lost; run aborted" } : {}),
              errors,
              steps: patrolLiveSteps,
              ...(allRecoveryRuns.length > 0 ? { recoveryRuns: allRecoveryRuns } : {}),
              ...(hasFailureSnapshot ? { hasFailureSnapshot: true } : {}),
            });
            this.opts.eventBus.emit("run:updated", {
              runId,
              deviceId: target.deviceId,
              status,
            });
          },
        }),
    });
  }

  async startScriptRun(input: {
    targetType?: RunTargetType;
    deviceId?: string;
    scriptId: string;
    entryId?: string;
    dryRun?: boolean;
    params?: Record<string, unknown>;
    busyPolicy?: BusyPolicy;
    recovery?: ScheduleRecoveryConfig;
  }): Promise<ActiveRunSummary> {
    const resolved = this.scripts.resolveAndValidateScriptTarget(input.scriptId, input.entryId);
    const { script, activeVersion } = resolved;
    const target = this.resolveExecutionTarget(
      input.targetType,
      input.deviceId,
      "deviceId is required for device runs",
    );
    this.scripts.assertPlatformSupported(target.platform, resolved);

    const dryRun = input.dryRun ?? false;
    const label = `Script: ${resolved.displayName}`;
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

    return this.queues.submitOrEnqueue({
      runId,
      targetType: target.targetType,
      deviceId: target.deviceId,
      runKind: "script",
      label,
      dryRun,
      steps: [scriptStep],
      scriptId: script.scriptId,
      entryId: input.entryId,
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
          firstActivityId: activityId,
          skipOcrEnsure: !needsOcr,
          execute: async ({ control, trace, session, isLeaseLost }) => {
            const res =
              target.targetType === "headless"
                ? await this.scripts.executeHeadlessWithRecovery(
                    {
                      runId,
                      scriptId: script.scriptId,
                      entryId: input.entryId,
                      dryRun,
                      control,
                      trace,
                      params: input.params,
                      recovery: input.recovery,
                    },
                    this.getRecoveryHooks(),
                  )
                : await this.scripts.executeInline({
                    runId,
                    deviceId: target.deviceId,
                    scriptId: script.scriptId,
                    entryId: input.entryId,
                    dryRun,
                    session,
                    control,
                    trace,
                    params: input.params,
                  });

            const leaseLost = isLeaseLost();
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

            if (!res.ok && !stoppedByUser) {
              this.opts.eventBus.emit("notification:emit", {
                title: `Script failed: ${resolved.displayName}`,
                body: res.error ?? "Unknown error",
                severity: "error",
                deviceId: target.deviceId,
                runId,
                dedupKey: `run.failed:${activityId}:${target.deviceId}`,
                metadata: {
                  eventType: "run.failed",
                  scriptId: script.scriptId,
                  entryId: input.entryId,
                },
                ts: Date.now(),
              });
            }

            const hasFailureSnapshot =
              target.targetType === "device" &&
              status === "failed" &&
              !dryRun &&
              !stoppedByUser &&
              session
                ? await this.deviceSessions.captureFailureSnapshotIfNeeded({
                    runId,
                    deviceId: target.deviceId,
                    device: session.device,
                    errorMessage:
                      res.error ?? (leaseLost ? "Device lease lost; run aborted" : undefined),
                  })
                : false;

            this.opts.runRepo.finishRun(runId, status, {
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
            });
            this.opts.eventBus.emit("run:updated", {
              runId,
              deviceId: target.deviceId,
              status,
            });
          },
        });
      },
    });
  }

  async runSnippetEval(input: SnippetEvalInput): Promise<SnippetEvalResult> {
    return executeSnippetEval(this.opts, this.deviceSessions, this.queues, input);
  }
}
