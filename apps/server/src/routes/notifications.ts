import type { IncomingMessage, ServerResponse } from "node:http";
import {
  maskAiApiKey,
  NOTIFICATION_EVENT_TYPES,
  NOTIFICATION_SEVERITIES,
  type NotificationChannelConfig,
  type NotificationSeverity,
  ValidationError,
} from "@pilot/contracts";
import { fromBase64Url, generateVapidKeyPair, resolveVapidSubject } from "@pilot/core";
import { type NotifyRuleEventType, toWebPushPublicView } from "@pilot/storage";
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

const SECRET_CONFIG_KEYS: ReadonlyArray<{ key: string; maskedKey: string }> = [
  { key: "secret", maskedKey: "secretMasked" },
  { key: "botToken", maskedKey: "botTokenMasked" },
  { key: "deviceKey", maskedKey: "deviceKeyMasked" },
  { key: "appSecret", maskedKey: "appSecretMasked" },
  { key: "webhookSecret", maskedKey: "webhookSecretMasked" },
  { key: "verificationToken", maskedKey: "verificationTokenMasked" },
];

const VALID_NOTIFY_EVENTS = new Set<NotifyRuleEventType>(NOTIFICATION_EVENT_TYPES);
const VALID_SEVERITIES = new Set<NotificationSeverity>(NOTIFICATION_SEVERITIES);
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 脱敏渠道配置中的敏感凭据，仅返回中间打码预览（未配置时不返回）。 */
function toChannelPublicView(ch: NotificationChannelConfig): NotificationChannelConfig {
  const raw = ch.config ?? {};
  const next: Record<string, unknown> = { ...raw };
  for (const { key, maskedKey } of SECRET_CONFIG_KEYS) {
    const val = raw[key];
    Reflect.deleteProperty(next, key);
    if (typeof val === "string" && val.trim().length > 0) {
      next[maskedKey] = maskAiApiKey(val.trim());
    } else {
      Reflect.deleteProperty(next, maskedKey);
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
  for (const { key, maskedKey } of SECRET_CONFIG_KEYS) {
    Reflect.deleteProperty(merged, maskedKey);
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
  .get("/api/notifications/channels/:id/reveal", ({ req, res, ctx, params }) => {
    const channelId = (params.id ?? "").trim();
    if (!channelId) {
      throw new ValidationError("Notification channel ID cannot be empty");
    }
    const existing = ctx.notificationRepo.listChannels().find((c) => c.channelId === channelId);
    if (!existing) {
      sendJson(res, 404, {
        error: "NOT_FOUND",
        message: `Notification channel '${channelId}' not found`,
      });
      return;
    }
    const raw = existing.config ?? {};
    const secrets: Record<string, string> = {};
    for (const { key } of SECRET_CONFIG_KEYS) {
      const val = raw[key];
      if (typeof val === "string" && val.trim().length > 0) {
        secrets[key] = val;
      }
    }
    recordAudit(ctx, req, {
      category: "notification",
      action: "notification.channel_reveal",
      resourceType: "notification_channel",
      resourceId: existing.channelId,
      resourceName: existing.name,
      summary: `Revealed credentials of notification channel "${existing.name}"`,
    });
    sendJson(res, 200, { channelId: existing.channelId, secrets });
  })
  .post("/api/notifications/channels", async ({ req, res, ctx }) => {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const type = body.type;
    if (typeof type !== "string" || !type.trim()) {
      throw new ValidationError("Notification channel is missing required field: type");
    }
    const normalizedType = type.trim() as NotificationChannelConfig["type"];
    const channelId = assertStringField(body.channelId, "channelId", 128);
    const existingChannels = ctx.notificationRepo.listChannels();
    const prev = existingChannels.find((c) => c.channelId === channelId);
    if (
      normalizedType === "web_push" &&
      existingChannels.some((c) => c.type === "web_push" && c.channelId !== channelId)
    ) {
      throw new ValidationError("Only one PWA Web Push notification channel is allowed");
    }
    const incomingConfig = assertOptionalPlainObject(body.config, "config") ?? {};
    const mergedConfig = mergePreservedSecrets(incomingConfig, prev?.config);
    for (const urlField of [
      "webhookUrl",
      "url",
      "serverUrl",
      "apiBaseUrl",
      "apiBase",
      "openApiBase",
      "endpoint",
      "icon",
    ]) {
      const raw = mergedConfig[urlField];
      if (typeof raw === "string" && raw.trim()) {
        mergedConfig[urlField] = assertSafeOutboundHttpUrl(raw, `config.${urlField}`);
      }
    }
    const saved = ctx.notificationRepo.upsertChannel({
      channelId,
      type: normalizedType,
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
    const runId = url.searchParams.get("runId")?.trim() || undefined;
    sendJson(res, 200, {
      items: ctx.notificationRepo.listLogs(
        Number.isFinite(limit) ? limit : 100,
        runId ? { runId } : undefined,
      ),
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
  })
  .get("/api/notifications/digest", ({ res, ctx }) => {
    sendJson(res, 200, ctx.notificationService.getDigestStatus());
  })
  .put("/api/notifications/digest", async ({ req, res, ctx }) => {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const enabled = assertOptionalBooleanField(body.enabled, "enabled");
    const dailyTime = assertOptionalStringField(body.dailyTime, "dailyTime", 16);
    if (dailyTime !== undefined && !HHMM_RE.test(dailyTime)) {
      throw new ValidationError("Field dailyTime must be in HH:MM format (00:00 - 23:59)");
    }
    const channelIds = assertOptionalStringArray(body.channelIds, "channelIds", 200);
    const bufferQuietHours = assertOptionalBooleanField(body.bufferQuietHours, "bufferQuietHours");
    const attachFailureScreenshots = assertOptionalBooleanField(
      body.attachFailureScreenshots,
      "attachFailureScreenshots",
    );
    const includeRunOutputs = assertOptionalBooleanField(
      body.includeRunOutputs,
      "includeRunOutputs",
    );
    const skipIfEmpty = assertOptionalBooleanField(body.skipIfEmpty, "skipIfEmpty");
    let maxQuietItems: number | undefined;
    if (body.maxQuietItems !== undefined && body.maxQuietItems !== null) {
      if (
        typeof body.maxQuietItems !== "number" ||
        !Number.isInteger(body.maxQuietItems) ||
        body.maxQuietItems < 10 ||
        body.maxQuietItems > 1000
      ) {
        throw new ValidationError("Field maxQuietItems must be an integer between 10 and 1000");
      }
      maxQuietItems = body.maxQuietItems;
    }
    ctx.notificationService.updateDigestConfig({
      ...(enabled !== undefined ? { enabled } : {}),
      ...(dailyTime !== undefined ? { dailyTime } : {}),
      ...(channelIds !== undefined ? { channelIds } : {}),
      ...(bufferQuietHours !== undefined ? { bufferQuietHours } : {}),
      ...(attachFailureScreenshots !== undefined ? { attachFailureScreenshots } : {}),
      ...(includeRunOutputs !== undefined ? { includeRunOutputs } : {}),
      ...(skipIfEmpty !== undefined ? { skipIfEmpty } : {}),
      ...(maxQuietItems !== undefined ? { maxQuietItems } : {}),
    });
    const status = ctx.notificationService.getDigestStatus();
    recordAudit(ctx, req, {
      category: "notification",
      action: "notification.digest_save",
      resourceType: "notification_digest",
      resourceId: "default",
      resourceName: "Notification Digest",
      summary: `Updated notification digest config (enabled=${status.config.enabled}, time=${status.config.dailyTime})`,
      detail: { ...status.config },
    });
    sendJson(res, 200, status);
  })
  .post("/api/notifications/digest/preview", ({ res, ctx }) => {
    const report = ctx.notificationService.previewDailyDigest();
    sendJson(res, 200, { report });
  })
  .post("/api/notifications/digest/send", async ({ req, res, ctx }) => {
    const body = await readJsonBody<{ channelIds?: string[] }>(req).catch(
      (): { channelIds?: string[] } => ({}),
    );
    const channelIds = assertOptionalStringArray(body.channelIds, "channelIds", 200);
    const result = await ctx.notificationService.sendDailyDigest({
      force: true,
      ...(channelIds ? { channelIds } : {}),
    });
    recordAudit(ctx, req, {
      category: "notification",
      action: "notification.digest_send",
      resourceType: "notification_digest",
      resourceId: "daily",
      resourceName: "Daily Digest",
      summary: `Manually sent daily digest (sent=${result.sent}, delivered=${result.deliveredChannels}, failed=${result.failedChannels})`,
      detail: {
        date: result.report.date,
        deliveredChannels: result.deliveredChannels,
        failedChannels: result.failedChannels,
      },
    });
    sendJson(res, 200, result);
  })
  .post("/api/notifications/digest/flush-quiet", async ({ req, res, ctx }) => {
    const result = await ctx.notificationService.flushQuietDigest({ force: true });
    recordAudit(ctx, req, {
      category: "notification",
      action: "notification.digest_flush_quiet",
      resourceType: "notification_digest",
      resourceId: "quiet",
      resourceName: "Quiet-Hours Digest",
      summary: `Manually flushed quiet-hours digest (entries=${result.flushedEntries}, delivered=${result.deliveredChannels})`,
      detail: { ...result },
    });
    sendJson(res, 200, result);
  })
  .get("/api/notifications/web-push/vapid-key", ({ res, ctx }) => {
    const subject = resolveVapidSubject(ctx.configRepo.getConfig().console?.publicBaseUrl);
    const pair = ctx.webPushRepo.getOrCreateVapidKeys(generateVapidKeyPair, subject);
    sendJson(res, 200, { publicKey: pair.publicKey });
  })
  .get("/api/notifications/web-push/subscriptions", ({ res, ctx }) => {
    sendJson(res, 200, {
      items: ctx.webPushRepo.listSubscriptions().map(toWebPushPublicView),
    });
  })
  .post("/api/notifications/web-push/subscriptions", async ({ req, res, ctx }) => {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const endpoint = assertSafeOutboundHttpUrl(
      assertStringField(body.endpoint, "endpoint", 2048),
      "endpoint",
    );
    if (!endpoint.startsWith("https://")) {
      throw new ValidationError("Web Push endpoint must use https://");
    }
    const keys = assertOptionalPlainObject(body.keys, "keys");
    const p256dh = assertStringField(keys?.p256dh ?? body.p256dh, "keys.p256dh", 256);
    const auth = assertStringField(keys?.auth ?? body.auth, "keys.auth", 128);
    const rawP256dh = fromBase64Url(p256dh);
    if (rawP256dh.length !== 65 || rawP256dh[0] !== 0x04) {
      throw new ValidationError(
        "Invalid keys.p256dh (expected 65-byte uncompressed P-256 public key)",
      );
    }
    const rawAuth = fromBase64Url(auth);
    if (rawAuth.length !== 16) {
      throw new ValidationError("Invalid keys.auth (expected 16-byte authentication secret)");
    }
    const label = assertOptionalStringField(body.label, "label", 80)?.trim() ?? "";
    const uaHeader = req.headers["user-agent"];
    const userAgent =
      assertOptionalStringField(body.userAgent, "userAgent", 300) ??
      (typeof uaHeader === "string" ? uaHeader.slice(0, 300) : "");

    const existing = ctx.webPushRepo.getByEndpoint(endpoint);
    const saved = ctx.webPushRepo.upsertSubscription({
      endpoint,
      p256dh,
      auth,
      label,
      userAgent,
    });
    recordAudit(ctx, req, {
      category: "notification",
      action: "notification.web_push_subscribe",
      resourceType: "web_push_subscription",
      resourceId: saved.subscriptionId,
      resourceName: saved.label || saved.subscriptionId,
      summary: `${existing ? "Updated" : "Added"} Web Push subscription "${saved.label || saved.subscriptionId}"`,
      detail: { isNew: !existing },
    });
    sendJson(res, 200, { item: toWebPushPublicView(saved) });
  })
  .patch("/api/notifications/web-push/subscriptions/:id", async ({ req, res, ctx, params }) => {
    const subscriptionId = (params.id ?? "").trim();
    if (!subscriptionId) {
      throw new ValidationError("Subscription ID cannot be empty");
    }
    const body = await readJsonBody<Record<string, unknown>>(req);
    const label = assertStringField(body.label, "label", 80);
    const updated = ctx.webPushRepo.renameSubscription(subscriptionId, label);
    if (!updated) {
      sendJson(res, 404, {
        error: "NOT_FOUND",
        message: `Web Push subscription '${subscriptionId}' not found`,
      });
      return;
    }
    recordAudit(ctx, req, {
      category: "notification",
      action: "notification.web_push_rename",
      resourceType: "web_push_subscription",
      resourceId: updated.subscriptionId,
      resourceName: updated.label,
      summary: `Renamed Web Push subscription to "${updated.label}"`,
    });
    sendJson(res, 200, { item: toWebPushPublicView(updated) });
  })
  .delete("/api/notifications/web-push/subscriptions/:id", ({ req, res, ctx, params }) => {
    const subscriptionId = (params.id ?? "").trim();
    if (!subscriptionId) {
      throw new ValidationError("Subscription ID cannot be empty");
    }
    const existing = ctx.webPushRepo.getById(subscriptionId);
    const deleted = ctx.webPushRepo.deleteSubscription(subscriptionId);
    if (deleted) {
      recordAudit(ctx, req, {
        category: "notification",
        action: "notification.web_push_unsubscribe",
        resourceType: "web_push_subscription",
        resourceId: subscriptionId,
        resourceName: existing?.label || subscriptionId,
        summary: `Deleted Web Push subscription "${existing?.label || subscriptionId}"`,
      });
    }
    sendJson(res, 200, { deleted, subscriptionId });
  })
  .post("/api/notifications/web-push/unsubscribe", async ({ req, res, ctx }) => {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const endpoint = assertStringField(body.endpoint, "endpoint", 2048);
    const existing = ctx.webPushRepo.getByEndpoint(endpoint);
    const deleted = ctx.webPushRepo.deleteByEndpoint(endpoint);
    if (deleted) {
      recordAudit(ctx, req, {
        category: "notification",
        action: "notification.web_push_unsubscribe",
        resourceType: "web_push_subscription",
        resourceId: existing?.subscriptionId ?? endpoint,
        resourceName: existing?.label || existing?.subscriptionId || "Web Push",
        summary: `Unsubscribed Web Push endpoint "${existing?.label || existing?.subscriptionId || "unknown"}"`,
      });
    }
    sendJson(res, 200, { deleted });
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
