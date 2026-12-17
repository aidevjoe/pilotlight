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

export class DeviceConnectionError extends MtkError {
  constructor(deviceId: string, message?: string, cause?: unknown) {
    super(
      "DEVICE_CONNECTION_ERROR",
      message ?? `Failed to connect to device ${deviceId}`,
      { deviceId },
      cause,
    );
  }
}

const NETWORK_ERRNO_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EPIPE",
  "ECONNABORTED",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

/**
 * 基于结构化错误类与系统错误码判断是否为设备离线 / 连接层异常，
 * 取代脆弱的中英文子串匹配。
 */
export function isDeviceConnectionError(error: unknown, depth = 0): boolean {
  if (!error || depth > 3) {
    return false;
  }
  if (error instanceof DeviceConnectionError || error instanceof DeviceOfflineError) {
    return true;
  }
  if (
    error instanceof MtkError &&
    (error.code === "DEVICE_OFFLINE" || error.code === "DEVICE_CONNECTION_ERROR")
  ) {
    return true;
  }
  if (typeof error === "object") {
    const rec = error as { code?: unknown; cause?: unknown };
    if (typeof rec.code === "string") {
      if (
        rec.code === "DEVICE_OFFLINE" ||
        rec.code === "DEVICE_CONNECTION_ERROR" ||
        NETWORK_ERRNO_CODES.has(rec.code)
      ) {
        return true;
      }
    }
    if (rec.cause !== undefined) {
      return isDeviceConnectionError(rec.cause, depth + 1);
    }
  }
  return false;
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

/**
 * 服务端 HTTP API 返回的结构化错误码（位于响应体 `error` 字段）。
 * 后端统一返回结构化 `error` + 可选 `params` + 英文调试 `message`，由前端按当前界面语言渲染。
 */
export const API_ERROR_CODES = [
  "INVALID_CREDENTIALS",
  "TOO_MANY_REQUESTS",
  "FORBIDDEN",
  "ALREADY_INITIALIZED",
  "NOT_INITIALIZED",
  "SETUP_REQUIRED",
  "UNAUTHORIZED",
  "VALIDATION_ERROR",
  "DEVICE_MODULE_DISABLED",
  "NOT_FOUND",
  "PAYLOAD_TOO_LARGE",
  "INVALID_MANIFEST",
  "MALFORMED_URI",
  "DEVICE_OFFLINE",
  "DEVICE_CONNECTION_ERROR",
  "LEASE_BUSY",
  "TASK_TIMEOUT",
  "INTERNAL_ERROR",
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];
