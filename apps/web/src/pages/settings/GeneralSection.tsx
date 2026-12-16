import type { AppConfigView } from "@pilot/contracts";
import {
  SegmentedControl,
  SettingRow,
  ToggleSwitch,
} from "../../components/settings/SettingsControls.js";
import { Badge, Card, Skeleton } from "../../components/ui/index.js";
import { api } from "../../lib/api/client.js";
import { type LocalePreference, resolveLocale, useI18n } from "../../lib/i18n/index.js";
import { type ThemePreference, useAppStore } from "../../lib/store.js";

export interface GeneralSectionProps {
  config: AppConfigView | null;
  loading: boolean;
  onChangeConfig: (next: AppConfigView) => void;
}

export function GeneralSection({ config, loading, onChangeConfig }: GeneralSectionProps) {
  const {
    theme,
    setTheme,
    autoOpenMonitor,
    setAutoOpenMonitor,
    showScriptOverlay,
    setShowScriptOverlay,
    autoCheckUpdates,
    setAutoCheckUpdates,
    isHeadlessMode,
  } = useAppStore();
  const { preference, setPreference, t } = useI18n();

  return (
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
                onChange={(next) => {
                  setPreference(next);
                  const resolved = resolveLocale(next);
                  void api
                    .saveConfig({ console: { locale: resolved } })
                    .then((saved) => onChangeConfig(saved))
                    .catch(() => {
                      // 本地语言已切换，后台同步失败时忽略，避免阻断交互
                    });
                }}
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
            description={
              isHeadlessMode
                ? t("settings.general.autoMonitorDescHeadless")
                : t("settings.general.autoMonitorDesc")
            }
            badge={<Badge tone="neutral">{t("common.instantEffect")}</Badge>}
            control={
              <ToggleSwitch
                ariaLabel={t("settings.general.autoMonitorTitle")}
                checked={autoOpenMonitor}
                onChange={setAutoOpenMonitor}
              />
            }
          />
          {!isHeadlessMode && (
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
          )}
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
        <>
          <Card title={t("settings.general.accessCardTitle")}>
            <div className="pl-setting-list">
              <SettingRow
                title={t("settings.general.publicBaseUrlTitle")}
                description={t("settings.general.publicBaseUrlDesc")}
                stackOnMobile
                control={
                  <input
                    type="url"
                    className="pl-input mono"
                    style={{ width: 280, maxWidth: "100%" }}
                    placeholder={t("settings.general.publicBaseUrlPlaceholder")}
                    value={config.console.publicBaseUrl ?? ""}
                    onChange={(e) =>
                      onChangeConfig({
                        ...config,
                        console: { ...config.console, publicBaseUrl: e.target.value },
                      })
                    }
                  />
                }
              />
            </div>
          </Card>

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
                      onChangeConfig({
                        ...config,
                        patrol: { ...config.patrol, enabled: checked },
                      })
                    }
                  />
                }
              />
            </div>
          </Card>
        </>
      ) : loading ? (
        <Card title={t("settings.general.patrolCardTitle")}>
          <Skeleton rows={2} />
        </Card>
      ) : null}
    </>
  );
}
