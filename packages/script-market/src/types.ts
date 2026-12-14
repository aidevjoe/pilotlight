import type { InstalledScriptVersion } from "@pilot/script-runner";
import type { ScriptPermission } from "@pilot/script-sdk";

export interface LocalMarketSource {
  id: string;
  name: string;
  kind: "local";
  dirPath: string;
  enabled?: boolean;
}

export interface HttpMarketSource {
  id: string;
  name: string;
  kind: "http";
  indexUrl: string;
  headers?: Record<string, string>;
  enabled?: boolean;
}

export type MarketSource = LocalMarketSource | HttpMarketSource;

export interface MarketPackageRelease {
  version: string;
  minPilotVersion?: string;
  sha256: string;
  downloadUrl: string;
  permissions?: ScriptPermission[];
  updatedAt?: string;
}

export interface MarketPackageCompatibility {
  compatible: boolean;
  requiredPilotVersion?: string;
  currentPilotVersion?: string;
  fallbackRelease?: MarketPackageRelease;
}

export interface MarketPackageEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  authorUrl?: string;
  repository?: string;
  sha256: string;
  downloadUrl: string;
  permissions: ScriptPermission[];
  minPilotVersion?: string;
  compatReleases?: MarketPackageRelease[];
  rating?: number;
  updatedAt: string;
  tags?: string[];
  targetApp?: {
    id: string;
    name: string;
    androidPkg?: string;
    iosBundleId?: string;
  };
  entriesCount?: number;
  triggerMode?: "manual" | "queue" | "cooldown" | "hybrid";
  platforms?: Array<"android" | "ios" | "headless">;
  accountEnv?: string;
  allowedEnv?: string[];
}

export interface MarketIndex {
  schemaVersion?: number;
  updatedAt?: string;
  packages: MarketPackageEntry[];
}

export type PermissionRiskLevel = "low" | "medium" | "high";

export interface PermissionAuditResult {
  riskLevel: PermissionRiskLevel;
  normalPermissions: ScriptPermission[];
  sensitivePermissions: ScriptPermission[];
  requiresConfirmation: boolean;
  reasons: string[];
}

export interface MarketSearchHit {
  sourceId: string;
  sourceName: string;
  sourceKind: MarketSource["kind"];
  entry: MarketPackageEntry;
  audit: PermissionAuditResult;
  compatibility?: MarketPackageCompatibility;
}

export interface MarketInstallResult {
  sourceId: string;
  entry: MarketPackageEntry;
  installed: InstalledScriptVersion;
  audit: PermissionAuditResult;
}
