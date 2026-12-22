import {
  deviceTarget,
  type ExecutionTargetRef,
  isDeviceConnectionError,
  isTextInputCapable,
  type LeaseManagerContract,
  type PatrolEntryState,
  type RunControl,
  ValidationError,
} from "@pilot/contracts";
import type { TypedEventBus } from "@pilot/core";
import { AutomationSession } from "@pilot/device-gateway";
import type { ScriptPermission } from "@pilot/script-sdk";
import type { ConfigRepository, DeviceRepository } from "@pilot/storage";
import { isPatrolStateDue } from "../../scripts/script-entries.js";
import {
  ApprovalInteractHandle,
  SessionDeviceHandle,
  SessionLogHandle,
  SessionNotifyHandle,
} from "../../scripts/session-device-handle.js";
import type { ApprovalManager } from "../approval-manager.js";
import type { DeviceSessionManager } from "../device-session.js";
import type { HumanInterventionManager } from "../intervention-manager.js";
import { hasDevicePermissions, LEASE_TTL_MS } from "../types.js";
import type {
  ResolvedExecutionTarget,
  RunExecutionLease,
  SnippetExecutionLease,
  TargetRuntime,
} from "./types.js";

export interface DeviceConnectionProbeState {
  status: "unknown" | "online" | "error";
  lastError?: string;
  updatedAt: number;
  consecutiveFailures?: number;
  nextRetryAt?: number;
}

export interface DeviceTargetRuntimeOptions {
  deviceRepo: DeviceRepository;
  leaseRepo: LeaseManagerContract;
  configRepo: ConfigRepository;
  eventBus: TypedEventBus;
  deviceSessions: DeviceSessionManager;
  interventions: HumanInterventionManager;
  approvalManager?: ApprovalManager;
  textInput?: (deviceId: string, text: string) => Promise<void>;
  onDeviceStateChange?: (deviceId: string) => void;
  onDeviceConnectionError?: (deviceId: string, error: string) => void;
  getDeviceConnectionState?: (deviceId: string) => DeviceConnectionProbeState | undefined;
  probeDeviceReachable?: (deviceId: string) => Promise<{ ok: boolean; error?: string }>;
}

/**
 * 物理设备运行时（Android / iOS）：
 * 封装设备租约心跳、自动解锁/锁屏、文本输入桥接、看门狗、人工介入与失败现场快照。
 */
export class DeviceTargetRuntime implements TargetRuntime {
  readonly kind = "device" as const;

  constructor(private readonly opts: DeviceTargetRuntimeOptions) {}

  getMaxConcurrency(): number {
    return 1;
  }

  getMaxQueueSize(baseQueueSize: number): number {
    return baseQueueSize;
  }

  getDefaultSnippetPermissions(): ScriptPermission[] {
    return ["device.read", "ocr.read", "device.input"];
  }

  resolveTarget(targetId?: string): ResolvedExecutionTarget {
    const id = targetId?.trim();
    if (!id) {
      throw new ValidationError("targetId is required for device runs");
    }
    const deviceRec = this.opts.deviceSessions.getDeviceOrThrow(id);
    return {
      kind: "device",
      id: deviceRec.deviceId,
      platform: deviceRec.platform,
      displayName: deviceRec.name,
      deviceRec,
    };
  }

  listSchedulableTargets(): ExecutionTargetRef[] {
    return this.opts.deviceRepo
      .list()
      .filter((d) => d.enabled)
      .map((d) => deviceTarget(d.deviceId));
  }

  isTargetBusy(
    targetId: string,
    activeCount: number,
    queuedCount: number,
  ): { busy: boolean; reason?: string } {
    if (activeCount > 0) {
      return { busy: true, reason: `Device ${targetId} is busy (running)` };
    }
    if (queuedCount > 0) {
      return { busy: true, reason: `Device ${targetId} is busy (Queued: ${queuedCount} item(s))` };
    }
    const activeLease = this.opts.leaseRepo.getOwner(targetId);
    if (activeLease) {
      return {
        busy: true,
        reason: `Device ${targetId} is busy (${activeLease.ownerLabel})`,
      };
    }
    return { busy: false };
  }

  isBlockedForDrain(targetId: string): boolean {
    return Boolean(this.opts.leaseRepo.getOwner(targetId));
  }

  validateQueuedTarget(targetId: string): { valid: boolean; cancelReason?: string } {
    const dev = this.opts.deviceRepo.getById(targetId);
    if (!dev?.enabled) {
      return {
        valid: false,
        cancelReason: "Device disabled or removed; queued run cancelled",
      };
    }
    return { valid: true };
  }

  async ensureReadyForBackgroundTask(targetId: string, nowMs: number): Promise<boolean> {
    const conn = this.opts.getDeviceConnectionState?.(targetId);
    if (conn?.status !== "error") {
      return true;
    }
    if (conn.nextRetryAt && nowMs < conn.nextRetryAt) {
      return false;
    }
    if (!this.opts.probeDeviceReachable) {
      return true;
    }
    const probe = await this.opts.probeDeviceReachable(targetId).catch(() => ({ ok: false }));
    return probe.ok;
  }

  isPatrolEntryDue(input: {
    targetId: string;
    scriptId: string;
    existing?: PatrolEntryState;
    boundDevices: readonly string[];
    nowMs: number;
  }): boolean {
    if (input.boundDevices.length === 0 || !input.boundDevices.includes(input.targetId)) {
      return false;
    }
    return isPatrolStateDue(input.existing, input.nowMs);
  }

  notifyTargetStateChanged(targetId: string): void {
    this.opts.onDeviceStateChange?.(targetId);
  }

  async onRunCrash(
    runId: string,
    targetId: string,
    error: unknown,
  ): Promise<{ hasFailureSnapshot: boolean }> {
    const message = error instanceof Error ? error.message : String(error);
    const isConnErr = isDeviceConnectionError(error);
    if (isConnErr) {
      this.opts.onDeviceConnectionError?.(targetId, message);
    }
    let hasFailureSnapshot = false;
    try {
      const adapter = this.opts.deviceSessions.getCachedAdapter(targetId);
      if (!isConnErr && adapter) {
        hasFailureSnapshot = await this.opts.deviceSessions
          .captureFailureSnapshotIfNeeded({
            runId,
            deviceId: targetId,
            device: adapter,
            errorMessage: `Uncaught runtime error: ${message}`,
          })
          .catch(() => false);
      }
    } finally {
      this.opts.interventions.abortForRun(runId, "Run finished");
      this.opts.deviceSessions.clearRunActions(runId);
    }
    return { hasFailureSnapshot };
  }

  acquireRunLease(input: {
    runId: string;
    target: ResolvedExecutionTarget;
    label: string;
    control: RunControl;
  }): RunExecutionLease | null {
    const deviceId = input.target.id;
    const lease = this.opts.leaseRepo.tryAcquire({
      deviceId,
      ownerLabel: input.label,
      ttlMs: LEASE_TTL_MS,
    });
    if (!lease.acquired || !lease.lease) {
      return null;
    }
    const leaseToken = lease.lease.leaseToken;
    let leaseLost = false;
    const stopHeartbeat = this.opts.deviceSessions.startLeaseHeartbeat(
      deviceId,
      leaseToken,
      input.control,
      () => {
        leaseLost = true;
      },
    );
    this.opts.onDeviceStateChange?.(deviceId);

    return {
      isLeaseLost: () => leaseLost,
      prepareSession: async ({
        runId,
        activityId,
        dryRun,
        skipOcrEnsure,
        skipAutoUnlock,
        trace,
        control,
      }) =>
        this.opts.deviceSessions.resolveDeviceSession({
          deviceId,
          runId,
          activityId,
          dryRun,
          skipOcrEnsure,
          skipAutoUnlock,
          trace,
          control,
        }),
      createStepSession: async (
        baseSession,
        { runId, activityId, dryRun, forceReconnect, trace, control },
      ) => {
        if (!baseSession) {
          return undefined;
        }
        const staleCheck = this.opts.deviceSessions.isDeviceSessionStale(
          deviceId,
          baseSession.device,
        );
        if (forceReconnect || staleCheck.stale) {
          if (staleCheck.reason === "addr-changed") {
            trace.info(
              `Device ${deviceId} transport address changed (${staleCheck.currentAddr ?? "unknown"} -> ${staleCheck.latestAddr ?? "unknown"}); refreshing session`,
            );
          } else if (staleCheck.reason === "adapter-replaced") {
            trace.info(`Device ${deviceId} adapter was replaced; refreshing session`);
          } else if (forceReconnect) {
            trace.info(`Refreshing device session for ${deviceId} after connection error`);
          }
          try {
            return await this.opts.deviceSessions.resolveDeviceSession({
              deviceId,
              runId,
              activityId: activityId ?? "",
              dryRun,
              // 若地址已变化或网关已替换为新 adapter，直接复用最新登记地址/槽位即可，避免拆掉健康新连接
              forceReconnect: Boolean(forceReconnect && !staleCheck.stale),
              trace,
              control,
            });
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            trace.warn(`Failed to refresh device session for ${deviceId}: ${msg}`);
          }
        }
        return new AutomationSession({
          deviceId,
          runId,
          device: baseSession.device,
          screen: baseSession.screen,
          trace,
          control,
          dryRun,
          humanLike: baseSession.humanLike,
          kv: baseSession.kv,
        });
      },
      createCapabilities: async ({
        runId,
        scriptId,
        entryId,
        permissions,
        runMode,
        session,
        control,
        trace,
      }) => {
        if (!session) {
          throw new Error(`Device session was not initialized for device ${deviceId}`);
        }
        const appCfg = this.opts.configRepo.getConfig();
        const deviceRec = this.opts.deviceRepo.getById(deviceId);
        const registeredName =
          deviceRec?.name ?? this.opts.deviceRepo.getById(session.device.deviceId)?.name;
        const needsDeviceAccess = hasDevicePermissions(permissions);
        const ensureUnlocked = deviceRec
          ? async () =>
              this.opts.deviceSessions.ensureDeviceUnlocked(deviceRec, session.device, trace, {
                context: "Device lock screen detected before/during run; auto-unlocked",
              })
          : undefined;
        if (ensureUnlocked && needsDeviceAccess) {
          await ensureUnlocked().catch(() => undefined);
        }
        const runDevice = session.device;
        if (this.opts.textInput && isTextInputCapable(runDevice)) {
          const textInputFn = this.opts.textInput;
          runDevice.setTextInput((text) => textInputFn(runDevice.deviceId, text));
        }

        const watchdogCfg = appCfg.watchdog;
        const deviceHandle = new SessionDeviceHandle(
          session,
          session.device,
          session.screen,
          registeredName,
          ensureUnlocked,
          undefined,
          watchdogCfg
            ? {
                ...watchdogCfg,
                locale: appCfg.console?.locale,
                onStop: (reason) => control.stop(reason),
              }
            : undefined,
          (evt) => {
            this.opts.deviceSessions.recordRunAction(runId, evt);
            this.opts.eventBus.emit("device:action", evt);
          },
        );

        return {
          device: deviceHandle,
          human: {
            waitForHuman: (message, options) =>
              this.opts.interventions.request({
                runId,
                deviceId,
                message,
                options,
                signal: control.signal,
                trace,
              }),
          },
          notify: new SessionNotifyHandle(session, runMode),
          interact: new ApprovalInteractHandle({
            runMode,
            trace: session.trace,
            manager: this.opts.approvalManager,
            scriptId,
            runId: session.runId,
            targetKind: "device",
            targetId: session.device.deviceId,
            signal: control.signal,
          }),
          logger: new SessionLogHandle(session, { scriptId, entryId }),
        };
      },
      captureFailureSnapshot: async ({ runId, session, errorMessage }) => {
        if (!session) {
          return false;
        }
        return this.opts.deviceSessions.captureFailureSnapshotIfNeeded({
          runId,
          deviceId,
          device: session.device,
          errorMessage,
        });
      },
      finalizeAfterRun: async ({ session, trace, hasQueuedRuns }) => {
        if (!session) {
          return;
        }
        await this.opts.deviceSessions.finalizeDeviceAfterRun(
          deviceId,
          session.device,
          trace,
          hasQueuedRuns,
        );
      },
      release: (runId: string) => {
        stopHeartbeat();
        this.opts.leaseRepo.release(deviceId, leaseToken);
        this.opts.interventions.abortForRun(runId, "Run finished");
        this.opts.deviceSessions.clearRunActions(runId);
      },
    };
  }

  acquireSnippetLease(input: {
    target: ResolvedExecutionTarget;
    timeoutMs: number;
    isBusy: () => { busy: boolean; reason?: string };
  }): SnippetExecutionLease {
    const deviceRec =
      input.target.deviceRec ?? this.opts.deviceSessions.getDeviceOrThrow(input.target.id);
    const busyState = input.isBusy();
    if (busyState.busy) {
      throw new ValidationError(
        `Device ${deviceRec.name} is busy (${busyState.reason ?? "running"}); try running the snippet later`,
      );
    }
    const lease = this.opts.leaseRepo.tryAcquire({
      deviceId: deviceRec.deviceId,
      ownerLabel: "IDE snippet run",
      ttlMs: Math.min(LEASE_TTL_MS, input.timeoutMs + 15_000),
    });
    if (!lease.acquired || !lease.lease) {
      throw new ValidationError("Failed to acquire device lease; please retry later");
    }
    const leaseToken = lease.lease.leaseToken;

    return {
      createCapabilities: async ({
        evalRunId,
        scriptId,
        permissions,
        dryRun,
        runMode,
        control,
        trace,
      }) => {
        const needsOcr = permissions.includes("ocr.read");
        const needsDeviceAccess = hasDevicePermissions(permissions);
        const session = await this.opts.deviceSessions.resolveDeviceSession({
          deviceId: deviceRec.deviceId,
          runId: evalRunId,
          activityId: "__eval_snippet",
          dryRun,
          skipOcrEnsure: !needsOcr,
          skipAutoUnlock: !needsDeviceAccess,
          trace,
          control,
        });
        if (this.opts.textInput && isTextInputCapable(session.device)) {
          const textInputFn = this.opts.textInput;
          session.device.setTextInput((text) => textInputFn(session.device.deviceId, text));
        }
        const deviceHandle = new SessionDeviceHandle(
          session,
          session.device,
          session.screen,
          deviceRec.name,
          async () =>
            this.opts.deviceSessions.ensureDeviceUnlocked(deviceRec, session.device, trace, {
              context: "Lock screen detected during snippet run; auto-unlocked",
            }),
          undefined,
          undefined,
          (evt) => {
            this.opts.eventBus.emit("device:action", evt);
          },
        );
        return {
          device: deviceHandle,
          notify: new SessionNotifyHandle(session, runMode),
          interact: new ApprovalInteractHandle({
            runMode,
            trace: session.trace,
            manager: this.opts.approvalManager,
            ...(scriptId ? { scriptId } : {}),
            runId: session.runId,
            targetKind: "device",
            targetId: session.device.deviceId,
            signal: control.signal,
          }),
        };
      },
      release: () => {
        this.opts.leaseRepo.release(deviceRec.deviceId, leaseToken);
      },
    };
  }
}
