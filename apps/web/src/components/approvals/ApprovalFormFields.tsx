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

  return (
    <div
      className="pl-flex-col pl-gap-3"
      style={{
        marginTop: 12,
        padding: "12px 14px",
        borderRadius: 10,
        background: "var(--bg-subtle)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      {fields.map((field) => {
        const val = values[field.id];
        const err = errors[field.id];

        if (field.type === "boolean") {
          return (
            <div key={field.id} className="pl-flex-col pl-gap-1">
              <div className="pl-between pl-gap-2">
                <div className="pl-flex-col pl-min-w-0">
                  <span className="pl-font-medium pl-text-sm">
                    {field.label}
                    {field.required && (
                      <span className="text-danger" style={{ marginLeft: 4 }}>
                        *
                      </span>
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
            <div key={field.id} className="pl-field">
              <span className="pl-label">
                {field.label}
                {field.required && (
                  <span className="text-danger" style={{ marginLeft: 4 }}>
                    *
                  </span>
                )}
              </span>
              <div className="pl-row pl-gap-1-5 pl-flex-wrap">
                {(field.options ?? []).map((opt) => {
                  const active = selected.has(opt.value);
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={disabled}
                      onClick={() => toggleOpt(opt.value)}
                      style={{
                        padding: "5px 10px",
                        borderRadius: 999,
                        fontSize: "var(--text-xs)",
                        fontWeight: active ? 600 : 400,
                        cursor: disabled ? "not-allowed" : "pointer",
                        border: active
                          ? "1px solid var(--accent)"
                          : "1px solid var(--border-default)",
                        background: active
                          ? "color-mix(in srgb, var(--accent) 14%, transparent)"
                          : "var(--bg-elevated)",
                        color: active ? "var(--accent)" : "var(--text-primary)",
                        transition: "all 0.15s ease",
                      }}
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
            <label key={field.id} className="pl-field">
              <span className="pl-label">
                {field.label}
                {field.required && (
                  <span className="text-danger" style={{ marginLeft: 4 }}>
                    *
                  </span>
                )}
              </span>
              <select
                className="pl-select"
                disabled={disabled}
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
            <label key={field.id} className="pl-field">
              <span className="pl-label">
                {field.label}
                {field.required && (
                  <span className="text-danger" style={{ marginLeft: 4 }}>
                    *
                  </span>
                )}
              </span>
              <textarea
                className="pl-input"
                rows={3}
                disabled={disabled}
                placeholder={field.placeholder}
                value={typeof val === "string" ? val : val == null ? "" : String(val)}
                onChange={(e) => onChange(field.id, e.target.value)}
                style={{ resize: "vertical", minHeight: 72 }}
              />
              {field.description && <span className="muted pl-text-xs">{field.description}</span>}
              {err && <span className="text-danger pl-text-xs">{err}</span>}
            </label>
          );
        }

        if (field.type === "password") {
          const isShown = Boolean(revealed[field.id]);
          return (
            <label key={field.id} className="pl-field">
              <span className="pl-label">
                <Lock size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                {field.label}
                {field.required && (
                  <span className="text-danger" style={{ marginLeft: 4 }}>
                    *
                  </span>
                )}
              </span>
              <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
                <input
                  type={isShown ? "text" : "password"}
                  className="pl-input mono"
                  disabled={disabled}
                  autoComplete="off"
                  placeholder={field.placeholder}
                  value={typeof val === "string" ? val : val == null ? "" : String(val)}
                  onChange={(e) => onChange(field.id, e.target.value)}
                  style={{ width: "100%", paddingRight: 36 }}
                />
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={
                    isShown ? t("approvals.form.hideSecret") : t("approvals.form.showSecret")
                  }
                  onClick={() => setRevealed((prev) => ({ ...prev, [field.id]: !prev[field.id] }))}
                  style={{
                    position: "absolute",
                    right: 8,
                    background: "none",
                    border: "none",
                    color: "var(--text-muted)",
                    cursor: "pointer",
                    padding: 4,
                    display: "inline-flex",
                    alignItems: "center",
                  }}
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
            <label key={field.id} className="pl-field">
              <span className="pl-label">
                {field.label}
                {field.required && (
                  <span className="text-danger" style={{ marginLeft: 4 }}>
                    *
                  </span>
                )}
              </span>
              <input
                type="number"
                step="any"
                className="pl-input mono"
                disabled={disabled}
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
          <label key={field.id} className="pl-field">
            <span className="pl-label">
              {field.label}
              {field.required && (
                <span className="text-danger" style={{ marginLeft: 4 }}>
                  *
                </span>
              )}
            </span>
            <input
              type="text"
              className="pl-input"
              disabled={disabled}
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
    <div
      style={{
        marginTop: 8,
        padding: "8px 12px",
        borderRadius: 8,
        background: "var(--bg-subtle)",
        fontSize: "var(--text-xs)",
      }}
    >
      <div className="muted pl-font-medium" style={{ marginBottom: 6 }}>
        {t("approvals.form.responseValuesTitle")}
      </div>
      <div className="pl-flex-col pl-gap-1">
        {entries.map(([key, val]) => {
          const spec = fieldMap.get(key);
          return (
            <div key={key} className="pl-row pl-gap-2 pl-items-baseline pl-flex-wrap">
              <span className="muted" style={{ minWidth: 80 }}>
                {spec?.label ?? key}:
              </span>
              <span
                className={
                  spec?.type === "number" || spec?.type === "password" ? "mono" : undefined
                }
                style={{ wordBreak: "break-word" }}
              >
                {formatValue(key, val)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
