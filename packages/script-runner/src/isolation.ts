import { fork } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { LogKind, LogLevel } from "@pilot/contracts";
import type { ScriptManifest, ScriptParamsSchema } from "@pilot/script-sdk";
import type { CapabilityGateway } from "./gateway.js";
import { validateScriptParams } from "./manifest.js";
import { BLOCKED_MODULE_ROOTS } from "./worker/network-guard.js";
import type { ScriptRunInitInfo } from "./worker/protocol.js";

export type { ScriptRunInitInfo };

const RESULT_EXIT_GRACE_MS = 2_000;
const BLOCKED_MODULE_RE = new RegExp(
  `^(?:node:)?(?:${[...BLOCKED_MODULE_ROOTS].join("|")})(?:\\/.*)?$`,
);
const NETWORK_GUARD_LOADER = `data:text/javascript,${encodeURIComponent(
  `import { registerHooks } from "node:module";
const BLOCKED_RE = new RegExp(${JSON.stringify(BLOCKED_MODULE_RE.source)});
registerHooks({
  resolve(specifier, context, nextResolve) {
    const clean = String(specifier).split(/[?#]/, 1)[0];
    if (BLOCKED_RE.test(clean)) {
      const err = new Error("PERMISSION_DENIED: direct network module " + specifier);
      err.code = "PERMISSION_DENIED";
      throw err;
    }
    return nextResolve(specifier, context);
  },
});`,
)}`;

export type TerminationReason = "completed" | "timeout" | "abort" | "oom" | "error";

export interface RunIsolatedInput {
  manifest: ScriptManifest;
  scriptDir: string;
  bundlePath: string;
  entryExport?: string;
  paramsSchema?: ScriptParamsSchema;
  params?: Record<string, unknown>;
  timeoutMs?: number;
  signal?: AbortSignal;
  gateway: CapabilityGateway;
  memoryLimitMb?: number;
  runInfo?: ScriptRunInitInfo;
}

export interface RunIsolatedResult {
  ok: boolean;
  output?: unknown;
  error?: string;
  errorCode?: string;
  stack?: string;
  durationMs: number;
  terminatedBy: TerminationReason;
  exitCode?: number | null;
  exitSignal?: NodeJS.Signals | null;
  stderr?: string;
}

export interface IsolationDriver {
  readonly kind: "L2-subprocess" | "L3-container";
  run(input: RunIsolatedInput): Promise<RunIsolatedResult>;
}

interface WorkerToParentMsg {
  type: "ready" | "rpc-request" | "log" | "log-redact" | "run-output" | "result";
  id?: string;
  method?: string;
  params?: Record<string, unknown>;
  ts?: number;
  level?: LogLevel;
  kind?: LogKind;
  message?: string;
  reason?: string;
  step?: string;
  meta?: Record<string, unknown>;
  secret?: string;
  data?: Record<string, unknown>;
  ok?: boolean;
  output?: unknown;
  error?: string;
  errorCode?: string;
  stack?: string;
}

function resolveWorkerPath(): string {
  const hereDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(hereDir, "./worker.js"),
    path.resolve(hereDir, "../dist/worker.js"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return fs.realpathSync(candidate);
    }
  }
  throw new Error(
    `Compiled worker.js not found (checked ${candidates.join(", ")}). Run tsc -b first.`,
  );
}

export interface L2SubprocessDriverOptions {
  defaultTimeoutMs?: number;
  defaultMemoryLimitMb?: number;
  workerPath?: string;
}

/**
 * L2 Subprocess Sandbox Driver:
 * - Spawns an isolated Node process with `--permission`
 * - Grants read-only access ONLY to the worker entrypoint and the script's own install directory
 * - Denies fs write, child_process, worker_threads, native addons, wasi, and inspector
 * - Caps V8 heap via `--max-old-space-size` (default 128 MB)
 * - Enforces hard `SIGKILL` on timeout or `AbortSignal`
 */
export class L2SubprocessDriver implements IsolationDriver {
  readonly kind = "L2-subprocess" as const;
  private readonly defaultTimeoutMs: number;
  private readonly defaultMemoryLimitMb: number;
  private readonly customWorkerPath?: string;

  constructor(options: L2SubprocessDriverOptions = {}) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000;
    this.defaultMemoryLimitMb = options.defaultMemoryLimitMb ?? 128;
    this.customWorkerPath = options.workerPath;
  }

  async run(input: RunIsolatedInput): Promise<RunIsolatedResult> {
    const startedAt = Date.now();
    if (input.signal?.aborted) {
      return {
        ok: false,
        error: "Script execution aborted before start",
        errorCode: "ABORTED",
        durationMs: 0,
        terminatedBy: "abort",
      };
    }

    let resolvedParams: Record<string, unknown>;
    try {
      resolvedParams = validateScriptParams(
        input.paramsSchema ?? input.manifest.params,
        input.params ?? {},
      );
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        errorCode: "INVALID_PARAMS",
        durationMs: Date.now() - startedAt,
        terminatedBy: "error",
      };
    }

    const realWorkerPath = this.customWorkerPath
      ? fs.realpathSync(this.customWorkerPath)
      : resolveWorkerPath();
    const realScriptDir = fs.realpathSync(input.scriptDir);
    const realBundlePath = fs.realpathSync(input.bundlePath);
    if (!realBundlePath.startsWith(realScriptDir + path.sep)) {
      return {
        ok: false,
        error: "Bundle path must reside inside scriptDir",
        errorCode: "INVALID_BUNDLE_PATH",
        durationMs: Date.now() - startedAt,
        terminatedBy: "error",
      };
    }

    const timeoutMs = input.timeoutMs ?? input.manifest.timeoutMs ?? this.defaultTimeoutMs;
    const memoryLimitMb = input.memoryLimitMb ?? this.defaultMemoryLimitMb;

    const workerSubdir = path.join(path.dirname(realWorkerPath), "worker");
    const realWorkerSubdir = fs.existsSync(workerSubdir) ? fs.realpathSync(workerSubdir) : null;

    const execArgv = [
      "--permission",
      `--allow-fs-read=${realWorkerPath}`,
      ...(realWorkerSubdir ? [`--allow-fs-read=${realWorkerSubdir}`] : []),
      `--allow-fs-read=${realScriptDir}`,
      `--max-old-space-size=${memoryLimitMb}`,
      `--import=${NETWORK_GUARD_LOADER}`,
    ];

    return new Promise<RunIsolatedResult>((resolve) => {
      const child = fork(realWorkerPath, [], {
        execArgv,
        cwd: realScriptDir,
        env: { NODE_ENV: "production" },
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      });

      let settled = false;
      let forcedReason: "timeout" | "abort" | undefined;
      let workerResult: {
        ok: boolean;
        output?: unknown;
        error?: string;
        errorCode?: string;
        stack?: string;
      } | null = null;
      let stderrBuf = "";
      let stdoutLineBuf = "";
      let stderrLineBuf = "";
      let initialized = false;

      const flushStreamRemainders = () => {
        const stdoutTail = stdoutLineBuf.trim();
        stdoutLineBuf = "";
        if (stdoutTail) {
          input.gateway.emitLog({
            level: "info",
            kind: "console",
            message: stdoutTail,
            meta: { source: "stdout" },
          });
        }
        const stderrTail = stderrLineBuf.trim();
        stderrLineBuf = "";
        if (stderrTail) {
          input.gateway.emitLog({
            level: "error",
            kind: "console",
            message: stderrTail,
            meta: { source: "stderr" },
          });
        }
      };

      let timer: NodeJS.Timeout | undefined;
      let exitGraceTimer: NodeJS.Timeout | undefined;
      let timerStartedAt = Date.now();
      let remainingTimeoutMs = timeoutMs;
      let pausedCount = 0;

      const startTimer = () => {
        if (settled || forcedReason || workerResult || pausedCount > 0) return;
        clearTimeout(timer);
        timerStartedAt = Date.now();
        timer = setTimeout(
          () => {
            killHard("timeout");
          },
          Math.max(100, remainingTimeoutMs),
        );
      };

      const pauseTimer = () => {
        if (pausedCount === 0 && timer) {
          clearTimeout(timer);
          timer = undefined;
          remainingTimeoutMs = Math.max(100, remainingTimeoutMs - (Date.now() - timerStartedAt));
        }
        pausedCount += 1;
      };

      const resumeTimer = () => {
        pausedCount = Math.max(0, pausedCount - 1);
        if (pausedCount === 0) {
          startTimer();
        }
      };

      const finish = (res: RunIsolatedResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(exitGraceTimer);
        input.signal?.removeEventListener("abort", onAbort);
        flushStreamRemainders();
        resolve(res);
      };

      const killHard = (reason: "timeout" | "abort") => {
        if (settled || forcedReason) return;
        forcedReason = reason;
        clearTimeout(timer);
        if (child.connected) {
          try {
            child.send({ type: "abort", reason });
          } catch {
            // ignore broken IPC channel
          }
        }
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore if already exited
        }
      };

      const onAbort = () => killHard("abort");
      input.signal?.addEventListener("abort", onAbort, { once: true });

      startTimer();

      const MAX_STREAM_LINE_BUF_CHARS = 256 * 1024;
      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutLineBuf += chunk.toString("utf8");
        let nl = stdoutLineBuf.indexOf("\n");
        while (nl >= 0) {
          const line = stdoutLineBuf.slice(0, nl).trim();
          stdoutLineBuf = stdoutLineBuf.slice(nl + 1);
          if (line) {
            input.gateway.emitLog({
              level: "info",
              kind: "console",
              message: line,
              meta: { source: "stdout" },
            });
          }
          nl = stdoutLineBuf.indexOf("\n");
        }
        if (stdoutLineBuf.length > MAX_STREAM_LINE_BUF_CHARS) {
          const truncated = stdoutLineBuf.slice(0, MAX_STREAM_LINE_BUF_CHARS).trim();
          stdoutLineBuf = "";
          if (truncated) {
            input.gateway.emitLog({
              level: "warn",
              kind: "console",
              message: `${truncated} [stdout line truncated]`,
              meta: { source: "stdout", truncated: true },
            });
          }
        }
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        if (stderrBuf.length < 16_384) {
          stderrBuf += text.slice(0, Math.max(0, 16_384 - stderrBuf.length));
        }
        stderrLineBuf += text;
        let nl = stderrLineBuf.indexOf("\n");
        while (nl >= 0) {
          const line = stderrLineBuf.slice(0, nl).trim();
          stderrLineBuf = stderrLineBuf.slice(nl + 1);
          if (line) {
            input.gateway.emitLog({
              level: "error",
              kind: "console",
              message: line,
              meta: { source: "stderr" },
            });
          }
          nl = stderrLineBuf.indexOf("\n");
        }
        if (stderrLineBuf.length > MAX_STREAM_LINE_BUF_CHARS) {
          const truncated = stderrLineBuf.slice(0, MAX_STREAM_LINE_BUF_CHARS).trim();
          stderrLineBuf = "";
          if (truncated) {
            input.gateway.emitLog({
              level: "error",
              kind: "console",
              message: `${truncated} [stderr line truncated]`,
              meta: { source: "stderr", truncated: true },
            });
          }
        }
      });

      child.on("message", (msg: WorkerToParentMsg) => {
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "ready" && !initialized) {
          initialized = true;
          try {
            child.send({
              type: "init",
              bundlePath: realBundlePath,
              entryExport: input.entryExport,
              params: resolvedParams,
              runInfo: input.runInfo ?? {
                runId: "",
                entryId: input.entryExport,
                dryRun: false,
                startedAt,
                targetKind: "device",
                targetId: "",
                pilotVersion: "",
              },
            });
          } catch (err) {
            killHard("abort");
            finish({
              ok: false,
              error: err instanceof Error ? err.message : String(err),
              errorCode: "IPC_ERROR",
              durationMs: Date.now() - startedAt,
              terminatedBy: "error",
            });
          }
          return;
        }

        if (msg.type === "log-redact") {
          if (typeof msg.secret === "string") {
            input.gateway.addRedactedSecret(msg.secret);
          }
          return;
        }

        if (msg.type === "log") {
          // 独立通道直接入库，不走 handleRequest，避免占用设备操作速率上限
          input.gateway.emitLog({
            ts: typeof msg.ts === "number" && Number.isFinite(msg.ts) ? msg.ts : undefined,
            level: msg.level ?? "info",
            kind: msg.kind ?? "log",
            message: String(msg.message ?? ""),
            reason: msg.reason,
            step: msg.step,
            meta: msg.meta,
          });
          return;
        }

        if (msg.type === "run-output") {
          if (msg.data && typeof msg.data === "object" && !Array.isArray(msg.data)) {
            input.gateway.mergeRunOutput(msg.data);
          }
          return;
        }

        if (msg.type === "rpc-request" && msg.id && msg.method) {
          const reqId = msg.id;
          const shouldPauseTimer =
            msg.method === "human.wait" || msg.method === "interact.waitForApproval";
          if (shouldPauseTimer) {
            pauseTimer();
          }
          void input.gateway
            .handleRequest({ id: reqId, method: msg.method, params: msg.params })
            .then((res) => {
              if (child.connected && !forcedReason) {
                try {
                  child.send({ type: "rpc-response", ...res });
                } catch {
                  // child exited while responding
                }
              }
            })
            .finally(() => {
              if (shouldPauseTimer) {
                resumeTimer();
              }
            });
          return;
        }

        if (msg.type === "result") {
          workerResult = {
            ok: Boolean(msg.ok),
            output: msg.output,
            error: msg.error,
            errorCode: msg.errorCode,
            stack: typeof msg.stack === "string" ? msg.stack : undefined,
          };
          clearTimeout(timer);
          timer = undefined;
          // Disconnect IPC so worker process exits cleanly once result is received.
          if (child.connected) {
            child.disconnect();
          }
          // 若脚本遗留未 unref 的定时器，短宽限期后强杀子进程并保留已收到的 workerResult
          exitGraceTimer = setTimeout(() => {
            if (!settled) {
              try {
                child.kill("SIGKILL");
              } catch {
                // ignore if already exited
              }
            }
          }, RESULT_EXIT_GRACE_MS);
          exitGraceTimer.unref();
        }
      });

      child.on("error", (err) => {
        finish({
          ok: false,
          error: err.message,
          errorCode: "SPAWN_ERROR",
          durationMs: Date.now() - startedAt,
          terminatedBy: "error",
          stderr: stderrBuf || undefined,
        });
      });

      child.on("exit", (exitCode, exitSignal) => {
        const durationMs = Date.now() - startedAt;
        if (forcedReason === "timeout") {
          finish({
            ok: false,
            error: `Script execution timed out after ${timeoutMs}ms (SIGKILL)`,
            errorCode: "TIMEOUT",
            durationMs,
            terminatedBy: "timeout",
            exitCode,
            exitSignal,
            stderr: stderrBuf || undefined,
          });
          return;
        }
        if (forcedReason === "abort") {
          finish({
            ok: false,
            error: "Script execution aborted (SIGKILL)",
            errorCode: "ABORTED",
            durationMs,
            terminatedBy: "abort",
            exitCode,
            exitSignal,
            stderr: stderrBuf || undefined,
          });
          return;
        }
        if (workerResult) {
          finish({
            ok: workerResult.ok,
            output: workerResult.output,
            error: workerResult.error,
            errorCode: workerResult.errorCode,
            ...(workerResult.stack ? { stack: workerResult.stack } : {}),
            durationMs,
            terminatedBy: workerResult.ok ? "completed" : "error",
            exitCode,
            exitSignal,
            stderr: stderrBuf || undefined,
          });
          return;
        }

        const isOom =
          exitSignal === "SIGABRT" ||
          /heap out of memory|Allocation failed|JavaScript heap/i.test(stderrBuf);
        if (isOom) {
          finish({
            ok: false,
            error: `Script exceeded memory limit (${memoryLimitMb}MB)`,
            errorCode: "OOM",
            durationMs,
            terminatedBy: "oom",
            exitCode,
            exitSignal,
            stderr: stderrBuf || undefined,
          });
          return;
        }

        finish({
          ok: false,
          error:
            stderrBuf.trim() ||
            `Worker exited unexpectedly (code=${exitCode}, signal=${exitSignal})`,
          errorCode: "WORKER_CRASHED",
          durationMs,
          terminatedBy: "error",
          exitCode,
          exitSignal,
          stderr: stderrBuf || undefined,
        });
      });
    });
  }
}

export interface L3ContainerConfig {
  runtime: "gvisor" | "kata" | "runc";
  image: string;
  networkMode: "none" | "egress-proxy";
  memoryMb: number;
  cpuMillicores: number;
  readonlyRootfs: boolean;
  seccompProfile?: string;
}

/**
 * L3 Container Sandbox Driver (interface + placeholder for public-market
 * multi-tenant isolation using gVisor / Kata / rootless OCI containers).
 */
export class L3ContainerDriver implements IsolationDriver {
  readonly kind = "L3-container" as const;
  readonly config: L3ContainerConfig;

  constructor(config: Partial<L3ContainerConfig> = {}) {
    this.config = {
      runtime: config.runtime ?? "gvisor",
      image: config.image ?? "pilotlight/script-sandbox:node24",
      networkMode: config.networkMode ?? "none",
      memoryMb: config.memoryMb ?? 128,
      cpuMillicores: config.cpuMillicores ?? 500,
      readonlyRootfs: config.readonlyRootfs ?? true,
      seccompProfile: config.seccompProfile ?? "pilot-script-seccomp.json",
    };
  }

  async checkAvailability(): Promise<{ available: boolean; reason: string }> {
    return {
      available: false,
      reason: `L3 container runtime (${this.config.runtime}) is not provisioned in this host environment`,
    };
  }

  async run(input: RunIsolatedInput): Promise<RunIsolatedResult> {
    const availability = await this.checkAvailability();
    return {
      ok: false,
      error: `${availability.reason} (script=${input.manifest.id}@${input.manifest.version})`,
      errorCode: "L3_NOT_AVAILABLE",
      durationMs: 0,
      terminatedBy: "error",
    };
  }
}
