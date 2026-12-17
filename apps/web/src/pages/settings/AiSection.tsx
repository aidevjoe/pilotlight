import {
  AI_REASONING_MODES,
  AI_TIERS,
  type AiCapabilitiesSummary,
  type AiModelOption,
  type AiProviderModelPublicView,
  type AiProviderPublicView,
  type AiProviderTestResult,
  type AiReasoningMode,
  type AiRoutingConfig,
  type AiTier,
  type AiUsageSummary,
  DEFAULT_AI_ROUTING_CONFIG,
} from "@pilot/contracts";
import {
  Activity,
  Brain,
  CheckCircle2,
  Download,
  Eye,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  FieldError,
  FilterChip,
  FormErrorBanner,
  Modal,
  SecretInput,
  SettingRow,
  Skeleton,
  SortableChips,
  ToggleSwitch,
} from "../../components/ui/index.js";
import { api } from "../../lib/api/client.js";
import { type StaticMessageKey, useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";

interface ProviderPreset {
  id: string;
  label: string;
  labelKey?: StaticMessageKey;
  scheme: "http" | "https";
  hostPath: string;
}

const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "openai",
    label: "OpenAI",
    scheme: "https",
    hostPath: "api.openai.com/v1",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    scheme: "https",
    hostPath: "api.deepseek.com/v1",
  },
  {
    id: "qwen",
    label: "Qwen (DashScope)",
    scheme: "https",
    hostPath: "dashscope.aliyuncs.com/compatible-mode/v1",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    scheme: "https",
    hostPath: "openrouter.ai/api/v1",
  },
  {
    id: "ollama",
    label: "Ollama (Local)",
    labelKey: "settings.ai.presetOllama",
    scheme: "http",
    hostPath: "127.0.0.1:11434/v1",
  },
];

function buildPresetUrl(preset: ProviderPreset): string {
  return `${preset.scheme}:${"//"}${preset.hostPath}`;
}

const TIER_LABEL_KEY: Record<AiTier, StaticMessageKey> = {
  fast: "settings.ai.tier.fast",
  balanced: "settings.ai.tier.balanced",
  strong: "settings.ai.tier.strong",
};

const TIER_SHORT_LABEL_KEY: Record<AiTier, StaticMessageKey> = {
  fast: "settings.ai.tierShort.fast",
  balanced: "settings.ai.tierShort.balanced",
  strong: "settings.ai.tierShort.strong",
};

function formatProviderHost(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.host || rawUrl;
  } catch {
    return rawUrl;
  }
}

const REASONING_LABEL_KEY: Record<AiReasoningMode, StaticMessageKey> = {
  auto: "settings.ai.reasoning.auto",
  thinking: "settings.ai.reasoning.thinking",
  no_thinking: "settings.ai.reasoning.no_thinking",
};

function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

/** 根据常见模型名特征给出开箱即用的默认能力猜测（用户随时可改）。 */
function inferModelDefaults(modelId: string): {
  supportsVision: boolean;
  tier: AiTier;
  reasoningMode: AiReasoningMode;
} {
  const lower = modelId.toLowerCase();
  const supportsVision =
    /(vl|vision|gpt-4o|gpt-4\.1|gpt-5|gemini|claude-3|claude-4|claude-sonnet|claude-opus|pixtral|llava|minicpm-v|internvl|glm-4v|step-1v)/i.test(
      lower,
    );
  const isThinking = /(reasoner|thinking|\br1\b|\bo1\b|\bo3\b|\bo4\b|qwq)/i.test(lower);
  const isFast = /(mini|flash|haiku|nano|lite|turbo|fast|7b|8b|3b|deepseek-chat)/i.test(lower);
  const isStrong = /(max|pro|opus|sonnet|reasoner|\bo1\b|\bo3\b|\br1\b|gpt-5|72b|70b)/i.test(lower);
  const tier: AiTier = isFast ? "fast" : isStrong ? "strong" : "balanced";
  return {
    supportsVision,
    tier,
    reasoningMode: isThinking ? "thinking" : "auto",
  };
}

interface ModelDraft {
  id?: string;
  model: string;
  label: string;
  supportsVision: boolean;
  tier: AiTier;
  reasoningMode: AiReasoningMode;
  maxTokens: string;
  priority: string;
  enabled: boolean;
}

interface ProviderFormState {
  providerId?: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  existingKeyMasked?: string;
  clearApiKey: boolean;
  timeoutMs: string;
  enabled: boolean;
  models: ModelDraft[];
}

function createModelDraft(
  modelId: string,
  overrides?: Partial<Omit<ModelDraft, "model">>,
): ModelDraft {
  const guessed = inferModelDefaults(modelId);
  return {
    model: modelId.trim(),
    label: "",
    supportsVision: overrides?.supportsVision ?? guessed.supportsVision,
    tier: overrides?.tier ?? guessed.tier,
    reasoningMode: overrides?.reasoningMode ?? guessed.reasoningMode,
    maxTokens: overrides?.maxTokens ?? "",
    priority: overrides?.priority ?? "100",
    enabled: overrides?.enabled ?? true,
    ...(overrides?.id ? { id: overrides.id } : {}),
  };
}

function emptyProviderForm(): ProviderFormState {
  return {
    name: "",
    baseUrl: "",
    apiKey: "",
    clearApiKey: false,
    timeoutMs: "30000",
    enabled: true,
    models: [],
  };
}

function formFromProvider(item: AiProviderPublicView): ProviderFormState {
  return {
    providerId: item.providerId,
    name: item.name,
    baseUrl: item.baseUrl,
    apiKey: "",
    existingKeyMasked: item.apiKeyMasked,
    clearApiKey: false,
    timeoutMs: String(item.timeoutMs),
    enabled: item.enabled,
    models: item.models.map((m) => ({
      id: m.id,
      model: m.model,
      label: m.label ?? "",
      supportsVision: m.supportsVision,
      tier: m.tier,
      reasoningMode: m.reasoningMode ?? "auto",
      maxTokens: m.maxTokens !== undefined ? String(m.maxTokens) : "",
      priority: String(m.priority),
      enabled: m.enabled,
    })),
  };
}

function reorderOrderedIds(list: string[], fromIndex: number, toIndex: number): string[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= list.length ||
    toIndex >= list.length
  ) {
    return list;
  }
  const next = [...list];
  const [moved] = next.splice(fromIndex, 1);
  if (moved !== undefined) {
    next.splice(toIndex, 0, moved);
  }
  return next;
}

interface FlatRoutingModel {
  id: string;
  providerName: string;
  model: string;
  label?: string;
  supportsVision: boolean;
  priority: number;
}

function ModelOrderPicker({
  models,
  selectedIds,
  emptyMessage,
  onChange,
}: {
  models: FlatRoutingModel[];
  selectedIds: string[];
  emptyMessage: string;
  onChange: (nextIds: string[]) => void;
}) {
  if (models.length === 0) {
    return <span className="muted pl-text-xs">{emptyMessage}</span>;
  }

  const modelMap = new Map(models.map((m) => [m.id, m]));
  const selectedItems = selectedIds
    .map((id) => modelMap.get(id))
    .filter((m): m is FlatRoutingModel => Boolean(m))
    .map((m) => ({
      id: m.id,
      label: `${m.providerName} / ${m.label ?? m.model}`,
    }));
  const activeIds = selectedItems.map((item) => item.id);
  const activeIdSet = new Set(activeIds);
  const availableModels = models.filter((m) => !activeIdSet.has(m.id));

  return (
    <div className="pl-flex-col pl-gap-2">
      <SortableChips
        items={selectedItems}
        onReorder={(from, to) => onChange(reorderOrderedIds(activeIds, from, to))}
        onRemove={(id) => onChange(activeIds.filter((x) => x !== id))}
      />
      {availableModels.length > 0 && (
        <div className="pl-row pl-gap-1-5 pl-flex-wrap">
          {availableModels.map((m) => (
            <FilterChip key={m.id} active={false} onClick={() => onChange([...activeIds, m.id])}>
              + {m.providerName} / {m.label ?? m.model}
            </FilterChip>
          ))}
        </div>
      )}
    </div>
  );
}

export function AiSection() {
  const { pushToast } = useAppStore();
  const { t, formatDateTime } = useI18n();

  const [providers, setProviders] = useState<AiProviderPublicView[]>([]);
  const [routing, setRouting] = useState<AiRoutingConfig>(DEFAULT_AI_ROUTING_CONFIG);
  const [routingDraft, setRoutingDraft] = useState<AiRoutingConfig>(DEFAULT_AI_ROUTING_CONFIG);
  const [capabilities, setCapabilities] = useState<AiCapabilitiesSummary>({
    text: false,
    vision: false,
    configuredProviders: 0,
    enabledProviders: 0,
    visionProviders: 0,
    configuredModels: 0,
    enabledModels: 0,
    visionModels: 0,
    tiers: [],
  });
  const [usage, setUsage] = useState<AiUsageSummary | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [savingRouting, setSavingRouting] = useState(false);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState<ProviderFormState>(emptyProviderForm);
  const [manualModelInput, setManualModelInput] = useState("");
  const [fetchedModels, setFetchedModels] = useState<AiModelOption[]>([]);
  const [modelSearch, setModelSearch] = useState("");
  const [fetchingModels, setFetchingModels] = useState(false);
  const [testingDraftModel, setTestingDraftModel] = useState<string | null>(null);
  const [draftTestResults, setDraftTestResults] = useState<Record<string, AiProviderTestResult>>(
    {},
  );
  const [savingForm, setSavingForm] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AiProviderPublicView | null>(null);

  const loadAll = useCallback(
    async (opts?: { silent?: boolean }) => {
      setLoadError(null);
      if (opts?.silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        const res = await api.listAiProviders();
        setProviders(res.items);
        setRouting(res.routing);
        setRoutingDraft(res.routing);
        setCapabilities(res.capabilities);
        if (res.usage) {
          setUsage(res.usage);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setLoadError(msg);
        pushToast(t("settings.ai.loadFailed"), {
          tone: "danger",
          detail: msg,
        });
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [pushToast, t],
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const routingDirty = useMemo(
    () => JSON.stringify(routingDraft) !== JSON.stringify(routing),
    [routing, routingDraft],
  );

  const enabledModelsList = useMemo<FlatRoutingModel[]>(() => {
    const out: FlatRoutingModel[] = [];
    for (const p of providers) {
      if (!p.enabled) continue;
      for (const m of p.models) {
        if (!m.enabled) continue;
        out.push({
          id: m.id,
          providerName: p.name,
          model: m.model,
          label: m.label,
          supportsVision: m.supportsVision,
          priority: m.priority,
        });
      }
    }
    out.sort((a, b) => a.priority - b.priority || a.model.localeCompare(b.model));
    return out;
  }, [providers]);

  const visionEnabledModelsList = useMemo(
    () => enabledModelsList.filter((m) => m.supportsVision),
    [enabledModelsList],
  );

  const selectedModelNames = useMemo(() => new Set(form.models.map((m) => m.model)), [form.models]);

  const filteredFetchedModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    if (!q) return fetchedModels;
    return fetchedModels.filter((m) => m.id.toLowerCase().includes(q));
  }, [fetchedModels, modelSearch]);

  type AiErrorField = "form" | "name" | "baseUrl" | "models";
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<AiErrorField, string>>>({});
  const clearFieldError = useCallback((...fields: AiErrorField[]) => {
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
  }, []);

  useEffect(() => {
    if (form.models.length > 0) clearFieldError("models");
  }, [form.models.length, clearFieldError]);

  const openCreateModal = () => {
    setForm(emptyProviderForm());
    setManualModelInput("");
    setFetchedModels([]);
    setModelSearch("");
    setDraftTestResults({});
    setFieldErrors({});
    setModalOpen(true);
  };

  const openEditModal = (item: AiProviderPublicView) => {
    setForm(formFromProvider(item));
    setManualModelInput("");
    setFetchedModels([]);
    setModelSearch("");
    setDraftTestResults({});
    setFieldErrors({});
    setModalOpen(true);
  };

  const applyPreset = (preset: ProviderPreset) => {
    setFetchedModels([]);
    setModelSearch("");
    setDraftTestResults({});
    setForm((prev) => ({
      ...prev,
      name: prev.name.trim() ? prev.name : preset.label,
      baseUrl: buildPresetUrl(preset),
    }));
  };

  const addManualModel = () => {
    const clean = manualModelInput.trim();
    if (!clean) return;
    if (selectedModelNames.has(clean)) {
      pushToast(t("settings.ai.duplicateModelWarn", { model: clean }), { tone: "warn" });
      return;
    }
    setForm((prev) => ({
      ...prev,
      models: [...prev.models, createModelDraft(clean)],
    }));
    setManualModelInput("");
  };

  const toggleFetchedModel = (modelId: string) => {
    setForm((prev) => {
      const exists = prev.models.some((m) => m.model === modelId);
      if (exists) {
        return { ...prev, models: prev.models.filter((m) => m.model !== modelId) };
      }
      return { ...prev, models: [...prev.models, createModelDraft(modelId)] };
    });
  };

  const updateDraftModel = (modelName: string, patch: Partial<ModelDraft>) => {
    setForm((prev) => ({
      ...prev,
      models: prev.models.map((m) => (m.model === modelName ? { ...m, ...patch } : m)),
    }));
  };

  const removeDraftModel = (modelName: string) => {
    setForm((prev) => ({
      ...prev,
      models: prev.models.filter((m) => m.model !== modelName),
    }));
    setDraftTestResults((prev) => {
      if (!(modelName in prev)) return prev;
      const next = { ...prev };
      delete next[modelName];
      return next;
    });
  };

  const handleFetchModels = async () => {
    const baseUrl = form.baseUrl.trim();
    if (!baseUrl) {
      pushToast(t("settings.ai.baseUrlRequired"), { tone: "warn" });
      return;
    }
    setFetchingModels(true);
    try {
      const res = await api.fetchAiModels({
        ...(form.providerId ? { providerId: form.providerId } : {}),
        baseUrl,
        ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
      });
      setFetchedModels(res.models);
      setModelSearch("");
      if (res.models.length === 0) {
        pushToast(t("settings.ai.fetchModelsEmpty"), { tone: "warn" });
      } else {
        pushToast(t("settings.ai.fetchModelsSuccess", { count: res.models.length }), {
          tone: "success",
        });
      }
    } catch (err) {
      pushToast(t("settings.ai.fetchModelsFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setFetchingModels(false);
    }
  };

  const handleTestDraftModel = async (draft: ModelDraft) => {
    const baseUrl = form.baseUrl.trim();
    if (!baseUrl) {
      pushToast(t("settings.ai.baseUrlRequired"), { tone: "warn" });
      return;
    }
    const timeoutMs = Math.max(
      3_000,
      Math.min(120_000, Number.parseInt(form.timeoutMs, 10) || 30_000),
    );
    setTestingDraftModel(draft.model);
    try {
      const res = await api.testAiProviderDraft({
        ...(form.providerId ? { providerId: form.providerId } : {}),
        ...(form.name.trim() ? { name: form.name.trim() } : {}),
        baseUrl,
        ...(form.clearApiKey
          ? { clearApiKey: true }
          : form.apiKey.trim()
            ? { apiKey: form.apiKey.trim() }
            : {}),
        model: draft.model,
        supportsVision: draft.supportsVision,
        probeVision: true,
        reasoningMode: draft.reasoningMode,
        timeoutMs,
      });
      setDraftTestResults((prev) => ({ ...prev, [draft.model]: res.result }));
      if (res.result.visionTested && res.result.visionOk !== undefined) {
        updateDraftModel(draft.model, { supportsVision: res.result.visionOk });
      }
    } catch (err) {
      setDraftTestResults((prev) => ({
        ...prev,
        [draft.model]: {
          ok: false,
          latencyMs: 0,
          model: draft.model,
          error: err instanceof Error ? err.message : String(err),
        },
      }));
    } finally {
      setTestingDraftModel(null);
    }
  };

  const handleSaveProvider = async () => {
    const name = form.name.trim();
    const baseUrl = form.baseUrl.trim();
    const nextErrors: Partial<Record<AiErrorField, string>> = {};
    if (!name) nextErrors.name = t("settings.ai.formRequired");
    if (!baseUrl) nextErrors.baseUrl = t("settings.ai.formRequired");
    if (form.models.length === 0) nextErrors.models = t("settings.ai.formRequired");
    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }
    setFieldErrors({});
    const timeoutMs = Math.max(
      3_000,
      Math.min(120_000, Number.parseInt(form.timeoutMs, 10) || 30_000),
    );
    const modelsPayload = form.models.map((m) => {
      const priority = Math.max(0, Math.min(1000, Number.parseInt(m.priority, 10) || 100));
      const parsedMaxTokens = m.maxTokens.trim()
        ? Math.max(64, Math.min(32768, Number.parseInt(m.maxTokens.trim(), 10) || 2048))
        : undefined;
      const testRes = draftTestResults[m.model];
      return {
        ...(m.id ? { id: m.id } : {}),
        model: m.model.trim(),
        ...(m.label.trim() ? { label: m.label.trim() } : {}),
        supportsVision: m.supportsVision,
        tier: m.tier,
        reasoningMode: m.reasoningMode,
        priority,
        ...(parsedMaxTokens !== undefined ? { maxTokens: parsedMaxTokens } : {}),
        enabled: m.enabled,
        ...(testRes
          ? {
              lastTestOk: testRes.ok,
              ...(!testRes.ok && testRes.error ? { lastTestError: testRes.error } : {}),
            }
          : {}),
      };
    });

    setSavingForm(true);
    try {
      if (form.providerId) {
        await api.updateAiProvider(form.providerId, {
          name,
          baseUrl,
          ...(form.clearApiKey
            ? { clearApiKey: true }
            : form.apiKey.trim()
              ? { apiKey: form.apiKey.trim() }
              : {}),
          timeoutMs,
          enabled: form.enabled,
          models: modelsPayload,
        });
      } else {
        await api.createAiProvider({
          name,
          baseUrl,
          apiKey: form.apiKey.trim(),
          timeoutMs,
          enabled: form.enabled,
          models: modelsPayload,
        });
      }
      pushToast(t("settings.ai.providerSaved", { name }), { tone: "success" });
      setModalOpen(false);
      await loadAll({ silent: true });
    } catch (err) {
      setFieldErrors({ form: err instanceof Error ? err.message : String(err) });
    } finally {
      setSavingForm(false);
    }
  };

  const syncRoutingAfterMutation = (
    nextProviders: AiProviderPublicView[],
    serverRouting: AiRoutingConfig,
  ) => {
    setRouting(serverRouting);
    if (!routingDirty) {
      setRoutingDraft(serverRouting);
      return;
    }
    const enabledIds = new Set<string>();
    const visionIds = new Set<string>();
    for (const p of nextProviders) {
      if (!p.enabled) continue;
      for (const m of p.models) {
        if (!m.enabled) continue;
        enabledIds.add(m.id);
        if (m.supportsVision) visionIds.add(m.id);
      }
    }
    setRoutingDraft((prev) => ({
      ...prev,
      defaultTextModelIds: prev.defaultTextModelIds.filter((id) => enabledIds.has(id)),
      defaultVisionModelIds: prev.defaultVisionModelIds.filter((id) => visionIds.has(id)),
    }));
  };

  const handleToggleProviderEnabled = async (item: AiProviderPublicView, next: boolean) => {
    const key = `provider:${item.providerId}`;
    setTogglingKey(key);
    try {
      const res = await api.updateAiProvider(item.providerId, { enabled: next });
      const nextProviders = providers.map((p) => (p.providerId === item.providerId ? res.item : p));
      setProviders(nextProviders);
      syncRoutingAfterMutation(nextProviders, res.routing);
      setCapabilities(res.capabilities);
    } catch (err) {
      pushToast(t("settings.ai.providerSaveFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTogglingKey(null);
    }
  };

  const handleToggleModelEnabled = async (
    provider: AiProviderPublicView,
    model: AiProviderModelPublicView,
    next: boolean,
  ) => {
    const key = `model:${model.id}`;
    setTogglingKey(key);
    try {
      const nextModels = provider.models.map((m) => ({
        id: m.id,
        model: m.model,
        ...(m.label ? { label: m.label } : {}),
        supportsVision: m.supportsVision,
        tier: m.tier,
        reasoningMode: m.reasoningMode,
        priority: m.priority,
        ...(m.maxTokens !== undefined ? { maxTokens: m.maxTokens } : {}),
        enabled: m.id === model.id ? next : m.enabled,
      }));
      const res = await api.updateAiProvider(provider.providerId, { models: nextModels });
      const nextProviders = providers.map((p) =>
        p.providerId === provider.providerId ? res.item : p,
      );
      setProviders(nextProviders);
      syncRoutingAfterMutation(nextProviders, res.routing);
      setCapabilities(res.capabilities);
    } catch (err) {
      pushToast(t("settings.ai.providerSaveFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTogglingKey(null);
    }
  };

  const handleDeleteProvider = async (item: AiProviderPublicView) => {
    try {
      const res = await api.deleteAiProvider(item.providerId);
      const nextProviders = providers.filter((p) => p.providerId !== item.providerId);
      setProviders(nextProviders);
      syncRoutingAfterMutation(nextProviders, res.routing);
      setCapabilities(res.capabilities);
      pushToast(t("settings.ai.providerDeleted", { name: item.name }), { tone: "success" });
    } catch (err) {
      pushToast(t("settings.ai.providerDeleteFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleSaveRouting = async () => {
    setSavingRouting(true);
    try {
      const res = await api.saveAiRouting(routingDraft);
      setRouting(res.routing);
      setRoutingDraft(res.routing);
      setCapabilities(res.capabilities);
      pushToast(t("settings.ai.routingSaved"), { tone: "success" });
    } catch (err) {
      pushToast(t("settings.ai.routingSaveFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingRouting(false);
    }
  };

  return (
    <>
      {/* 顶部能力概览 KPI */}
      <div className="pl-grid pl-grid-3 pl-gap-3">
        <Card className="pl-kpi-card">
          <div className="pl-between pl-gap-2">
            <span className="muted pl-text-xs">{t("settings.ai.kpiTextTitle")}</span>
            <Badge tone={capabilities.text ? "success" : "neutral"} dot>
              {capabilities.text
                ? t("settings.ai.statusReady")
                : t("settings.ai.statusUnconfigured")}
            </Badge>
          </div>
          <div
            className="mono tabular"
            style={{ fontSize: "var(--text-lg)", fontWeight: 700, marginTop: 6 }}
          >
            {capabilities.enabledModels} / {capabilities.configuredModels}
          </div>
          <div className="muted pl-text-xs pl-mt-0-5">
            {t("settings.ai.kpiTextSub", { providers: capabilities.configuredProviders })}
          </div>
        </Card>

        <Card className="pl-kpi-card">
          <div className="pl-between pl-gap-2">
            <span className="muted pl-text-xs">{t("settings.ai.kpiVisionTitle")}</span>
            <Badge tone={capabilities.vision ? "success" : "warn"} dot>
              {capabilities.vision
                ? t("settings.ai.statusReady")
                : t("settings.ai.statusVisionOff")}
            </Badge>
          </div>
          <div
            className="mono tabular"
            style={{ fontSize: "var(--text-lg)", fontWeight: 700, marginTop: 6 }}
          >
            {capabilities.visionModels}
          </div>
          <div className="muted pl-text-xs pl-mt-0-5">{t("settings.ai.kpiVisionSub")}</div>
        </Card>

        <Card className="pl-kpi-card">
          <div className="pl-between pl-gap-2">
            <span className="muted pl-text-xs">{t("settings.ai.kpiGuardrailTitle")}</span>
            <Badge tone={routing.enableFallback ? "info" : "neutral"}>
              {routing.enableFallback ? t("settings.ai.fallbackOn") : t("settings.ai.fallbackOff")}
            </Badge>
          </div>
          <div
            className="mono tabular"
            style={{ fontSize: "var(--text-lg)", fontWeight: 700, marginTop: 6 }}
          >
            {routing.maxCallsPerRun}
          </div>
          <div className="muted pl-text-xs pl-mt-0-5">{t("settings.ai.kpiGuardrailSub")}</div>
        </Card>
      </div>

      {/* BYOK 说明提示条 */}
      <div className="pl-audit-notice">
        <div className="pl-audit-notice-main">
          <Sparkles size={14} style={{ color: "var(--accent)", flexShrink: 0 }} />
          <span className="secondary">{t("settings.ai.byokNotice")}</span>
        </div>
      </div>

      {/* Provider 列表卡片（两层结构：Provider -> Models） */}
      <Card
        title={t("settings.ai.providersCardTitle")}
        action={
          <div className="pl-row pl-gap-1-5">
            <Button
              size="sm"
              disabled={refreshing || loading}
              onClick={() => void loadAll({ silent: true })}
            >
              <RefreshCw size={12} className={refreshing ? "pl-spin" : undefined} />{" "}
              {t("common.refresh")}
            </Button>
            <Button size="sm" variant="primary" onClick={openCreateModal}>
              <Plus size={13} /> {t("settings.ai.addProvider")}
            </Button>
          </div>
        }
      >
        {loading ? (
          <Skeleton rows={4} />
        ) : loadError && providers.length === 0 ? (
          <ErrorState
            title={t("settings.ai.loadFailed")}
            detail={loadError}
            onRetry={() => void loadAll()}
          />
        ) : providers.length === 0 ? (
          <EmptyState
            title={t("settings.ai.emptyTitle")}
            detail={t("settings.ai.emptyDetail")}
            action={
              <Button size="sm" variant="primary" onClick={openCreateModal}>
                <Plus size={13} /> {t("settings.ai.addProvider")}
              </Button>
            }
          />
        ) : (
          <div className="pl-flex-col pl-gap-3">
            {providers.map((item) => {
              const isTogglingProvider = togglingKey === `provider:${item.providerId}`;
              return (
                <div
                  key={item.providerId}
                  className="pl-ai-provider-card"
                  data-disabled={!item.enabled}
                >
                  {/* Provider 头部：名称、域名与操作 */}
                  <div className="pl-ai-provider-head">
                    <div className="pl-ai-provider-title-row">
                      <span className="pl-font-semibold pl-text-base">{item.name}</span>
                      <span className="mono pl-ai-endpoint" title={item.baseUrl}>
                        {formatProviderHost(item.baseUrl)}
                      </span>
                      {!item.enabled && (
                        <Badge tone="warn">{t("settings.ai.providerDisabledBadge")}</Badge>
                      )}
                    </div>

                    <div className="pl-row pl-gap-1-5 pl-shrink-0">
                      <Button size="sm" onClick={() => openEditModal(item)}>
                        <Pencil size={12} /> {t("common.edit")}
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        iconOnly
                        aria-label={t("common.delete")}
                        onClick={() => setDeleteTarget(item)}
                      >
                        <Trash2 size={12} />
                      </Button>
                      <ToggleSwitch
                        checked={item.enabled}
                        disabled={isTogglingProvider}
                        ariaLabel={t("settings.ai.toggleEnabledAria", { name: item.name })}
                        onChange={(next) => void handleToggleProviderEnabled(item, next)}
                      />
                    </div>
                  </div>

                  {/* 子模型列表 */}
                  <div className="pl-ai-model-list">
                    {item.models.map((m) => {
                      const isTogglingModel = togglingKey === `model:${m.id}`;
                      return (
                        <div
                          key={m.id}
                          className="pl-ai-model-row"
                          data-disabled={!(item.enabled && m.enabled)}
                        >
                          <div className="pl-ai-model-main">
                            <code className="mono pl-text-sm pl-font-semibold">{m.model}</code>
                            {m.label && <span className="muted pl-text-xs">({m.label})</span>}
                            {m.lastTestOk === false && (
                              <span
                                className="pl-ai-model-test-status"
                                data-ok="false"
                                title={
                                  m.lastTestError ??
                                  (m.lastTestAt ? formatDateTime(m.lastTestAt) : undefined)
                                }
                              >
                                <ShieldAlert size={12} />
                                <span>{t("settings.ai.lastTestFailed")}</span>
                              </span>
                            )}
                          </div>

                          <div className="pl-ai-model-badges">
                            {m.supportsVision && (
                              <Badge tone="info">
                                <Eye size={11} style={{ marginRight: 3 }} />
                                {t("settings.ai.badgeVisionShort")}
                              </Badge>
                            )}
                            <span className="pl-ai-tier-badge">
                              <Badge tone="neutral">{t(TIER_SHORT_LABEL_KEY[m.tier])}</Badge>
                            </span>
                            {m.reasoningMode !== "auto" && (
                              <Badge tone={m.reasoningMode === "thinking" ? "info" : "neutral"}>
                                <Brain size={11} style={{ marginRight: 3 }} />
                                {m.reasoningMode === "thinking"
                                  ? t("settings.ai.badgeThinking")
                                  : t("settings.ai.badgeNoThinking")}
                              </Badge>
                            )}
                            {m.priority !== 100 && (
                              <span className="muted mono tabular pl-text-xs">#{m.priority}</span>
                            )}
                          </div>

                          <ToggleSwitch
                            checked={m.enabled}
                            disabled={isTogglingModel}
                            ariaLabel={t("settings.ai.toggleEnabledAria", { name: m.model })}
                            onChange={(next) => void handleToggleModelEnabled(item, m, next)}
                          />

                          {m.lastTestOk === false && m.lastTestError && (
                            <div className="pl-ai-model-error">{m.lastTestError}</div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* Token 用量统计 */}
      <Card
        title={t("settings.ai.usageCardTitle")}
        action={<Activity size={15} style={{ color: "var(--text-muted)" }} />}
      >
        {!usage || usage.allTime.calls === 0 ? (
          <div className="muted" style={{ fontSize: "var(--text-sm)", padding: "6px 0" }}>
            {t("settings.ai.usageEmpty")}
          </div>
        ) : (
          <div className="pl-flex-col pl-gap-3-5">
            <div className="pl-grid pl-grid-3 pl-gap-2-5">
              {(
                [
                  [t("settings.ai.usageToday"), usage.today],
                  [t("settings.ai.usage7d"), usage.last7d],
                  [t("settings.ai.usageAllTime"), usage.allTime],
                ] as const
              ).map(([label, win]) => (
                <div
                  key={label}
                  style={{
                    border: "1px solid var(--border-subtle)",
                    borderRadius: "var(--radius-md)",
                    padding: "10px 12px",
                    background: "var(--bg-elevated)",
                  }}
                >
                  <div className="muted pl-text-xs">{label}</div>
                  <div
                    className="mono tabular"
                    style={{ fontSize: "var(--text-lg)", fontWeight: 700, marginTop: 4 }}
                  >
                    {formatTokenCount(win.totalTokens)} tok
                  </div>
                  <div className="muted mono tabular pl-text-xs pl-mt-0-5">
                    {t("settings.ai.usageCalls", {
                      calls: win.calls,
                      failed: Math.max(0, win.calls - win.okCalls),
                    })}
                  </div>
                </div>
              ))}
            </div>

            {usage.byProvider.length > 0 && (
              <div>
                <div className="muted pl-text-xs pl-mb-1-5">{t("settings.ai.usageByProvider")}</div>
                <div className="pl-flex-col pl-gap-1">
                  {usage.byProvider.slice(0, 5).map((row) => (
                    <div
                      key={`${row.providerId}:${row.model}`}
                      className="pl-between"
                      style={{
                        fontSize: "var(--text-xs)",
                        padding: "4px 8px",
                        borderRadius: "var(--radius-sm)",
                        background: "var(--bg-elevated)",
                      }}
                    >
                      <div className="pl-row pl-gap-1-5 pl-min-w-0">
                        <span className="pl-font-medium">{row.providerName}</span>
                        <code className="mono muted">{row.model}</code>
                      </div>
                      <span className="mono tabular muted">
                        {formatTokenCount(row.totalTokens)} tok ·{" "}
                        {t("settings.ai.usageRowCalls", { count: row.calls })}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {usage.byScript.length > 0 && (
              <div>
                <div className="muted pl-text-xs pl-mb-1-5">{t("settings.ai.usageByScript")}</div>
                <div className="pl-flex-col pl-gap-1">
                  {usage.byScript.slice(0, 5).map((row) => (
                    <div
                      key={row.scriptId}
                      className="pl-between"
                      style={{
                        fontSize: "var(--text-xs)",
                        padding: "4px 8px",
                        borderRadius: "var(--radius-sm)",
                        background: "var(--bg-elevated)",
                      }}
                    >
                      <div className="pl-row pl-gap-1-5 pl-min-w-0">
                        {row.scriptName && row.scriptName !== row.scriptId ? (
                          <>
                            <span className="pl-font-medium">{row.scriptName}</span>
                            <code className="mono muted">{row.scriptId}</code>
                          </>
                        ) : (
                          <code className="mono">{row.scriptId}</code>
                        )}
                      </div>
                      <span className="mono tabular muted">
                        {formatTokenCount(row.totalTokens)} tok ·{" "}
                        {t("settings.ai.usageRowCalls", { count: row.calls })}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Card>

      {/* 路由与调用防护策略（模型级） */}
      <Card
        title={t("settings.ai.routingCardTitle")}
        action={
          <Button
            size="sm"
            variant="primary"
            disabled={!routingDirty || savingRouting}
            onClick={() => void handleSaveRouting()}
          >
            <Save size={12} /> {savingRouting ? t("common.saving") : t("settings.ai.saveRouting")}
          </Button>
        }
      >
        <div className="pl-flex-col pl-gap-1">
          <div
            style={{
              padding: "10px 0",
              borderBottom: "1px solid var(--border-subtle)",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div>
              <div className="pl-setting-row-title">{t("settings.ai.defaultTextTitle")}</div>
              <div className="pl-setting-row-desc">{t("settings.ai.defaultTextDesc")}</div>
            </div>
            <ModelOrderPicker
              models={enabledModelsList}
              selectedIds={routingDraft.defaultTextModelIds}
              emptyMessage={t("settings.ai.noEnabledProviders")}
              onChange={(nextIds) =>
                setRoutingDraft((prev) => ({
                  ...prev,
                  defaultTextModelIds: nextIds,
                }))
              }
            />
          </div>

          <div
            style={{
              padding: "10px 0",
              borderBottom: "1px solid var(--border-subtle)",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div>
              <div className="pl-setting-row-title">{t("settings.ai.defaultVisionTitle")}</div>
              <div className="pl-setting-row-desc">{t("settings.ai.defaultVisionDesc")}</div>
            </div>
            <ModelOrderPicker
              models={visionEnabledModelsList}
              selectedIds={routingDraft.defaultVisionModelIds}
              emptyMessage={t("settings.ai.noVisionProviders")}
              onChange={(nextIds) =>
                setRoutingDraft((prev) => ({
                  ...prev,
                  defaultVisionModelIds: nextIds,
                }))
              }
            />
          </div>

          <SettingRow
            title={t("settings.ai.enableFallbackTitle")}
            description={t("settings.ai.enableFallbackDesc")}
            control={
              <ToggleSwitch
                checked={routingDraft.enableFallback}
                ariaLabel={t("settings.ai.enableFallbackTitle")}
                onChange={(next) => setRoutingDraft((prev) => ({ ...prev, enableFallback: next }))}
              />
            }
          />

          <SettingRow
            title={t("settings.ai.maxCallsTitle")}
            description={t("settings.ai.maxCallsDesc")}
            control={
              <input
                type="number"
                className="pl-input mono tabular"
                style={{ width: 96 }}
                min={1}
                max={200}
                value={routingDraft.maxCallsPerRun}
                onChange={(e) => {
                  const val = Number.parseInt(e.target.value, 10);
                  if (Number.isFinite(val)) {
                    setRoutingDraft((prev) => ({
                      ...prev,
                      maxCallsPerRun: Math.max(1, Math.min(200, val)),
                    }));
                  }
                }}
              />
            }
          />

          <SettingRow
            title={t("settings.ai.defaultTimeoutTitle")}
            description={t("settings.ai.defaultTimeoutDesc")}
            control={
              <input
                type="number"
                className="pl-input mono tabular"
                style={{ width: 112 }}
                min={3000}
                max={120000}
                step={1000}
                value={routingDraft.defaultTimeoutMs}
                onChange={(e) => {
                  const val = Number.parseInt(e.target.value, 10);
                  if (Number.isFinite(val)) {
                    setRoutingDraft((prev) => ({
                      ...prev,
                      defaultTimeoutMs: Math.max(3000, Math.min(120000, val)),
                    }));
                  }
                }}
              />
            }
          />
        </div>
      </Card>

      {/* 新增 / 编辑 Provider 弹窗（两层：连接配置 + 多模型勾选与配置） */}
      <Modal
        open={modalOpen}
        title={
          form.providerId ? t("settings.ai.modalEditTitle") : t("settings.ai.modalCreateTitle")
        }
        onClose={() => setModalOpen(false)}
        footer={
          <>
            <Button onClick={() => setModalOpen(false)}>{t("common.cancel")}</Button>
            <Button
              variant="primary"
              disabled={savingForm || testingDraftModel !== null}
              onClick={() => void handleSaveProvider()}
            >
              {savingForm ? t("common.saving") : t("common.save")}
            </Button>
          </>
        }
      >
        <div className="pl-flex-col pl-gap-3">
          <FormErrorBanner message={fieldErrors.form} />
          {!form.providerId && (
            <div>
              <div className="muted pl-text-xs pl-mb-1-5">{t("settings.ai.presetsLabel")}</div>
              <div className="pl-row pl-gap-1-5 pl-flex-wrap">
                {PROVIDER_PRESETS.map((preset) => (
                  <Button
                    key={preset.id}
                    size="sm"
                    onClick={() => {
                      applyPreset(preset);
                      clearFieldError("name", "baseUrl", "models");
                    }}
                  >
                    {preset.labelKey ? t(preset.labelKey) : preset.label}
                  </Button>
                ))}
              </div>
            </div>
          )}

          <div className="pl-grid pl-grid-2 pl-gap-2-5">
            <label className="pl-field">
              <span className="pl-field-label">{t("settings.ai.fieldName")}</span>
              <input
                type="text"
                className="pl-input"
                placeholder={t("settings.ai.fieldNamePlaceholder")}
                value={form.name}
                onChange={(e) => {
                  setForm((prev) => ({ ...prev, name: e.target.value }));
                  clearFieldError("name");
                }}
              />
              <FieldError message={fieldErrors.name} />
            </label>

            <label className="pl-field">
              <span className="pl-field-label">{t("settings.ai.fieldTimeout")}</span>
              <input
                type="number"
                className="pl-input mono tabular"
                min={3000}
                max={120000}
                step={1000}
                value={form.timeoutMs}
                onChange={(e) => setForm((prev) => ({ ...prev, timeoutMs: e.target.value }))}
              />
            </label>
          </div>

          <label className="pl-field">
            <span className="pl-field-label">{t("settings.ai.fieldBaseUrl")}</span>
            <input
              type="text"
              className="pl-input mono"
              placeholder={t("settings.ai.fieldBaseUrlPlaceholder")}
              value={form.baseUrl}
              onChange={(e) => {
                setForm((prev) => ({ ...prev, baseUrl: e.target.value }));
                clearFieldError("baseUrl");
              }}
            />
            <FieldError message={fieldErrors.baseUrl} />
          </label>

          <div className="pl-field">
            <span className="pl-field-label">{t("settings.ai.fieldApiKey")}</span>
            <SecretInput
              savedMasked={!form.clearApiKey ? form.existingKeyMasked : undefined}
              onRevealSaved={
                form.providerId && form.existingKeyMasked
                  ? async () => (await api.revealAiProviderKey(form.providerId ?? "")).apiKey
                  : undefined
              }
              placeholder={t("settings.ai.fieldApiKeyPlaceholder")}
              disabled={form.clearApiKey}
              value={form.apiKey}
              onChange={(next) => setForm((prev) => ({ ...prev, apiKey: next }))}
            />
            {form.providerId && form.existingKeyMasked && (
              <label className="pl-row pl-gap-1-5 pl-mt-1 pl-text-xs pl-text-muted">
                <input
                  type="checkbox"
                  checked={form.clearApiKey}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      clearApiKey: e.target.checked,
                      apiKey: e.target.checked ? "" : prev.apiKey,
                    }))
                  }
                />
                <span>{t("settings.ai.clearApiKey")}</span>
              </label>
            )}
          </div>

          <SettingRow
            title={t("settings.ai.fieldEnabled")}
            control={
              <ToggleSwitch
                checked={form.enabled}
                ariaLabel={t("settings.ai.fieldEnabled")}
                onChange={(next) => setForm((prev) => ({ ...prev, enabled: next }))}
              />
            }
          />

          {/* 模型管理区块：拉取多选 + 手动添加 + 单模型独立配置与测试 */}
          <div
            style={{
              borderTop: "1px solid var(--border-subtle)",
              paddingTop: 12,
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <div className="pl-between pl-gap-2 pl-flex-wrap">
              <span className="pl-field-label pl-m-0">
                {t("settings.ai.modelsSectionTitle", { count: form.models.length })}
              </span>
              <Button
                size="sm"
                disabled={fetchingModels || !form.baseUrl.trim()}
                onClick={() => void handleFetchModels()}
              >
                <Download size={12} />{" "}
                {fetchingModels ? t("settings.ai.fetchingModels") : t("settings.ai.fetchModelsBtn")}
              </Button>
            </div>

            {/* 手动输入添加 Model ID */}
            <div className="pl-row pl-gap-1-5">
              <input
                type="text"
                className="pl-input mono pl-flex-1 pl-min-w-0"
                placeholder={t("settings.ai.addModelPlaceholder")}
                value={manualModelInput}
                onChange={(e) => setManualModelInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addManualModel();
                  }
                }}
              />
              <Button size="sm" disabled={!manualModelInput.trim()} onClick={addManualModel}>
                <Plus size={12} /> {t("settings.ai.addModelBtn")}
              </Button>
            </div>
            <FieldError message={fieldErrors.models} />

            {/* 拉取的远端模型多选面板 */}
            {fetchedModels.length > 0 && (
              <div
                style={{
                  border: "1px solid var(--border-subtle)",
                  borderRadius: "var(--radius-sm)",
                  background: "var(--bg-sunken)",
                  padding: 8,
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <div className="pl-row pl-gap-1-5">
                  <Search size={13} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
                  <input
                    type="text"
                    className="pl-input"
                    style={{ flex: 1, minWidth: 0, height: 28, fontSize: "var(--text-xs)" }}
                    placeholder={t("settings.ai.searchModelsPlaceholder", {
                      count: fetchedModels.length,
                    })}
                    value={modelSearch}
                    onChange={(e) => setModelSearch(e.target.value)}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t("common.close")}
                    onClick={() => setFetchedModels([])}
                  >
                    <X size={12} />
                  </Button>
                </div>
                <div
                  style={{
                    maxHeight: 160,
                    overflowY: "auto",
                    display: "flex",
                    flexDirection: "column",
                    gap: 3,
                  }}
                >
                  {filteredFetchedModels.map((m) => {
                    const checked = selectedModelNames.has(m.id);
                    return (
                      <label
                        key={m.id}
                        className="pl-row"
                        style={{
                          gap: 8,
                          padding: "4px 6px",
                          borderRadius: "var(--radius-sm)",
                          cursor: "pointer",
                          fontSize: "var(--text-xs)",
                          background: checked ? "var(--bg-surface)" : "transparent",
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleFetchedModel(m.id)}
                        />
                        <span className="mono pl-flex-1 pl-min-w-0">{m.id}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 已选模型独立配置列表 */}
            {form.models.length === 0 ? (
              <div
                className="muted"
                style={{
                  fontSize: "var(--text-xs)",
                  padding: "10px 12px",
                  borderRadius: "var(--radius-sm)",
                  border: "1px dashed var(--border-subtle)",
                }}
              >
                {t("settings.ai.selectedModelsEmpty")}
              </div>
            ) : (
              <div className="pl-flex-col pl-gap-2">
                {form.models.map((m) => {
                  const isTestingThis = testingDraftModel === m.model;
                  const testRes = draftTestResults[m.model];
                  return (
                    <div
                      key={m.model}
                      style={{
                        border: "1px solid var(--border-subtle)",
                        borderRadius: "var(--radius-sm)",
                        padding: "8px 10px",
                        background: "var(--bg-elevated)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                      }}
                    >
                      <div className="pl-between pl-gap-2 pl-flex-wrap">
                        <code className="mono pl-text-sm pl-font-semibold">{m.model}</code>
                        <div className="pl-row pl-gap-1-5">
                          <Button
                            size="sm"
                            disabled={isTestingThis || !form.baseUrl.trim()}
                            onClick={() => void handleTestDraftModel(m)}
                          >
                            <Play size={11} />{" "}
                            {isTestingThis ? t("common.processing") : t("settings.ai.testBtn")}
                          </Button>
                          <ToggleSwitch
                            checked={m.enabled}
                            ariaLabel={t("settings.ai.toggleEnabledAria", { name: m.model })}
                            onChange={(next) => updateDraftModel(m.model, { enabled: next })}
                          />
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={t("common.delete")}
                            onClick={() => removeDraftModel(m.model)}
                          >
                            <Trash2 size={12} />
                          </Button>
                        </div>
                      </div>

                      <div className="pl-grid pl-grid-2 pl-gap-2">
                        <label className="pl-field">
                          <span className="pl-field-label pl-text-xs">
                            {t("settings.ai.fieldTier")}
                          </span>
                          <select
                            className="pl-select"
                            value={m.tier}
                            onChange={(e) =>
                              updateDraftModel(m.model, { tier: e.target.value as AiTier })
                            }
                          >
                            {AI_TIERS.map((tier) => (
                              <option key={tier} value={tier}>
                                {t(TIER_LABEL_KEY[tier])}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="pl-field">
                          <span className="pl-field-label pl-text-xs">
                            {t("settings.ai.fieldReasoningMode")}
                          </span>
                          <select
                            className="pl-select"
                            value={m.reasoningMode}
                            onChange={(e) =>
                              updateDraftModel(m.model, {
                                reasoningMode: e.target.value as AiReasoningMode,
                              })
                            }
                          >
                            {AI_REASONING_MODES.map((mode) => (
                              <option key={mode} value={mode}>
                                {t(REASONING_LABEL_KEY[mode])}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>

                      <div className="pl-grid pl-grid-3" style={{ gap: 8, alignItems: "end" }}>
                        <label className="pl-field">
                          <span className="pl-field-label pl-text-xs">
                            {t("settings.ai.fieldMaxTokens")}
                          </span>
                          <input
                            type="number"
                            className="pl-input mono tabular"
                            min={64}
                            max={32768}
                            placeholder={t("settings.ai.fieldMaxTokensPlaceholder")}
                            value={m.maxTokens}
                            onChange={(e) =>
                              updateDraftModel(m.model, { maxTokens: e.target.value })
                            }
                          />
                        </label>

                        <label className="pl-field">
                          <span className="pl-field-label pl-text-xs">
                            {t("settings.ai.fieldPriority")}
                          </span>
                          <input
                            type="number"
                            className="pl-input mono tabular"
                            min={0}
                            max={1000}
                            value={m.priority}
                            onChange={(e) =>
                              updateDraftModel(m.model, { priority: e.target.value })
                            }
                          />
                        </label>

                        <label
                          className="pl-row"
                          style={{
                            gap: 6,
                            fontSize: "var(--text-xs)",
                            height: 34,
                            cursor: "pointer",
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={m.supportsVision}
                            onChange={(e) =>
                              updateDraftModel(m.model, { supportsVision: e.target.checked })
                            }
                          />
                          <span>{t("settings.ai.badgeVision")}</span>
                        </label>
                      </div>

                      {testRes && (
                        <div
                          style={{
                            border: testRes.ok
                              ? "1px solid var(--status-success)"
                              : "1px solid var(--status-danger)",
                            borderRadius: "var(--radius-sm)",
                            padding: "6px 8px",
                            background: "var(--bg-sunken)",
                            fontSize: "var(--text-xs)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 3,
                          }}
                        >
                          <div className="pl-between pl-gap-1-5 pl-flex-wrap">
                            <div className="pl-row pl-gap-1-5">
                              {testRes.ok ? (
                                <Badge tone="success">
                                  <CheckCircle2 size={10} style={{ marginRight: 3 }} />
                                  {t("settings.ai.lastTestOk")}
                                </Badge>
                              ) : (
                                <Badge tone="danger">
                                  <ShieldAlert size={10} style={{ marginRight: 3 }} />
                                  {t("settings.ai.lastTestFailed")}
                                </Badge>
                              )}
                              {testRes.visionTested && (
                                <Badge tone={testRes.visionOk ? "info" : "neutral"}>
                                  {testRes.visionOk
                                    ? t("settings.ai.testVisionPassed")
                                    : t("settings.ai.testVisionFailed")}
                                </Badge>
                              )}
                            </div>
                            {testRes.latencyMs > 0 && (
                              <span className="mono tabular muted">{testRes.latencyMs}ms</span>
                            )}
                          </div>
                          {testRes.error && (
                            <div className="pl-text-danger pl-break-words">{testRes.error}</div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={t("settings.ai.deleteConfirmTitle")}
        message={t("settings.ai.deleteConfirmMsg", { name: deleteTarget?.name ?? "" })}
        confirmLabel={t("common.delete")}
        danger
        onConfirm={() => {
          if (deleteTarget) {
            void handleDeleteProvider(deleteTarget);
          }
        }}
        onClose={() => setDeleteTarget(null)}
      />
    </>
  );
}
