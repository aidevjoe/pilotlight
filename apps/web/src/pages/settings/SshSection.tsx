import {
  DEFAULT_SSH_PORT,
  DEFAULT_SSH_TIMEOUT_MS,
  MAX_SSH_TIMEOUT_MS,
  MIN_SSH_TIMEOUT_MS,
  type SshAccessMode,
  type SshAuthType,
  type SshProfilePublicView,
  type SshProfileTestResult,
} from "@pilot/contracts";
import {
  CheckCircle2,
  Fingerprint,
  KeyRound,
  Lock,
  Pencil,
  PlugZap,
  Plus,
  RotateCcw,
  Server,
  ShieldCheck,
  Terminal,
  Trash2,
  XCircle,
} from "lucide-react";
import { type CSSProperties, useCallback, useEffect, useMemo, useState } from "react";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  EntityActionBar,
  ErrorState,
  FieldError,
  FormErrorBanner,
  Modal,
  SecretInput,
  SegmentedControl,
  Skeleton,
  ToggleSwitch,
} from "../../components/ui/index.js";
import { api, type ScriptListItem } from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";

const MIN_SSH_TIMEOUT_SEC = Math.max(1, Math.round(MIN_SSH_TIMEOUT_MS / 1000));
const MAX_SSH_TIMEOUT_SEC = Math.round(MAX_SSH_TIMEOUT_MS / 1000);
const DEFAULT_SSH_TIMEOUT_SEC = Math.round(DEFAULT_SSH_TIMEOUT_MS / 1000);

function looksEncryptedPrivateKey(raw: string): boolean {
  return /ENCRYPTED PRIVATE KEY|Proc-Type:\s*4,\s*ENCRYPTED/i.test(raw);
}

const sectionPanelStyle: CSSProperties = {
  padding: "12px 14px",
  borderRadius: 10,
  border: "1px solid var(--border-subtle)",
  background: "var(--bg-elevated)",
  display: "flex",
  flexDirection: "column",
  gap: 12,
};

const sectionHeaderStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  fontSize: "var(--text-xs)",
  fontWeight: 600,
  color: "var(--text-secondary)",
};

const microLinkButtonStyle: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 3,
  border: 0,
  borderRadius: "var(--radius-sm)",
  background: "transparent",
  color: "var(--text-muted)",
  cursor: "pointer",
  padding: "2px 4px",
  fontSize: "var(--text-xs)",
  lineHeight: 1.2,
};

interface SshProfileFormState {
  profileId?: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: SshAuthType;
  /** 服务端已保存的认证方式（仅编辑已有主机时存在），用于避免切换认证方式时误复用旧类型凭据。 */
  savedAuthType?: SshAuthType;
  privateKey: string;
  password: string;
  passphrase: string;
  clearPassphrase: boolean;
  hasExistingSecret: boolean;
  hasExistingPassphrase: boolean;
  existingSecretMasked?: string;
  existingPassphraseMasked?: string;
  hostKeyFingerprint: string;
  defaultTimeoutSec: number;
  accessMode: SshAccessMode;
  allowedScripts: string[];
  enabled: boolean;
  remark: string;
}

function createEmptyForm(): SshProfileFormState {
  return {
    name: "",
    host: "",
    port: DEFAULT_SSH_PORT,
    username: "root",
    authType: "privateKey",
    privateKey: "",
    password: "",
    passphrase: "",
    clearPassphrase: false,
    hasExistingSecret: false,
    hasExistingPassphrase: false,
    hostKeyFingerprint: "",
    defaultTimeoutSec: DEFAULT_SSH_TIMEOUT_SEC,
    accessMode: "all",
    allowedScripts: [],
    enabled: true,
    remark: "",
  };
}

function formFromProfile(profile: SshProfilePublicView): SshProfileFormState {
  return {
    profileId: profile.profileId,
    name: profile.name,
    host: profile.host,
    port: profile.port,
    username: profile.username,
    authType: profile.authType,
    savedAuthType: profile.authType,
    privateKey: "",
    password: "",
    passphrase: "",
    clearPassphrase: false,
    hasExistingSecret: profile.hasSecret,
    hasExistingPassphrase: profile.hasPassphrase,
    existingSecretMasked: profile.secretMasked,
    existingPassphraseMasked: profile.passphraseMasked,
    hostKeyFingerprint: profile.hostKeyFingerprint ?? "",
    defaultTimeoutSec: Math.min(
      MAX_SSH_TIMEOUT_SEC,
      Math.max(MIN_SSH_TIMEOUT_SEC, Math.round(profile.defaultTimeoutMs / 1000)),
    ),
    accessMode: profile.accessMode,
    allowedScripts: [...profile.allowedScripts],
    enabled: profile.enabled,
    remark: profile.remark ?? "",
  };
}

export function SshSection() {
  const { pushToast } = useAppStore();
  const { t } = useI18n();

  const [profiles, setProfiles] = useState<SshProfilePublicView[]>([]);
  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingDraft, setTestingDraft] = useState(false);
  const [draftTestResult, setDraftTestResult] = useState<
    (SshProfileTestResult & { autoFilledFingerprint?: boolean }) | null
  >(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState<SshProfileFormState>(createEmptyForm);
  const [passphraseEnabled, setPassphraseEnabled] = useState(false);
  const [editingFingerprint, setEditingFingerprint] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<SshProfilePublicView | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [profileRes, scriptRes] = await Promise.all([
        api.listSshProfiles(),
        api.listScripts().catch(() => ({ items: [] as ScriptListItem[] })),
      ]);
      setProfiles(profileRes.items);
      setScripts(scriptRes.items);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLoadError(msg);
      pushToast(t("settings.ssh.loadFailed"), {
        tone: "danger",
        detail: msg,
      });
    } finally {
      setLoading(false);
    }
  }, [pushToast, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const scriptNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of scripts) {
      map.set(item.scriptId, item.name);
    }
    return map;
  }, [scripts]);

  type SshErrorField = "form" | "name" | "host" | "username" | "secret";
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<SshErrorField, string>>>({});
  const clearFieldError = (...fields: SshErrorField[]) => {
    setFieldErrors((prev) => {
      let changed = false;
      for (const f of fields) {
        if (prev[f]) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next = { ...prev };
      for (const f of fields) delete next[f];
      return next;
    });
  };

  const openCreateModal = () => {
    setForm(createEmptyForm());
    setPassphraseEnabled(false);
    setEditingFingerprint(false);
    setDraftTestResult(null);
    setFieldErrors({});
    setModalOpen(true);
  };

  const openEditModal = (profile: SshProfilePublicView) => {
    setForm(formFromProfile(profile));
    setPassphraseEnabled(profile.authType === "privateKey" && profile.hasPassphrase);
    setEditingFingerprint(false);
    setDraftTestResult(null);
    setFieldErrors({});
    setModalOpen(true);
  };

  const closeModal = () => {
    setModalOpen(false);
    setEditingFingerprint(false);
    setDraftTestResult(null);
    setFieldErrors({});
  };

  const toggleAllowedScript = (scriptId: string) => {
    setForm((prev) => {
      const exists = prev.allowedScripts.includes(scriptId);
      return {
        ...prev,
        allowedScripts: exists
          ? prev.allowedScripts.filter((id) => id !== scriptId)
          : [...prev.allowedScripts, scriptId],
      };
    });
  };

  const activeDraftSecret = form.authType === "privateKey" ? form.privateKey : form.password;
  const canReuseSavedSecret =
    Boolean(form.profileId) && form.hasExistingSecret && form.savedAuthType === form.authType;
  const canReuseSavedPassphrase =
    Boolean(form.profileId) && form.hasExistingPassphrase && form.savedAuthType === "privateKey";

  const resolvedTimeoutMs = () => {
    const sec = Math.min(
      MAX_SSH_TIMEOUT_SEC,
      Math.max(
        MIN_SSH_TIMEOUT_SEC,
        Math.floor(Number(form.defaultTimeoutSec) || DEFAULT_SSH_TIMEOUT_SEC),
      ),
    );
    return Math.min(MAX_SSH_TIMEOUT_MS, Math.max(MIN_SSH_TIMEOUT_MS, sec * 1000));
  };

  const handleTestDraft = async () => {
    if (testingDraft) return;
    const host = form.host.trim();
    const username = form.username.trim();
    const nextErrors: Partial<Record<SshErrorField, string>> = {};
    if (!username) nextErrors.username = t("settings.ssh.testRequiredFields");
    if (!host) nextErrors.host = t("settings.ssh.testRequiredFields");
    if (!canReuseSavedSecret && !activeDraftSecret.trim()) {
      nextErrors.secret = t("settings.ssh.secretRequired");
    }
    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }
    setFieldErrors({});
    const clampedPort = Math.min(
      65535,
      Math.max(1, Math.floor(Number(form.port) || DEFAULT_SSH_PORT)),
    );
    const clampedTimeout = resolvedTimeoutMs();
    const hadFingerprintBeforeTest = form.hostKeyFingerprint.trim().length > 0;
    setTestingDraft(true);
    setDraftTestResult(null);
    try {
      const res = await api.testSshProfileDraft({
        ...(canReuseSavedSecret && form.profileId ? { profileId: form.profileId } : {}),
        host,
        port: clampedPort,
        username,
        authType: form.authType,
        ...(activeDraftSecret.trim() ? { secret: activeDraftSecret } : {}),
        ...(form.authType === "privateKey"
          ? form.clearPassphrase || !passphraseEnabled
            ? { clearPassphrase: true }
            : form.passphrase.trim()
              ? { passphrase: form.passphrase }
              : {}
          : { clearPassphrase: true }),
        hostKeyFingerprint: form.hostKeyFingerprint.trim(),
        defaultTimeoutMs: clampedTimeout,
      });
      const autoFilledFingerprint = Boolean(
        res.result.ok && res.result.fingerprint && !hadFingerprintBeforeTest,
      );
      if (autoFilledFingerprint && res.result.fingerprint) {
        const nextFp = res.result.fingerprint;
        setForm((prev) => ({
          ...prev,
          hostKeyFingerprint: prev.hostKeyFingerprint.trim() ? prev.hostKeyFingerprint : nextFp,
        }));
      }
      setDraftTestResult({ ...res.result, autoFilledFingerprint });
    } catch (err) {
      setDraftTestResult({
        ok: false,
        durationMs: 0,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingDraft(false);
    }
  };

  const handleSave = async () => {
    if (saving) return;
    const name = form.name.trim();
    const host = form.host.trim();
    const username = form.username.trim();
    const nextErrors: Partial<Record<SshErrorField, string>> = {};
    if (!name) nextErrors.name = t("settings.ssh.requiredFields");
    if (!username) nextErrors.username = t("settings.ssh.requiredFields");
    if (!host) nextErrors.host = t("settings.ssh.requiredFields");
    if (!canReuseSavedSecret && !activeDraftSecret.trim()) {
      nextErrors.secret = t("settings.ssh.secretRequired");
    }
    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }
    setFieldErrors({});

    const clampedPort = Math.min(
      65535,
      Math.max(1, Math.floor(Number(form.port) || DEFAULT_SSH_PORT)),
    );
    const clampedTimeout = resolvedTimeoutMs();

    setSaving(true);
    try {
      if (form.profileId) {
        const res = await api.updateSshProfile(form.profileId, {
          name,
          host,
          port: clampedPort,
          username,
          authType: form.authType,
          ...(activeDraftSecret.trim() ? { secret: activeDraftSecret } : {}),
          ...(form.authType === "privateKey"
            ? form.clearPassphrase || !passphraseEnabled
              ? { clearPassphrase: true }
              : form.passphrase.trim()
                ? { passphrase: form.passphrase }
                : {}
            : { clearPassphrase: true }),
          hostKeyFingerprint: form.hostKeyFingerprint.trim(),
          defaultTimeoutMs: clampedTimeout,
          accessMode: form.accessMode,
          allowedScripts: form.accessMode === "allowlist" ? form.allowedScripts : [],
          enabled: form.enabled,
          remark: form.remark.trim(),
        });
        setProfiles((prev) => prev.map((p) => (p.profileId === res.item.profileId ? res.item : p)));
      } else {
        const res = await api.createSshProfile({
          name,
          host,
          port: clampedPort,
          username,
          authType: form.authType,
          secret: activeDraftSecret,
          ...(form.authType === "privateKey" && passphraseEnabled && form.passphrase.trim()
            ? { passphrase: form.passphrase }
            : {}),
          ...(form.hostKeyFingerprint.trim()
            ? { hostKeyFingerprint: form.hostKeyFingerprint.trim() }
            : {}),
          defaultTimeoutMs: clampedTimeout,
          accessMode: form.accessMode,
          allowedScripts: form.accessMode === "allowlist" ? form.allowedScripts : [],
          enabled: form.enabled,
          ...(form.remark.trim() ? { remark: form.remark.trim() } : {}),
        });
        setProfiles((prev) => [...prev, res.item]);
      }
      closeModal();
      pushToast(t("settings.ssh.savedToast", { name }), { tone: "success" });
    } catch (err) {
      setFieldErrors({ form: err instanceof Error ? err.message : String(err) });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (profile: SshProfilePublicView, enabled: boolean) => {
    if (togglingId) return;
    setTogglingId(profile.profileId);
    try {
      const res = await api.updateSshProfile(profile.profileId, { enabled });
      setProfiles((prev) => prev.map((p) => (p.profileId === res.item.profileId ? res.item : p)));
    } catch (err) {
      pushToast(t("settings.ssh.saveFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTogglingId(null);
    }
  };

  const handleDelete = async (profile: SshProfilePublicView) => {
    try {
      await api.deleteSshProfile(profile.profileId);
      setProfiles((prev) => prev.filter((p) => p.profileId !== profile.profileId));
      pushToast(t("settings.ssh.deletedToast", { name: profile.name }), { tone: "success" });
    } catch (err) {
      pushToast(t("settings.ssh.deleteFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const hasFingerprint = form.hostKeyFingerprint.trim().length > 0;

  return (
    <>
      <Card
        title={t("settings.ssh.listCardTitle")}
        action={
          <Button
            size="sm"
            iconOnly
            title={t("settings.ssh.addBtn")}
            aria-label={t("settings.ssh.addBtn")}
            onClick={openCreateModal}
          >
            <Plus size={14} />
          </Button>
        }
      >
        <p className="pl-help-text" style={{ marginTop: 0 }}>
          {t("settings.ssh.listCardDesc")}
        </p>

        {loading ? (
          <Skeleton rows={4} />
        ) : loadError && profiles.length === 0 ? (
          <ErrorState
            title={t("settings.ssh.loadFailed")}
            detail={loadError}
            onRetry={() => void load()}
          />
        ) : profiles.length === 0 ? (
          <EmptyState
            title={t("settings.ssh.emptyTitle")}
            detail={t("settings.ssh.emptyDetail")}
            action={
              <Button size="sm" variant="primary" onClick={openCreateModal}>
                <Plus size={13} /> {t("settings.ssh.addBtn")}
              </Button>
            }
          />
        ) : (
          <div className="pl-flex-col pl-gap-2-5">
            {profiles.map((profile) => {
              const allowedNames = profile.allowedScripts
                .map((id) => scriptNameMap.get(id) ?? id)
                .join(", ");
              return (
                <div
                  key={profile.profileId}
                  data-disabled={!profile.enabled || undefined}
                  style={{
                    padding: "12px 14px",
                    borderRadius: 10,
                    border: "1px solid var(--border-subtle)",
                    background: "var(--bg-elevated)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <div className="pl-between pl-entity-card-head pl-gap-2-5 pl-flex-wrap">
                    <div className="pl-row pl-gap-2 pl-flex-wrap pl-min-w-0 pl-disabled-dim">
                      <Terminal
                        size={15}
                        style={{ color: "var(--accent-primary)", flexShrink: 0 }}
                      />
                      <strong className="mono pl-text-base">{profile.name}</strong>
                      <code className="mono muted pl-text-sm">
                        {profile.username}@{profile.host}:{profile.port}
                      </code>
                      <Badge tone={profile.authType === "privateKey" ? "info" : "amber"}>
                        {profile.authType === "privateKey" ? (
                          <KeyRound size={11} />
                        ) : (
                          <Lock size={11} />
                        )}{" "}
                        {profile.authType === "privateKey"
                          ? t("settings.ssh.authPrivateKeyShort")
                          : t("settings.ssh.authPasswordShort")}
                      </Badge>
                      {profile.accessMode === "allowlist" && (
                        <span title={allowedNames || undefined}>
                          <Badge tone="warn">
                            <ShieldCheck size={11} />{" "}
                            {t("settings.ssh.accessAllowlistBadge", {
                              count: profile.allowedScripts.length,
                            })}
                          </Badge>
                        </span>
                      )}
                      {!profile.hostKeyFingerprint && (
                        <Badge tone="neutral">{t("settings.ssh.fingerprintPending")}</Badge>
                      )}
                    </div>

                    <EntityActionBar
                      bottomOnMobile
                      toggle={
                        <ToggleSwitch
                          ariaLabel={t("settings.ssh.toggleEnabledAria", { name: profile.name })}
                          checked={profile.enabled}
                          disabled={togglingId === profile.profileId}
                          onChange={(checked) => void handleToggleEnabled(profile, checked)}
                        />
                      }
                    >
                      <Button
                        size="sm"
                        iconOnly
                        title={t("common.edit")}
                        aria-label={t("common.edit")}
                        onClick={() => openEditModal(profile)}
                      >
                        <Pencil size={12} />
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        iconOnly
                        title={t("common.delete")}
                        aria-label={t("common.delete")}
                        onClick={() => setDeleteTarget(profile)}
                      >
                        <Trash2 size={12} />
                      </Button>
                    </EntityActionBar>
                  </div>

                  {profile.remark && (
                    <div
                      className="muted pl-disabled-dim"
                      style={{ fontSize: "var(--text-sm)", paddingLeft: 23 }}
                    >
                      {profile.remark}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Modal
        open={modalOpen}
        size="lg"
        title={form.profileId ? t("settings.ssh.modalEditTitle") : t("settings.ssh.modalAddTitle")}
        subtitle={t("settings.ssh.modalSubtitle")}
        onClose={closeModal}
        footer={
          <>
            <Button
              style={{ marginRight: "auto" }}
              loading={testingDraft}
              disabled={testingDraft || saving}
              onClick={() => void handleTestDraft()}
            >
              {!testingDraft && <PlugZap size={12} />}{" "}
              {testingDraft ? t("settings.ssh.testing") : t("settings.ssh.testBtn")}
            </Button>
            <Button disabled={saving || testingDraft} onClick={closeModal}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              disabled={saving || testingDraft}
              onClick={() => void handleSave()}
            >
              {saving ? t("common.saving") : t("common.save")}
            </Button>
          </>
        }
      >
        <div className="pl-flex-col pl-gap-3">
          <FormErrorBanner message={fieldErrors.form} />
          {/* 区块一：连接信息 */}
          <div style={sectionPanelStyle}>
            <div style={sectionHeaderStyle}>
              <Server size={13} style={{ color: "var(--accent-primary)" }} />
              <span>{t("settings.ssh.sectionConnection")}</span>
            </div>

            <div className="pl-grid pl-grid-2 pl-gap-2-5">
              <label className="pl-field">
                <span className="pl-label">{t("settings.ssh.fieldName")}</span>
                <input
                  type="text"
                  className="pl-input mono"
                  placeholder={t("settings.ssh.fieldNamePlaceholder")}
                  value={form.name}
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, name: e.target.value }));
                    clearFieldError("name");
                  }}
                />
                <FieldError message={fieldErrors.name} />
              </label>

              <label className="pl-field">
                <span className="pl-label">{t("settings.ssh.fieldRemark")}</span>
                <input
                  type="text"
                  className="pl-input"
                  placeholder={t("settings.ssh.remarkPlaceholder")}
                  value={form.remark}
                  onChange={(e) => setForm((prev) => ({ ...prev, remark: e.target.value }))}
                />
              </label>
            </div>

            <div className="pl-flex pl-flex-wrap pl-gap-2-5">
              <label className="pl-field" style={{ flex: "1 1 130px", minWidth: 110 }}>
                <span className="pl-label">{t("settings.ssh.fieldUsername")}</span>
                <input
                  type="text"
                  className="pl-input mono"
                  placeholder="ubuntu"
                  value={form.username}
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, username: e.target.value }));
                    clearFieldError("username");
                  }}
                />
                <FieldError message={fieldErrors.username} />
              </label>

              <label className="pl-field" style={{ flex: "2 1 200px", minWidth: 160 }}>
                <span className="pl-label">{t("settings.ssh.fieldHost")}</span>
                <input
                  type="text"
                  className="pl-input mono"
                  placeholder="192.168.1.100"
                  value={form.host}
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, host: e.target.value }));
                    clearFieldError("host");
                  }}
                />
                <FieldError message={fieldErrors.host} />
              </label>

              <label className="pl-field" style={{ flex: "0 1 88px", minWidth: 80 }}>
                <span className="pl-label">{t("settings.ssh.fieldPort")}</span>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  className="pl-input mono"
                  value={form.port}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      port: Number(e.target.value) || DEFAULT_SSH_PORT,
                    }))
                  }
                />
              </label>
            </div>
          </div>

          {/* 区块二：身份认证 */}
          <div style={sectionPanelStyle}>
            <div className="pl-between pl-gap-2-5 pl-flex-wrap">
              <div style={sectionHeaderStyle}>
                <KeyRound size={13} style={{ color: "var(--accent-primary)" }} />
                <span>{t("settings.ssh.sectionAuth")}</span>
              </div>
              <SegmentedControl<SshAuthType>
                ariaLabel={t("settings.ssh.fieldAuthType")}
                value={form.authType}
                onChange={(next) => {
                  setForm((prev) => ({ ...prev, authType: next }));
                  setDraftTestResult(null);
                  clearFieldError("secret");
                }}
                options={[
                  { value: "privateKey", label: t("settings.ssh.authPrivateKey") },
                  { value: "password", label: t("settings.ssh.authPassword") },
                ]}
              />
            </div>

            {form.authType === "privateKey" ? (
              <>
                <div className="pl-field">
                  <SecretInput
                    key="ssh-private-key"
                    multiline
                    rows={5}
                    label={t("settings.ssh.fieldPrivateKey")}
                    ariaLabel={t("settings.ssh.fieldPrivateKey")}
                    savedMasked={canReuseSavedSecret ? form.existingSecretMasked : undefined}
                    onRevealSaved={
                      canReuseSavedSecret && form.profileId
                        ? async () =>
                            (await api.revealSshProfileSecret(form.profileId ?? "")).secret
                        : undefined
                    }
                    placeholder={
                      canReuseSavedSecret
                        ? t("settings.ssh.keepExistingPlaceholder")
                        : "-----BEGIN OPENSSH PRIVATE KEY-----\n..."
                    }
                    value={form.privateKey}
                    onChange={(next) => {
                      setForm((prev) => ({ ...prev, privateKey: next }));
                      clearFieldError("secret");
                      if (looksEncryptedPrivateKey(next)) {
                        setPassphraseEnabled(true);
                      }
                    }}
                  />
                  <FieldError message={fieldErrors.secret} />
                </div>

                <div className="pl-flex-col pl-gap-2">
                  <div className="pl-row pl-gap-1-5 pl-text-sm pl-text-secondary">
                    <Checkbox
                      checked={passphraseEnabled}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setPassphraseEnabled(checked);
                        setForm((prev) => ({
                          ...prev,
                          clearPassphrase: !checked && canReuseSavedPassphrase,
                          ...(!checked ? { passphrase: "" } : {}),
                        }));
                      }}
                    />
                    <span>{t("settings.ssh.passphraseToggle")}</span>
                  </div>

                  {passphraseEnabled && (
                    <div className="pl-field">
                      <SecretInput
                        key="ssh-passphrase"
                        ariaLabel={t("settings.ssh.fieldPassphrase")}
                        savedMasked={
                          canReuseSavedPassphrase && !form.clearPassphrase
                            ? form.existingPassphraseMasked
                            : undefined
                        }
                        onRevealSaved={
                          canReuseSavedPassphrase && form.profileId
                            ? async () =>
                                (await api.revealSshProfileSecret(form.profileId ?? "")).passphrase
                            : undefined
                        }
                        placeholder={
                          canReuseSavedPassphrase && !form.clearPassphrase
                            ? t("settings.ssh.keepExistingPlaceholder")
                            : t("settings.ssh.passphrasePlaceholder")
                        }
                        value={form.passphrase}
                        onChange={(next) =>
                          setForm((prev) => ({
                            ...prev,
                            passphrase: next,
                            clearPassphrase: false,
                          }))
                        }
                      />
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="pl-field">
                <span className="pl-label">{t("settings.ssh.fieldPassword")}</span>
                <SecretInput
                  key="ssh-password"
                  ariaLabel={t("settings.ssh.fieldPassword")}
                  savedMasked={canReuseSavedSecret ? form.existingSecretMasked : undefined}
                  onRevealSaved={
                    canReuseSavedSecret && form.profileId
                      ? async () => (await api.revealSshProfileSecret(form.profileId ?? "")).secret
                      : undefined
                  }
                  placeholder={
                    canReuseSavedSecret
                      ? t("settings.ssh.keepExistingPlaceholder")
                      : t("settings.ssh.passwordPlaceholder")
                  }
                  value={form.password}
                  onChange={(next) => {
                    setForm((prev) => ({ ...prev, password: next }));
                    clearFieldError("secret");
                  }}
                />
                <FieldError message={fieldErrors.secret} />
              </div>
            )}
          </div>

          {/* 区块三：安全与访问控制 */}
          <div style={sectionPanelStyle}>
            <div style={sectionHeaderStyle}>
              <ShieldCheck size={13} style={{ color: "var(--accent-primary)" }} />
              <span>{t("settings.ssh.sectionSecurity")}</span>
            </div>

            <div className="pl-field">
              <div className="pl-between pl-gap-2">
                <span className="pl-label pl-mb-0">{t("settings.ssh.fieldFingerprint")}</span>
                <div className="pl-row pl-gap-1-5">
                  {editingFingerprint ? (
                    <button
                      type="button"
                      style={{ ...microLinkButtonStyle, color: "var(--accent-primary)" }}
                      onClick={() => setEditingFingerprint(false)}
                    >
                      {t("settings.ssh.fingerprintDoneBtn")}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        style={microLinkButtonStyle}
                        onClick={() => setEditingFingerprint(true)}
                      >
                        <Pencil size={11} />
                        <span>
                          {hasFingerprint
                            ? t("settings.ssh.fingerprintEditBtn")
                            : t("settings.ssh.fingerprintManualBtn")}
                        </span>
                      </button>
                      {hasFingerprint && (
                        <button
                          type="button"
                          style={{ ...microLinkButtonStyle, color: "var(--status-danger)" }}
                          onClick={() => setForm((prev) => ({ ...prev, hostKeyFingerprint: "" }))}
                        >
                          <RotateCcw size={11} />
                          <span>{t("settings.ssh.fingerprintResetBtn")}</span>
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>

              {editingFingerprint ? (
                <>
                  <input
                    type="text"
                    className="pl-input mono"
                    placeholder="SHA256:..."
                    value={form.hostKeyFingerprint}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, hostKeyFingerprint: e.target.value }))
                    }
                  />
                  <span className="pl-help-text">{t("settings.ssh.fieldFingerprintHint")}</span>
                </>
              ) : (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "8px 10px",
                    borderRadius: "var(--radius-sm)",
                    border: "1px solid var(--border-subtle)",
                    background: "var(--bg-sunken)",
                    minHeight: 36,
                  }}
                >
                  <Fingerprint
                    size={14}
                    style={{
                      color: hasFingerprint ? "var(--status-success)" : "var(--text-muted)",
                      flexShrink: 0,
                    }}
                  />
                  {hasFingerprint ? (
                    <code className="mono pl-text-xs pl-break-all pl-text-primary">
                      {form.hostKeyFingerprint}
                    </code>
                  ) : (
                    <span className="muted pl-text-xs">
                      {t("settings.ssh.fingerprintEmptyHint")}
                    </span>
                  )}
                </div>
              )}
            </div>

            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "12px 16px",
                alignItems: "flex-start",
              }}
            >
              <div className="pl-field" style={{ flex: "1 1 260px", minWidth: 0 }}>
                <span className="pl-label">{t("settings.ssh.fieldAccessMode")}</span>
                <SegmentedControl<SshAccessMode>
                  ariaLabel={t("settings.ssh.fieldAccessMode")}
                  value={form.accessMode}
                  onChange={(next) => setForm((prev) => ({ ...prev, accessMode: next }))}
                  options={[
                    { value: "all", label: t("settings.ssh.accessModeAll") },
                    { value: "allowlist", label: t("settings.ssh.accessModeAllowlist") },
                  ]}
                />
                <span className="pl-help-text">{t("settings.ssh.fieldAccessModeHint")}</span>
              </div>

              <label className="pl-field" style={{ flex: "0 0 132px" }}>
                <span className="pl-label">{t("settings.ssh.fieldTimeoutSec")}</span>
                <div className="pl-relative pl-flex pl-items-center">
                  <input
                    type="number"
                    min={MIN_SSH_TIMEOUT_SEC}
                    max={MAX_SSH_TIMEOUT_SEC}
                    step={5}
                    className="pl-input mono"
                    style={{ width: "100%", paddingRight: 30 }}
                    value={form.defaultTimeoutSec}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        defaultTimeoutSec: Number(e.target.value) || DEFAULT_SSH_TIMEOUT_SEC,
                      }))
                    }
                  />
                  <span
                    className="muted"
                    style={{
                      position: "absolute",
                      right: 10,
                      fontSize: "var(--text-xs)",
                      pointerEvents: "none",
                    }}
                  >
                    {t("settings.ssh.secondsUnit")}
                  </span>
                </div>
              </label>
            </div>

            {form.accessMode === "allowlist" && (
              <div
                style={{
                  padding: 10,
                  borderRadius: 8,
                  border: "1px solid var(--border-subtle)",
                  background: "var(--bg-sunken)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <span className="pl-label pl-mb-0">{t("settings.ssh.allowedScriptsLabel")}</span>
                {scripts.length === 0 ? (
                  <span className="muted pl-text-sm">
                    {t("settings.ssh.noScriptsForAllowlist")}
                  </span>
                ) : (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                      maxHeight: 160,
                      overflowY: "auto",
                    }}
                  >
                    {scripts.map((s) => {
                      const checked = form.allowedScripts.includes(s.scriptId);
                      return (
                        <div key={s.scriptId} className="pl-row pl-gap-2 pl-text-sm">
                          <Checkbox
                            checked={checked}
                            onChange={() => toggleAllowedScript(s.scriptId)}
                          />
                          <span>{s.name}</span>
                          <code className="mono muted pl-text-xs">{s.scriptId}</code>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {draftTestResult && (
            <div
              style={{
                border: draftTestResult.ok
                  ? "1px solid var(--status-success)"
                  : "1px solid var(--status-danger)",
                borderRadius: "var(--radius-sm)",
                padding: "8px 10px",
                background: "var(--bg-sunken)",
                fontSize: "var(--text-xs)",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div className="pl-row pl-gap-2 pl-flex-wrap">
                {draftTestResult.ok ? (
                  <Badge tone="success">
                    <CheckCircle2 size={11} style={{ marginRight: 3 }} />
                    {t("settings.ssh.testOk", { ms: draftTestResult.durationMs })}
                  </Badge>
                ) : (
                  <Badge tone="danger">
                    <XCircle size={11} style={{ marginRight: 3 }} />
                    {t("settings.ssh.testFailed")}
                  </Badge>
                )}
                {draftTestResult.ok && draftTestResult.autoFilledFingerprint && (
                  <span className="muted">{t("settings.ssh.testFingerprintFilled")}</span>
                )}
              </div>
              {draftTestResult.ok && draftTestResult.fingerprint && (
                <code className="mono muted pl-text-xs pl-break-all">
                  {draftTestResult.fingerprint}
                </code>
              )}
              {!draftTestResult.ok && draftTestResult.error && (
                <div className="pl-text-danger pl-break-words">{draftTestResult.error}</div>
              )}
            </div>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={t("settings.ssh.deleteConfirmTitle")}
        message={t("settings.ssh.deleteConfirmMsg", { name: deleteTarget?.name ?? "" })}
        danger
        confirmLabel={t("common.delete")}
        onConfirm={() => {
          if (deleteTarget) {
            void handleDelete(deleteTarget);
          }
        }}
        onClose={() => setDeleteTarget(null)}
      />
    </>
  );
}
