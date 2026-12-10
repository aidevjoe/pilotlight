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
    return new OcrError(
      "AUTH_FAILED",
      `OCR service authentication failed (HTTP ${status})${suffix}`,
    );
  }
  if (status === 429) {
    return new OcrError(
      "QUOTA_EXCEEDED",
      `OCR service rate limited or quota exceeded (HTTP 429)${suffix}`,
    );
  }
  if (status >= 500) {
    return new OcrError("HTTP_ERROR", `OCR service error (HTTP ${status})${suffix}`, {
      retryable: true,
    });
  }
  return new OcrError("HTTP_ERROR", `OCR service returned HTTP ${status}${suffix}`, {
    retryable: false,
  });
}

/** 把底层异常收敛成可判定的 OCR 错误，避免上层靠字符串匹配。 */
export function toOcrError(error: unknown, context = "OCR"): OcrError {
  if (isOcrError(error)) {
    return error;
  }
  if (error instanceof Error) {
    const errno = error as NodeJS.ErrnoException;
    if (error.name === "AbortError" || errno.code === "ABORT_ERR") {
      return new OcrError("CANCELLED", `${context} request cancelled`, { cause: error });
    }
    if (errno.code === "ETIMEDOUT" || errno.code === "ESOCKETTIMEDOUT") {
      return new OcrError("TIMEOUT", `${context} request timed out`, {
        cause: error,
        retryable: true,
      });
    }
    if (
      errno.code === "ECONNREFUSED" ||
      errno.code === "ECONNRESET" ||
      errno.code === "EHOSTUNREACH" ||
      errno.code === "ENETUNREACH" ||
      errno.code === "EPIPE"
    ) {
      return new OcrError("NETWORK", `${context} connection failed: ${error.message}`, {
        cause: error,
        retryable: true,
      });
    }
    if (error instanceof TypeError) {
      return new OcrError("NETWORK", `${context} request failed: ${error.message}`, {
        cause: error,
        retryable: true,
      });
    }
    return new OcrError("INVALID_RESPONSE", `${context} failed: ${error.message}`, {
      cause: error,
    });
  }
  return new OcrError("INVALID_RESPONSE", `${context} failed: ${String(error)}`);
}

/** 在线商用 API 的保留位：明确告知未接入，而不是静默退回端侧。 */
export function providerNotImplemented(provider: OcrProvider): OcrError {
  const label =
    provider === "baidu" ? "Baidu OCR" : provider === "aliyun" ? "Aliyun OCR" : String(provider);
  return new OcrError(
    "PROVIDER_NOT_IMPLEMENTED",
    `${label} online API is not yet supported; use a self-hosted/open-source OCR service or on-device OCR`,
  );
}
