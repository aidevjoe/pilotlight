import {
  type DailyDigestReport,
  DEFAULT_HEADLESS_POOL_ID,
  DEFAULT_NOTIFICATION_DIGEST_CONFIG,
  type NotificationChannelConfig,
  type NotificationDeliveryLog,
  type NotificationDigestConfig,
} from "@pilot/contracts";
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Eye,
  Pencil,
  Plus,
  Send,
  Trash2,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WebPushCard } from "../components/notifications/WebPushCard.js";
import {
  Badge,
  Button,
  Card,
  CollapsibleSection,
  ConfirmDialog,
  CopyButton,
  EmptyState,
  EntityActionBar,
  ErrorState,
  FieldError,
  FilterChip,
  FormErrorBanner,
  Input,
  Modal,
  NumberInput,
  PageHeader,
  SecretInput,
  Select,
  Textarea,
  TimeInput,
  ToggleSwitch,
} from "../components/ui/index.js";
import { api, type NotificationRuleItem } from "../lib/api/client.js";
import { type StaticMessageKey, type TranslateFn, useI18n } from "../lib/i18n/index.js";
import { formatDeliveryStatus } from "../lib/labels.js";
import { useAppStore } from "../lib/store.js";

const RunDetailDrawer = lazy(() =>
  import("../components/history/RunDetailDrawer.js").then((m) => ({
    default: m.RunDetailDrawer,
  })),
);

const COMMON_RULE_EVENTS: ReadonlyArray<{ id: string; labelKey: StaticMessageKey }> = [
  { id: "run.failed", labelKey: "notify.event.runFailed" },
  { id: "run.finished", labelKey: "notify.event.runFinished" },
  { id: "script.notify", labelKey: "notify.event.scriptNotify" },
  { id: "recovery.skipped", labelKey: "notify.event.recoverySkipped" },
  { id: "watchdog.stale", labelKey: "notify.event.watchdogStale" },
];

const TEMPLATE_PLACEHOLDER_CHIPS: readonly string[] = [
  "{{summary}}",
  "{{error}}",
  "{{duration}}",
  "{{eventType}}",
  "{{run.label}}",
  "{{run.status}}",
  "{{target.name}}",
  "{{title}}",
  "{{body}}",
];

function renderTemplatePreviewText(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, key: string) => vars[key] ?? "");
}

const EVENT_LABEL_KEY_MAP = new Map<string, StaticMessageKey>(
  COMMON_RULE_EVENTS.map((ev) => [ev.id, ev.labelKey]),
);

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

function strVal(cfg: Record<string, unknown>, key: string): string {
  const v = cfg[key];
  return typeof v === "string" ? v : "";
}

function summarizeChannelTarget(
  ch: NotificationChannelConfig,
  t: TranslateFn,
  webPushSubCount: number | null,
): string {
  const cfg = ch.config ?? {};
  switch (ch.type) {
    case "bark": {
      const endpoint = strVal(cfg, "endpoint");
      if (endpoint) return endpoint;
      const serverUrl = strVal(cfg, "serverUrl");
      if (serverUrl) return serverUrl.replace(/\/+$/, "");
      const hasKey = Boolean(strVal(cfg, "deviceKeyMasked")) || Boolean(strVal(cfg, "deviceKey"));
      return hasKey ? "https://api.day.app" : t("notify.target.unconfiguredAddr");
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
      if (webPushSubCount === null) return t("notify.target.webPushChannel");
      return webPushSubCount > 0
        ? t("notify.target.webPushDeviceCount", { count: webPushSubCount })
        : t("notify.target.webPushNoDevices");
  }
}

export function NotificationsPage() {
  const { t, formatDateTime } = useI18n();
  const { devices, isHeadlessMode, pushToast, subTab, navigate } = useAppStore();
  const [channels, setChannels] = useState<NotificationChannelConfig[]>([]);
  const [rules, setRules] = useState<NotificationRuleItem[]>([]);
  const [logs, setLogs] = useState<NotificationDeliveryLog[]>([]);
  const [webPushSubCount, setWebPushSubCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingChannel, setSavingChannel] = useState(false);
  const [savingRule, setSavingRule] = useState(false);
  const [testingChannelId, setTestingChannelId] = useState<string | null>(null);
  const [deletingLogId, setDeletingLogId] = useState<number | null>(null);
  const [expandedLogId, setExpandedLogId] = useState<number | null>(null);
  const [inspectRunId, setInspectRunId] = useState<string | null>(null);
  const [clearingLogs, setClearingLogs] = useState(false);
  const [confirmClearLogs, setConfirmClearLogs] = useState(false);
  const activeTemplateFieldRef = useRef<"title" | "body">("body");
  const titleTemplateRef = useRef<HTMLInputElement | null>(null);
  const bodyTemplateRef = useRef<HTMLTextAreaElement | null>(null);

  // 每日运行汇总与免打扰补发配置状态
  const [digestConfig, setDigestConfig] = useState<NotificationDigestConfig>({
    ...DEFAULT_NOTIFICATION_DIGEST_CONFIG,
  });
  const savedDigestConfigRef = useRef<NotificationDigestConfig>({
    ...DEFAULT_NOTIFICATION_DIGEST_CONFIG,
  });
  const dailyTimeTimerRef = useRef<number | null>(null);
  const [digestQueuedCount, setDigestQueuedCount] = useState(0);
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
    webhookSecretMasked?: string;
    verificationTokenMasked?: string;
  }>({});
  const [confirmDeleteChannel, setConfirmDeleteChannel] =
    useState<NotificationChannelConfig | null>(null);
  const [confirmDeleteRule, setConfirmDeleteRule] = useState<NotificationRuleItem | null>(null);
  const [chId, setChId] = useState("");
  const [chType, setChType] = useState<NotificationChannelConfig["type"]>("web_push");
  const [chName, setChName] = useState("");
  const [chEnabled, setChEnabled] = useState(true);
  type ChannelErrorField =
    | "form"
    | "bark"
    | "barkIcon"
    | "botWebhook"
    | "tgBotToken"
    | "tgChatId"
    | "webhookUrl"
    | "webhookHeaders";
  const [chFieldErrors, setChFieldErrors] = useState<Partial<Record<ChannelErrorField, string>>>(
    {},
  );
  const clearChFieldError = (...fields: ChannelErrorField[]) => {
    setChFieldErrors((prev) => {
      let changed = false;
      for (const f of fields) {
        if (prev[f]) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next = { ...prev };
      for (const f of fields) delete next[f];
      return next;
    });
  };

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
  const [feishuVerificationToken, setFeishuVerificationToken] = useState("");

  // Telegram 参数
  const [tgBotToken, setTgBotToken] = useState("");
  const [tgChatId, setTgChatId] = useState("");
  const [tgApiBase, setTgApiBase] = useState("");
  const [tgWebhookSecret, setTgWebhookSecret] = useState("");

  // 通用 Webhook 参数
  const [genericUrl, setGenericUrl] = useState("");
  const [genericHeadersJson, setGenericHeadersJson] = useState("");

  // 过滤 / 免打扰规则弹窗状态
  const [ruleModal, setRuleModal] = useState(false);
  const [editingRule, setEditingRule] = useState(false);
  const [ruleId, setRuleId] = useState("");
  const [ruleName, setRuleName] = useState("");
  const [ruleEnabled, setRuleEnabled] = useState(true);
  const [ruleEvents, setRuleEvents] = useState("run.failed,run.finished,script.notify");
  const [minSeverity, setMinSeverity] = useState<NotificationRuleItem["minSeverity"]>("info");
  const [cooldownSeconds, setCooldownSeconds] = useState(60);
  const [quietEnabled, setQuietEnabled] = useState(false);
  const [quietStart, setQuietStart] = useState("23:30");
  const [quietEnd, setQuietEnd] = useState("07:30");
  const [titleTemplate, setTitleTemplate] = useState("");
  const [bodyTemplate, setBodyTemplate] = useState("");
  const [ruleChannelIds, setRuleChannelIds] = useState<string[]>([]);
  const [ruleTargetIds, setRuleTargetIds] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [cRes, rRes, lRes, dRes, wpRes] = await Promise.all([
        api.listChannels(),
        api.listNotifyRules(),
        api.listNotifyLogs(50),
        api.getNotifyDigest().catch(() => null),
        api.listWebPushSubscriptions().catch(() => null),
      ]);
      setChannels(cRes.items);
      setRules(rRes.items);
      setLogs(lRes.items);
      if (wpRes) setWebPushSubCount(wpRes.items.length);
      if (dRes?.config) {
        const nextConfig = { ...DEFAULT_NOTIFICATION_DIGEST_CONFIG, ...dRes.config };
        setDigestConfig(nextConfig);
        savedDigestConfigRef.current = nextConfig;
        setDigestQueuedCount(typeof dRes.queuedQuietCount === "number" ? dRes.queuedQuietCount : 0);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLoadError(msg);
      pushToast(t("notify.loadFailed"), { tone: "danger", detail: msg });
    } finally {
      setLoading(false);
    }
  }, [pushToast, t]);

  useEffect(() => {
    return () => {
      if (dailyTimeTimerRef.current !== null) {
        window.clearTimeout(dailyTimeTimerRef.current);
      }
    };
  }, []);

  const visibleRuleEvents = useMemo(
    () =>
      isHeadlessMode
        ? COMMON_RULE_EVENTS.filter((ev) => ev.id !== "watchdog.stale")
        : COMMON_RULE_EVENTS,
    [isHeadlessMode],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (subTab !== "notifications-digest") return;
    navigate("settings", "notifications");
    void api
      .previewNotifyDigest()
      .then((res) => setDigestPreview(res.report))
      .catch((err) => {
        pushToast(t("notify.digestPreviewFailed"), {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        });
      });
  }, [navigate, pushToast, subTab, t]);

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
    setFeishuVerificationToken("");
    setTgBotToken("");
    setTgChatId("");
    setTgApiBase("");
    setTgWebhookSecret("");
    setGenericUrl("");
    setGenericHeadersJson("");
  };

  const defaultChannelNameForType = (type: NotificationChannelConfig["type"]): string => {
    if (type === "web_push") return t("notify.defaultWebPushName");
    if (type === "bark") return t("notify.defaultBarkName");
    return t(CHANNEL_TYPE_LABEL_KEYS[type]);
  };

  const hasWebPushChannel = useMemo(() => channels.some((c) => c.type === "web_push"), [channels]);
  const hasOtherWebPushChannel = useMemo(
    () => channels.some((c) => c.type === "web_push" && (!editingChannel || c.channelId !== chId)),
    [channels, editingChannel, chId],
  );

  const openCreateChannel = () => {
    const initialType: NotificationChannelConfig["type"] = hasWebPushChannel ? "bark" : "web_push";
    setEditingChannel(false);
    setEditingSecretMasks({});
    setChFieldErrors({});
    setChId(`ch-${Date.now().toString(36)}`);
    setChType(initialType);
    setChName(defaultChannelNameForType(initialType));
    setChEnabled(true);
    resetChannelFields();
    setChModal(true);
  };

  const openEditChannel = (ch: NotificationChannelConfig) => {
    const cfg = ch.config ?? {};
    setEditingChannel(true);
    setChFieldErrors({});
    setEditingSecretMasks({
      secretMasked: strVal(cfg, "secretMasked") || undefined,
      botTokenMasked: strVal(cfg, "botTokenMasked") || undefined,
      deviceKeyMasked: strVal(cfg, "deviceKeyMasked") || undefined,
      appSecretMasked: strVal(cfg, "appSecretMasked") || undefined,
      webhookSecretMasked: strVal(cfg, "webhookSecretMasked") || undefined,
      verificationTokenMasked: strVal(cfg, "verificationTokenMasked") || undefined,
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
        setFeishuVerificationToken(strVal(cfg, "verificationToken"));
      }
    } else if (ch.type === "telegram") {
      setTgBotToken(strVal(cfg, "botToken"));
      setTgChatId(strVal(cfg, "chatId"));
      setTgApiBase(strVal(cfg, "apiBase"));
      setTgWebhookSecret(strVal(cfg, "webhookSecret"));
    } else if (ch.type === "webhook") {
      setGenericUrl(strVal(cfg, "url"));
      const headers = cfg.headers;
      setGenericHeadersJson(
        headers && typeof headers === "object" ? JSON.stringify(headers, null, 2) : "",
      );
    }
    setChModal(true);
  };

  const buildChannelConfig = (): {
    config?: Record<string, unknown>;
    errors?: Partial<Record<ChannelErrorField, string>>;
  } => {
    if (chType === "bark") {
      const rawUrl = barkUrlInput.trim().replace(/\/+$/, "");
      const rawKey = barkDeviceKey.trim();
      const group = barkGroup.trim();
      const sound = barkSound.trim();
      const icon = barkIcon.trim();
      const errors: Partial<Record<ChannelErrorField, string>> = {};
      if (icon) {
        let validIcon = false;
        try {
          const parsed = new URL(icon);
          validIcon = parsed.protocol === "http:" || parsed.protocol === "https:";
        } catch {
          validIcon = false;
        }
        if (!validIcon) {
          errors.barkIcon = t("notify.errBarkIconUrl");
        }
      }
      const extra: Record<string, unknown> = {};
      if (group) extra.group = group;
      if (sound) extra.sound = sound;
      if (icon) extra.icon = icon;

      if (rawKey || (editingChannel && Boolean(editingSecretMasks.deviceKeyMasked))) {
        if (Object.keys(errors).length > 0) return { errors };
        return {
          config: {
            serverUrl: rawUrl || "https://api.day.app",
            ...(rawKey ? { deviceKey: rawKey } : {}),
            ...extra,
          },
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
        errors.bark = t("notify.errBarkUrlOrKey");
      }
      if (Object.keys(errors).length > 0) return { errors };
      return { config: { endpoint: rawUrl, ...extra } };
    }

    if (chType === "feishu" || chType === "dingtalk") {
      const webhookUrl = botWebhookUrl.trim();
      if (!webhookUrl) return { errors: { botWebhook: t("notify.errBotWebhook") } };
      const out: Record<string, unknown> = { webhookUrl };
      if (botSecret.trim()) out.secret = botSecret.trim();
      if (chType === "feishu") {
        if (feishuAppId.trim()) out.appId = feishuAppId.trim();
        if (feishuAppSecret.trim()) out.appSecret = feishuAppSecret.trim();
        if (feishuVerificationToken.trim()) {
          out.verificationToken = feishuVerificationToken.trim();
        }
      }
      return { config: out };
    }

    if (chType === "wecom") {
      const webhookUrl = botWebhookUrl.trim();
      if (!webhookUrl) return { errors: { botWebhook: t("notify.errWecomWebhook") } };
      return { config: { webhookUrl } };
    }

    if (chType === "telegram") {
      const botToken = tgBotToken.trim();
      const chatId = tgChatId.trim();
      const hasToken =
        Boolean(botToken) || (editingChannel && Boolean(editingSecretMasks.botTokenMasked));
      const errors: Partial<Record<ChannelErrorField, string>> = {};
      if (!hasToken) errors.tgBotToken = t("notify.errTelegramFields");
      if (!chatId) errors.tgChatId = t("notify.errTelegramFields");
      if (Object.keys(errors).length > 0) return { errors };
      const out: Record<string, unknown> = { chatId, ...(botToken ? { botToken } : {}) };
      if (tgApiBase.trim()) out.apiBase = tgApiBase.trim();
      if (tgWebhookSecret.trim()) out.webhookSecret = tgWebhookSecret.trim();
      return { config: out };
    }

    if (chType === "web_push") {
      return { config: {} };
    }

    const url = genericUrl.trim();
    const errors: Partial<Record<ChannelErrorField, string>> = {};
    if (!url) errors.webhookUrl = t("notify.errWebhookUrl");
    const out: Record<string, unknown> = { url };
    if (genericHeadersJson.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(genericHeadersJson.trim());
      } catch {
        errors.webhookHeaders = t("notify.errHeadersJson");
      }
      if (!errors.webhookHeaders) {
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          errors.webhookHeaders = t("notify.errHeadersObj");
        } else {
          out.headers = parsed;
        }
      }
    }
    if (Object.keys(errors).length > 0) return { errors };
    return { config: out };
  };

  const saveChannel = async () => {
    if (savingChannel) return;
    const { config, errors } = buildChannelConfig();
    if (errors || !config) {
      setChFieldErrors(errors ?? {});
      return;
    }
    setChFieldErrors({});
    setSavingChannel(true);
    try {
      const effectiveId = chId.trim() || `ch-${Date.now().toString(36)}`;
      await api.saveChannel({
        channelId: effectiveId,
        type: chType,
        name: chName.trim() || effectiveId,
        enabled: chEnabled,
        config,
      });
      pushToast(editingChannel ? t("notify.channelUpdated") : t("notify.channelSaved"), {
        tone: "success",
      });
      setChModal(false);
      await load();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setChFieldErrors({ form: msg });
    } finally {
      setSavingChannel(false);
    }
  };

  const openCreateRule = () => {
    setEditingRule(false);
    setRuleId(`rule-${Date.now().toString(36)}`);
    setRuleName(t("notify.defaultRuleName"));
    setRuleEnabled(true);
    setRuleEvents("run.failed,run.finished,script.notify");
    setMinSeverity("info");
    setCooldownSeconds(60);
    setQuietEnabled(false);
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
    const hasQuiet = Boolean(rule.quietStart && rule.quietEnd);
    setQuietEnabled(hasQuiet);
    setQuietStart(rule.quietStart ?? "23:30");
    setQuietEnd(rule.quietEnd ?? "07:30");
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
      const effectiveRuleId = ruleId.trim() || `rule-${Date.now().toString(36)}`;
      await api.saveNotifyRule({
        ruleId: effectiveRuleId,
        name: ruleName.trim() || effectiveRuleId,
        enabled: ruleEnabled,
        events: ruleEvents
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        minSeverity,
        targetIds: ruleTargetIds,
        channelIds: ruleChannelIds,
        cooldownSeconds,
        quietStart: quietEnabled ? quietStart.trim() || undefined : undefined,
        quietEnd: quietEnabled ? quietEnd.trim() || undefined : undefined,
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

  const updateDigestConfig = async (patch: Partial<NotificationDigestConfig>) => {
    const prevSaved = savedDigestConfigRef.current;
    setDigestConfig((prev) => ({ ...prev, ...patch }));
    try {
      const res = await api.saveNotifyDigest(patch);
      setDigestConfig(res.config);
      savedDigestConfigRef.current = res.config;
      setDigestQueuedCount(res.queuedQuietCount);
      pushToast(t("notify.digestSaved"), { tone: "success" });
    } catch (err) {
      setDigestConfig(prevSaved);
      pushToast(t("notify.digestSaveFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleDailyTimeChange = (dailyTime: string) => {
    const nextTime = dailyTime || "21:00";
    setDigestConfig((prev) => ({ ...prev, dailyTime: nextTime }));
    if (dailyTimeTimerRef.current !== null) {
      window.clearTimeout(dailyTimeTimerRef.current);
    }
    dailyTimeTimerRef.current = window.setTimeout(() => {
      dailyTimeTimerRef.current = null;
      void updateDigestConfig({ dailyTime: nextTime });
    }, 400);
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
      const res = await api.sendNotifyDigest([]);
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

  const selectedEventSet = useMemo(
    () =>
      new Set(
        ruleEvents
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    [ruleEvents],
  );

  const insertTemplateVar = (token: string) => {
    const activeEl = document.activeElement;
    const target: "title" | "body" =
      activeEl === titleTemplateRef.current
        ? "title"
        : activeEl === bodyTemplateRef.current
          ? "body"
          : activeTemplateFieldRef.current;
    activeTemplateFieldRef.current = target;
    const el = target === "title" ? titleTemplateRef.current : bodyTemplateRef.current;
    const setter = target === "title" ? setTitleTemplate : setBodyTemplate;
    const start = el?.selectionStart;
    const end = el?.selectionEnd;
    setter((prev) => {
      if (typeof start === "number" && typeof end === "number") {
        return `${prev.slice(0, start)}${token}${prev.slice(end)}`;
      }
      return `${prev}${token}`;
    });
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      if (typeof start === "number") {
        const caret = start + token.length;
        el.setSelectionRange(caret, caret);
      }
    });
  };

  const channelMap = useMemo(() => new Map(channels.map((ch) => [ch.channelId, ch])), [channels]);
  const hasQuietRule = useMemo(
    () => rules.some((r) => Boolean(r.quietStart && r.quietEnd)),
    [rules],
  );

  const templatePreview = useMemo(() => {
    const firstEvent = Array.from(selectedEventSet)[0] ?? "run.failed";
    const isFailed = firstEvent === "run.failed";
    const sampleVars: Record<string, string> = {
      title: isFailed
        ? t("notify.templateSample.failedTitle")
        : t("notify.templateSample.finishedTitle"),
      body: isFailed
        ? t("notify.templateSample.failedBody")
        : t("notify.templateSample.finishedBody"),
      summary: t("notify.templateSample.summary"),
      error: isFailed ? t("notify.templateSample.error") : "",
      duration: isFailed ? "12.4s" : "4.2s",
      eventType: firstEvent,
      "run.label": t("notify.templateSample.label"),
      "run.status": isFailed ? "failed" : "success",
      "run.id": "run-sample-01",
      "target.name": isHeadlessMode
        ? t("schedules.headlessBadge")
        : (devices[0]?.name ?? "Pixel-8"),
      "target.id": isHeadlessMode
        ? DEFAULT_HEADLESS_POOL_ID
        : (devices[0]?.deviceId ?? "android:pixel8"),
      severity: isFailed ? "error" : "info",
      ts: new Date().toISOString(),
    };
    const renderedTitle = titleTemplate.trim()
      ? renderTemplatePreviewText(titleTemplate.trim(), sampleVars) || sampleVars.title
      : sampleVars.title;
    const renderedBody = bodyTemplate.trim()
      ? renderTemplatePreviewText(bodyTemplate.trim(), sampleVars) || sampleVars.body
      : sampleVars.body;
    return { title: renderedTitle, body: renderedBody };
  }, [selectedEventSet, titleTemplate, bodyTemplate, isHeadlessMode, devices, t]);

  return (
    <>
      <PageHeader title={t("notify.title")} subtitle={t("notify.subtitle")} />

      {loadError && channels.length === 0 && rules.length === 0 ? (
        <Card>
          <ErrorState
            title={t("notify.loadFailed")}
            detail={loadError}
            onRetry={() => void load()}
          />
        </Card>
      ) : loading ? (
        <>
          <Card title={t("notify.channelsCardTitle")}>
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
                    <div className="pl-row pl-gap-2">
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
                  <div className="pl-row pl-shrink-0">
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

          <Card title={t("notify.rulesCardTitle")}>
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
                    <div className="pl-row pl-gap-2">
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
                  <div className="pl-row pl-shrink-0">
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
          <Card
            title={t("notify.channelsCardTitle")}
            action={
              <Button
                size="sm"
                iconOnly
                title={t("notify.addChannelBtn")}
                aria-label={t("notify.addChannelBtn")}
                onClick={openCreateChannel}
              >
                <Plus size={14} />
              </Button>
            }
          >
            {channels.length === 0 ? (
              <EmptyState
                title={t("notify.channelsEmpty")}
                action={
                  <Button size="sm" variant="primary" onClick={openCreateChannel}>
                    <Plus size={14} /> {t("notify.addChannelBtn")}
                  </Button>
                }
              />
            ) : (
              <div className="pl-flex-col pl-gap-2-5">
                {channels.map((c) => {
                  const typeKey = CHANNEL_TYPE_LABEL_KEYS[c.type];
                  const testLabel =
                    testingChannelId === c.channelId ? t("notify.testingBtn") : t("notify.testBtn");
                  return (
                    <div
                      key={c.channelId}
                      className="pl-between"
                      data-disabled={!c.enabled || undefined}
                      style={{
                        padding: "10px 12px",
                        borderRadius: 8,
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border-subtle)",
                        gap: 10,
                      }}
                    >
                      <div className="pl-min-w-0 pl-flex-1 pl-disabled-dim">
                        <div className="pl-row pl-flex-wrap">
                          <strong>{c.name}</strong>
                          <Badge tone="amber">{typeKey ? t(typeKey) : c.type}</Badge>
                        </div>
                        <div
                          className={
                            c.type === "web_push" ? "muted truncate" : "muted mono truncate"
                          }
                          style={{ fontSize: "var(--text-xs)", marginTop: 2 }}
                        >
                          {summarizeChannelTarget(c, t, webPushSubCount)}
                        </div>
                      </div>
                      <EntityActionBar
                        toggle={
                          <ToggleSwitch
                            checked={c.enabled}
                            ariaLabel={
                              c.enabled
                                ? t("notify.disableChannelAria", { name: c.name })
                                : t("notify.enableChannelAria", { name: c.name })
                            }
                            onChange={(next) => void toggleChannelEnabled(c, next)}
                          />
                        }
                      >
                        <Button
                          size="sm"
                          iconOnly
                          disabled={testingChannelId === c.channelId}
                          title={testLabel}
                          aria-label={testLabel}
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
                          <Send size={12} />
                        </Button>
                        <Button
                          size="sm"
                          iconOnly
                          title={t("common.edit")}
                          aria-label={t("common.edit")}
                          onClick={() => openEditChannel(c)}
                        >
                          <Pencil size={12} />
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          iconOnly
                          title={t("notify.deleteChannelAria", { name: c.name })}
                          aria-label={t("notify.deleteChannelAria", { name: c.name })}
                          onClick={() => setConfirmDeleteChannel(c)}
                        >
                          <Trash2 size={12} />
                        </Button>
                      </EntityActionBar>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          <WebPushCard
            hasWebPushChannel={hasWebPushChannel}
            onChannelsChanged={load}
            onSubscriptionsChanged={setWebPushSubCount}
          />

          <Card
            title={t("notify.digestCardTitle")}
            action={
              <div className="pl-row pl-gap-1-5 pl-flex-wrap pl-items-center">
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
            }
          >
            <div className="pl-flex-col">
              <div
                className="pl-between"
                style={{
                  padding: digestConfig.enabled ? "2px 0 12px" : "2px 0",
                  gap: 12,
                  alignItems: "center",
                }}
              >
                <div className="pl-min-w-0 pl-flex-1">
                  <div className="pl-text-base pl-font-semibold">
                    {t("notify.digestEnableLabel")}
                  </div>
                  <div className="muted pl-text-xs pl-mt-0-5">{t("notify.digestEnableDesc")}</div>
                </div>
                <div className="pl-row pl-gap-2-5 pl-shrink-0 pl-flex-nowrap pl-items-center">
                  {digestConfig.enabled && (
                    <div className="pl-schedule-time-pill">
                      <TimeInput
                        variant="inline"
                        ariaLabel={t("notify.digestDailyTime")}
                        value={digestConfig.dailyTime}
                        onChange={handleDailyTimeChange}
                      />
                    </div>
                  )}
                  <ToggleSwitch
                    checked={digestConfig.enabled}
                    ariaLabel={t("notify.digestEnableLabel")}
                    onChange={(enabled) => void updateDigestConfig({ enabled })}
                  />
                </div>
              </div>

              {digestConfig.enabled && (
                <>
                  <div
                    className="pl-between"
                    style={{
                      padding: "11px 0",
                      gap: 12,
                      alignItems: "center",
                      borderTop: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div className="pl-min-w-0 pl-flex-1">
                      <div className="pl-text-sm pl-font-medium">
                        {t("notify.digestIncludeOutputsLabel")}
                      </div>
                      <div className="muted pl-text-xs pl-mt-0-5">
                        {t("notify.digestIncludeOutputsDesc")}
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={digestConfig.includeRunOutputs}
                      ariaLabel={t("notify.digestIncludeOutputsLabel")}
                      onChange={(includeRunOutputs) =>
                        void updateDigestConfig({ includeRunOutputs })
                      }
                    />
                  </div>

                  <div
                    className="pl-between"
                    style={{
                      padding: "11px 0 2px",
                      gap: 12,
                      alignItems: "center",
                      borderTop: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div className="pl-min-w-0 pl-flex-1">
                      <div className="pl-text-sm pl-font-medium">
                        {t("notify.digestSkipEmptyLabel")}
                      </div>
                      <div className="muted pl-text-xs pl-mt-0-5">
                        {t("notify.digestSkipEmptyDesc")}
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={digestConfig.skipIfEmpty}
                      ariaLabel={t("notify.digestSkipEmptyLabel")}
                      onChange={(skipIfEmpty) => void updateDigestConfig({ skipIfEmpty })}
                    />
                  </div>
                </>
              )}
            </div>
          </Card>

          <Card
            title={t("notify.rulesCardTitle")}
            action={
              <div className="pl-row pl-gap-1-5 pl-items-center">
                {digestQueuedCount > 0 && (
                  <Badge tone="info">
                    {t("notify.digestQueuedBadge", { count: digestQueuedCount })}
                  </Badge>
                )}
                <Button
                  size="sm"
                  iconOnly
                  title={t("notify.newRuleBtn")}
                  aria-label={t("notify.newRuleBtn")}
                  onClick={openCreateRule}
                >
                  <Plus size={14} />
                </Button>
              </div>
            }
          >
            {rules.length === 0 ? (
              <EmptyState
                title={t("notify.rulesEmptyTitle")}
                detail={t("notify.rulesEmptyDetail")}
                action={
                  <Button size="sm" variant="primary" onClick={openCreateRule}>
                    <Plus size={14} /> {t("notify.newRuleBtn")}
                  </Button>
                }
              />
            ) : (
              <div className="pl-flex-col pl-gap-2-5">
                {rules.map((r) => {
                  const sevMeta = SEVERITY_META[r.minSeverity];
                  const sevLabel = sevMeta ? t(sevMeta.labelKey) : r.minSeverity;
                  const sevTone = sevMeta ? sevMeta.tone : ("info" as const);
                  const allVisibleSelected =
                    visibleRuleEvents.length > 0 &&
                    visibleRuleEvents.every((ev) => r.events.includes(ev.id));
                  const formattedEvents =
                    r.events.length === 0 || allVisibleSelected
                      ? t("notify.allEvents")
                      : r.events
                          .map((ev) => {
                            const key = EVENT_LABEL_KEY_MAP.get(ev);
                            return key ? t(key) : ev;
                          })
                          .join(t("notify.eventListSep"));
                  return (
                    <div
                      key={r.ruleId}
                      className="pl-between"
                      data-disabled={!r.enabled || undefined}
                      style={{
                        padding: "10px 12px",
                        borderRadius: 8,
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border-subtle)",
                        gap: 10,
                      }}
                    >
                      <div className="pl-min-w-0 pl-flex-1 pl-disabled-dim">
                        <div className="pl-row pl-flex-wrap">
                          <strong>{r.name}</strong>
                          {r.minSeverity !== "info" && (
                            <Badge tone={sevTone}>
                              {t("notify.minSeverityBadge", { level: sevLabel })}
                            </Badge>
                          )}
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
                        <div className="muted pl-text-xs pl-mt-0-5">
                          {t("notify.ruleSummaryEvents", {
                            events: formattedEvents,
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
                      <EntityActionBar
                        toggle={
                          <ToggleSwitch
                            checked={r.enabled}
                            ariaLabel={
                              r.enabled
                                ? t("notify.disableRuleAria", { name: r.name })
                                : t("notify.enableRuleAria", { name: r.name })
                            }
                            onChange={(next) => void toggleRuleEnabled(r, next)}
                          />
                        }
                      >
                        <Button
                          size="sm"
                          iconOnly
                          title={t("common.edit")}
                          aria-label={t("common.edit")}
                          onClick={() => openEditRule(r)}
                        >
                          <Pencil size={12} />
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          iconOnly
                          title={t("notify.deleteRuleAria", { name: r.name })}
                          aria-label={t("notify.deleteRuleAria", { name: r.name })}
                          onClick={() => setConfirmDeleteRule(r)}
                        >
                          <Trash2 size={12} />
                        </Button>
                      </EntityActionBar>
                    </div>
                  );
                })}
              </div>
            )}

            {(hasQuietRule || digestQueuedCount > 0) && (
              <div
                className="pl-between"
                style={{
                  marginTop: 12,
                  paddingTop: 12,
                  borderTop: "1px solid var(--border-subtle)",
                  gap: 12,
                  alignItems: "center",
                }}
              >
                <div className="pl-min-w-0 pl-flex-1">
                  <div className="pl-row pl-gap-2 pl-flex-wrap pl-items-center">
                    <span className="pl-text-base pl-font-medium">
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
                  <div className="muted pl-text-xs pl-mt-0-5">
                    {t("notify.digestBufferQuietDesc")}
                  </div>
                </div>
                <ToggleSwitch
                  checked={digestConfig.bufferQuietHours}
                  ariaLabel={t("notify.digestBufferQuietLabel")}
                  onChange={(bufferQuietHours) => void updateDigestConfig({ bufferQuietHours })}
                />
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
                    <th className="pl-w-full">{t("notify.colTitle")}</th>
                    <th className="pl-nowrap">{t("notify.colChannel")}</th>
                    <th className="pl-nowrap">{t("notify.colSeverity")}</th>
                    <th className="pl-nowrap">{t("notify.colStatus")}</th>
                    <th className="pl-nowrap">{t("notify.colTime")}</th>
                    <th className="pl-text-right pl-nowrap">{t("notify.colActions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((l) => {
                    const sevMeta = SEVERITY_META[l.severity];
                    const sevLabel = sevMeta ? t(sevMeta.labelKey) : l.severity;
                    const sevTone = sevMeta ? sevMeta.tone : ("neutral" as const);
                    const st = formatDeliveryStatus(l.status);
                    const ch = channelMap.get(l.channelId);
                    const chTypeKey = ch ? CHANNEL_TYPE_LABEL_KEYS[ch.type] : undefined;
                    const errorDetail = l.errorMessage?.trim() || undefined;
                    const bodyDetail = l.body?.trim() || undefined;
                    const hasDetail = Boolean(bodyDetail || errorDetail);
                    const isExpanded = expandedLogId === l.id;
                    return (
                      <tr key={l.id}>
                        <td style={{ width: "100%", maxWidth: 0 }}>
                          <div className="pl-row pl-gap-1 pl-items-center" style={{ minWidth: 0 }}>
                            {hasDetail ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                aria-label={t("notify.logExpandBodyAria")}
                                onClick={() => setExpandedLogId(isExpanded ? null : l.id)}
                                style={{
                                  width: "100%",
                                  minWidth: 0,
                                  justifyContent: "flex-start",
                                  height: "auto",
                                  minHeight: 0,
                                  padding: "2px 4px",
                                  margin: "-2px -4px",
                                }}
                              >
                                {isExpanded ? (
                                  <ChevronDown size={13} className="muted pl-shrink-0" />
                                ) : (
                                  <ChevronRight size={13} className="muted pl-shrink-0" />
                                )}
                                <span className="truncate" title={l.title}>
                                  {l.title}
                                </span>
                              </Button>
                            ) : (
                              <div className="truncate" title={l.title}>
                                {l.title}
                              </div>
                            )}
                          </div>
                          {!isExpanded && errorDetail && l.status === "failed" && (
                            <button
                              type="button"
                              title={errorDetail}
                              onClick={() => setExpandedLogId(l.id)}
                              className="mono"
                              style={{
                                display: "block",
                                width: "100%",
                                textAlign: "left",
                                background: "none",
                                border: "none",
                                padding: 0,
                                marginTop: 2,
                                fontSize: "var(--text-xs)",
                                lineHeight: 1.45,
                                cursor: "pointer",
                                color:
                                  "color-mix(in srgb, var(--status-danger) 85%, var(--text-muted))",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {errorDetail}
                            </button>
                          )}
                          {isExpanded && (
                            <div style={{ marginTop: 6 }}>
                              {bodyDetail && (
                                <pre
                                  className="pl-pre-preview mono"
                                  style={{ margin: 0, maxHeight: 200 }}
                                >
                                  {bodyDetail}
                                </pre>
                              )}
                              {errorDetail && (
                                <div
                                  className="mono pl-text-xs"
                                  style={{
                                    marginTop: bodyDetail ? 6 : 0,
                                    color:
                                      l.status === "failed"
                                        ? "color-mix(in srgb, var(--status-danger) 85%, var(--text-muted))"
                                        : "var(--text-muted)",
                                    whiteSpace: "pre-wrap",
                                    wordBreak: "break-word",
                                  }}
                                >
                                  {errorDetail}
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td
                          title={
                            ch ? `${ch.name} (${chTypeKey ? t(chTypeKey) : ch.type})` : l.channelId
                          }
                          className="pl-nowrap"
                        >
                          {ch ? (
                            ch.name
                          ) : (
                            <span className="muted">{t("notify.deletedChannel")}</span>
                          )}
                        </td>
                        <td className="pl-nowrap">
                          <Badge tone={sevTone}>{sevLabel}</Badge>
                        </td>
                        <td className="pl-nowrap">
                          <Badge tone={st.tone}>{st.label}</Badge>
                        </td>
                        <td className="tabular muted pl-nowrap">{formatDateTime(l.createdAt)}</td>
                        <td className="pl-text-right pl-nowrap">
                          <div
                            className="pl-row pl-flex-nowrap pl-gap-1"
                            style={{ justifyContent: "flex-end" }}
                          >
                            {l.runId && (
                              <Button
                                size="sm"
                                variant="ghost"
                                iconOnly
                                title={t("notify.logJumpRunAria")}
                                aria-label={t("notify.logJumpRunAria")}
                                onClick={() => setInspectRunId(l.runId ?? null)}
                              >
                                <ExternalLink size={13} />
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              iconOnly
                              disabled={deletingLogId === l.id || clearingLogs}
                              title={t("notify.deleteLogAria")}
                              aria-label={t("notify.deleteLogAria")}
                              onClick={() => void deleteLog(l.id)}
                            >
                              <Trash2 size={13} />
                            </Button>
                          </div>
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
                const st = formatDeliveryStatus(l.status);
                const ch = channelMap.get(l.channelId);
                const errorDetail = l.errorMessage?.trim() || undefined;
                const bodyDetail = l.body?.trim() || undefined;
                const hasDetail = Boolean(bodyDetail || errorDetail);
                const isExpanded = expandedLogId === l.id;
                return (
                  <div key={l.id} className="pl-mobile-card">
                    <div className="pl-mobile-card-head">
                      {hasDetail ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setExpandedLogId(isExpanded ? null : l.id)}
                          className="pl-mobile-card-title"
                          style={{
                            flex: 1,
                            minWidth: 0,
                            justifyContent: "flex-start",
                            height: "auto",
                            minHeight: 0,
                            padding: "2px 4px",
                            margin: "-2px -4px",
                          }}
                        >
                          {isExpanded ? (
                            <ChevronDown size={13} className="muted pl-shrink-0" />
                          ) : (
                            <ChevronRight size={13} className="muted pl-shrink-0" />
                          )}
                          <span>{l.title}</span>
                        </Button>
                      ) : (
                        <div className="pl-mobile-card-title" style={{ flex: 1 }}>
                          {l.title}
                        </div>
                      )}
                      <Badge tone={st.tone}>{st.label}</Badge>
                    </div>
                    {!isExpanded && errorDetail && l.status === "failed" && (
                      <button
                        type="button"
                        title={errorDetail}
                        onClick={() => setExpandedLogId(l.id)}
                        className="mono"
                        style={{
                          display: "block",
                          width: "100%",
                          textAlign: "left",
                          background: "none",
                          border: "none",
                          padding: 0,
                          marginTop: 4,
                          fontSize: "var(--text-xs)",
                          lineHeight: 1.45,
                          cursor: "pointer",
                          color: "color-mix(in srgb, var(--status-danger) 85%, var(--text-muted))",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {errorDetail}
                      </button>
                    )}
                    {isExpanded && (
                      <div style={{ marginTop: 6 }}>
                        {bodyDetail && (
                          <pre
                            className="pl-pre-preview mono"
                            style={{ margin: 0, maxHeight: 180 }}
                          >
                            {bodyDetail}
                          </pre>
                        )}
                        {errorDetail && (
                          <div
                            className="mono pl-text-xs"
                            style={{
                              marginTop: bodyDetail ? 6 : 0,
                              color:
                                l.status === "failed"
                                  ? "color-mix(in srgb, var(--status-danger) 85%, var(--text-muted))"
                                  : "var(--text-muted)",
                              whiteSpace: "pre-wrap",
                              wordBreak: "break-word",
                            }}
                          >
                            {errorDetail}
                          </div>
                        )}
                      </div>
                    )}
                    <div className="pl-mobile-card-meta">
                      <Badge tone={sevTone}>{sevLabel}</Badge>
                      <span>{ch ? ch.name : t("notify.deletedChannel")}</span>
                    </div>
                    <div className="pl-mobile-card-foot">
                      <span className="muted tabular pl-text-xs">
                        {formatDateTime(l.createdAt)}
                      </span>
                      <div className="pl-row pl-flex-nowrap pl-gap-1">
                        {l.runId && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setInspectRunId(l.runId ?? null)}
                          >
                            <ExternalLink size={12} /> {t("notify.logJumpRunBtn")}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          iconOnly
                          disabled={deletingLogId === l.id || clearingLogs}
                          title={t("notify.deleteLogAria")}
                          aria-label={t("notify.deleteLogAria")}
                          onClick={() => void deleteLog(l.id)}
                        >
                          <Trash2 size={13} />
                        </Button>
                      </div>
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
        <FormErrorBanner message={chFieldErrors.form} />
        <div className="pl-grid pl-grid-2">
          <label className="pl-field">
            <span className="pl-label">{t("notify.fieldDisplayName")}</span>
            <Input value={chName} onChange={(e) => setChName(e.target.value)} />
          </label>
          <label className="pl-field">
            <span className="pl-label">{t("notify.fieldChannelType")}</span>
            <Select
              value={chType}
              onChange={(e) => {
                const nextType = e.target.value as NotificationChannelConfig["type"];
                setChFieldErrors({});
                if (!editingChannel && chName.trim() === defaultChannelNameForType(chType)) {
                  setChName(defaultChannelNameForType(nextType));
                }
                setChType(nextType);
              }}
            >
              {!hasOtherWebPushChannel && (
                <option value="web_push">{t("notify.channelOption.webPush")}</option>
              )}
              <option value="bark">Bark</option>
              <option value="feishu">{t("notify.channelOption.feishu")}</option>
              <option value="dingtalk">{t("notify.channelOption.dingtalk")}</option>
              <option value="wecom">{t("notify.channelOption.wecom")}</option>
              <option value="telegram">{t("notify.channelOption.telegram")}</option>
              <option value="webhook">{t("notify.channelType.webhook")}</option>
            </Select>
          </label>
        </div>
        <div className="pl-between">
          <span className="pl-text-base pl-font-medium">{t("notify.fieldEnableChannel")}</span>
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
              <Input
                mono
                placeholder={t("notify.fieldBarkUrlPlaceholder")}
                value={barkUrlInput}
                onChange={(e) => {
                  setBarkUrlInput(e.target.value);
                  clearChFieldError("bark");
                }}
              />
            </label>
            <div className="pl-field">
              <span className="pl-label">{t("notify.fieldBarkKey")}</span>
              <SecretInput
                savedMasked={editingSecretMasks.deviceKeyMasked}
                placeholder={t("notify.fieldBarkKeyPlaceholder")}
                value={barkDeviceKey}
                onRevealSaved={async () =>
                  (await api.revealChannelSecrets(chId)).secrets.deviceKey ?? ""
                }
                onChange={(next) => {
                  setBarkDeviceKey(next);
                  clearChFieldError("bark");
                }}
              />
              <FieldError message={chFieldErrors.bark} />
            </div>
            <div className="pl-grid pl-grid-2">
              <label className="pl-field">
                <span className="pl-label">{t("notify.fieldBarkGroup")}</span>
                <Input
                  placeholder="Pilotlight"
                  value={barkGroup}
                  onChange={(e) => setBarkGroup(e.target.value)}
                />
              </label>
              <label className="pl-field">
                <span className="pl-label">{t("notify.fieldBarkSound")}</span>
                <Input
                  mono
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
                    style={{
                      height: 22,
                      minHeight: 22,
                      padding: "0 6px",
                      fontSize: "var(--text-xs)",
                    }}
                    onClick={() => {
                      setBarkIcon("");
                      clearChFieldError("barkIcon");
                    }}
                  >
                    {t("notify.barkIconResetBtn")}
                  </Button>
                )}
              </div>
              <Input
                mono
                placeholder={t("notify.fieldBarkIconPlaceholder")}
                value={barkIcon}
                onChange={(e) => {
                  setBarkIcon(e.target.value);
                  clearChFieldError("barkIcon");
                }}
              />
              <FieldError message={chFieldErrors.barkIcon} />
              {!barkIcon.trim() && (
                <div className="pl-notify-icon-preview">
                  <img src="/icon-192.png" alt="Pilotlight" />
                  <div className="pl-min-w-0 pl-flex-1">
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
              <Input
                mono
                placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                value={botWebhookUrl}
                onChange={(e) => {
                  setBotWebhookUrl(e.target.value);
                  clearChFieldError("botWebhook");
                }}
              />
              <FieldError message={chFieldErrors.botWebhook} />
            </label>
            {chType !== "wecom" && (
              <div className="pl-field">
                <span className="pl-label">{t("notify.fieldBotSecret")}</span>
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
                    <Input
                      mono
                      placeholder="cli_xxxxxxxxxxxx"
                      value={feishuAppId}
                      onChange={(e) => setFeishuAppId(e.target.value)}
                    />
                  </label>
                  <div className="pl-field">
                    <span className="pl-label">{t("notify.fieldFeishuAppSecret")}</span>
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
                <div className="pl-field">
                  <span className="pl-label">{t("notify.fieldFeishuVerificationToken")}</span>
                  <SecretInput
                    savedMasked={editingSecretMasks.verificationTokenMasked}
                    placeholder="v2_xxxxxxxxxxxx"
                    value={feishuVerificationToken}
                    onRevealSaved={async () =>
                      (await api.revealChannelSecrets(chId)).secrets.verificationToken ?? ""
                    }
                    onChange={setFeishuVerificationToken}
                  />
                </div>
                {chId && (
                  <div className="pl-field">
                    <span className="pl-label">{t("notify.callbackUrlLabel")}</span>
                    <div className="pl-row pl-gap-1-5">
                      <Input
                        readOnly
                        mono
                        className="pl-flex-1"
                        value={`${window.location.origin}/api/approvals/callbacks/feishu/${encodeURIComponent(chId)}`}
                      />
                      <CopyButton
                        value={`${window.location.origin}/api/approvals/callbacks/feishu/${encodeURIComponent(chId)}`}
                        iconSize={12}
                        label={t("common.copy")}
                        onCopied={() =>
                          pushToast(t("notify.callbackUrlCopied"), { tone: "success" })
                        }
                        onCopyError={() => pushToast(t("common.copyFailed"), { tone: "warn" })}
                      />
                    </div>
                    <p className="pl-help-text">{t("notify.feishuCallbackHint")}</p>
                  </div>
                )}
              </>
            )}
          </>
        )}

        {chType === "telegram" && (
          <>
            <div className="pl-grid pl-grid-2">
              <div className="pl-field">
                <span className="pl-label">Bot Token</span>
                <SecretInput
                  savedMasked={editingSecretMasks.botTokenMasked}
                  placeholder="123456:ABC-DEF..."
                  value={tgBotToken}
                  onRevealSaved={async () =>
                    (await api.revealChannelSecrets(chId)).secrets.botToken ?? ""
                  }
                  onChange={(next) => {
                    setTgBotToken(next);
                    clearChFieldError("tgBotToken");
                  }}
                />
                <FieldError message={chFieldErrors.tgBotToken} />
              </div>
              <label className="pl-field">
                <span className="pl-label">Chat ID</span>
                <Input
                  mono
                  placeholder="-1001234567890"
                  value={tgChatId}
                  onChange={(e) => {
                    setTgChatId(e.target.value);
                    clearChFieldError("tgChatId");
                  }}
                />
                <FieldError message={chFieldErrors.tgChatId} />
              </label>
            </div>
            <label className="pl-field">
              <span className="pl-label">{t("notify.fieldTgApiBase")}</span>
              <Input
                mono
                placeholder="https://api.telegram.org"
                value={tgApiBase}
                onChange={(e) => setTgApiBase(e.target.value)}
              />
            </label>
            <div className="pl-field">
              <span className="pl-label">{t("notify.fieldTgWebhookSecret")}</span>
              <SecretInput
                savedMasked={editingSecretMasks.webhookSecretMasked}
                placeholder="my-webhook-secret-token"
                value={tgWebhookSecret}
                onRevealSaved={async () =>
                  (await api.revealChannelSecrets(chId)).secrets.webhookSecret ?? ""
                }
                onChange={setTgWebhookSecret}
              />
            </div>
            {chId && (
              <div className="pl-field">
                <span className="pl-label">{t("notify.callbackUrlLabel")}</span>
                <div className="pl-row pl-gap-1-5">
                  <Input
                    readOnly
                    mono
                    className="pl-flex-1"
                    value={`${window.location.origin}/api/approvals/callbacks/telegram/${encodeURIComponent(chId)}`}
                  />
                  <CopyButton
                    value={`${window.location.origin}/api/approvals/callbacks/telegram/${encodeURIComponent(chId)}`}
                    iconSize={12}
                    label={t("common.copy")}
                    onCopied={() => pushToast(t("notify.callbackUrlCopied"), { tone: "success" })}
                    onCopyError={() => pushToast(t("common.copyFailed"), { tone: "warn" })}
                  />
                </div>
                <p className="pl-help-text">{t("notify.tgCallbackHint")}</p>
              </div>
            )}
          </>
        )}

        {chType === "webhook" && (
          <>
            <label className="pl-field">
              <span className="pl-label">{t("notify.fieldCallbackUrl")}</span>
              <Input
                mono
                placeholder="https://example.com/webhook"
                value={genericUrl}
                onChange={(e) => {
                  setGenericUrl(e.target.value);
                  clearChFieldError("webhookUrl");
                }}
              />
              <FieldError message={chFieldErrors.webhookUrl} />
            </label>
            <label className="pl-field">
              <span className="pl-label">{t("notify.fieldCustomHeaders")}</span>
              <Textarea
                mono
                style={{ minHeight: 80 }}
                placeholder={'{"Authorization": "Bearer ..."}'}
                value={genericHeadersJson}
                onChange={(e) => {
                  setGenericHeadersJson(e.target.value);
                  clearChFieldError("webhookHeaders");
                }}
              />
              <FieldError message={chFieldErrors.webhookHeaders} />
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
          <Input value={ruleName} onChange={(e) => setRuleName(e.target.value)} />
        </label>
        <div className="pl-between">
          <span className="pl-text-base pl-font-medium">{t("notify.fieldEnableRule")}</span>
          <ToggleSwitch
            checked={ruleEnabled}
            ariaLabel={t("notify.fieldEnableRule")}
            onChange={setRuleEnabled}
          />
        </div>
        <div className="pl-field">
          <span className="pl-label">{t("notify.fieldCommonEvents")}</span>
          <div className="pl-row pl-flex-wrap">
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

        <div className="pl-grid pl-grid-2">
          <label className="pl-field">
            <span className="pl-label">{t("notify.fieldMinSeverity")}</span>
            <Select
              value={minSeverity}
              onChange={(e) =>
                setMinSeverity(e.target.value as NotificationRuleItem["minSeverity"])
              }
            >
              <option value="info">{t("notify.severityOption.info")}</option>
              <option value="warn">{t("notify.severityOption.warn")}</option>
              <option value="error">{t("notify.severityOption.error")}</option>
              <option value="critical">{t("notify.severityOption.critical")}</option>
            </Select>
          </label>
          <label className="pl-field">
            <span className="pl-label">{t("notify.fieldCooldown")}</span>
            <NumberInput min={0} value={cooldownSeconds} onChange={setCooldownSeconds} />
          </label>
        </div>
        {selectedEventSet.has("run.finished") && minSeverity !== "info" && (
          <p className="pl-help-text" style={{ color: "var(--status-warn)", marginTop: -4 }}>
            {t("notify.runFinishedSeverityHint")}
          </p>
        )}
        <div className="pl-between">
          <span className="pl-text-base pl-font-medium">{t("notify.fieldEnableQuietHours")}</span>
          <ToggleSwitch
            checked={quietEnabled}
            ariaLabel={t("notify.fieldEnableQuietHours")}
            onChange={setQuietEnabled}
          />
        </div>
        {quietEnabled && (
          <div className="pl-grid pl-grid-2">
            <div className="pl-field">
              <span className="pl-label">{t("notify.fieldQuietStart")}</span>
              <TimeInput
                variant="field"
                ariaLabel={t("notify.fieldQuietStart")}
                value={quietStart}
                onChange={setQuietStart}
              />
            </div>
            <div className="pl-field">
              <span className="pl-label">{t("notify.fieldQuietEnd")}</span>
              <TimeInput
                variant="field"
                ariaLabel={t("notify.fieldQuietEnd")}
                value={quietEnd}
                onChange={setQuietEnd}
              />
            </div>
          </div>
        )}
        <CollapsibleSection
          key={`${ruleId}-${ruleModal ? "open" : "closed"}`}
          title={t("notify.ruleTemplatesTitle")}
          subtitle={t("notify.ruleTemplatesSubtitle")}
          defaultOpen={Boolean(titleTemplate || bodyTemplate)}
        >
          <div className="pl-field">
            <span className="pl-label">{t("notify.templateVarsLabel")}</span>
            <div className="pl-row pl-flex-wrap pl-gap-1-5">
              {TEMPLATE_PLACEHOLDER_CHIPS.map((token) => (
                <FilterChip
                  key={token}
                  size="sm"
                  mono
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insertTemplateVar(token)}
                >
                  {token}
                </FilterChip>
              ))}
            </div>
          </div>

          <label className="pl-field">
            <span className="pl-label">{t("notify.fieldTitleTemplate")}</span>
            <Input
              ref={titleTemplateRef}
              type="text"
              mono
              maxLength={200}
              placeholder={t("notify.fieldTitleTemplatePlaceholder", {
                example: "[{{run.status}}] {{run.label}}",
              })}
              value={titleTemplate}
              onFocus={() => {
                activeTemplateFieldRef.current = "title";
              }}
              onChange={(e) => setTitleTemplate(e.target.value)}
            />
          </label>
          <label className="pl-field">
            <span className="pl-label">{t("notify.fieldBodyTemplate")}</span>
            <Textarea
              ref={bodyTemplateRef}
              mono
              rows={3}
              maxLength={2000}
              placeholder={t("notify.fieldBodyTemplatePlaceholder", {
                example: "{{summary}}, {{duration}}, {{body}}",
              })}
              value={bodyTemplate}
              onFocus={() => {
                activeTemplateFieldRef.current = "body";
              }}
              onChange={(e) => setBodyTemplate(e.target.value)}
            />
          </label>
          {(titleTemplate.trim() || bodyTemplate.trim()) && (
            <div className="pl-field">
              <span className="pl-label">{t("notify.templatePreviewLabel")}</span>
              <pre className="pl-pre-preview mono" style={{ margin: 0 }}>
                {`${templatePreview.title}\n\n${templatePreview.body}`}
              </pre>
            </div>
          )}
        </CollapsibleSection>
        {channels.length > 0 && (
          <div className="pl-field">
            <span className="pl-label">{t("notify.fieldLimitChannels")}</span>
            <div className="pl-row pl-flex-wrap">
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
            <div className="pl-row pl-flex-wrap">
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
                    .map((orphanedId) => (
                      <FilterChip
                        key={orphanedId}
                        active
                        onClick={() =>
                          setRuleTargetIds((prev) => prev.filter((id) => id !== orphanedId))
                        }
                      >
                        {orphanedId}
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
      >
        {digestPreview && (
          <pre
            className="mono"
            style={{
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              fontSize: "var(--text-sm)",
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

      {inspectRunId && (
        <Suspense fallback={null}>
          <RunDetailDrawer
            runId={inspectRunId}
            onClose={() => setInspectRunId(null)}
            onSelectRunId={setInspectRunId}
          />
        </Suspense>
      )}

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
