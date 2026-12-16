import {
  type DailyDigestReport,
  DEFAULT_HEADLESS_POOL_ID,
  DEFAULT_NOTIFICATION_DIGEST_CONFIG,
  type NotificationChannelConfig,
  type NotificationDeliveryLog,
  type NotificationDigestConfig,
} from "@pilot/contracts";
import { Edit3, Eye, Plus, Send, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { WebPushCard } from "../components/notifications/WebPushCard.js";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  FilterChip,
  Modal,
  PageHeader,
  SecretInput,
  TimeInput,
  ToggleSwitch,
} from "../components/ui/index.js";
import { api, type NotificationRuleItem } from "../lib/api/client.js";
import { type StaticMessageKey, type TranslateFn, useI18n } from "../lib/i18n/index.js";
import { useAppStore } from "../lib/store.js";

const COMMON_RULE_EVENTS: ReadonlyArray<{ id: string; labelKey: StaticMessageKey }> = [
  { id: "run.failed", labelKey: "notify.event.runFailed" },
  { id: "run.finished", labelKey: "notify.event.runFinished" },
  { id: "patrol.blocked", labelKey: "notify.event.patrolBlocked" },
  { id: "device.offline", labelKey: "notify.event.deviceOffline" },
  { id: "script.notify", labelKey: "notify.event.scriptNotify" },
  { id: "recovery.skipped", labelKey: "notify.event.recoverySkipped" },
  { id: "watchdog.stale", labelKey: "notify.event.watchdogStale" },
  { id: "asset.invalid", labelKey: "notify.event.assetInvalid" },
];

const CHANNEL_TYPE_LABEL_KEYS: Record<NotificationChannelConfig["type"], StaticMessageKey> = {
  bark: "notify.channelType.bark",
  feishu: "notify.channelType.feishu",
  dingtalk: "notify.channelType.dingtalk",
  wecom: "notify.channelType.wecom",
  telegram: "notify.channelType.telegram",
  webhook: "notify.channelType.webhook",
  web_push: "notify.channelType.webPush",
};

const SEVERITY_META: Record<
  string,
  { labelKey: StaticMessageKey; tone: "neutral" | "info" | "warn" | "danger" }
> = {
  info: { labelKey: "notify.severity.info", tone: "info" },
  warn: { labelKey: "notify.severity.warn", tone: "warn" },
  error: { labelKey: "notify.severity.error", tone: "danger" },
  critical: { labelKey: "notify.severity.critical", tone: "danger" },
};

function formatDeliveryStatus(
  status: string,
  t: TranslateFn,
): {
  label: string;
  tone: "success" | "danger" | "neutral" | "info";
} {
  if (status === "sent") return { label: t("notify.delivery.sent"), tone: "success" };
  if (status === "failed") return { label: t("notify.delivery.failed"), tone: "danger" };
  if (status === "deduped") return { label: t("notify.delivery.deduped"), tone: "neutral" };
  if (status === "suppressed") return { label: t("notify.delivery.suppressed"), tone: "neutral" };
  if (status === "queued") return { label: t("notify.delivery.queued"), tone: "info" };
  if (status === "skipped") return { label: t("notify.delivery.skipped"), tone: "neutral" };
  return { label: status, tone: "neutral" };
}

function strVal(cfg: Record<string, unknown>, key: string): string {
  const v = cfg[key];
  return typeof v === "string" ? v : "";
}

function summarizeChannelTarget(ch: NotificationChannelConfig, t: TranslateFn): string {
  const cfg = ch.config ?? {};
  switch (ch.type) {
    case "bark": {
      const endpoint = strVal(cfg, "endpoint");
      if (endpoint) return endpoint;
      const serverUrl = strVal(cfg, "serverUrl");
      const hasKey = Boolean(strVal(cfg, "deviceKeyMasked")) || Boolean(strVal(cfg, "deviceKey"));
      if (serverUrl && hasKey) {
        return t("notify.target.barkKeyConfigured", { url: serverUrl.replace(/\/+$/, "") });
      }
      return (
        serverUrl ||
        (hasKey ? t("notify.target.barkDeviceKeyConfigured") : t("notify.target.unconfiguredAddr"))
      );
    }
    case "feishu":
    case "dingtalk":
    case "wecom":
      return strVal(cfg, "webhookUrl") || t("notify.target.unconfiguredWebhook");
    case "telegram": {
      const chatId = strVal(cfg, "chatId");
      const apiBase = strVal(cfg, "apiBase") || "https://api.telegram.org";
      return chatId ? `Chat ID: ${chatId} · ${apiBase}` : t("notify.target.unconfiguredChatId");
    }
    case "webhook":
      return strVal(cfg, "url") || t("notify.target.unconfiguredUrl");
    case "web_push":
      return t("notify.target.webPushChannel");
  }
}

export function NotificationsPage() {
  const { t, formatTime } = useI18n();
  const { devices, isHeadlessMode, pushToast } = useAppStore();
  const [channels, setChannels] = useState<NotificationChannelConfig[]>([]);
  const [rules, setRules] = useState<NotificationRuleItem[]>([]);
  const [logs, setLogs] = useState<NotificationDeliveryLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingChannel, setSavingChannel] = useState(false);
  const [savingRule, setSavingRule] = useState(false);
  const [testingChannelId, setTestingChannelId] = useState<string | null>(null);
  const [deletingLogId, setDeletingLogId] = useState<number | null>(null);
  const [clearingLogs, setClearingLogs] = useState(false);
  const [confirmClearLogs, setConfirmClearLogs] = useState(false);

  // 定时汇总与失败截图配置状态
  const [digestConfig, setDigestConfig] = useState<NotificationDigestConfig>({
    ...DEFAULT_NOTIFICATION_DIGEST_CONFIG,
  });
  const [digestQueuedCount, setDigestQueuedCount] = useState(0);
  const [lastDailyDigestDate, setLastDailyDigestDate] = useState<string | undefined>(undefined);
  const [savingDigest, setSavingDigest] = useState(false);
  const [previewingDigest, setPreviewingDigest] = useState(false);
  const [sendingDigest, setSendingDigest] = useState(false);
  const [flushingQuiet, setFlushingQuiet] = useState(false);
  const [digestPreview, setDigestPreview] = useState<DailyDigestReport | null>(null);

  // 推送渠道弹窗状态
  const [chModal, setChModal] = useState(false);
  const [editingChannel, setEditingChannel] = useState(false);
  const [editingSecretMasks, setEditingSecretMasks] = useState<{
    secretMasked?: string;
    botTokenMasked?: string;
    deviceKeyMasked?: string;
    appSecretMasked?: string;
  }>({});
  const [confirmDeleteChannel, setConfirmDeleteChannel] =
    useState<NotificationChannelConfig | null>(null);
  const [confirmDeleteRule, setConfirmDeleteRule] = useState<NotificationRuleItem | null>(null);
  const [chId, setChId] = useState("");
  const [chType, setChType] = useState<NotificationChannelConfig["type"]>("bark");
  const [chName, setChName] = useState("");
  const [chEnabled, setChEnabled] = useState(true);

  // Bark 参数
  const [barkUrlInput, setBarkUrlInput] = useState("");
  const [barkDeviceKey, setBarkDeviceKey] = useState("");
  const [barkGroup, setBarkGroup] = useState("");
  const [barkSound, setBarkSound] = useState("");
  const [barkIcon, setBarkIcon] = useState("");

  // 飞书 / 钉钉 / 企微 参数
  const [botWebhookUrl, setBotWebhookUrl] = useState("");
  const [botSecret, setBotSecret] = useState("");
  const [feishuAppId, setFeishuAppId] = useState("");
  const [feishuAppSecret, setFeishuAppSecret] = useState("");

  // Telegram 参数
  const [tgBotToken, setTgBotToken] = useState("");
  const [tgChatId, setTgChatId] = useState("");
  const [tgApiBase, setTgApiBase] = useState("");

  // 通用 Webhook 参数
  const [genericUrl, setGenericUrl] = useState("");
  const [genericHeadersJson, setGenericHeadersJson] = useState("");

  // 过滤 / 免打扰规则弹窗状态
  const [ruleModal, setRuleModal] = useState(false);
  const [editingRule, setEditingRule] = useState(false);
  const [ruleId, setRuleId] = useState("");
  const [ruleName, setRuleName] = useState("");
  const [ruleEnabled, setRuleEnabled] = useState(true);
  const [ruleEvents, setRuleEvents] = useState("run.failed,patrol.blocked,script.notify");
  const [minSeverity, setMinSeverity] = useState<NotificationRuleItem["minSeverity"]>("warn");
  const [cooldownSeconds, setCooldownSeconds] = useState(60);
  const [quietStart, setQuietStart] = useState("23:30");
  const [quietEnd, setQuietEnd] = useState("07:30");
  const [titleTemplate, setTitleTemplate] = useState("");
  const [bodyTemplate, setBodyTemplate] = useState("");
  const [ruleChannelIds, setRuleChannelIds] = useState<string[]>([]);
  const [ruleTargetIds, setRuleTargetIds] = useState<string[]>([]);

  const load = useCallback(async () => {
    try {
      const [cRes, rRes, lRes, dRes] = await Promise.all([
        api.listChannels(),
        api.listNotifyRules(),
        api.listNotifyLogs(50),
        api.getNotifyDigest().catch(() => null),
      ]);
      setChannels(cRes.items);
      setRules(rRes.items);
      setLogs(lRes.items);
      if (dRes?.config) {
        setDigestConfig({ ...DEFAULT_NOTIFICATION_DIGEST_CONFIG, ...dRes.config });
        setDigestQueuedCount(typeof dRes.queuedQuietCount === "number" ? dRes.queuedQuietCount : 0);
        setLastDailyDigestDate(dRes.lastDailyDigestDate);
      }
    } catch (err) {
      pushToast(t("notify.loadFailed"), { tone: "danger", detail: String(err) });
    } finally {
      setLoading(false);
    }
  }, [pushToast, t]);

  const visibleRuleEvents = useMemo(
    () =>
      isHeadlessMode
        ? COMMON_RULE_EVENTS.filter(
            (ev) =>
              !["device.offline", "recovery.skipped", "watchdog.stale", "asset.invalid"].includes(
                ev.id,
              ),
          )
        : COMMON_RULE_EVENTS,
    [isHeadlessMode],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const resetChannelFields = () => {
    setBarkUrlInput("https://api.day.app/");
    setBarkDeviceKey("");
    setBarkGroup("Pilotlight");
    setBarkSound("");
    setBarkIcon("");
    setBotWebhookUrl("");
    setBotSecret("");
    setFeishuAppId("");
    setFeishuAppSecret("");
    setTgBotToken("");
    setTgChatId("");
    setTgApiBase("");
    setGenericUrl("");
    setGenericHeadersJson("");
  };

  const openCreateChannel = () => {
    setEditingChannel(false);
    setEditingSecretMasks({});
    setChId(`ch-${Date.now().toString(36)}`);
    setChType("bark");
    setChName(t("notify.defaultBarkName"));
    setChEnabled(true);
    resetChannelFields();
    setChModal(true);
  };

  const openEditChannel = (ch: NotificationChannelConfig) => {
    const cfg = ch.config ?? {};
    setEditingChannel(true);
    setEditingSecretMasks({
      secretMasked: strVal(cfg, "secretMasked") || undefined,
      botTokenMasked: strVal(cfg, "botTokenMasked") || undefined,
      deviceKeyMasked: strVal(cfg, "deviceKeyMasked") || undefined,
      appSecretMasked: strVal(cfg, "appSecretMasked") || undefined,
    });
    setChId(ch.channelId);
    setChType(ch.type);
    setChName(ch.name);
    setChEnabled(ch.enabled);
    resetChannelFields();

    if (ch.type === "bark") {
      setBarkUrlInput(strVal(cfg, "endpoint") || strVal(cfg, "serverUrl") || "https://api.day.app");
      setBarkDeviceKey(strVal(cfg, "deviceKey"));
      setBarkGroup(strVal(cfg, "group"));
      setBarkSound(strVal(cfg, "sound"));
      setBarkIcon(strVal(cfg, "icon"));
    } else if (ch.type === "feishu" || ch.type === "dingtalk" || ch.type === "wecom") {
      setBotWebhookUrl(strVal(cfg, "webhookUrl"));
      setBotSecret(strVal(cfg, "secret"));
      if (ch.type === "feishu") {
        setFeishuAppId(strVal(cfg, "appId"));
        setFeishuAppSecret(strVal(cfg, "appSecret"));
      }
    } else if (ch.type === "telegram") {
      setTgBotToken(strVal(cfg, "botToken"));
      setTgChatId(strVal(cfg, "chatId"));
      setTgApiBase(strVal(cfg, "apiBase"));
    } else if (ch.type === "webhook") {
      setGenericUrl(strVal(cfg, "url"));
      const headers = cfg.headers;
      setGenericHeadersJson(
        headers && typeof headers === "object" ? JSON.stringify(headers, null, 2) : "",
      );
    }
    setChModal(true);
  };

  const buildChannelConfig = (): Record<string, unknown> => {
    if (chType === "bark") {
      const rawUrl = barkUrlInput.trim().replace(/\/+$/, "");
      const rawKey = barkDeviceKey.trim();
      const group = barkGroup.trim();
      const sound = barkSound.trim();
      const icon = barkIcon.trim();
      if (icon) {
        let validIcon = false;
        try {
          const parsed = new URL(icon);
          validIcon = parsed.protocol === "http:" || parsed.protocol === "https:";
        } catch {
          validIcon = false;
        }
        if (!validIcon) {
          throw new Error(t("notify.errBarkIconUrl"));
        }
      }
      const extra: Record<string, unknown> = {};
      if (group) extra.group = group;
      if (sound) extra.sound = sound;
      if (icon) extra.icon = icon;

      if (rawKey || (editingChannel && Boolean(editingSecretMasks.deviceKeyMasked))) {
        return {
          serverUrl: rawUrl || "https://api.day.app",
          ...(rawKey ? { deviceKey: rawKey } : {}),
          ...extra,
        };
      }
      // 未填独立 deviceKey 时，检查推送地址是否已自带路径 Key（如 https://api.day.app/xxx）
      let hasPathKey = false;
      if (rawUrl) {
        try {
          const parsed = new URL(rawUrl);
          hasPathKey = parsed.pathname.replace(/^\/+|\/+$/g, "").length > 0;
        } catch {
          hasPathKey = false;
        }
      }
      if (!hasPathKey) {
        throw new Error(t("notify.errBarkUrlOrKey"));
      }
      return { endpoint: rawUrl, ...extra };
    }

    if (chType === "feishu" || chType === "dingtalk") {
      const webhookUrl = botWebhookUrl.trim();
      if (!webhookUrl) throw new Error(t("notify.errBotWebhook"));
      const out: Record<string, unknown> = { webhookUrl };
      if (botSecret.trim()) out.secret = botSecret.trim();
      if (chType === "feishu") {
        if (feishuAppId.trim()) out.appId = feishuAppId.trim();
        if (feishuAppSecret.trim()) out.appSecret = feishuAppSecret.trim();
      }
      return out;
    }

    if (chType === "wecom") {
      const webhookUrl = botWebhookUrl.trim();
      if (!webhookUrl) throw new Error(t("notify.errWecomWebhook"));
      return { webhookUrl };
    }

    if (chType === "telegram") {
      const botToken = tgBotToken.trim();
      const chatId = tgChatId.trim();
      const hasToken =
        Boolean(botToken) || (editingChannel && Boolean(editingSecretMasks.botTokenMasked));
      if (!hasToken || !chatId) throw new Error(t("notify.errTelegramFields"));
      const out: Record<string, unknown> = { chatId, ...(botToken ? { botToken } : {}) };
      if (tgApiBase.trim()) out.apiBase = tgApiBase.trim();
      return out;
    }

    if (chType === "web_push") {
      return {};
    }

    const url = genericUrl.trim();
    if (!url) throw new Error(t("notify.errWebhookUrl"));
    const out: Record<string, unknown> = { url };
    if (genericHeadersJson.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(genericHeadersJson.trim());
      } catch {
        throw new Error(t("notify.errHeadersJson"));
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(t("notify.errHeadersObj"));
      }
      out.headers = parsed;
    }
    return out;
  };

  const saveChannel = async () => {
    if (savingChannel) return;
    setSavingChannel(true);
    try {
      if (!chId.trim()) throw new Error(t("notify.errChannelIdEmpty"));
      const config = buildChannelConfig();
      await api.saveChannel({
        channelId: chId.trim(),
        type: chType,
        name: chName.trim() || chId.trim(),
        enabled: chEnabled,
        config,
      });
      pushToast(editingChannel ? t("notify.channelUpdated") : t("notify.channelSaved"), {
        tone: "success",
      });
      setChModal(false);
      await load();
    } catch (err) {
      pushToast(t("notify.channelSaveFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingChannel(false);
    }
  };

  const openCreateRule = () => {
    setEditingRule(false);
    setRuleId(`rule-${Date.now().toString(36)}`);
    setRuleName(t("notify.defaultRuleName"));
    setRuleEnabled(true);
    setRuleEvents("run.failed,patrol.blocked,script.notify");
    setMinSeverity("warn");
    setCooldownSeconds(60);
    setQuietStart("23:30");
    setQuietEnd("07:30");
    setTitleTemplate("");
    setBodyTemplate("");
    setRuleChannelIds([]);
    setRuleTargetIds([]);
    setRuleModal(true);
  };

  const openEditRule = (rule: NotificationRuleItem) => {
    setEditingRule(true);
    setRuleId(rule.ruleId);
    setRuleName(rule.name);
    setRuleEnabled(rule.enabled);
    setRuleEvents(rule.events.join(","));
    setMinSeverity(rule.minSeverity);
    setCooldownSeconds(rule.cooldownSeconds);
    setQuietStart(rule.quietStart ?? "");
    setQuietEnd(rule.quietEnd ?? "");
    setTitleTemplate(rule.titleTemplate ?? "");
    setBodyTemplate(rule.bodyTemplate ?? "");
    setRuleChannelIds(rule.channelIds ?? []);
    setRuleTargetIds([...(rule.targetIds ?? [])]);
    setRuleModal(true);
  };

  const toggleRuleEventChip = (eventId: string) => {
    const cur = ruleEvents
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const next = cur.includes(eventId) ? cur.filter((x) => x !== eventId) : [...cur, eventId];
    setRuleEvents(next.join(","));
  };

  const saveRule = async () => {
    if (savingRule) return;
    setSavingRule(true);
    try {
      if (!ruleId.trim()) throw new Error(t("notify.errRuleIdEmpty"));
      await api.saveNotifyRule({
        ruleId: ruleId.trim(),
        name: ruleName.trim() || ruleId.trim(),
        enabled: ruleEnabled,
        events: ruleEvents
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        minSeverity,
        targetIds: ruleTargetIds,
        channelIds: ruleChannelIds,
        cooldownSeconds,
        quietStart: quietStart.trim() || undefined,
        quietEnd: quietEnd.trim() || undefined,
        titleTemplate: titleTemplate.trim() || undefined,
        bodyTemplate: bodyTemplate.trim() || undefined,
      });
      pushToast(editingRule ? t("notify.ruleUpdated") : t("notify.ruleSaved"), { tone: "success" });
      setRuleModal(false);
      await load();
    } catch (err) {
      pushToast(t("notify.ruleSaveFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingRule(false);
    }
  };

  const toggleChannelEnabled = async (c: NotificationChannelConfig, next: boolean) => {
    try {
      await api.saveChannel({
        channelId: c.channelId,
        type: c.type,
        name: c.name,
        enabled: next,
        config: c.config ?? {},
      });
      pushToast(
        next
          ? t("notify.channelEnabled", { name: c.name })
          : t("notify.channelDisabled", { name: c.name }),
        { tone: "info" },
      );
      await load();
    } catch (err) {
      pushToast(t("notify.channelToggleFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const toggleRuleEnabled = async (r: NotificationRuleItem, next: boolean) => {
    try {
      await api.saveNotifyRule({ ...r, enabled: next });
      pushToast(
        next
          ? t("notify.ruleEnabled", { name: r.name })
          : t("notify.ruleDisabled", { name: r.name }),
        { tone: "info" },
      );
      await load();
    } catch (err) {
      pushToast(t("notify.ruleToggleFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const deleteLog = async (logId: number) => {
    if (deletingLogId !== null || clearingLogs) return;
    setDeletingLogId(logId);
    try {
      await api.deleteNotifyLog(logId);
      setLogs((prev) => prev.filter((item) => item.id !== logId));
      pushToast(t("notify.logDeleted"), { tone: "info" });
    } catch (err) {
      pushToast(t("notify.logDeleteFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDeletingLogId(null);
    }
  };

  const clearAllLogs = async () => {
    if (clearingLogs) return;
    setClearingLogs(true);
    try {
      const res = await api.clearNotifyLogs();
      setLogs([]);
      pushToast(t("notify.logsCleared", { count: res.deleted }), { tone: "info" });
    } catch (err) {
      pushToast(t("notify.logsClearFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setClearingLogs(false);
    }
  };

  const saveDigest = async () => {
    if (savingDigest) return;
    setSavingDigest(true);
    try {
      const res = await api.saveNotifyDigest(digestConfig);
      setDigestConfig(res.config);
      setDigestQueuedCount(res.queuedQuietCount);
      setLastDailyDigestDate(res.lastDailyDigestDate);
      pushToast(t("notify.digestSaved"), { tone: "success" });
    } catch (err) {
      pushToast(t("notify.digestSaveFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingDigest(false);
    }
  };

  const handlePreviewDigest = async () => {
    if (previewingDigest) return;
    setPreviewingDigest(true);
    try {
      const res = await api.previewNotifyDigest();
      setDigestPreview(res.report);
    } catch (err) {
      pushToast(t("notify.digestPreviewFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPreviewingDigest(false);
    }
  };

  const handleSendDigestNow = async () => {
    if (sendingDigest) return;
    setSendingDigest(true);
    try {
      const res = await api.sendNotifyDigest(
        digestConfig.channelIds.length > 0 ? digestConfig.channelIds : undefined,
      );
      if (res.sent) {
        pushToast(t("notify.digestSentToast", { count: res.deliveredChannels }), {
          tone: "success",
        });
      } else {
        pushToast(t("notify.digestSendSkipped", { reason: res.skippedReason ?? "No channels" }), {
          tone: "info",
        });
      }
      await load();
    } catch (err) {
      pushToast(t("notify.digestSendFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSendingDigest(false);
    }
  };

  const handleFlushQuiet = async () => {
    if (flushingQuiet) return;
    setFlushingQuiet(true);
    try {
      const res = await api.flushQuietDigest();
      if (res.flushedEntries > 0) {
        pushToast(
          t("notify.digestFlushedToast", {
            entries: res.flushedEntries,
            channels: res.deliveredChannels,
          }),
          { tone: "success" },
        );
      } else {
        pushToast(t("notify.digestFlushEmpty"), { tone: "info" });
      }
      await load();
    } catch (err) {
      pushToast(t("notify.digestFlushFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setFlushingQuiet(false);
    }
  };

  const channelMap = useMemo(() => new Map(channels.map((ch) => [ch.channelId, ch])), [channels]);

  const selectedEventSet = new Set(
    ruleEvents
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );

  return (
    <>
      <PageHeader
        title={t("notify.title")}
        subtitle={t("notify.subtitle")}
        actions={
          <>
            <Button onClick={openCreateRule}>
              <Plus size={14} /> {t("notify.newRuleBtn")}
            </Button>
            <Button variant="primary" onClick={openCreateChannel}>
              <Plus size={14} /> {t("notify.addChannelBtn")}
            </Button>
          </>
        }
      />

      {loading ? (
        <>
          <Card title={t("notify.channelsCardTitle", { count: 0 })}>
            <div className="pl-skeleton-list" aria-busy="true">
              {[0, 1].map((idx) => (
                <div key={`sk-ch-${idx}`} className="pl-skeleton-item">
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                      flex: 1,
                      minWidth: 180,
                    }}
                  >
                    <div className="pl-row" style={{ gap: 8 }}>
                      <div
                        className="pl-skeleton"
                        style={{ width: idx === 0 ? 128 : 104, height: 16 }}
                      />
                      <div
                        className="pl-skeleton"
                        style={{ width: 52, height: 20, borderRadius: 999 }}
                      />
                    </div>
                    <div
                      className="pl-skeleton"
                      style={{ width: idx === 0 ? "58%" : "46%", height: 13 }}
                    />
                  </div>
                  <div className="pl-row" style={{ flexShrink: 0 }}>
                    <div
                      className="pl-skeleton"
                      style={{ width: 40, height: 22, borderRadius: 999 }}
                    />
                    <div
                      className="pl-skeleton"
                      style={{ width: 62, height: 30, borderRadius: 8 }}
                    />
                    <div
                      className="pl-skeleton"
                      style={{ width: 62, height: 30, borderRadius: 8 }}
                    />
                    <div
                      className="pl-skeleton"
                      style={{ width: 30, height: 30, borderRadius: 8 }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </Card>

          <Card title={t("notify.rulesCardTitle", { count: 0 })}>
            <div className="pl-skeleton-list" aria-busy="true">
              {[0, 1].map((idx) => (
                <div key={`sk-rule-${idx}`} className="pl-skeleton-item">
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                      flex: 1,
                      minWidth: 180,
                    }}
                  >
                    <div className="pl-row" style={{ gap: 8 }}>
                      <div
                        className="pl-skeleton"
                        style={{ width: idx === 0 ? 140 : 116, height: 16 }}
                      />
                      <div
                        className="pl-skeleton"
                        style={{ width: 68, height: 20, borderRadius: 999 }}
                      />
                      <div
                        className="pl-skeleton"
                        style={{ width: 96, height: 20, borderRadius: 999 }}
                      />
                    </div>
                    <div
                      className="pl-skeleton"
                      style={{ width: idx === 0 ? "68%" : "52%", height: 13 }}
                    />
                  </div>
                  <div className="pl-row" style={{ flexShrink: 0 }}>
                    <div
                      className="pl-skeleton"
                      style={{ width: 40, height: 22, borderRadius: 999 }}
                    />
                    <div
                      className="pl-skeleton"
                      style={{ width: 62, height: 30, borderRadius: 8 }}
                    />
                    <div
                      className="pl-skeleton"
                      style={{ width: 30, height: 30, borderRadius: 8 }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </>
      ) : (
        <>
          <Card title={t("notify.channelsCardTitle", { count: channels.length })}>
            {channels.length === 0 ? (
              <EmptyState title={t("notify.channelsEmpty")} />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {channels.map((c) => {
                  const typeKey = CHANNEL_TYPE_LABEL_KEYS[c.type];
                  return (
                    <div
                      key={c.channelId}
                      className="pl-between"
                      style={{
                        padding: "10px 12px",
                        borderRadius: 8,
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border-subtle)",
                        gap: 10,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="pl-row" style={{ flexWrap: "wrap" }}>
                          <strong>{c.name}</strong>
                          <Badge tone="amber">{typeKey ? t(typeKey) : c.type}</Badge>
                        </div>
                        <div className="muted mono truncate" style={{ fontSize: 12, marginTop: 2 }}>
                          {summarizeChannelTarget(c, t)}
                        </div>
                      </div>
                      <div className="pl-row" style={{ flexShrink: 0, flexWrap: "nowrap" }}>
                        <ToggleSwitch
                          checked={c.enabled}
                          ariaLabel={
                            c.enabled
                              ? t("notify.disableChannelAria", { name: c.name })
                              : t("notify.enableChannelAria", { name: c.name })
                          }
                          onChange={(next) => void toggleChannelEnabled(c, next)}
                        />
                        <Button size="sm" onClick={() => openEditChannel(c)}>
                          <Edit3 size={12} /> {t("common.edit")}
                        </Button>
                        <Button
                          size="sm"
                          disabled={testingChannelId === c.channelId}
                          onClick={() => {
                            if (testingChannelId) return;
                            setTestingChannelId(c.channelId);
                            void api
                              .testChannel(c.channelId, t("notify.testMessageTitle"))
                              .then((res) =>
                                pushToast(
                                  res.result.ok
                                    ? t("notify.testDelivered")
                                    : t("notify.testDeliveryFailed"),
                                  {
                                    tone: res.result.ok ? "success" : "danger",
                                    detail: res.result.error,
                                  },
                                ),
                              )
                              .catch((err) =>
                                pushToast(t("notify.testSendFailed"), {
                                  tone: "danger",
                                  detail: err instanceof Error ? err.message : String(err),
                                }),
                              )
                              .finally(() => {
                                setTestingChannelId(null);
                                void api
                                  .listNotifyLogs(50)
                                  .then((r) => setLogs(r.items))
                                  .catch(() => {});
                              });
                          }}
                        >
                          <Send size={12} />{" "}
                          {testingChannelId === c.channelId
                            ? t("notify.testingBtn")
                            : t("notify.testBtn")}
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          iconOnly
                          aria-label={t("notify.deleteChannelAria", { name: c.name })}
                          onClick={() => setConfirmDeleteChannel(c)}
                        >
                          <Trash2 size={12} />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          <WebPushCard
            hasWebPushChannel={channels.some((c) => c.type === "web_push")}
            onChannelsChanged={load}
          />

          <Card
            title={t("notify.digestCardTitle")}
            action={
              digestQueuedCount > 0 || lastDailyDigestDate ? (
                <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
                  {digestQueuedCount > 0 && (
                    <Badge tone="info">
                      {t("notify.digestQueuedBadge", { count: digestQueuedCount })}
                    </Badge>
                  )}
                  {lastDailyDigestDate && (
                    <Badge tone="neutral">
                      {t("notify.digestLastSent", { date: lastDailyDigestDate })}
                    </Badge>
                  )}
                </div>
              ) : undefined
            }
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {/* 每日运行汇总面板 */}
              <div
                style={{
                  borderRadius: 10,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  overflow: "hidden",
                }}
              >
                <div
                  className="pl-between"
                  style={{ padding: "12px 14px", gap: 12, alignItems: "center" }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                      {t("notify.digestEnableLabel")}
                    </div>
                    <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                      {t("notify.digestEnableDesc")}
                    </div>
                  </div>
                  <div
                    className="pl-row"
                    style={{ gap: 10, flexShrink: 0, flexWrap: "nowrap", alignItems: "center" }}
                  >
                    <div
                      className="pl-schedule-time-pill"
                      style={{ opacity: digestConfig.enabled ? 1 : 0.55 }}
                    >
                      <TimeInput
                        variant="inline"
                        disabled={!digestConfig.enabled}
                        ariaLabel={t("notify.digestDailyTime")}
                        value={digestConfig.dailyTime}
                        onChange={(dailyTime) =>
                          setDigestConfig((prev) => ({ ...prev, dailyTime: dailyTime || "21:00" }))
                        }
                      />
                    </div>
                    <ToggleSwitch
                      checked={digestConfig.enabled}
                      ariaLabel={t("notify.digestEnableLabel")}
                      onChange={(enabled) => setDigestConfig((prev) => ({ ...prev, enabled }))}
                    />
                  </div>
                </div>

                <div
                  style={{
                    borderTop: "1px solid var(--border-subtle)",
                    opacity: digestConfig.enabled ? 1 : 0.55,
                    transition: "opacity 150ms ease",
                  }}
                >
                  <div
                    className="pl-between"
                    style={{ padding: "10px 14px", gap: 12, alignItems: "center" }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 500 }}>
                        {t("notify.digestIncludeOutputsLabel")}
                      </div>
                      <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                        {t("notify.digestIncludeOutputsDesc")}
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={digestConfig.includeRunOutputs}
                      disabled={!digestConfig.enabled}
                      ariaLabel={t("notify.digestIncludeOutputsLabel")}
                      onChange={(includeRunOutputs) =>
                        setDigestConfig((prev) => ({ ...prev, includeRunOutputs }))
                      }
                    />
                  </div>

                  <div
                    className="pl-between"
                    style={{
                      padding: "10px 14px",
                      gap: 12,
                      alignItems: "center",
                      borderTop: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 500 }}>
                        {t("notify.digestSkipEmptyLabel")}
                      </div>
                      <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                        {t("notify.digestSkipEmptyDesc")}
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={digestConfig.skipIfEmpty}
                      disabled={!digestConfig.enabled}
                      ariaLabel={t("notify.digestSkipEmptyLabel")}
                      onChange={(skipIfEmpty) =>
                        setDigestConfig((prev) => ({ ...prev, skipIfEmpty }))
                      }
                    />
                  </div>

                  {channels.length > 0 && (
                    <div
                      style={{
                        padding: "10px 14px 12px",
                        borderTop: "1px solid var(--border-subtle)",
                      }}
                    >
                      <div className="pl-between" style={{ marginBottom: 8, gap: 8 }}>
                        <span style={{ fontSize: 13, fontWeight: 500 }}>
                          {t("notify.digestTargetChannels")}
                        </span>
                        <span className="muted" style={{ fontSize: 11.5 }}>
                          {t("notify.digestTargetChannelsHint")}
                        </span>
                      </div>
                      <div className="pl-row" style={{ flexWrap: "wrap", gap: 6 }}>
                        {channels.map((ch) => {
                          const typeKey = CHANNEL_TYPE_LABEL_KEYS[ch.type];
                          return (
                            <FilterChip
                              key={ch.channelId}
                              active={digestConfig.channelIds.includes(ch.channelId)}
                              disabled={!digestConfig.enabled}
                              onClick={() =>
                                setDigestConfig((prev) => ({
                                  ...prev,
                                  channelIds: prev.channelIds.includes(ch.channelId)
                                    ? prev.channelIds.filter((id) => id !== ch.channelId)
                                    : [...prev.channelIds, ch.channelId],
                                }))
                              }
                            >
                              {ch.name} ({typeKey ? t(typeKey) : ch.type})
                            </FilterChip>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* 实时告警增强面板 */}
              <div
                style={{
                  borderRadius: 10,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  overflow: "hidden",
                }}
              >
                <div
                  className="pl-between"
                  style={{ padding: "11px 14px", gap: 12, alignItems: "center" }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
                      <span style={{ fontSize: 13.5, fontWeight: 500 }}>
                        {t("notify.digestBufferQuietLabel")}
                      </span>
                      {digestQueuedCount > 0 && (
                        <Button
                          size="sm"
                          disabled={flushingQuiet}
                          onClick={() => void handleFlushQuiet()}
                        >
                          <Send size={11} /> {t("notify.digestFlushQuietBtn")} ({digestQueuedCount})
                        </Button>
                      )}
                    </div>
                    <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                      {t("notify.digestBufferQuietDesc")}
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={digestConfig.bufferQuietHours}
                    ariaLabel={t("notify.digestBufferQuietLabel")}
                    onChange={(bufferQuietHours) =>
                      setDigestConfig((prev) => ({ ...prev, bufferQuietHours }))
                    }
                  />
                </div>

                <div
                  className="pl-between"
                  style={{
                    padding: "11px 14px",
                    gap: 12,
                    alignItems: "center",
                    borderTop: "1px solid var(--border-subtle)",
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 500 }}>
                      {t("notify.digestAttachScreenshotLabel")}
                    </div>
                    <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                      {t("notify.digestAttachScreenshotDesc")}
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={digestConfig.attachFailureScreenshots}
                    ariaLabel={t("notify.digestAttachScreenshotLabel")}
                    onChange={(attachFailureScreenshots) =>
                      setDigestConfig((prev) => ({ ...prev, attachFailureScreenshots }))
                    }
                  />
                </div>
              </div>

              {/* 底部操作栏 */}
              <div
                className="pl-between"
                style={{ flexWrap: "wrap", gap: 8, paddingTop: 2, alignItems: "center" }}
              >
                <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <Button
                    size="sm"
                    disabled={previewingDigest}
                    onClick={() => void handlePreviewDigest()}
                  >
                    <Eye size={13} /> {t("notify.digestPreviewBtn")}
                  </Button>
                  <Button
                    size="sm"
                    disabled={sendingDigest || !channels.some((c) => c.enabled)}
                    onClick={() => void handleSendDigestNow()}
                  >
                    <Send size={13} /> {t("notify.digestSendNowBtn")}
                  </Button>
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={savingDigest}
                  onClick={() => void saveDigest()}
                >
                  {savingDigest ? t("common.saving") : t("notify.digestSaveBtn")}
                </Button>
              </div>
            </div>
          </Card>

          <Card title={t("notify.rulesCardTitle", { count: rules.length })}>
            {rules.length === 0 ? (
              <EmptyState
                title={t("notify.rulesEmptyTitle")}
                detail={t("notify.rulesEmptyDetail")}
              />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {rules.map((r) => {
                  const sevMeta = SEVERITY_META[r.minSeverity];
                  const sevLabel = sevMeta ? t(sevMeta.labelKey) : r.minSeverity;
                  const sevTone = sevMeta ? sevMeta.tone : ("info" as const);
                  return (
                    <div
                      key={r.ruleId}
                      className="pl-between"
                      style={{
                        padding: "10px 12px",
                        borderRadius: 8,
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border-subtle)",
                        gap: 10,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="pl-row" style={{ flexWrap: "wrap" }}>
                          <strong>{r.name}</strong>
                          <Badge tone={sevTone}>
                            {t("notify.minSeverityBadge", { level: sevLabel })}
                          </Badge>
                          {r.quietStart && r.quietEnd && (
                            <Badge tone="neutral">
                              {t("notify.quietBadge", {
                                start: r.quietStart,
                                end: r.quietEnd,
                              })}
                            </Badge>
                          )}
                          {(r.titleTemplate || r.bodyTemplate) && (
                            <Badge tone="info">{t("notify.customTemplateBadge")}</Badge>
                          )}
                        </div>
                        <div className="muted mono" style={{ fontSize: 12, marginTop: 2 }}>
                          {t("notify.ruleSummaryEvents", {
                            events: r.events.join(", ") || t("notify.allEvents"),
                          })}
                          {" · "}
                          {t("notify.ruleSummaryCooldown", { seconds: r.cooldownSeconds })}
                          {r.channelIds.length > 0
                            ? ` · ${t("notify.ruleSummaryChannels", { count: r.channelIds.length })}`
                            : ""}
                          {r.targetIds.length > 0
                            ? ` · ${t("notify.ruleSummaryDevices", { count: r.targetIds.length })}`
                            : ""}
                        </div>
                      </div>
                      <div className="pl-row" style={{ flexShrink: 0, flexWrap: "nowrap" }}>
                        <ToggleSwitch
                          checked={r.enabled}
                          ariaLabel={
                            r.enabled
                              ? t("notify.disableRuleAria", { name: r.name })
                              : t("notify.enableRuleAria", { name: r.name })
                          }
                          onChange={(next) => void toggleRuleEnabled(r, next)}
                        />
                        <Button size="sm" onClick={() => openEditRule(r)}>
                          <Edit3 size={12} /> {t("common.edit")}
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          iconOnly
                          aria-label={t("notify.deleteRuleAria", { name: r.name })}
                          onClick={() => setConfirmDeleteRule(r)}
                        >
                          <Trash2 size={12} />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </>
      )}

      <Card
        title={t("notify.logsCardTitle")}
        action={
          !loading && logs.length > 0 ? (
            <Button
              size="sm"
              variant="danger"
              disabled={clearingLogs}
              onClick={() => setConfirmClearLogs(true)}
            >
              <Trash2 size={12} />{" "}
              {clearingLogs ? t("notify.clearingLogsBtn") : t("notify.clearLogsBtn")}
            </Button>
          ) : undefined
        }
      >
        {loading ? (
          <div className="pl-skeleton-table" aria-busy="true">
            <div className="pl-skeleton-table-row pl-skeleton-table-head">
              <div className="pl-skeleton" style={{ width: "42%", height: 12 }} />
              <div className="pl-skeleton" style={{ width: "48%", height: 12 }} />
              <div className="pl-skeleton" style={{ width: 42, height: 12 }} />
              <div className="pl-skeleton" style={{ width: 42, height: 12 }} />
              <div className="pl-skeleton" style={{ width: 64, height: 12 }} />
              <div className="pl-skeleton" style={{ width: 24, height: 12 }} />
            </div>
            {[0, 1, 2, 3].map((idx) => (
              <div key={`sk-log-${idx}`} className="pl-skeleton-table-row">
                <div className="pl-skeleton" style={{ width: `${78 - idx * 8}%`, height: 14 }} />
                <div className="pl-skeleton" style={{ width: "72%", height: 14 }} />
                <div className="pl-skeleton" style={{ width: 48, height: 20, borderRadius: 999 }} />
                <div className="pl-skeleton" style={{ width: 52, height: 20, borderRadius: 999 }} />
                <div className="pl-skeleton" style={{ width: 92, height: 13 }} />
                <div className="pl-skeleton" style={{ width: 28, height: 28, borderRadius: 7 }} />
              </div>
            ))}
          </div>
        ) : logs.length === 0 ? (
          <EmptyState title={t("notify.logsEmpty")} />
        ) : (
          <>
            <div className="pl-table-wrap pl-desktop-table">
              <table className="pl-table">
                <thead>
                  <tr>
                    <th>{t("notify.colTitle")}</th>
                    <th>{t("notify.colChannel")}</th>
                    <th>{t("notify.colSeverity")}</th>
                    <th>{t("notify.colStatus")}</th>
                    <th>{t("notify.colTime")}</th>
                    <th style={{ textAlign: "right" }}>{t("notify.colActions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((l) => {
                    const sevMeta = SEVERITY_META[l.severity];
                    const sevLabel = sevMeta ? t(sevMeta.labelKey) : l.severity;
                    const sevTone = sevMeta ? sevMeta.tone : ("neutral" as const);
                    const st = formatDeliveryStatus(l.status, t);
                    const ch = channelMap.get(l.channelId);
                    const chTypeKey = ch ? CHANNEL_TYPE_LABEL_KEYS[ch.type] : undefined;
                    return (
                      <tr key={l.id}>
                        <td>{l.title}</td>
                        <td title={l.channelId}>
                          {ch ? (
                            <span className="pl-row" style={{ gap: 6, flexWrap: "nowrap" }}>
                              <span>{ch.name}</span>
                              <Badge tone="neutral">{chTypeKey ? t(chTypeKey) : ch.type}</Badge>
                            </span>
                          ) : (
                            <span className="muted">{t("notify.deletedChannel")}</span>
                          )}
                        </td>
                        <td>
                          <Badge tone={sevTone}>{sevLabel}</Badge>
                        </td>
                        <td>
                          <Badge tone={st.tone}>{st.label}</Badge>
                        </td>
                        <td className="tabular muted">{formatTime(l.createdAt)}</td>
                        <td style={{ textAlign: "right" }}>
                          <Button
                            size="sm"
                            variant="danger"
                            iconOnly
                            disabled={deletingLogId === l.id || clearingLogs}
                            aria-label={t("notify.deleteLogAria")}
                            onClick={() => void deleteLog(l.id)}
                          >
                            <Trash2 size={12} />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="pl-mobile-cards">
              {logs.map((l) => {
                const sevMeta = SEVERITY_META[l.severity];
                const sevLabel = sevMeta ? t(sevMeta.labelKey) : l.severity;
                const sevTone = sevMeta ? sevMeta.tone : ("neutral" as const);
                const st = formatDeliveryStatus(l.status, t);
                const ch = channelMap.get(l.channelId);
                const chTypeKey = ch ? CHANNEL_TYPE_LABEL_KEYS[ch.type] : undefined;
                return (
                  <div key={l.id} className="pl-mobile-card">
                    <div className="pl-mobile-card-head">
                      <div className="pl-mobile-card-title">{l.title}</div>
                      <Badge tone={st.tone}>{st.label}</Badge>
                    </div>
                    <div className="pl-mobile-card-meta">
                      <Badge tone={sevTone}>{sevLabel}</Badge>
                      {ch ? (
                        <>
                          <span>{ch.name}</span>
                          <Badge tone="neutral">{chTypeKey ? t(chTypeKey) : ch.type}</Badge>
                        </>
                      ) : (
                        <span>{t("notify.deletedChannel")}</span>
                      )}
                    </div>
                    <div className="pl-mobile-card-foot">
                      <span className="muted tabular" style={{ fontSize: 11.5 }}>
                        {formatTime(l.createdAt)}
                      </span>
                      <Button
                        size="sm"
                        variant="danger"
                        iconOnly
                        disabled={deletingLogId === l.id || clearingLogs}
                        aria-label={t("notify.deleteLogAria")}
                        onClick={() => void deleteLog(l.id)}
                      >
                        <Trash2 size={12} />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </Card>

      <Modal
        open={chModal}
        title={editingChannel ? t("notify.channelModalEdit") : t("notify.channelModalAdd")}
        onClose={() => {
          if (!savingChannel) setChModal(false);
        }}
        footer={
          <Button variant="primary" disabled={savingChannel} onClick={() => void saveChannel()}>
            {savingChannel ? t("common.saving") : t("common.save")}
          </Button>
        }
      >
        <div className="pl-grid pl-grid-2">
          <label className="pl-field">
            <span className="pl-label">{t("notify.fieldDisplayName")}</span>
            <input
              className="pl-input"
              value={chName}
              onChange={(e) => setChName(e.target.value)}
            />
          </label>
          <label className="pl-field">
            <span className="pl-label">{t("notify.fieldChannelType")}</span>
            <select
              className="pl-select"
              value={chType}
              onChange={(e) => setChType(e.target.value as NotificationChannelConfig["type"])}
            >
              <option value="bark">Bark</option>
              <option value="feishu">{t("notify.channelOption.feishu")}</option>
              <option value="dingtalk">{t("notify.channelOption.dingtalk")}</option>
              <option value="wecom">{t("notify.channelOption.wecom")}</option>
              <option value="telegram">{t("notify.channelOption.telegram")}</option>
              <option value="web_push">{t("notify.channelOption.webPush")}</option>
              <option value="webhook">{t("notify.channelType.webhook")}</option>
            </select>
          </label>
        </div>
        <div className="pl-between">
          <span style={{ fontSize: 13.5, fontWeight: 500 }}>{t("notify.fieldEnableChannel")}</span>
          <ToggleSwitch
            checked={chEnabled}
            ariaLabel={t("notify.fieldEnableChannel")}
            onChange={setChEnabled}
          />
        </div>

        {chType === "bark" && (
          <>
            <label className="pl-field">
              <span className="pl-label">{t("notify.fieldBarkUrl")}</span>
              <input
                className="pl-input mono"
                placeholder={t("notify.fieldBarkUrlPlaceholder")}
                value={barkUrlInput}
                onChange={(e) => setBarkUrlInput(e.target.value)}
              />
            </label>
            <div className="pl-field">
              <span className="pl-label">
                {t("notify.fieldBarkKey")}{" "}
                {editingSecretMasks.deviceKeyMasked && (
                  <Badge tone="success">{t("settings.ocr.configured")}</Badge>
                )}
              </span>
              <SecretInput
                savedMasked={editingSecretMasks.deviceKeyMasked}
                placeholder={t("notify.fieldBarkKeyPlaceholder")}
                value={barkDeviceKey}
                onRevealSaved={async () =>
                  (await api.revealChannelSecrets(chId)).secrets.deviceKey ?? ""
                }
                onChange={setBarkDeviceKey}
              />
            </div>
            <div className="pl-grid pl-grid-2">
              <label className="pl-field">
                <span className="pl-label">{t("notify.fieldBarkGroup")}</span>
                <input
                  className="pl-input"
                  placeholder="Pilotlight"
                  value={barkGroup}
                  onChange={(e) => setBarkGroup(e.target.value)}
                />
              </label>
              <label className="pl-field">
                <span className="pl-label">{t("notify.fieldBarkSound")}</span>
                <input
                  className="pl-input mono"
                  placeholder={t("notify.fieldBarkSoundPlaceholder")}
                  value={barkSound}
                  onChange={(e) => setBarkSound(e.target.value)}
                />
              </label>
            </div>
            <div className="pl-field">
              <div className="pl-between">
                <span className="pl-label">{t("notify.fieldBarkIcon")}</span>
                {barkIcon.trim() && (
                  <Button
                    size="sm"
                    variant="ghost"
                    style={{ height: 22, minHeight: 22, padding: "0 6px", fontSize: 11.5 }}
                    onClick={() => setBarkIcon("")}
                  >
                    {t("notify.barkIconResetBtn")}
                  </Button>
                )}
              </div>
              <input
                className="pl-input mono"
                placeholder={t("notify.fieldBarkIconPlaceholder")}
                value={barkIcon}
                onChange={(e) => setBarkIcon(e.target.value)}
              />
              {!barkIcon.trim() && (
                <div className="pl-notify-icon-preview">
                  <img src="/icon-192.png" alt="Pilotlight" />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <Badge tone="amber">{t("notify.barkIconDefaultBadge")}</Badge>
                    <p className="pl-help-text" style={{ marginTop: 3 }}>
                      {t("notify.fieldBarkIconHint")}
                    </p>
                  </div>
                </div>
              )}
              {barkIcon.trim() && <p className="pl-help-text">{t("notify.fieldBarkIconHint")}</p>}
            </div>
          </>
        )}

        {(chType === "feishu" || chType === "dingtalk" || chType === "wecom") && (
          <>
            <label className="pl-field">
              <span className="pl-label">{t("notify.fieldBotWebhook")}</span>
              <input
                className="pl-input mono"
                placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                value={botWebhookUrl}
                onChange={(e) => setBotWebhookUrl(e.target.value)}
              />
            </label>
            {chType !== "wecom" && (
              <div className="pl-field">
                <span className="pl-label">
                  {t("notify.fieldBotSecret")}{" "}
                  {editingSecretMasks.secretMasked && (
                    <Badge tone="success">{t("settings.ocr.configured")}</Badge>
                  )}
                </span>
                <SecretInput
                  savedMasked={editingSecretMasks.secretMasked}
                  placeholder="SEC..."
                  value={botSecret}
                  onRevealSaved={async () =>
                    (await api.revealChannelSecrets(chId)).secrets.secret ?? ""
                  }
                  onChange={setBotSecret}
                />
              </div>
            )}
            {chType === "feishu" && (
              <>
                <div className="pl-grid pl-grid-2">
                  <label className="pl-field">
                    <span className="pl-label">{t("notify.fieldFeishuAppId")}</span>
                    <input
                      className="pl-input mono"
                      placeholder="cli_xxxxxxxxxxxx"
                      value={feishuAppId}
                      onChange={(e) => setFeishuAppId(e.target.value)}
                    />
                  </label>
                  <div className="pl-field">
                    <span className="pl-label">
                      {t("notify.fieldFeishuAppSecret")}{" "}
                      {editingSecretMasks.appSecretMasked && (
                        <Badge tone="success">{t("settings.ocr.configured")}</Badge>
                      )}
                    </span>
                    <SecretInput
                      savedMasked={editingSecretMasks.appSecretMasked}
                      placeholder="app_secret"
                      value={feishuAppSecret}
                      onRevealSaved={async () =>
                        (await api.revealChannelSecrets(chId)).secrets.appSecret ?? ""
                      }
                      onChange={setFeishuAppSecret}
                    />
                  </div>
                </div>
                <p className="pl-help-text" style={{ marginTop: -4 }}>
                  {t("notify.feishuImageHint")}
                </p>
              </>
            )}
          </>
        )}

        {chType === "telegram" && (
          <>
            <div className="pl-grid pl-grid-2">
              <div className="pl-field">
                <span className="pl-label">
                  Bot Token{" "}
                  {editingSecretMasks.botTokenMasked && (
                    <Badge tone="success">{t("settings.ocr.configured")}</Badge>
                  )}
                </span>
                <SecretInput
                  savedMasked={editingSecretMasks.botTokenMasked}
                  placeholder="123456:ABC-DEF..."
                  value={tgBotToken}
                  onRevealSaved={async () =>
                    (await api.revealChannelSecrets(chId)).secrets.botToken ?? ""
                  }
                  onChange={setTgBotToken}
                />
              </div>
              <label className="pl-field">
                <span className="pl-label">Chat ID</span>
                <input
                  className="pl-input mono"
                  placeholder="-1001234567890"
                  value={tgChatId}
                  onChange={(e) => setTgChatId(e.target.value)}
                />
              </label>
            </div>
            <label className="pl-field">
              <span className="pl-label">{t("notify.fieldTgApiBase")}</span>
              <input
                className="pl-input mono"
                placeholder="https://api.telegram.org"
                value={tgApiBase}
                onChange={(e) => setTgApiBase(e.target.value)}
              />
            </label>
          </>
        )}

        {chType === "webhook" && (
          <>
            <label className="pl-field">
              <span className="pl-label">{t("notify.fieldCallbackUrl")}</span>
              <input
                className="pl-input mono"
                placeholder="https://example.com/webhook"
                value={genericUrl}
                onChange={(e) => setGenericUrl(e.target.value)}
              />
            </label>
            <label className="pl-field">
              <span className="pl-label">{t("notify.fieldCustomHeaders")}</span>
              <textarea
                className="pl-textarea mono"
                style={{ minHeight: 80 }}
                placeholder={'{"Authorization": "Bearer ..."}'}
                value={genericHeadersJson}
                onChange={(e) => setGenericHeadersJson(e.target.value)}
              />
            </label>
          </>
        )}

        {chType === "web_push" && (
          <p className="pl-help-text" style={{ marginTop: 0 }}>
            {t("notify.webPushChannelModalHint")}
          </p>
        )}
      </Modal>

      <Modal
        open={ruleModal}
        title={editingRule ? t("notify.ruleModalEdit") : t("notify.ruleModalAdd")}
        onClose={() => {
          if (!savingRule) setRuleModal(false);
        }}
        footer={
          <Button variant="primary" disabled={savingRule} onClick={() => void saveRule()}>
            {savingRule ? t("common.saving") : t("common.save")}
          </Button>
        }
      >
        <label className="pl-field">
          <span className="pl-label">{t("notify.fieldRuleName")}</span>
          <input
            className="pl-input"
            value={ruleName}
            onChange={(e) => setRuleName(e.target.value)}
          />
        </label>
        <div className="pl-between">
          <span style={{ fontSize: 13.5, fontWeight: 500 }}>{t("notify.fieldEnableRule")}</span>
          <ToggleSwitch
            checked={ruleEnabled}
            ariaLabel={t("notify.fieldEnableRule")}
            onChange={setRuleEnabled}
          />
        </div>
        <div className="pl-field">
          <span className="pl-label">{t("notify.fieldCommonEvents")}</span>
          <div className="pl-row" style={{ flexWrap: "wrap" }}>
            {visibleRuleEvents.map((ev) => (
              <FilterChip
                key={ev.id}
                active={selectedEventSet.has(ev.id)}
                onClick={() => toggleRuleEventChip(ev.id)}
              >
                {t(ev.labelKey)}
              </FilterChip>
            ))}
          </div>
        </div>
        <label className="pl-field">
          <span className="pl-label">{t("notify.fieldMatchEvents")}</span>
          <input
            className="pl-input mono"
            value={ruleEvents}
            onChange={(e) => setRuleEvents(e.target.value)}
          />
        </label>
        <div className="pl-grid pl-grid-2">
          <label className="pl-field">
            <span className="pl-label">{t("notify.fieldMinSeverity")}</span>
            <select
              className="pl-select"
              value={minSeverity}
              onChange={(e) =>
                setMinSeverity(e.target.value as NotificationRuleItem["minSeverity"])
              }
            >
              <option value="info">{t("notify.severityOption.info")}</option>
              <option value="warn">{t("notify.severityOption.warn")}</option>
              <option value="error">{t("notify.severityOption.error")}</option>
              <option value="critical">{t("notify.severityOption.critical")}</option>
            </select>
          </label>
          <label className="pl-field">
            <span className="pl-label">{t("notify.fieldCooldown")}</span>
            <input
              type="number"
              className="pl-input"
              value={cooldownSeconds}
              onChange={(e) => setCooldownSeconds(Number(e.target.value) || 0)}
            />
          </label>
        </div>
        <div className="pl-grid pl-grid-2">
          <div className="pl-field">
            <span className="pl-label">{t("notify.fieldQuietStart")}</span>
            <TimeInput
              variant="field"
              allowEmpty
              ariaLabel={t("notify.fieldQuietStart")}
              value={quietStart}
              onChange={setQuietStart}
            />
          </div>
          <div className="pl-field">
            <span className="pl-label">{t("notify.fieldQuietEnd")}</span>
            <TimeInput
              variant="field"
              allowEmpty
              ariaLabel={t("notify.fieldQuietEnd")}
              value={quietEnd}
              onChange={setQuietEnd}
            />
          </div>
        </div>
        <label className="pl-field">
          <span className="pl-label">{t("notify.fieldTitleTemplate")}</span>
          <input
            type="text"
            className="pl-input mono"
            maxLength={200}
            placeholder={t("notify.fieldTitleTemplatePlaceholder", {
              example: "[{{run.status}}] {{run.label}}",
            })}
            value={titleTemplate}
            onChange={(e) => setTitleTemplate(e.target.value)}
          />
        </label>
        <label className="pl-field">
          <span className="pl-label">{t("notify.fieldBodyTemplate")}</span>
          <textarea
            className="pl-input mono"
            rows={3}
            maxLength={2000}
            placeholder={t("notify.fieldBodyTemplatePlaceholder", {
              example: "{{output.balance}}, {{account.remark}}, {{body}}",
            })}
            value={bodyTemplate}
            onChange={(e) => setBodyTemplate(e.target.value)}
          />
          <span className="muted" style={{ fontSize: 11.5 }}>
            {t("notify.templateHint", {
              vars: "{{output.key}}, {{run.label}}, {{run.status}}, {{account.remark}}, {{title}}, {{body}}",
            })}
          </span>
        </label>
        {channels.length > 0 && (
          <div className="pl-field">
            <span className="pl-label">{t("notify.fieldLimitChannels")}</span>
            <div className="pl-row" style={{ flexWrap: "wrap" }}>
              {channels.map((ch) => {
                const typeKey = CHANNEL_TYPE_LABEL_KEYS[ch.type];
                return (
                  <FilterChip
                    key={ch.channelId}
                    active={ruleChannelIds.includes(ch.channelId)}
                    onClick={() =>
                      setRuleChannelIds((prev) =>
                        prev.includes(ch.channelId)
                          ? prev.filter((id) => id !== ch.channelId)
                          : [...prev, ch.channelId],
                      )
                    }
                  >
                    {ch.name} ({typeKey ? t(typeKey) : ch.type})
                  </FilterChip>
                );
              })}
            </div>
          </div>
        )}
        {(!isHeadlessMode || ruleTargetIds.length > 0) && (
          <div className="pl-field">
            <span className="pl-label">{t("notify.fieldLimitDevices")}</span>
            <div className="pl-row" style={{ flexWrap: "wrap" }}>
              <FilterChip
                active={ruleTargetIds.includes(DEFAULT_HEADLESS_POOL_ID)}
                onClick={() =>
                  setRuleTargetIds((prev) =>
                    prev.includes(DEFAULT_HEADLESS_POOL_ID)
                      ? prev.filter((id) => id !== DEFAULT_HEADLESS_POOL_ID)
                      : [...prev, DEFAULT_HEADLESS_POOL_ID],
                  )
                }
              >
                {t("schedules.headlessBadge")}
              </FilterChip>
              {!isHeadlessMode
                ? devices.map((dev) => (
                    <FilterChip
                      key={dev.deviceId}
                      active={ruleTargetIds.includes(dev.deviceId)}
                      onClick={() =>
                        setRuleTargetIds((prev) =>
                          prev.includes(dev.deviceId)
                            ? prev.filter((id) => id !== dev.deviceId)
                            : [...prev, dev.deviceId],
                        )
                      }
                    >
                      {dev.name}
                    </FilterChip>
                  ))
                : ruleTargetIds
                    .filter((id) => id !== DEFAULT_HEADLESS_POOL_ID)
                    .map((legacyId) => (
                      <FilterChip
                        key={legacyId}
                        active
                        onClick={() =>
                          setRuleTargetIds((prev) => prev.filter((id) => id !== legacyId))
                        }
                      >
                        {legacyId}
                      </FilterChip>
                    ))}
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(confirmDeleteChannel)}
        title={t("notify.confirmDeleteChannelTitle", {
          name: confirmDeleteChannel?.name ?? "",
        })}
        message={t("notify.confirmDeleteChannelMsg")}
        danger
        confirmLabel={t("common.confirmDelete")}
        onConfirm={() => {
          const target = confirmDeleteChannel;
          if (!target) return;
          void api
            .deleteChannel(target.channelId)
            .then(() => {
              pushToast(t("notify.channelDeleted", { name: target.name }), { tone: "info" });
              return load();
            })
            .catch((err) =>
              pushToast(t("notify.channelDeleteFailed"), {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            );
        }}
        onClose={() => setConfirmDeleteChannel(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteRule)}
        title={t("notify.confirmDeleteRuleTitle", { name: confirmDeleteRule?.name ?? "" })}
        message={t("notify.confirmDeleteRuleMsg")}
        danger
        confirmLabel={t("common.confirmDelete")}
        onConfirm={() => {
          const target = confirmDeleteRule;
          if (!target) return;
          void api
            .deleteNotifyRule(target.ruleId)
            .then(() => {
              pushToast(t("notify.ruleDeleted", { name: target.name }), { tone: "info" });
              return load();
            })
            .catch((err) =>
              pushToast(t("notify.ruleDeleteFailed"), {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            );
        }}
        onClose={() => setConfirmDeleteRule(null)}
      />

      <Modal
        open={Boolean(digestPreview)}
        title={t("notify.digestPreviewModalTitle", { date: digestPreview?.date ?? "" })}
        onClose={() => setDigestPreview(null)}
        footer={
          <Button
            variant="primary"
            disabled={sendingDigest || !channels.some((c) => c.enabled)}
            onClick={() => {
              setDigestPreview(null);
              void handleSendDigestNow();
            }}
          >
            <Send size={12} /> {t("notify.digestSendNowBtn")}
          </Button>
        }
      >
        {digestPreview && (
          <pre
            className="mono"
            style={{
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              fontSize: 12.5,
              lineHeight: 1.6,
              margin: 0,
              padding: 12,
              borderRadius: 8,
              background: "var(--bg-elevated)",
              border: "1px solid var(--border-subtle)",
              maxHeight: 420,
              overflowY: "auto",
            }}
          >
            {`${digestPreview.title}\n\n${digestPreview.body}`}
          </pre>
        )}
      </Modal>

      <ConfirmDialog
        open={confirmClearLogs}
        title={t("notify.confirmClearLogsTitle")}
        message={t("notify.confirmClearLogsMsg")}
        danger
        confirmLabel={t("notify.confirmClearLogsBtn")}
        onConfirm={() => void clearAllLogs()}
        onClose={() => setConfirmClearLogs(false)}
      />
    </>
  );
}
