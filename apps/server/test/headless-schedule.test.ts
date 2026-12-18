import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_HEADLESS_POOL_ID } from "@pilot/contracts";
import { CompositePlatformAdapter, resolveDefaultAssetsDir } from "@pilot/device-gateway";
import { createZipBuffer } from "@pilot/script-runner";
import { afterEach, describe, expect, it } from "vitest";
import { type ControlPlaneInstance, startControlPlane } from "../src/index.js";

describe("@pilot/server unified scheduling (headless + interval + cron)", () => {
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

  async function bootServerWithHeadlessScript() {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-sched-api-"));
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

    const zip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "acme.headless-cron",
          name: "Headless Cron Job",
          version: "1.0.0",
          entry: "index.ts",
          platforms: ["headless"],
          permissions: ["kv.rw"],
        }),
      },
      {
        name: "index.ts",
        content: `import { defineScript } from "@pilot/script-sdk";
        export default defineScript({
          async run(ctx) {
            const count = Number((await ctx.store.get("runs")) ?? 0) + 1;
            await ctx.store.set("runs", count);
            ctx.log.info("Headless scheduled run #" + count);
            return { count };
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
      manifest: { ...installed.manifest, scriptId: installed.id },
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

    return { baseUrl, inst };
  }

  it("validates and previews cron expressions via /api/schedules/cron-preview", async () => {
    const { baseUrl } = await bootServerWithHeadlessScript();

    const okRes = await fetch(`${baseUrl}/api/schedules/cron-preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cronExpr: "*/15 * * * *", count: 5 }),
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as { ok: boolean; fires: number[]; error: string | null };
    expect(okBody.ok).toBe(true);
    expect(okBody.fires).toHaveLength(5);
    expect(okBody.error).toBeNull();

    const badRes = await fetch(`${baseUrl}/api/schedules/cron-preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cronExpr: "bad cron" }),
    });
    expect(badRes.status).toBe(200);
    const badBody = (await badRes.json()) as { ok: boolean; fires: number[]; error: string | null };
    expect(badBody.ok).toBe(false);
    expect(badBody.fires).toEqual([]);
    expect(badBody.error).toBeTruthy();
  });

  it("saves, previews, manually triggers, and daemon-ticks a headless cron schedule with 0 physical devices", async () => {
    const { baseUrl, inst: srv } = await bootServerWithHeadlessScript();

    // Confirm 0 physical devices registered
    expect(srv.context.deviceRepo.list()).toHaveLength(0);

    // Create headless cron schedule
    const createRes = await fetch(`${baseUrl}/api/schedules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "headless-cron-1",
        label: "Every 10m Headless",
        enabled: true,
        scheduleType: "cron",
        targetKind: "headless",
        cronExpr: "*/10 * * * *",
        catchup: false,
        catchupWindowSeconds: 0,
        overlap: "queue",
        steps: ["script:acme.headless-cron"],
        targetIds: [],
        taskKinds: [],
      }),
    });
    expect(createRes.status).toBe(200);
    const { item: saved } = (await createRes.json()) as {
      item: { id: string; scheduleType: string; targetKind: string; cronExpr: string };
    };
    expect(saved.scheduleType).toBe("cron");
    expect(saved.targetKind).toBe("headless");
    expect(saved.cronExpr).toBe("*/10 * * * *");

    // Preview returns DEFAULT_HEADLESS_POOL_ID with upcomingFires
    const previewRes = await fetch(`${baseUrl}/api/schedules/preview`);
    expect(previewRes.status).toBe(200);
    const previewBody = (await previewRes.json()) as {
      items: Array<{
        scheduleId: string;
        targetKind: string;
        scheduleType: string;
        perTarget: Array<{
          targetKind: string;
          targetId: string;
          nextFireAt: number;
          upcomingFires: number[];
        }>;
      }>;
    };
    expect(previewBody.items).toHaveLength(1);
    expect(previewBody.items[0]?.targetKind).toBe("headless");
    expect(previewBody.items[0]?.perTarget[0]?.targetId).toBe(DEFAULT_HEADLESS_POOL_ID);
    expect(previewBody.items[0]?.perTarget[0]?.upcomingFires).toHaveLength(5);

    // Manual trigger works without targetId
    const trigRes = await fetch(`${baseUrl}/api/schedules/headless-cron-1/trigger`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(trigRes.status).toBe(202);
    const trigBody = (await trigRes.json()) as { item: { runId: string; targetKind: string } };
    expect(trigBody.item.targetKind).toBe("headless");
    await srv.context.runManager.waitForRun(trigBody.item.runId);
    expect(srv.context.kvRepo.get("script:acme.headless-cron", "runs")).toBe(1);

    // Daemon tickSchedules fires headless schedule with 0 physical devices
    const t0 = new Date(2026, 5, 15, 10, 5, 0, 0).getTime();
    const firstTick = await srv.context.schedulerDaemon.tickSchedules(t0);
    expect(firstTick).toBe(0); // initializes nextFireAt to 10:10

    const t1 = new Date(2026, 5, 15, 10, 10, 0, 0).getTime();
    const secondTick = await srv.context.schedulerDaemon.tickSchedules(t1);
    expect(secondTick).toBe(1);

    // Wait for the daemon-triggered headless run to finish
    for (const active of srv.context.runManager.listActiveRuns()) {
      await srv.context.runManager.waitForRun(active.runId);
    }
    expect(srv.context.kvRepo.get("script:acme.headless-cron", "runs")).toBe(2);
  });

  it("creates and validates interval schedules with optional intervalWindow and daysOfWeek", async () => {
    const { baseUrl } = await bootServerWithHeadlessScript();

    const res = await fetch(`${baseUrl}/api/schedules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "headless-interval-1",
        label: "Every 30m Workdays",
        enabled: true,
        scheduleType: "interval",
        targetKind: "headless",
        intervalMinutes: 30,
        intervalWindow: { start: "09:00", end: "18:00" },
        daysOfWeek: [1, 2, 3, 4, 5],
        catchup: false,
        catchupWindowSeconds: 0,
        overlap: "skip",
        steps: ["script:acme.headless-cron"],
        targetIds: [],
        taskKinds: [],
      }),
    });
    expect(res.status).toBe(200);
    const { item } = (await res.json()) as {
      item: {
        scheduleType: string;
        intervalMinutes: number;
        intervalWindow: { start: string; end: string };
        daysOfWeek: number[];
      };
    };
    expect(item.scheduleType).toBe("interval");
    expect(item.intervalMinutes).toBe(30);
    expect(item.intervalWindow).toEqual({ start: "09:00", end: "18:00" });
    expect(item.daysOfWeek).toEqual([1, 2, 3, 4, 5]);
  });

  it("saves schedule tags and executes batch disable/enable/delete", async () => {
    const { baseUrl } = await bootServerWithHeadlessScript();

    for (const id of ["sched-tag-1", "sched-tag-2"]) {
      const saveRes = await fetch(`${baseUrl}/api/schedules`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          label: `Job ${id}`,
          enabled: true,
          tags: ["monitor", "daily", "monitor"],
          scheduleType: "interval",
          targetKind: "headless",
          intervalMinutes: 60,
          steps: ["script:acme.headless-cron"],
          targetIds: [],
          taskKinds: [],
        }),
      });
      expect(saveRes.status).toBe(200);
      const { item } = (await saveRes.json()) as { item: { tags?: string[] } };
      expect(item.tags).toEqual(["monitor", "daily"]);
    }

    const disableRes = await fetch(`${baseUrl}/api/schedules/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: ["sched-tag-1", "sched-tag-2"], action: "disable" }),
    });
    expect(disableRes.status).toBe(200);
    expect(await disableRes.json()).toEqual({ action: "disable", updated: 2 });

    const enableRes = await fetch(`${baseUrl}/api/schedules/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: ["sched-tag-1"], action: "enable" }),
    });
    expect(enableRes.status).toBe(200);
    expect(await enableRes.json()).toEqual({ action: "enable", updated: 1 });

    const delRes = await fetch(`${baseUrl}/api/schedules/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: ["sched-tag-1", "sched-tag-2"], action: "delete" }),
    });
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ action: "delete", deleted: 2 });

    const listRes = await fetch(`${baseUrl}/api/schedules`);
    const listBody = (await listRes.json()) as { items: Array<{ id: string }> };
    expect(listBody.items).toHaveLength(0);
  });
});
