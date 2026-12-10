import type { AppConfigView, IosCastMode, ScheduleWindow } from "@pilot/contracts";
import {
  Bell,
  Copy,
  Cpu,
  ExternalLink,
  Info,
  KeyRound,
  Lock,
  LogOut,
  Monitor,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ScanText,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Trash2,
  Webhook,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import {
  SegmentedControl,
  SettingRow,
  ToggleSwitch,
} from "../components/settings/SettingsControls.js";
import { VisionModelsCard } from "../components/settings/VisionModelsCard.js";
import {
  Badge,
  Button,
  Card,
  CollapsibleSection,
  ConfirmDialog,
  Skeleton,
} from "../components/ui/index.js";
import { type AuthTokenItem, type ScriptListItem, api } from "../lib/api/client.js";
import type {
  AssetCheckReport,
  FleetDeviceItem,
  OcrTestResult,
  WebhookItem,
} from "../lib/api/types.js";
import {
  type LocalePreference,
  type StaticMessageKey,
  translate,
  useI18n,
} from "../lib/i18n/index.js";
import { type NavTab, type ThemePreference, useAppStore } from "../lib/store.js";

export type SettingsSection =
  | "general"
  | "casting"
  | "recognition"
  | "notifications"
  | "runtime"
  | "security"
  | "about";

const SCRCPY_PRESETS = {
  smooth: { maxSize: 720, maxFps: 15, videoBitRate: 1_000_000, iFrameInterval: 4 },
  balanced: { maxSize: 960, maxFps: 24, videoBitRate: 2_000_000, iFrameInterval: 4 },
  sharp: { maxSize: 1280, maxFps: 30, videoBitRate: 4_000_000, iFrameInterval: 2 },
  ultra: { maxSize: 1080, maxFps: 60, videoBitRate: 4_000_000, iFrameInterval: 2 },
} as const;

type QualityPresetKey = keyof typeof SCRCPY_PRESETS | "custom";

const DOCKER_CLI_UPGRADE_COMMAND =
  "docker pull ghcr.io/aidevjoe/pilotlight:latest && docker rm -f pilotlight && docker run -d --name pilotlight --restart unless-stopped -p 8765:8765 -v pilotlight_data:/data/runtime ghcr.io/aidevjoe/pilotlight:latest";

/** 内置测试图：随 Web 产物一起分发，测试连接时无需设备或手动上传。 */
const OCR_TEST_SAMPLE_URL = "/ocr-sample.png";
let ocrTestSampleBase64: string | null = null;

async function loadOcrTestSample(): Promise<string> {
  if (ocrTestSampleBase64) return ocrTestSampleBase64;
  const res = await fetch(OCR_TEST_SAMPLE_URL);
  if (!res.ok) throw new Error(translate("settings.ocrSampleUnavailable", { status: res.status }));
  const bytes = new Uint8Array(await res.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  ocrTestSampleBase64 = btoa(binary);
  return ocrTestSampleBase64;
}

function detectQualityPreset(scrcpy: AppConfigView["scrcpy"]): QualityPresetKey {
  for (const [key, preset] of Object.entries(SCRCPY_PRESETS)) {
    if (
      scrcpy.maxSize === preset.maxSize &&
      scrcpy.maxFps === preset.maxFps &&
      scrcpy.videoBitRate === preset.videoBitRate &&
      scrcpy.iFrameInterval === preset.iFrameInterval
    ) {
      return key as keyof typeof SCRCPY_PRESETS;
    }
  }
  return "custom";
}

function serializeServerConfig(
  cfg: AppConfigView | null,
  headersText: string,
  secrets: { apiKey: string; appCode: string; secretKey: string },
): string {
  if (!cfg) return "";
  return JSON.stringify({
    ocr: cfg.ocr,
    patrol: cfg.patrol,
    scrcpy: cfg.scrcpy,
    iosCast: cfg.iosCast,
    console: cfg.console,
    scriptGateway: cfg.scriptGateway,
    retention: cfg.retention,
    watchdog: cfg.watchdog,
    headersText: headersText.trim(),
    secrets,
  });
}

const SETTINGS_NAV_GROUPS: ReadonlyArray<{
  labelKey: StaticMessageKey;
  items: ReadonlyArray<{
    id: SettingsSection;
    labelKey: StaticMessageKey;
    icon: typeof SlidersHorizontal;
  }>;
}> = [
  {
    labelKey: "settings.group.general",
    items: [{ id: "general", labelKey: "settings.section.general.label", icon: SlidersHorizontal }],
  },
  {
    labelKey: "settings.group.capabilities",
    items: [
      { id: "casting", labelKey: "settings.section.casting.label", icon: Monitor },
      { id: "recognition", labelKey: "settings.section.recognition.label", icon: ScanText },
      { id: "notifications", labelKey: "settings.section.notifications.label", icon: Bell },
    ],
  },
  {
    labelKey: "settings.group.system",
    items: [
      { id: "runtime", labelKey: "settings.section.runtime.label", icon: Cpu },
      { id: "security", labelKey: "settings.section.security.label", icon: ShieldCheck },
      { id: "about", labelKey: "settings.section.about.label", icon: Info },
    ],
  },
];

const SECTION_META: Record<
  SettingsSection,
  { titleKey: StaticMessageKey; subtitleKey: StaticMessageKey }
> = {
  general: {
    titleKey: "settings.section.general.title",
    subtitleKey: "settings.section.general.subtitle",
  },
  casting: {
    titleKey: "settings.section.casting.title",
    subtitleKey: "settings.section.casting.subtitle",
  },
  recognition: {
    titleKey: "settings.section.recognition.title",
    subtitleKey: "settings.section.recognition.subtitle",
  },
  notifications: {
    titleKey: "settings.section.notifications.title",
    subtitleKey: "settings.section.notifications.subtitle",
  },
  runtime: {
    titleKey: "settings.section.runtime.title",
    subtitleKey: "settings.section.runtime.subtitle",
  },
  security: {
    titleKey: "settings.section.security.title",
    subtitleKey: "settings.section.security.subtitle",
  },
  about: {
    titleKey: "settings.section.about.title",
    subtitleKey: "settings.section.about.subtitle",
  },
};

function WebhookSettingsCard() {
  const { pushToast } = useAppStore();
  const { t, formatDateTime } = useI18n();
  const [items, setItems] = useState<WebhookItem[]>([]);
  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [schedules, setSchedules] = useState<ScheduleWindow[]>([]);
  const [devices, setDevices] = useState<FleetDeviceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [rotatingWebhookId, setRotatingWebhookId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [targetType, setTargetType] = useState<"script" | "schedule">("script");
  const [targetId, setTargetId] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<WebhookItem | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [whRes, scRes, schRes, devRes] = await Promise.all([
        api.listWebhooks(),
        api.listScripts(),
        api.listSchedules(),
        api.listDevices(),
      ]);
      setItems(whRes.items);
      setScripts(scRes.items);
      setSchedules(schRes.items);
      setDevices(devRes.items);
    } catch (err) {
      pushToast(t("settings.webhook.loadFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }, [pushToast, t]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const targetOptions = useMemo(
    () =>
      targetType === "script"
        ? scripts.map((s) => ({ id: s.scriptId, label: `${s.name} (${s.scriptId})` }))
        : schedules.map((s) => ({ id: s.id, label: `${s.label} (${s.id})` })),
    [targetType, scripts, schedules],
  );

  useEffect(() => {
    if (targetOptions.length > 0 && !targetOptions.some((o) => o.id === targetId)) {
      setTargetId(targetOptions[0]?.id ?? "");
    }
  }, [targetOptions, targetId]);

  useEffect(() => {
    if (devices.length > 0 && !devices.some((d) => d.deviceId === deviceId)) {
      setDeviceId(devices[0]?.deviceId ?? "");
    }
  }, [devices, deviceId]);

  const buildTriggerUrl = (secret: string) =>
    `${window.location.origin}/api/webhooks/trigger/${encodeURIComponent(secret)}`;

  const handleCreate = async () => {
    if (!name.trim() || !targetId || !deviceId) {
      pushToast(t("settings.webhook.requiredWarn"), { tone: "warn" });
      return;
    }
    setCreating(true);
    try {
      await api.createWebhook({
        name: name.trim(),
        targetType,
        scriptId: targetType === "script" ? targetId : undefined,
        scheduleWindowId: targetType === "schedule" ? targetId : undefined,
        deviceId,
      });
      setName("");
      setShowForm(false);
      pushToast(t("settings.webhook.created"), { tone: "success" });
      await loadAll();
    } catch (err) {
      pushToast(t("settings.webhook.createFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setCreating(false);
    }
  };

  const copyText = (text: string, label: string) => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => pushToast(t("settings.webhook.copied", { label }), { tone: "success" }))
      .catch(() => pushToast(t("common.copyFailed"), { tone: "warn" }));
  };

  return (
    <Card
      title={
        <span className="pl-row">
          <Webhook size={16} /> {t("settings.webhook.cardTitle")}
          <Badge tone="neutral">{items.length}</Badge>
        </span>
      }
      action={
        <Button size="sm" variant="primary" onClick={() => setShowForm((v) => !v)}>
          <Plus size={13} /> {showForm ? t("common.collapse") : t("settings.webhook.newBtn")}
        </Button>
      }
    >
      <p className="pl-help-text">
        {t("settings.webhook.descBefore")} <code className="mono">deviceId</code>,{" "}
        <code className="mono">params</code> {t("settings.webhook.descAnd")}{" "}
        <code className="mono">waitSec</code> {t("settings.webhook.descAfter")}
      </p>

      {showForm && (
        <div
          style={{
            padding: 12,
            borderRadius: 10,
            background: "var(--bg-elevated)",
            border: "1px solid var(--border-subtle)",
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <div className="pl-grid pl-grid-2">
            <label className="pl-field">
              <span className="pl-label">{t("settings.webhook.name")}</span>
              <input
                className="pl-input"
                placeholder={t("settings.webhook.namePlaceholder")}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="pl-field">
              <span className="pl-label">{t("settings.webhook.targetType")}</span>
              <select
                className="pl-select"
                value={targetType}
                onChange={(e) => setTargetType(e.target.value as "script" | "schedule")}
              >
                <option value="script">{t("settings.webhook.typeScript")}</option>
                <option value="schedule">{t("settings.webhook.typeSchedule")}</option>
              </select>
            </label>
            <label className="pl-field">
              <span className="pl-label">
                {targetType === "script"
                  ? t("settings.webhook.targetScript")
                  : t("settings.webhook.targetSchedule")}
              </span>
              <select
                className="pl-select"
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
              >
                {targetOptions.length === 0 ? (
                  <option value="">{t("settings.webhook.noTargets")}</option>
                ) : (
                  targetOptions.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))
                )}
              </select>
            </label>
            <label className="pl-field">
              <span className="pl-label">{t("settings.webhook.defaultDevice")}</span>
              <select
                className="pl-select"
                value={deviceId}
                onChange={(e) => setDeviceId(e.target.value)}
              >
                {devices.length === 0 ? (
                  <option value="">{t("settings.webhook.noDevices")}</option>
                ) : (
                  devices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.name} ({d.platform})
                    </option>
                  ))
                )}
              </select>
            </label>
          </div>
          <div className="pl-row" style={{ justifyContent: "flex-end" }}>
            <Button size="sm" onClick={() => setShowForm(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={creating || !name.trim() || !targetId || !deviceId}
              onClick={() => void handleCreate()}
            >
              {creating ? t("common.creating") : t("common.confirmCreate")}
            </Button>
          </div>
        </div>
      )}

      {loading ? (
        <Skeleton rows={2} />
      ) : items.length === 0 ? (
        <div className="muted" style={{ fontSize: 12.5 }}>
          {t("settings.webhook.empty")}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {items.map((wh) => {
            const url = buildTriggerUrl(wh.secret);
            const curlCmd = `curl -X POST ${JSON.stringify(url)} -H "Content-Type: application/json" -d '{"waitSec":0}'`;
            const targetLabel =
              wh.targetType === "script"
                ? (scripts.find((s) => s.scriptId === wh.scriptId)?.name ?? wh.scriptId ?? "-")
                : (schedules.find((s) => s.id === wh.scheduleWindowId)?.label ??
                  wh.scheduleWindowId ??
                  "-");
            const devLabel = devices.find((d) => d.deviceId === wh.deviceId)?.name ?? wh.deviceId;
            return (
              <div key={wh.webhookId} className="pl-webhook-row">
                <div className="pl-between" style={{ gap: 8 }}>
                  <div className="pl-row" style={{ gap: 6, minWidth: 0 }}>
                    <strong>{wh.name}</strong>
                    <Badge tone={wh.enabled ? "success" : "neutral"}>
                      {wh.enabled ? t("common.enable") : t("common.disabled")}
                    </Badge>
                    <Badge tone="info">
                      {wh.targetType === "script"
                        ? t("settings.webhook.badgeScript")
                        : t("settings.webhook.badgeSchedule")}{" "}
                      · {targetLabel}
                    </Badge>
                    <Badge tone="neutral">{devLabel}</Badge>
                  </div>
                  <div className="pl-row" style={{ gap: 6, flexShrink: 0, flexWrap: "nowrap" }}>
                    <ToggleSwitch
                      ariaLabel={t("settings.webhook.toggleAria", { name: wh.name })}
                      checked={wh.enabled}
                      onChange={(checked) => {
                        void api
                          .updateWebhook(wh.webhookId, { enabled: checked })
                          .then(() => loadAll())
                          .catch((err) =>
                            pushToast(t("settings.webhook.statusFailed"), {
                              tone: "danger",
                              detail: err instanceof Error ? err.message : String(err),
                            }),
                          );
                      }}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      disabled={rotatingWebhookId === wh.webhookId}
                      title={t("settings.webhook.rotateTitle")}
                      aria-label={t("settings.webhook.rotateAria", { name: wh.name })}
                      onClick={() => {
                        if (rotatingWebhookId) return;
                        setRotatingWebhookId(wh.webhookId);
                        void api
                          .rotateWebhookSecret(wh.webhookId)
                          .then(() => {
                            pushToast(t("settings.webhook.rotated", { name: wh.name }), {
                              tone: "success",
                            });
                            return loadAll();
                          })
                          .catch((err) =>
                            pushToast(t("settings.webhook.rotateFailed"), {
                              tone: "danger",
                              detail: err instanceof Error ? err.message : String(err),
                            }),
                          )
                          .finally(() => setRotatingWebhookId(null));
                      }}
                    >
                      <RefreshCw size={12} />
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      iconOnly
                      aria-label={t("settings.webhook.deleteAria", { name: wh.name })}
                      onClick={() => setConfirmDelete(wh)}
                    >
                      <Trash2 size={12} />
                    </Button>
                  </div>
                </div>

                <div className="pl-webhook-url">
                  <code
                    className="mono"
                    style={{
                      flex: 1,
                      minWidth: 0,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {url}
                  </code>
                  <Button size="sm" onClick={() => copyText(url, t("settings.webhook.urlLabel"))}>
                    <Copy size={11} /> URL
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => copyText(curlCmd, t("settings.webhook.curlLabel"))}
                  >
                    curl
                  </Button>
                </div>

                <div className="muted tabular" style={{ fontSize: 11.5 }}>
                  {t("settings.webhook.triggerCount", { count: wh.triggerCount })}
                  {" · "}
                  {wh.lastTriggeredAt
                    ? t("settings.webhook.lastTriggered", {
                        time: formatDateTime(wh.lastTriggeredAt),
                      })
                    : t("settings.webhook.neverTriggered")}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title={t("settings.webhook.confirmDeleteTitle", { name: confirmDelete?.name ?? "" })}
        message={t("settings.webhook.confirmDeleteMsg")}
        danger
        confirmLabel={t("common.confirmDelete")}
        onConfirm={() => {
          const target = confirmDelete;
          if (!target) return;
          void api
            .deleteWebhook(target.webhookId)
            .then(() => {
              pushToast(t("settings.webhook.deleted", { name: target.name }), { tone: "info" });
              return loadAll();
            })
            .catch((err) =>
              pushToast(t("settings.webhook.deleteFailed"), {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            );
        }}
        onClose={() => setConfirmDelete(null)}
      />
    </Card>
  );
}

export function SettingsPage({
  section = "general",
  notificationsView,
}: {
  section?: SettingsSection;
  notificationsView?: ReactNode;
} = {}) {
  const {
    theme,
    setTheme,
    pushToast,
    navigate,
    registerBeforeNavigate,
    status,
    autoOpenMonitor,
    setAutoOpenMonitor,
    showScriptOverlay,
    setShowScriptOverlay,
    authState,
    refreshAuthState,
    logout,
    autoCheckUpdates,
    setAutoCheckUpdates,
    ignoredUpdateVersion,
    setIgnoredUpdateVersion,
    updateInfo,
    updateChecking,
    hasVisibleUpdate,
    checkForUpdates,
  } = useAppStore();
  const { preference, setPreference, t, formatDateTime } = useI18n();

  const [config, setConfig] = useState<AppConfigView | null>(null);
  const [savedConfig, setSavedConfig] = useState<AppConfigView | null>(null);
  const [savedHeadersText, setSavedHeadersText] = useState("{}");
  const [assets, setAssets] = useState<AssetCheckReport | null>(null);
  const [tokens, setTokens] = useState<AuthTokenItem[]>([]);
  const [authRequired, setAuthRequired] = useState(false);

  const [newTokenName, setNewTokenName] = useState("");
  const [creatingToken, setCreatingToken] = useState(false);
  const [pruningHistory, setPruningHistory] = useState(false);
  const [createdRawToken, setCreatedRawToken] = useState("");
  const [confirmDeleteToken, setConfirmDeleteToken] = useState<AuthTokenItem | null>(null);
  const [setupUsername, setSetupUsername] = useState("admin");
  const [setupPassword, setSetupPassword] = useState("");
  const [setupConfirm, setSetupConfirm] = useState("");
  const [setupBusy, setSetupBusy] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [customQualitySelected, setCustomQualitySelected] = useState(false);
  const [dockerUpgradeMode, setDockerUpgradeMode] = useState<"compose" | "cli">("compose");
  const [pendingNav, setPendingNav] = useState<{ tab: NavTab; subTab: string | null } | null>(null);
  const [confirmLogoutOpen, setConfirmLogoutOpen] = useState(false);

  // OCR API：请求头以 JSON 文本编辑，凭据只写不回显
  const [ocrHeadersText, setOcrHeadersText] = useState("{}");
  const [ocrSecrets, setOcrSecrets] = useState({
    apiKey: "",
    appCode: "",
    secretKey: "",
  });
  const [ocrTestResult, setOcrTestResult] = useState<OcrTestResult | null>(null);
  const [ocrTesting, setOcrTesting] = useState(false);

  const load = useCallback(async () => {
    try {
      const [cfg, ast, tok] = await Promise.all([
        api.getConfig(),
        api.getAssets(),
        api.listTokens(),
      ]);
      const headersStr = JSON.stringify(cfg.ocr.api.headers, null, 2);
      setConfig(cfg);
      setSavedConfig(cfg);
      setOcrHeadersText(headersStr);
      setSavedHeadersText(headersStr);
      setAssets(ast);
      setTokens(tok.items);
      setAuthRequired(tok.authRequired);
    } catch (err) {
      pushToast(t("settings.loadFailed"), { tone: "danger", detail: String(err) });
    } finally {
      setLoading(false);
    }
  }, [pushToast, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const isDirty = useMemo(() => {
    if (!config || !savedConfig) return false;
    const currentSig = serializeServerConfig(config, ocrHeadersText, ocrSecrets);
    const savedSig = serializeServerConfig(savedConfig, savedHeadersText, {
      apiKey: "",
      appCode: "",
      secretKey: "",
    });
    return currentSig !== savedSig;
  }, [config, savedConfig, ocrHeadersText, savedHeadersText, ocrSecrets]);

  useEffect(() => {
    if (!isDirty) {
      registerBeforeNavigate(null);
      return;
    }
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    registerBeforeNavigate((nextTab, nextSubTab) => {
      if (nextTab === "settings") return true;
      setPendingNav({ tab: nextTab, subTab: nextSubTab });
      return false;
    });
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      registerBeforeNavigate(null);
    };
  }, [isDirty, registerBeforeNavigate]);

  const discardChanges = () => {
    if (!savedConfig) return;
    setConfig(savedConfig);
    setCustomQualitySelected(false);
    setOcrHeadersText(savedHeadersText);
    setOcrSecrets({ apiKey: "", appCode: "", secretKey: "" });
    pushToast(t("settings.discarded"), { tone: "info" });
  };

  const parseOcrHeaders = (): Record<string, string> | null => {
    try {
      const parsed = JSON.parse(ocrHeadersText.trim() || "{}") as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(t("settings.ocrHeadersNotObj"));
      }
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value !== "string") {
          throw new Error(t("settings.ocrHeadersNotStr", { key }));
        }
        headers[key] = value;
      }
      return headers;
    } catch (err) {
      pushToast(t("settings.ocrHeadersInvalid"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  };

  const saveAllConfig = async () => {
    if (!config) return;
    const headers = parseOcrHeaders();
    if (!headers) return;
    const usesApi =
      config.ocr.mode === "api" ||
      config.ocr.platform.android === "api" ||
      config.ocr.platform.ios === "api";
    if (usesApi && !config.ocr.api.url.trim()) {
      pushToast(t("settings.ocrApiUrlRequired"), {
        tone: "warn",
        detail: t("settings.ocrApiUrlRequiredDetail"),
      });
      return;
    }
    const apiRest = {
      url: config.ocr.api.url,
      timeoutMs: config.ocr.api.timeoutMs,
      coordSpace: config.ocr.api.coordSpace,
      maxResponseBytes: config.ocr.api.maxResponseBytes,
    };
    const secrets = {
      ...(ocrSecrets.apiKey.trim() ? { apiKey: ocrSecrets.apiKey.trim() } : {}),
      ...(ocrSecrets.appCode.trim() ? { appCode: ocrSecrets.appCode.trim() } : {}),
      ...(ocrSecrets.secretKey.trim() ? { secretKey: ocrSecrets.secretKey.trim() } : {}),
    };
    setSaving(true);
    try {
      const saved = await api.saveConfig({
        ocr: { ...config.ocr, api: { ...apiRest, headers, ...secrets } },
        patrol: config.patrol,
        scrcpy: config.scrcpy,
        iosCast: config.iosCast,
        console: config.console,
        scriptGateway: config.scriptGateway,
        retention: config.retention,
        watchdog: config.watchdog,
      });
      const headersStr = JSON.stringify(saved.ocr.api.headers, null, 2);
      setConfig(saved);
      setSavedConfig(saved);
      setCustomQualitySelected(false);
      setOcrHeadersText(headersStr);
      setSavedHeadersText(headersStr);
      setOcrSecrets({ apiKey: "", appCode: "", secretKey: "" });
      pushToast(t("settings.saved"), { tone: "success" });
    } catch (err) {
      pushToast(t("settings.saveFailed"), { tone: "danger", detail: String(err) });
    } finally {
      setSaving(false);
    }
  };

  const runOcrConnectionTest = async () => {
    if (!config) return;
    const headers = parseOcrHeaders();
    if (!headers) return;
    setOcrTesting(true);
    try {
      const res = await api.testOcr({
        url: config.ocr.api.url.trim(),
        provider: config.ocr.provider,
        headers,
        timeoutMs: config.ocr.api.timeoutMs,
        coordSpace: config.ocr.api.coordSpace,
        imageBase64: await loadOcrTestSample(),
      });
      setOcrTestResult(res);
      if (!res.ok) {
        pushToast(t("settings.ocrTestConnFailed"), { tone: "danger", detail: res.error?.message });
      } else if (res.hasCoordinates) {
        pushToast(t("settings.ocrTestSuccess", { count: res.nodeCount ?? 0 }), { tone: "success" });
      } else {
        pushToast(t("settings.ocrTestNoCoords"), { tone: "warn" });
      }
    } catch (err) {
      pushToast(t("settings.ocrTestFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setOcrTesting(false);
    }
  };

  const createToken = async () => {
    if (!newTokenName.trim() || creatingToken) return;
    setCreatingToken(true);
    try {
      const res = await api.createToken(newTokenName.trim(), "admin");
      setCreatedRawToken(res.token);
      setNewTokenName("");
      pushToast(t("settings.security.tokenCreatedToast"), { tone: "success" });
      await load();
    } catch (err) {
      pushToast(t("settings.security.tokenCreateFailed"), { tone: "danger", detail: String(err) });
    } finally {
      setCreatingToken(false);
    }
  };

  const handleSetupAdmin = async () => {
    const cleanUser = setupUsername.trim();
    if (cleanUser.length < 2) {
      pushToast(t("auth.errUsernameMin"), { tone: "warn" });
      return;
    }
    if (setupPassword.length < 8) {
      pushToast(t("auth.errPasswordMin"), { tone: "warn" });
      return;
    }
    if (setupPassword !== setupConfirm) {
      pushToast(t("auth.errPasswordMismatch"), { tone: "warn" });
      return;
    }
    setSetupBusy(true);
    try {
      await api.setupAdmin(cleanUser, setupPassword);
      setSetupPassword("");
      setSetupConfirm("");
      await Promise.all([refreshAuthState(), load()]);
      pushToast(t("settings.security.adminEnabledToast"), { tone: "success" });
    } catch (err) {
      pushToast(t("settings.security.enableAdminFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSetupBusy(false);
    }
  };

  const handleChangePassword = async () => {
    if (!currentPassword || newPassword.length < 8) {
      pushToast(t("settings.security.passwordRequiredWarn"), { tone: "warn" });
      return;
    }
    if (newPassword !== confirmNewPassword) {
      pushToast(t("settings.security.newPasswordMismatch"), { tone: "warn" });
      return;
    }
    setPasswordBusy(true);
    try {
      await api.changePassword(currentPassword, newPassword);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmNewPassword("");
      await refreshAuthState();
      pushToast(t("settings.security.passwordUpdated"), { tone: "success" });
    } catch (err) {
      pushToast(t("settings.security.passwordFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPasswordBusy(false);
    }
  };

  const detectedQualityPreset = config?.scrcpy ? detectQualityPreset(config.scrcpy) : "balanced";
  const qualityPreset: QualityPresetKey = customQualitySelected ? "custom" : detectedQualityPreset;
  const ocrUsesApi = Boolean(
    config &&
      (config.ocr.mode === "api" ||
        config.ocr.platform.android === "api" ||
        config.ocr.platform.ios === "api"),
  );
  const handleManualUpdateCheck = async () => {
    const res = await checkForUpdates(true);
    if (!res) {
      pushToast(t("settings.about.checkFailedToast"), { tone: "warn" });
      return;
    }
    if (res.status === "update_available" && res.latestVersion) {
      pushToast(t("settings.about.checkFoundToast", { version: res.latestVersion }), {
        tone: "info",
      });
    } else if (res.status === "up_to_date") {
      pushToast(t("settings.about.checkUpToDateToast", { version: res.currentVersion }), {
        tone: "success",
      });
    } else if (res.status === "no_release") {
      pushToast(t("settings.about.checkNoReleaseToast"), { tone: "info" });
    } else {
      pushToast(t("settings.about.checkFailedToast"), {
        tone: "warn",
        detail: res.error,
      });
    }
  };

  const currentVersion = status?.version ?? updateInfo?.currentVersion ?? "0.2.1";
  const repoUrl = updateInfo?.repoUrl ?? "https://github.com/aidevjoe/pilotlight";
  const releasesUrl = updateInfo?.releasesUrl ?? `${repoUrl}/releases`;
  const issuesUrl = updateInfo?.issuesUrl ?? `${repoUrl}/issues`;
  const projectLicense = updateInfo?.license ?? "Apache-2.0";
  const isCurrentLatestIgnored = Boolean(
    updateInfo?.latestVersion && ignoredUpdateVersion === updateInfo.latestVersion,
  );
  const meta = SECTION_META[section];

  return (
    <div className="pl-settings-shell">
      {/* 左侧分组目录（窄屏自动折叠为横向胶囊栏） */}
      <nav className="pl-settings-nav" role="tablist" aria-label={t("settings.navAria")}>
        {SETTINGS_NAV_GROUPS.map((group) => (
          <div key={group.labelKey} className="pl-settings-nav-group">
            <div className="pl-settings-nav-group-label">{t(group.labelKey)}</div>
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-active={active || undefined}
                  className="pl-settings-nav-item"
                  onClick={() => navigate("settings", item.id)}
                >
                  <Icon size={15} />
                  <span>{t(item.labelKey)}</span>
                  {item.id === "about" && hasVisibleUpdate && (
                    <span
                      className="pl-update-dot"
                      style={{ marginLeft: "auto" }}
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      {/* 右侧单列居中内容区 */}
      <div className="pl-settings-content" data-wide={section === "notifications" || undefined}>
        {section === "notifications" ? (
          notificationsView
        ) : (
          <>
            <header className="pl-page-head" style={{ minHeight: 0 }}>
              <div className="pl-page-head-text">
                <h1 className="pl-page-title">{t(meta.titleKey)}</h1>
                <p className="pl-page-sub">{t(meta.subtitleKey)}</p>
              </div>
            </header>

            {loading && section !== "about" && section !== "general" && section !== "security" ? (
              <Card>
                <Skeleton rows={4} />
              </Card>
            ) : section === "general" ? (
              <>
                <Card title={t("settings.general.cardTitle")}>
                  <div className="pl-setting-list">
                    <SettingRow
                      title={t("settings.general.languageTitle")}
                      description={t("settings.general.languageDesc")}
                      badge={<Badge tone="neutral">{t("common.instantEffect")}</Badge>}
                      stackOnMobile
                      control={
                        <SegmentedControl<LocalePreference>
                          ariaLabel={t("settings.general.languageTitle")}
                          value={preference}
                          onChange={setPreference}
                          options={[
                            { value: "zh-CN", label: t("settings.general.languageZh") },
                            { value: "en-US", label: t("settings.general.languageEn") },
                            { value: "auto", label: t("settings.general.languageAuto") },
                          ]}
                        />
                      }
                    />
                    <SettingRow
                      title={t("settings.general.themeTitle")}
                      description={t("settings.general.themeDesc")}
                      badge={<Badge tone="neutral">{t("common.instantEffect")}</Badge>}
                      stackOnMobile
                      control={
                        <SegmentedControl<ThemePreference>
                          ariaLabel={t("settings.general.themeTitle")}
                          value={theme}
                          onChange={setTheme}
                          options={[
                            { value: "light", label: t("settings.general.themeLight") },
                            { value: "dark", label: t("settings.general.themeDark") },
                            { value: "system", label: t("settings.general.themeSystem") },
                          ]}
                        />
                      }
                    />
                    <SettingRow
                      title={t("settings.general.autoMonitorTitle")}
                      description={t("settings.general.autoMonitorDesc")}
                      badge={<Badge tone="neutral">{t("common.instantEffect")}</Badge>}
                      control={
                        <ToggleSwitch
                          ariaLabel={t("settings.general.autoMonitorTitle")}
                          checked={autoOpenMonitor}
                          onChange={setAutoOpenMonitor}
                        />
                      }
                    />
                    <SettingRow
                      title={t("settings.general.scriptOverlayTitle")}
                      description={t("settings.general.scriptOverlayDesc")}
                      badge={<Badge tone="neutral">{t("common.instantEffect")}</Badge>}
                      control={
                        <ToggleSwitch
                          ariaLabel={t("settings.general.scriptOverlayTitle")}
                          checked={showScriptOverlay}
                          onChange={setShowScriptOverlay}
                        />
                      }
                    />
                    <SettingRow
                      title={t("settings.about.autoCheckTitle")}
                      description={t("settings.about.autoCheckDesc")}
                      badge={<Badge tone="neutral">{t("common.instantEffect")}</Badge>}
                      control={
                        <ToggleSwitch
                          ariaLabel={t("settings.about.autoCheckTitle")}
                          checked={autoCheckUpdates}
                          onChange={setAutoCheckUpdates}
                        />
                      }
                    />
                  </div>
                </Card>

                {config ? (
                  <Card title={t("settings.general.patrolCardTitle")}>
                    <div className="pl-setting-list">
                      <SettingRow
                        title={t("settings.general.patrolTitle")}
                        description={t("settings.general.patrolDesc")}
                        control={
                          <ToggleSwitch
                            ariaLabel={t("settings.general.patrolTitle")}
                            checked={config.patrol.enabled}
                            onChange={(checked) =>
                              setConfig({
                                ...config,
                                patrol: { ...config.patrol, enabled: checked },
                              })
                            }
                          />
                        }
                      />
                    </div>
                  </Card>
                ) : loading ? (
                  <Card title={t("settings.general.patrolCardTitle")}>
                    <Skeleton rows={1} />
                  </Card>
                ) : null}
              </>
            ) : section === "casting" && config ? (
              <>
                <Card
                  title={
                    <span className="pl-row">
                      <Monitor size={15} /> {t("settings.casting.androidCard")}
                    </span>
                  }
                >
                  <div className="pl-setting-list">
                    <SettingRow
                      title={t("settings.casting.connectPolicy")}
                      description={t("settings.casting.connectPolicyDesc")}
                      stackOnMobile
                      control={
                        <select
                          aria-label={t("settings.casting.connectPolicyAria")}
                          className="pl-select pl-setting-control-select"
                          value={config.scrcpy.mode}
                          onChange={(e) =>
                            setConfig({
                              ...config,
                              scrcpy: {
                                ...config.scrcpy,
                                mode: e.target.value as AppConfigView["scrcpy"]["mode"],
                              },
                            })
                          }
                        >
                          <option value="on_demand">{t("settings.casting.modeOnDemand")}</option>
                          <option value="resident">{t("settings.casting.modeResident")}</option>
                          <option value="off">{t("settings.casting.modeOff")}</option>
                        </select>
                      }
                    />
                    <SettingRow
                      title={t("settings.casting.qualityPreset")}
                      description={t("settings.casting.qualityPresetDesc")}
                      stackOnMobile
                      control={
                        <select
                          aria-label={t("settings.casting.qualityPresetAria")}
                          className="pl-select pl-setting-control-select"
                          value={qualityPreset}
                          onChange={(e) => {
                            const val = e.target.value as QualityPresetKey;
                            if (val === "custom") {
                              setCustomQualitySelected(true);
                              return;
                            }
                            setCustomQualitySelected(false);
                            setConfig({
                              ...config,
                              scrcpy: { ...config.scrcpy, ...SCRCPY_PRESETS[val] },
                            });
                          }}
                        >
                          <option value="smooth">{t("settings.casting.qualitySmooth")}</option>
                          <option value="balanced">{t("settings.casting.qualityBalanced")}</option>
                          <option value="sharp">{t("settings.casting.qualitySharp")}</option>
                          <option value="ultra">{t("settings.casting.qualityUltra")}</option>
                          <option value="custom">{t("settings.casting.qualityCustom")}</option>
                        </select>
                      }
                    />
                    <SettingRow
                      title={t("settings.casting.videoCodec")}
                      description={t("settings.casting.videoCodecDesc")}
                      stackOnMobile
                      control={
                        <SegmentedControl<"auto" | "h264" | "h265">
                          ariaLabel={t("settings.casting.videoCodecAria")}
                          value={config.scrcpy.videoCodec ?? "auto"}
                          onChange={(videoCodec) =>
                            setConfig({
                              ...config,
                              scrcpy: { ...config.scrcpy, videoCodec },
                            })
                          }
                          options={[
                            { value: "auto", label: t("settings.casting.codecAuto") },
                            { value: "h264", label: "H.264" },
                            { value: "h265", label: "H.265" },
                          ]}
                        />
                      }
                    />
                    {qualityPreset === "custom" && (
                      <div
                        style={{
                          padding: 12,
                          margin: "4px 0 8px",
                          borderRadius: 10,
                          background: "var(--bg-elevated)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <div className="pl-grid pl-grid-2">
                          <label className="pl-field">
                            <span className="pl-label">{t("settings.casting.maxSize")}</span>
                            <input
                              type="number"
                              min={320}
                              max={4096}
                              step={16}
                              className="pl-input mono"
                              value={config.scrcpy.maxSize}
                              onChange={(e) =>
                                setConfig({
                                  ...config,
                                  scrcpy: {
                                    ...config.scrcpy,
                                    maxSize: Math.max(320, Number(e.target.value) || 960),
                                  },
                                })
                              }
                            />
                          </label>
                          <label className="pl-field">
                            <span className="pl-label">{t("settings.casting.maxFps")}</span>
                            <input
                              type="number"
                              min={1}
                              max={120}
                              className="pl-input mono"
                              value={config.scrcpy.maxFps}
                              onChange={(e) =>
                                setConfig({
                                  ...config,
                                  scrcpy: {
                                    ...config.scrcpy,
                                    maxFps: Math.max(1, Number(e.target.value) || 24),
                                  },
                                })
                              }
                            />
                          </label>
                          <label className="pl-field">
                            <span className="pl-label">{t("settings.casting.bitRate")}</span>
                            <input
                              type="number"
                              min={0.2}
                              max={20}
                              step={0.2}
                              className="pl-input mono"
                              value={Number((config.scrcpy.videoBitRate / 1_000_000).toFixed(2))}
                              onChange={(e) => {
                                const mbps = Number(e.target.value) || 2;
                                setConfig({
                                  ...config,
                                  scrcpy: {
                                    ...config.scrcpy,
                                    videoBitRate: Math.max(100_000, Math.round(mbps * 1_000_000)),
                                  },
                                });
                              }}
                            />
                          </label>
                          <label className="pl-field">
                            <span className="pl-label">{t("settings.casting.iFrameInterval")}</span>
                            <input
                              type="number"
                              min={1}
                              max={60}
                              className="pl-input mono"
                              value={config.scrcpy.iFrameInterval}
                              onChange={(e) =>
                                setConfig({
                                  ...config,
                                  scrcpy: {
                                    ...config.scrcpy,
                                    iFrameInterval: Math.max(1, Number(e.target.value) || 4),
                                  },
                                })
                              }
                            />
                          </label>
                        </div>
                      </div>
                    )}
                    <SettingRow
                      title={t("settings.casting.autoUnlock")}
                      description={t("settings.casting.autoUnlockDesc")}
                      control={
                        <ToggleSwitch
                          ariaLabel={t("settings.casting.autoUnlock")}
                          checked={config.scrcpy.autoUnlock}
                          onChange={(checked) =>
                            setConfig({
                              ...config,
                              scrcpy: { ...config.scrcpy, autoUnlock: checked },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      title={t("settings.casting.turnScreenOff")}
                      description={t("settings.casting.turnScreenOffDesc")}
                      control={
                        <ToggleSwitch
                          ariaLabel={t("settings.casting.turnScreenOff")}
                          checked={config.scrcpy.turnScreenOffOnConnect ?? true}
                          onChange={(checked) =>
                            setConfig({
                              ...config,
                              scrcpy: { ...config.scrcpy, turnScreenOffOnConnect: checked },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      title={t("settings.casting.powerOffOnClose")}
                      description={t("settings.casting.powerOffOnCloseDesc")}
                      control={
                        <ToggleSwitch
                          ariaLabel={t("settings.casting.powerOffOnClose")}
                          checked={config.scrcpy.powerOffOnClose ?? true}
                          onChange={(checked) =>
                            setConfig({
                              ...config,
                              scrcpy: { ...config.scrcpy, powerOffOnClose: checked },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      title={t("settings.casting.screenGuard")}
                      description={t("settings.casting.screenGuardDesc")}
                      control={
                        <ToggleSwitch
                          ariaLabel={t("settings.casting.screenGuardAria")}
                          checked={config.scrcpy.screenGuard}
                          onChange={(checked) =>
                            setConfig({
                              ...config,
                              scrcpy: { ...config.scrcpy, screenGuard: checked },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      title={t("settings.casting.clipboardSync")}
                      description={t("settings.casting.clipboardSyncDesc")}
                      control={
                        <ToggleSwitch
                          ariaLabel={t("settings.casting.clipboardSyncAria")}
                          checked={config.scrcpy.clipboardSync !== false}
                          onChange={(checked) =>
                            setConfig({
                              ...config,
                              scrcpy: { ...config.scrcpy, clipboardSync: checked },
                            })
                          }
                        />
                      }
                    />
                  </div>

                  <CollapsibleSection
                    title={t("settings.casting.advancedTitle")}
                    subtitle={t("settings.casting.advancedSubtitle")}
                    defaultOpen={false}
                  >
                    <div className="pl-grid pl-grid-2">
                      <label className="pl-field">
                        <span className="pl-label">{t("settings.casting.preconnectLead")}</span>
                        <input
                          type="number"
                          min={0}
                          max={86400}
                          className="pl-input mono"
                          value={config.scrcpy.preconnectLeadSeconds}
                          onChange={(e) =>
                            setConfig({
                              ...config,
                              scrcpy: {
                                ...config.scrcpy,
                                preconnectLeadSeconds: Math.max(0, Number(e.target.value) || 0),
                              },
                            })
                          }
                        />
                      </label>
                      <label className="pl-field">
                        <span className="pl-label">{t("settings.casting.idleRelease")}</span>
                        <input
                          type="number"
                          min={0}
                          max={86400}
                          className="pl-input mono"
                          value={config.scrcpy.idleReleaseDelaySeconds}
                          onChange={(e) =>
                            setConfig({
                              ...config,
                              scrcpy: {
                                ...config.scrcpy,
                                idleReleaseDelaySeconds: Math.max(0, Number(e.target.value) || 0),
                              },
                            })
                          }
                        />
                      </label>
                      <label className="pl-field">
                        <span className="pl-label">{t("settings.casting.guardHold")}</span>
                        <input
                          type="number"
                          min={0}
                          max={86400}
                          className="pl-input mono"
                          value={config.scrcpy.screenGuardHold}
                          onChange={(e) =>
                            setConfig({
                              ...config,
                              scrcpy: {
                                ...config.scrcpy,
                                screenGuardHold: Math.max(0, Number(e.target.value) || 0),
                              },
                            })
                          }
                        />
                      </label>
                      <label className="pl-field">
                        <span className="pl-label">{t("settings.casting.guardInterval")}</span>
                        <input
                          type="number"
                          min={1}
                          max={3600}
                          className="pl-input mono"
                          value={config.scrcpy.screenGuardInterval}
                          onChange={(e) =>
                            setConfig({
                              ...config,
                              scrcpy: {
                                ...config.scrcpy,
                                screenGuardInterval: Math.max(1, Number(e.target.value) || 5),
                              },
                            })
                          }
                        />
                      </label>
                    </div>
                  </CollapsibleSection>
                </Card>

                <Card
                  title={
                    <span className="pl-row">
                      <Smartphone size={15} /> {t("settings.casting.iosCard")}
                    </span>
                  }
                >
                  <div className="pl-setting-list">
                    <SettingRow
                      title={t("settings.casting.iosMode")}
                      description={t("settings.casting.iosModeDesc")}
                      stackOnMobile
                      control={
                        <SegmentedControl<IosCastMode>
                          ariaLabel={t("settings.casting.iosMode")}
                          value={config.iosCast?.mode ?? "poll"}
                          onChange={(mode) =>
                            setConfig({
                              ...config,
                              iosCast: {
                                ...config.iosCast,
                                autoUnlock: config.iosCast?.autoUnlock ?? true,
                                autoLockAfterRun: config.iosCast?.autoLockAfterRun ?? true,
                                mode,
                              },
                            })
                          }
                          options={[
                            { value: "poll", label: t("settings.casting.iosModePoll") },
                            { value: "realtime", label: t("settings.casting.iosModeRealtime") },
                            { value: "off", label: t("settings.casting.iosModeOff") },
                          ]}
                        />
                      }
                    />
                    <SettingRow
                      title={t("settings.casting.iosAutoUnlock")}
                      description={t("settings.casting.iosAutoUnlockDesc")}
                      control={
                        <ToggleSwitch
                          ariaLabel={t("settings.casting.iosAutoUnlock")}
                          checked={config.iosCast?.autoUnlock ?? true}
                          onChange={(checked) =>
                            setConfig({
                              ...config,
                              iosCast: {
                                ...config.iosCast,
                                mode: config.iosCast?.mode ?? "poll",
                                autoLockAfterRun: config.iosCast?.autoLockAfterRun ?? true,
                                autoUnlock: checked,
                              },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      title={t("settings.casting.iosAutoLock")}
                      description={t("settings.casting.iosAutoLockDesc")}
                      control={
                        <ToggleSwitch
                          ariaLabel={t("settings.casting.iosAutoLock")}
                          checked={config.iosCast?.autoLockAfterRun ?? true}
                          onChange={(checked) =>
                            setConfig({
                              ...config,
                              iosCast: {
                                ...config.iosCast,
                                mode: config.iosCast?.mode ?? "poll",
                                autoUnlock: config.iosCast?.autoUnlock ?? true,
                                autoLockAfterRun: checked,
                              },
                            })
                          }
                        />
                      }
                    />
                  </div>
                  <p className="pl-help-text">{t("settings.casting.iosTip")}</p>
                </Card>
              </>
            ) : section === "recognition" && config ? (
              <>
                <Card title={t("settings.ocr.cardTitle")}>
                  <div className="pl-grid pl-grid-3">
                    <label className="pl-field">
                      <span className="pl-label">{t("settings.ocr.defaultBackend")}</span>
                      <select
                        className="pl-select"
                        value={config.ocr.mode}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            ocr: {
                              ...config.ocr,
                              mode: e.target.value as AppConfigView["ocr"]["mode"],
                            },
                          })
                        }
                      >
                        <option value="device">{t("settings.ocr.backendDevice")}</option>
                        <option value="api">{t("settings.ocr.backendApi")}</option>
                      </select>
                    </label>
                    <label className="pl-field">
                      <span className="pl-label">Android</span>
                      <select
                        className="pl-select"
                        value={config.ocr.platform.android}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            ocr: {
                              ...config.ocr,
                              platform: {
                                ...config.ocr.platform,
                                android: e.target
                                  .value as AppConfigView["ocr"]["platform"]["android"],
                              },
                            },
                          })
                        }
                      >
                        <option value="inherit">{t("settings.ocr.inherit")}</option>
                        <option value="device">{t("settings.ocr.androidDevice")}</option>
                        <option value="api">OCR API</option>
                      </select>
                    </label>
                    <label className="pl-field">
                      <span className="pl-label">iOS</span>
                      <select
                        className="pl-select"
                        value={config.ocr.platform.ios}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            ocr: {
                              ...config.ocr,
                              platform: {
                                ...config.ocr.platform,
                                ios: e.target.value as AppConfigView["ocr"]["platform"]["ios"],
                              },
                            },
                          })
                        }
                      >
                        <option value="inherit">{t("settings.ocr.inherit")}</option>
                        <option value="device">{t("settings.ocr.iosDevice")}</option>
                        <option value="api">OCR API</option>
                      </select>
                    </label>
                  </div>
                  <p className="pl-help-text">{t("settings.ocr.helpText")}</p>

                  {ocrUsesApi ? (
                    <div
                      style={{
                        marginTop: 8,
                        paddingTop: 14,
                        borderTop: "1px solid var(--border-subtle)",
                        display: "grid",
                        gap: 12,
                      }}
                    >
                      <div className="pl-between">
                        <span style={{ fontSize: 13, fontWeight: 600 }}>
                          {t("settings.ocr.apiSection")}
                        </span>
                        <span className="pl-help-text">{t("settings.ocr.apiCompat")}</span>
                      </div>

                      <div className="pl-grid pl-grid-2">
                        <label className="pl-field">
                          <span className="pl-label">{t("settings.ocr.apiUrl")}</span>
                          <input
                            type="url"
                            className="pl-input mono"
                            placeholder="http://127.0.0.1:8766/ocr"
                            value={config.ocr.api.url}
                            onChange={(e) =>
                              setConfig({
                                ...config,
                                ocr: {
                                  ...config.ocr,
                                  api: { ...config.ocr.api, url: e.target.value },
                                },
                              })
                            }
                          />
                        </label>
                        <label className="pl-field">
                          <span className="pl-label">{t("settings.ocr.provider")}</span>
                          <select
                            className="pl-select"
                            value={config.ocr.provider}
                            onChange={(e) =>
                              setConfig({
                                ...config,
                                ocr: {
                                  ...config.ocr,
                                  provider: e.target.value as AppConfigView["ocr"]["provider"],
                                },
                              })
                            }
                          >
                            <option value="custom">{t("settings.ocr.providerCustom")}</option>
                            <option value="native">{t("settings.ocr.providerNative")}</option>
                            <option value="baidu" disabled>
                              {t("settings.ocr.providerBaidu")}
                            </option>
                            <option value="aliyun" disabled>
                              {t("settings.ocr.providerAliyun")}
                            </option>
                          </select>
                        </label>
                      </div>
                      {!config.ocr.api.url.trim() ? (
                        <p className="pl-help-text" style={{ color: "var(--status-warn)" }}>
                          {t("settings.ocr.urlEmptyWarn")}
                        </p>
                      ) : null}

                      <div className="pl-grid pl-grid-2">
                        <label className="pl-field">
                          <span className="pl-label">{t("settings.ocr.timeout")}</span>
                          <input
                            type="number"
                            min={500}
                            max={120000}
                            className="pl-input mono"
                            value={config.ocr.api.timeoutMs}
                            onChange={(e) =>
                              setConfig({
                                ...config,
                                ocr: {
                                  ...config.ocr,
                                  api: {
                                    ...config.ocr.api,
                                    timeoutMs: Math.max(500, Number(e.target.value) || 8000),
                                  },
                                },
                              })
                            }
                          />
                        </label>
                        <label className="pl-field">
                          <span className="pl-label">{t("settings.ocr.coordSpace")}</span>
                          <select
                            className="pl-select"
                            value={config.ocr.api.coordSpace}
                            onChange={(e) =>
                              setConfig({
                                ...config,
                                ocr: {
                                  ...config.ocr,
                                  api: {
                                    ...config.ocr.api,
                                    coordSpace: e.target
                                      .value as AppConfigView["ocr"]["api"]["coordSpace"],
                                  },
                                },
                              })
                            }
                          >
                            <option value="auto">{t("settings.ocr.coordAuto")}</option>
                            <option value="pixel">{t("settings.ocr.coordPixel")}</option>
                            <option value="normalized">{t("settings.ocr.coordNormalized")}</option>
                          </select>
                        </label>
                      </div>

                      <label className="pl-field">
                        <span className="pl-label">{t("settings.ocr.customHeaders")}</span>
                        <textarea
                          className="pl-input mono"
                          rows={3}
                          spellCheck={false}
                          placeholder={'{ "Authorization": "Bearer ..." }'}
                          value={ocrHeadersText}
                          onChange={(e) => setOcrHeadersText(e.target.value)}
                        />
                      </label>

                      <div className="pl-grid pl-grid-2">
                        <label className="pl-field">
                          <span className="pl-label">
                            API Key{" "}
                            {config.ocr.api.hasApiKey ? (
                              <Badge tone="success">{t("settings.ocr.configured")}</Badge>
                            ) : null}
                          </span>
                          <input
                            type="password"
                            className="pl-input mono"
                            placeholder={
                              config.ocr.api.hasApiKey
                                ? t("settings.ocr.replaceSecretPlaceholder")
                                : t("common.optional")
                            }
                            value={ocrSecrets.apiKey}
                            onChange={(e) =>
                              setOcrSecrets({ ...ocrSecrets, apiKey: e.target.value })
                            }
                          />
                        </label>
                        <label className="pl-field">
                          <span className="pl-label">
                            AppCode{" "}
                            {config.ocr.api.hasAppCode ? (
                              <Badge tone="success">{t("settings.ocr.configured")}</Badge>
                            ) : null}
                          </span>
                          <input
                            type="password"
                            className="pl-input mono"
                            placeholder={
                              config.ocr.api.hasAppCode
                                ? t("settings.ocr.replaceSecretPlaceholder")
                                : t("common.optional")
                            }
                            value={ocrSecrets.appCode}
                            onChange={(e) =>
                              setOcrSecrets({ ...ocrSecrets, appCode: e.target.value })
                            }
                          />
                        </label>
                      </div>
                      <p className="pl-help-text">{t("settings.ocr.secretHint")}</p>

                      <div className="pl-row" style={{ gap: 12 }}>
                        <Button
                          variant="primary"
                          onClick={() => void runOcrConnectionTest()}
                          disabled={ocrTesting || !config.ocr.api.url.trim()}
                        >
                          {ocrTesting ? t("settings.ocr.testing") : t("settings.ocr.testConn")}
                        </Button>
                        <span className="pl-help-text">{t("settings.ocr.testHint")}</span>
                      </div>

                      {ocrTestResult ? (
                        <div className="pl-field">
                          {ocrTestResult.ok ? (
                            <>
                              <div className="pl-row">
                                <Badge tone={ocrTestResult.hasCoordinates ? "success" : "warn"}>
                                  {ocrTestResult.hasCoordinates
                                    ? t("settings.ocr.testBadgeCoords", {
                                        count: ocrTestResult.nodeCount ?? 0,
                                      })
                                    : t("settings.ocr.testBadgeNoCoords")}
                                </Badge>
                                <span className="pl-help-text">
                                  {ocrTestResult.engine?.name ?? t("settings.ocr.unknownEngine")} ·{" "}
                                  {ocrTestResult.latencyMs}ms
                                  {typeof ocrTestResult.unpositionedCount === "number" &&
                                  ocrTestResult.unpositionedCount > 0
                                    ? ` · ${t("settings.ocr.unpositionedCount", {
                                        count: ocrTestResult.unpositionedCount,
                                      })}`
                                    : ""}
                                </span>
                              </div>
                              {ocrTestResult.warnings?.length ? (
                                <ul className="pl-help-text" style={{ paddingLeft: 18 }}>
                                  {ocrTestResult.warnings.map((w) => (
                                    <li key={w.code}>
                                      <code>{w.code}</code>: {w.message}
                                      {typeof w.count === "number"
                                        ? t("settings.ocr.warningCount", { count: w.count })
                                        : ""}
                                    </li>
                                  ))}
                                </ul>
                              ) : null}
                              {ocrTestResult.sample?.length ? (
                                <pre
                                  className="pl-input mono"
                                  style={{ whiteSpace: "pre-wrap", margin: 0, fontSize: 12 }}
                                >
                                  {ocrTestResult.sample
                                    .map((n) =>
                                      n.bounds
                                        ? `${n.text}  [${n.bounds.join(",")}]  ${(n.score ?? 0).toFixed(2)}`
                                        : n.text,
                                    )
                                    .join("\n")}
                                </pre>
                              ) : null}
                            </>
                          ) : (
                            <>
                              <Badge tone="danger">
                                {t("settings.ocr.connFailed", {
                                  code: ocrTestResult.error?.code ?? "",
                                })}
                              </Badge>
                              <p className="pl-help-text">{ocrTestResult.error?.message}</p>
                            </>
                          )}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </Card>

                <VisionModelsCard onNotify={pushToast} />
              </>
            ) : section === "runtime" && config ? (
              <>
                <Card
                  title={t("settings.runtime.retentionCard")}
                  action={
                    <Button
                      size="sm"
                      disabled={pruningHistory}
                      onClick={() => {
                        if (pruningHistory) return;
                        setPruningHistory(true);
                        void api
                          .pruneHistory({
                            keepDays: config.retention?.keepDays ?? 14,
                            maxRuns: config.retention?.maxRuns ?? 500,
                          })
                          .then((res) =>
                            pushToast(
                              t("settings.runtime.pruneDone", {
                                runs: res.deletedRuns,
                                events: res.deletedEvents,
                              }),
                              { tone: "success" },
                            ),
                          )
                          .catch((err) =>
                            pushToast(t("settings.runtime.pruneFailed"), {
                              tone: "danger",
                              detail: err instanceof Error ? err.message : String(err),
                            }),
                          )
                          .finally(() => setPruningHistory(false));
                      }}
                    >
                      <Trash2 size={12} />{" "}
                      {pruningHistory ? t("common.processing") : t("settings.runtime.pruneNow")}
                    </Button>
                  }
                >
                  <div className="pl-setting-list">
                    <SettingRow
                      title={t("settings.runtime.retentionToggle")}
                      description={t("settings.runtime.retentionToggleDesc")}
                      control={
                        <ToggleSwitch
                          ariaLabel={t("settings.runtime.retentionToggle")}
                          checked={config.retention?.enabled ?? true}
                          onChange={(checked) =>
                            setConfig({
                              ...config,
                              retention: {
                                keepDays: config.retention?.keepDays ?? 14,
                                maxRuns: config.retention?.maxRuns ?? 500,
                                enabled: checked,
                              },
                            })
                          }
                        />
                      }
                    />
                  </div>
                  <div className="pl-grid pl-grid-2">
                    <label className="pl-field">
                      <span className="pl-label">{t("settings.runtime.keepDays")}</span>
                      <input
                        type="number"
                        min={1}
                        max={3650}
                        className="pl-input mono"
                        value={config.retention?.keepDays ?? 14}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            retention: {
                              enabled: config.retention?.enabled ?? true,
                              maxRuns: config.retention?.maxRuns ?? 500,
                              keepDays: Math.max(1, Number(e.target.value) || 14),
                            },
                          })
                        }
                      />
                    </label>
                    <label className="pl-field">
                      <span className="pl-label">{t("settings.runtime.maxRuns")}</span>
                      <input
                        type="number"
                        min={10}
                        max={100000}
                        className="pl-input mono"
                        value={config.retention?.maxRuns ?? 500}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            retention: {
                              enabled: config.retention?.enabled ?? true,
                              keepDays: config.retention?.keepDays ?? 14,
                              maxRuns: Math.max(10, Number(e.target.value) || 500),
                            },
                          })
                        }
                      />
                    </label>
                  </div>
                </Card>

                <Card title={t("settings.runtime.watchdogCard")}>
                  <div className="pl-setting-list">
                    <SettingRow
                      title={t("settings.runtime.watchdogToggle")}
                      description={t("settings.runtime.watchdogToggleDesc")}
                      control={
                        <ToggleSwitch
                          ariaLabel={t("settings.runtime.watchdogToggle")}
                          checked={config.watchdog?.enabled ?? true}
                          onChange={(checked) =>
                            setConfig({
                              ...config,
                              watchdog: {
                                maxStaleScreenSeconds:
                                  config.watchdog?.maxStaleScreenSeconds ?? 300,
                                action: config.watchdog?.action ?? "warn",
                                enabled: checked,
                              },
                            })
                          }
                        />
                      }
                    />
                  </div>
                  <div className="pl-grid pl-grid-2">
                    <label className="pl-field">
                      <span className="pl-label">{t("settings.runtime.staleTimeout")}</span>
                      <input
                        type="number"
                        min={15}
                        max={7200}
                        className="pl-input mono"
                        value={config.watchdog?.maxStaleScreenSeconds ?? 300}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            watchdog: {
                              enabled: config.watchdog?.enabled ?? true,
                              action: config.watchdog?.action ?? "warn",
                              maxStaleScreenSeconds: Math.max(15, Number(e.target.value) || 300),
                            },
                          })
                        }
                      />
                    </label>
                    <label className="pl-field">
                      <span className="pl-label">{t("settings.runtime.watchdogAction")}</span>
                      <select
                        className="pl-select"
                        value={config.watchdog?.action ?? "warn"}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            watchdog: {
                              enabled: config.watchdog?.enabled ?? true,
                              maxStaleScreenSeconds: config.watchdog?.maxStaleScreenSeconds ?? 300,
                              action: e.target.value as "warn" | "stop",
                            },
                          })
                        }
                      >
                        <option value="warn">{t("settings.runtime.actionWarn")}</option>
                        <option value="stop">{t("settings.runtime.actionStop")}</option>
                      </select>
                    </label>
                  </div>
                </Card>

                <Card title={t("settings.runtime.gatewayCard")}>
                  <p className="pl-help-text">{t("settings.runtime.gatewayDesc")}</p>
                  <div className="pl-grid pl-grid-3">
                    <label className="pl-field">
                      <span className="pl-label">{t("settings.runtime.maxCallsPerSec")}</span>
                      <input
                        type="number"
                        min={1}
                        max={10000}
                        className="pl-input mono"
                        value={config.scriptGateway.maxCallsPerSecond}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            scriptGateway: {
                              ...config.scriptGateway,
                              maxCallsPerSecond: Math.max(1, Number(e.target.value) || 120),
                            },
                          })
                        }
                      />
                    </label>
                    <label className="pl-field">
                      <span className="pl-label">{t("settings.runtime.maxCallsTotal")}</span>
                      <input
                        type="number"
                        min={1}
                        max={1000000}
                        className="pl-input mono"
                        value={config.scriptGateway.maxCallsTotal}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            scriptGateway: {
                              ...config.scriptGateway,
                              maxCallsTotal: Math.max(1, Number(e.target.value) || 5000),
                            },
                          })
                        }
                      />
                    </label>
                    <label className="pl-field">
                      <span className="pl-label">{t("settings.runtime.maxLogEntries")}</span>
                      <input
                        type="number"
                        min={1}
                        max={100000}
                        className="pl-input mono"
                        value={config.scriptGateway.maxLogEntries}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            scriptGateway: {
                              ...config.scriptGateway,
                              maxLogEntries: Math.max(1, Number(e.target.value) || 5000),
                            },
                          })
                        }
                      />
                    </label>
                  </div>
                </Card>
              </>
            ) : section === "security" ? (
              <>
                <Card
                  title={
                    <span className="pl-row">
                      <Lock size={16} /> {t("settings.security.adminCard")}
                      {authState.authDisabled ? (
                        <Badge tone="warn">{t("settings.security.envDisabled")}</Badge>
                      ) : authState.hasAdmin ? (
                        <Badge tone="success">
                          {t("settings.security.adminEnabled", {
                            username: authState.username ?? "admin",
                          })}
                        </Badge>
                      ) : (
                        <Badge>{t("settings.security.adminNotEnabled")}</Badge>
                      )}
                    </span>
                  }
                  action={
                    authState.hasAdmin && authState.authenticated ? (
                      <Button size="sm" onClick={() => setConfirmLogoutOpen(true)}>
                        <LogOut size={13} /> {t("nav.logout")}
                      </Button>
                    ) : undefined
                  }
                >
                  {!authState.hasAdmin ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleSetupAdmin();
                      }}
                      style={{ display: "flex", flexDirection: "column", gap: 12 }}
                    >
                      <p className="pl-help-text">{t("settings.security.setupDesc")}</p>
                      <div className="pl-grid pl-grid-3">
                        <label className="pl-field">
                          <span className="pl-label">{t("auth.usernameLabel")}</span>
                          <input
                            className="pl-input"
                            autoComplete="username"
                            value={setupUsername}
                            onChange={(e) => setSetupUsername(e.target.value)}
                            placeholder="admin"
                          />
                        </label>
                        <label className="pl-field">
                          <span className="pl-label">{t("auth.setupPasswordLabel")}</span>
                          <input
                            type="password"
                            className="pl-input"
                            autoComplete="new-password"
                            value={setupPassword}
                            onChange={(e) => setSetupPassword(e.target.value)}
                            placeholder={t("auth.passwordPlaceholder")}
                          />
                        </label>
                        <label className="pl-field">
                          <span className="pl-label">{t("auth.confirmPasswordLabel")}</span>
                          <input
                            type="password"
                            className="pl-input"
                            autoComplete="new-password"
                            value={setupConfirm}
                            onChange={(e) => setSetupConfirm(e.target.value)}
                            placeholder={t("auth.confirmPasswordPlaceholder")}
                          />
                        </label>
                      </div>
                      <div>
                        <Button type="submit" size="sm" variant="primary" disabled={setupBusy}>
                          <ShieldCheck size={14} />{" "}
                          {setupBusy
                            ? t("settings.security.enabling")
                            : t("settings.security.enableAdmin")}
                        </Button>
                      </div>
                    </form>
                  ) : (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleChangePassword();
                      }}
                      style={{ display: "flex", flexDirection: "column", gap: 12 }}
                    >
                      <div className="pl-grid pl-grid-3">
                        <label className="pl-field">
                          <span className="pl-label">{t("settings.security.currentPassword")}</span>
                          <input
                            type="password"
                            className="pl-input"
                            autoComplete="current-password"
                            value={currentPassword}
                            onChange={(e) => setCurrentPassword(e.target.value)}
                            placeholder={t("settings.security.currentPasswordPlaceholder")}
                          />
                        </label>
                        <label className="pl-field">
                          <span className="pl-label">{t("settings.security.newPassword")}</span>
                          <input
                            type="password"
                            className="pl-input"
                            autoComplete="new-password"
                            value={newPassword}
                            onChange={(e) => setNewPassword(e.target.value)}
                            placeholder={t("settings.security.newPasswordPlaceholder")}
                          />
                        </label>
                        <label className="pl-field">
                          <span className="pl-label">
                            {t("settings.security.confirmNewPassword")}
                          </span>
                          <input
                            type="password"
                            className="pl-input"
                            autoComplete="new-password"
                            value={confirmNewPassword}
                            onChange={(e) => setConfirmNewPassword(e.target.value)}
                            placeholder={t("settings.security.confirmNewPasswordPlaceholder")}
                          />
                        </label>
                      </div>
                      <div className="pl-between" style={{ flexWrap: "wrap" }}>
                        <Button type="submit" size="sm" variant="primary" disabled={passwordBusy}>
                          <Save size={13} />{" "}
                          {passwordBusy
                            ? t("settings.security.updating")
                            : t("settings.security.changePassword")}
                        </Button>
                        <span className="pl-help-text" style={{ overflowWrap: "anywhere" }}>
                          {t("auth.forgotHintPrefix")}{" "}
                          <code className="mono">
                            node apps/cli/dist/index.js auth:reset-password --password &lt;new&gt;
                          </code>
                        </span>
                      </div>
                    </form>
                  )}
                </Card>

                <Card
                  title={
                    <span className="pl-row">
                      <KeyRound size={16} />{" "}
                      {t("settings.security.tokenCard", {
                        status: authRequired
                          ? t("settings.security.authEnabled")
                          : t("settings.security.authDisabled"),
                      })}
                    </span>
                  }
                >
                  <div className="pl-row">
                    <input
                      className="pl-input"
                      style={{ flex: 1 }}
                      placeholder={t("settings.security.tokenNamePlaceholder")}
                      value={newTokenName}
                      onChange={(e) => setNewTokenName(e.target.value)}
                    />
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={creatingToken || !newTokenName.trim()}
                      onClick={() => void createToken()}
                    >
                      <Plus size={13} />{" "}
                      {creatingToken ? t("common.creating") : t("settings.security.generate")}
                    </Button>
                  </div>
                  {createdRawToken && (
                    <div
                      style={{
                        padding: 10,
                        borderRadius: 8,
                        background: "var(--accent-soft)",
                        border: "1px solid var(--border-strong)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                      }}
                    >
                      <div className="pl-between">
                        <div style={{ fontSize: 12, fontWeight: 600 }}>
                          {t("settings.security.plainTokenLabel")}
                        </div>
                        <Button
                          size="sm"
                          onClick={() =>
                            void navigator.clipboard
                              ?.writeText(createdRawToken)
                              .then(() =>
                                pushToast(t("settings.security.tokenCopied"), { tone: "success" }),
                              )
                              .catch(() => pushToast(t("common.copyFailed"), { tone: "warn" }))
                          }
                        >
                          <Copy size={12} /> {t("settings.security.copyToken")}
                        </Button>
                      </div>
                      <div className="mono" style={{ fontSize: 12, wordBreak: "break-all" }}>
                        {createdRawToken}
                      </div>
                    </div>
                  )}
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {tokens.length === 0 ? (
                      <div className="muted" style={{ fontSize: 12.5 }}>
                        {t("settings.security.noTokens")}
                      </div>
                    ) : (
                      tokens.map((tok) => (
                        <div
                          key={tok.tokenId}
                          className="pl-between"
                          style={{
                            padding: "8px 10px",
                            borderRadius: 8,
                            background: "var(--bg-elevated)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          <div>
                            <div className="pl-row" style={{ gap: 6 }}>
                              <strong>{tok.name}</strong> <Badge>{tok.role}</Badge>
                            </div>
                            <div className="muted tabular" style={{ fontSize: 11.5, marginTop: 2 }}>
                              {t("settings.security.createdAt", {
                                time: formatDateTime(tok.createdAt),
                              })}
                              {" · "}
                              {tok.lastUsedAt
                                ? t("settings.security.lastUsedAt", {
                                    time: formatDateTime(tok.lastUsedAt),
                                  })
                                : t("settings.security.neverUsed")}
                            </div>
                          </div>
                          <Button
                            size="sm"
                            variant="danger"
                            iconOnly
                            aria-label={t("settings.security.deleteTokenAria", { name: tok.name })}
                            onClick={() => setConfirmDeleteToken(tok)}
                          >
                            <Trash2 size={12} />
                          </Button>
                        </div>
                      ))
                    )}
                  </div>
                </Card>

                <WebhookSettingsCard />

                <Card
                  title={
                    <span className="pl-row">
                      <ShieldCheck size={16} /> {t("settings.security.assetsCard")}
                    </span>
                  }
                >
                  {assets ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <div className="muted mono" style={{ fontSize: 12 }}>
                        {assets.assetsDir}
                      </div>
                      {assets.items.map((a) => (
                        <div
                          key={a.id}
                          className="pl-between"
                          style={{ padding: 8, borderRadius: 8, background: "var(--bg-elevated)" }}
                        >
                          <div>
                            <strong>{a.filename}</strong>{" "}
                            <span className="muted mono" style={{ fontSize: 12 }}>
                              v{a.version}
                            </span>
                          </div>
                          <Badge tone={a.ok ? "success" : "danger"}>
                            {a.ok
                              ? t("settings.security.assetOk")
                              : (a.reason ?? t("settings.security.assetMissing"))}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="muted">{t("settings.security.assetReportFailed")}</div>
                  )}
                </Card>
              </>
            ) : section === "about" ? (
              <>
                <Card title={t("settings.about.projectCard")}>
                  <div className="pl-about-hero">
                    <img src="/logo.svg" alt="Pilotlight Logo" className="pl-about-logo" />
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
                      <div className="pl-row" style={{ gap: 8 }}>
                        <strong style={{ fontSize: 16 }}>Pilotlight</strong>
                        <Badge tone="amber">
                          <span className="mono">v{currentVersion}</span>
                        </Badge>
                        <Badge tone="neutral">{projectLicense}</Badge>
                      </div>
                      <p className="pl-help-text" style={{ fontSize: 13 }}>
                        {t("settings.about.desc")}
                      </p>
                    </div>
                  </div>

                  <div className="pl-row" style={{ gap: 8 }}>
                    <a
                      className="pl-btn pl-btn-sm"
                      href={repoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ textDecoration: "none" }}
                    >
                      <ExternalLink size={13} /> {t("settings.about.repoBtn")}
                    </a>
                    <a
                      className="pl-btn pl-btn-sm"
                      href={releasesUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ textDecoration: "none" }}
                    >
                      <ExternalLink size={13} /> {t("settings.about.releasesBtn")}
                    </a>
                    <a
                      className="pl-btn pl-btn-sm"
                      href={issuesUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ textDecoration: "none" }}
                    >
                      <ExternalLink size={13} /> {t("settings.about.issuesBtn")}
                    </a>
                  </div>
                </Card>

                <Card
                  title={t("settings.about.updateCard")}
                  action={
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={updateChecking}
                      onClick={() => void handleManualUpdateCheck()}
                    >
                      <RefreshCw size={13} />{" "}
                      {updateChecking ? t("settings.about.checking") : t("settings.about.checkNow")}
                    </Button>
                  }
                >
                  <div className="pl-between" style={{ gap: 10 }}>
                    <div className="pl-row" style={{ gap: 8 }}>
                      <span className="secondary" style={{ fontSize: 13 }}>
                        {t("settings.about.currentVersion")}
                      </span>
                      <code className="mono" style={{ fontSize: 13, fontWeight: 600 }}>
                        v{currentVersion}
                      </code>
                      {updateInfo ? (
                        updateInfo.status === "update_available" && updateInfo.latestVersion ? (
                          <Badge tone="amber">
                            {t("settings.about.statusUpdateAvailable", {
                              version: updateInfo.latestVersion,
                            })}
                          </Badge>
                        ) : updateInfo.status === "up_to_date" ? (
                          <Badge tone="success">{t("settings.about.statusUpToDate")}</Badge>
                        ) : updateInfo.status === "no_release" ? (
                          <Badge tone="neutral">{t("settings.about.statusNoRelease")}</Badge>
                        ) : updateInfo.status === "offline" ? (
                          <Badge tone="warn">{t("settings.about.statusOffline")}</Badge>
                        ) : (
                          <Badge tone="danger">{t("settings.about.statusError")}</Badge>
                        )
                      ) : (
                        <Badge tone="neutral">{t("settings.about.statusIdle")}</Badge>
                      )}
                    </div>
                    <span className="muted tabular" style={{ fontSize: 12 }}>
                      {updateInfo?.checkedAt
                        ? t("settings.about.lastChecked", {
                            time: formatDateTime(updateInfo.checkedAt),
                          })
                        : t("settings.about.neverChecked")}
                    </span>
                  </div>

                  {updateInfo?.hasUpdate && updateInfo.latestVersion && (
                    <div className="pl-update-banner">
                      <div className="pl-between" style={{ gap: 8 }}>
                        <div className="pl-row" style={{ gap: 8 }}>
                          <strong style={{ fontSize: 13.5 }}>
                            {t("settings.about.newVersionHeading", {
                              latest: updateInfo.latestVersion,
                              current: updateInfo.currentVersion,
                            })}
                          </strong>
                          {updateInfo.publishedAt && (
                            <span className="muted tabular" style={{ fontSize: 12 }}>
                              {t("settings.about.publishedAt", {
                                time: formatDateTime(updateInfo.publishedAt),
                              })}
                            </span>
                          )}
                        </div>
                        <div className="pl-row" style={{ gap: 6 }}>
                          <a
                            className="pl-btn pl-btn-sm"
                            href={updateInfo.releaseUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{ textDecoration: "none" }}
                          >
                            <ExternalLink size={12} /> {t("settings.about.viewRelease")}
                          </a>
                          {isCurrentLatestIgnored ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                setIgnoredUpdateVersion("");
                                pushToast(t("settings.about.restoredToast"), { tone: "info" });
                              }}
                            >
                              {t("settings.about.restoreVersion")}
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                const latest = updateInfo.latestVersion;
                                if (!latest) return;
                                setIgnoredUpdateVersion(latest);
                                pushToast(t("settings.about.ignoredToast", { version: latest }), {
                                  tone: "info",
                                });
                              }}
                            >
                              {t("settings.about.ignoreVersion")}
                            </Button>
                          )}
                        </div>
                      </div>

                      {updateInfo.releaseNotes && (
                        <pre className="pl-update-notes mono">{updateInfo.releaseNotes}</pre>
                      )}

                      {(() => {
                        const displayedUpgradeCommand =
                          updateInfo.deployMode === "docker" && dockerUpgradeMode === "cli"
                            ? DOCKER_CLI_UPGRADE_COMMAND
                            : updateInfo.upgradeCommand;
                        return (
                          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                            <div className="pl-between" style={{ gap: 8, flexWrap: "wrap" }}>
                              <div className="pl-row" style={{ gap: 6 }}>
                                <span
                                  className="secondary"
                                  style={{ fontSize: 12, fontWeight: 500 }}
                                >
                                  {t("settings.about.upgradeCommand")}
                                </span>
                                {updateInfo.deployMode !== "docker" && (
                                  <Badge tone="neutral">{t("settings.about.deploySource")}</Badge>
                                )}
                                {isCurrentLatestIgnored && (
                                  <Badge tone="neutral">
                                    {t("settings.about.ignoredVersion", {
                                      version: updateInfo.latestVersion,
                                    })}
                                  </Badge>
                                )}
                              </div>
                              {updateInfo.deployMode === "docker" && (
                                <SegmentedControl<"compose" | "cli">
                                  ariaLabel={t("settings.about.deployModeAria")}
                                  value={dockerUpgradeMode}
                                  onChange={setDockerUpgradeMode}
                                  options={[
                                    {
                                      value: "compose",
                                      label: t("settings.about.deployDockerCompose"),
                                    },
                                    {
                                      value: "cli",
                                      label: t("settings.about.deployDockerCli"),
                                    },
                                  ]}
                                />
                              )}
                            </div>
                            <div className="pl-update-cmd">
                              <code
                                className="mono"
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  overflowX: "auto",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {displayedUpgradeCommand}
                              </code>
                              <Button
                                size="sm"
                                onClick={() =>
                                  void navigator.clipboard
                                    ?.writeText(displayedUpgradeCommand)
                                    .then(() =>
                                      pushToast(t("settings.about.commandCopied"), {
                                        tone: "success",
                                      }),
                                    )
                                    .catch(() =>
                                      pushToast(t("common.copyFailed"), { tone: "warn" }),
                                    )
                                }
                              >
                                <Copy size={12} /> {t("settings.about.copyCommand")}
                              </Button>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </Card>
              </>
            ) : null}
          </>
        )}
      </div>

      {/* 仅在服务端配置存在未保存改动时浮现的底部居中操作条 */}
      {isDirty && (
        <aside className="pl-dirty-bar" aria-label={t("settings.dirtyBarAria")} aria-live="polite">
          <span style={{ fontSize: 13, fontWeight: 500, whiteSpace: "nowrap" }}>
            {t("common.unsavedChanges")}
          </span>
          <div className="pl-row" style={{ gap: 6, flexWrap: "nowrap" }}>
            <Button size="sm" variant="ghost" disabled={saving} onClick={discardChanges}>
              <RotateCcw size={13} /> {t("common.discard")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={saving}
              onClick={() => void saveAllConfig()}
            >
              <Save size={13} /> {saving ? t("common.saving") : t("common.saveChanges")}
            </Button>
          </div>
        </aside>
      )}

      <ConfirmDialog
        open={Boolean(confirmDeleteToken)}
        title={t("settings.security.confirmDeleteTokenTitle", {
          name: confirmDeleteToken?.name ?? "",
        })}
        message={t("settings.security.confirmDeleteTokenMsg")}
        danger
        confirmLabel={t("common.confirmDelete")}
        onConfirm={() => {
          const target = confirmDeleteToken;
          if (!target) return;
          void api
            .deleteToken(target.tokenId)
            .then(() => {
              pushToast(t("settings.security.tokenDeleted", { name: target.name }), {
                tone: "info",
              });
              return load();
            })
            .catch((err) =>
              pushToast(t("settings.security.tokenDeleteFailed"), {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            );
        }}
        onClose={() => setConfirmDeleteToken(null)}
      />

      <ConfirmDialog
        open={Boolean(pendingNav)}
        title={t("settings.leaveConfirmTitle")}
        message={t("settings.leaveConfirmMsg")}
        danger
        confirmLabel={t("common.discard")}
        onConfirm={() => {
          const target = pendingNav;
          setPendingNav(null);
          if (target) {
            discardChanges();
            navigate(target.tab, target.subTab, { force: true });
          }
        }}
        onClose={() => setPendingNav(null)}
      />

      <ConfirmDialog
        open={confirmLogoutOpen}
        title={t("nav.logoutConfirmTitle")}
        message={t("nav.logoutConfirmMsg")}
        danger
        confirmLabel={t("nav.logout")}
        onConfirm={() => {
          setConfirmLogoutOpen(false);
          void logout();
        }}
        onClose={() => setConfirmLogoutOpen(false)}
      />
    </div>
  );
}
