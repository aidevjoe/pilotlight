import type { IncomingMessage, ServerResponse } from "node:http";
import type { TargetKind } from "@pilot/contracts";
import type { TypedEventBus } from "@pilot/core";
import type { RunRepository } from "@pilot/storage";
import { applySecurityHeaders, sendJson } from "../http-utils.js";

interface SseClient {
  res: ServerResponse;
  targetKind?: TargetKind;
  targetId?: string;
  runId?: string;
}

const HEARTBEAT_INTERVAL_MS = 20_000;
const MAX_SSE_CLIENTS = 100;
const MAX_REPLAY_EVENTS = 500;

function parsePositiveSeq(raw: string | string[] | null | undefined): number | undefined {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (!val) return undefined;
  const parsed = Number(val.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.floor(parsed);
}

export class SseEventHub {
  private readonly clients = new Set<SseClient>();
  private readonly unsubscribers: Array<() => void> = [];
  private heartbeatTimer?: NodeJS.Timeout;

  constructor(
    eventBus: TypedEventBus,
    private readonly runRepo?: RunRepository,
  ) {
    this.unsubscribers.push(
      eventBus.on("log", (payload) => {
        this.broadcast(
          "log",
          payload,
          payload.targetKind,
          payload.targetId,
          payload.runId,
          payload.seq,
        );
      }),
      eventBus.on("run:updated", (payload) => {
        this.broadcast("run:updated", payload, payload.targetKind, payload.targetId, payload.runId);
      }),
      eventBus.on("device:updated", (payload) => {
        this.broadcast("device:updated", payload, "device", payload.deviceId, payload.activeRunId);
      }),
      eventBus.on("device:action", (payload) => {
        this.broadcast("device:action", payload, "device", payload.deviceId, payload.runId);
      }),
      eventBus.on("human:intervention", (payload) => {
        this.broadcast("human:intervention", payload, "device", payload.deviceId, payload.runId);
      }),
      eventBus.on("approval:updated", (payload) => {
        this.broadcast("approval:updated", payload);
      }),
      eventBus.on("script:updated", (payload) => {
        this.broadcast("script:updated", payload);
      }),
    );
  }

  private ensureHeartbeatTimer(): void {
    if (this.heartbeatTimer) {
      return;
    }
    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients) {
        if (client.res.writableEnded || client.res.destroyed) {
          this.clients.delete(client);
          continue;
        }
        try {
          client.res.write("event: heartbeat\ndata: {}\n\n");
        } catch {
          this.clients.delete(client);
        }
      }
      this.stopHeartbeatTimerIfIdle();
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeatTimerIfIdle(): void {
    if (this.clients.size === 0 && this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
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
    const targetId = url.searchParams.get("targetId")?.trim() || undefined;
    const runId = url.searchParams.get("runId")?.trim() || undefined;
    const rawTargetKind = url.searchParams.get("targetKind")?.trim();
    const targetKind: TargetKind | undefined =
      rawTargetKind === "headless" || rawTargetKind === "device" ? rawTargetKind : undefined;

    const headerSeq = parsePositiveSeq(req.headers?.["last-event-id"]);
    const querySeq = parsePositiveSeq(url.searchParams.get("sinceSeq"));
    const resumeSinceSeq =
      headerSeq !== undefined && querySeq !== undefined
        ? Math.max(headerSeq, querySeq)
        : (headerSeq ?? querySeq);

    res.statusCode = 200;
    applySecurityHeaders(res);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);

    // 断线补齐：根据 Last-Event-ID 或 ?sinceSeq= 补发错过的持久化日志事件
    if (resumeSinceSeq !== undefined && this.runRepo) {
      try {
        const missed = this.runRepo.queryEventsPage({
          targetKind,
          targetId,
          runId,
          sinceSeq: resumeSinceSeq,
          includeDebug: true,
          order: "asc",
          limit: MAX_REPLAY_EVENTS,
        });
        for (const evt of missed.items) {
          if (res.writableEnded || res.destroyed) break;
          const idLine = evt.seq !== undefined ? `id: ${evt.seq}\n` : "";
          res.write(`${idLine}event: log\ndata: ${JSON.stringify(evt)}\n\n`);
        }
      } catch {
        // 补发失败不应阻断实时连接建立
      }
    }

    const client: SseClient = { res, targetKind, targetId, runId };
    this.clients.add(client);
    this.ensureHeartbeatTimer();

    const cleanup = () => {
      this.clients.delete(client);
      this.stopHeartbeatTimerIfIdle();
    };
    req.on("close", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);
  }

  private broadcast(
    eventName: string,
    payload: unknown,
    targetKind?: TargetKind,
    targetId?: string,
    runId?: string,
    eventId?: number,
  ): void {
    if (this.clients.size === 0) {
      return;
    }
    const idPrefix = eventId !== undefined ? `id: ${eventId}\n` : "";
    const line = `${idPrefix}event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of this.clients) {
      if (client.res.writableEnded || client.res.destroyed) {
        this.clients.delete(client);
        continue;
      }
      if (client.targetKind && client.targetKind !== targetKind) {
        continue;
      }
      if (client.targetId && client.targetId !== targetId) {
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
    this.stopHeartbeatTimerIfIdle();
  }

  closeAll(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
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
