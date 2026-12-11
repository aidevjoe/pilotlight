import { createHmac } from "node:crypto";
import type {
  NotificationChannelAdapter,
  NotificationChannelConfig,
  NotificationChannelType,
  NotificationEvent,
} from "@pilot/contracts";
import { DEFAULT_NOTIFICATION_ICON_URL } from "./defaults.js";

export { DEFAULT_NOTIFICATION_ICON_URL } from "./defaults.js";

function asString(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Notification channel is missing required string field: ${fieldName}`);
  }
  return value.trim();
}

async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
  timeoutMs = 8_000,
): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        ...headers,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

export class BarkNotificationAdapter implements NotificationChannelAdapter {
  readonly type = "bark" as const;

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
        // 用户常直接把含 deviceKey 的完整地址（如 https://api.day.app/xxxxx）填在推送地址中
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

    await postJson(url, body);
  }
}

export class FeishuNotificationAdapter implements NotificationChannelAdapter {
  readonly type = "feishu" as const;

  async send(channel: NotificationChannelConfig, event: NotificationEvent): Promise<void> {
    const webhookUrl = asString(channel.config.webhookUrl, "webhookUrl");
    const secret =
      typeof channel.config.secret === "string" ? channel.config.secret.trim() : undefined;

    const payload: Record<string, unknown> = {
      msg_type: "text",
      content: {
        text: `[${event.severity.toUpperCase()}] ${event.title}\n${event.body}`,
      },
    };

    if (secret) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const sign = createHmac("sha256", `${timestamp}\n${secret}`).digest("base64");
      payload.timestamp = timestamp;
      payload.sign = sign;
    }

    await postJson(webhookUrl, payload);
  }
}

export class DingTalkNotificationAdapter implements NotificationChannelAdapter {
  readonly type = "dingtalk" as const;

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

    await postJson(webhookUrl, {
      msgtype: "markdown",
      markdown: {
        title: event.title,
        text: `### [${event.severity.toUpperCase()}] ${event.title}\n\n${event.body}`,
      },
    });
  }
}

export class WeComNotificationAdapter implements NotificationChannelAdapter {
  readonly type = "wecom" as const;

  async send(channel: NotificationChannelConfig, event: NotificationEvent): Promise<void> {
    const webhookUrl = asString(channel.config.webhookUrl, "webhookUrl");
    await postJson(webhookUrl, {
      msgtype: "markdown",
      markdown: {
        content: `**${event.title}** (${event.severity})\n> ${event.body}`,
      },
    });
  }
}

export class TelegramNotificationAdapter implements NotificationChannelAdapter {
  readonly type = "telegram" as const;

  async send(channel: NotificationChannelConfig, event: NotificationEvent): Promise<void> {
    const botToken = asString(channel.config.botToken, "botToken");
    const chatId = asString(channel.config.chatId, "chatId");
    const apiBase =
      typeof channel.config.apiBase === "string" && channel.config.apiBase.trim()
        ? channel.config.apiBase.trim().replace(/\/+$/, "")
        : "https://api.telegram.org";

    await postJson(`${apiBase}/bot${botToken}/sendMessage`, {
      chat_id: chatId,
      text: `[${event.severity.toUpperCase()}] ${event.title}\n\n${event.body}`,
    });
  }
}

export class WebhookNotificationAdapter implements NotificationChannelAdapter {
  readonly type = "webhook" as const;

  async send(channel: NotificationChannelConfig, event: NotificationEvent): Promise<void> {
    const url = asString(channel.config.url, "url");
    const customHeaders =
      channel.config.headers && typeof channel.config.headers === "object"
        ? (channel.config.headers as Record<string, string>)
        : {};
    await postJson(url, event, customHeaders);
  }
}

export function createDefaultNotificationAdapters(): Map<
  NotificationChannelType,
  NotificationChannelAdapter
> {
  const list: NotificationChannelAdapter[] = [
    new BarkNotificationAdapter(),
    new FeishuNotificationAdapter(),
    new DingTalkNotificationAdapter(),
    new WeComNotificationAdapter(),
    new TelegramNotificationAdapter(),
    new WebhookNotificationAdapter(),
  ];
  return new Map(list.map((adapter) => [adapter.type, adapter]));
}
