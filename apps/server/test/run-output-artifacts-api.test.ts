import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CompositePlatformAdapter, resolveDefaultAssetsDir } from "@pilot/device-gateway";
import { afterEach, describe, expect, it } from "vitest";
import { type ControlPlaneInstance, startControlPlane } from "../src/index.js";

describe("@pilot/server run output & artifacts API", () => {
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

  it("persists structured output and artifacts, enforces safe download headers, and cleans up files on prune/clear", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-run-artifacts-api-"));
    inst = await startControlPlane({
      dbPath: ":memory:",
      platformAdapter: new CompositePlatformAdapter(),
      assetsDir: resolveDefaultAssetsDir(),
      runtimeDir: tmpDir,
      host: "127.0.0.1",
      port: 0,
      enableBackgroundSchedulers: false,
      authPolicy: { disabled: true },
    });
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;
    const ctx = inst.context;

    // Seed a completed run with output and 2 artifacts (safe PNG + unsafe HTML)
    ctx.runRepo.createRun({
      runId: "run-art-1",
      targetKind: "headless",
      targetId: "headless:default",
      runKind: "script",
      label: "Daily Check-in",
      scriptId: "demo.checkin",
    });
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pngInfo = await ctx.artifactStore.save("run-art-1", {
      name: "result.png",
      content: pngBytes,
      mimeType: "image/png",
    });
    const htmlInfo = await ctx.artifactStore.save("run-art-1", {
      name: "evil.html",
      content: new Uint8Array(Buffer.from("<script>alert(1)</script>", "utf8")),
      mimeType: "text/html",
    });
    ctx.runRepo.finishRun("run-art-1", "success", { ok: true }, Date.now(), {
      signedIn: true,
      pointsDelta: 50,
      balance: 1280,
    });

    // 1. GET /api/runs includes output & artifactCount
    const listRes = await fetch(`${baseUrl}/api/runs`);
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      items: Array<{ runId: string; output?: Record<string, unknown>; artifactCount?: number }>;
    };
    const listed = listJson.items.find((r) => r.runId === "run-art-1");
    expect(listed?.output).toEqual({ signedIn: true, pointsDelta: 50, balance: 1280 });
    expect(listed?.artifactCount).toBe(2);

    // 2. GET /api/runs/:id returns full output + artifacts with URLs
    const detailRes = await fetch(`${baseUrl}/api/runs/run-art-1`);
    expect(detailRes.status).toBe(200);
    const detailJson = (await detailRes.json()) as {
      item: { output?: Record<string, unknown> };
      artifacts: Array<{ artifactId: string; name: string; url: string }>;
    };
    expect(detailJson.item.output).toEqual({ signedIn: true, pointsDelta: 50, balance: 1280 });
    expect(detailJson.artifacts).toHaveLength(2);

    // 3. PNG artifact is served inline with sandbox CSP
    const pngRes = await fetch(
      `${baseUrl}/api/runs/run-art-1/artifacts/${encodeURIComponent(pngInfo.artifactId)}`,
    );
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get("content-type")).toBe("image/png");
    expect(pngRes.headers.get("content-disposition")).toContain("inline");
    expect(pngRes.headers.get("content-security-policy")).toBe("sandbox");

    // 4. HTML artifact is forced to attachment + application/octet-stream (anti-XSS)
    const htmlRes = await fetch(
      `${baseUrl}/api/runs/run-art-1/artifacts/${encodeURIComponent(htmlInfo.artifactId)}`,
    );
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("content-type")).toBe("application/octet-stream");
    expect(htmlRes.headers.get("content-disposition")).toContain("attachment");

    // 5. Artifact directory exists on disk, then DELETE /api/runs cleans up disk files too
    const runArtDir = path.join(tmpDir, "artifacts", "run-art-1");
    expect(fs.existsSync(runArtDir)).toBe(true);

    const clearRes = await fetch(`${baseUrl}/api/runs`, { method: "DELETE" });
    expect(clearRes.status).toBe(200);
    expect(fs.existsSync(runArtDir)).toBe(false);
    expect(ctx.runRepo.listArtifacts("run-art-1")).toHaveLength(0);
  });

  it("persists notification rule titleTemplate and bodyTemplate via HTTP API", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-rule-tpl-api-"));
    inst = await startControlPlane({
      dbPath: ":memory:",
      platformAdapter: new CompositePlatformAdapter(),
      assetsDir: resolveDefaultAssetsDir(),
      runtimeDir: tmpDir,
      host: "127.0.0.1",
      port: 0,
      enableBackgroundSchedulers: false,
      authPolicy: { disabled: true },
    });
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;

    const saveRes = await fetch(`${baseUrl}/api/notifications/rules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ruleId: "rule-tpl-1",
        name: "Points Summary",
        enabled: true,
        events: ["run.finished"],
        minSeverity: "info",
        targetIds: [],
        channelIds: [],
        cooldownSeconds: 0,
        titleTemplate: "Done: {{run.label}}",
        bodyTemplate: "Balance is {{output.balance}}",
      }),
    });
    expect(saveRes.status).toBe(200);
    const saved = (await saveRes.json()) as {
      item: { titleTemplate?: string; bodyTemplate?: string };
    };
    expect(saved.item.titleTemplate).toBe("Done: {{run.label}}");
    expect(saved.item.bodyTemplate).toBe("Balance is {{output.balance}}");

    const listRes = await fetch(`${baseUrl}/api/notifications/rules`);
    const listed = (await listRes.json()) as {
      items: Array<{ ruleId: string; titleTemplate?: string; bodyTemplate?: string }>;
    };
    expect(listed.items[0]?.titleTemplate).toBe("Done: {{run.label}}");
    expect(listed.items[0]?.bodyTemplate).toBe("Balance is {{output.balance}}");
  });

  it("cleans up artifact files on POST /api/system/prune-history and keeps response/audit concise", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-prune-artifacts-api-"));
    inst = await startControlPlane({
      dbPath: ":memory:",
      platformAdapter: new CompositePlatformAdapter(),
      assetsDir: resolveDefaultAssetsDir(),
      runtimeDir: tmpDir,
      host: "127.0.0.1",
      port: 0,
      enableBackgroundSchedulers: false,
      authPolicy: { disabled: true },
    });
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;
    const ctx = inst.context;

    const oldTs = Date.now() - 40 * 24 * 60 * 60 * 1000;
    ctx.runRepo.createRun({
      runId: "run-old-prune",
      targetKind: "headless",
      targetId: "headless:default",
      runKind: "script",
      label: "Old Run",
      startedAt: oldTs,
    });
    await ctx.artifactStore.save("run-old-prune", {
      name: "old.png",
      content: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      mimeType: "image/png",
    });
    ctx.runRepo.finishRun("run-old-prune", "success", { ok: true }, oldTs + 1000, { step: 1 });

    const runArtDir = path.join(tmpDir, "artifacts", "run-old-prune");
    expect(fs.existsSync(runArtDir)).toBe(true);

    const pruneRes = await fetch(`${baseUrl}/api/system/prune-history`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keepDays: 7, maxRuns: 100 }),
    });
    expect(pruneRes.status).toBe(200);
    const pruneBody = (await pruneRes.json()) as Record<string, unknown>;
    expect(pruneBody).toEqual({ ok: true, deletedRuns: 1, deletedEvents: 0 });
    expect("deletedRunIds" in pruneBody).toBe(false);
    expect(fs.existsSync(runArtDir)).toBe(false);
    expect(ctx.runRepo.listArtifacts("run-old-prune")).toHaveLength(0);

    const auditEntry = ctx.auditRepo.query({ action: "history.prune" }).items[0];
    expect(auditEntry).toBeDefined();
    expect(auditEntry?.detail).toEqual({
      keepDays: 7,
      maxRuns: 100,
      deletedRuns: 1,
      deletedEvents: 0,
    });
  });

  it("does not persist run artifacts to disk or SQLite when executing a script in dryRun mode", async () => {
    const { createZipBuffer } = await import("@pilot/script-runner");
    const { syncInstalledVersionToRepos } = await import("../src/scripts/script-service.js");
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-dryrun-artifacts-"));
    inst = await startControlPlane({
      dbPath: ":memory:",
      platformAdapter: new CompositePlatformAdapter(),
      assetsDir: resolveDefaultAssetsDir(),
      runtimeDir: tmpDir,
      host: "127.0.0.1",
      port: 0,
      mode: "headless",
      enableBackgroundSchedulers: false,
      authPolicy: { disabled: true },
    });
    const ctx = inst.context;

    const code = `import { defineHeadlessScript } from "@pilot/script-sdk";
export default defineHeadlessScript({
  async run(ctx) {
    await ctx.run.saveArtifact("dryrun-shot.txt", "should not persist");
    return { status: "done", summary: "dryRun ok" };
  },
});`;
    const zip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "demo.dryrun-art",
          name: "DryRun Artifact Script",
          version: "1.0.0",
          entry: "index.ts",
          platforms: ["headless"],
          permissions: [],
        }),
      },
      { name: "index.ts", content: code },
    ]);
    const installed = await ctx.scriptInstaller.installZip(zip, { activate: true });
    syncInstalledVersionToRepos(ctx, installed, code, true);

    const run = await ctx.runManager.startScriptRun({
      targetKind: "headless",
      scriptId: "demo.dryrun-art",
      dryRun: true,
    });
    await ctx.runManager.waitForRun(run.runId);

    const finished = ctx.runRepo.getRun(run.runId);
    expect(finished?.status).toBe("success");
    expect(ctx.runRepo.listArtifacts(run.runId)).toHaveLength(0);
    expect(fs.existsSync(path.join(tmpDir, "artifacts", run.runId))).toBe(false);
  });
});
