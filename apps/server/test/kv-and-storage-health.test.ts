import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CompositePlatformAdapter, resolveDefaultAssetsDir } from "@pilot/device-gateway";
import { createZipBuffer } from "@pilot/script-runner";
import { afterEach, describe, expect, it } from "vitest";
import { type ControlPlaneInstance, startControlPlane } from "../src/index.js";
import { syncInstalledVersionToRepos } from "../src/scripts/script-service.js";

describe("@pilot/server KV inspector & storage health APIs", () => {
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

  it("supports grouped KV inspection, editing with TTL, and scoped/full deletion", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-kv-inspector-"));
    inst = await startControlPlane({
      dbPath: path.join(tmpDir, "pilot.sqlite"),
      platformAdapter: new CompositePlatformAdapter(),
      assetsDir: resolveDefaultAssetsDir(),
      runtimeDir: tmpDir,
      host: "127.0.0.1",
      port: 0,
      mode: "headless",
      enableBackgroundSchedulers: false,
      authPolicy: { disabled: true },
    });
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;
    const ctx = inst.context;

    const code = `import { defineHeadlessScript } from "@pilot/script-sdk";
export default defineHeadlessScript({
  async run() {
    return { status: "done" };
  },
});`;
    const zip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "demo.kv-script",
          name: "KV Demo Script",
          version: "1.0.0",
          entry: "index.ts",
          platforms: ["headless"],
          permissions: ["kv.rw", "env.read"],
          accountEnv: "DEMO_COOKIE",
          allowedEnv: ["DEMO_COOKIE"],
        }),
      },
      { name: "index.ts", content: code },
    ]);
    const installed = await ctx.scriptInstaller.installZip(zip, { activate: true });
    syncInstalledVersionToRepos(ctx, installed, code, true);

    const acc1 = ctx.envRepo.create({
      name: "DEMO_COOKIE",
      value: "sid=alpha",
      remark: "Account Alpha",
    });

    // Seed an orphaned account KV entry and an expired TTL entry
    ctx.kvRepo.set("script:demo.kv-script:env:deleted-env-id", "stale_cursor", {
      __pilotTtl: 1,
      exp: Date.now() - 5_000,
      v: 42,
    });

    // PUT shared key
    const putShared = await fetch(`${baseUrl}/api/scripts/demo.kv-script/kv`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scope: "shared",
        key: "global_cursor",
        value: { page: 3 },
      }),
    });
    expect(putShared.status).toBe(200);

    // PUT account-scoped key with TTL
    const putAccount = await fetch(`${baseUrl}/api/scripts/demo.kv-script/kv`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scope: acc1.id,
        key: "cooldown",
        value: "waiting",
        ttlSec: 3600,
      }),
    });
    expect(putAccount.status).toBe(200);

    // GET grouped KV payload
    const getRes = await fetch(`${baseUrl}/api/scripts/demo.kv-script/kv`);
    expect(getRes.status).toBe(200);
    const payload = (await getRes.json()) as {
      scriptId: string;
      totalEntries: number;
      expiredCount: number;
      scopes: Array<{
        scopeId: string;
        scopeType: string;
        envRemark?: string;
        orphaned?: boolean;
        entries: Array<{ key: string; value: unknown; expired: boolean; expiresAt?: number }>;
      }>;
      availableAccounts: Array<{ envId: string; remark: string }>;
    };

    expect(payload.scriptId).toBe("demo.kv-script");
    expect(payload.totalEntries).toBe(3);
    expect(payload.expiredCount).toBe(1);
    expect(payload.availableAccounts).toHaveLength(1);
    expect(payload.availableAccounts[0]?.envId).toBe(acc1.id);

    const sharedScope = payload.scopes.find((s) => s.scopeId === "shared");
    expect(sharedScope?.entries[0]?.key).toBe("global_cursor");
    expect(sharedScope?.entries[0]?.value).toEqual({ page: 3 });

    const accScope = payload.scopes.find((s) => s.scopeId === acc1.id);
    expect(accScope?.envRemark).toBe("Account Alpha");
    expect(accScope?.entries[0]?.key).toBe("cooldown");
    expect(accScope?.entries[0]?.value).toBe("waiting");
    expect(accScope?.entries[0]?.expired).toBe(false);
    expect(typeof accScope?.entries[0]?.expiresAt).toBe("number");

    const orphanScope = payload.scopes.find((s) => s.scopeId === "deleted-env-id");
    expect(orphanScope?.orphaned).toBe(true);
    expect(orphanScope?.entries[0]?.expired).toBe(true);
    expect(orphanScope?.entries[0]?.value).toBe(42);

    // DELETE single key
    const delKey = await fetch(
      `${baseUrl}/api/scripts/demo.kv-script/kv?scope=${encodeURIComponent(acc1.id)}&key=cooldown`,
      { method: "DELETE" },
    );
    expect(delKey.status).toBe(200);
    expect(((await delKey.json()) as { deleted: number }).deleted).toBe(1);

    // DELETE all remaining keys
    const delAll = await fetch(`${baseUrl}/api/scripts/demo.kv-script/kv?all=true`, {
      method: "DELETE",
    });
    expect(delAll.status).toBe(200);
    expect(((await delAll.json()) as { deleted: number }).deleted).toBe(2);

    // Verify audit logs recorded
    expect(ctx.auditRepo.query({ action: "script.store_set" }).items.length).toBeGreaterThanOrEqual(
      2,
    );
    expect(ctx.auditRepo.query({ action: "script.store_delete" }).items.length).toBe(1);
    expect(ctx.auditRepo.query({ action: "script.store_clear" }).items.length).toBe(1);
  });

  it("reports storage health, detects zombie schedules, and reclaims orphan files and expired KV", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-storage-health-"));
    inst = await startControlPlane({
      dbPath: path.join(tmpDir, "pilot.sqlite"),
      platformAdapter: new CompositePlatformAdapter(),
      assetsDir: resolveDefaultAssetsDir(),
      runtimeDir: tmpDir,
      host: "127.0.0.1",
      port: 0,
      mode: "headless",
      enableBackgroundSchedulers: false,
      authPolicy: { disabled: true },
    });
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;
    const ctx = inst.context;

    // Seed orphan artifact directory & orphan approval attachment directory
    const orphanArtDir = path.join(tmpDir, "artifacts", "orphan-run-999");
    fs.mkdirSync(orphanArtDir, { recursive: true });
    fs.writeFileSync(path.join(orphanArtDir, "shot.png"), Buffer.alloc(4096, 1));

    const orphanAppDir = path.join(tmpDir, "approval-artifacts", "orphan-approval-999");
    fs.mkdirSync(orphanAppDir, { recursive: true });
    const orphanAppFile = path.join(orphanAppDir, "qr.png");
    fs.writeFileSync(orphanAppFile, Buffer.alloc(2048, 2));
    // Backdate mtime past the 60s in-flight safety grace window
    const pastTime = new Date(Date.now() - 120_000);
    fs.utimesSync(orphanAppFile, pastTime, pastTime);
    fs.utimesSync(orphanAppDir, pastTime, pastTime);

    // Seed an expired KV entry
    ctx.kvRepo.set("script:zombie-demo", "expired_key", {
      __pilotTtl: 1,
      exp: Date.now() - 10_000,
      v: "old",
    });

    // Seed 2 zombie schedules (missing script + empty steps)
    ctx.scheduleRepo.upsertSchedule({
      id: "sched-missing-script",
      label: "Broken Script Job",
      enabled: true,
      scheduleType: "cron",
      targetKind: "headless",
      cronExpr: "0 9 * * *",
      catchup: false,
      catchupWindowSeconds: 0,
      overlap: "queue",
      steps: ["script:nonexistent.script"],
      targetIds: [],
      taskKinds: [],
    });
    ctx.scheduleRepo.upsertSchedule({
      id: "sched-empty",
      label: "Empty Job",
      enabled: true,
      scheduleType: "cron",
      targetKind: "headless",
      cronExpr: "0 10 * * *",
      catchup: false,
      catchupWindowSeconds: 0,
      overlap: "queue",
      steps: [],
      targetIds: [],
      taskKinds: [],
    });

    // GET /api/system/storage-health
    const healthRes = await fetch(`${baseUrl}/api/system/storage-health`);
    expect(healthRes.status).toBe(200);
    const report = (await healthRes.json()) as {
      sqlite: { totalBytes: number; pageSize: number };
      tables: { kvEntries: number; expiredKvEntries: number };
      directories: {
        artifacts: { bytes: number; fileCount: number };
        approvalAttachments: { bytes: number; fileCount: number };
      };
      schedules: {
        enabledCount: number;
        zombieCount: number;
        zombies: Array<{ scheduleId: string; reason: string }>;
      };
    };

    expect(report.sqlite.totalBytes).toBeGreaterThan(0);
    expect(report.sqlite.pageSize).toBeGreaterThan(0);
    expect(report.tables.expiredKvEntries).toBe(1);
    expect(report.directories.artifacts.bytes).toBeGreaterThanOrEqual(4096);
    expect(report.directories.approvalAttachments.bytes).toBeGreaterThanOrEqual(2048);
    expect(report.schedules.enabledCount).toBe(2);
    expect(report.schedules.zombieCount).toBe(2);
    expect(report.schedules.zombies.map((z) => `${z.scheduleId}:${z.reason}`).sort()).toEqual([
      "sched-empty:empty_steps",
      "sched-missing-script:missing_script",
    ]);

    // POST /api/system/storage-reclaim
    const reclaimRes = await fetch(`${baseUrl}/api/system/storage-reclaim`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pruneHistory: true }),
    });
    expect(reclaimRes.status).toBe(200);
    const reclaim = (await reclaimRes.json()) as {
      ok: boolean;
      removedOrphanArtifacts: number;
      removedOrphanApprovals: number;
      prunedExpiredKv: number;
      health: {
        tables: { expiredKvEntries: number };
        directories: {
          artifacts: { fileCount: number };
          approvalAttachments: { fileCount: number };
        };
      };
    };

    expect(reclaim.ok).toBe(true);
    expect(reclaim.removedOrphanArtifacts).toBe(1);
    expect(reclaim.removedOrphanApprovals).toBe(1);
    expect(reclaim.prunedExpiredKv).toBe(1);
    expect(fs.existsSync(orphanArtDir)).toBe(false);
    expect(fs.existsSync(orphanAppDir)).toBe(false);
    expect(reclaim.health.tables.expiredKvEntries).toBe(0);
    expect(reclaim.health.directories.artifacts.fileCount).toBe(0);
    expect(reclaim.health.directories.approvalAttachments.fileCount).toBe(0);

    const audit = ctx.auditRepo.query({ action: "system.storage_reclaim" }).items[0];
    expect(audit).toBeDefined();
  });
});
