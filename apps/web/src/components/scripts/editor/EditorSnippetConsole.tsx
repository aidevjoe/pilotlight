import { Copy, Crosshair, RotateCw, Terminal, Trash2, X } from "lucide-react";
import { type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type TranslateFn, useI18n } from "../../../lib/i18n/index.js";
import { Badge, Button } from "../../ui/index.js";
import {
  type EvalResultState,
  MAX_CONSOLE_HEIGHT,
  MIN_CONSOLE_HEIGHT,
  parseErrorLocation,
  readEditorConsoleHeight,
  type ScriptEditorFile,
  writeEditorConsoleHeight,
} from "./helpers.js";

export interface EditorSnippetConsoleProps {
  evalResult: EvalResultState | null;
  evalRunning: boolean;
  canRerun: boolean;
  permissions?: readonly string[];
  files?: ReadonlyArray<ScriptEditorFile>;
  onRerun: () => void;
  onCopy: () => void;
  onClear: () => void;
  onHide: () => void;
  onQuickAddPermission?: (permission: string) => void;
  onQuickSave?: () => void;
  onJumpToLocation?: (filePath: string, line: number, col?: number) => void;
}

type LogFilterLevel = "all" | "warn" | "error";

interface QuickAction {
  label: string;
  onAction: () => void;
}

function buildQuickAction(
  evalResult: EvalResultState | null,
  t: TranslateFn,
  permissions: readonly string[] | undefined,
  onQuickAddPermission: ((perm: string) => void) | undefined,
  onQuickSave: (() => void) | undefined,
): QuickAction | null {
  if (!evalResult || evalResult.ok) return null;
  const errText = evalResult.error ?? "";
  const combinedLogs = evalResult.logs.map((l) => l.message).join("\n");
  const haystack = `${errText}\n${combinedLogs}`;

  if (/originating scriptId/i.test(haystack) && onQuickSave) {
    return {
      label: t("scripts.editor.hintQuickSave"),
      onAction: onQuickSave,
    };
  }

  const permMatch =
    /PERMISSION_DENIED[^a-z]*([a-z]+\.[a-z0-9._-]+)|permission\s+["'`]?([a-z]+\.[a-z0-9._-]+)["'`]?\s+(?:is\s+)?(?:not\s+declared|required|denied)/i.exec(
      haystack,
    );
  const missingPerm = permMatch?.[1] ?? permMatch?.[2];
  if (missingPerm && !permissions?.includes(missingPerm) && onQuickAddPermission) {
    return {
      label: t("scripts.editor.hintQuickAddPermission", { permission: missingPerm }),
      onAction: () => onQuickAddPermission(missingPerm),
    };
  }

  return null;
}

export function EditorSnippetConsole({
  evalResult,
  evalRunning,
  canRerun,
  permissions,
  files = [],
  onRerun,
  onCopy,
  onClear,
  onHide,
  onQuickAddPermission,
  onQuickSave,
  onJumpToLocation,
}: EditorSnippetConsoleProps) {
  const { t } = useI18n();
  const [consoleHeight, setConsoleHeight] = useState(() => readEditorConsoleHeight());
  const consoleHeightRef = useRef(consoleHeight);
  consoleHeightRef.current = consoleHeight;
  const [elapsedMs, setElapsedMs] = useState(0);
  const [logFilter, setLogFilter] = useState<LogFilterLevel>("all");

  useEffect(() => {
    if (!evalRunning) {
      setElapsedMs(0);
      return;
    }
    const start = Date.now();
    setElapsedMs(0);
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - start);
    }, 100);
    return () => window.clearInterval(timer);
  }, [evalRunning]);

  useEffect(() => {
    if (evalResult) {
      setLogFilter("all");
    }
  }, [evalResult]);

  const quickAction = useMemo(
    () => buildQuickAction(evalResult, t, permissions, onQuickAddPermission, onQuickSave),
    [evalResult, onQuickAddPermission, onQuickSave, permissions, t],
  );

  const errorLoc = useMemo(
    () =>
      parseErrorLocation([evalResult?.error, evalResult?.stack].filter(Boolean).join("\n"), files),
    [evalResult?.error, evalResult?.stack, files],
  );

  const stackLines = useMemo(() => {
    if (!evalResult?.stack) return [];
    const seen = new Map<string, number>();
    return evalResult.stack.split("\n").map((line) => {
      const count = (seen.get(line) ?? 0) + 1;
      seen.set(line, count);
      return {
        key: `${line}#${count}`,
        text: line,
        loc: parseErrorLocation(line, files),
      };
    });
  }, [evalResult?.stack, files]);

  const logCounts = useMemo(() => {
    const logs = evalResult?.logs ?? [];
    let warn = 0;
    let error = 0;
    for (const log of logs) {
      const lv = log.level.toLowerCase();
      if (lv === "warn" || lv === "warning") warn += 1;
      else if (lv === "error") error += 1;
    }
    return { total: logs.length, warn, error };
  }, [evalResult?.logs]);

  const filteredLogs = useMemo(() => {
    const logs = evalResult?.logs ?? [];
    if (logFilter === "all") return logs;
    return logs.filter((log) => {
      const lv = log.level.toLowerCase();
      if (logFilter === "warn") return lv === "warn" || lv === "warning";
      return lv === "error";
    });
  }, [evalResult?.logs, logFilter]);

  const handleStartConsoleResize = useCallback((e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = consoleHeightRef.current;
    let latestH = startH;
    const onMove = (ev: globalThis.PointerEvent) => {
      latestH = Math.max(
        MIN_CONSOLE_HEIGHT,
        Math.min(MAX_CONSOLE_HEIGHT, startH + (startY - ev.clientY)),
      );
      setConsoleHeight(latestH);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      writeEditorConsoleHeight(latestH);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }, []);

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
        aria-valuemin={MIN_CONSOLE_HEIGHT}
        aria-valuemax={MAX_CONSOLE_HEIGHT}
        aria-label={t("scripts.editor.resizeConsoleAria")}
        onPointerDown={handleStartConsoleResize}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") {
            e.preventDefault();
            setConsoleHeight((h) => {
              const next = Math.min(MAX_CONSOLE_HEIGHT, h + 24);
              writeEditorConsoleHeight(next);
              return next;
            });
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            setConsoleHeight((h) => {
              const next = Math.max(MIN_CONSOLE_HEIGHT, h - 24);
              writeEditorConsoleHeight(next);
              return next;
            });
          }
        }}
      />
      <div className="pl-editor-console-head">
        <div className="pl-row pl-gap-1-5 pl-min-w-0 pl-flex-1">
          <Terminal size={13} style={{ flexShrink: 0 }} />
          <strong className="pl-text-xs pl-shrink-0">{t("scripts.editor.consoleTitle")}</strong>
          {evalRunning ? (
            <>
              <Badge tone="info">{t("scripts.editor.runningScript")}</Badge>
              <span className="muted mono tabular pl-text-xs pl-shrink-0">
                {(elapsedMs / 1000).toFixed(1)}s
              </span>
            </>
          ) : evalResult ? (
            <Badge tone={evalResult.ok ? "success" : "danger"}>
              {evalResult.ok ? t("scripts.editor.evalSuccess") : t("scripts.editor.evalFail")}
            </Badge>
          ) : null}
          {!evalRunning && evalResult && (
            <span className="muted mono pl-text-xs pl-shrink-0">{evalResult.durationMs}ms</span>
          )}
          {evalResult?.snippetPreview && (
            <code className="muted mono truncate pl-text-2xs">{evalResult.snippetPreview}</code>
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
          {evalResult && (
            <button
              type="button"
              className="pl-console-mini-icon"
              title={t("scripts.editor.clearOutput")}
              aria-label={t("scripts.editor.clearOutput")}
              onClick={onClear}
            >
              <Trash2 size={12} />
            </button>
          )}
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
          <div className="pl-editor-console-section">
            <div className="pl-row pl-justify-between pl-gap-2">
              <span className="pl-editor-console-section-label" data-kind="error">
                {t("scripts.editor.consoleSectionError")}
                {evalResult.errorCode ? ` (${evalResult.errorCode})` : ""}
              </span>
              <div className="pl-row pl-gap-1-5">
                {errorLoc && onJumpToLocation && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => onJumpToLocation(errorLoc.filePath, errorLoc.line, errorLoc.col)}
                  >
                    <Crosshair size={11} />
                    {t("scripts.editor.jumpToErrorLocation", {
                      file: errorLoc.filePath,
                      line: errorLoc.line,
                    })}
                  </Button>
                )}
                {quickAction && (
                  <Button size="sm" className="pl-btn-accent-soft" onClick={quickAction.onAction}>
                    {quickAction.label}
                  </Button>
                )}
              </div>
            </div>
            <div className="pl-editor-snippet-error mono">
              {evalResult.error}
              {evalResult.stack && (
                <details className="pl-editor-stack-details">
                  <summary>{t("scripts.editor.consoleShowStack")}</summary>
                  <div className="pl-editor-stack-pre mono">
                    {stackLines.map((frame) => (
                      <div key={frame.key} className="pl-editor-stack-line">
                        {frame.loc && onJumpToLocation ? (
                          <button
                            type="button"
                            className="pl-editor-stack-link mono"
                            title={t("scripts.editor.jumpToErrorLocation", {
                              file: frame.loc.filePath,
                              line: frame.loc.line,
                            })}
                            onClick={() =>
                              frame.loc &&
                              onJumpToLocation(frame.loc.filePath, frame.loc.line, frame.loc.col)
                            }
                          >
                            {frame.text}
                          </button>
                        ) : (
                          frame.text
                        )}
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          </div>
        )}
        {evalResult && evalResult.output !== undefined && (
          <div className="pl-editor-console-section">
            <span className="pl-editor-console-section-label">
              {t("scripts.editor.consoleSectionOutput")}
            </span>
            <pre className="pl-editor-snippet-output mono">
              {typeof evalResult.output === "string"
                ? evalResult.output
                : JSON.stringify(evalResult.output, null, 2)}
            </pre>
          </div>
        )}
        {evalResult && evalResult.logs.length > 0 && (
          <div className="pl-editor-console-section">
            <div className="pl-row pl-justify-between pl-gap-2">
              <span className="pl-editor-console-section-label">
                {t("scripts.editor.consoleSectionLogs")} ({filteredLogs.length}/{logCounts.total})
              </span>
              {(logCounts.warn > 0 || logCounts.error > 0) && (
                <div className="pl-row pl-gap-1">
                  <button
                    type="button"
                    className="pl-editor-log-filter"
                    data-active={logFilter === "all" || undefined}
                    onClick={() => setLogFilter("all")}
                  >
                    {t("scripts.editor.consoleFilterAll")} ({logCounts.total})
                  </button>
                  {logCounts.warn > 0 && (
                    <button
                      type="button"
                      className="pl-editor-log-filter"
                      data-level="warn"
                      data-active={logFilter === "warn" || undefined}
                      onClick={() => setLogFilter("warn")}
                    >
                      {t("scripts.editor.consoleFilterWarn")} ({logCounts.warn})
                    </button>
                  )}
                  {logCounts.error > 0 && (
                    <button
                      type="button"
                      className="pl-editor-log-filter"
                      data-level="error"
                      data-active={logFilter === "error" || undefined}
                      onClick={() => setLogFilter("error")}
                    >
                      {t("scripts.editor.consoleFilterError")} ({logCounts.error})
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="pl-editor-snippet-logs mono">
              {filteredLogs.map((log) => (
                <div key={log._key} className="pl-editor-snippet-log-line">
                  <span
                    className="pl-editor-snippet-log-level"
                    data-level={log.level.toLowerCase()}
                  >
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
