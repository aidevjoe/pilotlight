import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CapabilityGateway,
  createZipBuffer,
  InMemoryEnvHandle,
  L2SubprocessDriver,
  ScriptInstaller,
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
      allowedEnv: ["MY_COOKIE"],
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

  it("enforces least-privilege env allowlist: blocks reading or marking undeclared env vars", async () => {
    const { parseManifest } = await import("../src/manifest.js");
    // Manifest requesting env.read without accountEnv or allowedEnv is rejected at install/parse time
    expect(() =>
      parseManifest({
        id: "acme.missing-allowlist",
        name: "Missing Allowlist",
        version: "1.0.0",
        entry: "index.ts",
        permissions: ["env.read"],
      }),
    ).toThrow(/accountEnv.*allowedEnv|allowedEnv/i);

    const gateway = new CapabilityGateway({
      manifest: {
        id: "acme.scoped-env",
        permissions: ["env.read", "env.status"],
        accountEnv: "MY_COOKIE",
      },
      env: new InMemoryEnvHandle([
        { id: "e1", name: "MY_COOKIE", value: "allowed_secret_1" },
        { id: "e2", name: "OTHER_BANK_KEY", value: "forbidden_secret_2" },
      ]),
    });

    // Allowed env var succeeds
    const okGet = await gateway.handleRequest({
      id: "1",
      method: "env.get",
      params: { name: "MY_COOKIE" },
    });
    expect(okGet.ok).toBe(true);
    expect(okGet.result).toBe("allowed_secret_1");

    // Undeclared env var is hard-blocked on get, list, and markStatus
    const deniedGet = await gateway.handleRequest({
      id: "2",
      method: "env.get",
      params: { name: "OTHER_BANK_KEY" },
    });
    expect(deniedGet.ok).toBe(false);
    expect(deniedGet.error?.code).toBe("PERMISSION_DENIED");

    const deniedList = await gateway.handleRequest({
      id: "3",
      method: "env.list",
      params: { name: "OTHER_BANK_KEY" },
    });
    expect(deniedList.ok).toBe(false);
    expect(deniedList.error?.code).toBe("PERMISSION_DENIED");

    const deniedMark = await gateway.handleRequest({
      id: "4",
      method: "env.markStatus",
      params: { id: "e2", status: "expired" },
    });
    expect(deniedMark.ok).toBe(false);
    expect(deniedMark.error?.code).toBe("PERMISSION_DENIED");
  });

  it("fails closed on env.markStatus when getNameById is unavailable or target ID cannot be resolved", async () => {
    const gatewayNoResolver = new CapabilityGateway({
      manifest: {
        id: "acme.no-resolver",
        permissions: ["env.read", "env.status"],
        allowedEnv: ["MY_COOKIE"],
      },
      env: {
        get: async () => undefined,
        list: async () => [],
        markStatus: async () => {},
      },
    });

    const r1 = await gatewayNoResolver.handleRequest({
      id: "1",
      method: "env.markStatus",
      params: { id: "e1", status: "expired" },
    });
    expect(r1.ok).toBe(false);
    expect(r1.error?.code).toBe("PERMISSION_DENIED");

    const gatewayUnknownId = new CapabilityGateway({
      manifest: {
        id: "acme.unknown-id",
        permissions: ["env.read", "env.status"],
        allowedEnv: ["MY_COOKIE"],
      },
      env: new InMemoryEnvHandle([{ id: "e1", name: "MY_COOKIE", value: "sec_1" }]),
    });

    const r2 = await gatewayUnknownId.handleRequest({
      id: "2",
      method: "env.markStatus",
      params: { id: "non-existent-id", status: "expired" },
    });
    expect(r2.ok).toBe(false);
    expect(r2.error?.code).toBe("PERMISSION_DENIED");
  });

  it("supports ctx.env.set and ctx.env.setCurrent with env.write, resets status, and redacts written secrets", async () => {
    const manifest: ScriptManifest = {
      id: "acme.env-writeback",
      name: "Env Writeback",
      version: "1.0.0",
      entry: "index.ts",
      platforms: ["headless"],
      permissions: ["env.read", "env.write"],
      accountEnv: "APP_COOKIE",
      allowedEnv: ["EXTRA_TOKEN"],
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
              const newCookie = "fresh_cookie_secret_987654";
              const newToken = "fresh_extra_token_112233";
              const updated = await ctx.env.setCurrent(newCookie);
              const extra = await ctx.env.set("EXTRA_TOKEN", newToken, { remark: "Auto" });
              ctx.log.info("Wrote secrets: " + newCookie + " and " + newToken, {
                cookie: newCookie,
                token: newToken,
              });
              const readBack = await ctx.env.get("APP_COOKIE");
              return { updatedId: updated.id, extraId: extra.id, matched: readBack === newCookie };
            },
          });`,
        },
      ]),
    );

    const envHandle = new InMemoryEnvHandle(
      [
        {
          id: "acc-1",
          name: "APP_COOKIE",
          value: "stale_cookie_000",
          remark: "Main",
          status: "expired",
          statusMessage: "401 expired",
        },
      ],
      { scopedEnvId: "acc-1" },
    );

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
        runId: "run-env-write-1",
        startedAt: Date.now(),
        dryRun: false,
        targetKind: "headless",
        targetId: "headless:default",
      },
      gateway,
    });

    expect(res.ok).toBe(true);
    expect(res.output).toMatchObject({ updatedId: "acc-1", matched: true });
    expect(envHandle.getRaw("acc-1")?.value).toBe("fresh_cookie_secret_987654");
    expect(envHandle.getRaw("acc-1")?.status).toBe("active");
    expect(envHandle.getRaw("acc-1")?.statusMessage).toBe("");

    const extraList = await envHandle.list("EXTRA_TOKEN");
    expect(extraList).toHaveLength(1);
    expect(extraList[0]?.value).toBe("fresh_extra_token_112233");
    expect(extraList[0]?.remark).toBe("Auto");

    const serializedLogs = JSON.stringify(gateway.logs);
    expect(serializedLogs).not.toContain("fresh_cookie_secret_987654");
    expect(serializedLogs).not.toContain("fresh_extra_token_112233");
    expect(serializedLogs).toContain("***");
  });

  it("enforces env.write permission, manifest allowlist, cross-name id guard, and value bounds", async () => {
    const { parseManifest } = await import("../src/manifest.js");
    expect(() =>
      parseManifest({
        id: "acme.write-no-allowlist",
        name: "Write No Allowlist",
        version: "1.0.0",
        entry: "index.ts",
        permissions: ["env.write"],
      }),
    ).toThrow(/accountEnv.*allowedEnv|allowedEnv/i);

    const readOnlyGateway = new CapabilityGateway({
      manifest: {
        id: "acme.ro-env",
        permissions: ["env.read", "env.status"],
        allowedEnv: ["MY_COOKIE"],
      },
      env: new InMemoryEnvHandle([{ id: "e1", name: "MY_COOKIE", value: "old_val" }], {
        scopedEnvId: "e1",
      }),
    });
    const noPermSet = await readOnlyGateway.handleRequest({
      id: "1",
      method: "env.set",
      params: { name: "MY_COOKIE", value: "new_val" },
    });
    expect(noPermSet.ok).toBe(false);
    expect(noPermSet.error?.code).toBe("PERMISSION_DENIED");

    const noPermSetCurrent = await readOnlyGateway.handleRequest({
      id: "2",
      method: "env.setCurrent",
      params: { value: "new_val" },
    });
    expect(noPermSetCurrent.ok).toBe(false);
    expect(noPermSetCurrent.error?.code).toBe("PERMISSION_DENIED");

    const envHandle = new InMemoryEnvHandle(
      [
        { id: "e1", name: "MY_COOKIE", value: "old_val" },
        { id: "e2", name: "OTHER_SECRET", value: "other_val" },
      ],
      { scopedEnvId: "e2" },
    );
    const writeGateway = new CapabilityGateway({
      manifest: {
        id: "acme.rw-env",
        permissions: ["env.read", "env.write"],
        allowedEnv: ["MY_COOKIE"],
      },
      env: envHandle,
    });

    const undeclaredSet = await writeGateway.handleRequest({
      id: "3",
      method: "env.set",
      params: { name: "OTHER_SECRET", value: "hacked" },
    });
    expect(undeclaredSet.ok).toBe(false);
    expect(undeclaredSet.error?.code).toBe("PERMISSION_DENIED");

    const crossNameId = await writeGateway.handleRequest({
      id: "4",
      method: "env.set",
      params: { name: "MY_COOKIE", value: "hacked", options: { id: "e2" } },
    });
    expect(crossNameId.ok).toBe(false);
    expect(crossNameId.error?.code).toBe("PERMISSION_DENIED");

    const undeclaredCurrent = await writeGateway.handleRequest({
      id: "5",
      method: "env.setCurrent",
      params: { value: "hacked" },
    });
    expect(undeclaredCurrent.ok).toBe(false);
    expect(undeclaredCurrent.error?.code).toBe("PERMISSION_DENIED");

    const emptyVal = await writeGateway.handleRequest({
      id: "6",
      method: "env.set",
      params: { name: "MY_COOKIE", value: "   " },
    });
    expect(emptyVal.ok).toBe(false);
    expect(emptyVal.error?.message).toMatch(/non-empty/i);

    const oversizedVal = await writeGateway.handleRequest({
      id: "7",
      method: "env.set",
      params: { name: "MY_COOKIE", value: "x".repeat(64 * 1024 + 1) },
    });
    expect(oversizedVal.ok).toBe(false);
    expect(oversizedVal.error?.message).toMatch(/exceeds maximum|64/i);

    expect(envHandle.getRaw("e2")?.value).toBe("other_val");
  });
});
