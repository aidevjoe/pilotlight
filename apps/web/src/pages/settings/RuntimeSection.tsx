import type { AppConfigView } from "@pilot/contracts";
import { ArrowUpRight, PlugZap } from "lucide-react";
import { useState } from "react";
import { SettingRow, ToggleSwitch } from "../../components/settings/SettingsControls.js";
import { Button, Card, CollapsibleSection } from "../../components/ui/index.js";
import { api } from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";

export interface RuntimeSectionProps {
  config: AppConfigView;
  onChangeConfig: (next: AppConfigView) => void;
}

export function RuntimeSection({ config, onChangeConfig }: RuntimeSectionProps) {
  const { pushToast, isHeadlessMode, navigate } = useAppStore();
  const { t } = useI18n();
  const [testingProxy, setTestingProxy] = useState(false);

  return (
    <>
      <Card title={t("settings.runtime.gatewayCard")}>
        <p className="pl-help-text">{t("settings.runtime.gatewayDesc")}</p>
        <div className="pl-grid pl-grid-2">
          <div className="pl-field">
            <span className="pl-label">{t("settings.runtime.httpProxy")}</span>
            <div className="pl-row pl-gap-2">
              <input
                type="text"
                aria-label={t("settings.runtime.httpProxy")}
                className="pl-input mono pl-flex-1"
                placeholder={t("settings.runtime.httpProxyPlaceholder")}
                value={config.scriptGateway.httpProxy ?? ""}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    scriptGateway: {
                      ...config.scriptGateway,
                      httpProxy: e.target.value,
                    },
                  })
                }
              />
              <Button
                size="sm"
                iconOnly
                loading={testingProxy}
                disabled={testingProxy || !(config.scriptGateway.httpProxy ?? "").trim()}
                title={
                  testingProxy
                    ? t("settings.runtime.httpProxyTesting")
                    : t("settings.runtime.httpProxyTestBtn")
                }
                aria-label={
                  testingProxy
                    ? t("settings.runtime.httpProxyTesting")
                    : t("settings.runtime.httpProxyTestBtn")
                }
                onClick={async () => {
                  const raw = (config.scriptGateway.httpProxy ?? "").trim();
                  if (!raw) return;
                  setTestingProxy(true);
                  try {
                    const res = await api.testHttpProxy(raw);
                    if (res.ok) {
                      pushToast(t("settings.runtime.httpProxyTestOk", { ms: res.latencyMs }), {
                        tone: "success",
                      });
                    } else {
                      pushToast(t("settings.runtime.httpProxyTestFailed"), {
                        tone: "danger",
                        detail: res.error,
                      });
                    }
                  } catch (err) {
                    pushToast(t("settings.runtime.httpProxyTestFailed"), {
                      tone: "danger",
                      detail: err instanceof Error ? err.message : String(err),
                    });
                  } finally {
                    setTestingProxy(false);
                  }
                }}
              >
                {!testingProxy && <PlugZap size={12} />}
              </Button>
            </div>
            <span className="pl-help-text">{t("settings.runtime.httpProxyHint")}</span>
          </div>
          <label className="pl-field">
            <span className="pl-label">{t("settings.runtime.httpNoProxy")}</span>
            <input
              type="text"
              className="pl-input mono"
              placeholder="localhost,127.0.0.1,.internal.local"
              value={config.scriptGateway.httpNoProxy ?? ""}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  scriptGateway: {
                    ...config.scriptGateway,
                    httpNoProxy: e.target.value,
                  },
                })
              }
            />
            <span className="pl-help-text">{t("settings.runtime.httpNoProxyHint")}</span>
          </label>
        </div>
        <div className="pl-setting-list pl-mt-3">
          <SettingRow
            title={t("settings.runtime.allowProxyFakeIp")}
            description={
              <>
                <span>{t("settings.runtime.allowProxyFakeIpDesc")}</span>
                <span style={{ display: "block", marginTop: 4, color: "var(--status-warn)" }}>
                  {t("settings.runtime.allowProxyFakeIpWarn")}
                </span>
              </>
            }
            control={
              <ToggleSwitch
                ariaLabel={t("settings.runtime.allowProxyFakeIp")}
                checked={config.scriptGateway.allowProxyFakeIp === true}
                onChange={(checked) =>
                  onChangeConfig({
                    ...config,
                    scriptGateway: {
                      ...config.scriptGateway,
                      allowProxyFakeIp: checked,
                    },
                  })
                }
              />
            }
          />
        </div>
        <CollapsibleSection
          title={t("settings.runtime.gatewayAdvancedTitle")}
          subtitle={`${config.scriptGateway.maxCallsPerSecond}/s · ${config.scriptGateway.maxCallsTotal} · ${config.scriptGateway.logLevel ?? "debug"} · ${Math.round((config.scriptGateway.httpMaxTimeoutMs ?? 60_000) / 1000)}s`}
          defaultOpen={false}
        >
          <div className="pl-grid pl-grid-2">
            <label className="pl-field">
              <span className="pl-label">{t("settings.runtime.maxCallsPerSec")}</span>
              <input
                type="number"
                min={1}
                max={10000}
                className="pl-input mono"
                value={config.scriptGateway.maxCallsPerSecond}
                onChange={(e) =>
                  onChangeConfig({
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
                  onChangeConfig({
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
                  onChangeConfig({
                    ...config,
                    scriptGateway: {
                      ...config.scriptGateway,
                      maxLogEntries: Math.max(1, Number(e.target.value) || 5000),
                    },
                  })
                }
              />
            </label>
            <label className="pl-field">
              <span className="pl-label">{t("settings.runtime.logLevel")}</span>
              <select
                className="pl-select"
                value={config.scriptGateway.logLevel ?? "debug"}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    scriptGateway: {
                      ...config.scriptGateway,
                      logLevel: e.target.value as "debug" | "info" | "warn" | "error",
                    },
                  })
                }
              >
                <option value="debug">debug</option>
                <option value="info">info</option>
                <option value="warn">warn</option>
                <option value="error">error</option>
              </select>
              <span className="pl-help-text">{t("settings.runtime.logLevelDesc")}</span>
            </label>
            <label className="pl-field">
              <span className="pl-label">{t("settings.runtime.httpMaxTimeoutMs")}</span>
              <input
                type="number"
                min={1000}
                max={300000}
                step={1000}
                className="pl-input mono"
                value={config.scriptGateway.httpMaxTimeoutMs ?? 60_000}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    scriptGateway: {
                      ...config.scriptGateway,
                      httpMaxTimeoutMs: Math.min(
                        300_000,
                        Math.max(1000, Math.floor(Number(e.target.value) || 60_000)),
                      ),
                    },
                  })
                }
              />
            </label>
          </div>
        </CollapsibleSection>
      </Card>

      <Card title={t("settings.general.accessCardTitle")}>
        <div className="pl-setting-list">
          <SettingRow
            title={t("settings.general.publicBaseUrlTitle")}
            description={t("settings.general.publicBaseUrlDesc")}
            stackOnMobile
            control={
              <input
                type="url"
                aria-label={t("settings.general.publicBaseUrlTitle")}
                className="pl-input mono pl-setting-control-input"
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

      <Card
        title={t("settings.general.patrolCardTitle")}
        action={
          <Button size="sm" variant="ghost" onClick={() => navigate("schedules")}>
            {t("settings.general.patrolGoSchedules")} <ArrowUpRight size={13} />
          </Button>
        }
      >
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

      {!isHeadlessMode && (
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
                    onChangeConfig({
                      ...config,
                      watchdog: {
                        maxStaleScreenSeconds: config.watchdog?.maxStaleScreenSeconds ?? 300,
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
                  onChangeConfig({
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
                  onChangeConfig({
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
      )}

      <Card title={t("settings.runtime.headlessCard")}>
        <p className="pl-help-text">{t("settings.runtime.headlessDesc")}</p>
        <div className="pl-grid pl-grid-2">
          <label className="pl-field">
            <span className="pl-label">{t("settings.runtime.headlessMaxConcurrency")}</span>
            <input
              type="number"
              min={1}
              max={64}
              className="pl-input mono"
              value={config.headless?.maxConcurrency ?? 4}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  headless: {
                    maxConcurrency: Math.min(64, Math.max(1, Number(e.target.value) || 4)),
                  },
                })
              }
            />
          </label>
        </div>
      </Card>
    </>
  );
}
