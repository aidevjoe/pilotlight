import {
  type AppLocale,
  type DailyDigestReport,
  DEFAULT_HEADLESS_POOL_ID,
  type NotificationAttachment,
  type NotificationChannelAdapter,
  type NotificationChannelConfig,
  type NotificationChannelType,
  type NotificationDeliveryLog,
  type NotificationDigestConfig,
  type NotificationDigestStatus,
  type NotificationEvent,
  type NotificationServiceContract,
  type NotificationSeverity,
  type QuietDigestBufferEntry,
  type TargetKind,
} from "@pilot/contracts";
import type {
  NotificationRepository,
  NotificationRuleRecord,
  NotificationRuleRepository,
  NotifyRuleEventType,
  RunRecord,
  WebPushRepository,
} from "@pilot/storage";
import type { TypedEventBus } from "../event-bus.js";
import { createMessageCatalog } from "../i18n.js";
import { inQuietHours } from "../time-utils.js";
import { createDefaultNotificationAdapters } from "./adapters.js";
import {
  buildDailyDigestReport,
  buildQuietDigestEvent,
  formatLocalDateKey,
  resolveLocalDayWindow,
} from "./digest.js";
import { renderNotificationTemplate } from "./template.js";

const tService = createMessageCatalog({
  "en-US": {
    "notify.service.testTitle": "Test Notification",
    "notify.service.testBody": "Pilotlight test notification",
  },
  "zh-CN": {
    "notify.service.testTitle": "测试通知",
    "notify.service.testBody": "Pilotlight 测试通知",
  },
});

const SEVERITY_RANK: Readonly<Record<NotificationSeverity, number>> = {
  info: 0,
  warn: 1,
  error: 2,
  critical: 3,
};

const SCREENSHOT_ELIGIBLE_EVENTS = new Set(["run.failed"]);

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
  webPushRepo?: WebPushRepository;
  adapters?: Map<NotificationChannelType, NotificationChannelAdapter>;
  dedupWindowMs?: number;
  quietHours?: readonly [number, number];
  nowFn?: () => number;
  /** 可选：为带 runId 的失败/受阻告警自动加载最新截图 Artifact 或失败快照 */
  resolveRunAttachments?: (
    runId: string,
    event: NotificationEvent,
  ) => Promise<NotificationAttachment[] | undefined> | NotificationAttachment[] | undefined;
  /** 可选：为每日汇总（日报）查询指定时间窗口内的运行记录 */
  listRunsForDigest?: (windowStartMs: number, windowEndMs: number) => RunRecord[];
  /** 可选：读取后台语言配置（用于日报与免打扰汇总文案国际化） */
  getLocale?: () => AppLocale;
  /** 可选：解析系统配置的外部访问根地址（用于通知外链与 VAPID subject） */
  getPublicBaseUrl?: () => string | undefined;
  /** 可选：解析设备/目标的可读显示名称（用于日报失败摘要） */
  resolveTargetName?: (targetKind: TargetKind, targetId: string) => string | undefined;
}

export interface SendDailyDigestResult {
  sent: boolean;
  skippedReason?: string;
  report: DailyDigestReport;
  deliveredChannels: number;
  failedChannels: number;
}

export interface FlushQuietDigestResult {
  flushedEntries: number;
  deliveredChannels: number;
  failedChannels: number;
}

export class NotificationService implements NotificationServiceContract {
  private readonly repo: NotificationRepository;
  private readonly ruleRepo?: NotificationRuleRepository;
  private readonly adapters: Map<NotificationChannelType, NotificationChannelAdapter>;
  private readonly dedupWindowMs: number;
  private readonly quietHours?: readonly [number, number];
  private readonly nowFn: () => number;
  private readonly resolveRunAttachments?: NotificationServiceOptions["resolveRunAttachments"];
  private readonly listRunsForDigest?: NotificationServiceOptions["listRunsForDigest"];
  private readonly getLocale?: NotificationServiceOptions["getLocale"];
  private readonly resolveTargetName?: NotificationServiceOptions["resolveTargetName"];
  private readonly ruleCooldowns = new Map<string, number>();
  private readonly quietFlushRetryAfterMs = new Map<string, number>();
  private dailyDigestRetryAfterMs = 0;
  private sendingDailyPromise?: Promise<SendDailyDigestResult>;
  private flushingQuietPromise?: Promise<FlushQuietDigestResult>;

  constructor(options: NotificationServiceOptions) {
    this.repo = options.notificationRepo;
    this.ruleRepo = options.ruleRepo;
    this.adapters =
      options.adapters ??
      createDefaultNotificationAdapters({
        webPushRepo: options.webPushRepo,
        getPublicBaseUrl: options.getPublicBaseUrl,
        getLocale: options.getLocale,
      });
    this.dedupWindowMs = Math.max(0, options.dedupWindowMs ?? 600_000);
    this.quietHours = options.quietHours;
    this.nowFn = options.nowFn ?? Date.now;
    this.resolveRunAttachments = options.resolveRunAttachments;
    this.listRunsForDigest = options.listRunsForDigest;
    this.getLocale = options.getLocale;
    this.resolveTargetName = options.resolveTargetName;
  }

  attachToEventBus(eventBus: TypedEventBus): () => void {
    return eventBus.on("notification:emit", (event) => {
      void this.emit(event);
    });
  }

  private renderForRule(
    event: NotificationEvent,
    rule?: NotificationRuleRecord,
  ): NotificationEvent {
    if (!rule || (!rule.titleTemplate && !rule.bodyTemplate)) {
      return event;
    }
    return {
      ...event,
      title: rule.titleTemplate
        ? renderNotificationTemplate(rule.titleTemplate, event, 300) || event.title
        : event.title,
      body: rule.bodyTemplate
        ? renderNotificationTemplate(rule.bodyTemplate, event, 4000) || event.body
        : event.body,
    };
  }

  private resolveTargetChannels(
    event: NotificationEvent,
    allChannels: NotificationChannelConfig[],
    nowMs: number,
  ): {
    targets: Array<{ channel: NotificationChannelConfig; rule?: NotificationRuleRecord }>;
    quietDeferred: Array<{ channel: NotificationChannelConfig; rule: NotificationRuleRecord }>;
    cooldownUpdates: Array<{ key: string; expiresAt: number }>;
    suppressedReason?: string;
  } {
    const eventKind =
      typeof event.metadata?.eventType === "string"
        ? (event.metadata.eventType as NotifyRuleEventType)
        : undefined;

    if (!this.ruleRepo) {
      if (eventKind === "run.finished") {
        return {
          targets: [],
          quietDeferred: [],
          cooldownUpdates: [],
        };
      }
      return {
        targets: allChannels.map((channel) => ({ channel })),
        quietDeferred: [],
        cooldownUpdates: [],
      };
    }
    const rules = this.ruleRepo.list({ enabledOnly: true });
    if (rules.length === 0) {
      return {
        targets: [],
        quietDeferred: [],
        cooldownUpdates: [],
        ...(eventKind === "run.finished"
          ? {}
          : { suppressedReason: "No enabled notification rule configured" }),
      };
    }

    const matchedChannelRules = new Map<string, NotificationRuleRecord>();
    const quietChannelRules = new Map<string, NotificationRuleRecord>();
    const enabledChannelIds = new Set(allChannels.map((ch) => ch.channelId));
    const cooldownUpdates: Array<{ key: string; expiresAt: number }> = [];
    let matchedAnyRule = false;
    let suppressedByQuiet = false;
    let suppressedByCooldown = false;

    const assignChannelRule = (
      targetMap: Map<string, NotificationRuleRecord>,
      channelId: string,
      rule: NotificationRuleRecord,
    ) => {
      const prev = targetMap.get(channelId);
      if (!prev) {
        targetMap.set(channelId, rule);
        return;
      }
      const prevHasTpl = Boolean(prev.titleTemplate || prev.bodyTemplate);
      const nextHasTpl = Boolean(rule.titleTemplate || rule.bodyTemplate);
      if (!prevHasTpl && nextHasTpl) {
        targetMap.set(channelId, rule);
      }
    };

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
        if (rule.channelIds.length === 0) {
          for (const ch of allChannels) {
            assignChannelRule(quietChannelRules, ch.channelId, rule);
          }
        } else {
          for (const cid of rule.channelIds) {
            assignChannelRule(quietChannelRules, cid, rule);
          }
        }
        continue;
      }
      const ruleHasEnabledChannel =
        rule.channelIds.length === 0
          ? allChannels.length > 0
          : rule.channelIds.some((cid) => enabledChannelIds.has(cid));
      if (rule.cooldownSeconds > 0) {
        const key = `${rule.ruleId}:${event.targetId ?? "*"}:${event.dedupKey ?? event.title}`;
        const expiresAt = this.ruleCooldowns.get(key) ?? 0;
        if (expiresAt > nowMs) {
          suppressedByCooldown = true;
          continue;
        }
        if (ruleHasEnabledChannel) {
          cooldownUpdates.push({ key, expiresAt: nowMs + rule.cooldownSeconds * 1000 });
        }
      }
      if (rule.channelIds.length === 0) {
        for (const ch of allChannels) {
          assignChannelRule(matchedChannelRules, ch.channelId, rule);
        }
      } else {
        for (const cid of rule.channelIds) {
          assignChannelRule(matchedChannelRules, cid, rule);
        }
      }
    }

    const targets: Array<{ channel: NotificationChannelConfig; rule?: NotificationRuleRecord }> =
      [];
    const quietDeferred: Array<{
      channel: NotificationChannelConfig;
      rule: NotificationRuleRecord;
    }> = [];

    for (const ch of allChannels) {
      const activeRule = matchedChannelRules.get(ch.channelId);
      if (activeRule) {
        targets.push({ channel: ch, rule: activeRule });
        continue;
      }
      const quietRule = quietChannelRules.get(ch.channelId);
      if (quietRule) {
        quietDeferred.push({ channel: ch, rule: quietRule });
      }
    }

    if (!matchedAnyRule) {
      return {
        targets: [],
        quietDeferred: [],
        cooldownUpdates: [],
        ...(eventKind === "run.finished"
          ? {}
          : { suppressedReason: "No enabled notification rule matched" }),
      };
    }
    if (targets.length === 0) {
      return {
        targets: [],
        quietDeferred,
        cooldownUpdates: [],
        suppressedReason: suppressedByQuiet
          ? "Suppressed by rule quiet hours"
          : suppressedByCooldown
            ? "Suppressed by rule cooldown window"
            : "Rule matched no enabled channels",
      };
    }
    return { targets, quietDeferred, cooldownUpdates };
  }

  private enqueueQuietForChannel(
    channel: NotificationChannelConfig,
    event: NotificationEvent,
    nowMs: number,
    maxItems: number,
    rule?: NotificationRuleRecord,
  ): void {
    const rendered = this.renderForRule(event, rule);
    const eventType =
      typeof event.metadata?.eventType === "string" ? event.metadata.eventType : undefined;
    this.repo.enqueueQuietDigest(
      {
        channelId: channel.channelId,
        ...(rule ? { ruleId: rule.ruleId, quietEnd: rule.quietEnd } : {}),
        severity: rendered.severity,
        title: rendered.title,
        body: rendered.body,
        ...(eventType ? { eventType } : {}),
        ...(rendered.targetKind ? { targetKind: rendered.targetKind } : {}),
        ...(rendered.targetId ? { targetId: rendered.targetId } : {}),
        ...(rendered.runId ? { runId: rendered.runId } : {}),
        ...(rendered.dedupKey ? { dedupKey: rendered.dedupKey } : {}),
        createdAt: nowMs,
      },
      maxItems,
    );
    this.repo.appendLog({
      channelId: channel.channelId,
      dedupKey: rendered.dedupKey,
      severity: rendered.severity,
      title: rendered.title,
      body: rendered.body,
      runId: rendered.runId,
      status: "queued",
      errorMessage: rule
        ? `Buffered during rule quiet hours (until ${rule.quietEnd ?? "end"})`
        : "Buffered during quiet hours",
      createdAt: nowMs,
    });
  }

  private async deliverToChannel(
    channel: NotificationChannelConfig,
    event: NotificationEvent,
    nowMs: number,
  ): Promise<boolean> {
    const adapter = this.adapters.get(channel.type);
    if (!adapter) {
      this.repo.appendLog({
        channelId: channel.channelId,
        dedupKey: event.dedupKey,
        severity: event.severity,
        title: event.title,
        body: event.body,
        runId: event.runId,
        status: "failed",
        errorMessage: `Unknown notification channel type: ${channel.type}`,
        createdAt: nowMs,
      });
      return false;
    }
    try {
      await adapter.send(channel, event);
      this.repo.appendLog({
        channelId: channel.channelId,
        dedupKey: event.dedupKey,
        severity: event.severity,
        title: event.title,
        body: event.body,
        runId: event.runId,
        status: "sent",
        createdAt: nowMs,
      });
      return true;
    } catch (error) {
      this.repo.appendLog({
        channelId: channel.channelId,
        dedupKey: event.dedupKey,
        severity: event.severity,
        title: event.title,
        body: event.body,
        runId: event.runId,
        status: "failed",
        errorMessage: error instanceof Error ? error.message : String(error),
        createdAt: nowMs,
      });
      return false;
    }
  }

  private async maybeAttachFailureScreenshots(
    event: NotificationEvent,
    digestCfg: NotificationDigestConfig,
  ): Promise<NotificationEvent> {
    if (
      !this.resolveRunAttachments ||
      !event.runId ||
      !digestCfg.attachFailureScreenshots ||
      (event.attachments && event.attachments.length > 0)
    ) {
      return event;
    }
    const eventKind =
      typeof event.metadata?.eventType === "string" ? event.metadata.eventType : undefined;
    const eligible =
      (eventKind !== undefined && SCREENSHOT_ELIGIBLE_EVENTS.has(eventKind)) ||
      event.severity === "error" ||
      event.severity === "critical";
    if (!eligible) {
      return event;
    }
    try {
      const attachments = await this.resolveRunAttachments(event.runId, event);
      if (attachments && attachments.length > 0) {
        return { ...event, attachments };
      }
    } catch {
      // 读取截图失败不应阻塞告警发送
    }
    return event;
  }

  async emit(event: NotificationEvent): Promise<void> {
    const channels = this.repo.listChannels({ enabledOnly: true });
    if (channels.length === 0) {
      return;
    }

    const nowMs = this.nowFn();

    // 审批等强交互请求走必达直通：绕过规则匹配、免打扰、冷却与去重窗口，直投全部已启用渠道
    if (event.bypassRules) {
      await Promise.allSettled(
        channels.map(async (channel) => {
          await this.deliverToChannel(channel, event, nowMs);
        }),
      );
      return;
    }

    const digestCfg = this.repo.getDigestConfig();

    if (this.quietHours && event.severity !== "critical" && inQuietHours(nowMs, this.quietHours)) {
      if (digestCfg.bufferQuietHours) {
        for (const ch of channels) {
          this.enqueueQuietForChannel(ch, event, nowMs, digestCfg.maxQuietItems);
        }
      } else {
        for (const ch of channels) {
          this.repo.appendLog({
            channelId: ch.channelId,
            dedupKey: event.dedupKey,
            severity: event.severity,
            title: event.title,
            body: event.body,
            runId: event.runId,
            status: "suppressed",
            errorMessage: "Suppressed by quiet hours",
            createdAt: nowMs,
          });
        }
      }
      return;
    }

    const resolved = this.resolveTargetChannels(event, channels, nowMs);

    if (resolved.quietDeferred.length > 0 && digestCfg.bufferQuietHours) {
      for (const { channel, rule } of resolved.quietDeferred) {
        this.enqueueQuietForChannel(channel, event, nowMs, digestCfg.maxQuietItems, rule);
      }
    }

    if (resolved.targets.length === 0) {
      if (
        resolved.suppressedReason &&
        channels[0] &&
        !(resolved.quietDeferred.length > 0 && digestCfg.bufferQuietHours)
      ) {
        this.repo.appendLog({
          channelId: channels[0].channelId,
          dedupKey: event.dedupKey,
          severity: event.severity,
          title: event.title,
          body: event.body,
          runId: event.runId,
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
          body: event.body,
          runId: event.runId,
          status: "deduped",
          errorMessage: `Suppressed by ${Math.round(this.dedupWindowMs / 1000)}s dedup window`,
          createdAt: nowMs,
        });
        return;
      }
    }

    for (const { key, expiresAt } of resolved.cooldownUpdates) {
      this.ruleCooldowns.set(key, expiresAt);
    }
    if (this.ruleCooldowns.size > 512) {
      for (const [k, exp] of this.ruleCooldowns) {
        if (exp <= nowMs) {
          this.ruleCooldowns.delete(k);
        }
      }
    }

    const enrichedEvent = await this.maybeAttachFailureScreenshots(event, digestCfg);

    await Promise.allSettled(
      resolved.targets.map(async ({ channel, rule }) => {
        const renderedEvent = this.renderForRule(enrichedEvent, rule);
        await this.deliverToChannel(channel, renderedEvent, nowMs);
      }),
    );
  }

  // ── Digest Configuration & Execution ───────────────────────────────────────

  getDigestConfig(): NotificationDigestConfig {
    return this.repo.getDigestConfig();
  }

  updateDigestConfig(patch: Partial<NotificationDigestConfig>): NotificationDigestConfig {
    return this.repo.saveDigestConfig(patch);
  }

  getDigestStatus(): NotificationDigestStatus {
    const config = this.repo.getDigestConfig();
    const state = this.repo.getDigestState();
    return {
      config,
      queuedQuietCount: this.repo.countQuietDigest(),
      ...(state.lastDailyDigestDate ? { lastDailyDigestDate: state.lastDailyDigestDate } : {}),
      ...(state.lastDailyDigestSentAt !== undefined
        ? { lastDailyDigestSentAt: state.lastDailyDigestSentAt }
        : {}),
      ...(state.lastQuietFlushAt !== undefined ? { lastQuietFlushAt: state.lastQuietFlushAt } : {}),
    };
  }

  previewDailyDigest(nowMs = this.nowFn()): DailyDigestReport {
    const cfg = this.repo.getDigestConfig();
    const { windowStartMs, windowEndMs } = resolveLocalDayWindow(nowMs);
    const runs = this.listRunsForDigest ? this.listRunsForDigest(windowStartMs, windowEndMs) : [];
    return buildDailyDigestReport(runs, {
      nowMs,
      windowStartMs,
      windowEndMs,
      includeRunOutputs: cfg.includeRunOutputs,
      locale: this.getLocale?.(),
      resolveTargetName: this.resolveTargetName,
    });
  }

  async sendDailyDigest(options?: {
    nowMs?: number;
    force?: boolean;
    channelIds?: string[];
  }): Promise<SendDailyDigestResult> {
    if (this.sendingDailyPromise) {
      return this.sendingDailyPromise;
    }
    const task = this.runSendDailyDigest(options).finally(() => {
      if (this.sendingDailyPromise === task) {
        this.sendingDailyPromise = undefined;
      }
    });
    this.sendingDailyPromise = task;
    return task;
  }

  private async runSendDailyDigest(options?: {
    nowMs?: number;
    force?: boolean;
    channelIds?: string[];
  }): Promise<SendDailyDigestResult> {
    const nowMs = options?.nowMs ?? this.nowFn();
    const force = options?.force === true;
    const cfg = this.repo.getDigestConfig();
    const report = this.previewDailyDigest(nowMs);

    if (!force && cfg.skipIfEmpty && report.totalRuns === 0) {
      this.repo.saveDigestState({ lastDailyDigestDate: report.date });
      return {
        sent: false,
        skippedReason: "No runs recorded in today's window",
        report,
        deliveredChannels: 0,
        failedChannels: 0,
      };
    }

    const enabledChannels = this.repo.listChannels({ enabledOnly: true });
    const selectedIds = options?.channelIds ?? cfg.channelIds;
    const targets =
      selectedIds.length > 0
        ? enabledChannels.filter((ch) => selectedIds.includes(ch.channelId))
        : enabledChannels;

    if (targets.length === 0) {
      return {
        sent: false,
        skippedReason: "No enabled target notification channels configured",
        report,
        deliveredChannels: 0,
        failedChannels: 0,
      };
    }

    const event: NotificationEvent = {
      title: report.title,
      body: report.body,
      severity: report.failedCount > 0 ? "warn" : "info",
      dedupKey: `digest.daily:${report.date}`,
      actionUrl: "/#/settings/notifications-digest",
      metadata: {
        eventType: "digest.daily",
        date: report.date,
        totalRuns: report.totalRuns,
        successCount: report.successCount,
        failedCount: report.failedCount,
      },
      ts: nowMs,
    };

    let deliveredChannels = 0;
    let failedChannels = 0;
    await Promise.allSettled(
      targets.map(async (ch) => {
        const ok = await this.deliverToChannel(ch, event, nowMs);
        if (ok) deliveredChannels += 1;
        else failedChannels += 1;
      }),
    );

    if (deliveredChannels > 0) {
      this.dailyDigestRetryAfterMs = 0;
      this.repo.saveDigestState({
        lastDailyDigestDate: report.date,
        lastDailyDigestSentAt: nowMs,
      });
    } else if (!force && failedChannels > 0) {
      // 所有渠道均投递失败时退避 15 分钟再重试，避免单次瞬断导致当日日报永久丢失
      this.dailyDigestRetryAfterMs = nowMs + 15 * 60_000;
    }

    return {
      sent: deliveredChannels > 0,
      report,
      deliveredChannels,
      failedChannels,
    };
  }

  async flushQuietDigest(options?: {
    nowMs?: number;
    force?: boolean;
  }): Promise<FlushQuietDigestResult> {
    if (this.flushingQuietPromise) {
      return this.flushingQuietPromise;
    }
    const task = this.runFlushQuietDigest(options).finally(() => {
      if (this.flushingQuietPromise === task) {
        this.flushingQuietPromise = undefined;
      }
    });
    this.flushingQuietPromise = task;
    return task;
  }

  private async runFlushQuietDigest(options?: {
    nowMs?: number;
    force?: boolean;
  }): Promise<FlushQuietDigestResult> {
    const nowMs = options?.nowMs ?? this.nowFn();
    const force = options?.force === true;
    const entries = this.repo.listQuietDigest({ limit: 1000 });
    if (entries.length === 0) {
      return { flushedEntries: 0, deliveredChannels: 0, failedChannels: 0 };
    }

    if (!force && this.quietHours && inQuietHours(nowMs, this.quietHours)) {
      return { flushedEntries: 0, deliveredChannels: 0, failedChannels: 0 };
    }

    const ruleMap = new Map<string, NotificationRuleRecord>();
    if (this.ruleRepo) {
      for (const r of this.ruleRepo.list()) {
        ruleMap.set(r.ruleId, r);
      }
    }

    const readyByChannel = new Map<string, QuietDigestBufferEntry[]>();
    for (const entry of entries) {
      if (!force && entry.ruleId) {
        const rule = ruleMap.get(entry.ruleId);
        if (rule?.enabled && isWithinRuleQuiet(nowMs, rule)) {
          continue;
        }
      }
      let list = readyByChannel.get(entry.channelId);
      if (!list) {
        list = [];
        readyByChannel.set(entry.channelId, list);
      }
      list.push(entry);
    }

    if (readyByChannel.size === 0) {
      return { flushedEntries: 0, deliveredChannels: 0, failedChannels: 0 };
    }

    const enabledChannelMap = new Map(
      this.repo.listChannels({ enabledOnly: true }).map((ch) => [ch.channelId, ch]),
    );

    let flushedEntries = 0;
    let deliveredChannels = 0;
    let failedChannels = 0;

    for (const [channelId, chEntries] of readyByChannel.entries()) {
      const ids = chEntries.map((e) => e.id);
      const channel = enabledChannelMap.get(channelId);
      if (!channel) {
        // 渠道已删除或停用，直接清理无效缓冲
        this.repo.deleteQuietDigestByIds(ids);
        this.quietFlushRetryAfterMs.delete(channelId);
        flushedEntries += ids.length;
        continue;
      }
      if (!force) {
        const retryAfter = this.quietFlushRetryAfterMs.get(channelId) ?? 0;
        if (nowMs < retryAfter) {
          continue;
        }
      }
      const digestEvent = buildQuietDigestEvent(chEntries, nowMs, this.getLocale?.());
      const ok = await this.deliverToChannel(channel, digestEvent, nowMs);
      if (ok) {
        this.repo.deleteQuietDigestByIds(ids);
        this.quietFlushRetryAfterMs.delete(channelId);
        flushedEntries += ids.length;
        deliveredChannels += 1;
      } else {
        failedChannels += 1;
        if (!force) {
          // 投递失败时按渠道退避 5 分钟，避免每 30 秒重试刷爆投递日志
          this.quietFlushRetryAfterMs.set(channelId, nowMs + 5 * 60_000);
        }
      }
    }

    if (deliveredChannels > 0) {
      this.repo.saveDigestState({ lastQuietFlushAt: nowMs });
    }

    return { flushedEntries, deliveredChannels, failedChannels };
  }

  /**
   * 周期性调度检查：
   * 1) 若免打扰窗口已结束，自动汇总补发静默期缓存通知；
   * 2) 若每日汇总已启用、到达或超过设定时间且当天尚未发送，自动推送当日汇总日报。
   */
  async tickDigest(nowMs = this.nowFn()): Promise<{ quietFlushed: number; dailySent: boolean }> {
    const quietRes = await this.flushQuietDigest({ nowMs, force: false });

    let dailySent = false;
    const cfg = this.repo.getDigestConfig();
    if (cfg.enabled) {
      const targetMinutes = parseHmMinutes(cfg.dailyTime);
      if (targetMinutes !== undefined) {
        const d = new Date(nowMs);
        const curMinutes = d.getHours() * 60 + d.getMinutes();
        const today = formatLocalDateKey(nowMs);
        const state = this.repo.getDigestState();
        if (
          curMinutes >= targetMinutes &&
          state.lastDailyDigestDate !== today &&
          nowMs >= this.dailyDigestRetryAfterMs
        ) {
          const enabledChannels = this.repo.listChannels({ enabledOnly: true });
          const hasTargetChannel =
            cfg.channelIds.length > 0
              ? enabledChannels.some((ch) => cfg.channelIds.includes(ch.channelId))
              : enabledChannels.length > 0;
          if (hasTargetChannel) {
            const res = await this.sendDailyDigest({ nowMs, force: false });
            dailySent = res.sent;
          }
        }
      }
    }

    return {
      quietFlushed: quietRes.flushedEntries,
      dailySent,
    };
  }

  async sendTest(channelId: string, message?: string): Promise<NotificationDeliveryLog> {
    const channel = this.repo.listChannels().find((item) => item.channelId === channelId);
    if (!channel) {
      throw new Error(`Notification channel not found: ${channelId}`);
    }
    const adapter = this.adapters.get(channel.type);
    if (!adapter) {
      throw new Error(`Unsupported notification channel type: ${channel.type}`);
    }
    const locale = this.getLocale?.();
    const event: NotificationEvent = {
      title: tService(locale, "notify.service.testTitle"),
      body: message?.trim() ? message : tService(locale, "notify.service.testBody"),
      severity: "info",
      actionUrl: "/#/settings/notifications",
      ts: this.nowFn(),
    };
    try {
      await adapter.send(channel, event);
      return this.repo.appendLog({
        channelId: channel.channelId,
        severity: event.severity,
        title: event.title,
        body: event.body,
        status: "sent",
      });
    } catch (error) {
      return this.repo.appendLog({
        channelId: channel.channelId,
        severity: event.severity,
        title: event.title,
        body: event.body,
        status: "failed",
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
