import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  type DeviceActionEvent,
  type DeviceAdapter,
  type DevicePlatform,
  type DeviceRecord,
  type HumanInterventionEvent,
  type LeaseManagerContract,
  type LiveStepProgress,
  type PipelineStep,
  type PlatformAdapter,
  type ScreenReaderContract,
  type TraceLoggerContract,
  ValidationError,
  isTextInputCapable,
} from "@pilot/contracts";
import {
  AutomationSession,
  HumanLike,
  RunControl,
  ScreenReader,
  TraceLogger,
  type TypedEventBus,
  planQueueOrder,
} from "@pilot/core";
import {
  AndroidPlatformAdapter,
  CompositePlatformAdapter,
  type DeviceGateway,
  type OcrServiceManager,
  SwiptIOSDevice,
  createOcrBackend,
  resolveOcrMode,
} from "@pilot/device-gateway";
import {
  CapabilityGateway,
  type L2SubprocessDriver,
  type OnnxIconDetector,
  type RunMode,
  type ScriptInstaller,
  compileSnippetBundle,
  createZipBuffer,
  parseManifest,
  resolveScriptEntry,
} from "@pilot/script-runner";
import {
  ALL_SCRIPT_PERMISSIONS,
  type HumanInterventionOptions,
  type HumanInterventionResult,
  type ScriptManifest,
  type ScriptPermission,
  type ScriptPlatform,
} from "@pilot/script-sdk";
import type {
  ConfigRepository,
  DeviceRepository,
  KvRepository,
  NotificationRepository,
  PatrolRepository,
  RunRepository,
  ScriptRepository,
  ScriptVersionRepository,
} from "@pilot/storage";
import {
  buildScriptPatrolEntry,
  extractCooldownOutcome,
  formatScriptTargetId,
  getScriptEntryEnabledMap,
  getScriptTargetDevices,
  mergeScriptEntriesState,
  parseScriptTargetId,
} from "../scripts/script-entries.js";
import {
  KvStoreHandle,
  SessionDeviceHandle,
  SessionLogHandle,
  SessionNotifyHandle,
} from "../scripts/session-device-handle.js";

export type RunKind = "queue" | "patrol" | "script";
export type BusyPolicy = "queue" | "reject";
export type ActiveRunStatus = "running" | "queued";

export const DEFAULT_MAX_DEVICE_QUEUE_SIZE = 20;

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

interface ActiveRunHandle extends ActiveRunSummary {
  control: RunControl;
  promise: Promise<void>;
}

interface QueuedRunHandle {
  runId: string;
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

/** 设备租约 TTL 与续期间隔：续期由独立定时器负责，不再依赖步骤边界。 */
const LEASE_TTL_MS = 90_000;
const LEASE_HEARTBEAT_INTERVAL_MS = Math.floor(LEASE_TTL_MS / 3);

export interface RunManagerOptions {
  deviceRepo: DeviceRepository;
  leaseRepo: LeaseManagerContract;
  configRepo: ConfigRepository;
  patrolRepo: PatrolRepository;
  runRepo: RunRepository;
  scriptRepo: ScriptRepository;
  scriptVersionRepo?: ScriptVersionRepository;
  kvRepo?: KvRepository;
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

interface PendingHumanIntervention {
  event: HumanInterventionEvent;
  resolve: (result: HumanInterventionResult) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanupAbort: () => void;
}

export class RunManager {
  private readonly opts: RunManagerOptions;
  private readonly activeRuns = new Map<string, ActiveRunHandle>();
  private readonly deviceQueues = new Map<string, QueuedRunHandle[]>();
  private readonly queuedRunsById = new Map<string, QueuedRunHandle>();
  private readonly drainingDevices = new Set<string>();
  private readonly runningScriptVersions = new Map<string, number>();
  private readonly maxDeviceQueueSize: number;
  private readonly runRecentActions = new Map<string, DeviceActionEvent[]>();
  private readonly pendingInterventions = new Map<string, PendingHumanIntervention>();
  private readonly deviceScreens = new Map<
    string,
    { transportAddr: string; device: DeviceAdapter; screen: ScreenReaderContract }
  >();

  constructor(opts: RunManagerOptions) {
    this.opts = opts;
    this.maxDeviceQueueSize = Math.max(
      1,
      Math.floor(opts.maxDeviceQueueSize ?? DEFAULT_MAX_DEVICE_QUEUE_SIZE) ||
        DEFAULT_MAX_DEVICE_QUEUE_SIZE,
    );
  }

  listActiveInterventions(): HumanInterventionEvent[] {
    return Array.from(this.pendingInterventions.values()).map((item) => ({ ...item.event }));
  }

  private abortPendingInterventionForRun(runId: string, note?: string): void {
    const pending = this.pendingInterventions.get(runId);
    if (!pending) {
      return;
    }
    this.pendingInterventions.delete(runId);
    clearTimeout(pending.timer);
    pending.cleanupAbort();
    const ended: HumanInterventionEvent = {
      ...pending.event,
      status: "aborted",
      note,
    };
    this.opts.eventBus.emit("human:intervention", ended);
    pending.resolve({
      resumed: false,
      action: "abort",
      waitedMs: Math.max(0, Date.now() - pending.event.requestedAt),
      note,
    });
  }

  resolveHumanIntervention(
    runId: string,
    action: "continue" | "abort",
    note?: string,
  ): { ok: boolean; event?: HumanInterventionEvent } {
    const pending = this.pendingInterventions.get(runId);
    if (!pending) {
      return { ok: false };
    }
    this.pendingInterventions.delete(runId);
    clearTimeout(pending.timer);
    pending.cleanupAbort();
    const status = action === "continue" ? "resumed" : "aborted";
    const updated: HumanInterventionEvent = {
      ...pending.event,
      status,
      note,
    };
    this.opts.eventBus.emit("human:intervention", updated);
    pending.resolve({
      resumed: action === "continue",
      action,
      waitedMs: Math.max(0, Date.now() - pending.event.requestedAt),
      note,
    });
    if (action === "abort") {
      const active = this.activeRuns.get(runId);
      if (active) {
        active.control.stop(note || "Aborted during manual intervention", "user");
      }
    }
    return { ok: true, event: updated };
  }

  private async requestHumanIntervention(input: {
    runId: string;
    deviceId: string;
    message: string;
    options?: HumanInterventionOptions;
    signal: AbortSignal;
    trace: TraceLoggerContract;
  }): Promise<HumanInterventionResult> {
    if (input.signal.aborted) {
      return { resumed: false, action: "abort", waitedMs: 0, note: "Run stopped" };
    }
    if (this.pendingInterventions.has(input.runId)) {
      this.abortPendingInterventionForRun(
        input.runId,
        "Superseded by a new manual intervention request",
      );
    }
    const now = Date.now();
    const rawTimeout = Number(input.options?.timeoutMs ?? 5 * 60 * 1000);
    const timeoutMs = Math.max(
      5_000,
      Math.min(60 * 60 * 1000, Number.isFinite(rawTimeout) ? Math.floor(rawTimeout) : 300_000),
    );
    const title = input.options?.title?.trim() || "Manual intervention required";
    const event: HumanInterventionEvent = {
      id: `human-${now}-${randomUUID().slice(0, 6)}`,
      runId: input.runId,
      deviceId: input.deviceId,
      title,
      message: input.message,
      requestedAt: now,
      expiresAt: now + timeoutMs,
      status: "waiting",
    };

    input.trace.warn(`Waiting for manual intervention: ${input.message}`, {
      interventionId: event.id,
      timeoutMs,
    });
    this.opts.eventBus.emit("human:intervention", event);

    if (input.options?.notify !== false) {
      const devName = this.opts.deviceRepo.getById(input.deviceId)?.name ?? input.deviceId;
      const publicBase = (process.env.PILOT_PUBLIC_URL?.trim() || "").replace(/\/+$/, "");
      const hashPath = `#/devices/${encodeURIComponent(input.deviceId)}`;
      const deepLink = publicBase ? `${publicBase}/${hashPath}` : hashPath;
      this.opts.eventBus.emit("notification:emit", {
        title: `${title} · ${devName}`,
        body: `${input.message}\nOpen live cast: ${deepLink}`,
        severity: "warn",
        deviceId: input.deviceId,
        runId: input.runId,
        ts: now,
        metadata: {
          eventType: "human.intervention",
          interventionId: event.id,
          deepLink,
        },
      });
    }

    return await new Promise<HumanInterventionResult>((resolve) => {
      const finish = (
        status: HumanInterventionEvent["status"],
        result: HumanInterventionResult,
      ) => {
        const current = this.pendingInterventions.get(input.runId);
        if (!current || current.event.id !== event.id) {
          return;
        }
        this.pendingInterventions.delete(input.runId);
        clearTimeout(current.timer);
        current.cleanupAbort();
        this.opts.eventBus.emit("human:intervention", {
          ...event,
          status,
          note: result.note,
        });
        resolve(result);
      };

      const onAbort = () => {
        finish("aborted", {
          resumed: false,
          action: "abort",
          waitedMs: Math.max(0, Date.now() - now),
          note: "Run aborted",
        });
      };
      input.signal.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
        input.trace.warn(`Manual intervention timed out (${Math.round(timeoutMs / 1000)}s)`);
        finish("timeout", {
          resumed: false,
          action: "timeout",
          waitedMs: Math.max(0, Date.now() - now),
          note: "Manual intervention timed out",
        });
      }, timeoutMs);
      timer.unref?.();

      this.pendingInterventions.set(input.runId, {
        event,
        resolve,
        timer,
        cleanupAbort: () => input.signal.removeEventListener("abort", onAbort),
      });
    });
  }

  private recordRunAction(runId: string, evt: DeviceActionEvent): void {
    let list = this.runRecentActions.get(runId);
    if (!list) {
      list = [];
      this.runRecentActions.set(runId, list);
    }
    list.push(evt);
    if (list.length > 8) {
      list.splice(0, list.length - 8);
    }
  }

  private async captureFailureSnapshotIfNeeded(input: {
    runId: string;
    deviceId: string;
    device: DeviceAdapter;
    errorMessage?: string;
  }): Promise<boolean> {
    const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("failure snapshot timeout")), ms);
        timer.unref?.();
        p.then(
          (v) => {
            clearTimeout(timer);
            resolve(v);
          },
          (err) => {
            clearTimeout(timer);
            reject(err);
          },
        );
      });

    try {
      const [image, size] = await Promise.all([
        withTimeout(input.device.screenshot(), 3_000),
        withTimeout(input.device.getDisplaySize(), 2_000).catch(() => ({
          width: 1080,
          height: 2400,
        })),
      ]);
      if (!image || image.byteLength === 0) {
        return false;
      }
      const mime = image[0] === 0xff && image[1] === 0xd8 ? "image/jpeg" : "image/png";
      const actions = [...(this.runRecentActions.get(input.runId) ?? [])];
      this.opts.runRepo.saveFailureSnapshot({
        runId: input.runId,
        deviceId: input.deviceId,
        capturedAt: Date.now(),
        mime,
        width: size.width,
        height: size.height,
        image,
        actions,
        errorMessage: input.errorMessage,
      });
      return true;
    } catch {
      return false;
    }
  }

  private scriptVersionKey(scriptId: string, version: string): string {
    return `${scriptId}\0${version}`;
  }

  private acquireRunningScriptVersion(scriptId: string, version: string): () => void {
    const key = this.scriptVersionKey(scriptId, version);
    this.runningScriptVersions.set(key, (this.runningScriptVersions.get(key) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      const next = (this.runningScriptVersions.get(key) ?? 1) - 1;
      if (next <= 0) {
        this.runningScriptVersions.delete(key);
      } else {
        this.runningScriptVersions.set(key, next);
      }
    };
  }

  /** 判断指定脚本的某个具体版本是否正被运行中的任务占用。 */
  isScriptVersionRunning(scriptId: string, version: string): boolean {
    return (this.runningScriptVersions.get(this.scriptVersionKey(scriptId, version)) ?? 0) > 0;
  }

  /**
   * 丢弃缓存的设备适配器与 ScreenReader。
   * 设备连接被外部替换（强制重连）或注销后调用；不传 deviceId 时清空全部。
   */
  invalidateDeviceCache(deviceId?: string): void {
    if (deviceId) {
      this.deviceScreens.delete(deviceId);
    } else {
      this.deviceScreens.clear();
    }
  }

  listActiveRuns(): ActiveRunSummary[] {
    return Array.from(this.activeRuns.values()).map(({ control: _c, promise: _p, ...summary }) => ({
      ...summary,
      status: "running",
    }));
  }

  getActiveRun(runId: string): ActiveRunSummary | undefined {
    const item = this.activeRuns.get(runId);
    if (!item) {
      return undefined;
    }
    const { control: _c, promise: _p, ...summary } = item;
    return { ...summary, status: "running" };
  }

  listQueuedRuns(deviceId?: string): QueuedRunSummary[] {
    const result: QueuedRunSummary[] = [];
    const entries = deviceId
      ? [[deviceId, this.deviceQueues.get(deviceId) ?? []] as const]
      : Array.from(this.deviceQueues.entries());
    for (const [, queue] of entries) {
      for (let idx = 0; idx < queue.length; idx++) {
        const item = queue[idx];
        if (!item) continue;
        result.push({
          runId: item.runId,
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
    return result;
  }

  getQueuedRun(runId: string): QueuedRunSummary | undefined {
    const item = this.queuedRunsById.get(runId);
    if (!item) {
      return undefined;
    }
    const queue = this.deviceQueues.get(item.deviceId) ?? [];
    const idx = queue.findIndex((q) => q.runId === runId);
    if (idx < 0) {
      return undefined;
    }
    return {
      runId: item.runId,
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

  hasQueuedRuns(deviceId: string): boolean {
    const queue = this.deviceQueues.get(deviceId);
    return Boolean(queue && queue.length > 0);
  }

  private hasActiveRunForDevice(deviceId: string): boolean {
    for (const run of this.activeRuns.values()) {
      if (run.deviceId === deviceId) {
        return true;
      }
    }
    return false;
  }

  private isDeviceBusy(deviceId: string): { busy: boolean; ownerLabel?: string } {
    for (const run of this.activeRuns.values()) {
      if (run.deviceId === deviceId) {
        return { busy: true, ownerLabel: run.label };
      }
    }
    const queued = this.deviceQueues.get(deviceId);
    if (queued && queued.length > 0) {
      return { busy: true, ownerLabel: `Queued (${queued.length} item(s))` };
    }
    const activeLease = this.opts.leaseRepo.getOwner(deviceId);
    if (activeLease) {
      return { busy: true, ownerLabel: activeLease.ownerLabel };
    }
    return { busy: false };
  }

  reorderQueuedRun(
    runId: string,
    targetIndex: number,
  ): { ok: boolean; deviceId?: string; items: QueuedRunSummary[] } {
    const item = this.queuedRunsById.get(runId);
    if (!item) {
      return { ok: false, items: [] };
    }
    const queue = this.deviceQueues.get(item.deviceId);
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
      this.opts.onDeviceStateChange?.(item.deviceId);
    }
    return {
      ok: true,
      deviceId: item.deviceId,
      items: this.listQueuedRuns(item.deviceId),
    };
  }

  clearDeviceQueue(
    deviceId: string,
    reason = "Device queue cleared",
  ): { cleared: number; runIds: string[] } {
    const queue = this.deviceQueues.get(deviceId);
    if (!queue || queue.length === 0) {
      return { cleared: 0, runIds: [] };
    }
    const removed = queue.splice(0, queue.length);
    this.deviceQueues.delete(deviceId);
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
    this.opts.onDeviceStateChange?.(deviceId);
    return { cleared: runIds.length, runIds };
  }

  clearAllQueues(reason = "All queues cleared"): { cleared: number; runIds: string[] } {
    const deviceIds = Array.from(this.deviceQueues.keys());
    const allRunIds: string[] = [];
    for (const deviceId of deviceIds) {
      const res = this.clearDeviceQueue(deviceId, reason);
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
      const queue = this.deviceQueues.get(queued.deviceId);
      if (queue) {
        const idx = queue.findIndex((q) => q.runId === runId);
        if (idx >= 0) {
          queue.splice(idx, 1);
        }
        if (queue.length === 0) {
          this.deviceQueues.delete(queued.deviceId);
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
      this.opts.onDeviceStateChange?.(queued.deviceId);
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
    const cleared = this.clearDeviceQueue(deviceId, reason);
    const handles = Array.from(this.activeRuns.values()).filter((h) => h.deviceId === deviceId);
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

  private submitOrEnqueueRun(input: {
    runId: string;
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
    const busyState = this.isDeviceBusy(input.deviceId);
    if (busyState.busy) {
      if (input.busyPolicy === "reject") {
        throw new ValidationError(
          `Device ${input.deviceId} is busy (${busyState.ownerLabel ?? "running"})`,
        );
      }
      let queue = this.deviceQueues.get(input.deviceId);
      if (!queue) {
        queue = [];
        this.deviceQueues.set(input.deviceId, queue);
      }
      if (queue.length >= this.maxDeviceQueueSize) {
        throw new ValidationError(
          `Device ${input.deviceId} queue is full (limit: ${this.maxDeviceQueueSize})`,
        );
      }
      const queuedAt = Date.now();
      let resolveDone!: () => void;
      const donePromise = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
      const queuedHandle: QueuedRunHandle = {
        runId: input.runId,
        deviceId: input.deviceId,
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
        deviceId: input.deviceId,
        runKind: input.runKind,
        label: input.label,
        status: "queued",
        startedAt: queuedAt,
        scriptId: input.scriptId,
        entryId: input.entryId,
      });
      this.opts.eventBus.emit("run:updated", {
        runId: input.runId,
        deviceId: input.deviceId,
        status: "queued",
      });
      this.opts.onDeviceStateChange?.(input.deviceId);

      return {
        runId: input.runId,
        deviceId: input.deviceId,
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
      deviceId: input.deviceId,
      runKind: input.runKind,
      label: input.label,
      status: "running",
      startedAt,
      scriptId: input.scriptId,
      entryId: input.entryId,
    });
    this.opts.eventBus.emit("run:updated", {
      runId: input.runId,
      deviceId: input.deviceId,
      status: "running",
    });

    const handle = input.launch(startedAt);
    return {
      runId: handle.runId,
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

  private drainDeviceQueue(deviceId: string): void {
    if (this.drainingDevices.has(deviceId)) {
      return;
    }
    if (this.hasActiveRunForDevice(deviceId)) {
      return;
    }
    if (this.opts.leaseRepo.getOwner(deviceId)) {
      return;
    }
    const queue = this.deviceQueues.get(deviceId);
    if (!queue || queue.length === 0) {
      return;
    }

    this.drainingDevices.add(deviceId);
    try {
      while (queue.length > 0) {
        const next = queue.shift();
        if (!next) {
          break;
        }
        this.queuedRunsById.delete(next.runId);
        if (queue.length === 0) {
          this.deviceQueues.delete(deviceId);
        }

        const dev = this.opts.deviceRepo.getById(deviceId);
        if (!dev || !dev.enabled) {
          this.opts.runRepo.finishRun(next.runId, "stopped", {
            reason: "Device disabled or removed; queued run cancelled",
          });
          this.opts.eventBus.emit("run:updated", {
            runId: next.runId,
            deviceId,
            status: "stopped",
          });
          next.resolveDone();
          continue;
        }

        const startedAt = Date.now();
        this.opts.runRepo.markRunRunning(next.runId, startedAt);
        this.opts.eventBus.emit("run:updated", {
          runId: next.runId,
          deviceId,
          status: "running",
        });

        try {
          const handle = next.launch(startedAt);
          void handle.promise.finally(() => next.resolveDone());
          this.opts.onDeviceStateChange?.(deviceId);
          return;
        } catch (error) {
          this.onRunCrash(next.runId, deviceId, error);
          next.resolveDone();
          return;
        }
      }
    } finally {
      this.drainingDevices.delete(deviceId);
    }
  }

  private getDeviceOrThrow(deviceId: string) {
    const rec = this.opts.deviceRepo.getById(deviceId);
    if (!rec) {
      throw new ValidationError(`Unregistered device: ${deviceId}`);
    }
    return rec;
  }

  /**
   * 任务未能真正开始时的统一收尾。
   * 必须补发 `run:updated` 终态事件，否则 SSE 订阅者与前端会永久停留在「运行中」。
   */
  private failRunBeforeExecution(runId: string, deviceId: string, reason: string): void {
    this.opts.runRepo.finishRun(runId, "failed", { reason });
    this.activeRuns.delete(runId);
    this.opts.eventBus.emit("run:updated", {
      runId,
      deviceId,
      status: "failed",
    });
    this.opts.onDeviceStateChange?.(deviceId);
    this.drainDeviceQueue(deviceId);
  }

  /**
   * 后台运行体（`handle.promise`）的兜底失败处理。
   *
   * 三个 `start*Run` 都是「即发即忘」：HTTP 路由只拿到 runId 就返回，没有人 await 这个
   * Promise。此前只写了 `try/finally` 没有 `catch`，于是运行体内任何未预期异常（安装目录
   * 被删导致的 `realpathSync` ENOENT、DB 关闭、适配器抛错等）都会变成未处理拒绝，
   * Node 24 默认直接终止进程 —— 代价是整个控制面宕机、全部设备停摆、SSE 全断。
   * 即便有人 await，DB 里的 run 也会永远停在 `running`。
   * 这里统一补终态（仅在仍是 running 时改写，避免覆盖已写入的 success/stopped）。
   */
  private isDeviceConnectionError(message: string): boolean {
    const text = message.toLowerCase();
    return (
      text.includes("swipt api unreachable") ||
      text.includes("swipt api 不可达") ||
      text.includes("fetch failed") ||
      text.includes("econnrefused") ||
      text.includes("etimedout") ||
      text.includes("ehostunreach") ||
      text.includes("enetunreach") ||
      text.includes("enotfound") ||
      text.includes("socket hang up") ||
      text.includes("device offline") ||
      text.includes("unauthorized") ||
      text.includes("not found") ||
      text.includes("连接超时") ||
      text.includes("无法连接") ||
      text.includes("设备离线") ||
      text.includes("不可达") ||
      text.includes("adb:")
    );
  }

  private onRunCrash(runId: string, deviceId: string, error: unknown): void {
    void this.handleRunCrash(runId, deviceId, error);
  }

  private async handleRunCrash(runId: string, deviceId: string, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[pilotlight] Run ${runId} terminated with runtime error: ${message}`);
    const isConnErr = this.isDeviceConnectionError(message);
    if (isConnErr) {
      this.opts.onDeviceConnectionError?.(deviceId, message);
    }
    try {
      const current = this.opts.runRepo.getRun(runId);
      if (!current || current.status === "running" || current.status === "queued") {
        const adapter =
          this.deviceScreens.get(deviceId)?.device ?? this.opts.gateway.getSlot(deviceId)?.adapter;
        const hasFailureSnapshot =
          !isConnErr && adapter
            ? await this.captureFailureSnapshotIfNeeded({
                runId,
                deviceId,
                device: adapter,
                errorMessage: `Uncaught runtime error: ${message}`,
              }).catch(() => false)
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
      this.abortPendingInterventionForRun(runId, "Run finished");
      this.runRecentActions.delete(runId);
      this.activeRuns.delete(runId);
      this.opts.onDeviceStateChange?.(deviceId);
      this.drainDeviceQueue(deviceId);
    }
  }

  /**
   * 启动独立于步骤边界的租约续期定时器。
   *
   * 此前只在每个步骤前后各续期一次，单步耗时超过 TTL（脚本 `timeoutMs` 最长可达 1 小时）
   * 时租约会静默过期并被其它任务抢占，导致两个任务并发驱动同一台设备。
   * 续期失败时立即中止当前任务。
   */
  private startLeaseHeartbeat(
    deviceId: string,
    leaseToken: string,
    control: RunControl,
    onLost: () => void,
  ): () => void {
    let stopped = false;
    const intervalMs = Math.max(
      1,
      Math.floor(this.opts.leaseHeartbeatIntervalMs ?? LEASE_HEARTBEAT_INTERVAL_MS),
    );
    const timer = setInterval(() => {
      if (stopped) {
        return;
      }
      const alive = this.opts.leaseRepo.heartbeat(deviceId, leaseToken, LEASE_TTL_MS);
      if (!alive) {
        stopped = true;
        clearInterval(timer);
        onLost();
        control.stop("Device lease lost; run aborted", "lease-lost");
      }
    }, intervalMs);
    timer.unref?.();

    return () => {
      if (stopped) {
        return;
      }
      stopped = true;
      clearInterval(timer);
    };
  }

  /**
   * 从活动 ID 列表推导运行关联的脚本维度。
   * 仅当所有步骤指向同一个脚本时才归因；跨多脚本的队列保持未归因。
   */
  private deriveScriptAttribution(activityIds: ReadonlyArray<string>): {
    scriptId?: string;
    entryId?: string;
  } {
    const scriptIds = new Set<string>();
    const entryIds = new Set<string>();
    for (const id of activityIds) {
      const target = parseScriptTargetId(id);
      if (!target) {
        continue;
      }
      scriptIds.add(target.scriptId);
      if (target.entryId) {
        entryIds.add(target.entryId);
      }
    }
    if (scriptIds.size !== 1) {
      return {};
    }
    const [scriptId] = [...scriptIds];
    return {
      scriptId,
      entryId: entryIds.size === 1 ? [...entryIds][0] : undefined,
    };
  }

  private assertScriptPlatformSupported(
    devicePlatform: DevicePlatform,
    resolved: { displayName: string; platforms?: ScriptPlatform[] },
  ): void {
    if (
      resolved.platforms &&
      resolved.platforms.length > 0 &&
      !resolved.platforms.includes(devicePlatform)
    ) {
      throw new ValidationError(
        `Script "${resolved.displayName}" only supports [${resolved.platforms.join(", ")}], but device platform is ${devicePlatform}`,
      );
    }
  }

  private resolveAndroidPlatformAdapter(): AndroidPlatformAdapter | undefined {
    if (this.opts.platformAdapter instanceof AndroidPlatformAdapter) {
      return this.opts.platformAdapter;
    }
    if (
      this.opts.platformAdapter instanceof CompositePlatformAdapter &&
      this.opts.platformAdapter.android instanceof AndroidPlatformAdapter
    ) {
      return this.opts.platformAdapter.android;
    }
    return undefined;
  }

  private async ensureDeviceUnlocked(
    rec: DeviceRecord,
    adapter: DeviceAdapter,
    trace: TraceLoggerContract,
    opts?: { context?: string },
  ): Promise<{ wasLocked: boolean; unlocked: boolean }> {
    const cfg = this.opts.configRepo.getConfig();
    if (adapter instanceof SwiptIOSDevice) {
      if (cfg.iosCast.autoUnlock === false) {
        return { wasLocked: false, unlocked: true };
      }
      // 真实任务接管设备时解除“手动锁屏保持”，允许任务自动解锁继续执行
      adapter.setManualLocked(false);
      const res = await adapter.ensureUnlocked();
      if (res.wasLocked && res.unlocked) {
        trace.act("Auto-unlocked iPhone", opts?.context ?? "Device lock screen detected");
      } else if (res.wasLocked && !res.unlocked) {
        trace.warn(res.error ?? "iPhone is still locked; enable Auto Unlock in the Swipt App");
      }
      return { wasLocked: res.wasLocked, unlocked: res.unlocked };
    }

    if (rec.platform === "android" && cfg.scrcpy.autoUnlock !== false) {
      const androidAdapter = this.resolveAndroidPlatformAdapter();
      if (!androidAdapter) {
        return { wasLocked: false, unlocked: true };
      }
      const power = await androidAdapter.readPowerState(rec.transportAddr).catch(() => null);
      if (
        !power?.rawOk ||
        !power.isAwake ||
        power.screenOn === false ||
        power.isKeyguardShowing === true
      ) {
        await androidAdapter.wakeupDevice(rec.transportAddr).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 500));
      }
      const unlockRes = await androidAdapter
        .unlockKeyguardIfNeeded(rec.transportAddr)
        .catch(() => ({ wasLocked: false, unlocked: true }));
      if (unlockRes.wasLocked && unlockRes.unlocked) {
        trace.act("Auto-unlocked Android device", opts?.context ?? "Lock screen detected");
      } else if (unlockRes.wasLocked && !unlockRes.unlocked) {
        trace.warn("Android auto-swipe did not unlock screen (PIN/passcode may be enabled)");
      }
      return unlockRes;
    }

    return { wasLocked: false, unlocked: true };
  }

  private async prepareDeviceForRun(
    rec: DeviceRecord,
    adapter: DeviceAdapter,
    trace: TraceLoggerContract,
  ): Promise<void> {
    await this.ensureDeviceUnlocked(rec, adapter, trace, {
      context: "Device lock screen detected before run start",
    });
  }

  private async finalizeDeviceAfterRun(
    deviceId: string,
    adapter: DeviceAdapter,
    trace: TraceLoggerContract,
  ): Promise<void> {
    if (this.hasQueuedRuns(deviceId)) {
      return;
    }
    const cfg = this.opts.configRepo.getConfig();
    if (
      adapter instanceof SwiptIOSDevice &&
      cfg.iosCast.autoLockAfterRun !== false &&
      !this.opts.leaseRepo.getOwner(deviceId)
    ) {
      if (this.opts.isDeviceCasting?.(deviceId)) {
        trace.note("Device is casting; skipping post-run auto-lock");
        return;
      }
      const locked = await adapter.lockIfNeeded().catch(() => false);
      if (locked) {
        trace.act("Auto-locked device after run", "iOS post-run auto-lock enabled");
      }
    }
  }

  private async resolveDeviceSession(input: SessionFactoryInput): Promise<AutomationSession> {
    if (this.opts.sessionFactory) {
      return await this.opts.sessionFactory(input);
    }

    const rec = this.opts.deviceRepo.getById(input.deviceId);
    if (!rec) {
      throw new ValidationError(`Unregistered device: ${input.deviceId}`);
    }

    const cfg = this.opts.configRepo.getConfig();
    let cached = this.deviceScreens.get(input.deviceId);
    const currentSlot = this.opts.gateway.getSlot(input.deviceId);
    // 缓存有效性必须同时满足「地址未变」与「仍是网关当前登记的 adapter 实例」：
    // POST /devices/:id/connect(forceReconnect) 或注销后重连会替换 slot.adapter，
    // 此时 transportAddr 往往不变，只比对地址会继续驱动已废弃的连接。
    if (
      cached &&
      (cached.transportAddr !== rec.transportAddr || currentSlot?.adapter !== cached.device)
    ) {
      cached = undefined;
    }
    if (!cached) {
      let slot = currentSlot;
      const ocrHost = rec.transportAddr.includes(":")
        ? (rec.transportAddr.split(":")[0] ?? "127.0.0.1")
        : rec.transportAddr;
      const ocrPlatform = rec.platform === "ios" ? "ios" : "android";
      const ocrMode = resolveOcrMode(cfg.ocr, ocrPlatform);
      const needsDeviceOcr = ocrMode === "device" && rec.platform === "android";

      if (!slot || slot.transportAddr !== rec.transportAddr) {
        let adapter: DeviceAdapter;
        try {
          adapter =
            this.opts.platformAdapter instanceof CompositePlatformAdapter
              ? await this.opts.platformAdapter.connect(
                  rec.deviceId,
                  rec.transportAddr,
                  rec.platform,
                )
              : await this.opts.platformAdapter.connect(rec.deviceId, rec.transportAddr);
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          this.opts.onDeviceConnectionError?.(input.deviceId, msg);
          throw error;
        }

        if (adapter instanceof SwiptIOSDevice) {
          adapter.setOcrEnabled(ocrMode === "device");
        }

        if (!input.skipOcrEnsure && needsDeviceOcr && this.opts.ocrManager) {
          const ocrManager = this.opts.ocrManager;
          try {
            await ocrManager.ensureRunning(rec.deviceId, rec.transportAddr);
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            input.trace.error(`On-device OCR startup recovery failed: ${msg}`);
            this.opts.onDeviceConnectionError?.(input.deviceId, msg);
            throw error;
          }
        }

        slot = this.opts.gateway.registerAdapter(adapter);
      } else {
        if (slot.adapter instanceof SwiptIOSDevice) {
          slot.adapter.setOcrEnabled(ocrMode === "device");
        }
        if (!input.skipOcrEnsure && needsDeviceOcr && this.opts.ocrManager) {
          try {
            await this.opts.ocrManager.ensureRunning(rec.deviceId, rec.transportAddr);
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            input.trace.error(`On-device OCR health-check recovery failed: ${msg}`);
            this.opts.onDeviceConnectionError?.(input.deviceId, msg);
            throw error;
          }
        }
      }

      const ocr = createOcrBackend({
        config: cfg.ocr,
        platform: ocrPlatform,
        host: ocrHost,
        deviceBackend:
          slot.adapter instanceof SwiptIOSDevice ? slot.adapter.ocrBackend() : undefined,
        onRestart:
          rec.platform === "android" && this.opts.ocrManager
            ? async () => {
                await this.opts.ocrManager?.restart(rec.deviceId, rec.transportAddr);
                return true;
              }
            : undefined,
      });
      const screen = new ScreenReader(slot.adapter, ocr);
      cached = { transportAddr: rec.transportAddr, device: slot.adapter, screen };
      this.deviceScreens.set(input.deviceId, cached);
    }

    try {
      await this.prepareDeviceForRun(rec, cached.device, input.trace);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.opts.onDeviceConnectionError?.(input.deviceId, msg);
      throw error;
    }
    this.opts.onDeviceConnectionOk?.(input.deviceId);

    return new AutomationSession({
      deviceId: input.deviceId,
      runId: input.runId,
      device: cached.device,
      screen: cached.screen,
      trace: input.trace,
      control: input.control,
      dryRun: input.dryRun,
      humanLike: new HumanLike({ enabled: true }),
      kv: {
        get: async () => undefined,
        set: async () => {},
        delete: async () => {},
      },
      notifyFn: async (evt) => {
        this.opts.eventBus.emit("notification:emit", {
          ...evt,
          deviceId: input.deviceId,
          runId: input.runId,
          ts: Date.now(),
        });
      },
    });
  }

  private resolveAndValidateScriptTarget(
    scriptId: string,
    entryId?: string,
  ): {
    script: NonNullable<ReturnType<ScriptRepository["getById"]>>;
    activeVersion: ReturnType<ScriptVersionRepository["getActive"]>;
    manifest?: ScriptManifest;
    entryExport?: string;
    paramsSchema?: ScriptManifest["params"];
    platforms?: ScriptPlatform[];
    taskKindIds?: string[];
    displayName: string;
  } {
    const script = this.opts.scriptRepo.getById(scriptId);
    if (!script) {
      throw new ValidationError(`Script not found: ${scriptId}`);
    }
    if (!script.enabled) {
      throw new ValidationError(`Script is disabled: ${scriptId}`);
    }
    const activeVersion = this.opts.scriptVersionRepo?.getActive(script.scriptId);
    let manifest: ScriptManifest | undefined;
    let entryExport: string | undefined;
    let paramsSchema: ScriptManifest["params"] | undefined;
    let platforms: ScriptPlatform[] | undefined;
    let taskKindIds: string[] | undefined;
    let displayName = script.name;

    if (activeVersion) {
      manifest = parseManifest(activeVersion.manifest);
      const resolved = resolveScriptEntry(manifest, entryId);
      platforms = resolved.platforms;
      const declaredKinds = resolved.entry?.taskKinds ?? manifest.taskKinds;
      if (declaredKinds && declaredKinds.length > 0) {
        taskKindIds = declaredKinds.map((k) => k.id);
      }
      if (resolved.entry) {
        const overrides = getScriptEntryEnabledMap(this.opts.kvRepo, script.scriptId);
        const entryEnabled =
          overrides[resolved.entry.id] !== undefined
            ? Boolean(overrides[resolved.entry.id])
            : (resolved.entry.defaultEnabled ?? true);
        if (!entryEnabled) {
          throw new ValidationError(
            `Script entry is disabled: ${script.scriptId}:${resolved.entry.id}`,
          );
        }
        entryExport = resolved.exportName;
        paramsSchema = resolved.paramsSchema;
        displayName = `${script.name} · ${resolved.entry.name}`;
      }
    } else if (entryId) {
      throw new ValidationError(
        `Script ${scriptId} has no multi-entry package version; cannot specify entryId=${entryId}`,
      );
    }

    return {
      script,
      activeVersion,
      manifest,
      entryExport,
      paramsSchema,
      platforms,
      taskKindIds,
      displayName,
    };
  }

  /**
   * 平台 dry-run 期间同步脚本声明的业务演练参数：
   * params 里声明了 boolean 类型的 `dryRun`、且调用方没有显式传值时置为 `true`。
   * 调用方显式传值优先。
   */
  private applyBusinessDryRunParam(
    paramsSchema: ScriptManifest["params"] | undefined,
    params: Record<string, unknown> | undefined,
    dryRun: boolean,
  ): Record<string, unknown> | undefined {
    if (!dryRun || params?.dryRun !== undefined) {
      return params;
    }
    const prop = paramsSchema?.properties?.dryRun;
    if (!prop || prop.type !== "boolean") {
      return params;
    }
    return { ...(params ?? {}), dryRun: true };
  }

  private persistScriptCooldownIfNeeded(input: {
    deviceId: string;
    scriptId: string;
    entryId?: string;
    output: unknown;
  }) {
    const outcome = extractCooldownOutcome(input.output);
    if (!outcome) {
      return null;
    }
    const activityId = formatScriptTargetId(input.scriptId, input.entryId);
    const previous = this.opts.patrolRepo.getEntry(input.deviceId, activityId);
    const saved = buildScriptPatrolEntry({
      deviceId: input.deviceId,
      activityId,
      outcome,
      previous,
    });
    this.opts.patrolRepo.saveEntry(saved);
    return { outcome, entry: saved };
  }

  private async executeScriptTargetInline(input: {
    deviceId: string;
    runId: string;
    scriptId: string;
    entryId?: string;
    session: AutomationSession;
    control: RunControl;
    trace: TraceLoggerContract;
    params?: Record<string, unknown>;
    timeoutMsOverride?: number;
  }): Promise<{
    ok: boolean;
    output?: unknown;
    error?: string;
    durationMs: number;
    claimed: boolean;
  }> {
    const resolved = this.resolveAndValidateScriptTarget(input.scriptId, input.entryId);
    const { script } = resolved;

    if (!this.opts.scriptDriver || !this.opts.scriptInstaller) {
      throw new Error(
        `L2 script sandbox driver is not initialized; cannot run script: ${script.scriptId}`,
      );
    }

    let ok = false;
    let output: unknown;
    let errorMsg: string | undefined;
    let durationMs = 0;

    let targetVersion = resolved.activeVersion;
    if (!targetVersion) {
      const manifest: ScriptManifest = {
        id: script.scriptId,
        name: script.name,
        version: script.version || "1.0.0",
        entry: "index.ts",
        permissions: script.manifest.permissions as ScriptManifest["permissions"],
        timeoutMs: script.manifest.timeoutMs ?? 30_000,
      };
      const zipBuf = createZipBuffer([
        { name: "manifest.json", content: JSON.stringify(manifest, null, 2) },
        { name: "index.ts", content: script.sourceCode },
      ]);
      const installed = await this.opts.scriptInstaller.installZip(zipBuf, {
        activate: true,
      });
      targetVersion = this.opts.scriptVersionRepo?.upsertVersion({
        scriptId: installed.id,
        version: installed.version,
        manifest: installed.manifest as unknown as Record<string, unknown>,
        installDir: installed.installDir,
        bundlePath: installed.bundlePath,
        packageSha256: installed.packageSha256,
        bundleSha256: installed.bundleSha256,
        isActive: true,
        installedAt: installed.installedAt,
      });
    }
    if (!targetVersion) {
      throw new Error(`Installed script version not found: ${script.scriptId}`);
    }
    const releaseRunningVersion = this.acquireRunningScriptVersion(
      script.scriptId,
      targetVersion.version,
    );
    try {
      const manifest = parseManifest(targetVersion.manifest);
      const entryResolved = resolveScriptEntry(manifest, input.entryId);
      const deviceRec = this.opts.deviceRepo.getById(input.deviceId);
      const registeredName =
        deviceRec?.name ?? this.opts.deviceRepo.getById(input.session.device.deviceId)?.name;
      const ensureUnlocked = deviceRec
        ? async () =>
            this.ensureDeviceUnlocked(deviceRec, input.session.device, input.trace, {
              context: "Device lock screen detected before/during run; auto-unlocked",
            })
        : undefined;
      if (ensureUnlocked) {
        await ensureUnlocked().catch(() => undefined);
      }
      // 每次运行都重新注入：adapter 可能因强制重连被替换，旧对象上的注入会失效。
      const runDevice = input.session.device;
      if (this.opts.textInput && isTextInputCapable(runDevice)) {
        runDevice.setTextInput((text) => {
          const input = this.opts.textInput;
          return input ? input(runDevice.deviceId, text) : Promise.resolve();
        });
      }
      // 优先使用安装器按磁盘实际位置派生的路径；DB 中记录的是安装时的绝对路径，
      // 可能与实际位置不一致。
      let onDisk: Awaited<ReturnType<ScriptInstaller["getVersion"]>> = null;
      try {
        onDisk = await this.opts.scriptInstaller.getVersion(script.scriptId, targetVersion.version);
      } catch {
        onDisk = null;
      }
      const scriptDir = onDisk?.installDir ?? targetVersion.installDir;
      const bundlePath = onDisk?.bundlePath ?? targetVersion.bundlePath;

      const appCfg = this.opts.configRepo.getConfig();
      const gatewayLimits = appCfg.scriptGateway;
      const watchdogCfg = appCfg.watchdog;
      // 装配层按运行模式向各副作用边界（设备 / KV / 通知）注入 runMode。
      const runMode: RunMode = input.session.dryRun ? "dryRun" : "live";
      const gateway = new CapabilityGateway({
        manifest: manifest,
        device: new SessionDeviceHandle(
          input.session,
          input.session.device,
          input.session.screen,
          registeredName,
          ensureUnlocked,
          undefined,
          watchdogCfg
            ? {
                ...watchdogCfg,
                onStop: (reason) => input.control.stop(reason),
              }
            : undefined,
          (evt) => {
            this.recordRunAction(input.runId, evt);
            this.opts.eventBus.emit("device:action", evt);
          },
        ),
        store: this.opts.kvRepo
          ? new KvStoreHandle(this.opts.kvRepo, script.scriptId, runMode)
          : undefined,
        notify: new SessionNotifyHandle(input.session, runMode),
        human: {
          waitForHuman: (message, options) =>
            this.requestHumanIntervention({
              runId: input.runId,
              deviceId: input.deviceId,
              message,
              options,
              signal: input.control.signal,
              trace: input.trace,
            }),
        },
        logger: new SessionLogHandle(input.session, {
          scriptId: script.scriptId,
          entryId: entryResolved.entry?.id ?? input.entryId,
        }),
        signal: input.control.signal,
        rateLimit: {
          maxCallsPerSecond: gatewayLimits.maxCallsPerSecond,
          maxCallsTotal: gatewayLimits.maxCallsTotal,
        },
        maxLogEntries: gatewayLimits.maxLogEntries,
        scriptDir,
        iconDetector: this.opts.iconDetector,
      });
      const runParams = this.applyBusinessDryRunParam(
        entryResolved.paramsSchema,
        input.params,
        input.session.dryRun,
      );
      const effectiveTimeoutMs =
        input.timeoutMsOverride && input.timeoutMsOverride > 0
          ? input.timeoutMsOverride
          : manifest.timeoutMs;
      const res = await this.opts.scriptDriver.run({
        manifest: manifest,
        scriptDir,
        bundlePath,
        entryExport: entryResolved.exportName,
        paramsSchema: entryResolved.paramsSchema,
        params: runParams,
        timeoutMs: effectiveTimeoutMs,
        signal: input.control.signal,
        gateway,
        runInfo: {
          runId: input.runId,
          entryId: entryResolved.entry?.id ?? input.entryId,
          dryRun: input.session.dryRun,
          startedAt: Date.now(),
        },
      });
      ok = res.ok;
      output = res.output;
      errorMsg = res.error;
      durationMs = res.durationMs;

      let claimed = false;
      if (ok) {
        // dry-run 只展示脚本返回的 claimed / nextRunAt，不写巡检冷却状态。
        const persisted = input.session.dryRun
          ? null
          : this.persistScriptCooldownIfNeeded({
              deviceId: input.deviceId,
              scriptId: script.scriptId,
              entryId: input.entryId,
              output,
            });
        claimed = persisted?.outcome.claimed ?? false;
        input.trace.note(`Script ${resolved.displayName} completed (${durationMs}ms)`, {
          output,
          dryRun: input.session.dryRun || undefined,
          cooldownNextRunAt: persisted?.entry.nextRunAt,
        });
      } else if (input.control.stoppedByUser) {
        input.trace.note(`Script ${resolved.displayName} stopped by user (${durationMs}ms)`);
      } else {
        input.trace.error(`Script ${resolved.displayName} failed: ${errorMsg ?? "Unknown error"}`);
      }

      return { ok, output, error: errorMsg, durationMs, claimed };
    } finally {
      releaseRunningVersion();
    }
  }

  private supportsPlatform(
    platforms: ScriptPlatform[] | undefined,
    devicePlatform?: DevicePlatform,
  ): boolean {
    if (!devicePlatform || !platforms || platforms.length === 0) {
      return true;
    }
    return platforms.includes(devicePlatform);
  }

  private collectEnabledPatrolScriptIds(
    devicePlatform?: DevicePlatform,
    deviceId?: string,
  ): string[] {
    const ids: string[] = [];
    for (const script of this.opts.scriptRepo.list()) {
      if (!script.enabled) {
        continue;
      }
      if (deviceId) {
        const boundDevices = getScriptTargetDevices(this.opts.kvRepo, script.scriptId);
        if (boundDevices.length > 0 && !boundDevices.includes(deviceId)) {
          continue;
        }
      }
      const activeVer = this.opts.scriptVersionRepo?.getActive(script.scriptId);
      if (!activeVer) {
        continue;
      }
      const manifest = activeVer.manifest as Partial<ScriptManifest>;
      if (Array.isArray(manifest.entries) && manifest.entries.length > 0) {
        const merged = mergeScriptEntriesState(
          manifest,
          getScriptEntryEnabledMap(this.opts.kvRepo, script.scriptId),
        );
        for (const entry of merged) {
          const mode = entry.triggerMode ?? manifest.triggerMode;
          const entryPlatforms = entry.platforms ?? manifest.platforms;
          if (
            entry.enabled &&
            (mode === "cooldown" || mode === "hybrid") &&
            this.supportsPlatform(entryPlatforms, devicePlatform)
          ) {
            ids.push(formatScriptTargetId(script.scriptId, entry.id));
          }
        }
      } else if (
        (manifest.triggerMode === "cooldown" || manifest.triggerMode === "hybrid") &&
        this.supportsPlatform(manifest.platforms, devicePlatform)
      ) {
        ids.push(formatScriptTargetId(script.scriptId));
      }
    }
    return ids;
  }

  private collectDefaultQueueSteps(devicePlatform: DevicePlatform): PipelineStep[] {
    const steps: PipelineStep[] = [];
    for (const script of this.opts.scriptRepo.list()) {
      if (!script.enabled) {
        continue;
      }
      const activeVer = this.opts.scriptVersionRepo?.getActive(script.scriptId);
      if (!activeVer) {
        continue;
      }
      const manifest = activeVer.manifest as Partial<ScriptManifest>;
      if (Array.isArray(manifest.entries) && manifest.entries.length > 0) {
        const merged = mergeScriptEntriesState(
          manifest,
          getScriptEntryEnabledMap(this.opts.kvRepo, script.scriptId),
        );
        for (const entry of merged) {
          const entryPlatforms = entry.platforms ?? manifest.platforms;
          if (
            entry.enabled &&
            entry.defaultInQueue &&
            this.supportsPlatform(entryPlatforms, devicePlatform)
          ) {
            steps.push({
              activityId: formatScriptTargetId(script.scriptId, entry.id),
              label: `${script.name} · ${entry.name}`,
            });
          }
        }
      } else if (
        (manifest.triggerMode === "queue" || manifest.triggerMode === "hybrid") &&
        this.supportsPlatform(manifest.platforms, devicePlatform)
      ) {
        steps.push({
          activityId: formatScriptTargetId(script.scriptId),
          label: script.name,
        });
      }
    }
    return steps;
  }

  /**
   * 汇总指定设备当前到期的后台巡检目标：
   * - 严格按脚本显式勾选的「后台自动巡检设备（`targetDevices`）」生效；
   * - 未勾选任何设备的脚本不会触发后台自动巡检（即使该设备历史上手动运行过并留下冷却记录），
   *   避免测试跑过一次的旧设备或离线设备被后台反复唤醒。
   */
  listDuePatrolTargetsForDevice(deviceId: string, nowMs = Date.now()): string[] {
    const dev = this.opts.deviceRepo.getById(deviceId);
    if (!dev || !dev.enabled) {
      return [];
    }
    const candidates = new Set<string>(this.collectEnabledPatrolScriptIds(dev.platform, deviceId));

    const dueIds: string[] = [];
    for (const targetId of candidates) {
      const parsed = parseScriptTargetId(targetId);
      const boundDevices = parsed ? getScriptTargetDevices(this.opts.kvRepo, parsed.scriptId) : [];
      if (boundDevices.length === 0 || !boundDevices.includes(deviceId)) {
        continue;
      }
      const existing = this.opts.patrolRepo.getEntry(deviceId, targetId);
      if ((existing?.nextRunAt ?? 0) <= nowMs) {
        dueIds.push(targetId);
      }
    }
    return dueIds;
  }

  async startQueueRun(input: {
    deviceId: string;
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
  }): Promise<ActiveRunSummary> {
    const deviceRec = this.getDeviceOrThrow(input.deviceId);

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
      steps = this.collectDefaultQueueSteps(deviceRec.platform);
    }
    if (steps.length === 0) {
      throw new ValidationError(
        "No runnable default queue scripts on this device; select scripts or add them to the queue first",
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
      const resolved = this.resolveAndValidateScriptTarget(
        scriptTarget.scriptId,
        scriptTarget.entryId,
      );
      this.assertScriptPlatformSupported(deviceRec.platform, resolved);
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
        : `Task queue (${plannedSteps.length} item(s))`);
    const runId = `run-${Date.now()}-${randomUUID().slice(0, 6)}`;
    const initialLiveSteps: LiveStepProgress[] = plannedSteps.map((s, idx) => ({
      index: idx + 1,
      activityId: s.activityId,
      label: stepLabels.get(s.activityId) ?? s.label ?? s.activityId,
      status: "pending",
      completedCount: 0,
    }));
    const attribution = this.deriveScriptAttribution(plannedSteps.map((s) => s.activityId));

    return this.submitOrEnqueueRun({
      runId,
      deviceId: input.deviceId,
      runKind: "queue",
      label,
      dryRun,
      steps: initialLiveSteps,
      scriptId: attribution.scriptId,
      entryId: attribution.entryId,
      busyPolicy: input.busyPolicy ?? "queue",
      launch: (startedAt) => {
        const control = new RunControl();
        const trace = new TraceLogger({
          runId,
          deviceId: input.deviceId,
          runRepo: this.opts.runRepo,
          eventBus: this.opts.eventBus,
        });
        const handle: ActiveRunHandle = {
          runId,
          deviceId: input.deviceId,
          runKind: "queue",
          label,
          dryRun,
          startedAt,
          status: "running",
          currentStepIndex: 0,
          steps: initialLiveSteps,
          scriptId: attribution.scriptId,
          entryId: attribution.entryId,
          control,
          promise: Promise.resolve(),
        };
        this.activeRuns.set(runId, handle);

        handle.promise = (async () => {
          const lease = this.opts.leaseRepo.tryAcquire({
            deviceId: input.deviceId,
            ownerLabel: label,
            ttlMs: LEASE_TTL_MS,
          });
          if (!lease.acquired || !lease.lease) {
            this.failRunBeforeExecution(runId, input.deviceId, "Failed to acquire device lease");
            return;
          }

          let leaseLost = false;
          const stopHeartbeat = this.startLeaseHeartbeat(
            input.deviceId,
            lease.lease.leaseToken,
            control,
            () => {
              leaseLost = true;
            },
          );

          this.opts.onDeviceStateChange?.(input.deviceId);
          let completedCount = 0;
          let failedCount = 0;
          const errors: string[] = [];
          let prebuiltSession: AutomationSession | undefined;
          if (orderPlan.note) {
            trace.note(orderPlan.note);
          }

          try {
            prebuiltSession = await this.resolveDeviceSession({
              deviceId: input.deviceId,
              runId,
              activityId: plannedSteps[0]?.activityId ?? "",
              dryRun,
              trace,
              control,
            });

            for (let idx = 0; idx < plannedSteps.length; idx++) {
              const step = plannedSteps[idx];
              if (!step) {
                continue;
              }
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
                idx === 0
                  ? prebuiltSession
                  : new AutomationSession({
                      deviceId: input.deviceId,
                      runId,
                      device: prebuiltSession.device,
                      screen: prebuiltSession.screen,
                      trace,
                      control,
                      dryRun,
                      humanLike: prebuiltSession.humanLike,
                      kv: prebuiltSession.kv,
                    });

              const timeoutMsOverride =
                input.taskTimeoutSeconds && input.taskTimeoutSeconds > 0
                  ? Math.floor(input.taskTimeoutSeconds * 1000)
                  : undefined;
              const maxRetries = Math.max(0, Math.min(10, Math.floor(input.retryLimit ?? 0)));
              const retryDelayMs = Math.max(0, Math.floor((input.retryDelaySeconds ?? 0) * 1000));

              const stepStart = Date.now();
              let stepSucceeded = false;
              let lastError: string | undefined;
              for (let attempt = 0; attempt <= maxRetries; attempt++) {
                if (attempt > 0) {
                  if (control.shouldStop) {
                    break;
                  }
                  if (retryDelayMs > 0) {
                    await new Promise<void>((resolve) => {
                      const timer = setTimeout(() => {
                        control.signal.removeEventListener("abort", onAbort);
                        resolve();
                      }, retryDelayMs);
                      const onAbort = () => {
                        clearTimeout(timer);
                        resolve();
                      };
                      control.signal.addEventListener("abort", onAbort, { once: true });
                    });
                    if (control.shouldStop) {
                      break;
                    }
                  }
                }
                try {
                  const stepRes = await this.executeScriptTargetInline({
                    deviceId: input.deviceId,
                    runId,
                    scriptId: scriptTarget.scriptId,
                    entryId: scriptTarget.entryId,
                    session: stepSession,
                    control,
                    trace,
                    params: step.params,
                    timeoutMsOverride,
                  });
                  if (stepRes.ok) {
                    stepSucceeded = true;
                    lastError = undefined;
                    break;
                  }
                  lastError = stepRes.error ?? "Script execution failed";
                } catch (error) {
                  lastError = error instanceof Error ? error.message : String(error);
                }
                if (control.shouldStop || control.stoppedByUser) {
                  break;
                }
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
                  deviceId: input.deviceId,
                  runId,
                  dedupKey: `run.failed:${step.activityId}:${input.deviceId}`,
                  metadata: {
                    eventType: "run.failed",
                    scriptId: scriptTarget.scriptId,
                    entryId: scriptTarget.entryId,
                  },
                  ts: Date.now(),
                });
              }
            }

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
              status === "failed" && !dryRun && !control.stoppedByUser && prebuiltSession
                ? await this.captureFailureSnapshotIfNeeded({
                    runId,
                    deviceId: input.deviceId,
                    device: prebuiltSession.device,
                    errorMessage: reason,
                  })
                : false;
            this.opts.runRepo.finishRun(runId, status, {
              completedCount,
              failedCount,
              reason,
              errors,
              steps: initialLiveSteps,
              ...(hasFailureSnapshot ? { hasFailureSnapshot: true } : {}),
            });
            this.opts.eventBus.emit("run:updated", {
              runId,
              deviceId: input.deviceId,
              status,
            });
          } finally {
            stopHeartbeat();
            this.opts.leaseRepo.release(input.deviceId, lease.lease.leaseToken);
            if (prebuiltSession) {
              await this.finalizeDeviceAfterRun(input.deviceId, prebuiltSession.device, trace);
            }
            this.abortPendingInterventionForRun(runId, "Run finished");
            this.runRecentActions.delete(runId);
            this.activeRuns.delete(runId);
            this.opts.onDeviceStateChange?.(input.deviceId);
            this.drainDeviceQueue(input.deviceId);
          }
        })().catch((error) => this.onRunCrash(runId, input.deviceId, error));

        return handle;
      },
    });
  }

  async startPatrolRun(input: {
    deviceId: string;
    activityIds?: string[];
    dryRun?: boolean;
    busyPolicy?: BusyPolicy;
  }): Promise<ActiveRunSummary> {
    const deviceRec = this.getDeviceOrThrow(input.deviceId);

    const targetIds =
      input.activityIds && input.activityIds.length > 0
        ? input.activityIds
        : this.collectEnabledPatrolScriptIds(deviceRec.platform, input.deviceId);

    if (targetIds.length === 0) {
      throw new ValidationError(
        "No runnable patrol scripts on this device; install and enable a cooldown or hybrid script first",
      );
    }

    const targetLabels = new Map<string, string>();
    for (const id of targetIds) {
      const scriptTarget = parseScriptTargetId(id);
      if (!scriptTarget) {
        throw new ValidationError(`Unknown patrol script: ${id}`);
      }
      const resolved = this.resolveAndValidateScriptTarget(
        scriptTarget.scriptId,
        scriptTarget.entryId,
      );
      this.assertScriptPlatformSupported(deviceRec.platform, resolved);
      targetLabels.set(id, resolved.displayName);
    }

    const dryRun = input.dryRun ?? false;
    const label = `Patrol (${targetIds.length} item(s))`;
    const runId = `patrol-${Date.now()}-${randomUUID().slice(0, 6)}`;
    const patrolLiveSteps: LiveStepProgress[] = targetIds.map((id, idx) => ({
      index: idx + 1,
      activityId: id,
      label: targetLabels.get(id) ?? id,
      status: "pending",
      completedCount: 0,
    }));
    const patrolAttribution = this.deriveScriptAttribution(targetIds);

    return this.submitOrEnqueueRun({
      runId,
      deviceId: input.deviceId,
      runKind: "patrol",
      label,
      dryRun,
      steps: patrolLiveSteps,
      scriptId: patrolAttribution.scriptId,
      entryId: patrolAttribution.entryId,
      busyPolicy: input.busyPolicy ?? "queue",
      launch: (startedAt) => {
        const control = new RunControl();
        const trace = new TraceLogger({
          runId,
          deviceId: input.deviceId,
          runRepo: this.opts.runRepo,
          eventBus: this.opts.eventBus,
        });
        const handle: ActiveRunHandle = {
          runId,
          deviceId: input.deviceId,
          runKind: "patrol",
          label,
          dryRun,
          startedAt,
          status: "running",
          currentStepIndex: 0,
          steps: patrolLiveSteps,
          scriptId: patrolAttribution.scriptId,
          entryId: patrolAttribution.entryId,
          control,
          promise: Promise.resolve(),
        };
        this.activeRuns.set(runId, handle);

        handle.promise = (async () => {
          const lease = this.opts.leaseRepo.tryAcquire({
            deviceId: input.deviceId,
            ownerLabel: label,
            ttlMs: LEASE_TTL_MS,
          });
          if (!lease.acquired || !lease.lease) {
            this.failRunBeforeExecution(runId, input.deviceId, "Failed to acquire device lease");
            return;
          }

          let leaseLost = false;
          const stopHeartbeat = this.startLeaseHeartbeat(
            input.deviceId,
            lease.lease.leaseToken,
            control,
            () => {
              leaseLost = true;
            },
          );

          this.opts.onDeviceStateChange?.(input.deviceId);
          let claimedCount = 0;
          const errors: string[] = [];
          let prebuiltSession: AutomationSession | undefined;
          try {
            prebuiltSession = await this.resolveDeviceSession({
              deviceId: input.deviceId,
              runId,
              activityId: targetIds[0] ?? "",
              dryRun,
              trace,
              control,
            });

            for (let idx = 0; idx < targetIds.length; idx++) {
              const id = targetIds[idx];
              if (!id || control.shouldStop) {
                break;
              }
              handle.currentStepIndex = idx;
              const liveStep = patrolLiveSteps[idx];
              const stepStart = Date.now();
              if (liveStep) {
                liveStep.status = "running";
              }
              const scriptTarget = parseScriptTargetId(id);
              try {
                if (scriptTarget) {
                  const res = await this.executeScriptTargetInline({
                    deviceId: input.deviceId,
                    runId,
                    scriptId: scriptTarget.scriptId,
                    entryId: scriptTarget.entryId,
                    session: prebuiltSession,
                    control,
                    trace,
                  });
                  if (res.claimed) {
                    claimedCount += 1;
                  }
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
            const status = leaseLost
              ? "failed"
              : control.shouldStop
                ? "stopped"
                : errors.length > 0
                  ? "failed"
                  : "success";
            const hasFailureSnapshot =
              status === "failed" && !dryRun && !control.stoppedByUser && prebuiltSession
                ? await this.captureFailureSnapshotIfNeeded({
                    runId,
                    deviceId: input.deviceId,
                    device: prebuiltSession.device,
                    errorMessage:
                      errors[0] ?? (leaseLost ? "Device lease lost; run aborted" : undefined),
                  })
                : false;
            this.opts.runRepo.finishRun(runId, status, {
              claimedCount,
              checkedCount: targetIds.length,
              reason: leaseLost ? "Device lease lost; run aborted" : undefined,
              errors,
              steps: patrolLiveSteps,
              ...(hasFailureSnapshot ? { hasFailureSnapshot: true } : {}),
            });
            this.opts.eventBus.emit("run:updated", {
              runId,
              deviceId: input.deviceId,
              status,
            });
          } finally {
            stopHeartbeat();
            this.opts.leaseRepo.release(input.deviceId, lease.lease.leaseToken);
            if (prebuiltSession) {
              await this.finalizeDeviceAfterRun(input.deviceId, prebuiltSession.device, trace);
            }
            this.abortPendingInterventionForRun(runId, "Run finished");
            this.runRecentActions.delete(runId);
            this.activeRuns.delete(runId);
            this.opts.onDeviceStateChange?.(input.deviceId);
            this.drainDeviceQueue(input.deviceId);
          }
        })().catch((error) => this.onRunCrash(runId, input.deviceId, error));

        return handle;
      },
    });
  }

  async startScriptRun(input: {
    deviceId: string;
    scriptId: string;
    entryId?: string;
    dryRun?: boolean;
    params?: Record<string, unknown>;
    busyPolicy?: BusyPolicy;
  }): Promise<ActiveRunSummary> {
    const deviceRec = this.getDeviceOrThrow(input.deviceId);
    const resolved = this.resolveAndValidateScriptTarget(input.scriptId, input.entryId);
    this.assertScriptPlatformSupported(deviceRec.platform, resolved);
    const { script, activeVersion } = resolved;

    const dryRun = input.dryRun ?? false;
    const label = `Script: ${resolved.displayName}`;
    const runId = `script-${Date.now()}-${randomUUID().slice(0, 6)}`;

    const useL2Sandbox =
      Boolean(activeVersion) ||
      script.runtime === "L2-subprocess" ||
      script.sourceCode.includes("@pilot/script-sdk") ||
      script.sourceCode.includes("defineScript");

    const activePerms =
      (activeVersion?.manifest.permissions as string[] | undefined) ?? script.manifest.permissions;
    const needsOcr = activePerms.includes("ocr.read");

    const scriptStep: LiveStepProgress = {
      index: 1,
      activityId: formatScriptTargetId(script.scriptId, input.entryId),
      label: resolved.displayName,
      status: "pending",
      completedCount: 0,
    };

    return this.submitOrEnqueueRun({
      runId,
      deviceId: input.deviceId,
      runKind: "script",
      label,
      dryRun,
      steps: [scriptStep],
      scriptId: script.scriptId,
      entryId: input.entryId,
      busyPolicy: input.busyPolicy ?? "queue",
      launch: (startedAt) => {
        const control = new RunControl();
        const trace = new TraceLogger({
          runId,
          deviceId: input.deviceId,
          runRepo: this.opts.runRepo,
          eventBus: this.opts.eventBus,
        });
        scriptStep.status = "running";
        const handle: ActiveRunHandle = {
          runId,
          deviceId: input.deviceId,
          runKind: "script",
          label,
          dryRun,
          startedAt,
          status: "running",
          currentStepIndex: 0,
          steps: [scriptStep],
          control,
          promise: Promise.resolve(),
          scriptId: script.scriptId,
          entryId: input.entryId,
        };
        this.activeRuns.set(runId, handle);

        handle.promise = (async () => {
          const lease = this.opts.leaseRepo.tryAcquire({
            deviceId: input.deviceId,
            ownerLabel: label,
            ttlMs: LEASE_TTL_MS,
          });
          if (!lease.acquired || !lease.lease) {
            this.failRunBeforeExecution(runId, input.deviceId, "Failed to acquire device lease");
            return;
          }

          let leaseLost = false;
          const stopHeartbeat = this.startLeaseHeartbeat(
            input.deviceId,
            lease.lease.leaseToken,
            control,
            () => {
              leaseLost = true;
            },
          );

          this.opts.onDeviceStateChange?.(input.deviceId);
          let session: AutomationSession | undefined;
          try {
            session = await this.resolveDeviceSession({
              deviceId: input.deviceId,
              runId,
              activityId: formatScriptTargetId(script.scriptId, input.entryId),
              dryRun,
              skipOcrEnsure: useL2Sandbox && !needsOcr,
              trace,
              control,
            });

            const res = await this.executeScriptTargetInline({
              deviceId: input.deviceId,
              runId,
              scriptId: script.scriptId,
              entryId: input.entryId,
              session,
              control,
              trace,
              params: input.params,
            });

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
            // 用户主动取消属于预期行为：不记失败错误，也不发失败告警。
            scriptStep.error = stoppedByUser ? undefined : res.error;
            if (!res.ok && !stoppedByUser) {
              this.opts.eventBus.emit("notification:emit", {
                title: `Script failed: ${resolved.displayName}`,
                body: res.error ?? "Unknown error",
                severity: "error",
                deviceId: input.deviceId,
                runId,
                dedupKey: `run.failed:${formatScriptTargetId(script.scriptId, input.entryId)}:${input.deviceId}`,
                metadata: {
                  eventType: "run.failed",
                  scriptId: script.scriptId,
                  entryId: input.entryId,
                },
                ts: Date.now(),
              });
            }
            const hasFailureSnapshot =
              status === "failed" && !dryRun && !stoppedByUser && session
                ? await this.captureFailureSnapshotIfNeeded({
                    runId,
                    deviceId: input.deviceId,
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
              ...(hasFailureSnapshot ? { hasFailureSnapshot: true } : {}),
            });
            this.opts.eventBus.emit("run:updated", {
              runId,
              deviceId: input.deviceId,
              status,
            });
          } finally {
            stopHeartbeat();
            this.opts.leaseRepo.release(input.deviceId, lease.lease.leaseToken);
            if (session) {
              await this.finalizeDeviceAfterRun(input.deviceId, session.device, trace);
            }
            this.abortPendingInterventionForRun(runId, "Run finished");
            this.runRecentActions.delete(runId);
            this.activeRuns.delete(runId);
            this.opts.onDeviceStateChange?.(input.deviceId);
            this.drainDeviceQueue(input.deviceId);
          }
        })().catch((error) => this.onRunCrash(runId, input.deviceId, error));

        return handle;
      },
    });
  }

  /**
   * IDE 分屏联调：在 L2 沙箱中即时编译并试跑一段选中代码片段，
   * 复用设备会话、租约锁、实时手势轨迹广播（device:action），但不污染任务历史表。
   */
  async runSnippetEval(input: {
    deviceId: string;
    code: string;
    language?: "ts" | "js";
    scriptId?: string;
    permissions?: ScriptPermission[];
    timeoutMs?: number;
    dryRun?: boolean;
    params?: Record<string, unknown>;
  }): Promise<{
    ok: boolean;
    output?: unknown;
    error?: string;
    errorCode?: string;
    durationMs: number;
    logs: Array<{
      ts: number;
      level: string;
      message: string;
      reason?: string;
      meta?: Record<string, unknown>;
    }>;
  }> {
    const deviceRec = this.getDeviceOrThrow(input.deviceId);
    if (!this.opts.scriptDriver) {
      throw new ValidationError("L2 script sandbox driver is not initialized; cannot run snippet");
    }
    const busyState = this.isDeviceBusy(input.deviceId);
    if (busyState.busy) {
      throw new ValidationError(
        `Device ${deviceRec.name} is busy (${busyState.ownerLabel ?? "running"}); try running the snippet later`,
      );
    }

    const timeoutMs = Math.max(
      1_000,
      Math.min(60_000, Math.floor(input.timeoutMs ?? 20_000) || 20_000),
    );
    const allowedPermSet = new Set<string>(ALL_SCRIPT_PERMISSIONS);
    let permissions: ScriptPermission[] = (input.permissions ?? []).filter((p) =>
      allowedPermSet.has(p),
    );
    const scriptRecord = input.scriptId ? this.opts.scriptRepo.getById(input.scriptId) : undefined;
    if (permissions.length === 0) {
      permissions = scriptRecord?.manifest.permissions
        ? (scriptRecord.manifest.permissions.filter((p) =>
            allowedPermSet.has(p),
          ) as ScriptPermission[])
        : ["device.read", "ocr.read", "device.input"];
    }

    const lease = this.opts.leaseRepo.tryAcquire({
      deviceId: input.deviceId,
      ownerLabel: "IDE snippet run",
      ttlMs: Math.min(LEASE_TTL_MS, timeoutMs + 15_000),
    });
    if (!lease.acquired || !lease.lease) {
      throw new ValidationError("Failed to acquire device lease; please retry later");
    }

    const logs: Array<{
      ts: number;
      level: string;
      message: string;
      reason?: string;
      meta?: Record<string, unknown>;
    }> = [];
    const pushLog = (
      level: string,
      message: string,
      meta?: Record<string, unknown>,
      reason?: string,
    ) => {
      if (logs.length >= 200) return;
      logs.push({
        ts: Date.now(),
        level,
        message,
        ...(reason ? { reason } : {}),
        ...(meta ? { meta } : {}),
      });
    };

    const memTrace: TraceLoggerContract = {
      note: (msg, meta) => pushLog("info", msg, meta),
      act: (msg, reason, meta) => pushLog("act", msg, meta, reason),
      decide: (msg, reason, meta) => pushLog("decide", msg, meta, reason),
      block: (_phase, title, next, detail) => pushLog("block", title, detail, next),
      warn: (msg, meta) => pushLog("warn", msg, meta),
      error: (msg, meta) => pushLog("error", msg, meta),
    };

    const evalDir = await fsp.mkdtemp(path.join(os.tmpdir(), "pilot-eval-"));
    const evalRunId = `eval-${Date.now()}-${randomUUID().slice(0, 6)}`;
    const control = new RunControl();

    try {
      // 如果关联了已安装脚本，把图片等静态资产复制到临时沙箱目录以支持 findImage()
      if (input.scriptId && this.opts.scriptVersionRepo) {
        const activeVer = this.opts.scriptVersionRepo.getActive(input.scriptId);
        if (activeVer) {
          let assetDir = activeVer.installDir;
          try {
            const onDisk = await this.opts.scriptInstaller?.getVersion(
              input.scriptId,
              activeVer.version,
            );
            if (onDisk?.installDir) assetDir = onDisk.installDir;
          } catch {
            // ignore
          }
          if (fs.existsSync(assetDir)) {
            const skipNames = new Set([
              "bundle.mjs",
              "manifest.json",
              ".pilot-install.json",
              "node_modules",
              "__eval_entry.ts",
              "__eval_entry.js",
            ]);
            const copyAssets = async (srcDir: string, dstDir: string) => {
              const entries = await fsp.readdir(srcDir, { withFileTypes: true });
              for (const entry of entries) {
                if (skipNames.has(entry.name) || entry.isSymbolicLink()) continue;
                const srcPath = path.join(srcDir, entry.name);
                const dstPath = path.join(dstDir, entry.name);
                if (entry.isDirectory()) {
                  await fsp.mkdir(dstPath, { recursive: true });
                  await copyAssets(srcPath, dstPath);
                } else if (entry.isFile()) {
                  await fsp.copyFile(srcPath, dstPath);
                }
              }
            };
            await copyAssets(assetDir, evalDir).catch(() => undefined);
          }
        }
      }

      const { bundlePath } = await compileSnippetBundle({
        code: input.code,
        language: input.language,
        workDir: evalDir,
        permissions,
      });

      const dryRun = Boolean(input.dryRun);
      const needsOcr = permissions.includes("ocr.read");
      const session = await this.resolveDeviceSession({
        deviceId: input.deviceId,
        runId: evalRunId,
        activityId: "__eval_snippet",
        dryRun,
        skipOcrEnsure: !needsOcr,
        trace: memTrace,
        control,
      });

      if (this.opts.textInput && isTextInputCapable(session.device)) {
        const textInputFn = this.opts.textInput;
        session.device.setTextInput((text) => textInputFn(session.device.deviceId, text));
      }

      const appCfg = this.opts.configRepo.getConfig();
      const gatewayLimits = appCfg.scriptGateway;
      const runMode: RunMode = dryRun ? "dryRun" : "live";
      const manifest: ScriptManifest = {
        id: input.scriptId || "__eval_snippet",
        name: "Ad-hoc snippet",
        version: "1.0.0",
        entry: input.language === "js" ? "__eval_entry.js" : "__eval_entry.ts",
        permissions,
        timeoutMs,
      };

      const gateway = new CapabilityGateway({
        manifest,
        device: new SessionDeviceHandle(
          session,
          session.device,
          session.screen,
          deviceRec.name,
          async () =>
            this.ensureDeviceUnlocked(deviceRec, session.device, memTrace, {
              context: "Lock screen detected during snippet run; auto-unlocked",
            }),
          undefined,
          undefined,
          (evt) => {
            this.opts.eventBus.emit("device:action", evt);
          },
        ),
        store:
          input.scriptId && this.opts.kvRepo
            ? new KvStoreHandle(this.opts.kvRepo, input.scriptId, runMode)
            : undefined,
        notify: new SessionNotifyHandle(session, runMode),
        logger: {
          log: (level, message, meta, reason) => pushLog(level, message, meta, reason),
        },
        signal: control.signal,
        rateLimit: {
          maxCallsPerSecond: gatewayLimits.maxCallsPerSecond,
          maxCallsTotal: gatewayLimits.maxCallsTotal,
        },
        maxLogEntries: Math.min(200, gatewayLimits.maxLogEntries),
        scriptDir: evalDir,
        iconDetector: this.opts.iconDetector,
      });

      const res = await this.opts.scriptDriver.run({
        manifest,
        scriptDir: evalDir,
        bundlePath,
        params: input.params,
        timeoutMs,
        signal: control.signal,
        gateway,
        runInfo: {
          runId: evalRunId,
          dryRun,
          startedAt: Date.now(),
        },
      });

      return {
        ok: res.ok,
        output: res.output,
        error: res.error,
        errorCode: res.errorCode,
        durationMs: res.durationMs,
        logs,
      };
    } finally {
      this.opts.leaseRepo.release(input.deviceId, lease.lease.leaseToken);
      await fsp.rm(evalDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
