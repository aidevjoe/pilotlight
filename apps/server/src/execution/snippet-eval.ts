import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  isHeadlessTargetId,
  type LogKind,
  type LogLevel,
  RunControl,
  type TargetKind,
  type TraceLoggerContract,
  ValidationError,
} from "@pilot/contracts";
import {
  type AiHandle,
  CapabilityGateway,
  compileDraftBundle,
  compileSnippetBundle,
  extractStructuredRunOutput,
  InMemoryArtifactHandle,
  type RunMode,
  type ScriptLogEntry,
  type StoreHandle,
} from "@pilot/script-runner";
import {
  ALL_SCRIPT_PERMISSIONS,
  type ScriptArtifactInfo,
  type ScriptManifest,
  type ScriptPermission,
  type ScriptStoreSetOptions,
} from "@pilot/script-sdk";
import { EnvVarHandle, KvStoreHandle } from "../scripts/session-device-handle.js";
import { ServerSshHandle } from "../scripts/ssh-handle.js";

const DRAFT_SOURCE_EXT_RE = /\.(?:ts|mts|cts|js|mjs|cjs)$/i;

class InMemoryStoreHandle implements StoreHandle {
  private readonly data = new Map<string, { value: unknown; expiresAt?: number }>();

  async get(key: string): Promise<unknown> {
    const entry = this.data.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt !== undefined && Date.now() >= entry.expiresAt) {
      this.data.delete(key);
      return undefined;
    }
    return entry.value;
  }

  async set(key: string, value: unknown, options?: ScriptStoreSetOptions): Promise<void> {
    const ttlSec = options?.ttlSec;
    const expiresAt =
      typeof ttlSec === "number" && Number.isFinite(ttlSec) && ttlSec > 0
        ? Date.now() + ttlSec * 1000
        : undefined;
    this.data.set(key, { value, expiresAt });
  }

  async delete(key: string): Promise<boolean> {
    return this.data.delete(key);
  }

  async list(prefix?: string): Promise<Record<string, unknown>> {
    const now = Date.now();
    const out: Record<string, unknown> = {};
    for (const [key, entry] of this.data.entries()) {
      if (entry.expiresAt !== undefined && now >= entry.expiresAt) {
        this.data.delete(key);
        continue;
      }
      if (prefix && !key.startsWith(prefix)) continue;
      out[key] = entry.value;
    }
    return out;
  }
}

import { readCurrentAppVersion } from "../update-checker.js";
import type { ExecutionQueueManager } from "./queue-manager.js";
import type { TargetRuntimeRegistry } from "./runtime/registry.js";
import type { RunManagerOptions } from "./types.js";

export interface SnippetEvalDraftFile {
  path: string;
  content: string;
}

export interface SnippetEvalInput {
  targetKind?: TargetKind;
  targetId?: string;
  /** `"snippet"` 包装执行选中片段（默认）；`"script"` 直接编译并运行完整草稿脚本。 */
  mode?: "snippet" | "script";
  code?: string;
  entry?: string;
  files?: SnippetEvalDraftFile[];
  language?: "ts" | "js";
  scriptId?: string;
  permissions?: ScriptPermission[];
  accountEnv?: string;
  allowedEnv?: string[];
  timeoutMs?: number;
  dryRun?: boolean;
  params?: Record<string, unknown>;
  includeArtifactContent?: boolean;
  signal?: AbortSignal;
}

export interface SnippetEvalResult {
  ok: boolean;
  output?: unknown;
  structuredOutput?: Record<string, unknown>;
  artifacts?: ScriptArtifactInfo[];
  artifactContents?: Array<ScriptArtifactInfo & { content: Uint8Array }>;
  error?: string;
  errorCode?: string;
  stack?: string;
  durationMs: number;
  logs: Array<{
    ts: number;
    level: LogLevel;
    kind: LogKind;
    message: string;
    reason?: string;
    step?: string;
    meta?: Record<string, unknown>;
  }>;
}

/**
 * IDE 分屏联调：在 L2 沙箱中即时编译并试跑一段选中代码片段，
 * 经由 TargetRuntime 装配目标租约与能力句柄，不污染任务历史表。
 */
export async function executeSnippetEval(
  opts: RunManagerOptions,
  runtimeRegistry: TargetRuntimeRegistry,
  queueManager: ExecutionQueueManager,
  input: SnippetEvalInput,
): Promise<SnippetEvalResult> {
  if (!opts.scriptDriver) {
    throw new ValidationError("L2 script sandbox driver is not initialized; cannot run snippet");
  }

  const targetKind: TargetKind =
    input.targetKind ??
    (input.targetId && !isHeadlessTargetId(input.targetId) ? "device" : "headless");
  const runtime = runtimeRegistry.require(targetKind);
  const target = runtime.resolveTarget(input.targetId);

  const mode = input.mode === "script" ? "script" : "snippet";
  const maxTimeoutMs = mode === "script" ? 120_000 : 60_000;
  const defaultTimeoutMs = mode === "script" ? 60_000 : 20_000;
  const timeoutMs = Math.max(
    1_000,
    Math.min(maxTimeoutMs, Math.floor(input.timeoutMs ?? defaultTimeoutMs) || defaultTimeoutMs),
  );
  const allowedPermSet = new Set<string>(ALL_SCRIPT_PERMISSIONS);
  const hasExplicitPermissions = Array.isArray(input.permissions);
  let permissions: ScriptPermission[] = (input.permissions ?? []).filter((p) =>
    allowedPermSet.has(p),
  );
  const scriptRecord = input.scriptId ? opts.scriptRepo.getById(input.scriptId) : undefined;
  if (!hasExplicitPermissions) {
    permissions = scriptRecord?.manifest.permissions
      ? (scriptRecord.manifest.permissions.filter((p) =>
          allowedPermSet.has(p),
        ) as ScriptPermission[])
      : runtime.getDefaultSnippetPermissions();
  }

  const snippetLease = runtime.acquireSnippetLease({
    target,
    timeoutMs,
    isBusy: () => queueManager.isTargetBusy(target.kind, target.id),
  });

  const logs: SnippetEvalResult["logs"] = [];
  const pushLog = (entry: ScriptLogEntry) => {
    // 留出余量容纳 CapabilityGateway 的超限告警与应急 error/lifecycle 预算
    if (logs.length >= 260) return;
    logs.push({
      ts: entry.ts ?? Date.now(),
      level: entry.level,
      kind: entry.kind ?? "log",
      message: entry.message,
      ...(entry.reason ? { reason: entry.reason } : {}),
      ...(entry.step ? { step: entry.step } : {}),
      ...(entry.meta ? { meta: entry.meta } : {}),
    });
  };

  const memTrace: TraceLoggerContract = {
    debug: (msg, meta, opts) =>
      pushLog({ ts: opts?.ts, level: "debug", kind: "log", message: msg, step: opts?.step, meta }),
    info: (msg, meta, opts) =>
      pushLog({ ts: opts?.ts, level: "info", kind: "log", message: msg, step: opts?.step, meta }),
    warn: (msg, meta, opts) =>
      pushLog({ ts: opts?.ts, level: "warn", kind: "log", message: msg, step: opts?.step, meta }),
    error: (msg, meta, opts) =>
      pushLog({ ts: opts?.ts, level: "error", kind: "log", message: msg, step: opts?.step, meta }),
    act: (msg, reason, meta, opts) =>
      pushLog({
        ts: opts?.ts,
        level: "info",
        kind: "action",
        message: msg,
        reason: reason ?? opts?.reason,
        step: opts?.step,
        meta,
      }),
    decide: (msg, reason, meta, opts) =>
      pushLog({
        ts: opts?.ts,
        level: "info",
        kind: "decision",
        message: msg,
        reason: reason ?? opts?.reason,
        step: opts?.step,
        meta,
      }),
    lifecycle: (level, msg, meta, opts) =>
      pushLog({ ts: opts?.ts, level, kind: "lifecycle", message: msg, step: opts?.step, meta }),
    console: (level, msg, meta, opts) =>
      pushLog({ ts: opts?.ts, level, kind: "console", message: msg, step: opts?.step, meta }),
    step: (level, msg, meta, opts) =>
      pushLog({ ts: opts?.ts, level, kind: "step", message: msg, step: opts?.step, meta }),
  };

  const evalDir = await fsp.mkdtemp(path.join(os.tmpdir(), "pilot-eval-"));
  const evalRunId = `eval-${Date.now()}-${randomUUID().slice(0, 6)}`;
  const control = new RunControl();
  const onExternalAbort = () => control.stop("Client aborted");
  if (input.signal) {
    if (input.signal.aborted) {
      control.stop("Client aborted");
    } else {
      input.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  try {
    const activeVer =
      input.scriptId && opts.scriptVersionRepo
        ? opts.scriptVersionRepo.getActive(input.scriptId)
        : undefined;
    const activeManifest = activeVer?.manifest as Partial<ScriptManifest> | undefined;
    if (input.scriptId && activeVer) {
      let assetDir = activeVer.installDir;
      try {
        const onDisk = await opts.scriptInstaller?.getVersion(input.scriptId, activeVer.version);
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
              if (mode === "script" && DRAFT_SOURCE_EXT_RE.test(entry.name)) continue;
              await fsp.copyFile(srcPath, dstPath);
            }
          }
        };
        await copyAssets(assetDir, evalDir).catch(() => undefined);
      }
    }

    const resolvedEntry =
      input.entry?.trim() || (input.language === "js" ? "index.js" : "index.ts");
    let bundlePath: string;
    if (mode === "script") {
      const draftFiles =
        input.files && input.files.length > 0
          ? input.files
          : input.code !== undefined
            ? [{ path: resolvedEntry, content: input.code }]
            : [];
      if (draftFiles.length === 0) {
        throw new ValidationError("Draft script files cannot be empty");
      }
      ({ bundlePath } = await compileDraftBundle({
        entry: resolvedEntry,
        files: draftFiles,
        workDir: evalDir,
      }));
    } else {
      const snippetCode = input.code ?? "";
      if (!snippetCode.trim()) {
        throw new ValidationError("Snippet code cannot be empty");
      }
      ({ bundlePath } = await compileSnippetBundle({
        code: snippetCode,
        language: input.language,
        workDir: evalDir,
        permissions,
      }));
    }

    const dryRun = Boolean(input.dryRun);
    const appCfg = opts.configRepo.getConfig();
    const gatewayLimits = appCfg.scriptGateway;
    const runMode: RunMode = dryRun ? "dryRun" : "live";
    const resolvedAccountEnv = input.accountEnv?.trim() || activeManifest?.accountEnv;
    const resolvedAllowedEnv = Array.from(
      new Set([
        ...(resolvedAccountEnv ? [resolvedAccountEnv] : []),
        ...(input.allowedEnv ?? []).map((v) => v.trim()).filter(Boolean),
        ...(activeManifest?.allowedEnv ?? []),
        ...(activeManifest?.entries?.flatMap((e) => [
          ...(e.accountEnv ? [e.accountEnv] : []),
          ...(e.allowedEnv ?? []),
        ]) ?? []),
      ]),
    );
    const envBindings = input.scriptId
      ? opts.scriptMetaRepo?.getEnvBindings(input.scriptId)
      : undefined;
    const accountBinding = resolvedAccountEnv ? envBindings?.[resolvedAccountEnv] : undefined;
    const scopedAccountEntry =
      resolvedAccountEnv && opts.envRepo
        ? accountBinding?.targetEnvId
          ? (() => {
              const rec = opts.envRepo.getById(accountBinding.targetEnvId);
              return rec?.enabled ? rec : undefined;
            })()
          : opts.envRepo.listByName(accountBinding?.targetName ?? resolvedAccountEnv, {
              enabledOnly: true,
            })[0]
        : undefined;
    const manifest: ScriptManifest = {
      id: input.scriptId || (mode === "script" ? "__eval_draft" : "__eval_snippet"),
      name: mode === "script" ? "Draft script" : "Ad-hoc snippet",
      version: "1.0.0",
      entry:
        mode === "script"
          ? resolvedEntry
          : input.language === "js"
            ? "__eval_entry.js"
            : "__eval_entry.ts",
      permissions,
      ...(resolvedAccountEnv ? { accountEnv: resolvedAccountEnv } : {}),
      ...(resolvedAllowedEnv.length > 0 ? { allowedEnv: resolvedAllowedEnv } : {}),
      timeoutMs,
    };

    const capabilities = await snippetLease.createCapabilities({
      evalRunId,
      ...(input.scriptId ? { scriptId: input.scriptId } : {}),
      permissions,
      dryRun,
      runMode,
      control,
      trace: memTrace,
    });

    const memArtifacts = opts.artifactStore
      ? (opts.artifactStore.createHandle(evalRunId, "dryRun") as InMemoryArtifactHandle)
      : new InMemoryArtifactHandle();
    const aiService = opts.aiService;
    const aiHandle: AiHandle | undefined = aiService
      ? {
          capabilities: () => aiService.getCapabilities(),
          ask: (req) =>
            aiService.ask({
              ...req,
              runId: evalRunId,
              scriptId: input.scriptId ?? (mode === "script" ? "__eval_draft" : "__eval_snippet"),
            }),
          vision: (req) =>
            aiService.vision({
              ...req,
              runId: evalRunId,
              scriptId: input.scriptId ?? (mode === "script" ? "__eval_draft" : "__eval_snippet"),
            }),
          locate: (req) =>
            aiService.locate({
              ...req,
              runId: evalRunId,
              scriptId: input.scriptId ?? (mode === "script" ? "__eval_draft" : "__eval_snippet"),
            }),
        }
      : undefined;
    const sshHandle = opts.sshProfileRepo
      ? new ServerSshHandle({
          sshProfileRepo: opts.sshProfileRepo,
          auditRepo: opts.auditRepo,
          runMode,
          runId: evalRunId,
          maxTimeoutMs: timeoutMs,
        })
      : undefined;
    const gateway = new CapabilityGateway({
      manifest,
      scriptId: input.scriptId,
      ...(resolvedAllowedEnv.length > 0 ? { allowedEnv: resolvedAllowedEnv } : {}),
      ...(capabilities.device ? { device: capabilities.device } : {}),
      store:
        input.scriptId && opts.kvRepo
          ? new KvStoreHandle(
              opts.kvRepo,
              input.scriptId,
              runMode,
              scopedAccountEntry ? scopedAccountEntry.id : undefined,
            )
          : new InMemoryStoreHandle(),
      env: opts.envRepo
        ? new EnvVarHandle(
            opts.envRepo,
            runMode,
            memTrace,
            scopedAccountEntry
              ? { envId: scopedAccountEntry.id, envName: scopedAccountEntry.name }
              : undefined,
            undefined,
            envBindings,
          )
        : undefined,
      notify: capabilities.notify,
      ...(capabilities.interact ? { interact: capabilities.interact } : {}),
      artifacts: memArtifacts,
      ...(aiHandle
        ? {
            ai: aiHandle,
            maxAiCallsPerRun: aiService?.getRoutingConfig().maxCallsPerRun,
          }
        : {}),
      ...(sshHandle ? { ssh: sshHandle } : {}),
      logger: {
        log: (entry) => pushLog(entry),
      },
      signal: control.signal,
      rateLimit: {
        maxCallsPerSecond: gatewayLimits.maxCallsPerSecond,
        maxCallsTotal: gatewayLimits.maxCallsTotal,
      },
      maxLogEntries: Math.min(200, gatewayLimits.maxLogEntries),
      logLevel: gatewayLimits.logLevel,
      httpPolicy: {
        maxTimeoutMs: gatewayLimits.httpMaxTimeoutMs,
        allowProxyFakeIp: gatewayLimits.allowProxyFakeIp === true,
        ...(gatewayLimits.httpProxy?.trim()
          ? { defaultProxy: gatewayLimits.httpProxy.trim() }
          : {}),
        ...(gatewayLimits.httpNoProxy?.trim() ? { noProxy: gatewayLimits.httpNoProxy.trim() } : {}),
      },
      scriptDir: evalDir,
    });

    const res = await opts.scriptDriver.run({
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
        targetKind: target.kind,
        targetId: target.id,
        pilotVersion: readCurrentAppVersion(),
        startedAt: Date.now(),
        ...(scopedAccountEntry
          ? {
              account: {
                envId: scopedAccountEntry.id,
                envName: scopedAccountEntry.name,
                ...(scopedAccountEntry.remark ? { remark: scopedAccountEntry.remark } : {}),
                ...(scopedAccountEntry.tags ? { tags: scopedAccountEntry.tags } : {}),
              },
            }
          : {}),
      },
    });

    const safeReturnOutput = gateway.redactUnknown(res.output);
    const safeRunOutput = gateway.redactUnknown(gateway.getRunOutput());
    const structuredOutput = extractStructuredRunOutput(safeRunOutput, safeReturnOutput);
    const artifactList: ScriptArtifactInfo[] = memArtifacts.items.map(
      ({ artifactId, name, mimeType, sizeBytes }) => ({
        artifactId,
        name,
        mimeType,
        sizeBytes,
      }),
    );

    const artifactContents = input.includeArtifactContent
      ? memArtifacts.items.map((a) => ({
          artifactId: a.artifactId,
          name: a.name,
          mimeType: a.mimeType,
          sizeBytes: a.sizeBytes,
          content: a.content,
        }))
      : undefined;

    return {
      ok: res.ok,
      output: safeReturnOutput ?? structuredOutput,
      ...(structuredOutput ? { structuredOutput } : {}),
      ...(artifactList.length > 0 ? { artifacts: artifactList } : {}),
      ...(artifactContents && artifactContents.length > 0 ? { artifactContents } : {}),
      error: res.error !== undefined ? gateway.redactText(res.error) : undefined,
      errorCode: res.errorCode,
      ...(res.stack !== undefined ? { stack: gateway.redactText(res.stack) } : {}),
      durationMs: res.durationMs,
      logs,
    };
  } finally {
    opts.artifactStore?.releaseDryRun(evalRunId);
    input.signal?.removeEventListener("abort", onExternalAbort);
    snippetLease.release();
    await fsp.rm(evalDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
