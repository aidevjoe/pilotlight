import { describe, expect, it } from "vitest";
import { compareSemver, isValidSemver } from "../src/index.js";

describe("@pilot/contracts compareSemver", () => {
  it("compares numeric major/minor/patch versions properly", () => {
    expect(compareSemver("1.10.0", "1.2.0")).toBeGreaterThan(0);
    expect(compareSemver("2.0.0", "1.99.99")).toBeGreaterThan(0);
    expect(compareSemver("v1.2.3", "1.2.3")).toBe(0);
  });

  it("orders SemVer 2.0.0 prereleases below release and compares identifiers numerically", () => {
    const ordered = [
      "1.0.0-1",
      "1.0.0-alpha",
      "1.0.0-alpha.1",
      "1.0.0-beta.2",
      "1.0.0-beta.11",
      "1.0.0-rc.1",
      "1.0.0",
    ];
    const shuffled = [
      "1.0.0",
      "1.0.0-beta.11",
      "1.0.0-alpha",
      "1.0.0-1",
      "1.0.0-rc.1",
      "1.0.0-alpha.1",
      "1.0.0-beta.2",
    ];
    expect(shuffled.sort(compareSemver)).toEqual(ordered);
  });

  it("ignores +build metadata during version precedence comparison", () => {
    expect(compareSemver("1.2.3+build.1", "1.2.3+build.99")).toBe(0);
    expect(compareSemver("1.2.3-rc.1+abc", "1.2.3-rc.1+xyz")).toBe(0);
    expect(compareSemver("1.2.3+build.1", "1.2.3-rc.1+build.99")).toBeGreaterThan(0);
  });

  it("validates strict SemVer 2.0.0 strings including prerelease and +build metadata", () => {
    expect(isValidSemver("0.4.1")).toBe(true);
    expect(isValidSemver("1.2.0-rc.1")).toBe(true);
    expect(isValidSemver("0.4.1+docker.20261213")).toBe(true);
    expect(isValidSemver("1.2.0-beta.1+sha.abc123")).toBe(true);
    expect(isValidSemver("v0.4.1")).toBe(false);
    expect(isValidSemver("v0.4.1+docker", { allowLeadingV: true })).toBe(true);
    expect(isValidSemver("1.2")).toBe(false);
    expect(isValidSemver("1.2.0-")).toBe(false);
    expect(isValidSemver("1.2.0+")).toBe(false);
    expect(isValidSemver("1.2.0--bad..meta")).toBe(false);
    expect(isValidSemver("not-a-semver")).toBe(false);
  });
});
