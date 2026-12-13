import crypto from "node:crypto";
import type { ScriptPermission } from "@pilot/script-sdk";
import type { MarketPackageEntry, PermissionAuditResult, PermissionRiskLevel } from "./types.js";

export const SENSITIVE_PERMISSIONS: ReadonlySet<ScriptPermission> = new Set([
  "device.shell",
  "http.outbound",
  "env.read",
  "env.status",
]);

export class MarketVerificationError extends Error {
  readonly code: "SHA256_MISMATCH" | "UNSAFE_PACKAGE";
  readonly audit?: PermissionAuditResult;

  constructor(
    code: "SHA256_MISMATCH" | "UNSAFE_PACKAGE",
    message: string,
    audit?: PermissionAuditResult,
  ) {
    super(message);
    this.name = "MarketVerificationError";
    this.code = code;
    this.audit = audit;
  }
}

export function computeSha256(data: Uint8Array): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function auditPermissions(permissions: readonly ScriptPermission[]): PermissionAuditResult {
  const normalPermissions: ScriptPermission[] = [];
  const sensitivePermissions: ScriptPermission[] = [];

  for (const perm of permissions) {
    if (SENSITIVE_PERMISSIONS.has(perm)) {
      sensitivePermissions.push(perm);
    } else {
      normalPermissions.push(perm);
    }
  }

  const reasons: string[] = [];
  if (sensitivePermissions.length > 0) {
    reasons.push(`Requests sensitive permissions: ${sensitivePermissions.join(", ")}`);
  }

  const riskLevel: PermissionRiskLevel = sensitivePermissions.length > 0 ? "high" : "low";

  return {
    riskLevel,
    normalPermissions,
    sensitivePermissions,
    requiresConfirmation: sensitivePermissions.length > 0,
    reasons,
  };
}

export interface VerifyPackageOptions {
  confirmUnsafe?: boolean;
}

export interface VerifyPackageResult {
  sha256: string;
  audit: PermissionAuditResult;
}

export function verifyPackageBeforeInstall(
  entry: MarketPackageEntry,
  zipBytes: Uint8Array,
  options: VerifyPackageOptions = {},
): VerifyPackageResult {
  const actualSha256 = computeSha256(zipBytes);
  if (actualSha256 !== entry.sha256.toLowerCase()) {
    throw new MarketVerificationError(
      "SHA256_MISMATCH",
      `Package '${entry.id}@${entry.version}' sha256 mismatch: expected ${entry.sha256}, got ${actualSha256}`,
    );
  }

  const audit = auditPermissions(entry.permissions);
  if (audit.requiresConfirmation && !options.confirmUnsafe) {
    throw new MarketVerificationError(
      "UNSAFE_PACKAGE",
      `Installation blocked pending confirmUnsafe=true: ${audit.reasons.join("; ")}`,
      audit,
    );
  }

  return {
    sha256: actualSha256,
    audit,
  };
}
