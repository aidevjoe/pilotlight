import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AssetIntegrityError } from "@pilot/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { resolveDefaultAssetsDir, verifyAssets } from "../src/index.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("@pilot/device-gateway assets", () => {
  it("verifies repository device-side assets against manifest.json when present", async () => {
    const assetsDir = resolveDefaultAssetsDir();
    const report = await verifyAssets(assetsDir);
    expect(report.items.map((item) => item.filename)).toEqual([
      "u2.jar",
      "scrcpy-server",
      "android-agent.apk",
    ]);
    // Binary assets are excluded from Git and fetched on demand in CI/fresh clones;
    // verify integrity strictly whenever the binary files exist on disk.
    const allPresent = report.items.every((item) => item.exists);
    if (allPresent) {
      expect(report.allValid).toBe(true);
    }
  });

  it("detects corrupted asset files and throws AssetIntegrityError when requested", async () => {
    const srcDir = resolveDefaultAssetsDir();
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "pilotlight-assets-test-"));
    tempDirs.push(tmpDir);
    cpSync(path.join(srcDir, "manifest.json"), path.join(tmpDir, "manifest.json"));
    writeFileSync(path.join(tmpDir, "u2.jar"), "corrupted");

    const report = await verifyAssets(tmpDir);
    expect(report.allValid).toBe(false);
    expect(report.items.find((i) => i.filename === "u2.jar")?.ok).toBe(false);
    expect(report.items.find((i) => i.filename === "android-agent.apk")?.ok).toBe(false);

    await expect(verifyAssets(tmpDir, { throwOnFailure: true })).rejects.toBeInstanceOf(
      AssetIntegrityError,
    );
  });
});
