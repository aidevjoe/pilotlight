import { Check, Sparkles } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { api } from "../../../lib/api/client.js";
import { useI18n } from "../../../lib/i18n/index.js";
import { Badge, Button, Checkbox, CollapsibleSection } from "../../ui/index.js";
import { DEVICE_ONLY_PERMISSIONS, type PermissionOptionItem, parseEnvVarList } from "./helpers.js";

export interface EditorPermissionsTabProps {
  isHeadlessOnly: boolean;
  isHeadlessMode?: boolean;
  permissions: string[];
  detectedPermissions?: readonly string[];
  onPermissionsChange: (next: string[]) => void;
  accountEnv: string;
  onAccountEnvChange: (v: string) => void;
  allowedEnvText: string;
  onAllowedEnvTextChange: (v: string) => void;
  permissionOptions: ReadonlyArray<PermissionOptionItem>;
}

export function EditorPermissionsTab({
  isHeadlessOnly,
  isHeadlessMode,
  permissions,
  detectedPermissions = [],
  onPermissionsChange,
  accountEnv,
  onAccountEnvChange,
  allowedEnvText,
  onAllowedEnvTextChange,
  permissionOptions,
}: EditorPermissionsTabProps) {
  const { t } = useI18n();
  const permIdPrefix = useId();
  const accountEnvDatalistId = useId();
  const headlessContext = isHeadlessOnly || Boolean(isHeadlessMode);
  const hasEnvPermission =
    permissions.includes("env.read") ||
    permissions.includes("env.status") ||
    permissions.includes("env.write");

  const [knownEnvNames, setKnownEnvNames] = useState<string[]>([]);
  const [envLoaded, setEnvLoaded] = useState(false);

  useEffect(() => {
    if (!hasEnvPermission || envLoaded) return;
    let cancelled = false;
    void api
      .listEnvVars()
      .then((res) => {
        if (cancelled) return;
        const names = Array.from(new Set((res.items ?? []).map((item) => item.name))).sort();
        setKnownEnvNames(names);
        setEnvLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setEnvLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [envLoaded, hasEnvPermission]);

  const detectedSet = useMemo(() => new Set(detectedPermissions), [detectedPermissions]);
  const missingDetected = useMemo(
    () => detectedPermissions.filter((p) => !permissions.includes(p)),
    [detectedPermissions, permissions],
  );
  const unusedChecked = useMemo(
    () => (detectedPermissions.length > 0 ? permissions.filter((p) => !detectedSet.has(p)) : []),
    [detectedPermissions.length, detectedSet, permissions],
  );

  const allowedEnvList = useMemo(() => parseEnvVarList(allowedEnvText), [allowedEnvText]);
  const allowedEnvSet = useMemo(() => new Set(allowedEnvList), [allowedEnvList]);
  const cleanAccountEnv = accountEnv.trim();

  const handleToggleAllowedEnvName = (envName: string) => {
    if (envName === cleanAccountEnv) return;
    const next = allowedEnvSet.has(envName)
      ? allowedEnvList.filter((name) => name !== envName)
      : [...allowedEnvList, envName];
    onAllowedEnvTextChange(next.join(", "));
  };

  const primaryPermissions = headlessContext
    ? [
        ...permissionOptions.filter((perm) => !DEVICE_ONLY_PERMISSIONS.has(perm.id)),
        ...permissionOptions.filter(
          (perm) => DEVICE_ONLY_PERMISSIONS.has(perm.id) && permissions.includes(perm.id),
        ),
      ]
    : [...permissionOptions];

  const collapsedDevicePermissions =
    !isHeadlessMode && isHeadlessOnly
      ? permissionOptions.filter(
          (perm) => DEVICE_ONLY_PERMISSIONS.has(perm.id) && !permissions.includes(perm.id),
        )
      : [];

  const renderPermissionCard = (perm: PermissionOptionItem) => {
    const checked = permissions.includes(perm.id);
    const isDeviceOnlyPerm = headlessContext && DEVICE_ONLY_PERMISSIONS.has(perm.id);
    const isDetectedMissing = detectedSet.has(perm.id) && !checked;
    const isUnused = detectedPermissions.length > 0 && checked && !detectedSet.has(perm.id);
    const checkboxId = `${permIdPrefix}-${perm.id}`;
    return (
      <label
        key={perm.id}
        htmlFor={checkboxId}
        className="pl-perm-card"
        data-checked={checked || undefined}
        data-missing={isDetectedMissing ? "true" : undefined}
        data-muted={isDeviceOnlyPerm && !checked ? "true" : undefined}
      >
        <Checkbox
          id={checkboxId}
          checked={checked}
          style={{ marginTop: 2 }}
          onChange={(e) =>
            onPermissionsChange(
              e.target.checked
                ? [...new Set([...permissions, perm.id])]
                : permissions.filter((p) => p !== perm.id),
            )
          }
        />
        <div className="pl-min-w-0 pl-flex-1">
          <div className="pl-row pl-gap-1-5 pl-flex-wrap">
            <strong className="pl-text-sm">{perm.label}</strong>
            <Badge tone={perm.riskTone}>{perm.riskLabel}</Badge>
            {isDetectedMissing && (
              <Badge tone="warn">{t("scripts.editor.permDetectedMissingBadge")}</Badge>
            )}
            {isUnused && <Badge tone="neutral">{t("scripts.editor.permUnusedBadge")}</Badge>}
            {isDeviceOnlyPerm && (
              <Badge tone={checked ? "warn" : "neutral"}>
                {t("scripts.editor.permDeviceOnly")}
              </Badge>
            )}
          </div>
          <div className="muted mono pl-text-2xs">{perm.id}</div>
          <div className="muted pl-text-xs pl-mt-0-5">{perm.desc}</div>
        </div>
      </label>
    );
  };

  return (
    <div className="pl-editor-scroll-pane">
      <div className="pl-editor-centered-pane">
        <section className="pl-editor-meta-section">
          <div className="pl-between pl-flex-wrap pl-gap-2">
            <div className="pl-editor-meta-section-title">
              {t("scripts.editor.fieldPermissions", { count: permissions.length })}
            </div>
            <div className="pl-row pl-gap-1-5 pl-flex-wrap">
              {!headlessContext ? (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => onPermissionsChange(["device.read", "ocr.read"])}
                  >
                    {t("scripts.editor.presetReadonly")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      onPermissionsChange(["device.read", "ocr.read", "device.input", "kv.rw"])
                    }
                  >
                    {t("scripts.editor.presetStandard")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => onPermissionsChange(["http.outbound", "kv.rw", "notify.send"])}
                  >
                    {t("scripts.editor.presetHeadless")}
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="default"
                  onClick={() => onPermissionsChange(["http.outbound", "kv.rw", "notify.send"])}
                >
                  {t("scripts.editor.presetHeadlessApply")}
                </Button>
              )}
            </div>
          </div>

          {(missingDetected.length > 0 || unusedChecked.length > 0) && (
            <div className="pl-editor-perm-sync-banner">
              <div className="pl-row pl-gap-2 pl-min-w-0 pl-flex-1 pl-flex-wrap">
                <Sparkles size={14} className="pl-shrink-0" />
                <span className="pl-text-xs">
                  {missingDetected.length > 0 && unusedChecked.length > 0
                    ? t("scripts.editor.permSyncBothSummary", {
                        missing: missingDetected.length,
                        unused: unusedChecked.length,
                      })
                    : missingDetected.length > 0
                      ? t("scripts.editor.permSyncMissingSummary", {
                          count: missingDetected.length,
                        })
                      : t("scripts.editor.permSyncUnusedSummary", {
                          count: unusedChecked.length,
                        })}
                </span>
              </div>
              <div className="pl-row pl-gap-1-5 pl-shrink-0">
                {missingDetected.length > 0 && (
                  <Button
                    size="sm"
                    className="pl-btn-accent-soft"
                    onClick={() =>
                      onPermissionsChange([...new Set([...permissions, ...missingDetected])])
                    }
                  >
                    {t("scripts.editor.permSyncAddMissing", { count: missingDetected.length })}
                  </Button>
                )}
                {detectedPermissions.length > 0 && unusedChecked.length > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => onPermissionsChange([...detectedPermissions])}
                  >
                    {t("scripts.editor.permSyncExact")}
                  </Button>
                )}
              </div>
            </div>
          )}

          <div className="pl-grid pl-grid-2 pl-gap-2">
            {primaryPermissions.map((perm) => renderPermissionCard(perm))}
          </div>
          {hasEnvPermission && (
            <div
              className="pl-card pl-stack"
              style={{
                marginTop: 4,
                padding: "12px 14px",
                gap: 10,
                background: "var(--bg-elevated)",
              }}
            >
              <div>
                <strong className="pl-text-sm">{t("scripts.editor.envAllowlistTitle")}</strong>
                <p className="muted" style={{ fontSize: "var(--text-xs)", margin: "2px 0 0" }}>
                  {t("scripts.editor.envAllowlistHint")}
                </p>
                {!cleanAccountEnv && !allowedEnvText.trim() && (
                  <p
                    className="pl-text-warn"
                    style={{ fontSize: "var(--text-xs)", margin: "4px 0 0" }}
                  >
                    {t("scripts.editor.envAllowlistRequiredWarn")}
                  </p>
                )}
              </div>
              <div className="pl-grid pl-grid-2 pl-gap-2-5">
                <label className="pl-field">
                  <span className="pl-label">{t("scripts.editor.fieldAccountEnv")}</span>
                  <input
                    className="pl-input mono"
                    list={knownEnvNames.length > 0 ? accountEnvDatalistId : undefined}
                    value={accountEnv}
                    onChange={(e) => onAccountEnvChange(e.target.value)}
                    placeholder={t("scripts.editor.fieldAccountEnvPlaceholder")}
                  />
                  {knownEnvNames.length > 0 && (
                    <datalist id={accountEnvDatalistId}>
                      {knownEnvNames.map((name) => (
                        <option key={name} value={name} />
                      ))}
                    </datalist>
                  )}
                </label>
                <label className="pl-field">
                  <span className="pl-label">{t("scripts.editor.fieldAllowedEnv")}</span>
                  <input
                    className="pl-input mono"
                    value={allowedEnvText}
                    onChange={(e) => onAllowedEnvTextChange(e.target.value)}
                    placeholder={t("scripts.editor.fieldAllowedEnvPlaceholder")}
                  />
                </label>
              </div>
              {knownEnvNames.length > 0 && (
                <div className="pl-flex-col pl-gap-1">
                  <span className="muted pl-text-2xs">{t("scripts.editor.envQuickPickLabel")}</span>
                  <div className="pl-row pl-gap-1-5 pl-flex-wrap">
                    {knownEnvNames.map((name) => {
                      const isAccount = name === cleanAccountEnv;
                      const isAllowed = isAccount || allowedEnvSet.has(name);
                      return (
                        <button
                          key={name}
                          type="button"
                          className="pl-editor-env-chip mono"
                          data-active={isAllowed || undefined}
                          disabled={isAccount}
                          title={
                            isAccount
                              ? t("scripts.editor.envQuickPickAccountHint")
                              : isAllowed
                                ? t("scripts.editor.envQuickPickRemove")
                                : t("scripts.editor.envQuickPickAdd")
                          }
                          onClick={() => handleToggleAllowedEnvName(name)}
                        >
                          {isAllowed && <Check size={10} aria-hidden="true" />}
                          <span>{name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
          {collapsedDevicePermissions.length > 0 && (
            <div className="pl-mt-1">
              <CollapsibleSection
                title={t("scripts.editor.permDeviceOnlyGroupTitle", {
                  count: collapsedDevicePermissions.length,
                })}
                subtitle={t("scripts.editor.permDeviceOnlyGroupSubtitle")}
                defaultOpen={false}
              >
                <div className="pl-grid pl-grid-2 pl-gap-2">
                  {collapsedDevicePermissions.map((perm) => renderPermissionCard(perm))}
                </div>
              </CollapsibleSection>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
