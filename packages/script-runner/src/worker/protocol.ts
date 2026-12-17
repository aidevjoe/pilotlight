import type { ApprovalCallbackContext, ScriptRunInfo } from "@pilot/script-sdk";

/** 通过 IPC 传给 Worker 的只读运行元信息（不含运行期注入的方法；`pilotVersion` 缺省为空串以兼容旧调用方）。 */
export type ScriptRunInitInfo = Omit<
  ScriptRunInfo,
  "setOutput" | "saveArtifact" | "pilotVersion"
> & {
  readonly pilotVersion?: string;
  readonly approval?: ApprovalCallbackContext;
};

export interface RpcResponseMsg {
  type: "rpc-response";
  id: string;
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string };
}

export interface InitMsg {
  type: "init";
  bundlePath: string;
  entryExport?: string;
  params: Record<string, unknown>;
  runInfo?: ScriptRunInitInfo;
}

export interface AbortMsg {
  type: "abort";
  reason?: string;
}

export type ParentToWorkerMsg = RpcResponseMsg | InitMsg | AbortMsg;

export class RpcError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "RpcError";
    this.code = code;
  }
}

export interface WorkerRpcClient {
  readonly signal: AbortSignal;
  send(msg: Record<string, unknown>): void;
  call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  sleep(ms: number): Promise<void>;
  sleepRandom(minMs: number, maxMs: number): Promise<void>;
  abort(reason?: string): void;
  handleResponse(msg: RpcResponseMsg): void;
  pendingCount(): number;
}

export function createWorkerRpcClient(): WorkerRpcClient {
  const pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (err: Error) => void }
  >();
  let nextId = 1;
  const abortController = new AbortController();

  const send = (msg: Record<string, unknown>): void => {
    if (typeof process.send === "function") {
      process.send(msg);
    }
  };

  const call = <T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> => {
    if (abortController.signal.aborted) {
      return Promise.reject(new RpcError("ABORTED", "Script execution aborted"));
    }
    const id = String(nextId++);
    return new Promise<T>((resolve, reject) => {
      pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      send({ type: "rpc-request", id, method, params });
    });
  };

  const sleep = (ms: number): Promise<void> => {
    if (abortController.signal.aborted) {
      return Promise.reject(new RpcError("ABORTED", "Script execution aborted"));
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(new RpcError("ABORTED", "Script execution aborted"));
      };
      const timer = setTimeout(
        () => {
          abortController.signal.removeEventListener("abort", onAbort);
          resolve();
        },
        Math.max(0, ms),
      );
      abortController.signal.addEventListener("abort", onAbort, { once: true });
    });
  };

  const sleepRandom = (minMs: number, maxMs: number): Promise<void> => {
    const lo = Math.max(0, Math.min(minMs, maxMs));
    const hi = Math.max(lo, Math.max(minMs, maxMs));
    const delay = lo + Math.random() * (hi - lo);
    return sleep(Math.round(delay));
  };

  const abort = (reason?: string): void => {
    abortController.abort(new Error(reason ?? "Aborted"));
    for (const [, waiter] of pending) {
      waiter.reject(new RpcError("ABORTED", "Script execution aborted"));
    }
    pending.clear();
  };

  const handleResponse = (msg: RpcResponseMsg): void => {
    const waiter = pending.get(msg.id);
    if (!waiter) return;
    pending.delete(msg.id);
    if (msg.ok) {
      waiter.resolve(msg.result);
    } else {
      waiter.reject(
        new RpcError(msg.error?.code ?? "RPC_ERROR", msg.error?.message ?? "RPC failed"),
      );
    }
  };

  return {
    signal: abortController.signal,
    send,
    call,
    sleep,
    sleepRandom,
    abort,
    handleResponse,
    pendingCount: () => pending.size,
  };
}
