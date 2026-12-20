import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SDK_DTS = `declare module "@pilot/script-sdk" {
  export type ScriptPermission =
    | "device.read"
    | "device.input"
    | "device.shell"
    | "ocr.read"
    | "kv.rw"
    | "notify.send"
    | "http.outbound"
    | "env.read"
    | "env.status"
    | "env.write"
    | "ai.invoke"
    | "ssh.exec";

  export const ALL_SCRIPT_PERMISSIONS: readonly ScriptPermission[];

  export interface ScriptParamPropertySchema {
    type: "string" | "number" | "integer" | "boolean" | "array" | "object";
    title?: string;
    description?: string;
    placeholder?: string;
    default?: unknown;
    enum?: readonly unknown[];
    minimum?: number;
    maximum?: number;
    minLength?: number;
    maxLength?: number;
    items?: ScriptParamPropertySchema;
  }

  export interface ScriptParamsSchema {
    type: "object";
    properties: Record<string, ScriptParamPropertySchema>;
    required?: readonly string[];
    additionalProperties?: boolean;
  }

  export type ScriptTriggerMode = "standard" | "cooldown";
  export type ScriptPlatform = "android" | "ios" | "headless";
  export type ScriptTargetKind = "device" | "headless";

  export interface ScriptTaskKindOption {
    id: string;
    label: string;
  }

  export interface ScriptTargetApp {
    id: string;
    name: string;
    androidPkg?: string;
    iosBundleId?: string;
  }

  export interface ScriptEntryDescriptor {
    id: string;
    name: string;
    exportName?: string;
    description?: string;
    triggerMode?: ScriptTriggerMode;
    platforms?: ScriptPlatform[];
    taskKinds?: ScriptTaskKindOption[];
    defaultEnabled?: boolean;
    defaultInQueue?: boolean;
    params?: ScriptParamsSchema;
    envAllowlist?: string[];
  }

  export interface ScriptRunRecoveryHint {
    scriptId?: string;
    entryId?: string;
    deviceId?: string;
    retryAfterRecovery?: boolean;
    params?: Record<string, unknown>;
  }

  export interface ScriptRunOutcome {
    /** Terminal run status. For hard failures, \`throw\` directly so the platform marks the run failed and emits \`run.failed\` instead of returning \`skipped\` / \`summary\`. */
    status?: "done" | "waiting" | "claimed" | "blocked" | "skipped";
    nextRunAt?: number;
    nextRunAfterSec?: number;
    /** Optional short reason (fallback display when \`summary\` is omitted). */
    reason?: string;
    /**
     * One-line human-readable conclusion (recommended <= 80 chars), shown across Run History, Run Review, Schedule cooldown notes, and \`run.finished\` (\`info\`) pushes.
     * If no notification rule matches \`run.finished\`, it is recorded without sending a push — \`throw\` for hard failure alerts.
     */
    summary?: string;
    data?: Record<string, unknown>;
    /** Machine-readable metrics merged with \`ctx.run.setOutput\` (64 KB cap) for \`{{output.xxx}}\` templates and webhooks. */
    output?: Record<string, unknown>;
    recovery?: ScriptRunRecoveryHint;
  }

  export interface ScriptManifest {
    id: string;
    name: string;
    version: string;
    entry: string;
    permissions: ScriptPermission[];
    minPilotVersion?: string;
    params?: ScriptParamsSchema;
    author?: string;
    authorUrl?: string;
    repository?: string;
    description?: string;
    icon?: string;
    timeoutMs?: number;
    targetApp?: ScriptTargetApp;
    tags?: string[];
    triggerMode?: ScriptTriggerMode;
    defaultInQueue?: boolean;
    platforms?: ScriptPlatform[];
    taskKinds?: ScriptTaskKindOption[];
    entries?: ScriptEntryDescriptor[];
    envAllowlist?: string[];
  }

  export type Bounds = readonly [left: number, top: number, right: number, bottom: number];
  export type NormalizedRegion = readonly [x1: number, y1: number, x2: number, y2: number];
  export type NodeSource = "ui" | "ocr" | "mixed";

  export interface ScreenNode {
    text: string;
    bounds: Bounds;
    source: NodeSource;
    score: number;
    center: { x: number; y: number };
    resourceId?: string;
    className?: string;
    contentDesc?: string;
    clickable?: boolean;
  }

  export interface ScreenSnapshot {
    width: number;
    height: number;
    packageName: string;
    nodes: ScreenNode[];
    source: NodeSource;
    capturedAt: number;
    unpositionedText?: string[];
  }

  export interface NodeMatcher {
    text?: string | RegExp;
    textContains?: string;
    resourceId?: string;
    className?: string;
    contentDesc?: string | RegExp;
    source?: NodeSource;
    clickable?: boolean;
    region?: NormalizedRegion;
  }

  export interface ShellResult {
    exitCode: number;
    stdout: string;
    stderr: string;
  }

  export interface DeviceInfo {
    deviceId: string;
    platform: ScriptPlatform;
    name?: string;
    width: number;
    height: number;
  }

  export interface DeviceAppApi {
    start(packageName: string, url?: string): Promise<void>;
    stop(packageName: string): Promise<void>;
    openUrl(url: string, packageName?: string): Promise<void>;
    waitFor(packageName: string | RegExp, timeoutMs?: number): Promise<boolean>;
  }

  export interface DeviceClipboardApi {
    get(): Promise<string>;
    set(text: string): Promise<void>;
  }

  export type DeviceKey = "return" | "enter" | "back" | "home" | "tab" | "delete" | "space";
  export type ScrollDirection = "up" | "down" | "left" | "right";

  export interface InputTextOptions {
    clear?: boolean;
  }

  export interface DeviceApi {
    click(x: number, y: number): Promise<void>;
    longClick(x: number, y: number, durationMs?: number): Promise<void>;
    doubleClick(x: number, y: number, intervalMs?: number): Promise<void>;
    swipe(
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      durationSec?: number,
      mode?: "drag" | "fling",
    ): Promise<void>;
    swipePoints(
      points: ReadonlyArray<readonly [number, number]>,
      durationSec?: number,
      mode?: "drag" | "fling",
    ): Promise<void>;
    scroll(direction: ScrollDirection, distance?: number, mode?: "drag" | "fling"): Promise<void>;
    back(): Promise<void>;
    home(): Promise<void>;
    pressKey(key: DeviceKey): Promise<void>;
    readonly app: DeviceAppApi;
    readonly clipboard: DeviceClipboardApi;
    inputText(text: string, options?: InputTextOptions): Promise<void>;
    clearText(): Promise<void>;
    shell(command: string): Promise<ShellResult>;
    info(): Promise<DeviceInfo>;
    size(): Promise<{ width: number; height: number }>;
    currentApp(): Promise<string>;
    screenshot(): Promise<Uint8Array>;
  }

  export type ScreenSource = "auto" | "tree" | "ocr" | "full";

  export interface ScreenReadOptions {
    source?: ScreenSource;
    minScore?: number;
    region?: NormalizedRegion;
  }

  export interface ScreenWaitOptions extends ScreenReadOptions {
    timeoutMs?: number;
    intervalMs?: number;
  }

  export interface ScrollUntilOptions extends ScreenReadOptions {
    direction?: ScrollDirection;
    maxSwipes?: number;
    distance?: number;
    settleMs?: number;
    mode?: "drag" | "fling";
  }

  export type ImageMatchMode = "auto" | "pixel" | "mask" | "edge";

  export interface ImageMatchOptions {
    threshold?: number;
    region?: NormalizedRegion;
    mode?: ImageMatchMode;
    templateBaseWidth?: number;
    scales?: number[];
    grayscale?: boolean;
    maxResults?: number;
  }

  export interface ImageMatchWaitOptions extends ImageMatchOptions {
    timeoutMs?: number;
    intervalMs?: number;
  }

  export interface ImageMatchResult {
    bounds: Bounds;
    center: { x: number; y: number };
    score: number;
    scale: number;
    mode: Exclude<ImageMatchMode, "auto">;
  }

  export interface ScreenApi {
    read(options?: ScreenReadOptions): Promise<ScreenSnapshot>;
    find(matcher: NodeMatcher, options?: ScreenReadOptions): Promise<ScreenNode | null>;
    findAll(matcher: NodeMatcher, options?: ScreenReadOptions): Promise<ScreenNode[]>;
    click(matcher: NodeMatcher, options?: ScreenReadOptions): Promise<ScreenNode | null>;
    waitFor(matcher: NodeMatcher, options?: ScreenWaitOptions): Promise<ScreenNode | null>;
    waitAndClick(matcher: NodeMatcher, options?: ScreenWaitOptions): Promise<ScreenNode | null>;
    waitGone(matcher: NodeMatcher, options?: ScreenWaitOptions): Promise<boolean>;
    waitAny<K extends string>(
      matchers: Record<K, NodeMatcher>,
      options?: ScreenWaitOptions,
    ): Promise<{ key: K; node: ScreenNode } | null>;
    scrollUntil(matcher: NodeMatcher, options?: ScrollUntilOptions): Promise<ScreenNode | null>;
    findImage(
      template: string | Uint8Array,
      options?: ImageMatchOptions,
    ): Promise<ImageMatchResult | null>;
    findAllImages(
      template: string | Uint8Array,
      options?: ImageMatchOptions,
    ): Promise<ImageMatchResult[]>;
    waitImage(
      template: string | Uint8Array,
      options?: ImageMatchWaitOptions,
    ): Promise<ImageMatchResult | null>;
    hierarchy(): Promise<string>;
  }

  export interface ScriptLogApi {
    debug(message: string, meta?: Record<string, unknown>): void;
    info(message: string, meta?: Record<string, unknown>): void;
    warn(message: string, meta?: Record<string, unknown>): void;
    error(message: string, meta?: Record<string, unknown>): void;
    act(action: string, reason?: string, meta?: Record<string, unknown>): void;
    decide(decision: string, reason?: string, meta?: Record<string, unknown>): void;
    step<T>(title: string, fn: () => Promise<T> | T, meta?: Record<string, unknown>): Promise<T>;
    child(bindings: Record<string, unknown>): ScriptLogApi;
    redact(secret: string): void;
  }

  export interface ScriptStoreSetOptions {
    ttlSec?: number;
  }

  export interface ScriptStoreApi {
    get<T = unknown>(key: string): Promise<T | undefined>;
    set<T = unknown>(key: string, value: T, options?: ScriptStoreSetOptions): Promise<void>;
    delete(key: string): Promise<boolean>;
    list(prefix?: string): Promise<Record<string, unknown>>;
  }

  export interface NotifyMessage {
    title?: string;
    body: string;
    level?: "info" | "warn" | "error";
    actionUrl?: string;
  }

  export type ApprovalActionStyle = "primary" | "danger" | "default";

  export type ApprovalFieldType =
    | "text"
    | "password"
    | "textarea"
    | "number"
    | "boolean"
    | "select"
    | "multiselect";

  export interface ApprovalFieldOption {
    value: string;
    label: string;
  }

  export interface ApprovalFieldSpec {
    id: string;
    label: string;
    type: ApprovalFieldType;
    description?: string;
    placeholder?: string;
    required?: boolean;
    default?: string | number | boolean | readonly string[];
    options?: readonly ApprovalFieldOption[];
  }

  export interface ApprovalActionOption {
    id: string;
    label: string;
    style?: ApprovalActionStyle;
    confirm?: boolean;
    skipValidation?: boolean;
  }

  export type ApprovalAttachmentMimeType =
    | "image/png"
    | "image/jpeg"
    | "image/webp"
    | "image/gif";

  export interface ApprovalArtifactAttachmentInput {
    artifactId: string;
    kind?: "image" | "file";
    caption?: string;
    redactOnResolve?: boolean;
  }

  export interface ApprovalInlineAttachmentInput {
    data: Uint8Array | string;
    mimeType?: ApprovalAttachmentMimeType | string;
    kind?: "image" | "file";
    name?: string;
    caption?: string;
    redactOnResolve?: boolean;
  }

  export interface ApprovalQrCodeAttachmentInput {
    qrText: string;
    caption?: string;
    redactOnResolve?: boolean;
  }

  export interface ApprovalUrlAttachmentInput {
    url: string;
    kind?: "image" | "file";
    name?: string;
    caption?: string;
    redactOnResolve?: boolean;
  }

  export type ApprovalAttachmentInput =
    | ApprovalArtifactAttachmentInput
    | ApprovalInlineAttachmentInput
    | ApprovalQrCodeAttachmentInput
    | ApprovalUrlAttachmentInput;

  export interface ApprovalWaitRequest {
    title: string;
    body: string;
    level?: "info" | "warn" | "error";
    actions: readonly ApprovalActionOption[];
    fields?: readonly ApprovalFieldSpec[];
    attachments?: readonly ApprovalAttachmentInput[];
    timeoutMs?: number;
  }

  export interface ApprovalWaitResult {
    approvalId: string;
    status: "resolved" | "timeout" | "cancelled";
    action?: string;
    values?: Record<string, unknown>;
    note?: string;
    resolvedBy?: string;
    waitedMs: number;
  }

  export interface ApprovalCallbackContext {
    readonly approvalId: string;
    readonly action: string;
    readonly values?: Readonly<Record<string, unknown>>;
    readonly payload?: Readonly<Record<string, unknown>>;
    readonly resolvedBy?: string;
    readonly sourceRunId?: string;
    readonly selfCallback?: boolean;
  }

  export interface ApprovalRunScriptSpec {
    scriptId?: string;
    entryId?: string;
    targetKind?: ScriptTargetKind;
    targetId?: string;
    params?: Record<string, unknown>;
  }

  export interface ApprovalAsyncActionOption extends ApprovalActionOption {
    callback?: boolean;
    runScript?: ApprovalRunScriptSpec;
  }

  export interface ApprovalAsyncRequest {
    title: string;
    body: string;
    level?: "info" | "warn" | "error";
    actions: readonly ApprovalAsyncActionOption[];
    fields?: readonly ApprovalFieldSpec[];
    attachments?: readonly ApprovalAttachmentInput[];
    payload?: Record<string, unknown>;
    ttlMs?: number;
  }

  export interface ApprovalAsyncReceipt {
    approvalId: string;
    expiresAt: number;
  }

  export interface NotifyApi {
    /**
     * Sends a real-time business alert (\`script.notify\`, requires \`notify.send\`).
     * - Use for partial failures or actionable mid-run warnings (then return \`{ summary }\` normally).
     * - Avoid double alerts: for hard failures, \`throw\` directly to trigger \`run.failed\` — do not call \`send()\` and rethrow.
     * - Delivery: real-time events are not automatically retried and honor rules, quiet hours, cooldown, and deduplication (only \`ctx.interact.*\` approvals bypass rules by default).
     */
    send(message: string | NotifyMessage): Promise<void>;
  }

  export interface ScriptInteractApi {
    waitForApproval(request: ApprovalWaitRequest): Promise<ApprovalWaitResult>;
    requestApproval(request: ApprovalAsyncRequest): Promise<ApprovalAsyncReceipt>;
  }

  export type HttpImpersonateProfile = "chrome" | "firefox" | "okhttp" | "ios18";

  export interface HttpRequestOptions {
    method?: string;
    headers?: Record<string, string>;
    body?: string | Uint8Array;
    timeoutMs?: number;
    responseType?: "text" | "bytes";
    retries?: number;
    retryDelayMs?: number;
    followRedirects?: boolean;
    proxy?: string | false;
    impersonate?: HttpImpersonateProfile | false;
  }

  export interface HttpMultipartPart {
    name: string;
    value: string | Uint8Array;
    filename?: string;
    contentType?: string;
  }

  export interface HttpResponse {
    status: number;
    ok: boolean;
    headers: Record<string, string>;
    text: string;
    setCookies?: string[];
    bytes?: Uint8Array;
    finalUrl?: string;
  }

  export interface HttpSessionOptions {
    headers?: Record<string, string>;
    cookies?: string | Record<string, string>;
    baseUrl?: string;
    timeoutMs?: number;
    retries?: number;
    retryDelayMs?: number;
    proxy?: string | false;
    impersonate?: HttpImpersonateProfile | false;
  }

  export interface HttpSessionApi {
    fetch(url: string, options?: HttpRequestOptions): Promise<HttpResponse>;
    getJson<T = unknown>(
      url: string,
      options?: Omit<HttpRequestOptions, "method" | "body">,
    ): Promise<T>;
    postJson<T = unknown>(
      url: string,
      body: unknown,
      options?: Omit<HttpRequestOptions, "method" | "body">,
    ): Promise<T>;
    postForm(
      url: string,
      fields: Record<string, string | number | boolean>,
      options?: Omit<HttpRequestOptions, "method" | "body">,
    ): Promise<HttpResponse>;
    postMultipart(
      url: string,
      parts: readonly HttpMultipartPart[],
      options?: Omit<HttpRequestOptions, "method" | "body">,
    ): Promise<HttpResponse>;
    getCookies(url?: string): Record<string, string>;
    getCookieHeader(url?: string): string;
    setCookie(url: string, cookie: string): void;
    clearCookies(): void;
  }

  export interface HttpApi {
    fetch(url: string, options?: HttpRequestOptions): Promise<HttpResponse>;
    getJson<T = unknown>(
      url: string,
      options?: Omit<HttpRequestOptions, "method" | "body">,
    ): Promise<T>;
    postJson<T = unknown>(
      url: string,
      body: unknown,
      options?: Omit<HttpRequestOptions, "method" | "body">,
    ): Promise<T>;
    postForm(
      url: string,
      fields: Record<string, string | number | boolean>,
      options?: Omit<HttpRequestOptions, "method" | "body">,
    ): Promise<HttpResponse>;
    postMultipart(
      url: string,
      parts: readonly HttpMultipartPart[],
      options?: Omit<HttpRequestOptions, "method" | "body">,
    ): Promise<HttpResponse>;
    createSession(options?: HttpSessionOptions): HttpSessionApi;
  }

  export type CryptoHashAlgorithm = "md5" | "sha1" | "sha256" | "sha512";
  export type CryptoEncoding = "hex" | "base64";
  export type AesAlgorithm =
    | "aes-128-cbc"
    | "aes-256-cbc"
    | "aes-128-ecb"
    | "aes-256-ecb"
    | "aes-128-gcm"
    | "aes-256-gcm";

  export interface AesEncryptOptions {
    algorithm?: AesAlgorithm;
    iv?: string | Uint8Array;
    outputEncoding?: CryptoEncoding;
  }

  export interface AesEncryptResult {
    ciphertext: string;
    iv?: string;
    authTag?: string;
  }

  export interface AesDecryptOptions {
    algorithm?: AesAlgorithm;
    iv?: string | Uint8Array;
    authTag?: string | Uint8Array;
    inputEncoding?: CryptoEncoding;
  }

  export interface RsaEncryptOptions {
    padding?: "pkcs1" | "oaep";
    oaepHash?: "sha1" | "sha256";
    outputEncoding?: CryptoEncoding;
  }

  export interface ScriptCryptoApi {
    md5(data: string | Uint8Array, encoding?: CryptoEncoding): string;
    sha1(data: string | Uint8Array, encoding?: CryptoEncoding): string;
    sha256(data: string | Uint8Array, encoding?: CryptoEncoding): string;
    sha512(data: string | Uint8Array, encoding?: CryptoEncoding): string;
    hmac(
      algorithm: CryptoHashAlgorithm,
      key: string | Uint8Array,
      data: string | Uint8Array,
      encoding?: CryptoEncoding,
    ): string;
    aesEncrypt(
      plaintext: string | Uint8Array,
      key: string | Uint8Array,
      options?: AesEncryptOptions,
    ): AesEncryptResult;
    aesDecrypt(
      ciphertext: string,
      key: string | Uint8Array,
      options?: AesDecryptOptions,
    ): string;
    rsaEncrypt(
      plaintext: string | Uint8Array,
      publicKeyPem: string,
      options?: RsaEncryptOptions,
    ): string;
    randomUUID(): string;
    randomBytes(size: number, encoding?: CryptoEncoding): string;
  }

  export interface ScriptArtifactInfo {
    readonly artifactId: string;
    readonly name: string;
    readonly mimeType: string;
    readonly sizeBytes: number;
  }

  export interface ScriptRunInfo {
    readonly runId: string;
    readonly entryId?: string;
    readonly dryRun: boolean;
    readonly startedAt: number;
    readonly targetKind: ScriptTargetKind;
    readonly targetId: string;
    readonly pilotVersion: string;
    setOutput(data: Record<string, unknown>): void;
    saveArtifact(
      name: string,
      content: Uint8Array | string,
      mimeType?: string,
    ): Promise<ScriptArtifactInfo>;
  }

  export interface HumanInterventionOptions {
    title?: string;
    timeoutMs?: number;
    notify?: boolean;
  }

  export interface HumanInterventionResult {
    resumed: boolean;
    action: "continue" | "abort" | "timeout";
    note?: string;
    waitedMs: number;
  }

  export type ScriptEnvStatus = "active" | "expired" | "invalid";

  export interface ScriptEnvEntry {
    readonly id: string;
    readonly name: string;
    readonly value: string;
    readonly remark?: string;
    readonly status: ScriptEnvStatus;
  }

  export interface ScriptEnvWriteOptions {
    id?: string;
    remark?: string;
    tags?: string[];
    enabled?: boolean;
  }

  export interface ScriptEnvApi {
    get(name: string): Promise<string | undefined>;
    list(name: string): Promise<ScriptEnvEntry[]>;
    markStatus(id: string, status: ScriptEnvStatus, message?: string): Promise<void>;
    set(name: string, value: string, options?: ScriptEnvWriteOptions): Promise<ScriptEnvEntry>;
  }

  export type ScriptAiTier = "fast" | "balanced" | "strong";

  export type ScriptAiReasoningEffort = "off" | "low" | "medium" | "high";

  export interface ScriptAiCapabilities {
    readonly text: boolean;
    readonly vision: boolean;
    readonly remainingCalls: number;
    readonly maxCallsPerRun: number;
    readonly tiers: readonly ScriptAiTier[];
  }

  export interface ScriptAiUsage {
    readonly promptTokens?: number;
    readonly completionTokens?: number;
    readonly totalTokens?: number;
  }

  export interface ScriptAiAskOptions {
    system?: string;
    json?: boolean;
    jsonSchema?: Record<string, unknown>;
    tier?: ScriptAiTier;
    reasoning?: ScriptAiReasoningEffort;
    temperature?: number;
    maxTokens?: number;
    timeoutMs?: number;
  }

  export interface ScriptAiVisionOptions extends ScriptAiAskOptions {
    image?: Uint8Array;
    mimeType?: string;
  }

  export interface ScriptAiLocateOptions {
    hint?: string;
    minConfidence?: number;
    tier?: ScriptAiTier;
    reasoning?: ScriptAiReasoningEffort;
    timeoutMs?: number;
    image?: Uint8Array;
    mimeType?: string;
  }

  export interface ScriptAiResult<T = unknown> {
    readonly text: string;
    readonly json?: T;
    readonly reasoning?: string;
    readonly model: string;
    readonly providerName: string;
    readonly durationMs: number;
    readonly usage?: ScriptAiUsage;
    readonly failoverFrom?: readonly string[];
  }

  export interface ScriptAiLocateResult {
    readonly found: boolean;
    readonly x?: number;
    readonly y?: number;
    readonly normalizedX?: number;
    readonly normalizedY?: number;
    readonly confidence: number;
    readonly reason?: string;
    readonly reasoning?: string;
    readonly model: string;
    readonly providerName: string;
    readonly durationMs: number;
    readonly usage?: ScriptAiUsage;
    readonly failoverFrom?: readonly string[];
  }

  export interface ScriptAiApi {
    capabilities(): Promise<ScriptAiCapabilities>;
    ask<T = unknown>(prompt: string, options?: ScriptAiAskOptions): Promise<ScriptAiResult<T>>;
    vision<T = unknown>(
      prompt: string,
      options?: ScriptAiVisionOptions,
    ): Promise<ScriptAiResult<T>>;
    locate(target: string, options?: ScriptAiLocateOptions): Promise<ScriptAiLocateResult>;
  }

  export interface SshExecOptions {
    timeoutMs?: number;
    cwd?: string;
    env?: Record<string, string>;
    maxOutputBytes?: number;
  }

  export interface SshExecResult {
    readonly exitCode: number | null;
    readonly signal?: string;
    readonly stdout: string;
    readonly stderr: string;
    readonly truncated: boolean;
    readonly durationMs: number;
    readonly dryRun?: boolean;
  }

  export interface ScriptSshApi {
    exec(target: string, command: string, options?: SshExecOptions): Promise<SshExecResult>;
  }

  export interface BaseScriptContext<
    TParams extends Record<string, unknown> = Record<string, unknown>,
  > {
    sleep(ms: number): Promise<void>;
    sleepRandom(minMs: number, maxMs: number): Promise<void>;
    readonly signal: AbortSignal;
    readonly run: ScriptRunInfo;
    readonly log: ScriptLogApi;
    readonly store: ScriptStoreApi;
    readonly env: ScriptEnvApi;
    readonly notify: NotifyApi;
    readonly interact: ScriptInteractApi;
    readonly http: HttpApi;
    readonly crypto: ScriptCryptoApi;
    readonly ai: ScriptAiApi;
    readonly ssh: ScriptSshApi;
    readonly approval?: ApprovalCallbackContext;
    readonly params: Readonly<TParams>;
  }

  export interface HeadlessScriptContext<
    TParams extends Record<string, unknown> = Record<string, unknown>,
  > extends BaseScriptContext<TParams> {}

  export interface DeviceScriptContext<
    TParams extends Record<string, unknown> = Record<string, unknown>,
  > extends BaseScriptContext<TParams> {
    readonly device: DeviceApi;
    readonly screen: ScreenApi;
    waitForHuman(
      message: string,
      options?: HumanInterventionOptions,
    ): Promise<HumanInterventionResult>;
  }

  export interface ScriptContext<TParams extends Record<string, unknown> = Record<string, unknown>> {
    readonly device: DeviceApi;
    readonly screen: ScreenApi;
    sleep(ms: number): Promise<void>;
    sleepRandom(minMs: number, maxMs: number): Promise<void>;
    waitForHuman(
      message: string,
      options?: HumanInterventionOptions,
    ): Promise<HumanInterventionResult>;
    readonly signal: AbortSignal;
    readonly run: ScriptRunInfo;
    readonly log: ScriptLogApi;
    readonly store: ScriptStoreApi;
    readonly env: ScriptEnvApi;
    readonly notify: NotifyApi;
    readonly interact: ScriptInteractApi;
    readonly http: HttpApi;
    readonly crypto: ScriptCryptoApi;
    readonly ai: ScriptAiApi;
    readonly ssh: ScriptSshApi;
    readonly approval?: ApprovalCallbackContext;
    readonly params: Readonly<TParams>;
  }

  export interface HeadlessScriptDefinition<
    TParams extends Record<string, unknown> = Record<string, unknown>,
    TResult = unknown,
  > {
    meta?: Partial<Omit<ScriptManifest, "entry" | "platforms">> & {
      platforms?: readonly ["headless"];
    };
    run(ctx: HeadlessScriptContext<TParams>): Promise<TResult> | TResult;
    onApproval?(
      ctx: HeadlessScriptContext<TParams>,
      approval: ApprovalCallbackContext,
    ): Promise<TResult> | TResult;
  }

  export interface DeviceScriptDefinition<
    TParams extends Record<string, unknown> = Record<string, unknown>,
    TResult = unknown,
  > {
    meta?: Partial<Omit<ScriptManifest, "entry">>;
    run(ctx: DeviceScriptContext<TParams>): Promise<TResult> | TResult;
    onApproval?(
      ctx: DeviceScriptContext<TParams>,
      approval: ApprovalCallbackContext,
    ): Promise<TResult> | TResult;
  }

  export interface ScriptDefinition<
    TParams extends Record<string, unknown> = Record<string, unknown>,
    TResult = unknown,
  > {
    meta?: Partial<Omit<ScriptManifest, "entry">>;
    run(ctx: ScriptContext<TParams>): Promise<TResult> | TResult;
    onApproval?(
      ctx: ScriptContext<TParams>,
      approval: ApprovalCallbackContext,
    ): Promise<TResult> | TResult;
  }

  export function defineHeadlessScript<
    TParams extends Record<string, unknown> = Record<string, unknown>,
    TResult = unknown,
  >(
    definition: HeadlessScriptDefinition<TParams, TResult>,
  ): HeadlessScriptDefinition<TParams, TResult>;

  export function defineDeviceScript<
    TParams extends Record<string, unknown> = Record<string, unknown>,
    TResult = unknown,
  >(
    definition: DeviceScriptDefinition<TParams, TResult>,
  ): DeviceScriptDefinition<TParams, TResult>;

  export function defineScript<
    TParams extends Record<string, unknown> = Record<string, unknown>,
    TResult = unknown,
  >(
    definition: Omit<HeadlessScriptDefinition<TParams, TResult>, "meta"> & {
      meta: Partial<Omit<ScriptManifest, "entry" | "platforms">> & {
        platforms: readonly ["headless"];
      };
    },
  ): HeadlessScriptDefinition<TParams, TResult>;
  export function defineScript<
    TParams extends Record<string, unknown> = Record<string, unknown>,
    TResult = unknown,
  >(definition: ScriptDefinition<TParams, TResult>): ScriptDefinition<TParams, TResult>;

  export function isPointInNormalizedRegion(
    point: { x: number; y: number },
    region: NormalizedRegion,
    screenSize: { width: number; height: number },
  ): boolean;

  export function matchesNode(
    node: ScreenNode,
    matcher: NodeMatcher,
    screenSize?: { width: number; height: number },
  ): boolean;
}
`;

/**
 * Returns the generated `dist/types.d.ts` / `dist/index.d.ts` if present on disk,
 * or falls back to the embedded ambient `SDK_DTS` declaration string.
 */
export function getSdkDts(preferAmbient = true): string {
  if (preferAmbient) {
    return SDK_DTS;
  }
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const candidate = path.resolve(dir, "../dist/types.d.ts");
  if (fs.existsSync(candidate)) {
    return fs.readFileSync(candidate, "utf8");
  }
  return SDK_DTS;
}
