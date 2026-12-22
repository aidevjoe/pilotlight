import {
  type ExecutionTargetRef,
  type PipelineStep,
  type RunControl,
  type TargetKind,
  type TraceLoggerContract,
  ValidationError,
} from "@pilot/contracts";
import type { AiService } from "@pilot/core";
import type { AutomationSession } from "@pilot/device-gateway";
import type { AiHandle, L2SubprocessDriver, ScriptInstaller } from "@pilot/script-runner";
import {
  CapabilityGateway,
  checkMinPilotVersion,
  extractStructuredRunOutput,
  parseManifest,
  type RunMode,
  resolveScriptEntry,
  ScriptInstallError,
} from "@pilot/script-runner";
import type { ApprovalCallbackContext, ScriptManifest, ScriptPlatform } from "@pilot/script-sdk";
import type {
  AuditRepository,
  ConfigRepository,
  EnvRepository,
  KvRepository,
  PatrolRepository,
  ScriptMetaRepository,
  ScriptRepository,
  ScriptVersionRepository,
  SshProfileRepository,
} from "@pilot/storage";
import {
  buildScriptPatrolEntry,
  buildScriptPatrolFailureEntry,
  extractCooldownOutcome,
  formatScriptTargetId,
  mergeScriptEntriesState,
  parseScriptTargetId,
} from "../scripts/script-entries.js";
import { EnvVarHandle, KvStoreHandle } from "../scripts/session-device-handle.js";
import { ServerSshHandle } from "../scripts/ssh-handle.js";
import { readCurrentAppVersion } from "../update-checker.js";
import type { RunArtifactStore } from "./artifact-store.js";
import type { TargetRuntimeRegistry } from "./runtime/registry.js";
import type { RunExecutionLease } from "./runtime/types.js";
import { ensureInstalledScriptVersion } from "./script-version-loader.js";
import type { ScriptExecutionResult } from "./types.js";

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

export interface ScriptExecutorDeps {
  configRepo: ConfigRepository;
  patrolRepo: PatrolRepository;
  scriptRepo: ScriptRepository;
  scriptVersionRepo?: ScriptVersionRepository;
  scriptMetaRepo?: ScriptMetaRepository;
  kvRepo?: KvRepository;
  envRepo?: EnvRepository;
  scriptInstaller?: ScriptInstaller;
  scriptDriver?: L2SubprocessDriver;
  aiService?: AiService;
  sshProfileRepo?: SshProfileRepository;
  auditRepo?: AuditRepository;
  artifactStore?: RunArtifactStore;
  runtimeRegistry: TargetRuntimeRegistry;
  onEnvUnhealthy?: (envId: string, status: "expired" | "invalid") => void;
}

/**
 * 目标无关的脚本校验、沙箱执行与默认队列/巡检目标汇总器。
 * 能力装配（device/human/notify/logger）全部经由 `RunExecutionLease` 注入，零设备分支。
 */
export class ScriptExecutor {
  private readonly runningScriptVersions = new Map<string, number>();

  constructor(private readonly deps: ScriptExecutorDeps) {}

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

  private assertPilotVersionCompatible(
    rawManifest: unknown,
    fallback: { id: string; name: string; version: string },
  ): string {
    const currentPilotVersion = readCurrentAppVersion();
    const record =
      rawManifest && typeof rawManifest === "object" && !Array.isArray(rawManifest)
        ? (rawManifest as Record<string, unknown>)
        : undefined;
    const minPilotVersion =
      typeof record?.minPilotVersion === "string" ? record.minPilotVersion : undefined;
    const compat = checkMinPilotVersion(minPilotVersion, currentPilotVersion);
    if (!compat.compatible && compat.requiredPilotVersion && compat.currentPilotVersion) {
      const id =
        typeof record?.id === "string" && record.id.trim() ? record.id.trim() : fallback.id;
      const name =
        typeof record?.name === "string" && record.name.trim() ? record.name.trim() : fallback.name;
      const version =
        typeof record?.version === "string" && record.version.trim()
          ? record.version.trim()
          : fallback.version;
      throw new ScriptInstallError(
        "INCOMPATIBLE_PILOT_VERSION",
        `Script "${name}" (${id}@${version}) requires Pilotlight >= ${compat.requiredPilotVersion}, but current version is ${compat.currentPilotVersion}. Please upgrade Pilotlight first.`,
        {
          requiredPilotVersion: compat.requiredPilotVersion,
          currentPilotVersion: compat.currentPilotVersion,
        },
      );
    }
    return currentPilotVersion;
  }

  resolveAndValidateScriptTarget(scriptId: string, entryId?: string): ResolvedScriptTarget {
    const script = this.deps.scriptRepo.getById(scriptId);
    if (!script) {
      throw new ValidationError(`Script not found: ${scriptId}`);
    }
    if (!script.enabled) {
      throw new ValidationError(`Script is disabled: ${scriptId}`);
    }
    const activeVersion = this.deps.scriptVersionRepo?.getActive(script.scriptId);
    this.assertPilotVersionCompatible(activeVersion ? activeVersion.manifest : script.manifest, {
      id: script.scriptId,
      name: script.name,
      version: activeVersion?.version ?? script.version,
    });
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
        const overrides = this.deps.scriptMetaRepo?.getEntryEnabledMap(script.scriptId) ?? {};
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

  private applyBusinessDryRunParam(
    paramsSchema: ScriptManifest["params"] | undefined,
    params: Record<string, unknown> | undefined,
    dryRun: boolean,
  ): Record<string, unknown> | undefined {
    if (!dryRun || params?.dryRun !== undefined) {
      return params;
    }
    const prop = paramsSchema?.properties?.dryRun;
    if (prop?.type !== "boolean") {
      return params;
    }
    return { ...(params ?? {}), dryRun: true };
  }

  private persistScriptCooldownIfNeeded(input: {
    targetKind: TargetKind;
    targetId: string;
    scriptId: string;
    entryId?: string;
    output: unknown;
    unhealthyEnvIds?: readonly string[];
  }) {
    const outcome = extractCooldownOutcome(input.output);
    if (!outcome) {
      return null;
    }
    const activityId = formatScriptTargetId(input.scriptId, input.entryId);
    const previous = this.deps.patrolRepo.getEntry(input.targetId, activityId);
    if (outcome.state === "blocked") {
      const { entry, newlySuspended } = buildScriptPatrolFailureEntry({
        targetKind: input.targetKind,
        targetId: input.targetId,
        activityId,
        reason: outcome.reason,
        previous,
        patrolConfig: this.deps.configRepo.getConfig().patrol,
        unhealthyEnvIds: input.unhealthyEnvIds,
        explicitNextRunAt: outcome.nextRunAt,
        summary: outcome.summary,
      });
      this.deps.patrolRepo.saveEntry(entry);
      return { outcome, entry, newlySuspended };
    }
    const saved = buildScriptPatrolEntry({
      targetKind: input.targetKind,
      targetId: input.targetId,
      activityId,
      outcome,
      previous,
    });
    this.deps.patrolRepo.saveEntry(saved);
    return { outcome, entry: saved, newlySuspended: false };
  }

  private persistScriptPatrolFailure(input: {
    targetKind: TargetKind;
    targetId: string;
    scriptId: string;
    entryId?: string;
    reason: string;
    unhealthyEnvIds?: readonly string[];
  }) {
    const activityId = formatScriptTargetId(input.scriptId, input.entryId);
    const previous = this.deps.patrolRepo.getEntry(input.targetId, activityId);
    const { entry, newlySuspended } = buildScriptPatrolFailureEntry({
      targetKind: input.targetKind,
      targetId: input.targetId,
      activityId,
      reason: input.reason,
      previous,
      patrolConfig: this.deps.configRepo.getConfig().patrol,
      unhealthyEnvIds: input.unhealthyEnvIds,
    });
    this.deps.patrolRepo.saveEntry(entry);
    return { entry, newlySuspended };
  }

  async executeInline(input: {
    runId: string;
    target: ExecutionTargetRef;
    lease: RunExecutionLease;
    scriptId: string;
    entryId?: string;
    dryRun: boolean;
    session?: AutomationSession;
    control: RunControl;
    trace: TraceLoggerContract;
    params?: Record<string, unknown>;
    timeoutMsOverride?: number;
    redactSecrets?: string[];
    approval?: ApprovalCallbackContext;
  }): Promise<ScriptExecutionResult> {
    const resolved = this.resolveAndValidateScriptTarget(input.scriptId, input.entryId);
    const { script } = resolved;

    if (!this.deps.scriptDriver || !this.deps.scriptInstaller) {
      throw new Error(
        `L2 script sandbox driver is not initialized; cannot run script: ${script.scriptId}`,
      );
    }

    const installedVersion = await ensureInstalledScriptVersion({
      script,
      activeVersion: resolved.activeVersion,
      scriptInstaller: this.deps.scriptInstaller,
      scriptVersionRepo: this.deps.scriptVersionRepo,
    });
    const releaseRunningVersion = this.acquireRunningScriptVersion(
      script.scriptId,
      installedVersion.version,
    );

    try {
      const currentPilotVersion = this.assertPilotVersionCompatible(installedVersion.manifest, {
        id: script.scriptId,
        name: script.name,
        version: installedVersion.version,
      });
      const manifest = parseManifest(installedVersion.manifest);
      const entryResolved = resolveScriptEntry(manifest, input.entryId);
      const { scriptDir, bundlePath } = installedVersion;
      const appCfg = this.deps.configRepo.getConfig();
      const gatewayLimits = appCfg.scriptGateway;
      const effectiveDryRun = input.session ? input.session.dryRun : input.dryRun;
      const runMode: RunMode = effectiveDryRun ? "dryRun" : "live";

      const capabilities = await input.lease.createCapabilities({
        runId: input.runId,
        scriptId: script.scriptId,
        entryId: entryResolved.entry?.id ?? input.entryId,
        permissions: manifest.permissions,
        runMode,
        session: input.session,
        control: input.control,
        trace: input.trace,
      });

      const envBindings = this.deps.scriptMetaRepo?.getEnvBindings(script.scriptId);
      const unhealthyEnvIds: string[] = [];
      const handleEnvUnhealthy = (envId: string, status: "expired" | "invalid") => {
        if (!unhealthyEnvIds.includes(envId)) {
          unhealthyEnvIds.push(envId);
        }
        this.deps.onEnvUnhealthy?.(envId, status);
      };
      const envHandle = this.deps.envRepo
        ? new EnvVarHandle(this.deps.envRepo, runMode, input.trace, handleEnvUnhealthy, envBindings)
        : undefined;
      const aiService = this.deps.aiService;
      const aiHandle: AiHandle | undefined = aiService
        ? {
            capabilities: () => aiService.getCapabilities(),
            ask: (req) =>
              aiService.ask({
                ...req,
                runId: input.runId,
                scriptId: script.scriptId,
              }),
            vision: (req) =>
              aiService.vision({
                ...req,
                runId: input.runId,
                scriptId: script.scriptId,
              }),
            locate: (req) =>
              aiService.locate({
                ...req,
                runId: input.runId,
                scriptId: script.scriptId,
              }),
          }
        : undefined;
      const effectiveTimeoutMs =
        input.timeoutMsOverride && input.timeoutMsOverride > 0
          ? input.timeoutMsOverride
          : manifest.timeoutMs;
      const sshHandle = this.deps.sshProfileRepo
        ? new ServerSshHandle({
            sshProfileRepo: this.deps.sshProfileRepo,
            auditRepo: this.deps.auditRepo,
            runMode,
            runId: input.runId,
            maxTimeoutMs: effectiveTimeoutMs,
          })
        : undefined;
      const gateway = new CapabilityGateway({
        manifest,
        scriptId: script.scriptId,
        ...(capabilities.device ? { device: capabilities.device } : {}),
        ...(capabilities.human ? { human: capabilities.human } : {}),
        store: this.deps.kvRepo
          ? new KvStoreHandle(this.deps.kvRepo, script.scriptId, runMode)
          : undefined,
        env: envHandle,
        notify: capabilities.notify,
        ...(capabilities.interact ? { interact: capabilities.interact } : {}),
        ...(input.redactSecrets?.length ? { initialSecrets: input.redactSecrets } : {}),
        ...(this.deps.artifactStore
          ? { artifacts: this.deps.artifactStore.createHandle(input.runId, runMode) }
          : {}),
        ...(aiHandle
          ? {
              ai: aiHandle,
              maxAiCallsPerRun: aiService?.getRoutingConfig().maxCallsPerRun,
            }
          : {}),
        ...(sshHandle ? { ssh: sshHandle } : {}),
        logger: capabilities.logger,
        signal: input.control.signal,
        rateLimit: {
          maxCallsPerSecond: gatewayLimits.maxCallsPerSecond,
          maxCallsTotal: gatewayLimits.maxCallsTotal,
        },
        maxLogEntries: gatewayLimits.maxLogEntries,
        logLevel: gatewayLimits.logLevel,
        httpPolicy: {
          maxTimeoutMs: gatewayLimits.httpMaxTimeoutMs,
          allowProxyFakeIp: gatewayLimits.allowProxyFakeIp === true,
          ...(gatewayLimits.httpProxy?.trim()
            ? { defaultProxy: gatewayLimits.httpProxy.trim() }
            : {}),
          ...(gatewayLimits.httpNoProxy?.trim()
            ? { noProxy: gatewayLimits.httpNoProxy.trim() }
            : {}),
        },
        scriptDir,
        envAllowlist: entryResolved.envAllowlist,
      });

      const savedParams = this.deps.scriptMetaRepo?.getSavedParams(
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

      const res = await this.deps.scriptDriver.run({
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
          targetKind: input.target.kind,
          targetId: input.target.id,
          pilotVersion: currentPilotVersion,
          startedAt: Date.now(),
          ...(input.approval ? { approval: input.approval } : {}),
        },
      });

      const safeOutput = gateway.redactUnknown(res.output);
      const safeError = res.error !== undefined ? gateway.redactText(res.error) : undefined;
      const safeRunOutput = gateway.redactUnknown(gateway.getRunOutput());
      const structuredOutput = extractStructuredRunOutput(safeRunOutput, safeOutput);
      const effectiveTriggerMode = entryResolved.entry?.triggerMode ?? manifest.triggerMode;
      let claimed = false;
      let patrolEntry: ReturnType<PatrolRepository["getEntry"]>;
      let patrolNewlySuspended = false;

      if (res.ok) {
        const persisted =
          effectiveDryRun || effectiveTriggerMode !== "cooldown"
            ? null
            : this.persistScriptCooldownIfNeeded({
                targetKind: input.target.kind,
                targetId: input.target.id,
                scriptId: script.scriptId,
                entryId: input.entryId,
                output: safeOutput,
                unhealthyEnvIds,
              });
        claimed = persisted?.outcome.claimed ?? false;
        patrolEntry = persisted?.entry;
        patrolNewlySuspended = persisted?.newlySuspended ?? false;
        input.trace.lifecycle(
          "info",
          `Script ${resolved.displayName} completed (${res.durationMs}ms)`,
          {
            output: safeOutput,
            dryRun: effectiveDryRun || undefined,
            cooldownNextRunAt: persisted?.entry.nextRunAt,
            ...(persisted?.entry.state === "suspended"
              ? { patrolSuspendedReason: persisted.entry.suspendedReason }
              : {}),
          },
        );
      } else if (input.control.stoppedByUser) {
        input.trace.lifecycle(
          "warn",
          `Script ${resolved.displayName} stopped by user (${res.durationMs}ms)`,
        );
      } else {
        const persisted =
          effectiveDryRun || effectiveTriggerMode !== "cooldown"
            ? null
            : this.persistScriptPatrolFailure({
                targetKind: input.target.kind,
                targetId: input.target.id,
                scriptId: script.scriptId,
                entryId: input.entryId,
                reason: safeError ?? "Unknown error",
                unhealthyEnvIds,
              });
        patrolEntry = persisted?.entry;
        patrolNewlySuspended = persisted?.newlySuspended ?? false;
        input.trace.lifecycle(
          "error",
          `Script ${resolved.displayName} failed: ${safeError ?? "Unknown error"}`,
          {
            ...(persisted?.entry.nextRunAt ? { cooldownNextRunAt: persisted.entry.nextRunAt } : {}),
            ...(persisted?.entry.state === "suspended"
              ? { patrolSuspendedReason: persisted.entry.suspendedReason }
              : {}),
          },
        );
      }

      return {
        ok: res.ok,
        output: safeOutput,
        ...(structuredOutput ? { structuredOutput } : {}),
        error: safeError,
        durationMs: res.durationMs,
        claimed,
        ...(patrolEntry ? { patrolEntry } : {}),
        ...(patrolNewlySuspended ? { patrolNewlySuspended: true } : {}),
      };
    } finally {
      this.deps.artifactStore?.releaseDryRun(input.runId);
      releaseRunningVersion();
    }
  }

  collectEnabledPatrolScriptIds(targetPlatform: ScriptPlatform, boundTargetId?: string): string[] {
    const ids: string[] = [];
    for (const script of this.deps.scriptRepo.list()) {
      if (!script.enabled) {
        continue;
      }
      if (boundTargetId) {
        const boundDevices = this.deps.scriptMetaRepo?.getTargetBindings(script.scriptId) ?? [];
        if (boundDevices.length > 0 && !boundDevices.includes(boundTargetId)) {
          continue;
        }
      }
      const activeVer = this.deps.scriptVersionRepo?.getActive(script.scriptId);
      if (!activeVer) {
        continue;
      }
      const manifest = activeVer.manifest as Partial<ScriptManifest>;
      if (Array.isArray(manifest.entries) && manifest.entries.length > 0) {
        const merged = mergeScriptEntriesState(
          manifest,
          this.deps.scriptMetaRepo?.getEntryEnabledMap(script.scriptId) ?? {},
        );
        for (const entry of merged) {
          const mode = entry.triggerMode ?? manifest.triggerMode;
          const entryPlatforms = entry.platforms ?? manifest.platforms;
          if (
            entry.enabled &&
            mode === "cooldown" &&
            this.supportsPlatform(entryPlatforms, targetPlatform)
          ) {
            ids.push(formatScriptTargetId(script.scriptId, entry.id));
          }
        }
      } else if (
        manifest.triggerMode === "cooldown" &&
        this.supportsPlatform(manifest.platforms, targetPlatform)
      ) {
        ids.push(formatScriptTargetId(script.scriptId));
      }
    }
    return ids;
  }

  collectDefaultQueueSteps(targetPlatform: ScriptPlatform): PipelineStep[] {
    const steps: PipelineStep[] = [];
    for (const script of this.deps.scriptRepo.list()) {
      if (!script.enabled) {
        continue;
      }
      const activeVer = this.deps.scriptVersionRepo?.getActive(script.scriptId);
      if (!activeVer) {
        continue;
      }
      const manifest = activeVer.manifest as Partial<ScriptManifest>;
      if (Array.isArray(manifest.entries) && manifest.entries.length > 0) {
        const merged = mergeScriptEntriesState(
          manifest,
          this.deps.scriptMetaRepo?.getEntryEnabledMap(script.scriptId) ?? {},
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
        manifest.defaultInQueue === true &&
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
   * 统一汇总指定目标当前到期的巡检活动 ID（通过 TargetRuntime.isPatrolEntryDue 区分策略）。
   */
  listDuePatrolTargets(target: ExecutionTargetRef, nowMs = Date.now()): string[] {
    const runtime = this.deps.runtimeRegistry.get(target.kind);
    if (!runtime) {
      return [];
    }
    let resolved: ReturnType<typeof runtime.resolveTarget>;
    try {
      resolved = runtime.resolveTarget(target.id);
    } catch {
      return [];
    }
    if (resolved.deviceRec && !resolved.deviceRec.enabled) {
      return [];
    }
    const candidates = this.collectEnabledPatrolScriptIds(
      resolved.platform,
      target.kind === "device" ? target.id : undefined,
    );
    const dueIds: string[] = [];
    for (const activityId of candidates) {
      const parsed = parseScriptTargetId(activityId);
      const boundDevices = parsed
        ? (this.deps.scriptMetaRepo?.getTargetBindings(parsed.scriptId) ?? [])
        : [];
      let platforms: ScriptPlatform[] | undefined;
      if (parsed) {
        try {
          platforms = this.resolveAndValidateScriptTarget(
            parsed.scriptId,
            parsed.entryId,
          ).platforms;
        } catch {
          platforms = undefined;
        }
      }
      const existing = this.deps.patrolRepo.getEntry(target.id, activityId);
      if (
        runtime.isPatrolEntryDue({
          targetId: target.id,
          scriptId: parsed?.scriptId ?? activityId,
          existing,
          boundDevices,
          platforms,
          nowMs,
        })
      ) {
        dueIds.push(activityId);
      }
    }
    return dueIds;
  }
}
