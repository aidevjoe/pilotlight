import {
  HEADLESS_TARGET_ID,
  type LiveStepProgress,
  type RunTargetType,
  ValidationError,
} from "@pilot/contracts";
import {
  type ActiveRunHandle,
  type ActiveRunSummary,
  type BusyPolicy,
  DEFAULT_MAX_DEVICE_QUEUE_SIZE,
  type QueuedRunHandle,
  type QueuedRunSummary,
  type RunKind,
  type RunManagerOptions,
} from "./types.js";

/**
 * 统一的并发与待执行队列调度器：
 * - 物理设备队列以 `deviceId` 为键，最大并发 = 1，同时校验设备租约与启用状态；
 * - Headless 执行池以 `HEADLESS_TARGET_ID` (`"headless"`) 为键，最大并发取自配置
 *   `headless.maxConcurrency`（默认 4，范围 1~64）。
 */
export class ExecutionQueueManager {
  private readonly activeRuns = new Map<string, ActiveRunHandle>();
  private readonly queues = new Map<string, QueuedRunHandle[]>();
  private readonly queuedRunsById = new Map<string, QueuedRunHandle>();
  private readonly drainingTargets = new Set<string>();
  private readonly maxDeviceQueueSize: number;

  constructor(
    private readonly opts: RunManagerOptions,
    private readonly onCrash: (
      runId: string,
      targetType: RunTargetType,
      deviceId: string,
      error: unknown,
    ) => void,
  ) {
    this.maxDeviceQueueSize = Math.max(
      1,
      Math.floor(opts.maxDeviceQueueSize ?? DEFAULT_MAX_DEVICE_QUEUE_SIZE) ||
        DEFAULT_MAX_DEVICE_QUEUE_SIZE,
    );
  }

  registerActive(handle: ActiveRunHandle): void {
    this.activeRuns.set(handle.runId, handle);
  }

  deleteActive(runId: string): void {
    this.activeRuns.delete(runId);
  }

  getActiveHandle(runId: string): ActiveRunHandle | undefined {
    return this.activeRuns.get(runId);
  }

  listActive(): ActiveRunSummary[] {
    return Array.from(this.activeRuns.values()).map(({ control: _c, promise: _p, ...summary }) => ({
      ...summary,
      status: "running",
    }));
  }

  getActive(runId: string): ActiveRunSummary | undefined {
    const item = this.activeRuns.get(runId);
    if (!item) {
      return undefined;
    }
    const { control: _c, promise: _p, ...summary } = item;
    return { ...summary, status: "running" };
  }

  private mapQueueItems(queue: QueuedRunHandle[], out: QueuedRunSummary[]): void {
    for (let idx = 0; idx < queue.length; idx++) {
      const item = queue[idx];
      if (!item) continue;
      out.push({
        runId: item.runId,
        targetType: item.targetType,
        deviceId: item.deviceId,
        runKind: item.runKind,
        label: item.label,
        dryRun: item.dryRun,
        queuedAt: item.queuedAt,
        queuePosition: idx + 1,
        steps: item.steps,
        scriptId: item.scriptId,
        entryId: item.entryId,
      });
    }
  }

  listQueued(deviceId?: string, targetType?: RunTargetType): QueuedRunSummary[] {
    const result: QueuedRunSummary[] = [];

    if (targetType === "headless") {
      if (!deviceId || deviceId === HEADLESS_TARGET_ID) {
        this.mapQueueItems(this.queues.get(HEADLESS_TARGET_ID) ?? [], result);
      }
      return result;
    }

    if (deviceId) {
      if (targetType === "device" && deviceId === HEADLESS_TARGET_ID) {
        return result;
      }
      this.mapQueueItems(this.queues.get(deviceId) ?? [], result);
      return result;
    }

    for (const [key, queue] of this.queues.entries()) {
      if (targetType === "device" && key === HEADLESS_TARGET_ID) {
        continue;
      }
      if (key !== HEADLESS_TARGET_ID) {
        this.mapQueueItems(queue, result);
      }
    }
    if (targetType !== "device") {
      this.mapQueueItems(this.queues.get(HEADLESS_TARGET_ID) ?? [], result);
    }
    return result;
  }

  getQueued(runId: string): QueuedRunSummary | undefined {
    const item = this.queuedRunsById.get(runId);
    if (!item) {
      return undefined;
    }
    const queue = this.queues.get(item.deviceId) ?? [];
    const idx = queue.findIndex((q) => q.runId === runId);
    if (idx < 0) {
      return undefined;
    }
    return {
      runId: item.runId,
      targetType: item.targetType,
      deviceId: item.deviceId,
      runKind: item.runKind,
      label: item.label,
      dryRun: item.dryRun,
      queuedAt: item.queuedAt,
      queuePosition: idx + 1,
      steps: item.steps,
      scriptId: item.scriptId,
      entryId: item.entryId,
    };
  }

  hasQueued(targetKey: string): boolean {
    const queue = this.queues.get(targetKey);
    return Boolean(queue && queue.length > 0);
  }

  private getMaxConcurrency(targetType: RunTargetType): number {
    if (targetType === "headless") {
      const raw = this.opts.configRepo.getConfig().headless?.maxConcurrency ?? 4;
      return Math.max(1, Math.min(64, Math.floor(raw) || 4));
    }
    return 1;
  }

  private countActiveForTarget(targetType: RunTargetType, targetKey: string): number {
    let count = 0;
    for (const run of this.activeRuns.values()) {
      if (run.targetType === targetType && run.deviceId === targetKey) {
        count += 1;
      }
    }
    return count;
  }

  isDeviceBusy(deviceId: string): { busy: boolean; ownerLabel?: string } {
    for (const run of this.activeRuns.values()) {
      if (run.targetType === "device" && run.deviceId === deviceId) {
        return { busy: true, ownerLabel: run.label };
      }
    }
    const queued = this.queues.get(deviceId);
    if (queued && queued.length > 0) {
      return { busy: true, ownerLabel: `Queued (${queued.length} item(s))` };
    }
    const activeLease = this.opts.leaseRepo.getOwner(deviceId);
    if (activeLease) {
      return { busy: true, ownerLabel: activeLease.ownerLabel };
    }
    return { busy: false };
  }

  reorder(
    runId: string,
    targetIndex: number,
  ): { ok: boolean; deviceId?: string; items: QueuedRunSummary[] } {
    const item = this.queuedRunsById.get(runId);
    if (!item) {
      return { ok: false, items: [] };
    }
    const queue = this.queues.get(item.deviceId);
    if (!queue) {
      return { ok: false, items: [] };
    }
    const currentIndex = queue.findIndex((q) => q.runId === runId);
    if (currentIndex < 0) {
      return { ok: false, items: [] };
    }
    const clamped = Math.max(0, Math.min(queue.length - 1, Math.floor(targetIndex)));
    if (clamped !== currentIndex) {
      const [moved] = queue.splice(currentIndex, 1);
      if (moved) {
        queue.splice(clamped, 0, moved);
      }
      if (item.targetType === "device") {
        this.opts.onDeviceStateChange?.(item.deviceId);
      }
    }
    return {
      ok: true,
      deviceId: item.targetType === "device" ? item.deviceId : undefined,
      items:
        item.targetType === "headless"
          ? this.listQueued(undefined, "headless")
          : this.listQueued(item.deviceId),
    };
  }

  clearQueue(
    targetKey: string,
    reason = targetKey === HEADLESS_TARGET_ID ? "Headless queue cleared" : "Device queue cleared",
  ): { cleared: number; runIds: string[] } {
    const queue = this.queues.get(targetKey);
    if (!queue || queue.length === 0) {
      return { cleared: 0, runIds: [] };
    }
    const removed = queue.splice(0, queue.length);
    this.queues.delete(targetKey);
    const runIds: string[] = [];
    for (const item of removed) {
      this.queuedRunsById.delete(item.runId);
      runIds.push(item.runId);
      this.opts.runRepo.finishRun(item.runId, "stopped", { reason });
      this.opts.eventBus.emit("run:updated", {
        runId: item.runId,
        deviceId: item.deviceId,
        status: "stopped",
      });
      item.resolveDone();
    }
    if (targetKey !== HEADLESS_TARGET_ID) {
      this.opts.onDeviceStateChange?.(targetKey);
    }
    return { cleared: runIds.length, runIds };
  }

  clearDeviceQueues(reason = "Device queues cleared"): { cleared: number; runIds: string[] } {
    const allRunIds: string[] = [];
    for (const key of Array.from(this.queues.keys())) {
      if (key === HEADLESS_TARGET_ID) {
        continue;
      }
      const res = this.clearQueue(key, reason);
      allRunIds.push(...res.runIds);
    }
    return { cleared: allRunIds.length, runIds: allRunIds };
  }

  clearAllQueues(reason = "All queues cleared"): { cleared: number; runIds: string[] } {
    const dev = this.clearDeviceQueues(reason);
    const headless = this.clearQueue(HEADLESS_TARGET_ID, reason);
    return {
      cleared: dev.cleared + headless.cleared,
      runIds: [...dev.runIds, ...headless.runIds],
    };
  }

  async waitForRun(runId: string): Promise<void> {
    const active = this.activeRuns.get(runId);
    if (active) {
      await active.promise;
      return;
    }
    const queued = this.queuedRunsById.get(runId);
    if (queued) {
      await queued.donePromise;
    }
  }

  stopRun(
    runId: string,
    reason = "Stop requested from console",
  ): {
    stopped: boolean;
    runId: string;
    reason: string;
  } {
    const item = this.activeRuns.get(runId);
    if (item) {
      item.control.stop(reason, "user");
      return { stopped: true, runId, reason };
    }
    const queued = this.queuedRunsById.get(runId);
    if (queued) {
      const queue = this.queues.get(queued.deviceId);
      if (queue) {
        const idx = queue.findIndex((q) => q.runId === runId);
        if (idx >= 0) {
          queue.splice(idx, 1);
        }
        if (queue.length === 0) {
          this.queues.delete(queued.deviceId);
        }
      }
      this.queuedRunsById.delete(runId);
      this.opts.runRepo.finishRun(runId, "stopped", { reason });
      this.opts.eventBus.emit("run:updated", {
        runId,
        deviceId: queued.deviceId,
        status: "stopped",
      });
      queued.resolveDone();
      if (queued.targetType === "device") {
        this.opts.onDeviceStateChange?.(queued.deviceId);
      }
      return { stopped: true, runId, reason };
    }
    return {
      stopped: false,
      runId,
      reason: "Active or queued run not found (may have already finished)",
    };
  }

  async stopDeviceRuns(
    deviceId: string,
    reason = "Device removed",
  ): Promise<{ stoppedActive: number; clearedQueued: number }> {
    const cleared = this.clearQueue(deviceId, reason);
    const handles = Array.from(this.activeRuns.values()).filter(
      (h) => h.targetType === "device" && h.deviceId === deviceId,
    );
    for (const handle of handles) {
      handle.control.stop(reason, "user");
    }
    if (handles.length > 0) {
      await Promise.allSettled(handles.map((h) => h.promise));
    }
    return { stoppedActive: handles.length, clearedQueued: cleared.cleared };
  }

  async stopAll(): Promise<void> {
    this.clearAllQueues("Control plane shutting down");
    const handles = Array.from(this.activeRuns.values());
    for (const handle of handles) {
      handle.control.stop("Control plane shutting down", "shutdown");
    }
    await Promise.allSettled(handles.map((h) => h.promise));
  }

  submitOrEnqueue(input: {
    runId: string;
    targetType: RunTargetType;
    deviceId: string;
    runKind: RunKind;
    label: string;
    dryRun: boolean;
    steps?: LiveStepProgress[];
    scriptId?: string;
    entryId?: string;
    busyPolicy: BusyPolicy;
    launch: (startedAt: number) => ActiveRunHandle;
  }): ActiveRunSummary {
    const targetKey = input.targetType === "headless" ? HEADLESS_TARGET_ID : input.deviceId;
    const maxConcurrency = this.getMaxConcurrency(input.targetType);
    const existingQueue = this.queues.get(targetKey);

    let isBusy = false;
    let busyErrorMsg = "";
    if (input.targetType === "headless") {
      isBusy =
        this.countActiveForTarget("headless", HEADLESS_TARGET_ID) >= maxConcurrency ||
        (existingQueue?.length ?? 0) > 0;
      busyErrorMsg = `Headless concurrency limit reached (${maxConcurrency}); try again later`;
    } else {
      const busyState = this.isDeviceBusy(targetKey);
      isBusy = busyState.busy;
      busyErrorMsg = `Device ${targetKey} is busy (${busyState.ownerLabel ?? "running"})`;
    }

    if (isBusy) {
      if (input.busyPolicy === "reject") {
        throw new ValidationError(busyErrorMsg);
      }
      let queue = existingQueue;
      if (!queue) {
        queue = [];
        this.queues.set(targetKey, queue);
      }
      const maxQueueSize =
        input.targetType === "headless"
          ? Math.max(this.maxDeviceQueueSize, maxConcurrency * 4)
          : this.maxDeviceQueueSize;
      if (queue.length >= maxQueueSize) {
        throw new ValidationError(
          input.targetType === "headless"
            ? `Headless queue is full (limit: ${maxQueueSize})`
            : `Device ${targetKey} queue is full (limit: ${maxQueueSize})`,
        );
      }

      const queuedAt = Date.now();
      let resolveDone!: () => void;
      const donePromise = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
      const queuedHandle: QueuedRunHandle = {
        runId: input.runId,
        targetType: input.targetType,
        deviceId: targetKey,
        runKind: input.runKind,
        label: input.label,
        dryRun: input.dryRun,
        queuedAt,
        steps: input.steps,
        scriptId: input.scriptId,
        entryId: input.entryId,
        launch: input.launch,
        donePromise,
        resolveDone,
      };
      queue.push(queuedHandle);
      this.queuedRunsById.set(input.runId, queuedHandle);
      const queuePosition = queue.length;

      this.opts.runRepo.createRun({
        runId: input.runId,
        targetType: input.targetType,
        deviceId: targetKey,
        runKind: input.runKind,
        label: input.label,
        status: "queued",
        startedAt: queuedAt,
        scriptId: input.scriptId,
        entryId: input.entryId,
      });
      this.opts.eventBus.emit("run:updated", {
        runId: input.runId,
        deviceId: targetKey,
        status: "queued",
      });
      if (input.targetType === "device") {
        this.opts.onDeviceStateChange?.(targetKey);
      }

      return {
        runId: input.runId,
        targetType: input.targetType,
        deviceId: targetKey,
        runKind: input.runKind,
        label: input.label,
        dryRun: input.dryRun,
        startedAt: queuedAt,
        status: "queued",
        queuedAt,
        queuePosition,
        currentStepIndex: 0,
        steps: input.steps,
        scriptId: input.scriptId,
        entryId: input.entryId,
      };
    }

    const startedAt = Date.now();
    this.opts.runRepo.createRun({
      runId: input.runId,
      targetType: input.targetType,
      deviceId: targetKey,
      runKind: input.runKind,
      label: input.label,
      status: "running",
      startedAt,
      scriptId: input.scriptId,
      entryId: input.entryId,
    });
    this.opts.eventBus.emit("run:updated", {
      runId: input.runId,
      deviceId: targetKey,
      status: "running",
    });

    const handle = input.launch(startedAt);
    return {
      runId: handle.runId,
      targetType: handle.targetType,
      deviceId: handle.deviceId,
      runKind: handle.runKind,
      label: handle.label,
      dryRun: handle.dryRun,
      startedAt: handle.startedAt,
      status: "running",
      currentStepIndex: handle.currentStepIndex,
      steps: handle.steps,
      scriptId: handle.scriptId,
      entryId: handle.entryId,
    };
  }

  drain(targetType: RunTargetType, targetKey: string): void {
    if (this.drainingTargets.has(targetKey)) {
      return;
    }
    const queue = this.queues.get(targetKey);
    if (!queue || queue.length === 0) {
      return;
    }
    if (targetType === "device" && this.opts.leaseRepo.getOwner(targetKey)) {
      return;
    }
    const maxConcurrency = this.getMaxConcurrency(targetType);
    if (this.countActiveForTarget(targetType, targetKey) >= maxConcurrency) {
      return;
    }

    this.drainingTargets.add(targetKey);
    try {
      while (
        queue.length > 0 &&
        this.countActiveForTarget(targetType, targetKey) < maxConcurrency
      ) {
        const next = queue.shift();
        if (!next) {
          break;
        }
        this.queuedRunsById.delete(next.runId);
        if (queue.length === 0) {
          this.queues.delete(targetKey);
        }

        if (targetType === "device") {
          const dev = this.opts.deviceRepo.getById(targetKey);
          if (!dev || !dev.enabled) {
            this.opts.runRepo.finishRun(next.runId, "stopped", {
              reason: "Device disabled or removed; queued run cancelled",
            });
            this.opts.eventBus.emit("run:updated", {
              runId: next.runId,
              deviceId: targetKey,
              status: "stopped",
            });
            next.resolveDone();
            continue;
          }
        }

        const startedAt = Date.now();
        this.opts.runRepo.markRunRunning(next.runId, startedAt);
        this.opts.eventBus.emit("run:updated", {
          runId: next.runId,
          deviceId: targetKey,
          status: "running",
        });

        try {
          const handle = next.launch(startedAt);
          void handle.promise.finally(() => next.resolveDone());
          if (targetType === "device") {
            this.opts.onDeviceStateChange?.(targetKey);
            return;
          }
        } catch (error) {
          this.onCrash(next.runId, targetType, targetKey, error);
          next.resolveDone();
          if (targetType === "device") {
            return;
          }
        }
      }
    } finally {
      this.drainingTargets.delete(targetKey);
    }
  }
}
