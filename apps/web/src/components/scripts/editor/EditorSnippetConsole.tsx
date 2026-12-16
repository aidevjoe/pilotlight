import { Copy, RotateCw, Terminal, Trash2, X } from "lucide-react";
import { type PointerEvent, useCallback, useState } from "react";
import { useI18n } from "../../../lib/i18n/index.js";
import { Badge } from "../../ui/index.js";
import type { EvalResultState } from "./helpers.js";

export interface EditorSnippetConsoleProps {
  evalResult: EvalResultState | null;
  evalRunning: boolean;
  canRerun: boolean;
  onRerun: () => void;
  onCopy: () => void;
  onClear: () => void;
  onHide: () => void;
}

export function EditorSnippetConsole({
  evalResult,
  evalRunning,
  canRerun,
  onRerun,
  onCopy,
  onClear,
  onHide,
}: EditorSnippetConsoleProps) {
  const { t } = useI18n();
  const [consoleHeight, setConsoleHeight] = useState(168);

  const handleStartConsoleResize = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startY = e.clientY;
      const startH = consoleHeight;
      const onMove = (ev: globalThis.PointerEvent) => {
        const next = Math.max(100, Math.min(420, startH + (startY - ev.clientY)));
        setConsoleHeight(next);
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [consoleHeight],
  );

  return (
    <section
      className="pl-editor-snippet-console"
      style={{ height: consoleHeight }}
      aria-label={t("scripts.editor.consoleAria")}
    >
      {/* biome-ignore lint/a11y/useSemanticElements: 可拖拽可聚焦的分隔条按 ARIA 规范使用 role="separator" */}
      <div
        className="pl-editor-console-resizer"
        role="separator"
        tabIndex={0}
        aria-orientation="horizontal"
        aria-valuenow={consoleHeight}
        aria-valuemin={100}
        aria-valuemax={420}
        aria-label={t("scripts.editor.resizeConsoleAria")}
        onPointerDown={handleStartConsoleResize}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") {
            e.preventDefault();
            setConsoleHeight((h) => Math.min(420, h + 24));
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            setConsoleHeight((h) => Math.max(100, h - 24));
          }
        }}
      />
      <div className="pl-editor-console-head">
        <div className="pl-row" style={{ gap: 6, minWidth: 0, flex: 1 }}>
          <Terminal size={13} style={{ flexShrink: 0 }} />
          <strong style={{ fontSize: 12, flexShrink: 0 }}>
            {t("scripts.editor.consoleTitle")}
          </strong>
          {evalRunning ? (
            <Badge tone="info">{t("scripts.editor.runningScript")}</Badge>
          ) : evalResult ? (
            <Badge tone={evalResult.ok ? "success" : "danger"}>
              {evalResult.ok ? t("scripts.editor.evalSuccess") : t("scripts.editor.evalFail")}
            </Badge>
          ) : null}
          {!evalRunning && evalResult && (
            <span className="muted mono" style={{ fontSize: 11.5, flexShrink: 0 }}>
              {evalResult.durationMs}ms
            </span>
          )}
          {evalResult?.snippetPreview && (
            <code className="muted mono truncate" style={{ fontSize: 11 }}>
              {evalResult.snippetPreview}
            </code>
          )}
        </div>
        <div className="pl-row" style={{ gap: 2, flexShrink: 0 }}>
          {canRerun && (
            <button
              type="button"
              className="pl-console-mini-icon"
              disabled={evalRunning}
              title={t("scripts.editor.rerunSnippet")}
              aria-label={t("scripts.editor.rerunSnippet")}
              onClick={onRerun}
            >
              <RotateCw size={12} />
            </button>
          )}
          <button
            type="button"
            className="pl-console-mini-icon"
            disabled={!evalResult}
            title={t("scripts.editor.copyOutput")}
            aria-label={t("scripts.editor.copyOutput")}
            onClick={onCopy}
          >
            <Copy size={12} />
          </button>
          <button
            type="button"
            className="pl-console-mini-icon"
            disabled={!evalResult}
            title={t("scripts.editor.clearOutput")}
            aria-label={t("scripts.editor.clearOutput")}
            onClick={onClear}
          >
            <Trash2 size={12} />
          </button>
          <button
            type="button"
            className="pl-console-mini-icon"
            title={t("scripts.editor.hideOutput")}
            aria-label={t("scripts.editor.hideOutput")}
            onClick={onHide}
          >
            <X size={12} />
          </button>
        </div>
      </div>
      <div className="pl-editor-console-body">
        {evalRunning && !evalResult && (
          <div className="pl-editor-snippet-empty">{t("scripts.editor.runningConsoleHint")}</div>
        )}
        {evalResult?.error && (
          <div className="pl-editor-snippet-error mono">{evalResult.error}</div>
        )}
        {evalResult && evalResult.output !== undefined && (
          <pre className="pl-editor-snippet-output mono">
            {typeof evalResult.output === "string"
              ? evalResult.output
              : JSON.stringify(evalResult.output, null, 2)}
          </pre>
        )}
        {evalResult && evalResult.logs.length > 0 && (
          <div className="pl-editor-snippet-logs mono">
            {evalResult.logs.map((log) => (
              <div key={log._key} className="pl-editor-snippet-log-line">
                <span className="pl-editor-snippet-log-level" data-level={log.level.toLowerCase()}>
                  [{log.kind && log.kind !== "log" ? `${log.kind}:${log.level}` : log.level}]
                </span>
                {log.step && <span className="muted">[{log.step}]</span>}
                <span>{log.message}</span>
                {log.reason && <span className="muted">— {log.reason}</span>}
                {log.meta !== undefined && (
                  <span className="muted">{JSON.stringify(log.meta)}</span>
                )}
              </div>
            ))}
          </div>
        )}
        {!evalRunning &&
          evalResult?.ok &&
          evalResult.output === undefined &&
          evalResult.logs.length === 0 && (
            <div className="pl-editor-snippet-empty">
              {evalResult.mode === "script"
                ? t("scripts.editor.emptyScriptOutputHint")
                : t("scripts.editor.emptyOutputHint")}
            </div>
          )}
      </div>
    </section>
  );
}
