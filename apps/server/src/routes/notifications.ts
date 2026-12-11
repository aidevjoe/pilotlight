import type { IncomingMessage, ServerResponse } from "node:http";
import { type NotificationChannelConfig, ValidationError } from "@pilot/contracts";
import type { NotifyRuleEventType } from "@pilot/storage";
import type { ControlPlaneContext } from "../context.js";
import {
  assertOptionalBooleanField,
  assertOptionalPlainObject,
  assertOptionalStringField,
  assertSafeOutboundHttpUrl,
  assertStringField,
  readJsonBody,
  sendJson,
} from "../http-utils.js";
import { Router } from "../router.js";

const SECRET_CONFIG_KEYS: ReadonlyArray<{ key: string; flag: string }> = [
  { key: "secret", flag: "hasSecret" },
  { key: "botToken", flag: "hasBotToken" },
  { key: "deviceKey", flag: "hasDeviceKey" },
];

const VALID_NOTIFY_EVENTS = new Set<NotifyRuleEventType>([
  "run.failed",
  "run.finished",
  "device.offline",
  "patrol.blocked",
  "asset.invalid",
  "script.notify",
]);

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

const notificationRouter = new Router()
  .get("/api/notifications/channels", ({ res, ctx }) => {
    sendJson(res, 200, {
      items: ctx.notificationRepo.listChannels().map(toChannelPublicView),
    });
  })
  .post("/api/notifications/channels", async ({ req, res, ctx }) => {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const type = body.type;
    if (typeof type !== "string" || !type.trim()) {
      throw new ValidationError("Notification channel is missing required field: type");
    }
    const channelId = assertStringField(body.channelId, "channelId", 128);
    const prev = ctx.notificationRepo.listChannels().find((c) => c.channelId === channelId);
    const incomingConfig = assertOptionalPlainObject(body.config, "config") ?? {};
    const mergedConfig = mergePreservedSecrets(incomingConfig, prev?.config);
    for (const urlField of ["webhookUrl", "url", "serverUrl", "apiBaseUrl", "endpoint", "icon"]) {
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
  })
  .delete("/api/notifications/channels/:id*", ({ res, ctx, params }) => {
    const channelId = params.id ?? "";
    if (!channelId) {
      throw new ValidationError("Notification channel ID cannot be empty");
    }
    const deleted = ctx.notificationRepo.deleteChannel(channelId);
    sendJson(res, 200, { deleted, channelId });
  })
  .post("/api/notifications/test", async ({ req, res, ctx }) => {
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
  })
  .get("/api/notifications/rules", ({ res, ctx }) => {
    sendJson(res, 200, { items: ctx.notificationRuleRepo.list() });
  })
  .post("/api/notifications/rules", async ({ req, res, ctx }) => {
    const body = await readJsonBody<{
      ruleId?: string;
      id?: string;
      name?: string;
      enabled?: boolean;
      events?: string[];
      minSeverity?: "info" | "warn" | "error" | "critical";
      deviceIds?: string[];
      channelIds?: string[];
      cooldownSeconds?: number;
      quietStart?: string;
      quietEnd?: string;
      quietHours?: { start?: string; end?: string };
    }>(req);
    const ruleId =
      assertOptionalStringField(body.ruleId, "ruleId", 128) ??
      assertOptionalStringField(body.id, "id", 128) ??
      "";
    if (!ruleId || !body.name) {
      throw new ValidationError("Notification rule is missing required fields: ruleId / name");
    }
    const rawEvents = body.events ?? [];
    if (!Array.isArray(rawEvents)) {
      throw new ValidationError("Field events must be an array");
    }
    const events: NotifyRuleEventType[] = [];
    for (const ev of rawEvents) {
      if (typeof ev !== "string" || !VALID_NOTIFY_EVENTS.has(ev as NotifyRuleEventType)) {
        throw new ValidationError(`Invalid notification event type: ${String(ev)}`);
      }
      events.push(ev as NotifyRuleEventType);
    }
    const saved = ctx.notificationRuleRepo.upsert({
      ruleId,
      name: assertStringField(body.name, "name", 128),
      enabled: body.enabled ?? true,
      events,
      minSeverity: body.minSeverity ?? "info",
      deviceIds: body.deviceIds ?? [],
      channelIds: body.channelIds ?? [],
      cooldownSeconds: body.cooldownSeconds ?? 60,
      quietStart: body.quietStart ?? body.quietHours?.start,
      quietEnd: body.quietEnd ?? body.quietHours?.end,
    });
    sendJson(res, 200, { item: saved });
  })
  .delete("/api/notifications/rules/:id*", ({ res, ctx, params }) => {
    const ruleId = params.id ?? "";
    const deleted = ctx.notificationRuleRepo.delete(ruleId);
    sendJson(res, 200, { deleted, ruleId });
  })
  .get("/api/notifications/logs", ({ res, ctx, url }) => {
    const limit = Number(url.searchParams.get("limit") ?? 100);
    sendJson(res, 200, {
      items: ctx.notificationRepo.listLogs(Number.isFinite(limit) ? limit : 100),
    });
  })
  .delete("/api/notifications/logs", ({ res, ctx }) => {
    const deleted = ctx.notificationRepo.clearLogs();
    sendJson(res, 200, { ok: true, deleted });
  })
  .delete("/api/notifications/logs/:id", ({ res, ctx, params }) => {
    const rawId = (params.id ?? "").trim();
    if (!/^\d+$/.test(rawId)) {
      throw new ValidationError("Invalid notification log ID");
    }
    const id = Number(rawId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new ValidationError("Invalid notification log ID");
    }
    const deleted = ctx.notificationRepo.deleteLog(id);
    sendJson(res, 200, { deleted, id });
  });

export function routeNotificationRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  return notificationRouter.handle(req, res, ctx, method, url);
}
