import { Plus, Sparkles } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useI18n } from "../../../lib/i18n/index.js";
import { Button } from "../../ui/index.js";
import {
  buildDefaultScriptParams,
  hasScriptParams,
  ScriptParamsForm,
  type ScriptParamsSchema,
} from "../ScriptParamsForm.js";

const CodeEditor = lazy(() => import("../CodeEditor.js"));

export interface EditorParamsTabProps {
  paramsJson: string;
  onParamsJsonChange: (v: string) => void;
  onFormatParamsJson: () => void;
  exampleParamsSchema: string;
}

export function EditorParamsTab({
  paramsJson,
  onParamsJsonChange,
  onFormatParamsJson,
  exampleParamsSchema,
}: EditorParamsTabProps) {
  const { t } = useI18n();
  const [previewValues, setPreviewValues] = useState<Record<string, unknown>>({});

  const parsedParamsPreview = useMemo<{
    schema: ScriptParamsSchema | null;
    error: string | null;
  }>(() => {
    const raw = paramsJson.trim();
    if (!raw) return { schema: null, error: null };
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { schema: null, error: t("scripts.toast.errParamsObject") };
      }
      return { schema: parsed as ScriptParamsSchema, error: null };
    } catch (err) {
      return {
        schema: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [paramsJson, t]);

  useEffect(() => {
    if (parsedParamsPreview.schema) {
      setPreviewValues(buildDefaultScriptParams(parsedParamsPreview.schema));
    } else {
      setPreviewValues({});
    }
  }, [parsedParamsPreview.schema]);

  return (
    <section className="pl-editor-code-pane" aria-label={t("scripts.editor.paramsAria")}>
      <div className="pl-between pl-flex-wrap pl-gap-2">
        <div>
          <strong className="pl-text-sm">{t("scripts.editor.paramsTitle")}</strong>
          <div className="muted pl-text-xs">{t("scripts.editor.paramsHint")}</div>
        </div>
        <div className="pl-row pl-gap-1-5">
          {!paramsJson.trim() && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => onParamsJsonChange(exampleParamsSchema)}
            >
              <Plus size={13} /> {t("scripts.editor.insertExampleParams")}
            </Button>
          )}
          <Button size="sm" disabled={!paramsJson.trim()} onClick={onFormatParamsJson}>
            <Sparkles size={13} /> {t("scripts.editor.formatJson")}
          </Button>
          {paramsJson.trim() && (
            <Button size="sm" variant="ghost" onClick={() => onParamsJsonChange("")}>
              {t("scripts.editor.clearParams")}
            </Button>
          )}
        </div>
      </div>
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "grid",
          gridTemplateColumns: "minmax(0, 1.3fr) minmax(260px, 0.9fr)",
          gap: 12,
        }}
      >
        <div style={{ minHeight: 0, display: "flex", flexDirection: "column" }}>
          <Suspense
            fallback={
              <textarea
                className="pl-textarea mono"
                style={{ flex: 1, minHeight: 0 }}
                placeholder={exampleParamsSchema}
                value={paramsJson}
                onChange={(e) => onParamsJsonChange(e.target.value)}
              />
            }
          >
            <CodeEditor
              value={paramsJson}
              onChange={onParamsJsonChange}
              language="json"
              fillHeight
              placeholder={exampleParamsSchema}
              ariaLabel={t("scripts.editor.paramsCodeAria")}
            />
          </Suspense>
        </div>
        <aside
          style={{
            minHeight: 0,
            overflow: "auto",
            padding: 12,
            borderRadius: 8,
            border: "1px solid var(--border-subtle)",
            background: "var(--bg-sunken)",
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <span className="pl-label">{t("scripts.editor.paramsPreviewTitle")}</span>
          {!paramsJson.trim() ? (
            <div
              style={{
                flex: 1,
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                justifyContent: "center",
                gap: 10,
                padding: "8px 4px",
              }}
            >
              <strong className="pl-text-sm">{t("scripts.editor.paramsPreviewEmptyTitle")}</strong>
              <p
                className="muted"
                style={{ margin: 0, fontSize: "var(--text-xs)", lineHeight: 1.55 }}
              >
                {t("scripts.editor.paramsPreviewEmptyHint")}
              </p>
              <Button size="sm" onClick={() => onParamsJsonChange(exampleParamsSchema)}>
                <Plus size={13} /> {t("scripts.editor.insertExampleParams")}
              </Button>
            </div>
          ) : parsedParamsPreview.error ? (
            <div
              role="alert"
              style={{
                padding: "8px 10px",
                borderRadius: 8,
                border: "1px solid var(--status-danger)",
                background: "color-mix(in srgb, var(--status-danger) 10%, transparent)",
                color: "var(--status-danger)",
                fontSize: "var(--text-xs)",
                wordBreak: "break-word",
              }}
            >
              <strong>{t("scripts.editor.paramsPreviewInvalid")}</strong>
              <div className="mono pl-mt-1">{parsedParamsPreview.error}</div>
            </div>
          ) : parsedParamsPreview.schema && hasScriptParams(parsedParamsPreview.schema) ? (
            <ScriptParamsForm
              schema={parsedParamsPreview.schema}
              value={previewValues}
              onChange={setPreviewValues}
            />
          ) : (
            <div className="muted" style={{ fontSize: "var(--text-xs)", lineHeight: 1.5 }}>
              {t("scripts.editor.paramsPreviewNoFields")}
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}
