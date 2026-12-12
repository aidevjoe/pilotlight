import {
  DEFAULT_HEADLESS_POOL_ID,
  type NotificationChannelAdapter,
  type NotificationChannelConfig,
  type NotificationChannelType,
  type NotificationDeliveryLog,
  type NotificationEvent,
  type NotificationServiceContract,
  type NotificationSeverity,
} from "@pilot/contracts";
import type {
  NotificationRepository,
  NotificationRuleRecord,
  NotificationRuleRepository,
  NotifyRuleEventType,
} from "@pilot/storage";
import type { TypedEventBus } from "../event-bus.js";
import { inQuietHours } from "../time-utils.js";
import { createDefaultNotificationAdapters } from "./adapters.js";

const SEVERITY_RANK: Readonly<Record<NotificationSeverity, number>> = {
  info: 0,
  warn: 1,
  error: 2,
  critical: 3,
};

function parseHmMinutes(hm: string): number | undefined {
  const m = /^(\d{1,2}):(\d{1,2})$/.exec(hm.trim());
  if (!m) {
    return undefined;
  }
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) {
    return undefined;
  }
  return h * 60 + min;
}

function isWithinRuleQuiet(nowMs: number, rule: NotificationRuleRecord): boolean {
  if (!rule.quietStart || !rule.quietEnd) {
    return false;
  }
  const start = parseHmMinutes(rule.quietStart);
  const end = parseHmMinutes(rule.quietEnd);
  if (start === undefined || end === undefined || start === end) {
    return false;
  }
  const d = new Date(nowMs);
  const cur = d.getHours() * 60 + d.getMinutes();
  if (start < end) {
    return cur >= start && cur < end;
  }
  return cur >= start || cur < end;
}

export interface NotificationServiceOptions {
  notificationRepo: NotificationRepository;
  ruleRepo?: NotificationRuleRepository;
  adapters?: Map<NotificationChannelType, NotificationChannelAdapter>;
  dedupWindowMs?: number;
  quietHours?: readonly [number, number];
  nowFn?: () => number;
}

export class NotificationService implements NotificationServiceContract {
  private readonly repo: NotificationRepository;
  private readonly ruleRepo?: NotificationRuleRepository;
  private readonly adapters: Map<NotificationChannelType, NotificationChannelAdapter>;
  private readonly dedupWindowMs: number;
  private readonly quietHours?: readonly [number, number];
  private readonly nowFn: () => number;
  private readonly ruleCooldowns = new Map<string, number>();

  constructor(options: NotificationServiceOptions) {
    this.repo = options.notificationRepo;
    this.ruleRepo = options.ruleRepo;
    this.adapters = options.adapters ?? createDefaultNotificationAdapters();
    this.dedupWindowMs = Math.max(0, options.dedupWindowMs ?? 600_000);
    this.quietHours = options.quietHours;
    this.nowFn = options.nowFn ?? Date.now;
  }

  attachToEventBus(eventBus: TypedEventBus): () => void {
    return eventBus.on("notification:emit", (event) => {
      void this.emit(event);
    });
  }

  private resolveTargetChannels(
    event: NotificationEvent,
    allChannels: NotificationChannelConfig[],
    nowMs: number,
  ): { targets: NotificationChannelConfig[]; suppressedReason?: string } {
    if (!this.ruleRepo) {
      return { targets: allChannels };
    }
    const rules = this.ruleRepo.list({ enabledOnly: true });
    if (rules.length === 0) {
      return { targets: allChannels };
    }

    const eventKind =
      typeof event.metadata?.eventType === "string"
        ? (event.metadata.eventType as NotifyRuleEventType)
        : undefined;

    const matchedChannelIds = new Set<string>();
    let matchedAnyRule = false;
    let suppressedByQuiet = false;
    let suppressedByCooldown = false;

    for (const rule of rules) {
      if (SEVERITY_RANK[event.severity] < SEVERITY_RANK[rule.minSeverity]) {
        continue;
      }
      const effectiveTargetId =
        event.targetId || (event.targetKind === "headless" ? DEFAULT_HEADLESS_POOL_ID : "");
      if (rule.targetIds.length > 0 && !rule.targetIds.includes(effectiveTargetId)) {
        continue;
      }
      if (rule.events.length > 0 && (!eventKind || !rule.events.includes(eventKind))) {
        continue;
      }
      matchedAnyRule = true;
      if (event.severity !== "critical" && isWithinRuleQuiet(nowMs, rule)) {
        suppressedByQuiet = true;
        continue;
      }
      if (rule.cooldownSeconds > 0) {
        const key = `${rule.ruleId}:${event.targetId ?? "*"}:${event.dedupKey ?? event.title}`;
        const expiresAt = this.ruleCooldowns.get(key) ?? 0;
        if (expiresAt > nowMs) {
          suppressedByCooldown = true;
          continue;
        }
        this.ruleCooldowns.set(key, nowMs + rule.cooldownSeconds * 1000);
        if (this.ruleCooldowns.size > 512) {
          for (const [k, exp] of this.ruleCooldowns) {
            if (exp <= nowMs) {
              this.ruleCooldowns.delete(k);
            }
          }
        }
      }
      if (rule.channelIds.length === 0) {
        for (const ch of allChannels) {
          matchedChannelIds.add(ch.channelId);
        }
      } else {
        for (const cid of rule.channelIds) {
          matchedChannelIds.add(cid);
        }
      }
    }

    if (!matchedAnyRule) {
      return { targets: [], suppressedReason: "No enabled notification rule matched" };
    }
    if (matchedChannelIds.size === 0) {
      return {
        targets: [],
        suppressedReason: suppressedByQuiet
          ? "Suppressed by rule quiet hours"
          : suppressedByCooldown
            ? "Suppressed by rule cooldown window"
            : "Rule matched no enabled channels",
      };
    }

    return {
      targets: allChannels.filter((ch) => matchedChannelIds.has(ch.channelId)),
    };
  }

  async emit(event: NotificationEvent): Promise<void> {
    const channels = this.repo.listChannels({ enabledOnly: true });
    if (channels.length === 0) {
      return;
    }

    const nowMs = this.nowFn();

    if (this.quietHours && event.severity !== "critical" && inQuietHours(nowMs, this.quietHours)) {
      for (const ch of channels) {
        this.repo.appendLog({
          channelId: ch.channelId,
          dedupKey: event.dedupKey,
          severity: event.severity,
          title: event.title,
          status: "suppressed",
          errorMessage: "Suppressed by quiet hours",
          createdAt: nowMs,
        });
      }
      return;
    }

    const resolved = this.resolveTargetChannels(event, channels, nowMs);
    if (resolved.targets.length === 0) {
      if (resolved.suppressedReason && channels[0]) {
        this.repo.appendLog({
          channelId: channels[0].channelId,
          dedupKey: event.dedupKey,
          severity: event.severity,
          title: event.title,
          status: "suppressed",
          errorMessage: resolved.suppressedReason,
          createdAt: nowMs,
        });
      }
      return;
    }

    if (event.dedupKey && this.dedupWindowMs > 0) {
      const recent = this.repo.findRecentByDedupKey(event.dedupKey, nowMs - this.dedupWindowMs);
      if (recent) {
        this.repo.appendLog({
          channelId: recent.channelId,
          dedupKey: event.dedupKey,
          severity: event.severity,
          title: event.title,
          status: "deduped",
          errorMessage: `Suppressed by ${Math.round(this.dedupWindowMs / 1000)}s dedup window`,
          createdAt: nowMs,
        });
        return;
      }
    }

    await Promise.allSettled(
      resolved.targets.map(async (channel) => {
        const adapter = this.adapters.get(channel.type);
        if (!adapter) {
          this.repo.appendLog({
            channelId: channel.channelId,
            dedupKey: event.dedupKey,
            severity: event.severity,
            title: event.title,
            status: "failed",
            errorMessage: `Unknown notification channel type: ${channel.type}`,
          });
          return;
        }
        try {
          await adapter.send(channel, event);
          this.repo.appendLog({
            channelId: channel.channelId,
            dedupKey: event.dedupKey,
            severity: event.severity,
            title: event.title,
            status: "sent",
            createdAt: nowMs,
          });
        } catch (error) {
          this.repo.appendLog({
            channelId: channel.channelId,
            dedupKey: event.dedupKey,
            severity: event.severity,
            title: event.title,
            status: "failed",
            errorMessage: error instanceof Error ? error.message : String(error),
            createdAt: nowMs,
          });
        }
      }),
    );
  }

  async sendTest(
    channelId: string,
    message = "Pilotlight test notification",
  ): Promise<NotificationDeliveryLog> {
    const channel = this.repo.listChannels().find((item) => item.channelId === channelId);
    if (!channel) {
      throw new Error(`Notification channel not found: ${channelId}`);
    }
    const adapter = this.adapters.get(channel.type);
    if (!adapter) {
      throw new Error(`Unsupported notification channel type: ${channel.type}`);
    }
    const event: NotificationEvent = {
      title: "Test Notification",
      body: message,
      severity: "info",
      ts: this.nowFn(),
    };
    try {
      await adapter.send(channel, event);
      return this.repo.appendLog({
        channelId: channel.channelId,
        severity: event.severity,
        title: event.title,
        status: "sent",
      });
    } catch (error) {
      return this.repo.appendLog({
        channelId: channel.channelId,
        severity: event.severity,
        title: event.title,
        status: "failed",
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
