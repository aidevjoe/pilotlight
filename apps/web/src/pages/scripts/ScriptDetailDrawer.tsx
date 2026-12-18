import { DEFAULT_HEADLESS_POOL_ID } from "@pilot/contracts";
import {
  ArrowUpCircle,
  BellOff,
  Database,
  Download,
  ExternalLink,
  FileCode2,
  History,
  Link2,
  RotateCcw,
  Shield,
  Smartphone,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Badge, Button, Drawer, FilterChip, InternalIdMeta } from "../../components/ui/index.js";
import type {
  ScriptEnvBindingItem,
  ScriptEnvSlotItem,
  ScriptListItem,
} from "../../lib/api/client.js";
import type { EnvVarItem, FleetDeviceItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { formatPlatform } from "../../lib/labels.js";
import type { ScriptUpdateItem } from "../../lib/store.js";
import {
  buildPermissionOptions,
  formatInstalledAt,
  hasCooldownTrigger,
  safeExternalUrl,
  summarizePlatforms,
  supportsDevicePlatform,
  supportsHeadless,
} from "./helpers.js";
import { ScriptKvDrawer } from "./ScriptKvDrawer.js";

export interface ScriptDetailDrawerProps {
  script: ScriptListItem | null;
  devices: FleetDeviceItem[];
  envVars?: EnvVarItem[];
  savingEnvBindings?: boolean;
  rollingBackKey: string | null;
  exportingScriptId: string | null;
  ignoredUpdate?: ScriptUpdateItem;
  upgradingScriptId?: string | null;
  onClose: () => void;
  onTogglePatrolTarget: (script: ScriptListItem, targetId: string) => void;
  onSaveEnvBindings?: (
    script: ScriptListItem,
    bindings: Record<string, ScriptEnvBindingItem | null>,
  ) => void;
  onNavigateEnvVars?: () => void;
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
  onRestoreIgnoredUpdate?: (scriptId: string, scriptName: string) => void;
  onRequestUpgrade?: (update: ScriptUpdateItem) => void;
}

export function ScriptDetailDrawer({
  script: detailScript,
  devices,
  envVars = [],
  savingEnvBindings = false,
  rollingBackKey,
  exportingScriptId,
  ignoredUpdate,
  upgradingScriptId = null,
  onClose,
  onTogglePatrolTarget,
  onSaveEnvBindings,
  onNavigateEnvVars,
  onRollback,
  onRequestDeleteVersion,
  onRequestPruneVersions,
  onEditSource,
  onExportZip,
  onRequestDelete,
  onRestoreIgnoredUpdate,
  onRequestUpgrade,
}: ScriptDetailDrawerProps) {
  const { t, locale } = useI18n();
  const [kvDrawerOpen, setKvDrawerOpen] = useState(false);

  useEffect(() => {
    if (!detailScript) {
      setKvDrawerOpen(false);
    }
  }, [detailScript]);

  const permLookup = useMemo(() => {
    const map = new Map(buildPermissionOptions(t).map((opt) => [opt.id, opt]));
    return map;
  }, [t]);

  const permissions = detailScript
    ? (detailScript.permissions ?? detailScript.manifest.permissions)
    : [];

  const envSlots = useMemo<ScriptEnvSlotItem[]>(() => {
    if (!detailScript) return [];
    if (detailScript.envSlots && detailScript.envSlots.length > 0) {
      return detailScript.envSlots;
    }
    const names = new Set<string>(detailScript.allowedEnv ?? []);
    if (detailScript.accountEnv) names.add(detailScript.accountEnv);
    return Array.from(names).map((slotName) => ({
      slotName,
      isAccountEnv: detailScript.accountEnv === slotName,
      status: "missing" as const,
      targetName: slotName,
      matchCount: 0,
    }));
  }, [detailScript]);

  const envVarNameGroups = useMemo(() => {
    const map = new Map<string, { name: string; enabledCount: number; totalCount: number }>();
    for (const ev of envVars) {
      const cur = map.get(ev.name);
      if (cur) {
        cur.totalCount += 1;
        if (ev.enabled) cur.enabledCount += 1;
      } else {
        map.set(ev.name, {
          name: ev.name,
          enabledCount: ev.enabled ? 1 : 0,
          totalCount: 1,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [envVars]);

  const envVarById = useMemo(() => new Map(envVars.map((ev) => [ev.id, ev])), [envVars]);

  const showPatrolTargets = Boolean(
    detailScript &&
      ((detailScript.targetDevices?.length ?? 0) > 0 || hasCooldownTrigger(detailScript)),
  );

  return (
    <>
      <Drawer
        open={Boolean(detailScript)}
        title={t("scripts.detail.title", { name: detailScript?.name ?? "" })}
        subtitle={
          detailScript ? (
            <span className="pl-row pl-gap-1-5 pl-flex-wrap">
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
            <div className="pl-between pl-w-full pl-gap-2 pl-flex-wrap">
              <div className="pl-row pl-gap-2 pl-flex-wrap">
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

            {ignoredUpdate && (
              <section className="pl-drawer-section">
                <div className="pl-drawer-section-head">
                  <span className="pl-row pl-gap-1-5">
                    <BellOff size={13} style={{ color: "var(--text-muted)" }} aria-hidden="true" />
                    <strong>
                      {t("scripts.detail.ignoredUpdateTitle", {
                        version: ignoredUpdate.latestVersion,
                      })}
                    </strong>
                  </span>
                  <Badge tone="neutral">v{ignoredUpdate.latestVersion}</Badge>
                </div>
                <div className="muted pl-text-xs" style={{ lineHeight: 1.5 }}>
                  {t("scripts.detail.ignoredUpdateDesc", {
                    source: ignoredUpdate.sourceName,
                    version: ignoredUpdate.latestVersion,
                  })}
                </div>
                <div className="pl-row pl-gap-2 pl-flex-wrap pl-mt-1">
                  {onRestoreIgnoredUpdate && (
                    <Button
                      size="sm"
                      onClick={() =>
                        onRestoreIgnoredUpdate(detailScript.scriptId, detailScript.name)
                      }
                    >
                      {t("scripts.detail.restoreUpdateReminder")}
                    </Button>
                  )}
                  {onRequestUpgrade && (
                    <Button
                      size="sm"
                      variant="primary"
                      loading={upgradingScriptId === detailScript.scriptId}
                      disabled={upgradingScriptId !== null}
                      onClick={() => onRequestUpgrade(ignoredUpdate)}
                    >
                      <ArrowUpCircle size={12} /> {t("scripts.detail.updateNow")}
                    </Button>
                  )}
                </div>
              </section>
            )}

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
                  <div className="pl-drawer-kv-label">
                    {t("scripts.detail.minPilotVersionLabel")}
                  </div>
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
                <div className="secondary" style={{ fontSize: "var(--text-sm)", lineHeight: 1.55 }}>
                  {detailScript.description}
                </div>
              </section>
            )}

            {/* 权限声明卡片 */}
            <section className="pl-drawer-section">
              <div className="pl-drawer-section-head">
                <span className="pl-row pl-gap-1-5">
                  <Shield size={13} style={{ color: "var(--accent-primary)" }} aria-hidden="true" />
                  <strong>{t("scripts.detail.permissions")}</strong>
                </span>
                <Badge tone="neutral">{permissions.length}</Badge>
              </div>
              {permissions.length === 0 ? (
                <div className="muted pl-text-xs">{t("scripts.detail.noPermissions")}</div>
              ) : (
                <div className="pl-script-perm-list">
                  {permissions.map((p) => {
                    const meta = permLookup.get(p);
                    return (
                      <div key={p} className="pl-script-perm-row">
                        <div className="pl-between pl-gap-1-5">
                          <div className="pl-row pl-gap-1-5 pl-min-w-0 pl-flex-wrap">
                            <code className="mono pl-script-perm-id">{p}</code>
                            <span className="pl-text-xs pl-font-semibold">
                              {meta ? meta.label : t("scripts.detail.customPermission")}
                            </span>
                          </div>
                          {meta && <Badge tone={meta.riskTone}>{meta.riskLabel}</Badge>}
                        </div>
                        {meta && (
                          <div
                            className="muted"
                            style={{ fontSize: "var(--text-xs)", lineHeight: 1.45 }}
                          >
                            {meta.desc}
                          </div>
                        )}
                        {(p === "env.read" || p === "env.status" || p === "env.write") &&
                          detailScript.allowedEnv &&
                          detailScript.allowedEnv.length > 0 && (
                            <div className="pl-row pl-gap-1 pl-flex-wrap pl-mt-1">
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

            {/* 环境变量槽位绑定卡片 */}
            {envSlots.length > 0 && (
              <section className="pl-drawer-section">
                <div className="pl-drawer-section-head">
                  <span className="pl-row pl-gap-1-5">
                    <Link2
                      size={13}
                      style={{ color: "var(--accent-primary)" }}
                      aria-hidden="true"
                    />
                    <strong>{t("scripts.detail.envBindingsTitle")}</strong>
                    <Badge
                      tone={
                        envSlots.some((s) => s.status === "broken")
                          ? "danger"
                          : envSlots.some((s) => s.status === "missing")
                            ? "warn"
                            : "neutral"
                      }
                    >
                      {envSlots.length}
                    </Badge>
                  </span>
                  {onNavigateEnvVars && (
                    <Button size="sm" variant="ghost" onClick={onNavigateEnvVars}>
                      {t("scripts.detail.envBindingsManageBtn")}
                    </Button>
                  )}
                </div>
                <div className="muted pl-text-xs" style={{ lineHeight: 1.5 }}>
                  {t("scripts.detail.envBindingsHint")}
                </div>
                <div className="pl-stack pl-stack-sm pl-mt-1">
                  {envSlots.map((slot) => {
                    const binding = detailScript.envBindings?.[slot.slotName];
                    const hasValidTargetId =
                      Boolean(binding?.targetEnvId) && envVarById.has(binding?.targetEnvId ?? "");
                    const hasValidTargetName =
                      Boolean(binding?.targetName) &&
                      !binding?.targetEnvId &&
                      envVarNameGroups.some((g) => g.name === binding?.targetName);
                    const selectValue = !binding
                      ? ""
                      : binding.targetEnvId
                        ? hasValidTargetId
                          ? `id:${binding.targetEnvId}`
                          : `broken:${slot.slotName}`
                        : hasValidTargetName
                          ? `name:${binding.targetName}`
                          : `broken:${slot.slotName}`;
                    const statusBadge =
                      slot.status === "matched" ? (
                        <Badge tone="success">
                          {t("scripts.detail.envBindingsStatusMatched", {
                            count: slot.matchCount,
                          })}
                        </Badge>
                      ) : slot.status === "bound" ? (
                        <Badge tone="info">
                          {slot.targetEnvId
                            ? t("scripts.detail.envBindingsStatusBoundEntry")
                            : t("scripts.detail.envBindingsStatusBoundName", {
                                count: slot.matchCount,
                              })}
                        </Badge>
                      ) : slot.status === "broken" ? (
                        <Badge tone="danger">{t("scripts.detail.envBindingsStatusBroken")}</Badge>
                      ) : (
                        <Badge tone="warn">{t("scripts.detail.envBindingsStatusMissing")}</Badge>
                      );

                    return (
                      <div key={slot.slotName} className="pl-script-perm-row" style={{ gap: 6 }}>
                        <div className="pl-between pl-gap-1-5 pl-flex-wrap">
                          <div className="pl-row pl-gap-1-5 pl-min-w-0 pl-flex-wrap">
                            <code className="mono pl-script-perm-id">{slot.slotName}</code>
                            {slot.isAccountEnv && (
                              <Badge tone="amber">{t("scripts.detail.accountEnvTag")}</Badge>
                            )}
                          </div>
                          {statusBadge}
                        </div>
                        <select
                          className="pl-input mono"
                          style={{ width: "100%", fontSize: "var(--text-xs)" }}
                          aria-label={t("scripts.detail.envBindingsSlotAria", {
                            slot: slot.slotName,
                          })}
                          disabled={savingEnvBindings || !onSaveEnvBindings}
                          value={selectValue}
                          onChange={(e) => {
                            if (!onSaveEnvBindings) return;
                            const val = e.target.value;
                            const nextBindings: Record<string, ScriptEnvBindingItem | null> = {
                              ...(detailScript.envBindings ?? {}),
                            };
                            if (!val) {
                              delete nextBindings[slot.slotName];
                            } else if (val.startsWith("name:")) {
                              nextBindings[slot.slotName] = {
                                targetName: val.slice("name:".length),
                              };
                            } else if (val.startsWith("id:")) {
                              const id = val.slice("id:".length);
                              const rec = envVarById.get(id);
                              if (!rec) return;
                              nextBindings[slot.slotName] = {
                                targetName: rec.name,
                                targetEnvId: rec.id,
                              };
                            } else {
                              return;
                            }
                            onSaveEnvBindings(detailScript, nextBindings);
                          }}
                        >
                          <option value="">
                            {t("scripts.detail.envBindingsDefault", { slot: slot.slotName })}
                          </option>
                          {selectValue.startsWith("broken:") && binding && (
                            <option value={selectValue} disabled>
                              {t("scripts.detail.envBindingsBrokenOption", {
                                target: binding.targetName,
                              })}
                            </option>
                          )}
                          {envVarNameGroups.length > 0 && (
                            <optgroup label={t("scripts.detail.envBindingsGroupByName")}>
                              {envVarNameGroups.map((g) => (
                                <option key={`name:${g.name}`} value={`name:${g.name}`}>
                                  {t("scripts.detail.envBindingsNameOption", {
                                    name: g.name,
                                    count: g.enabledCount,
                                  })}
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {envVars.length > 0 && (
                            <optgroup label={t("scripts.detail.envBindingsGroupByEntry")}>
                              {envVars.map((ev) => (
                                <option key={`id:${ev.id}`} value={`id:${ev.id}`}>
                                  {t("scripts.detail.envBindingsEntryOption", {
                                    name: ev.name,
                                    remark:
                                      ev.remark || t("scripts.detail.envBindingsEntryUnnamed"),
                                  })}
                                  {!ev.enabled
                                    ? t("scripts.detail.envBindingsEntryDisabledSuffix")
                                    : ""}
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                      </div>
                    );
                  })}
                </div>
                {envVars.length === 0 && (
                  <div className="muted pl-text-xs">{t("scripts.detail.envBindingsNoVars")}</div>
                )}
              </section>
            )}

            {/* 巡检目标绑定卡片（仅对含自动冷却模式的脚本或已绑定设备时显示） */}
            {showPatrolTargets && (
              <section className="pl-drawer-section">
                <div className="pl-drawer-section-head">
                  <span className="pl-row pl-gap-1-5">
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
                      <div className="pl-row pl-flex-wrap pl-gap-1-5">
                        {!canBindHeadless && compatibleDetailDevices.length === 0 ? (
                          <span className="muted pl-text-xs">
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
                      <div className="muted pl-text-xs">{t("scripts.detail.patrolHint")}</div>
                    </>
                  );
                })()}
              </section>
            )}

            {/* 脚本私有 KV 存储检查入口 */}
            <section className="pl-drawer-section">
              <div className="pl-drawer-section-head">
                <span className="pl-row pl-gap-1-5">
                  <Database
                    size={13}
                    style={{ color: "var(--accent-primary)" }}
                    aria-hidden="true"
                  />
                  <strong>{t("scripts.detail.kvTitle")}</strong>
                </span>
                <Button size="sm" onClick={() => setKvDrawerOpen(true)}>
                  <Database size={12} /> {t("scripts.detail.kvOpenBtn")}
                </Button>
              </div>
              <div className="muted pl-text-xs" style={{ lineHeight: 1.5 }}>
                {t("scripts.detail.kvHint")}
              </div>
            </section>

            {/* 版本历史卡片 */}
            <section className="pl-drawer-section">
              <div className="pl-drawer-section-head">
                <span className="pl-row pl-gap-1-5">
                  <History
                    size={13}
                    style={{ color: "var(--accent-primary)" }}
                    aria-hidden="true"
                  />
                  <strong>{t("scripts.detail.versionsHeader")}</strong>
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
                        <div className="pl-min-w-0">
                          <div className="pl-row pl-gap-1-5">
                            <strong className="mono pl-text-sm">v{v.version}</strong>
                            {v.isActive && (
                              <Badge tone="success">{t("scripts.detail.activeVersion")}</Badge>
                            )}
                          </div>
                          <div className="muted mono pl-text-2xs pl-mt-0-5">
                            {installedText
                              ? `${installedText} · ${v.packageSha256.slice(0, 16)}…`
                              : `${v.packageSha256.slice(0, 16)}…`}
                          </div>
                        </div>
                        {!v.isActive && (
                          <div className="pl-row pl-gap-1-5 pl-shrink-0">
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
                <div className="muted pl-text-sm">{t("scripts.detail.noVersionHistory")}</div>
              )}
            </section>
          </div>
        )}
      </Drawer>
      <ScriptKvDrawer
        script={detailScript}
        open={kvDrawerOpen}
        onClose={() => setKvDrawerOpen(false)}
      />
    </>
  );
}
