import { createHash, createHmac } from "node:crypto";
import type {
  NotificationAttachment,
  NotificationChannelAdapter,
  NotificationChannelConfig,
  NotificationChannelType,
  NotificationEvent,
} from "@pilot/contracts";
import { DEFAULT_NOTIFICATION_ICON_URL } from "./defaults.js";

export { DEFAULT_NOTIFICATION_ICON_URL } from "./defaults.js";

/** 微信 / Webhook 单张图片二进制上限：2 MiB */
const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;
/** Telegram sendPhoto caption 最大字符长度 */
const TELEGRAM_MAX_CAPTION_LEN = 1024;

export interface NotificationAdapterOptions {
  fetchImpl?: typeof fetch;
}

interface ResolvedImageAttachment {
  name: string;
  mimeType: string;
  bytes?: Uint8Array;
  base64?: string;
  url?: string;
}

function asString(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Notification channel is missing required string field: ${fieldName}`);
  }
  return value.trim();
}

function resolveFirstImageAttachment(
  attachments?: readonly NotificationAttachment[],
): ResolvedImageAttachment | undefined {
  if (!attachments || attachments.length === 0) return undefined;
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
    if (bytes || url) {
      return {
        name: att.name || "screenshot.png",
        mimeType: att.mimeType,
        bytes,
        base64,
        url,
      };
    }
  }
  return undefined;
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

  constructor(options: NotificationAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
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
        : event.severity === "warn" || event.severity === "error"
          ? "active"
          : "passive";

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
    const image = resolveFirstImageAttachment(event.attachments);
    if (image?.url) {
      body.image = image.url;
    }

    await postJson(this.fetchImpl, url, body);
  }
}

export class FeishuNotificationAdapter implements NotificationChannelAdapter {
  readonly type = "feishu" as const;
  private readonly fetchImpl: typeof fetch;
  private readonly tokenCache = new Map<string, { token: string; expiresAt: number }>();

  constructor(options: NotificationAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  private async getTenantAccessToken(
    openApiBase: string,
    appId: string,
    appSecret: string,
  ): Promise<string> {
    const cacheKey = `${openApiBase}\0${appId}`;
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

    const image = resolveFirstImageAttachment(event.attachments);
    if (image?.bytes && appId && appSecret) {
      try {
        const token = await this.getTenantAccessToken(openApiBase, appId, appSecret);
        const imageKey = await this.uploadImage(openApiBase, token, image);
        const postPayload: Record<string, unknown> = {
          msg_type: "post",
          content: {
            post: {
              zh_cn: {
                title: `[${event.severity.toUpperCase()}] ${event.title}`,
                content: [
                  [{ tag: "text", text: event.body }],
                  [{ tag: "img", image_key: imageKey }],
                ],
              },
            },
          },
        };
        this.attachSignature(postPayload, secret);
        await postJson(this.fetchImpl, webhookUrl, postPayload);
        return;
      } catch {
        // 上传失败时自动降级为纯文本推送，确保核心告警不丢失
      }
    }

    const textLines = [`[${event.severity.toUpperCase()}] ${event.title}`, event.body];
    if (image?.url) {
      textLines.push(`截图: ${image.url}`);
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

  constructor(options: NotificationAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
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

    const image = resolveFirstImageAttachment(event.attachments);
    const mdText = image?.url
      ? `### [${event.severity.toUpperCase()}] ${event.title}\n\n${event.body}\n\n![${image.name}](${image.url})`
      : `### [${event.severity.toUpperCase()}] ${event.title}\n\n${event.body}`;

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

  constructor(options: NotificationAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async send(channel: NotificationChannelConfig, event: NotificationEvent): Promise<void> {
    const webhookUrl = asString(channel.config.webhookUrl, "webhookUrl");
    await postJson(this.fetchImpl, webhookUrl, {
      msgtype: "markdown",
      markdown: {
        content: `**${event.title}** (${event.severity})\n> ${event.body}`,
      },
    });

    const image = resolveFirstImageAttachment(event.attachments);
    if (image?.bytes && image.bytes.byteLength <= MAX_INLINE_IMAGE_BYTES) {
      const base64 = image.base64 ?? Buffer.from(image.bytes).toString("base64");
      const md5 = createHash("md5").update(image.bytes).digest("hex");
      try {
        await postJson(this.fetchImpl, webhookUrl, {
          msgtype: "image",
          image: { base64, md5 },
        });
      } catch {
        // 文本主告警已成功送达，图片追加失败不阻断整体状态
      }
    }
  }
}

export class TelegramNotificationAdapter implements NotificationChannelAdapter {
  readonly type = "telegram" as const;
  private readonly fetchImpl: typeof fetch;

  constructor(options: NotificationAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async send(channel: NotificationChannelConfig, event: NotificationEvent): Promise<void> {
    const botToken = asString(channel.config.botToken, "botToken");
    const chatId = asString(channel.config.chatId, "chatId");
    const apiBase =
      typeof channel.config.apiBase === "string" && channel.config.apiBase.trim()
        ? channel.config.apiBase.trim().replace(/\/+$/, "")
        : "https://api.telegram.org";

    const fullText = `[${event.severity.toUpperCase()}] ${event.title}\n\n${event.body}`;
    const image = resolveFirstImageAttachment(event.attachments);

    if (image?.bytes) {
      const fitsCaption = fullText.length <= TELEGRAM_MAX_CAPTION_LEN;
      const caption = fitsCaption
        ? fullText
        : `[${event.severity.toUpperCase()}] ${event.title}`.slice(0, TELEGRAM_MAX_CAPTION_LEN);

      if (!fitsCaption) {
        await postJson(this.fetchImpl, `${apiBase}/bot${botToken}/sendMessage`, {
          chat_id: chatId,
          text: fullText,
        });
      }

      try {
        const form = new FormData();
        form.append("chat_id", chatId);
        form.append("caption", caption);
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
      } catch {
        if (!fitsCaption) {
          // 完整文本消息已在前面发送成功
          return;
        }
        // sendPhoto 失败时自动降级为 sendMessage
      }
    } else if (image?.url) {
      const fitsCaption = fullText.length <= TELEGRAM_MAX_CAPTION_LEN;
      if (!fitsCaption) {
        await postJson(this.fetchImpl, `${apiBase}/bot${botToken}/sendMessage`, {
          chat_id: chatId,
          text: fullText,
        });
      }
      try {
        await postJson(this.fetchImpl, `${apiBase}/bot${botToken}/sendPhoto`, {
          chat_id: chatId,
          photo: image.url,
          caption: fitsCaption
            ? fullText
            : `[${event.severity.toUpperCase()}] ${event.title}`.slice(0, TELEGRAM_MAX_CAPTION_LEN),
        });
        return;
      } catch {
        if (!fitsCaption) return;
      }
    }

    await postJson(this.fetchImpl, `${apiBase}/bot${botToken}/sendMessage`, {
      chat_id: chatId,
      text: fullText,
    });
  }
}

export class WebhookNotificationAdapter implements NotificationChannelAdapter {
  readonly type = "webhook" as const;
  private readonly fetchImpl: typeof fetch;

  constructor(options: NotificationAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async send(channel: NotificationChannelConfig, event: NotificationEvent): Promise<void> {
    const url = asString(channel.config.url, "url");
    const customHeaders =
      channel.config.headers && typeof channel.config.headers === "object"
        ? (channel.config.headers as Record<string, string>)
        : {};
    const serializedEvent = event.attachments?.length
      ? {
          ...event,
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
              ...(att.url ? { url: att.url } : {}),
              ...(base64 ? { base64 } : {}),
            };
          }),
        }
      : event;
    await postJson(this.fetchImpl, url, serializedEvent, customHeaders);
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
  ];
  return new Map(list.map((adapter) => [adapter.type, adapter]));
}
