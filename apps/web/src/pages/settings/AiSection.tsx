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
  type AiUsageWindowKey,
  DEFAULT_AI_ROUTING_CONFIG,
} from "@pilot/contracts";
import {
  Activity,
  CheckCircle2,
  Download,
  Eye,
  Pencil,
  PlugZap,
  Plus,
  Save,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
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
  FilterChip,
  FormErrorBanner,
  Input,
  Modal,
  SecretInput,
  Select,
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
  const idPrefix = useId();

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
  const [usageWindow, setUsageWindow] = useState<AiUsageWindowKey>("allTime");
  const usageReqSeq = useRef(0);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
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

  const handleSelectUsageWindow = useCallback(
    async (nextWindow: AiUsageWindowKey) => {
      setUsageWindow(nextWindow);
      const reqId = ++usageReqSeq.current;
      try {
        const res = await api.getAiUsage(nextWindow);
        if (reqId === usageReqSeq.current) {
          setUsage(res.usage);
        }
      } catch (err) {
        if (reqId === usageReqSeq.current) {
          pushToast(t("settings.ai.loadFailed"), {
            tone: "danger",
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      }
    },
    [pushToast, t],
  );

  const loadAll = useCallback(
    async (opts?: { silent?: boolean }) => {
      setLoadError(null);
      if (!opts?.silent) {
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
          setUsageWindow(res.usage.window ?? "allTime");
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

  const handleToggleModelEnabled = async (
    provider: AiProviderPublicView,
    model: AiProviderModelPublicView,
  ) => {
    const nextActive = !(provider.enabled && model.enabled);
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
        enabled: m.id === model.id ? nextActive : provider.enabled ? m.enabled : false,
      }));
      const res = await api.updateAiProvider(provider.providerId, {
        ...(nextActive && !provider.enabled ? { enabled: true } : {}),
        models: nextModels,
      });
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
          <Button
            size="sm"
            iconOnly
            title={t("settings.ai.addProvider")}
            aria-label={t("settings.ai.addProvider")}
            onClick={openCreateModal}
          >
            <Plus size={14} />
          </Button>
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
              const hasActiveModel = item.enabled && item.models.some((m) => m.enabled);
              return (
                <div
                  key={item.providerId}
                  className="pl-ai-provider-card"
                  data-disabled={!hasActiveModel || undefined}
                >
                  {/* Provider 头部：名称、域名与操作 */}
                  <div className="pl-ai-provider-head">
                    <div className="pl-ai-provider-title-row pl-disabled-dim">
                      <span className="pl-font-semibold pl-text-base">{item.name}</span>
                      <span className="mono pl-ai-endpoint" title={item.baseUrl}>
                        {formatProviderHost(item.baseUrl)}
                      </span>
                    </div>

                    <div className="pl-entity-actions-btns">
                      <Button
                        size="sm"
                        iconOnly
                        title={t("common.edit")}
                        aria-label={t("common.edit")}
                        onClick={() => openEditModal(item)}
                      >
                        <Pencil size={12} />
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        iconOnly
                        title={t("common.delete")}
                        aria-label={t("common.delete")}
                        onClick={() => setDeleteTarget(item)}
                      >
                        <Trash2 size={12} />
                      </Button>
                    </div>
                  </div>

                  {/* 子模型可点击启停标签组 */}
                  {item.models.length > 0 && (
                    <div className="pl-ai-model-chips">
                      {item.models.map((m) => {
                        const modelActive = item.enabled && m.enabled;
                        const isTogglingModel = togglingKey === `model:${m.id}`;
                        const tooltipParts: string[] = [t(TIER_SHORT_LABEL_KEY[m.tier])];
                        if (m.supportsVision) tooltipParts.push(t("settings.ai.badgeVision"));
                        if (m.reasoningMode === "thinking") {
                          tooltipParts.push(t("settings.ai.badgeThinking"));
                        } else if (m.reasoningMode === "no_thinking") {
                          tooltipParts.push(t("settings.ai.badgeNoThinking"));
                        }
                        if (m.priority !== 100) tooltipParts.push(`#${m.priority}`);
                        if (!modelActive) {
                          tooltipParts.push(t("settings.ai.providerDisabledBadge"));
                        }
                        if (m.lastTestOk === false) {
                          tooltipParts.push(
                            m.lastTestError ??
                              (m.lastTestAt
                                ? `${t("settings.ai.lastTestFailed")} (${formatDateTime(m.lastTestAt)})`
                                : t("settings.ai.lastTestFailed")),
                          );
                        }
                        return (
                          <button
                            key={m.id}
                            type="button"
                            className="pl-ai-model-chip"
                            aria-pressed={modelActive}
                            aria-label={t("settings.ai.toggleEnabledAria", { name: m.model })}
                            disabled={isTogglingModel}
                            data-error={m.lastTestOk === false ? "true" : undefined}
                            title={tooltipParts.join(" · ")}
                            onClick={() => void handleToggleModelEnabled(item, m)}
                          >
                            <span
                              className="pl-ai-model-dot"
                              data-active={modelActive ? "true" : "false"}
                              aria-hidden="true"
                            />
                            <code className="mono pl-ai-model-chip-name">{m.model}</code>
                            {m.label && <span className="muted pl-text-xs">({m.label})</span>}
                            {m.supportsVision && (
                              <Eye size={12} className="pl-ai-model-chip-icon" aria-hidden="true" />
                            )}
                            {m.lastTestOk === false && (
                              <ShieldAlert
                                size={12}
                                className="pl-ai-model-chip-err"
                                aria-hidden="true"
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* Token 用量统计 */}
      <Card
        title={t("settings.ai.usageCardTitle")}
        action={
          <div className="pl-row pl-gap-2">
            {usage?.sinceDate && (
              <span className="muted mono pl-text-xs">
                {t("settings.ai.usageSince", { date: usage.sinceDate })}
              </span>
            )}
            <Activity size={15} style={{ color: "var(--text-muted)" }} />
          </div>
        }
      >
        {!usage || usage.allTime.calls === 0 ? (
          <div className="muted" style={{ fontSize: "var(--text-sm)", padding: "6px 0" }}>
            {t("settings.ai.usageEmpty")}
          </div>
        ) : (
          (() => {
            const usageWindows = [
              { key: "today" as const, label: t("settings.ai.usageToday"), stats: usage.today },
              { key: "last7d" as const, label: t("settings.ai.usage7d"), stats: usage.last7d },
              { key: "last30d" as const, label: t("settings.ai.usage30d"), stats: usage.last30d },
              {
                key: "allTime" as const,
                label: t("settings.ai.usageAllTime"),
                stats: usage.allTime,
              },
            ];
            const activeWindowItem =
              usageWindows.find((item) => item.key === usageWindow) ?? usageWindows[3];
            const activeWindowLabel = activeWindowItem?.label ?? t("settings.ai.usageAllTime");
            const activeWindowStats = activeWindowItem?.stats ?? usage.allTime;
            return (
              <div className="pl-flex-col pl-gap-3-5">
                <div className="pl-ai-usage-grid">
                  {usageWindows.map(({ key, label, stats }) => {
                    const failed = Math.max(0, stats.calls - stats.okCalls);
                    return (
                      <button
                        key={key}
                        type="button"
                        className="pl-ai-usage-card"
                        aria-pressed={usageWindow === key}
                        title={t("settings.ai.usageInOut", {
                          in: formatTokenCount(stats.promptTokens),
                          out: formatTokenCount(stats.completionTokens),
                        })}
                        onClick={() => void handleSelectUsageWindow(key)}
                      >
                        <div className="pl-ai-usage-card-head">
                          <span className="muted pl-text-xs pl-ai-usage-card-label">{label}</span>
                          <span className="mono tabular pl-ai-usage-card-calls">
                            {t("settings.ai.usageCallsShort", { count: stats.calls })}
                            {failed > 0 && (
                              <span className="pl-ai-usage-card-failed">
                                {" · "}
                                {t("settings.ai.usageFailedShort", { count: failed })}
                              </span>
                            )}
                          </span>
                        </div>
                        <div className="mono tabular pl-ai-usage-card-value">
                          <span>{formatTokenCount(stats.totalTokens)}</span>
                          <span className="pl-ai-usage-card-unit">tok</span>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {usage.byProvider.length === 0 && usage.byScript.length === 0 ? (
                  <div className="muted pl-text-xs">{t("settings.ai.usageWindowEmpty")}</div>
                ) : (
                  <>
                    {usage.byProvider.length > 0 && (
                      <div>
                        <div className="pl-between pl-gap-2 pl-mb-1-5">
                          <span className="muted pl-text-xs">
                            {t("settings.ai.usageByProvider")} · {activeWindowLabel}
                          </span>
                          <span className="muted mono tabular pl-text-xs">
                            {t("settings.ai.usageInOut", {
                              in: formatTokenCount(activeWindowStats.promptTokens),
                              out: formatTokenCount(activeWindowStats.completionTokens),
                            })}
                          </span>
                        </div>
                        <div className="pl-flex-col pl-gap-1">
                          {usage.byProvider.slice(0, 5).map((row) => (
                            <div
                              key={`${row.providerId}:${row.model}`}
                              className="pl-between"
                              title={t("settings.ai.usageInOut", {
                                in: formatTokenCount(row.promptTokens),
                                out: formatTokenCount(row.completionTokens),
                              })}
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
                        <div className="muted pl-text-xs pl-mb-1-5">
                          {t("settings.ai.usageByScript")} · {activeWindowLabel}
                        </div>
                        <div className="pl-flex-col pl-gap-1">
                          {usage.byScript.slice(0, 5).map((row) => (
                            <div
                              key={row.scriptId}
                              className="pl-between"
                              title={t("settings.ai.usageInOut", {
                                in: formatTokenCount(row.promptTokens),
                                out: formatTokenCount(row.completionTokens),
                              })}
                              style={{
                                fontSize: "var(--text-xs)",
                                padding: "4px 8px",
                                borderRadius: "var(--radius-sm)",
                                background: "var(--bg-elevated)",
                              }}
                            >
                              <div className="pl-row pl-gap-1-5 pl-min-w-0">
                                {row.scriptId === "__eval_snippet" ? (
                                  <>
                                    <span className="pl-font-medium" title={row.scriptId}>
                                      {t("settings.ai.usageSnippetEval")}
                                    </span>
                                    <span className="muted">
                                      {t("settings.ai.usageSnippetEvalSub")}
                                    </span>
                                  </>
                                ) : row.scriptId === "__eval_draft" ? (
                                  <>
                                    <span className="pl-font-medium" title={row.scriptId}>
                                      {t("settings.ai.usageDraftEval")}
                                    </span>
                                    <span className="muted">
                                      {t("settings.ai.usageDraftEvalSub")}
                                    </span>
                                  </>
                                ) : row.scriptName && row.scriptName !== row.scriptId ? (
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
                  </>
                )}
              </div>
            );
          })()
        )}
      </Card>

      {/* 路由与调用防护策略（模型级） */}
      <Card
        title={t("settings.ai.routingCardTitle")}
        action={
          <Button
            size="sm"
            variant={routingDirty ? "accent-soft" : "default"}
            iconOnly
            loading={savingRouting}
            disabled={!routingDirty || savingRouting}
            title={savingRouting ? t("common.saving") : t("settings.ai.saveRouting")}
            aria-label={savingRouting ? t("common.saving") : t("settings.ai.saveRouting")}
            onClick={() => void handleSaveRouting()}
          >
            <Save size={14} />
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
              <Input
                type="number"
                mono
                className="tabular"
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
              <Input
                type="number"
                mono
                className="tabular"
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
              <Input
                type="text"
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
              <Input
                type="number"
                mono
                className="tabular"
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
            <Input
              type="text"
              mono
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
              <label
                htmlFor={`${idPrefix}-clear-api-key`}
                className="pl-row pl-gap-1-5 pl-mt-1 pl-text-xs pl-text-muted"
              >
                <Checkbox
                  id={`${idPrefix}-clear-api-key`}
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
              <Input
                type="text"
                mono
                className="pl-flex-1 pl-min-w-0"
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
                  <Input
                    type="text"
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
                    const checkboxId = `${idPrefix}-fetched-${m.id}`;
                    return (
                      <label
                        key={m.id}
                        htmlFor={checkboxId}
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
                        <Checkbox
                          id={checkboxId}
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
                      data-disabled={!m.enabled || undefined}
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
                        <code className="mono pl-text-sm pl-font-semibold pl-disabled-dim">
                          {m.model}
                        </code>
                        <EntityActionBar
                          toggle={
                            <ToggleSwitch
                              checked={m.enabled}
                              ariaLabel={t("settings.ai.toggleEnabledAria", { name: m.model })}
                              onChange={(next) => updateDraftModel(m.model, { enabled: next })}
                            />
                          }
                        >
                          <Button
                            size="sm"
                            iconOnly
                            loading={isTestingThis}
                            disabled={isTestingThis || !form.baseUrl.trim()}
                            title={
                              isTestingThis ? t("common.processing") : t("settings.ai.testBtn")
                            }
                            aria-label={
                              isTestingThis ? t("common.processing") : t("settings.ai.testBtn")
                            }
                            onClick={() => void handleTestDraftModel(m)}
                          >
                            {!isTestingThis && <PlugZap size={12} />}
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            iconOnly
                            title={t("common.delete")}
                            aria-label={t("common.delete")}
                            onClick={() => removeDraftModel(m.model)}
                          >
                            <Trash2 size={12} />
                          </Button>
                        </EntityActionBar>
                      </div>

                      <div className="pl-grid pl-grid-2 pl-gap-2 pl-disabled-dim">
                        <label className="pl-field">
                          <span className="pl-field-label pl-text-xs">
                            {t("settings.ai.fieldTier")}
                          </span>
                          <Select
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
                          </Select>
                        </label>

                        <label className="pl-field">
                          <span className="pl-field-label pl-text-xs">
                            {t("settings.ai.fieldReasoningMode")}
                          </span>
                          <Select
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
                          </Select>
                        </label>
                      </div>

                      <div
                        className="pl-grid pl-grid-3 pl-disabled-dim"
                        style={{ gap: 8, alignItems: "end" }}
                      >
                        <label className="pl-field">
                          <span className="pl-field-label pl-text-xs">
                            {t("settings.ai.fieldMaxTokens")}
                          </span>
                          <Input
                            type="number"
                            mono
                            className="tabular"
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
                          <Input
                            type="number"
                            mono
                            className="tabular"
                            min={0}
                            max={1000}
                            value={m.priority}
                            onChange={(e) =>
                              updateDraftModel(m.model, { priority: e.target.value })
                            }
                          />
                        </label>

                        <label
                          htmlFor={`${idPrefix}-vision-${m.model}`}
                          className="pl-row"
                          style={{
                            gap: 6,
                            fontSize: "var(--text-xs)",
                            height: 34,
                            cursor: "pointer",
                          }}
                        >
                          <Checkbox
                            id={`${idPrefix}-vision-${m.model}`}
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
