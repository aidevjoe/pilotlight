import { type RunStopOrigin, RunStoppedError } from "./errors.js";

export class RunControl {
  private readonly controller = new AbortController();
  private stopReason = "";
  private stopOrigin: RunStopOrigin | undefined;

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get shouldStop(): boolean {
    return this.controller.signal.aborted;
  }

  get reason(): string {
    return this.stopReason;
  }

  /** 停止来源；未停止时为 undefined。调用方应据此区分用户取消与异常中止。 */
  get origin(): RunStopOrigin | undefined {
    return this.stopOrigin;
  }

  get stoppedByUser(): boolean {
    return this.stopOrigin === "user";
  }

  stop(reason = "Stopped by user", origin: RunStopOrigin = "internal"): void {
    if (this.controller.signal.aborted) {
      return;
    }
    this.stopReason = reason;
    this.stopOrigin = origin;
    this.controller.abort(new RunStoppedError(undefined, reason, origin));
  }

  check(runId?: string): void {
    if (this.controller.signal.aborted) {
      throw new RunStoppedError(
        runId,
        this.stopReason || "Task stopped",
        this.stopOrigin ?? "internal",
      );
    }
  }
}

export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export async function defaultCancellableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    if (signal?.aborted) {
      throw new RunStoppedError();
    }
    return;
  }
  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new RunStoppedError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new RunStoppedError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
