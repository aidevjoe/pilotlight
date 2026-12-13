import type { IncomingMessage, ServerResponse } from "node:http";
import {
  NOTIFICATION_EVENT_TYPES,
  NOTIFICATION_SEVERITIES,
  type NotificationChannelConfig,
  type NotificationSeverity,
  ValidationError,
} from "@pilot/contracts";
import type { NotifyRuleEventType } from "@pilot/storage";
import { recordAudit } from "../audit.js";
import type { ControlPlaneContext } from "../context.js";
import {
  assertOptionalBooleanField,
  assertOptionalPlainObject,
  assertOptionalStringArray,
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

const VALID_NOTIFY_EVENTS = new Set<NotifyRuleEventType>(NOTIFICATION_EVENT_TYPES);
const VALID_SEVERITIES = new Set<NotificationSeverity>(NOTIFICATION_SEVERITIES);
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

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
    recordAudit(ctx, req, {
      category: "notification",
      action: "notification.channel_save",
      resourceType: "notification_channel",
      resourceId: saved.channelId,
      resourceName: saved.name,
      summary: `${prev ? "Updated" : "Created"} notification channel "${saved.name}"`,
      detail: { isNew: !prev, type: saved.type, enabled: saved.enabled },
    });
    sendJson(res, 200, { item: toChannelPublicView(saved) });
  })
  .delete("/api/notifications/channels/:id*", ({ req, res, ctx, params }) => {
    const channelId = params.id ?? "";
    if (!channelId) {
      throw new ValidationError("Notification channel ID cannot be empty");
    }
    const existing = ctx.notificationRepo.listChannels().find((c) => c.channelId === channelId);
    const deleted = ctx.notificationRepo.deleteChannel(channelId);
    const updatedRules = deleted
      ? ctx.notificationRuleRepo.removeChannelFromAllRules(channelId)
      : 0;
    if (deleted) {
      recordAudit(ctx, req, {
        category: "notification",
        action: "notification.channel_delete",
        resourceType: "notification_channel",
        resourceId: channelId,
        resourceName: existing?.name ?? channelId,
        summary: `Deleted notification channel "${existing?.name ?? channelId}"`,
        detail: { type: existing?.type, updatedRules },
      });
    }
    sendJson(res, 200, { deleted, channelId, updatedRules });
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
    const body = await readJsonBody<Record<string, unknown>>(req);
    const ruleId =
      assertOptionalStringField(body.ruleId, "ruleId", 128) ??
      assertOptionalStringField(body.id, "id", 128) ??
      "";
    if (!ruleId) {
      throw new ValidationError("Notification rule is missing required field: ruleId");
    }
    const name = assertStringField(body.name, "name", 128);
    const enabled = assertOptionalBooleanField(body.enabled, "enabled") ?? true;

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

    const rawSeverity = assertOptionalStringField(body.minSeverity, "minSeverity", 32) ?? "info";
    if (!VALID_SEVERITIES.has(rawSeverity as NotificationSeverity)) {
      throw new ValidationError(
        `Field minSeverity must be one of ${NOTIFICATION_SEVERITIES.join(" | ")}`,
      );
    }
    const minSeverity = rawSeverity as NotificationSeverity;

    const targetIds = assertOptionalStringArray(body.targetIds, "targetIds", 200) ?? [];
    const channelIds = assertOptionalStringArray(body.channelIds, "channelIds", 200) ?? [];

    let cooldownSeconds = 60;
    if (body.cooldownSeconds !== undefined && body.cooldownSeconds !== null) {
      if (
        typeof body.cooldownSeconds !== "number" ||
        !Number.isFinite(body.cooldownSeconds) ||
        !Number.isInteger(body.cooldownSeconds) ||
        body.cooldownSeconds < 0 ||
        body.cooldownSeconds > 86_400
      ) {
        throw new ValidationError("Field cooldownSeconds must be an integer between 0 and 86400");
      }
      cooldownSeconds = body.cooldownSeconds;
    }

    const quietHoursObj = assertOptionalPlainObject(body.quietHours, "quietHours");
    const quietStart =
      assertOptionalStringField(body.quietStart, "quietStart", 16) ??
      assertOptionalStringField(quietHoursObj?.start, "quietHours.start", 16);
    const quietEnd =
      assertOptionalStringField(body.quietEnd, "quietEnd", 16) ??
      assertOptionalStringField(quietHoursObj?.end, "quietHours.end", 16);
    if (quietStart && !HHMM_RE.test(quietStart)) {
      throw new ValidationError("Field quietStart must be in HH:MM format (00:00 - 23:59)");
    }
    if (quietEnd && !HHMM_RE.test(quietEnd)) {
      throw new ValidationError("Field quietEnd must be in HH:MM format (00:00 - 23:59)");
    }

    const titleTemplate = assertOptionalStringField(
      body.titleTemplate,
      "titleTemplate",
      200,
    )?.trim();
    const bodyTemplate = assertOptionalStringField(body.bodyTemplate, "bodyTemplate", 2000)?.trim();

    const prevRule = ctx.notificationRuleRepo.list().find((r) => r.ruleId === ruleId);
    const saved = ctx.notificationRuleRepo.upsert({
      ruleId,
      name,
      enabled,
      events,
      minSeverity,
      targetIds,
      channelIds,
      cooldownSeconds,
      quietStart,
      quietEnd,
      ...(titleTemplate ? { titleTemplate } : {}),
      ...(bodyTemplate ? { bodyTemplate } : {}),
    });
    recordAudit(ctx, req, {
      category: "notification",
      action: "notification.rule_save",
      resourceType: "notification_rule",
      resourceId: saved.ruleId,
      resourceName: saved.name,
      summary: `${prevRule ? "Updated" : "Created"} notification rule "${saved.name}"`,
      detail: {
        isNew: !prevRule,
        enabled: saved.enabled,
        eventsCount: saved.events.length,
        channelsCount: saved.channelIds.length,
      },
    });
    sendJson(res, 200, { item: saved });
  })
  .delete("/api/notifications/rules/:id*", ({ req, res, ctx, params }) => {
    const ruleId = params.id ?? "";
    const existing = ctx.notificationRuleRepo.list().find((r) => r.ruleId === ruleId);
    const deleted = ctx.notificationRuleRepo.delete(ruleId);
    if (deleted) {
      recordAudit(ctx, req, {
        category: "notification",
        action: "notification.rule_delete",
        resourceType: "notification_rule",
        resourceId: ruleId,
        resourceName: existing?.name ?? ruleId,
        summary: `Deleted notification rule "${existing?.name ?? ruleId}"`,
      });
    }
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
