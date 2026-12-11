import { Eye, EyeOff, KeyRound, ShieldCheck } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { ApiError, api } from "../../lib/api/client.js";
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

/**
 * 控制台登录与首次管理员初始化界面（支持浏览器与 1Password 等密码管理器自动填充）。
 */
export function AuthScreen() {
  const { t, formatTime } = useI18n();
  const { authState, refreshAuthState } = useAuth();
  const { refreshStatus, refreshDevices, pushToast } = useAppStore();
  const isSetup = authState.needsSetup || !authState.hasAdmin;

  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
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
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const displayError =
    isLocked && lockedUntil ? formatLockoutText(lockedUntil, nowMs, formatTime, t) : error;

  return (
    <div
      style={{
        minHeight: "100dvh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
        background: "var(--bg-canvas)",
      }}
    >
      <div
        className="pl-card"
        style={{
          width: "min(400px, 100%)",
          padding: 28,
          gap: 18,
          boxShadow: "var(--shadow-lg)",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
          <img
            src="/logo.svg"
            alt="Pilotlight Logo"
            style={{ width: 72, height: 72, borderRadius: 16 }}
          />
          <div style={{ textAlign: "center" }}>
            <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>
              {isSetup ? t("auth.setupTitle") : t("auth.loginTitle")}
            </h1>
            <p className="muted" style={{ margin: "6px 0 0", fontSize: 13 }}>
              {isSetup ? t("auth.setupSubtitle") : t("auth.loginSubtitle")}
            </p>
          </div>
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          style={{ display: "flex", flexDirection: "column", gap: 12 }}
        >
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
            <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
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
                aria-label={showPassword ? t("auth.hidePassword") : t("auth.showPassword")}
                title={showPassword ? t("auth.hidePassword") : t("auth.showPassword")}
                onClick={() => setShowPassword((v) => !v)}
                style={{
                  position: "absolute",
                  right: 6,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: 28,
                  height: 28,
                  border: 0,
                  borderRadius: 6,
                  background: "transparent",
                  color: "var(--text-muted)",
                }}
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
            <div
              role="alert"
              style={{
                padding: "8px 10px",
                borderRadius: 8,
                fontSize: 12.5,
                background: "var(--status-danger-soft)",
                color: "var(--status-danger)",
              }}
            >
              {displayError}
            </div>
          )}

          <Button
            type="submit"
            variant="primary"
            disabled={submitting || isLocked}
            style={{ width: "100%", marginTop: 4, minHeight: 38 }}
          >
            {isSetup ? <ShieldCheck size={15} /> : <KeyRound size={15} />}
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
          <p className="muted" style={{ margin: 0, fontSize: 11.5, textAlign: "center" }}>
            {t("auth.forgotHintPrefix")}{" "}
            <code className="mono">
              node apps/cli/dist/index.js auth:reset-password --password &lt;new-password&gt;
            </code>
          </p>
        )}
      </div>
    </div>
  );
}
