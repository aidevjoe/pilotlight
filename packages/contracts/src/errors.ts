export class MtkError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, details?: Record<string, unknown>, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = new.target.name;
    this.code = code;
    this.details = details;
  }
}

export class DeviceOfflineError extends MtkError {
  constructor(deviceId: string, message?: string, cause?: unknown) {
    super(
      "DEVICE_OFFLINE",
      message ?? `Device ${deviceId} is offline or unreachable`,
      { deviceId },
      cause,
    );
  }
}

export class LeaseBusyError extends MtkError {
  constructor(deviceId: string, ownerLabel?: string) {
    super(
      "LEASE_BUSY",
      ownerLabel
        ? `Device ${deviceId} is currently in use by ${ownerLabel}`
        : `Device ${deviceId} is busy with another task`,
      { deviceId, ownerLabel },
    );
  }
}

/**
 * 任务停止的来源。用于区分「用户主动取消」（预期行为，不按失败告警）与
 * 租约丢失 / 控制面关闭等异常中止（需要告警）。禁止用 reason 文案字符串判断。
 */
export type RunStopOrigin = "user" | "lease-lost" | "shutdown" | "internal";

export class RunStoppedError extends MtkError {
  readonly origin: RunStopOrigin;

  constructor(runId?: string, reason = "Task stopped by user", origin: RunStopOrigin = "internal") {
    super("RUN_STOPPED", reason, { ...(runId ? { runId } : {}), origin });
    this.origin = origin;
  }
}

export class TaskTimeoutError extends MtkError {
  constructor(taskKey: string, timeoutMs: number) {
    super("TASK_TIMEOUT", `Task ${taskKey} timed out (>${timeoutMs}ms)`, { taskKey, timeoutMs });
  }
}

export class RpcError extends MtkError {
  readonly rpcCode?: number;

  constructor(
    message: string,
    rpcCode?: number,
    details?: Record<string, unknown>,
    cause?: unknown,
  ) {
    super("RPC_ERROR", message, { rpcCode, ...details }, cause);
    this.rpcCode = rpcCode;
  }
}

export class AssetIntegrityError extends MtkError {
  constructor(assetId: string, message: string, details?: Record<string, unknown>) {
    super("ASSET_INTEGRITY_ERROR", message, { assetId, ...details });
  }
}

export class ValidationError extends MtkError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("VALIDATION_ERROR", message, details);
  }
}
