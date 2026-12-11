import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CapabilityGateway,
  InMemoryEnvHandle,
  L2SubprocessDriver,
  ScriptInstaller,
  createZipBuffer,
} from "@pilot/script-runner";
import type { ScriptManifest } from "@pilot/script-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("@pilot/script-runner ctx.env & secret redaction", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pilot-env-runner-")));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("reads env vars, marks status, and automatically redacts secret values from logs", async () => {
    const manifest: ScriptManifest = {
      id: "acme.env-job",
      name: "Env Job",
      version: "1.0.0",
      entry: "index.ts",
      platforms: ["headless"],
      permissions: ["env.read", "env.status"],
    };
    const installer = new ScriptInstaller({ runtimeDir: tempDir });
    const installed = await installer.installZip(
      createZipBuffer([
        { name: "manifest.json", content: JSON.stringify(manifest) },
        {
          name: "index.ts",
          content: `import { defineScript } from "@pilot/script-sdk";
          export default defineScript({
            async run(ctx) {
              const first = await ctx.env.get("MY_COOKIE");
              const entries = await ctx.env.list("MY_COOKIE");
              ctx.log.info("Using secret=" + first, { raw: first, nested: { token: entries[1]?.value } });
              await ctx.env.markStatus(entries[1].id, "expired", "401 expired");
              return { count: entries.length, firstRemark: entries[0]?.remark };
            },
          });`,
        },
      ]),
    );

    const envHandle = new InMemoryEnvHandle([
      { id: "e1", name: "MY_COOKIE", value: "secret_token_alpha_123", remark: "Main" },
      { id: "e2", name: "MY_COOKIE", value: "secret_token_beta_456", remark: "Alt" },
      { id: "e3", name: "MY_COOKIE", value: "disabled_secret", remark: "Off", enabled: false },
    ]);

    const gateway = new CapabilityGateway({
      manifest: installed.manifest,
      env: envHandle,
    });
    const driver = new L2SubprocessDriver();
    const res = await driver.run({
      manifest: installed.manifest,
      scriptDir: installed.installDir,
      bundlePath: installed.bundlePath,
      runInfo: {
        runId: "run-env-1",
        startedAt: Date.now(),
        dryRun: false,
        targetKind: "headless",
        targetId: "headless:default",
      },
      gateway,
    });

    expect(res.ok).toBe(true);
    expect(res.output).toEqual({ count: 2, firstRemark: "Main" });
    expect(envHandle.getRaw("e2")?.status).toBe("expired");
    expect(envHandle.getRaw("e2")?.statusMessage).toBe("401 expired");

    const serializedLogs = JSON.stringify(gateway.logs);
    expect(serializedLogs).not.toContain("secret_token_alpha_123");
    expect(serializedLogs).not.toContain("secret_token_beta_456");
    expect(serializedLogs).toContain("***");
  });

  it("denies ctx.env.get and ctx.env.markStatus without required permissions", async () => {
    const gateway = new CapabilityGateway({
      manifest: { id: "no.env.perms", permissions: ["kv.rw"] },
      env: new InMemoryEnvHandle([{ id: "e1", name: "K", value: "secret_1234" }]),
    });

    const r1 = await gateway.handleRequest({ id: "1", method: "env.get", params: { name: "K" } });
    expect(r1.ok).toBe(false);
    expect(r1.error?.code).toBe("PERMISSION_DENIED");

    const r2 = await gateway.handleRequest({
      id: "2",
      method: "env.markStatus",
      params: { id: "e1", status: "expired" },
    });
    expect(r2.ok).toBe(false);
    expect(r2.error?.code).toBe("PERMISSION_DENIED");
  });
});
