import { createHash, createHmac } from "node:crypto";
import type {
  AppLocale,
  NotificationAttachment,
  NotificationChannelAdapter,
  NotificationChannelConfig,
  NotificationChannelType,
  NotificationEvent,
} from "@pilot/contracts";
import type { WebPushRepository } from "@pilot/storage";
import { createMessageCatalog } from "../i18n.js";
import { resolveNotificationActionUrl, resolveVapidSubject } from "./deep-link.js";
import { DEFAULT_NOTIFICATION_ICON_URL } from "./defaults.js";
import { generateVapidKeyPair, sendWebPushNotification } from "./web-push.js";

export { DEFAULT_NOTIFICATION_ICON_URL } from "./defaults.js";

/** 微信 / Webhook 单张图片二进制上限：2 MiB */
const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;
/** Telegram sendPhoto caption 最大字符长度 */
const TELEGRAM_MAX_CAPTION_LEN = 1024;
/** Web Push 载荷正文最大字符数（保证整体远低于 4KB 协议上限） */
const WEB_PUSH_MAX_BODY_CHARS = 300;

const tAdapter = createMessageCatalog({
  "en-US": {
    "notify.adapter.screenshotLink": "Screenshot: {url}",
    "notify.adapter.openApproval": "Open in Pilotlight",
    "notify.adapter.imageCountHint": "[{count} image(s) attached]",
  },
  "zh-CN": {
    "notify.adapter.screenshotLink": "截图: {url}",
    "notify.adapter.openApproval": "前往控制台处理",
    "notify.adapter.imageCountHint": "[含 {count} 张图片]",
  },
});

const TELEGRAM_CALLBACK_PREFIX = "pl:apr:";
const TELEGRAM_MAX_CALLBACK_DATA_BYTES = 64;

function isPublicHttpsUrl(url?: string): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1") return false;
    return true;
  } catch {
    return false;
  }
}

export function buildTelegramApprovalReplyMarkup(
  event: NotificationEvent,
  fullUrl?: string,
  locale?: AppLocale,
  enableCallbacks = true,
):
  | { inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>> }
  | undefined {
  const approvalId =
    typeof event.pushData?.approvalId === "string" ? event.pushData.approvalId.trim() : "";
  if (!approvalId) return undefined;
  const hasFields = event.metadata?.hasFields === true;
  const rows: Array<Array<{ text: string; callback_data?: string; url?: string }>> = [];

  if (enableCallbacks && !hasFields && event.actions && event.actions.length > 0) {
    const actionButtons: Array<{ text: string; callback_data: string }> = [];
    for (const a of event.actions.slice(0, 3)) {
      const callbackData = `${TELEGRAM_CALLBACK_PREFIX}${approvalId}:${a.action}`;
      if (Buffer.byteLength(callbackData, "utf8") <= TELEGRAM_MAX_CALLBACK_DATA_BYTES) {
        actionButtons.push({ text: a.title, callback_data: callbackData });
      }
    }
    if (actionButtons.length > 0) {
      rows.push(actionButtons);
    }
  }

  if (isPublicHttpsUrl(fullUrl)) {
    rows.push([{ text: tAdapter(locale, "notify.adapter.openApproval"), url: fullUrl }]);
  }

  return rows.length > 0 ? { inline_keyboard: rows } : undefined;
}

function feishuHeaderTemplate(severity?: string): string {
  switch (severity) {
    case "critical":
    case "error":
      return "red";
    case "warn":
      return "orange";
    default:
      return "blue";
  }
}

export function buildFeishuApprovalCard(input: {
  title: string;
  body: string;
  severity?: string;
  approvalId: string;
  actions: Array<{ action: string; title: string; style?: "primary" | "default" | "danger" }>;
  fullUrl?: string;
  locale?: AppLocale;
  images?: Array<{ imageKey: string; alt?: string }>;
}): Record<string, unknown> {
  const buttons: Array<Record<string, unknown>> = input.actions.slice(0, 3).map((a) => ({
    tag: "button",
    text: { tag: "plain_text", content: a.title },
    type: a.style === "primary" ? "primary" : a.style === "danger" ? "danger" : "default",
    value: {
      pilot: "approval",
      approvalId: input.approvalId,
      action: a.action,
    },
  }));
  if (input.fullUrl) {
    buttons.push({
      tag: "button",
      text: { tag: "plain_text", content: tAdapter(input.locale, "notify.adapter.openApproval") },
      type: "default",
      multi_url: {
        url: input.fullUrl,
        pc_url: input.fullUrl,
        android_url: input.fullUrl,
        ios_url: input.fullUrl,
      },
    });
  }
  const elements: Array<Record<string, unknown>> = [
    {
      tag: "div",
      text: { tag: "lark_md", content: input.body || input.title },
    },
  ];
  for (const img of input.images ?? []) {
    elements.push({
      tag: "img",
      img_key: img.imageKey,
      mode: "fit_horizontal",
      alt: { tag: "plain_text", content: img.alt || input.title },
    });
  }
  elements.push({
    tag: "action",
    actions: buttons,
  });
  return {
    config: { wide_screen_mode: true },
    header: {
      title: { tag: "plain_text", content: input.title },
      template: feishuHeaderTemplate(input.severity),
    },
    elements,
  };
}

export function buildFeishuResolvedCard(input: {
  title: string;
  body?: string;
  statusText: string;
  template?: "green" | "grey" | "red";
}): Record<string, unknown> {
  const elements: Array<Record<string, unknown>> = [];
  if (input.body) {
    elements.push({
      tag: "div",
      text: { tag: "lark_md", content: input.body },
    });
  }
  elements.push({
    tag: "note",
    elements: [{ tag: "plain_text", content: input.statusText }],
  });
  return {
    config: { wide_screen_mode: true },
    header: {
      title: { tag: "plain_text", content: input.title },
      template: input.template ?? "green",
    },
    elements,
  };
}

export interface NotificationAdapterOptions {
  fetchImpl?: typeof fetch;
  webPushRepo?: WebPushRepository;
  getPublicBaseUrl?: () => string | undefined;
  getLocale?: () => AppLocale;
}

interface ResolvedImageAttachment {
  name: string;
  mimeType: string;
  bytes?: Uint8Array;
  base64?: string;
  url?: string;
  caption?: string;
}

function asString(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Notification channel is missing required string field: ${fieldName}`);
  }
  return value.trim();
}

function appendActionLinkIfMissing(body: string, fullUrl?: string): string {
  if (!fullUrl) return body;
  if (body.includes(fullUrl)) return body;
  return `${body}\n${fullUrl}`;
}

function resolveAllImageAttachments(
  attachments?: readonly NotificationAttachment[],
): ResolvedImageAttachment[] {
  if (!attachments || attachments.length === 0) return [];
  const out: ResolvedImageAttachment[] = [];
  for (const att of attachments) {
    if (
      !att ||
      typeof att.mimeType !== "string" ||
      !att.mimeType.toLowerCase().startsWith("image/")
    ) {
      continue;
    }
    let bytes = att.bytes;
    let base64 = att.base64;
    if (!bytes && typeof base64 === "string" && base64.length > 0) {
      try {
        bytes = Buffer.from(base64, "base64");
      } catch {
        bytes = undefined;
      }
    }
    if (bytes && !base64 && bytes.byteLength <= MAX_INLINE_IMAGE_BYTES) {
      base64 = Buffer.from(bytes).toString("base64");
    }
    const url = typeof att.url === "string" && att.url.trim() ? att.url.trim() : undefined;
    const caption =
      typeof att.caption === "string" && att.caption.trim() ? att.caption.trim() : undefined;
    if (bytes || url) {
      out.push({
        name: att.name || "screenshot.png",
        mimeType: att.mimeType,
        bytes,
        base64,
        url,
        ...(caption ? { caption } : {}),
      });
    }
  }
  return out;
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs = 10_000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function postJson(
  fetchImpl: typeof fetch,
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
  timeoutMs = 8_000,
): Promise<void> {
  const res = await fetchWithTimeout(
    fetchImpl,
    url,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        ...headers,
      },
      body: JSON.stringify(body),
    },
    timeoutMs,
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
}

export class BarkNotificationAdapter implements NotificationChannelAdapter {
  readonly type = "bark" as const;
  private readonly fetchImpl: typeof fetch;
  private readonly getPublicBaseUrl?: () => string | undefined;
  private readonly getLocale?: () => AppLocale;

  constructor(options: NotificationAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.getPublicBaseUrl = options.getPublicBaseUrl;
    this.getLocale = options.getLocale;
  }

  async send(channel: NotificationChannelConfig, event: NotificationEvent): Promise<void> {
    const cfg = channel.config;
    let url = typeof cfg.endpoint === "string" ? cfg.endpoint.trim() : "";
    if (!url) {
      const rawServerUrl =
        typeof cfg.serverUrl === "string" && cfg.serverUrl.trim()
          ? cfg.serverUrl.trim().replace(/\/+$/, "")
          : "https://api.day.app";
      const rawKey = typeof cfg.deviceKey === "string" ? cfg.deviceKey.trim() : "";
      if (rawKey) {
        url = `${rawServerUrl}/${rawKey}`;
      } else {
        let hasPathKey = false;
        try {
          const parsed = new URL(rawServerUrl);
          hasPathKey = parsed.pathname.replace(/^\/+|\/+$/g, "").length > 0;
        } catch {
          hasPathKey = false;
        }
        if (hasPathKey) {
          url = rawServerUrl;
        } else {
          const deviceKey = asString(cfg.deviceKey, "deviceKey");
          url = `${rawServerUrl}/${deviceKey}`;
        }
      }
    }

    const level =
      event.severity === "critical"
        ? "timeSensitive"
        : event.severity === "warn" || event.severity === "error" || event.bypassRules
          ? "active"
          : "passive";

    const { fullUrl } = resolveNotificationActionUrl(event, this.getPublicBaseUrl?.());

    const body: Record<string, unknown> = {
      title: event.title,
      body: event.body,
      group: typeof cfg.group === "string" && cfg.group ? cfg.group : "Pilotlight",
      level,
    };
    if (typeof cfg.sound === "string" && cfg.sound.trim()) {
      body.sound = cfg.sound.trim();
    }
    const icon =
      typeof cfg.icon === "string" && cfg.icon.trim()
        ? cfg.icon.trim()
        : DEFAULT_NOTIFICATION_ICON_URL;
    if (icon) {
      body.icon = icon;
    }
    if (fullUrl) {
      body.url = fullUrl;
    }
    const images = resolveAllImageAttachments(event.attachments);
    const image = images[0];
    if (image?.url) {
      body.image = image.url;
    } else if (images.length > 0) {
      const hint = tAdapter(this.getLocale?.(), "notify.adapter.imageCountHint", {
        count: images.length,
      });
      body.body = `${String(body.body ?? "").trim()}\n${hint}`.trim();
    }

    await postJson(this.fetchImpl, url, body);
  }
}

export class FeishuNotificationAdapter implements NotificationChannelAdapter {
  readonly type = "feishu" as const;
  private readonly fetchImpl: typeof fetch;
  private readonly getPublicBaseUrl?: () => string | undefined;
  private readonly getLocale?: () => AppLocale;
  private readonly tokenCache = new Map<string, { token: string; expiresAt: number }>();

  constructor(options: NotificationAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.getPublicBaseUrl = options.getPublicBaseUrl;
    this.getLocale = options.getLocale;
  }

  private async getTenantAccessToken(
    openApiBase: string,
    appId: string,
    appSecret: string,
  ): Promise<string> {
    const secretDigest = createHash("sha256").update(appSecret, "utf8").digest("hex").slice(0, 16);
    const cacheKey = `${openApiBase}\0${appId}\0${secretDigest}`;
    const cached = this.tokenCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now() + 60_000) {
      return cached.token;
    }
    const res = await fetchWithTimeout(
      this.fetchImpl,
      `${openApiBase}/open-apis/auth/v3/tenant_access_token/internal`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
      },
      10_000,
    );
    if (!res.ok) {
      throw new Error(`Feishu token HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      code?: number;
      tenant_access_token?: string;
      expire?: number;
    };
    if (!data.tenant_access_token) {
      throw new Error(
        `Feishu token response missing tenant_access_token (code=${data.code ?? "?"})`,
      );
    }
    const ttlMs = Math.max(120, Number(data.expire ?? 7200)) * 1000;
    this.tokenCache.set(cacheKey, {
      token: data.tenant_access_token,
      expiresAt: Date.now() + ttlMs,
    });
    return data.tenant_access_token;
  }

  private async uploadImage(
    openApiBase: string,
    token: string,
    image: ResolvedImageAttachment,
  ): Promise<string> {
    if (!image.bytes) {
      throw new Error("Missing image bytes for Feishu upload");
    }
    const form = new FormData();
    form.append("image_type", "message");
    const blob = new Blob([Uint8Array.from(image.bytes)], { type: image.mimeType });
    form.append("image", blob, image.name);
    const res = await fetchWithTimeout(
      this.fetchImpl,
      `${openApiBase}/open-apis/im/v1/images`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        body: form,
      },
      15_000,
    );
    if (!res.ok) {
      throw new Error(`Feishu image upload HTTP ${res.status}`);
    }
    const json = (await res.json()) as { code?: number; data?: { image_key?: string } };
    const imageKey = json.data?.image_key;
    if (!imageKey) {
      throw new Error(`Feishu image upload missing image_key (code=${json.code ?? "?"})`);
    }
    return imageKey;
  }

  private attachSignature(payload: Record<string, unknown>, secret?: string): void {
    if (!secret) return;
    const timestamp = String(Math.floor(Date.now() / 1000));
    const sign = createHmac("sha256", `${timestamp}\n${secret}`).digest("base64");
    payload.timestamp = timestamp;
    payload.sign = sign;
  }

  async send(channel: NotificationChannelConfig, event: NotificationEvent): Promise<void> {
    const webhookUrl = asString(channel.config.webhookUrl, "webhookUrl");
    const secret =
      typeof channel.config.secret === "string" ? channel.config.secret.trim() : undefined;
    const appId =
      typeof channel.config.appId === "string" ? channel.config.appId.trim() : undefined;
    const appSecret =
      typeof channel.config.appSecret === "string" ? channel.config.appSecret.trim() : undefined;
    const openApiBase =
      typeof channel.config.openApiBase === "string" && channel.config.openApiBase.trim()
        ? channel.config.openApiBase.trim().replace(/\/+$/, "")
        : "https://open.feishu.cn";

    const verificationToken =
      typeof channel.config.verificationToken === "string"
        ? channel.config.verificationToken.trim()
        : undefined;
    const { fullUrl } = resolveNotificationActionUrl(event, this.getPublicBaseUrl?.());
    const approvalId =
      typeof event.pushData?.approvalId === "string" ? event.pushData.approvalId.trim() : "";
    const hasFields = event.metadata?.hasFields === true;
    const images = resolveAllImageAttachments(event.attachments);
    const uploadableImages = images.filter((img) => Boolean(img.bytes));
    let uploadedImages: Array<{ imageKey: string; alt?: string }> = [];
    if (uploadableImages.length > 0 && appId && appSecret) {
      try {
        const token = await this.getTenantAccessToken(openApiBase, appId, appSecret);
        const keys: Array<{ imageKey: string; alt?: string }> = [];
        for (const img of uploadableImages) {
          try {
            const imageKey = await this.uploadImage(openApiBase, token, img);
            keys.push({ imageKey, alt: img.caption || img.name });
          } catch {
            // 单张图片上传失败不阻断其他图片或主消息
          }
        }
        uploadedImages = keys;
      } catch {
        // 获取 token 失败时降级为纯文本/无图卡片
      }
    }

    if (
      approvalId &&
      !hasFields &&
      verificationToken &&
      event.actions &&
      event.actions.length > 0
    ) {
      try {
        const cardPayload: Record<string, unknown> = {
          msg_type: "interactive",
          card: buildFeishuApprovalCard({
            title: event.title,
            body: event.body,
            severity: event.severity,
            approvalId,
            actions: event.actions,
            fullUrl,
            locale: this.getLocale?.(),
            ...(uploadedImages.length > 0 ? { images: uploadedImages } : {}),
          }),
        };
        this.attachSignature(cardPayload, secret);
        await postJson(this.fetchImpl, webhookUrl, cardPayload);
        return;
      } catch {
        // 交互卡片发送失败时自动降级为标准消息，确保审批通知不丢失
      }
    }

    const bodyText = appendActionLinkIfMissing(event.body, fullUrl);
    const image = images[0];
    if (uploadedImages.length > 0) {
      try {
        const postPayload: Record<string, unknown> = {
          msg_type: "post",
          content: {
            post: {
              zh_cn: {
                title: `[${event.severity.toUpperCase()}] ${event.title}`,
                content: [
                  [{ tag: "text", text: bodyText }],
                  ...uploadedImages.map((img) => [{ tag: "img", image_key: img.imageKey }]),
                ],
              },
            },
          },
        };
        this.attachSignature(postPayload, secret);
        await postJson(this.fetchImpl, webhookUrl, postPayload);
        return;
      } catch {
        // 富文本发送失败时自动降级为纯文本推送，确保核心告警不丢失
      }
    }

    const textLines = [`[${event.severity.toUpperCase()}] ${event.title}`, bodyText];
    if (image?.url) {
      textLines.push(
        tAdapter(this.getLocale?.(), "notify.adapter.screenshotLink", { url: image.url }),
      );
    } else if (images.length > 0) {
      textLines.push(
        tAdapter(this.getLocale?.(), "notify.adapter.imageCountHint", { count: images.length }),
      );
    }
    const payload: Record<string, unknown> = {
      msg_type: "text",
      content: {
        text: textLines.join("\n"),
      },
    };
    this.attachSignature(payload, secret);

    await postJson(this.fetchImpl, webhookUrl, payload);
  }
}

export class DingTalkNotificationAdapter implements NotificationChannelAdapter {
  readonly type = "dingtalk" as const;
  private readonly fetchImpl: typeof fetch;
  private readonly getPublicBaseUrl?: () => string | undefined;
  private readonly getLocale?: () => AppLocale;

  constructor(options: NotificationAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.getPublicBaseUrl = options.getPublicBaseUrl;
    this.getLocale = options.getLocale;
  }

  async send(channel: NotificationChannelConfig, event: NotificationEvent): Promise<void> {
    let webhookUrl = asString(channel.config.webhookUrl, "webhookUrl");
    const secret =
      typeof channel.config.secret === "string" ? channel.config.secret.trim() : undefined;

    if (secret) {
      const timestamp = Date.now();
      const stringToSign = `${timestamp}\n${secret}`;
      const sign = encodeURIComponent(
        createHmac("sha256", secret).update(stringToSign).digest("base64"),
      );
      const sep = webhookUrl.includes("?") ? "&" : "?";
      webhookUrl = `${webhookUrl}${sep}timestamp=${timestamp}&sign=${sign}`;
    }

    const { fullUrl } = resolveNotificationActionUrl(event, this.getPublicBaseUrl?.());
    const bodyText = appendActionLinkIfMissing(event.body, fullUrl);
    const images = resolveAllImageAttachments(event.attachments);
    const image = images[0];
    const imageSuffix = image?.url
      ? `\n\n![${image.name}](${image.url})`
      : images.length > 0
        ? `\n\n${tAdapter(this.getLocale?.(), "notify.adapter.imageCountHint", { count: images.length })}`
        : "";
    const mdText = `### [${event.severity.toUpperCase()}] ${event.title}\n\n${bodyText}${imageSuffix}`;

    await postJson(this.fetchImpl, webhookUrl, {
      msgtype: "markdown",
      markdown: {
        title: event.title,
        text: mdText,
      },
    });
  }
}

export class WeComNotificationAdapter implements NotificationChannelAdapter {
  readonly type = "wecom" as const;
  private readonly fetchImpl: typeof fetch;
  private readonly getPublicBaseUrl?: () => string | undefined;
  private readonly getLocale?: () => AppLocale;

  constructor(options: NotificationAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.getPublicBaseUrl = options.getPublicBaseUrl;
    this.getLocale = options.getLocale;
  }

  async send(channel: NotificationChannelConfig, event: NotificationEvent): Promise<void> {
    const webhookUrl = asString(channel.config.webhookUrl, "webhookUrl");
    const { fullUrl } = resolveNotificationActionUrl(event, this.getPublicBaseUrl?.());
    const isApproval = Boolean(event.pushData?.approvalId);
    const bodyText =
      isApproval && fullUrl
        ? `${event.body}\n[${tAdapter(this.getLocale?.(), "notify.adapter.openApproval")}](${fullUrl})`
        : appendActionLinkIfMissing(event.body, fullUrl);
    await postJson(this.fetchImpl, webhookUrl, {
      msgtype: "markdown",
      markdown: {
        content: `**${event.title}** (${event.severity})\n> ${bodyText}`,
      },
    });

    const images = resolveAllImageAttachments(event.attachments);
    for (const image of images) {
      if (image.bytes && image.bytes.byteLength <= MAX_INLINE_IMAGE_BYTES) {
        const base64 = image.base64 ?? Buffer.from(image.bytes).toString("base64");
        const md5 = createHash("md5").update(image.bytes).digest("hex");
        try {
          await postJson(this.fetchImpl, webhookUrl, {
            msgtype: "image",
            image: { base64, md5 },
          });
        } catch {
          // 文本主告警已成功送达，单张图片追加失败不阻断其余图片与整体状态
        }
      }
    }
  }
}

export class TelegramNotificationAdapter implements NotificationChannelAdapter {
  readonly type = "telegram" as const;
  private readonly fetchImpl: typeof fetch;
  private readonly getPublicBaseUrl?: () => string | undefined;
  private readonly getLocale?: () => AppLocale;

  constructor(options: NotificationAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.getPublicBaseUrl = options.getPublicBaseUrl;
    this.getLocale = options.getLocale;
  }

  private async sendTelegramPhoto(
    apiBase: string,
    botToken: string,
    chatId: string,
    image: ResolvedImageAttachment,
    caption: string,
    replyMarkup?: Record<string, unknown>,
  ): Promise<void> {
    if (image.bytes) {
      const form = new FormData();
      form.append("chat_id", chatId);
      if (caption) {
        form.append("caption", caption.slice(0, TELEGRAM_MAX_CAPTION_LEN));
      }
      if (replyMarkup) {
        form.append("reply_markup", JSON.stringify(replyMarkup));
      }
      const blob = new Blob([Uint8Array.from(image.bytes)], { type: image.mimeType });
      form.append("photo", blob, image.name);
      const res = await fetchWithTimeout(
        this.fetchImpl,
        `${apiBase}/bot${botToken}/sendPhoto`,
        { method: "POST", body: form },
        15_000,
      );
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
      }
      return;
    }
    if (image.url) {
      await postJson(this.fetchImpl, `${apiBase}/bot${botToken}/sendPhoto`, {
        chat_id: chatId,
        photo: image.url,
        ...(caption ? { caption: caption.slice(0, TELEGRAM_MAX_CAPTION_LEN) } : {}),
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
    }
  }

  async send(channel: NotificationChannelConfig, event: NotificationEvent): Promise<void> {
    const botToken = asString(channel.config.botToken, "botToken");
    const chatId = asString(channel.config.chatId, "chatId");
    const apiBase =
      typeof channel.config.apiBase === "string" && channel.config.apiBase.trim()
        ? channel.config.apiBase.trim().replace(/\/+$/, "")
        : "https://api.telegram.org";

    const webhookSecret =
      typeof channel.config.webhookSecret === "string" ? channel.config.webhookSecret.trim() : "";
    const { fullUrl } = resolveNotificationActionUrl(event, this.getPublicBaseUrl?.());
    const replyMarkup = buildTelegramApprovalReplyMarkup(
      event,
      fullUrl,
      this.getLocale?.(),
      Boolean(webhookSecret),
    );
    const bodyText = appendActionLinkIfMissing(event.body, fullUrl);
    const fullText = `[${event.severity.toUpperCase()}] ${event.title}\n\n${bodyText}`;
    const images = resolveAllImageAttachments(event.attachments);
    const primaryImage = images[0];

    if (primaryImage && (primaryImage.bytes || primaryImage.url)) {
      const basePrimaryText =
        primaryImage.caption && !fullText.includes(primaryImage.caption)
          ? `${fullText}\n${primaryImage.caption}`
          : fullText;
      const fitsCaption = basePrimaryText.length <= TELEGRAM_MAX_CAPTION_LEN;
      const primaryCaption = fitsCaption
        ? basePrimaryText
        : (primaryImage.caption
            ? `[${event.severity.toUpperCase()}] ${event.title}\n${primaryImage.caption}`
            : `[${event.severity.toUpperCase()}] ${event.title}`
          ).slice(0, TELEGRAM_MAX_CAPTION_LEN);

      if (!fitsCaption) {
        await postJson(this.fetchImpl, `${apiBase}/bot${botToken}/sendMessage`, {
          chat_id: chatId,
          text: fullText,
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        });
      }

      try {
        await this.sendTelegramPhoto(
          apiBase,
          botToken,
          chatId,
          primaryImage,
          primaryCaption,
          fitsCaption ? replyMarkup : undefined,
        );
        // 追加发送其余图片（第 2..N 张），单张失败不阻断整体投递
        for (const extra of images.slice(1)) {
          if (!extra.bytes && !extra.url) continue;
          try {
            await this.sendTelegramPhoto(
              apiBase,
              botToken,
              chatId,
              extra,
              extra.caption || extra.name,
            );
          } catch {
            // ignore secondary image failure
          }
        }
        return;
      } catch {
        if (!fitsCaption) {
          // 完整文本消息已在前面发送成功
          return;
        }
        // sendPhoto 失败时自动降级为 sendMessage
      }
    }

    await postJson(this.fetchImpl, `${apiBase}/bot${botToken}/sendMessage`, {
      chat_id: chatId,
      text: fullText,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
  }
}

export class WebhookNotificationAdapter implements NotificationChannelAdapter {
  readonly type = "webhook" as const;
  private readonly fetchImpl: typeof fetch;
  private readonly getPublicBaseUrl?: () => string | undefined;

  constructor(options: NotificationAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.getPublicBaseUrl = options.getPublicBaseUrl;
  }

  async send(channel: NotificationChannelConfig, event: NotificationEvent): Promise<void> {
    const url = asString(channel.config.url, "url");
    const customHeaders =
      channel.config.headers && typeof channel.config.headers === "object"
        ? (channel.config.headers as Record<string, string>)
        : {};
    const { hashPath, fullUrl } = resolveNotificationActionUrl(event, this.getPublicBaseUrl?.());
    // Strip Web Push private payload (e.g. one-time approval tokens) and internal routing flags
    // so secrets are never leaked to external Webhook endpoints.
    const { pushData: _pushData, bypassRules: _bypassRules, ...publicEvent } = event;
    const enrichedEvent = {
      ...publicEvent,
      ...(fullUrl ? { actionUrl: fullUrl } : hashPath ? { actionUrl: hashPath } : {}),
    };
    const serializedEvent = event.attachments?.length
      ? {
          ...enrichedEvent,
          attachments: event.attachments.map((att) => {
            const sizeBytes = att.sizeBytes ?? att.bytes?.byteLength;
            const base64 =
              att.base64 ??
              (att.bytes && att.bytes.byteLength <= MAX_INLINE_IMAGE_BYTES
                ? Buffer.from(att.bytes).toString("base64")
                : undefined);
            return {
              name: att.name,
              mimeType: att.mimeType,
              ...(sizeBytes !== undefined ? { sizeBytes } : {}),
              ...(att.caption ? { caption: att.caption } : {}),
              ...(att.url ? { url: att.url } : {}),
              ...(base64 ? { base64 } : {}),
            };
          }),
        }
      : enrichedEvent;
    await postJson(this.fetchImpl, url, serializedEvent, customHeaders);
  }
}

function truncateWebPushText(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars)}…`;
}

export class WebPushNotificationAdapter implements NotificationChannelAdapter {
  readonly type = "web_push" as const;
  private readonly fetchImpl: typeof fetch;
  private readonly webPushRepo?: WebPushRepository;
  private readonly getPublicBaseUrl?: () => string | undefined;
  private readonly getLocale?: () => AppLocale;

  constructor(options: NotificationAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.webPushRepo = options.webPushRepo;
    this.getPublicBaseUrl = options.getPublicBaseUrl;
    this.getLocale = options.getLocale;
  }

  async send(channel: NotificationChannelConfig, event: NotificationEvent): Promise<void> {
    if (!this.webPushRepo) {
      throw new Error("Web Push repository is not configured");
    }
    const allSubs = this.webPushRepo.listSubscriptions();
    const filterIds = Array.isArray(channel.config.subscriptionIds)
      ? new Set(
          channel.config.subscriptionIds.filter((x): x is string => typeof x === "string" && !!x),
        )
      : undefined;
    const targets =
      filterIds && filterIds.size > 0
        ? allSubs.filter((s) => filterIds.has(s.subscriptionId))
        : allSubs;
    if (targets.length === 0) {
      throw new Error("No subscribed browser/PWA devices for Web Push");
    }

    const subject = resolveVapidSubject(this.getPublicBaseUrl?.());
    const vapid = this.webPushRepo.getOrCreateVapidKeys(generateVapidKeyPair, subject);
    const { hashPath, fullUrl, isExternal } = resolveNotificationActionUrl(
      event,
      this.getPublicBaseUrl?.(),
    );
    const targetUrl = (isExternal ? fullUrl : undefined) ?? hashPath ?? "/#/dashboard";

    const imageCount = resolveAllImageAttachments(event.attachments).length;
    const imageHint =
      imageCount > 0
        ? tAdapter(this.getLocale?.(), "notify.adapter.imageCountHint", { count: imageCount })
        : "";
    const rawBody = imageHint ? `${event.body.trim()}\n${imageHint}`.trim() : event.body;
    const payload = JSON.stringify({
      title: truncateWebPushText(event.title, 120),
      body: truncateWebPushText(rawBody, WEB_PUSH_MAX_BODY_CHARS),
      severity: event.severity,
      url: targetUrl,
      tag: event.dedupKey || event.runId || `pilot-${event.ts}`,
      ...(event.runId ? { runId: event.runId } : {}),
      ...(event.actions && event.actions.length > 0
        ? {
            actions: event.actions.slice(0, 3).map((a) => ({
              action: a.action,
              title: truncateWebPushText(a.title, 32),
            })),
            requireInteraction: true,
          }
        : {}),
      ...(event.pushData ? { data: event.pushData } : {}),
      ts: event.ts,
    });

    const urgency =
      event.severity === "critical" || event.severity === "error"
        ? "high"
        : event.severity === "warn"
          ? "normal"
          : "low";

    let delivered = 0;
    const errors: string[] = [];
    await Promise.all(
      targets.map(async (sub) => {
        const res = await sendWebPushNotification({
          endpoint: sub.endpoint,
          p256dh: sub.p256dh,
          auth: sub.auth,
          payload,
          vapidPublicKey: vapid.publicKey,
          vapidPrivateKey: vapid.privateKey,
          vapidSubject: subject,
          urgency,
          fetchImpl: this.fetchImpl,
        });
        if (res.ok) {
          delivered += 1;
          this.webPushRepo?.touchLastUsed(sub.subscriptionId);
        } else {
          if (res.gone) {
            this.webPushRepo?.deleteSubscription(sub.subscriptionId);
          }
          errors.push(`${sub.label || sub.subscriptionId}: ${res.error ?? "failed"}`);
        }
      }),
    );

    if (delivered === 0) {
      throw new Error(`Web Push delivery failed: ${errors.join("; ").slice(0, 300)}`);
    }
  }
}

export function createDefaultNotificationAdapters(
  options: NotificationAdapterOptions = {},
): Map<NotificationChannelType, NotificationChannelAdapter> {
  const list: NotificationChannelAdapter[] = [
    new BarkNotificationAdapter(options),
    new FeishuNotificationAdapter(options),
    new DingTalkNotificationAdapter(options),
    new WeComNotificationAdapter(options),
    new TelegramNotificationAdapter(options),
    new WebhookNotificationAdapter(options),
    new WebPushNotificationAdapter(options),
  ];
  return new Map(list.map((adapter) => [adapter.type, adapter]));
}
