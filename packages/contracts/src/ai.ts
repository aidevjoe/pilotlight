export const AI_TIERS = ["fast", "balanced", "strong"] as const;

export type AiTier = (typeof AI_TIERS)[number];

export const AI_REASONING_MODES = ["auto", "thinking", "no_thinking"] as const;

export type AiReasoningMode = (typeof AI_REASONING_MODES)[number];

export const AI_REASONING_EFFORTS = ["off", "low", "medium", "high"] as const;

export type AiReasoningEffort = (typeof AI_REASONING_EFFORTS)[number];

export type AiUsageMethod = "ask" | "vision" | "locate";

export interface AiProviderModel {
  /** 全局唯一模型条目 ID（默认 `${providerId}::${model}`），用于路由与单模型测试。 */
  id: string;
  /** 发送给上游 OpenAI 兼容接口的真实 Model ID。 */
  model: string;
  /** 可选显示名称。 */
  label?: string;
  supportsVision: boolean;
  tier: AiTier;
  reasoningMode?: AiReasoningMode;
  priority: number;
  maxTokens?: number;
  enabled: boolean;
  lastTestAt?: number;
  lastTestOk?: boolean;
  lastTestError?: string;
}

export interface AiProviderModelPublicView extends Omit<AiProviderModel, "reasoningMode"> {
  reasoningMode: AiReasoningMode;
}

export interface AiProviderRecord {
  providerId: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  enabled: boolean;
  models: AiProviderModel[];
  createdAt: number;
  updatedAt: number;
}

export interface AiProviderPublicView {
  providerId: string;
  name: string;
  baseUrl: string;
  apiKeyMasked?: string;
  timeoutMs: number;
  enabled: boolean;
  models: AiProviderModelPublicView[];
  createdAt: number;
  updatedAt: number;
}

/** 运行时扁平化目标：合并 Provider 连接信息与单个 Model 配置。 */
export interface AiResolvedModelTarget {
  id: string;
  providerId: string;
  providerName: string;
  displayName: string;
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  model: string;
  label?: string;
  supportsVision: boolean;
  tier: AiTier;
  reasoningMode: AiReasoningMode;
  priority: number;
  maxTokens?: number;
  enabled: boolean;
}

export interface AiRoutingConfig {
  /** 优先使用的默认文本模型条目 ID 列表（按顺序）；为空时按优先级自动选择全部已启用模型。 */
  defaultTextModelIds: string[];
  /** 优先使用的默认视觉模型条目 ID 列表（按顺序）；为空时按优先级自动选择全部已启用且支持视觉的模型。 */
  defaultVisionModelIds: string[];
  /** 单次脚本运行最多允许的 AI 调用次数（1..200，默认 5）。 */
  maxCallsPerRun: number;
  /** 全局默认请求超时毫秒数（3000..120000，默认 30000）。 */
  defaultTimeoutMs: number;
  /** 主模型遇到限流、超时、5xx、无效响应或不支持视觉时是否自动切换至下一个可用模型（默认 true）。 */
  enableFallback: boolean;
}

export const DEFAULT_AI_ROUTING_CONFIG: AiRoutingConfig = {
  defaultTextModelIds: [],
  defaultVisionModelIds: [],
  maxCallsPerRun: 5,
  defaultTimeoutMs: 30_000,
  enableFallback: true,
};

export interface AiCapabilitiesSummary {
  text: boolean;
  vision: boolean;
  configuredProviders: number;
  enabledProviders: number;
  visionProviders: number;
  configuredModels: number;
  enabledModels: number;
  visionModels: number;
  tiers: AiTier[];
}

export interface AiTokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface AiModelOption {
  id: string;
  ownedBy?: string;
}

export interface AiUsageWindowStats {
  calls: number;
  okCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface AiUsageProviderBreakdown extends AiUsageWindowStats {
  providerId: string;
  providerName: string;
  model: string;
}

export interface AiUsageScriptBreakdown extends AiUsageWindowStats {
  scriptId: string;
  scriptName?: string;
}

export const AI_USAGE_WINDOWS = ["today", "last7d", "last30d", "allTime"] as const;

export type AiUsageWindowKey = (typeof AI_USAGE_WINDOWS)[number];

export interface AiUsageSummary {
  today: AiUsageWindowStats;
  last7d: AiUsageWindowStats;
  last30d: AiUsageWindowStats;
  allTime: AiUsageWindowStats;
  /** 当前 `byProvider` / `byScript` 明细所属的时间窗口。 */
  window?: AiUsageWindowKey;
  /** 累计统计的最早记录日期（本地 `YYYY-MM-DD`）。 */
  sinceDate?: string;
  byProvider: AiUsageProviderBreakdown[];
  byScript: AiUsageScriptBreakdown[];
}

export interface AiProviderTestResult {
  ok: boolean;
  latencyMs: number;
  model: string;
  modelEntryId?: string;
  reply?: string;
  visionTested?: boolean;
  visionOk?: boolean;
  error?: string;
}

export function makeAiModelEntryId(providerId: string, model: string): string {
  return `${providerId.trim()}::${model.trim()}`;
}

export const SECRET_MASK_DOTS = "••••••";

export function maskAiApiKey(apiKey: string): string | undefined {
  const trimmed = apiKey.trim();
  if (!trimmed) return undefined;
  if (trimmed.length <= 8) return SECRET_MASK_DOTS;
  return `${trimmed.slice(0, 4)}${SECRET_MASK_DOTS}${trimmed.slice(-4)}`;
}

export function toAiProviderModelPublicView(model: AiProviderModel): AiProviderModelPublicView {
  return {
    id: model.id,
    model: model.model,
    ...(model.label ? { label: model.label } : {}),
    supportsVision: model.supportsVision,
    tier: model.tier,
    reasoningMode: model.reasoningMode ?? "auto",
    priority: model.priority,
    ...(model.maxTokens !== undefined ? { maxTokens: model.maxTokens } : {}),
    enabled: model.enabled,
    ...(model.lastTestAt !== undefined ? { lastTestAt: model.lastTestAt } : {}),
    ...(model.lastTestOk !== undefined ? { lastTestOk: model.lastTestOk } : {}),
    ...(model.lastTestError !== undefined ? { lastTestError: model.lastTestError } : {}),
  };
}

export function toAiProviderPublicView(record: AiProviderRecord): AiProviderPublicView {
  const apiKeyMasked = maskAiApiKey(record.apiKey);
  return {
    providerId: record.providerId,
    name: record.name,
    baseUrl: record.baseUrl,
    ...(apiKeyMasked ? { apiKeyMasked } : {}),
    timeoutMs: record.timeoutMs,
    enabled: record.enabled,
    models: record.models.map(toAiProviderModelPublicView),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}
