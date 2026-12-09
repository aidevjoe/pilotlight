export type ScriptPermission =
  | "device.read"
  | "device.input"
  | "device.shell"
  | "ocr.read"
  | "kv.rw"
  | "notify.send"
  | "http.outbound";

export const ALL_SCRIPT_PERMISSIONS: readonly ScriptPermission[] = [
  "device.read",
  "device.input",
  "device.shell",
  "ocr.read",
  "kv.rw",
  "notify.send",
  "http.outbound",
] as const;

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

/** 归一化屏幕区域（0~1 相对比例）：[x1, y1, x2, y2]。 */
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
  /**
   * OCR 返回了文本但没有坐标时的降级结果：只能做文案断言，
   * 没有 bounds / center，不能用于点击定位。
   */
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
  /** 限定节点中心点必须落在该归一化屏幕区域内（[x1, y1, x2, y2]，范围 0~1）。 */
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
  /** 打开深度链接或网页 URL；iOS 可选传 bundleId。 */
  openUrl(url: string, packageName?: string): Promise<void>;
  /** 轮询等待目标应用切到前台，超时返回 false。 */
  waitFor(packageName: string | RegExp, timeoutMs?: number): Promise<boolean>;
}

export interface DeviceClipboardApi {
  /** 读取设备剪贴板文本（需要 `device.read` 权限）。 */
  get(): Promise<string>;
  /** 写入设备剪贴板文本（需要 `device.input` 权限）。 */
  set(text: string): Promise<void>;
}

/**
 * 跨平台统一按键名。脚本用逻辑名，平台映射到各端底层键码或手势。
 * `return` 与 `enter` 等价，表示软键盘的回车/换行键。
 */
export type DeviceKey = "return" | "enter" | "back" | "home" | "tab" | "delete" | "space";

export type ScrollDirection = "up" | "down" | "left" | "right";

export interface InputTextOptions {
  /** 输入前先全选清空当前焦点输入框内容。 */
  clear?: boolean;
}

export interface DeviceApi {
  click(x: number, y: number): Promise<void>;
  /** 长按指定坐标，默认 600ms。 */
  longClick(x: number, y: number, durationMs?: number): Promise<void>;
  /** 双击指定坐标，默认间隔 80ms。 */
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
  /** 按内容滚动方向滑动屏幕（如 `down` 表示向下浏览更多内容），distance 为相对屏幕比例（默认 0.5）。 */
  scroll(direction: ScrollDirection, distance?: number, mode?: "drag" | "fling"): Promise<void>;
  back(): Promise<void>;
  home(): Promise<void>;
  /** 按下跨平台统一键名；`back` / `home` 等价于对应的手势 API。 */
  pressKey(key: DeviceKey): Promise<void>;
  readonly app: DeviceAppApi;
  readonly clipboard: DeviceClipboardApi;
  inputText(text: string, options?: InputTextOptions): Promise<void>;
  /** 清空当前焦点输入框内容。 */
  clearText(): Promise<void>;
  /** Requires `device.shell` permission in manifest.json. */
  shell(command: string): Promise<ShellResult>;
  info(): Promise<DeviceInfo>;
  size(): Promise<{ width: number; height: number }>;
  currentApp(): Promise<string>;
  screenshot(): Promise<Uint8Array>;
}

/**
 * 读屏数据来源。四个值互斥、各对应一种物理行为，不做语义重叠：
 * - `auto`：dump 控件树，节点数不足才截图 OCR（默认，最省一次 OCR）；
 * - `tree`：只 dump 控件树，绝不截图。结构规整的页面用它可避开 OCR 噪点；
 * - `ocr`：只截图 OCR，不 dump 层级。适合控件树不可用或超时的页面：
 *   实测每帧比 `full` 少 1~3 秒，层级超时（dumpHierarchy >10s）也不会卡住整帧；
 * - `full`：控件树 + 截图 OCR 合并。最全，但每帧多一次 dump。
 */
export type ScreenSource = "auto" | "tree" | "ocr" | "full";

export interface ScreenReadOptions {
  /** 读屏数据来源，默认 `auto`。 */
  source?: ScreenSource;
  /** 本次读屏接受的最低 OCR 置信度；不传则沿用识别后端默认阈值（native 0.25，其余 0.4）。 */
  minScore?: number;
  /** 仅保留中心点落在该归一化区域内的节点（[x1, y1, x2, y2]，范围 0~1）。 */
  region?: NormalizedRegion;
}

export interface ScreenWaitOptions extends ScreenReadOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

export interface ScrollUntilOptions extends ScreenReadOptions {
  /** 内容滚动方向，默认 `"down"`。 */
  direction?: ScrollDirection;
  /** 最大滑动次数，默认 6。 */
  maxSwipes?: number;
  /** 每次滑动距离占屏幕比例，默认 0.5。 */
  distance?: number;
  /** 每次滑动后等待界面稳定的毫秒数，默认 450ms。 */
  settleMs?: number;
  /** 滑动手势模式，默认 `"drag"`（避免惯性滑过头）。 */
  mode?: "drag" | "fling";
}

export type ImageMatchMode = "auto" | "pixel" | "mask" | "edge";

export interface ImageMatchOptions {
  /** 相似度阈值（0~1），默认 0.85；`edge` 模式默认 0.72。 */
  threshold?: number;
  /** 0~1 归一化搜索区域（ROI），强烈建议指定以提速并减少误匹配。 */
  region?: NormalizedRegion;
  /**
   * 匹配模式：
   * - `auto`（默认）：模板含透明像素自动走 `mask`，否则走 `pixel`；
   * - `pixel`：金字塔 ZNCC 像素匹配；
   * - `mask`：透明通道掩码 ZNCC（只计算非透明前景像素，适合透明关闭按钮）；
   * - `edge`：Sobel 梯度方向匹配（自动忽略弱纹理背景，适合免抠图匹配半透明/动态背景图标）。
   */
  mode?: ImageMatchMode;
  /** 采集模板时的基准屏幕宽度（像素），用于跨分辨率自动换算基准缩放比。 */
  templateBaseWidth?: number;
  /** 相对基准缩放比的多尺度搜索因子，如 `[0.95, 1.0, 1.05]`；默认 `[1.0]`。 */
  scales?: number[];
  /** 是否使用灰度匹配（默认 true）；需区分红点/灰态等颜色差异时设为 false。 */
  grayscale?: boolean;
  /** 返回最多匹配数（仅 `findAllImages` 生效），默认 10。 */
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
  /** 检测置信度阈值（0~1），默认 0.45。 */
  threshold?: number;
  /** 语义分类最低相似度阈值（0~1），默认 0.22（MobileCLIP 余弦相似度）。 */
  semanticThreshold?: number;
  /** 0~1 归一化搜索区域（先裁切再送模型，可大幅提升小图标召回率）。 */
  region?: NormalizedRegion;
  /** 返回最多匹配数（仅 `findAllIcons` 生效），默认 10。 */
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
  /** 查找首个匹配节点并立即点击其中心点；未找到返回 null。 */
  click(matcher: NodeMatcher, options?: ScreenReadOptions): Promise<ScreenNode | null>;
  waitFor(matcher: NodeMatcher, options?: ScreenWaitOptions): Promise<ScreenNode | null>;
  /** 等待目标节点出现并立即点击；超时返回 null。 */
  waitAndClick(matcher: NodeMatcher, options?: ScreenWaitOptions): Promise<ScreenNode | null>;
  /** 等待目标节点从画面消失；消失返回 true，超时返回 false。 */
  waitGone(matcher: NodeMatcher, options?: ScreenWaitOptions): Promise<boolean>;
  /** 同时等待多个分支中的任意一个出现，返回首个命中的分支键名与节点；超时返回 null。 */
  waitAny<K extends string>(
    matchers: Record<K, NodeMatcher>,
    options?: ScreenWaitOptions,
  ): Promise<{ key: K; node: ScreenNode } | null>;
  /** 边滚动边查找目标节点；找到返回节点，达到最大次数仍未找到返回 null。 */
  scrollUntil(matcher: NodeMatcher, options?: ScrollUntilOptions): Promise<ScreenNode | null>;
  /** 在当前屏幕中按模板图查找图标（支持包内相对路径如 `"assets/close.png"` 或 `Uint8Array`）。 */
  findImage(
    template: string | Uint8Array,
    options?: ImageMatchOptions,
  ): Promise<ImageMatchResult | null>;
  /** 查找当前屏幕中所有匹配的模板图位置（已做 NMS 去重）。 */
  findAllImages(
    template: string | Uint8Array,
    options?: ImageMatchOptions,
  ): Promise<ImageMatchResult[]>;
  /** 轮询等待模板图在屏幕出现，超时返回 null。 */
  waitImage(
    template: string | Uint8Array,
    options?: ImageMatchWaitOptions,
  ): Promise<ImageMatchResult | null>;
  /** 使用本地端侧视觉模型按语义标签或参考图查找通用图标（如 `"close"`、`"back"`）。 */
  findIcon(
    query: BuiltinIconLabel | (string & {}) | Uint8Array,
    options?: IconFindOptions,
  ): Promise<IconMatchResult | null>;
  /** 列出当前屏幕中所有检测到的图标（可按语义标签过滤）。 */
  findAllIcons(
    query?: BuiltinIconLabel | (string & {}) | Uint8Array,
    options?: IconFindOptions,
  ): Promise<IconMatchResult[]>;
  /** 轮询等待目标语义图标出现，超时返回 null。 */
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
  /** 键值有效期（秒）；过期后 `get` 返回 undefined 且 `list` 不再返回。 */
  ttlSec?: number;
}

/**
 * 脚本私有 KV 存储（按脚本 ID 隔离）。
 *
 * 试运行（平台 dry-run）期间：`get` 读到的是"含本次试运行已写入值"的视图，
 * `set` / `delete` 只作用于本次运行的内存层，结束后丢弃、不落盘。
 * 脚本内的读写分支与正式执行保持一致。
 */
export interface ScriptStoreApi {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set<T = unknown>(key: string, value: T, options?: ScriptStoreSetOptions): Promise<void>;
  delete(key: string): Promise<boolean>;
  /** 列出当前脚本命名空间下所有未过期的键值，可按 key 前缀过滤。 */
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
  /** Requires `http.outbound` permission in manifest.json. */
  fetch(url: string, options?: HttpRequestOptions): Promise<HttpResponse>;
  /** 发起 GET 请求并解析 JSON 响应（非 2xx 抛错）。 */
  getJson<T = unknown>(
    url: string,
    options?: Omit<HttpRequestOptions, "method" | "body">,
  ): Promise<T>;
  /** 发起 POST JSON 请求并解析 JSON 响应（非 2xx 抛错）。 */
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
  /** 人工处理提示标题，默认「需要人工协助」。 */
  title?: string;
  /** 等待人工处理的超时毫秒数，默认 300000（5 分钟）。 */
  timeoutMs?: number;
  /** 是否同时通过已配置的通知渠道发送提醒，默认 true。 */
  notify?: boolean;
}

export interface HumanInterventionResult {
  /** 用户是否点击了「继续执行」（false 表示用户中止或超时）。 */
  resumed: boolean;
  action: "continue" | "abort" | "timeout";
  note?: string;
  waitedMs: number;
}

export interface ScriptContext<TParams extends Record<string, unknown> = Record<string, unknown>> {
  readonly device: DeviceApi;
  readonly screen: ScreenApi;
  sleep(ms: number): Promise<void>;
  /** 在 `[minMs, maxMs]` 区间内随机等待，用于防风控拟人停顿。 */
  sleepRandom(minMs: number, maxMs: number): Promise<void>;
  /**
   * 暂停脚本并请求人工接管设备（如滑块验证码、风控弹窗、登录验证）。
   * 触发后会在投屏页顶部弹出「人工处理中」协作横幅并自动解锁触控，同时推送通知。
   * 用户处理完毕点击「继续执行」后原地恢复；点击「中止」或超时将返回 `resumed: false`。
   */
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
