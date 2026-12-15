import type { MarketPackageReleaseItem, MarketSearchHitItem } from "./api/client.js";

const SENSITIVE_MARKET_PERMISSIONS = new Set([
  "device.shell",
  "http.outbound",
  "env.read",
  "env.status",
  "env.write",
]);

export interface EffectiveMarketHit {
  /** 最新版本本身是否与当前 Pilotlight 兼容 */
  isLatestCompatible: boolean;
  /** 最新版不兼容时，市场索引提供的最高兼容历史版本 */
  fallbackRelease?: MarketPackageReleaseItem;
  /** 最新版不兼容且无任何兼容兜底版本 */
  isCompletelyIncompatible: boolean;
  /** 实际会安装 / 升级的版本 */
  effectiveVersion: string;
  /** 实际生效版本的权限声明 */
  effectivePermissions: string[];
  /** 实际生效版本的敏感权限 */
  effectiveSensitivePermissions: string[];
  /** 实际生效版本的风险等级（与后端 auditPermissions 一致） */
  effectiveRiskLevel: "low" | "medium" | "high";
  /** 实际生效版本是否需要用户二次确认授权 */
  effectiveRequiresConfirmation: boolean;
  /** 实际生效版本声明的最低 Pilotlight 版本（如有） */
  effectiveMinPilotVersion?: string;
  /** 最新版本要求的最低 Pilotlight 版本（如有） */
  requiredPilotVersion?: string;
  /** 当前宿主 Pilotlight 版本（如有） */
  currentPilotVersion?: string;
}

export function resolveEffectiveMarketHit(hit: MarketSearchHitItem): EffectiveMarketHit {
  const isLatestCompatible = hit.compatibility?.compatible !== false;
  const fallbackRelease = !isLatestCompatible ? hit.compatibility?.fallbackRelease : undefined;
  const isCompletelyIncompatible = !isLatestCompatible && !fallbackRelease;
  const effectiveVersion = fallbackRelease ? fallbackRelease.version : hit.entry.version;
  const effectivePermissions = fallbackRelease?.permissions ?? hit.entry.permissions;
  const effectiveSensitivePermissions = fallbackRelease?.permissions
    ? effectivePermissions.filter((perm) => SENSITIVE_MARKET_PERMISSIONS.has(perm))
    : hit.audit.sensitivePermissions;
  const effectiveRiskLevel: "low" | "medium" | "high" = fallbackRelease?.permissions
    ? effectiveSensitivePermissions.length > 0
      ? "high"
      : "low"
    : hit.audit.riskLevel;
  const effectiveRequiresConfirmation = fallbackRelease?.permissions
    ? effectiveSensitivePermissions.length > 0
    : hit.audit.requiresConfirmation;
  const effectiveMinPilotVersion = fallbackRelease
    ? fallbackRelease.minPilotVersion
    : hit.entry.minPilotVersion;

  return {
    isLatestCompatible,
    fallbackRelease,
    isCompletelyIncompatible,
    effectiveVersion,
    effectivePermissions,
    effectiveSensitivePermissions,
    effectiveRiskLevel,
    effectiveRequiresConfirmation,
    effectiveMinPilotVersion,
    requiredPilotVersion: hit.compatibility?.requiredPilotVersion ?? hit.entry.minPilotVersion,
    currentPilotVersion: hit.compatibility?.currentPilotVersion,
  };
}
