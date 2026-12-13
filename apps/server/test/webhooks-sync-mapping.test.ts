import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createZipBuffer } from "@pilot/script-runner";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type ControlPlaneHandle, startControlPlane } from "../src/index.js";
import { syncInstalledVersionToRepos } from "../src/scripts/script-service.js";

async function installHeadlessScript(
  cp: ControlPlaneHandle,
  opts: {
    id: string;
    name: string;
    code: string;
    permissions?: string[];
    accountEnv?: string;
    entries?: Array<{ id: string; name: string; exportName: string }>;
  },
) {
  const manifest = {
    id: opts.id,
    name: opts.name,
    version: "1.0.0",
    entry: "index.ts",
    platforms: ["headless"],
    permissions: opts.permissions ?? [],
    ...(opts.accountEnv ? { accountEnv: opts.accountEnv } : {}),
    ...(opts.entries ? { entries: opts.entries } : {}),
  };
  const zip = createZipBuffer([
    { name: "manifest.json", content: JSON.stringify(manifest, null, 2) },
    { name: "index.ts", content: opts.code },
  ]);
  const installed = await cp.context.scriptInstaller.installZip(zip, { activate: true });
  syncInstalledVersionToRepos(cp.context, installed, opts.code, true);
}

describe("webhook sync return and parameter mapping", () => {
  let tmpDir = "";
  let cp: ControlPlaneHandle;
  let baseUrl = "";

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-wh-sync-"));
    const runtimeDir = path.join(tmpDir, "runtime");
    const assetsDir = path.join(tmpDir, "assets");
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.mkdirSync(assetsDir, { recursive: true });

    cp = await startControlPlane({
      runtimeDir,
      assetsDir,
      host: "127.0.0.1",
      port: 0,
      mode: "headless",
      disableAuth: true,
      enableBackgroundSchedulers: false,
    });
    baseUrl = `http://127.0.0.1:${cp.address.port}`;

    await installHeadlessScript(cp, {
      id: "wh.echo",
      name: "Webhook Echo",
      code: `
        export default {
          async run(ctx) {
            const p = ctx.params ?? {};
            if (p.delayMs) {
              await ctx.sleep(Number(p.delayMs));
            }
            if (p.shouldFail) {
              throw new Error("Simulated failure: " + String(p.failMsg ?? "boom"));
            }
            ctx.run.setOutput({
              received: p,
              points: Number(p.points ?? 10),
              note: String(p.note ?? 'ok "quoted"'),
            });
            if (p.saveFile) {
              await ctx.run.saveArtifact("report.txt", "hello-artifact", { mimeType: "text/plain" });
            }
            return { status: "done", summary: "echoed" };
          },
        };
      `,
    });

    await installHeadlessScript(cp, {
      id: "wh.fanout",
      name: "Webhook Fanout",
      accountEnv: "WH_ACC",
      code: `
        export default {
          async run(ctx) {
            const add = Number(ctx.params?.bonus ?? 5);
            ctx.run.setOutput({
              account: ctx.run.account?.remark ?? "unknown",
              score: add,
              totalAccounts: 999,
            });
            return { status: "done" };
          },
        };
      `,
    });

    cp.context.envRepo.create({
      id: "wh-acc-1",
      name: "WH_ACC",
      value: "token-1",
      remark: "Account A",
    });
    cp.context.envRepo.create({
      id: "wh-acc-2",
      name: "WH_ACC",
      value: "token-2",
      remark: "Account B",
    });
  }, 30_000);

  afterAll(async () => {
    await cp.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("maps JSON/query/header fields in rules mode, validates required/types, and returns output + artifacts in standard sync mode", async () => {
    const createRes = await fetch(`${baseUrl}/api/webhooks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Rules Sync Hook",
        actionKind: "script",
        targetKind: "headless",
        scriptId: "wh.echo",
        defaultParams: { saveFile: true, preset: "v1" },
        defaultWaitSec: 15,
        responseMode: "standard",
        paramMapping: {
          mode: "rules",
          rules: [
            { target: "repo", source: "body.repository.name", type: "string", required: true },
            { target: "points", source: "body.items.0.score", type: "number" },
            { target: "dry", source: "query.dry", type: "boolean" },
            { target: "event", source: "header.X-Custom-Event", type: "string" },
            { target: "authLeak", source: "header.Authorization", defaultValue: "blocked" },
          ],
        },
      }),
    });
    expect(createRes.status).toBe(200);
    const { item: wh } = (await createRes.json()) as {
      item: { webhookId: string; secret: string; defaultWaitSec: number };
    };
    expect(wh.defaultWaitSec).toBe(15);

    // 1. Missing required field -> 400
    const missingRes = await fetch(`${baseUrl}/api/webhooks/trigger/${wh.secret}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: [{ score: 20 }] }),
    });
    expect(missingRes.status).toBe(400);
    const missingBody = (await missingRes.json()) as { error: string; field: string };
    expect(missingBody.error).toBe("WEBHOOK_PARAM_MISSING");
    expect(missingBody.field).toBe("repo");

    // 2. Invalid number coercion -> 400
    const invalidRes = await fetch(`${baseUrl}/api/webhooks/trigger/${wh.secret}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repository: { name: "pilot" }, items: [{ score: "nan-val" }] }),
    });
    expect(invalidRes.status).toBe(400);
    const invalidBody = (await invalidRes.json()) as { error: string; field: string };
    expect(invalidBody.error).toBe("WEBHOOK_PARAM_INVALID");
    expect(invalidBody.field).toBe("points");

    // 3. Valid sync trigger -> 200 with output & artifacts, zero secret leaks in audit log
    const secretMarker = "SUPER_SECRET_AUTH_TOKEN_999";
    const okRes = await fetch(`${baseUrl}/api/webhooks/trigger/${wh.secret}?dry=yes`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Custom-Event": "release",
        Authorization: `Bearer ${secretMarker}`,
      },
      body: JSON.stringify({
        repository: { name: "pilotlight" },
        items: [{ score: "99" }],
        ignoredSecret: "TOP_SECRET_BODY_VAL",
      }),
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as {
      ok: boolean;
      status: string;
      output: { received: Record<string, unknown>; points: number };
      artifacts: Array<{ name: string; mimeType: string; url: string; relPath?: string }>;
    };
    expect(okBody.ok).toBe(true);
    expect(okBody.status).toBe("success");
    expect(okBody.output.points).toBe(99);
    expect(okBody.output.received).toEqual({
      saveFile: true,
      preset: "v1",
      repo: "pilotlight",
      points: 99,
      dry: true,
      event: "release",
      authLeak: "blocked",
    });
    expect(okBody.artifacts).toHaveLength(1);
    expect(okBody.artifacts[0]?.name).toBe("report.txt");
    expect(okBody.artifacts[0]?.url).toContain("/api/runs/");
    expect(okBody.artifacts[0]?.relPath).toBeUndefined();

    // Verify audit log records keys only and never leaks body/header secret values
    const audits = cp.context.auditRepo.query({ category: "webhook", limit: 10 });
    const serializedAudit = JSON.stringify(audits);
    expect(serializedAudit).not.toContain(secretMarker);
    expect(serializedAudit).not.toContain("TOP_SECRET_BODY_VAL");
    const triggerAudit = audits.items.find(
      (a) =>
        a.action === "webhook.trigger" && a.outcome === "success" && a.resourceId === wh.webhookId,
    );
    expect(triggerAudit?.detail?.mappedParamKeys).toEqual(
      expect.arrayContaining(["repo", "points", "dry", "event"]),
    );
    expect(triggerAudit?.detail?.syncCompleted).toBe(true);
  });

  it("supports passthrough mode with form-urlencoded and text/plain bodies, plus waitSec=0 async override", async () => {
    const createRes = await fetch(`${baseUrl}/api/webhooks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Passthrough Hook",
        actionKind: "script",
        targetKind: "headless",
        scriptId: "wh.echo",
        defaultWaitSec: 15,
        paramMapping: { mode: "passthrough", rules: [] },
      }),
    });
    const { item: wh } = (await createRes.json()) as {
      item: { webhookId: string; secret: string };
    };

    // Form-urlencoded body
    const formRes = await fetch(`${baseUrl}/api/webhooks/trigger/${wh.secret}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "points=42&note=from-form",
    });
    expect(formRes.status).toBe(200);
    const formBody = (await formRes.json()) as {
      output: { points: number; note: string; received: Record<string, unknown> };
    };
    expect(formBody.output.points).toBe(42);
    expect(formBody.output.note).toBe("from-form");

    // Caller override ?waitSec=0 forces async 202 even when defaultWaitSec=15
    const asyncRes = await fetch(`${baseUrl}/api/webhooks/trigger/${wh.secret}?waitSec=0`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note: "async-override" }),
    });
    expect(asyncRes.status).toBe(202);
    const asyncBody = (await asyncRes.json()) as { ok: boolean; runId: string; timedOut?: boolean };
    expect(asyncBody.ok).toBe(true);
    expect(asyncBody.timedOut).toBeUndefined();
    await cp.context.runManager.waitForRun(asyncBody.runId);

    // Patch to rules mode reading rawBody from text/plain
    const patchRes = await fetch(`${baseUrl}/api/webhooks/${wh.webhookId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        paramMapping: {
          mode: "rules",
          rules: [{ target: "note", source: "rawBody", type: "string" }],
        },
      }),
    });
    expect(patchRes.status).toBe(200);

    const textRes = await fetch(`${baseUrl}/api/webhooks/trigger/${wh.secret}`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "plain text payload",
    });
    expect(textRes.status).toBe(200);
    const textBody = (await textRes.json()) as { output: { note: string } };
    expect(textBody.output.note).toBe("plain text payload");
  });

  it("supports output responseMode (200 raw output on success, 500 structured error on failure)", async () => {
    const createRes = await fetch(`${baseUrl}/api/webhooks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Output Mode Hook",
        actionKind: "script",
        targetKind: "headless",
        scriptId: "wh.echo",
        defaultWaitSec: 15,
        responseMode: "output",
        paramMapping: { mode: "passthrough", rules: [] },
      }),
    });
    const { item: wh } = (await createRes.json()) as { item: { secret: string } };

    const okRes = await fetch(`${baseUrl}/api/webhooks/trigger/${wh.secret}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ points: 77, note: "direct" }),
    });
    expect(okRes.status).toBe(200);
    const okData = (await okRes.json()) as { points: number; note: string; webhookId?: string };
    expect(okData.points).toBe(77);
    expect(okData.note).toBe("direct");
    expect(okData.webhookId).toBeUndefined();

    const failRes = await fetch(`${baseUrl}/api/webhooks/trigger/${wh.secret}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shouldFail: true, failMsg: "bad-token" }),
    });
    expect(failRes.status).toBe(500);
    const failData = (await failRes.json()) as { ok: boolean; error: string; message: string };
    expect(failData.ok).toBe(false);
    expect(failData.error).toBe("WEBHOOK_RUN_FAILED");
    expect(failData.message).toContain("bad-token");
  });

  it("supports template responseMode (JSON-escaped and plain text) and returns 202 timedOut on sync timeout", async () => {
    const createRes = await fetch(`${baseUrl}/api/webhooks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Template Hook",
        actionKind: "script",
        targetKind: "headless",
        scriptId: "wh.echo",
        defaultWaitSec: 15,
        responseMode: "template",
        responseTemplate:
          '{"code": 0, "ok": {{ok}}, "score": {{output.points}}, "note": "{{output.note}}"}',
        paramMapping: { mode: "passthrough", rules: [] },
      }),
    });
    expect(createRes.status).toBe(200);
    const { item: wh } = (await createRes.json()) as {
      item: { webhookId: string; secret: string };
    };

    const jsonTplRes = await fetch(`${baseUrl}/api/webhooks/trigger/${wh.secret}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ points: 55, note: 'hello "world"\nnext' }),
    });
    expect(jsonTplRes.status).toBe(200);
    expect(jsonTplRes.headers.get("content-type")).toContain("application/json");
    expect(await jsonTplRes.json()).toEqual({
      code: 0,
      ok: true,
      score: 55,
      note: 'hello "world"\nnext',
    });

    // Switch to plain-text template
    const patchRes = await fetch(`${baseUrl}/api/webhooks/${wh.webhookId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        responseTemplate: "OK={{ok}} POINTS={{output.points}}",
      }),
    });
    expect(patchRes.status).toBe(200);
    const textTplRes = await fetch(`${baseUrl}/api/webhooks/trigger/${wh.secret}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ points: 12 }),
    });
    expect(textTplRes.status).toBe(200);
    expect(textTplRes.headers.get("content-type")).toContain("text/plain");
    expect(await textTplRes.text()).toBe("OK=true POINTS=12");

    // Sync timeout -> 202 with timedOut: true
    const timeoutRes = await fetch(`${baseUrl}/api/webhooks/trigger/${wh.secret}?waitSec=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ delayMs: 2500 }),
    });
    expect(timeoutRes.status).toBe(202);
    const timeoutBody = (await timeoutRes.json()) as {
      ok: boolean;
      timedOut: boolean;
      waitSec: number;
      runId: string;
    };
    expect(timeoutBody.ok).toBe(true);
    expect(timeoutBody.timedOut).toBe(true);
    expect(timeoutBody.waitSec).toBe(1);
    cp.context.runManager.stopRun(timeoutBody.runId, "test cleanup");
    await cp.context.runManager.waitForRun(timeoutBody.runId);
  });

  it("waits for all accounts in a multi-account fan-out script and forwards mapped params in schedule webhooks", async () => {
    const fanoutCreate = await fetch(`${baseUrl}/api/webhooks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Fanout Sync Hook",
        actionKind: "script",
        targetKind: "headless",
        scriptId: "wh.fanout",
        defaultWaitSec: 20,
        paramMapping: { mode: "passthrough", rules: [] },
      }),
    });
    expect(fanoutCreate.status).toBe(200);
    const { item: fanoutWh } = (await fanoutCreate.json()) as { item: { secret: string } };

    const fanoutRes = await fetch(`${baseUrl}/api/webhooks/trigger/${fanoutWh.secret}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bonus: 15 }),
    });
    expect(fanoutRes.status).toBe(200);
    const fanoutBody = (await fanoutRes.json()) as {
      ok: boolean;
      batchId: string;
      output: { totalAccounts: number; successCount: number; score: number };
      batchRuns: Array<{ status: string; output?: { account?: string; score?: number } }>;
    };
    expect(fanoutBody.ok).toBe(true);
    expect(fanoutBody.batchId).toBeTruthy();
    expect(fanoutBody.output.totalAccounts).toBe(2);
    expect(fanoutBody.output.successCount).toBe(2);
    expect(fanoutBody.output.score).toBe(30);
    expect(fanoutBody.batchRuns).toHaveLength(2);

    // Schedule webhook forwarding mapped params
    cp.context.scheduleRepo.upsertSchedule({
      id: "sched-wh-params",
      label: "Webhook Param Schedule",
      enabled: true,
      targetKind: "headless",
      targetIds: [],
      time: "09:00",
      steps: ["script:wh.echo"],
      taskKinds: [],
      overlapPolicy: "skip",
    });

    const schedCreate = await fetch(`${baseUrl}/api/webhooks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Schedule Sync Hook",
        actionKind: "schedule",
        targetKind: "headless",
        scheduleId: "sched-wh-params",
        defaultWaitSec: 15,
        paramMapping: {
          mode: "rules",
          rules: [{ target: "points", source: "body.score", type: "number" }],
        },
      }),
    });
    expect(schedCreate.status).toBe(200);
    const { item: schedWh } = (await schedCreate.json()) as { item: { secret: string } };

    const schedRes = await fetch(`${baseUrl}/api/webhooks/trigger/${schedWh.secret}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ score: "64" }),
    });
    expect(schedRes.status).toBe(200);
    const schedBody = (await schedRes.json()) as { ok: boolean; output: { points: number } };
    expect(schedBody.ok).toBe(true);
    expect(schedBody.output.points).toBe(64);
  });

  it("ignores third-party body control keys in rules mode and fans out multi-account schedule webhooks", async () => {
    const rulesCreate = await fetch(`${baseUrl}/api/webhooks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Rules Third-Party Payload Hook",
        actionKind: "script",
        targetKind: "headless",
        scriptId: "wh.echo",
        defaultWaitSec: 15,
        paramMapping: {
          mode: "rules",
          rules: [{ target: "note", source: "body.msg", type: "string" }],
        },
      }),
    });
    expect(rulesCreate.status).toBe(200);
    const { item: rulesWh } = (await rulesCreate.json()) as { item: { secret: string } };

    // Third-party body with numeric targetId & waitSec=0 must not trigger 400/403 or disable defaultWaitSec
    const syncRes = await fetch(`${baseUrl}/api/webhooks/trigger/${rulesWh.secret}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetId: 12345, waitSec: 0, msg: "third-party-ok" }),
    });
    expect(syncRes.status).toBe(200);
    const syncBody = (await syncRes.json()) as { ok: boolean; output: { note: string } };
    expect(syncBody.ok).toBe(true);
    expect(syncBody.output.note).toBe("third-party-ok");

    // Query ?waitSec=0 still overrides to async 202 in rules mode
    const asyncRes = await fetch(`${baseUrl}/api/webhooks/trigger/${rulesWh.secret}?waitSec=0`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ msg: "async-query" }),
    });
    expect(asyncRes.status).toBe(202);
    const asyncBody = (await asyncRes.json()) as { runId: string };
    await cp.context.runManager.waitForRun(asyncBody.runId);

    // Schedule webhook targeting multi-account script fans out across all accounts and keeps platform totals
    cp.context.scheduleRepo.upsertSchedule({
      id: "sched-wh-fanout",
      label: "Webhook Fanout Schedule",
      enabled: true,
      targetKind: "headless",
      targetIds: [],
      time: "10:00",
      steps: ["script:wh.fanout"],
      taskKinds: [],
      overlapPolicy: "skip",
    });
    const schedFanoutCreate = await fetch(`${baseUrl}/api/webhooks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Schedule Fanout Sync Hook",
        actionKind: "schedule",
        targetKind: "headless",
        scheduleId: "sched-wh-fanout",
        defaultWaitSec: 20,
        paramMapping: {
          mode: "rules",
          rules: [{ target: "bonus", source: "body.bonus", type: "number" }],
        },
      }),
    });
    expect(schedFanoutCreate.status).toBe(200);
    const { item: schedFanoutWh } = (await schedFanoutCreate.json()) as {
      item: { secret: string };
    };

    const schedFanoutRes = await fetch(`${baseUrl}/api/webhooks/trigger/${schedFanoutWh.secret}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bonus: 10 }),
    });
    expect(schedFanoutRes.status).toBe(200);
    const schedFanoutBody = (await schedFanoutRes.json()) as {
      ok: boolean;
      batchId: string;
      output: { totalAccounts: number; successCount: number; score: number };
      batchRuns: Array<{ status: string }>;
    };
    expect(schedFanoutBody.ok).toBe(true);
    expect(schedFanoutBody.batchId).toBeTruthy();
    expect(schedFanoutBody.batchRuns).toHaveLength(2);
    expect(schedFanoutBody.output.totalAccounts).toBe(2);
    expect(schedFanoutBody.output.successCount).toBe(2);
    expect(schedFanoutBody.output.score).toBe(20);
  });
});
