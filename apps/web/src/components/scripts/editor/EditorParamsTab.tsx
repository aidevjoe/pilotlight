import { AlignLeft, Plus } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useI18n } from "../../../lib/i18n/index.js";
import { Button, EmptyState, FormErrorBanner, Textarea } from "../../ui/index.js";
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
  previewValues?: Record<string, unknown>;
  onPreviewValuesChange?: (next: Record<string, unknown>) => void;
}

export function EditorParamsTab({
  paramsJson,
  onParamsJsonChange,
  onFormatParamsJson,
  exampleParamsSchema,
  previewValues: controlledValues,
  onPreviewValuesChange,
}: EditorParamsTabProps) {
  const { t } = useI18n();
  const [localValues, setLocalValues] = useState<Record<string, unknown>>({});
  const isControlled = controlledValues !== undefined && onPreviewValuesChange !== undefined;
  const previewValues = isControlled ? controlledValues : localValues;
  const setPreviewValues = isControlled ? onPreviewValuesChange : setLocalValues;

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
    if (isControlled) return;
    if (parsedParamsPreview.schema) {
      setLocalValues(buildDefaultScriptParams(parsedParamsPreview.schema));
    } else {
      setLocalValues({});
    }
  }, [isControlled, parsedParamsPreview.schema]);

  return (
    <section className="pl-editor-params-pane" aria-label={t("scripts.editor.paramsAria")}>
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
            <AlignLeft size={13} /> {t("scripts.editor.formatJson")}
          </Button>
          {paramsJson.trim() && (
            <Button size="sm" variant="ghost" onClick={() => onParamsJsonChange("")}>
              {t("scripts.editor.clearParams")}
            </Button>
          )}
        </div>
      </div>
      <div className="pl-editor-params-grid">
        <div className="pl-editor-params-editor">
          <Suspense
            fallback={
              <Textarea
                mono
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
              frameless
              placeholder={exampleParamsSchema}
              ariaLabel={t("scripts.editor.paramsCodeAria")}
            />
          </Suspense>
        </div>
        <aside className="pl-editor-params-preview">
          <span className="pl-label">{t("scripts.editor.paramsPreviewTitle")}</span>
          {!paramsJson.trim() ? (
            <EmptyState
              surface="borderless"
              fill
              compact
              align="start"
              title={t("scripts.editor.paramsPreviewEmptyTitle")}
              detail={t("scripts.editor.paramsPreviewEmptyHint")}
              action={
                <Button size="sm" onClick={() => onParamsJsonChange(exampleParamsSchema)}>
                  <Plus size={13} /> {t("scripts.editor.insertExampleParams")}
                </Button>
              }
            />
          ) : parsedParamsPreview.error ? (
            <FormErrorBanner scrollIntoView={false}>
              <strong>{t("scripts.editor.paramsPreviewInvalid")}</strong>
              <div className="mono pl-mt-1">{parsedParamsPreview.error}</div>
            </FormErrorBanner>
          ) : parsedParamsPreview.schema && hasScriptParams(parsedParamsPreview.schema) ? (
            <ScriptParamsForm
              schema={parsedParamsPreview.schema}
              value={previewValues}
              onChange={setPreviewValues}
            />
          ) : (
            <EmptyState
              surface="borderless"
              compact
              align="start"
              detail={t("scripts.editor.paramsPreviewNoFields")}
            />
          )}
        </aside>
      </div>
    </section>
  );
}
