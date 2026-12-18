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

export const ALL_SCRIPT_PERMISSIONS: readonly ScriptPermission[] = [
  "device.read",
  "device.input",
  "device.shell",
  "ocr.read",
  "kv.rw",
  "notify.send",
  "http.outbound",
  "env.read",
  "env.status",
  "env.write",
  "ai.invoke",
  "ssh.exec",
] as const;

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
  /** 可选：声明该入口按指定环境变量名自动多账号执行（如 `"MY_COOKIE"`），覆盖顶层 `manifest.accountEnv`。 */
  accountEnv?: string;
  /** 可选：声明该入口允许访问的额外环境变量名白名单（`accountEnv` 自动包含在白名单内，无需重复填写）。 */
  allowedEnv?: string[];
}

export interface ScriptRunRecoveryHint {
  /** 触发真机恢复的目标脚本 ID（如 `acme.refresh-cookie`）。 */
  scriptId?: string;
  /** 可选：目标脚本的入口 ID。 */
  entryId?: string;
  /** 可选：指定执行恢复脚本的物理设备 ID。 */
  deviceId?: string;
  /** 可选：恢复成功后是否自动重试当前无设备脚本（默认 true）。 */
  retryAfterRecovery?: boolean;
  /** 可选：透传给恢复脚本的参数。 */
  params?: Record<string, unknown>;
}

export interface ScriptRunOutcome {
  status?: "done" | "waiting" | "claimed" | "blocked" | "skipped";
  nextRunAt?: number;
  nextRunAfterSec?: number;
  reason?: string;
  summary?: string;
  data?: Record<string, unknown>;
  /** 可选：结构化运行产出（与 `ctx.run.setOutput` 及 `data` 自动合并入库，单次运行上限 64 KB）。 */
  output?: Record<string, unknown>;
  /** 可选：当 `status === "blocked"` 时，建议平台触发的真机恢复脚本提示。 */
  recovery?: ScriptRunRecoveryHint;
}

export interface ScriptManifest {
  id: string;
  name: string;
  version: string;
  entry: string;
  permissions: ScriptPermission[];
  /** 可选：声明该脚本要求的最低 Pilotlight 主程序版本（SemVer，如 `"0.8.0"`）。安装前由宿主校验，低于此版本将给出清晰升级提示。 */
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
  /** 可选：单入口脚本是否默认加入一键批量队列（多入口套件请在 `entries[].defaultInQueue` 分别配置）。 */
  defaultInQueue?: boolean;
  platforms?: ScriptPlatform[];
  taskKinds?: ScriptTaskKindOption[];
  entries?: ScriptEntryDescriptor[];
  /** 可选：声明该脚本按指定环境变量名自动多账号执行（如 `"MY_COOKIE"`）。声明后所有运行入口均自动按账号隔离执行，无需手写循环。 */
  accountEnv?: string;
  /** 可选：声明该脚本允许读取、修改状态或回写凭据值的环境变量名白名单（`accountEnv` 自动包含在内）。申请 `env.read` / `env.status` / `env.write` 权限时必须至少声明 `accountEnv` 或 `allowedEnv` 之一。 */
  allowedEnv?: string[];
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
  hierarchy(): Promise<string>;
}

export interface ScriptLogApi {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  act(action: string, reason?: string, meta?: Record<string, unknown>): void;
  decide(decision: string, reason?: string, meta?: Record<string, unknown>): void;
  /**
   * 声明一个命名步骤并自动记录开始、完成（含耗时）或失败日志；
   * 回调作用域内的所有日志会自动携带当前 `step` 路径（支持嵌套，以 ` / ` 拼接）。
   */
  step<T>(title: string, fn: () => Promise<T> | T, meta?: Record<string, unknown>): Promise<T>;
  /**
   * 创建带固定预设元数据的子日志器，后续日志自动合并 `bindings`（单次调用传入的 `meta` 优先）。
   */
  child(bindings: Record<string, unknown>): ScriptLogApi;
  /**
   * 主动登记运行期动态生成的敏感值（如临时 token、sessionId），后续日志、产出与文本附件会自动脱敏为 `***`。
   */
  redact(secret: string): void;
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
  /** 可选：点击通知时跳转的链接（支持站内 `/#/...` 路径或外部 `https://...` URL）；不传时默认跳转至本次运行详情页。 */
  actionUrl?: string;
}

export type ApprovalActionStyle = "primary" | "danger" | "default";

export type ApprovalFieldType =
  "text" | "password" | "textarea" | "number" | "boolean" | "select" | "multiselect";

export interface ApprovalFieldOption {
  value: string;
  label: string;
}

export interface ApprovalFieldSpec {
  /** 字段键名（1~64 字符，表单内唯一） */
  id: string;
  /** 字段显示标题 */
  label: string;
  /** 字段控件类型；`password` 自动掩码输入并全链路脱敏（落库与审计仅存 `"***"`） */
  type: ApprovalFieldType;
  /** 可选辅助说明 */
  description?: string;
  /** 可选占位提示 */
  placeholder?: string;
  /** 是否必填（默认 false） */
  required?: boolean;
  /** 可选默认值 */
  default?: string | number | boolean | readonly string[];
  /** `select` / `multiselect` 选项列表 */
  options?: readonly ApprovalFieldOption[];
}

export interface ApprovalActionOption {
  /** 动作唯一标识（如 `"approve"` / `"cancel"`） */
  id: string;
  /** 按钮显示文案（如 `"确认执行"` / `"取消"`） */
  label: string;
  /** 按钮视觉样式倾向 */
  style?: ApprovalActionStyle;
  /** 是否在点击前弹出二次确认框（不传时仅 `style === "danger"` 默认弹窗） */
  confirm?: boolean;
  /** 点击该动作时是否跳过表单校验（适用于拒绝/跳过/忽略类动作） */
  skipValidation?: boolean;
}

export type ApprovalAttachmentMimeType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export interface ApprovalArtifactAttachmentInput {
  /** 引用本次运行通过 `ctx.run.saveArtifact()` 保存的图片或文件附件 ID */
  artifactId: string;
  /** 可选附件类型；省略时按内容魔数自动识别图片，非图片默认归类为 `"file"`（仅下载） */
  kind?: "image" | "file";
  /** 可选图注或说明（最多 200 字） */
  caption?: string;
  /** 审批结束后是否自动删除原图/原文件（默认 false；适合验证码/登录二维码等敏感附件） */
  redactOnResolve?: boolean;
}

export interface ApprovalInlineAttachmentInput {
  /** 原始字节（`Uint8Array`）、纯 base64 字符串或 `data:...;base64,...` Data URL */
  data: Uint8Array | string;
  /** 可选 MIME 类型（不传时按图片魔数或扩展名识别；`file` 类型不强制为图片） */
  mimeType?: ApprovalAttachmentMimeType | string;
  /** 可选附件类型；省略时按魔数识别图片，非图片需显式传 `"file"` */
  kind?: "image" | "file";
  /** 可选展示文件名 */
  name?: string;
  /** 可选图注或说明（最多 200 字） */
  caption?: string;
  /** 审批结束后是否自动删除原图/原文件（默认 false） */
  redactOnResolve?: boolean;
}

export interface ApprovalQrCodeAttachmentInput {
  /** 二维码内容文本（如扫码登录 URL，最多 2048 字符），由服务端自动渲染为高清 PNG 二维码 */
  qrText: string;
  /** 可选图注（最多 200 字） */
  caption?: string;
  /** 审批结束后是否自动删除原图（默认 false） */
  redactOnResolve?: boolean;
}

export interface ApprovalUrlAttachmentInput {
  /** 外部 HTTP/HTTPS 直链（不落盘、不由服务端代理转发） */
  url: string;
  /** 可选附件类型；省略时按路径后缀推断图片，其余默认为 `"file"` */
  kind?: "image" | "file";
  /** 可选展示文件名 */
  name?: string;
  /** 可选图注或说明（最多 200 字） */
  caption?: string;
  /** 审批结束后是否自动移除该链接/临时文件（默认 false；适合带签名或时效性的临时下载链接、临时文件等用完即删场景） */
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
  /** 交互选项列表（至少 1 个，最多 5 个；无表单字段时系统通知栏优先展示前 2~3 个按钮） */
  actions: readonly ApprovalActionOption[];
  /** 可选：交互式表单字段定义（最多 12 个；填写后通过 `result.values` 返回） */
  fields?: readonly ApprovalFieldSpec[];
  /** 可选：附带图片/文件/运行附件/二维码/外链（最多 4 个；内联 data 单个 ≤ 16 MiB，总计 ≤ 32 MiB） */
  attachments?: readonly ApprovalAttachmentInput[];
  /** 等待超时毫秒数（默认 300000 即 5 分钟，最大 3600000 即 1 小时） */
  timeoutMs?: number;
}

export interface ApprovalWaitResult {
  approvalId: string;
  status: "resolved" | "timeout" | "cancelled";
  /** 用户点击的动作 ID（仅 `status === "resolved"` 时有值） */
  action?: string;
  /** 用户提交的表单数据（仅包含 `fields` 且未跳过校验时有值；`password` 字段已自动注册到沙箱脱敏器） */
  values?: Record<string, unknown>;
  /** 系统取消原因（如 `"Run aborted"` / `"Server restarted"`） */
  note?: string;
  resolvedBy?: string;
  waitedMs: number;
}

export interface ApprovalCallbackContext {
  /** 审批单唯一 ID */
  readonly approvalId: string;
  /** 用户点击的动作 ID */
  readonly action: string;
  /** 用户提交的表单数据（`password` 字段已自动注册到沙箱脱敏器） */
  readonly values?: Readonly<Record<string, unknown>>;
  /** 发起审批时通过 `requestApproval({ payload })` 透传的业务上下文快照 */
  readonly payload?: Readonly<Record<string, unknown>>;
  /** 处理该审批的操作者标识 */
  readonly resolvedBy?: string;
  /** 发起该审批的原始运行 ID */
  readonly sourceRunId?: string;
  /** 仅当由动作的 `callback: true` 触发原脚本自身回调时为 true */
  readonly selfCallback?: boolean;
}

export interface ApprovalRunScriptSpec {
  /** 可选：目标脚本 ID；省略时默认回调发起审批的当前脚本（并继承当前执行目标） */
  scriptId?: string;
  /** 可选：目标脚本入口 ID */
  entryId?: string;
  targetKind?: ScriptTargetKind;
  targetId?: string;
  params?: Record<string, unknown>;
}

export interface ApprovalAsyncActionOption extends ApprovalActionOption {
  /** 可选：设为 `true` 时，选中该动作后自动回调当前脚本（优先触发 `onApproval(ctx, approval)`） */
  callback?: boolean;
  /** 可选：选中该动作时由平台自动触发的目标脚本（适合跨脚本触发或显式覆盖参数/目标）；表单值与 `payload` 始终通过 `approval` 传入，不污染 `ctx.params` */
  runScript?: ApprovalRunScriptSpec;
}

export interface ApprovalAsyncRequest {
  title: string;
  body: string;
  level?: "info" | "warn" | "error";
  /** 交互选项列表（至少 1 个，最多 5 个） */
  actions: readonly ApprovalAsyncActionOption[];
  /** 可选：交互式表单字段定义（最多 12 个；回调时通过 `approval.values` 传入） */
  fields?: readonly ApprovalFieldSpec[];
  /** 可选：附带图片/文件/运行附件/二维码/外链（最多 4 个；内联 data 单个 ≤ 16 MiB，总计 ≤ 32 MiB） */
  attachments?: readonly ApprovalAttachmentInput[];
  /** 可选：透传给回调脚本的业务上下文快照（仅用于异步回调，上限 16 KB；回调时通过 `approval.payload` 传入，不污染 `ctx.params`） */
  payload?: Record<string, unknown>;
  /** 审批有效时长毫秒数（默认 86400000 即 24 小时，最大 7 天） */
  ttlMs?: number;
}

export interface ApprovalAsyncReceipt {
  approvalId: string;
  expiresAt: number;
}

export interface NotifyApi {
  send(message: string | NotifyMessage): Promise<void>;
}

/**
 * 交互式人机协作 API（需要 `notify.send` 权限）。
 * 支持同步挂起等待决策/表单输入（`waitForApproval`）与异步触发后续脚本（`requestApproval`）。
 */
export interface ScriptInteractApi {
  /**
   * 发送带交互按钮与可选表单的审批推送并挂起当前脚本等待用户反馈（模式 A，适合短等待场景）。
   * 审批通知直通已启用的通知渠道，不受静默时段或通知规则拦截。
   */
  waitForApproval(request: ApprovalWaitRequest): Promise<ApprovalWaitResult>;
  /**
   * 发送带交互按钮与可选表单的异步审批推送并立即返回，不占用脚本运行槽位（模式 B，适合长等待场景）。
   */
  requestApproval(request: ApprovalAsyncRequest): Promise<ApprovalAsyncReceipt>;
}

/**
 * 支持的浏览器 / 客户端 TLS 与 HTTP/2 指纹模拟配置。
 *
 * - `chrome`：桌面端 Chrome 指纹及配套浏览器默认头；
 * - `firefox`：桌面端 Firefox 指纹及配套浏览器默认头；
 * - `okhttp`：Android OkHttp 客户端指纹；
 * - `ios18`：iOS 18 Safari 指纹。
 */
export type HttpImpersonateProfile = "chrome" | "firefox" | "okhttp" | "ios18";

export interface HttpRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  timeoutMs?: number;
  /** 响应体解析类型：默认 `"text"`；设为 `"bytes"` 时在 `res.bytes` 返回原始 `Uint8Array`。 */
  responseType?: "text" | "bytes";
  /** 失败重试次数（0~5，默认 0）；仅对网络异常、429 与 5xx 响应做指数退避重试。 */
  retries?: number;
  /** 重试基础退避间隔（毫秒，默认 500，上限 10000）。 */
  retryDelayMs?: number;
  /** 是否自动跟随 301/302/303/307/308 重定向，默认 `true`。 */
  followRedirects?: boolean;
  /** 单次请求代理覆盖：传入 `http://`、`https://`、`socks5://`、`socks5h://` URL 使用指定代理；传 `false` 强制直连跳过全局代理；不传则继承会话或全局代理配置。 */
  proxy?: string | false;
  /**
   * 可选：启用浏览器 / 客户端 TLS 与 HTTP/2 指纹模拟（默认不开启，继续走 Node 原生网络栈）。
   * - 传入 `"chrome"` / `"firefox"` / `"okhttp"` / `"ios18"` 开启对应指纹及配套默认头（开启后建议避免手写冲突的 `User-Agent` / `Sec-CH-UA`）；
   * - 传入 `false` 可在单次请求中覆盖会话级 `impersonate` 并退回原生栈；
   * - 安全说明：每跳重定向仍经宿主机前置 SSRF 校验，但底层由独立传输栈解析 DNS，不提供原生路径的严格 TCP 级 DNS Pinning。
   */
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
  /** 原始 `Set-Cookie` 响应头数组（含重定向跳数，避免逗号拼接破坏 Expires 日期）。 */
  setCookies?: string[];
  /** 当 `responseType === "bytes"` 时返回原始二进制响应体。 */
  bytes?: Uint8Array;
  /** 跟随重定向后的最终 URL。 */
  finalUrl?: string;
}

export interface HttpSessionOptions {
  /** 会话级默认请求头（每次请求自动合并，单次请求 headers 优先）。 */
  headers?: Record<string, string>;
  /** 初始 Cookie（支持 `"k1=v1; k2=v2"` 字符串或键值对象）。 */
  cookies?: string | Record<string, string>;
  /** 初始 Cookie 归属的基础 URL（可选，用于限定域名）。 */
  baseUrl?: string;
  /** 会话级默认超时时间（毫秒）。 */
  timeoutMs?: number;
  /** 会话级默认重试次数（0~5）。 */
  retries?: number;
  /** 会话级默认重试退避间隔（毫秒）。 */
  retryDelayMs?: number;
  /** 会话级默认代理覆盖（`http://`、`https://`、`socks5://`、`socks5h://` 或 `false` 强制直连）。 */
  proxy?: string | false;
  /** 会话级默认 TLS / HTTP2 指纹模拟配置（单次请求可传 `false` 退回原生栈或覆盖为其他 profile）。 */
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
  /** 获取指定 URL（或全部）当前 CookieJar 中的键值对快照。 */
  getCookies(url?: string): Record<string, string>;
  /** 获取可直接放入 Cookie 请求头的序列化字符串。 */
  getCookieHeader(url?: string): string;
  /** 向当前会话 CookieJar 手动写入一条 Cookie（支持 `Set-Cookie` 格式或 `k=v`）。 */
  setCookie(url: string, cookie: string): void;
  /** 清空当前会话 CookieJar。 */
  clearCookies(): void;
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
  /** 发起 `application/x-www-form-urlencoded` 表单 POST 请求。 */
  postForm(
    url: string,
    fields: Record<string, string | number | boolean>,
    options?: Omit<HttpRequestOptions, "method" | "body">,
  ): Promise<HttpResponse>;
  /** 发起 `multipart/form-data` 请求（支持文本字段与 `Uint8Array` 文件上传）。 */
  postMultipart(
    url: string,
    parts: readonly HttpMultipartPart[],
    options?: Omit<HttpRequestOptions, "method" | "body">,
  ): Promise<HttpResponse>;
  /** 创建带内存级 CookieJar 与默认请求头的 HTTP 会话，自动收发 `Set-Cookie`。 */
  createSession(options?: HttpSessionOptions): HttpSessionApi;
}

export type CryptoHashAlgorithm = "md5" | "sha1" | "sha256" | "sha512";
export type CryptoEncoding = "hex" | "base64";
export type AesAlgorithm =
  "aes-128-cbc" | "aes-256-cbc" | "aes-128-ecb" | "aes-256-ecb" | "aes-128-gcm" | "aes-256-gcm";

export interface AesEncryptOptions {
  /** 默认按密钥字节长度自动选用 `aes-128-cbc`（16 字节）或 `aes-256-cbc`（32 字节）。 */
  algorithm?: AesAlgorithm;
  /** 初始向量（CBC 为 16 字节，GCM 建议 12 字节，ECB 无需提供；未传时 CBC/GCM 自动随机生成）。 */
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
  /** GCM 模式的认证标签（hex 或 base64，默认与 inputEncoding 一致）。 */
  authTag?: string | Uint8Array;
  inputEncoding?: CryptoEncoding;
}

export interface RsaEncryptOptions {
  /** 填充模式：默认 `"oaep"`；老接口兼容可选 `"pkcs1"`。 */
  padding?: "pkcs1" | "oaep";
  /** OAEP 摘要算法，默认 `"sha256"`。 */
  oaepHash?: "sha1" | "sha256";
  outputEncoding?: CryptoEncoding;
}

/**
 * 内置零依赖密码学工具（沙箱本地纯计算，无需额外权限）。
 */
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
  aesDecrypt(ciphertext: string, key: string | Uint8Array, options?: AesDecryptOptions): string;
  rsaEncrypt(
    plaintext: string | Uint8Array,
    publicKeyPem: string,
    options?: RsaEncryptOptions,
  ): string;
  randomUUID(): string;
  randomBytes(size: number, encoding?: CryptoEncoding): string;
}

export interface ScriptRunAccountInfo {
  /** 当前扇出账号对应的环境变量 ID（可直接传入 `ctx.env.markStatus(ctx.run.account.envId, "expired")`）。 */
  readonly envId: string;
  /** 绑定的环境变量名（如 `"MY_COOKIE"`）。 */
  readonly envName: string;
  /** 账号备注（如 `"主号"`）。 */
  readonly remark?: string;
  /** 账号标签。 */
  readonly tags?: readonly string[];
}

export interface ScriptArtifactInfo {
  /** 附件唯一 ID。 */
  readonly artifactId: string;
  /** 附件文件名。 */
  readonly name: string;
  /** 附件 MIME 类型（如 `image/png`、`application/json`、`text/csv`）。 */
  readonly mimeType: string;
  /** 附件字节大小。 */
  readonly sizeBytes: number;
}

export interface ScriptRunInfo {
  readonly runId: string;
  readonly entryId?: string;
  readonly dryRun: boolean;
  readonly startedAt: number;
  readonly targetKind: ScriptTargetKind;
  readonly targetId: string;
  /** 当前运行该脚本的 Pilotlight 主程序版本（SemVer，如 `"0.8.0"`），用于运行期版本探测与渐进降级。 */
  readonly pilotVersion: string;
  /** 多账号扇出模式下的当前账号上下文；普通单次运行为 `undefined`。 */
  readonly account?: ScriptRunAccountInfo;
  /**
   * 写入或增量合并本次运行的结构化产出（单次运行上限 64 KB，自动脱敏凭据）。
   * 产出将展示在历史记录卡片、多账号批次汇总表，并可在通知模板中通过 `{{output.xxx}}` 引用。
   */
  setOutput(data: Record<string, unknown>): void;
  /**
   * 保存本次运行的附件（关键截图、JSON/CSV 文本或二进制数据）。
   * 附件随运行历史过期策略自动清理；单文件上限 16 MiB，单次运行最多 10 个 / 总计 64 MiB。
   */
  saveArtifact(
    name: string,
    content: Uint8Array | string,
    mimeType?: string,
  ): Promise<ScriptArtifactInfo>;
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

export type ScriptEnvStatus = "active" | "expired" | "invalid";

export interface ScriptEnvEntry {
  readonly id: string;
  readonly name: string;
  readonly value: string;
  readonly remark?: string;
  readonly status: ScriptEnvStatus;
}

export interface ScriptEnvWriteOptions {
  /** 可选：指定要精确更新的环境变量条目 ID（须属于同一变量名 `name`）。 */
  id?: string;
  /** 可选：按 `(name, remark)` 匹配更新或创建新条目。 */
  remark?: string;
  /** 可选：覆盖该条目的分组标签。 */
  tags?: string[];
  /** 可选：设置启用/禁用状态（默认保持不变或新建时为 true）。 */
  enabled?: boolean;
}

/**
 * 全局结构化凭据与环境变量读取/状态回写/受控写回接口。
 * 沙箱在读取或写回凭据后会自动对日志、产出与文本附件中的凭据值做脱敏替换（`***`）。
 */
export interface ScriptEnvApi {
  /** 读取指定变量名下第一条已启用凭据的值（需要 `env.read` 权限）。 */
  get(name: string): Promise<string | undefined>;
  /** 列出指定变量名下所有已启用凭据条目（按排序顺序，需要 `env.read` 权限）。 */
  list(name: string): Promise<ScriptEnvEntry[]>;
  /** 回写某条凭据的健康状态，如失效/过期（需要 `env.status` 权限）。 */
  markStatus(id: string, status: ScriptEnvStatus, message?: string): Promise<void>;
  /** 快捷标记当前多账号执行上下文中的账号状态（无需手动传入 `envId`，需要 `env.status` 权限）。 */
  markCurrent(status: ScriptEnvStatus, message?: string): Promise<void>;
  /**
   * 受控写回指定变量名下的凭据值（需要 `env.write` 权限，且 `name` 必须在 `accountEnv`/`allowedEnv` 白名单内）。
   * 写入成功后自动将条目状态重置为 `active`，并立即将新凭据注册到沙箱脱敏器；试运行模式下仅写入本次运行内存层，不落盘。
   */
  set(name: string, value: string, options?: ScriptEnvWriteOptions): Promise<ScriptEnvEntry>;
  /**
   * 快捷写回当前账号上下文（多账号扇出或跨模态恢复）的凭据值并重置状态为 `active`（需要 `env.write` 权限且对应变量名在白名单内）。
   */
  setCurrent(value: string): Promise<ScriptEnvEntry>;
}

export type ScriptAiTier = "fast" | "balanced" | "strong";

export type ScriptAiReasoningEffort = "off" | "low" | "medium" | "high";

export interface ScriptAiCapabilities {
  /** 当前平台是否已配置至少一个可用的文本 AI Provider 且脚本已获得 `ai.invoke` 权限。 */
  readonly text: boolean;
  /** 当前平台是否已配置至少一个支持视觉（看图）的 AI Provider 且脚本已获得 `ai.invoke` 权限。 */
  readonly vision: boolean;
  /** 本次运行剩余可用的 AI 调用次数（未配置或无权限时为 `0`）。 */
  readonly remainingCalls: number;
  /** 当前平台配置的每次运行最大 AI 调用次数上限（未配置或无权限时为 `0`）。 */
  readonly maxCallsPerRun: number;
  /** 当前已配置且启用的 Provider 档位列表。 */
  readonly tiers: readonly ScriptAiTier[];
}

export interface ScriptAiUsage {
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly totalTokens?: number;
}

export interface ScriptAiAskOptions {
  /** 可选：补充领域背景的系统提示词（平台会自动拼接输出协议与防闲聊约束）。 */
  system?: string;
  /** 设为 true 时要求模型返回纯 JSON，并由平台自动解析到 `result.json`。 */
  json?: boolean;
  /** 可选：期望的 JSON Schema 对象；传入时自动开启 JSON 模式并注入结构约束。 */
  jsonSchema?: Record<string, unknown>;
  /** 可选：语义档位偏好（`fast` / `balanced` / `strong`），由平台按已配置 Provider 路由。 */
  tier?: ScriptAiTier;
  /** 可选：推理/思考强度偏好（`off` / `low` / `medium` / `high`），用于兼容思考模型。 */
  reasoning?: ScriptAiReasoningEffort;
  /** 采样温度（0..2，默认 0.2）。 */
  temperature?: number;
  /** 单次输出最大 Token 数。 */
  maxTokens?: number;
  /** 单次请求超时毫秒数（3000..120000）。 */
  timeoutMs?: number;
}

export interface ScriptAiVisionOptions extends ScriptAiAskOptions {
  /** 可选：待识别的图片字节；真机模式下不传则自动截取当前屏幕（需同时具备 `device.read` 权限）。 */
  image?: Uint8Array;
  /** 可选：图片 MIME 类型（如 `image/png`、`image/jpeg`）；不传时自动按魔数识别。 */
  mimeType?: string;
}

export interface ScriptAiLocateOptions {
  /** 可选：补充视觉位置线索（如“通常在右上角半透明圆圈内”）。 */
  hint?: string;
  /** 最低置信度阈值（0..1，默认 0.5）；低于该值时返回 `found: false`。 */
  minConfidence?: number;
  /** 可选：语义档位偏好（`fast` / `balanced` / `strong`）。 */
  tier?: ScriptAiTier;
  /** 可选：推理/思考强度偏好（`off` / `low` / `medium` / `high`）。 */
  reasoning?: ScriptAiReasoningEffort;
  /** 单次请求超时毫秒数（3000..120000）。 */
  timeoutMs?: number;
  /** 可选：自定义截图字节；不传时自动截取当前设备屏幕。 */
  image?: Uint8Array;
  /** 可选：图片 MIME 类型。 */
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
  /** 换算后的设备物理像素 X 坐标（仅当 `found === true` 且有屏幕尺寸时存在）。 */
  readonly x?: number;
  /** 换算后的设备物理像素 Y 坐标（仅当 `found === true` 且有屏幕尺寸时存在）。 */
  readonly y?: number;
  /** 归一化 X 坐标（0..1000）。 */
  readonly normalizedX?: number;
  /** 归一化 Y 坐标（0..1000）。 */
  readonly normalizedY?: number;
  /** 模型返回的定位置信度（0..1）。 */
  readonly confidence: number;
  readonly reason?: string;
  readonly reasoning?: string;
  readonly model: string;
  readonly providerName: string;
  readonly durationMs: number;
  readonly usage?: ScriptAiUsage;
  readonly failoverFrom?: readonly string[];
}

/**
 * 受控 BYOK AI 推理与视觉兜底能力（需在 `manifest.json` 中申请 `ai.invoke` 权限）。
 * API Key 始终托管在宿主机服务端，沙箱内文本输入会自动经过 `ctx.env` 脱敏管道，并受单次运行调用次数上限保护。
 */
export interface ScriptAiApi {
  /** 零网络开销探测当前运行是否具备文本/视觉 AI 能力（可用于优雅降级）。 */
  capabilities(): Promise<ScriptAiCapabilities>;
  /** 发起纯文本 AI 推理或结构化 JSON 抽取（需 `ai.invoke` 权限）。 */
  ask<T = unknown>(prompt: string, options?: ScriptAiAskOptions): Promise<ScriptAiResult<T>>;
  /** 发起多模态视觉理解；真机模式下省略 `options.image` 会自动截屏（需 `ai.invoke`，自动截屏需 `device.read`）。 */
  vision<T = unknown>(prompt: string, options?: ScriptAiVisionOptions): Promise<ScriptAiResult<T>>;
  /** 通过视觉模型定位当前屏幕中的目标元素并返回换算好的物理像素坐标（需 `ai.invoke` + `device.read`）。 */
  locate(target: string, options?: ScriptAiLocateOptions): Promise<ScriptAiLocateResult>;
}

export interface SshExecOptions {
  /** 单次远程命令超时毫秒数（默认取目标 SSH 主机配置，上限受脚本 timeoutMs 约束）。 */
  timeoutMs?: number;
  /** 可选远端工作目录（宿主侧按 POSIX 单引号安全转义，拒绝换行或空字节）。 */
  cwd?: string;
  /** 可选远端环境变量覆盖（仅允许合法标识符键名）。 */
  env?: Record<string, string>;
  /** stdout 与 stderr 各自最大保留字节数（默认 65536，上限 524288）。 */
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

/**
 * 受控非交互式远程 SSH 命令执行能力（需在 `manifest.json` 中申请 `ssh.exec` 权限）。
 * 主机地址与私钥/密码始终由平台托管，脚本仅按逻辑主机名调用；执行命令与输出会自动经过脱敏与审计管道。
 */
export interface ScriptSshApi {
  /** 在指定名称的托管 SSH 主机上执行单条非交互式命令（需 `ssh.exec` 权限）。 */
  exec(target: string, command: string, options?: SshExecOptions): Promise<SshExecResult>;
}

/**
 * 所有执行目标（无设备 headless 与真机 device）共享的基础脚本上下文。
 */
export interface BaseScriptContext<
  TParams extends Record<string, unknown> = Record<string, unknown>,
> {
  sleep(ms: number): Promise<void>;
  /** 在 `[minMs, maxMs]` 区间内随机等待，用于防风控拟人停顿。 */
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
  /** 异步审批回调上下文（仅在通过 `requestApproval` 回调触发时有值，否则为 `undefined`）。 */
  readonly approval?: ApprovalCallbackContext;
  readonly params: Readonly<TParams>;
}

/**
 * 无设备（Headless）脚本上下文：编译期不包含 `device` / `screen` / `waitForHuman`。
 */
export interface HeadlessScriptContext<
  TParams extends Record<string, unknown> = Record<string, unknown>,
> extends BaseScriptContext<TParams> {}

/**
 * 真机（Device）脚本上下文：在基础能力上扩展物理设备操作、读屏与人工接管协作。
 */
export interface DeviceScriptContext<
  TParams extends Record<string, unknown> = Record<string, unknown>,
> extends BaseScriptContext<TParams> {
  readonly device: DeviceApi;
  readonly screen: ScreenApi;
  /**
   * 暂停脚本并请求人工接管设备（如滑块验证码、风控弹窗、登录验证）。
   * 触发后会在投屏页顶部弹出「人工处理中」协作横幅并自动解锁触控，同时推送通知。
   * 用户处理完毕点击「继续执行」后原地恢复；点击「中止」或超时将返回 `resumed: false`。
   */
  waitForHuman(
    message: string,
    options?: HumanInterventionOptions,
  ): Promise<HumanInterventionResult>;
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
  readonly env: ScriptEnvApi;
  readonly notify: NotifyApi;
  readonly interact: ScriptInteractApi;
  readonly http: HttpApi;
  readonly crypto: ScriptCryptoApi;
  readonly ai: ScriptAiApi;
  readonly ssh: ScriptSshApi;
  /** 异步审批回调上下文（仅在通过 `requestApproval` 回调触发时有值，否则为 `undefined`）。 */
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
  /** 可选：异步审批回调钩子。用户点击带 `callback: true` 或 `runScript` 的异步审批动作后，平台优先调用此方法（未实现时回退调用 `run(ctx)`）。 */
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
  /** 可选：异步审批回调钩子。用户点击带 `callback: true` 或 `runScript` 的异步审批动作后，平台优先调用此方法（未实现时回退调用 `run(ctx)`）。 */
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
  /** 可选：异步审批回调钩子。用户点击带 `callback: true` 或 `runScript` 的异步审批动作后，平台优先调用此方法（未实现时回退调用 `run(ctx)`）。 */
  onApproval?(
    ctx: ScriptContext<TParams>,
    approval: ApprovalCallbackContext,
  ): Promise<TResult> | TResult;
}
