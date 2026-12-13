import type {
  DeviceRecord,
  RunControl,
  ScheduleRecoveryConfig,
  TraceLoggerContract,
} from "@pilot/contracts";
import type { TypedEventBus } from "@pilot/core";
import type { ScriptPlatform, ScriptRunRecoveryHint } from "@pilot/script-sdk";
import type { DeviceRepository, RunRepository } from "@pilot/storage";
import { formatScriptTargetId, parseScriptTargetId } from "../scripts/script-entries.js";
import type {
  ActiveRunSummary,
  BusyPolicy,
  RecoveryRunRecord,
  ScriptExecutionResult,
} from "./types.js";

export interface RecoveryOrchestratorDeps {
  deviceRepo: DeviceRepository;
  runRepo: RunRepository;
  eventBus: TypedEventBus;
  /** 当未注册物理设备运行时（如 PILOT_MODE=headless）返回 false，跳过真机恢复。 */
  hasDeviceRuntime: () => boolean;
  /** 可选：判断设备是否已有活跃连接，用于在自动挑选恢复设备时优先在线设备。 */
  isDeviceConnected?: (deviceId: string) => boolean;
  resolveScriptPlatforms: (
    scriptId: string,
    entryId?: string,
  ) => readonly ScriptPlatform[] | undefined;
}

export interface RecoveryExecutionHooks {
  executeAttempt: () => Promise<ScriptExecutionResult>;
  startDeviceScriptRun: (input: {
    deviceId: string;
    scriptId: string;
    entryId?: string;
    params?: Record<string, unknown>;
    busyPolicy: BusyPolicy;
  }) => Promise<ActiveRunSummary>;
  waitForRun: (runId: string) => Promise<void>;
  stopRun: (runId: string, reason: string) => void;
}

/**
 * 跨模态自动恢复编排器（Headless 阻塞 -> 触发真机恢复脚本 -> 可选重试 Headless）：
 * 独立于具体脚本执行器，在纯 Headless 部署（无 DeviceModule）下自动安全降级。
 */
export class RecoveryOrchestrator {
  constructor(private readonly deps: RecoveryOrchestratorDeps) {}

  extractBlockedOutcome(output: unknown): {
    message?: string;
    recovery?: ScriptRunRecoveryHint;
  } | null {
    if (!output || typeof output !== "object") {
      return null;
    }
    const rec = output as Record<string, unknown>;
    if (rec.status !== "blocked") {
      return null;
    }
    const message =
      typeof rec.reason === "string" && rec.reason.trim()
        ? rec.reason
        : typeof rec.summary === "string" && rec.summary.trim()
          ? rec.summary
          : typeof rec.message === "string"
            ? rec.message
            : undefined;
    let recovery: ScriptRunRecoveryHint | undefined;
    if (rec.recovery && typeof rec.recovery === "object") {
      const hint = rec.recovery as Record<string, unknown>;
      const scriptId = typeof hint.scriptId === "string" ? hint.scriptId.trim() : "";
      if (scriptId) {
        recovery = {
          scriptId,
          entryId: typeof hint.entryId === "string" ? hint.entryId.trim() || undefined : undefined,
          deviceId:
            typeof hint.deviceId === "string" ? hint.deviceId.trim() || undefined : undefined,
          params:
            hint.params && typeof hint.params === "object" && !Array.isArray(hint.params)
              ? (hint.params as Record<string, unknown>)
              : undefined,
          retryAfterRecovery:
            typeof hint.retryAfterRecovery === "boolean" ? hint.retryAfterRecovery : undefined,
        };
      }
    }
    return { message, recovery };
  }

  private resolveRecoveryDeviceId(
    preferredDeviceId?: string,
    requiredPlatforms?: readonly ScriptPlatform[],
  ): string | undefined {
    if (!this.deps.hasDeviceRuntime()) {
      return undefined;
    }
    let devicePlatforms: ScriptPlatform[] | undefined;
    if (requiredPlatforms && requiredPlatforms.length > 0) {
      devicePlatforms = requiredPlatforms.filter((p) => p !== "headless");
      if (devicePlatforms.length === 0) {
        return undefined;
      }
    }
    const matchesPlatform = (rec: DeviceRecord): boolean =>
      !devicePlatforms || devicePlatforms.includes(rec.platform);

    if (preferredDeviceId) {
      const rec = this.deps.deviceRepo.getById(preferredDeviceId);
      if (rec?.enabled && matchesPlatform(rec)) {
        return rec.deviceId;
      }
      return undefined;
    }
    const candidates = this.deps.deviceRepo.list().filter((d) => d.enabled && matchesPlatform(d));
    if (candidates.length === 0) {
      return undefined;
    }
    const connected = this.deps.isDeviceConnected
      ? candidates.find((d) => this.deps.isDeviceConnected?.(d.deviceId))
      : undefined;
    return (connected ?? candidates[0])?.deviceId;
  }

  async executeWithRecovery(
    input: {
      runId: string;
      targetId: string;
      scriptId: string;
      entryId?: string;
      dryRun: boolean;
      control: RunControl;
      trace: TraceLoggerContract;
      recovery?: ScheduleRecoveryConfig;
      recoveryBudget?: { remaining: number };
    },
    hooks: RecoveryExecutionHooks,
  ): Promise<ScriptExecutionResult> {
    let res = await hooks.executeAttempt();
    let totalDurationMs = res.durationMs;
    const recoveryRuns: RecoveryRunRecord[] = [];

    const configuredMax = Math.max(
      1,
      Math.min(3, Math.floor(input.recovery?.maxAttempts ?? 1) || 1),
    );
    const maxAttempts = input.recoveryBudget
      ? Math.max(0, Math.min(configuredMax, input.recoveryBudget.remaining))
      : configuredMax;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (!res.ok || input.control.shouldStop) {
        break;
      }
      const blocked = this.extractBlockedOutcome(res.output);
      if (!blocked) {
        break;
      }

      let recoveryScriptId: string | undefined;
      let recoveryEntryId: string | undefined;
      let preferredDeviceId: string | undefined;
      let recoveryParams: Record<string, unknown> | undefined;
      let shouldRetry = true;

      if (blocked.recovery?.scriptId) {
        recoveryScriptId = blocked.recovery.scriptId;
        recoveryEntryId = blocked.recovery.entryId;
        preferredDeviceId = blocked.recovery.deviceId ?? input.recovery?.deviceId;
        recoveryParams = blocked.recovery.params;
        shouldRetry =
          blocked.recovery.retryAfterRecovery ?? input.recovery?.retryAfterRecovery ?? true;
      } else if (input.recovery?.enabled && input.recovery.recoveryStep?.trim()) {
        const parsed = parseScriptTargetId(input.recovery.recoveryStep.trim());
        if (parsed) {
          recoveryScriptId = parsed.scriptId;
          recoveryEntryId = parsed.entryId;
        }
        preferredDeviceId = input.recovery.deviceId;
        shouldRetry = input.recovery.retryAfterRecovery ?? true;
      }

      if (!recoveryScriptId) {
        break;
      }

      const recoveryTarget = formatScriptTargetId(recoveryScriptId, recoveryEntryId);
      if (
        recoveryScriptId === input.scriptId &&
        (recoveryEntryId ?? undefined) === (input.entryId ?? undefined)
      ) {
        input.trace.warn(
          `Ignoring self-referential recovery target ${recoveryTarget} to prevent recovery loop`,
        );
        break;
      }
      if (input.dryRun) {
        input.trace.lifecycle(
          "info",
          `Headless script returned blocked (${blocked.message ?? "blocked"}); dry-run skipping device recovery ${recoveryTarget}`,
        );
        break;
      }

      let recoveryPlatforms: readonly ScriptPlatform[] | undefined;
      try {
        recoveryPlatforms = this.deps.resolveScriptPlatforms(recoveryScriptId, recoveryEntryId);
      } catch {
        recoveryPlatforms = undefined;
      }
      const deviceId = this.resolveRecoveryDeviceId(preferredDeviceId, recoveryPlatforms);
      if (!deviceId) {
        input.trace.warn(
          `Headless script returned blocked (${blocked.message ?? "blocked"}), but no enabled physical device is available for recovery ${recoveryTarget}`,
        );
        this.deps.eventBus.emit("notification:emit", {
          title: `Recovery skipped: ${recoveryTarget}`,
          body: `Headless script blocked (${blocked.message ?? "blocked"}), no enabled device available`,
          severity: "warn",
          targetKind: "headless",
          targetId: input.targetId,
          runId: input.runId,
          ts: Date.now(),
          metadata: {
            eventType: "recovery.skipped",
            scriptId: input.scriptId,
            recoveryTarget,
          },
        });
        break;
      }

      if (input.recoveryBudget) {
        input.recoveryBudget.remaining = Math.max(0, input.recoveryBudget.remaining - 1);
      }
      input.trace.decide(
        `Triggering physical device recovery ${recoveryTarget} on ${deviceId} (attempt ${attempt}/${maxAttempts})`,
        blocked.message ?? "Headless script returned blocked",
        { recoveryTarget, deviceId, attempt, maxAttempts },
      );

      let recSummary: ActiveRunSummary;
      try {
        recSummary = await hooks.startDeviceScriptRun({
          deviceId,
          scriptId: recoveryScriptId,
          entryId: recoveryEntryId,
          params: recoveryParams,
          busyPolicy: "queue",
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        input.trace.error(`Failed to launch recovery script ${recoveryTarget}: ${errMsg}`);
        recoveryRuns.push({ runId: "", deviceId, target: recoveryTarget, status: "failed" });
        break;
      }

      const onParentAbort = () => {
        hooks.stopRun(recSummary.runId, "Parent headless run stopped");
      };
      input.control.signal.addEventListener("abort", onParentAbort, { once: true });
      try {
        await hooks.waitForRun(recSummary.runId);
      } finally {
        input.control.signal.removeEventListener("abort", onParentAbort);
      }

      const finishedRec = this.deps.runRepo.getRun(recSummary.runId);
      const recStatus = finishedRec?.status ?? "unknown";
      recoveryRuns.push({
        runId: recSummary.runId,
        deviceId,
        target: recoveryTarget,
        status: recStatus,
      });

      if (recStatus !== "success") {
        input.trace.warn(
          `Recovery run ${recSummary.runId} (${recoveryTarget} on ${deviceId}) ended with status=${recStatus}; skipping headless retry`,
        );
        break;
      }

      input.trace.lifecycle(
        "info",
        `Recovery run ${recSummary.runId} (${recoveryTarget} on ${deviceId}) succeeded`,
      );

      if (!shouldRetry || input.control.shouldStop) {
        break;
      }

      input.trace.act(
        `Retrying headless script ${formatScriptTargetId(input.scriptId, input.entryId)} after recovery`,
        `Recovery run ${recSummary.runId} succeeded`,
      );
      res = await hooks.executeAttempt();
      totalDurationMs += res.durationMs;
    }

    const finalBlocked =
      res.ok && !input.control.shouldStop && !input.dryRun
        ? this.extractBlockedOutcome(res.output)
        : null;
    if (finalBlocked) {
      return {
        ...res,
        ok: false,
        error: finalBlocked.message ?? "Script blocked (recovery incomplete)",
        durationMs: totalDurationMs,
        ...(recoveryRuns.length > 0 ? { recoveryRuns } : {}),
      };
    }

    return {
      ...res,
      durationMs: totalDurationMs,
      ...(recoveryRuns.length > 0 ? { recoveryRuns } : {}),
    };
  }
}
