import type { IncomingMessage, ServerResponse } from "node:http";
import { type NotificationChannelConfig, ValidationError } from "@pilot/contracts";
import type { ControlPlaneContext } from "../context.js";
import {
  assertOptionalBooleanField,
  assertOptionalPlainObject,
  assertSafeOutboundHttpUrl,
  assertStringField,
  readJsonBody,
  safeDecodeURIComponent,
  sendJson,
} from "../http-utils.js";

const SECRET_CONFIG_KEYS: ReadonlyArray<{ key: string; flag: string }> = [
  { key: "secret", flag: "hasSecret" },
  { key: "botToken", flag: "hasBotToken" },
  { key: "deviceKey", flag: "hasDeviceKey" },
];

/** 脱敏渠道配置中的敏感凭据，只返回 hasSecret/hasBotToken/hasDeviceKey 标记。 */
function toChannelPublicView(ch: NotificationChannelConfig): NotificationChannelConfig {
  const raw = ch.config ?? {};
  const next: Record<string, unknown> = { ...raw };
  for (const { key, flag } of SECRET_CONFIG_KEYS) {
    const val = raw[key];
    if (typeof val === "string" && val.trim().length > 0) {
      Reflect.deleteProperty(next, key);
      next[flag] = true;
    } else {
      Reflect.deleteProperty(next, key);
      next[flag] = false;
    }
  }
  return { ...ch, config: next };
}

/** 更新已有渠道时，若请求未提供敏感字段，则保留数据库中已保存的原凭据。 */
function mergePreservedSecrets(
  incoming: Record<string, unknown>,
  existing?: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...incoming };
  for (const { key, flag } of SECRET_CONFIG_KEYS) {
    Reflect.deleteProperty(merged, flag);
    const val = merged[key];
    const hasIncoming = typeof val === "string" && val.trim().length > 0;
    if (!hasIncoming && existing && typeof existing[key] === "string" && existing[key].trim()) {
      merged[key] = existing[key];
    }
  }
  return merged;
}

export async function routeNotificationRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/api/notifications/channels") {
    sendJson(res, 200, {
      items: ctx.notificationRepo.listChannels().map(toChannelPublicView),
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/notifications/channels") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const type = body.type;
    if (typeof type !== "string" || !type.trim()) {
      throw new ValidationError("Notification channel is missing required field: type");
    }
    const channelId = assertStringField(body.channelId, "channelId", 128);
    const prev = ctx.notificationRepo.listChannels().find((c) => c.channelId === channelId);
    const incomingConfig = assertOptionalPlainObject(body.config, "config") ?? {};
    const mergedConfig = mergePreservedSecrets(incomingConfig, prev?.config);
    for (const urlField of ["webhookUrl", "url", "serverUrl", "apiBaseUrl"]) {
      const raw = mergedConfig[urlField];
      if (typeof raw === "string" && raw.trim()) {
        mergedConfig[urlField] = assertSafeOutboundHttpUrl(raw, `config.${urlField}`);
      }
    }
    const saved = ctx.notificationRepo.upsertChannel({
      channelId,
      type: type.trim() as NotificationChannelConfig["type"],
      name: assertStringField(body.name, "name", 128),
      enabled: assertOptionalBooleanField(body.enabled, "enabled") ?? true,
      config: mergedConfig,
    });
    sendJson(res, 200, { item: toChannelPublicView(saved) });
    return true;
  }

  if (method === "DELETE" && pathname.startsWith("/api/notifications/channels/")) {
    const channelId = safeDecodeURIComponent(
      pathname.slice("/api/notifications/channels/".length),
    ).trim();
    if (!channelId) {
      throw new ValidationError("Notification channel ID cannot be empty");
    }
    const deleted = ctx.notificationRepo.deleteChannel(channelId);
    sendJson(res, 200, { deleted, channelId });
    return true;
  }

  if (method === "POST" && pathname === "/api/notifications/test") {
    const body = await readJsonBody<{ channelId?: string; message?: string }>(req);
    if (!body.channelId) {
      throw new ValidationError("Missing required field: channelId");
    }
    const log = await ctx.notificationService.sendTest(body.channelId, body.message);
    sendJson(res, 200, {
      result: {
        ...log,
        ok: log.status === "sent",
        error: log.errorMessage,
      },
    });
    return true;
  }

  return false;
}
