import type { ApiErrorCode } from "@pilot/contracts";
import type { TranslateFn } from "../i18n/index.js";
import { ApiError } from "./client.js";

export type ApiErrorContext = "default" | "login" | "setup" | "password";

/**
 * 将后端结构化错误码（ApiError.code）统一映射为当前界面语言的本地化文案。
 */
export function formatApiError(
  err: unknown,
  t: TranslateFn,
  opts?: { context?: ApiErrorContext },
): string {
  if (err instanceof ApiError && err.code) {
    const context = opts?.context ?? "default";
    const payload =
      err.payload && typeof err.payload === "object"
        ? (err.payload as Record<string, unknown>)
        : undefined;

    switch (err.code as ApiErrorCode | string) {
      case "INVALID_CREDENTIALS": {
        if (context === "password") {
          return t("auth.errCurrentPasswordIncorrect");
        }
        if (typeof payload?.remainingAttempts === "number" && payload.remainingAttempts >= 0) {
          return t("auth.errInvalidCredentialsRemaining", {
            remaining: payload.remainingAttempts,
          });
        }
        return t("auth.errInvalidCredentials");
      }
      case "TOO_MANY_REQUESTS":
        return context === "setup" ? t("auth.errTooManySetup") : t("auth.errTooManyLogin");
      case "FORBIDDEN":
        return t("auth.errForbidden");
      case "ALREADY_INITIALIZED":
        return t("auth.errAlreadyInitialized");
      case "NOT_INITIALIZED":
        return t("auth.errNotInitialized");
      default:
        break;
    }
  }
  return err instanceof Error ? err.message : String(err);
}
