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
    const nowMs = Date.now();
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
        const nextFireAt = st?.nextFireAt ?? sched.previewNextFireMs(win, nowMs);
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
        times: win.times,
        jitter: win.jitter,
        perDevice,
      };
    });
    sendJson(res, 200, { items });
    return true;
  }

  if (method === "POST" && pathname === "/api/schedules") {
    const raw = await readJsonBody<Record<string, unknown>>(req);
    const rawId = assertOptionalStringField(raw.id, "id", 128);
    const id = rawId || `win-${Date.now().toString(36)}`;
    const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
    const rawJitter = raw.jitter as ScheduleWindow["jitter"] | undefined;
    const isWindowMode = Boolean(rawJitter?.enabled && rawJitter?.mode === "window");

    let time = assertOptionalStringField(raw.time, "time", 16) ?? "";
    let times: string[] | undefined;
    let normalizedJitter = rawJitter;

    if (isWindowMode && rawJitter) {
      const rawWindows = Array.isArray(rawJitter.windows) ? rawJitter.windows : [];
      const normalizedWindows: Array<{ start: string; end: string }> = [];
      const seenWin = new Set<string>();
      if (rawWindows.length > 0) {
        if (rawWindows.length > 12) {
          throw new ValidationError("At most 12 random time ranges are supported");
        }
        for (const item of rawWindows) {
          const rec = item as unknown as Record<string, unknown> | null;
          const ws = assertStringField(rec?.start, "jitter.windows[].start", 16);
          const we = assertStringField(rec?.end, "jitter.windows[].end", 16);
          if (!HHMM_RE.test(ws) || !HHMM_RE.test(we)) {
            throw new ValidationError(
              "Random time range start/end must be in HH:MM format (00:00 - 23:59)",
            );
          }
          const key = `${ws}-${we}`;
          if (!seenWin.has(key)) {
            seenWin.add(key);
            normalizedWindows.push({ start: ws, end: we });
          }
        }
        normalizedWindows.sort((a, b) => a.start.localeCompare(b.start));
      } else {
        const ws = assertStringField(rawJitter.windowStart, "jitter.windowStart", 16);
        const we = assertStringField(rawJitter.windowEnd, "jitter.windowEnd", 16);
        if (!HHMM_RE.test(ws) || !HHMM_RE.test(we)) {
          throw new ValidationError(
            "Random time range start/end must be in HH:MM format (00:00 - 23:59)",
          );
        }
        normalizedWindows.push({ start: ws, end: we });
      }
      const firstWin = normalizedWindows[0];
      if (!firstWin) {
        throw new ValidationError("At least one random time range is required");
      }
      normalizedJitter = {
        ...rawJitter,
        windowStart: firstWin.start,
        windowEnd: firstWin.end,
        windows: normalizedWindows,
      };
      time = firstWin.start;
      times = undefined;
    } else {
      const rawTimes = assertOptionalStringArray(raw.times, "times", 24);
      if (rawTimes && rawTimes.length > 0) {
        const deduped = Array.from(new Set(rawTimes.map((t) => t.trim()).filter(Boolean)));
        for (const t of deduped) {
          if (!HHMM_RE.test(t)) {
            throw new ValidationError(
              `Trigger time "${t}" must be in HH:MM format (00:00 - 23:59)`,
            );
          }
        }
        deduped.sort();
        times = deduped;
        time = deduped[0] ?? time;
      } else {
        time = assertStringField(raw.time, "time", 16);
        if (!HHMM_RE.test(time)) {
          throw new ValidationError("Field time must be in HH:MM format (00:00 - 23:59)");
        }
        times = [time];
      }
    }

    const steps = assertOptionalStringArray(raw.steps, "steps", 200) ?? [];
    if (steps.length === 0) {
      throw new ValidationError("Schedule window must include at least one step");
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
      times,
      jitter: normalizedJitter ?? (raw as unknown as ScheduleWindow).jitter,
      steps,
      devices,
      taskKinds,
    });
    if (
      prev &&
      (prev.time !== saved.time ||
        JSON.stringify(prev.times ?? [prev.time]) !== JSON.stringify(saved.times ?? [saved.time]) ||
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
      throw new ValidationError("Schedule window id cannot be empty");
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
      throw new ValidationError(`Schedule window not found: ${windowId}`);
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
      throw new ValidationError(
        "Schedule window specifies no devices and no enabled devices are available",
      );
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
      throw new ValidationError(
        errors[0]?.error ?? "Failed to start schedule window on all target devices",
      );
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
