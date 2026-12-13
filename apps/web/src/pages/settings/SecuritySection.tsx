import {
  Copy,
  KeyRound,
  Lock,
  LogOut,
  PlugZap,
  Plus,
  Save,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { Badge, Button, Card, ConfirmDialog } from "../../components/ui/index.js";
import { type AuthTokenItem, api } from "../../lib/api/client.js";
import type { AssetCheckReport } from "../../lib/api/types.js";
import { useAuth } from "../../lib/auth-context.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { WebhookSettingsCard } from "./WebhookSettingsCard.js";

export interface SecuritySectionProps {
  assets: AssetCheckReport | null;
  tokens: AuthTokenItem[];
  authRequired: boolean;
  onReload: () => Promise<void>;
}

export function SecuritySection({ assets, tokens, authRequired, onReload }: SecuritySectionProps) {
  const { authState, refreshAuthState, logout } = useAuth();
  const { pushToast, isHeadlessMode: storeHeadlessMode } = useAppStore();
  const { t, formatDateTime } = useI18n();
  const isHeadlessMode = storeHeadlessMode || assets?.mode === "headless";
  const assetsRequired = assets?.required ?? !isHeadlessMode;

  const [newTokenName, setNewTokenName] = useState("");
  const [creatingToken, setCreatingToken] = useState(false);
  const [createdRawToken, setCreatedRawToken] = useState("");
  const [confirmDeleteToken, setConfirmDeleteToken] = useState<AuthTokenItem | null>(null);
  const [setupUsername, setSetupUsername] = useState("admin");
  const [setupPassword, setSetupPassword] = useState("");
  const [setupConfirm, setSetupConfirm] = useState("");
  const [setupBusy, setSetupBusy] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [confirmLogoutOpen, setConfirmLogoutOpen] = useState(false);
  const [testingMcp, setTestingMcp] = useState(false);

  const tokenCreationBlocked = !authState.hasAdmin && !authState.authDisabled;

  const createToken = async () => {
    if (tokenCreationBlocked || !newTokenName.trim() || creatingToken) return;
    setCreatingToken(true);
    try {
      const res = await api.createToken(newTokenName.trim());
      setCreatedRawToken(res.token);
      setNewTokenName("");
      pushToast(t("settings.security.tokenCreatedToast"), { tone: "success" });
      await onReload();
    } catch (err) {
      pushToast(t("settings.security.tokenCreateFailed"), { tone: "danger", detail: String(err) });
    } finally {
      setCreatingToken(false);
    }
  };

  const handleSetupAdmin = async () => {
    const cleanUser = setupUsername.trim();
    if (cleanUser.length < 2) {
      pushToast(t("auth.errUsernameMin"), { tone: "warn" });
      return;
    }
    if (setupPassword.length < 8) {
      pushToast(t("auth.errPasswordMin"), { tone: "warn" });
      return;
    }
    if (setupPassword !== setupConfirm) {
      pushToast(t("auth.errPasswordMismatch"), { tone: "warn" });
      return;
    }
    setSetupBusy(true);
    try {
      await api.setupAdmin(cleanUser, setupPassword);
      setSetupPassword("");
      setSetupConfirm("");
      await Promise.all([refreshAuthState(), onReload()]);
      pushToast(t("settings.security.adminEnabledToast"), { tone: "success" });
    } catch (err) {
      pushToast(t("settings.security.enableAdminFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSetupBusy(false);
    }
  };

  const handleChangePassword = async () => {
    if (!currentPassword || newPassword.length < 8) {
      pushToast(t("settings.security.passwordRequiredWarn"), { tone: "warn" });
      return;
    }
    if (newPassword !== confirmNewPassword) {
      pushToast(t("settings.security.newPasswordMismatch"), { tone: "warn" });
      return;
    }
    setPasswordBusy(true);
    try {
      await api.changePassword(currentPassword, newPassword);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmNewPassword("");
      await refreshAuthState();
      pushToast(t("settings.security.passwordUpdated"), { tone: "success" });
    } catch (err) {
      pushToast(t("settings.security.passwordFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPasswordBusy(false);
    }
  };

  return (
    <>
      <Card
        title={
          <span className="pl-row">
            <Lock size={16} /> {t("settings.security.adminCard")}
            {authState.authDisabled ? (
              <Badge tone="warn">{t("settings.security.envDisabled")}</Badge>
            ) : authState.hasAdmin ? (
              <Badge tone="success">
                {t("settings.security.adminEnabled", {
                  username: authState.username ?? "admin",
                })}
              </Badge>
            ) : (
              <Badge>{t("settings.security.adminNotEnabled")}</Badge>
            )}
          </span>
        }
        action={
          authState.hasAdmin && authState.authenticated ? (
            <Button size="sm" onClick={() => setConfirmLogoutOpen(true)}>
              <LogOut size={13} /> {t("nav.logout")}
            </Button>
          ) : undefined
        }
      >
        {!authState.hasAdmin ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSetupAdmin();
            }}
            style={{ display: "flex", flexDirection: "column", gap: 12 }}
          >
            <p className="pl-help-text">{t("settings.security.setupDesc")}</p>
            <div className="pl-grid pl-grid-3">
              <label className="pl-field">
                <span className="pl-label">{t("auth.usernameLabel")}</span>
                <input
                  className="pl-input"
                  autoComplete="username"
                  value={setupUsername}
                  onChange={(e) => setSetupUsername(e.target.value)}
                  placeholder="admin"
                />
              </label>
              <label className="pl-field">
                <span className="pl-label">{t("auth.setupPasswordLabel")}</span>
                <input
                  type="password"
                  className="pl-input"
                  autoComplete="new-password"
                  value={setupPassword}
                  onChange={(e) => setSetupPassword(e.target.value)}
                  placeholder={t("auth.passwordPlaceholder")}
                />
              </label>
              <label className="pl-field">
                <span className="pl-label">{t("auth.confirmPasswordLabel")}</span>
                <input
                  type="password"
                  className="pl-input"
                  autoComplete="new-password"
                  value={setupConfirm}
                  onChange={(e) => setSetupConfirm(e.target.value)}
                  placeholder={t("auth.confirmPasswordPlaceholder")}
                />
              </label>
            </div>
            <div>
              <Button type="submit" size="sm" variant="primary" disabled={setupBusy}>
                <ShieldCheck size={14} />{" "}
                {setupBusy ? t("settings.security.enabling") : t("settings.security.enableAdmin")}
              </Button>
            </div>
          </form>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleChangePassword();
            }}
            style={{ display: "flex", flexDirection: "column", gap: 12 }}
          >
            <div className="pl-grid pl-grid-3">
              <label className="pl-field">
                <span className="pl-label">{t("settings.security.currentPassword")}</span>
                <input
                  type="password"
                  className="pl-input"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder={t("settings.security.currentPasswordPlaceholder")}
                />
              </label>
              <label className="pl-field">
                <span className="pl-label">{t("settings.security.newPassword")}</span>
                <input
                  type="password"
                  className="pl-input"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder={t("settings.security.newPasswordPlaceholder")}
                />
              </label>
              <label className="pl-field">
                <span className="pl-label">{t("settings.security.confirmNewPassword")}</span>
                <input
                  type="password"
                  className="pl-input"
                  autoComplete="new-password"
                  value={confirmNewPassword}
                  onChange={(e) => setConfirmNewPassword(e.target.value)}
                  placeholder={t("settings.security.confirmNewPasswordPlaceholder")}
                />
              </label>
            </div>
            <div className="pl-between" style={{ flexWrap: "wrap" }}>
              <Button type="submit" size="sm" variant="primary" disabled={passwordBusy}>
                <Save size={13} />{" "}
                {passwordBusy
                  ? t("settings.security.updating")
                  : t("settings.security.changePassword")}
              </Button>
              <span className="pl-help-text" style={{ overflowWrap: "anywhere" }}>
                {t("auth.forgotHintPrefix")}{" "}
                <code className="mono">
                  node apps/cli/dist/index.js auth:reset-password --password &lt;new&gt;
                </code>
              </span>
            </div>
          </form>
        )}
      </Card>

      <Card
        title={
          <span className="pl-row">
            <KeyRound size={16} />{" "}
            {t("settings.security.tokenCard", {
              status: authRequired
                ? t("settings.security.authEnabled")
                : t("settings.security.authDisabled"),
            })}
          </span>
        }
      >
        <p className="pl-help-text">{t("settings.security.tokenUsageDesc")}</p>
        {tokenCreationBlocked && (
          <p className="pl-help-text" style={{ color: "var(--status-warn)" }}>
            {t("settings.security.tokenRequiresAdmin")}
          </p>
        )}
        <div className="pl-row">
          <input
            className="pl-input"
            style={{ flex: 1 }}
            placeholder={t("settings.security.tokenNamePlaceholder")}
            value={newTokenName}
            disabled={tokenCreationBlocked}
            onChange={(e) => setNewTokenName(e.target.value)}
          />
          <Button
            size="sm"
            variant="primary"
            disabled={tokenCreationBlocked || creatingToken || !newTokenName.trim()}
            onClick={() => void createToken()}
          >
            <Plus size={13} />{" "}
            {creatingToken ? t("common.creating") : t("settings.security.generate")}
          </Button>
        </div>
        {createdRawToken && (
          <div
            style={{
              padding: 10,
              borderRadius: 8,
              background: "var(--accent-soft)",
              border: "1px solid var(--border-strong)",
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            <div className="pl-between">
              <div style={{ fontSize: 12, fontWeight: 600 }}>
                {t("settings.security.plainTokenLabel")}
              </div>
              <Button
                size="sm"
                onClick={() =>
                  void navigator.clipboard
                    ?.writeText(createdRawToken)
                    .then(() => pushToast(t("settings.security.tokenCopied"), { tone: "success" }))
                    .catch(() => pushToast(t("common.copyFailed"), { tone: "warn" }))
                }
              >
                <Copy size={12} /> {t("settings.security.copyToken")}
              </Button>
            </div>
            <div className="mono" style={{ fontSize: 12, wordBreak: "break-all" }}>
              {createdRawToken}
            </div>
          </div>
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {tokens.length === 0 ? (
            <div className="muted" style={{ fontSize: 12.5 }}>
              {t("settings.security.noTokens")}
            </div>
          ) : (
            tokens.map((tok) => (
              <div
                key={tok.tokenId}
                className="pl-between"
                style={{
                  padding: "8px 10px",
                  borderRadius: 8,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div>
                  <div className="pl-row" style={{ gap: 6 }}>
                    <strong>{tok.name}</strong>
                  </div>
                  <div className="muted tabular" style={{ fontSize: 11.5, marginTop: 2 }}>
                    {t("settings.security.createdAt", {
                      time: formatDateTime(tok.createdAt),
                    })}
                    {" · "}
                    {tok.lastUsedAt
                      ? t("settings.security.lastUsedAt", {
                          time: formatDateTime(tok.lastUsedAt),
                        })
                      : t("settings.security.neverUsed")}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="danger"
                  iconOnly
                  aria-label={t("settings.security.deleteTokenAria", { name: tok.name })}
                  onClick={() => setConfirmDeleteToken(tok)}
                >
                  <Trash2 size={12} />
                </Button>
              </div>
            ))
          )}
        </div>
      </Card>

      <WebhookSettingsCard />

      {!isHeadlessMode && (
        <Card
          title={
            <span className="pl-row">
              <ShieldCheck size={16} /> {t("settings.security.assetsCard")}
            </span>
          }
        >
          {assets ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="muted mono" style={{ fontSize: 12 }}>
                {assets.assetsDir}
              </div>
              {assets.items.map((a) => (
                <div
                  key={a.id}
                  className="pl-between"
                  style={{ padding: 8, borderRadius: 8, background: "var(--bg-elevated)" }}
                >
                  <div>
                    <strong>{a.filename}</strong>{" "}
                    <span className="muted mono" style={{ fontSize: 12 }}>
                      v{a.version}
                    </span>
                  </div>
                  <Badge tone={a.ok ? "success" : assetsRequired ? "danger" : "neutral"}>
                    {a.ok
                      ? t("settings.security.assetOk")
                      : assetsRequired
                        ? (a.reason ?? t("settings.security.assetMissing"))
                        : t("settings.security.assetOptional")}
                  </Badge>
                </div>
              ))}
              {!assetsRequired && assets.items.some((a) => !a.ok) && (
                <p className="pl-help-text" style={{ margin: 0 }}>
                  {t("settings.security.assetsOptionalHint")}
                </p>
              )}
            </div>
          ) : (
            <div className="muted">{t("settings.security.assetReportFailed")}</div>
          )}
        </Card>
      )}

      <Card
        title={t("settings.security.mcpCardTitle")}
        action={
          <div className="pl-row" style={{ gap: 6 }}>
            <Badge tone="info">
              {isHeadlessMode ? "MCP HTTP · 18 Tools (Headless)" : "MCP HTTP · 26 Tools"}
            </Badge>
            <Button
              size="sm"
              disabled={testingMcp}
              onClick={() => {
                if (testingMcp) return;
                setTestingMcp(true);
                void fetch("/api/mcp", {
                  method: "POST",
                  headers: { "Content-Type": "application/json", Accept: "application/json" },
                  credentials: "include",
                  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
                })
                  .then(async (res) => {
                    if (!res.ok) throw new Error(`HTTP ${res.status}`);
                    const json = (await res.json()) as {
                      result?: { tools?: unknown[] };
                      error?: { message?: string };
                    };
                    if (json.error) throw new Error(json.error.message || "MCP error");
                    const count = json.result?.tools?.length ?? 0;
                    pushToast(t("settings.security.mcpTestOk", { count }), { tone: "success" });
                  })
                  .catch((err) => {
                    pushToast(t("settings.security.mcpTestFailed"), {
                      tone: "danger",
                      detail: err instanceof Error ? err.message : String(err),
                    });
                  })
                  .finally(() => setTestingMcp(false));
              }}
            >
              <PlugZap size={12} />{" "}
              {testingMcp ? t("common.processing") : t("settings.security.mcpTestBtn")}
            </Button>
          </div>
        }
      >
        <p className="pl-help-text">{t("settings.security.mcpCardDesc")}</p>
        {(() => {
          const origin =
            typeof window !== "undefined" && window.location?.origin
              ? window.location.origin
              : "http://127.0.0.1:7788";
          const mcpUrl = `${origin}/api/mcp`;
          const tokenPlaceholder = createdRawToken || "<YOUR_API_TOKEN>";
          const serverEntry = authState.authDisabled
            ? { url: mcpUrl }
            : {
                url: mcpUrl,
                headers: {
                  Authorization: `Bearer ${tokenPlaceholder}`,
                },
              };
          const mcpJson = JSON.stringify(
            {
              mcpServers: {
                pilotlight: serverEntry,
              },
            },
            null,
            2,
          );
          return (
            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 8 }}>
              <div className="pl-between" style={{ gap: 8, flexWrap: "wrap" }}>
                <div className="pl-row" style={{ gap: 8, minWidth: 0 }}>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {t("settings.security.mcpEndpointLabel")}
                  </span>
                  <code className="mono" style={{ fontSize: 12 }}>
                    POST {mcpUrl}
                  </code>
                </div>
                <Button
                  size="sm"
                  onClick={() => {
                    void navigator.clipboard?.writeText(mcpUrl).then(() => {
                      pushToast(t("settings.security.mcpCopiedEndpoint"), { tone: "success" });
                    });
                  }}
                >
                  <Copy size={12} /> {t("settings.security.mcpCopyEndpoint")}
                </Button>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <div className="pl-between" style={{ gap: 8 }}>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {t("settings.security.mcpConfigLabel")}
                  </span>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => {
                      void navigator.clipboard?.writeText(mcpJson).then(() => {
                        pushToast(t("settings.security.mcpCopiedConfig"), { tone: "success" });
                      });
                    }}
                  >
                    <Copy size={12} /> {t("settings.security.mcpCopyConfig")}
                  </Button>
                </div>
                <pre
                  className="mono"
                  style={{
                    margin: 0,
                    padding: 10,
                    borderRadius: 8,
                    background: "var(--bg-sunken)",
                    border: "1px solid var(--border-subtle)",
                    fontSize: 11.5,
                    overflowX: "auto",
                  }}
                >
                  {mcpJson}
                </pre>
              </div>
              <div className="muted" style={{ fontSize: 11.5 }}>
                {t("settings.security.mcpStdioHint", { url: origin })}
              </div>
            </div>
          );
        })()}
      </Card>

      <ConfirmDialog
        open={Boolean(confirmDeleteToken)}
        title={t("settings.security.confirmDeleteTokenTitle", {
          name: confirmDeleteToken?.name ?? "",
        })}
        message={t("settings.security.confirmDeleteTokenMsg")}
        danger
        confirmLabel={t("common.confirmDelete")}
        onConfirm={() => {
          const target = confirmDeleteToken;
          if (!target) return;
          void api
            .deleteToken(target.tokenId)
            .then(() => {
              pushToast(t("settings.security.tokenDeleted", { name: target.name }), {
                tone: "info",
              });
              return onReload();
            })
            .catch((err) =>
              pushToast(t("settings.security.tokenDeleteFailed"), {
                tone: "danger",
                detail: err instanceof Error ? err.message : String(err),
              }),
            );
        }}
        onClose={() => setConfirmDeleteToken(null)}
      />

      <ConfirmDialog
        open={confirmLogoutOpen}
        title={t("nav.logoutConfirmTitle")}
        message={t("nav.logoutConfirmMsg")}
        danger
        confirmLabel={t("nav.logout")}
        onConfirm={() => {
          setConfirmLogoutOpen(false);
          void logout().then(() => pushToast(t("store.loggedOut"), { tone: "info" }));
        }}
        onClose={() => setConfirmLogoutOpen(false)}
      />
    </>
  );
}
