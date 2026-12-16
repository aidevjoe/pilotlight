import type { AppConfigView } from "@pilot/contracts";
import { Download, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import {
  SegmentedControl,
  SettingRow,
  ToggleSwitch,
} from "../../components/settings/SettingsControls.js";
import {
  Badge,
  Button,
  Card,
  CollapsibleSection,
  ConfirmDialog,
} from "../../components/ui/index.js";
import { api } from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";

export interface RuntimeSectionProps {
  config: AppConfigView;
  onChangeConfig: (next: AppConfigView) => void;
}

export function RuntimeSection({ config, onChangeConfig }: RuntimeSectionProps) {
  const { pushToast, isHeadlessMode, refreshDevices, refreshStatus } = useAppStore();
  const { t } = useI18n();
  const [pruningHistory, setPruningHistory] = useState(false);
  const [confirmPruneOpen, setConfirmPruneOpen] = useState(false);
  const [testingProxy, setTestingProxy] = useState(false);
  const [exportingBackup, setExportingBackup] = useState(false);
  const [confirmExportOpen, setConfirmExportOpen] = useState(false);
  const [includeScriptsInBackup, setIncludeScriptsInBackup] = useState(true);
  const [importingBackup, setImportingBackup] = useState(false);
  const [importStrategy, setImportStrategy] = useState<"merge" | "skip-existing">("merge");
  const [pendingSource, setPendingSource] = useState<
    { kind: "zip"; file: File } | { kind: "json"; bundle: unknown } | null
  >(null);
  const [pendingFileName, setPendingFileName] = useState("");
  const [previewReport, setPreviewReport] = useState<
    Awaited<ReturnType<typeof api.importConfigBackup>>["report"] | null
  >(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleExportBackup = async () => {
    if (exportingBackup) return;
    setExportingBackup(true);
    try {
      let blob: Blob;
      let filename: string;
      if (includeScriptsInBackup) {
        const res = await api.exportConfigBackupZip();
        blob = res.blob;
        filename = res.filename;
      } else {
        const bundle = await api.exportConfigBackup();
        blob = new Blob([`${JSON.stringify(bundle, null, 2)}\n`], {
          type: "application/json",
        });
        filename = `pilotlight-backup-${new Date().toISOString().slice(0, 10)}.json`;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      pushToast(t("settings.runtime.backupExportedToast"), { tone: "success" });
    } catch (err) {
      pushToast(t("settings.runtime.backupExportFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setExportingBackup(false);
    }
  };

  const runImportPreview = async (
    source: { kind: "zip"; file: File } | { kind: "json"; bundle: unknown },
    strategy: "merge" | "skip-existing",
  ) => {
    setImportingBackup(true);
    try {
      const res =
        source.kind === "zip"
          ? await api.importConfigBackupZip(source.file, { dryRun: true, strategy })
          : await api.importConfigBackup({ bundle: source.bundle, dryRun: true, strategy });
      setPreviewReport(res.report);
    } catch (err) {
      setPendingSource(null);
      setPendingFileName("");
      setPreviewReport(null);
      pushToast(t("settings.runtime.backupPreviewFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setImportingBackup(false);
    }
  };

  const handleApplyImport = async () => {
    if (!pendingSource || importingBackup) return;
    setImportingBackup(true);
    try {
      const res =
        pendingSource.kind === "zip"
          ? await api.importConfigBackupZip(pendingSource.file, {
              dryRun: false,
              strategy: importStrategy,
            })
          : await api.importConfigBackup({
              bundle: pendingSource.bundle,
              dryRun: false,
              strategy: importStrategy,
            });
      setPendingSource(null);
      setPendingFileName("");
      setPreviewReport(null);
      const c = res.report.counts;
      const totalApplied =
        c.devices.created +
        c.devices.updated +
        c.schedules.created +
        c.schedules.updated +
        c.marketSources.created +
        c.marketSources.updated +
        c.notificationChannels.created +
        c.notificationChannels.updated +
        c.notificationRules.created +
        c.notificationRules.updated +
        c.envVars.created +
        c.envVars.updated +
        c.webhooks.created +
        c.webhooks.updated +
        (c.aiProviders?.created ?? 0) +
        (c.aiProviders?.updated ?? 0) +
        (c.sshProfiles?.created ?? 0) +
        (c.sshProfiles?.updated ?? 0) +
        c.scripts.created +
        c.scripts.updated +
        (res.report.appliedAppConfig ? 1 : 0);
      pushToast(t("settings.runtime.backupImportedToast", { count: totalApplied }), {
        tone: "success",
      });
      await Promise.all([refreshDevices(), refreshStatus()]);
      const nextCfg = await api.getConfig();
      onChangeConfig(nextCfg);
    } catch (err) {
      pushToast(t("settings.runtime.backupImportFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setImportingBackup(false);
    }
  };

  return (
    <>
      <Card
        title={t("settings.runtime.retentionCard")}
        action={
          <Button size="sm" disabled={pruningHistory} onClick={() => setConfirmPruneOpen(true)}>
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
                      auditKeepDays: config.retention?.auditKeepDays ?? 90,
                      auditMaxEntries: config.retention?.auditMaxEntries ?? 10_000,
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
                    auditKeepDays: config.retention?.auditKeepDays ?? 90,
                    auditMaxEntries: config.retention?.auditMaxEntries ?? 10_000,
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
                    auditKeepDays: config.retention?.auditKeepDays ?? 90,
                    auditMaxEntries: config.retention?.auditMaxEntries ?? 10_000,
                    maxRuns: Math.max(10, Number(e.target.value) || 300),
                  },
                })
              }
            />
          </label>
          <label className="pl-field">
            <span className="pl-label">{t("settings.runtime.auditKeepDays")}</span>
            <input
              type="number"
              min={1}
              max={3650}
              className="pl-input mono"
              value={config.retention?.auditKeepDays ?? 90}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  retention: {
                    enabled: config.retention?.enabled ?? true,
                    keepDays: config.retention?.keepDays ?? 14,
                    maxRuns: config.retention?.maxRuns ?? 300,
                    auditMaxEntries: config.retention?.auditMaxEntries ?? 10_000,
                    auditKeepDays: Math.min(3650, Math.max(1, Number(e.target.value) || 90)),
                  },
                })
              }
            />
          </label>
          <label className="pl-field">
            <span className="pl-label">{t("settings.runtime.auditMaxEntries")}</span>
            <input
              type="number"
              min={100}
              max={500000}
              className="pl-input mono"
              value={config.retention?.auditMaxEntries ?? 10_000}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  retention: {
                    enabled: config.retention?.enabled ?? true,
                    keepDays: config.retention?.keepDays ?? 14,
                    maxRuns: config.retention?.maxRuns ?? 300,
                    auditKeepDays: config.retention?.auditKeepDays ?? 90,
                    auditMaxEntries: Math.min(
                      500_000,
                      Math.max(100, Number(e.target.value) || 10_000),
                    ),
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
                loading={testingProxy}
                disabled={testingProxy || !(config.scriptGateway.httpProxy ?? "").trim()}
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
                {testingProxy
                  ? t("settings.runtime.httpProxyTesting")
                  : t("settings.runtime.httpProxyTestBtn")}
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

      <Card
        title={t("settings.runtime.backupCard")}
        action={
          <div className="pl-row pl-gap-1-5">
            <Button size="sm" disabled={exportingBackup} onClick={() => setConfirmExportOpen(true)}>
              <Download size={12} />{" "}
              {exportingBackup ? t("common.processing") : t("settings.runtime.backupExportBtn")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={importingBackup}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={12} /> {t("settings.runtime.backupImportBtn")}
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip,.json,application/zip,application/json"
              style={{ display: "none" }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                const isZip =
                  file.name.toLowerCase().endsWith(".zip") ||
                  file.type === "application/zip" ||
                  file.type === "application/x-zip-compressed";
                if (isZip) {
                  const source = { kind: "zip" as const, file };
                  setPendingSource(source);
                  setPendingFileName(file.name);
                  void runImportPreview(source, importStrategy);
                  return;
                }
                void file
                  .text()
                  .then((text) => {
                    const parsed = JSON.parse(text) as unknown;
                    const source = { kind: "json" as const, bundle: parsed };
                    setPendingSource(source);
                    setPendingFileName(file.name);
                    return runImportPreview(source, importStrategy);
                  })
                  .catch((err) => {
                    pushToast(t("settings.runtime.backupPreviewFailed"), {
                      tone: "danger",
                      detail: err instanceof Error ? err.message : String(err),
                    });
                  });
              }}
            />
          </div>
        }
      >
        <p className="pl-help-text">{t("settings.runtime.backupDesc")}</p>
        <div className="pl-setting-list pl-mt-2">
          <SettingRow
            title={t("settings.runtime.backupIncludeScriptsTitle")}
            description={t("settings.runtime.backupIncludeScriptsDesc")}
            control={
              <ToggleSwitch
                ariaLabel={t("settings.runtime.backupIncludeScriptsTitle")}
                checked={includeScriptsInBackup}
                onChange={setIncludeScriptsInBackup}
              />
            }
          />
        </div>
        {previewReport && (
          <div
            style={{
              marginTop: 8,
              padding: 12,
              borderRadius: 8,
              background: "var(--bg-elevated)",
              border: "1px solid var(--border-subtle)",
              display: "flex",
              flexDirection: "column",
              gap: 10,
              fontSize: "var(--text-sm)",
            }}
          >
            <div className="pl-between pl-gap-2 pl-flex-wrap">
              <div className="pl-row pl-gap-1-5">
                <strong>{t("settings.runtime.backupPreviewTitle")}</strong>
                <Badge tone="info">{pendingFileName}</Badge>
              </div>
              <SegmentedControl<"merge" | "skip-existing">
                ariaLabel={t("settings.runtime.backupStrategyLabel")}
                value={importStrategy}
                onChange={(next) => {
                  setImportStrategy(next);
                  if (pendingSource) {
                    void runImportPreview(pendingSource, next);
                  }
                }}
                options={[
                  { value: "merge", label: t("settings.runtime.backupStrategyMerge") },
                  { value: "skip-existing", label: t("settings.runtime.backupStrategySkip") },
                ]}
              />
            </div>
            <div className="pl-table-wrap">
              <table className="pl-table">
                <thead>
                  <tr>
                    <th>{t("settings.runtime.backupColSection")}</th>
                    <th>{t("settings.runtime.backupColCreated")}</th>
                    <th>{t("settings.runtime.backupColUpdated")}</th>
                    <th>{t("settings.runtime.backupColSkipped")}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>{t("settings.runtime.backupSectionAppConfig")}</td>
                    <td className="mono tabular muted">0</td>
                    <td
                      className="mono tabular"
                      style={
                        previewReport.appliedAppConfig
                          ? { color: "var(--status-warn)", fontWeight: 600 }
                          : { color: "var(--text-muted)" }
                      }
                    >
                      {previewReport.appliedAppConfig ? 1 : 0}
                    </td>
                    <td className="mono tabular muted">{previewReport.appliedAppConfig ? 0 : 1}</td>
                  </tr>
                  {(
                    [
                      ["devices", t("settings.runtime.backupSectionDevices")],
                      ["schedules", t("settings.runtime.backupSectionSchedules")],
                      ["marketSources", t("settings.runtime.backupSectionMarket")],
                      ["notificationChannels", t("settings.runtime.backupSectionChannels")],
                      ["notificationRules", t("settings.runtime.backupSectionRules")],
                      ["envVars", t("settings.runtime.backupSectionEnvVars")],
                      ["webhooks", t("settings.runtime.backupSectionWebhooks")],
                      ["cookieSyncSources", t("settings.runtime.backupSectionCookieSync")],
                      ["aiProviders", t("settings.runtime.backupSectionAiProviders")],
                      ["sshProfiles", t("settings.runtime.backupSectionSshProfiles")],
                      ["scripts", t("settings.runtime.backupSectionScripts")],
                    ] as const
                  ).map(([key, label]) => {
                    const c = previewReport.counts[key] ?? { created: 0, updated: 0, skipped: 0 };
                    return (
                      <tr key={key}>
                        <td>{label}</td>
                        <td
                          className="mono tabular"
                          style={
                            c.created > 0
                              ? { color: "var(--status-success)", fontWeight: 600 }
                              : { color: "var(--text-muted)" }
                          }
                        >
                          {c.created}
                        </td>
                        <td
                          className="mono tabular"
                          style={
                            c.updated > 0
                              ? { color: "var(--status-warn)", fontWeight: 600 }
                              : { color: "var(--text-muted)" }
                          }
                        >
                          {c.updated}
                        </td>
                        <td className="mono tabular muted">{c.skipped}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {previewReport.warnings.length > 0 && (
              <div className="pl-text-xs pl-text-warn">{previewReport.warnings.join(" · ")}</div>
            )}
            <div className="pl-row pl-justify-end pl-gap-1-5">
              <Button
                size="sm"
                disabled={importingBackup}
                onClick={() => {
                  setPendingSource(null);
                  setPendingFileName("");
                  setPreviewReport(null);
                }}
              >
                {t("common.cancel")}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={importingBackup}
                onClick={() => void handleApplyImport()}
              >
                {importingBackup
                  ? t("common.processing")
                  : t("settings.runtime.backupConfirmImport")}
              </Button>
            </div>
          </div>
        )}
      </Card>

      <ConfirmDialog
        open={confirmPruneOpen}
        title={t("settings.runtime.pruneConfirmTitle")}
        message={t("settings.runtime.pruneConfirmMsg")}
        danger
        confirmLabel={t("settings.runtime.pruneNow")}
        onConfirm={() => {
          setConfirmPruneOpen(false);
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
        onClose={() => setConfirmPruneOpen(false)}
      />

      <ConfirmDialog
        open={confirmExportOpen}
        title={t("settings.runtime.backupExportConfirmTitle")}
        message={t("settings.runtime.backupExportConfirmMsg")}
        confirmLabel={t("settings.runtime.backupExportConfirmBtn")}
        onConfirm={() => {
          setConfirmExportOpen(false);
          void handleExportBackup();
        }}
        onClose={() => setConfirmExportOpen(false)}
      />
    </>
  );
}
