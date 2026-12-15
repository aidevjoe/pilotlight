import type {
  AiCapabilitiesSummary,
  AiModelOption,
  AiProviderTestResult,
  AiReasoningEffort,
  AiReasoningMode,
  AiResolvedModelTarget,
  AiRoutingConfig,
  AiTier,
  AiTokenUsage,
  AiUsageMethod,
} from "@pilot/contracts";
import type { AiProviderRepository } from "@pilot/storage";
import {
  AiServiceError,
  callOpenAiCompatibleChat,
  fetchOpenAiCompatibleModels,
} from "./openai-client.js";
import {
  buildJsonConstraintInstruction,
  DEFAULT_ASK_SYSTEM_PROMPT,
  extractImageDimensions,
  extractJsonFromModelOutput,
  LOCATE_SYSTEM_PROMPT,
  parseLocateResult,
  stripReasoningBlocks,
  validateJsonAgainstSchema,
} from "./prompts.js";

/** 最小合法 1x1 红色 PNG，用于连通性测试时验证视觉端点是否真正支持 image_url。 */
const TINY_TEST_PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

const THINKING_MIN_PROTOCOL_TOKENS = 2048;

export interface AiAskInput {
  prompt: string;
  system?: string;
  json?: boolean;
  jsonSchema?: Record<string, unknown>;
  tier?: AiTier;
  reasoning?: AiReasoningEffort;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  providerId?: string;
  runId?: string;
  scriptId?: string;
  signal?: AbortSignal;
}

export interface AiVisionInput extends AiAskInput {
  image: Uint8Array;
  mimeType?: string;
}

export interface AiLocateInput {
  target: string;
  hint?: string;
  image: Uint8Array;
  mimeType?: string;
  screenSize?: { width: number; height: number };
  minConfidence?: number;
  tier?: AiTier;
  reasoning?: AiReasoningEffort;
  timeoutMs?: number;
  providerId?: string;
  runId?: string;
  scriptId?: string;
  signal?: AbortSignal;
}

export interface AiAskOutput<T = unknown> {
  text: string;
  json?: T;
  reasoning?: string;
  model: string;
  providerId: string;
  providerName: string;
  durationMs: number;
  usage?: AiTokenUsage;
  failoverFrom?: string[];
}

export interface AiLocateOutput {
  found: boolean;
  x?: number;
  y?: number;
  normalizedX?: number;
  normalizedY?: number;
  confidence: number;
  reason?: string;
  reasoning?: string;
  model: string;
  providerId: string;
  providerName: string;
  durationMs: number;
  usage?: AiTokenUsage;
  failoverFrom?: string[];
}

export interface AiInvokeAuditEvent {
  method: AiUsageMethod;
  ok: boolean;
  providerId?: string;
  providerName?: string;
  model?: string;
  runId?: string;
  scriptId?: string;
  hasImage: boolean;
  imageBytes?: number;
  promptPreview: string;
  durationMs: number;
  usage?: AiTokenUsage;
  failoverFrom?: string[];
  errorCode?: string;
}

export interface AiServiceOptions {
  repo: AiProviderRepository;
  fetchImpl?: typeof fetch;
  onInvoke?: (event: AiInvokeAuditEvent) => void;
}

export class AiService {
  private readonly repo: AiProviderRepository;
  private readonly fetchImpl?: typeof fetch;
  private readonly onInvoke?: (event: AiInvokeAuditEvent) => void;

  constructor(options: AiServiceOptions) {
    this.repo = options.repo;
    this.fetchImpl = options.fetchImpl;
    this.onInvoke = options.onInvoke;
  }

  getRoutingConfig(): AiRoutingConfig {
    return this.repo.getRoutingConfig();
  }

  getCapabilities(): AiCapabilitiesSummary {
    const allProviders = this.repo.list();
    const allModels = this.repo.listResolvedModels();
    const enabledModels = allModels.filter((m) => m.enabled);
    const visionModels = enabledModels.filter((m) => m.supportsVision);
    const enabledProviderIds = new Set(enabledModels.map((m) => m.providerId));
    const visionProviderIds = new Set(visionModels.map((m) => m.providerId));
    const tiers = Array.from(new Set(enabledModels.map((m) => m.tier)));
    return {
      text: enabledModels.length > 0,
      vision: visionModels.length > 0,
      configuredProviders: allProviders.length,
      enabledProviders: enabledProviderIds.size,
      visionProviders: visionProviderIds.size,
      configuredModels: allModels.length,
      enabledModels: enabledModels.length,
      visionModels: visionModels.length,
      tiers,
    };
  }

  async listModels(input: {
    providerId?: string;
    baseUrl?: string;
    apiKey?: string;
    signal?: AbortSignal;
  }): Promise<AiModelOption[]> {
    let baseUrl = input.baseUrl?.trim() ?? "";
    let apiKey = input.apiKey?.trim();
    if (input.providerId) {
      const existing = this.repo.getById(input.providerId);
      if (!existing) {
        throw new AiServiceError(
          "AI_NOT_CONFIGURED",
          `AI provider '${input.providerId}' not found`,
        );
      }
      if (!baseUrl) baseUrl = existing.baseUrl;
      if (apiKey === undefined) apiKey = existing.apiKey;
    }
    return fetchOpenAiCompatibleModels({
      baseUrl,
      apiKey,
      signal: input.signal,
      fetchImpl: this.fetchImpl,
    });
  }

  resolveCandidates(options: {
    requiresVision: boolean;
    tier?: AiTier;
    providerId?: string;
  }): AiResolvedModelTarget[] {
    const enabled = this.repo.listResolvedModels({
      enabledOnly: true,
      visionOnly: options.requiresVision,
    });

    if (options.providerId) {
      // 1) 精确匹配单个模型条目 ID（如 prov_1::gpt-4o-mini）
      const exactModel = this.repo.getResolvedModel(options.providerId);
      if (exactModel) {
        if (!exactModel.enabled) {
          throw new AiServiceError(
            options.requiresVision ? "AI_VISION_NOT_CONFIGURED" : "AI_NOT_CONFIGURED",
            `AI model '${options.providerId}' is disabled`,
          );
        }
        if (options.requiresVision && !exactModel.supportsVision) {
          throw new AiServiceError(
            "AI_VISION_UNSUPPORTED",
            `AI model '${exactModel.displayName}' does not have vision enabled`,
          );
        }
        return [exactModel];
      }

      // 2) 匹配整个 Provider ID，返回该 Provider 下所有已启用（及符合视觉要求）的模型
      const provider = this.repo.getById(options.providerId);
      if (!provider?.enabled) {
        throw new AiServiceError(
          options.requiresVision ? "AI_VISION_NOT_CONFIGURED" : "AI_NOT_CONFIGURED",
          `AI provider '${options.providerId}' not found or disabled`,
        );
      }
      const providerModels = enabled.filter((m) => m.providerId === provider.providerId);
      if (providerModels.length === 0) {
        throw new AiServiceError(
          options.requiresVision ? "AI_VISION_UNSUPPORTED" : "AI_NOT_CONFIGURED",
          options.requiresVision
            ? `AI provider '${provider.name}' does not have any enabled vision model`
            : `AI provider '${provider.name}' does not have any enabled model`,
        );
      }
      if (options.tier) {
        const tierMatches = providerModels.filter((m) => m.tier === options.tier);
        const others = providerModels.filter((m) => m.tier !== options.tier);
        return [...tierMatches, ...others];
      }
      return providerModels;
    }

    if (enabled.length === 0) {
      throw new AiServiceError(
        options.requiresVision ? "AI_VISION_NOT_CONFIGURED" : "AI_NOT_CONFIGURED",
        options.requiresVision
          ? "No enabled vision-capable AI model is configured. Add a model with vision support in Settings → AI."
          : "No enabled AI model is configured. Add an OpenAI-compatible provider and model in Settings → AI.",
      );
    }

    const routing = this.repo.getRoutingConfig();
    const preferredIds = options.requiresVision
      ? routing.defaultVisionModelIds
      : routing.defaultTextModelIds;
    const byId = new Map(enabled.map((m) => [m.id, m]));

    const ordered: AiResolvedModelTarget[] = [];
    const seen = new Set<string>();

    if (options.tier) {
      for (const id of preferredIds) {
        const m = byId.get(id);
        if (m && m.tier === options.tier && !seen.has(m.id)) {
          seen.add(m.id);
          ordered.push(m);
        }
      }
      for (const m of enabled) {
        if (m.tier === options.tier && !seen.has(m.id)) {
          seen.add(m.id);
          ordered.push(m);
        }
      }
    }

    for (const id of preferredIds) {
      const m = byId.get(id);
      if (m && !seen.has(m.id)) {
        seen.add(m.id);
        ordered.push(m);
      }
    }

    for (const m of enabled) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        ordered.push(m);
      }
    }

    return ordered;
  }

  private safeRecordUsage(input: {
    target: AiResolvedModelTarget;
    model?: string;
    method: AiUsageMethod;
    runId?: string;
    scriptId?: string;
    usage?: AiTokenUsage;
    durationMs: number;
    ok: boolean;
    errorCode?: string;
  }): void {
    try {
      this.repo.recordUsage({
        providerId: input.target.providerId,
        providerName: input.target.providerName,
        model: input.model || input.target.model,
        method: input.method,
        runId: input.runId,
        scriptId: input.scriptId,
        promptTokens: input.usage?.promptTokens,
        completionTokens: input.usage?.completionTokens,
        totalTokens: input.usage?.totalTokens,
        durationMs: input.durationMs,
        ok: input.ok,
        errorCode: input.errorCode,
      });
    } catch {
      // Usage recording must never break primary AI invocation
    }
  }

  private safeEmitInvokeAudit(event: AiInvokeAuditEvent): void {
    if (!this.onInvoke) return;
    try {
      this.onInvoke(event);
    } catch {
      // fail-safe: audit hooks must never break AI invocation
    }
  }

  private async executeWithFailover<T>(
    options: {
      method: AiUsageMethod;
      requiresVision: boolean;
      tier?: AiTier;
      providerId?: string;
      runId?: string;
      scriptId?: string;
      hasImage?: boolean;
      imageBytes?: number;
      promptPreview?: string;
      signal?: AbortSignal;
    },
    invoke: (target: AiResolvedModelTarget) => Promise<{
      payload: T;
      model: string;
      usage?: AiTokenUsage;
      durationMs: number;
    }>,
  ): Promise<{ result: T; target: AiResolvedModelTarget; failoverFrom: string[] }> {
    const startedAll = Date.now();
    const promptPreview = (options.promptPreview ?? "").trim().slice(0, 120);
    const hasImage = Boolean(options.hasImage);
    let candidates: AiResolvedModelTarget[];
    try {
      candidates = this.resolveCandidates(options);
    } catch (err) {
      const errCode = err instanceof AiServiceError ? err.code : "AI_PROVIDER_ERROR";
      this.safeEmitInvokeAudit({
        method: options.method,
        ok: false,
        runId: options.runId,
        scriptId: options.scriptId,
        hasImage,
        ...(options.imageBytes !== undefined ? { imageBytes: options.imageBytes } : {}),
        promptPreview,
        durationMs: Math.max(0, Date.now() - startedAll),
        errorCode: errCode,
      });
      throw err;
    }
    const routing = this.repo.getRoutingConfig();
    const maxAttempts = routing.enableFallback ? candidates.length : 1;
    const failoverFrom: string[] = [];
    let lastError: unknown;
    let lastTarget: AiResolvedModelTarget | undefined;

    for (let i = 0; i < maxAttempts; i += 1) {
      const target = candidates[i];
      if (!target) break;
      lastTarget = target;
      if (options.signal?.aborted) {
        throw new AiServiceError("ABORTED", "AI request aborted", { failover: false });
      }
      const attemptStart = Date.now();
      try {
        const { payload, model, usage, durationMs } = await invoke(target);
        this.safeRecordUsage({
          target,
          model,
          method: options.method,
          runId: options.runId,
          scriptId: options.scriptId,
          usage,
          durationMs,
          ok: true,
        });
        this.safeEmitInvokeAudit({
          method: options.method,
          ok: true,
          providerId: target.providerId,
          providerName: target.providerName,
          model,
          runId: options.runId,
          scriptId: options.scriptId,
          hasImage,
          ...(options.imageBytes !== undefined ? { imageBytes: options.imageBytes } : {}),
          promptPreview,
          durationMs,
          ...(usage ? { usage } : {}),
          ...(failoverFrom.length > 0 ? { failoverFrom } : {}),
        });
        return { result: payload, target, failoverFrom };
      } catch (err) {
        lastError = err;
        const errCode = err instanceof AiServiceError ? err.code : "AI_PROVIDER_ERROR";
        this.safeRecordUsage({
          target,
          method: options.method,
          runId: options.runId,
          scriptId: options.scriptId,
          durationMs: Math.max(0, Date.now() - attemptStart),
          ok: false,
          errorCode: errCode,
        });

        if (options.signal?.aborted) {
          this.safeEmitInvokeAudit({
            method: options.method,
            ok: false,
            providerId: target.providerId,
            providerName: target.providerName,
            model: target.model,
            runId: options.runId,
            scriptId: options.scriptId,
            hasImage,
            ...(options.imageBytes !== undefined ? { imageBytes: options.imageBytes } : {}),
            promptPreview,
            durationMs: Math.max(0, Date.now() - startedAll),
            ...(failoverFrom.length > 0 ? { failoverFrom } : {}),
            errorCode: "ABORTED",
          });
          throw err;
        }
        const canFailover =
          routing.enableFallback &&
          i + 1 < maxAttempts &&
          (err instanceof AiServiceError ? err.failover : true);
        if (!canFailover) {
          this.safeEmitInvokeAudit({
            method: options.method,
            ok: false,
            providerId: target.providerId,
            providerName: target.providerName,
            model: target.model,
            runId: options.runId,
            scriptId: options.scriptId,
            hasImage,
            ...(options.imageBytes !== undefined ? { imageBytes: options.imageBytes } : {}),
            promptPreview,
            durationMs: Math.max(0, Date.now() - startedAll),
            ...(failoverFrom.length > 0 ? { failoverFrom } : {}),
            errorCode: errCode,
          });
          throw err;
        }
        failoverFrom.push(target.displayName);
      }
    }

    const finalCode = lastError instanceof AiServiceError ? lastError.code : "AI_PROVIDER_ERROR";
    this.safeEmitInvokeAudit({
      method: options.method,
      ok: false,
      providerId: lastTarget?.providerId,
      providerName: lastTarget?.providerName,
      model: lastTarget?.model,
      runId: options.runId,
      scriptId: options.scriptId,
      hasImage,
      ...(options.imageBytes !== undefined ? { imageBytes: options.imageBytes } : {}),
      promptPreview,
      durationMs: Math.max(0, Date.now() - startedAll),
      ...(failoverFrom.length > 0 ? { failoverFrom } : {}),
      errorCode: finalCode,
    });
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  private composeSystemPrompt(
    baseSystem?: string,
    wantsJson?: boolean,
    jsonSchema?: Record<string, unknown>,
  ): string {
    const parts: string[] = [baseSystem?.trim() || DEFAULT_ASK_SYSTEM_PROMPT];
    if (wantsJson) {
      parts.push(buildJsonConstraintInstruction(jsonSchema));
    }
    return parts.join("\n\n");
  }

  private resolveEffectiveMaxTokens(
    requestedMaxTokens: number | undefined,
    target: AiResolvedModelTarget,
    reasoning: AiReasoningEffort | undefined,
    defaultProtocolMaxTokens?: number,
  ): number | undefined {
    const base = requestedMaxTokens ?? target.maxTokens ?? defaultProtocolMaxTokens;
    const thinkingSuppressed =
      reasoning === "off" || (reasoning === undefined && target.reasoningMode === "no_thinking");
    const isThinkingLikely =
      !thinkingSuppressed &&
      (target.reasoningMode === "thinking" || reasoning === "medium" || reasoning === "high");
    if (isThinkingLikely && base !== undefined && base < THINKING_MIN_PROTOCOL_TOKENS) {
      return THINKING_MIN_PROTOCOL_TOKENS;
    }
    return base;
  }

  private toChatTarget(target: AiResolvedModelTarget) {
    return {
      name: target.displayName,
      baseUrl: target.baseUrl,
      apiKey: target.apiKey,
      model: target.model,
      reasoningMode: target.reasoningMode,
      maxTokens: target.maxTokens,
      timeoutMs: target.timeoutMs,
    };
  }

  async ask<T = unknown>(input: AiAskInput): Promise<AiAskOutput<T>> {
    const prompt = String(input.prompt ?? "").trim();
    if (!prompt) {
      throw new AiServiceError("AI_PROVIDER_ERROR", "AI prompt must not be empty");
    }
    const wantsJson = Boolean(input.json || input.jsonSchema);
    const systemPrompt = this.composeSystemPrompt(input.system, wantsJson, input.jsonSchema);
    const routing = this.repo.getRoutingConfig();

    const { result, target, failoverFrom } = await this.executeWithFailover(
      {
        method: "ask",
        requiresVision: false,
        tier: input.tier,
        providerId: input.providerId,
        runId: input.runId,
        scriptId: input.scriptId,
        hasImage: false,
        promptPreview: prompt,
        signal: input.signal,
      },
      async (candidate) => {
        const res = await callOpenAiCompatibleChat({
          provider: this.toChatTarget(candidate),
          systemPrompt,
          userPrompt: prompt,
          jsonMode: wantsJson,
          reasoning: input.reasoning,
          temperature: input.temperature,
          maxTokens: this.resolveEffectiveMaxTokens(input.maxTokens, candidate, input.reasoning),
          timeoutMs: input.timeoutMs ?? candidate.timeoutMs ?? routing.defaultTimeoutMs,
          signal: input.signal,
          fetchImpl: this.fetchImpl,
        });
        const cleanedText = stripReasoningBlocks(res.text);
        let parsedJson: T | undefined;
        if (wantsJson) {
          try {
            parsedJson = extractJsonFromModelOutput<T>(res.text);
          } catch (parseErr) {
            throw new AiServiceError(
              "AI_INVALID_RESPONSE",
              parseErr instanceof Error ? parseErr.message : String(parseErr),
              { failover: true },
            );
          }
          if (input.jsonSchema) {
            const schemaErr = validateJsonAgainstSchema(parsedJson, input.jsonSchema);
            if (schemaErr) {
              throw new AiServiceError(
                "AI_INVALID_RESPONSE",
                `AI JSON output failed schema validation: ${schemaErr}`,
                { failover: true },
              );
            }
          }
        }
        return {
          payload: {
            text: cleanedText,
            ...(wantsJson ? { json: parsedJson } : {}),
            ...(res.reasoning ? { reasoning: res.reasoning } : {}),
            model: res.model,
            durationMs: res.durationMs,
            ...(res.usage ? { usage: res.usage } : {}),
          },
          model: res.model,
          usage: res.usage,
          durationMs: res.durationMs,
        };
      },
    );

    return {
      ...result,
      providerId: target.providerId,
      providerName: target.providerName,
      ...(failoverFrom.length > 0 ? { failoverFrom } : {}),
    };
  }

  async vision<T = unknown>(input: AiVisionInput): Promise<AiAskOutput<T>> {
    const prompt = String(input.prompt ?? "").trim();
    if (!prompt) {
      throw new AiServiceError("AI_PROVIDER_ERROR", "AI vision prompt must not be empty");
    }
    if (!input.image || input.image.byteLength === 0) {
      throw new AiServiceError("AI_PROVIDER_ERROR", "AI vision requires non-empty image bytes");
    }
    const wantsJson = Boolean(input.json || input.jsonSchema);
    const systemPrompt = this.composeSystemPrompt(input.system, wantsJson, input.jsonSchema);
    const routing = this.repo.getRoutingConfig();

    const { result, target, failoverFrom } = await this.executeWithFailover(
      {
        method: "vision",
        requiresVision: true,
        tier: input.tier,
        providerId: input.providerId,
        runId: input.runId,
        scriptId: input.scriptId,
        hasImage: true,
        imageBytes: input.image.byteLength,
        promptPreview: prompt,
        signal: input.signal,
      },
      async (candidate) => {
        const res = await callOpenAiCompatibleChat({
          provider: this.toChatTarget(candidate),
          systemPrompt,
          userPrompt: prompt,
          image: { bytes: input.image, mimeType: input.mimeType },
          jsonMode: wantsJson,
          reasoning: input.reasoning,
          temperature: input.temperature,
          maxTokens: this.resolveEffectiveMaxTokens(input.maxTokens, candidate, input.reasoning),
          timeoutMs: input.timeoutMs ?? candidate.timeoutMs ?? routing.defaultTimeoutMs,
          signal: input.signal,
          fetchImpl: this.fetchImpl,
        });
        const cleanedText = stripReasoningBlocks(res.text);
        let parsedJson: T | undefined;
        if (wantsJson) {
          try {
            parsedJson = extractJsonFromModelOutput<T>(res.text);
          } catch (parseErr) {
            throw new AiServiceError(
              "AI_INVALID_RESPONSE",
              parseErr instanceof Error ? parseErr.message : String(parseErr),
              { failover: true },
            );
          }
          if (input.jsonSchema) {
            const schemaErr = validateJsonAgainstSchema(parsedJson, input.jsonSchema);
            if (schemaErr) {
              throw new AiServiceError(
                "AI_INVALID_RESPONSE",
                `AI JSON output failed schema validation: ${schemaErr}`,
                { failover: true },
              );
            }
          }
        }
        return {
          payload: {
            text: cleanedText,
            ...(wantsJson ? { json: parsedJson } : {}),
            ...(res.reasoning ? { reasoning: res.reasoning } : {}),
            model: res.model,
            durationMs: res.durationMs,
            ...(res.usage ? { usage: res.usage } : {}),
          },
          model: res.model,
          usage: res.usage,
          durationMs: res.durationMs,
        };
      },
    );

    return {
      ...result,
      providerId: target.providerId,
      providerName: target.providerName,
      ...(failoverFrom.length > 0 ? { failoverFrom } : {}),
    };
  }

  async locate(input: AiLocateInput): Promise<AiLocateOutput> {
    const targetDesc = String(input.target ?? "").trim();
    if (!targetDesc) {
      throw new AiServiceError(
        "AI_PROVIDER_ERROR",
        "AI locate target description must not be empty",
      );
    }
    if (!input.image || input.image.byteLength === 0) {
      throw new AiServiceError(
        "AI_PROVIDER_ERROR",
        "AI locate requires non-empty screenshot bytes",
      );
    }
    const routing = this.repo.getRoutingConfig();
    const effectiveScreenSize = input.screenSize ?? extractImageDimensions(input.image);
    const userPrompt = input.hint?.trim()
      ? [
          "Locate the target UI element described inside <target> using the screenshot.",
          `<target>${targetDesc}</target>`,
          `<hint>${input.hint.trim()}</hint>`,
        ].join("\n")
      : [
          "Locate the target UI element described inside <target> using the screenshot.",
          `<target>${targetDesc}</target>`,
        ].join("\n");

    const { result, target, failoverFrom } = await this.executeWithFailover(
      {
        method: "locate",
        requiresVision: true,
        tier: input.tier,
        providerId: input.providerId,
        runId: input.runId,
        scriptId: input.scriptId,
        hasImage: true,
        imageBytes: input.image.byteLength,
        promptPreview: targetDesc,
        signal: input.signal,
      },
      async (candidate) => {
        const locateReasoning =
          input.reasoning ?? (candidate.reasoningMode === "auto" ? "off" : undefined);
        const res = await callOpenAiCompatibleChat({
          provider: this.toChatTarget(candidate),
          systemPrompt: LOCATE_SYSTEM_PROMPT,
          userPrompt,
          image: { bytes: input.image, mimeType: input.mimeType },
          jsonMode: true,
          reasoning: locateReasoning,
          temperature: 0,
          maxTokens: this.resolveEffectiveMaxTokens(undefined, candidate, locateReasoning, 512),
          timeoutMs: input.timeoutMs ?? candidate.timeoutMs ?? routing.defaultTimeoutMs,
          signal: input.signal,
          fetchImpl: this.fetchImpl,
        });
        let located: ReturnType<typeof parseLocateResult>;
        try {
          located = parseLocateResult(res.text, effectiveScreenSize, input.minConfidence ?? 0.5);
        } catch (parseErr) {
          throw new AiServiceError(
            "AI_INVALID_RESPONSE",
            parseErr instanceof Error ? parseErr.message : String(parseErr),
            { failover: true },
          );
        }
        return {
          payload: {
            ...located,
            ...(res.reasoning ? { reasoning: res.reasoning } : {}),
            model: res.model,
            durationMs: res.durationMs,
            ...(res.usage ? { usage: res.usage } : {}),
          },
          model: res.model,
          usage: res.usage,
          durationMs: res.durationMs,
        };
      },
    );

    return {
      ...result,
      providerId: target.providerId,
      providerName: target.providerName,
      ...(failoverFrom.length > 0 ? { failoverFrom } : {}),
    };
  }

  async testProviderConfig(
    input: {
      name?: string;
      baseUrl: string;
      apiKey?: string;
      model: string;
      modelEntryId?: string;
      supportsVision?: boolean;
      reasoningMode?: AiReasoningMode;
      timeoutMs?: number;
    },
    options?: { skipVision?: boolean; probeVision?: boolean; signal?: AbortSignal },
  ): Promise<AiProviderTestResult> {
    const ephemeralTarget = {
      name: input.name?.trim() || input.model,
      baseUrl: input.baseUrl,
      apiKey: input.apiKey ?? "",
      model: input.model,
      reasoningMode: input.reasoningMode ?? ("auto" as AiReasoningMode),
      timeoutMs: input.timeoutMs ?? 30_000,
    };

    const startedAt = Date.now();
    try {
      const textRes = await callOpenAiCompatibleChat({
        provider: ephemeralTarget,
        systemPrompt: "Reply with OK only.",
        userPrompt: "ping",
        temperature: 0,
        maxTokens: ephemeralTarget.reasoningMode === "thinking" ? 512 : 32,
        timeoutMs: Math.min(ephemeralTarget.timeoutMs, 20_000),
        signal: options?.signal,
        fetchImpl: this.fetchImpl,
      });

      let visionTested = false;
      let visionOk: boolean | undefined;
      const shouldProbeVision =
        !options?.skipVision && (options?.probeVision || input.supportsVision);
      if (shouldProbeVision) {
        visionTested = true;
        try {
          await callOpenAiCompatibleChat({
            provider: ephemeralTarget,
            systemPrompt: "Reply briefly with OK.",
            userPrompt: "Confirm you can see this test image.",
            image: { bytes: TINY_TEST_PNG, mimeType: "image/png" },
            temperature: 0,
            maxTokens: ephemeralTarget.reasoningMode === "thinking" ? 512 : 32,
            timeoutMs: Math.min(ephemeralTarget.timeoutMs, 20_000),
            signal: options?.signal,
            fetchImpl: this.fetchImpl,
          });
          visionOk = true;
        } catch (vErr) {
          visionOk = false;
          // 自动能力探测模式（probeVision）：文本连通即视为可用，由前端根据 visionOk=false 自动回填“不支持识图”
          if (!options?.probeVision) {
            const vMsg = vErr instanceof Error ? vErr.message : String(vErr);
            return {
              ok: false,
              latencyMs: Math.max(0, Date.now() - startedAt),
              model: textRes.model,
              ...(input.modelEntryId ? { modelEntryId: input.modelEntryId } : {}),
              reply: stripReasoningBlocks(textRes.text).slice(0, 120),
              visionTested: true,
              visionOk: false,
              error: `Text OK, but vision check failed: ${vMsg}`,
            };
          }
        }
      }

      return {
        ok: true,
        latencyMs: Math.max(0, Date.now() - startedAt),
        model: textRes.model,
        ...(input.modelEntryId ? { modelEntryId: input.modelEntryId } : {}),
        reply: stripReasoningBlocks(textRes.text).slice(0, 120),
        ...(visionTested ? { visionTested, visionOk } : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        latencyMs: Math.max(0, Date.now() - startedAt),
        model: ephemeralTarget.model,
        ...(input.modelEntryId ? { modelEntryId: input.modelEntryId } : {}),
        error: msg,
      };
    }
  }

  async testProvider(
    providerId: string,
    options?: { modelId?: string; skipVision?: boolean; signal?: AbortSignal },
  ): Promise<AiProviderTestResult> {
    const provider = this.repo.getById(providerId);
    if (!provider) {
      throw new AiServiceError("AI_NOT_CONFIGURED", `AI provider '${providerId}' not found`);
    }
    const targetModel = options?.modelId
      ? provider.models.find((m) => m.id === options.modelId || m.model === options.modelId)
      : (provider.models.find((m) => m.enabled) ?? provider.models[0]);
    if (!targetModel) {
      throw new AiServiceError(
        "AI_NOT_CONFIGURED",
        options?.modelId
          ? `Model '${options.modelId}' not found under AI provider '${provider.name}'`
          : `AI provider '${provider.name}' has no models configured`,
      );
    }

    const result = await this.testProviderConfig(
      {
        name: `${provider.name} / ${targetModel.label ?? targetModel.model}`,
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        model: targetModel.model,
        modelEntryId: targetModel.id,
        supportsVision: targetModel.supportsVision,
        reasoningMode: targetModel.reasoningMode,
        timeoutMs: provider.timeoutMs,
      },
      options,
    );

    if (result.ok) {
      this.repo.updateModelTestStatus(providerId, targetModel.id, true);
    } else {
      const persistedErr =
        result.visionTested && result.visionOk === false && result.error
          ? result.error.replace(/^Text OK, but vision check failed:\s*/i, "Vision check failed: ")
          : result.error;
      this.repo.updateModelTestStatus(providerId, targetModel.id, false, persistedErr);
    }
    return result;
  }
}
