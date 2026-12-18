import {
  Box,
  Cpu,
  Database,
  ExternalLink,
  Layers,
  RefreshCw,
  RotateCw,
  Scale,
  ShieldCheck,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { SegmentedControl, ToggleSwitch } from "../../components/settings/SettingsControls.js";
import { Badge, Button, Card, CopyButton } from "../../components/ui/index.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { APP_VERSION } from "../../lib/version.js";
import { DOCKER_CLI_HEADLESS_UPGRADE_COMMAND, DOCKER_CLI_UPGRADE_COMMAND } from "./types.js";

function renderInlineMarkdown(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRe = /`([^`]+)`|\*\*([^*]+)\*\*/g;
  let lastIndex = 0;
  let seq = 0;
  let match = tokenRe.exec(text);
  while (match !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    seq += 1;
    if (match[1] !== undefined) {
      nodes.push(
        <code key={`code-${seq}-${match[1]}`} className="mono">
          {match[1]}
        </code>,
      );
    } else if (match[2] !== undefined) {
      nodes.push(<strong key={`strong-${seq}-${match[2]}`}>{match[2]}</strong>);
    }
    lastIndex = tokenRe.lastIndex;
    match = tokenRe.exec(text);
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function ReleaseNotesMarkdown({ notes }: { notes: string }) {
  const blocks: ReactNode[] = [];
  const lines = notes.replace(/\r\n?/g, "\n").split("\n");
  let listItems: Array<{ key: string; text: string }> = [];
  let blockSeq = 0;

  const flushList = () => {
    if (listItems.length === 0) return;
    blockSeq += 1;
    const snapshot = listItems;
    listItems = [];
    blocks.push(
      <ul key={`ul-${blockSeq}`}>
        {snapshot.map((item) => (
          <li key={item.key}>{renderInlineMarkdown(item.text)}</li>
        ))}
      </ul>,
    );
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushList();
      continue;
    }
    const headingMatch = /^#{1,3}\s+(.+)$/.exec(trimmed);
    if (headingMatch?.[1]) {
      flushList();
      blockSeq += 1;
      blocks.push(<h5 key={`h-${blockSeq}`}>{renderInlineMarkdown(headingMatch[1])}</h5>);
      continue;
    }
    const listMatch = /^[-*]\s+(.+)$/.exec(trimmed);
    if (listMatch?.[1]) {
      blockSeq += 1;
      listItems.push({ key: `li-${blockSeq}`, text: listMatch[1] });
      continue;
    }
    flushList();
    blockSeq += 1;
    blocks.push(<p key={`p-${blockSeq}`}>{renderInlineMarkdown(trimmed)}</p>);
  }
  flushList();

  return <div className="pl-update-notes pl-update-notes-md">{blocks}</div>;
}

function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia?.("(display-mode: standalone)")?.matches === true ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function AboutSection() {
  const {
    pushToast,
    status,
    isHeadlessMode,
    autoCheckUpdates,
    setAutoCheckUpdates,
    ignoredUpdateVersion,
    setIgnoredUpdateVersion,
    updateInfo,
    updateChecking,
    checkForUpdates,
  } = useAppStore();
  const { t, formatDateTime } = useI18n();
  const [dockerUpgradeMode, setDockerUpgradeMode] = useState<"compose" | "cli">("compose");
  const standalonePwa = isStandalonePwa();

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

  const currentVersion = status?.version ?? updateInfo?.currentVersion ?? APP_VERSION;
  const repoUrl = updateInfo?.repoUrl ?? "https://github.com/aidevjoe/pilotlight";
  const releasesUrl = updateInfo?.releasesUrl ?? `${repoUrl}/releases`;
  const issuesUrl = updateInfo?.issuesUrl ?? `${repoUrl}/issues`;
  const projectLicense = updateInfo?.license ?? "Apache-2.0";
  const isCurrentLatestIgnored = Boolean(
    updateInfo?.latestVersion && ignoredUpdateVersion === updateInfo.latestVersion,
  );

  const deployLabel =
    updateInfo?.deployMode === "docker"
      ? t("settings.about.deployDocker")
      : t("settings.about.deploySource");
  const modeLabel = isHeadlessMode
    ? t("settings.about.modeHeadless")
    : t("settings.about.modeFull");
  const assetsOk = status?.assets?.allValid === true;
  const assetsOptional = status?.assets?.required === false && !assetsOk;

  const renderStatusBadge = () => {
    if (!updateInfo) {
      return <Badge tone="neutral">{t("settings.about.statusIdle")}</Badge>;
    }
    if (updateInfo.status === "update_available" && updateInfo.latestVersion) {
      return (
        <Badge tone="amber">
          {t("settings.about.statusUpdateAvailable", {
            version: updateInfo.latestVersion,
          })}
        </Badge>
      );
    }
    if (updateInfo.status === "up_to_date") {
      return <Badge tone="success">{t("settings.about.statusUpToDate")}</Badge>;
    }
    if (updateInfo.status === "no_release") {
      return <Badge tone="neutral">{t("settings.about.statusNoRelease")}</Badge>;
    }
    if (updateInfo.status === "offline") {
      return <Badge tone="warn">{t("settings.about.statusOffline")}</Badge>;
    }
    return <Badge tone="danger">{t("settings.about.statusError")}</Badge>;
  };

  return (
    <Card className="pl-about-card">
      <div className="pl-about-header">
        <div className="pl-about-hero pl-min-w-0">
          <img src="/logo.svg" alt="Pilotlight Logo" className="pl-about-logo" />
          <div className="pl-flex-col pl-gap-1-5 pl-min-w-0">
            <div className="pl-row pl-gap-2 pl-flex-wrap">
              <strong className="pl-about-brand">Pilotlight</strong>
              <Badge tone="amber">
                <span className="mono">v{currentVersion}</span>
              </Badge>
              {renderStatusBadge()}
            </div>
            <p className="pl-help-text pl-text-sm pl-m-0">{t("settings.about.desc")}</p>
          </div>
        </div>

        <div className="pl-about-header-actions">
          {standalonePwa && (
            <Button size="sm" onClick={() => window.location.reload()}>
              <RotateCw size={13} /> {t("settings.about.reloadApp")}
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            disabled={updateChecking}
            onClick={() => void handleManualUpdateCheck()}
          >
            <RefreshCw size={13} className={updateChecking ? "pl-spin" : undefined} />
            {updateChecking ? t("settings.about.checking") : t("settings.about.checkNow")}
          </Button>
        </div>
      </div>

      <div className="pl-about-meta-grid">
        <div className="pl-about-meta-cell">
          <span className="pl-about-meta-label">
            <Layers size={12} aria-hidden="true" />
            {t("settings.about.metaMode")}
          </span>
          <span className="pl-about-meta-value">{modeLabel}</span>
        </div>
        <div className="pl-about-meta-cell">
          <span className="pl-about-meta-label">
            <Box size={12} aria-hidden="true" />
            {t("settings.about.metaDeploy")}
          </span>
          <span className="pl-about-meta-value">{deployLabel}</span>
        </div>
        <div className="pl-about-meta-cell">
          <span className="pl-about-meta-label">
            <Cpu size={12} aria-hidden="true" />
            {t("settings.about.metaRuntime")}
          </span>
          <span className="pl-about-meta-value mono">
            {status?.node ? `Node ${status.node}` : "Node.js"}
          </span>
        </div>
        <div className="pl-about-meta-cell">
          <span className="pl-about-meta-label">
            <Scale size={12} aria-hidden="true" />
            {t("settings.about.metaLicense")}
          </span>
          <span className="pl-about-meta-value">{projectLicense}</span>
        </div>
      </div>

      {status && (
        <div className="pl-about-path-row">
          <div className="pl-about-assets-inline">
            <span className="pl-about-meta-label">
              <ShieldCheck size={12} aria-hidden="true" />
              {t("settings.about.metaAssets")}
            </span>
            <span
              className="pl-about-assets-value"
              data-tone={assetsOk ? "ok" : assetsOptional ? undefined : "warn"}
            >
              {assetsOk
                ? t("settings.about.assetsValid")
                : assetsOptional
                  ? t("settings.about.assetsOptional")
                  : t("settings.about.assetsMissing")}
            </span>
          </div>
          {status.dbPath && (
            <>
              <span className="pl-about-path-sep" aria-hidden="true" />
              <span className="pl-about-meta-label">
                <Database size={12} aria-hidden="true" />
                {t("settings.about.metaDataPath")}
              </span>
              <code className="mono pl-about-path-code" title={status.dbPath}>
                {status.dbPath}
              </code>
              <CopyButton
                value={status.dbPath}
                variant="ghost"
                iconSize={12}
                label={t("settings.about.copyDataPath")}
                onCopied={() =>
                  pushToast(t("settings.about.dataPathCopied"), {
                    tone: "success",
                  })
                }
                onCopyError={() => pushToast(t("common.copyFailed"), { tone: "warn" })}
              />
            </>
          )}
        </div>
      )}

      {updateInfo?.rateLimitResetAt && (
        <p className="pl-help-text pl-text-xs pl-m-0 pl-about-rate-limit-hint">
          {t("settings.about.rateLimitResetHint", {
            time: formatDateTime(updateInfo.rateLimitResetAt),
          })}
        </p>
      )}

      {updateInfo?.hasUpdate && updateInfo.latestVersion && (
        <div className="pl-update-banner">
          <div className="pl-between pl-gap-2 pl-flex-wrap">
            <div className="pl-row pl-gap-2 pl-flex-wrap">
              <strong className="pl-text-base">
                {t("settings.about.newVersionHeading", {
                  latest: updateInfo.latestVersion,
                  current: updateInfo.currentVersion,
                })}
              </strong>
              {updateInfo.publishedAt && (
                <span className="muted tabular pl-text-xs">
                  {t("settings.about.publishedAt", {
                    time: formatDateTime(updateInfo.publishedAt),
                  })}
                </span>
              )}
            </div>
            <div className="pl-row pl-gap-1-5">
              <a
                className="pl-btn pl-btn-sm pl-about-link-btn"
                href={updateInfo.releaseUrl}
                target="_blank"
                rel="noopener noreferrer"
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

          {updateInfo.releaseNotes && <ReleaseNotesMarkdown notes={updateInfo.releaseNotes} />}

          {(() => {
            const displayedUpgradeCommand =
              updateInfo.deployMode === "docker" && dockerUpgradeMode === "cli"
                ? isHeadlessMode
                  ? DOCKER_CLI_HEADLESS_UPGRADE_COMMAND
                  : DOCKER_CLI_UPGRADE_COMMAND
                : updateInfo.upgradeCommand;
            return (
              <div className="pl-flex-col pl-gap-1-5">
                <div className="pl-between pl-gap-2 pl-flex-wrap">
                  <div className="pl-row pl-gap-1-5">
                    <span className="secondary pl-text-xs pl-font-medium">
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
                  <code className="mono pl-update-cmd-code">{displayedUpgradeCommand}</code>
                  <CopyButton
                    value={displayedUpgradeCommand}
                    variant="ghost"
                    iconSize={13}
                    label={t("settings.about.copyCommand")}
                    onCopied={() =>
                      pushToast(t("settings.about.commandCopied"), {
                        tone: "success",
                      })
                    }
                    onCopyError={() => pushToast(t("common.copyFailed"), { tone: "warn" })}
                  />
                </div>
                {updateInfo.deployMode === "docker" && dockerUpgradeMode === "cli" && (
                  <p className="pl-help-text pl-m-0">{t("settings.about.dockerCliCaveat")}</p>
                )}
              </div>
            );
          })()}
        </div>
      )}

      <div className="pl-about-footer">
        <div className="pl-about-links">
          <a
            className="pl-about-text-link"
            href={repoUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink size={12} /> {t("settings.about.repoBtn")}
          </a>
          <span className="pl-about-meta-sep" aria-hidden="true">
            ·
          </span>
          <a
            className="pl-about-text-link"
            href={releasesUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink size={12} /> {t("settings.about.releasesBtn")}
          </a>
          <span className="pl-about-meta-sep" aria-hidden="true">
            ·
          </span>
          <a
            className="pl-about-text-link"
            href={issuesUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink size={12} /> {t("settings.about.issuesBtn")}
          </a>
        </div>

        <div className="pl-about-update-meta" title={t("settings.about.autoCheckDesc")}>
          <span className="muted tabular pl-text-xs">
            {updateInfo?.checkedAt
              ? t("settings.about.lastChecked", {
                  time: formatDateTime(updateInfo.checkedAt),
                })
              : t("settings.about.neverChecked")}
          </span>
          <span className="pl-about-meta-sep" aria-hidden="true">
            ·
          </span>
          <div className="pl-about-toggle-inline">
            <span className="pl-about-update-pref-title">{t("settings.about.autoCheckTitle")}</span>
            <ToggleSwitch
              ariaLabel={t("settings.about.autoCheckTitle")}
              checked={autoCheckUpdates}
              onChange={setAutoCheckUpdates}
            />
          </div>
        </div>
      </div>
    </Card>
  );
}
