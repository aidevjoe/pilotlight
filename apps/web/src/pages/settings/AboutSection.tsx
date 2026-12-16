import { Check, Copy, ExternalLink, RefreshCw, RotateCw } from "lucide-react";
import { type ReactNode, useState } from "react";
import { SegmentedControl } from "../../components/settings/SettingsControls.js";
import { Badge, Button, Card } from "../../components/ui/index.js";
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
    ignoredUpdateVersion,
    setIgnoredUpdateVersion,
    updateInfo,
    updateChecking,
    checkForUpdates,
  } = useAppStore();
  const { t, formatDateTime } = useI18n();
  const [dockerUpgradeMode, setDockerUpgradeMode] = useState<"compose" | "cli">("compose");
  const [cmdCopied, setCmdCopied] = useState(false);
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

  return (
    <>
      <Card title={t("settings.about.projectCard")}>
        <div className="pl-about-hero">
          <img src="/logo.svg" alt="Pilotlight Logo" className="pl-about-logo" />
          <div className="pl-flex-col pl-gap-1-5 pl-min-w-0">
            <div className="pl-row pl-gap-2">
              <strong className="pl-text-md">Pilotlight</strong>
              <Badge tone="amber">
                <span className="mono">v{currentVersion}</span>
              </Badge>
              {isHeadlessMode && <Badge tone="info">{t("settings.about.modeHeadless")}</Badge>}
              <Badge tone="neutral">{projectLicense}</Badge>
            </div>
            <p className="pl-help-text pl-text-sm">{t("settings.about.desc")}</p>
          </div>
        </div>

        <div className="pl-row pl-gap-2">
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
          <div className="pl-row pl-gap-1-5">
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
              <RefreshCw size={13} />{" "}
              {updateChecking ? t("settings.about.checking") : t("settings.about.checkNow")}
            </Button>
          </div>
        }
      >
        <div className="pl-between pl-gap-2-5">
          <div className="pl-row pl-gap-2">
            <span className="secondary pl-text-sm">{t("settings.about.currentVersion")}</span>
            <code className="mono pl-text-sm pl-font-semibold">v{currentVersion}</code>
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
          <span className="muted tabular pl-text-xs">
            {updateInfo?.checkedAt
              ? t("settings.about.lastChecked", {
                  time: formatDateTime(updateInfo.checkedAt),
                })
              : t("settings.about.neverChecked")}
          </span>
        </div>

        {updateInfo?.hasUpdate && updateInfo.latestVersion && (
          <div className="pl-update-banner">
            <div className="pl-between pl-gap-2">
              <div className="pl-row pl-gap-2">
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
                          .then(() => {
                            setCmdCopied(true);
                            pushToast(t("settings.about.commandCopied"), {
                              tone: "success",
                            });
                            window.setTimeout(() => setCmdCopied(false), 1400);
                          })
                          .catch(() => pushToast(t("common.copyFailed"), { tone: "warn" }))
                      }
                    >
                      {cmdCopied ? <Check size={12} /> : <Copy size={12} />}{" "}
                      {t("settings.about.copyCommand")}
                    </Button>
                  </div>
                  {updateInfo.deployMode === "docker" && dockerUpgradeMode === "cli" && (
                    <p className="pl-help-text pl-m-0">{t("settings.about.dockerCliCaveat")}</p>
                  )}
                </div>
              );
            })()}
          </div>
        )}
      </Card>
    </>
  );
}
