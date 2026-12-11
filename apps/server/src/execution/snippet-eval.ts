import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  type DeviceRecord,
  type RunTargetType,
  type TraceLoggerContract,
  ValidationError,
  isTextInputCapable,
} from "@pilot/contracts";
import { RunControl } from "@pilot/core";
import { CapabilityGateway, type RunMode, compileSnippetBundle } from "@pilot/script-runner";
import {
  ALL_SCRIPT_PERMISSIONS,
  type ScriptManifest,
  type ScriptPermission,
} from "@pilot/script-sdk";
import {
  EnvVarHandle,
  KvStoreHandle,
  SessionDeviceHandle,
  SessionNotifyHandle,
  TraceNotifyHandle,
} from "../scripts/session-device-handle.js";
import type { DeviceSessionManager } from "./device-session.js";
import type { ExecutionQueueManager } from "./queue-manager.js";
import { LEASE_TTL_MS, type RunManagerOptions } from "./types.js";

export interface SnippetEvalInput {
  targetType?: RunTargetType;
  deviceId?: string;
  code: string;
  language?: "ts" | "js";
  scriptId?: string;
  permissions?: ScriptPermission[];
  timeoutMs?: number;
  dryRun?: boolean;
  params?: Record<string, unknown>;
}

export interface SnippetEvalResult {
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
}

/**
 * IDE 分屏联调：在 L2 沙箱中即时编译并试跑一段选中代码片段，
 * 复用设备会话、租约锁、实时手势轨迹广播（device:action），但不污染任务历史表。
 */
export async function executeSnippetEval(
  opts: RunManagerOptions,
  deviceSessions: DeviceSessionManager,
  queueManager: ExecutionQueueManager,
  input: SnippetEvalInput,
): Promise<SnippetEvalResult> {
  const targetType: RunTargetType = input.targetType ?? (input.deviceId ? "device" : "headless");
  if (!opts.scriptDriver) {
    throw new ValidationError("L2 script sandbox driver is not initialized; cannot run snippet");
  }

  let deviceRec: DeviceRecord | undefined;
  if (targetType === "device") {
    if (!input.deviceId) {
      throw new ValidationError("deviceId is required for device snippet runs");
    }
    deviceRec = deviceSessions.getDeviceOrThrow(input.deviceId);
    const busyState = queueManager.isDeviceBusy(input.deviceId);
    if (busyState.busy) {
      throw new ValidationError(
        `Device ${deviceRec.name} is busy (${busyState.ownerLabel ?? "running"}); try running the snippet later`,
      );
    }
  }

  const timeoutMs = Math.max(
    1_000,
    Math.min(60_000, Math.floor(input.timeoutMs ?? 20_000) || 20_000),
  );
  const allowedPermSet = new Set<string>(ALL_SCRIPT_PERMISSIONS);
  let permissions: ScriptPermission[] = (input.permissions ?? []).filter((p) =>
    allowedPermSet.has(p),
  );
  const scriptRecord = input.scriptId ? opts.scriptRepo.getById(input.scriptId) : undefined;
  if (permissions.length === 0) {
    permissions = scriptRecord?.manifest.permissions
      ? (scriptRecord.manifest.permissions.filter((p) =>
          allowedPermSet.has(p),
        ) as ScriptPermission[])
      : targetType === "headless"
        ? ["http.outbound", "kv.rw", "notify.send"]
        : ["device.read", "ocr.read", "device.input"];
  }

  let leaseToken: string | undefined;
  if (targetType === "device" && deviceRec) {
    const lease = opts.leaseRepo.tryAcquire({
      deviceId: deviceRec.deviceId,
      ownerLabel: "IDE snippet run",
      ttlMs: Math.min(LEASE_TTL_MS, timeoutMs + 15_000),
    });
    if (!lease.acquired || !lease.lease) {
      throw new ValidationError("Failed to acquire device lease; please retry later");
    }
    leaseToken = lease.lease.leaseToken;
  }

  const logs: SnippetEvalResult["logs"] = [];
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
    if (input.scriptId && opts.scriptVersionRepo) {
      const activeVer = opts.scriptVersionRepo.getActive(input.scriptId);
      if (activeVer) {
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
    const appCfg = opts.configRepo.getConfig();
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

    let deviceHandle: SessionDeviceHandle | undefined;
    let notifyHandle: SessionNotifyHandle | TraceNotifyHandle = new TraceNotifyHandle(
      memTrace,
      (evt) => opts.eventBus.emit("notification:emit", evt),
      { runId: evalRunId },
      runMode,
    );

    if (targetType === "device" && deviceRec) {
      const needsOcr = permissions.includes("ocr.read");
      const session = await deviceSessions.resolveDeviceSession({
        deviceId: deviceRec.deviceId,
        runId: evalRunId,
        activityId: "__eval_snippet",
        dryRun,
        skipOcrEnsure: !needsOcr,
        trace: memTrace,
        control,
      });

      if (opts.textInput && isTextInputCapable(session.device)) {
        const textInputFn = opts.textInput;
        session.device.setTextInput((text) => textInputFn(session.device.deviceId, text));
      }

      const resolvedDevice = deviceRec;
      deviceHandle = new SessionDeviceHandle(
        session,
        session.device,
        session.screen,
        resolvedDevice.name,
        async () =>
          deviceSessions.ensureDeviceUnlocked(resolvedDevice, session.device, memTrace, {
            context: "Lock screen detected during snippet run; auto-unlocked",
          }),
        undefined,
        undefined,
        (evt) => {
          opts.eventBus.emit("device:action", evt);
        },
      );
      notifyHandle = new SessionNotifyHandle(session, runMode);
    }

    const gateway = new CapabilityGateway({
      manifest,
      ...(deviceHandle ? { device: deviceHandle } : {}),
      store:
        input.scriptId && opts.kvRepo
          ? new KvStoreHandle(opts.kvRepo, input.scriptId, runMode)
          : undefined,
      env: opts.envRepo ? new EnvVarHandle(opts.envRepo, runMode, memTrace) : undefined,
      notify: notifyHandle,
      logger: {
        log: (level, message, meta, reason) => pushLog(level, message, meta, reason),
      },
      signal: control.signal,
      rateLimit: {
        maxCallsPerSecond: gatewayLimits.maxCallsPerSecond,
        maxCallsTotal: gatewayLimits.maxCallsTotal,
      },
      maxLogEntries: Math.min(200, gatewayLimits.maxLogEntries),
      httpPolicy: {
        maxTimeoutMs: gatewayLimits.httpMaxTimeoutMs,
      },
      scriptDir: evalDir,
      iconDetector: opts.iconDetector,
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
        targetType,
        startedAt: Date.now(),
      },
    });

    return {
      ok: res.ok,
      output: gateway.redactUnknown(res.output),
      error: res.error !== undefined ? gateway.redactText(res.error) : undefined,
      errorCode: res.errorCode,
      durationMs: res.durationMs,
      logs,
    };
  } finally {
    if (deviceRec && leaseToken) {
      opts.leaseRepo.release(deviceRec.deviceId, leaseToken);
    }
    await fsp.rm(evalDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
