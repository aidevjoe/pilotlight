import { ToggleSwitch } from "../ui/index.js";

export interface ScriptParamPropertySchema {
  type: "string" | "number" | "integer" | "boolean";
  title?: string;
  description?: string;
  default?: unknown;
  enum?: Array<string | number>;
  minimum?: number;
  maximum?: number;
}

export interface ScriptParamsSchema {
  type?: "object";
  properties?: Record<string, ScriptParamPropertySchema>;
  required?: string[];
}

export function hasScriptParams(schema?: ScriptParamsSchema): boolean {
  return Boolean(schema?.properties && Object.keys(schema.properties).length > 0);
}

export function hasMissingRequiredParams(
  schema?: ScriptParamsSchema,
  values?: Record<string, unknown>,
): boolean {
  if (!schema?.required || schema.required.length === 0) {
    return false;
  }
  const source = values ?? {};
  return schema.required.some((key) => {
    const val = source[key];
    return val === undefined || val === null || val === "";
  });
}

export function buildDefaultScriptParams(schema?: ScriptParamsSchema): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!schema?.properties) {
    return out;
  }
  for (const [key, prop] of Object.entries(schema.properties)) {
    if (prop.default !== undefined) {
      out[key] = prop.default;
    } else if (prop.type === "boolean") {
      out[key] = false;
    } else if (prop.enum && prop.enum.length > 0) {
      out[key] = prop.enum[0];
    }
  }
  return out;
}

const STORAGE_PREFIX = "pilot.scriptParams:";

export function loadSavedScriptParams(
  storageKey: string,
  schema?: ScriptParamsSchema,
): Record<string, unknown> {
  const defaults = buildDefaultScriptParams(schema);
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${storageKey}`);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return defaults;
    }
    return { ...defaults, ...(parsed as Record<string, unknown>) };
  } catch {
    return defaults;
  }
}

export function saveScriptParams(storageKey: string, params: Record<string, unknown>): void {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${storageKey}`, JSON.stringify(params));
  } catch {
    // 忽略浏览器存储配额限制
  }
}

export function ScriptParamsForm({
  schema,
  value,
  onChange,
}: {
  schema: ScriptParamsSchema;
  value: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
}) {
  const properties = schema.properties ?? {};
  const requiredSet = new Set(schema.required ?? []);
  const entries = Object.entries(properties);

  if (entries.length === 0) {
    return null;
  }

  const updateField = (key: string, nextVal: unknown) => {
    onChange({ ...value, [key]: nextVal });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {entries.map(([key, prop]) => {
        const label = prop.title ?? key;
        const isRequired = requiredSet.has(key);
        const cur = value[key];

        if (prop.type === "boolean") {
          return (
            <div
              key={key}
              className="pl-field"
              style={{
                padding: "10px 12px",
                borderRadius: 8,
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="pl-between">
                <span style={{ fontWeight: 600, fontSize: 13 }}>
                  {label}
                  {isRequired && (
                    <span className="text-danger" style={{ marginLeft: 4 }}>
                      *
                    </span>
                  )}
                </span>
                <ToggleSwitch
                  checked={Boolean(cur)}
                  ariaLabel={label}
                  onChange={(next) => updateField(key, next)}
                />
              </div>
              {prop.description && (
                <span className="muted" style={{ fontSize: 12 }}>
                  {prop.description}
                </span>
              )}
            </div>
          );
        }

        if (Array.isArray(prop.enum) && prop.enum.length > 0) {
          return (
            <label key={key} className="pl-field">
              <span className="pl-label">
                {label}
                {isRequired && (
                  <span className="text-danger" style={{ marginLeft: 4 }}>
                    *
                  </span>
                )}
              </span>
              <select
                className="pl-select"
                value={String(cur ?? prop.enum[0] ?? "")}
                onChange={(e) => {
                  const raw = e.target.value;
                  const matched = prop.enum?.find((opt) => String(opt) === raw);
                  updateField(key, matched ?? raw);
                }}
              >
                {prop.enum.map((opt) => (
                  <option key={String(opt)} value={String(opt)}>
                    {String(opt)}
                  </option>
                ))}
              </select>
              {prop.description && (
                <span className="muted" style={{ fontSize: 12 }}>
                  {prop.description}
                </span>
              )}
            </label>
          );
        }

        if (prop.type === "integer" || prop.type === "number") {
          const numVal = cur === undefined || cur === null ? "" : String(cur);
          return (
            <label key={key} className="pl-field">
              <span className="pl-label">
                {label}
                {isRequired && (
                  <span className="text-danger" style={{ marginLeft: 4 }}>
                    *
                  </span>
                )}
              </span>
              <input
                type="number"
                className="pl-input mono"
                value={numVal}
                min={prop.minimum}
                max={prop.maximum}
                step={prop.type === "integer" ? 1 : "any"}
                onChange={(e) => {
                  const raw = e.target.value;
                  if (raw === "") {
                    updateField(key, undefined);
                    return;
                  }
                  const parsed =
                    prop.type === "integer" ? Number.parseInt(raw, 10) : Number.parseFloat(raw);
                  if (!Number.isNaN(parsed)) {
                    updateField(key, parsed);
                  }
                }}
              />
              {prop.description && (
                <span className="muted" style={{ fontSize: 12 }}>
                  {prop.description}
                </span>
              )}
            </label>
          );
        }

        return (
          <label key={key} className="pl-field">
            <span className="pl-label">
              {label}
              {isRequired && (
                <span className="text-danger" style={{ marginLeft: 4 }}>
                  *
                </span>
              )}
            </span>
            <input
              type="text"
              className="pl-input"
              value={typeof cur === "string" ? cur : cur === undefined ? "" : String(cur)}
              onChange={(e) => updateField(key, e.target.value)}
            />
            {prop.description && (
              <span className="muted" style={{ fontSize: 12 }}>
                {prop.description}
              </span>
            )}
          </label>
        );
      })}
    </div>
  );
}
