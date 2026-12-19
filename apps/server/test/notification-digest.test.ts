import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import { Readable } from "node:stream";
import type { NotificationChannelAdapter, NotificationEvent } from "@pilot/contracts";
import { SqliteDatabase } from "@pilot/storage";
import { afterEach, describe, expect, it } from "vitest";
import { type ControlPlaneContext, createControlPlaneContext } from "../src/context.js";
import { routeNotificationRequests } from "../src/routes/notifications.js";

const SAMPLE_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const SAMPLE_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const TEST_HOOK_URL = "https://example.com/hook";

function createMockReqRes(method: string, pathAndQuery: string, body?: unknown) {
  const payload = body !== undefined ? JSON.stringify(body) : "";
  const req = Readable.from(
    payload ? [Buffer.from(payload, "utf8")] : [],
  ) as unknown as IncomingMessage;
  req.method = method;
  req.url = pathAndQuery;
  req.headers = {
    "content-type": "application/json",
    "content-length": String(Buffer.byteLength(payload)),
  };

  let statusCode = 200;
  const chunks: Buffer[] = [];
  const headers = new Map<string, unknown>();
  const res = {
    statusCode: 200,
    hasHeader(name: string) {
      return headers.has(name.toLowerCase());
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    setHeader(name: string, value: unknown) {
      headers.set(name.toLowerCase(), value);
      return this;
    },
    writeHead(code: number) {
      statusCode = code;
      return this;
    },
    end(chunk?: string | Buffer) {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return this;
    },
  } as unknown as ServerResponse;

  return {
    req,
    res,
    url: new URL(pathAndQuery, TEST_HOOK_URL),
    getResult: () => ({
      statusCode,
      json: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
    }),
  };
}

describe("@pilot/server notification digest routes & failure screenshot wiring", () => {
  const dbs: SqliteDatabase[] = [];

  afterEach(() => {
    while (dbs.length > 0) {
      dbs.pop()?.close();
    }
  });

  function setupContext(): ControlPlaneContext {
    const db = new SqliteDatabase(":memory:");
    dbs.push(db);
    return createControlPlaneContext({
      db,
      assetsDir: os.tmpdir(),
      mode: "headless",
    });
  }

  it("handles digest config, preview, send, flush-quiet, and Feishu appSecret redaction", async () => {
    const ctx = setupContext();

    // Save a Feishu channel with appId + appSecret -> verify appSecret is redacted
    const saveCh = createMockReqRes("POST", "/api/notifications/channels", {
      channelId: "ch-feishu",
      type: "feishu",
      name: "Feishu Ops",
      enabled: true,
      config: {
        webhookUrl: TEST_HOOK_URL,
        appId: "cli_demo",
        appSecret: "super-secret-value",
      },
    });
    expect(await routeNotificationRequests(saveCh.req, saveCh.res, ctx, "POST", saveCh.url)).toBe(
      true,
    );
    const savedItem = saveCh.getResult().json.item as { config: Record<string, unknown> };
    expect(savedItem.config.appSecret).toBeUndefined();
    expect(savedItem.config.appSecretMasked).toContain("••••••");
    expect(savedItem.config.appId).toBe("cli_demo");

    // GET /api/notifications/digest
    const getDigest = createMockReqRes("GET", "/api/notifications/digest");
    expect(
      await routeNotificationRequests(getDigest.req, getDigest.res, ctx, "GET", getDigest.url),
    ).toBe(true);
    const initial = getDigest.getResult().json as {
      config: { enabled: boolean; dailyTime: string; attachFailureScreenshots: boolean };
      queuedQuietCount: number;
    };
    expect(initial.config.enabled).toBe(false);
    expect(initial.config.attachFailureScreenshots).toBe(true);
    expect(initial.queuedQuietCount).toBe(0);

    // PUT /api/notifications/digest
    const putDigest = createMockReqRes("PUT", "/api/notifications/digest", {
      enabled: true,
      dailyTime: "20:30",
      channelIds: ["ch-feishu"],
      bufferQuietHours: true,
      attachFailureScreenshots: true,
      includeRunOutputs: true,
      skipIfEmpty: false,
    });
    expect(
      await routeNotificationRequests(putDigest.req, putDigest.res, ctx, "PUT", putDigest.url),
    ).toBe(true);
    const updated = putDigest.getResult().json as {
      config: { enabled: boolean; dailyTime: string; channelIds: string[] };
    };
    expect(updated.config.enabled).toBe(true);
    expect(updated.config.dailyTime).toBe("20:30");
    expect(updated.config.channelIds).toEqual(["ch-feishu"]);

    // Insert a run today and preview daily digest
    ctx.runRepo.createRun({
      runId: "run-today-1",
      scriptId: "demo-script",
      runKind: "script",
      label: "demo-script",
      targetKind: "headless",
      targetId: "headless-pool",
      status: "running",
      startedAt: Date.now() - 1000,
    });
    ctx.runRepo.finishRun("run-today-1", "success", {}, Date.now(), { earned: 42 });

    const preview = createMockReqRes("POST", "/api/notifications/digest/preview");
    expect(
      await routeNotificationRequests(preview.req, preview.res, ctx, "POST", preview.url),
    ).toBe(true);
    const report = preview.getResult().json.report as {
      totalRuns: number;
      successCount: number;
      body: string;
    };
    expect(report.totalRuns).toBe(1);
    expect(report.successCount).toBe(1);
    expect(report.body).toContain("demo-script");
    expect(report.body).toContain("earned=42");

    // Flush quiet digest when empty succeeds cleanly
    const flush = createMockReqRes("POST", "/api/notifications/digest/flush-quiet");
    expect(await routeNotificationRequests(flush.req, flush.res, ctx, "POST", flush.url)).toBe(
      true,
    );
    expect(flush.getResult().json.flushedEntries).toBe(0);
  });

  it("automatically attaches artifact image or falls back to device failure snapshot on run.failed", async () => {
    const ctx = setupContext();
    ctx.notificationRepo.upsertChannel({
      channelId: "ch-wh",
      type: "webhook",
      name: "Test Webhook",
      enabled: true,
      config: { url: TEST_HOOK_URL },
    });

    const captured: NotificationEvent[] = [];
    const stubAdapter: NotificationChannelAdapter = {
      type: "webhook",
      async send(_ch, event) {
        captured.push(event);
      },
    };
    (
      ctx.notificationService as unknown as {
        adapters: Map<string, NotificationChannelAdapter>;
      }
    ).adapters.set("webhook", stubAdapter);

    // Case 1: Run with an image artifact in RunArtifactStore
    ctx.runRepo.createRun({
      runId: "run-with-artifact",
      scriptId: "s-1",
      runKind: "script",
      label: "s-1",
      targetKind: "headless",
      targetId: "headless-pool",
      status: "running",
      startedAt: Date.now() - 1000,
    });
    ctx.runRepo.finishRun("run-with-artifact", "failed", { reason: "selector timeout" });
    await ctx.artifactStore.save("run-with-artifact", {
      name: "error-screen.png",
      mimeType: "image/png",
      content: SAMPLE_PNG,
    });

    await ctx.notificationService.emit({
      title: "Script failed",
      body: "selector timeout",
      severity: "error",
      runId: "run-with-artifact",
      metadata: { eventType: "run.failed" },
      ts: Date.now(),
    });

    expect(captured).toHaveLength(1);
    expect(captured[0]?.attachments).toHaveLength(1);
    expect(captured[0]?.attachments?.[0]?.name).toBe("error-screen.png");
    expect(captured[0]?.attachments?.[0]?.mimeType).toBe("image/png");
    expect(Buffer.from(captured[0]?.attachments?.[0]?.bytes ?? [])).toEqual(SAMPLE_PNG);

    // Case 2: Run without artifact, falls back to run_failure_snapshots
    ctx.runRepo.createRun({
      runId: "run-with-snapshot",
      scriptId: "s-2",
      runKind: "script",
      label: "s-2",
      targetKind: "device",
      targetId: "dev-1",
      status: "running",
      startedAt: Date.now() - 1000,
    });
    ctx.runRepo.finishRun("run-with-snapshot", "failed", { reason: "app crashed" });
    ctx.runRepo.saveFailureSnapshot({
      runId: "run-with-snapshot",
      deviceId: "dev-1",
      capturedAt: Date.now(),
      mime: "image/jpeg",
      width: 1080,
      height: 1920,
      actions: [],
      image: SAMPLE_JPG,
    });

    await ctx.notificationService.emit({
      title: "Device run failed",
      body: "app crashed",
      severity: "error",
      runId: "run-with-snapshot",
      metadata: { eventType: "run.failed" },
      ts: Date.now(),
    });

    expect(captured).toHaveLength(2);
    expect(captured[1]?.attachments).toHaveLength(1);
    expect(captured[1]?.attachments?.[0]?.name).toBe("failure-run-with-snapshot.jpg");
    expect(captured[1]?.attachments?.[0]?.mimeType).toBe("image/jpeg");
    expect(Buffer.from(captured[1]?.attachments?.[0]?.bytes ?? [])).toEqual(SAMPLE_JPG);
  });

  it("enforces a single web_push channel across create and type update", async () => {
    const ctx = setupContext();

    // First web_push channel succeeds
    const first = createMockReqRes("POST", "/api/notifications/channels", {
      channelId: "ch-web-push",
      type: "web_push",
      name: "PWA Push",
      enabled: true,
      config: {},
    });
    expect(await routeNotificationRequests(first.req, first.res, ctx, "POST", first.url)).toBe(
      true,
    );
    expect(first.getResult().statusCode).toBe(200);

    // Updating the same web_push channel succeeds
    const updateSame = createMockReqRes("POST", "/api/notifications/channels", {
      channelId: "ch-web-push",
      type: "web_push",
      name: "PWA Push Renamed",
      enabled: false,
      config: {},
    });
    expect(
      await routeNotificationRequests(updateSame.req, updateSame.res, ctx, "POST", updateSame.url),
    ).toBe(true);
    expect(updateSame.getResult().statusCode).toBe(200);

    // Creating a second web_push channel is rejected
    const second = createMockReqRes("POST", "/api/notifications/channels", {
      channelId: "ch-web-push-2",
      type: "web_push",
      name: "Duplicate PWA",
      enabled: true,
      config: {},
    });
    await expect(
      routeNotificationRequests(second.req, second.res, ctx, "POST", second.url),
    ).rejects.toThrow(/Only one PWA Web Push/i);

    // Switching another existing channel to web_push is also rejected
    const bark = createMockReqRes("POST", "/api/notifications/channels", {
      channelId: "ch-bark-1",
      type: "bark",
      name: "Bark",
      enabled: true,
      config: { deviceKey: "demo-key" },
    });
    expect(await routeNotificationRequests(bark.req, bark.res, ctx, "POST", bark.url)).toBe(true);
    const switchType = createMockReqRes("POST", "/api/notifications/channels", {
      channelId: "ch-bark-1",
      type: "web_push",
      name: "Bark to PWA",
      enabled: true,
      config: {},
    });
    await expect(
      routeNotificationRequests(switchType.req, switchType.res, ctx, "POST", switchType.url),
    ).rejects.toThrow(/Only one PWA Web Push/i);
  });
});
