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
    | "http.outbound";

  export interface ScriptParamPropertySchema {
    type: "string" | "number" | "integer" | "boolean" | "array" | "object";
    title?: string;
    description?: string;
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

  export type ScriptTriggerMode = "manual" | "queue" | "cooldown" | "hybrid";
  export type ScriptPlatform = "android" | "ios";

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
  }

  export interface ScriptRunOutcome {
    status?: "done" | "waiting" | "claimed" | "blocked" | "skipped";
    nextRunAt?: number;
    nextRunAfterSec?: number;
    reason?: string;
    summary?: string;
    data?: Record<string, unknown>;
  }

  export interface ScriptManifest {
    id: string;
    name: string;
    version: string;
    entry: string;
    permissions: ScriptPermission[];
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
    platforms?: ScriptPlatform[];
    taskKinds?: ScriptTaskKindOption[];
    entries?: ScriptEntryDescriptor[];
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

  export type BuiltinIconLabel =
    | "close"
    | "back"
    | "search"
    | "play"
    | "pause"
    | "mute"
    | "share"
    | "more"
    | "settings"
    | "check"
    | "add"
    | "delete";

  export interface IconFindOptions {
    threshold?: number;
    semanticThreshold?: number;
    region?: NormalizedRegion;
    maxResults?: number;
  }

  export interface IconWaitOptions extends IconFindOptions {
    timeoutMs?: number;
    intervalMs?: number;
  }

  export interface IconMatchResult {
    label: string;
    bounds: Bounds;
    center: { x: number; y: number };
    score: number;
    detectScore: number;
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
    findIcon(
      query: BuiltinIconLabel | (string & {}) | Uint8Array,
      options?: IconFindOptions,
    ): Promise<IconMatchResult | null>;
    findAllIcons(
      query?: BuiltinIconLabel | (string & {}) | Uint8Array,
      options?: IconFindOptions,
    ): Promise<IconMatchResult[]>;
    waitIcon(
      query: BuiltinIconLabel | (string & {}) | Uint8Array,
      options?: IconWaitOptions,
    ): Promise<IconMatchResult | null>;
    hierarchy(): Promise<string>;
  }

  export interface ScriptLogApi {
    debug(message: string, meta?: Record<string, unknown>): void;
    info(message: string, meta?: Record<string, unknown>): void;
    warn(message: string, meta?: Record<string, unknown>): void;
    error(message: string, meta?: Record<string, unknown>): void;
    act(action: string, reason: string, meta?: Record<string, unknown>): void;
    decide(decision: string, reason: string, meta?: Record<string, unknown>): void;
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
  }

  export interface NotifyApi {
    send(message: string | NotifyMessage): Promise<void>;
  }

  export interface HttpRequestOptions {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  }

  export interface HttpResponse {
    status: number;
    ok: boolean;
    headers: Record<string, string>;
    text: string;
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
  }

  export interface ScriptRunInfo {
    readonly runId: string;
    readonly entryId?: string;
    readonly dryRun: boolean;
    readonly startedAt: number;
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
    readonly notify: NotifyApi;
    readonly http: HttpApi;
    readonly params: Readonly<TParams>;
  }

  export interface ScriptDefinition<
    TParams extends Record<string, unknown> = Record<string, unknown>,
    TResult = unknown,
  > {
    meta?: Partial<Omit<ScriptManifest, "entry">>;
    run(ctx: ScriptContext<TParams>): Promise<TResult> | TResult;
  }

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
