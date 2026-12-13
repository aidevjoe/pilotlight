import type {
  WebhookParamCoercionType,
  WebhookParamMappingMode,
  WebhookParamResolveResult,
} from "@pilot/contracts";
import { ArrowRight, ArrowRightLeft, Plus, Send, Sparkles, Trash2 } from "lucide-react";
import { useId, useMemo, useState } from "react";
import {
  hasScriptParams,
  ScriptParamsForm,
  type ScriptParamsSchema,
} from "../../../components/scripts/ScriptParamsForm.js";
import { Badge, Button, Checkbox, CollapsibleSection } from "../../../components/ui/index.js";
import { useI18n } from "../../../lib/i18n/index.js";
import { type PickedPayloadField, WebhookPayloadPicker } from "./WebhookPayloadPicker.js";
import {
  type DraftMappingRule,
  type KeyValueParamRow,
  nextKvRowId,
  nextRuleId,
  type RuleSourceKind,
  schemaTypeToCoercion,
  serializeParamValue,
} from "./webhookUtils.js";

export interface WebhookParamsSectionProps {
  webhookId?: string;
  triggerUrl?: string;
  onCopyUrl?: () => void;
  copiedUrl?: boolean;
  actionKind: "script" | "schedule";
  schema?: ScriptParamsSchema;
  paramSources?: Record<string, string[]>;
  mappingMode: WebhookParamMappingMode;
  onMappingModeChange: (mode: WebhookParamMappingMode) => void;
  rules: DraftMappingRule[];
  onRulesChange: (next: DraftMappingRule[]) => void;
  defaultParams: Record<string, unknown>;
  onDefaultParamsChange: (next: Record<string, unknown>) => void;
  kvRows: KeyValueParamRow[];
  onKvRowsChange: (next: KeyValueParamRow[]) => void;
  sampleBody: string;
  onSampleBodyChange: (val: string) => void;
  sampleQuery: string;
  onSampleQueryChange: (val: string) => void;
  sampleHeaders: string;
  onSampleHeadersChange: (val: string) => void;
  dryRunResult: WebhookParamResolveResult;
}

export function WebhookParamsSection({
  webhookId,
  triggerUrl,
  onCopyUrl,
  copiedUrl,
  actionKind,
  schema,
  paramSources,
  mappingMode,
  onMappingModeChange,
  rules,
  onRulesChange,
  defaultParams,
  onDefaultParamsChange,
  kvRows,
  onKvRowsChange,
  sampleBody,
  onSampleBodyChange,
  sampleQuery,
  onSampleQueryChange,
  sampleHeaders,
  onSampleHeadersChange,
  dryRunResult,
}: WebhookParamsSectionProps) {
  const { t } = useI18n();
  const paramDatalistId = useId();
  const [activeRuleId, setActiveRuleId] = useState<string | null>(null);

  const hasSchema = hasScriptParams(schema);
  const schemaEntries = useMemo(() => {
    if (!hasSchema || !schema?.properties) return [];
    const reqSet = new Set(schema.required ?? []);
    return Object.entries(schema.properties).map(([key, prop]) => ({
      key,
      prop,
      required: reqSet.has(key),
      sources: paramSources?.[key],
    }));
  }, [hasSchema, schema, paramSources]);

  const unmappedSchemaEntries = useMemo(() => {
    const mapped = new Set(rules.map((r) => r.target.trim()).filter(Boolean));
    return schemaEntries.filter((e) => !mapped.has(e.key));
  }, [schemaEntries, rules]);

  const activeRule = useMemo(
    () => rules.find((r) => r.id === activeRuleId) ?? null,
    [rules, activeRuleId],
  );

  const addEmptyRule = (preset?: {
    target?: string;
    type?: WebhookParamCoercionType;
    required?: boolean;
  }) => {
    const id = nextRuleId();
    onRulesChange([
      ...rules,
      {
        id,
        target: preset?.target ?? "",
        sourceKind: "body",
        sourcePath: "",
        type: preset?.type ?? "auto",
        required: Boolean(preset?.required),
        defaultValueText: "",
      },
    ]);
    setActiveRuleId(id);
  };

  const fillRulesFromSchema = () => {
    if (unmappedSchemaEntries.length === 0) return;
    const added: DraftMappingRule[] = unmappedSchemaEntries.map((entry) => ({
      id: nextRuleId(),
      target: entry.key,
      sourceKind: "body",
      sourcePath: "",
      type: schemaTypeToCoercion(entry.prop),
      required: entry.required,
      defaultValueText: "",
    }));
    onRulesChange([...rules, ...added]);
    if (added[0]) setActiveRuleId(added[0].id);
  };

  const updateRule = (id: string, patch: Partial<DraftMappingRule>) => {
    onRulesChange(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const removeRule = (id: string) => {
    onRulesChange(rules.filter((r) => r.id !== id));
    if (activeRuleId === id) setActiveRuleId(null);
  };

  const handlePickPayloadField = (field: PickedPayloadField) => {
    // Prefer filling the active rule, or the first rule with an empty source path
    const targetRule =
      (activeRuleId ? rules.find((r) => r.id === activeRuleId) : undefined) ??
      rules.find(
        (r) => r.sourceKind !== "wholeBody" && r.sourceKind !== "rawBody" && !r.sourcePath.trim(),
      );

    if (targetRule) {
      const nextTarget = targetRule.target.trim() ? targetRule.target : field.suggestedTarget;
      const schemaProp = schema?.properties?.[nextTarget];
      const nextRules = rules.map((r) =>
        r.id === targetRule.id
          ? {
              ...r,
              target: nextTarget,
              sourceKind: field.sourceKind,
              sourcePath: field.sourcePath,
              type:
                targetRule.type === "auto"
                  ? schemaProp
                    ? schemaTypeToCoercion(schemaProp)
                    : field.inferredType
                  : targetRule.type,
            }
          : r,
      );
      onRulesChange(nextRules);
      const nextEmpty = nextRules.find(
        (r) =>
          r.id !== targetRule.id &&
          r.sourceKind !== "wholeBody" &&
          r.sourceKind !== "rawBody" &&
          !r.sourcePath.trim(),
      );
      if (nextEmpty) {
        setActiveRuleId(nextEmpty.id);
      }
      return;
    }

    const newId = nextRuleId();
    const schemaProp = schema?.properties?.[field.suggestedTarget];
    onRulesChange([
      ...rules,
      {
        id: newId,
        target: field.suggestedTarget,
        sourceKind: field.sourceKind,
        sourcePath: field.sourcePath,
        type: schemaProp ? schemaTypeToCoercion(schemaProp) : field.inferredType,
        required: Boolean(schema?.required?.includes(field.suggestedTarget)),
        defaultValueText: "",
      },
    ]);
    setActiveRuleId(newId);
  };

  const addKvRow = () => {
    onKvRowsChange([...kvRows, { id: nextKvRowId(), key: "", valueText: "" }]);
  };

  const updateKvRow = (id: string, patch: Partial<KeyValueParamRow>) => {
    onKvRowsChange(kvRows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };

  const removeKvRow = (id: string) => {
    onKvRowsChange(kvRows.filter((row) => row.id !== id));
  };

  const hasNonEmptyDefaults = hasSchema
    ? Object.values(defaultParams).some((v) => v !== undefined && v !== null && v !== "")
    : kvRows.some((r) => r.key.trim().length > 0);

  const renderRulesEditor = () => (
    <div className="pl-webhook-rules-wrap">
      <div className="pl-between">
        <span className="pl-label">{t("settings.webhook.rulesTitle")}</span>
        <div className="pl-row" style={{ gap: 6 }}>
          {mappingMode === "rules" && hasSchema && unmappedSchemaEntries.length > 0 && (
            <Button size="sm" variant="ghost" onClick={fillRulesFromSchema}>
              <Sparkles size={12} /> {t("settings.webhook.autoFillFromScriptBtn")}
            </Button>
          )}
          <Button size="sm" onClick={() => addEmptyRule()}>
            <Plus size={12} /> {t("settings.webhook.addRuleBtn")}
          </Button>
        </div>
      </div>

      {schemaEntries.length > 0 && (
        <datalist id={paramDatalistId}>
          {schemaEntries.map((s) => (
            <option key={s.key} value={s.key}>
              {s.prop.title ?? s.key}
            </option>
          ))}
        </datalist>
      )}

      {mappingMode === "rules" && unmappedSchemaEntries.length > 0 && rules.length > 0 && (
        <div className="pl-webhook-chip-list">
          <span className="muted" style={{ fontSize: 11.5 }}>
            {t("settings.webhook.quickAddScriptParam")}
          </span>
          {unmappedSchemaEntries.map((entry) => (
            <button
              key={entry.key}
              type="button"
              className="pl-webhook-var-chip"
              onClick={() =>
                addEmptyRule({
                  target: entry.key,
                  type: schemaTypeToCoercion(entry.prop),
                  required: entry.required,
                })
              }
            >
              + <code className="mono">{entry.key}</code>
              {entry.prop.title && entry.prop.title !== entry.key ? ` (${entry.prop.title})` : ""}
            </button>
          ))}
        </div>
      )}

      {rules.length === 0 ? (
        <div className="pl-help-text" style={{ padding: "4px 2px" }}>
          {mappingMode === "rules"
            ? t("settings.webhook.rulesEmptyExtract")
            : t("settings.webhook.rulesEmptyPassthrough")}
        </div>
      ) : (
        <>
          <div className="pl-help-text">{t("settings.webhook.rulesDirectionHint")}</div>
          <div className="pl-webhook-rule-head">
            <span>{t("settings.webhook.ruleColSource")}</span>
            <span className="pl-webhook-rule-arrow" aria-hidden="true">
              →
            </span>
            <span>{t("settings.webhook.ruleColTarget")}</span>
            <span>{t("settings.webhook.ruleColType")}</span>
            <span>{t("settings.webhook.ruleColDefault")}</span>
            <span style={{ textAlign: "center" }}>{t("settings.webhook.ruleColRequired")}</span>
            <span />
          </div>
          {rules.map((rule) => {
            const needsPath = rule.sourceKind !== "wholeBody" && rule.sourceKind !== "rawBody";
            const pathPlaceholder =
              rule.sourceKind === "query"
                ? t("settings.webhook.sourcePlaceholderQuery")
                : rule.sourceKind === "header"
                  ? t("settings.webhook.sourcePlaceholderHeader")
                  : t("settings.webhook.sourcePlaceholderBody");
            const isActive = activeRuleId === rule.id;
            return (
              <div
                key={rule.id}
                className="pl-webhook-rule-row"
                data-active={isActive ? "true" : "false"}
                onFocusCapture={() => setActiveRuleId(rule.id)}
              >
                <div className="pl-webhook-source-combo">
                  <select
                    className="pl-select pl-webhook-source-kind"
                    aria-label={t("settings.webhook.ruleColSourceKind")}
                    value={rule.sourceKind}
                    onChange={(e) => {
                      const nextKind = e.target.value as RuleSourceKind;
                      updateRule(rule.id, {
                        sourceKind: nextKind,
                        ...(nextKind === "wholeBody" || nextKind === "rawBody"
                          ? { sourcePath: "" }
                          : {}),
                      });
                    }}
                  >
                    <option value="body">{t("settings.webhook.sourceKindBody")}</option>
                    <option value="query">{t("settings.webhook.sourceKindQuery")}</option>
                    <option value="header">{t("settings.webhook.sourceKindHeader")}</option>
                    <option value="wholeBody">{t("settings.webhook.sourceKindWholeBody")}</option>
                    <option value="rawBody">{t("settings.webhook.sourceKindRawBody")}</option>
                  </select>
                  {needsPath && (
                    <input
                      className="pl-input mono pl-webhook-source-path"
                      placeholder={pathPlaceholder}
                      aria-label={t("settings.webhook.ruleColSourcePath")}
                      value={rule.sourcePath}
                      onChange={(e) => updateRule(rule.id, { sourcePath: e.target.value })}
                    />
                  )}
                </div>

                <span className="pl-webhook-rule-arrow" aria-hidden="true">
                  <ArrowRight size={13} />
                </span>

                <input
                  className="pl-input mono"
                  list={schemaEntries.length > 0 ? paramDatalistId : undefined}
                  placeholder={t("settings.webhook.ruleTargetPlaceholder")}
                  aria-label={t("settings.webhook.ruleColTarget")}
                  value={rule.target}
                  onChange={(e) => updateRule(rule.id, { target: e.target.value })}
                />

                <select
                  className="pl-select mono"
                  aria-label={t("settings.webhook.ruleColType")}
                  value={rule.type}
                  onChange={(e) =>
                    updateRule(rule.id, {
                      type: e.target.value as WebhookParamCoercionType,
                    })
                  }
                >
                  <option value="auto">{t("settings.webhook.typeAuto")}</option>
                  <option value="string">{t("settings.webhook.typeString")}</option>
                  <option value="number">{t("settings.webhook.typeNumber")}</option>
                  <option value="boolean">{t("settings.webhook.typeBoolean")}</option>
                  <option value="json">{t("settings.webhook.typeJson")}</option>
                </select>

                <input
                  className="pl-input mono"
                  placeholder={t("settings.webhook.ruleDefaultPlaceholder")}
                  aria-label={t("settings.webhook.ruleColDefault")}
                  value={rule.defaultValueText}
                  onChange={(e) => updateRule(rule.id, { defaultValueText: e.target.value })}
                />

                <div className="pl-webhook-rule-req">
                  <Checkbox
                    aria-label={t("settings.webhook.ruleColRequired")}
                    checked={rule.required}
                    onChange={(e) => updateRule(rule.id, { required: e.target.checked })}
                  />
                  <span className="pl-webhook-rule-req-label">
                    {t("settings.webhook.ruleColRequired")}
                  </span>
                </div>

                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  aria-label={t("settings.webhook.ruleRemoveAria")}
                  onClick={() => removeRule(rule.id)}
                >
                  <Trash2 size={12} />
                </Button>
              </div>
            );
          })}
        </>
      )}
    </div>
  );

  const renderDefaultParamsEditor = () => (
    <CollapsibleSection
      title={t("settings.webhook.defaultParamsTitle")}
      subtitle={t("settings.webhook.defaultParamsSubtitle")}
      defaultOpen={hasNonEmptyDefaults}
    >
      {hasSchema && schema ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <ScriptParamsForm
            schema={schema}
            value={defaultParams}
            onChange={onDefaultParamsChange}
          />
          {hasNonEmptyDefaults && (
            <div className="pl-row" style={{ justifyContent: "flex-end" }}>
              <Button size="sm" variant="ghost" onClick={() => onDefaultParamsChange({})}>
                {t("settings.webhook.clearDefaultsBtn")}
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {kvRows.length === 0 ? (
            <span className="pl-help-text">{t("settings.webhook.defaultKvEmpty")}</span>
          ) : (
            kvRows.map((row) => (
              <div key={row.id} className="pl-webhook-kv-row">
                <input
                  className="pl-input mono"
                  placeholder={t("settings.webhook.defaultKvKeyPlaceholder")}
                  aria-label={t("settings.webhook.defaultKvKeyPlaceholder")}
                  value={row.key}
                  onChange={(e) => updateKvRow(row.id, { key: e.target.value })}
                />
                <input
                  className="pl-input mono"
                  placeholder={t("settings.webhook.defaultKvValPlaceholder")}
                  aria-label={t("settings.webhook.defaultKvValPlaceholder")}
                  value={row.valueText}
                  onChange={(e) => updateKvRow(row.id, { valueText: e.target.value })}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  aria-label={t("settings.webhook.defaultKvRemoveAria")}
                  onClick={() => removeKvRow(row.id)}
                >
                  <Trash2 size={12} />
                </Button>
              </div>
            ))
          )}
          <div>
            <Button size="sm" onClick={addKvRow}>
              <Plus size={12} /> {t("settings.webhook.addDefaultParamBtn")}
            </Button>
          </div>
        </div>
      )}
    </CollapsibleSection>
  );

  return (
    <div className="pl-webhook-form-section">
      <div className="pl-webhook-form-section-title">
        <span>{t("settings.webhook.sectionParams")}</span>
        <Badge tone={mappingMode === "rules" ? "info" : "neutral"}>
          {mappingMode === "rules"
            ? t("settings.webhook.badgeRulesCount", { count: rules.length })
            : t("settings.webhook.badgePassthrough")}
        </Badge>
      </div>

      {/* Mode Selection Cards */}
      <div className="pl-webhook-choice-grid">
        <button
          type="button"
          aria-pressed={mappingMode === "passthrough"}
          className="pl-webhook-choice-card"
          data-active={mappingMode === "passthrough" ? "true" : "false"}
          onClick={() => onMappingModeChange("passthrough")}
        >
          <div className="pl-webhook-choice-head">
            <Send size={14} />
            <strong>{t("settings.webhook.modePassthroughTitle")}</strong>
            <Badge tone="success">{t("settings.webhook.recommendedBadge")}</Badge>
          </div>
          <span className="pl-webhook-choice-desc">
            {t("settings.webhook.modePassthroughDesc")}
          </span>
        </button>

        <button
          type="button"
          aria-pressed={mappingMode === "rules"}
          className="pl-webhook-choice-card"
          data-active={mappingMode === "rules" ? "true" : "false"}
          onClick={() => onMappingModeChange("rules")}
        >
          <div className="pl-webhook-choice-head">
            <ArrowRightLeft size={14} />
            <strong>{t("settings.webhook.modeRulesTitle")}</strong>
          </div>
          <span className="pl-webhook-choice-desc">{t("settings.webhook.modeRulesDesc")}</span>
        </button>
      </div>

      {/* Script / Schedule Declared Parameters Table */}
      {hasSchema ? (
        <div className="pl-webhook-schema-box">
          <div className="pl-between">
            <span className="pl-label">
              {actionKind === "schedule"
                ? t("settings.webhook.scheduleParamsTitle")
                : t("settings.webhook.scriptParamsTitle")}
            </span>
            <span className="muted" style={{ fontSize: 11.5 }}>
              {t("settings.webhook.scriptParamsCount", { count: schemaEntries.length })}
            </span>
          </div>
          <div className="pl-webhook-schema-table-wrap">
            <table className="pl-webhook-schema-table">
              <thead>
                <tr>
                  <th>{t("settings.webhook.schemaColName")}</th>
                  <th>{t("settings.webhook.schemaColType")}</th>
                  <th>{t("settings.webhook.schemaColDesc")}</th>
                  <th>{t("settings.webhook.schemaColDefault")}</th>
                </tr>
              </thead>
              <tbody>
                {schemaEntries.map((entry) => {
                  const hasDistinctTitle = Boolean(
                    entry.prop.title && entry.prop.title !== entry.key,
                  );
                  const hasDesc = Boolean(entry.prop.description);
                  const defaultText =
                    entry.prop.default !== undefined ? serializeParamValue(entry.prop.default) : "";
                  return (
                    <tr key={entry.key}>
                      <td className="pl-webhook-schema-col-name">
                        <code className="mono pl-webhook-schema-key">{entry.key}</code>
                        {entry.required && (
                          <span className="pl-webhook-req-tag">
                            {t("settings.webhook.ruleColRequired")}
                          </span>
                        )}
                      </td>
                      <td className="pl-webhook-schema-col-type">
                        <code className="mono pl-webhook-type-chip">{entry.prop.type}</code>
                      </td>
                      <td className="pl-webhook-schema-col-desc">
                        <div className="pl-webhook-schema-desc-stack">
                          {hasDistinctTitle && (
                            <span className="pl-webhook-schema-title">{entry.prop.title}</span>
                          )}
                          {hasDesc && (
                            <span className="pl-webhook-schema-desc">{entry.prop.description}</span>
                          )}
                          {!hasDistinctTitle && !hasDesc && <span className="muted">—</span>}
                          {entry.sources && entry.sources.length > 0 && (
                            <span className="pl-webhook-schema-src">
                              {entry.sources.join(" · ")}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="pl-webhook-schema-col-default">
                        {defaultText ? (
                          <code className="mono pl-webhook-schema-default">{defaultText}</code>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="pl-help-text">
          {actionKind === "schedule"
            ? t("settings.webhook.scheduleNoSchemaHint")
            : t("settings.webhook.scriptNoSchemaHint")}
        </div>
      )}

      {mappingMode === "passthrough" ? (
        <>
          {renderDefaultParamsEditor()}
          <CollapsibleSection
            title={t("settings.webhook.advancedOverridesTitle")}
            subtitle={t("settings.webhook.advancedOverridesSubtitle")}
            defaultOpen={rules.length > 0}
          >
            {renderRulesEditor()}
          </CollapsibleSection>
        </>
      ) : (
        <>
          <WebhookPayloadPicker
            webhookId={webhookId}
            triggerUrl={triggerUrl}
            onCopyUrl={onCopyUrl}
            copiedUrl={copiedUrl}
            sampleBody={sampleBody}
            onSampleBodyChange={onSampleBodyChange}
            sampleQuery={sampleQuery}
            onSampleQueryChange={onSampleQueryChange}
            sampleHeaders={sampleHeaders}
            onSampleHeadersChange={onSampleHeadersChange}
            activeRuleTargetLabel={activeRule?.target.trim() || undefined}
            onPickField={handlePickPayloadField}
          />

          {renderRulesEditor()}

          {/* Live Resolved Result Preview */}
          <div className="pl-webhook-resolved-box">
            <div className="pl-between">
              <span className="pl-label">{t("settings.webhook.resolvedPreviewLabel")}</span>
              {dryRunResult.ok ? (
                <Badge tone="success">
                  {t("settings.webhook.dryRunOk", { count: dryRunResult.mappedKeys.length })}
                </Badge>
              ) : (
                <Badge tone="danger">
                  {t("settings.webhook.dryRunError", { field: dryRunResult.field })}
                </Badge>
              )}
            </div>
            {dryRunResult.ok ? (
              <pre className="pl-webhook-preview-pre mono">
                {JSON.stringify(dryRunResult.params, null, 2)}
              </pre>
            ) : (
              <div className="pl-webhook-dryrun-error mono">{dryRunResult.message}</div>
            )}
          </div>

          {renderDefaultParamsEditor()}
        </>
      )}
    </div>
  );
}
