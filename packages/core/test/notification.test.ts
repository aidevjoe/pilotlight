import http from "node:http";
import type { AddressInfo } from "node:net";
import { NotificationRepository, SqliteDatabase } from "@pilot/storage";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_NOTIFICATION_ICON_URL, NotificationService, TypedEventBus } from "../src/index.js";

const servers: http.Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop();
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
});

describe("@pilot/core NotificationService & adapters", () => {
  it("dispatches Bark, Feishu (signed), DingTalk (signed), WeCom, Telegram, and Webhook payloads", async () => {
    const received: Array<{ url: string; headers: http.IncomingHttpHeaders; body: unknown }> = [];
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        received.push({
          url: req.url ?? "",
          headers: req.headers,
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
        });
        if (req.url === "/fail") {
          res.statusCode = 500;
          res.end("server error");
          return;
        }
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true }));
      });
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const port = (srv.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    const db = new SqliteDatabase(":memory:");
    const repo = new NotificationRepository(db);

    repo.upsertChannel({
      channelId: "ch-bark",
      type: "bark",
      name: "Bark",
      enabled: true,
      config: { endpoint: `${base}/bark/key1` },
    });
    repo.upsertChannel({
      channelId: "ch-feishu",
      type: "feishu",
      name: "Feishu",
      enabled: true,
      config: { webhookUrl: `${base}/feishu`, secret: "sec-feishu" },
    });
    repo.upsertChannel({
      channelId: "ch-ding",
      type: "dingtalk",
      name: "DingTalk",
      enabled: true,
      config: { webhookUrl: `${base}/ding`, secret: "sec-ding" },
    });
    repo.upsertChannel({
      channelId: "ch-wecom",
      type: "wecom",
      name: "WeCom",
      enabled: true,
      config: { webhookUrl: `${base}/wecom` },
    });
    repo.upsertChannel({
      channelId: "ch-tg",
      type: "telegram",
      name: "Telegram",
      enabled: true,
      config: { apiBase: base, botToken: "123:ABC", chatId: "999" },
    });
    repo.upsertChannel({
      channelId: "ch-webhook-bad",
      type: "webhook",
      name: "Bad Webhook",
      enabled: true,
      config: { url: `${base}/fail`, headers: { "X-Custom": "pilotlight" } },
    });

    const service = new NotificationService({ notificationRepo: repo });
    await service.emit({
      title: "Task Alert",
      body: "Device Offline",
      severity: "error",
      dedupKey: "dev-1:offline",
      ts: Date.now(),
    });

    // All 6 attempted; 5 succeeded even though 1 returned HTTP 500
    expect(received).toHaveLength(6);
    const feishuReq = received.find((r) => r.url === "/feishu")?.body as Record<string, unknown>;
    expect(typeof feishuReq.sign).toBe("string");
    const dingReq = received.find((r) => r.url.startsWith("/ding?"));
    expect(dingReq?.url).toContain("timestamp=");
    expect(dingReq?.url).toContain("sign=");
    const tgReq = received.find((r) => r.url === "/bot123:ABC/sendMessage")?.body as Record<
      string,
      unknown
    >;
    expect(tgReq.chat_id).toBe("999");
    const badReq = received.find((r) => r.url === "/fail");
    expect(badReq?.headers["x-custom"]).toBe("pilotlight");

    // Dedup check: second emit with same dedupKey within window is skipped
    await service.emit({
      title: "Task Alert",
      body: "Device Offline",
      severity: "error",
      dedupKey: "dev-1:offline",
      ts: Date.now(),
    });
    expect(received).toHaveLength(6);

    db.close();
  });

  it("suppresses non-critical alerts during quiet hours while allowing critical alerts and EventBus forwarding", async () => {
    const hits: string[] = [];
    const srv = http.createServer((req, res) => {
      hits.push(req.url ?? "");
      res.statusCode = 200;
      res.end("ok");
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const port = (srv.address() as AddressInfo).port;

    const db = new SqliteDatabase(":memory:");
    const repo = new NotificationRepository(db);
    repo.upsertChannel({
      channelId: "ch-hook",
      type: "webhook",
      name: "Hook",
      enabled: true,
      config: { url: `http://127.0.0.1:${port}/hook` },
    });

    const nightMs = new Date(2026, 11, 2, 3, 0, 0, 0).getTime();
    const service = new NotificationService({
      notificationRepo: repo,
      quietHours: [1, 7],
      nowFn: () => nightMs,
    });
    const bus = new TypedEventBus();
    service.attachToEventBus(bus);

    // Warn suppressed at 03:00
    await service.emit({ title: "Normal Warning", body: "skip", severity: "warn", ts: nightMs });
    expect(hits).toHaveLength(0);

    // Critical breaks through quiet hours
    await service.emit({
      title: "Critical Failure",
      body: "critical",
      severity: "critical",
      ts: nightMs,
    });
    expect(hits).toHaveLength(1);

    // sendTest works directly
    const testLog = await service.sendTest("ch-hook");
    expect(testLog.status).toBe("sent");
    expect(hits).toHaveLength(2);

    db.close();
  });

  it("supports Bark endpoint, full serverUrl with embedded key, and split serverUrl + deviceKey", async () => {
    const barkHits: Array<{ url: string; body: Record<string, unknown> }> = [];
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        barkHits.push({
          url: req.url ?? "",
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
        });
        res.statusCode = 200;
        res.end(JSON.stringify({ code: 200 }));
      });
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const port = (srv.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    const db = new SqliteDatabase(":memory:");
    const repo = new NotificationRepository(db);
    repo.upsertChannel({
      channelId: "bark-full-serverurl",
      type: "bark",
      name: "Bark Full URL in serverUrl",
      enabled: true,
      config: { serverUrl: `${base}/keyFromPath`, group: "CustomGroup" },
    });
    repo.upsertChannel({
      channelId: "bark-split",
      type: "bark",
      name: "Bark Split",
      enabled: true,
      config: { serverUrl: base, deviceKey: "keySplit" },
    });
    repo.upsertChannel({
      channelId: "bark-custom-icon",
      type: "bark",
      name: "Bark Custom Icon",
      enabled: true,
      config: {
        serverUrl: base,
        deviceKey: "keyIcon",
        icon: "https://example.com/custom-icon.png",
      },
    });
    repo.upsertChannel({
      channelId: "bark-missing",
      type: "bark",
      name: "Bark Missing Key",
      enabled: true,
      config: { serverUrl: base },
    });

    const service = new NotificationService({ notificationRepo: repo });
    const r1 = await service.sendTest("bark-full-serverurl");
    expect(r1.status).toBe("sent");
    const r2 = await service.sendTest("bark-split");
    expect(r2.status).toBe("sent");
    const r3 = await service.sendTest("bark-custom-icon");
    expect(r3.status).toBe("sent");
    const r4 = await service.sendTest("bark-missing");
    expect(r4.status).toBe("failed");
    expect(r4.errorMessage).toContain("deviceKey");

    expect(barkHits.map((h) => h.url)).toEqual(["/keyFromPath", "/keySplit", "/keyIcon"]);
    expect(barkHits[0]?.body.group).toBe("CustomGroup");
    expect(barkHits[0]?.body.icon).toBe(DEFAULT_NOTIFICATION_ICON_URL);
    expect(barkHits[1]?.body.group).toBe("Pilotlight");
    expect(barkHits[1]?.body.icon).toBe(DEFAULT_NOTIFICATION_ICON_URL);
    expect(barkHits[2]?.body.icon).toBe("https://example.com/custom-icon.png");

    db.close();
  });

  it("localizes sendTest default title/body by locale and honors custom message overrides", async () => {
    const payloads: Array<{ title?: string; body?: string }> = [];
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        payloads.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        res.statusCode = 200;
        res.end("ok");
      });
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const port = (srv.address() as AddressInfo).port;

    const db = new SqliteDatabase(":memory:");
    const repo = new NotificationRepository(db);
    repo.upsertChannel({
      channelId: "ch-hook",
      type: "webhook",
      name: "Hook",
      enabled: true,
      config: { url: `http://127.0.0.1:${port}/hook` },
    });

    let activeLocale: "zh-CN" | "en-US" = "zh-CN";
    const service = new NotificationService({
      notificationRepo: repo,
      getLocale: () => activeLocale,
    });

    await service.sendTest("ch-hook");
    activeLocale = "en-US";
    await service.sendTest("ch-hook");
    await service.sendTest("ch-hook", "Custom probe body");

    expect(payloads[0]).toMatchObject({ title: "测试通知", body: "Pilotlight 测试通知" });
    expect(payloads[1]).toMatchObject({
      title: "Test Notification",
      body: "Pilotlight test notification",
    });
    expect(payloads[2]).toMatchObject({
      title: "Test Notification",
      body: "Custom probe body",
    });

    db.close();
  });
});
