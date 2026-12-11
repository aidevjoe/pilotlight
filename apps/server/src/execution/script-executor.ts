import {
  type DeviceRecord,
  HEADLESS_TARGET_ID,
  type PipelineStep,
  type ScheduleRecoveryConfig,
  type TraceLoggerContract,
  ValidationError,
  isTextInputCapable,
} from "@pilot/contracts";
import type { AutomationSession, RunControl } from "@pilot/core";
import {
  CapabilityGateway,
  type RunMode,
  parseManifest,
  resolveScriptEntry,
} from "@pilot/script-runner";
import type { ScriptManifest, ScriptPlatform, ScriptRunRecoveryHint } from "@pilot/script-sdk";
import type { ScriptRepository, ScriptVersionRepository } from "@pilot/storage";
import {
  buildScriptPatrolEntry,
  extractCooldownOutcome,
  formatScriptTargetId,
  mergeScriptEntriesState,
  parseScriptTargetId,
} from "../scripts/script-entries.js";
import {
  EnvVarHandle,
  KvStoreHandle,
  SessionDeviceHandle,
  SessionLogHandle,
  SessionNotifyHandle,
  TraceLogHandle,
  TraceNotifyHandle,
} from "../scripts/session-device-handle.js";
import type { DeviceSessionManager } from "./device-session.js";
import type { HumanInterventionManager } from "./intervention-manager.js";
import { ensureInstalledScriptVersion } from "./script-version-loader.js";
import type {
  ActiveRunSummary,
  BusyPolicy,
  RecoveryRunRecord,
  RunManagerOptions,
  ScriptExecutionResult,
} from "./types.js";

export interface ResolvedScriptTarget {
  script: NonNullable<ReturnType<ScriptRepository["getById"]>>;
  activeVersion: ReturnType<ScriptVersionRepository["getActive"]>;
  manifest?: ScriptManifest;
  entryExport?: string;
  paramsSchema?: ScriptManifest["params"];
  platforms?: ScriptPlatform[];
  taskKindIds?: string[];
  displayName: string;
}

export interface RecoveryOrchestratorHooks {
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
 * 脚本校验、沙箱执行、跨模态恢复与默认队列/巡检目标汇总器。
 * 统一处理物理设备与 Headless 执行，消除两套并行脚本执行路径。
 */
export class ScriptExecutor {
  private readonly runningScriptVersions = new Map<string, number>();

  constructor(
    private readonly opts: RunManagerOptions,
    private readonly deviceSessions: DeviceSessionManager,
    private readonly interventions: HumanInterventionManager,
  ) {}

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
   * 从活动 ID 列表推导运行关联的脚本维度。
   * 仅当所有步骤指向同一个脚本时才归因；跨多脚本的队列保持未归因。
   */
  deriveScriptAttribution(activityIds: ReadonlyArray<string>): {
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

  supportsPlatform(
    platforms: ScriptPlatform[] | undefined,
    targetPlatform?: ScriptPlatform,
  ): boolean {
    if (!targetPlatform || !platforms || platforms.length === 0) {
      return true;
    }
    return platforms.includes(targetPlatform);
  }

  assertPlatformSupported(
    targetPlatform: ScriptPlatform,
    resolved: { displayName: string; platforms?: ScriptPlatform[] },
  ): void {
    if (
      resolved.platforms &&
      resolved.platforms.length > 0 &&
      !resolved.platforms.includes(targetPlatform)
    ) {
      if (targetPlatform === "headless") {
        throw new ValidationError(
          `Script "${resolved.displayName}" only supports [${resolved.platforms.join(", ")}], not headless`,
        );
      }
      throw new ValidationError(
        `Script "${resolved.displayName}" only supports [${resolved.platforms.join(", ")}], but device platform is ${targetPlatform}`,
      );
    }
  }

  resolveAndValidateScriptTarget(scriptId: string, entryId?: string): ResolvedScriptTarget {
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
        const overrides = this.opts.scriptMetaRepo?.getEntryEnabledMap(script.scriptId) ?? {};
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
    } else {
      if (entryId) {
        throw new ValidationError(
          `Script ${scriptId} has no multi-entry package version; cannot specify entryId=${entryId}`,
        );
      }
      const rawPlatforms = (script.manifest as { platforms?: unknown }).platforms;
      if (Array.isArray(rawPlatforms) && rawPlatforms.length > 0) {
        platforms = rawPlatforms.filter(
          (p): p is ScriptPlatform => p === "android" || p === "ios" || p === "headless",
        );
      }
      const rawTaskKinds = (script.manifest as { taskKinds?: unknown }).taskKinds;
      if (Array.isArray(rawTaskKinds) && rawTaskKinds.length > 0) {
        const ids = rawTaskKinds
          .map((item) =>
            item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string"
              ? (item as { id: string }).id
              : "",
          )
          .filter(Boolean);
        if (ids.length > 0) {
          taskKindIds = ids;
        }
      }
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

  /**
   * 统一的内联脚本执行器：
   * - `session` 存在时以 `targetType: "device"` 运行，挂载设备句柄与人工接管；
   * - `session` 省略时以 `targetType: "headless"` 运行，冷却状态写入 `HEADLESS_TARGET_ID`。
   */
  async executeInline(input: {
    runId: string;
    deviceId: string;
    scriptId: string;
    entryId?: string;
    dryRun: boolean;
    session?: AutomationSession;
    control: RunControl;
    trace: TraceLoggerContract;
    params?: Record<string, unknown>;
    timeoutMsOverride?: number;
  }): Promise<ScriptExecutionResult> {
    const resolved = this.resolveAndValidateScriptTarget(input.scriptId, input.entryId);
    const { script } = resolved;

    if (!this.opts.scriptDriver || !this.opts.scriptInstaller) {
      throw new Error(
        `L2 script sandbox driver is not initialized; cannot run script: ${script.scriptId}`,
      );
    }

    const installedVersion = await ensureInstalledScriptVersion({
      script,
      activeVersion: resolved.activeVersion,
      scriptInstaller: this.opts.scriptInstaller,
      scriptVersionRepo: this.opts.scriptVersionRepo,
    });
    const releaseRunningVersion = this.acquireRunningScriptVersion(
      script.scriptId,
      installedVersion.version,
    );

    try {
      const manifest = parseManifest(installedVersion.manifest);
      const entryResolved = resolveScriptEntry(manifest, input.entryId);
      const { scriptDir, bundlePath } = installedVersion;
      const appCfg = this.opts.configRepo.getConfig();
      const gatewayLimits = appCfg.scriptGateway;
      const isDevice = Boolean(input.session);
      const effectiveDryRun = input.session ? input.session.dryRun : input.dryRun;
      const runMode: RunMode = effectiveDryRun ? "dryRun" : "live";

      let deviceHandle: SessionDeviceHandle | undefined;
      if (input.session) {
        const session = input.session;
        const deviceRec = this.opts.deviceRepo.getById(input.deviceId);
        const registeredName =
          deviceRec?.name ?? this.opts.deviceRepo.getById(session.device.deviceId)?.name;
        const ensureUnlocked = deviceRec
          ? async () =>
              this.deviceSessions.ensureDeviceUnlocked(deviceRec, session.device, input.trace, {
                context: "Device lock screen detected before/during run; auto-unlocked",
              })
          : undefined;
        if (ensureUnlocked) {
          await ensureUnlocked().catch(() => undefined);
        }
        // 每次运行都重新注入：adapter 可能因强制重连被替换，旧对象上的注入会失效。
        const runDevice = session.device;
        if (this.opts.textInput && isTextInputCapable(runDevice)) {
          const textInputFn = this.opts.textInput;
          runDevice.setTextInput((text) => textInputFn(runDevice.deviceId, text));
        }

        const watchdogCfg = appCfg.watchdog;
        deviceHandle = new SessionDeviceHandle(
          session,
          session.device,
          session.screen,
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
            this.deviceSessions.recordRunAction(input.runId, evt);
            this.opts.eventBus.emit("device:action", evt);
          },
        );
      }

      const gateway = new CapabilityGateway({
        manifest,
        ...(deviceHandle ? { device: deviceHandle } : {}),
        store: this.opts.kvRepo
          ? new KvStoreHandle(this.opts.kvRepo, script.scriptId, runMode)
          : undefined,
        env: this.opts.envRepo
          ? new EnvVarHandle(this.opts.envRepo, runMode, input.trace)
          : undefined,
        notify: input.session
          ? new SessionNotifyHandle(input.session, runMode)
          : new TraceNotifyHandle(
              input.trace,
              (evt) => this.opts.eventBus.emit("notification:emit", evt),
              { runId: input.runId },
              runMode,
            ),
        ...(isDevice
          ? {
              human: {
                waitForHuman: (message, options) =>
                  this.interventions.request({
                    runId: input.runId,
                    deviceId: input.deviceId,
                    message,
                    options,
                    signal: input.control.signal,
                    trace: input.trace,
                  }),
              },
            }
          : {}),
        logger: input.session
          ? new SessionLogHandle(input.session, {
              scriptId: script.scriptId,
              entryId: entryResolved.entry?.id ?? input.entryId,
            })
          : new TraceLogHandle(input.trace, {
              scriptId: script.scriptId,
              entryId: entryResolved.entry?.id ?? input.entryId,
            }),
        signal: input.control.signal,
        rateLimit: {
          maxCallsPerSecond: gatewayLimits.maxCallsPerSecond,
          maxCallsTotal: gatewayLimits.maxCallsTotal,
        },
        maxLogEntries: gatewayLimits.maxLogEntries,
        httpPolicy: {
          maxTimeoutMs: gatewayLimits.httpMaxTimeoutMs,
        },
        scriptDir,
      });

      const savedParams = this.opts.scriptMetaRepo?.getSavedParams(
        script.scriptId,
        entryResolved.entry?.id ?? input.entryId,
      );
      const mergedParams =
        savedParams || input.params
          ? { ...(savedParams ?? {}), ...(input.params ?? {}) }
          : undefined;
      const runParams = this.applyBusinessDryRunParam(
        entryResolved.paramsSchema,
        mergedParams,
        effectiveDryRun,
      );
      const effectiveTimeoutMs =
        input.timeoutMsOverride && input.timeoutMsOverride > 0
          ? input.timeoutMsOverride
          : manifest.timeoutMs;

      const res = await this.opts.scriptDriver.run({
        manifest,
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
          dryRun: effectiveDryRun,
          targetType: isDevice ? "device" : "headless",
          startedAt: Date.now(),
        },
      });

      const safeOutput = gateway.redactUnknown(res.output);
      const safeError = res.error !== undefined ? gateway.redactText(res.error) : undefined;
      let claimed = false;

      if (res.ok) {
        const persisted = effectiveDryRun
          ? null
          : this.persistScriptCooldownIfNeeded({
              deviceId: isDevice ? input.deviceId : HEADLESS_TARGET_ID,
              scriptId: script.scriptId,
              entryId: input.entryId,
              output: safeOutput,
            });
        claimed = persisted?.outcome.claimed ?? false;
        input.trace.note(`Script ${resolved.displayName} completed (${res.durationMs}ms)`, {
          output: safeOutput,
          dryRun: effectiveDryRun || undefined,
          cooldownNextRunAt: persisted?.entry.nextRunAt,
        });
      } else if (input.control.stoppedByUser) {
        input.trace.note(`Script ${resolved.displayName} stopped by user (${res.durationMs}ms)`);
      } else {
        input.trace.error(`Script ${resolved.displayName} failed: ${safeError ?? "Unknown error"}`);
      }

      return {
        ok: res.ok,
        output: safeOutput,
        error: safeError,
        durationMs: res.durationMs,
        claimed,
      };
    } finally {
      releaseRunningVersion();
    }
  }

  private extractBlockedOutcome(output: unknown): {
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
    if (this.opts.mode === "headless") {
      return undefined;
    }
    const devicePlatforms = requiredPlatforms?.filter((p) => p !== "headless");
    const matchesPlatform = (rec: DeviceRecord): boolean =>
      !devicePlatforms || devicePlatforms.length === 0 || devicePlatforms.includes(rec.platform);

    if (preferredDeviceId) {
      const rec = this.opts.deviceRepo.getById(preferredDeviceId);
      if (rec?.enabled && matchesPlatform(rec)) {
        return rec.deviceId;
      }
      return undefined;
    }
    const candidates = this.opts.deviceRepo.list().filter((d) => d.enabled && matchesPlatform(d));
    if (candidates.length === 0) {
      return undefined;
    }
    const connected = candidates.find((d) => this.opts.gateway.getSlot(d.deviceId) !== undefined);
    return (connected ?? candidates[0])?.deviceId;
  }

  async executeHeadlessWithRecovery(
    input: {
      runId: string;
      scriptId: string;
      entryId?: string;
      dryRun: boolean;
      control: RunControl;
      trace: TraceLoggerContract;
      params?: Record<string, unknown>;
      timeoutMsOverride?: number;
      recovery?: ScheduleRecoveryConfig;
      recoveryBudget?: { remaining: number };
    },
    hooks: RecoveryOrchestratorHooks,
  ): Promise<ScriptExecutionResult> {
    let res = await this.executeInline({
      runId: input.runId,
      deviceId: HEADLESS_TARGET_ID,
      scriptId: input.scriptId,
      entryId: input.entryId,
      dryRun: input.dryRun,
      control: input.control,
      trace: input.trace,
      params: input.params,
      timeoutMsOverride: input.timeoutMsOverride,
    });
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
        input.trace.note(
          `Headless script returned blocked (${blocked.message ?? "blocked"}); dry-run skipping device recovery ${recoveryTarget}`,
        );
        break;
      }

      let recoveryPlatforms: readonly ScriptPlatform[] | undefined;
      try {
        recoveryPlatforms = this.resolveAndValidateScriptTarget(recoveryScriptId, recoveryEntryId)
          .manifest?.platforms;
      } catch {
        recoveryPlatforms = undefined;
      }
      const deviceId = this.resolveRecoveryDeviceId(preferredDeviceId, recoveryPlatforms);
      if (!deviceId) {
        input.trace.warn(
          `Headless script returned blocked (${blocked.message ?? "blocked"}), but no enabled physical device is available for recovery ${recoveryTarget}`,
        );
        this.opts.eventBus.emit("notification:emit", {
          title: `Recovery skipped: ${recoveryTarget}`,
          body: `Headless script blocked (${blocked.message ?? "blocked"}), no enabled device available`,
          severity: "warn",
          deviceId: HEADLESS_TARGET_ID,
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

      const finishedRec = this.opts.runRepo.getRun(recSummary.runId);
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

      input.trace.note(
        `Recovery run ${recSummary.runId} (${recoveryTarget} on ${deviceId}) succeeded`,
      );

      if (!shouldRetry || input.control.shouldStop) {
        break;
      }

      input.trace.act(
        `Retrying headless script ${formatScriptTargetId(input.scriptId, input.entryId)} after recovery`,
        `Recovery run ${recSummary.runId} succeeded`,
      );
      res = await this.executeInline({
        runId: input.runId,
        deviceId: HEADLESS_TARGET_ID,
        scriptId: input.scriptId,
        entryId: input.entryId,
        dryRun: input.dryRun,
        control: input.control,
        trace: input.trace,
        params: input.params,
        timeoutMsOverride: input.timeoutMsOverride,
      });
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

  collectEnabledPatrolScriptIds(targetPlatform: ScriptPlatform, deviceId?: string): string[] {
    const ids: string[] = [];
    for (const script of this.opts.scriptRepo.list()) {
      if (!script.enabled) {
        continue;
      }
      if (deviceId) {
        const boundDevices = this.opts.scriptMetaRepo?.getTargetBindings(script.scriptId) ?? [];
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
          this.opts.scriptMetaRepo?.getEntryEnabledMap(script.scriptId) ?? {},
        );
        for (const entry of merged) {
          const mode = entry.triggerMode ?? manifest.triggerMode;
          const entryPlatforms = entry.platforms ?? manifest.platforms;
          if (
            entry.enabled &&
            (mode === "cooldown" || mode === "hybrid") &&
            this.supportsPlatform(entryPlatforms, targetPlatform)
          ) {
            ids.push(formatScriptTargetId(script.scriptId, entry.id));
          }
        }
      } else if (
        (manifest.triggerMode === "cooldown" || manifest.triggerMode === "hybrid") &&
        this.supportsPlatform(manifest.platforms, targetPlatform)
      ) {
        ids.push(formatScriptTargetId(script.scriptId));
      }
    }
    return ids;
  }

  collectDefaultQueueSteps(targetPlatform: ScriptPlatform): PipelineStep[] {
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
          this.opts.scriptMetaRepo?.getEntryEnabledMap(script.scriptId) ?? {},
        );
        for (const entry of merged) {
          const entryPlatforms = entry.platforms ?? manifest.platforms;
          if (
            entry.enabled &&
            entry.defaultInQueue &&
            this.supportsPlatform(entryPlatforms, targetPlatform)
          ) {
            steps.push({
              activityId: formatScriptTargetId(script.scriptId, entry.id),
              label: `${script.name} · ${entry.name}`,
            });
          }
        }
      } else if (
        (manifest.triggerMode === "queue" || manifest.triggerMode === "hybrid") &&
        this.supportsPlatform(manifest.platforms, targetPlatform)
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
   * 汇总 Headless 执行池当前到期的冷却巡检目标（仅检查已有冷却记录的 Headless 冷却脚本）。
   */
  listDuePatrolTargetsForHeadless(nowMs = Date.now()): string[] {
    const candidates = this.collectEnabledPatrolScriptIds("headless");
    const dueIds: string[] = [];
    for (const targetId of candidates) {
      const existing = this.opts.patrolRepo.getEntry(HEADLESS_TARGET_ID, targetId);
      if (existing && (existing.nextRunAt ?? 0) <= nowMs) {
        dueIds.push(targetId);
      }
    }
    return dueIds;
  }

  /**
   * 汇总指定设备当前到期的后台巡检目标（仅对显式绑定到该设备的冷却脚本生效）。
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
      const boundDevices = parsed
        ? (this.opts.scriptMetaRepo?.getTargetBindings(parsed.scriptId) ?? [])
        : [];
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
}
