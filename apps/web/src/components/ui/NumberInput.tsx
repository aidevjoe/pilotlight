import { forwardRef, useState } from "react";
import { Input, type InputProps } from "./Input.js";

export interface NumberInputProps extends Omit<InputProps, "type" | "value" | "onChange"> {
  value: number;
  onChange: (next: number) => void;
  min?: number;
  max?: number;
  /** 输入清空或非法后失焦时的兜底值，默认回退为当前有效值 */
  fallback?: number;
  /** 是否取整，默认 true */
  integer?: boolean;
}

export const NumberInput = forwardRef<HTMLInputElement, NumberInputProps>(function NumberInput(
  {
    value,
    onChange,
    min,
    max,
    fallback,
    integer = true,
    size = "md",
    mono = true,
    invalid,
    className = "",
    onFocus,
    onBlur,
    onKeyDown,
    ...rest
  },
  ref,
) {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(() => String(value));

  const normalize = (n: number): number => {
    let next = integer ? Math.round(n) : n;
    if (typeof min === "number" && next < min) next = min;
    if (typeof max === "number" && next > max) next = max;
    return next;
  };

  const commit = (raw: string) => {
    const trimmed = raw.trim();
    const parsed = trimmed === "" ? Number.NaN : Number(trimmed);
    const base = Number.isFinite(parsed) ? parsed : (fallback ?? value);
    const next = normalize(base);
    setDraft(String(next));
    if (next !== value) {
      onChange(next);
    }
  };

  return (
    <Input
      inputMode={integer ? "numeric" : "decimal"}
      {...rest}
      ref={ref}
      type="number"
      size={size}
      mono={mono}
      invalid={invalid}
      min={min}
      max={max}
      className={className}
      value={focused ? draft : String(value)}
      onFocus={(e) => {
        setFocused(true);
        setDraft(String(value));
        onFocus?.(e);
      }}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        if (raw.trim() === "") return;
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) return;
        if (typeof min === "number" && parsed < min) return;
        if (typeof max === "number" && parsed > max) return;
        const next = integer ? Math.round(parsed) : parsed;
        if (next !== value) {
          onChange(next);
        }
      }}
      onBlur={(e) => {
        commit(draft);
        setFocused(false);
        onBlur?.(e);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          commit(draft);
        }
        onKeyDown?.(e);
      }}
    />
  );
});
