import { randomUUID } from "node:crypto";
import type { AppLocale, HumanInterventionEvent, TraceLoggerContract } from "@pilot/contracts";
import type { TypedEventBus } from "@pilot/core";
import type { HumanInterventionOptions, HumanInterventionResult } from "@pilot/script-sdk";
import type { DeviceRepository } from "@pilot/storage";
import { formatInterventionNotification } from "./run-notifications.js";

interface PendingHumanIntervention {
  event: HumanInterventionEvent;
  resolve: (result: HumanInterventionResult) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanupAbort: () => void;
}

export class HumanInterventionManager {
  private readonly pending = new Map<string, PendingHumanIntervention>();

  constructor(
    private readonly deviceRepo: DeviceRepository,
    private readonly eventBus: TypedEventBus,
    private readonly getLocale?: () => AppLocale,
    private readonly getPublicBaseUrl?: () => string | undefined,
  ) {}

  listActive(): HumanInterventionEvent[] {
    return Array.from(this.pending.values()).map((item) => ({ ...item.event }));
  }

  abortForRun(runId: string, note?: string): void {
    const item = this.pending.get(runId);
    if (!item) {
      return;
    }
    this.pending.delete(runId);
    clearTimeout(item.timer);
    item.cleanupAbort();
    const ended: HumanInterventionEvent = {
      ...item.event,
      status: "aborted",
      note,
    };
    this.eventBus.emit("human:intervention", ended);
    item.resolve({
      resumed: false,
      action: "abort",
      waitedMs: Math.max(0, Date.now() - item.event.requestedAt),
      note,
    });
  }

  resolve(
    runId: string,
    action: "continue" | "abort",
    note?: string,
    onAbortActive?: (reason: string) => void,
  ): { ok: boolean; event?: HumanInterventionEvent } {
    const item = this.pending.get(runId);
    if (!item) {
      return { ok: false };
    }
    this.pending.delete(runId);
    clearTimeout(item.timer);
    item.cleanupAbort();
    const status = action === "continue" ? "resumed" : "aborted";
    const updated: HumanInterventionEvent = {
      ...item.event,
      status,
      note,
    };
    this.eventBus.emit("human:intervention", updated);
    item.resolve({
      resumed: action === "continue",
      action,
      waitedMs: Math.max(0, Date.now() - item.event.requestedAt),
      note,
    });
    if (action === "abort") {
      onAbortActive?.(note || "Aborted during manual intervention");
    }
    return { ok: true, event: updated };
  }

  async request(input: {
    runId: string;
    deviceId: string;
    message: string;
    options?: HumanInterventionOptions;
    signal: AbortSignal;
    trace: TraceLoggerContract;
  }): Promise<HumanInterventionResult> {
    if (input.signal.aborted) {
      return { resumed: false, action: "abort", waitedMs: 0, note: "Run stopped" };
    }
    if (this.pending.has(input.runId)) {
      this.abortForRun(input.runId, "Superseded by a new manual intervention request");
    }
    const now = Date.now();
    const rawTimeout = Number(input.options?.timeoutMs ?? 5 * 60 * 1000);
    const timeoutMs = Math.max(
      5_000,
      Math.min(60 * 60 * 1000, Number.isFinite(rawTimeout) ? Math.floor(rawTimeout) : 300_000),
    );
    const devName = this.deviceRepo.getById(input.deviceId)?.name ?? input.deviceId;
    const publicBase = (this.getPublicBaseUrl?.()?.trim() || "").replace(/\/+$/, "");
    const hashPath = `/#/devices/${encodeURIComponent(input.deviceId)}`;
    const deepLink = publicBase ? `${publicBase}${hashPath}` : hashPath;
    const formatted = formatInterventionNotification({
      locale: this.getLocale?.(),
      customTitle: input.options?.title,
      deviceName: devName,
      message: input.message,
      deepLink,
    });
    const title = formatted.eventTitle;
    const event: HumanInterventionEvent = {
      id: `human-${now}-${randomUUID().slice(0, 6)}`,
      runId: input.runId,
      deviceId: input.deviceId,
      title,
      message: input.message,
      requestedAt: now,
      expiresAt: now + timeoutMs,
      status: "waiting",
    };

    input.trace.warn(`Waiting for manual intervention: ${input.message}`, {
      interventionId: event.id,
      timeoutMs,
    });
    this.eventBus.emit("human:intervention", event);

    if (input.options?.notify !== false) {
      this.eventBus.emit("notification:emit", {
        title: formatted.title,
        body: formatted.body,
        severity: "warn",
        targetKind: "device",
        targetId: input.deviceId,
        runId: input.runId,
        actionUrl: hashPath,
        bypassRules: true,
        ts: now,
        metadata: {
          eventType: "human.intervention",
          interventionId: event.id,
          deepLink,
        },
      });
    }

    return await new Promise<HumanInterventionResult>((resolve) => {
      const finish = (
        status: HumanInterventionEvent["status"],
        result: HumanInterventionResult,
      ) => {
        const current = this.pending.get(input.runId);
        if (!current || current.event.id !== event.id) {
          return;
        }
        this.pending.delete(input.runId);
        clearTimeout(current.timer);
        current.cleanupAbort();
        this.eventBus.emit("human:intervention", {
          ...event,
          status,
          note: result.note,
        });
        resolve(result);
      };

      const onAbort = () => {
        finish("aborted", {
          resumed: false,
          action: "abort",
          waitedMs: Math.max(0, Date.now() - now),
          note: "Run aborted",
        });
      };
      input.signal.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
        input.trace.warn(`Manual intervention timed out (${Math.round(timeoutMs / 1000)}s)`);
        finish("timeout", {
          resumed: false,
          action: "timeout",
          waitedMs: Math.max(0, Date.now() - now),
          note: "Manual intervention timed out",
        });
      }, timeoutMs);
      timer.unref?.();

      this.pending.set(input.runId, {
        event,
        resolve,
        timer,
        cleanupAbort: () => input.signal.removeEventListener("abort", onAbort),
      });
    });
  }
}
