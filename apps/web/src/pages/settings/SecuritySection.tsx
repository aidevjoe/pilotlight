import { DEFAULT_SERVER_URL } from "@pilot/contracts";
import {
  Copy,
  ExternalLink,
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
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  CopyButton,
  FormErrorBanner,
  Input,
  SecretInput,
  SegmentedControl,
} from "../../components/ui/index.js";
import { type AuthTokenItem, api } from "../../lib/api/client.js";
import { formatApiError } from "../../lib/api/errors.js";
import type { AssetCheckReport } from "../../lib/api/types.js";
import { useAuth } from "../../lib/auth-context.js";
import { getResetPasswordDocUrl } from "../../lib/docs.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { WebhookSettingsCard } from "./WebhookSettingsCard.js";

function formatShortDateTime(locale: string, value: string | number | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

export interface SecuritySectionProps {
  assets: AssetCheckReport | null;
  tokens: AuthTokenItem[];
  authRequired: boolean;
  onReload: () => Promise<void>;
}

export function SecuritySection({ assets, tokens, authRequired, onReload }: SecuritySectionProps) {
  const { authState, refreshAuthState, logout } = useAuth();
  const { pushToast, isHeadlessMode: storeHeadlessMode } = useAppStore();
  const { locale, t, formatDateTime } = useI18n();
  const isHeadlessMode = storeHeadlessMode || assets?.mode === "headless";
  const assetsRequired = assets?.required ?? !isHeadlessMode;

  const [newTokenName, setNewTokenName] = useState("");
  const [creatingToken, setCreatingToken] = useState(false);
  const [createdRawToken, setCreatedRawToken] = useState("");
  const [confirmDeleteToken, setConfirmDeleteToken] = useState<AuthTokenItem | null>(null);
  const [setupUsername, setSetupUsername] = useState("admin");
  const [setupPassword, setSetupPassword] = useState("");
  const [setupConfirm, setSetupConfirm] = useState("");
  const [setupError, setSetupError] = useState<string | null>(null);
  const [setupBusy, setSetupBusy] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [confirmLogoutOpen, setConfirmLogoutOpen] = useState(false);
  const [testingMcp, setTestingMcp] = useState(false);
  const [mcpTab, setMcpTab] = useState<"http" | "stdio">("http");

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
    setSetupError(null);
    const cleanUser = setupUsername.trim();
    if (cleanUser.length < 2) {
      setSetupError(t("auth.errUsernameMin"));
      return;
    }
    if (setupPassword.length < 8) {
      setSetupError(t("auth.errPasswordMin"));
      return;
    }
    if (setupPassword !== setupConfirm) {
      setSetupError(t("auth.errPasswordMismatch"));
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
      const msg = formatApiError(err, t, { context: "setup" });
      setSetupError(msg);
      pushToast(t("settings.security.enableAdminFailed"), {
        tone: "danger",
        detail: msg,
      });
    } finally {
      setSetupBusy(false);
    }
  };

  const handleChangePassword = async () => {
    setPasswordError(null);
    if (!currentPassword || newPassword.length < 8) {
      setPasswordError(t("settings.security.passwordRequiredWarn"));
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPasswordError(t("settings.security.newPasswordMismatch"));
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
      const msg = formatApiError(err, t, { context: "password" });
      setPasswordError(msg);
      pushToast(t("settings.security.passwordFailed"), {
        tone: "danger",
        detail: msg,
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
            ) : authState.hasAdmin ? null : (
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
            className="pl-flex-col pl-gap-3"
          >
            <p className="pl-help-text">{t("settings.security.setupDesc")}</p>
            <div className="pl-grid pl-grid-3">
              <label className="pl-field">
                <span className="pl-label">{t("auth.usernameLabel")}</span>
                <Input
                  autoComplete="username"
                  value={setupUsername}
                  onChange={(e) => setSetupUsername(e.target.value)}
                  placeholder="admin"
                />
              </label>
              <div className="pl-field">
                <span className="pl-label">{t("auth.setupPasswordLabel")}</span>
                <SecretInput
                  mono={false}
                  autoComplete="new-password"
                  value={setupPassword}
                  onChange={setSetupPassword}
                  placeholder={t("auth.passwordPlaceholder")}
                />
              </div>
              <div className="pl-field">
                <span className="pl-label">{t("auth.confirmPasswordLabel")}</span>
                <SecretInput
                  mono={false}
                  autoComplete="new-password"
                  value={setupConfirm}
                  onChange={setSetupConfirm}
                  placeholder={t("auth.confirmPasswordPlaceholder")}
                />
              </div>
            </div>
            <FormErrorBanner message={setupError} />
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
            className="pl-flex-col pl-gap-3"
          >
            <div className="pl-grid pl-grid-3">
              <div className="pl-field">
                <span className="pl-label">{t("settings.security.currentPassword")}</span>
                <SecretInput
                  mono={false}
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={setCurrentPassword}
                  placeholder={t("settings.security.currentPasswordPlaceholder")}
                />
              </div>
              <div className="pl-field">
                <span className="pl-label">{t("settings.security.newPassword")}</span>
                <SecretInput
                  mono={false}
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={setNewPassword}
                  placeholder={t("settings.security.newPasswordPlaceholder")}
                />
              </div>
              <div className="pl-field">
                <span className="pl-label">{t("settings.security.confirmNewPassword")}</span>
                <SecretInput
                  mono={false}
                  autoComplete="new-password"
                  value={confirmNewPassword}
                  onChange={setConfirmNewPassword}
                  placeholder={t("settings.security.confirmNewPasswordPlaceholder")}
                />
              </div>
            </div>
            <FormErrorBanner message={passwordError} />
            <div className="pl-between pl-flex-wrap pl-gap-2">
              <Button
                type="submit"
                size="sm"
                variant="primary"
                disabled={passwordBusy || !currentPassword || !newPassword || !confirmNewPassword}
              >
                <Save size={13} />{" "}
                {passwordBusy
                  ? t("settings.security.updating")
                  : t("settings.security.changePassword")}
              </Button>
              <a
                href={getResetPasswordDocUrl(locale)}
                target="_blank"
                rel="noopener noreferrer"
                className="pl-security-doc-link"
              >
                {t("auth.forgotToggle")}
                <ExternalLink size={12} aria-hidden="true" />
              </a>
            </div>
          </form>
        )}
      </Card>

      <Card
        title={
          <span className="pl-row">
            <KeyRound size={16} /> {t("settings.security.tokenCard")}
            {!authRequired && <Badge tone="neutral">{t("settings.security.authDisabled")}</Badge>}
          </span>
        }
      >
        <p className="pl-help-text">{t("settings.security.tokenUsageDesc")}</p>
        {tokenCreationBlocked && (
          <p className="pl-help-text pl-text-warn">{t("settings.security.tokenRequiresAdmin")}</p>
        )}
        <div className="pl-row">
          <Input
            aria-label={t("settings.security.tokenNameAria")}
            className="pl-flex-1"
            placeholder={t("settings.security.tokenNamePlaceholder")}
            value={newTokenName}
            disabled={tokenCreationBlocked}
            onChange={(e) => setNewTokenName(e.target.value)}
          />
          <Button
            variant="primary"
            disabled={tokenCreationBlocked || creatingToken || !newTokenName.trim()}
            onClick={() => void createToken()}
          >
            <Plus size={14} />{" "}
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
              <div className="pl-text-xs pl-font-semibold">
                {t("settings.security.plainTokenLabel")}
              </div>
              <div className="pl-row pl-gap-1-5">
                <Button
                  size="sm"
                  onClick={() =>
                    void navigator.clipboard
                      ?.writeText(createdRawToken)
                      .then(() =>
                        pushToast(t("settings.security.tokenCopied"), { tone: "success" }),
                      )
                      .catch(() => pushToast(t("common.copyFailed"), { tone: "warn" }))
                  }
                >
                  <Copy size={12} /> {t("settings.security.copyToken")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setCreatedRawToken("")}>
                  {t("settings.security.hideToken")}
                </Button>
              </div>
            </div>
            <div className="mono pl-text-xs pl-break-all">{createdRawToken}</div>
          </div>
        )}
        <div className="pl-flex-col pl-gap-1-5">
          {tokens.length === 0 ? (
            <div className="muted pl-text-sm">{t("settings.security.noTokens")}</div>
          ) : (
            tokens.map((tok) => {
              const createdTitle = t("settings.security.createdAt", {
                time: formatDateTime(tok.createdAt),
              });
              const rowTitle = tok.lastUsedAt
                ? `${createdTitle} · ${t("settings.security.lastUsedAt", {
                    time: formatDateTime(tok.lastUsedAt),
                  })}`
                : createdTitle;
              return (
                <div
                  key={tok.tokenId}
                  className="pl-between"
                  title={rowTitle}
                  style={{
                    padding: "10px 12px",
                    borderRadius: 8,
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <div>
                    <div className="pl-row pl-gap-1-5">
                      <strong>{tok.name}</strong>
                    </div>
                    {tok.lastUsedAt && (
                      <div className="muted tabular pl-text-xs pl-mt-0-5">
                        {t("settings.security.lastUsedAt", {
                          time: formatShortDateTime(locale, tok.lastUsedAt),
                        })}
                      </div>
                    )}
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
              );
            })
          )}
        </div>
      </Card>

      <WebhookSettingsCard />

      {!isHeadlessMode && (
        <Card
          title={
            <span className="pl-row pl-flex-nowrap">
              <ShieldCheck size={16} style={{ flexShrink: 0 }} />{" "}
              {t("settings.security.assetsCard")}
            </span>
          }
        >
          {assets ? (
            <div className="pl-flex-col pl-gap-2">
              {assets.items.some((a) => !a.ok) && (
                <div className="muted mono pl-text-xs">{assets.assetsDir}</div>
              )}
              {assets.items.map((a) => (
                <div
                  key={a.id}
                  className="pl-between"
                  style={{ padding: 8, borderRadius: 8, background: "var(--bg-elevated)" }}
                >
                  <div>
                    <strong>{a.filename}</strong>{" "}
                    <span className="muted mono pl-text-xs">v{a.version}</span>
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
                <p className="pl-help-text pl-m-0">{t("settings.security.assetsOptionalHint")}</p>
              )}
            </div>
          ) : (
            <div className="muted">{t("settings.security.assetReportFailed")}</div>
          )}
        </Card>
      )}

      <Card
        title={
          <span className="pl-row pl-flex-nowrap">
            <PlugZap size={16} style={{ flexShrink: 0 }} /> {t("settings.security.mcpCardTitle")}
          </span>
        }
        action={
          <Button
            size="sm"
            loading={testingMcp}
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
                  if (res.status === 401) {
                    window.dispatchEvent(new CustomEvent("pilot:unauthorized"));
                  }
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
            {!testingMcp && <PlugZap size={12} />}{" "}
            {testingMcp ? t("common.processing") : t("settings.security.mcpTestBtn")}
          </Button>
        }
      >
        <p className="pl-help-text">{t("settings.security.mcpCardDesc")}</p>
        {(() => {
          const origin =
            typeof window !== "undefined" && window.location?.origin
              ? window.location.origin
              : DEFAULT_SERVER_URL;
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
          const stdioCmd = authState.authDisabled
            ? `pilot mcp --url ${origin}`
            : `pilot mcp --url ${origin} --token ${tokenPlaceholder}`;
          const activeSnippet = mcpTab === "http" ? mcpJson : stdioCmd;
          const snippetCopyLabel =
            mcpTab === "http"
              ? t("settings.security.mcpCopyConfig")
              : t("settings.security.mcpCopyStdio");
          const snippetCopiedToast =
            mcpTab === "http"
              ? t("settings.security.mcpCopiedConfig")
              : t("settings.security.mcpCopiedStdio");
          return (
            <div className="pl-flex-col pl-gap-2-5">
              <div className="pl-mcp-endpoint">
                <span className="pl-mcp-method mono">POST</span>
                <code className="pl-mcp-url mono" title={mcpUrl}>
                  {mcpUrl}
                </code>
                <CopyButton
                  value={mcpUrl}
                  variant="ghost"
                  iconSize={13}
                  label={t("settings.security.mcpCopyEndpoint")}
                  onCopied={() =>
                    pushToast(t("settings.security.mcpCopiedEndpoint"), { tone: "success" })
                  }
                  onCopyError={() => pushToast(t("common.copyFailed"), { tone: "warn" })}
                />
              </div>

              <div className="pl-mcp-panel">
                <div className="pl-mcp-panel-head">
                  <SegmentedControl<"http" | "stdio">
                    compact
                    ariaLabel={t("settings.security.mcpModeAria")}
                    value={mcpTab}
                    onChange={setMcpTab}
                    options={[
                      { value: "http", label: t("settings.security.mcpTabHttp") },
                      { value: "stdio", label: t("settings.security.mcpTabStdio") },
                    ]}
                  />
                  <div className="pl-mcp-panel-actions">
                    {!authState.authDisabled && !createdRawToken && (
                      <span className="muted pl-text-xs">
                        {t("settings.security.mcpTokenHint")}
                      </span>
                    )}
                    <CopyButton
                      value={activeSnippet}
                      variant="ghost"
                      iconSize={13}
                      label={snippetCopyLabel}
                      onCopied={() => pushToast(snippetCopiedToast, { tone: "success" })}
                      onCopyError={() => pushToast(t("common.copyFailed"), { tone: "warn" })}
                    />
                  </div>
                </div>
                <pre className="pl-mcp-pre mono">{activeSnippet}</pre>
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
