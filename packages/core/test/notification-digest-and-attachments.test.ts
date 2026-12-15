import { createHash } from "node:crypto";
import type {
  NotificationChannelAdapter,
  NotificationChannelConfig,
  NotificationChannelType,
  NotificationEvent,
} from "@pilot/contracts";
import {
  NotificationRepository,
  NotificationRuleRepository,
  type RunRecord,
  SqliteDatabase,
} from "@pilot/storage";
import { describe, expect, it } from "vitest";
import {
  BarkNotificationAdapter,
  buildDailyDigestReport,
  DingTalkNotificationAdapter,
  FeishuNotificationAdapter,
  NotificationService,
  TelegramNotificationAdapter,
  WebhookNotificationAdapter,
  WeComNotificationAdapter,
} from "../src/index.js";

const SAMPLE_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const TEST_HOOK_URL = "https://example.com/hook";

function makeFakeAdapter(): {
  sent: Array<{ channel: NotificationChannelConfig; event: NotificationEvent }>;
  adapters: Map<NotificationChannelType, NotificationChannelAdapter>;
} {
  const sent: Array<{ channel: NotificationChannelConfig; event: NotificationEvent }> = [];
  const fakeAdapter: NotificationChannelAdapter = {
    type: "webhook",
    async send(channel, event) {
      sent.push({ channel, event });
    },
  };
  return {
    sent,
    adapters: new Map<NotificationChannelType, NotificationChannelAdapter>([
      ["webhook", fakeAdapter],
    ]),
  };
}

describe("@pilot/core NotificationService quiet-hours digest, daily digest & screenshot attachments", () => {
  it("buffers non-critical alerts during global quiet hours and flushes a consolidated digest afterwards", async () => {
    const db = new SqliteDatabase(":memory:");
    const notifRepo = new NotificationRepository(db);
    notifRepo.upsertChannel({
      channelId: "ch-1",
      type: "webhook",
      name: "Webhook 1",
      enabled: true,
      config: { url: TEST_HOOK_URL },
    });

    const { sent, adapters } = makeFakeAdapter();
    let now = new Date(2026, 5, 10, 23, 30, 0).getTime();

    const service = new NotificationService({
      notificationRepo: notifRepo,
      adapters,
      quietHours: [22, 8],
      dedupWindowMs: 0,
      nowFn: () => now,
    });

    await service.emit({
      title: "Task A failed",
      body: "timeout on step 1",
      severity: "error",
      metadata: { eventType: "run.failed" },
      ts: now,
    });
    await service.emit({
      title: "Task B warning",
      body: "rate limited",
      severity: "warn",
      metadata: { eventType: "watchdog.stale" },
      ts: now,
    });
    await service.emit({
      title: "Critical outage",
      body: "must bypass quiet hours",
      severity: "critical",
      metadata: { eventType: "device.offline" },
      ts: now,
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]?.event.title).toBe("Critical outage");
    expect(service.getDigestStatus().queuedQuietCount).toBe(2);

    const logs = notifRepo.listLogs(10);
    expect(logs.filter((l) => l.status === "queued")).toHaveLength(2);

    // Still inside quiet hours (07:30): tickDigest should NOT flush yet
    now = new Date(2026, 5, 11, 7, 30, 0).getTime();
    const earlyTick = await service.tickDigest(now);
    expect(earlyTick.quietFlushed).toBe(0);
    expect(service.getDigestStatus().queuedQuietCount).toBe(2);

    // After quiet hours end (08:15): tickDigest flushes consolidated digest
    now = new Date(2026, 5, 11, 8, 15, 0).getTime();
    const afterTick = await service.tickDigest(now);
    expect(afterTick.quietFlushed).toBe(2);
    expect(service.getDigestStatus().queuedQuietCount).toBe(0);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.event.metadata?.eventType).toBe("digest.quiet");
    expect(sent[1]?.event.body).toContain("Task A failed");
    expect(sent[1]?.event.body).toContain("Task B warning");

    db.close();
  });

  it("supports rule-level quiet hours buffering and preserves legacy drop when bufferQuietHours is disabled", async () => {
    const db = new SqliteDatabase(":memory:");
    const notifRepo = new NotificationRepository(db);
    const ruleRepo = new NotificationRuleRepository(db);

    notifRepo.upsertChannel({
      channelId: "ch-1",
      type: "webhook",
      name: "Webhook 1",
      enabled: true,
      config: { url: TEST_HOOK_URL },
    });
    ruleRepo.upsert({
      ruleId: "rule-night",
      name: "Night Quiet Rule",
      enabled: true,
      events: ["run.failed"],
      minSeverity: "info",
      targetIds: [],
      channelIds: ["ch-1"],
      cooldownSeconds: 0,
      quietStart: "22:00",
      quietEnd: "08:00",
    });

    const { sent, adapters } = makeFakeAdapter();
    let now = new Date(2026, 5, 10, 23, 0, 0).getTime();

    const service = new NotificationService({
      notificationRepo: notifRepo,
      ruleRepo,
      adapters,
      dedupWindowMs: 0,
      nowFn: () => now,
    });

    // Legacy drop when bufferQuietHours=false
    service.updateDigestConfig({ bufferQuietHours: false });
    await service.emit({
      title: "Dropped failure",
      body: "should not be queued",
      severity: "error",
      metadata: { eventType: "run.failed" },
      ts: now,
    });
    expect(sent).toHaveLength(0);
    expect(service.getDigestStatus().queuedQuietCount).toBe(0);

    // Enable buffering and emit again
    service.updateDigestConfig({ bufferQuietHours: true });
    await service.emit({
      title: "Queued failure",
      body: "should be flushed at 08:05",
      severity: "error",
      metadata: { eventType: "run.failed" },
      ts: now,
    });
    expect(sent).toHaveLength(0);
    expect(service.getDigestStatus().queuedQuietCount).toBe(1);

    // Still in rule quiet window -> not flushed
    now = new Date(2026, 5, 11, 7, 50, 0).getTime();
    expect((await service.flushQuietDigest({ nowMs: now })).flushedEntries).toBe(0);

    // Past rule quiet window -> flushed
    now = new Date(2026, 5, 11, 8, 5, 0).getTime();
    const res = await service.flushQuietDigest({ nowMs: now });
    expect(res.flushedEntries).toBe(1);
    expect(res.deliveredChannels).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.event.body).toContain("Queued failure");

    db.close();
  });

  it("aggregates daily run outputs and delivers scheduled daily digest at most once per day", async () => {
    const db = new SqliteDatabase(":memory:");
    const notifRepo = new NotificationRepository(db);
    notifRepo.upsertChannel({
      channelId: "ch-1",
      type: "webhook",
      name: "Daily Channel",
      enabled: true,
      config: { url: TEST_HOOK_URL },
    });

    const dayStart = new Date(2026, 5, 10, 9, 0, 0).getTime();
    const runs: RunRecord[] = [
      {
        runId: "r-1",
        scriptId: "daily-sync",
        runKind: "script",
        label: "daily-sync",
        targetKind: "headless",
        targetId: "headless-pool",
        status: "success",
        startedAt: dayStart,
        finishedAt: dayStart + 1200,
        summary: {},
        output: { items: 10, updated: 5 },
      },
      {
        runId: "r-2",
        scriptId: "daily-sync",
        runKind: "script",
        label: "daily-sync",
        targetKind: "headless",
        targetId: "headless-pool",
        status: "success",
        startedAt: dayStart + 3600_000,
        finishedAt: dayStart + 3602_000,
        summary: {},
        output: { items: 25, status: "ok" },
      },
      {
        runId: "r-3",
        scriptId: "price-watch",
        runKind: "script",
        label: "price-watch",
        targetKind: "headless",
        targetId: "headless-pool",
        status: "failed",
        startedAt: dayStart + 7200_000,
        finishedAt: dayStart + 7205_000,
        summary: { reason: "HTTP 503 upstream" },
      },
    ];

    const { sent, adapters } = makeFakeAdapter();
    let now = new Date(2026, 5, 10, 20, 59, 0).getTime();

    const service = new NotificationService({
      notificationRepo: notifRepo,
      adapters,
      dedupWindowMs: 0,
      nowFn: () => now,
      listRunsForDigest: () => runs,
    });
    service.updateDigestConfig({
      enabled: true,
      dailyTime: "21:00",
      channelIds: ["ch-1"],
      includeRunOutputs: true,
      skipIfEmpty: true,
    });

    // Before dailyTime -> not sent
    const before = await service.tickDigest(now);
    expect(before.dailySent).toBe(false);
    expect(sent).toHaveLength(0);

    // At 21:05 -> sent once
    now = new Date(2026, 5, 10, 21, 5, 0).getTime();
    const atTime = await service.tickDigest(now);
    expect(atTime.dailySent).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.event.metadata?.eventType).toBe("digest.daily");
    expect(sent[0]?.event.body).toContain("daily-sync");
    expect(sent[0]?.event.body).toContain("items=35");
    expect(sent[0]?.event.body).toContain("HTTP 503 upstream");

    // Later same day (21:30) -> at-most-once
    now = new Date(2026, 5, 10, 21, 30, 0).getTime();
    const secondTick = await service.tickDigest(now);
    expect(secondTick.dailySent).toBe(false);
    expect(sent).toHaveLength(1);

    db.close();
  });

  it("retries daily digest after 15-minute backoff when all channels fail transiently", async () => {
    const db = new SqliteDatabase(":memory:");
    const notifRepo = new NotificationRepository(db);
    notifRepo.upsertChannel({
      channelId: "ch-1",
      type: "webhook",
      name: "Daily Channel",
      enabled: true,
      config: { url: TEST_HOOK_URL },
    });

    let shouldFail = true;
    let attempts = 0;
    const adapters = new Map<NotificationChannelType, NotificationChannelAdapter>([
      [
        "webhook",
        {
          type: "webhook",
          async send() {
            attempts += 1;
            if (shouldFail) {
              throw new Error("transient network error");
            }
          },
        },
      ],
    ]);

    const dayStart = new Date(2026, 5, 10, 9, 0, 0).getTime();
    let now = new Date(2026, 5, 10, 21, 5, 0).getTime();

    const service = new NotificationService({
      notificationRepo: notifRepo,
      adapters,
      dedupWindowMs: 0,
      nowFn: () => now,
      listRunsForDigest: () => [
        {
          runId: "r-1",
          scriptId: "daily-sync",
          runKind: "script",
          label: "daily-sync",
          targetKind: "headless",
          targetId: "headless-pool",
          status: "success",
          startedAt: dayStart,
          finishedAt: dayStart + 1000,
          summary: {},
        },
      ],
    });
    service.updateDigestConfig({
      enabled: true,
      dailyTime: "21:00",
      channelIds: ["ch-1"],
    });

    // Attempt 1 fails -> not marked sent, backoff activated
    const first = await service.tickDigest(now);
    expect(first.dailySent).toBe(false);
    expect(attempts).toBe(1);
    expect(service.getDigestStatus().lastDailyDigestDate).toBeUndefined();

    // 5 minutes later (within 15-min backoff) -> skipped
    now = new Date(2026, 5, 10, 21, 10, 0).getTime();
    const duringBackoff = await service.tickDigest(now);
    expect(duringBackoff.dailySent).toBe(false);
    expect(attempts).toBe(1);

    // 20 minutes later (past backoff) with channel recovered -> succeeds and records date
    shouldFail = false;
    now = new Date(2026, 5, 10, 21, 25, 0).getTime();
    const retried = await service.tickDigest(now);
    expect(retried.dailySent).toBe(true);
    expect(attempts).toBe(2);
    expect(service.getDigestStatus().lastDailyDigestDate).toBe("2026-06-10");

    db.close();
  });

  it("auto-attaches failure screenshots via resolveRunAttachments when enabled", async () => {
    const db = new SqliteDatabase(":memory:");
    const notifRepo = new NotificationRepository(db);
    notifRepo.upsertChannel({
      channelId: "ch-1",
      type: "webhook",
      name: "Webhook 1",
      enabled: true,
      config: { url: TEST_HOOK_URL },
    });

    const { sent, adapters } = makeFakeAdapter();
    const service = new NotificationService({
      notificationRepo: notifRepo,
      adapters,
      dedupWindowMs: 0,
      resolveRunAttachments: (runId) => [
        {
          name: `${runId}-failure.png`,
          mimeType: "image/png",
          bytes: SAMPLE_PNG,
          sizeBytes: SAMPLE_PNG.byteLength,
        },
      ],
    });

    await service.emit({
      title: "Run failed",
      body: "element not found",
      severity: "error",
      runId: "run-100",
      metadata: { eventType: "run.failed" },
      ts: Date.now(),
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.event.attachments).toHaveLength(1);
    expect(sent[0]?.event.attachments?.[0]?.name).toBe("run-100-failure.png");

    // Disable screenshot attachment
    service.updateDigestConfig({ attachFailureScreenshots: false });
    await service.emit({
      title: "Run failed 2",
      body: "element not found",
      severity: "error",
      runId: "run-101",
      metadata: { eventType: "run.failed" },
      ts: Date.now(),
    });
    expect(sent).toHaveLength(2);
    expect(sent[1]?.event.attachments).toBeUndefined();

    db.close();
  });
});

describe("@pilot/core notification adapters image attachment delivery", () => {
  it("Telegram sends multipart sendPhoto and falls back to sendMessage on error", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const okFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), body: init?.body });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const adapter = new TelegramNotificationAdapter({ fetchImpl: okFetch });
    const ch: NotificationChannelConfig = {
      channelId: "tg-1",
      type: "telegram",
      name: "TG",
      enabled: true,
      config: { botToken: "TEST_TOKEN", chatId: "12345", apiBase: "https://api.telegram.org" },
    };
    const evt: NotificationEvent = {
      title: "Run failed",
      body: "Boom",
      severity: "error",
      attachments: [{ name: "fail.png", mimeType: "image/png", bytes: SAMPLE_PNG }],
      ts: Date.now(),
    };

    await adapter.send(ch, evt);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url.endsWith("/botTEST_TOKEN/sendPhoto")).toBe(true);
    expect(calls[0]?.body).toBeInstanceOf(FormData);

    // Fallback test when sendPhoto returns 500
    const fallbackCalls: string[] = [];
    const failPhotoFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      fallbackCalls.push(url);
      if (url.endsWith("/sendPhoto")) {
        return new Response("photo error", { status: 500 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const fallbackAdapter = new TelegramNotificationAdapter({ fetchImpl: failPhotoFetch });
    await fallbackAdapter.send(ch, evt);
    expect(fallbackCalls).toHaveLength(2);
    expect(fallbackCalls[0]?.endsWith("/botTEST_TOKEN/sendPhoto")).toBe(true);
    expect(fallbackCalls[1]?.endsWith("/botTEST_TOKEN/sendMessage")).toBe(true);
  });

  it("WeCom sends markdown followed by base64+md5 image message", async () => {
    const payloads: Array<Record<string, unknown>> = [];
    const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      payloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ errcode: 0 }), { status: 200 });
    }) as typeof fetch;

    const adapter = new WeComNotificationAdapter({ fetchImpl: mockFetch });
    await adapter.send(
      {
        channelId: "wc-1",
        type: "wecom",
        name: "WeCom",
        enabled: true,
        config: { webhookUrl: TEST_HOOK_URL },
      },
      {
        title: "Failed",
        body: "details",
        severity: "error",
        attachments: [{ name: "snap.png", mimeType: "image/png", bytes: SAMPLE_PNG }],
        ts: Date.now(),
      },
    );

    expect(payloads).toHaveLength(2);
    expect(payloads[0]?.msgtype).toBe("markdown");
    expect(payloads[1]?.msgtype).toBe("image");
    const img = payloads[1]?.image as { base64: string; md5: string };
    expect(img.base64).toBe(Buffer.from(SAMPLE_PNG).toString("base64"));
    expect(img.md5).toBe(createHash("md5").update(SAMPLE_PNG).digest("hex"));
  });

  it("Feishu uploads image via Open API and sends rich post message when appId/appSecret configured", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: init?.body });
      if (url.includes("/tenant_access_token/internal")) {
        return new Response(
          JSON.stringify({ code: 0, tenant_access_token: "tok-123", expire: 7200 }),
          { status: 200 },
        );
      }
      if (url.includes("/im/v1/images")) {
        return new Response(JSON.stringify({ code: 0, data: { image_key: "img_v2_abc" } }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ code: 0 }), { status: 200 });
    }) as typeof fetch;

    const adapter = new FeishuNotificationAdapter({ fetchImpl: mockFetch });
    await adapter.send(
      {
        channelId: "fs-1",
        type: "feishu",
        name: "Feishu",
        enabled: true,
        config: {
          webhookUrl: TEST_HOOK_URL,
          appId: "cli_test",
          appSecret: "sec_test",
          openApiBase: "https://open.feishu.cn",
        },
      },
      {
        title: "Run failed",
        body: "crash",
        severity: "error",
        attachments: [{ name: "snap.png", mimeType: "image/png", bytes: SAMPLE_PNG }],
        ts: Date.now(),
      },
    );

    expect(calls).toHaveLength(3);
    expect(calls[0]?.url.endsWith("/open-apis/auth/v3/tenant_access_token/internal")).toBe(true);
    expect(calls[1]?.url.endsWith("/open-apis/im/v1/images")).toBe(true);
    expect(calls[2]?.url).toBe(TEST_HOOK_URL);
    const postBody = JSON.parse(String(calls[2]?.body)) as { msg_type: string; content: unknown };
    expect(postBody.msg_type).toBe("post");
    expect(JSON.stringify(postBody.content)).toContain("img_v2_abc");
  });

  it("DingTalk, Bark, and Webhook include image URL or base64 attachments", async () => {
    const received: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      received.push({
        url: String(input),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const evt: NotificationEvent = {
      title: "Alert",
      body: "Something failed",
      severity: "error",
      attachments: [
        {
          name: "snap.png",
          mimeType: "image/png",
          bytes: SAMPLE_PNG,
          url: TEST_HOOK_URL,
        },
      ],
      ts: Date.now(),
    };

    await new DingTalkNotificationAdapter({ fetchImpl: mockFetch }).send(
      {
        channelId: "dt-1",
        type: "dingtalk",
        name: "DT",
        enabled: true,
        config: { webhookUrl: TEST_HOOK_URL },
      },
      evt,
    );
    await new BarkNotificationAdapter({ fetchImpl: mockFetch }).send(
      {
        channelId: "bk-1",
        type: "bark",
        name: "Bark",
        enabled: true,
        config: { serverUrl: "https://api.day.app", deviceKey: "dev123" },
      },
      evt,
    );
    await new WebhookNotificationAdapter({ fetchImpl: mockFetch }).send(
      {
        channelId: "wh-1",
        type: "webhook",
        name: "WH",
        enabled: true,
        config: { url: TEST_HOOK_URL },
      },
      evt,
    );

    expect(received).toHaveLength(3);
    expect(JSON.stringify(received[0]?.body)).toContain(`![snap.png](${TEST_HOOK_URL})`);
    expect(received[1]?.body.image).toBe(TEST_HOOK_URL);
    const whAttachments = received[2]?.body.attachments as Array<{
      base64?: string;
      sizeBytes?: number;
    }>;
    expect(whAttachments).toHaveLength(1);
    expect(whAttachments[0]?.base64).toBe(Buffer.from(SAMPLE_PNG).toString("base64"));
    expect(whAttachments[0]?.sizeBytes).toBe(SAMPLE_PNG.byteLength);
  });

  it("preserves multi-entry script names, shows stopped/running counts, prioritizes message output, and resolves device names in digest", () => {
    const now = new Date(2026, 11, 16, 21, 0, 0).getTime();
    const runs: RunRecord[] = [
      {
        runId: "r-1",
        targetKind: "device",
        targetId: "android:tablet-1",
        runKind: "script",
        label: "Demo Suite · Sync Task",
        status: "success",
        startedAt: now - 60_000,
        finishedAt: now - 50_000,
        scriptId: "demo.suite",
        entryId: "sync",
        output: { executed: 10, failedCount: 0 },
        summary: {},
      },
      {
        runId: "r-2",
        targetKind: "device",
        targetId: "android:tablet-1",
        runKind: "script",
        label: "Demo Suite · Monitor Task",
        status: "stopped",
        startedAt: now - 40_000,
        finishedAt: now - 30_000,
        scriptId: "demo.suite",
        entryId: "monitor",
        summary: {},
      },
      {
        runId: "r-3",
        targetKind: "headless",
        targetId: "headless:default",
        runKind: "script",
        label: "Daily Sync · Primary",
        status: "success",
        startedAt: now - 25_000,
        finishedAt: now - 20_000,
        scriptId: "demo.sync",
        account: { envId: "e1", envName: "COOKIE", remark: "Primary" },
        output: { account: "Primary", synced: true, message: "Synced 10 items" },
        summary: {},
      },
      {
        runId: "r-4",
        targetKind: "device",
        targetId: "android:tablet-1",
        runKind: "queue",
        label: "Daily Queue",
        status: "failed",
        startedAt: now - 15_000,
        finishedAt: now - 10_000,
        summary: {
          reason: "script:demo.suite:sync: takeScreenshot timed out",
          steps: [{ activityId: "script:demo.suite:sync", label: "Demo Suite · Sync Task" }],
        },
      },
    ];

    const zh = buildDailyDigestReport(runs, {
      nowMs: now,
      locale: "zh-CN",
      resolveTargetName: (_kind, id) => (id === "android:tablet-1" ? "Test-Tablet" : undefined),
    });

    // Multi-entry names must NOT be truncated
    expect(zh.body).toContain("✅ Demo Suite · Sync Task（成功 1/1）");
    expect(zh.body).toContain("⏹️ Demo Suite · Monitor Task（已停止 1/1）");
    // Multi-account fan-out suffix SHOULD be stripped
    expect(zh.body).toContain("✅ Daily Sync（成功 1/1）");
    // Script output keys remain faithful (no magic renaming/dropping), message comes first
    expect(zh.body).toContain("   汇总：executed=10, failedCount=0");
    expect(zh.body).toContain("   [Primary] Synced 10 items, account=Primary, synced=true");
    // Failure highlight includes device name and readable step name instead of raw script:id:entry prefix
    expect(zh.body).toContain(
      "[Test-Tablet] Daily Queue: Demo Suite · Sync Task — takeScreenshot timed out",
    );

    const en = buildDailyDigestReport(runs, {
      nowMs: now,
      locale: "en-US",
      resolveTargetName: (_kind, id) => (id === "android:tablet-1" ? "Test-Tablet" : undefined),
    });
    expect(en.title).toBe("Pilotlight Daily Digest (2026-12-16)");
    expect(en.body).toContain("Tasks:");
    expect(en.body).toContain("⏹️ Demo Suite · Monitor Task (stopped 1/1)");
    expect(en.body).toContain("   Summary: executed=10, failedCount=0");
    expect(en.body).toContain("Failures:");
  });
});
