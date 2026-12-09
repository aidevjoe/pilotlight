import type { OcrProvider } from "@pilot/contracts";

/** OCR 统一的失败分类，便于上层决定是否重试、以及在界面上给出可操作提示。 */
export type OcrErrorCode =
  | "AUTH_FAILED"
  | "QUOTA_EXCEEDED"
  | "HTTP_ERROR"
  | "TIMEOUT"
  | "NETWORK"
  | "INVALID_RESPONSE"
  | "UNSUPPORTED"
  | "CANCELLED"
  | "PROVIDER_NOT_IMPLEMENTED";

const RETRYABLE: ReadonlySet<OcrErrorCode> = new Set<OcrErrorCode>([
  "TIMEOUT",
  "NETWORK",
  "HTTP_ERROR",
]);

export interface OcrErrorOptions {
  retryable?: boolean;
  detail?: string;
  cause?: unknown;
}

export class OcrError extends Error {
  readonly code: OcrErrorCode;
  readonly retryable: boolean;
  readonly detail?: string;

  constructor(code: OcrErrorCode, message: string, options: OcrErrorOptions = {}) {
    super(message, { cause: options.cause });
    this.name = "OcrError";
    this.code = code;
    this.retryable = options.retryable ?? RETRYABLE.has(code);
    this.detail = options.detail;
  }
}

export function isOcrError(value: unknown): value is OcrError {
  return value instanceof OcrError;
}

/** HTTP 状态码 → 错误分类；4xx 默认不重试，429/5xx 可重试。 */
export function ocrErrorFromStatus(status: number, body?: string): OcrError {
  const snippet = (body ?? "").trim().slice(0, 200);
  const suffix = snippet ? `：${snippet}` : "";
  if (status === 401 || status === 403) {
    return new OcrError("AUTH_FAILED", `OCR 服务鉴权失败（HTTP ${status}）${suffix}`);
  }
  if (status === 429) {
    return new OcrError("QUOTA_EXCEEDED", `OCR 服务限流或额度用尽（HTTP 429）${suffix}`);
  }
  if (status >= 500) {
    return new OcrError("HTTP_ERROR", `OCR 服务异常（HTTP ${status}）${suffix}`, {
      retryable: true,
    });
  }
  return new OcrError("HTTP_ERROR", `OCR 服务返回 HTTP ${status}${suffix}`, { retryable: false });
}

/** 把底层异常收敛成可判定的 OCR 错误，避免上层靠字符串匹配。 */
export function toOcrError(error: unknown, context = "OCR"): OcrError {
  if (isOcrError(error)) {
    return error;
  }
  if (error instanceof Error) {
    const errno = error as NodeJS.ErrnoException;
    if (error.name === "AbortError" || errno.code === "ABORT_ERR") {
      return new OcrError("CANCELLED", `${context} 请求已取消`, { cause: error });
    }
    if (errno.code === "ETIMEDOUT" || errno.code === "ESOCKETTIMEDOUT") {
      return new OcrError("TIMEOUT", `${context} 请求超时`, { cause: error, retryable: true });
    }
    if (
      errno.code === "ECONNREFUSED" ||
      errno.code === "ECONNRESET" ||
      errno.code === "EHOSTUNREACH" ||
      errno.code === "ENETUNREACH" ||
      errno.code === "EPIPE"
    ) {
      return new OcrError("NETWORK", `${context} 连接失败：${error.message}`, {
        cause: error,
        retryable: true,
      });
    }
    if (error instanceof TypeError) {
      return new OcrError("NETWORK", `${context} 请求失败：${error.message}`, {
        cause: error,
        retryable: true,
      });
    }
    return new OcrError("INVALID_RESPONSE", `${context} 失败：${error.message}`, { cause: error });
  }
  return new OcrError("INVALID_RESPONSE", `${context} 失败：${String(error)}`);
}

/** 在线商用 API 的保留位：明确告知未接入，而不是静默退回端侧。 */
export function providerNotImplemented(provider: OcrProvider): OcrError {
  const label =
    provider === "baidu" ? "百度 OCR" : provider === "aliyun" ? "阿里云 OCR" : String(provider);
  return new OcrError(
    "PROVIDER_NOT_IMPLEMENTED",
    `${label} 在线接口尚未接入，当前版本请使用「自有/开源 OCR 服务」或端侧识别`,
  );
}
