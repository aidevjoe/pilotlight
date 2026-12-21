import type { AppConfigView } from "@pilot/contracts";
import { RotateCcw, Save } from "lucide-react";
import { lazy, type ReactNode, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  SearchInput,
  Skeleton,
} from "../components/ui/index.js";
import { type AuthTokenItem, api } from "../lib/api/client.js";
import type { AssetCheckReport } from "../lib/api/types.js";
import { useI18n } from "../lib/i18n/index.js";
import { type NavTab, useAppStore } from "../lib/store.js";
import { GeneralSection } from "./settings/GeneralSection.js";
import { SettingsCardSkeleton } from "./settings/SettingsCardSkeleton.js";
import {
  type OcrSecretsDraft,
  SECTION_META,
  SETTINGS_NAV_GROUPS,
  type SettingsSection,
  serializeServerConfig,
} from "./settings/types.js";

const AboutSection = lazy(() =>
  import("./settings/AboutSection.js").then((m) => ({ default: m.AboutSection })),
);
const AiSection = lazy(() =>
  import("./settings/AiSection.js").then((m) => ({ default: m.AiSection })),
);
const AuditLogSection = lazy(() =>
  import("./settings/AuditLogSection.js").then((m) => ({ default: m.AuditLogSection })),
);
const CastingSection = lazy(() =>
  import("./settings/CastingSection.js").then((m) => ({ default: m.CastingSection })),
);
const DataSection = lazy(() =>
  import("./settings/DataSection.js").then((m) => ({ default: m.DataSection })),
);
const RecognitionSection = lazy(() =>
  import("./settings/RecognitionSection.js").then((m) => ({ default: m.RecognitionSection })),
);
const RuntimeSection = lazy(() =>
  import("./settings/RuntimeSection.js").then((m) => ({ default: m.RuntimeSection })),
);
const SecuritySection = lazy(() =>
  import("./settings/SecuritySection.js").then((m) => ({ default: m.SecuritySection })),
);
const SshSection = lazy(() =>
  import("./settings/SshSection.js").then((m) => ({ default: m.SshSection })),
);

export type { SettingsSection } from "./settings/types.js";

const EMPTY_OCR_SECRETS: OcrSecretsDraft = {
  apiKey: "",
  appCode: "",
  secretKey: "",
};

export function SettingsPage({
  section = "general",
  notificationsView,
}: {
  section?: SettingsSection;
  notificationsView?: ReactNode;
} = {}) {
  const {
    pushToast,
    navigate,
    registerBeforeNavigate,
    hasVisibleUpdate,
    isHeadlessMode,
    statusLoaded,
  } = useAppStore();
  const { t } = useI18n();

  const [config, setConfig] = useState<AppConfigView | null>(null);
  const [savedConfig, setSavedConfig] = useState<AppConfigView | null>(null);
  const [savedHeadersText, setSavedHeadersText] = useState("{}");
  const [assets, setAssets] = useState<AssetCheckReport | null>(null);
  const [tokens, setTokens] = useState<AuthTokenItem[]>([]);
  const [authRequired, setAuthRequired] = useState(false);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [customQualitySelected, setCustomQualitySelected] = useState(false);
  const [pendingNav, setPendingNav] = useState<{ tab: NavTab; subTab: string | null } | null>(null);
  const [navQuery, setNavQuery] = useState("");

  const [ocrHeadersText, setOcrHeadersText] = useState("{}");
  const [ocrSecrets, setOcrSecrets] = useState<OcrSecretsDraft>(EMPTY_OCR_SECRETS);

  const loadAssets = useCallback(async () => {
    if (!statusLoaded || isHeadlessMode) {
      setAssets(null);
      return;
    }
    try {
      setAssets(await api.getAssets());
    } catch {
      setAssets(null);
    }
  }, [isHeadlessMode, statusLoaded]);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [cfg, tok] = await Promise.all([api.getConfig(), api.listTokens()]);
      const headersStr = JSON.stringify(cfg.ocr.api.headers, null, 2);
      setConfig(cfg);
      setSavedConfig(cfg);
      setOcrHeadersText(headersStr);
      setSavedHeadersText(headersStr);
      setTokens(tok.items);
      setAuthRequired(tok.authRequired);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLoadError(msg);
      pushToast(t("settings.loadFailed"), { tone: "danger", detail: msg });
    } finally {
      setLoading(false);
    }
  }, [pushToast, t]);

  const reloadAll = useCallback(async () => {
    await Promise.all([load(), loadAssets()]);
  }, [load, loadAssets]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void loadAssets();
  }, [loadAssets]);

  const isDirty = useMemo(() => {
    if (!config || !savedConfig) return false;
    const currentSig = serializeServerConfig(config, ocrHeadersText, ocrSecrets);
    const savedSig = serializeServerConfig(savedConfig, savedHeadersText, EMPTY_OCR_SECRETS);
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
      if (
        nextTab === "settings" &&
        nextSubTab &&
        SECTION_META[nextSubTab as SettingsSection]?.configBacked
      ) {
        return true;
      }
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
    setOcrSecrets(EMPTY_OCR_SECRETS);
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
    const publicUrl = config.console.publicBaseUrl.trim();
    if (publicUrl && !/^https?:\/\//i.test(publicUrl)) {
      pushToast(t("settings.general.publicBaseUrlInvalid"), { tone: "warn" });
      return;
    }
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
        console: { publicBaseUrl: config.console.publicBaseUrl.trim() },
        ocr: { ...config.ocr, api: { ...apiRest, headers, ...secrets } },
        patrol: config.patrol,
        scrcpy: config.scrcpy,
        iosCast: config.iosCast,
        scriptGateway: config.scriptGateway,
        headless: config.headless,
        retention: config.retention,
        watchdog: config.watchdog,
      });
      const headersStr = JSON.stringify(saved.ocr.api.headers, null, 2);
      setConfig(saved);
      setSavedConfig(saved);
      setCustomQualitySelected(false);
      setOcrHeadersText(headersStr);
      setSavedHeadersText(headersStr);
      setOcrSecrets(EMPTY_OCR_SECRETS);
      pushToast(t("settings.saved"), { tone: "success" });
    } catch (err) {
      pushToast(t("settings.saveFailed"), { tone: "danger", detail: String(err) });
    } finally {
      setSaving(false);
    }
  };

  const normalizedQuery = navQuery.trim().toLowerCase();

  const visibleNavGroups = useMemo(
    () =>
      SETTINGS_NAV_GROUPS.map((group) => ({
        ...group,
        items: group.items.filter((item) => {
          if (isHeadlessMode && (item.id === "casting" || item.id === "recognition")) {
            return false;
          }
          if (!normalizedQuery) return true;
          const itemMeta = SECTION_META[item.id];
          const haystack = [
            t(item.labelKey),
            t(itemMeta.titleKey),
            t(itemMeta.subtitleKey),
            ...itemMeta.searchKeywords,
          ]
            .join(" ")
            .toLowerCase();
          return haystack.includes(normalizedQuery);
        }),
      })).filter((group) => group.items.length > 0),
    [isHeadlessMode, normalizedQuery, t],
  );

  const firstMatchedSection = visibleNavGroups[0]?.items[0]?.id;
  const meta = SECTION_META[section];

  return (
    <div className="pl-settings-shell">
      {/* 左侧分组目录（窄屏自动折叠为顶部全宽搜索框 + 横向胶囊栏） */}
      <div className="pl-settings-sidebar">
        <SearchInput
          size="xs"
          value={navQuery}
          onChange={setNavQuery}
          ariaLabel={t("settings.searchAria")}
          placeholder={t("settings.searchPlaceholder")}
          className="pl-settings-nav-search"
          onKeyDown={(e) => {
            if (e.key === "Enter" && firstMatchedSection) {
              navigate("settings", firstMatchedSection);
              setNavQuery("");
            }
          }}
        />
        <div className="pl-settings-nav" role="tablist" aria-label={t("settings.navAria")}>
          {visibleNavGroups.length === 0 ? (
            <EmptyState surface="borderless" compact detail={t("settings.searchEmpty")} />
          ) : (
            visibleNavGroups.map((group) => (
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
                        <span className="pl-update-dot pl-ml-auto" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </div>

      {/* 右侧单列内容区 */}
      <div role="tabpanel" className="pl-settings-content">
        {section === "notifications" ? (
          notificationsView
        ) : (
          <>
            <header className="pl-page-head pl-settings-page-head">
              <div className="pl-page-head-text">
                <h1 className="pl-page-title">{t(meta.titleKey)}</h1>
                <p className="pl-page-sub">
                  {section === "security" && isHeadlessMode
                    ? t("settings.section.security.subtitleHeadless")
                    : section === "runtime" && isHeadlessMode
                      ? t("settings.section.runtime.subtitleHeadless")
                      : t(meta.subtitleKey)}
                </p>
              </div>
            </header>

            {loading && meta.requiresConfig ? (
              <SettingsCardSkeleton />
            ) : loadError && !config && meta.requiresConfig ? (
              <Card>
                <ErrorState
                  title={t("settings.loadFailed")}
                  detail={loadError}
                  onRetry={() => void load()}
                />
              </Card>
            ) : section === "general" ? (
              <GeneralSection config={config} onChangeConfig={setConfig} />
            ) : (
              <Suspense
                fallback={
                  <Card>
                    <Skeleton rows={4} />
                  </Card>
                }
              >
                {section === "casting" && config ? (
                  <CastingSection
                    config={config}
                    customQualitySelected={customQualitySelected}
                    onChangeCustomQualitySelected={setCustomQualitySelected}
                    onChangeConfig={setConfig}
                  />
                ) : section === "recognition" && config ? (
                  <RecognitionSection
                    config={config}
                    ocrHeadersText={ocrHeadersText}
                    ocrSecrets={ocrSecrets}
                    onChangeConfig={setConfig}
                    onChangeOcrHeadersText={setOcrHeadersText}
                    onChangeOcrSecrets={setOcrSecrets}
                    parseOcrHeaders={parseOcrHeaders}
                  />
                ) : section === "ai" ? (
                  <AiSection />
                ) : section === "ssh" ? (
                  <SshSection />
                ) : section === "runtime" && config ? (
                  <RuntimeSection config={config} onChangeConfig={setConfig} />
                ) : section === "data" && config ? (
                  <DataSection config={config} onChangeConfig={setConfig} />
                ) : section === "security" ? (
                  <SecuritySection
                    assets={assets}
                    tokens={tokens}
                    authRequired={authRequired}
                    onReload={reloadAll}
                  />
                ) : section === "audit" ? (
                  <AuditLogSection />
                ) : section === "about" ? (
                  <AboutSection />
                ) : null}
              </Suspense>
            )}
          </>
        )}
      </div>

      {/* 仅在服务端配置分区存在未保存改动时浮现的底部居中操作条（挂载至 body 避免被移动端内滚容器截断） */}
      {isDirty &&
        meta.configBacked &&
        (() => {
          const bar = (
            <aside
              className="pl-dirty-bar"
              aria-label={t("settings.dirtyBarAria")}
              aria-live="polite"
            >
              <span className="pl-text-sm pl-font-medium pl-nowrap">
                {t("common.unsavedChanges")}
              </span>
              <div className="pl-row pl-gap-1-5 pl-flex-nowrap">
                <Button size="sm" variant="ghost" disabled={saving} onClick={discardChanges}>
                  <RotateCcw size={13} /> {t("common.discard")}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  loading={saving}
                  onClick={() => void saveAllConfig()}
                >
                  {!saving && <Save size={13} />} {saving ? t("common.saving") : t("common.save")}
                </Button>
              </div>
            </aside>
          );
          return typeof document !== "undefined" ? createPortal(bar, document.body) : bar;
        })()}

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
    </div>
  );
}
