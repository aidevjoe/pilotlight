import { pathToFileURL } from "node:url";
import type { ScriptContext } from "@pilot/script-sdk";
import { createScriptContext } from "./worker/context-builder.js";
import { hardenNetworkSurface } from "./worker/network-guard.js";
import {
  createWorkerRpcClient,
  type ParentToWorkerMsg,
  RpcError,
  type ScriptRunInitInfo,
} from "./worker/protocol.js";

const rpc = createWorkerRpcClient();

type ScriptExportTarget =
  | { run?: (ctx: ScriptContext) => Promise<unknown> | unknown }
  | ((ctx: ScriptContext) => Promise<unknown> | unknown);

async function invokeExportTarget(
  target: ScriptExportTarget,
  ctx: ScriptContext,
): Promise<unknown> {
  if (target && typeof target === "object" && "run" in target && typeof target.run === "function") {
    return await target.run(ctx);
  }
  if (typeof target === "function") {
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
      typeof mod.default === "object" &&
      "run" in mod.default &&
      typeof mod.default.run === "function"
    ) {
      output = await mod.default.run(ctx);
    } else if (typeof mod.default === "function") {
      output = await mod.default(ctx);
    } else if (typeof mod.run === "function") {
      output = await mod.run(ctx);
    } else {
      throw new Error("Script entry must export default defineScript({ run }) or a function");
    }

    rpc.send({ type: "result", ok: true, output });
  } catch (err) {
    const errorCode =
      err && typeof err === "object" && "code" in err && typeof err.code === "string"
        ? err.code
        : "RUNTIME_ERROR";
    const message = err instanceof Error ? err.message : String(err);
    rpc.send({ type: "result", ok: false, errorCode, error: message });
  }
}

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

// 必须在导入脚本 bundle 之前完成网络面加固（bundle 仅在收到 init 后动态 import）
hardenNetworkSurface();

rpc.send({ type: "ready" });
