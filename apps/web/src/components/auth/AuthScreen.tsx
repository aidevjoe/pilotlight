import { ExternalLink, KeyRound, Languages, Moon, ShieldCheck, Sun } from "lucide-react";
import { type FormEvent, useEffect, useId, useState } from "react";
import { ApiError, api } from "../../lib/api/client.js";
import { formatApiError } from "../../lib/api/errors.js";
import { useAuth } from "../../lib/auth-context.js";
import { getResetPasswordDocUrl } from "../../lib/docs.js";
import { type TranslateFn, useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { Button, FormErrorBanner, Input, SecretInput } from "../ui/index.js";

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

/**
 * 控制台登录与首次管理员初始化界面（支持浏览器与 1Password 等密码管理器自动填充）。
 */
export function AuthScreen() {
  const { locale, setPreference, t, formatTime } = useI18n();
  const { authState, refreshAuthState } = useAuth();
  const passwordId = useId();
  const confirmPasswordId = useId();
  const { refreshStatus, refreshDevices, pushToast, resolvedTheme, setTheme } = useAppStore();
  const isSetup = authState.needsSetup || !authState.hasAdmin;

  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [submitting, setSubmitting] = useState(false);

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
            <Input
              name="username"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="admin"
              required
            />
          </label>

          <div className="pl-field">
            <label htmlFor={passwordId} className="pl-label">
              {isSetup ? t("auth.setupPasswordLabel") : t("auth.passwordLabel")}
            </label>
            <SecretInput
              id={passwordId}
              mono={false}
              name="password"
              autoComplete={isSetup ? "new-password" : "current-password"}
              value={password}
              onChange={setPassword}
              placeholder={t("auth.passwordPlaceholder")}
              ariaLabel={isSetup ? t("auth.setupPasswordLabel") : t("auth.passwordLabel")}
              required
            />
          </div>

          {isSetup && (
            <div className="pl-field">
              <label htmlFor={confirmPasswordId} className="pl-label">
                {t("auth.confirmPasswordLabel")}
              </label>
              <SecretInput
                id={confirmPasswordId}
                mono={false}
                name="confirmPassword"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={setConfirmPassword}
                placeholder={t("auth.confirmPasswordPlaceholder")}
                ariaLabel={t("auth.confirmPasswordLabel")}
                required
              />
            </div>
          )}

          <FormErrorBanner message={displayError} />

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
            <a
              href={getResetPasswordDocUrl(locale)}
              target="_blank"
              rel="noopener noreferrer"
              className="pl-auth-reset-link"
            >
              {t("auth.forgotToggle")}
              <ExternalLink size={12} aria-hidden="true" />
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
