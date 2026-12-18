import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CompositePlatformAdapter, resolveDefaultAssetsDir } from "@pilot/device-gateway";
import { createZipBuffer } from "@pilot/script-runner";
import { afterEach, describe, expect, it } from "vitest";
import {
  exportConfigBackupZip,
  importConfigBackup,
  parseConfigBackupZip,
} from "../src/config-backup.js";
import { type ControlPlaneInstance, startControlPlane } from "../src/index.js";
import { EnvVarHandle } from "../src/scripts/session-device-handle.js";

describe("script-level envBindings (storage, runtime, API, fan-out, backup)", () => {
  let inst: ControlPlaneInstance | null = null;
  let tmpDir: string | null = null;

  afterEach(async () => {
    if (inst) {
      await inst.close();
      inst = null;
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = null;
    }
  });

  async function bootServer() {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-env-bindings-"));
    inst = await startControlPlane({
      dbPath: ":memory:",
      platformAdapter: new CompositePlatformAdapter(),
      assetsDir: resolveDefaultAssetsDir(),
      runtimeDir: tmpDir,
      host: "127.0.0.1",
      port: 0,
      enableBackgroundSchedulers: false,
    });
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;
    return { baseUrl, inst };
  }

  async function installHeadlessScript(
    srv: ControlPlaneInstance,
    manifest: Record<string, unknown>,
    code: string,
  ) {
    const zip = createZipBuffer([
      { name: "manifest.json", content: JSON.stringify(manifest) },
      { name: "index.ts", content: code },
    ]);
    const installed = await srv.context.scriptInstaller.installZip(zip, { activate: true });
    srv.context.scriptRepo.upsert({
      scriptId: installed.id,
      name: installed.manifest.name,
      version: installed.version,
      runtime: "L2-subprocess",
      sourceCode: code,
      manifest: installed.manifest,
      enabled: true,
    });
    srv.context.scriptVersionRepo.upsertVersion({
      scriptId: installed.id,
      version: installed.version,
      manifest: installed.manifest as unknown as Record<string, unknown>,
      installDir: installed.installDir,
      bundlePath: installed.bundlePath,
      packageSha256: installed.packageSha256,
      bundleSha256: installed.bundleSha256,
      isActive: true,
      installedAt: installed.installedAt,
    });
    return installed;
  }

  it("persists bindings in ScriptMetaRepository, exposes envSlots & GET /api/env boundScripts, and cascades on delete", async () => {
    const { baseUrl, inst: srv } = await bootServer();

    const sharedPrimary = srv.context.envRepo.create({
      name: "SHARED_TOKEN",
      value: "tok_primary_111",
      remark: "Work",
    });
    const sharedSecondary = srv.context.envRepo.create({
      name: "SHARED_TOKEN",
      value: "tok_secondary_222",
      remark: "Personal",
    });
    srv.context.envRepo.create({
      name: "DIRECT_KEY",
      value: "direct_val_333",
      remark: "Default",
    });

    await installHeadlessScript(
      srv,
      {
        id: "acme.binding-slots",
        name: "Binding Slots Demo",
        version: "1.0.0",
        entry: "index.ts",
        platforms: ["headless"],
        permissions: ["env.read"],
        allowedEnv: ["DIRECT_KEY", "API_TOKEN", "UNSET_KEY"],
      },
      `export default { run() { return { ok: true }; } };`,
    );

    // Before binding: DIRECT_KEY matched, API_TOKEN missing, UNSET_KEY missing
    const listBefore = await fetch(`${baseUrl}/api/scripts`);
    expect(listBefore.status).toBe(200);
    const beforeBody = (await listBefore.json()) as {
      items: Array<{
        scriptId: string;
        envSlots: Array<{ slotName: string; status: string; targetName: string }>;
      }>;
    };
    const scBefore = beforeBody.items.find((s) => s.scriptId === "acme.binding-slots");
    expect(scBefore?.envSlots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ slotName: "DIRECT_KEY", status: "matched" }),
        expect.objectContaining({ slotName: "API_TOKEN", status: "missing" }),
        expect.objectContaining({ slotName: "UNSET_KEY", status: "missing" }),
      ]),
    );

    // Bind API_TOKEN to specific entry sharedSecondary, and UNSET_KEY by name to SHARED_TOKEN
    const saveRes = await fetch(`${baseUrl}/api/scripts/acme.binding-slots/env-bindings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bindings: {
          API_TOKEN: { targetName: "SHARED_TOKEN", targetEnvId: sharedSecondary.id },
          UNSET_KEY: { targetName: "SHARED_TOKEN" },
        },
      }),
    });
    expect(saveRes.status).toBe(200);
    const saveBody = (await saveRes.json()) as {
      envBindings: Record<string, { targetName?: string; targetEnvId?: string }>;
      item: {
        envSlots: Array<{
          slotName: string;
          status: string;
          targetName: string;
          targetEnvId?: string;
          matchCount: number;
        }>;
      };
    };
    expect(saveBody.envBindings.API_TOKEN).toEqual({
      targetName: "SHARED_TOKEN",
      targetEnvId: sharedSecondary.id,
    });
    expect(saveBody.envBindings.UNSET_KEY).toEqual({ targetName: "SHARED_TOKEN" });
    expect(saveBody.item.envSlots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          slotName: "API_TOKEN",
          status: "bound",
          targetName: "SHARED_TOKEN",
          targetEnvId: sharedSecondary.id,
          matchCount: 1,
        }),
        expect.objectContaining({
          slotName: "UNSET_KEY",
          status: "bound",
          targetName: "SHARED_TOKEN",
          matchCount: 2,
        }),
      ]),
    );

    // GET /api/env returns boundScripts reverse references
    const envListRes = await fetch(`${baseUrl}/api/env?name=SHARED_TOKEN`);
    expect(envListRes.status).toBe(200);
    const envListBody = (await envListRes.json()) as {
      items: Array<{
        id: string;
        boundScripts?: Array<{ scriptId: string; slotName: string; mode: string }>;
      }>;
    };
    const primaryItem = envListBody.items.find((e) => e.id === sharedPrimary.id);
    const secondaryItem = envListBody.items.find((e) => e.id === sharedSecondary.id);
    expect(primaryItem?.boundScripts).toEqual([
      expect.objectContaining({
        scriptId: "acme.binding-slots",
        slotName: "UNSET_KEY",
        mode: "name",
      }),
    ]);
    expect(secondaryItem?.boundScripts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scriptId: "acme.binding-slots",
          slotName: "API_TOKEN",
          mode: "id",
        }),
        expect.objectContaining({
          scriptId: "acme.binding-slots",
          slotName: "UNSET_KEY",
          mode: "name",
        }),
      ]),
    );

    // Deleting the bound specific entry marks API_TOKEN slot as broken
    srv.context.envRepo.delete(sharedSecondary.id);
    const listAfterEnvDel = await fetch(`${baseUrl}/api/scripts`);
    const afterEnvDelBody = (await listAfterEnvDel.json()) as {
      items: Array<{
        scriptId: string;
        envSlots: Array<{ slotName: string; status: string }>;
      }>;
    };
    const scBroken = afterEnvDelBody.items.find((s) => s.scriptId === "acme.binding-slots");
    expect(scBroken?.envSlots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ slotName: "API_TOKEN", status: "broken" }),
        expect.objectContaining({ slotName: "UNSET_KEY", status: "bound" }),
      ]),
    );

    // Deleting the script cascades and removes rows from script_env_bindings
    srv.context.scriptRepo.delete("acme.binding-slots");
    expect(srv.context.scriptMetaRepo.getEnvBindings("acme.binding-slots")).toEqual({});
    expect(srv.context.scriptMetaRepo.listEnvBindingRefs()).toEqual([]);
  });

  it("remaps ctx.env.get, list, set, and markStatus transparently while keeping CapabilityGateway allowlist intact", async () => {
    const { baseUrl, inst: srv } = await bootServer();

    const firstRec = srv.context.envRepo.create({
      name: "ORG_TOKEN",
      value: "org_tok_first",
      remark: "Primary",
    });
    const secondRec = srv.context.envRepo.create({
      name: "ORG_TOKEN",
      value: "org_tok_second",
      remark: "Secondary",
    });

    await installHeadlessScript(
      srv,
      {
        id: "acme.remap-runtime",
        name: "Remap Runtime Job",
        version: "1.0.0",
        entry: "index.ts",
        platforms: ["headless"],
        permissions: ["env.read", "env.status", "env.write"],
        allowedEnv: ["SCRIPT_TOKEN"],
      },
      `import { defineScript } from "@pilot/script-sdk";
      export default defineScript({
        async run(ctx) {
          const val = await ctx.env.get("SCRIPT_TOKEN");
          const entries = await ctx.env.list("SCRIPT_TOKEN");
          await ctx.env.markStatus(entries[0].id, "expired", "401 unauthorized");
          await ctx.env.set("SCRIPT_TOKEN", "org_tok_second_rotated");
          return {
            ok: true,
            output: {
              readMatched: val === "org_tok_second",
              entryCount: entries.length,
              entryId: entries[0].id,
            },
          };
        },
      });`,
    );

    // Bind logical slot SCRIPT_TOKEN to the specific secondRec entry
    srv.context.scriptMetaRepo.setEnvBindings("acme.remap-runtime", {
      SCRIPT_TOKEN: { targetName: "ORG_TOKEN", targetEnvId: secondRec.id },
    });

    const trigRes = await fetch(`${baseUrl}/api/open/runs/trigger`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetKind: "headless", scriptId: "acme.remap-runtime" }),
    });
    expect(trigRes.status).toBe(202);
    const { item } = (await trigRes.json()) as { item: { runId: string } };
    await srv.context.runManager.waitForRun(item.runId);

    const runRec = srv.context.runRepo.getRun(item.runId);
    expect(runRec?.status).toBe("success");
    expect(runRec?.output).toMatchObject({
      readMatched: true,
      entryCount: 1,
      entryId: secondRec.id,
    });

    // Verify mutations hit secondRec and left firstRec untouched
    const updatedFirst = srv.context.envRepo.getById(firstRec.id);
    const updatedSecond = srv.context.envRepo.getById(secondRec.id);
    expect(updatedFirst?.value).toBe("org_tok_first");
    expect(updatedFirst?.status).toBe("active");
    expect(updatedSecond?.value).toBe("org_tok_second_rotated");
    // set() resets status back to active in EnvVarRepository
    expect(updatedSecond?.status).toBe("active");
  });

  it("fans out across bound accountEnv entries for both targetName and targetEnvId", async () => {
    const { inst: srv } = await bootServer();

    const acc1 = srv.context.envRepo.create({
      name: "SHARED_ACCOUNTS",
      value: "cookie_a=1",
      remark: "User A",
    });
    const acc2 = srv.context.envRepo.create({
      name: "SHARED_ACCOUNTS",
      value: "cookie_b=2",
      remark: "User B",
    });

    await installHeadlessScript(
      srv,
      {
        id: "acme.fanout-bound",
        name: "Bound Fanout Job",
        version: "1.0.0",
        entry: "index.ts",
        platforms: ["headless"],
        permissions: ["env.read", "env.status"],
        accountEnv: "APP_ACCOUNT",
        allowedEnv: ["APP_ACCOUNT"],
      },
      `import { defineScript } from "@pilot/script-sdk";
      export default defineScript({
        async run(ctx) {
          const val = await ctx.env.get("APP_ACCOUNT");
          const tag = val === "cookie_a=1" ? "A" : val === "cookie_b=2" ? "B" : "unknown";
          return {
            ok: true,
            output: {
              matchedTag: tag,
              currentId: ctx.run.account?.envId ?? null,
            },
          };
        },
      });`,
    );

    // 1. Bind by targetName -> fans out to both acc1 and acc2
    srv.context.scriptMetaRepo.setEnvBindings("acme.fanout-bound", {
      APP_ACCOUNT: { targetName: "SHARED_ACCOUNTS" },
    });

    const batch = await srv.context.runManager.startFanOutQueueRun({
      targetKind: "headless",
      steps: [{ activityId: "script:acme.fanout-bound" }],
      label: "Bound Fanout Job",
      envName: "APP_ACCOUNT",
      accountRun: { concurrency: 2 },
    });
    expect(batch.totalAccounts).toBe(2);
    expect(batch.batchId).toBeTruthy();
    for (const run of batch.items) {
      await srv.context.runManager.waitForRun(run.runId);
    }
    const batchRuns = srv.context.runRepo.listRuns({ batchId: batch.batchId, limit: 10 });
    expect(batchRuns).toHaveLength(2);
    expect(batchRuns.every((r) => r.status === "success")).toBe(true);
    const tags = batchRuns.map((r) => r.output?.matchedTag).sort();
    expect(tags).toEqual(["A", "B"]);

    // 2. Bind by targetEnvId -> fans out only to acc2
    srv.context.scriptMetaRepo.setEnvBindings("acme.fanout-bound", {
      APP_ACCOUNT: { targetName: "SHARED_ACCOUNTS", targetEnvId: acc2.id },
    });
    const single = await srv.context.runManager.startFanOutQueueRun({
      targetKind: "headless",
      steps: [{ activityId: "script:acme.fanout-bound" }],
      label: "Bound Fanout Single",
      envName: "APP_ACCOUNT",
    });
    expect(single.totalAccounts).toBe(1);
    expect(single.items).toHaveLength(1);
    const firstRunId = single.items[0]?.runId;
    expect(firstRunId).toBeTruthy();
    if (firstRunId) {
      await srv.context.runManager.waitForRun(firstRunId);
      const singleRun = srv.context.runRepo.getRun(firstRunId);
      expect(singleRun?.status).toBe("success");
      expect(singleRun?.output).toMatchObject({
        matchedTag: "B",
        currentId: acc2.id,
      });
    }
    expect(acc1.id).not.toBe(acc2.id);
  });

  it("exports and restores script envBindings in config backup ZIP including remark fallback", async () => {
    const { inst: srv } = await bootServer();

    const envEntry = srv.context.envRepo.create({
      name: "BACKUP_SHARED_KEY",
      value: "secret_backup_val",
      remark: "Prod Key",
    });

    await installHeadlessScript(
      srv,
      {
        id: "acme.backup-binding",
        name: "Backup Binding Job",
        version: "1.0.0",
        entry: "index.ts",
        platforms: ["headless"],
        permissions: ["env.read"],
        allowedEnv: ["SLOT_A", "SLOT_B"],
      },
      `export default { run() { return { ok: true }; } };`,
    );

    srv.context.scriptMetaRepo.setEnvBindings("acme.backup-binding", {
      SLOT_A: { targetName: "BACKUP_SHARED_KEY", targetEnvId: envEntry.id },
      SLOT_B: { targetName: "BACKUP_SHARED_KEY" },
    });

    const zipBuf = await exportConfigBackupZip(srv.context);
    const { bundle, scriptZips } = await parseConfigBackupZip(zipBuf);

    // Wipe script & env, then recreate env with a different ID but same (name, remark)
    srv.context.scriptRepo.delete("acme.backup-binding");
    srv.context.envRepo.delete(envEntry.id);
    const recreatedEnv = srv.context.envRepo.create({
      name: "BACKUP_SHARED_KEY",
      value: "secret_backup_val_new",
      remark: "Prod Key",
    });
    expect(recreatedEnv.id).not.toBe(envEntry.id);

    // Remove envVars from bundle so import keeps recreatedEnv and triggers remark fallback
    const mutatedBundle = structuredClone(bundle) as { data: { envVars?: unknown[] } };
    mutatedBundle.data.envVars = [];

    const report = await importConfigBackup(srv.context, mutatedBundle, {
      strategy: "merge",
      scriptZips,
    });
    expect(report.counts.scripts.created).toBe(1);

    const restored = srv.context.scriptMetaRepo.getEnvBindings("acme.backup-binding");
    expect(restored.SLOT_A).toEqual({
      targetName: "BACKUP_SHARED_KEY",
      targetEnvId: recreatedEnv.id,
    });
    expect(restored.SLOT_B).toEqual({
      targetName: "BACKUP_SHARED_KEY",
    });
  });

  it("validates declared slots, targetName format, strips identity bindings, and blocks unmapped fallback in getNameById", async () => {
    const { baseUrl, inst: srv } = await bootServer();

    const origRec = srv.context.envRepo.create({
      name: "API_TOKEN",
      value: "orig_secret_val",
      remark: "Original",
    });
    const boundRec = srv.context.envRepo.create({
      name: "SHARED_TOKEN",
      value: "shared_secret_val",
      remark: "Shared",
    });

    await installHeadlessScript(
      srv,
      {
        id: "acme.binding-guard",
        name: "Binding Guard Job",
        version: "1.0.0",
        entry: "index.ts",
        platforms: ["headless"],
        permissions: ["env.read", "env.status"],
        allowedEnv: ["API_TOKEN"],
      },
      `export default { run() { return { ok: true }; } };`,
    );

    // 1. Reject undeclared slot
    const undeclaredRes = await fetch(`${baseUrl}/api/scripts/acme.binding-guard/env-bindings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bindings: { SECRET_OTHER: { targetName: "SHARED_TOKEN" } } }),
    });
    expect(undeclaredRes.status).toBe(400);

    // 2. Reject invalid targetName characters
    const invalidNameRes = await fetch(`${baseUrl}/api/scripts/acme.binding-guard/env-bindings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bindings: { API_TOKEN: { targetName: "bad name!" } } }),
    });
    expect(invalidNameRes.status).toBe(400);

    // 3. Strip no-op identity binding (targetName === slotName without targetEnvId)
    const identityRes = await fetch(`${baseUrl}/api/scripts/acme.binding-guard/env-bindings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bindings: { API_TOKEN: { targetName: "API_TOKEN" } } }),
    });
    expect(identityRes.status).toBe(200);
    const identityBody = (await identityRes.json()) as {
      envBindings: Record<string, unknown>;
    };
    expect(identityBody.envBindings).toEqual({});

    // 4. EnvVarHandle.getNameById blocks unmapped physical entry with same name when slot is remapped
    const handle = new EnvVarHandle(srv.context.envRepo, "live", undefined, undefined, undefined, {
      API_TOKEN: { targetName: "SHARED_TOKEN", targetEnvId: boundRec.id },
    });
    expect(await handle.getNameById(boundRec.id)).toBe("API_TOKEN");
    expect(await handle.getNameById(origRec.id)).toBeUndefined();
  });
});
