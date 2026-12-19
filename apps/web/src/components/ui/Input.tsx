import { X } from "lucide-react";
import { type CSSProperties, forwardRef, type InputHTMLAttributes, useRef } from "react";
import { useI18n } from "../../lib/i18n/index.js";

const CLEARABLE_TYPES = new Set(["text", "url", "email", "search", "tel"]);

const WRAPPER_STYLE_KEYS = new Set<keyof CSSProperties>([
  "width",
  "minWidth",
  "maxWidth",
  "flex",
  "flexGrow",
  "flexShrink",
  "flexBasis",
  "alignSelf",
  "gridColumn",
  "gridRow",
  "gridArea",
  "position",
  "top",
  "right",
  "bottom",
  "left",
  "inset",
  "zIndex",
  "margin",
  "marginTop",
  "marginRight",
  "marginBottom",
  "marginLeft",
  "marginInline",
  "marginInlineStart",
  "marginInlineEnd",
  "marginBlock",
  "marginBlockStart",
  "marginBlockEnd",
]);

function splitLayoutStyle(style: CSSProperties | undefined): {
  wrapperStyle: CSSProperties | undefined;
  inputStyle: CSSProperties | undefined;
} {
  if (!style) return { wrapperStyle: undefined, inputStyle: undefined };
  const wrapperStyle: Record<string, unknown> = {};
  const inputStyle: Record<string, unknown> = {};
  let hasWrap = false;
  let hasInput = false;
  for (const [k, v] of Object.entries(style)) {
    if (WRAPPER_STYLE_KEYS.has(k as keyof CSSProperties)) {
      wrapperStyle[k] = v;
      hasWrap = true;
    } else {
      inputStyle[k] = v;
      hasInput = true;
    }
  }
  return {
    wrapperStyle: hasWrap ? (wrapperStyle as CSSProperties) : undefined,
    inputStyle: hasInput ? (inputStyle as CSSProperties) : undefined,
  };
}

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  size?: "md" | "sm";
  mono?: boolean;
  invalid?: boolean;
  clearable?: boolean;
  onClear?: () => void;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    size = "md",
    mono = false,
    invalid,
    clearable,
    onClear,
    className = "",
    style,
    type,
    "aria-invalid": ariaInvalid,
    value,
    disabled,
    readOnly,
    onChange,
    ...rest
  },
  ref,
) {
  const { t } = useI18n();
  const innerRef = useRef<HTMLInputElement | null>(null);

  const setRefs = (el: HTMLInputElement | null) => {
    innerRef.current = el;
    if (typeof ref === "function") {
      ref(el);
    } else if (ref) {
      ref.current = el;
    }
  };

  const normalizedType = (type ?? "text").toLowerCase();
  const isClearable =
    clearable !== undefined
      ? clearable
      : CLEARABLE_TYPES.has(normalizedType) && value !== undefined;

  const hasValue = value !== undefined && value !== null && String(value).length > 0;
  const showClear = isClearable && !disabled && !readOnly && hasValue;

  const cls = [
    "pl-input",
    size === "sm" ? "pl-input--sm" : "",
    mono ? "mono" : "",
    showClear ? "pl-input--clearable" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  if (!isClearable) {
    return (
      <input
        ref={ref}
        type={type}
        className={cls}
        style={style}
        aria-invalid={invalid ? true : ariaInvalid}
        value={value}
        disabled={disabled}
        readOnly={readOnly}
        onChange={onChange}
        {...rest}
      />
    );
  }

  const { wrapperStyle, inputStyle } = splitLayoutStyle(style);

  return (
    <div className="pl-input-clear-wrap" style={wrapperStyle}>
      <input
        ref={setRefs}
        type={type}
        className={cls}
        style={inputStyle}
        aria-invalid={invalid ? true : ariaInvalid}
        value={value}
        disabled={disabled}
        readOnly={readOnly}
        onChange={onChange}
        {...rest}
      />
      {showClear && (
        <button
          type="button"
          className="pl-search-input-clear"
          aria-label={t("common.clear")}
          onClick={() => {
            if (onClear) {
              onClear();
            } else if (innerRef.current) {
              const el = innerRef.current;
              const setter = Object.getOwnPropertyDescriptor(
                HTMLInputElement.prototype,
                "value",
              )?.set;
              if (setter) {
                setter.call(el, "");
              } else {
                el.value = "";
              }
              el.dispatchEvent(new Event("input", { bubbles: true }));
            }
            innerRef.current?.focus();
          }}
        >
          <X size={13} aria-hidden="true" />
        </button>
      )}
    </div>
  );
});
