import { useEffect, useId, useRef } from "react";
import type { ScriptPlatformItem, ScriptTriggerModeItem } from "../../../lib/api/client.js";
import { useI18n } from "../../../lib/i18n/index.js";
import { formatPlatform } from "../../../lib/labels.js";
import { Badge, Button, Checkbox, CollapsibleSection, FilterChip } from "../../ui/index.js";
import type { EditorFieldError, MetaFieldName } from "./helpers.js";

const TIMEOUT_PRESETS = [
  { ms: "15000", label: "15s" },
  { ms: "30000", label: "30s" },
  { ms: "60000", label: "1m" },
  { ms: "300000", label: "5m" },
] as const;

export interface EditorMetaTabProps {
  editingExisting: boolean;
  isHeadlessOnly: boolean;
  isHeadlessMode?: boolean;
  scriptId: string;
  onScriptIdChange: (v: string) => void;
  scriptName: string;
  onScriptNameChange: (v: string) => void;
  scriptLang: "ts" | "js";
  onScriptLangChange: (lang: "ts" | "js") => void;
  version: string;
  onVersionChange: (v: string) => void;
  onBumpVersion: () => void;
  minPilotVersion: string;
  onMinPilotVersionChange: (v: string) => void;
  timeoutMs: string;
  onTimeoutMsChange: (v: string) => void;
  triggerMode: ScriptTriggerModeItem;
  onTriggerModeChange: (v: ScriptTriggerModeItem) => void;
  defaultInQueue: boolean;
  onDefaultInQueueChange: (v: boolean) => void;
  isSuite?: boolean;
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
  fieldError?: EditorFieldError | null;
  focusFieldSeq?: number;
}

export function EditorMetaTab({
  editingExisting,
  isHeadlessOnly,
  isHeadlessMode,
  scriptId,
  onScriptIdChange,
  scriptName,
  onScriptNameChange,
  scriptLang,
  onScriptLangChange,
  version,
  onVersionChange,
  onBumpVersion,
  minPilotVersion,
  onMinPilotVersionChange,
  timeoutMs,
  onTimeoutMsChange,
  triggerMode,
  onTriggerModeChange,
  defaultInQueue,
  onDefaultInQueueChange,
  isSuite,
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
  fieldError,
  focusFieldSeq = 0,
}: EditorMetaTabProps) {
  const { t } = useI18n();
  const defaultInQueueId = useId();
  const headlessContext = isHeadlessOnly || Boolean(isHeadlessMode);
  const hasLegacyDevicePlatform = platforms.some((p) => p !== "headless");
  const scriptIdRef = useRef<HTMLInputElement | null>(null);
  const versionRef = useRef<HTMLInputElement | null>(null);
  const minPilotVersionRef = useRef<HTMLInputElement | null>(null);
  const timeoutMsRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!fieldError || focusFieldSeq < 0) return;
    const focusTarget = () => {
      const targetMap: Record<MetaFieldName, HTMLInputElement | null> = {
        scriptId: scriptIdRef.current,
        version: versionRef.current,
        minPilotVersion: minPilotVersionRef.current,
        timeoutMs: timeoutMsRef.current,
      };
      const input = targetMap[fieldError.field];
      if (!input) return;
      input.scrollIntoView?.({ block: "center", behavior: "smooth" });
      input.focus();
    };
    if (fieldError.field === "minPilotVersion" && !minPilotVersionRef.current) {
      const raf = window.requestAnimationFrame(focusTarget);
      return () => window.cancelAnimationFrame(raf);
    }
    focusTarget();
    return undefined;
  }, [fieldError, focusFieldSeq]);

  const visiblePlatforms = isHeadlessMode
    ? (["android", "ios", "headless"] as const).filter(
        (plat) => plat === "headless" || platforms.includes(plat),
      )
    : (["android", "ios", "headless"] as const);

  const hasPublishingValues = Boolean(
    targetAppName.trim() ||
      targetAppPkg.trim() ||
      targetAppIosBundleId.trim() ||
      minPilotVersion.trim() ||
      authorUrl.trim() ||
      repository.trim() ||
      fieldError?.field === "minPilotVersion",
  );

  return (
    <div className="pl-editor-scroll-pane">
      <div className="pl-editor-centered-pane">
        <section className="pl-editor-meta-section">
          <div className="pl-editor-meta-section-title">{t("scripts.editor.metaSectionBasic")}</div>
          <div className="pl-grid pl-grid-2">
            <label className="pl-field">
              <span className="pl-label">
                {t("scripts.editor.fieldScriptId")}
                {editingExisting ? t("scripts.editor.fieldScriptIdLocked") : ""}
              </span>
              <input
                ref={scriptIdRef}
                className="pl-input mono"
                data-invalid={fieldError?.field === "scriptId" ? "true" : undefined}
                aria-invalid={fieldError?.field === "scriptId" || undefined}
                value={scriptId}
                readOnly={editingExisting}
                style={editingExisting ? { opacity: 0.72, cursor: "not-allowed" } : undefined}
                onChange={(e) => {
                  if (!editingExisting) onScriptIdChange(e.target.value);
                }}
              />
              {fieldError?.field === "scriptId" && (
                <span className="pl-editor-field-error">{fieldError.message}</span>
              )}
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
              <div className="pl-row pl-gap-1-5 pl-flex-nowrap">
                <input
                  ref={versionRef}
                  className="pl-input mono pl-flex-1 pl-min-w-0"
                  data-invalid={fieldError?.field === "version" ? "true" : undefined}
                  aria-invalid={fieldError?.field === "version" || undefined}
                  value={version}
                  onChange={(e) => onVersionChange(e.target.value)}
                />
                <Button
                  size="sm"
                  title={t("scripts.editor.bumpVersionTitle")}
                  onClick={onBumpVersion}
                >
                  +0.0.1
                </Button>
              </div>
              {fieldError?.field === "version" && (
                <span className="pl-editor-field-error">{fieldError.message}</span>
              )}
            </label>
            <label className="pl-field">
              <span className="pl-label">{t("scripts.editor.fieldTimeout")}</span>
              <input
                ref={timeoutMsRef}
                type="number"
                min={1000}
                max={3600000}
                step={1000}
                className="pl-input mono"
                data-invalid={fieldError?.field === "timeoutMs" ? "true" : undefined}
                aria-invalid={fieldError?.field === "timeoutMs" || undefined}
                value={timeoutMs}
                onChange={(e) => onTimeoutMsChange(e.target.value)}
              />
              {fieldError?.field === "timeoutMs" ? (
                <span className="pl-editor-field-error">{fieldError.message}</span>
              ) : (
                <div className="pl-row pl-gap-1 pl-flex-wrap">
                  {TIMEOUT_PRESETS.map((preset) => (
                    <button
                      key={preset.ms}
                      type="button"
                      className="pl-editor-preset-chip mono"
                      data-active={timeoutMs.trim() === preset.ms || undefined}
                      onClick={() => onTimeoutMsChange(preset.ms)}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              )}
            </label>
            <label className="pl-field">
              <span className="pl-label">{t("scripts.editor.fieldTriggerMode")}</span>
              <select
                className="pl-select"
                value={triggerMode}
                onChange={(e) => onTriggerModeChange(e.target.value as ScriptTriggerModeItem)}
              >
                <option value="standard">{t("scripts.editor.triggerStandard")}</option>
                <option value="cooldown">{t("scripts.editor.triggerCooldown")}</option>
              </select>
            </label>
          </div>

          {!isSuite && (
            <div className="pl-field">
              <label
                htmlFor={defaultInQueueId}
                className="pl-row pl-gap-2"
                style={{ cursor: "pointer" }}
              >
                <Checkbox
                  id={defaultInQueueId}
                  checked={defaultInQueue}
                  onChange={(e) => onDefaultInQueueChange(e.target.checked)}
                />
                <span className="pl-text-sm">{t("scripts.editor.fieldDefaultInQueue")}</span>
              </label>
              <span className="muted pl-text-xs">{t("scripts.editor.hintDefaultInQueue")}</span>
            </div>
          )}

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
            <span className="pl-label">
              {isHeadlessMode && !hasLegacyDevicePlatform
                ? t("scripts.editor.fieldPlatformsHeadless")
                : t("scripts.editor.fieldPlatforms")}
            </span>
            {isHeadlessMode && !hasLegacyDevicePlatform ? (
              <div className="pl-row pl-gap-2 pl-flex-wrap">
                <Badge tone="info">{formatPlatform("headless")}</Badge>
                <span className="muted pl-text-xs">
                  {t("scripts.editor.platformsHeadlessLockedHint")}
                </span>
              </div>
            ) : (
              <div className="pl-row pl-gap-1-5 pl-flex-wrap">
                {visiblePlatforms.map((plat) => {
                  const checked = platforms.includes(plat);
                  return (
                    <FilterChip
                      key={plat}
                      active={checked}
                      onClick={() =>
                        onPlatformsChange(
                          checked ? platforms.filter((x) => x !== plat) : [...platforms, plat],
                        )
                      }
                    >
                      {formatPlatform(plat)}
                    </FilterChip>
                  );
                })}
              </div>
            )}
            {isHeadlessMode && platforms.length > 0 && !platforms.includes("headless") && (
              <span className="muted pl-text-xs pl-text-warn">
                {t("scripts.editor.platformsHeadlessHint")}
              </span>
            )}
          </div>
        </section>

        <section className="pl-editor-meta-section">
          <CollapsibleSection
            title={t("scripts.editor.metaSectionPublishing")}
            subtitle={t("scripts.editor.metaSectionPublishingSubtitle")}
            defaultOpen={hasPublishingValues}
            forceOpen={fieldError?.field === "minPilotVersion"}
            forceOpenSeq={focusFieldSeq}
          >
            <div className="pl-grid pl-grid-2">
              <label className="pl-field">
                <span className="pl-label">
                  {headlessContext
                    ? t("scripts.editor.fieldTargetAppHeadless")
                    : t("scripts.editor.fieldTargetApp")}
                </span>
                <input
                  className="pl-input"
                  placeholder={
                    headlessContext
                      ? t("scripts.editor.placeholderTargetAppHeadless")
                      : t("scripts.editor.placeholderTargetApp")
                  }
                  value={targetAppName}
                  onChange={(e) => onTargetAppNameChange(e.target.value)}
                />
              </label>
              {!headlessContext && (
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
              <label className="pl-field">
                <span className="pl-label">{t("scripts.editor.fieldMinPilotVersion")}</span>
                <input
                  ref={minPilotVersionRef}
                  className="pl-input mono"
                  data-invalid={fieldError?.field === "minPilotVersion" ? "true" : undefined}
                  aria-invalid={fieldError?.field === "minPilotVersion" || undefined}
                  placeholder={t("scripts.editor.placeholderMinPilotVersion")}
                  value={minPilotVersion}
                  onChange={(e) => onMinPilotVersionChange(e.target.value)}
                />
                {fieldError?.field === "minPilotVersion" ? (
                  <span className="pl-editor-field-error">{fieldError.message}</span>
                ) : (
                  <span className="muted pl-text-xs">
                    {t("scripts.editor.hintMinPilotVersion")}
                  </span>
                )}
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
            </div>
          </CollapsibleSection>
        </section>
      </div>
    </div>
  );
}
