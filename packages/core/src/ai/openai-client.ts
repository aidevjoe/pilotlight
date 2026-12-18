import type {
  AiModelOption,
  AiReasoningEffort,
  AiReasoningMode,
  AiTokenUsage,
} from "@pilot/contracts";
import { extractThinkReasoning } from "./prompts.js";

export type AiErrorCode =
  | "AI_NOT_CONFIGURED"
  | "AI_VISION_NOT_CONFIGURED"
  | "AI_VISION_UNSUPPORTED"
  | "AI_PROVIDER_ERROR"
  | "AI_TIMEOUT"
  | "AI_INVALID_RESPONSE"
  | "ABORTED";

export class AiServiceError extends Error {
  readonly code: AiErrorCode;
  readonly status?: number;
  readonly failover: boolean;
  readonly usage?: AiTokenUsage;
  readonly model?: string;

  constructor(
    code: AiErrorCode,
    message: string,
    options?: { status?: number; failover?: boolean; usage?: AiTokenUsage; model?: string },
  ) {
    super(message);
    this.name = "AiServiceError";
    this.code = code;
    this.status = options?.status;
    this.failover = options?.failover ?? false;
    this.usage = options?.usage;
    this.model = options?.model;
  }
}

export interface OpenAiChatTarget {
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  reasoningMode?: AiReasoningMode;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface OpenAiChatRequest {
  provider: OpenAiChatTarget;
  systemPrompt?: string;
  userPrompt: string;
  image?: {
    bytes: Uint8Array;
    mimeType?: string;
  };
  jsonMode?: boolean;
  reasoning?: AiReasoningEffort;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export interface OpenAiChatResponse {
  text: string;
  reasoning?: string;
  finishReason?: string;
  model: string;
  usage?: AiTokenUsage;
  durationMs: number;
}

const VISION_UNSUPPORTED_RE =
  /image_url|vision|multimodal|does not support image|image.*not.*support|unsupported.*image|unknown variant.*image_url|content.*must be.*string/i;

const RESPONSE_FORMAT_UNSUPPORTED_RE = /response_format|json_object|json_schema|not support.*json/i;

const REASONING_PARAM_UNSUPPORTED_RE =
  /reasoning_effort|reasoning|enable_thinking|extra_forbidden|unrecognized.*field|unknown.*field|invalid.*value.*none|not.*supported.*none/i;

const TEMPERATURE_UNSUPPORTED_RE =
  /\btemperature\b.*(?:unsupported|not\s+supported|not\s+allowed|invalid|only\s+\d+(?:\.\d+)?\s+is\s+allowed|must\s+be|does\s+not\s+support|unknown|unrecognized|extra_forbidden)|(?:unsupported|invalid|not\s+supported|not\s+allowed|unknown|unrecognized).*\btemperature\b/i;

const OPENAI_O_SERIES_MODEL_RE = /^o[134](?:$|-)/i;

const MAX_CAPABILITY_CACHE_ENTRIES = 500;

/** 进程内能力记忆：记录不支持 reasoning_effort、'none' 或自定义 temperature 的 (endpoint, model) 组合，避免重复 400 往返。 */
const unsupportedReasoningModels = new Set<string>();
const unsupportedNoneEffortModels = new Set<string>();
const unsupportedTemperatureModels = new Set<string>();

function rememberModelCapability(cache: Set<string>, key: string): void {
  if (cache.has(key)) return;
  if (cache.size >= MAX_CAPABILITY_CACHE_ENTRIES) {
    const oldest = cache.values().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.add(key);
}

export function clearAiReasoningCapabilityCache(): void {
  unsupportedReasoningModels.clear();
  unsupportedNoneEffortModels.clear();
  unsupportedTemperatureModels.clear();
}

export function normalizeChatCompletionsUrl(rawBaseUrl: string): string {
  const trimmed = rawBaseUrl.trim();
  if (!trimmed) {
    throw new AiServiceError("AI_PROVIDER_ERROR", "Provider baseUrl must not be empty");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AiServiceError("AI_PROVIDER_ERROR", `Invalid provider baseUrl: ${trimmed}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AiServiceError(
      "AI_PROVIDER_ERROR",
      `Provider baseUrl must use http or https protocol: ${trimmed}`,
    );
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  if (cleanPath.endsWith("/chat/completions")) {
    parsed.pathname = cleanPath;
    return parsed.toString();
  }
  parsed.pathname = `${cleanPath}/chat/completions`;
  return parsed.toString();
}

export function normalizeModelsUrl(rawBaseUrl: string): string {
  const chatUrl = normalizeChatCompletionsUrl(rawBaseUrl);
  return chatUrl.replace(/\/chat\/completions$/, "/models");
}

export function detectImageMimeType(bytes: Uint8Array, explicit?: string): string {
  if (explicit?.trim()) {
    return explicit.trim().toLowerCase();
  }
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return "image/gif";
  }
  return "image/jpeg";
}

function extractMessageContentAndReasoning(message: unknown): {
  text: string;
  reasoning?: string;
} {
  if (!message || typeof message !== "object") {
    return { text: "" };
  }
  const msg = message as {
    content?: unknown;
    reasoning_content?: unknown;
    reasoning?: unknown;
  };
  let text = "";
  if (typeof msg.content === "string") {
    text = msg.content;
  } else if (Array.isArray(msg.content)) {
    text = msg.content
      .map((part) => {
        if (typeof part === "string") return part;
        if (
          part &&
          typeof part === "object" &&
          typeof (part as { text?: unknown }).text === "string"
        ) {
          return (part as { text: string }).text;
        }
        return "";
      })
      .join("");
  }

  const rawFieldReasoning =
    typeof msg.reasoning_content === "string" && msg.reasoning_content.trim()
      ? msg.reasoning_content.trim()
      : typeof msg.reasoning === "string" && msg.reasoning.trim()
        ? msg.reasoning.trim()
        : undefined;
  const thinkTagReasoning = extractThinkReasoning(text);
  const reasoning = rawFieldReasoning ?? thinkTagReasoning;
  return { text, ...(reasoning ? { reasoning } : {}) };
}

function parseErrorMessage(rawBody: string, status: number): string {
  try {
    const parsed = JSON.parse(rawBody) as {
      error?: { message?: unknown; type?: unknown } | string;
      message?: unknown;
    };
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      return parsed.error.trim();
    }
    if (
      parsed.error &&
      typeof parsed.error === "object" &&
      typeof parsed.error.message === "string"
    ) {
      return parsed.error.message.trim();
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return parsed.message.trim();
    }
  } catch {
    // fallback to raw snippet
  }
  const snippet = rawBody.trim().slice(0, 240);
  return snippet || `HTTP ${status}`;
}

function resolveReasoningEffortParam(
  provider: OpenAiChatTarget,
  endpoint: string,
  requested?: AiReasoningEffort,
): "none" | "low" | "medium" | "high" | undefined {
  const cacheKey = `${endpoint}::${provider.model}`;
  if (unsupportedReasoningModels.has(cacheKey)) {
    return undefined;
  }
  if (requested === "low" || requested === "medium" || requested === "high") {
    return requested;
  }
  // 调用方显式要求关闭思考，或模型配置为「关闭思考 (no_thinking)」且未显式指定思考强度时，主动发送 reasoning_effort='none'（不支持时由 400 自动回退并缓存）
  const shouldDisableThinking =
    requested === "off" || (requested === undefined && provider.reasoningMode === "no_thinking");
  if (shouldDisableThinking) {
    // OpenAI o1/o3/o4 系列仅接受 low/medium/high，直接降为最小思考档 low，避免必现 400 往返
    if (OPENAI_O_SERIES_MODEL_RE.test(provider.model.trim())) {
      return "low";
    }
    if (unsupportedNoneEffortModels.has(cacheKey)) {
      return undefined;
    }
    return "none";
  }
  return undefined;
}

export async function callOpenAiCompatibleChat(
  req: OpenAiChatRequest,
): Promise<OpenAiChatResponse> {
  const fetchFn = req.fetchImpl ?? fetch;
  const endpoint = normalizeChatCompletionsUrl(req.provider.baseUrl);
  const timeoutMs = Math.max(
    3_000,
    Math.min(120_000, Math.floor(req.timeoutMs ?? req.provider.timeoutMs ?? 30_000)),
  );
  const startedAt = Date.now();

  const messages: Array<Record<string, unknown>> = [];
  if (req.systemPrompt?.trim()) {
    messages.push({ role: "system", content: req.systemPrompt.trim() });
  }

  if (req.image) {
    const mime = detectImageMimeType(req.image.bytes, req.image.mimeType);
    const b64 = Buffer.from(req.image.bytes).toString("base64");
    messages.push({
      role: "user",
      content: [
        { type: "text", text: req.userPrompt },
        {
          type: "image_url",
          image_url: {
            url: `data:${mime};base64,${b64}`,
          },
        },
      ],
    });
  } else {
    messages.push({ role: "user", content: req.userPrompt });
  }

  const cacheKey = `${endpoint}::${req.provider.model}`;
  const initialReasoningEffort = resolveReasoningEffortParam(req.provider, endpoint, req.reasoning);
  const initialIncludeTemperature = !unsupportedTemperatureModels.has(cacheKey);

  const executeOnce = async (
    includeResponseFormat: boolean,
    reasoningEffort: "none" | "low" | "medium" | "high" | undefined,
    includeTemperature: boolean,
  ): Promise<OpenAiChatResponse> => {
    if (req.signal?.aborted) {
      throw new AiServiceError("ABORTED", "AI request aborted", { failover: false });
    }

    const body: Record<string, unknown> = {
      model: req.provider.model,
      messages,
      stream: false,
      ...(includeTemperature
        ? { temperature: req.temperature !== undefined ? req.temperature : 0.2 }
        : {}),
    };

    const effectiveMaxTokens = req.maxTokens ?? req.provider.maxTokens;
    if (
      typeof effectiveMaxTokens === "number" &&
      Number.isFinite(effectiveMaxTokens) &&
      effectiveMaxTokens > 0
    ) {
      body.max_tokens = Math.floor(effectiveMaxTokens);
    }

    if (includeResponseFormat && req.jsonMode) {
      body.response_format = { type: "json_object" };
    }

    if (reasoningEffort) {
      body.reasoning_effort = reasoningEffort;
    }

    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    const apiKey = req.provider.apiKey.trim();
    if (apiKey) {
      headers.authorization = `Bearer ${apiKey}`;
    }

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combinedSignal = req.signal
      ? AbortSignal.any([req.signal, timeoutSignal])
      : timeoutSignal;

    let res: Response;
    try {
      res = await fetchFn(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: combinedSignal,
      });
    } catch (err) {
      if (req.signal?.aborted) {
        throw new AiServiceError("ABORTED", "AI request aborted", { failover: false });
      }
      const isTimeout =
        (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) ||
        timeoutSignal.aborted;
      if (isTimeout) {
        throw new AiServiceError(
          "AI_TIMEOUT",
          `AI provider '${req.provider.name}' timed out after ${timeoutMs}ms`,
          { failover: true },
        );
      }
      throw new AiServiceError(
        "AI_PROVIDER_ERROR",
        `Network error calling AI provider '${req.provider.name}': ${err instanceof Error ? err.message : String(err)}`,
        { failover: true },
      );
    }

    const rawText = await res.text();
    if (!res.ok) {
      const detail = parseErrorMessage(rawText, res.status);
      if (
        includeTemperature &&
        (res.status === 400 || res.status === 422) &&
        TEMPERATURE_UNSUPPORTED_RE.test(detail)
      ) {
        rememberModelCapability(unsupportedTemperatureModels, cacheKey);
        return executeOnce(includeResponseFormat, reasoningEffort, false);
      }

      if (
        includeResponseFormat &&
        req.jsonMode &&
        (res.status === 400 || res.status === 422) &&
        RESPONSE_FORMAT_UNSUPPORTED_RE.test(detail)
      ) {
        return executeOnce(false, reasoningEffort, includeTemperature);
      }

      if (
        reasoningEffort &&
        (res.status === 400 || res.status === 422) &&
        REASONING_PARAM_UNSUPPORTED_RE.test(detail)
      ) {
        if (reasoningEffort === "none") {
          rememberModelCapability(unsupportedNoneEffortModels, cacheKey);
        }
        if (/unrecognized.*field|unknown.*field|extra_forbidden|unknown parameter/i.test(detail)) {
          rememberModelCapability(unsupportedReasoningModels, cacheKey);
        }
        return executeOnce(includeResponseFormat, undefined, includeTemperature);
      }

      if (
        req.image &&
        (res.status === 400 || res.status === 422) &&
        VISION_UNSUPPORTED_RE.test(detail)
      ) {
        throw new AiServiceError(
          "AI_VISION_UNSUPPORTED",
          `AI provider '${req.provider.name}' (${req.provider.model}) does not support image inputs: ${detail}`,
          { status: res.status, failover: true },
        );
      }

      const failover =
        res.status === 401 ||
        res.status === 403 ||
        res.status === 408 ||
        res.status === 429 ||
        res.status >= 500;
      throw new AiServiceError(
        "AI_PROVIDER_ERROR",
        `AI provider '${req.provider.name}' failed (${res.status}): ${detail}`,
        { status: res.status, failover },
      );
    }

    let parsed: {
      model?: unknown;
      choices?: Array<{ message?: unknown; finish_reason?: unknown }>;
      usage?: {
        prompt_tokens?: unknown;
        completion_tokens?: unknown;
        total_tokens?: unknown;
      };
    };
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new AiServiceError(
        "AI_INVALID_RESPONSE",
        `AI provider '${req.provider.name}' returned non-JSON response`,
        { failover: true },
      );
    }

    const choice = parsed.choices?.[0];
    if (!choice) {
      throw new AiServiceError(
        "AI_INVALID_RESPONSE",
        `AI provider '${req.provider.name}' returned empty choices`,
        { failover: true },
      );
    }

    const extracted = extractMessageContentAndReasoning(choice.message);
    const finishReason =
      typeof choice.finish_reason === "string" && choice.finish_reason.trim()
        ? choice.finish_reason.trim()
        : undefined;
    const usage: AiTokenUsage | undefined = parsed.usage
      ? {
          ...(typeof parsed.usage.prompt_tokens === "number"
            ? { promptTokens: parsed.usage.prompt_tokens }
            : {}),
          ...(typeof parsed.usage.completion_tokens === "number"
            ? { completionTokens: parsed.usage.completion_tokens }
            : {}),
          ...(typeof parsed.usage.total_tokens === "number"
            ? { totalTokens: parsed.usage.total_tokens }
            : {}),
        }
      : undefined;

    return {
      text: extracted.text.trim(),
      ...(extracted.reasoning ? { reasoning: extracted.reasoning } : {}),
      ...(finishReason ? { finishReason } : {}),
      model:
        typeof parsed.model === "string" && parsed.model.trim()
          ? parsed.model.trim()
          : req.provider.model,
      ...(usage && Object.keys(usage).length > 0 ? { usage } : {}),
      durationMs: Math.max(0, Date.now() - startedAt),
    };
  };

  return executeOnce(Boolean(req.jsonMode), initialReasoningEffort, initialIncludeTemperature);
}

export async function fetchOpenAiCompatibleModels(input: {
  baseUrl: string;
  apiKey?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<AiModelOption[]> {
  const fetchFn = input.fetchImpl ?? fetch;
  const endpoint = normalizeModelsUrl(input.baseUrl);
  const timeoutMs = Math.max(3_000, Math.min(30_000, Math.floor(input.timeoutMs ?? 12_000)));
  const headers: Record<string, string> = {};
  const apiKey = input.apiKey?.trim();
  if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
  }

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = input.signal
    ? AbortSignal.any([input.signal, timeoutSignal])
    : timeoutSignal;

  let res: Response;
  try {
    res = await fetchFn(endpoint, { method: "GET", headers, signal: combinedSignal });
  } catch (err) {
    throw new AiServiceError(
      "AI_PROVIDER_ERROR",
      `Failed to fetch models from ${endpoint}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const rawText = await res.text();
  if (!res.ok) {
    const detail = parseErrorMessage(rawText, res.status);
    throw new AiServiceError("AI_PROVIDER_ERROR", `GET /models failed (${res.status}): ${detail}`, {
      status: res.status,
    });
  }

  let parsed: { data?: Array<{ id?: unknown; owned_by?: unknown }> };
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new AiServiceError("AI_INVALID_RESPONSE", "GET /models returned non-JSON response");
  }

  const seen = new Set<string>();
  const models: AiModelOption[] = [];
  for (const item of parsed.data ?? []) {
    if (!item || typeof item.id !== "string") continue;
    const id = item.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({
      id,
      ...(typeof item.owned_by === "string" && item.owned_by.trim()
        ? { ownedBy: item.owned_by.trim() }
        : {}),
    });
  }
  models.sort((a, b) => a.id.localeCompare(b.id));
  return models;
}
