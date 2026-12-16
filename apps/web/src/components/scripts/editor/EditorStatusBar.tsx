import { AlertCircle, AlertTriangle, Info } from "lucide-react";
import { useMemo } from "react";
import { useI18n } from "../../../lib/i18n/index.js";
import { formatShortcut } from "../../../lib/platform.js";
import type { CodeEditorCursorInfo, CodeEditorDiagnosticSummary } from "../CodeEditor.js";

export interface EditorStatusBarProps {
  cursorInfo: CodeEditorCursorInfo;
  diagSummary: CodeEditorDiagnosticSummary;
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
  evalRunning,
  canRunSnippet,
  saving,
  onOpenLintPanel,
  onOpenSearch,
  onRunSnippet,
  onSave,
}: EditorStatusBarProps) {
  const { t } = useI18n();
  const shortcuts = useMemo(
    () => ({
      find: formatShortcut("F"),
      run: formatShortcut("↵"),
      save: formatShortcut("S"),
      diagnostics: formatShortcut("M", { shift: true }),
    }),
    [],
  );

  return (
    <div className="pl-editor-statusbar">
      <div className="pl-row pl-gap-2-5">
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
            title={t("scripts.editor.statusDiagnosticsTitle", { shortcut: shortcuts.diagnostics })}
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
      <div className="pl-row pl-gap-2">
        <button type="button" className="pl-editor-status-action" onClick={onOpenSearch}>
          <kbd>{shortcuts.find}</kbd> {t("scripts.editor.shortcutFind")}
        </button>
        <button
          type="button"
          className="pl-editor-status-action"
          disabled={evalRunning || !canRunSnippet}
          onClick={onRunSnippet}
        >
          <kbd>{shortcuts.run}</kbd> {t("scripts.editor.shortcutRun")}
        </button>
        <button
          type="button"
          className="pl-editor-status-action"
          disabled={saving}
          onClick={onSave}
        >
          <kbd>{shortcuts.save}</kbd> {t("scripts.editor.shortcutSave")}
        </button>
      </div>
    </div>
  );
}
