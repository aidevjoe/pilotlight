import crypto from "node:crypto";
import { compareSemver } from "@pilot/contracts";
import { checkMinPilotVersion } from "@pilot/script-runner";
import type { ScriptPermission } from "@pilot/script-sdk";
import type {
  MarketPackageCompatibility,
  MarketPackageEntry,
  MarketPackageRelease,
  PermissionAuditResult,
  PermissionRiskLevel,
} from "./types.js";

export const SENSITIVE_PERMISSIONS: ReadonlySet<ScriptPermission> = new Set([
  "device.shell",
  "http.outbound",
  "env.read",
  "env.status",
  "env.write",
  "ssh.exec",
]);

export type MarketVerificationErrorCode =
  "SHA256_MISMATCH" | "UNSAFE_PACKAGE" | "INCOMPATIBLE_PILOT_VERSION";

export interface MarketVerificationErrorDetails {
  requiredPilotVersion?: string;
  currentPilotVersion?: string;
}

export class MarketVerificationError extends Error {
  readonly code: MarketVerificationErrorCode;
  readonly audit?: PermissionAuditResult;
  readonly details?: MarketVerificationErrorDetails;

  constructor(
    code: MarketVerificationErrorCode,
    message: string,
    audit?: PermissionAuditResult,
    details?: MarketVerificationErrorDetails,
  ) {
    super(message);
    this.name = "MarketVerificationError";
    this.code = code;
    this.audit = audit;
    this.details = details;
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

/**
 * 判断市场包相对当前 Pilotlight 宿主版本的兼容性：
 * - 若最新版本本身兼容，直接返回 `compatible: true`；
 * - 若最新版本不兼容，在 `compatReleases` 中挑选版本号最高且兼容的兜底版本作为 `fallbackRelease`。
 */
export function resolveCompatibleMarketRelease(
  entry: MarketPackageEntry,
  currentPilotVersion?: string,
): MarketPackageCompatibility {
  const topCheck = checkMinPilotVersion(entry.minPilotVersion, currentPilotVersion);
  if (topCheck.compatible) {
    return {
      compatible: true,
      ...(topCheck.requiredPilotVersion
        ? { requiredPilotVersion: topCheck.requiredPilotVersion }
        : {}),
      ...(topCheck.currentPilotVersion
        ? { currentPilotVersion: topCheck.currentPilotVersion }
        : {}),
    };
  }

  const compatibleFallbacks = (entry.compatReleases ?? [])
    .filter((rel) => checkMinPilotVersion(rel.minPilotVersion, currentPilotVersion).compatible)
    .sort((a, b) => compareSemver(b.version, a.version));
  const fallbackRelease = compatibleFallbacks[0];

  return {
    compatible: false,
    requiredPilotVersion: topCheck.requiredPilotVersion,
    currentPilotVersion: topCheck.currentPilotVersion,
    ...(fallbackRelease ? { fallbackRelease } : {}),
  };
}

/** 将兼容历史版本（`compatReleases` 条目）合并到顶层包条目，供下载与校验复用。 */
export function applyMarketReleaseToEntry(
  entry: MarketPackageEntry,
  release: MarketPackageRelease,
): MarketPackageEntry {
  return {
    ...entry,
    version: release.version,
    minPilotVersion: release.minPilotVersion,
    sha256: release.sha256,
    downloadUrl: release.downloadUrl,
    permissions: release.permissions ?? entry.permissions,
    updatedAt: release.updatedAt ?? entry.updatedAt,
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
