import { Eye, EyeOff } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { Input } from "./Input.js";
import { Textarea } from "./Textarea.js";

function defaultMaskMultiline(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const first = lines[0] ?? "";
  const last = lines[lines.length - 1] ?? "";
  if (lines.length >= 2 && first.startsWith("-----BEGIN") && last.startsWith("-----END")) {
    return `${first}\n••••••••••••\n${last}`;
  }
  if (trimmed.length <= 8) return "••••••";
  return `${trimmed.slice(0, 4)}••••••${trimmed.slice(-4)}`;
}

export interface SecretInputProps {
  /** 用户当前输入的草稿值；编辑已有密钥且未修改时为空字符串。 */
  value: string;
  onChange: (next: string) => void;
  /** 服务端返回的中间脱敏预览（如 sk-3••••••7391）；有值即表示服务端已配置。 */
  savedMasked?: string;
  /** 点击小眼睛查看已保存明文时的按需拉取回调。 */
  onRevealSaved?: () => Promise<string>;
  /** 多行密钥模式（例如 SSH PEM 私钥），默认显示头尾脱敏预览，切换按钮位于标签行右侧避免与滚动条重叠。 */
  multiline?: boolean;
  /** 多行模式下渲染在顶部的字段标签，与查看明文/隐藏按钮同行对齐。 */
  label?: ReactNode;
  /** 多行模式下未展开明文时用于脱敏当前草稿值的格式化函数。 */
  formatMasked?: (raw: string) => string;
  rows?: number;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  mono?: boolean;
  autoComplete?: string;
  ariaLabel?: string;
  id?: string;
  name?: string;
  required?: boolean;
  invalid?: boolean;
  [dataAttr: `data-${string}`]: string | undefined;
}

/**
 * 统一的密钥/密码输入框：
 * - 单行模式：未输入新值且存在已保存密钥时默认显示中间打码预览（savedMasked）；右侧小眼睛切换明文/密文
 * - 多行模式：收起态保留 PEM 头尾、隐藏主体（避免整片黑点与滚动条遮挡眼睛图标），顶部操作按钮切换完整明文
 * - 仅在用户实际编辑输入框内容时调用 onChange，避免查看明文误触发覆盖保存
 */
export function SecretInput({
  value,
  onChange,
  savedMasked,
  onRevealSaved,
  multiline = false,
  label,
  formatMasked,
  rows = 5,
  disabled = false,
  placeholder,
  className = "",
  mono = true,
  autoComplete = "new-password",
  ariaLabel,
  id,
  name,
  required,
  invalid,
  ...dataAttrs
}: SecretInputProps) {
  const { t } = useI18n();
  const { pushToast } = useAppStore();
  const [revealed, setRevealed] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [revealedSavedValue, setRevealedSavedValue] = useState<string | null>(null);
  const hasSavedValue = Boolean(savedMasked);

  // 当目标记录切换或保存状态变化时重置已缓存的明文状态
  useEffect(() => {
    void savedMasked;
    setRevealed(false);
    setRevealedSavedValue(null);
  }, [savedMasked]);

  const showingSavedPlaintext =
    revealed && value === "" && hasSavedValue && revealedSavedValue !== null;
  const displayValue = showingSavedPlaintext ? revealedSavedValue : value;
  const inputType = revealed ? "text" : "password";

  const effectivePlaceholder =
    value === "" && hasSavedValue && !disabled ? savedMasked || placeholder : placeholder;

  const canToggle = !disabled && (value.length > 0 || (hasSavedValue && Boolean(onRevealSaved)));

  const handleToggle = async () => {
    if (disabled || revealing) return;
    if (revealed) {
      setRevealed(false);
      return;
    }
    if (value.length > 0) {
      setRevealed(true);
      return;
    }
    if (hasSavedValue && onRevealSaved) {
      if (revealedSavedValue !== null) {
        setRevealed(true);
        return;
      }
      setRevealing(true);
      try {
        const plain = await onRevealSaved();
        setRevealedSavedValue(plain);
        setRevealed(true);
      } catch (err) {
        pushToast(t("common.revealFailed"), {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setRevealing(false);
      }
    }
  };

  const toggleLabel = revealed ? t("common.hideSecret") : t("common.revealSecret");

  if (multiline) {
    const isCollapsedDraft = !revealed && value.trim().length > 0;
    const maskedDraft = isCollapsedDraft ? (formatMasked ?? defaultMaskMultiline)(value) : "";

    return (
      <div className="pl-stack pl-stack-sm pl-w-full">
        {(label || canToggle) && (
          <div className="pl-between pl-gap-2">
            {label ? <span className="pl-label pl-mb-0">{label}</span> : <span />}
            {canToggle && (
              <button
                type="button"
                disabled={revealing}
                onClick={() => void handleToggle()}
                aria-label={toggleLabel}
                title={toggleLabel}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  border: 0,
                  borderRadius: "var(--radius-sm)",
                  background: "transparent",
                  color: "var(--text-muted)",
                  cursor: revealing ? "wait" : "pointer",
                  padding: "2px 4px",
                  fontSize: "var(--text-xs)",
                  lineHeight: 1.2,
                }}
              >
                {revealed ? <EyeOff size={13} /> : <Eye size={13} />}
                <span>{toggleLabel}</span>
              </button>
            )}
          </div>
        )}
        <Textarea
          {...dataAttrs}
          id={id}
          name={name}
          required={required}
          invalid={invalid}
          mono={mono}
          rows={rows}
          className={className}
          style={{
            width: "100%",
            fontSize: "var(--text-xs)",
            ...(isCollapsedDraft ? { color: "var(--text-secondary)" } : {}),
          }}
          disabled={disabled}
          readOnly={isCollapsedDraft}
          aria-label={ariaLabel}
          placeholder={effectivePlaceholder}
          value={isCollapsedDraft ? maskedDraft : displayValue}
          onPaste={(e) => {
            if (disabled) return;
            if (!revealed) {
              const pasted = e.clipboardData.getData("text");
              if (pasted.trim().length > 0) {
                e.preventDefault();
                onChange(pasted);
              }
            }
          }}
          onKeyDown={(e) => {
            if (isCollapsedDraft && (e.key === "Backspace" || e.key === "Delete")) {
              e.preventDefault();
              onChange("");
            }
          }}
          onChange={(e) => {
            if (isCollapsedDraft) return;
            if (!revealed && value === "" && e.target.value.length > 0) {
              setRevealed(true);
            }
            onChange(e.target.value);
          }}
        />
      </div>
    );
  }

  return (
    <div className="pl-relative pl-flex pl-items-center pl-w-full">
      <Input
        {...dataAttrs}
        id={id}
        name={name}
        required={required}
        invalid={invalid}
        mono={mono}
        clearable={false}
        type={inputType}
        className={className}
        style={{ width: "100%", paddingRight: 34 }}
        autoComplete={autoComplete}
        disabled={disabled}
        aria-label={ariaLabel}
        placeholder={effectivePlaceholder}
        value={displayValue}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
      {canToggle && (
        <button
          type="button"
          disabled={revealing}
          onClick={() => void handleToggle()}
          aria-label={toggleLabel}
          title={toggleLabel}
          style={{
            position: "absolute",
            right: 6,
            top: "50%",
            transform: "translateY(-50%)",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            width: 24,
            height: 24,
            border: 0,
            borderRadius: "var(--radius-sm)",
            background: "transparent",
            color: "var(--text-muted)",
            cursor: revealing ? "wait" : "pointer",
            padding: 0,
          }}
        >
          {revealed ? <EyeOff size={14} /> : <Eye size={14} />}
        </button>
      )}
    </div>
  );
}
