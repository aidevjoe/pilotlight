import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  CloudDownload,
  ExternalLink,
  Eye,
  EyeOff,
  Pencil,
  Plus,
  Radar,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type ScriptListItem } from "../../lib/api/client.js";
import type {
  CookieSyncCaptureState,
  CookieSyncMode,
  CookieSyncRule,
  CookieSyncSourceItem,
  CookieSyncSourceType,
  CookieSyncTriggerMode,
  CookieSyncValueMode,
  EnvVarItem,
} from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { isPageHidden } from "../../lib/timers.js";
import {
  Badge,
  Button,
  ConfirmDialog,
  CopyButton,
  Drawer,
  EmptyState,
  EntityActionBar,
  FieldError,
  FilterChip,
  FormErrorBanner,
  Input,
  Modal,
  SearchInput,
  SegmentedControl,
  Select,
  Skeleton,
  ToggleSwitch,
} from "../ui/index.js";

const VALID_ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const COOKIECLOUD_REPO_URL = "https://github.com/easychen/CookieCloud";

interface EditableRule {
  id: string;
  enabled: boolean;
  domainsText: string;
  sourceType: CookieSyncSourceType;
  keysText: string;
  requireAllKeys: boolean;
  valueMode: CookieSyncValueMode;
  envName: string;
  envRemark: string;
  triggerMode: CookieSyncTriggerMode;
  triggerScriptId: string;
}

function createBlankRule(index: number, prefill?: Partial<Omit<EditableRule, "id">>): EditableRule {
  return {
    id: `rule_${Date.now().toString(36)}_${index}`,
    enabled: true,
    domainsText: "",
    sourceType: "cookie",
    keysText: "",
    requireAllKeys: true,
    valueMode: "pair",
    envName: "",
    envRemark: "",
    triggerMode: "none",
    triggerScriptId: "",
    ...prefill,
  };
}

function toEditableRule(rule: CookieSyncRule): EditableRule {
  return {
    id: rule.id,
    enabled: rule.enabled,
    domainsText: rule.domains.join(", "),
    sourceType: rule.sourceType,
    keysText: rule.keys.join(", "),
    requireAllKeys: rule.requireAllKeys !== false,
    valueMode: rule.valueMode,
    envName: rule.envName,
    envRemark: rule.envRemark,
    triggerMode: rule.triggerMode,
    triggerScriptId: rule.triggerScriptId ?? "",
  };
}

function buildServerUrl(ingestKey: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost:8765";
  return `${origin}/api/cookiecloud/${ingestKey}`;
}

function maskPassword(value: string): string {
  if (!value) return "—";
  if (value.length <= 6) return "••••••";
  return `${value.slice(0, 2)}••••••••${value.slice(-2)}`;
}

function collectSourceWhitelistDomains(source: CookieSyncSourceItem): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of source.rules) {
    if (!r.enabled) continue;
    for (const d of r.domains) {
      if (d && !seen.has(d)) {
        seen.add(d);
        out.push(d);
      }
    }
  }
  return out;
}

export function CookieSyncDrawer({
  open,
  onClose,
  existingEnvNames,
  existingEnvItems = [],
  onSynced,
}: {
  open: boolean;
  onClose: () => void;
  existingEnvNames: string[];
  existingEnvItems?: EnvVarItem[];
  onSynced?: () => void;
}) {
  const { t, locale } = useI18n();
  const { pushToast } = useAppStore();

  const [sources, setSources] = useState<CookieSyncSourceItem[]>([]);
  const [scripts, setScripts] = useState<ScriptListItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [revealedPasswords, setRevealedPasswords] = useState<Record<string, boolean>>({});
  const [pullingIds, setPullingIds] = useState<Record<string, boolean>>({});
  const [capturingIds, setCapturingIds] = useState<Record<string, boolean>>({});

  // Per-source ephemeral structure capture state
  const [capturesBySource, setCapturesBySource] = useState<Record<string, CookieSyncCaptureState>>(
    {},
  );
  const [selectedCaptureKeys, setSelectedCaptureKeys] = useState<
    Record<string, { sourceType: CookieSyncSourceType; keys: string[] }>
  >({});
  const [ruleSearchBySource, setRuleSearchBySource] = useState<Record<string, string>>({});
  const [expandedRuleKeys, setExpandedRuleKeys] = useState<Record<string, boolean>>({});
  const [nowTs, setNowTs] = useState(() => Date.now());

  // Create / Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingSource, setEditingSource] = useState<CookieSyncSourceItem | null>(null);
  const [formName, setFormName] = useState("");
  const [formMode, setFormMode] = useState<CookieSyncMode>("push");
  const [formRemoteUrl, setFormRemoteUrl] = useState("");
  const [formPollIntervalMin, setFormPollIntervalMin] = useState(30);
  const [formUuid, setFormUuid] = useState("");
  const [formPassword, setFormPassword] = useState("");
  const [showAdvancedCreds, setShowAdvancedCreds] = useState(false);
  const [formEnabled, setFormEnabled] = useState(true);
  const [formRules, setFormRules] = useState<EditableRule[]>([]);
  const [expandedModalRuleIds, setExpandedModalRuleIds] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [initialFormSnap, setInitialFormSnap] = useState("");
  const [confirmDiscardModal, setConfirmDiscardModal] = useState(false);

  // Confirmations
  const [confirmDelete, setConfirmDelete] = useState<CookieSyncSourceItem | null>(null);
  const [confirmRotate, setConfirmRotate] = useState<CookieSyncSourceItem | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [srcRes, scriptRes] = await Promise.all([
        api.listCookieSyncSources(),
        api.listScripts().catch(() => ({ items: [] as ScriptListItem[] })),
      ]);
      setSources(srcRes.items);
      setScripts(scriptRes.items);
    } catch (err) {
      pushToast(t("env.cookieSync.toastLoadFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }, [pushToast, t]);

  useEffect(() => {
    if (open) {
      void loadData();
    }
  }, [open, loadData]);

  // Poll any active capture sessions while drawer is open
  const listeningIds = useMemo(
    () =>
      Object.entries(capturesBySource)
        .filter(([, cap]) => cap.status === "listening")
        .map(([id]) => id),
    [capturesBySource],
  );

  useEffect(() => {
    if (!open || listeningIds.length === 0) return;
    const tickTimer = window.setInterval(() => {
      if (!isPageHidden()) setNowTs(Date.now());
    }, 1000);
    const pollTimer = window.setInterval(() => {
      if (isPageHidden()) return;
      void Promise.all(
        listeningIds.map(async (sourceId) => {
          try {
            const { capture } = await api.getCookieSyncCapture(sourceId);
            setCapturesBySource((prev) => {
              const prevStatus = prev[sourceId]?.status;
              if (prevStatus === "listening" && capture.status === "captured") {
                pushToast(t("env.cookieSync.captureDoneToast"), { tone: "success" });
                void loadData();
                onSynced?.();
              }
              return { ...prev, [sourceId]: capture };
            });
          } catch {
            // ignore transient poll error
          }
        }),
      );
    }, 2000);
    return () => {
      window.clearInterval(tickTimer);
      window.clearInterval(pollTimer);
    };
  }, [open, listeningIds, loadData, onSynced, pushToast, t]);

  const headlessScripts = useMemo(
    () =>
      scripts.filter((s) => {
        const plats = s.platforms ?? [];
        return plats.length === 0 || plats.includes("headless");
      }),
    [scripts],
  );

  const envLookup = useMemo(() => {
    const map = new Map<string, EnvVarItem>();
    for (const item of existingEnvItems) {
      map.set(`${item.name}\0${item.remark}`, item);
    }
    return map;
  }, [existingEnvItems]);

  const remarksByEnvName = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const item of existingEnvItems) {
      if (!item.remark) continue;
      const list = map.get(item.name) ?? [];
      if (!list.includes(item.remark)) {
        list.push(item.remark);
        map.set(item.name, list);
      }
    }
    return map;
  }, [existingEnvItems]);

  const notifyCopied = (label?: string) => {
    pushToast(label ? `${t("common.copied")}：${label}` : t("common.copied"), { tone: "info" });
  };

  const serializeForm = (
    name: string,
    mode: CookieSyncMode,
    remoteUrl: string,
    pollIntervalMin: number,
    uuid: string,
    password: string,
    enabled: boolean,
    rules: EditableRule[],
  ) => JSON.stringify({ name, mode, remoteUrl, pollIntervalMin, uuid, password, enabled, rules });

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const clearFieldError = (...keys: string[]) => {
    setFieldErrors((prev) => {
      let changed = false;
      for (const k of keys) {
        if (prev[k]) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next = { ...prev };
      for (const k of keys) delete next[k];
      return next;
    });
  };

  const openCreateModal = () => {
    setEditingSource(null);
    setFormName("");
    setFormMode("push");
    setFormRemoteUrl("");
    setFormPollIntervalMin(30);
    setFormUuid("");
    setFormPassword("");
    setShowAdvancedCreds(false);
    setFormEnabled(true);
    setFormRules([]);
    setExpandedModalRuleIds({});
    setInitialFormSnap(serializeForm("", "push", "", 30, "", "", true, []));
    setConfirmDiscardModal(false);
    setFieldErrors({});
    setModalOpen(true);
  };

  const openEditModal = (
    source: CookieSyncSourceItem,
    appendRulePrefill?: Partial<Omit<EditableRule, "id">>,
  ) => {
    setEditingSource(source);
    setFormName(source.name);
    setFormMode(source.mode);
    setFormRemoteUrl(source.remoteUrl ?? "");
    setFormPollIntervalMin(source.pollIntervalMin ?? 30);
    setFormUuid(source.uuid);
    setFormPassword(source.password);
    setShowAdvancedCreds(false);
    setFormEnabled(source.enabled);
    const baseRules = source.rules.map(toEditableRule);
    const initRules = [...baseRules];
    let addedRule: EditableRule | null = null;
    if (appendRulePrefill) {
      addedRule = createBlankRule(baseRules.length + 1, appendRulePrefill);
      baseRules.push(addedRule);
    }
    setFormRules(baseRules);
    if (addedRule) {
      setExpandedModalRuleIds({ [addedRule.id]: true });
    } else if (baseRules.length === 1 && baseRules[0]) {
      setExpandedModalRuleIds({ [baseRules[0].id]: true });
    } else {
      setExpandedModalRuleIds({});
    }
    setInitialFormSnap(
      serializeForm(
        source.name,
        source.mode,
        source.remoteUrl ?? "",
        source.pollIntervalMin ?? 30,
        source.uuid,
        source.password,
        source.enabled,
        initRules,
      ),
    );
    setConfirmDiscardModal(false);
    setFieldErrors({});
    setModalOpen(true);
  };

  const isModalDirty =
    modalOpen &&
    serializeForm(
      formName,
      formMode,
      formRemoteUrl,
      formPollIntervalMin,
      formUuid,
      formPassword,
      formEnabled,
      formRules,
    ) !== initialFormSnap;

  const requestCloseModal = () => {
    if (saving) return;
    if (isModalDirty) {
      setConfirmDiscardModal(true);
      return;
    }
    setModalOpen(false);
  };

  const updateRule = (index: number, patch: Partial<EditableRule>) => {
    setFormRules((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  };

  const removeRule = (index: number) => {
    setFormRules((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSave = async () => {
    const name = formName.trim();
    const nextErrors: Record<string, string> = {};
    if (!name) {
      nextErrors.name = t("env.cookieSync.toastNameRequired");
    }
    if (formMode === "pull") {
      if (!formRemoteUrl.trim()) nextErrors.remoteUrl = t("env.cookieSync.toastRemoteRequired");
      if (!formUuid.trim()) nextErrors.uuid = t("env.cookieSync.toastRemoteRequired");
      if (!formPassword.trim()) nextErrors.password = t("env.cookieSync.toastRemoteRequired");
    }

    const compiledRules: CookieSyncRule[] = [];
    for (let i = 0; i < formRules.length; i++) {
      const r = formRules[i];
      if (!r) continue;
      const domains = r.domainsText
        .split(/[,，;\s]+/)
        .map((d) => d.trim())
        .filter(Boolean);
      const envName = r.envName.trim();
      if (domains.length === 0) {
        nextErrors[`rule:${r.id}:domains`] = t("env.cookieSync.toastRuleInvalid", { index: i + 1 });
      }
      if (!envName || !VALID_ENV_NAME_RE.test(envName)) {
        nextErrors[`rule:${r.id}:envName`] = t("env.cookieSync.toastRuleInvalid", { index: i + 1 });
      }
      if (r.triggerMode !== "none" && !r.triggerScriptId.trim()) {
        nextErrors[`rule:${r.id}:triggerScriptId`] = t("env.cookieSync.toastRuleTriggerRequired", {
          index: i + 1,
        });
      }
      const keys = r.keysText
        .split(/[,，\n]/)
        .map((k) => k.trim())
        .filter(Boolean);
      compiledRules.push({
        id: r.id,
        enabled: r.enabled,
        domains,
        sourceType: r.sourceType,
        keys,
        requireAllKeys: r.requireAllKeys,
        valueMode: r.valueMode,
        envName,
        envRemark: r.envRemark.trim(),
        envTags: [],
        triggerMode: r.triggerMode,
        ...(r.triggerMode !== "none" && r.triggerScriptId.trim()
          ? { triggerScriptId: r.triggerScriptId.trim() }
          : {}),
      });
    }

    if (Object.keys(nextErrors).length > 0) {
      const rulesToExpand: Record<string, boolean> = {};
      for (const errKey of Object.keys(nextErrors)) {
        if (errKey.startsWith("rule:")) {
          const ruleId = errKey.split(":")[1];
          if (ruleId) {
            rulesToExpand[ruleId] = true;
          }
        }
      }
      if (Object.keys(rulesToExpand).length > 0) {
        setExpandedModalRuleIds((prev) => ({ ...prev, ...rulesToExpand }));
      }
      setFieldErrors(nextErrors);
      return;
    }
    setFieldErrors({});
    setSaving(true);
    try {
      const pullFields =
        formMode === "pull"
          ? {
              remoteUrl: formRemoteUrl.trim(),
              pollIntervalMin: formPollIntervalMin,
              uuid: formUuid.trim(),
              password: formPassword.trim(),
            }
          : {
              ...(showAdvancedCreds && formUuid.trim() ? { uuid: formUuid.trim() } : {}),
              ...(showAdvancedCreds && formPassword.trim()
                ? { password: formPassword.trim() }
                : {}),
            };
      if (editingSource) {
        await api.updateCookieSyncSource(editingSource.sourceId, {
          name,
          mode: formMode,
          ...(formMode === "push" ? { remoteUrl: null } : {}),
          ...pullFields,
          enabled: formEnabled,
          rules: compiledRules,
        });
        pushToast(t("env.cookieSync.toastUpdated"), { tone: "success" });
      } else {
        await api.createCookieSyncSource({
          name,
          mode: formMode,
          ...pullFields,
          enabled: formEnabled,
          rules: compiledRules,
        });
        pushToast(
          formMode === "pull" ? t("env.cookieSync.toastUpdated") : t("env.cookieSync.toastCreated"),
          { tone: "success" },
        );
      }
      setModalOpen(false);
      await loadData();
      onSynced?.();
    } catch (err) {
      setFieldErrors({ form: err instanceof Error ? err.message : String(err) });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (source: CookieSyncSourceItem, nextEnabled: boolean) => {
    try {
      const res = await api.updateCookieSyncSource(source.sourceId, { enabled: nextEnabled });
      setSources((prev) => prev.map((s) => (s.sourceId === source.sourceId ? res.item : s)));
      onSynced?.();
    } catch (err) {
      pushToast(t("env.cookieSync.toastSaveFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handlePullNow = async (source: CookieSyncSourceItem) => {
    if (pullingIds[source.sourceId]) return;
    setPullingIds((prev) => ({ ...prev, [source.sourceId]: true }));
    try {
      const res = await api.pullCookieSyncSource(source.sourceId);
      setSources((prev) => prev.map((s) => (s.sourceId === source.sourceId ? res.item : s)));
      pushToast(t("env.cookieSync.toastPullSuccess"), {
        tone: "success",
        detail: renderLastSyncSummary(res.item),
      });
      onSynced?.();
    } catch (err) {
      await loadData();
      pushToast(t("env.cookieSync.toastPullFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPullingIds((prev) => {
        const next = { ...prev };
        delete next[source.sourceId];
        return next;
      });
    }
  };

  const handleStartCapture = async (source: CookieSyncSourceItem) => {
    if (capturingIds[source.sourceId]) return;
    setCapturingIds((prev) => ({ ...prev, [source.sourceId]: true }));
    try {
      const { capture } = await api.startCookieSyncCapture(source.sourceId);
      setNowTs(Date.now());
      setCapturesBySource((prev) => ({ ...prev, [source.sourceId]: capture }));
      pushToast(
        capture.status === "captured"
          ? t("env.cookieSync.captureDoneToast")
          : t("env.cookieSync.captureStartedToast"),
        { tone: capture.status === "captured" ? "success" : "info" },
      );
    } catch (err) {
      pushToast(
        source.mode === "pull"
          ? t("env.cookieSync.toastPullFailed")
          : t("env.cookieSync.toastLoadFailed"),
        {
          tone: "danger",
          detail: err instanceof Error ? err.message : String(err),
        },
      );
    } finally {
      setCapturingIds((prev) => {
        const next = { ...prev };
        delete next[source.sourceId];
        return next;
      });
    }
  };

  const handleClearCapture = async (sourceId: string) => {
    try {
      await api.clearCookieSyncCapture(sourceId);
      setCapturesBySource((prev) => ({ ...prev, [sourceId]: { status: "idle" } }));
    } catch {
      // ignore
    }
  };

  const toggleCapturedKey = (
    sourceId: string,
    domain: string,
    sourceType: CookieSyncSourceType,
    keyName: string,
  ) => {
    const selKey = `${sourceId}:${domain}`;
    setSelectedCaptureKeys((prev) => {
      const cur = prev[selKey];
      if (!cur || cur.sourceType !== sourceType) {
        return { ...prev, [selKey]: { sourceType, keys: [keyName] } };
      }
      const exists = cur.keys.includes(keyName);
      const nextKeys = exists ? cur.keys.filter((k) => k !== keyName) : [...cur.keys, keyName];
      return { ...prev, [selKey]: { sourceType, keys: nextKeys } };
    });
  };

  const handleRotate = async () => {
    if (!confirmRotate) return;
    const target = confirmRotate;
    setConfirmRotate(null);
    try {
      const res = await api.rotateCookieSyncCredentials(target.sourceId, true);
      setSources((prev) => prev.map((s) => (s.sourceId === target.sourceId ? res.item : s)));
      pushToast(t("env.cookieSync.toastRotated"), { tone: "success" });
    } catch (err) {
      pushToast(t("env.cookieSync.toastSaveFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleDelete = async () => {
    if (!confirmDelete) return;
    const target = confirmDelete;
    setConfirmDelete(null);
    try {
      await api.deleteCookieSyncSource(target.sourceId);
      setSources((prev) => prev.filter((s) => s.sourceId !== target.sourceId));
      pushToast(t("env.cookieSync.toastDeleted"), { tone: "success" });
      onSynced?.();
    } catch (err) {
      pushToast(t("env.cookieSync.toastSaveFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const formatSyncTime = (ts?: number): string => {
    if (!ts) return t("env.cookieSync.neverSynced");
    return new Date(ts).toLocaleString(locale, {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  const renderLastSyncSummary = (src: CookieSyncSourceItem): string | undefined => {
    const st = src.lastSyncStats;
    if (st) {
      if (st.errorCode === "DECRYPT_FAILED") {
        return t("env.cookieSync.statsDecryptFailed");
      }
      if (st.errorCode === "PULL_FAILED") {
        return src.lastSyncMessage || t("env.cookieSync.toastPullFailed");
      }
      const base = t("env.cookieSync.statsSummary", {
        updated: st.updated,
        unchanged: st.unchanged,
        skipped: st.skipped,
        domains: st.domainCount,
      });
      return st.triggered > 0
        ? `${base} ${t("env.cookieSync.statsTriggered", { triggered: st.triggered })}`
        : base;
    }
    return src.lastSyncMessage;
  };

  const formatPollInterval = (minutes: number): string => {
    if (minutes <= 0) return t("env.cookieSync.pollManualOnly");
    if (minutes >= 60 && minutes % 60 === 0) {
      return t("env.cookieSync.pollEveryHours", { hours: minutes / 60 });
    }
    return t("env.cookieSync.pollEveryMinutes", { minutes });
  };

  return (
    <>
      <Drawer
        open={open}
        wide
        title={t("env.cookieSync.title")}
        subtitle={t("env.cookieSync.subtitle")}
        onClose={onClose}
        headerActions={
          <Button
            size="sm"
            iconOnly
            title={t("env.cookieSync.newSource")}
            aria-label={t("env.cookieSync.newSource")}
            onClick={openCreateModal}
          >
            <Plus size={14} />
          </Button>
        }
      >
        <div className="pl-flex-col pl-gap-3-5">
          <div
            className="pl-card"
            style={{
              padding: "10px 12px",
              background: "var(--bg-canvas)",
            }}
          >
            <div
              style={{
                display: "flex",
                flexDirection: "row",
                alignItems: "flex-start",
                gap: 10,
              }}
            >
              <ShieldCheck
                size={16}
                style={{ flexShrink: 0, marginTop: 2, color: "var(--status-success)" }}
              />
              <div className="pl-flex-col pl-gap-1-5 pl-min-w-0">
                <span
                  style={{
                    fontSize: "var(--text-sm)",
                    lineHeight: 1.5,
                    color: "var(--text-secondary)",
                  }}
                >
                  {t("env.cookieSync.securityNote")}
                </span>
                <div>
                  <a
                    href={COOKIECLOUD_REPO_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="pl-row"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      fontSize: "var(--text-xs)",
                      fontWeight: 500,
                      color: "var(--accent)",
                      textDecoration: "none",
                    }}
                  >
                    <ExternalLink size={12} />
                    <span>{t("env.cookieSync.getExtension")}</span>
                  </a>
                </div>
              </div>
            </div>
          </div>

          {loading ? (
            <Skeleton rows={4} />
          ) : sources.length === 0 ? (
            <EmptyState
              title={t("env.cookieSync.emptyTitle")}
              detail={t("env.cookieSync.emptyDesc")}
              action={
                <Button variant="primary" onClick={openCreateModal}>
                  <Plus size={14} /> {t("env.cookieSync.newSource")}
                </Button>
              }
            />
          ) : (
            sources.map((src) => {
              const serverUrl = buildServerUrl(src.ingestKey);
              const passwordShown = Boolean(revealedPasswords[src.sourceId]);
              const whitelistDomains = collectSourceWhitelistDomains(src);
              const capture = capturesBySource[src.sourceId];
              const isListening = capture?.status === "listening";
              const isCaptured = capture?.status === "captured";
              const remainingSec =
                isListening && capture.expiresAt
                  ? Math.max(0, Math.ceil((capture.expiresAt - nowTs) / 1000))
                  : 0;
              const summaryText = renderLastSyncSummary(src);
              const showAllSkippedHint =
                src.lastSyncStatus === "ok" &&
                src.lastSyncStats &&
                src.lastSyncStats.skipped > 0 &&
                src.lastSyncStats.updated === 0 &&
                src.lastSyncStats.unchanged === 0;

              return (
                <div
                  key={src.sourceId}
                  className="pl-card pl-flex-col pl-gap-3 pl-min-w-0 pl-overflow-hidden"
                  data-disabled={!src.enabled || undefined}
                >
                  <div className="pl-between pl-gap-2 pl-flex-wrap">
                    <div className="pl-row pl-gap-2 pl-flex-wrap pl-disabled-dim">
                      <strong className="pl-text-base">{src.name}</strong>
                      <Badge tone={src.mode === "pull" ? "info" : "neutral"}>
                        {src.mode === "pull"
                          ? `${t("env.cookieSync.badgePull")} · ${formatPollInterval(src.pollIntervalMin)}`
                          : t("env.cookieSync.badgePush")}
                      </Badge>
                      {src.lastSyncStatus === "ok" && (
                        <Badge tone="success">{t("env.cookieSync.statusOk")}</Badge>
                      )}
                      {src.lastSyncStatus === "error" && (
                        <Badge tone="danger">{t("env.cookieSync.statusError")}</Badge>
                      )}
                    </div>
                    <EntityActionBar
                      toggle={
                        <ToggleSwitch
                          checked={src.enabled}
                          ariaLabel={src.name}
                          onChange={(next) => void handleToggleEnabled(src, next)}
                        />
                      }
                    >
                      {src.mode === "push" && (
                        <Button
                          size="sm"
                          iconOnly
                          title={t("env.cookieSync.rotateBtn")}
                          aria-label={t("env.cookieSync.rotateBtn")}
                          onClick={() => setConfirmRotate(src)}
                        >
                          <RefreshCw size={12} />
                        </Button>
                      )}
                      <Button
                        size="sm"
                        iconOnly
                        title={t("common.edit")}
                        aria-label={t("common.edit")}
                        onClick={() => openEditModal(src)}
                      >
                        <Pencil size={12} />
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        iconOnly
                        title={t("common.delete")}
                        aria-label={t("common.delete")}
                        onClick={() => setConfirmDelete(src)}
                      >
                        <Trash2 size={12} />
                      </Button>
                    </EntityActionBar>
                  </div>

                  {/* Connection Info: Push (copy into extension) vs Pull (subscribed remote server) */}
                  <div
                    className="pl-disabled-dim"
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 10,
                      padding: "10px 12px",
                      borderRadius: 8,
                      border: "1px solid var(--border-subtle)",
                      background: "var(--bg-canvas)",
                      minWidth: 0,
                      maxWidth: "100%",
                      overflow: "hidden",
                    }}
                  >
                    <div className="pl-flex pl-items-center pl-justify-between pl-gap-2-5 pl-min-w-0">
                      <div className="pl-min-w-0 pl-flex-1 pl-overflow-hidden">
                        <div className="muted pl-text-2xs">
                          {src.mode === "pull"
                            ? t("env.cookieSync.remoteUrlLabel")
                            : t("env.cookieSync.serverUrl")}
                        </div>
                        <div
                          className="mono"
                          style={{
                            fontSize: "var(--text-xs)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                          title={src.mode === "pull" ? (src.remoteUrl ?? "") : serverUrl}
                        >
                          {src.mode === "pull" ? (src.remoteUrl ?? "—") : serverUrl}
                        </div>
                      </div>
                      <div className="pl-shrink-0">
                        <CopyButton
                          value={src.mode === "pull" ? (src.remoteUrl ?? "") : serverUrl}
                          iconSize={12}
                          label={`${t("common.copy")} ${src.mode === "pull" ? t("env.cookieSync.remoteUrlLabel") : t("env.cookieSync.serverUrl")}`}
                          onCopied={() =>
                            notifyCopied(
                              src.mode === "pull"
                                ? t("env.cookieSync.remoteUrlLabel")
                                : t("env.cookieSync.serverUrl"),
                            )
                          }
                          onCopyError={() => pushToast(t("common.copyFailed"), { tone: "warn" })}
                        />
                      </div>
                    </div>

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        minWidth: 0,
                        paddingTop: 8,
                        borderTop: "1px solid var(--border-subtle)",
                      }}
                    >
                      <div className="pl-min-w-0 pl-flex-1 pl-overflow-hidden">
                        <div className="muted pl-text-2xs">{t("env.cookieSync.uuid")}</div>
                        <div className="mono pl-text-xs pl-break-all">{src.uuid}</div>
                      </div>
                      <div className="pl-shrink-0">
                        <CopyButton
                          value={src.uuid}
                          iconSize={12}
                          label={`${t("common.copy")} ${t("env.cookieSync.uuid")}`}
                          onCopied={() => notifyCopied(t("env.cookieSync.uuid"))}
                          onCopyError={() => pushToast(t("common.copyFailed"), { tone: "warn" })}
                        />
                      </div>
                    </div>

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        minWidth: 0,
                        paddingTop: 8,
                        borderTop: "1px solid var(--border-subtle)",
                      }}
                    >
                      <div className="pl-min-w-0 pl-flex-1 pl-overflow-hidden">
                        <div className="muted pl-text-2xs">{t("env.cookieSync.password")}</div>
                        <div className="mono pl-text-xs pl-break-all">
                          {passwordShown ? src.password : maskPassword(src.password)}
                        </div>
                      </div>
                      <div className="pl-row pl-gap-1 pl-shrink-0">
                        <Button
                          size="sm"
                          iconOnly
                          title={passwordShown ? t("env.row.hideAria") : t("env.row.revealAria")}
                          aria-label={
                            passwordShown ? t("env.row.hideAria") : t("env.row.revealAria")
                          }
                          onClick={() =>
                            setRevealedPasswords((prev) => ({
                              ...prev,
                              [src.sourceId]: !prev[src.sourceId],
                            }))
                          }
                        >
                          {passwordShown ? <EyeOff size={12} /> : <Eye size={12} />}
                        </Button>
                        <CopyButton
                          value={src.password}
                          iconSize={12}
                          label={`${t("common.copy")} ${t("env.cookieSync.password")}`}
                          onCopied={() => notifyCopied(t("env.cookieSync.password"))}
                          onCopyError={() => pushToast(t("common.copyFailed"), { tone: "warn" })}
                        />
                      </div>
                    </div>

                    {whitelistDomains.length > 0 && (
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                          minWidth: 0,
                          paddingTop: 8,
                          borderTop: "1px solid var(--border-subtle)",
                        }}
                      >
                        <div className="pl-min-w-0 pl-flex-1 pl-overflow-hidden">
                          <div className="muted pl-text-2xs">
                            {t("env.cookieSync.whitelistLabel")}
                          </div>
                          <div
                            className="mono"
                            style={{
                              fontSize: "var(--text-xs)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                            title={whitelistDomains.join("\n")}
                          >
                            {whitelistDomains.join(", ")}
                          </div>
                        </div>
                        <div className="pl-shrink-0">
                          <CopyButton
                            value={whitelistDomains.join("\n")}
                            iconSize={12}
                            label={t("env.cookieSync.whitelistCopy")}
                            onCopied={() => notifyCopied(t("env.cookieSync.whitelistCopy"))}
                            onCopyError={() => pushToast(t("common.copyFailed"), { tone: "warn" })}
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Action bar: pull now (pull mode) + quick add rule + live key capture */}
                  <div className="pl-row pl-gap-2 pl-flex-wrap">
                    {src.mode === "pull" && (
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={Boolean(pullingIds[src.sourceId])}
                        onClick={() => void handlePullNow(src)}
                      >
                        <CloudDownload size={12} />{" "}
                        {pullingIds[src.sourceId]
                          ? t("env.cookieSync.pullingBtn")
                          : t("env.cookieSync.pullNowBtn")}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      onClick={() => openEditModal(src, { domainsText: "", envName: "" })}
                    >
                      <Plus size={12} /> {t("env.cookieSync.quickAddRule")}
                    </Button>
                    {isListening ? (
                      <Button size="sm" onClick={() => void handleClearCapture(src.sourceId)}>
                        <X size={12} /> {t("env.cookieSync.captureStop")} ({remainingSec}s)
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        disabled={Boolean(capturingIds[src.sourceId])}
                        onClick={() => void handleStartCapture(src)}
                      >
                        <Radar size={12} />{" "}
                        {src.mode === "pull"
                          ? t("env.cookieSync.capturePullBtn")
                          : t("env.cookieSync.captureBtn")}
                      </Button>
                    )}
                    {isCaptured && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void handleClearCapture(src.sourceId)}
                      >
                        {t("env.cookieSync.captureClear")}
                      </Button>
                    )}
                  </div>

                  {/* Listening / Captured structure panel (key names only, zero values) */}
                  {isListening && (
                    <div
                      style={{
                        padding: "10px 12px",
                        borderRadius: 8,
                        border: "1px dashed var(--accent)",
                        background: "var(--bg-canvas)",
                        fontSize: "var(--text-xs)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {t("env.cookieSync.captureListening", { seconds: remainingSec })}
                    </div>
                  )}

                  {isCaptured && capture && (
                    <div
                      style={{
                        padding: "10px 12px",
                        borderRadius: 8,
                        border: "1px solid var(--border-subtle)",
                        background: "var(--bg-canvas)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                      }}
                    >
                      <div className="pl-between">
                        <strong className="pl-text-sm">
                          {t("env.cookieSync.captureResultTitle", {
                            count: capture.totalDomainCount ?? capture.domains?.length ?? 0,
                          })}
                        </strong>
                      </div>
                      {!capture.domains || capture.domains.length === 0 ? (
                        <div className="muted pl-text-xs">{t("env.cookieSync.captureEmpty")}</div>
                      ) : (
                        capture.domains.map((dom) => {
                          const sel = selectedCaptureKeys[`${src.sourceId}:${dom.domain}`];
                          const selectedCount = sel?.keys.length ?? 0;
                          return (
                            <div
                              key={dom.domain}
                              style={{
                                padding: 8,
                                borderRadius: 6,
                                border: "1px solid var(--border-subtle)",
                                background: "var(--bg-surface)",
                                display: "flex",
                                flexDirection: "column",
                                gap: 6,
                              }}
                            >
                              <div className="pl-between pl-gap-1-5">
                                <span className="mono pl-text-xs pl-font-semibold">
                                  {dom.domain}
                                </span>
                                <div className="pl-row pl-gap-1-5">
                                  {dom.cookieKeys.length > 0 && (
                                    <Button
                                      size="sm"
                                      onClick={() =>
                                        openEditModal(src, {
                                          domainsText: dom.domain,
                                          sourceType: "cookie",
                                          keysText: "",
                                          valueMode: "pair",
                                        })
                                      }
                                    >
                                      {t("env.cookieSync.captureUseAll")}
                                    </Button>
                                  )}
                                  {selectedCount > 0 && sel && (
                                    <Button
                                      size="sm"
                                      variant="primary"
                                      onClick={() =>
                                        openEditModal(src, {
                                          domainsText: dom.domain,
                                          sourceType: sel.sourceType,
                                          keysText: sel.keys.join(", "),
                                          valueMode:
                                            sel.sourceType === "localStorage" &&
                                            sel.keys.length === 1
                                              ? "raw"
                                              : "pair",
                                        })
                                      }
                                    >
                                      {t("env.cookieSync.captureCreateRule")} ({selectedCount})
                                    </Button>
                                  )}
                                </div>
                              </div>

                              {dom.cookieKeys.length > 0 && (
                                <div className="pl-flex pl-flex-wrap pl-gap-1">
                                  <span
                                    className="muted"
                                    style={{
                                      fontSize: "var(--text-2xs)",
                                      marginRight: 4,
                                      alignSelf: "center",
                                    }}
                                  >
                                    {t("env.cookieSync.captureCookieKeys")}:
                                  </span>
                                  {dom.cookieKeys.map((k) => {
                                    const active =
                                      sel?.sourceType === "cookie" && sel.keys.includes(k);
                                    return (
                                      <FilterChip
                                        key={`c:${k}`}
                                        active={active}
                                        onClick={() =>
                                          toggleCapturedKey(src.sourceId, dom.domain, "cookie", k)
                                        }
                                      >
                                        {k}
                                      </FilterChip>
                                    );
                                  })}
                                </div>
                              )}

                              {dom.localStorageKeys.length > 0 && (
                                <div className="pl-flex pl-flex-wrap pl-gap-1">
                                  <span
                                    className="muted"
                                    style={{
                                      fontSize: "var(--text-2xs)",
                                      marginRight: 4,
                                      alignSelf: "center",
                                    }}
                                  >
                                    {t("env.cookieSync.captureLsKeys")}:
                                  </span>
                                  {dom.localStorageKeys.map((k) => {
                                    const active =
                                      sel?.sourceType === "localStorage" && sel.keys.includes(k);
                                    return (
                                      <FilterChip
                                        key={`ls:${k}`}
                                        active={active}
                                        onClick={() =>
                                          toggleCapturedKey(
                                            src.sourceId,
                                            dom.domain,
                                            "localStorage",
                                            k,
                                          )
                                        }
                                      >
                                        {k}
                                      </FilterChip>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}

                  {/* Rule summary cards with live target env status */}
                  {src.rules.length > 0 &&
                    (() => {
                      const ruleQuery = (ruleSearchBySource[src.sourceId] ?? "")
                        .trim()
                        .toLowerCase();
                      const statusRank = (envItem: EnvVarItem | undefined): number => {
                        if (!envItem) return 0;
                        if (envItem.status === "expired") return 2;
                        if (envItem.status === "invalid") return 1;
                        return 0;
                      };
                      const enriched = src.rules.map((r) => ({
                        rule: r,
                        envItem: envLookup.get(`${r.envName}\0${r.envRemark}`),
                      }));
                      const filtered = ruleQuery
                        ? enriched.filter(({ rule }) => {
                            return (
                              rule.envName.toLowerCase().includes(ruleQuery) ||
                              rule.envRemark.toLowerCase().includes(ruleQuery) ||
                              rule.sourceType.toLowerCase().includes(ruleQuery) ||
                              rule.domains.some((d) => d.toLowerCase().includes(ruleQuery)) ||
                              rule.keys.some((k) => k.toLowerCase().includes(ruleQuery))
                            );
                          })
                        : enriched;
                      const sorted = [...filtered].sort(
                        (a, b) => statusRank(b.envItem) - statusRank(a.envItem),
                      );
                      const MAX_INLINE_KEYS = 4;

                      return (
                        <div className="pl-cs-rules-section">
                          {src.rules.length > 5 && (
                            <SearchInput
                              size="sm"
                              className="pl-cs-rule-search"
                              ariaLabel={t("env.cookieSync.ruleSearchPlaceholder")}
                              placeholder={t("env.cookieSync.ruleSearchPlaceholder")}
                              value={ruleSearchBySource[src.sourceId] ?? ""}
                              onChange={(next) =>
                                setRuleSearchBySource((prev) => ({
                                  ...prev,
                                  [src.sourceId]: next,
                                }))
                              }
                            />
                          )}

                          {sorted.length === 0 ? (
                            <EmptyState
                              surface="dashed"
                              compact
                              detail={t("env.cookieSync.ruleSearchEmpty")}
                            />
                          ) : (
                            <div className="pl-cs-rule-list">
                              {sorted.map(({ rule: r, envItem }) => {
                                const domainsDisplay = r.domains.join(", ");
                                const expandKey = `${src.sourceId}:${r.id}`;
                                const isExpanded = Boolean(expandedRuleKeys[expandKey]);
                                const hiddenCount =
                                  !isExpanded && r.keys.length > MAX_INLINE_KEYS
                                    ? r.keys.length - MAX_INLINE_KEYS
                                    : 0;
                                const visibleKeys =
                                  hiddenCount > 0 ? r.keys.slice(0, MAX_INLINE_KEYS) : r.keys;
                                const alertTone =
                                  envItem && envItem.status !== "active"
                                    ? envItem.status
                                    : undefined;

                                return (
                                  <div
                                    key={r.id}
                                    className="pl-cs-rule-card"
                                    data-alert={alertTone}
                                    data-disabled={!r.enabled || undefined}
                                  >
                                    <div className="pl-cs-rule-head">
                                      <div className="pl-cs-rule-target pl-disabled-dim">
                                        <span className="pl-cs-rule-env mono">{r.envName}</span>
                                        {r.envRemark && (
                                          <span className="pl-cs-rule-remark">{r.envRemark}</span>
                                        )}
                                      </div>
                                      <div className="pl-cs-rule-status">
                                        {envItem && (
                                          <Badge
                                            tone={
                                              envItem.status === "expired"
                                                ? "danger"
                                                : envItem.status === "invalid"
                                                  ? "warn"
                                                  : "success"
                                            }
                                            dot={envItem.status !== "active"}
                                          >
                                            {envItem.status === "expired"
                                              ? t("env.status.expired")
                                              : envItem.status === "invalid"
                                                ? t("env.status.invalid")
                                                : t("env.status.active")}
                                          </Badge>
                                        )}
                                        <Button
                                          variant="ghost"
                                          size="sm"
                                          iconOnly
                                          className="pl-cs-rule-edit-btn"
                                          title={t("common.edit")}
                                          aria-label={t("common.edit")}
                                          onClick={() => openEditModal(src)}
                                        >
                                          <Pencil size={12} />
                                        </Button>
                                      </div>
                                    </div>

                                    <div className="pl-cs-rule-meta pl-disabled-dim">
                                      <span className="pl-cs-type-pill">{r.sourceType}</span>
                                      <span className="pl-cs-rule-domain mono">
                                        {domainsDisplay}
                                      </span>
                                      {visibleKeys.length > 0 && (
                                        <div className="pl-cs-key-list">
                                          {visibleKeys.map((k) => (
                                            <span key={k} className="pl-cs-key-pill mono">
                                              {k}
                                            </span>
                                          ))}
                                          {hiddenCount > 0 && (
                                            <button
                                              type="button"
                                              className="pl-cs-key-more"
                                              title={t("env.cookieSync.ruleKeysExpand", {
                                                count: hiddenCount,
                                              })}
                                              onClick={() =>
                                                setExpandedRuleKeys((prev) => ({
                                                  ...prev,
                                                  [expandKey]: true,
                                                }))
                                              }
                                            >
                                              +{hiddenCount}
                                            </button>
                                          )}
                                          {isExpanded && r.keys.length > MAX_INLINE_KEYS && (
                                            <button
                                              type="button"
                                              className="pl-cs-key-more"
                                              onClick={() =>
                                                setExpandedRuleKeys((prev) => ({
                                                  ...prev,
                                                  [expandKey]: false,
                                                }))
                                              }
                                            >
                                              {t("env.cookieSync.ruleKeysCollapse")}
                                            </button>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })()}

                  {/* Last sync footer + diagnostic hint */}
                  <div className="pl-flex-col pl-gap-1 pl-disabled-dim">
                    <div className="muted pl-text-xs pl-flex pl-justify-between pl-gap-2 pl-flex-wrap">
                      <span>
                        {formatSyncTime(src.lastSyncAt)}
                        {src.syncCount > 0
                          ? ` · ${t("env.cookieSync.syncCount", { count: src.syncCount })}`
                          : ""}
                      </span>
                      {summaryText && <span>{summaryText}</span>}
                    </div>
                    {showAllSkippedHint && (
                      <div className="pl-row pl-text-xs pl-text-warn pl-gap-1-5 pl-items-start pl-flex-nowrap">
                        <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 2 }} />
                        <span className="pl-min-w-0 pl-flex-1">
                          {t("env.cookieSync.statsAllSkippedHint")}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </Drawer>

      <Modal
        open={modalOpen}
        size="lg"
        title={
          editingSource
            ? t("env.cookieSync.modalEdit", { name: editingSource.name })
            : t("env.cookieSync.modalCreate")
        }
        onClose={requestCloseModal}
        footer={
          <Button variant="primary" disabled={saving} onClick={() => void handleSave()}>
            {saving ? t("common.saving") : t("common.save")}
          </Button>
        }
      >
        <div className="pl-flex-col pl-gap-4">
          <FormErrorBanner message={fieldErrors.form} />

          <section className="pl-cs-modal-section">
            <div className="pl-cs-modal-section-head">
              <span className="pl-cs-modal-section-title">{t("env.cookieSync.sectionBasic")}</span>
              <div className="pl-cs-modal-enable-inline">
                <span className="pl-label">{t("env.cookieSync.fieldEnabled")}</span>
                <ToggleSwitch
                  checked={formEnabled}
                  ariaLabel={t("env.cookieSync.fieldEnabled")}
                  onChange={setFormEnabled}
                />
              </div>
            </div>

            <div className="pl-cs-modal-basic-row">
              <label className="pl-field">
                <span className="pl-label">{t("env.cookieSync.fieldName")}</span>
                <Input
                  placeholder={t("env.cookieSync.placeholderName")}
                  invalid={Boolean(fieldErrors.name)}
                  value={formName}
                  onChange={(e) => {
                    setFormName(e.target.value);
                    clearFieldError("name");
                  }}
                />
                <FieldError message={fieldErrors.name} />
              </label>

              <div className="pl-field">
                <span className="pl-label">{t("env.cookieSync.modeLabel")}</span>
                <SegmentedControl<CookieSyncMode>
                  ariaLabel={t("env.cookieSync.modeLabel")}
                  value={formMode}
                  onChange={(next) => {
                    setFormMode(next);
                    clearFieldError("remoteUrl", "uuid", "password");
                  }}
                  options={[
                    { value: "push", label: t("env.cookieSync.modePush") },
                    { value: "pull", label: t("env.cookieSync.modePull") },
                  ]}
                />
              </div>
            </div>

            <span className="muted pl-text-xs">
              {formMode === "pull"
                ? t("env.cookieSync.modePullDesc")
                : t("env.cookieSync.modePushDesc")}
            </span>

            {formMode === "pull" ? (
              <>
                <label className="pl-field">
                  <span className="pl-label">{t("env.cookieSync.fieldRemoteUrl")}</span>
                  <Input
                    mono
                    invalid={Boolean(fieldErrors.remoteUrl)}
                    placeholder={t("env.cookieSync.placeholderRemoteUrl")}
                    value={formRemoteUrl}
                    onChange={(e) => {
                      setFormRemoteUrl(e.target.value);
                      clearFieldError("remoteUrl");
                    }}
                  />
                  <FieldError message={fieldErrors.remoteUrl} />
                </label>

                <div className="pl-cs-modal-grid-2">
                  <label className="pl-field">
                    <span className="pl-label">{t("env.cookieSync.fieldUuidRequired")}</span>
                    <Input
                      mono
                      invalid={Boolean(fieldErrors.uuid)}
                      autoComplete="off"
                      value={formUuid}
                      onChange={(e) => {
                        setFormUuid(e.target.value);
                        clearFieldError("uuid");
                      }}
                    />
                    <FieldError message={fieldErrors.uuid} />
                  </label>
                  <label className="pl-field">
                    <span className="pl-label">{t("env.cookieSync.fieldPasswordRequired")}</span>
                    <Input
                      mono
                      invalid={Boolean(fieldErrors.password)}
                      autoComplete="off"
                      value={formPassword}
                      onChange={(e) => {
                        setFormPassword(e.target.value);
                        clearFieldError("password");
                      }}
                    />
                    <FieldError message={fieldErrors.password} />
                  </label>
                </div>

                <label className="pl-field">
                  <span className="pl-label">{t("env.cookieSync.fieldPollInterval")}</span>
                  <Select
                    value={formPollIntervalMin}
                    onChange={(e) => setFormPollIntervalMin(Number(e.target.value))}
                  >
                    <option value={0}>{t("env.cookieSync.pollManualOnly")}</option>
                    <option value={5}>
                      {t("env.cookieSync.pollEveryMinutes", { minutes: 5 })}
                    </option>
                    <option value={15}>
                      {t("env.cookieSync.pollEveryMinutes", { minutes: 15 })}
                    </option>
                    <option value={30}>
                      {t("env.cookieSync.pollEveryMinutes", { minutes: 30 })}
                    </option>
                    <option value={60}>{t("env.cookieSync.pollEveryHours", { hours: 1 })}</option>
                    <option value={360}>{t("env.cookieSync.pollEveryHours", { hours: 6 })}</option>
                    <option value={1440}>
                      {t("env.cookieSync.pollEveryHours", { hours: 24 })}
                    </option>
                    {![0, 5, 15, 30, 60, 360, 1440].includes(formPollIntervalMin) && (
                      <option value={formPollIntervalMin}>
                        {formatPollInterval(formPollIntervalMin)}
                      </option>
                    )}
                  </Select>
                  <span className="muted pl-text-xs">{t("env.cookieSync.pollHint")}</span>
                </label>
              </>
            ) : (
              <>
                {!editingSource && !showAdvancedCreds && (
                  <div className="muted pl-text-xs">{t("env.cookieSync.autoGenHint")}</div>
                )}

                <button
                  type="button"
                  className="pl-cs-modal-adv-btn"
                  aria-expanded={showAdvancedCreds}
                  onClick={() => setShowAdvancedCreds((v) => !v)}
                >
                  {showAdvancedCreds ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  <span>{t("env.cookieSync.advancedCredentials")}</span>
                </button>
                {showAdvancedCreds && (
                  <div className="pl-cs-modal-grid-2">
                    <label className="pl-field">
                      <span className="pl-label">{t("env.cookieSync.fieldUuid")}</span>
                      <Input
                        mono
                        autoComplete="off"
                        value={formUuid}
                        onChange={(e) => setFormUuid(e.target.value)}
                      />
                    </label>
                    <label className="pl-field">
                      <span className="pl-label">{t("env.cookieSync.fieldPassword")}</span>
                      <Input
                        mono
                        autoComplete="off"
                        value={formPassword}
                        onChange={(e) => setFormPassword(e.target.value)}
                      />
                    </label>
                  </div>
                )}
              </>
            )}
          </section>

          <section className="pl-cs-modal-rules">
            <div className="pl-between">
              <div className="pl-row pl-gap-2">
                <strong className="pl-text-sm">{t("env.cookieSync.rulesTitle")}</strong>
                {formRules.length > 0 && <Badge>{formRules.length}</Badge>}
              </div>
              <Button
                size="sm"
                onClick={() => {
                  const nextRule = createBlankRule(formRules.length + 1);
                  setFormRules((prev) => [...prev, nextRule]);
                  setExpandedModalRuleIds((prev) => ({ ...prev, [nextRule.id]: true }));
                }}
              >
                <Plus size={12} /> {t("env.cookieSync.addRule")}
              </Button>
            </div>

            {formRules.length === 0 ? (
              <EmptyState surface="dashed" compact detail={t("env.cookieSync.noRulesHint")} />
            ) : (
              formRules.map((rule, index) => {
                const remarkOptions = remarksByEnvName.get(rule.envName.trim()) ?? [];
                const remarkListId = `pl-cc-remarks-${rule.id}`;
                const parsedKeys = rule.keysText
                  .split(/[,，\n]/)
                  .map((k) => k.trim())
                  .filter(Boolean);
                const hasKeys = parsedKeys.length > 0;
                const isExpanded = Boolean(expandedModalRuleIds[rule.id]);
                const primaryDomain = rule.domainsText
                  .split(/[,，;\s]+/)
                  .map((d) => d.trim())
                  .filter(Boolean)[0];
                const trimmedEnv = rule.envName.trim();
                const sourceLabel =
                  rule.sourceType === "localStorage"
                    ? t("env.cookieSync.ruleSourceLocalStorage")
                    : t("env.cookieSync.ruleSourceCookie");
                const triggerShort =
                  rule.triggerMode === "on_recovery"
                    ? t("env.cookieSync.ruleTriggerShortRecovery")
                    : rule.triggerMode === "on_change"
                      ? t("env.cookieSync.ruleTriggerShortChange")
                      : null;

                return (
                  <div
                    key={rule.id}
                    className="pl-cs-modal-rule"
                    data-expanded={isExpanded || undefined}
                    data-disabled={!rule.enabled || undefined}
                  >
                    <div className="pl-cs-modal-rule-head">
                      <button
                        type="button"
                        className="pl-cs-modal-rule-toggle pl-disabled-dim"
                        aria-expanded={isExpanded}
                        onClick={() =>
                          setExpandedModalRuleIds((prev) => ({
                            ...prev,
                            [rule.id]: !prev[rule.id],
                          }))
                        }
                      >
                        {isExpanded ? (
                          <ChevronDown size={14} className="pl-cs-modal-rule-chevron" />
                        ) : (
                          <ChevronRight size={14} className="pl-cs-modal-rule-chevron" />
                        )}
                        <span className="pl-cs-modal-rule-idx">#{index + 1}</span>
                        <span className="pl-cs-modal-rule-summary">
                          {primaryDomain || trimmedEnv ? (
                            <>
                              <span className="pl-cs-modal-rule-summary-text mono">
                                {primaryDomain || "…"}
                              </span>
                              <span className="pl-cs-modal-rule-summary-arrow">→</span>
                              <span className="pl-cs-modal-rule-summary-text mono">
                                {trimmedEnv || "…"}
                              </span>
                              {rule.envRemark.trim() && (
                                <span className="pl-cs-modal-rule-summary-remark">
                                  · {rule.envRemark.trim()}
                                </span>
                              )}
                            </>
                          ) : (
                            <span className="muted">{t("env.cookieSync.ruleUnconfigured")}</span>
                          )}
                        </span>
                        {!isExpanded && (
                          <span className="pl-cs-modal-rule-meta-pills">
                            <span className="pl-cs-modal-rule-pill">{sourceLabel}</span>
                            {hasKeys && (
                              <span className="pl-cs-modal-rule-pill" data-active="true">
                                {t("env.cookieSync.ruleKeysCount", { count: parsedKeys.length })}
                              </span>
                            )}
                            {triggerShort && (
                              <span className="pl-cs-modal-rule-pill" data-active="true">
                                {triggerShort}
                              </span>
                            )}
                          </span>
                        )}
                      </button>
                      <EntityActionBar
                        toggle={
                          <ToggleSwitch
                            checked={rule.enabled}
                            ariaLabel={`rule-${index + 1}`}
                            onChange={(next) => updateRule(index, { enabled: next })}
                          />
                        }
                      >
                        <Button
                          size="sm"
                          variant="danger"
                          iconOnly
                          title={t("common.delete")}
                          aria-label={t("common.delete")}
                          onClick={() => removeRule(index)}
                        >
                          <Trash2 size={12} />
                        </Button>
                      </EntityActionBar>
                    </div>

                    {isExpanded && (
                      <div className="pl-cs-modal-rule-body">
                        <div className="pl-cs-modal-grid-3">
                          <label className="pl-field">
                            <span className="pl-label">{t("env.cookieSync.ruleDomain")}</span>
                            <Input
                              mono
                              invalid={Boolean(fieldErrors[`rule:${rule.id}:domains`])}
                              placeholder={t("env.cookieSync.ruleDomainPlaceholder")}
                              value={rule.domainsText}
                              onChange={(e) => {
                                updateRule(index, { domainsText: e.target.value });
                                clearFieldError(`rule:${rule.id}:domains`);
                              }}
                            />
                            <FieldError message={fieldErrors[`rule:${rule.id}:domains`]} />
                          </label>
                          <label className="pl-field">
                            <span className="pl-label">{t("env.cookieSync.ruleEnvName")}</span>
                            <Input
                              mono
                              invalid={Boolean(fieldErrors[`rule:${rule.id}:envName`])}
                              list="pl-cookie-sync-env-names"
                              placeholder="MY_COOKIE"
                              value={rule.envName}
                              onChange={(e) => {
                                updateRule(index, { envName: e.target.value });
                                clearFieldError(`rule:${rule.id}:envName`);
                              }}
                            />
                            <FieldError message={fieldErrors[`rule:${rule.id}:envName`]} />
                          </label>
                          <label className="pl-field">
                            <span className="pl-label">{t("env.cookieSync.ruleEnvRemark")}</span>
                            <Input
                              placeholder={t("env.cookieSync.ruleEnvRemarkPlaceholder")}
                              list={remarkOptions.length > 0 ? remarkListId : undefined}
                              value={rule.envRemark}
                              onChange={(e) => updateRule(index, { envRemark: e.target.value })}
                            />
                            {remarkOptions.length > 0 && (
                              <datalist id={remarkListId}>
                                {remarkOptions.map((rem) => (
                                  <option key={rem} value={rem} />
                                ))}
                              </datalist>
                            )}
                          </label>
                        </div>

                        <div className="pl-cs-modal-rule-divider" />

                        <div className="pl-cs-modal-grid-extract">
                          <label className="pl-field">
                            <span className="pl-label">{t("env.cookieSync.ruleSourceType")}</span>
                            <Select
                              value={rule.sourceType}
                              onChange={(e) => {
                                const nextType = e.target.value as CookieSyncSourceType;
                                updateRule(index, {
                                  sourceType: nextType,
                                  valueMode: nextType === "localStorage" ? "raw" : "pair",
                                });
                              }}
                            >
                              <option value="cookie">{t("env.cookieSync.ruleSourceCookie")}</option>
                              <option value="localStorage">
                                {t("env.cookieSync.ruleSourceLocalStorage")}
                              </option>
                            </Select>
                          </label>
                          <label className="pl-field">
                            <span className="pl-label">{t("env.cookieSync.ruleValueMode")}</span>
                            <Select
                              value={rule.valueMode}
                              onChange={(e) =>
                                updateRule(index, {
                                  valueMode: e.target.value as CookieSyncValueMode,
                                })
                              }
                            >
                              <option value="pair">{t("env.cookieSync.ruleModePair")}</option>
                              <option value="raw">{t("env.cookieSync.ruleModeRaw")}</option>
                            </Select>
                          </label>
                          <label className="pl-field">
                            <span className="pl-label">{t("env.cookieSync.ruleKeys")}</span>
                            <Input
                              mono
                              placeholder={t("env.cookieSync.ruleKeysPlaceholder")}
                              value={rule.keysText}
                              onChange={(e) => updateRule(index, { keysText: e.target.value })}
                            />
                          </label>
                        </div>

                        {hasKeys && (
                          <div className="pl-cs-modal-inline-toggle">
                            <span className="pl-text-xs pl-text-secondary">
                              {t("env.cookieSync.ruleRequireAllKeys")}
                            </span>
                            <ToggleSwitch
                              checked={rule.requireAllKeys}
                              ariaLabel={t("env.cookieSync.ruleRequireAllKeys")}
                              onChange={(next) => updateRule(index, { requireAllKeys: next })}
                            />
                          </div>
                        )}

                        <div
                          className={rule.triggerMode !== "none" ? "pl-cs-modal-grid-2" : undefined}
                        >
                          <label className="pl-field">
                            <span className="pl-label">{t("env.cookieSync.ruleTriggerMode")}</span>
                            <Select
                              value={rule.triggerMode}
                              onChange={(e) => {
                                updateRule(index, {
                                  triggerMode: e.target.value as CookieSyncTriggerMode,
                                });
                                clearFieldError(`rule:${rule.id}:triggerScriptId`);
                              }}
                            >
                              <option value="none">{t("env.cookieSync.ruleTriggerNone")}</option>
                              <option value="on_recovery">
                                {t("env.cookieSync.ruleTriggerRecovery")}
                              </option>
                              <option value="on_change">
                                {t("env.cookieSync.ruleTriggerChange")}
                              </option>
                            </Select>
                          </label>
                          {rule.triggerMode !== "none" && (
                            <label className="pl-field">
                              <span className="pl-label">
                                {t("env.cookieSync.ruleTriggerScript")}
                              </span>
                              <Select
                                invalid={Boolean(fieldErrors[`rule:${rule.id}:triggerScriptId`])}
                                value={rule.triggerScriptId}
                                onChange={(e) => {
                                  updateRule(index, { triggerScriptId: e.target.value });
                                  clearFieldError(`rule:${rule.id}:triggerScriptId`);
                                }}
                              >
                                <option value="">
                                  {t("env.cookieSync.ruleTriggerScriptPlaceholder")}
                                </option>
                                {headlessScripts.map((s) => (
                                  <option key={s.scriptId} value={s.scriptId}>
                                    {s.name} ({s.scriptId})
                                  </option>
                                ))}
                              </Select>
                              <FieldError
                                message={fieldErrors[`rule:${rule.id}:triggerScriptId`]}
                              />
                            </label>
                          )}
                        </div>
                        {rule.triggerMode === "on_change" && (
                          <div className="pl-row pl-text-xs pl-text-warn pl-gap-1-5 pl-items-start pl-flex-nowrap">
                            <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 2 }} />
                            <span className="pl-min-w-0 pl-flex-1">
                              {t("env.cookieSync.ruleTriggerChangeWarn")}
                            </span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}

            <datalist id="pl-cookie-sync-env-names">
              {existingEnvNames.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </section>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(confirmRotate)}
        title={t("env.cookieSync.rotateTitle")}
        message={confirmRotate ? t("env.cookieSync.rotateDesc", { name: confirmRotate.name }) : ""}
        confirmLabel={t("env.cookieSync.rotateConfirm")}
        danger
        onClose={() => setConfirmRotate(null)}
        onConfirm={() => void handleRotate()}
      />

      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title={t("env.cookieSync.deleteTitle")}
        message={confirmDelete ? t("env.cookieSync.deleteDesc", { name: confirmDelete.name }) : ""}
        confirmLabel={t("common.delete")}
        danger
        onClose={() => setConfirmDelete(null)}
        onConfirm={() => void handleDelete()}
      />

      <ConfirmDialog
        open={confirmDiscardModal}
        title={t("env.cookieSync.unsavedTitle")}
        message={t("env.cookieSync.unsavedMsg")}
        confirmLabel={t("env.cookieSync.unsavedConfirm")}
        danger
        onClose={() => setConfirmDiscardModal(false)}
        onConfirm={() => {
          setConfirmDiscardModal(false);
          setModalOpen(false);
        }}
      />
    </>
  );
}
