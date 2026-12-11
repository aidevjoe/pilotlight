import type { IncomingMessage, ServerResponse } from "node:http";
import { HEADLESS_TARGET_ID } from "@pilot/contracts";
import type { TypedEventBus } from "@pilot/core";
import { applySecurityHeaders, sendJson } from "../http-utils.js";

interface SseClient {
  res: ServerResponse;
  deviceId?: string;
  runId?: string;
  targetType?: "device" | "headless";
}

const HEARTBEAT_INTERVAL_MS = 20_000;
const MAX_SSE_CLIENTS = 100;

export class SseEventHub {
  private readonly clients = new Set<SseClient>();
  private readonly unsubscribers: Array<() => void> = [];
  private readonly heartbeatTimer: NodeJS.Timeout;

  constructor(eventBus: TypedEventBus) {
    this.unsubscribers.push(
      eventBus.on("log", (payload) => {
        this.broadcast("log", payload, payload.deviceId, payload.runId);
      }),
      eventBus.on("run:updated", (payload) => {
        this.broadcast("run:updated", payload, payload.deviceId, payload.runId);
      }),
      eventBus.on("device:updated", (payload) => {
        this.broadcast("device:updated", payload, payload.deviceId, payload.activeRunId);
      }),
      eventBus.on("device:action", (payload) => {
        this.broadcast("device:action", payload, payload.deviceId, payload.runId);
      }),
      eventBus.on("human:intervention", (payload) => {
        this.broadcast("human:intervention", payload, payload.deviceId, payload.runId);
      }),
    );

    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients) {
        if (client.res.writableEnded || client.res.destroyed) {
          this.clients.delete(client);
          continue;
        }
        try {
          client.res.write(": heartbeat\n\n");
        } catch {
          this.clients.delete(client);
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref?.();
  }

  get subscriberCount(): number {
    return this.clients.size;
  }

  subscribe(req: IncomingMessage, res: ServerResponse): void {
    if (this.clients.size >= MAX_SSE_CLIENTS) {
      sendJson(res, 503, {
        error: "SSE_CAPACITY_EXCEEDED",
        message: "SSE connection limit reached; close unused tabs and retry",
      });
      return;
    }

    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const deviceId = url.searchParams.get("deviceId")?.trim() || undefined;
    const runId = url.searchParams.get("runId")?.trim() || undefined;
    const rawTargetType = url.searchParams.get("targetType")?.trim();
    const targetType =
      rawTargetType === "headless" || rawTargetType === "device" ? rawTargetType : undefined;

    res.statusCode = 200;
    applySecurityHeaders(res);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);

    const client: SseClient = { res, deviceId, runId, targetType };
    this.clients.add(client);

    const cleanup = () => {
      this.clients.delete(client);
    };
    req.on("close", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);
  }

  private broadcast(eventName: string, payload: unknown, deviceId?: string, runId?: string): void {
    if (this.clients.size === 0) {
      return;
    }
    const line = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of this.clients) {
      if (client.res.writableEnded || client.res.destroyed) {
        this.clients.delete(client);
        continue;
      }
      if (client.deviceId && client.deviceId !== deviceId) {
        continue;
      }
      const isHeadlessEvent = deviceId === HEADLESS_TARGET_ID;
      if (client.targetType === "headless" && !isHeadlessEvent) {
        continue;
      }
      if (client.targetType === "device" && (!deviceId || isHeadlessEvent)) {
        continue;
      }
      if (client.runId && client.runId !== runId) {
        continue;
      }
      try {
        client.res.write(line);
      } catch {
        this.clients.delete(client);
      }
    }
  }

  closeAll(): void {
    clearInterval(this.heartbeatTimer);
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    for (const client of this.clients) {
      if (!client.res.writableEnded) {
        client.res.end();
      }
    }
    this.clients.clear();
  }
}
