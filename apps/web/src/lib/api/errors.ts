import type { ApiErrorCode } from "@pilot/contracts";
import type { TranslateFn } from "../i18n/index.js";
import { ApiError } from "./client.js";

export type ApiErrorContext = "default" | "login" | "setup" | "password";

/**
 * 将后端结构化错误码（ApiError.code + 可选 payload.params）统一映射为当前界面语言的本地化文案。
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
    const params =
      payload?.params && typeof payload.params === "object"
        ? (payload.params as Record<string, unknown>)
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
      case "SETUP_REQUIRED":
        return t("api.error.setupRequired");
      case "UNAUTHORIZED":
        return t("api.error.unauthorized");
      case "DEVICE_MODULE_DISABLED":
        return t("api.error.deviceModuleDisabled");
      case "NOT_FOUND":
        return t("api.error.notFound");
      case "PAYLOAD_TOO_LARGE":
        return t("api.error.payloadTooLarge");
      case "INVALID_MANIFEST":
        return t("api.error.invalidManifest");
      case "MALFORMED_URI":
        return t("api.error.malformedUri");
      case "DEVICE_OFFLINE":
        if (typeof params?.deviceId === "string") {
          return t("api.error.deviceOffline", { deviceId: params.deviceId });
        }
        break;
      case "DEVICE_CONNECTION_ERROR":
        if (typeof params?.deviceId === "string") {
          return t("api.error.deviceConnectionError", { deviceId: params.deviceId });
        }
        break;
      case "LEASE_BUSY":
        if (typeof params?.deviceId === "string") {
          if (typeof params?.ownerLabel === "string" && params.ownerLabel) {
            return t("api.error.leaseBusyByOwner", {
              deviceId: params.deviceId,
              ownerLabel: params.ownerLabel,
            });
          }
          return t("api.error.leaseBusy", { deviceId: params.deviceId });
        }
        break;
      case "TASK_TIMEOUT":
        if (typeof params?.taskKey === "string") {
          return t("api.error.taskTimeout", { taskKey: params.taskKey });
        }
        break;
      case "INTERNAL_ERROR":
        return t("api.error.internal");
      default:
        break;
    }
  }
  return err instanceof Error ? err.message : String(err);
}
