import { AlertCircle, AlertTriangle, Info } from "lucide-react";
import { useI18n } from "../../../lib/i18n/index.js";
import type {
  CodeEditorCursorInfo,
  CodeEditorDiagnosticSummary,
  CodeEditorLanguage,
} from "../CodeEditor.js";

export interface EditorStatusBarProps {
  cursorInfo: CodeEditorCursorInfo;
  diagSummary: CodeEditorDiagnosticSummary;
  activeFileLang: CodeEditorLanguage;
  evalRunning: boolean;
  canRunSnippet: boolean;
  saving: boolean;
  onOpenLintPanel: () => void;
  onOpenSearch: () => void;
  onRunSnippet: () => void;
  onSave: () => void;
}

export function EditorStatusBar({
  cursorInfo,
  diagSummary,
  activeFileLang,
  evalRunning,
  canRunSnippet,
  saving,
  onOpenLintPanel,
  onOpenSearch,
  onRunSnippet,
  onSave,
}: EditorStatusBarProps) {
  const { t } = useI18n();

  return (
    <div className="pl-editor-statusbar">
      <div className="pl-row" style={{ gap: 10 }}>
        <span className="mono tabular">
          {t("scripts.editor.statusCursor", {
            line: cursorInfo.line,
            col: cursorInfo.col,
          })}
        </span>
        {cursorInfo.cursorCount > 1 && (
          <span className="mono tabular">
            {t("scripts.editor.statusCursors", { count: cursorInfo.cursorCount })}
          </span>
        )}
        {cursorInfo.selectionLen > 0 && (
          <span className="mono tabular">
            {t("scripts.editor.statusSelected", { count: cursorInfo.selectionLen })}
          </span>
        )}
        <span className="mono tabular">
          {t("scripts.editor.statusLines", { count: cursorInfo.lineCount })}
        </span>
        {(diagSummary.errors > 0 || diagSummary.warnings > 0 || diagSummary.infos > 0) && (
          <button
            type="button"
            className="pl-editor-status-diag"
            title={t("scripts.editor.statusDiagnosticsTitle")}
            onClick={onOpenLintPanel}
          >
            {diagSummary.errors > 0 && (
              <span className="pl-editor-status-diag-item" data-severity="error">
                <AlertCircle size={11} />
                <span className="mono tabular">
                  {t("scripts.editor.statusErrors", {
                    count: diagSummary.errors,
                  })}
                </span>
              </span>
            )}
            {diagSummary.warnings > 0 && (
              <span className="pl-editor-status-diag-item" data-severity="warning">
                <AlertTriangle size={11} />
                <span className="mono tabular">
                  {t("scripts.editor.statusWarnings", {
                    count: diagSummary.warnings,
                  })}
                </span>
              </span>
            )}
            {diagSummary.errors === 0 && diagSummary.warnings === 0 && diagSummary.infos > 0 && (
              <span className="pl-editor-status-diag-item" data-severity="info">
                <Info size={11} />
                <span className="mono tabular">{diagSummary.infos}</span>
              </span>
            )}
          </button>
        )}
      </div>
      <div className="pl-row" style={{ gap: 8 }}>
        <button type="button" className="pl-editor-status-action" onClick={onOpenSearch}>
          <kbd>⌘F</kbd> {t("scripts.editor.shortcutFind")}
        </button>
        {activeFileLang !== "json" && (
          <button
            type="button"
            className="pl-editor-status-action"
            disabled={evalRunning || !canRunSnippet}
            onClick={onRunSnippet}
          >
            <kbd>⌘↵</kbd> {t("scripts.editor.shortcutRun")}
          </button>
        )}
        <button
          type="button"
          className="pl-editor-status-action"
          disabled={saving}
          onClick={onSave}
        >
          <kbd>⌘S</kbd> {t("scripts.editor.shortcutSave")}
        </button>
      </div>
    </div>
  );
}
