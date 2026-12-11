import { DEFAULT_HEADLESS_POOL_ID } from "@pilot/contracts";
import { Download, ExternalLink, FileCode2, History, RotateCcw, Trash2 } from "lucide-react";
import { Badge, Button, Drawer, FilterChip } from "../../components/ui/index.js";
import type { ScriptListItem } from "../../lib/api/client.js";
import type { FleetDeviceItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatPlatform } from "../../lib/labels.js";
import {
  formatInstalledAt,
  isHeadlessOnly,
  safeExternalUrl,
  supportsDevicePlatform,
  supportsHeadless,
} from "./helpers.js";

export interface ScriptDetailDrawerProps {
  script: ScriptListItem | null;
  devices: FleetDeviceItem[];
  rollingBackKey: string | null;
  exportingScriptId: string | null;
  onClose: () => void;
  onTogglePatrolTarget: (script: ScriptListItem, targetId: string) => void;
  onRollback: (script: ScriptListItem, version: string) => void;
  onRequestDeleteVersion: (target: {
    scriptId: string;
    scriptName: string;
    version: string;
  }) => void;
  onRequestPruneVersions: (script: ScriptListItem) => void;
  onEditSource: (script: ScriptListItem) => void;
  onExportZip: (script: ScriptListItem) => void;
  onRequestDelete: (script: ScriptListItem) => void;
}

export function ScriptDetailDrawer({
  script: detailScript,
  devices,
  rollingBackKey,
  exportingScriptId,
  onClose,
  onTogglePatrolTarget,
  onRollback,
  onRequestDeleteVersion,
  onRequestPruneVersions,
  onEditSource,
  onExportZip,
  onRequestDelete,
}: ScriptDetailDrawerProps) {
  const { t, locale } = useI18n();

  return (
    <Drawer
      open={Boolean(detailScript)}
      title={t("scripts.detail.title", { name: detailScript?.name ?? "" })}
      onClose={onClose}
    >
      {detailScript && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="pl-grid pl-grid-2">
            <div style={{ padding: 10, borderRadius: 8, background: "var(--bg-elevated)" }}>
              <div className="muted" style={{ fontSize: 12 }}>
                {t("scripts.detail.scriptId")}
              </div>
              <div className="mono" style={{ fontSize: 12.5, wordBreak: "break-all" }}>
                {detailScript.scriptId}
              </div>
            </div>
            <div style={{ padding: 10, borderRadius: 8, background: "var(--bg-elevated)" }}>
              <div className="muted" style={{ fontSize: 12 }}>
                {t("scripts.detail.versionAndAuthor")}
              </div>
              <div className="pl-row" style={{ fontSize: 12.5, gap: 6, flexWrap: "wrap" }}>
                <span>v{detailScript.version}</span>
                {detailScript.author && (
                  <>
                    <span className="muted">·</span>
                    {safeExternalUrl(detailScript.authorUrl) ? (
                      <a
                        href={safeExternalUrl(detailScript.authorUrl) ?? undefined}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{
                          color: "var(--accent-primary)",
                          textDecoration: "none",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 3,
                        }}
                      >
                        {detailScript.author}
                        <ExternalLink size={11} aria-hidden="true" />
                      </a>
                    ) : (
                      <span>{detailScript.author}</span>
                    )}
                  </>
                )}
                {safeExternalUrl(detailScript.repository) && (
                  <>
                    <span className="muted">·</span>
                    <a
                      href={safeExternalUrl(detailScript.repository) ?? undefined}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        color: "var(--accent-primary)",
                        textDecoration: "none",
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 3,
                      }}
                    >
                      {t("scripts.detail.viewSource")}
                      <ExternalLink size={11} aria-hidden="true" />
                    </a>
                  </>
                )}
              </div>
            </div>
          </div>

          {detailScript.description && (
            <div className="secondary" style={{ fontSize: 13 }}>
              {detailScript.description}
            </div>
          )}

          <div>
            <div className="pl-label" style={{ marginBottom: 6 }}>
              {t("scripts.detail.permissions")}
            </div>
            <div className="pl-row" style={{ flexWrap: "wrap" }}>
              {(detailScript.permissions ?? detailScript.manifest.permissions).map((p) => (
                <Badge key={p}>{p}</Badge>
              ))}
            </div>
          </div>

          <div>
            <div className="pl-label" style={{ marginBottom: 6 }}>
              {t("scripts.detail.patrolDevices")}
            </div>
            {isHeadlessOnly(detailScript.platforms) ? (
              <>
                <div className="pl-row" style={{ flexWrap: "wrap", gap: 6 }}>
                  <Badge tone="info">{t("schedules.headlessTargetText")}</Badge>
                </div>
                <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                  {t("scripts.detail.patrolHeadlessHint")}
                </div>
              </>
            ) : (
              (() => {
                const canBindHeadless = supportsHeadless(detailScript.platforms);
                const compatibleDetailDevices = devices.filter((d) =>
                  supportsDevicePlatform(detailScript.platforms, d),
                );
                const current = detailScript.targetDevices ?? [];
                return (
                  <>
                    <div className="pl-row" style={{ flexWrap: "wrap", gap: 6 }}>
                      {!canBindHeadless && compatibleDetailDevices.length === 0 ? (
                        <span className="muted" style={{ fontSize: 12 }}>
                          {t("scripts.detail.patrolNoCompatibleDevices")}
                        </span>
                      ) : (
                        <>
                          {canBindHeadless && (
                            <FilterChip
                              active={current.includes(DEFAULT_HEADLESS_POOL_ID)}
                              onClick={() =>
                                onTogglePatrolTarget(detailScript, DEFAULT_HEADLESS_POOL_ID)
                              }
                            >
                              {t("schedules.headlessBadge")}
                            </FilterChip>
                          )}
                          {compatibleDetailDevices.map((d) => (
                            <FilterChip
                              key={d.deviceId}
                              active={current.includes(d.deviceId)}
                              onClick={() => onTogglePatrolTarget(detailScript, d.deviceId)}
                            >
                              {d.name} · {formatPlatform(d.platform)}
                            </FilterChip>
                          ))}
                        </>
                      )}
                    </div>
                    <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                      {t("scripts.detail.patrolHint")}
                    </div>
                  </>
                );
              })()
            )}
          </div>

          <div>
            <div className="pl-between" style={{ marginBottom: 6 }}>
              <span className="pl-label">
                <span className="pl-row">
                  <History size={13} />{" "}
                  {t("scripts.detail.versionsHeader", {
                    count: detailScript.versions?.length ?? 1,
                  })}
                </span>
              </span>
              {(detailScript.versions?.filter((v) => !v.isActive).length ?? 0) > 0 && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => onRequestPruneVersions(detailScript)}
                >
                  <Trash2 size={12} /> {t("scripts.detail.pruneOldVersions")}
                </Button>
              )}
            </div>
            {detailScript.versions && detailScript.versions.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {detailScript.versions.map((v) => (
                  <div
                    key={v.version}
                    className="pl-between"
                    style={{ padding: 10, borderRadius: 8, background: "var(--bg-elevated)" }}
                  >
                    <div>
                      <strong className="mono">v{v.version}</strong>{" "}
                      {v.isActive && (
                        <Badge tone="success">{t("scripts.detail.activeVersion")}</Badge>
                      )}
                      <div className="muted mono" style={{ fontSize: 11 }}>
                        {formatInstalledAt(v.installedAt, locale)
                          ? `${formatInstalledAt(v.installedAt, locale)} · ${v.packageSha256.slice(0, 16)}…`
                          : `${v.packageSha256.slice(0, 16)}…`}
                      </div>
                    </div>
                    {!v.isActive && (
                      <div className="pl-row" style={{ gap: 6 }}>
                        <Button
                          size="sm"
                          disabled={rollingBackKey !== null}
                          onClick={() => onRollback(detailScript, v.version)}
                        >
                          <RotateCcw size={12} />{" "}
                          {rollingBackKey === `${detailScript.scriptId}:${v.version}`
                            ? t("common.processing")
                            : t("scripts.detail.switchVersion")}
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          iconOnly
                          aria-label={t("scripts.detail.deleteVersionAria", {
                            version: v.version,
                          })}
                          onClick={() =>
                            onRequestDeleteVersion({
                              scriptId: detailScript.scriptId,
                              scriptName: detailScript.name,
                              version: v.version,
                            })
                          }
                        >
                          <Trash2 size={12} />
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="muted" style={{ fontSize: 12.5 }}>
                {t("scripts.detail.noVersionHistory")}
              </div>
            )}
          </div>

          <div
            className="pl-row"
            style={{
              paddingTop: 10,
              borderTop: "1px solid var(--border-subtle)",
              justifyContent: "space-between",
            }}
          >
            <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
              <Button size="sm" onClick={() => onEditSource(detailScript)}>
                <FileCode2 size={12} /> {t("scripts.detail.editSource")}
              </Button>
              <Button
                size="sm"
                disabled={exportingScriptId === detailScript.scriptId}
                onClick={() => onExportZip(detailScript)}
              >
                <Download size={12} />{" "}
                {exportingScriptId === detailScript.scriptId
                  ? t("common.processing")
                  : t("scripts.detail.exportZip")}
              </Button>
            </div>
            <Button size="sm" variant="danger" onClick={() => onRequestDelete(detailScript)}>
              <Trash2 size={12} /> {t("scripts.detail.uninstall")}
            </Button>
          </div>
        </div>
      )}
    </Drawer>
  );
}
