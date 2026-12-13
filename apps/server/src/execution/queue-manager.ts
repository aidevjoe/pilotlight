import { type LiveStepProgress, type TargetKind, ValidationError } from "@pilot/contracts";
import type { TypedEventBus } from "@pilot/core";
import type { RunRepository } from "@pilot/storage";
import { parseScriptTargetId } from "../scripts/script-entries.js";
import type { TargetRuntimeRegistry } from "./runtime/registry.js";
import {
  type ActiveRunHandle,
  type ActiveRunSummary,
  type BusyPolicy,
  DEFAULT_MAX_DEVICE_QUEUE_SIZE,
  type QueuedRunHandle,
  type QueuedRunSummary,
  type RunKind,
} from "./types.js";

function queueKey(targetKind: TargetKind, targetId: string): string {
  return `${targetKind}\0${targetId}`;
}

export interface ExecutionQueueManagerOptions {
  runRepo: RunRepository;
  eventBus: TypedEventBus;
  runtimeRegistry: TargetRuntimeRegistry;
  maxDeviceQueueSize?: number;
}

/**
 * 完全目标无关的并发与待执行队列调度器：
 * 并发上限、繁忙判定、队列容量与出队守门全部委托给 `TargetRuntimeRegistry`。
 * 对 headless 目标，所有 `headless:*` 池共享全局并发配额与跨池 FIFO 排空。
 */
export class ExecutionQueueManager {
  private readonly activeRuns = new Map<string, ActiveRunHandle>();
  private readonly queues = new Map<string, QueuedRunHandle[]>();
  private readonly queuedRunsById = new Map<string, QueuedRunHandle>();
  private readonly drainingKeys = new Set<string>();
  private readonly baseQueueSize: number;

  constructor(
    private readonly opts: ExecutionQueueManagerOptions,
    private readonly onCrash: (
      runId: string,
      targetKind: TargetKind,
      targetId: string,
      error: unknown,
    ) => void | Promise<void>,
  ) {
    this.baseQueueSize = Math.max(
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

  listActive(filter?: { targetKind?: TargetKind; targetId?: string }): ActiveRunSummary[] {
    const out: ActiveRunSummary[] = [];
    for (const item of this.activeRuns.values()) {
      if (filter?.targetKind && item.targetKind !== filter.targetKind) continue;
      if (filter?.targetId && item.targetId !== filter.targetId) continue;
      const { control: _c, promise: _p, ...summary } = item;
      out.push({ ...summary, status: "running" });
    }
    return out;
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
        targetKind: item.targetKind,
        targetId: item.targetId,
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

  listQueued(filter?: { targetKind?: TargetKind; targetId?: string }): QueuedRunSummary[] {
    const result: QueuedRunSummary[] = [];
    if (filter?.targetKind && filter?.targetId) {
      this.mapQueueItems(
        this.queues.get(queueKey(filter.targetKind, filter.targetId)) ?? [],
        result,
      );
      return result;
    }
    for (const queue of this.queues.values()) {
      const first = queue[0];
      if (!first) continue;
      if (filter?.targetKind && first.targetKind !== filter.targetKind) continue;
      if (filter?.targetId && first.targetId !== filter.targetId) continue;
      this.mapQueueItems(queue, result);
    }
    return result;
  }

  getQueued(runId: string): QueuedRunSummary | undefined {
    const item = this.queuedRunsById.get(runId);
    if (!item) {
      return undefined;
    }
    const queue = this.queues.get(queueKey(item.targetKind, item.targetId)) ?? [];
    const idx = queue.findIndex((q) => q.runId === runId);
    if (idx < 0) {
      return undefined;
    }
    return {
      runId: item.runId,
      targetKind: item.targetKind,
      targetId: item.targetId,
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

  hasQueued(targetKind: TargetKind, targetId: string): boolean {
    if (targetKind === "headless") {
      return this.countQueuedForKind("headless") > 0;
    }
    const queue = this.queues.get(queueKey(targetKind, targetId));
    return Boolean(queue && queue.length > 0);
  }

  countActiveForTarget(targetKind: TargetKind, targetId: string): number {
    let count = 0;
    for (const run of this.activeRuns.values()) {
      if (run.targetKind === targetKind && run.targetId === targetId) {
        count += 1;
      }
    }
    return count;
  }

  countActiveForKind(targetKind: TargetKind): number {
    let count = 0;
    for (const run of this.activeRuns.values()) {
      if (run.targetKind === targetKind) {
        count += 1;
      }
    }
    return count;
  }

  countQueuedForKind(targetKind: TargetKind): number {
    let count = 0;
    for (const queue of this.queues.values()) {
      const first = queue[0];
      if (first && first.targetKind === targetKind) {
        count += queue.length;
      }
    }
    return count;
  }

  /** 检查指定脚本是否正在运行或排队（含多步骤队列 / 巡检任务中的步骤）。 */
  isScriptInUse(scriptId: string): { activeRunIds: string[]; queuedRunIds: string[] } {
    const matchesRun = (run: { scriptId?: string; steps?: LiveStepProgress[] }): boolean => {
      if (run.scriptId === scriptId) {
        return true;
      }
      if (!Array.isArray(run.steps)) {
        return false;
      }
      return run.steps.some((step) => parseScriptTargetId(step.activityId)?.scriptId === scriptId);
    };

    const activeRunIds: string[] = [];
    for (const run of this.activeRuns.values()) {
      if (matchesRun(run)) {
        activeRunIds.push(run.runId);
      }
    }
    const queuedRunIds: string[] = [];
    for (const run of this.queuedRunsById.values()) {
      if (matchesRun(run)) {
        queuedRunIds.push(run.runId);
      }
    }
    return { activeRunIds, queuedRunIds };
  }

  isTargetBusy(targetKind: TargetKind, targetId: string): { busy: boolean; reason?: string } {
    const runtime = this.opts.runtimeRegistry.require(targetKind);
    const activeCount =
      targetKind === "headless"
        ? this.countActiveForKind("headless")
        : this.countActiveForTarget(targetKind, targetId);
    const queuedCount =
      targetKind === "headless"
        ? this.countQueuedForKind("headless")
        : (this.queues.get(queueKey(targetKind, targetId))?.length ?? 0);
    return runtime.isTargetBusy(targetId, activeCount, queuedCount);
  }

  reorder(
    runId: string,
    targetIndex: number,
  ): { ok: boolean; targetKind?: TargetKind; targetId?: string; items: QueuedRunSummary[] } {
    const item = this.queuedRunsById.get(runId);
    if (!item) {
      return { ok: false, items: [] };
    }
    const key = queueKey(item.targetKind, item.targetId);
    const queue = this.queues.get(key);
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
      this.opts.runtimeRegistry.get(item.targetKind)?.notifyTargetStateChanged(item.targetId);
    }
    return {
      ok: true,
      targetKind: item.targetKind,
      targetId: item.targetId,
      items: this.listQueued({ targetKind: item.targetKind, targetId: item.targetId }),
    };
  }

  clearQueue(
    targetKind: TargetKind,
    targetId: string,
    reason = `${targetKind === "headless" ? "Headless" : "Device"} queue cleared`,
  ): { cleared: number; runIds: string[] } {
    const key = queueKey(targetKind, targetId);
    const queue = this.queues.get(key);
    if (!queue || queue.length === 0) {
      return { cleared: 0, runIds: [] };
    }
    const removed = queue.splice(0, queue.length);
    this.queues.delete(key);
    const runIds: string[] = [];
    for (const item of removed) {
      this.queuedRunsById.delete(item.runId);
      runIds.push(item.runId);
      this.opts.runRepo.finishRun(item.runId, "stopped", { reason });
      this.opts.eventBus.emit("run:updated", {
        runId: item.runId,
        targetKind: item.targetKind,
        targetId: item.targetId,
        status: "stopped",
      });
      item.resolveDone();
    }
    this.opts.runtimeRegistry.get(targetKind)?.notifyTargetStateChanged(targetId);
    return { cleared: runIds.length, runIds };
  }

  clearQueuesByKind(
    targetKind: TargetKind,
    reason = `${targetKind === "headless" ? "Headless" : "Device"} queues cleared`,
  ): { cleared: number; runIds: string[] } {
    const allRunIds: string[] = [];
    for (const queue of Array.from(this.queues.values())) {
      const first = queue[0];
      if (!first || first.targetKind !== targetKind) {
        continue;
      }
      const res = this.clearQueue(first.targetKind, first.targetId, reason);
      allRunIds.push(...res.runIds);
    }
    return { cleared: allRunIds.length, runIds: allRunIds };
  }

  clearAllQueues(reason = "All queues cleared"): { cleared: number; runIds: string[] } {
    const allRunIds: string[] = [];
    for (const queue of Array.from(this.queues.values())) {
      const first = queue[0];
      if (!first) continue;
      const res = this.clearQueue(first.targetKind, first.targetId, reason);
      allRunIds.push(...res.runIds);
    }
    return { cleared: allRunIds.length, runIds: allRunIds };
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
      const key = queueKey(queued.targetKind, queued.targetId);
      const queue = this.queues.get(key);
      if (queue) {
        const idx = queue.findIndex((q) => q.runId === runId);
        if (idx >= 0) {
          queue.splice(idx, 1);
        }
        if (queue.length === 0) {
          this.queues.delete(key);
        }
      }
      this.queuedRunsById.delete(runId);
      this.opts.runRepo.finishRun(runId, "stopped", { reason });
      this.opts.eventBus.emit("run:updated", {
        runId,
        targetKind: queued.targetKind,
        targetId: queued.targetId,
        status: "stopped",
      });
      queued.resolveDone();
      this.opts.runtimeRegistry.get(queued.targetKind)?.notifyTargetStateChanged(queued.targetId);
      return { stopped: true, runId, reason };
    }
    return {
      stopped: false,
      runId,
      reason: "Active or queued run not found (may have already finished)",
    };
  }

  async stopTargetRuns(
    targetKind: TargetKind,
    targetId: string,
    reason = "Target removed",
  ): Promise<{ stoppedActive: number; clearedQueued: number }> {
    const cleared = this.clearQueue(targetKind, targetId, reason);
    const handles = Array.from(this.activeRuns.values()).filter(
      (h) => h.targetKind === targetKind && h.targetId === targetId,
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
    targetKind: TargetKind;
    targetId: string;
    runKind: RunKind;
    label: string;
    dryRun: boolean;
    steps?: LiveStepProgress[];
    scriptId?: string;
    entryId?: string;
    batchId?: string;
    account?: import("@pilot/storage").RunAccountMeta;
    busyPolicy: BusyPolicy;
    launch: (startedAt: number) => ActiveRunHandle;
  }): ActiveRunSummary {
    const runtime = this.opts.runtimeRegistry.require(input.targetKind);
    const key = queueKey(input.targetKind, input.targetId);
    const existingQueue = this.queues.get(key);
    const busyState = this.isTargetBusy(input.targetKind, input.targetId);

    if (busyState.busy) {
      if (input.busyPolicy === "reject") {
        throw new ValidationError(busyState.reason ?? `Target ${input.targetId} is busy`);
      }
      const maxQueueSize = runtime.getMaxQueueSize(this.baseQueueSize);
      const currentQueuedCount =
        input.targetKind === "headless"
          ? this.countQueuedForKind("headless")
          : (existingQueue?.length ?? 0);
      if (currentQueuedCount >= maxQueueSize) {
        throw new ValidationError(
          `Target ${input.targetId} queue is full (limit: ${maxQueueSize})`,
        );
      }
      let queue = existingQueue;
      if (!queue) {
        queue = [];
        this.queues.set(key, queue);
      }

      const queuedAt = Date.now();
      let resolveDone!: () => void;
      const donePromise = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
      const queuedHandle: QueuedRunHandle = {
        runId: input.runId,
        targetKind: input.targetKind,
        targetId: input.targetId,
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
        targetKind: input.targetKind,
        targetId: input.targetId,
        runKind: input.runKind,
        label: input.label,
        status: "queued",
        startedAt: queuedAt,
        scriptId: input.scriptId,
        entryId: input.entryId,
        batchId: input.batchId,
        account: input.account,
      });
      this.opts.eventBus.emit("run:updated", {
        runId: input.runId,
        targetKind: input.targetKind,
        targetId: input.targetId,
        status: "queued",
      });
      runtime.notifyTargetStateChanged(input.targetId);

      return {
        runId: input.runId,
        targetKind: input.targetKind,
        targetId: input.targetId,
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
        batchId: input.batchId,
        account: input.account,
      };
    }

    const startedAt = Date.now();
    this.opts.runRepo.createRun({
      runId: input.runId,
      targetKind: input.targetKind,
      targetId: input.targetId,
      runKind: input.runKind,
      label: input.label,
      status: "running",
      startedAt,
      scriptId: input.scriptId,
      entryId: input.entryId,
      batchId: input.batchId,
      account: input.account,
    });
    this.opts.eventBus.emit("run:updated", {
      runId: input.runId,
      targetKind: input.targetKind,
      targetId: input.targetId,
      status: "running",
    });

    const handle = input.launch(startedAt);
    return {
      runId: handle.runId,
      targetKind: handle.targetKind,
      targetId: handle.targetId,
      runKind: handle.runKind,
      label: handle.label,
      dryRun: handle.dryRun,
      startedAt: handle.startedAt,
      status: "running",
      currentStepIndex: handle.currentStepIndex,
      steps: handle.steps,
      scriptId: handle.scriptId,
      entryId: handle.entryId,
      batchId: handle.batchId,
      account: handle.account,
    };
  }

  private shiftNextHeadlessQueued(): QueuedRunHandle | undefined {
    let bestKey: string | undefined;
    let bestItem: QueuedRunHandle | undefined;
    for (const [key, queue] of this.queues) {
      const head = queue[0];
      if (head?.targetKind !== "headless") {
        continue;
      }
      if (!bestItem || head.queuedAt < bestItem.queuedAt) {
        bestItem = head;
        bestKey = key;
      }
    }
    if (!bestKey || !bestItem) {
      return undefined;
    }
    const queue = this.queues.get(bestKey);
    if (!queue) {
      return undefined;
    }
    const shifted = queue.shift();
    if (queue.length === 0) {
      this.queues.delete(bestKey);
    }
    return shifted;
  }

  drain(targetKind: TargetKind, targetId: string): void {
    const drainKey = targetKind === "headless" ? "headless:*" : queueKey(targetKind, targetId);
    if (this.drainingKeys.has(drainKey)) {
      return;
    }
    const runtime = this.opts.runtimeRegistry.get(targetKind);
    if (!runtime) {
      return;
    }

    if (targetKind === "headless") {
      if (this.countQueuedForKind("headless") === 0) {
        return;
      }
      const maxConcurrency = runtime.getMaxConcurrency();
      if (this.countActiveForKind("headless") >= maxConcurrency) {
        return;
      }
      this.drainingKeys.add(drainKey);
      try {
        while (this.countActiveForKind("headless") < maxConcurrency) {
          const next = this.shiftNextHeadlessQueued();
          if (!next) {
            break;
          }
          this.queuedRunsById.delete(next.runId);
          this.launchDequeuedRun(next, runtime, maxConcurrency);
        }
      } finally {
        this.drainingKeys.delete(drainKey);
      }
      return;
    }

    const key = queueKey(targetKind, targetId);
    const queue = this.queues.get(key);
    if (!queue || queue.length === 0) {
      return;
    }
    if (runtime.isBlockedForDrain(targetId)) {
      return;
    }
    const maxConcurrency = runtime.getMaxConcurrency();
    if (this.countActiveForTarget(targetKind, targetId) >= maxConcurrency) {
      return;
    }

    this.drainingKeys.add(drainKey);
    try {
      while (queue.length > 0 && this.countActiveForTarget(targetKind, targetId) < maxConcurrency) {
        const next = queue.shift();
        if (!next) {
          break;
        }
        this.queuedRunsById.delete(next.runId);
        if (queue.length === 0) {
          this.queues.delete(key);
        }
        const shouldStop = this.launchDequeuedRun(next, runtime, maxConcurrency);
        if (shouldStop) {
          return;
        }
      }
    } finally {
      this.drainingKeys.delete(drainKey);
    }
  }

  private launchDequeuedRun(
    next: QueuedRunHandle,
    runtime: ReturnType<TargetRuntimeRegistry["require"]>,
    maxConcurrency: number,
  ): boolean {
    const validation = runtime.validateQueuedTarget(next.targetId);
    if (!validation.valid) {
      this.opts.runRepo.finishRun(next.runId, "stopped", {
        reason: validation.cancelReason ?? "Target unavailable; queued run cancelled",
      });
      this.opts.eventBus.emit("run:updated", {
        runId: next.runId,
        targetKind: next.targetKind,
        targetId: next.targetId,
        status: "stopped",
      });
      next.resolveDone();
      return false;
    }

    const startedAt = Date.now();
    this.opts.runRepo.markRunRunning(next.runId, startedAt);
    this.opts.eventBus.emit("run:updated", {
      runId: next.runId,
      targetKind: next.targetKind,
      targetId: next.targetId,
      status: "running",
    });

    try {
      const handle = next.launch(startedAt);
      void handle.promise.finally(() => next.resolveDone());
      runtime.notifyTargetStateChanged(next.targetId);
      return maxConcurrency === 1;
    } catch (error) {
      void Promise.resolve(this.onCrash(next.runId, next.targetKind, next.targetId, error)).finally(
        () => next.resolveDone(),
      );
      return maxConcurrency === 1;
    }
  }
}
