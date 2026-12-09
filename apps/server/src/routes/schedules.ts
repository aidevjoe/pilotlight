import type { IncomingMessage, ServerResponse } from "node:http";
import { type ScheduleWindow, ValidationError } from "@pilot/contracts";
import { QueueScheduler } from "@pilot/core";
import type { ControlPlaneContext } from "../context.js";
import {
  assertOptionalBooleanField,
  assertOptionalStringArray,
  assertOptionalStringField,
  assertStringField,
  readJsonBody,
  safeDecodeURIComponent,
  sendJson,
} from "../http-utils.js";

export async function routeScheduleRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/api/schedules") {
    sendJson(res, 200, { items: ctx.scheduleRepo.listWindows() });
    return true;
  }

  if (method === "GET" && pathname === "/api/schedules/preview") {
    const windows = ctx.scheduleRepo.listWindows();
    const devices = ctx.deviceRepo.list();
    const deviceIds = devices.map((d) => d.deviceId);
    const now = new Date();
    const items = windows.map((win) => {
      const targetDevices = win.devices.length > 0 ? win.devices : deviceIds;
      const perDevice = targetDevices.map((deviceId) => {
        const st = ctx.scheduleRepo.getState(win.id, deviceId);
        const sched = new QueueScheduler({
          deviceId,
          deviceIds,
          scheduleRepo: ctx.scheduleRepo,
          onTrigger: async () => "skipped" as const,
        });
        const nextFireAt = st?.nextFireAt ?? sched.computeFireTimeMs(win, now);
        return {
          deviceId,
          nextFireAt,
          lastFiredAt: st?.lastFiredAt ?? null,
        };
      });
      return {
        windowId: win.id,
        label: win.label,
        enabled: win.enabled,
        time: win.time,
        jitter: win.jitter,
        perDevice,
      };
    });
    sendJson(res, 200, { items });
    return true;
  }

  if (method === "POST" && pathname === "/api/schedules") {
    const raw = await readJsonBody<Record<string, unknown>>(req);
    const id = assertStringField(raw.id, "id", 128);
    const time = assertStringField(raw.time, "time", 16);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      throw new ValidationError("字段 time 格式必须为 HH:MM（00:00 ~ 23:59）");
    }
    const steps = assertOptionalStringArray(raw.steps, "steps", 200) ?? [];
    if (steps.length === 0) {
      throw new ValidationError("调度窗口至少需要包含一个执行步骤 steps");
    }
    const devices = assertOptionalStringArray(raw.devices, "devices", 200) ?? [];
    const taskKinds = assertOptionalStringArray(raw.taskKinds, "taskKinds", 64) ?? [];
    const prev = ctx.scheduleRepo.listWindows().find((w) => w.id === id);
    const saved = ctx.scheduleRepo.upsertWindow({
      ...(raw as unknown as ScheduleWindow),
      id,
      label: assertOptionalStringField(raw.label, "label", 128) || id,
      enabled: assertOptionalBooleanField(raw.enabled, "enabled") ?? true,
      time,
      steps,
      devices,
      taskKinds,
    });
    if (
      prev &&
      (prev.time !== saved.time ||
        prev.enabled !== saved.enabled ||
        prev.catchup !== saved.catchup ||
        prev.catchupWindowSeconds !== saved.catchupWindowSeconds ||
        JSON.stringify(prev.jitter) !== JSON.stringify(saved.jitter) ||
        JSON.stringify(prev.devices) !== JSON.stringify(saved.devices))
    ) {
      ctx.scheduleRepo.resetNextFireForWindow(saved.id, saved.devices);
    }
    sendJson(res, 200, { item: saved });
    return true;
  }

  if (method === "DELETE" && pathname.startsWith("/api/schedules/")) {
    const windowId = safeDecodeURIComponent(pathname.slice("/api/schedules/".length)).trim();
    if (!windowId) {
      throw new ValidationError("调度窗口 id 不能为空");
    }
    const deleted = ctx.scheduleRepo.deleteWindow(windowId);
    sendJson(res, 200, { deleted, windowId });
    return true;
  }

  const scheduleTriggerMatch = /^\/api\/schedules\/([^/]+)\/trigger$/.exec(pathname);
  if (method === "POST" && scheduleTriggerMatch?.[1]) {
    const windowId = safeDecodeURIComponent(scheduleTriggerMatch[1]).trim();
    const win = ctx.scheduleRepo.listWindows().find((w) => w.id === windowId);
    if (!win) {
      throw new ValidationError(`未找到调度窗口: ${windowId}`);
    }
    const body = await readJsonBody<{ deviceId?: string; dryRun?: boolean }>(req).catch(() => ({
      deviceId: undefined,
      dryRun: undefined,
    }));
    const steps = win.steps.map((activityId) => ({ activityId }));
    const explicitDeviceId = body.deviceId?.trim();
    if (explicitDeviceId) {
      const item = await ctx.runManager.startQueueRun({
        deviceId: explicitDeviceId,
        steps,
        label: win.label || win.id,
        dryRun: body.dryRun,
        allowedTaskKinds: win.taskKinds.length > 0 ? win.taskKinds : undefined,
        taskTimeoutSeconds: win.taskTimeoutSeconds,
        retryLimit: win.retryLimit,
        retryDelaySeconds: win.retryDelaySeconds,
      });
      sendJson(res, 202, { item, items: [item], errors: [] });
      return true;
    }

    const enabledIds = ctx.deviceRepo
      .list()
      .filter((d) => d.enabled)
      .map((d) => d.deviceId);
    const targetDeviceIds = win.devices.length > 0 ? win.devices : enabledIds;
    if (targetDeviceIds.length === 0) {
      throw new ValidationError("调度窗口未指定设备且当前没有已启用设备");
    }

    const items = [];
    const errors: Array<{ deviceId: string; error: string }> = [];
    for (const devId of targetDeviceIds) {
      try {
        const started = await ctx.runManager.startQueueRun({
          deviceId: devId,
          steps,
          label: win.label || win.id,
          dryRun: body.dryRun,
          allowedTaskKinds: win.taskKinds.length > 0 ? win.taskKinds : undefined,
          taskTimeoutSeconds: win.taskTimeoutSeconds,
          retryLimit: win.retryLimit,
          retryDelaySeconds: win.retryDelaySeconds,
        });
        items.push(started);
      } catch (err) {
        errors.push({
          deviceId: devId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (items.length === 0) {
      throw new ValidationError(errors[0]?.error ?? "调度窗口所有目标设备均无法启动");
    }
    sendJson(res, 202, { item: items[0], items, errors });
    return true;
  }

  if (method === "GET" && pathname === "/api/patrols") {
    const deviceId = url.searchParams.get("deviceId")?.trim();
    const items = deviceId ? ctx.patrolRepo.listByDevice(deviceId) : ctx.patrolRepo.listAll();
    sendJson(res, 200, { items });
    return true;
  }

  if (method === "POST" && pathname === "/api/patrols/reset") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const deviceId = assertStringField(body.deviceId, "deviceId", 128);
    const activityId = assertOptionalStringField(body.activityId, "activityId", 256);
    const resetCount = activityId
      ? ctx.patrolRepo.resetEntry(deviceId, activityId)
        ? 1
        : 0
      : ctx.patrolRepo.resetDevice(deviceId);
    sendJson(res, 200, { ok: true, deviceId, activityId: activityId ?? null, resetCount });
    return true;
  }

  return false;
}
