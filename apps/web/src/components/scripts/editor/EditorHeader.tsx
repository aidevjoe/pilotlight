import { ArrowLeft, BookOpen, ChevronDown, Columns2, FileCode2, Play, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../../../lib/i18n/index.js";
import { formatShortcut } from "../../../lib/platform.js";
import { Badge, Button, SegmentedControl } from "../../ui/index.js";
import { type EditorTab, getScriptDocsUrl } from "./helpers.js";

export interface EditorHeaderProps {
  editingExisting: boolean;
  scriptId: string;
  scriptName: string;
  version: string;
  isHeadlessOnly: boolean;
  isHeadlessMode?: boolean;
  isDirty: boolean;
  saving: boolean;
  canDryRun: boolean;
  activeTab: EditorTab;
  fileCount: number;
  permissionCount: number;
  hasParams: boolean;
  splitDebug: boolean;
  onBumpVersion: () => void;
  onApplyScriptMode?: (mode: "device" | "headless") => void;
  onSelectTab: (tab: EditorTab) => void;
  onToggleSplitDebug: () => void;
  onSave: (opts?: { dryRun?: boolean }) => void;
  onRequestClose: () => void;
}

export function EditorHeader({
  editingExisting,
  scriptId,
  scriptName,
  version,
  isHeadlessOnly,
  isHeadlessMode,
  isDirty,
  saving,
  canDryRun,
  activeTab,
  fileCount,
  permissionCount,
  hasParams,
  splitDebug,
  onBumpVersion,
  onApplyScriptMode,
  onSelectTab,
  onToggleSplitDebug,
  onSave,
  onRequestClose,
}: EditorHeaderProps) {
  const { t, locale } = useI18n();
  const showModeSwitch = !editingExisting && !isHeadlessMode && Boolean(onApplyScriptMode);
  const saveShortcut = useMemo(() => formatShortcut("S"), []);
  const [saveMenuOpen, setSaveMenuOpen] = useState(false);
  const saveMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!saveMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (saveMenuRef.current && !saveMenuRef.current.contains(e.target as Node)) {
        setSaveMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSaveMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [saveMenuOpen]);

  const dryRunTooltip = !canDryRun
    ? isHeadlessMode
      ? t("scripts.editor.dryRunHeadlessIncompatibleTitle")
      : t("scripts.editor.dryRunNoDeviceTitle")
    : t("scripts.editor.saveAndDryRunTitle");

  return (
    <header className="pl-editor-header">
      <div className="pl-editor-header-left pl-row pl-gap-2 pl-min-w-0">
        <Button
          size="sm"
          variant="ghost"
          className="pl-editor-back-btn pl-shrink-0"
          onClick={onRequestClose}
          aria-label={t("scripts.editor.closeAria")}
        >
          <ArrowLeft size={15} />
          <span>{t("scripts.editor.backToList")}</span>
        </Button>
        <span className="pl-editor-toolbar-sep" aria-hidden="true" />
        <FileCode2 size={16} className="pl-shrink-0 muted" />
        <h3
          className="pl-card-title pl-m-0 truncate"
          title={
            editingExisting
              ? t("scripts.editor.titleEdit", { name: scriptName || scriptId })
              : t("scripts.editor.titleNew")
          }
        >
          {editingExisting
            ? t("scripts.editor.titleEdit", { name: scriptName || scriptId })
            : t("scripts.editor.titleNew")}
        </h3>
        {isDirty && (
          <span
            className="pl-editor-dirty-dot pl-shrink-0"
            role="status"
            title={t("scripts.editor.unsaved")}
            aria-label={t("scripts.editor.unsaved")}
          />
        )}
        <span className="pl-editor-ver-pill mono pl-shrink-0">
          <span className="pl-editor-ver-tag">v{version || "1.0.0"}</span>
          <button
            type="button"
            className="pl-editor-ver-bump"
            title={t("scripts.editor.bumpVersionTitle")}
            aria-label={t("scripts.editor.bumpVersionAria")}
            onClick={onBumpVersion}
          >
            <Plus size={11} aria-hidden="true" />
          </button>
        </span>
        {showModeSwitch && onApplyScriptMode && (
          <SegmentedControl<"device" | "headless">
            value={isHeadlessOnly ? "headless" : "device"}
            onChange={onApplyScriptMode}
            ariaLabel={t("scripts.editor.modeSwitchAria")}
            options={[
              { value: "device", label: t("scripts.editor.modeDevice") },
              { value: "headless", label: t("scripts.editor.modeHeadless") },
            ]}
          />
        )}
      </div>

      <div className="pl-editor-header-center">
        <div className="pl-tabs" role="tablist" aria-label={t("scripts.editor.tabsAria")}>
          <button
            type="button"
            role="tab"
            id="editor-tab-code"
            aria-controls="editor-panel-code"
            className="pl-tab"
            data-active={activeTab === "code" || undefined}
            aria-selected={activeTab === "code"}
            onClick={() => onSelectTab("code")}
          >
            {t("scripts.editor.tabCode", { count: fileCount })}
          </button>
          <button
            type="button"
            role="tab"
            id="editor-tab-meta"
            aria-controls="editor-panel-meta"
            className="pl-tab"
            data-active={activeTab === "meta" || undefined}
            aria-selected={activeTab === "meta"}
            onClick={() => onSelectTab("meta")}
          >
            {t("scripts.editor.tabMeta")}
          </button>
          <button
            type="button"
            role="tab"
            id="editor-tab-permissions"
            aria-controls="editor-panel-permissions"
            className="pl-tab"
            data-active={activeTab === "permissions" || undefined}
            aria-selected={activeTab === "permissions"}
            onClick={() => onSelectTab("permissions")}
          >
            {t("scripts.editor.tabPermissions", { count: permissionCount })}
          </button>
          <button
            type="button"
            role="tab"
            id="editor-tab-params"
            aria-controls="editor-panel-params"
            className="pl-tab"
            data-active={activeTab === "params" || undefined}
            aria-selected={activeTab === "params"}
            onClick={() => onSelectTab("params")}
          >
            {t("scripts.editor.tabParams")}
            {hasParams ? t("scripts.editor.tabParamsConfigured") : ""}
          </button>
        </div>
      </div>

      <div className="pl-editor-header-actions pl-row pl-gap-1-5">
        <a
          href={getScriptDocsUrl(locale)}
          target="_blank"
          rel="noopener noreferrer"
          className="pl-btn pl-btn-ghost pl-btn-sm pl-btn-icon"
          style={{ textDecoration: "none" }}
          title={t("scripts.editor.docsBtnTitle")}
          aria-label={t("scripts.editor.docsBtnTitle")}
        >
          <BookOpen size={14} />
        </a>
        {isHeadlessOnly || isHeadlessMode ? (
          !showModeSwitch && <Badge tone="info">{t("schedules.headlessBadge")}</Badge>
        ) : (
          <Button
            size="sm"
            variant={splitDebug ? "primary" : "ghost"}
            title={
              splitDebug
                ? t("scripts.editor.splitDebugOnTitle")
                : t("scripts.editor.splitDebugOffTitle")
            }
            onClick={onToggleSplitDebug}
          >
            <Columns2 size={14} />{" "}
            {splitDebug ? t("scripts.editor.exitSplitDebug") : t("scripts.editor.enterSplitDebug")}
          </Button>
        )}
        <span className="pl-editor-toolbar-sep" aria-hidden="true" />
        <div className="pl-editor-save-split" ref={saveMenuRef}>
          <Button
            size="sm"
            variant="primary"
            className="pl-editor-save-main"
            loading={saving}
            title={t("scripts.editor.compileAndSaveTitle", { shortcut: saveShortcut })}
            onClick={() => {
              setSaveMenuOpen(false);
              onSave();
            }}
          >
            {saving ? t("scripts.editor.compiling") : t("scripts.editor.compileAndSave")}
          </Button>
          <button
            type="button"
            className="pl-btn pl-btn-sm pl-btn-primary pl-editor-save-caret"
            disabled={saving}
            aria-haspopup="menu"
            aria-expanded={saveMenuOpen}
            aria-label={t("scripts.editor.saveMenuAria")}
            title={t("scripts.editor.saveMenuAria")}
            onClick={() => setSaveMenuOpen((v) => !v)}
          >
            <ChevronDown size={12} aria-hidden="true" />
          </button>
          {saveMenuOpen && (
            <div className="pl-editor-run-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                className="pl-editor-run-menu-item"
                disabled={saving || !canDryRun}
                title={dryRunTooltip}
                onClick={() => {
                  setSaveMenuOpen(false);
                  onSave({ dryRun: true });
                }}
              >
                <Play size={12} />
                <span>
                  {saving ? t("scripts.editor.processing") : t("scripts.editor.saveAndDryRun")}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
