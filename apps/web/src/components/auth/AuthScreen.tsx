import { Eye, EyeOff, KeyRound, ShieldCheck } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { ApiError, api } from "../../lib/api/client.js";
import { useAppStore } from "../../lib/store.js";
import { Button } from "../ui/index.js";

function formatLockoutText(resetAt: number, nowMs: number): string {
  const resetClock = new Date(resetAt).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const sec = Math.max(1, Math.ceil((resetAt - nowMs) / 1000));
  const mins = Math.floor(sec / 60);
  const remSec = sec % 60;
  const waitText =
    mins > 0 && remSec > 0 ? `${mins} 分 ${remSec} 秒` : mins > 0 ? `${mins} 分钟` : `${remSec} 秒`;
  return `登录尝试次数已用完，将于 ${resetClock}（${waitText}后）重置`;
}

/**
 * 控制台登录与首次管理员初始化界面（支持浏览器与 1Password 等密码管理器自动填充）。
 */
export function AuthScreen() {
  const { authState, refreshAuthState, refreshStatus, refreshDevices, pushToast } = useAppStore();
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
        setError("用户名至少需要 2 个字符");
        return;
      }
      if (password.length < 6) {
        setError("密码至少需要 6 个字符");
        return;
      }
      if (password !== confirmPassword) {
        setError("两次输入的密码不一致");
        return;
      }
    } else if (!cleanUser || !password) {
      setError("请输入用户名和密码");
      return;
    }

    setSubmitting(true);
    try {
      if (isSetup) {
        await api.setupAdmin(cleanUser, password);
        pushToast("管理员账号初始化完成", { tone: "success" });
      } else {
        await api.login(cleanUser, password);
        pushToast("登录成功", { tone: "success" });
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

  const displayError = isLocked && lockedUntil ? formatLockoutText(lockedUntil, nowMs) : error;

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
              {isSetup ? "初始化 Pilotlight 管理员" : "登录 Pilotlight 控制台"}
            </h1>
            <p className="muted" style={{ margin: "6px 0 0", fontSize: 13 }}>
              {isSetup
                ? "首次部署请先设置管理员账号密码，以保护你的真机操控与自动化脚本。"
                : "输入管理员账号密码以继续访问控制台。"}
            </p>
          </div>
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          style={{ display: "flex", flexDirection: "column", gap: 12 }}
        >
          <label className="pl-field">
            <span className="pl-label">管理员用户名</span>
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
            <span className="pl-label">{isSetup ? "设置密码（至少 6 位）" : "密码"}</span>
            <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
              <input
                className="pl-input"
                style={{ paddingRight: 38 }}
                type={showPassword ? "text" : "password"}
                name="password"
                autoComplete={isSetup ? "new-password" : "current-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="请输入密码"
                required
              />
              <button
                type="button"
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
                title={showPassword ? "隐藏密码" : "显示密码"}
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
              <span className="pl-label">确认密码</span>
              <input
                className="pl-input"
                type={showPassword ? "text" : "password"}
                name="confirmPassword"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="再次输入密码"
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
              ? "提交中…"
              : isLocked
                ? "暂时锁定中…"
                : isSetup
                  ? "创建管理员并进入"
                  : "登录"}
          </Button>
        </form>

        {!isSetup && (
          <p className="muted" style={{ margin: 0, fontSize: 11.5, textAlign: "center" }}>
            忘记密码可在宿主机执行{" "}
            <code className="mono">
              node apps/cli/dist/index.js auth:reset-password --password 新密码
            </code>
          </p>
        )}
      </div>
    </div>
  );
}
