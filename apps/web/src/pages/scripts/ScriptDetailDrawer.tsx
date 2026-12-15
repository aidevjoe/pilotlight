import { DEFAULT_HEADLESS_POOL_ID } from "@pilot/contracts";
import {
  Download,
  ExternalLink,
  FileCode2,
  History,
  RotateCcw,
  Shield,
  Smartphone,
  Trash2,
} from "lucide-react";
import { useMemo } from "react";
import { Badge, Button, Drawer, FilterChip, InternalIdMeta } from "../../components/ui/index.js";
import type { ScriptListItem } from "../../lib/api/client.js";
import type { FleetDeviceItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatPlatform } from "../../lib/labels.js";
import {
  buildPermissionOptions,
  formatInstalledAt,
  safeExternalUrl,
  summarizePlatforms,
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

  const permLookup = useMemo(() => {
    const map = new Map(buildPermissionOptions(t).map((opt) => [opt.id, opt]));
    return map;
  }, [t]);

  const permissions = detailScript
    ? (detailScript.permissions ?? detailScript.manifest.permissions)
    : [];

  const showPatrolTargets = Boolean(
    detailScript &&
      ((detailScript.targetDevices?.length ?? 0) > 0 ||
        detailScript.triggerMode === "cooldown" ||
        detailScript.triggerMode === "hybrid" ||
        (detailScript.entries ?? []).some((e) => {
          const m = e.triggerMode ?? detailScript.triggerMode;
          return m === "cooldown" || m === "hybrid";
        })),
  );

  return (
    <Drawer
      open={Boolean(detailScript)}
      title={t("scripts.detail.title", { name: detailScript?.name ?? "" })}
      subtitle={
        detailScript ? (
          <span className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
            <span className="mono">v{detailScript.version}</span>
            {detailScript.author && (
              <>
                <span>·</span>
                {safeExternalUrl(detailScript.authorUrl) ? (
                  <a
                    href={safeExternalUrl(detailScript.authorUrl) ?? undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="pl-script-ext-link"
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
                <span>·</span>
                <a
                  href={safeExternalUrl(detailScript.repository) ?? undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="pl-script-ext-link"
                >
                  {t("scripts.detail.viewSource")}
                  <ExternalLink size={11} aria-hidden="true" />
                </a>
              </>
            )}
          </span>
        ) : undefined
      }
      footer={
        detailScript ? (
          <div className="pl-between" style={{ width: "100%", gap: 8, flexWrap: "wrap" }}>
            <div className="pl-row" style={{ gap: 8, flexWrap: "wrap" }}>
              <Button size="sm" variant="primary" onClick={() => onEditSource(detailScript)}>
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
        ) : undefined
      }
      onClose={onClose}
    >
      {detailScript && (
        <div className="pl-drawer-stack">
          <InternalIdMeta
            id={detailScript.scriptId}
            label={t("scripts.detail.scriptId")}
            hint={t("scripts.detail.scriptIdHint")}
          />

          <div className="pl-drawer-kv-grid">
            <div className="pl-drawer-kv-cell">
              <div className="pl-drawer-kv-label">{t("scripts.detail.platformsLabel")}</div>
              <div className="pl-drawer-kv-val">
                {summarizePlatforms(detailScript.platforms, t("scripts.detail.allPlatforms"))}
              </div>
            </div>
            <div className="pl-drawer-kv-cell">
              <div className="pl-drawer-kv-label">{t("scripts.detail.versionAndAuthor")}</div>
              <div className="pl-drawer-kv-val">
                <span className="mono">v{detailScript.version}</span>
                {detailScript.author ? ` · ${detailScript.author}` : ""}
              </div>
            </div>
            {(detailScript.minPilotVersion ?? detailScript.manifest.minPilotVersion) && (
              <div className="pl-drawer-kv-cell pl-drawer-kv-cell--wide">
                <div className="pl-drawer-kv-label">{t("scripts.detail.minPilotVersionLabel")}</div>
                <div className="pl-drawer-kv-val">
                  <span className="mono">
                    Pilotlight ≥ v
                    {detailScript.minPilotVersion ?? detailScript.manifest.minPilotVersion}
                  </span>
                </div>
              </div>
            )}
          </div>

          {detailScript.description && (
            <section className="pl-drawer-section">
              <div className="pl-drawer-section-head">
                <strong>{t("scripts.detail.descriptionLabel")}</strong>
              </div>
              <div className="secondary" style={{ fontSize: 12.5, lineHeight: 1.55 }}>
                {detailScript.description}
              </div>
            </section>
          )}

          {/* 权限声明卡片 */}
          <section className="pl-drawer-section">
            <div className="pl-drawer-section-head">
              <span className="pl-row" style={{ gap: 6 }}>
                <Shield size={13} style={{ color: "var(--accent-primary)" }} aria-hidden="true" />
                <strong>{t("scripts.detail.permissions")}</strong>
              </span>
              <Badge tone="neutral">{permissions.length}</Badge>
            </div>
            {permissions.length === 0 ? (
              <div className="muted" style={{ fontSize: 12 }}>
                {t("scripts.detail.noPermissions")}
              </div>
            ) : (
              <div className="pl-script-perm-list">
                {permissions.map((p) => {
                  const meta = permLookup.get(p);
                  return (
                    <div key={p} className="pl-script-perm-row">
                      <div className="pl-between" style={{ gap: 6 }}>
                        <div className="pl-row" style={{ gap: 6, minWidth: 0, flexWrap: "wrap" }}>
                          <code className="mono pl-script-perm-id">{p}</code>
                          <span style={{ fontSize: 12, fontWeight: 600 }}>
                            {meta ? meta.label : t("scripts.detail.customPermission")}
                          </span>
                        </div>
                        {meta && <Badge tone={meta.riskTone}>{meta.riskLabel}</Badge>}
                      </div>
                      {meta && (
                        <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.45 }}>
                          {meta.desc}
                        </div>
                      )}
                      {(p === "env.read" || p === "env.status" || p === "env.write") &&
                        detailScript.allowedEnv &&
                        detailScript.allowedEnv.length > 0 && (
                          <div
                            className="pl-row"
                            style={{ gap: 4, flexWrap: "wrap", marginTop: 4 }}
                          >
                            {detailScript.allowedEnv.map((envName) => {
                              const isAccountEnv = detailScript.accountEnv === envName;
                              return (
                                <Badge key={envName} tone={isAccountEnv ? "amber" : "info"}>
                                  {isAccountEnv
                                    ? `${envName} · ${t("scripts.detail.accountEnvTag")}`
                                    : envName}
                                </Badge>
                              );
                            })}
                          </div>
                        )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 巡检目标绑定卡片（仅对含自动冷却模式的脚本或已绑定设备时显示） */}
          {showPatrolTargets && (
            <section className="pl-drawer-section">
              <div className="pl-drawer-section-head">
                <span className="pl-row" style={{ gap: 6 }}>
                  <Smartphone
                    size={13}
                    style={{ color: "var(--accent-primary)" }}
                    aria-hidden="true"
                  />
                  <strong>{t("scripts.detail.patrolDevices")}</strong>
                </span>
              </div>
              {(() => {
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
                              title={`${d.name} · ${formatPlatform(d.platform)}`}
                              onClick={() => onTogglePatrolTarget(detailScript, d.deviceId)}
                            >
                              {d.name}
                            </FilterChip>
                          ))}
                        </>
                      )}
                    </div>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {t("scripts.detail.patrolHint")}
                    </div>
                  </>
                );
              })()}
            </section>
          )}

          {/* 版本历史卡片 */}
          <section className="pl-drawer-section">
            <div className="pl-drawer-section-head">
              <span className="pl-row" style={{ gap: 6 }}>
                <History size={13} style={{ color: "var(--accent-primary)" }} aria-hidden="true" />
                <strong>
                  {t("scripts.detail.versionsHeader", {
                    count: detailScript.versions?.length ?? 1,
                  })}
                </strong>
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
              <div className="pl-version-list">
                {detailScript.versions.map((v) => {
                  const installedText = formatInstalledAt(v.installedAt, locale);
                  return (
                    <div
                      key={v.version}
                      className="pl-version-row"
                      data-active={v.isActive ? "true" : undefined}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div className="pl-row" style={{ gap: 6 }}>
                          <strong className="mono" style={{ fontSize: 12.5 }}>
                            v{v.version}
                          </strong>
                          {v.isActive && (
                            <Badge tone="success">{t("scripts.detail.activeVersion")}</Badge>
                          )}
                        </div>
                        <div className="muted mono" style={{ fontSize: 11, marginTop: 2 }}>
                          {installedText
                            ? `${installedText} · ${v.packageSha256.slice(0, 16)}…`
                            : `${v.packageSha256.slice(0, 16)}…`}
                        </div>
                      </div>
                      {!v.isActive && (
                        <div className="pl-row" style={{ gap: 6, flexShrink: 0 }}>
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
                  );
                })}
              </div>
            ) : (
              <div className="muted" style={{ fontSize: 12.5 }}>
                {t("scripts.detail.noVersionHistory")}
              </div>
            )}
          </section>
        </div>
      )}
    </Drawer>
  );
}
