import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_HEADLESS_POOL_ID } from "@pilot/contracts";
import { CompositePlatformAdapter, resolveDefaultAssetsDir } from "@pilot/device-gateway";
import { createZipBuffer } from "@pilot/script-runner";
import { SqliteDatabase } from "@pilot/storage";
import { afterEach, describe, expect, it } from "vitest";
import { type ControlPlaneContext, createControlPlaneContext } from "../src/context.js";
import {
  buildScriptPatrolFailureEntry,
  computePatrolFailureBackoffMs,
  isPatrolStateDue,
} from "../src/scripts/script-entries.js";

describe("@pilot/server patrol failure backoff, circuit breaker, and env-expired auto-resume", () => {
  let ctx: ControlPlaneContext | null = null;
  let tmpDir: string | null = null;

  afterEach(async () => {
    if (ctx) {
      await ctx.runManager.stopAll();
      ctx.db.close();
      ctx = null;
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = null;
    }
  });

  async function bootContextWithPatrolScript(input: {
    scriptId: string;
    name: string;
    code: string;
    permissions?: string[];
    envAllowlist?: string[];
  }) {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-patrol-backoff-"));
    ctx = createControlPlaneContext({
      db: new SqliteDatabase(":memory:"),
      platformAdapter: new CompositePlatformAdapter(),
      assetsDir: resolveDefaultAssetsDir(),
      runtimeDir: tmpDir,
      mode: "headless",
    });

    const zip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: input.scriptId,
          name: input.name,
          version: "1.0.0",
          entry: "index.ts",
          triggerMode: "cooldown",
          platforms: ["headless"],
          permissions: input.permissions ?? ["kv.rw"],
          ...(input.envAllowlist ? { envAllowlist: input.envAllowlist } : {}),
        }),
      },
      {
        name: "index.ts",
        content: input.code,
      },
    ]);

    const installed = await ctx.scriptInstaller.installZip(zip, { activate: true });
    ctx.scriptRepo.upsert({
      scriptId: installed.id,
      name: installed.manifest.name,
      version: installed.version,
      runtime: "L2-subprocess",
      sourceCode: "",
      manifest: { ...installed.manifest, scriptId: installed.id },
      enabled: true,
    });
    ctx.scriptVersionRepo.upsertVersion({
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
    ctx.scriptMetaRepo.setTargetBindings(installed.id, [DEFAULT_HEADLESS_POOL_ID]);
    return ctx;
  }

  it("computes bounded exponential backoff and trips circuit breaker on consecutive failures", () => {
    const cfg = {
      failureBackoffBaseSec: 120,
      failureBackoffMaxSec: 600,
      maxConsecutiveFailures: 3,
    };
    expect(computePatrolFailureBackoffMs(1, cfg)).toBe(120_000);
    expect(computePatrolFailureBackoffMs(2, cfg)).toBe(240_000);
    expect(computePatrolFailureBackoffMs(3, cfg)).toBe(480_000);
    expect(computePatrolFailureBackoffMs(4, cfg)).toBe(600_000);

    const now = 1_700_000_000_000;
    const first = buildScriptPatrolFailureEntry({
      targetKind: "headless",
      targetId: DEFAULT_HEADLESS_POOL_ID,
      activityId: "script:acme.patrol",
      reason: "Network timeout",
      nowMs: now,
      patrolConfig: cfg,
    });
    expect(first.newlySuspended).toBe(false);
    expect(first.entry.state).toBe("blocked");
    expect(first.entry.failStreak).toBe(1);
    expect(first.entry.nextRunAt).toBe(now + 120_000);
    expect(isPatrolStateDue(first.entry, now + 30_000)).toBe(false);
    expect(isPatrolStateDue(first.entry, now + 120_000)).toBe(true);

    const second = buildScriptPatrolFailureEntry({
      targetKind: "headless",
      targetId: DEFAULT_HEADLESS_POOL_ID,
      activityId: "script:acme.patrol",
      reason: "Network timeout",
      previous: first.entry,
      nowMs: now + 120_000,
      patrolConfig: cfg,
    });
    expect(second.newlySuspended).toBe(false);
    expect(second.entry.state).toBe("blocked");
    expect(second.entry.failStreak).toBe(2);
    expect(second.entry.nextRunAt).toBe(now + 120_000 + 240_000);

    const third = buildScriptPatrolFailureEntry({
      targetKind: "headless",
      targetId: DEFAULT_HEADLESS_POOL_ID,
      activityId: "script:acme.patrol",
      reason: "Network timeout",
      previous: second.entry,
      nowMs: now + 360_000,
      patrolConfig: cfg,
    });
    expect(third.newlySuspended).toBe(true);
    expect(third.entry.state).toBe("suspended");
    expect(third.entry.suspendedReason).toBe("circuit_open");
    expect(third.entry.failStreak).toBe(3);
    expect(third.entry.nextRunAt).toBeUndefined();
    expect(isPatrolStateDue(third.entry, now + 86_400_000)).toBe(false);
  });

  it("persists backoff, trips circuit breaker after repeated blocked outcomes, and records failedCount in run summary", async () => {
    const srv = await bootContextWithPatrolScript({
      scriptId: "acme.blocked-patrol",
      name: "Blocked Patrol",
      code: `import { defineScript } from "@pilot/script-sdk";
      export default defineScript({
        async run() {
          return { status: "blocked", reason: "Session token missing required fields" };
        },
      });`,
    });

    const target = { kind: "headless" as const, id: DEFAULT_HEADLESS_POOL_ID };
    const activityId = "script:acme.blocked-patrol";

    // Run #1: enters backoff (failStreak = 1) and records failedCount = 1
    const r1 = await srv.runManager.startPatrolRun({
      targetKind: "headless",
      targetId: DEFAULT_HEADLESS_POOL_ID,
      activityIds: [activityId],
    });
    await srv.runManager.waitForRun(r1.runId);
    const runRec1 = srv.runRepo.getRun(r1.runId);
    expect(runRec1?.status).toBe("failed");
    expect(runRec1?.summary.completedCount).toBe(0);
    expect(runRec1?.summary.failedCount).toBe(1);

    const state1 = srv.patrolRepo.getEntry(DEFAULT_HEADLESS_POOL_ID, activityId);
    expect(state1?.state).toBe("blocked");
    expect(state1?.failStreak).toBe(1);
    expect(state1?.nextRunAt).toBeGreaterThan(Date.now());
    expect(srv.runManager.listDuePatrolTargets(target, Date.now())).not.toContain(activityId);

    // Run #2: enters backoff (failStreak = 2)
    const r2 = await srv.runManager.startPatrolRun({
      targetKind: "headless",
      targetId: DEFAULT_HEADLESS_POOL_ID,
      activityIds: [activityId],
    });
    await srv.runManager.waitForRun(r2.runId);
    const state2 = srv.patrolRepo.getEntry(DEFAULT_HEADLESS_POOL_ID, activityId);
    expect(state2?.state).toBe("blocked");
    expect(state2?.failStreak).toBe(2);

    // Run #3: reaches maxConsecutiveFailures (default 3) -> suspended (circuit_open)
    const r3 = await srv.runManager.startPatrolRun({
      targetKind: "headless",
      targetId: DEFAULT_HEADLESS_POOL_ID,
      activityIds: [activityId],
    });
    await srv.runManager.waitForRun(r3.runId);
    const state3 = srv.patrolRepo.getEntry(DEFAULT_HEADLESS_POOL_ID, activityId);
    expect(state3?.state).toBe("suspended");
    expect(state3?.suspendedReason).toBe("circuit_open");
    expect(state3?.failStreak).toBe(3);
    expect(state3?.nextRunAt).toBeUndefined();
    expect(srv.runManager.listDuePatrolTargets(target, Date.now() + 86_400_000)).not.toContain(
      activityId,
    );

    // Manual cooldown reset restores eligibility
    srv.patrolRepo.resetEntry(DEFAULT_HEADLESS_POOL_ID, activityId);
    expect(srv.runManager.listDuePatrolTargets(target, Date.now())).toContain(activityId);
  });

  it("suspends immediately on env expiry and auto-resumes when the env var is restored", async () => {
    const srv = await bootContextWithPatrolScript({
      scriptId: "acme.env-patrol",
      name: "Env Patrol",
      permissions: ["kv.rw", "env.read", "env.status"],
      envAllowlist: ["DEMO_SESSION_COOKIE"],
      code: `import { defineScript } from "@pilot/script-sdk";
      export default defineScript({
        async run(ctx) {
          const items = await ctx.env.list("DEMO_SESSION_COOKIE");
          const item = items[0];
          if (!item || item.value === "expired-cookie") {
            if (item) {
              await ctx.env.markStatus(item.id, "expired", "401 Unauthorized");
            }
            return { status: "blocked", reason: "Session cookie expired" };
          }
          return { status: "claimed", nextRunAfterSec: 3600, reason: "Checked in" };
        },
      });`,
    });

    const env = srv.envRepo.create({
      name: "DEMO_SESSION_COOKIE",
      value: "expired-cookie",
      remark: "Primary",
    });

    const target = { kind: "headless" as const, id: DEFAULT_HEADLESS_POOL_ID };
    const activityId = "script:acme.env-patrol";

    // Single run marks env expired -> immediate suspension (env_expired)
    const r1 = await srv.runManager.startPatrolRun({
      targetKind: "headless",
      targetId: DEFAULT_HEADLESS_POOL_ID,
      activityIds: [activityId],
    });
    await srv.runManager.waitForRun(r1.runId);

    const suspended = srv.patrolRepo.getEntry(DEFAULT_HEADLESS_POOL_ID, activityId);
    expect(suspended?.state).toBe("suspended");
    expect(suspended?.suspendedReason).toBe("env_expired");
    expect(suspended?.blockedEnvIds).toEqual([env.id]);
    expect(srv.runManager.listDuePatrolTargets(target, Date.now() + 86_400_000)).not.toContain(
      activityId,
    );

    // Restoring env var automatically unfreezes the patrol entry
    srv.envRepo.update(env.id, { value: "fresh-cookie", status: "active" });
    const resumed = srv.patrolRepo.getEntry(DEFAULT_HEADLESS_POOL_ID, activityId);
    expect(resumed?.state).toBe("unknown");
    expect(resumed?.suspendedReason).toBeUndefined();
    expect(resumed?.blockedEnvIds).toBeUndefined();
    expect(srv.runManager.listDuePatrolTargets(target, Date.now())).toContain(activityId);

    // Next patrol run succeeds and records completedCount = 1, failedCount = 0
    const r2 = await srv.runManager.startPatrolRun({
      targetKind: "headless",
      targetId: DEFAULT_HEADLESS_POOL_ID,
      activityIds: [activityId],
    });
    await srv.runManager.waitForRun(r2.runId);
    const runRec2 = srv.runRepo.getRun(r2.runId);
    expect(runRec2?.status).toBe("success");
    expect(runRec2?.summary.completedCount).toBe(1);
    expect(runRec2?.summary.failedCount).toBe(0);
  });

  it("skips patrol targets that already have an in-flight script run on the same target", async () => {
    const srv = await bootContextWithPatrolScript({
      scriptId: "acme.slow-patrol",
      name: "Slow Patrol",
      code: `import { defineScript } from "@pilot/script-sdk";
      export default defineScript({
        async run(ctx) {
          await ctx.sleep(250);
          return { status: "claimed", nextRunAfterSec: 3600, reason: "Done" };
        },
      });`,
    });

    const target = { kind: "headless" as const, id: DEFAULT_HEADLESS_POOL_ID };
    const activityId = "script:acme.slow-patrol";

    // Before run starts, the patrol is due
    expect(srv.runManager.listDuePatrolTargets(target, Date.now())).toContain(activityId);

    // Start a standalone script run (same path used by CookieCloud auto-trigger or manual run)
    const active = await srv.runManager.startScriptRun({
      targetKind: "headless",
      targetId: DEFAULT_HEADLESS_POOL_ID,
      scriptId: "acme.slow-patrol",
      busyPolicy: "queue",
    });

    // While in-flight, patrol tick must not re-select the same activityId
    expect(srv.runManager.listDuePatrolTargets(target, Date.now())).not.toContain(activityId);
    expect(await srv.schedulerDaemon.tickPatrols(Date.now())).toBe(0);

    await srv.runManager.waitForRun(active.runId);

    // After finishing, cooldown is persisted so patrol remains not due
    expect(srv.runManager.listDuePatrolTargets(target, Date.now())).not.toContain(activityId);
    const state = srv.patrolRepo.getEntry(DEFAULT_HEADLESS_POOL_ID, activityId);
    expect(state?.state).toBe("waiting");
  });
});
