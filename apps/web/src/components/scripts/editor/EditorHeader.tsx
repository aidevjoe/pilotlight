import { ArrowLeft, Columns2, FileCode2 } from "lucide-react";
import { useI18n } from "../../../lib/i18n/index.js";
import { Badge, Button, SegmentedControl } from "../../ui/index.js";
import type { EditorTab } from "./helpers.js";

export interface EditorHeaderProps {
  editingExisting: boolean;
  scriptId: string;
  scriptName: string;
  version: string;
  scriptLang: "ts" | "js";
  isHeadlessOnly: boolean;
  isHeadlessMode?: boolean;
  isDirty: boolean;
  activeTab: EditorTab;
  fileCount: number;
  permissionCount: number;
  hasParams: boolean;
  splitDebug: boolean;
  onBumpVersion: () => void;
  onApplyScriptMode?: (mode: "device" | "headless") => void;
  onSelectTab: (tab: EditorTab) => void;
  onToggleSplitDebug: () => void;
  onRequestClose: () => void;
}

export function EditorHeader({
  editingExisting,
  scriptId,
  scriptName,
  version,
  scriptLang,
  isHeadlessOnly,
  isHeadlessMode,
  isDirty,
  activeTab,
  fileCount,
  permissionCount,
  hasParams,
  splitDebug,
  onBumpVersion,
  onApplyScriptMode,
  onSelectTab,
  onToggleSplitDebug,
  onRequestClose,
}: EditorHeaderProps) {
  const { t } = useI18n();

  return (
    <header className="pl-editor-header">
      <div className="pl-row pl-gap-2 pl-min-w-0">
        <Button
          size="sm"
          variant="ghost"
          className="pl-editor-back-btn"
          onClick={onRequestClose}
          aria-label={t("scripts.editor.closeAria")}
        >
          <ArrowLeft size={15} />
          <span>{t("scripts.editor.backToList")}</span>
        </Button>
        <span className="pl-editor-toolbar-sep" aria-hidden="true" />
        <FileCode2 size={17} />
        <h3 className="pl-card-title pl-m-0">
          {editingExisting
            ? t("scripts.editor.titleEdit", { name: scriptName || scriptId })
            : t("scripts.editor.titleNew")}
        </h3>
        <span className="pl-editor-ver-pill">
          <span className="pl-editor-ver-tag mono">v{version || "1.0.0"}</span>
          <button
            type="button"
            className="pl-editor-ver-bump mono"
            title={t("scripts.editor.bumpVersionTitle")}
            onClick={onBumpVersion}
          >
            +0.0.1
          </button>
        </span>
        <Badge tone="neutral">{scriptLang === "js" ? "JavaScript" : "TypeScript"}</Badge>
        {!editingExisting && !isHeadlessMode && onApplyScriptMode && (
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
        {isDirty && <Badge tone="warn">{t("scripts.editor.unsaved")}</Badge>}
      </div>

      <div className="pl-row pl-gap-2">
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
        {isHeadlessOnly || isHeadlessMode ? (
          <Badge tone="info">{t("schedules.headlessBadge")}</Badge>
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
      </div>
    </header>
  );
}
