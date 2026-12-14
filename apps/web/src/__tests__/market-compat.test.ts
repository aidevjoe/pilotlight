import { describe, expect, it } from "vitest";
import type { MarketSearchHitItem } from "../lib/api/client.js";
import { resolveEffectiveMarketHit } from "../lib/market-compat.js";

function makeHit(overrides: Partial<MarketSearchHitItem> = {}): MarketSearchHitItem {
  return {
    sourceId: "src-1",
    sourceName: "Official",
    sourceKind: "http",
    entry: {
      id: "acme.demo",
      name: "Demo",
      version: "2.0.0",
      minPilotVersion: "1.0.0",
      description: "Demo script",
      author: "Alice",
      sha256: "a".repeat(64),
      permissions: ["device.read", "http.outbound"],
      updatedAt: "2026-12-13T00:00:00Z",
    },
    audit: {
      riskLevel: "high",
      normalPermissions: ["device.read"],
      sensitivePermissions: ["http.outbound"],
      requiresConfirmation: true,
      reasons: ["Requests sensitive permissions: http.outbound"],
    },
    ...overrides,
  };
}

describe("resolveEffectiveMarketHit", () => {
  it("uses latest version and audit when compatible", () => {
    const resolved = resolveEffectiveMarketHit(
      makeHit({
        compatibility: {
          compatible: true,
          requiredPilotVersion: "1.0.0",
          currentPilotVersion: "1.2.0",
        },
      }),
    );
    expect(resolved.isLatestCompatible).toBe(true);
    expect(resolved.isCompletelyIncompatible).toBe(false);
    expect(resolved.effectiveVersion).toBe("2.0.0");
    expect(resolved.effectivePermissions).toEqual(["device.read", "http.outbound"]);
    expect(resolved.effectiveSensitivePermissions).toEqual(["http.outbound"]);
    expect(resolved.effectiveRiskLevel).toBe("high");
    expect(resolved.effectiveMinPilotVersion).toBe("1.0.0");
    expect(resolved.effectiveRequiresConfirmation).toBe(true);
  });

  it("falls back to compatible historical release and recomputes sensitive permissions", () => {
    const resolved = resolveEffectiveMarketHit(
      makeHit({
        compatibility: {
          compatible: false,
          requiredPilotVersion: "1.0.0",
          currentPilotVersion: "0.4.1",
          fallbackRelease: {
            version: "1.3.0",
            minPilotVersion: "0.4.0",
            sha256: "b".repeat(64),
            downloadUrl: "demo-1.3.0.zip",
            permissions: ["device.read", "kv.rw"],
          },
        },
      }),
    );
    expect(resolved.isLatestCompatible).toBe(false);
    expect(resolved.isCompletelyIncompatible).toBe(false);
    expect(resolved.fallbackRelease?.version).toBe("1.3.0");
    expect(resolved.effectiveVersion).toBe("1.3.0");
    expect(resolved.effectivePermissions).toEqual(["device.read", "kv.rw"]);
    expect(resolved.effectiveSensitivePermissions).toEqual([]);
    expect(resolved.effectiveRiskLevel).toBe("low");
    expect(resolved.effectiveMinPilotVersion).toBe("0.4.0");
    expect(resolved.effectiveRequiresConfirmation).toBe(false);
    expect(resolved.requiredPilotVersion).toBe("1.0.0");
    expect(resolved.currentPilotVersion).toBe("0.4.1");
  });

  it("marks package completely incompatible when no fallbackRelease exists", () => {
    const resolved = resolveEffectiveMarketHit(
      makeHit({
        compatibility: {
          compatible: false,
          requiredPilotVersion: "2.0.0",
          currentPilotVersion: "0.4.1",
        },
      }),
    );
    expect(resolved.isLatestCompatible).toBe(false);
    expect(resolved.isCompletelyIncompatible).toBe(true);
    expect(resolved.fallbackRelease).toBeUndefined();
    expect(resolved.effectiveRiskLevel).toBe("high");
    expect(resolved.effectiveMinPilotVersion).toBe("1.0.0");
    expect(resolved.requiredPilotVersion).toBe("2.0.0");
    expect(resolved.currentPilotVersion).toBe("0.4.1");
  });
});
