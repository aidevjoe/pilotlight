import { useId } from "react";
import { useI18n } from "../../../lib/i18n/index.js";
import { Badge, Button, Checkbox, CollapsibleSection } from "../../ui/index.js";
import { DEVICE_ONLY_PERMISSIONS, type PermissionOptionItem } from "./helpers.js";

export interface EditorPermissionsTabProps {
  isHeadlessOnly: boolean;
  isHeadlessMode?: boolean;
  permissions: string[];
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
  onPermissionsChange,
  accountEnv,
  onAccountEnvChange,
  allowedEnvText,
  onAllowedEnvTextChange,
  permissionOptions,
}: EditorPermissionsTabProps) {
  const { t } = useI18n();
  const permIdPrefix = useId();
  const headlessContext = isHeadlessOnly || Boolean(isHeadlessMode);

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
    const checkboxId = `${permIdPrefix}-${perm.id}`;
    return (
      <label
        key={perm.id}
        htmlFor={checkboxId}
        className="pl-perm-card"
        data-checked={checked || undefined}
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
      <section className="pl-editor-meta-section">
        <div className="pl-between">
          <div className="pl-editor-meta-section-title">
            {t("scripts.editor.fieldPermissions", { count: permissions.length })}
          </div>
          <div className="pl-row pl-gap-1-5">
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
                  onClick={() =>
                    onPermissionsChange(["http.outbound", "kv.rw", "env.read", "notify.send"])
                  }
                >
                  {t("scripts.editor.presetHeadless")}
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="default"
                onClick={() =>
                  onPermissionsChange(["http.outbound", "kv.rw", "env.read", "notify.send"])
                }
              >
                {t("scripts.editor.presetHeadlessApply")}
              </Button>
            )}
          </div>
        </div>
        <div className="pl-grid pl-grid-2 pl-gap-2">
          {primaryPermissions.map((perm) => renderPermissionCard(perm))}
        </div>
        {(permissions.includes("env.read") ||
          permissions.includes("env.status") ||
          permissions.includes("env.write")) && (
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
            </div>
            <div className="pl-grid pl-grid-2 pl-gap-2-5">
              <label className="pl-field">
                <span className="pl-label">{t("scripts.editor.fieldAccountEnv")}</span>
                <input
                  className="pl-input mono"
                  value={accountEnv}
                  onChange={(e) => onAccountEnvChange(e.target.value)}
                  placeholder={t("scripts.editor.fieldAccountEnvPlaceholder")}
                />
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
  );
}
