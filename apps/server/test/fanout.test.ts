import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CompositePlatformAdapter, resolveDefaultAssetsDir } from "@pilot/device-gateway";
import { createZipBuffer } from "@pilot/script-runner";
import { afterEach, describe, expect, it } from "vitest";
import { startControlPlane } from "../src/index.js";

const tmpDirs: string[] = [];
const runningServers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  while (runningServers.length > 0) {
    const srv = runningServers.pop();
    if (srv) await srv.close();
  }
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("multi-account fan-out execution", () => {
  it("isolates ctx.env and ctx.store per account, classifies expired/failed/success, and retries only failed accounts", async () => {
    const runtimeDir = mkdtempSync(path.join(os.tmpdir(), "pilotlight-fanout-"));
    tmpDirs.push(runtimeDir);

    const inst = await startControlPlane({
      dbPath: ":memory:",
      platformAdapter: new CompositePlatformAdapter(),
      assetsDir: resolveDefaultAssetsDir(),
      runtimeDir,
      host: "127.0.0.1",
      port: 0,
      mode: "headless",
      authPolicy: { disabled: true },
      enableBackgroundSchedulers: false,
    });
    runningServers.push(inst);
    const baseUrl = `http://127.0.0.1:${inst.address.port}`;

    // Install a single-account script declaring manifest.accountEnv (no for-loop, no envId boilerplate!)
    const zip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "acme.fanout-demo",
          name: "Fan-Out Demo",
          version: "1.0.0",
          entry: "index.ts",
          platforms: ["headless"],
          permissions: ["env.read", "env.status", "kv.rw"],
          accountEnv: "MY_COOKIE",
        }),
      },
      {
        name: "index.ts",
        content: `import { defineHeadlessScript } from "@pilot/script-sdk";
export default defineHeadlessScript({
  async run(ctx) {
    const cookie = await ctx.env.get("MY_COOKIE");
    const list = await ctx.env.list("MY_COOKIE");
    if (list.length !== 1) {
      throw new Error("Expected scoped env list length 1, got " + list.length);
    }
    const prevCount = Number((await ctx.store.get("runs")) ?? 0);
    await ctx.store.set("runs", prevCount + 1);
    await ctx.store.set("seenCookie", cookie);

    if (cookie === "cookie_expired") {
      await ctx.env.markCurrent("expired", "401 expired");
      return { status: "done", summary: "Marked expired" };
    }
    if (cookie === "cookie_flaky" && prevCount === 0) {
      throw new Error("Transient network error on first try");
    }
    return { status: "claimed", summary: "OK:" + (ctx.run.account?.remark ?? "") };
  },
});`,
      },
    ]);

    const installed = await inst.context.scriptInstaller.installZip(zip, { activate: true });
    inst.context.scriptRepo.upsert({
      scriptId: installed.id,
      name: installed.manifest.name,
      version: installed.version,
      runtime: "L2-subprocess",
      sourceCode: "",
      manifest: installed.manifest,
      enabled: true,
    });
    inst.context.scriptVersionRepo.upsertVersion({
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

    // Seed 4 accounts: 3 active + 1 already expired (should be skipped by skipAbnormal)
    const accOk = inst.context.envRepo.create({
      name: "MY_COOKIE",
      value: "cookie_ok",
      remark: "Account A",
    });
    const accExp = inst.context.envRepo.create({
      name: "MY_COOKIE",
      value: "cookie_expired",
      remark: "Account B",
    });
    const accFlaky = inst.context.envRepo.create({
      name: "MY_COOKIE",
      value: "cookie_flaky",
      remark: "Account C",
    });
    const accAlreadyExpired = inst.context.envRepo.create({
      name: "MY_COOKIE",
      value: "cookie_old",
      remark: "Account D",
    });
    inst.context.envRepo.markStatus(accAlreadyExpired.id, "expired", "already dead");

    // Capture consolidated batch notifications
    const emittedNotifications: Array<{ title: string; body: string }> = [];
    inst.context.eventBus.on("notification:emit", (ev) => {
      emittedNotifications.push({ title: ev.title, body: ev.body });
    });

    // Create a normal headless schedule WITHOUT any manual fanOut toggle — platform auto-detects manifest.accountEnv!
    const saveRes = await fetch(`${baseUrl}/api/schedules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "sched-fanout-1",
        label: "Daily Checkin",
        enabled: true,
        scheduleType: "interval",
        targetKind: "headless",
        intervalMinutes: 60,
        steps: ["script:acme.fanout-demo"],
        targetIds: [],
        taskKinds: [],
        accountRun: {
          concurrency: 2,
          staggerSeconds: 0,
          skipAbnormal: true,
        },
      }),
    });
    expect(saveRes.status).toBe(200);

    // Trigger schedule -> should fan out to 3 active accounts (skipping Account D)
    const trigRes = await fetch(`${baseUrl}/api/schedules/sched-fanout-1/trigger`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(trigRes.status).toBe(202);
    const trigBody = (await trigRes.json()) as {
      batchId: string;
      totalAccounts: number;
      items: Array<{ runId: string }>;
    };
    expect(trigBody.batchId).toMatch(/^batch-/);
    expect(trigBody.totalAccounts).toBe(3);

    // Wait until all 3 runs in the batch reach terminal state
    const waitForBatchDone = async (batchId: string, expectedCount: number) => {
      for (let i = 0; i < 80; i++) {
        const runs = inst.context.runRepo.listRuns({ batchId, limit: 50 });
        if (
          runs.length === expectedCount &&
          runs.every((r) => r.status !== "running" && r.status !== "queued")
        ) {
          return runs;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`Batch ${batchId} did not finish in time`);
    };

    const batchRuns = await waitForBatchDone(trigBody.batchId, 3);
    const byEnvId = new Map(batchRuns.map((r) => [r.account?.envId, r]));

    expect(byEnvId.get(accOk.id)?.account?.accountOutcome).toBe("success");
    expect(byEnvId.get(accExp.id)?.account?.accountOutcome).toBe("expired");
    expect(byEnvId.get(accFlaky.id)?.account?.accountOutcome).toBe("failed");
    expect(byEnvId.has(accAlreadyExpired.id)).toBe(false);

    // Env status persisted for Account B
    expect(inst.context.envRepo.getById(accExp.id)?.status).toBe("expired");
    // Account C failure must NOT mark env expired
    expect(inst.context.envRepo.getById(accFlaky.id)?.status).toBe("active");

    // Per-account KV store isolation verified
    expect(inst.context.kvRepo.get(`script:acme.fanout-demo:env:${accOk.id}`, "seenCookie")).toBe(
      "cookie_ok",
    );
    expect(inst.context.kvRepo.get(`script:acme.fanout-demo:env:${accExp.id}`, "seenCookie")).toBe(
      "cookie_expired",
    );
    expect(
      inst.context.kvRepo.get(`script:acme.fanout-demo:env:${accFlaky.id}`, "seenCookie"),
    ).toBe("cookie_flaky");

    // Consolidated notification emitted once (give coordinator a tick)
    await new Promise((r) => setTimeout(r, 100));
    expect(emittedNotifications).toHaveLength(1);
    expect(emittedNotifications[0]?.body).toContain("Account B");
    expect(emittedNotifications[0]?.body).toContain("Account C");

    // Retry ONLY failed accounts in the batch -> should re-run only Account C and succeed!
    const retryRes = await fetch(`${baseUrl}/api/runs/batches/${trigBody.batchId}/retry-failed`, {
      method: "POST",
    });
    expect(retryRes.status).toBe(202);
    const retryBody = (await retryRes.json()) as { batchId: string; totalAccounts: number };
    expect(retryBody.totalAccounts).toBe(1);

    const retryRuns = await waitForBatchDone(retryBody.batchId, 1);
    expect(retryRuns[0]?.account?.envId).toBe(accFlaky.id);
    expect(retryRuns[0]?.account?.accountOutcome).toBe("success");

    // Manual script run when only 1 active account remains: runs directly without batchId wrapper while still injecting account context
    inst.context.envRepo.update(accFlaky.id, { enabled: false });
    const manualRun = await inst.context.runManager.startScriptRun({
      targetKind: "headless",
      scriptId: "acme.fanout-demo",
    });
    expect(manualRun.batchId).toBeUndefined();
    expect(manualRun.account?.envId).toBe(accOk.id);
    await inst.context.runManager.waitForRun(manualRun.runId);
    expect(inst.context.kvRepo.get(`script:acme.fanout-demo:env:${accOk.id}`, "runs")).toBe(2);

    // POST /api/scripts accepts & preserves accountEnv / allowedEnv across edits
    const scriptSaveRes = await fetch(`${baseUrl}/api/scripts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scriptId: "acme.editor-env-test",
        name: "Editor Env Test",
        version: "1.0.0",
        platforms: ["headless"],
        permissions: ["env.read", "env.status"],
        accountEnv: "EDITOR_COOKIE",
        allowedEnv: ["EXTRA_TOKEN"],
        sourceCode: `export default { async run(ctx) { return { ok: Boolean(await ctx.env.get("EDITOR_COOKIE")) }; } };`,
      }),
    });
    expect(scriptSaveRes.status).toBe(200);
    const saveBody = (await scriptSaveRes.json()) as {
      item: { accountEnv?: string; allowedEnv?: string[] };
    };
    expect(saveBody.item.accountEnv).toBe("EDITOR_COOKIE");
    expect(saveBody.item.allowedEnv).toEqual(
      expect.arrayContaining(["EDITOR_COOKIE", "EXTRA_TOKEN"]),
    );

    // Updating the same script without re-passing accountEnv/allowedEnv preserves existing allowlist
    const updateRes = await fetch(`${baseUrl}/api/scripts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scriptId: "acme.editor-env-test",
        name: "Editor Env Test v2",
        version: "1.0.1",
        platforms: ["headless"],
        permissions: ["env.read", "env.status"],
        sourceCode: `export default { async run(ctx) { return { ok: Boolean(await ctx.env.get("EXTRA_TOKEN")) }; } };`,
      }),
    });
    expect(updateRes.status).toBe(200);
    const updateBody = (await updateRes.json()) as {
      item: { accountEnv?: string; allowedEnv?: string[] };
    };
    expect(updateBody.item.accountEnv).toBe("EDITOR_COOKIE");
    expect(updateBody.item.allowedEnv).toEqual(
      expect.arrayContaining(["EDITOR_COOKIE", "EXTRA_TOKEN"]),
    );

    // Mixing two scripts with different accountEnv in one schedule is rejected with 400
    const conflictSchedRes = await fetch(`${baseUrl}/api/schedules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "sched-conflict-account-env",
        label: "Conflicting accountEnv schedule",
        enabled: true,
        scheduleType: "interval",
        intervalMinutes: 60,
        targetKind: "headless",
        targetIds: [],
        taskKinds: [],
        steps: ["script:acme.fanout-demo", "script:acme.editor-env-test"],
      }),
    });
    expect(conflictSchedRes.status).toBe(400);
    const conflictText = await conflictSchedRes.text();
    expect(conflictText).toContain("accountEnv");

    // Snippet eval inherits scriptId's allowedEnv and still blocks undeclared env names
    inst.context.envRepo.create({ name: "EXTRA_TOKEN", value: "tok-allowed-123", enabled: true });
    inst.context.envRepo.create({ name: "OTHER_SECRET", value: "tok-blocked-456", enabled: true });
    const evalOkRes = await fetch(`${baseUrl}/api/runs/eval-snippet`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetKind: "headless",
        scriptId: "acme.editor-env-test",
        permissions: ["env.read"],
        code: `return (await ctx.env.get("EXTRA_TOKEN")) === "tok-allowed-123";`,
      }),
    });
    expect(evalOkRes.status).toBe(200);
    const evalOkBody = (await evalOkRes.json()) as { ok: boolean; output?: unknown };
    expect(evalOkBody.ok).toBe(true);
    expect(evalOkBody.output).toBe(true);

    const evalBlockedRes = await fetch(`${baseUrl}/api/runs/eval-snippet`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetKind: "headless",
        scriptId: "acme.editor-env-test",
        permissions: ["env.read"],
        code: `return await ctx.env.get("OTHER_SECRET");`,
      }),
    });
    expect(evalBlockedRes.status).toBe(200);
    const evalBlockedBody = (await evalBlockedRes.json()) as { ok: boolean; error?: string };
    expect(evalBlockedBody.ok).toBe(false);
    expect(evalBlockedBody.error).toContain("OTHER_SECRET");

    // Schedule accountTags subset filtering: only accounts matching the tag should run
    const taggedEnv = inst.context.envRepo.create({
      name: "MY_COOKIE",
      value: "cookie_ok",
      remark: "Account VIP",
      tags: ["vip"],
      enabled: true,
    });
    const tagSchedRes = await fetch(`${baseUrl}/api/schedules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "sched-vip-only",
        label: "VIP Only Checkin",
        enabled: true,
        scheduleType: "interval",
        intervalMinutes: 60,
        targetKind: "headless",
        targetIds: [],
        taskKinds: [],
        steps: ["script:acme.fanout-demo"],
        accountRun: {
          concurrency: 1,
          staggerSeconds: 0,
          skipAbnormal: true,
          accountTags: ["vip"],
        },
      }),
    });
    expect(tagSchedRes.status).toBe(200);
    const vipTrigRes = await fetch(`${baseUrl}/api/schedules/sched-vip-only/trigger`, {
      method: "POST",
    });
    expect(vipTrigRes.status).toBe(202);
    const vipTrigBody = (await vipTrigRes.json()) as {
      totalAccounts: number;
      items: Array<{ runId: string; account?: { envId: string } }>;
    };
    expect(vipTrigBody.totalAccounts).toBe(1);
    expect(vipTrigBody.items[0]?.account?.envId).toBe(taggedEnv.id);
    if (vipTrigBody.items[0]?.runId) {
      await inst.context.runManager.waitForRun(vipTrigBody.items[0].runId);
    }

    // GET /api/runs/health returns 7-day trend, totals, failing scripts, failed batches, and abnormal envs
    const healthRes = await fetch(`${baseUrl}/api/runs/health?days=7`);
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as {
      days: number;
      totals: {
        totalRuns: number;
        successRuns: number;
        failedRuns: number;
        abnormalEnvCount: number;
      };
      dailyTrend: Array<{ date: string; total: number }>;
      failingScripts: Array<{ label: string; failedRuns: number }>;
      failedBatches: Array<{ batchId: string; retryableCount: number }>;
      abnormalEnvs: Array<{ name: string; status: string }>;
    };
    expect(healthBody.days).toBe(7);
    expect(healthBody.dailyTrend).toHaveLength(7);
    expect(healthBody.totals.totalRuns).toBeGreaterThanOrEqual(4);
    expect(healthBody.totals.successRuns).toBeGreaterThanOrEqual(2);
    expect(healthBody.totals.failedRuns).toBeGreaterThanOrEqual(1);
    expect(healthBody.failingScripts.length).toBeGreaterThanOrEqual(1);
    expect(healthBody.failedBatches.length).toBeGreaterThanOrEqual(1);
    expect(
      healthBody.abnormalEnvs.some((e) => e.name === "MY_COOKIE" && e.status === "expired"),
    ).toBe(true);
  });
});
