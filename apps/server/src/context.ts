import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type AppConfig,
  type AppLocale,
  DEFAULT_ALERT_EVENTS,
  DEFAULT_HEADLESS_ALERT_EVENTS,
  DEFAULT_NOTIFICATION_RULE_ID,
  normalizeAppLocale,
  type PlatformAdapter,
} from "@pilot/contracts";
import { AiService, createMessageCatalog, NotificationService, TypedEventBus } from "@pilot/core";
import { MarketClient } from "@pilot/script-market";
import { L2SubprocessDriver, ScriptInstaller } from "@pilot/script-runner";
import {
  AdminAuthRepository,
  AiProviderRepository,
  ApprovalRepository,
  AuditRepository,
  AuthTokenRepository,
  ConfigRepository,
  CookieSyncRepository,
  DeviceRepository,
  EnvRepository,
  KvRepository,
  LeaseRepository,
  MarketSourceRepository,
  NotificationRepository,
  NotificationRuleRepository,
  PatrolRepository,
  RunRepository,
  ScheduleRepository,
  ScriptMetaRepository,
  ScriptRepository,
  ScriptVersionRepository,
  type SqliteDatabase,
  SshProfileRepository,
  WebhookRepository,
  WebPushRepository,
} from "@pilot/storage";
import { CookieSyncPullScheduler } from "./cookie-sync/pull-sync.js";
import {
  type DeviceConnectionState,
  type DeviceConnectionStatus,
  DeviceModule,
} from "./device/device-module.js";
import { ApprovalAttachmentStore } from "./execution/approval-attachment-store.js";
import { ApprovalManager } from "./execution/approval-manager.js";
import { RunArtifactStore } from "./execution/artifact-store.js";
import { RunManager, type SessionFactory } from "./execution/run-manager.js";
import { HeadlessTargetRuntime } from "./execution/runtime/headless-runtime.js";
import { TargetRuntimeRegistry } from "./execution/runtime/registry.js";
import { SchedulerDaemon } from "./execution/scheduler-daemon.js";
import { SseEventHub } from "./realtime/sse-hub.js";
import type { ScrcpyClientFactory } from "./realtime/ws-scrcpy.js";
import { readCurrentAppVersion } from "./update-checker.js";
import { parseBoolEnv } from "./utils.js";

export type { DeviceConnectionState, DeviceConnectionStatus };
export { DeviceModule };

export type PilotRuntimeMode = "full" | "headless";

export function resolveRuntimeMode(raw?: string): PilotRuntimeMode {
  return raw?.trim().toLowerCase() === "headless" ? "headless" : "full";
}

const DEFAULT_RULES_SEEDED_NS = "system";
const DEFAULT_RULES_SEEDED_KEY = "notification_rules.seeded";

const tContext = createMessageCatalog({
  "en-US": {
    "notify.defaultRuleName": "Default Notifications",
  },
  "zh-CN": {
    "notify.defaultRuleName": "默认通知",
  },
});

function ensureDefaultNotificationRule(
  ruleRepo: NotificationRuleRepository,
  kvRepo: KvRepository,
  mode: PilotRuntimeMode,
  locale: AppLocale,
): void {
  if (kvRepo.get<boolean>(DEFAULT_RULES_SEEDED_NS, DEFAULT_RULES_SEEDED_KEY)) {
    return;
  }
  if (ruleRepo.list().length === 0) {
    const events =
      mode === "headless" ? [...DEFAULT_HEADLESS_ALERT_EVENTS] : [...DEFAULT_ALERT_EVENTS];
    ruleRepo.upsert({
      ruleId: DEFAULT_NOTIFICATION_RULE_ID,
      name: tContext(locale, "notify.defaultRuleName"),
      enabled: true,
      events,
      minSeverity: "info",
      targetIds: [],
      channelIds: [],
      cooldownSeconds: 60,
    });
  }
  kvRepo.set(DEFAULT_RULES_SEEDED_NS, DEFAULT_RULES_SEEDED_KEY, true);
}

export interface ControlPlaneContext {
  db: SqliteDatabase;
  runtimeDir: string;
  mode: PilotRuntimeMode;
  deviceRepo: DeviceRepository;
  leaseRepo: LeaseRepository;
  configRepo: ConfigRepository;
  scheduleRepo: ScheduleRepository;
  patrolRepo: PatrolRepository;
  runRepo: RunRepository;
  artifactStore: RunArtifactStore;
  scriptRepo: ScriptRepository;
  scriptVersionRepo: ScriptVersionRepository;
  scriptMetaRepo: ScriptMetaRepository;
  marketSourceRepo: MarketSourceRepository;
  kvRepo: KvRepository;
  envRepo: EnvRepository;
  cookieSyncRepo: CookieSyncRepository;
  notificationRepo: NotificationRepository;
  notificationRuleRepo: NotificationRuleRepository;
  webPushRepo: WebPushRepository;
  approvalRepo: ApprovalRepository;
  authTokenRepo: AuthTokenRepository;
  adminAuthRepo: AdminAuthRepository;
  aiProviderRepo: AiProviderRepository;
  sshProfileRepo: SshProfileRepository;
  auditRepo: AuditRepository;
  webhookRepo: WebhookRepository;
  authPolicy: { required: boolean; disabled: boolean };
  aiService: AiService;
  notificationService: NotificationService;
  approvalManager: ApprovalManager;
  scriptInstaller: ScriptInstaller;
  scriptDriver: L2SubprocessDriver;
  marketClient: MarketClient;
  eventBus: TypedEventBus;
  sseHub: SseEventHub;
  runtimeRegistry: TargetRuntimeRegistry;
  /** 可插拔物理设备模块；仅在 `mode === "full"` 时挂载，`PILOT_MODE=headless` 下为 `undefined`。 */
  deviceModule?: DeviceModule;
  runManager: RunManager;
  schedulerDaemon: SchedulerDaemon;
  cookieSyncPullScheduler: CookieSyncPullScheduler;
  applyConfigUpdate(prev: AppConfig, next: AppConfig): Promise<void>;
  /** 记录浏览器最近访问的控制台根地址，作为未显式配置 publicBaseUrl 时的通知跳转回退。 */
  recordObservedOrigin(origin: string): void;
  /** 返回生效的控制台访问根地址（优先 console.publicBaseUrl，其次自动推断的浏览器访问地址）。 */
  getEffectivePublicBaseUrl(): string | undefined;
  assetsDir: string;
  webDistDir?: string;
}

export function createControlPlaneContext(options: {
  db: SqliteDatabase;
  platformAdapter?: PlatformAdapter;
  assetsDir: string;
  runtimeDir?: string;
  mode?: PilotRuntimeMode;
  webDistDir?: string;
  scrcpyClientFactory?: ScrcpyClientFactory;
  sessionFactory?: SessionFactory;
  authPolicy?: { required?: boolean; disabled?: boolean };
}): ControlPlaneContext {
  const { db, assetsDir, webDistDir } = options;
  const mode: PilotRuntimeMode = options.mode ?? "full";
  const runtimeDir =
    options.runtimeDir ??
    (db.path === ":memory:"
      ? path.join(os.tmpdir(), "pilotlight-runtime", randomUUID().slice(0, 8))
      : path.dirname(path.resolve(db.path)));

  const deviceRepo = new DeviceRepository(db);
  const leaseRepo = new LeaseRepository(db);
  const configRepo = new ConfigRepository(db);
  const scheduleRepo = new ScheduleRepository(db);
  const patrolRepo = new PatrolRepository(db);
  const runRepo = new RunRepository(db);
  const artifactStore = new RunArtifactStore(runtimeDir, runRepo);
  const scriptRepo = new ScriptRepository(db);
  const scriptVersionRepo = new ScriptVersionRepository(db);
  const scriptMetaRepo = new ScriptMetaRepository(db);
  const marketSourceRepo = new MarketSourceRepository(db);
  const kvRepo = new KvRepository(db);
  const envRepo = new EnvRepository(db);
  envRepo.setOnEnvRestored((envIds) => {
    patrolRepo.resumeByEnvIds(envIds);
  });
  const cookieSyncRepo = new CookieSyncRepository(db);
  const notificationRepo = new NotificationRepository(db);
  const notificationRuleRepo = new NotificationRuleRepository(db);
  ensureDefaultNotificationRule(
    notificationRuleRepo,
    kvRepo,
    mode,
    normalizeAppLocale(configRepo.getConfig().console?.locale),
  );
  const webPushRepo = new WebPushRepository(db);
  const approvalRepo = new ApprovalRepository(db);
  const authTokenRepo = new AuthTokenRepository(db);
  const adminAuthRepo = new AdminAuthRepository(db);
  const aiProviderRepo = new AiProviderRepository(db);
  const sshProfileRepo = new SshProfileRepository(db);
  const auditRepo = new AuditRepository(db);
  const aiService = new AiService({
    repo: aiProviderRepo,
    onInvoke: (ev) => {
      const scriptId = ev.scriptId?.trim() || undefined;
      const isSnippetEval = scriptId === "__eval_snippet";
      const isDraftEval = scriptId === "__eval_draft";
      const scriptName =
        scriptId && !isSnippetEval && !isDraftEval
          ? scriptRepo.getById(scriptId)?.name?.trim()
          : undefined;
      auditRepo.append({
        actorType: "system",
        ...(scriptId ? { actorId: scriptId } : {}),
        actorLabel: isSnippetEval
          ? "Snippet Eval"
          : isDraftEval
            ? "Draft Script"
            : scriptId
              ? `Script · ${scriptName || scriptId}`
              : "AI Service",
        category: "ai",
        action: `ai.${ev.method}`,
        resourceType: "ai_provider",
        resourceId: ev.providerId,
        resourceName: ev.providerName,
        outcome: ev.ok ? "success" : "failure",
        summary: ev.ok
          ? `AI ${ev.method} via ${ev.providerName ?? "unknown"} (${ev.model ?? "unknown"})${ev.hasImage ? " [image]" : ""}`
          : `AI ${ev.method} failed (${ev.errorCode ?? "AI_PROVIDER_ERROR"})${ev.hasImage ? " [image]" : ""}`,
        detail: {
          method: ev.method,
          ...(ev.model ? { model: ev.model } : {}),
          ...(ev.runId ? { runId: ev.runId } : {}),
          ...(ev.scriptId ? { scriptId: ev.scriptId } : {}),
          hasImage: ev.hasImage,
          ...(ev.imageBytes !== undefined ? { imageBytes: ev.imageBytes } : {}),
          ...(ev.promptPreview ? { promptPreview: ev.promptPreview } : {}),
          durationMs: ev.durationMs,
          ...(ev.usage ? { usage: ev.usage } : {}),
          ...(ev.failoverFrom?.length ? { failoverFrom: ev.failoverFrom } : {}),
          ...(ev.errorCode ? { errorCode: ev.errorCode } : {}),
          ...(ev.errorMessage ? { errorMessage: ev.errorMessage } : {}),
        },
      });
    },
  });
  const webhookRepo = new WebhookRepository(db);
  const authPolicy = {
    required: Boolean(options.authPolicy?.required),
    disabled: Boolean(options.authPolicy?.disabled),
  };

  let observedPublicBaseUrl: string | undefined;
  const isLoopbackOrigin = (origin: string): boolean => {
    try {
      const host = new URL(origin).hostname.toLowerCase();
      return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
    } catch {
      return true;
    }
  };
  const recordObservedOrigin = (raw: string): void => {
    const trimmed = raw.trim().replace(/\/+$/, "");
    if (!trimmed) return;
    let normalized: string;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
      normalized = parsed.origin;
    } catch {
      return;
    }
    if (
      observedPublicBaseUrl &&
      !isLoopbackOrigin(observedPublicBaseUrl) &&
      isLoopbackOrigin(normalized)
    ) {
      return;
    }
    observedPublicBaseUrl = normalized;
  };
  const getEffectivePublicBaseUrl = (): string | undefined =>
    configRepo.getConfig().console?.publicBaseUrl?.trim() || observedPublicBaseUrl;

  const eventBus = new TypedEventBus();
  const notificationService = new NotificationService({
    notificationRepo,
    ruleRepo: notificationRuleRepo,
    webPushRepo,
    getPublicBaseUrl: getEffectivePublicBaseUrl,
    resolveRunAttachments: (runId) => {
      // 优先取脚本通过 ctx.run.addArtifact 写入的最新图片产物
      const artifacts = runRepo.listArtifacts(runId);
      const imageArtifacts = artifacts.filter((a) => a.mimeType.toLowerCase().startsWith("image/"));
      const latestImage = imageArtifacts[imageArtifacts.length - 1];
      if (latestImage) {
        const buf = artifactStore.readContent(latestImage);
        if (buf && buf.byteLength > 0) {
          return [
            {
              name: latestImage.name,
              mimeType: latestImage.mimeType,
              bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
              sizeBytes: buf.byteLength,
            },
          ];
        }
      }
      // 其次兜底取设备执行失败自动采集的故障现场快照
      const snap = runRepo.getFailureSnapshot(runId);
      if (snap && snap.image.byteLength > 0) {
        const ext = snap.mime.includes("png") ? "png" : snap.mime.includes("webp") ? "webp" : "jpg";
        return [
          {
            name: `failure-${runId}.${ext}`,
            mimeType: snap.mime || "image/jpeg",
            bytes: snap.image,
            sizeBytes: snap.image.byteLength,
          },
        ];
      }
      return undefined;
    },
    listRunsForDigest: (windowStartMs, windowEndMs) =>
      runRepo
        .listRuns({ sinceMs: windowStartMs, limit: 5000 })
        .filter((r) => r.startedAt <= windowEndMs),
    getLocale: () => normalizeAppLocale(configRepo.getConfig().console?.locale),
    resolveTargetName: (targetKind, targetId) =>
      targetKind === "device" ? deviceRepo.getById(targetId)?.name : undefined,
  });
  notificationService.attachToEventBus(eventBus);

  const currentPilotVersion = readCurrentAppVersion();
  const scriptInstaller = new ScriptInstaller({
    // runtimeDir 即脚本根目录：<runtime>/scripts/<scriptId>/<version>
    runtimeDir: path.join(runtimeDir, "scripts"),
    currentPilotVersion,
  });
  const scriptDriver = new L2SubprocessDriver({
    defaultTimeoutMs: 30_000,
    defaultMemoryLimitMb: 128,
  });
  const marketClient = new MarketClient({
    allowPrivateNetworks: parseBoolEnv(process.env.PILOT_MARKET_ALLOW_PRIVATE_NETWORKS),
    allowProxyFakeIp: () => configRepo.getConfig().scriptGateway.allowProxyFakeIp === true,
    currentPilotVersion,
  });
  for (const src of marketSourceRepo.list({ enabledOnly: true })) {
    const effectiveLocation = src.resolvedLocation ?? src.location;
    marketClient.addSource(
      src.kind === "local"
        ? {
            id: src.id,
            name: src.name,
            kind: "local",
            dirPath: effectiveLocation,
            enabled: src.enabled,
          }
        : {
            id: src.id,
            name: src.name,
            kind: "http",
            indexUrl: effectiveLocation,
            enabled: src.enabled,
          },
    );
  }

  const sseHub = new SseEventHub(eventBus, runRepo);
  const approvalAttachmentStore = new ApprovalAttachmentStore(runtimeDir);
  const approvalManager = new ApprovalManager({
    approvalRepo,
    eventBus,
    auditRepo,
    attachmentStore: approvalAttachmentStore,
    resolveRunArtifact: (runId, artifactId) => {
      const dryRunArtifact = artifactStore.readDryRunArtifact(runId, artifactId);
      if (dryRunArtifact) {
        return dryRunArtifact;
      }
      const artifact = runRepo.getArtifact(runId, artifactId);
      if (!artifact || artifact.runId !== runId) {
        return undefined;
      }
      const buf = artifactStore.readContent(artifact);
      if (!buf) {
        return undefined;
      }
      return {
        name: artifact.name,
        mimeType: artifact.mimeType,
        bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
      };
    },
  });
  // 清理上次进程异常退出/重启遗留的阻塞式（mode='wait'）审批，保留异步审批，并清理孤儿附件目录
  approvalManager.cancelOrphanedWaitApprovals();
  if (fs.existsSync(approvalAttachmentStore.rootDir)) {
    void approvalManager.cleanupOrphanAttachments({ maxMtimeMs: Date.now() });
  }

  const runtimeRegistry = new TargetRuntimeRegistry();
  runtimeRegistry.register(
    new HeadlessTargetRuntime({
      configRepo,
      eventBus,
      approvalManager,
    }),
  );

  // 仅在 full 模式下装配物理设备子系统；headless 模式下完全零设备依赖初始化。
  const deviceModule =
    mode === "full"
      ? new DeviceModule({
          assetsDir,
          runtimeDir,
          platformAdapter: options.platformAdapter,
          scrcpyClientFactory: options.scrcpyClientFactory,
          sessionFactory: options.sessionFactory,
          deviceRepo,
          leaseRepo,
          configRepo,
          scheduleRepo,
          patrolRepo,
          runRepo,
          artifactStore,
          eventBus,
          approvalManager,
        })
      : undefined;

  if (deviceModule) {
    runtimeRegistry.register(deviceModule.runtime);
  }

  const cookieSyncPullScheduler = new CookieSyncPullScheduler();

  const runManager = new RunManager({
    configRepo,
    patrolRepo,
    runRepo,
    artifactStore,
    scriptRepo,
    scriptVersionRepo,
    scriptMetaRepo,
    kvRepo,
    envRepo,
    scriptInstaller,
    scriptDriver,
    aiService,
    sshProfileRepo,
    auditRepo,
    notificationRepo,
    approvalManager,
    eventBus,
    runtimeRegistry,
    deviceRepo: deviceModule ? deviceRepo : undefined,
    gateway: deviceModule?.gateway,
    deviceSessions: deviceModule?.deviceSessions,
    interventions: deviceModule?.interventions,
    onEnvUnhealthy: (envId) => cookieSyncPullScheduler.triggerForExpiredEnv(envId),
  });

  approvalManager.setTriggerScriptHandler(async (spec, options) => {
    const summary = await runManager.startScriptRun({
      targetKind: spec.targetKind,
      targetId: spec.targetId,
      scriptId: spec.scriptId,
      entryId: spec.entryId,
      params: spec.params,
      redactSecrets: options?.redactSecrets,
      approval: options?.approvalContext,
    });
    return { runId: summary.runId };
  });

  const schedulerDaemon = new SchedulerDaemon({
    scheduleRepo,
    runRepo,
    artifactStore,
    configRepo,
    adminAuthRepo,
    auditRepo,
    notificationService,
    approvalManager,
    runManager,
    runtimeRegistry,
  });

  const ctx: ControlPlaneContext = {
    db,
    runtimeDir,
    mode,
    deviceRepo,
    leaseRepo,
    configRepo,
    scheduleRepo,
    patrolRepo,
    runRepo,
    artifactStore,
    scriptRepo,
    scriptVersionRepo,
    scriptMetaRepo,
    marketSourceRepo,
    kvRepo,
    envRepo,
    cookieSyncRepo,
    notificationRepo,
    notificationRuleRepo,
    webPushRepo,
    approvalRepo,
    authTokenRepo,
    adminAuthRepo,
    aiProviderRepo,
    sshProfileRepo,
    auditRepo,
    webhookRepo,
    authPolicy,
    aiService,
    notificationService,
    approvalManager,
    scriptInstaller,
    scriptDriver,
    marketClient,
    eventBus,
    sseHub,
    runtimeRegistry,
    deviceModule,
    runManager,
    schedulerDaemon,
    cookieSyncPullScheduler,
    async applyConfigUpdate(prev, next) {
      await deviceModule?.applyConfigUpdate(prev, next);
    },
    recordObservedOrigin,
    getEffectivePublicBaseUrl,
    assetsDir,
    webDistDir,
  };
  cookieSyncPullScheduler.attachContext(ctx);
  return ctx;
}
