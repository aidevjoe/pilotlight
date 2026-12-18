import { Check, Copy } from "lucide-react";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useI18n } from "../../lib/i18n/index.js";

async function writeTextToClipboard(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  if (typeof document === "undefined") {
    throw new Error("Clipboard API unavailable");
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(ta);
  if (!ok) {
    throw new Error("execCommand copy failed");
  }
}

export interface CopyButtonProps {
  value: string;
  label?: string;
  copiedLabel?: string;
  variant?: "default" | "ghost";
  size?: "sm" | "md";
  iconSize?: number;
  resetMs?: number;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  onCopied?: (value: string) => void;
  onCopyError?: (err: unknown) => void;
}

/**
 * 统一的纯图标复制按钮：
 * - 支持 Clipboard API 与 HTTP 局域网下的 execCommand 回退
 * - 点击后切换为绿色勾选反馈并在 resetMs 后自动恢复
 * - 默认提供 title 与 aria-label，避免纯图标按钮缺失可访问性说明
 */
export function CopyButton({
  value,
  label,
  copiedLabel,
  variant = "default",
  size = "sm",
  iconSize = 13,
  resetMs = 1500,
  disabled = false,
  className = "",
  style,
  onCopied,
  onCopyError,
}: CopyButtonProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    if (disabled || !value) return;
    try {
      await writeTextToClipboard(value);
      setCopied(true);
      onCopied?.(value);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setCopied(false);
      }, resetMs);
    } catch (err) {
      onCopyError?.(err);
    }
  };

  const activeLabel = copied ? (copiedLabel ?? t("common.copied")) : (label ?? t("common.copy"));

  const cls = [
    "pl-btn",
    variant === "ghost" ? "pl-btn-ghost" : "",
    size === "sm" ? "pl-btn-sm" : "",
    "pl-btn-icon",
    "pl-copy-btn",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button
      type="button"
      className={cls}
      data-copied={copied || undefined}
      disabled={disabled || !value}
      title={activeLabel}
      aria-label={activeLabel}
      style={style}
      onClick={() => void handleCopy()}
    >
      {copied ? (
        <Check size={iconSize} aria-hidden="true" />
      ) : (
        <Copy size={iconSize} aria-hidden="true" />
      )}
    </button>
  );
}
