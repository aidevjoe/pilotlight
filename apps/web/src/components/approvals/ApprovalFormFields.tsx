import type { ApprovalFieldSpec } from "@pilot/contracts";
import { Eye, EyeOff, Lock } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../../lib/i18n/index.js";
import { ToggleSwitch } from "../ui/index.js";

export type ApprovalFormValues = Record<string, unknown>;
export type ApprovalFormErrors = Record<string, string>;

/** Build initial form values from field default specs. */
const UNSAFE_FIELD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function buildInitialFieldValues(fields?: readonly ApprovalFieldSpec[]): ApprovalFormValues {
  const out: ApprovalFormValues = {};
  if (!fields || fields.length === 0) return out;
  for (const field of fields) {
    if (UNSAFE_FIELD_KEYS.has(field.id)) continue;
    if (field.default !== undefined) {
      out[field.id] = Array.isArray(field.default) ? [...field.default] : field.default;
      continue;
    }
    switch (field.type) {
      case "boolean":
        out[field.id] = false;
        break;
      case "multiselect":
        out[field.id] = [];
        break;
      case "select":
        out[field.id] = "";
        break;
      case "number":
        out[field.id] = "";
        break;
      default:
        out[field.id] = "";
        break;
    }
  }
  return out;
}

/** Validate current form values and produce normalized payload for submission. */
export function validateApprovalFormFields(
  fields: readonly ApprovalFieldSpec[],
  rawValues: ApprovalFormValues,
  t: ReturnType<typeof useI18n>["t"],
): { valid: boolean; errors: ApprovalFormErrors; normalized: Record<string, unknown> } {
  const errors: ApprovalFormErrors = {};
  const normalized: Record<string, unknown> = {};

  for (const field of fields) {
    if (UNSAFE_FIELD_KEYS.has(field.id)) continue;
    const raw = Object.hasOwn(rawValues, field.id) ? rawValues[field.id] : undefined;

    switch (field.type) {
      case "text":
      case "password":
      case "textarea": {
        const str = typeof raw === "string" ? raw : raw == null ? "" : String(raw);
        if (field.required && str.trim() === "") {
          errors[field.id] = t("approvals.form.required", { label: field.label });
        } else if (str !== "") {
          normalized[field.id] = str;
        }
        break;
      }

      case "number": {
        const trimmed = typeof raw === "string" ? raw.trim() : raw;
        if (trimmed === "" || trimmed === undefined || trimmed === null) {
          if (field.required) {
            errors[field.id] = t("approvals.form.required", { label: field.label });
          }
          break;
        }
        const num = typeof trimmed === "number" ? trimmed : Number(String(trimmed));
        if (!Number.isFinite(num)) {
          errors[field.id] = t("approvals.form.invalidNumber", { label: field.label });
        } else {
          normalized[field.id] = num;
        }
        break;
      }

      case "boolean": {
        const checked = Boolean(raw);
        if (field.required && !checked) {
          errors[field.id] = t("approvals.form.required", { label: field.label });
        } else {
          normalized[field.id] = checked;
        }
        break;
      }

      case "select": {
        const str = typeof raw === "string" ? raw : raw == null ? "" : String(raw);
        if (str === "") {
          if (field.required) {
            errors[field.id] = t("approvals.form.required", { label: field.label });
          }
          break;
        }
        const allowed = new Set((field.options ?? []).map((o) => o.value));
        if (!allowed.has(str)) {
          errors[field.id] = t("approvals.form.invalidOption", { label: field.label });
        } else {
          normalized[field.id] = str;
        }
        break;
      }

      case "multiselect": {
        const arr = Array.isArray(raw) ? raw.map((v) => String(v)) : [];
        if (field.required && arr.length === 0) {
          errors[field.id] = t("approvals.form.required", { label: field.label });
          break;
        }
        const allowed = new Set((field.options ?? []).map((o) => o.value));
        const invalid = arr.some((v) => !allowed.has(v));
        if (invalid) {
          errors[field.id] = t("approvals.form.invalidOption", { label: field.label });
        } else if (arr.length > 0) {
          normalized[field.id] = arr;
        }
        break;
      }
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    normalized,
  };
}

export function ApprovalFormFields({
  fields,
  values,
  errors,
  disabled,
  onChange,
}: {
  fields: readonly ApprovalFieldSpec[];
  values: ApprovalFormValues;
  errors: ApprovalFormErrors;
  disabled?: boolean;
  onChange: (id: string, value: unknown) => void;
}) {
  const { t } = useI18n();
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});

  if (fields.length === 0) return null;

  const useGridLayout = fields.length >= 3;

  return (
    <div className={useGridLayout ? "pl-approval-form pl-approval-form--grid" : "pl-approval-form"}>
      {fields.map((field) => {
        const val = values[field.id];
        const err = errors[field.id];

        if (field.type === "boolean") {
          return (
            <div
              key={field.id}
              data-approval-field-id={field.id}
              className="pl-flex-col pl-gap-1 pl-approval-form-span-full"
            >
              <div className="pl-between pl-gap-2">
                <div className="pl-flex-col pl-min-w-0">
                  <span className="pl-font-medium pl-text-sm">
                    {field.label}
                    {field.required && (
                      <span className="text-danger pl-approval-required-mark">*</span>
                    )}
                  </span>
                  {field.description && (
                    <span className="muted pl-text-xs">{field.description}</span>
                  )}
                </div>
                <ToggleSwitch
                  checked={Boolean(val)}
                  disabled={disabled}
                  ariaLabel={field.label}
                  onChange={(next) => onChange(field.id, next)}
                />
              </div>
              {err && <span className="text-danger pl-text-xs">{err}</span>}
            </div>
          );
        }

        if (field.type === "multiselect") {
          const selected = new Set(Array.isArray(val) ? val.map((v) => String(v)) : []);
          const toggleOpt = (optValue: string) => {
            if (disabled) return;
            const next = new Set(selected);
            if (next.has(optValue)) {
              next.delete(optValue);
            } else {
              next.add(optValue);
            }
            onChange(field.id, Array.from(next));
          };

          return (
            <div
              key={field.id}
              data-approval-field-id={field.id}
              className="pl-field pl-approval-form-span-full"
            >
              <span className="pl-label">
                {field.label}
                {field.required && <span className="text-danger pl-approval-required-mark">*</span>}
              </span>
              <div className="pl-row pl-gap-1-5 pl-flex-wrap">
                {(field.options ?? []).map((opt, idx) => {
                  const active = selected.has(opt.value);
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={disabled}
                      aria-pressed={active}
                      data-approval-field-control={idx === 0 ? field.id : undefined}
                      onClick={() => toggleOpt(opt.value)}
                      className={
                        active ? "pl-approval-chip pl-approval-chip--active" : "pl-approval-chip"
                      }
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              {field.description && <span className="muted pl-text-xs">{field.description}</span>}
              {err && <span className="text-danger pl-text-xs">{err}</span>}
            </div>
          );
        }

        if (field.type === "select") {
          return (
            <label key={field.id} data-approval-field-id={field.id} className="pl-field">
              <span className="pl-label">
                {field.label}
                {field.required && <span className="text-danger pl-approval-required-mark">*</span>}
              </span>
              <select
                className="pl-select"
                disabled={disabled}
                data-approval-field-control={field.id}
                value={typeof val === "string" ? val : val == null ? "" : String(val)}
                onChange={(e) => onChange(field.id, e.target.value)}
              >
                <option value="">
                  {field.placeholder ?? t("approvals.form.selectPlaceholder")}
                </option>
                {(field.options ?? []).map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {field.description && <span className="muted pl-text-xs">{field.description}</span>}
              {err && <span className="text-danger pl-text-xs">{err}</span>}
            </label>
          );
        }

        if (field.type === "textarea") {
          return (
            <label
              key={field.id}
              data-approval-field-id={field.id}
              className="pl-field pl-approval-form-span-full"
            >
              <span className="pl-label">
                {field.label}
                {field.required && <span className="text-danger pl-approval-required-mark">*</span>}
              </span>
              <textarea
                className="pl-input pl-approval-field-textarea"
                rows={3}
                disabled={disabled}
                data-approval-field-control={field.id}
                placeholder={field.placeholder}
                value={typeof val === "string" ? val : val == null ? "" : String(val)}
                onChange={(e) => onChange(field.id, e.target.value)}
              />
              {field.description && <span className="muted pl-text-xs">{field.description}</span>}
              {err && <span className="text-danger pl-text-xs">{err}</span>}
            </label>
          );
        }

        if (field.type === "password") {
          const isShown = Boolean(revealed[field.id]);
          return (
            <label key={field.id} data-approval-field-id={field.id} className="pl-field">
              <span className="pl-label">
                <Lock size={11} className="pl-approval-pw-lock-icon" />
                {field.label}
                {field.required && <span className="text-danger pl-approval-required-mark">*</span>}
              </span>
              <div className="pl-approval-pw-wrap">
                <input
                  type={isShown ? "text" : "password"}
                  className="pl-input mono pl-approval-pw-input"
                  disabled={disabled}
                  autoComplete="off"
                  data-approval-field-control={field.id}
                  placeholder={field.placeholder}
                  value={typeof val === "string" ? val : val == null ? "" : String(val)}
                  onChange={(e) => onChange(field.id, e.target.value)}
                />
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={
                    isShown ? t("approvals.form.hideSecret") : t("approvals.form.showSecret")
                  }
                  onClick={() => setRevealed((prev) => ({ ...prev, [field.id]: !prev[field.id] }))}
                  className="pl-approval-pw-toggle"
                >
                  {isShown ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
              {field.description && <span className="muted pl-text-xs">{field.description}</span>}
              {err && <span className="text-danger pl-text-xs">{err}</span>}
            </label>
          );
        }

        if (field.type === "number") {
          return (
            <label key={field.id} data-approval-field-id={field.id} className="pl-field">
              <span className="pl-label">
                {field.label}
                {field.required && <span className="text-danger pl-approval-required-mark">*</span>}
              </span>
              <input
                type="number"
                step="any"
                className="pl-input mono"
                disabled={disabled}
                data-approval-field-control={field.id}
                placeholder={field.placeholder}
                value={val === undefined || val === null ? "" : String(val)}
                onChange={(e) => onChange(field.id, e.target.value)}
              />
              {field.description && <span className="muted pl-text-xs">{field.description}</span>}
              {err && <span className="text-danger pl-text-xs">{err}</span>}
            </label>
          );
        }

        // Default: text
        return (
          <label key={field.id} data-approval-field-id={field.id} className="pl-field">
            <span className="pl-label">
              {field.label}
              {field.required && <span className="text-danger pl-approval-required-mark">*</span>}
            </span>
            <input
              type="text"
              className="pl-input"
              disabled={disabled}
              data-approval-field-control={field.id}
              placeholder={field.placeholder}
              value={typeof val === "string" ? val : val == null ? "" : String(val)}
              onChange={(e) => onChange(field.id, e.target.value)}
            />
            {field.description && <span className="muted pl-text-xs">{field.description}</span>}
            {err && <span className="text-danger pl-text-xs">{err}</span>}
          </label>
        );
      })}
    </div>
  );
}

/** Read-only summary of submitted form values on resolved approval cards. */
export function ApprovalResponseSummary({
  fields,
  responseValues,
}: {
  fields?: readonly ApprovalFieldSpec[];
  responseValues?: Record<string, unknown>;
}) {
  const { t } = useI18n();
  if (!responseValues || Object.keys(responseValues).length === 0) {
    return null;
  }

  const fieldMap = new Map<string, ApprovalFieldSpec>();
  for (const f of fields ?? []) {
    fieldMap.set(f.id, f);
  }

  const formatValue = (id: string, val: unknown): string => {
    const spec = fieldMap.get(id);
    if (spec?.type === "password") {
      return `••• (${t("approvals.form.masked")})`;
    }
    if (typeof val === "boolean") {
      return val ? t("approvals.form.booleanYes") : t("approvals.form.booleanNo");
    }
    if (Array.isArray(val)) {
      const optMap = new Map((spec?.options ?? []).map((o) => [o.value, o.label]));
      return val.map((v) => optMap.get(String(v)) ?? String(v)).join(", ");
    }
    if (spec?.type === "select" && typeof val === "string") {
      const matched = spec.options?.find((o) => o.value === val);
      return matched ? matched.label : val;
    }
    return String(val ?? "");
  };

  const entries = Object.entries(responseValues);

  return (
    <div className="pl-approval-response-summary">
      <div className="muted pl-font-medium pl-approval-response-title">
        {t("approvals.form.responseValuesTitle")}
      </div>
      <dl className="pl-approval-response-list">
        {entries.map(([key, val]) => {
          const spec = fieldMap.get(key);
          return (
            <div key={key} className="pl-approval-response-row">
              <dt className="muted pl-approval-response-label">{spec?.label ?? key}</dt>
              <dd
                className={
                  spec?.type === "number" || spec?.type === "password"
                    ? "mono pl-approval-response-val"
                    : "pl-approval-response-val"
                }
              >
                {formatValue(key, val)}
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}
