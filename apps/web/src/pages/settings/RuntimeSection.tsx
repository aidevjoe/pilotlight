import type { AppConfigView } from "@pilot/contracts";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { SettingRow, ToggleSwitch } from "../../components/settings/SettingsControls.js";
import { Button, Card } from "../../components/ui/index.js";
import { api } from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";

export interface RuntimeSectionProps {
  config: AppConfigView;
  onChangeConfig: (next: AppConfigView) => void;
}

export function RuntimeSection({ config, onChangeConfig }: RuntimeSectionProps) {
  const { pushToast, status } = useAppStore();
  const { t } = useI18n();
  const isHeadlessMode = status?.mode === "headless";
  const [pruningHistory, setPruningHistory] = useState(false);

  return (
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
                  maxRuns: config.retention?.maxRuns ?? 300,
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
                  onChangeConfig({
                    ...config,
                    retention: {
                      keepDays: config.retention?.keepDays ?? 14,
                      maxRuns: config.retention?.maxRuns ?? 300,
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
                onChangeConfig({
                  ...config,
                  retention: {
                    enabled: config.retention?.enabled ?? true,
                    maxRuns: config.retention?.maxRuns ?? 300,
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
              value={config.retention?.maxRuns ?? 300}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  retention: {
                    enabled: config.retention?.enabled ?? true,
                    keepDays: config.retention?.keepDays ?? 14,
                    maxRuns: Math.max(10, Number(e.target.value) || 300),
                  },
                })
              }
            />
          </label>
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

      <Card title={t("settings.runtime.gatewayCard")}>
        <p className="pl-help-text">{t("settings.runtime.gatewayDesc")}</p>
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
      </Card>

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
