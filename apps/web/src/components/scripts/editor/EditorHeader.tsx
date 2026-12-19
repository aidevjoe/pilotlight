import { ArrowLeft, BookOpen, ChevronDown, Columns2, FileCode2, Play, Plus } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useI18n } from "../../../lib/i18n/index.js";
import { formatShortcut } from "../../../lib/platform.js";
import { Badge, Button, Popover, PopoverMenuItem, SegmentedControl, Tabs } from "../../ui/index.js";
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
        <Tabs<EditorTab>
          value={activeTab}
          onChange={onSelectTab}
          ariaLabel={t("scripts.editor.tabsAria")}
          items={[
            {
              id: "code",
              tabId: "editor-tab-code",
              controls: "editor-panel-code",
              label: t("scripts.editor.tabCode", { count: fileCount }),
            },
            {
              id: "meta",
              tabId: "editor-tab-meta",
              controls: "editor-panel-meta",
              label: t("scripts.editor.tabMeta"),
            },
            {
              id: "permissions",
              tabId: "editor-tab-permissions",
              controls: "editor-panel-permissions",
              label: t("scripts.editor.tabPermissions", { count: permissionCount }),
            },
            {
              id: "params",
              tabId: "editor-tab-params",
              controls: "editor-panel-params",
              label: `${t("scripts.editor.tabParams")}${hasParams ? t("scripts.editor.tabParamsConfigured") : ""}`,
            },
          ]}
        />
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
          <Button
            size="sm"
            variant="primary"
            className="pl-editor-save-caret"
            disabled={saving}
            aria-haspopup="menu"
            aria-expanded={saveMenuOpen}
            aria-label={t("scripts.editor.saveMenuAria")}
            title={t("scripts.editor.saveMenuAria")}
            onClick={() => setSaveMenuOpen((v) => !v)}
          >
            <ChevronDown size={12} aria-hidden="true" />
          </Button>
          <Popover
            open={saveMenuOpen}
            onClose={() => setSaveMenuOpen(false)}
            containerRef={saveMenuRef}
            mobileSheetTitle={t("scripts.editor.saveMenuAria")}
          >
            <PopoverMenuItem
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
            </PopoverMenuItem>
          </Popover>
        </div>
      </div>
    </header>
  );
}
