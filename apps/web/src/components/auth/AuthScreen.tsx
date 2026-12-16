import {
  AlertCircle,
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Languages,
  Moon,
  ShieldCheck,
  Sun,
} from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { ApiError, api } from "../../lib/api/client.js";
import { formatApiError } from "../../lib/api/errors.js";
import { useAuth } from "../../lib/auth-context.js";
import { type TranslateFn, useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { Button } from "../ui/index.js";

function formatLockoutText(
  resetAt: number,
  nowMs: number,
  formatTime: (value?: string | number | Date | null) => string,
  t: TranslateFn,
): string {
  const clock = formatTime(resetAt);
  const sec = Math.max(1, Math.ceil((resetAt - nowMs) / 1000));
  const mins = Math.floor(sec / 60);
  const remSec = sec % 60;
  const wait =
    mins > 0 && remSec > 0
      ? t("auth.lockoutMinSec", { mins, secs: remSec })
      : mins > 0
        ? t("auth.lockoutMin", { mins })
        : t("auth.lockoutSec", { secs: remSec });
  return t("auth.lockoutMsg", { clock, wait });
}

const RESET_PASSWORD_CMD =
  "node apps/cli/dist/index.js auth:reset-password --password <new-password>";

/**
 * 控制台登录与首次管理员初始化界面（支持浏览器与 1Password 等密码管理器自动填充）。
 */
export function AuthScreen() {
  const { locale, setPreference, t, formatTime } = useI18n();
  const { authState, refreshAuthState } = useAuth();
  const { refreshStatus, refreshDevices, pushToast, resolvedTheme, setTheme } = useAppStore();
  const isSetup = authState.needsSetup || !authState.hasAdmin;

  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [submitting, setSubmitting] = useState(false);
  const [showResetHelp, setShowResetHelp] = useState(false);
  const [resetCmdCopied, setResetCmdCopied] = useState(false);

  const handleCopyResetCmd = () => {
    void navigator.clipboard
      ?.writeText(RESET_PASSWORD_CMD)
      .then(() => {
        setResetCmdCopied(true);
        pushToast(t("common.copied"), { tone: "success" });
        window.setTimeout(() => setResetCmdCopied(false), 1400);
      })
      .catch(() => pushToast(t("common.copyFailed"), { tone: "warn" }));
  };

  const isLocked = lockedUntil !== null && lockedUntil > nowMs;

  useEffect(() => {
    if (!lockedUntil) return;
    if (lockedUntil <= Date.now()) {
      setLockedUntil(null);
      setError(null);
      return;
    }
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (lockedUntil <= now) {
        setLockedUntil(null);
        setError(null);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockedUntil]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isLocked) return;
    setError(null);
    const cleanUser = username.trim();
    if (isSetup) {
      if (cleanUser.length < 2) {
        setError(t("auth.errUsernameMin"));
        return;
      }
      if (password.length < 8) {
        setError(t("auth.errPasswordMin"));
        return;
      }
      if (password !== confirmPassword) {
        setError(t("auth.errPasswordMismatch"));
        return;
      }
    } else if (!cleanUser || !password) {
      setError(t("auth.errRequired"));
      return;
    }

    setSubmitting(true);
    try {
      if (isSetup) {
        await api.setupAdmin(cleanUser, password);
        pushToast(t("auth.toastSetupDone"), { tone: "success" });
      } else {
        await api.login(cleanUser, password);
        pushToast(t("auth.toastLoginDone"), { tone: "success" });
      }
      setLockedUntil(null);
      await refreshAuthState();
      await Promise.all([refreshStatus(), refreshDevices()]);
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.status === 429 &&
        err.payload &&
        typeof err.payload === "object"
      ) {
        const payload = err.payload as { resetAt?: unknown };
        if (typeof payload.resetAt === "number" && payload.resetAt > Date.now()) {
          const now = Date.now();
          setNowMs(now);
          setLockedUntil(payload.resetAt);
          setError(null);
          return;
        }
      }
      setError(formatApiError(err, t, { context: isSetup ? "setup" : "login" }));
    } finally {
      setSubmitting(false);
    }
  };

  const displayError =
    isLocked && lockedUntil ? formatLockoutText(lockedUntil, nowMs, formatTime, t) : error;

  return (
    <div className="pl-auth-page">
      <div className="pl-card pl-auth-card">
        <div className="pl-auth-toolbar">
          <Button
            size="sm"
            variant="ghost"
            aria-label={t("auth.switchLangAria")}
            onClick={() => setPreference(locale === "zh-CN" ? "en-US" : "zh-CN")}
          >
            <Languages size={14} aria-hidden="true" />
            <span>{locale === "zh-CN" ? "EN" : "中文"}</span>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            aria-label={resolvedTheme === "dark" ? t("nav.switchToLight") : t("nav.switchToDark")}
            title={resolvedTheme === "dark" ? t("nav.switchToLight") : t("nav.switchToDark")}
            onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
          >
            {resolvedTheme === "dark" ? (
              <Sun size={14} aria-hidden="true" />
            ) : (
              <Moon size={14} aria-hidden="true" />
            )}
          </Button>
        </div>
        <div className="pl-auth-head">
          <img src="/logo.svg" alt="Pilotlight Logo" className="pl-auth-logo" />
          <div>
            <h1 className="pl-auth-title">
              {isSetup ? t("auth.setupTitle") : t("auth.loginTitle")}
            </h1>
            <p className="pl-auth-sub">
              {isSetup ? t("auth.setupSubtitle") : t("auth.loginSubtitle")}
            </p>
          </div>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="pl-auth-form">
          <label className="pl-field">
            <span className="pl-label">{t("auth.usernameLabel")}</span>
            <input
              className="pl-input"
              name="username"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="admin"
              required
            />
          </label>

          <label className="pl-field">
            <span className="pl-label">
              {isSetup ? t("auth.setupPasswordLabel") : t("auth.passwordLabel")}
            </span>
            <div className="pl-auth-pw-wrap">
              <input
                className="pl-input"
                style={{ paddingRight: 38 }}
                type={showPassword ? "text" : "password"}
                name="password"
                autoComplete={isSetup ? "new-password" : "current-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t("auth.passwordPlaceholder")}
                required
              />
              <button
                type="button"
                className="pl-auth-pw-toggle"
                aria-label={showPassword ? t("auth.hidePassword") : t("auth.showPassword")}
                title={showPassword ? t("auth.hidePassword") : t("auth.showPassword")}
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
          </label>

          {isSetup && (
            <label className="pl-field">
              <span className="pl-label">{t("auth.confirmPasswordLabel")}</span>
              <input
                className="pl-input"
                type={showPassword ? "text" : "password"}
                name="confirmPassword"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder={t("auth.confirmPasswordPlaceholder")}
                required
              />
            </label>
          )}

          {displayError && (
            <div role="alert" className="pl-diag-alert" data-tone="danger">
              <AlertCircle size={15} className="pl-diag-alert-icon" aria-hidden="true" />
              <span>{displayError}</span>
            </div>
          )}

          <Button
            type="submit"
            variant="primary"
            loading={submitting}
            disabled={submitting || isLocked}
            style={{ width: "100%", marginTop: 4, minHeight: 38 }}
          >
            {!submitting && (isSetup ? <ShieldCheck size={15} /> : <KeyRound size={15} />)}
            {submitting
              ? t("auth.submitting")
              : isLocked
                ? t("auth.locked")
                : isSetup
                  ? t("auth.submitSetup")
                  : t("auth.submitLogin")}
          </Button>
        </form>

        {!isSetup && (
          <div className="pl-auth-reset">
            <button
              type="button"
              className="pl-auth-reset-toggle"
              aria-expanded={showResetHelp}
              onClick={() => setShowResetHelp((v) => !v)}
            >
              {t("auth.forgotToggle")}
            </button>
            {showResetHelp && (
              <>
                <span className="muted">{t("auth.forgotHintPrefix")}</span>
                <div className="pl-auth-reset-cmd">
                  <code className="mono">{RESET_PASSWORD_CMD}</code>
                  <button
                    type="button"
                    className="pl-diag-copy-btn"
                    title={t("common.copy")}
                    aria-label={t("common.copy")}
                    onClick={handleCopyResetCmd}
                  >
                    {resetCmdCopied ? <Check size={12} /> : <Copy size={12} />}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
