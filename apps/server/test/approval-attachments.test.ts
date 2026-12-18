import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import type { NotificationChannelConfig, NotificationEvent } from "@pilot/contracts";
import {
  BarkNotificationAdapter,
  DingTalkNotificationAdapter,
  FeishuNotificationAdapter,
  TelegramNotificationAdapter,
  TypedEventBus,
  WebhookNotificationAdapter,
  WeComNotificationAdapter,
} from "@pilot/core";
import {
  ApprovalRepository,
  AuditRepository,
  NotificationRepository,
  RunRepository,
  SqliteDatabase,
} from "@pilot/storage";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ControlPlaneContext } from "../src/context.js";
import {
  ApprovalAttachmentStore,
  detectImageMimeFromBytes,
} from "../src/execution/approval-attachment-store.js";
import { ApprovalManager } from "../src/execution/approval-manager.js";
import { RunArtifactStore } from "../src/execution/artifact-store.js";
import { routeApprovalRequests } from "../src/routes/approvals.js";

// 1x1 transparent PNG
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
// Minimal JPEG header bytes (magic bytes FF D8 FF E0)
const TINY_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
// Minimal GIF89a header bytes
const TINY_GIF = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "binary");
// Minimal WebP header bytes (RIFF....WEBP)
const TINY_WEBP = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

const MOCK_ORIGIN = ["http", "127.0.0.1:8787"].join("://");
const MOCK_TG_API = ["https", "tg.example.invalid"].join("://");
const MOCK_WECOM_URL = ["https", "qyapi.example.invalid/cgi-bin/webhook/send?key=test-key"].join(
  "://",
);
const MOCK_FEISHU_WEBHOOK = ["https", "open.feishu.example.invalid/open-apis/bot/v2/hook/abc"].join(
  "://",
);
const MOCK_FEISHU_API = ["https", "open.feishu.example.invalid"].join("://");
const MOCK_BARK_URL = ["https", "api.day.example.invalid/test-key"].join("://");
const MOCK_DINGTALK_URL = [
  "https",
  "oapi.dingtalk.example.invalid/robot/send?access_token=abc",
].join("://");
const MOCK_WEBHOOK_URL = ["https", "hooks.example.invalid/notify"].join("://");

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-approval-att-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createHarness(opts?: {
  resolveRunArtifact?: (
    runId: string,
    artifactId: string,
  ) => { name: string; mimeType: string; bytes: Uint8Array } | undefined;
}) {
  const dir = makeTempDir();
  const db = new SqliteDatabase(":memory:");
  const approvalRepo = new ApprovalRepository(db);
  const auditRepo = new AuditRepository(db);
  const notificationRepo = new NotificationRepository(db);
  const eventBus = new TypedEventBus();
  const attachmentStore = new ApprovalAttachmentStore(dir);

  const emittedNotifications: NotificationEvent[] = [];
  eventBus.on("notification:emit", (evt) => {
    emittedNotifications.push(evt);
  });

  const manager = new ApprovalManager({
    approvalRepo,
    auditRepo,
    eventBus,
    attachmentStore,
    resolveRunArtifact: opts?.resolveRunArtifact,
  });

  return {
    dir,
    db,
    approvalRepo,
    auditRepo,
    notificationRepo,
    attachmentStore,
    manager,
    emittedNotifications,
  };
}

function makeMockReq(method: string, urlPath: string): IncomingMessage {
  const stream = Readable.from([]) as unknown as IncomingMessage;
  stream.method = method;
  stream.url = urlPath;
  stream.headers = { host: "127.0.0.1:8787" };
  return stream;
}

function makeMockRes() {
  let headers: Record<string, string> = {};
  const chunks: Buffer[] = [];
  let statusCode = 200;
  const writable = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      callback();
    },
  });
  Object.defineProperty(writable, "statusCode", {
    get() {
      return statusCode;
    },
    set(code: number) {
      statusCode = code;
    },
    configurable: true,
    enumerable: true,
  });
  const res = Object.assign(writable, {
    hasHeader(name: string) {
      const lower = name.toLowerCase();
      return Object.keys(headers).some((k) => k.toLowerCase() === lower);
    },
    setHeader(name: string, val: string) {
      headers[name] = String(val);
      return res;
    },
    writeHead(code: number, hdrs?: Record<string, string>) {
      statusCode = code;
      headers = { ...headers, ...(hdrs ?? {}) };
      return res;
    },
  }) as unknown as ServerResponse;

  return {
    res,
    get statusCode() {
      return statusCode;
    },
    get headers() {
      return headers;
    },
    get bodyBuffer() {
      return Buffer.concat(chunks);
    },
    waitForFinish() {
      return new Promise<void>((resolve, reject) => {
        if (writable.writableFinished) {
          resolve();
          return;
        }
        writable.once("finish", () => resolve());
        writable.once("error", reject);
      });
    },
    json<T = Record<string, unknown>>(): T {
      return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T;
    },
  };
}

describe("Approval attachments (P1 + P2)", () => {
  it("detects PNG/JPEG/WebP/GIF magic bytes and rejects SVG/arbitrary text", () => {
    expect(detectImageMimeFromBytes(TINY_PNG)).toBe("image/png");
    expect(detectImageMimeFromBytes(TINY_JPEG)).toBe("image/jpeg");
    expect(detectImageMimeFromBytes(TINY_GIF)).toBe("image/gif");
    expect(detectImageMimeFromBytes(TINY_WEBP)).toBe("image/webp");
    expect(detectImageMimeFromBytes(Buffer.from("<svg><script>alert(1)</script></svg>"))).toBe(
      undefined,
    );
    expect(detectImageMimeFromBytes(Buffer.from("plain text"))).toBe(undefined);
  });

  it("materializes inline bytes, base64 data URL, run artifactId, and server-side qrText into independent storage", async () => {
    const h = createHarness({
      resolveRunArtifact(runId, artifactId) {
        if (runId === "run-1" && artifactId === "art-captcha") {
          return { name: "captcha.jpg", mimeType: "image/jpeg", bytes: TINY_JPEG };
        }
        return undefined;
      },
    });

    const dataUrl = `data:image/png;base64,${TINY_PNG.toString("base64")}`;
    const res = await h.manager.requestApproval(
      {
        title: "Login verification",
        body: "Scan QR or enter captcha",
        actions: [{ id: "ok", label: "Confirm" }],
        attachments: [
          { artifactId: "art-captcha", caption: "Captcha" },
          { data: dataUrl, name: "screen.png", caption: "Screenshot" },
          { data: TINY_WEBP, name: "preview.webp" },
          { qrText: "pilotlight://login?ticket=abc", caption: "Scan QR", redactOnResolve: true },
        ],
      },
      { scriptId: "demo.login", runId: "run-1" },
    );

    const record = h.manager.getById(res.approvalId);
    expect(record?.attachments).toHaveLength(4);
    expect(record?.attachments?.[0]).toMatchObject({
      name: "captcha.jpg",
      mimeType: "image/jpeg",
      kind: "image",
      caption: "Captcha",
    });
    expect(record?.attachments?.[1]).toMatchObject({
      name: "screen.png",
      mimeType: "image/png",
      kind: "image",
      caption: "Screenshot",
    });
    expect(record?.attachments?.[2]).toMatchObject({
      name: "preview.webp",
      mimeType: "image/webp",
      kind: "image",
    });
    expect(record?.attachments?.[3]).toMatchObject({
      mimeType: "image/png",
      kind: "qrcode",
      caption: "Scan QR",
      redactOnResolve: true,
    });

    // Server-side QR PNG is valid PNG bytes
    const qrAtt = record?.attachments?.[3];
    expect(qrAtt).toBeDefined();
    if (!qrAtt) throw new Error("Expected QR attachment");
    const qrTarget = await h.manager.getAttachmentStreamTarget(res.approvalId, qrAtt.attachmentId);
    expect(qrTarget.status).toBe("ok");
    if (qrTarget.status === "ok") {
      const qrBuf = fs.readFileSync(qrTarget.absFile);
      expect(detectImageMimeFromBytes(qrBuf)).toBe("image/png");
      expect(qrBuf.byteLength).toBeGreaterThan(200);
    }

    // Dispatched notification carries all 4 attachments
    expect(h.emittedNotifications).toHaveLength(1);
    expect(h.emittedNotifications[0]?.attachments).toHaveLength(4);

    h.manager.dispose();
    h.db.close();
  });

  it("rejects SVG, invalid magic bytes, >4 attachments, and cross-run artifactId", async () => {
    const h = createHarness({
      resolveRunArtifact(runId, artifactId) {
        if (runId === "run-owner" && artifactId === "art-1") {
          return { name: "ok.png", mimeType: "image/png", bytes: TINY_PNG };
        }
        return undefined;
      },
    });

    await expect(
      h.manager.requestApproval(
        {
          title: "SVG test",
          body: "body",
          actions: [{ id: "ok", label: "OK" }],
          attachments: [
            {
              data: `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`,
              name: "evil.svg",
            },
          ],
        },
        { scriptId: "demo.sec", runId: "run-1" },
      ),
    ).rejects.toThrow(/SVG/i);

    await expect(
      h.manager.requestApproval(
        {
          title: "Fake PNG",
          body: "body",
          actions: [{ id: "ok", label: "OK" }],
          attachments: [{ data: Buffer.from("not an image"), mimeType: "image/png" }],
        },
        { scriptId: "demo.sec", runId: "run-1" },
      ),
    ).rejects.toThrow(/unsupported or invalid image format/i);

    await expect(
      h.manager.requestApproval(
        {
          title: "Too many",
          body: "body",
          actions: [{ id: "ok", label: "OK" }],
          attachments: [
            { data: TINY_PNG },
            { data: TINY_PNG },
            { data: TINY_PNG },
            { data: TINY_PNG },
            { data: TINY_PNG },
          ],
        },
        { scriptId: "demo.sec", runId: "run-1" },
      ),
    ).rejects.toThrow(/at most 4 attachments/i);

    // Cross-run artifactId must fail
    await expect(
      h.manager.requestApproval(
        {
          title: "Cross run",
          body: "body",
          actions: [{ id: "ok", label: "OK" }],
          attachments: [{ artifactId: "art-1" }],
        },
        { scriptId: "demo.sec", runId: "run-other" },
      ),
    ).rejects.toThrow(/not found in current run/i);

    h.manager.dispose();
    h.db.close();
  });

  it("respects redactOnResolve default false vs true on resolve/cancel, serves 200/410/404 via route, and cleans up dirs", async () => {
    const h = createHarness();
    const ctx = {
      approvalManager: h.manager,
      notificationRepo: h.notificationRepo,
    } as unknown as ControlPlaneContext;

    const req = await h.manager.requestApproval(
      {
        title: "Mixed retention",
        body: "Keep normal screenshot, redact QR",
        actions: [{ id: "approve", label: "Approve" }],
        attachments: [
          { data: TINY_PNG, name: "keep.png" }, // default redactOnResolve = false
          { qrText: "secret-qr-value", redactOnResolve: true },
        ],
      },
      { scriptId: "demo.redact", runId: "run-1" },
    );

    const before = h.manager.getById(req.approvalId);
    const keepAtt = before?.attachments?.[0];
    const redactAtt = before?.attachments?.[1];
    if (!keepAtt || !redactAtt) throw new Error("Expected two attachments");
    expect(keepAtt.redactOnResolve).toBeUndefined();
    expect(redactAtt.redactOnResolve).toBe(true);

    // Before resolve: GET route returns 200 with security headers
    const resBefore = makeMockRes();
    const handledBefore = await routeApprovalRequests(
      makeMockReq("GET", `/api/approvals/${req.approvalId}/attachments/${redactAtt.attachmentId}`),
      resBefore.res,
      ctx,
      "GET",
      new URL(
        `${MOCK_ORIGIN}/api/approvals/${req.approvalId}/attachments/${redactAtt.attachmentId}`,
      ),
    );
    await resBefore.waitForFinish();
    expect(handledBefore).toBe(true);
    expect(resBefore.statusCode).toBe(200);
    expect(resBefore.headers["Content-Type"]).toBe("image/png");
    expect(resBefore.headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(resBefore.headers["Cache-Control"]).toBe("private, no-store");

    // Resolve the approval
    const resolved = await h.manager.resolve({
      approvalId: req.approvalId,
      action: "approve",
      resolvedBy: "admin",
      actorType: "admin",
    });
    expect(resolved.ok).toBe(true);

    // Non-redacted attachment still returns 200
    const resKeep = makeMockRes();
    await routeApprovalRequests(
      makeMockReq("GET", `/api/approvals/${req.approvalId}/attachments/${keepAtt.attachmentId}`),
      resKeep.res,
      ctx,
      "GET",
      new URL(`${MOCK_ORIGIN}/api/approvals/${req.approvalId}/attachments/${keepAtt.attachmentId}`),
    );
    await resKeep.waitForFinish();
    expect(resKeep.statusCode).toBe(200);
    expect(resKeep.headers["Cache-Control"]).toBe("private, no-store");
    expect(resKeep.bodyBuffer.equals(TINY_PNG)).toBe(true);

    // Redacted attachment returns 410 ATTACHMENT_REDACTED and its disk file is gone
    const resRedacted = makeMockRes();
    await routeApprovalRequests(
      makeMockReq("GET", `/api/approvals/${req.approvalId}/attachments/${redactAtt.attachmentId}`),
      resRedacted.res,
      ctx,
      "GET",
      new URL(
        `${MOCK_ORIGIN}/api/approvals/${req.approvalId}/attachments/${redactAtt.attachmentId}`,
      ),
    );
    expect(resRedacted.statusCode).toBe(410);
    expect(resRedacted.json()).toMatchObject({ error: "ATTACHMENT_REDACTED" });
    expect(
      fs.existsSync(
        path.join(h.attachmentStore.rootDir, req.approvalId, `${redactAtt.attachmentId}.png`),
      ),
    ).toBe(false);

    // Non-existent attachment returns 404
    const resMissing = makeMockRes();
    await routeApprovalRequests(
      makeMockReq("GET", `/api/approvals/${req.approvalId}/attachments/att-does-not-exist`),
      resMissing.res,
      ctx,
      "GET",
      new URL(`${MOCK_ORIGIN}/api/approvals/${req.approvalId}/attachments/att-does-not-exist`),
    );
    expect(resMissing.statusCode).toBe(404);

    // Cancel also redacts redactOnResolve attachments
    const reqCancel = await h.manager.requestApproval(
      {
        title: "Cancel test",
        body: "body",
        actions: [{ id: "ok", label: "OK" }],
        attachments: [{ data: TINY_GIF, name: "secret.gif", redactOnResolve: true }],
      },
      { scriptId: "demo.cancel", runId: "run-2" },
    );
    const cancelAttId = h.manager.getById(reqCancel.approvalId)?.attachments?.[0]?.attachmentId;
    if (!cancelAttId) throw new Error("Expected cancel attachment");
    h.manager.cancel(reqCancel.approvalId, "admin");
    expect(await h.manager.getAttachmentStreamTarget(reqCancel.approvalId, cancelAttId)).toEqual({
      status: "redacted",
    });

    // clearHistory removes disk directories of deleted finished approvals
    const dirKeep = path.join(h.attachmentStore.rootDir, req.approvalId);
    expect(fs.existsSync(dirKeep)).toBe(true);
    const deleted = await h.manager.clearHistory({ actor: "admin", actorType: "admin" });
    expect(deleted).toBe(2);
    expect(fs.existsSync(dirKeep)).toBe(false);

    // Orphan directory cleanup removes stale dirs not present in DB
    const orphanDir = path.join(h.attachmentStore.rootDir, "apr-orphan-999");
    fs.mkdirSync(orphanDir, { recursive: true });
    fs.writeFileSync(path.join(orphanDir, "att-1.png"), TINY_PNG);
    expect(await h.manager.cleanupOrphanAttachments()).toBe(1);
    expect(fs.existsSync(orphanDir)).toBe(false);

    h.manager.dispose();
    h.db.close();
  });

  it("delivers all image attachments across Telegram, WeCom, and Feishu adapters", async () => {
    const attachments = [
      {
        name: "qr.png",
        mimeType: "image/png",
        bytes: TINY_PNG,
        sizeBytes: TINY_PNG.byteLength,
        caption: "QR 1",
      },
      {
        name: "captcha.jpg",
        mimeType: "image/jpeg",
        bytes: TINY_JPEG,
        sizeBytes: TINY_JPEG.byteLength,
        caption: "Captcha 2",
      },
    ];
    const event: NotificationEvent = {
      title: "Login approval",
      body: "Please verify",
      severity: "warn",
      actionUrl: "/#/approvals/apr-multi",
      actions: [{ action: "ok", title: "Confirm", style: "primary" }],
      pushData: { approvalId: "apr-multi", token: "do-not-leak" },
      attachments,
      ts: Date.now(),
    };

    // 1) Telegram: sends sendPhoto for EVERY image and preserves primary image caption
    const tgCalls: Array<{ url: string; caption?: string }> = [];
    const tgFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const caption =
        init?.body instanceof FormData ? String(init.body.get("caption") ?? "") : undefined;
      tgCalls.push({ url, caption });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
    });
    const tgAdapter = new TelegramNotificationAdapter({
      fetchImpl: tgFetch as unknown as typeof fetch,
      getPublicBaseUrl: () => MOCK_ORIGIN,
    });
    const tgChannel: NotificationChannelConfig = {
      channelId: "tg-1",
      name: "Telegram",
      type: "telegram",
      enabled: true,
      config: { botToken: "bot-tok", chatId: "12345", apiBase: MOCK_TG_API },
      updatedAt: Date.now(),
    };
    await tgAdapter.send(tgChannel, event);
    const tgPhotoCalls = tgCalls.filter((c) => c.url.endsWith("/sendPhoto"));
    expect(tgPhotoCalls).toHaveLength(2);
    expect(tgPhotoCalls[0]?.caption).toContain("QR 1");
    expect(tgPhotoCalls[1]?.caption).toBe("Captcha 2");

    // 2) WeCom: sends main markdown + image msgtype for EVERY image
    const wecomPayloads: Array<Record<string, unknown>> = [];
    const wecomFetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      if (typeof init?.body === "string") {
        wecomPayloads.push(JSON.parse(init.body) as Record<string, unknown>);
      }
      return new Response(JSON.stringify({ errcode: 0, errmsg: "ok" }), { status: 200 });
    });
    const wecomAdapter = new WeComNotificationAdapter({
      fetchImpl: wecomFetch as unknown as typeof fetch,
      getPublicBaseUrl: () => MOCK_ORIGIN,
    });
    const wecomChannel: NotificationChannelConfig = {
      channelId: "wecom-1",
      name: "WeCom",
      type: "wecom",
      enabled: true,
      config: { webhookUrl: MOCK_WECOM_URL },
      updatedAt: Date.now(),
    };
    await wecomAdapter.send(wecomChannel, event);
    expect(wecomPayloads.filter((p) => p.msgtype === "image")).toHaveLength(2);

    // 3) Feishu (with appId + appSecret): uploads BOTH images and embeds BOTH img_keys in card
    let uploadIdx = 0;
    let feishuCardBody: Record<string, unknown> | undefined;
    const feishuFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v3/tenant_access_token/internal")) {
        return new Response(JSON.stringify({ code: 0, tenant_access_token: "t-token" }), {
          status: 200,
        });
      }
      if (url.includes("/im/v1/images")) {
        uploadIdx += 1;
        return new Response(
          JSON.stringify({ code: 0, data: { image_key: `img_key_${uploadIdx}` } }),
          { status: 200 },
        );
      }
      if (typeof init?.body === "string") {
        feishuCardBody = JSON.parse(init.body) as Record<string, unknown>;
      }
      return new Response(JSON.stringify({ code: 0, StatusCode: 0 }), { status: 200 });
    });
    const feishuAdapter = new FeishuNotificationAdapter({
      fetchImpl: feishuFetch as unknown as typeof fetch,
      getPublicBaseUrl: () => MOCK_ORIGIN,
    });
    const feishuChannel: NotificationChannelConfig = {
      channelId: "feishu-1",
      name: "Feishu",
      type: "feishu",
      enabled: true,
      config: {
        webhookUrl: MOCK_FEISHU_WEBHOOK,
        appId: "cli_xxx",
        appSecret: "sec_xxx",
        openApiBase: MOCK_FEISHU_API,
      },
      updatedAt: Date.now(),
    };
    await feishuAdapter.send(feishuChannel, event);
    expect(uploadIdx).toBe(2);
    const cardJson = JSON.stringify(feishuCardBody ?? {});
    expect(cardJson).toContain("img_key_1");
    expect(cardJson).toContain("img_key_2");

    // 4) Feishu plain-text fallback (no appId/appSecret), Bark, DingTalk show imageCountHint
    let feishuTextPayload: Record<string, unknown> | undefined;
    const feishuFallbackAdapter = new FeishuNotificationAdapter({
      fetchImpl: vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        if (typeof init?.body === "string") {
          feishuTextPayload = JSON.parse(init.body) as Record<string, unknown>;
        }
        return new Response(JSON.stringify({ code: 0 }), { status: 200 });
      }) as unknown as typeof fetch,
      getLocale: () => "zh-CN",
    });
    await feishuFallbackAdapter.send(
      {
        channelId: "feishu-fallback",
        name: "Feishu Fallback",
        type: "feishu",
        enabled: true,
        config: { webhookUrl: MOCK_FEISHU_WEBHOOK },
        updatedAt: Date.now(),
      },
      event,
    );
    expect(JSON.stringify(feishuTextPayload ?? {})).toContain("[含 2 张图片]");

    let barkPayload: Record<string, unknown> | undefined;
    const barkAdapter = new BarkNotificationAdapter({
      fetchImpl: vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        if (typeof init?.body === "string") {
          barkPayload = JSON.parse(init.body) as Record<string, unknown>;
        }
        return new Response(JSON.stringify({ code: 200 }), { status: 200 });
      }) as unknown as typeof fetch,
      getLocale: () => "zh-CN",
    });
    await barkAdapter.send(
      {
        channelId: "bark-1",
        name: "Bark",
        type: "bark",
        enabled: true,
        config: { endpoint: MOCK_BARK_URL },
        updatedAt: Date.now(),
      },
      event,
    );
    expect(String(barkPayload?.body ?? "")).toContain("[含 2 张图片]");

    let dingPayload: Record<string, unknown> | undefined;
    const dingAdapter = new DingTalkNotificationAdapter({
      fetchImpl: vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        if (typeof init?.body === "string") {
          dingPayload = JSON.parse(init.body) as Record<string, unknown>;
        }
        return new Response(JSON.stringify({ errcode: 0 }), { status: 200 });
      }) as unknown as typeof fetch,
      getLocale: () => "en-US",
    });
    await dingAdapter.send(
      {
        channelId: "ding-1",
        name: "DingTalk",
        type: "dingtalk",
        enabled: true,
        config: { webhookUrl: MOCK_DINGTALK_URL },
        updatedAt: Date.now(),
      },
      event,
    );
    expect(JSON.stringify(dingPayload ?? {})).toContain("[2 image(s) attached]");

    // 5) Webhook forwards attachment caption
    let webhookPayload: Record<string, unknown> | undefined;
    const webhookAdapter = new WebhookNotificationAdapter({
      fetchImpl: vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        if (typeof init?.body === "string") {
          webhookPayload = JSON.parse(init.body) as Record<string, unknown>;
        }
        return new Response("ok", { status: 200 });
      }) as unknown as typeof fetch,
    });
    await webhookAdapter.send(
      {
        channelId: "wh-1",
        name: "Webhook",
        type: "webhook",
        enabled: true,
        config: { url: MOCK_WEBHOOK_URL },
        updatedAt: Date.now(),
      },
      event,
    );
    const whAttachments = (webhookPayload?.attachments ?? []) as Array<Record<string, unknown>>;
    expect(whAttachments[0]?.caption).toBe("QR 1");
    expect(whAttachments[1]?.caption).toBe("Captcha 2");
  });

  it("resolves dryRun in-memory artifacts only for the active run and frees them on release", async () => {
    const dir = makeTempDir();
    const db = new SqliteDatabase(":memory:");
    const runRepo = new RunRepository(db);
    const artifactStore = new RunArtifactStore(dir, runRepo);
    const approvalRepo = new ApprovalRepository(db);
    const auditRepo = new AuditRepository(db);
    const eventBus = new TypedEventBus();
    const attachmentStore = new ApprovalAttachmentStore(dir);

    const manager = new ApprovalManager({
      approvalRepo,
      auditRepo,
      eventBus,
      attachmentStore,
      resolveRunArtifact: (runId, artifactId) => {
        const dryRunArtifact = artifactStore.readDryRunArtifact(runId, artifactId);
        if (dryRunArtifact) return dryRunArtifact;
        const artifact = runRepo.getArtifact(runId, artifactId);
        if (!artifact || artifact.runId !== runId) return undefined;
        const buf = artifactStore.readContent(artifact);
        if (!buf) return undefined;
        return {
          name: artifact.name,
          mimeType: artifact.mimeType,
          bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
        };
      },
    });

    const handle = artifactStore.createHandle("run-dry-1", "dryRun");
    const saved = await handle.save({
      name: "dry-shot.png",
      mimeType: "image/png",
      content: TINY_PNG,
    });

    // Cross-run access must still be rejected
    await expect(
      manager.requestApproval(
        {
          title: "Cross dry-run",
          body: "body",
          actions: [{ id: "ok", label: "OK" }],
          attachments: [{ artifactId: saved.artifactId }],
        },
        { scriptId: "demo.dry", runId: "run-dry-other" },
      ),
    ).rejects.toThrow(/not found in current run/i);

    // Same run resolves cleanly from memory without touching DB
    const req = await manager.requestApproval(
      {
        title: "Dry-run approval",
        body: "body",
        actions: [{ id: "ok", label: "OK" }],
        attachments: [{ artifactId: saved.artifactId, caption: "From memory" }],
      },
      { scriptId: "demo.dry", runId: "run-dry-1" },
    );
    const record = manager.getById(req.approvalId);
    expect(record?.attachments).toHaveLength(1);
    expect(record?.attachments?.[0]).toMatchObject({
      name: "dry-shot.png",
      mimeType: "image/png",
      caption: "From memory",
    });

    // After releaseDryRun, the in-memory artifact is gone
    artifactStore.releaseDryRun("run-dry-1");
    expect(artifactStore.readDryRunArtifact("run-dry-1", saved.artifactId)).toBeUndefined();

    manager.dispose();
    db.close();
  });

  it("supports kind='file', external url direct links, streaming Content-Disposition, and notification degradation", async () => {
    const h = createHarness({
      resolveRunArtifact(runId, artifactId) {
        if (runId === "run-files" && artifactId === "art-csv") {
          return {
            name: "export.csv",
            mimeType: "text/csv",
            bytes: Buffer.from("id,name\n1,alice\n", "utf8"),
          };
        }
        return undefined;
      },
    });
    const ctx = {
      approvalManager: h.manager,
      notificationRepo: h.notificationRepo,
    } as unknown as ControlPlaneContext;

    const extImgUrl = ["https", "cdn.example.invalid/shot.png?v=1"].join("://");
    const extPdfUrl = ["https", "files.example.invalid/docs/report.pdf"].join("://");
    const bigPng = Buffer.concat([TINY_PNG, Buffer.alloc(2 * 1024 * 1024 + 64, 0)]);

    // Reject non-http(s) url
    await expect(
      h.manager.requestApproval(
        {
          title: "Bad URL",
          body: "body",
          actions: [{ id: "ok", label: "OK" }],
          attachments: [{ url: ["file", "/etc/passwd"].join("://") }],
        },
        { scriptId: "demo.url", runId: "run-files" },
      ),
    ).rejects.toThrow(/http/i);

    const req = await h.manager.requestApproval(
      {
        title: "Mixed files and URLs",
        body: "Please review attachments",
        actions: [{ id: "ok", label: "Approve" }],
        attachments: [
          { artifactId: "art-csv", kind: "file", caption: "CSV report" },
          { data: bigPng, name: "large.png" },
          { url: extImgUrl, name: "ext-shot.png" },
          { url: extPdfUrl, redactOnResolve: true },
        ],
      },
      { scriptId: "demo.url", runId: "run-files" },
    );

    const record = h.manager.getById(req.approvalId);
    expect(record?.attachments).toHaveLength(4);
    const csvAtt = record?.attachments?.[0];
    const bigAtt = record?.attachments?.[1];
    const extImgAtt = record?.attachments?.[2];
    const extPdfAtt = record?.attachments?.[3];
    if (!csvAtt || !bigAtt || !extImgAtt || !extPdfAtt) {
      throw new Error("Expected 4 attachments");
    }

    expect(csvAtt.kind).toBe("file");
    expect(bigAtt.kind).toBe("image");
    expect(extImgAtt).toMatchObject({ kind: "image", url: extImgUrl, name: "ext-shot.png" });
    expect(extPdfAtt).toMatchObject({ kind: "file", url: extPdfUrl, redactOnResolve: true });

    // Local file stream route sends Content-Disposition: attachment
    const resCsv = makeMockRes();
    await routeApprovalRequests(
      makeMockReq("GET", `/api/approvals/${req.approvalId}/attachments/${csvAtt.attachmentId}`),
      resCsv.res,
      ctx,
      "GET",
      new URL(`${MOCK_ORIGIN}/api/approvals/${req.approvalId}/attachments/${csvAtt.attachmentId}`),
    );
    await resCsv.waitForFinish();
    expect(resCsv.statusCode).toBe(200);
    expect(resCsv.headers["Content-Disposition"]).toContain("attachment");
    expect(resCsv.headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(resCsv.bodyBuffer.toString("utf8")).toBe("id,name\n1,alice\n");

    // External URL is not persisted locally and route returns 404
    const resExt = makeMockRes();
    await routeApprovalRequests(
      makeMockReq("GET", `/api/approvals/${req.approvalId}/attachments/${extImgAtt.attachmentId}`),
      resExt.res,
      ctx,
      "GET",
      new URL(
        `${MOCK_ORIGIN}/api/approvals/${req.approvalId}/attachments/${extImgAtt.attachmentId}`,
      ),
    );
    expect(resExt.statusCode).toBe(404);

    // Notification degrades local file & >2MB image to summary text and appends external URLs
    expect(h.emittedNotifications).toHaveLength(1);
    const notif = h.emittedNotifications[0];
    expect(notif?.attachments ?? []).toHaveLength(0);
    expect(notif?.body).toContain("export.csv");
    expect(notif?.body).toContain("large.png");
    expect(notif?.body).toContain(extImgUrl);
    expect(notif?.body).toContain(extPdfUrl);

    // Resolving redacts external url when redactOnResolve is true
    await h.manager.resolve({
      approvalId: req.approvalId,
      action: "ok",
      resolvedBy: "admin",
      actorType: "admin",
    });
    const after = h.manager.getById(req.approvalId);
    expect(after?.attachments?.[3]?.redacted).toBe(true);
    expect(after?.attachments?.[3]?.url).toBeUndefined();

    // Reject external url exceeding length limit or containing embedded credentials
    await expect(
      h.manager.requestApproval(
        {
          title: "Oversized URL",
          body: "body",
          actions: [{ id: "ok", label: "OK" }],
          attachments: [{ url: `https://files.example.invalid/${"x".repeat(2050)}` }],
        },
        { scriptId: "demo.url", runId: "run-files" },
      ),
    ).rejects.toThrow(/exceeds maximum length/i);

    await expect(
      h.manager.requestApproval(
        {
          title: "Credential URL",
          body: "body",
          actions: [{ id: "ok", label: "OK" }],
          attachments: [{ url: ["https", "user:pass@files.example.invalid/doc.pdf"].join("://") }],
        },
        { scriptId: "demo.url", runId: "run-files" },
      ),
    ).rejects.toThrow(/embedded credentials/i);

    // Long approval body (>240 chars) must still preserve degraded attachment summary in notification
    const longBody = "L".repeat(300);
    await h.manager.requestApproval(
      {
        title: "Long body with file",
        body: longBody,
        actions: [{ id: "ok", label: "OK" }],
        attachments: [{ url: extPdfUrl, name: "summary.pdf" }],
      },
      { scriptId: "demo.url", runId: "run-files-long" },
    );
    const lastNotif = h.emittedNotifications[h.emittedNotifications.length - 1];
    expect(lastNotif?.body).toContain("summary.pdf");
    expect(lastNotif?.body).toContain(extPdfUrl);

    h.manager.dispose();
    h.db.close();
  });
});
