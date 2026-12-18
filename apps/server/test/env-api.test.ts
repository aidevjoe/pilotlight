import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_HEADLESS_POOL_ID } from "@pilot/contracts";
import { CompositePlatformAdapter, resolveDefaultAssetsDir } from "@pilot/device-gateway";
import { createZipBuffer } from "@pilot/script-runner";
import { afterEach, describe, expect, it } from "vitest";
import { type ControlPlaneInstance, startControlPlane } from "../src/index.js";

describe("@pilot/server env & OpenAPI endpoints", () => {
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
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-env-api-"));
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

  it("supports /api/env CRUD, reorder, batch-toggle, reset-status, and /api/open/env/upsert", async () => {
    const { baseUrl } = await bootServer();

    // Create two entries under same name
    const c1 = await fetch(`${baseUrl}/api/env`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "SHOP_COOKIE",
        value: "ck_secret_1111",
        remark: "Account A",
        tags: ["shop"],
      }),
    });
    expect(c1.status).toBe(201);
    const { item: item1 } = (await c1.json()) as { item: { id: string; status: string } };

    const c2 = await fetch(`${baseUrl}/api/env`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "SHOP_COOKIE",
        value: "ck_secret_2222",
        remark: "Account B",
      }),
    });
    expect(c2.status).toBe(201);
    const { item: item2 } = (await c2.json()) as { item: { id: string } };

    // Reorder
    const reorderRes = await fetch(`${baseUrl}/api/env/reorder`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "SHOP_COOKIE", orderedIds: [item2.id, item1.id] }),
    });
    expect(reorderRes.status).toBe(200);
    const reorderBody = (await reorderRes.json()) as { items: Array<{ id: string }> };
    expect(reorderBody.items.map((i) => i.id)).toEqual([item2.id, item1.id]);

    // Mark expired via PATCH then reset via OpenAPI upsert
    const patchRes = await fetch(`${baseUrl}/api/env/${item1.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "expired", statusMessage: "token expired" }),
    });
    expect(patchRes.status).toBe(200);

    const upsertRes = await fetch(`${baseUrl}/api/open/env/upsert`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "SHOP_COOKIE",
        remark: "Account A",
        value: "ck_secret_refreshed_9999",
      }),
    });
    expect(upsertRes.status).toBe(200);
    const upsertBody = (await upsertRes.json()) as {
      created: boolean;
      item: { id: string; value: string; masked?: boolean; status: string; statusMessage: string };
    };
    expect(upsertBody.created).toBe(false);
    expect(upsertBody.item.id).toBe(item1.id);
    expect(upsertBody.item.masked).toBe(true);
    expect(upsertBody.item.value).not.toBe("ck_secret_refreshed_9999");
    expect(upsertBody.item.status).toBe("active");
    expect(upsertBody.item.statusMessage).toBe("");

    // List endpoint returns masked values by default
    const listRes = await fetch(`${baseUrl}/api/env?name=SHOP_COOKIE`);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      items: Array<{ id: string; value: string; masked?: boolean }>;
    };
    const listed1 = listBody.items.find((i) => i.id === item1.id);
    expect(listed1?.masked).toBe(true);
    expect(listed1?.value).not.toBe("ck_secret_refreshed_9999");

    // Dedicated reveal endpoint returns plaintext with no-store cache header
    const revealRes = await fetch(`${baseUrl}/api/env/${item1.id}/reveal`);
    expect(revealRes.status).toBe(200);
    expect(revealRes.headers.get("cache-control")).toContain("no-store");
    const revealBody = (await revealRes.json()) as { id: string; value: string };
    expect(revealBody.id).toBe(item1.id);
    expect(revealBody.value).toBe("ck_secret_refreshed_9999");

    // Oversized value (> 64KB) is rejected
    const bigRes = await fetch(`${baseUrl}/api/env`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "TOO_BIG",
        value: "x".repeat(64 * 1024 + 1),
      }),
    });
    expect(bigRes.status).toBe(400);

    // Batch toggle & delete
    const toggleRes = await fetch(`${baseUrl}/api/env/batch-toggle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [item2.id], enabled: false }),
    });
    expect(toggleRes.status).toBe(200);

    const delRes = await fetch(`${baseUrl}/api/env/${item2.id}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);
  });

  it("triggers a headless script via /api/open/runs/trigger that reads ctx.env, marks status, and redacts logs", async () => {
    const { baseUrl, inst: srv } = await bootServer();

    const envRec = srv.context.envRepo.create({
      name: "API_TOKEN",
      value: "super_secret_token_987654",
      remark: "Primary",
    });

    const zip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "acme.env-openapi",
          name: "Env OpenAPI Job",
          version: "1.0.0",
          entry: "index.ts",
          platforms: ["headless"],
          permissions: ["env.read", "env.status"],
          envAllowlist: ["API_TOKEN"],
        }),
      },
      {
        name: "index.ts",
        content: `import { defineScript } from "@pilot/script-sdk";
        export default defineScript({
          async run(ctx) {
            const entries = await ctx.env.list("API_TOKEN");
            ctx.log.info("Loaded token: " + entries[0].value, { secret: entries[0].value });
            await ctx.env.markStatus(entries[0].id, "expired", "401 from upstream");
            return { checked: entries.length };
          },
        });`,
      },
    ]);

    const installed = await srv.context.scriptInstaller.installZip(zip, { activate: true });
    srv.context.scriptRepo.upsert({
      scriptId: installed.id,
      name: installed.manifest.name,
      version: installed.version,
      runtime: "L2-subprocess",
      sourceCode: "",
      manifest: { ...installed.manifest, scriptId: installed.id },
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

    const trigRes = await fetch(`${baseUrl}/api/open/runs/trigger`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetKind: "headless", scriptId: "acme.env-openapi" }),
    });
    expect(trigRes.status).toBe(202);
    const { item } = (await trigRes.json()) as { item: { runId: string; targetKind: string } };
    expect(item.targetKind).toBe("headless");

    await srv.context.runManager.waitForRun(item.runId);

    const updatedEnv = srv.context.envRepo.getById(envRec.id);
    expect(updatedEnv?.status).toBe("expired");
    expect(updatedEnv?.statusMessage).toBe("401 from upstream");

    const logs = srv.context.runRepo.queryEvents({ runId: item.runId, limit: 50 });
    const joined = JSON.stringify(logs);
    expect(joined).not.toContain("super_secret_token_987654");
    expect(joined).toContain("***");
  });

  it("reports headless & env stats in /api/status and triggers headless webhooks", async () => {
    const { baseUrl, inst: srv } = await bootServer();

    const env1 = srv.context.envRepo.create({
      name: "SERVICE_TOKEN",
      value: "tok_active_1",
      remark: "OK",
    });
    const env2 = srv.context.envRepo.create({
      name: "SERVICE_TOKEN",
      value: "tok_expired_2",
      remark: "Expired",
    });
    srv.context.envRepo.markStatus(env2.id, "expired", "401");
    expect(env1.status).toBe("active");

    const statusRes = await fetch(`${baseUrl}/api/status`);
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as {
      headless: { activeCount: number; queuedCount: number; maxConcurrency: number };
      env: { totalCount: number; expiredCount: number };
    };
    expect(statusBody.headless.activeCount).toBe(0);
    expect(statusBody.headless.queuedCount).toBe(0);
    expect(statusBody.headless.maxConcurrency).toBeGreaterThanOrEqual(1);
    expect(statusBody.env).toEqual({ totalCount: 2, expiredCount: 1 });

    // Install a headless script and bind a headless webhook to it
    const zip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "acme.wh-headless",
          name: "Webhook Headless Job",
          version: "1.0.0",
          entry: "index.ts",
          platforms: ["headless"],
          permissions: [],
        }),
      },
      {
        name: "index.ts",
        content: `export default { run() { return { status: "done", ok: true }; } };`,
      },
    ]);
    const installed = await srv.context.scriptInstaller.installZip(zip, { activate: true });
    srv.context.scriptRepo.upsert({
      scriptId: installed.id,
      name: installed.manifest.name,
      version: installed.version,
      runtime: "L2-subprocess",
      sourceCode: "",
      manifest: { ...installed.manifest, scriptId: installed.id },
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

    const createWhRes = await fetch(`${baseUrl}/api/webhooks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Headless Trigger",
        actionKind: "script",
        targetKind: "headless",
        scriptId: "acme.wh-headless",
      }),
    });
    expect(createWhRes.status).toBe(200);
    const { item: wh } = (await createWhRes.json()) as {
      item: { webhookId: string; secret: string; actionKind: string; targetKind: string };
    };
    expect(wh.actionKind).toBe("script");
    expect(wh.targetKind).toBe("headless");

    const triggerRes = await fetch(`${baseUrl}/api/webhooks/trigger/${wh.secret}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(triggerRes.status).toBe(202);
    const triggerBody = (await triggerRes.json()) as {
      ok: boolean;
      runId: string;
      targetKind: string;
      targetId: string;
    };
    expect(triggerBody.ok).toBe(true);
    expect(triggerBody.targetKind).toBe("headless");
    expect(triggerBody.targetId).toBe(DEFAULT_HEADLESS_POOL_ID);

    await srv.context.runManager.waitForRun(triggerBody.runId);
    const runRec = srv.context.runRepo.getRun(triggerBody.runId);
    expect(runRec?.status).toBe("success");
    expect(runRec?.targetKind).toBe("headless");
  });

  it("supports batch-create env vars with optional duplicate skipping", async () => {
    const { baseUrl } = await bootServer();

    const firstRes = await fetch(`${baseUrl}/api/env/batch-create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: [
          { name: "MY_COOKIE", value: "tok=1", remark: "Account 1", tags: ["batch"] },
          { name: "MY_COOKIE", value: "tok=2", remark: "Account 2", tags: ["batch"] },
          { name: "MY_COOKIE", value: "tok=1", remark: "Dup inside batch", tags: ["batch"] },
        ],
        skipDuplicate: true,
      }),
    });
    expect(firstRes.status).toBe(201);
    const firstBody = (await firstRes.json()) as {
      created: number;
      skipped: number;
      items: Array<{ name: string }>;
    };
    expect(firstBody.created).toBe(2);
    expect(firstBody.skipped).toBe(1);
    expect(firstBody.items).toHaveLength(2);

    const secondRes = await fetch(`${baseUrl}/api/env/batch-create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: [
          { name: "MY_COOKIE", value: "tok=2", remark: "Already exists" },
          { name: "MY_COOKIE", value: "tok=3", remark: "Account 3" },
        ],
        skipDuplicate: true,
      }),
    });
    expect(secondRes.status).toBe(201);
    const secondBody = (await secondRes.json()) as { created: number; skipped: number };
    expect(secondBody.created).toBe(1);
    expect(secondBody.skipped).toBe(1);
  });
});
