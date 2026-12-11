import { Copy, ExternalLink, RefreshCw } from "lucide-react";
import { useState } from "react";
import { SegmentedControl } from "../../components/settings/SettingsControls.js";
import { Badge, Button, Card } from "../../components/ui/index.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { APP_VERSION } from "../../lib/version.js";
import { DOCKER_CLI_HEADLESS_UPGRADE_COMMAND, DOCKER_CLI_UPGRADE_COMMAND } from "./types.js";

export function AboutSection() {
  const {
    pushToast,
    status,
    ignoredUpdateVersion,
    setIgnoredUpdateVersion,
    updateInfo,
    updateChecking,
    checkForUpdates,
  } = useAppStore();
  const { t, formatDateTime } = useI18n();
  const [dockerUpgradeMode, setDockerUpgradeMode] = useState<"compose" | "cli">("compose");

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

  const isHeadlessMode = status?.mode === "headless";
  const currentVersion = status?.version ?? updateInfo?.currentVersion ?? APP_VERSION;
  const repoUrl = updateInfo?.repoUrl ?? "https://github.com/aidevjoe/pilotlight";
  const releasesUrl = updateInfo?.releasesUrl ?? `${repoUrl}/releases`;
  const issuesUrl = updateInfo?.issuesUrl ?? `${repoUrl}/issues`;
  const projectLicense = updateInfo?.license ?? "Apache-2.0";
  const isCurrentLatestIgnored = Boolean(
    updateInfo?.latestVersion && ignoredUpdateVersion === updateInfo.latestVersion,
  );

  return (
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
              {isHeadlessMode && <Badge tone="info">{t("settings.about.modeHeadless")}</Badge>}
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
                  ? isHeadlessMode
                    ? DOCKER_CLI_HEADLESS_UPGRADE_COMMAND
                    : DOCKER_CLI_UPGRADE_COMMAND
                  : updateInfo.upgradeCommand;
              return (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div className="pl-between" style={{ gap: 8, flexWrap: "wrap" }}>
                    <div className="pl-row" style={{ gap: 6 }}>
                      <span className="secondary" style={{ fontSize: 12, fontWeight: 500 }}>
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
                          .catch(() => pushToast(t("common.copyFailed"), { tone: "warn" }))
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
  );
}
