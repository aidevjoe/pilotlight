import { pathToFileURL } from "node:url";
import { format } from "node:util";
import type { ApprovalCallbackContext, ScriptContext } from "@pilot/script-sdk";
import { createScriptContext, getCurrentStepPath } from "./worker/context-builder.js";
import { hardenNetworkSurface } from "./worker/network-guard.js";
import {
  createWorkerRpcClient,
  type ParentToWorkerMsg,
  RpcError,
  type ScriptRunInitInfo,
} from "./worker/protocol.js";

const rpc = createWorkerRpcClient();

/**
 * 统一桥接脚本内的 `console.debug / log / info / warn / error` 到结构化 IPC 日志通道：
 * - 保持与 `ctx.log.*` 的严格 FIFO 顺序，消除 stdout 与 IPC 并发乱序；
 * - 保留各级别语义（`console.warn` -> `warn`，`console.error` -> `error`），修复此前 stderr 静默丢失；
 * - 自动携带当前 `ctx.log.step` 上下文并经过网关脱敏、长度限制与限流保护。
 */
function patchConsoleToIpc(): void {
  const emitConsole = (level: "debug" | "info" | "warn" | "error", args: unknown[]): void => {
    const message = args.length > 0 ? format(...args) : "";
    if (!message) return;
    const step = getCurrentStepPath();
    rpc.send({
      type: "log",
      ts: Date.now(),
      level,
      kind: "console",
      message,
      ...(step ? { step } : {}),
    });
  };

  console.debug = (...args: unknown[]) => emitConsole("debug", args);
  console.log = (...args: unknown[]) => emitConsole("info", args);
  console.info = (...args: unknown[]) => emitConsole("info", args);
  console.warn = (...args: unknown[]) => emitConsole("warn", args);
  console.error = (...args: unknown[]) => emitConsole("error", args);
}

type ScriptExportTarget =
  | {
      run?: (ctx: ScriptContext) => Promise<unknown> | unknown;
      onApproval?: (
        ctx: ScriptContext,
        approval: ApprovalCallbackContext,
      ) => Promise<unknown> | unknown;
    }
  | ((ctx: ScriptContext) => Promise<unknown> | unknown);

async function invokeExportTarget(
  target: ScriptExportTarget,
  ctx: ScriptContext,
): Promise<unknown> {
  if (target && typeof target === "object") {
    if (ctx.approval && "onApproval" in target && typeof target.onApproval === "function") {
      return await target.onApproval(ctx, ctx.approval);
    }
    if (ctx.approval?.selfCallback) {
      throw new RpcError(
        "APPROVAL_CALLBACK_HANDLER_MISSING",
        "Approval callback (callback: true) requires an onApproval(ctx, approval) handler; falling back to run(ctx) is blocked to prevent recursive approvals.",
      );
    }
    if ("run" in target && typeof target.run === "function") {
      return await target.run(ctx);
    }
  }
  if (typeof target === "function") {
    if (ctx.approval?.selfCallback) {
      throw new RpcError(
        "APPROVAL_CALLBACK_HANDLER_MISSING",
        "Approval callback (callback: true) requires defineScript({ run, onApproval }) with an onApproval(ctx, approval) handler.",
      );
    }
    return await target(ctx);
  }
  throw new Error("Script export must be defineScript({ run }) or a function");
}

async function runScript(
  bundlePath: string,
  params: Record<string, unknown>,
  entryExport?: string,
  runInfo?: ScriptRunInitInfo,
): Promise<void> {
  try {
    const mod = (await import(pathToFileURL(bundlePath).href)) as Record<string, unknown> & {
      default?: ScriptExportTarget;
      run?: (ctx: ScriptContext) => Promise<unknown> | unknown;
    };

    const ctx = createScriptContext(rpc, params, runInfo);
    let output: unknown;
    if (entryExport) {
      const target = mod[entryExport] as ScriptExportTarget | undefined;
      if (!target) {
        throw new RpcError(
          "ENTRY_EXPORT_NOT_FOUND",
          `Entry export '${entryExport}' not found in script bundle`,
        );
      }
      output = await invokeExportTarget(target, ctx);
    } else if (
      mod.default &&
      (typeof mod.default === "object" || typeof mod.default === "function")
    ) {
      output = await invokeExportTarget(mod.default, ctx);
    } else if (typeof mod.run === "function") {
      if (ctx.approval?.selfCallback) {
        throw new RpcError(
          "APPROVAL_CALLBACK_HANDLER_MISSING",
          "Approval callback (callback: true) requires defineScript({ run, onApproval }) with an onApproval(ctx, approval) handler.",
        );
      }
      output = await mod.run(ctx);
    } else {
      throw new Error("Script entry must export default defineScript({ run }) or a function");
    }

    const pendingCount = rpc.pendingCount();
    if (pendingCount > 0) {
      rpc.send({
        type: "log",
        ts: Date.now(),
        level: "warn",
        kind: "lifecycle",
        message: `${pendingCount} pending RPC call(s) were not awaited before the script returned (e.g. missing await on ctx.* calls).`,
      });
    }

    rpc.send({ type: "result", ok: true, output });
  } catch (err) {
    const errorCode =
      err && typeof err === "object" && "code" in err && typeof err.code === "string"
        ? err.code
        : "RUNTIME_ERROR";
    const message = err instanceof Error ? err.message : String(err);
    const stack =
      err instanceof Error && typeof err.stack === "string"
        ? err.stack.split("\n").slice(0, 12).join("\n")
        : undefined;
    rpc.send({
      type: "result",
      ok: false,
      errorCode,
      error: message,
      ...(stack ? { stack } : {}),
    });
  }
}

process.on("unhandledRejection", (reason) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  const stack =
    reason instanceof Error && typeof reason.stack === "string"
      ? reason.stack.split("\n").slice(0, 8).join("\n")
      : undefined;
  rpc.send({
    type: "log",
    ts: Date.now(),
    level: "error",
    kind: "console",
    message: `UnhandledPromiseRejection: ${message}${stack ? `\n${stack}` : ""}`,
  });
});

process.on("message", (raw: ParentToWorkerMsg) => {
  if (!raw || typeof raw !== "object") return;
  if (raw.type === "init") {
    void runScript(raw.bundlePath, raw.params ?? {}, raw.entryExport, raw.runInfo);
    return;
  }
  if (raw.type === "abort") {
    rpc.abort(raw.reason);
    return;
  }
  if (raw.type === "rpc-response") {
    rpc.handleResponse(raw);
  }
});

// 必须在导入脚本 bundle 之前完成网络面加固与 console 桥接（bundle 仅在收到 init 后动态 import）
hardenNetworkSurface();
patchConsoleToIpc();

rpc.send({ type: "ready" });
