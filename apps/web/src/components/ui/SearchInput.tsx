import { Search, X } from "lucide-react";
import type { CSSProperties, InputHTMLAttributes } from "react";
import { useRef } from "react";
import { useI18n } from "../../lib/i18n/index.js";

export interface SearchInputProps
  extends Omit<
    InputHTMLAttributes<HTMLInputElement>,
    "type" | "size" | "value" | "onChange" | "className" | "style"
  > {
  value: string;
  onChange: (next: string) => void;
  size?: "md" | "sm" | "xs";
  width?: "auto" | "toolbar" | "compact" | "fill";
  clearable?: boolean;
  ariaLabel?: string;
  className?: string;
  inputClassName?: string;
  style?: CSSProperties;
}

/** 统一搜索框：自带左侧搜索图标与右侧清空按钮，支持 md(38px) / sm(32px) / xs(30px) 高度与 toolbar(260px) / compact(220px) / fill(100%) 语义宽度 */
export function SearchInput({
  value,
  onChange,
  size = "md",
  width = "auto",
  clearable = true,
  ariaLabel,
  className = "",
  inputClassName = "",
  style,
  disabled = false,
  ...rest
}: SearchInputProps) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const showClear = clearable && !disabled && value.length > 0;
  const wrapClass = [
    "pl-search-input-wrap",
    size !== "md" ? `pl-search-input-wrap--${size}` : "",
    width !== "auto" ? `pl-search-input-wrap--${width}` : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={wrapClass} style={style}>
      <Search size={size === "xs" ? 13 : 14} className="pl-search-input-icon" aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        enterKeyHint="search"
        className={[
          "pl-input",
          "pl-search-input",
          showClear ? "pl-search-input--clearable" : "",
          inputClassName,
        ]
          .filter(Boolean)
          .join(" ")}
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.value)}
        {...rest}
      />
      {showClear && (
        <button
          type="button"
          className="pl-search-input-clear"
          aria-label={t("common.clear")}
          onClick={() => {
            onChange("");
            inputRef.current?.focus();
          }}
        >
          <X size={13} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
