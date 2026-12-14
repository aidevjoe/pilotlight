import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CapabilityGateway,
  checkMinPilotVersion,
  createZipBuffer,
  L2SubprocessDriver,
  ManifestValidationError,
  parseManifest,
  ScriptInstallError,
  ScriptInstaller,
} from "@pilot/script-runner";
import type { ScriptManifest } from "@pilot/script-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

function makeTempDir(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

describe("Script SDK / host version compatibility", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = makeTempDir("pilot-ver-compat-");
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("validates and preserves manifest.minPilotVersion in parseManifest", () => {
    const parsed = parseManifest({
      id: "acme.compat-ok",
      name: "Compat OK",
      version: "1.0.0",
      minPilotVersion: " 1.2.0 ",
      entry: "index.ts",
      permissions: ["kv.rw"],
    });
    expect(parsed.minPilotVersion).toBe("1.2.0");

    const blankIgnored = parseManifest({
      id: "acme.compat-blank",
      name: "Compat Blank",
      version: "1.0.0",
      minPilotVersion: "   ",
      entry: "index.ts",
      permissions: [],
    });
    expect(blankIgnored.minPilotVersion).toBeUndefined();

    expect(() =>
      parseManifest({
        id: "acme.compat-bad",
        name: "Compat Bad",
        version: "1.0.0",
        minPilotVersion: "not-a-semver",
        entry: "index.ts",
        permissions: [],
      }),
    ).toThrow(ManifestValidationError);
  });

  it("evaluates host compatibility with checkMinPilotVersion", () => {
    expect(checkMinPilotVersion(undefined, "0.4.1").compatible).toBe(true);
    expect(checkMinPilotVersion("1.0.0", undefined).compatible).toBe(true);
    expect(checkMinPilotVersion("1.0.0", "1.0.0")).toEqual({
      compatible: true,
      requiredPilotVersion: "1.0.0",
      currentPilotVersion: "1.0.0",
    });
    expect(checkMinPilotVersion("1.0.0", "1.2.3").compatible).toBe(true);
    expect(checkMinPilotVersion("1.2.0", "0.4.1")).toEqual({
      compatible: false,
      requiredPilotVersion: "1.2.0",
      currentPilotVersion: "0.4.1",
    });
    // Leading v and +build metadata must still be evaluated rather than silently bypassing
    expect(checkMinPilotVersion("1.2.0", "v0.4.1+docker")).toEqual({
      compatible: false,
      requiredPilotVersion: "1.2.0",
      currentPilotVersion: "v0.4.1+docker",
    });
    expect(checkMinPilotVersion("0.4.1", "v0.4.1+docker").compatible).toBe(true);
    expect(checkMinPilotVersion("1.2.0-rc.1+build.42", "1.2.0-rc.2").compatible).toBe(true);
    expect(checkMinPilotVersion("1.2.0", "1.2.0-rc.1+build.42").compatible).toBe(false);
  });

  it("rejects incompatible ZIP before parseManifest (even with unknown future permissions) and before esbuild", async () => {
    const futureZip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "acme.future-script",
          name: "Future Script",
          version: "2.0.0",
          minPilotVersion: "2.5.0",
          entry: "index.ts",
          // Simulate a permission introduced in Pilotlight 2.5.0 that older hosts do not recognize
          permissions: ["future.ai.vision"],
        }),
      },
      {
        name: "index.ts",
        content: `export default { async run() { return { ok: true }; } };`,
      },
    ]);

    const installer = new ScriptInstaller({
      runtimeDir: tempDir,
      currentPilotVersion: "0.4.1",
    });

    await expect(installer.installZip(futureZip)).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof ScriptInstallError &&
        err.code === "INCOMPATIBLE_PILOT_VERSION" &&
        err.details?.requiredPilotVersion === "2.5.0" &&
        err.details?.currentPilotVersion === "0.4.1"
      );
    });

    // Compatible host succeeds for valid manifest
    const compatibleZip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "acme.compat-script",
          name: "Compat Script",
          version: "1.0.0",
          minPilotVersion: "0.4.0",
          entry: "index.ts",
          platforms: ["headless"],
          permissions: [],
        }),
      },
      {
        name: "index.ts",
        content: `import { defineHeadlessScript } from "@pilot/script-sdk";
export default defineHeadlessScript({ async run(ctx) { return { v: ctx.run.pilotVersion }; } });`,
      },
    ]);
    const installed = await installer.installZip(compatibleZip);
    expect(installed.manifest.minPilotVersion).toBe("0.4.0");

    // Per-call override can also enforce stricter host version
    await expect(
      installer.installZip(compatibleZip, { currentPilotVersion: "0.3.9" }),
    ).rejects.toMatchObject({
      code: "INCOMPATIBLE_PILOT_VERSION",
      details: { requiredPilotVersion: "0.4.0", currentPilotVersion: "0.3.9" },
    });
  });

  it("injects ctx.run.pilotVersion into the isolated L2 worker process", async () => {
    const manifest: ScriptManifest = {
      id: "acme.pilot-version-probe",
      name: "Pilot Version Probe",
      version: "1.0.0",
      minPilotVersion: "0.4.0",
      entry: "index.ts",
      platforms: ["headless"],
      permissions: [],
    };
    const installer = new ScriptInstaller({
      runtimeDir: tempDir,
      currentPilotVersion: "0.4.1",
    });
    const installed = await installer.installZip(
      createZipBuffer([
        { name: "manifest.json", content: JSON.stringify(manifest) },
        {
          name: "index.ts",
          content: `import { defineHeadlessScript } from "@pilot/script-sdk";
export default defineHeadlessScript({
  async run(ctx) {
    return { pilotVersion: ctx.run.pilotVersion };
  },
});`,
        },
      ]),
    );

    const driver = new L2SubprocessDriver();
    const res = await driver.run({
      manifest: installed.manifest,
      scriptDir: installed.installDir,
      bundlePath: installed.bundlePath,
      runInfo: {
        runId: "run-ver-1",
        startedAt: Date.now(),
        dryRun: false,
        targetKind: "headless",
        targetId: "headless:default",
        pilotVersion: "0.4.1",
      },
      gateway: new CapabilityGateway({ manifest: installed.manifest }),
    });
    expect(res.ok).toBe(true);
    expect(res.output).toEqual({ pilotVersion: "0.4.1" });

    // Defaults to empty string when omitted
    const resEmpty = await driver.run({
      manifest: installed.manifest,
      scriptDir: installed.installDir,
      bundlePath: installed.bundlePath,
      runInfo: {
        runId: "run-ver-2",
        startedAt: Date.now(),
        dryRun: false,
        targetKind: "headless",
        targetId: "headless:default",
      },
      gateway: new CapabilityGateway({ manifest: installed.manifest }),
    });
    expect(resEmpty.ok).toBe(true);
    expect(resEmpty.output).toEqual({ pilotVersion: "" });
  });

  it("blocks activateVersion and rollback to an incompatible minPilotVersion without mutating active.json", async () => {
    const makeZip = (version: string, minPilotVersion: string) =>
      createZipBuffer([
        {
          name: "manifest.json",
          content: JSON.stringify({
            id: "acme.rollback-guard",
            name: "Rollback Guard",
            version,
            minPilotVersion,
            entry: "index.ts",
            platforms: ["headless"],
            permissions: [],
          }),
        },
        { name: "index.ts", content: `export default { async run() { return "${version}"; } };` },
      ]);

    // Install v2.0.0 and v1.0.0 on a newer host (1.5.0), leaving v1.0.0 active and v2.0.0 as previousVersion
    const newerHost = new ScriptInstaller({ runtimeDir: tempDir, currentPilotVersion: "1.5.0" });
    await newerHost.installZip(makeZip("2.0.0", "1.2.0"));
    await newerHost.installZip(makeZip("1.0.0", "0.4.0"));

    // Host downgraded to 0.4.1: both activateVersion(2.0.0) and rollback() must fail without mutating active.json
    const olderHost = new ScriptInstaller({ runtimeDir: tempDir, currentPilotVersion: "0.4.1" });
    await expect(olderHost.activateVersion("acme.rollback-guard", "2.0.0")).rejects.toMatchObject({
      code: "INCOMPATIBLE_PILOT_VERSION",
      details: { requiredPilotVersion: "1.2.0", currentPilotVersion: "0.4.1" },
    });
    await expect(olderHost.rollback("acme.rollback-guard")).rejects.toMatchObject({
      code: "INCOMPATIBLE_PILOT_VERSION",
      details: { requiredPilotVersion: "1.2.0", currentPilotVersion: "0.4.1" },
    });

    const activeAfter = await olderHost.getActiveVersion("acme.rollback-guard");
    expect(activeAfter?.version).toBe("1.0.0");
  });
});
