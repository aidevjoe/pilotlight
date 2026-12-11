import type { ScriptPlatformItem, ScriptTriggerModeItem } from "../../../lib/api/client.js";
import { useI18n } from "../../../lib/i18n/index.js";
import { formatPlatform } from "../../../lib/labels.js";
import { Badge, Button } from "../../ui/index.js";
import { DEVICE_ONLY_PERMISSIONS, type PermissionOptionItem } from "./helpers.js";

export interface EditorMetaTabProps {
  editingExisting: boolean;
  isHeadlessOnly: boolean;
  scriptId: string;
  onScriptIdChange: (v: string) => void;
  scriptName: string;
  onScriptNameChange: (v: string) => void;
  scriptLang: "ts" | "js";
  onScriptLangChange: (lang: "ts" | "js") => void;
  version: string;
  onVersionChange: (v: string) => void;
  onBumpVersion: () => void;
  timeoutMs: string;
  onTimeoutMsChange: (v: string) => void;
  triggerMode: ScriptTriggerModeItem;
  onTriggerModeChange: (v: ScriptTriggerModeItem) => void;
  author: string;
  onAuthorChange: (v: string) => void;
  authorUrl: string;
  onAuthorUrlChange: (v: string) => void;
  repository: string;
  onRepositoryChange: (v: string) => void;
  targetAppName: string;
  onTargetAppNameChange: (v: string) => void;
  targetAppPkg: string;
  onTargetAppPkgChange: (v: string) => void;
  targetAppIosBundleId: string;
  onTargetAppIosBundleIdChange: (v: string) => void;
  description: string;
  onDescriptionChange: (v: string) => void;
  platforms: ScriptPlatformItem[];
  onPlatformsChange: (next: ScriptPlatformItem[]) => void;
  permissions: string[];
  onPermissionsChange: (next: string[]) => void;
  permissionOptions: ReadonlyArray<PermissionOptionItem>;
}

export function EditorMetaTab({
  editingExisting,
  isHeadlessOnly,
  scriptId,
  onScriptIdChange,
  scriptName,
  onScriptNameChange,
  scriptLang,
  onScriptLangChange,
  version,
  onVersionChange,
  onBumpVersion,
  timeoutMs,
  onTimeoutMsChange,
  triggerMode,
  onTriggerModeChange,
  author,
  onAuthorChange,
  authorUrl,
  onAuthorUrlChange,
  repository,
  onRepositoryChange,
  targetAppName,
  onTargetAppNameChange,
  targetAppPkg,
  onTargetAppPkgChange,
  targetAppIosBundleId,
  onTargetAppIosBundleIdChange,
  description,
  onDescriptionChange,
  platforms,
  onPlatformsChange,
  permissions,
  onPermissionsChange,
  permissionOptions,
}: EditorMetaTabProps) {
  const { t } = useI18n();

  return (
    <div className="pl-editor-scroll-pane">
      <div className="pl-grid pl-grid-2">
        <label className="pl-field">
          <span className="pl-label">
            {t("scripts.editor.fieldScriptId")}
            {editingExisting ? t("scripts.editor.fieldScriptIdLocked") : ""}
          </span>
          <input
            className="pl-input mono"
            value={scriptId}
            readOnly={editingExisting}
            style={editingExisting ? { opacity: 0.72, cursor: "not-allowed" } : undefined}
            onChange={(e) => {
              if (!editingExisting) onScriptIdChange(e.target.value);
            }}
          />
        </label>
        <label className="pl-field">
          <span className="pl-label">{t("scripts.editor.fieldDisplayName")}</span>
          <input
            className="pl-input"
            value={scriptName}
            onChange={(e) => onScriptNameChange(e.target.value)}
          />
        </label>
        <label className="pl-field">
          <span className="pl-label">{t("scripts.editor.fieldLanguage")}</span>
          <select
            className="pl-select"
            value={scriptLang}
            onChange={(e) => onScriptLangChange(e.target.value === "js" ? "js" : "ts")}
          >
            <option value="ts">TypeScript (index.ts)</option>
            <option value="js">JavaScript (index.js)</option>
          </select>
        </label>
        <label className="pl-field">
          <span className="pl-label">{t("scripts.editor.fieldVersion")}</span>
          <div className="pl-row" style={{ gap: 6, flexWrap: "nowrap" }}>
            <input
              className="pl-input mono"
              style={{ flex: 1, minWidth: 0 }}
              value={version}
              onChange={(e) => onVersionChange(e.target.value)}
            />
            <Button size="sm" title={t("scripts.editor.bumpVersionTitle")} onClick={onBumpVersion}>
              +0.0.1
            </Button>
          </div>
        </label>
        <label className="pl-field">
          <span className="pl-label">{t("scripts.editor.fieldTimeout")}</span>
          <input
            type="number"
            min={1000}
            max={3600000}
            step={1000}
            className="pl-input mono"
            value={timeoutMs}
            onChange={(e) => onTimeoutMsChange(e.target.value)}
          />
        </label>
        <label className="pl-field">
          <span className="pl-label">{t("scripts.editor.fieldTriggerMode")}</span>
          <select
            className="pl-select"
            value={triggerMode}
            onChange={(e) => onTriggerModeChange(e.target.value as ScriptTriggerModeItem)}
          >
            <option value="manual">{t("scripts.editor.triggerManual")}</option>
            <option value="queue">{t("scripts.editor.triggerQueue")}</option>
            <option value="cooldown">{t("scripts.editor.triggerCooldown")}</option>
            <option value="hybrid">{t("scripts.editor.triggerHybrid")}</option>
          </select>
        </label>
        <label className="pl-field">
          <span className="pl-label">{t("scripts.editor.fieldAuthor")}</span>
          <input
            className="pl-input mono"
            placeholder={t("scripts.editor.placeholderAuthor")}
            value={author}
            onChange={(e) => onAuthorChange(e.target.value)}
          />
        </label>
        <label className="pl-field">
          <span className="pl-label">{t("scripts.editor.fieldAuthorUrl")}</span>
          <input
            type="url"
            className="pl-input mono"
            placeholder="https://example.com/author"
            value={authorUrl}
            onChange={(e) => onAuthorUrlChange(e.target.value)}
          />
        </label>
        <label className="pl-field">
          <span className="pl-label">{t("scripts.editor.fieldRepository")}</span>
          <input
            type="url"
            className="pl-input mono"
            placeholder="https://example.com/repo"
            value={repository}
            onChange={(e) => onRepositoryChange(e.target.value)}
          />
        </label>
        <label className="pl-field">
          <span className="pl-label">{t("scripts.editor.fieldTargetApp")}</span>
          <input
            className="pl-input"
            placeholder={t("scripts.editor.placeholderTargetApp")}
            value={targetAppName}
            onChange={(e) => onTargetAppNameChange(e.target.value)}
          />
        </label>
        {!isHeadlessOnly && (
          <>
            <label className="pl-field">
              <span className="pl-label">{t("scripts.editor.fieldAndroidPkg")}</span>
              <input
                className="pl-input mono"
                placeholder={t("scripts.editor.placeholderAndroidPkg")}
                value={targetAppPkg}
                onChange={(e) => onTargetAppPkgChange(e.target.value)}
              />
            </label>
            <label className="pl-field">
              <span className="pl-label">{t("scripts.editor.fieldIosBundleId")}</span>
              <input
                className="pl-input mono"
                placeholder={t("scripts.editor.placeholderIosBundleId")}
                value={targetAppIosBundleId}
                onChange={(e) => onTargetAppIosBundleIdChange(e.target.value)}
              />
            </label>
          </>
        )}
      </div>

      <label className="pl-field">
        <span className="pl-label">{t("scripts.editor.fieldDescription")}</span>
        <input
          className="pl-input"
          placeholder={t("scripts.editor.placeholderDescription")}
          value={description}
          onChange={(e) => onDescriptionChange(e.target.value)}
        />
      </label>

      <div className="pl-field">
        <span className="pl-label">{t("scripts.editor.fieldPlatforms")}</span>
        <div className="pl-row">
          {(["android", "ios", "headless"] as const).map((plat) => (
            <label key={plat} className="pl-row" style={{ cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={platforms.includes(plat)}
                onChange={(e) =>
                  onPlatformsChange(
                    e.target.checked ? [...platforms, plat] : platforms.filter((x) => x !== plat),
                  )
                }
              />
              <span>{formatPlatform(plat)}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="pl-field">
        <div className="pl-between">
          <span className="pl-label">
            {t("scripts.editor.fieldPermissions", { count: permissions.length })}
          </span>
          <div className="pl-row" style={{ gap: 6 }}>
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
          </div>
        </div>
        <div className="pl-grid pl-grid-2" style={{ gap: 8 }}>
          {permissionOptions.map((perm) => {
            const checked = permissions.includes(perm.id);
            const isDeviceOnlyPerm = isHeadlessOnly && DEVICE_ONLY_PERMISSIONS.has(perm.id);
            return (
              <label
                key={perm.id}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 8,
                  padding: "8px 10px",
                  borderRadius: 8,
                  border: checked
                    ? "1px solid var(--accent-primary)"
                    : "1px solid var(--border-subtle)",
                  background: checked ? "var(--accent-soft)" : "var(--bg-elevated)",
                  opacity: isDeviceOnlyPerm && !checked ? 0.58 : 1,
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  style={{ marginTop: 3 }}
                  onChange={(e) =>
                    onPermissionsChange(
                      e.target.checked
                        ? [...new Set([...permissions, perm.id])]
                        : permissions.filter((p) => p !== perm.id),
                    )
                  }
                />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="pl-row" style={{ gap: 6, flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 12.5 }}>{perm.label}</strong>
                    <Badge tone={perm.riskTone}>{perm.riskLabel}</Badge>
                    {isDeviceOnlyPerm && (
                      <Badge tone="neutral">{t("scripts.editor.permDeviceOnly")}</Badge>
                    )}
                  </div>
                  <div className="muted mono" style={{ fontSize: 11 }}>
                    {perm.id}
                  </div>
                  <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                    {perm.desc}
                  </div>
                </div>
              </label>
            );
          })}
        </div>
      </div>
    </div>
  );
}
