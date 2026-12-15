import { Columns2, FileCode2, Maximize2, Minimize2, X } from "lucide-react";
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
  hasParams: boolean;
  splitDebug: boolean;
  fullscreen: boolean;
  onBumpVersion: () => void;
  onApplyScriptMode?: (mode: "device" | "headless") => void;
  onSelectTab: (tab: EditorTab) => void;
  onToggleSplitDebug: () => void;
  onToggleFullscreen: () => void;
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
  hasParams,
  splitDebug,
  fullscreen,
  onBumpVersion,
  onApplyScriptMode,
  onSelectTab,
  onToggleSplitDebug,
  onToggleFullscreen,
  onRequestClose,
}: EditorHeaderProps) {
  const { t } = useI18n();

  return (
    <header className="pl-editor-header">
      <div className="pl-row" style={{ gap: 8, minWidth: 0 }}>
        <FileCode2 size={17} />
        <h3 className="pl-card-title" style={{ margin: 0 }}>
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

      <div className="pl-row" style={{ gap: 8 }}>
        <div className="pl-tabs" role="tablist" aria-label={t("scripts.editor.tabsAria")}>
          <button
            type="button"
            role="tab"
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
        <Button
          size="sm"
          variant="ghost"
          className="pl-editor-fullscreen-btn"
          title={
            fullscreen ? t("scripts.editor.restoreWindow") : t("scripts.editor.fullscreenEdit")
          }
          aria-label={
            fullscreen ? t("scripts.editor.restoreWindow") : t("scripts.editor.fullscreenEdit")
          }
          onClick={onToggleFullscreen}
        >
          {fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={onRequestClose}
          aria-label={t("scripts.editor.closeAria")}
        >
          <X size={16} />
        </Button>
      </div>
    </header>
  );
}
