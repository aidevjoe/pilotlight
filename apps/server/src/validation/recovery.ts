import { type ScheduleRecoveryConfig, ValidationError } from "@pilot/contracts";
import { assertOptionalBooleanField, assertOptionalStringField } from "../http-utils.js";

const RECOVERY_STEP_RE = /^script:[a-zA-Z0-9._-]+(?::[a-zA-Z0-9._-]+)?$/;

/**
 * 校验并标准化 Headless 阻塞自动恢复（真机联动）配置。
 * 供 runs、schedules 与 OpenAPI 路由共享，避免规则漂移。
 */
export function parseOptionalRecovery(raw: unknown): ScheduleRecoveryConfig | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("Field recovery must be an object");
  }
  const rec = raw as Record<string, unknown>;
  const enabled = assertOptionalBooleanField(rec.enabled, "recovery.enabled") ?? false;
  const recoveryStep =
    assertOptionalStringField(rec.recoveryStep, "recovery.recoveryStep", 200)?.trim() ?? "";
  if (enabled && !recoveryStep) {
    throw new ValidationError("Field recovery.recoveryStep is required when recovery is enabled");
  }
  if (recoveryStep && !RECOVERY_STEP_RE.test(recoveryStep)) {
    throw new ValidationError(
      "Field recovery.recoveryStep must match script:<scriptId> or script:<scriptId>:<entryId>",
    );
  }
  const deviceId = assertOptionalStringField(rec.deviceId, "recovery.deviceId", 128)?.trim();
  const retryAfterRecovery = assertOptionalBooleanField(
    rec.retryAfterRecovery,
    "recovery.retryAfterRecovery",
  );
  let maxAttempts: number | undefined;
  if (rec.maxAttempts !== undefined && rec.maxAttempts !== null) {
    if (
      typeof rec.maxAttempts !== "number" ||
      !Number.isInteger(rec.maxAttempts) ||
      rec.maxAttempts < 1 ||
      rec.maxAttempts > 3
    ) {
      throw new ValidationError("Field recovery.maxAttempts must be an integer between 1 and 3");
    }
    maxAttempts = rec.maxAttempts;
  }
  return {
    enabled,
    recoveryStep,
    ...(deviceId ? { deviceId } : {}),
    ...(retryAfterRecovery !== undefined ? { retryAfterRecovery } : {}),
    ...(maxAttempts !== undefined ? { maxAttempts } : {}),
  };
}
