import type { IncomingMessage, ServerResponse } from "node:http";
import {
  DEFAULT_HEADLESS_POOL_ID,
  deviceTarget,
  headlessTarget,
  type TargetKind,
  ValidationError,
} from "@pilot/contracts";
import { previewCronFires, QueueScheduler, validateCron } from "@pilot/core";
import { recordAudit } from "../audit.js";
import { cleanupScheduleReferences } from "../cleanup-references.js";
import type { ControlPlaneContext } from "../context.js";
import {
  assertOptionalStringField,
  readJsonBody,
  safeDecodeURIComponent,
  sendJson,
} from "../http-utils.js";
import { saveSchedule } from "../schedules/schedule-service.js";

export async function routeScheduleRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/api/schedules") {
    sendJson(res, 200, { items: ctx.scheduleRepo.listSchedules() });
    return true;
  }

  if (method === "POST" && pathname === "/api/schedules/cron-preview") {
    const raw = await readJsonBody<Record<string, unknown>>(req);
    const cronExpr = (assertOptionalStringField(raw.cronExpr, "cronExpr", 128) ?? "").trim();
    const rawCount = typeof raw.count === "number" && Number.isFinite(raw.count) ? raw.count : 5;
    const count = Math.max(1, Math.min(20, Math.floor(rawCount)));
    const check = validateCron(cronExpr);
    if (!check.ok) {
      sendJson(res, 200, { ok: false, fires: [], error: check.error ?? "Invalid cron expression" });
      return true;
    }
    const fires = previewCronFires(cronExpr, count, Date.now());
    sendJson(res, 200, { ok: true, fires, error: null });
    return true;
  }

  if (method === "GET" && pathname === "/api/schedules/preview") {
    const schedules = ctx.scheduleRepo.listSchedules();
    const devices = ctx.deviceRepo.list().filter((d) => d.enabled);
    const deviceIds = devices.map((d) => d.deviceId);
    const nowMs = Date.now();
    const items = schedules.map((schedule) => {
      const isHeadless = schedule.targetKind === "headless";
      const targetIds = isHeadless
        ? [DEFAULT_HEADLESS_POOL_ID]
        : schedule.targetIds.length > 0
          ? schedule.targetIds
          : deviceIds;
      const perTarget = targetIds.map((targetId) => {
        const st = ctx.scheduleRepo.getState(schedule.id, targetId);
        const target = isHeadless ? headlessTarget(targetId) : deviceTarget(targetId);
        const sched = new QueueScheduler({
          target,
          targetIds: isHeadless ? [DEFAULT_HEADLESS_POOL_ID] : deviceIds,
          scheduleRepo: ctx.scheduleRepo,
          onTrigger: async () => "skipped" as const,
        });
        let nextFireAt: number | null = st?.nextFireAt ?? null;
        let upcomingFires: number[] = [];
        try {
          if (nextFireAt === null) {
            nextFireAt = sched.previewNextFireMs(schedule, nowMs);
          }
          upcomingFires = sched.previewUpcomingFires(schedule, 5, nowMs);
        } catch {
          nextFireAt = null;
          upcomingFires = [];
        }
        return {
          targetKind: schedule.targetKind,
          targetId,
          nextFireAt,
          lastFiredAt: st?.lastFiredAt ?? null,
          upcomingFires,
        };
      });
      return {
        scheduleId: schedule.id,
        label: schedule.label,
        enabled: schedule.enabled,
        scheduleType: schedule.scheduleType,
        targetKind: schedule.targetKind,
        time: schedule.time,
        times: schedule.times,
        daysOfWeek: schedule.daysOfWeek,
        daysOfMonth: schedule.daysOfMonth,
        intervalMinutes: schedule.intervalMinutes,
        intervalWindow: schedule.intervalWindow,
        cronExpr: schedule.cronExpr,
        jitter: schedule.jitter,
        perTarget,
      };
    });
    sendJson(res, 200, { items });
    return true;
  }

  if (method === "POST" && pathname === "/api/schedules") {
    const raw = await readJsonBody<Record<string, unknown>>(req);
    const { saved, prev } = saveSchedule(ctx, raw);
    recordAudit(ctx, req, {
      category: "schedule",
      action: "schedule.save",
      resourceType: "schedule",
      resourceId: saved.id,
      resourceName: saved.label,
      summary: `${prev ? "Updated" : "Created"} schedule "${saved.label}"`,
      detail: {
        isNew: !prev,
        scheduleType: saved.scheduleType,
        targetKind: saved.targetKind,
        enabled: saved.enabled,
        stepsCount: saved.steps.length,
      },
    });
    sendJson(res, 200, { item: saved });
    return true;
  }

  if (method === "POST" && pathname === "/api/schedules/batch") {
    const body = await readJsonBody<{
      ids?: unknown;
      action?: unknown;
    }>(req);
    if (!Array.isArray(body.ids) || body.ids.length === 0) {
      throw new ValidationError("ids (non-empty string[]) is required");
    }
    if (body.ids.length > 200) {
      throw new ValidationError("At most 200 schedules can be updated in one batch");
    }
    const action = body.action;
    if (action !== "enable" && action !== "disable" && action !== "delete") {
      throw new ValidationError("action must be 'enable', 'disable', or 'delete'");
    }
    const uniqueIds = Array.from(
      new Set(body.ids.map((id) => String(id ?? "").trim()).filter(Boolean)),
    );
    if (action === "delete") {
      let deleted = 0;
      for (const scheduleId of uniqueIds) {
        if (ctx.scheduleRepo.deleteSchedule(scheduleId)) {
          deleted += 1;
          cleanupScheduleReferences(ctx, scheduleId);
        }
      }
      if (deleted > 0) {
        recordAudit(ctx, req, {
          category: "schedule",
          action: "schedule.batch",
          resourceType: "schedule",
          summary: `Batch deleted ${deleted} schedule(s)`,
          detail: { action: "delete", count: deleted, ids: uniqueIds.slice(0, 20) },
        });
      }
      sendJson(res, 200, { action, deleted });
      return true;
    }
    const nextEnabled = action === "enable";
    let updated = 0;
    for (const scheduleId of uniqueIds) {
      const existing = ctx.scheduleRepo.getSchedule(scheduleId);
      if (!existing || existing.enabled === nextEnabled) continue;
      const saved = ctx.scheduleRepo.upsertSchedule({ ...existing, enabled: nextEnabled });
      ctx.scheduleRepo.resetNextFireForSchedule(
        saved.id,
        saved.targetKind === "headless" ? [DEFAULT_HEADLESS_POOL_ID] : saved.targetIds,
        saved.targetKind === "headless" ? undefined : [DEFAULT_HEADLESS_POOL_ID],
      );
      updated += 1;
    }
    if (updated > 0) {
      recordAudit(ctx, req, {
        category: "schedule",
        action: "schedule.batch",
        resourceType: "schedule",
        summary: `Batch ${nextEnabled ? "enabled" : "disabled"} ${updated} schedule(s)`,
        detail: { action, count: updated, ids: uniqueIds.slice(0, 20) },
      });
    }
    sendJson(res, 200, { action, updated });
    return true;
  }

  if (method === "DELETE" && pathname.startsWith("/api/schedules/")) {
    const scheduleId = safeDecodeURIComponent(pathname.slice("/api/schedules/".length)).trim();
    if (!scheduleId) {
      throw new ValidationError("Schedule id cannot be empty");
    }
    const existing = ctx.scheduleRepo.getSchedule(scheduleId);
    const deleted = ctx.scheduleRepo.deleteSchedule(scheduleId);
    const refCleanup = cleanupScheduleReferences(ctx, scheduleId);
    if (deleted) {
      recordAudit(ctx, req, {
        category: "schedule",
        action: "schedule.delete",
        resourceType: "schedule",
        resourceId: scheduleId,
        resourceName: existing?.label ?? scheduleId,
        summary: `Deleted schedule "${existing?.label ?? scheduleId}"`,
      });
    }
    sendJson(res, 200, { deleted, scheduleId, ...refCleanup });
    return true;
  }

  const scheduleTriggerMatch = /^\/api\/schedules\/([^/]+)\/trigger$/.exec(pathname);
  if (method === "POST" && scheduleTriggerMatch?.[1]) {
    const scheduleId = safeDecodeURIComponent(scheduleTriggerMatch[1]).trim();
    const schedule = ctx.scheduleRepo.getSchedule(scheduleId);
    if (!schedule) {
      throw new ValidationError(`Schedule not found: ${scheduleId}`);
    }
    const body = await readJsonBody<{ targetId?: string; dryRun?: boolean }>(req).catch(() => ({
      targetId: undefined,
      dryRun: undefined,
    }));
    const steps = schedule.steps.map((activityId) => ({ activityId }));

    if (schedule.targetKind === "headless") {
      const accountEnv = ctx.runManager.resolveStepsAccountEnv(steps);
      if (accountEnv) {
        const batch = await ctx.runManager.startFanOutQueueRun({
          targetKind: "headless",
          targetId: body.targetId?.trim() || DEFAULT_HEADLESS_POOL_ID,
          steps,
          label: schedule.label || schedule.id,
          envName: accountEnv,
          accountRun: schedule.accountRun,
          dryRun: body.dryRun,
          allowedTaskKinds: schedule.taskKinds.length > 0 ? schedule.taskKinds : undefined,
          taskTimeoutSeconds: schedule.taskTimeoutSeconds,
          retryLimit: schedule.retryLimit,
          retryDelaySeconds: schedule.retryDelaySeconds,
          recovery: schedule.recovery,
        });
        recordAudit(ctx, req, {
          category: "schedule",
          action: "schedule.trigger",
          resourceType: "schedule",
          resourceId: schedule.id,
          resourceName: schedule.label,
          summary: `Triggered schedule "${schedule.label}" (${batch.totalAccounts} account(s))`,
          detail: {
            targetKind: "headless",
            totalAccounts: batch.totalAccounts,
            dryRun: Boolean(body.dryRun),
          },
        });
        sendJson(res, 202, {
          ...(batch.batchId ? { batchId: batch.batchId } : {}),
          totalAccounts: batch.totalAccounts,
          item: batch.items[0],
          items: batch.items,
          errors: [],
        });
        return true;
      }
      const item = await ctx.runManager.startQueueRun({
        targetKind: "headless",
        targetId: body.targetId?.trim() || DEFAULT_HEADLESS_POOL_ID,
        steps,
        label: schedule.label || schedule.id,
        dryRun: body.dryRun,
        allowedTaskKinds: schedule.taskKinds.length > 0 ? schedule.taskKinds : undefined,
        taskTimeoutSeconds: schedule.taskTimeoutSeconds,
        retryLimit: schedule.retryLimit,
        retryDelaySeconds: schedule.retryDelaySeconds,
        recovery: schedule.recovery,
      });
      recordAudit(ctx, req, {
        category: "schedule",
        action: "schedule.trigger",
        resourceType: "schedule",
        resourceId: schedule.id,
        resourceName: schedule.label,
        summary: `Triggered schedule "${schedule.label}"`,
        detail: { targetKind: "headless", runId: item.runId, dryRun: Boolean(body.dryRun) },
      });
      sendJson(res, 202, { item, items: [item], errors: [] });
      return true;
    }

    const explicitTargetId = body.targetId?.trim();
    if (explicitTargetId) {
      const item = await ctx.runManager.startQueueRun({
        targetKind: "device",
        targetId: explicitTargetId,
        steps,
        label: schedule.label || schedule.id,
        dryRun: body.dryRun,
        allowedTaskKinds: schedule.taskKinds.length > 0 ? schedule.taskKinds : undefined,
        taskTimeoutSeconds: schedule.taskTimeoutSeconds,
        retryLimit: schedule.retryLimit,
        retryDelaySeconds: schedule.retryDelaySeconds,
      });
      recordAudit(ctx, req, {
        category: "schedule",
        action: "schedule.trigger",
        resourceType: "schedule",
        resourceId: schedule.id,
        resourceName: schedule.label,
        summary: `Triggered schedule "${schedule.label}" on ${explicitTargetId}`,
        detail: {
          targetKind: "device",
          targetId: explicitTargetId,
          runId: item.runId,
          dryRun: Boolean(body.dryRun),
        },
      });
      sendJson(res, 202, { item, items: [item], errors: [] });
      return true;
    }

    const enabledIds = ctx.deviceRepo
      .list()
      .filter((d) => d.enabled)
      .map((d) => d.deviceId);
    const targetIds = schedule.targetIds.length > 0 ? schedule.targetIds : enabledIds;
    if (targetIds.length === 0) {
      throw new ValidationError(
        "Schedule specifies no targets and no enabled devices are available",
      );
    }

    const items = [];
    const errors: Array<{ targetId: string; error: string }> = [];
    for (const targetId of targetIds) {
      try {
        const started = await ctx.runManager.startQueueRun({
          targetKind: "device",
          targetId,
          steps,
          label: schedule.label || schedule.id,
          dryRun: body.dryRun,
          allowedTaskKinds: schedule.taskKinds.length > 0 ? schedule.taskKinds : undefined,
          taskTimeoutSeconds: schedule.taskTimeoutSeconds,
          retryLimit: schedule.retryLimit,
          retryDelaySeconds: schedule.retryDelaySeconds,
        });
        items.push(started);
      } catch (err) {
        errors.push({
          targetId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (items.length === 0) {
      throw new ValidationError(
        errors[0]?.error ?? "Failed to start schedule on all target devices",
      );
    }
    recordAudit(ctx, req, {
      category: "schedule",
      action: "schedule.trigger",
      resourceType: "schedule",
      resourceId: schedule.id,
      resourceName: schedule.label,
      summary: `Triggered schedule "${schedule.label}" (${items.length} device(s))`,
      detail: {
        targetKind: "device",
        startedCount: items.length,
        errorCount: errors.length,
        dryRun: Boolean(body.dryRun),
      },
    });
    sendJson(res, 202, { item: items[0], items, errors });
    return true;
  }

  if (method === "GET" && pathname === "/api/patrols") {
    const targetId = url.searchParams.get("targetId")?.trim();
    const rawKind = url.searchParams.get("targetKind")?.trim();
    const targetKind: TargetKind | undefined =
      rawKind === "device" || rawKind === "headless" ? rawKind : undefined;
    const items = targetId
      ? ctx.patrolRepo.listByTarget(targetId)
      : ctx.patrolRepo.listAll(targetKind);
    sendJson(res, 200, { items });
    return true;
  }

  if (method === "POST" && pathname === "/api/patrols/reset") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const targetId = assertOptionalStringField(body.targetId, "targetId", 128);
    const activityId = assertOptionalStringField(body.activityId, "activityId", 256);
    if (activityId && !targetId) {
      throw new ValidationError("Field targetId is required when activityId is specified");
    }
    const resetCount =
      targetId && activityId
        ? ctx.patrolRepo.resetEntry(targetId, activityId)
          ? 1
          : 0
        : targetId
          ? ctx.patrolRepo.resetTarget(targetId)
          : ctx.patrolRepo.resetAll();
    recordAudit(ctx, req, {
      category: "schedule",
      action: "patrol.reset",
      resourceType: "patrol",
      resourceId: targetId ?? "all",
      summary: `Reset ${resetCount} patrol cooldown record(s)`,
      detail: { targetId: targetId ?? null, activityId: activityId ?? null, resetCount },
    });
    sendJson(res, 200, {
      ok: true,
      targetId: targetId ?? null,
      activityId: activityId ?? null,
      resetCount,
    });
    return true;
  }

  return false;
}
