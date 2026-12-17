import { AlertCircle, AlertTriangle, AlignLeft, Info } from "lucide-react";
import { useMemo } from "react";
import { useI18n } from "../../../lib/i18n/index.js";
import { formatShortcut, isApplePlatform } from "../../../lib/platform.js";
import type {
  CodeEditorCursorInfo,
  CodeEditorDiagnosticSummary,
  CodeEditorLanguage,
} from "../CodeEditor.js";

export interface EditorStatusBarProps {
  cursorInfo: CodeEditorCursorInfo;
  diagSummary: CodeEditorDiagnosticSummary;
  language: CodeEditorLanguage;
  wordWrap: boolean;
  formattingCode: boolean;
  canFormat: boolean;
  onFormatCode: () => void;
  onToggleWordWrap: () => void;
  onOpenLintPanel: () => void;
}

const LANGUAGE_LABELS: Record<CodeEditorLanguage, string> = {
  ts: "TypeScript",
  js: "JavaScript",
  json: "JSON",
};

export function EditorStatusBar({
  cursorInfo,
  diagSummary,
  language,
  wordWrap,
  formattingCode,
  canFormat,
  onFormatCode,
  onToggleWordWrap,
  onOpenLintPanel,
}: EditorStatusBarProps) {
  const { t } = useI18n();
  const diagShortcut = useMemo(() => formatShortcut("M", { shift: true }), []);
  const formatShortcutText = useMemo(() => (isApplePlatform() ? "⌥⇧F" : "Shift+Alt+F"), []);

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
        <span className="mono tabular pl-hide-mobile">
          {t("scripts.editor.statusLines", { count: cursorInfo.lineCount })}
        </span>
        {(diagSummary.errors > 0 || diagSummary.warnings > 0 || diagSummary.infos > 0) && (
          <button
            type="button"
            className="pl-editor-status-diag"
            title={t("scripts.editor.statusDiagnosticsTitle", { shortcut: diagShortcut })}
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
        <button
          type="button"
          className="pl-editor-status-action"
          disabled={formattingCode || !canFormat}
          title={
            formattingCode
              ? t("scripts.editor.formattingCode")
              : t("scripts.editor.formatCode", { shortcut: formatShortcutText })
          }
          onClick={onFormatCode}
        >
          <AlignLeft size={11} aria-hidden="true" />
          <span>
            {formattingCode ? t("scripts.editor.formattingCode") : t("scripts.editor.statusFormat")}
          </span>
        </button>
        <button
          type="button"
          className="pl-editor-status-action"
          data-active={wordWrap || undefined}
          aria-pressed={wordWrap}
          title={wordWrap ? t("scripts.editor.wordWrapOn") : t("scripts.editor.wordWrapOff")}
          onClick={onToggleWordWrap}
        >
          {wordWrap ? t("scripts.editor.statusWrapOn") : t("scripts.editor.statusWrapOff")}
        </button>
        <span className="mono pl-hide-mobile">{LANGUAGE_LABELS[language]}</span>
      </div>
    </div>
  );
}
