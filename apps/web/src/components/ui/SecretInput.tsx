import { Eye, EyeOff } from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";

export interface SecretInputProps {
  /** 用户当前输入的草稿值；编辑已有密钥且未修改时为空字符串。 */
  value: string;
  onChange: (next: string) => void;
  /** 服务端返回的中间脱敏预览（如 sk-3***7391）；有值即表示服务端已配置。 */
  savedMasked?: string;
  /** 点击小眼睛查看已保存明文时的按需拉取回调。 */
  onRevealSaved?: () => Promise<string>;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  autoComplete?: string;
  ariaLabel?: string;
}

/**
 * 统一的密钥/密码输入框：
 * - 未输入新值且存在已保存密钥时，默认显示中间打码预览（savedMasked）
 * - 点击右侧小眼睛：若正在输入则切换明文/密文；若查看已保存密钥则按需请求后端明文并展示
 * - 仅在用户实际编辑输入框内容时调用 onChange，避免查看明文误触发覆盖保存
 */
export function SecretInput({
  value,
  onChange,
  savedMasked,
  onRevealSaved,
  disabled = false,
  placeholder,
  className = "pl-input mono",
  autoComplete = "new-password",
  ariaLabel,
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

  return (
    <div style={{ position: "relative", display: "flex", alignItems: "center", width: "100%" }}>
      <input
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
