// biome-ignore-all lint/suspicious/noTemplateCurlyInString: CodeMirror snippet templates intentionally use ${1:...} placeholders
import {
  type Completion,
  type CompletionContext,
  type CompletionResult,
  snippetCompletion,
} from "@codemirror/autocomplete";
import { jsonParseLinter } from "@codemirror/lang-json";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { Diagnostic } from "@codemirror/lint";
import type { EditorState, Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

export interface PilotEditorContext {
  permissions?: readonly string[];
  assets?: readonly string[];
  filePath?: string;
  locale: string;
  isHeadless?: boolean;
  externalError?: string | null;
  onQuickAddPermission?: (permission: string) => void;
}

const HEADLESS_EXCLUDED_CTX_MEMBERS = new Set(["screen", "device", "waitForHuman"]);
const HEADLESS_EXCLUDED_TOP_LEVEL = new Set(["matchesNode", "isPointInNormalizedRegion"]);
const DEVICE_ONLY_PERMISSIONS = new Set([
  "device.read",
  "device.input",
  "device.shell",
  "ocr.read",
]);

interface SdkMemberSpec {
  label: string;
  type: "property" | "method" | "function";
  snippet?: string;
  detailZh: string;
  detailEn: string;
  infoZh: string;
  infoEn: string;
  permission?: string;
  boost?: number;
}

const CTX_ROOT_MEMBERS: readonly SdkMemberSpec[] = [
  {
    label: "screen",
    type: "property",
    detailZh: "ScreenApi · 读屏 / OCR / 找图",
    detailEn: "ScreenApi · UI tree / OCR / vision",
    infoZh: "读取控件树与 OCR、查找点击节点、等待元素与模板找图。",
    infoEn: "Read UI tree & OCR, find/click nodes, wait for elements & match templates.",
    permission: "device.read",
    boost: 90,
  },
  {
    label: "device",
    type: "property",
    detailZh: "DeviceApi · 设备触控与信息",
    detailEn: "DeviceApi · touch, input & info",
    infoZh: "执行点击、滑动、按键、文本输入、App 启停、剪贴板与设备信息读取。",
    infoEn: "Tap, swipe, keys, text input, app lifecycle, clipboard, shell & device info.",
    boost: 85,
  },
  {
    label: "http",
    type: "property",
    detailZh: "HttpApi · 审计 HTTP 客户端",
    detailEn: "HttpApi · audited HTTP client",
    infoZh: "L2 沙箱内唯一合法出站网络入口，支持 JSON/Form/Multipart 与 CookieJar 会话。",
    infoEn: "Sandbox outbound HTTP client with JSON, Form, Multipart & CookieJar sessions.",
    permission: "http.outbound",
    boost: 80,
  },
  {
    label: "log",
    type: "property",
    detailZh: "ScriptLogApi · 决策与调试日志",
    detailEn: "ScriptLogApi · decision & debug logs",
    infoZh:
      "写入结构化实时日志流（debug/info/warn/error/act/decide/step/child/redact），无需特殊权限。",
    infoEn:
      "Emit structured logs (debug/info/warn/error/act/decide/step/child/redact) with no permission required.",
    boost: 75,
  },
  {
    label: "store",
    type: "property",
    detailZh: "ScriptStoreApi · 隔离 KV 存储",
    detailEn: "ScriptStoreApi · isolated KV store",
    infoZh: "按脚本隔离的持久化 KV 存储，支持 TTL 过期与前缀枚举（dry-run 不落盘）。",
    infoEn: "Per-script persistent KV store with TTL & prefix listing (ephemeral in dry-run).",
    permission: "kv.rw",
    boost: 70,
  },
  {
    label: "env",
    type: "property",
    detailZh: "ScriptEnvApi · 环境变量与凭据",
    detailEn: "ScriptEnvApi · env vars & secrets",
    infoZh: "读取托管的多账号 Cookie/Token（自动日志脱敏）并支持回写失效状态。",
    infoEn: "Read managed multi-account secrets (auto-masked in logs) and report status.",
    permission: "env.read",
    boost: 68,
  },
  {
    label: "notify",
    type: "property",
    detailZh: "NotifyApi · 告警通知推送",
    detailEn: "NotifyApi · alert notifications",
    infoZh: "通过已配置的通知渠道发送告警消息（dry-run 不真实推送）。",
    infoEn: "Send alerts through configured notification channels (skipped in dry-run).",
    permission: "notify.send",
    boost: 64,
  },
  {
    label: "ai",
    type: "property",
    detailZh: "ScriptAiApi · BYOK AI 推理与视觉兜底",
    detailEn: "ScriptAiApi · BYOK AI text, vision & locate",
    infoZh:
      "调用平台托管的 OpenAI 兼容多模型池（文本问答、识图判断与屏幕元素视觉定位）；capabilities 免权限，其余需 ai.invoke。",
    infoEn:
      "Invoke configured OpenAI-compatible AI providers (text, vision, and visual element locate); capabilities is free, others require ai.invoke.",
    permission: "ai.invoke",
    boost: 62,
  },
  {
    label: "ssh",
    type: "property",
    detailZh: "ScriptSshApi · 受控远程 SSH 命令执行",
    detailEn: "ScriptSshApi · controlled remote SSH exec",
    infoZh:
      "通过平台托管的命名 SSH 主机配置执行非交互式远程命令（自动凭据脱敏、全量审计与脚本白名单校验），需 ssh.exec 权限。",
    infoEn:
      "Run non-interactive commands on managed named SSH host profiles (auto secret redaction, audit logging & script allowlist), requires ssh.exec.",
    permission: "ssh.exec",
    boost: 61,
  },
  {
    label: "crypto",
    type: "property",
    detailZh: "ScriptCryptoApi · 零权限加解密",
    detailEn: "ScriptCryptoApi · local crypto utils",
    infoZh: "Worker 本地纯计算哈希、HMAC、AES、RSA 与随机字节，无需权限。",
    infoEn: "Local hashing, HMAC, AES, RSA & random helpers with no permission needed.",
    boost: 60,
  },
  {
    label: "params",
    type: "property",
    detailZh: "只读运行参数",
    detailEn: "Readonly run parameters",
    infoZh: "由运行参数 Schema 表单传入的参数对象。",
    infoEn: "Parameters supplied from the script run form / schedule config.",
    boost: 58,
  },
  {
    label: "sleep",
    type: "method",
    snippet: "sleep(${1:1000})",
    detailZh: "(ms: number) => Promise<void>",
    detailEn: "(ms: number) => Promise<void>",
    infoZh: "可响应取消信号的固定时长休眠（请勿使用原生 setTimeout）。",
    infoEn: "Abort-aware fixed sleep (prefer over native setTimeout).",
    boost: 56,
  },
  {
    label: "sleepRandom",
    type: "method",
    snippet: "sleepRandom(${1:800}, ${2:1800})",
    detailZh: "(minMs, maxMs) => Promise<void>",
    detailEn: "(minMs, maxMs) => Promise<void>",
    infoZh: "在 [minMs, maxMs] 区间随机等待，模拟自然人工节奏。",
    infoEn: "Sleep for a random duration within [minMs, maxMs].",
    boost: 54,
  },
  {
    label: "waitForHuman",
    type: "method",
    snippet:
      'waitForHuman("${1:请完成验证后点击继续}", { title: "${2:需要人工协助}", timeoutMs: ${3:300000} })',
    detailZh: "(message, options?) => Promise<HumanInterventionResult>",
    detailEn: "(message, options?) => Promise<HumanInterventionResult>",
    infoZh: "暂停脚本并请求人工接管设备（验证码/风控弹窗），点击继续后原地恢复。",
    infoEn: "Pause script for human intervention (captcha/dialog) and resume when confirmed.",
    boost: 52,
  },
  {
    label: "signal",
    type: "property",
    detailZh: "AbortSignal · 取消信号",
    detailEn: "AbortSignal · cancellation signal",
    infoZh: "在长循环中检查 ctx.signal.aborted 以响应手动停止或超时。",
    infoEn: "Check ctx.signal.aborted in loops to respect cancellation and timeouts.",
    boost: 48,
  },
  {
    label: "run",
    type: "property",
    detailZh: "ScriptRunInfo · 本次运行元信息",
    detailEn: "ScriptRunInfo · current run metadata",
    infoZh: "包含 runId、entryId、dryRun、startedAt、targetKind、targetId 与 pilotVersion。",
    infoEn: "Contains runId, entryId, dryRun, startedAt, targetKind, targetId, and pilotVersion.",
    boost: 46,
  },
];

const CTX_SCREEN_MEMBERS: readonly SdkMemberSpec[] = [
  {
    label: "read",
    type: "method",
    snippet: 'read({ source: "${1:auto}" })',
    detailZh: "device.read · 读取屏幕快照",
    detailEn: "device.read · read screen snapshot",
    infoZh: "读取控件树/OCR 节点列表；source 为 ocr/full 时需 ocr.read。",
    infoEn: "Capture UI tree/OCR nodes; requires ocr.read when source is ocr/full.",
    permission: "device.read",
  },
  {
    label: "find",
    type: "method",
    snippet: 'find({ textContains: "${1:关键词}" }, { source: "${2:full}" })',
    detailZh: "device.read · 查找单个节点",
    detailEn: "device.read · find single node",
    infoZh: "单次读屏并按 matcher 查找首个匹配节点，未找到返回 null。",
    infoEn: "Find the first matching ScreenNode or null.",
    permission: "device.read",
  },
  {
    label: "findAll",
    type: "method",
    snippet: 'findAll({ textContains: "${1:关键词}" }, { source: "${2:full}" })',
    detailZh: "device.read · 查找全部节点",
    detailEn: "device.read · find all matching nodes",
    infoZh: "单次读屏并返回所有匹配节点数组。",
    infoEn: "Return all matching ScreenNode items from one snapshot.",
    permission: "device.read",
  },
  {
    label: "click",
    type: "method",
    snippet: 'click({ textContains: "${1:按钮}" }, { source: "${2:full}" })',
    detailZh: "device.read + device.input · 查找并点击",
    detailEn: "device.read + device.input · find & click",
    infoZh: "查找首个匹配节点并立即点击其中心点；未找到返回 null。",
    infoEn: "Find the first matching node and tap its center; returns null on miss.",
    permission: "device.input",
  },
  {
    label: "waitFor",
    type: "method",
    snippet:
      'waitFor({ textContains: "${1:关键词}" }, { source: "${2:full}", timeoutMs: ${3:5000} })',
    detailZh: "device.read · 轮询等待元素出现",
    detailEn: "device.read · wait until node appears",
    infoZh: "在 timeoutMs 内轮询等待目标节点出现，超时返回 null。",
    infoEn: "Poll until matching node appears or timeout expires.",
    permission: "device.read",
  },
  {
    label: "waitAndClick",
    type: "method",
    snippet:
      'waitAndClick({ textContains: "${1:按钮}" }, { source: "${2:full}", timeoutMs: ${3:5000} })',
    detailZh: "device.read + device.input · 等待并点击",
    detailEn: "device.read + device.input · wait & click",
    infoZh: "等待目标节点出现后立即点击中心点；超时返回 null。",
    infoEn: "Wait for matching node to appear and tap it immediately.",
    permission: "device.input",
  },
  {
    label: "waitGone",
    type: "method",
    snippet: 'waitGone({ textContains: "${1:加载中}" }, { timeoutMs: ${2:5000} })',
    detailZh: "device.read · 等待元素消失",
    detailEn: "device.read · wait until node disappears",
    infoZh: "等待加载遮罩或弹窗从画面消失；消失返回 true，超时返回 false。",
    infoEn: "Wait until matching node disappears; returns boolean.",
    permission: "device.read",
  },
  {
    label: "waitAny",
    type: "method",
    snippet:
      'waitAny({\n  ${1:ok}: { textContains: "${2:确认}" },\n  ${3:done}: { textContains: "${4:已完成}" },\n}, { source: "${5:full}", timeoutMs: ${6:8000} })',
    detailZh: "device.read · 多分支竞争等待",
    detailEn: "device.read · wait for any branch",
    infoZh: "同时监听多个 matcher 分支，首个命中返回 { key, node }。",
    infoEn: "Watch multiple named matchers and return the first { key, node } hit.",
    permission: "device.read",
  },
  {
    label: "scrollUntil",
    type: "method",
    snippet:
      'scrollUntil({ textContains: "${1:目标文本}" }, { direction: "${2:down}", maxSwipes: ${3:6}, source: "${4:full}" })',
    detailZh: "device.read + device.input · 边滚边找",
    detailEn: "device.read + device.input · scroll until found",
    infoZh: "未命中时自动按方向滚屏并重新读屏，直到找到或达到 maxSwipes。",
    infoEn: "Scroll repeatedly until a matching node is found or maxSwipes reached.",
    permission: "device.input",
  },
  {
    label: "findImage",
    type: "method",
    snippet: 'findImage("${1:assets/icon.png}", { threshold: ${2:0.85} })',
    detailZh: "device.read · 模板图匹配",
    detailEn: "device.read · template image match",
    infoZh: "按脚本包内相对路径（如 assets/*.png）或 Uint8Array 查找图标。",
    infoEn: "Locate a template image (bundle asset path or Uint8Array) on screen.",
    permission: "device.read",
  },
  {
    label: "findAllImages",
    type: "method",
    snippet: 'findAllImages("${1:assets/icon.png}", { threshold: ${2:0.85} })',
    detailZh: "device.read · 查找全部模板图",
    detailEn: "device.read · find all template matches",
    infoZh: "返回屏幕中所有匹配该模板图的位置列表（已 NMS 去重）。",
    infoEn: "Return all non-overlapping matches for a template image.",
    permission: "device.read",
  },
  {
    label: "waitImage",
    type: "method",
    snippet: 'waitImage("${1:assets/icon.png}", { threshold: ${2:0.85}, timeoutMs: ${3:5000} })',
    detailZh: "device.read · 等待模板图出现",
    detailEn: "device.read · wait for template image",
    infoZh: "轮询等待模板图出现，超时返回 null。",
    infoEn: "Poll until template image appears on screen.",
    permission: "device.read",
  },
  {
    label: "hierarchy",
    type: "method",
    snippet: "hierarchy()",
    detailZh: "device.read · 原始控件树 XML",
    detailEn: "device.read · raw UI hierarchy XML",
    infoZh: "返回当前界面的原始控件层级 XML。",
    infoEn: "Return raw UI hierarchy XML dump.",
    permission: "device.read",
  },
];

const CTX_DEVICE_MEMBERS: readonly SdkMemberSpec[] = [
  {
    label: "click",
    type: "method",
    snippet: "click(${1:x}, ${2:y})",
    detailZh: "device.input · 单击坐标",
    detailEn: "device.input · tap coordinates",
    infoZh: "在指定屏幕像素坐标执行单击。",
    infoEn: "Tap at logical screen coordinates (x, y).",
    permission: "device.input",
  },
  {
    label: "longClick",
    type: "method",
    snippet: "longClick(${1:x}, ${2:y}, ${3:600})",
    detailZh: "device.input · 长按坐标",
    detailEn: "device.input · long-press coordinates",
    infoZh: "长按指定坐标，默认 600ms。",
    infoEn: "Long-press at (x, y), default 600ms.",
    permission: "device.input",
  },
  {
    label: "doubleClick",
    type: "method",
    snippet: "doubleClick(${1:x}, ${2:y})",
    detailZh: "device.input · 双击坐标",
    detailEn: "device.input · double-tap coordinates",
    infoZh: "双击指定坐标，默认间隔 80ms。",
    infoEn: "Double-tap at (x, y), default interval 80ms.",
    permission: "device.input",
  },
  {
    label: "swipe",
    type: "method",
    snippet: "swipe(${1:x1}, ${2:y1}, ${3:x2}, ${4:y2}, ${5:0.4})",
    detailZh: "device.input · 两点滑动",
    detailEn: "device.input · swipe between points",
    infoZh: "从 (x1, y1) 滑动到 (x2, y2)，可选 durationSec 与 mode('drag'|'fling')。",
    infoEn: "Swipe from (x1, y1) to (x2, y2) with optional durationSec and mode.",
    permission: "device.input",
  },
  {
    label: "swipePoints",
    type: "method",
    snippet: "swipePoints([[${1:x1}, ${2:y1}], [${3:x2}, ${4:y2}]], ${5:0.5})",
    detailZh: "device.input · 多点轨迹滑动",
    detailEn: "device.input · multi-point gesture",
    infoZh: "沿多段坐标点序列连续滑动。",
    infoEn: "Perform a continuous swipe through multiple [x, y] points.",
    permission: "device.input",
  },
  {
    label: "scroll",
    type: "method",
    snippet: 'scroll("${1:down}", ${2:0.5})',
    detailZh: "device.input · 语义方向滚屏",
    detailEn: "device.input · directional scroll",
    infoZh: '按阅读方向滚动（"up" | "down" | "left" | "right"），自动适配分辨率。',
    infoEn: 'Scroll in content direction ("up" | "down" | "left" | "right").',
    permission: "device.input",
  },
  {
    label: "back",
    type: "method",
    snippet: "back()",
    detailZh: "device.input · 返回键/手势",
    detailEn: "device.input · navigate back",
    infoZh: "执行系统返回操作。",
    infoEn: "Perform system back navigation.",
    permission: "device.input",
  },
  {
    label: "home",
    type: "method",
    snippet: "home()",
    detailZh: "device.input · 回到桌面",
    detailEn: "device.input · go home",
    infoZh: "返回系统主屏幕。",
    infoEn: "Return to device home screen.",
    permission: "device.input",
  },
  {
    label: "pressKey",
    type: "method",
    snippet: 'pressKey("${1:return}")',
    detailZh: "device.input · 跨平台按键",
    detailEn: "device.input · press logical key",
    infoZh: '按下统一键名："return" | "enter" | "back" | "home" | "tab" | "delete" | "space"。',
    infoEn:
      'Press cross-platform key: "return" | "enter" | "back" | "home" | "tab" | "delete" | "space".',
    permission: "device.input",
  },
  {
    label: "app",
    type: "property",
    detailZh: "DeviceAppApi · 应用启停与 DeepLink",
    detailEn: "DeviceAppApi · app lifecycle & URLs",
    infoZh: "包含 start、stop、openUrl 与 waitFor。",
    infoEn: "Provides start, stop, openUrl, and waitFor.",
  },
  {
    label: "clipboard",
    type: "property",
    detailZh: "DeviceClipboardApi · 设备剪贴板",
    detailEn: "DeviceClipboardApi · device clipboard",
    infoZh: "读写设备剪贴板（get 需 device.read，set 需 device.input）。",
    infoEn: "Read/write device clipboard (get: device.read, set: device.input).",
  },
  {
    label: "inputText",
    type: "method",
    snippet: 'inputText("${1:文本}", { clear: ${2:false} })',
    detailZh: "device.input · 输入文本",
    detailEn: "device.input · type text",
    infoZh: "向当前聚焦输入框写入文本；传 { clear: true } 会先清空。",
    infoEn: "Input text into focused field; pass { clear: true } to clear first.",
    permission: "device.input",
  },
  {
    label: "clearText",
    type: "method",
    snippet: "clearText()",
    detailZh: "device.input · 清空输入框",
    detailEn: "device.input · clear focused input",
    infoZh: "清空当前聚焦输入框内容。",
    infoEn: "Clear the currently focused input field.",
    permission: "device.input",
  },
  {
    label: "shell",
    type: "method",
    snippet: 'shell("${1:dumpsys battery | head -n 5}")',
    detailZh: "device.shell · 执行设备 Shell",
    detailEn: "device.shell · run device shell",
    infoZh: "高危权限：在 Android 设备执行受控 adb shell 命令。",
    infoEn: "High-risk: execute an adb shell command on Android devices.",
    permission: "device.shell",
  },
  {
    label: "info",
    type: "method",
    snippet: "info()",
    detailZh: "device.read · 读取设备信息",
    detailEn: "device.read · get device info",
    infoZh: "返回 { deviceId, platform, name, width, height }。",
    infoEn: "Return { deviceId, platform, name, width, height }.",
    permission: "device.read",
  },
  {
    label: "size",
    type: "method",
    snippet: "size()",
    detailZh: "device.read · 屏幕逻辑宽高",
    detailEn: "device.read · screen dimensions",
    infoZh: "返回当前屏幕 { width, height }。",
    infoEn: "Return logical screen { width, height }.",
    permission: "device.read",
  },
  {
    label: "currentApp",
    type: "method",
    snippet: "currentApp()",
    detailZh: "device.read · 当前前台包名",
    detailEn: "device.read · foreground app ID",
    infoZh: "返回当前前台应用包名或 iOS Bundle ID。",
    infoEn: "Return foreground package name or iOS Bundle ID.",
    permission: "device.read",
  },
  {
    label: "screenshot",
    type: "method",
    snippet: "screenshot()",
    detailZh: "device.read · 实时截图字节",
    detailEn: "device.read · raw screenshot bytes",
    infoZh: "返回当前画面原始二进制截图（Uint8Array）。",
    infoEn: "Capture current screen as raw Uint8Array bytes.",
    permission: "device.read",
  },
];

const CTX_DEVICE_APP_MEMBERS: readonly SdkMemberSpec[] = [
  {
    label: "start",
    type: "method",
    snippet: 'start("${1:com.example.app}")',
    detailZh: "device.input · 启动应用",
    detailEn: "device.input · launch app",
    infoZh: "按包名/Bundle ID 启动应用，可选传入 DeepLink URL。",
    infoEn: "Start app by packageName / bundleId, optionally with a deep link URL.",
    permission: "device.input",
  },
  {
    label: "stop",
    type: "method",
    snippet: 'stop("${1:com.example.app}")',
    detailZh: "device.input · 强制停止应用",
    detailEn: "device.input · force-stop app",
    infoZh: "强制停止指定包名/Bundle ID 的应用。",
    infoEn: "Force-stop the specified application.",
    permission: "device.input",
  },
  {
    label: "openUrl",
    type: "method",
    snippet: 'openUrl("${1:https://example.com}")',
    detailZh: "device.input · 打开 URL/DeepLink",
    detailEn: "device.input · open URL / deep link",
    infoZh: "打开深度链接或网页 URL；iOS 可选传 packageName。",
    infoEn: "Open a deep link or web URL; optional bundleId on iOS.",
    permission: "device.input",
  },
  {
    label: "waitFor",
    type: "method",
    snippet: 'waitFor("${1:com.example.app}", ${2:10000})',
    detailZh: "device.read · 等待应用进入前台",
    detailEn: "device.read · wait for app foreground",
    infoZh: "轮询等待目标应用（支持正则）切到前台，超时返回 false。",
    infoEn: "Poll until target app (string or RegExp) reaches foreground.",
    permission: "device.read",
  },
];

const CTX_DEVICE_CLIPBOARD_MEMBERS: readonly SdkMemberSpec[] = [
  {
    label: "get",
    type: "method",
    snippet: "get()",
    detailZh: "device.read · 读取剪贴板",
    detailEn: "device.read · read clipboard",
    infoZh: "读取当前设备剪贴板文本内容。",
    infoEn: "Read current device clipboard text.",
    permission: "device.read",
  },
  {
    label: "set",
    type: "method",
    snippet: 'set("${1:text}")',
    detailZh: "device.input · 写入剪贴板",
    detailEn: "device.input · write clipboard",
    infoZh: "向设备剪贴板写入文本。",
    infoEn: "Write text to the device clipboard.",
    permission: "device.input",
  },
];

const CTX_HTTP_MEMBERS: readonly SdkMemberSpec[] = [
  {
    label: "fetch",
    type: "method",
    snippet: 'fetch("${1:https://api.example.com}", { method: "${2:GET}" })',
    detailZh: "http.outbound · 发起 HTTP 请求",
    detailEn: "http.outbound · perform HTTP request",
    infoZh:
      "经宿主审计代理发起请求，支持 impersonate（chrome/firefox/okhttp/ios18）模拟浏览器 TLS/HTTP2 指纹，返回 { status, ok, headers, text, bytes?, setCookies? }。",
    infoEn:
      "Send an audited HTTP request with optional TLS/HTTP2 impersonation (chrome/firefox/okhttp/ios18), returning { status, ok, headers, text, bytes? }.",
    permission: "http.outbound",
  },
  {
    label: "getJson",
    type: "method",
    snippet: 'getJson("${1:https://api.example.com}")',
    detailZh: "http.outbound · GET 并解析 JSON",
    detailEn: "http.outbound · GET & parse JSON",
    infoZh: "发起 GET 请求并直接解析 JSON 响应（非 2xx 抛错）。",
    infoEn: "GET URL and parse JSON response (throws on non-2xx).",
    permission: "http.outbound",
  },
  {
    label: "postJson",
    type: "method",
    snippet: 'postJson("${1:https://api.example.com}", { ${2} })',
    detailZh: "http.outbound · POST JSON 并解析",
    detailEn: "http.outbound · POST JSON & parse",
    infoZh: "发送 JSON 请求体并解析 JSON 响应。",
    infoEn: "POST JSON body and parse JSON response.",
    permission: "http.outbound",
  },
  {
    label: "postForm",
    type: "method",
    snippet: 'postForm("${1:https://api.example.com}", { ${2:key}: "${3:value}" })',
    detailZh: "http.outbound · POST 表单",
    detailEn: "http.outbound · POST URL-encoded form",
    infoZh: "发送 application/x-www-form-urlencoded 表单请求。",
    infoEn: "POST application/x-www-form-urlencoded form fields.",
    permission: "http.outbound",
  },
  {
    label: "postMultipart",
    type: "method",
    snippet:
      'postMultipart("${1:https://api.example.com}", [{ name: "${2:file}", value: ${3:bytes}, filename: "${4:a.png}" }])',
    detailZh: "http.outbound · Multipart 上传",
    detailEn: "http.outbound · POST multipart/form-data",
    infoZh: "发送 multipart/form-data 请求，支持文本与 Uint8Array 文件。",
    infoEn: "Send multipart/form-data parts (strings or Uint8Array).",
    permission: "http.outbound",
  },
  {
    label: "createSession",
    type: "method",
    snippet: 'createSession({ baseUrl: "${1:https://api.example.com}" })',
    detailZh: "http.outbound · 创建带 CookieJar 会话",
    detailEn: "http.outbound · create CookieJar session",
    infoZh:
      "创建自动管理 Cookie、默认请求头与会话级 TLS/HTTP2 指纹模拟（impersonate）的 HTTP 会话实例。",
    infoEn:
      "Create an HTTP session with built-in CookieJar, default headers & optional session-level TLS/HTTP2 impersonation.",
    permission: "http.outbound",
  },
];

const CTX_STORE_MEMBERS: readonly SdkMemberSpec[] = [
  {
    label: "get",
    type: "method",
    snippet: 'get("${1:key}")',
    detailZh: "kv.rw · 读取 KV",
    detailEn: "kv.rw · get value by key",
    infoZh: "读取脚本隔离 KV 中的键值，不存在或已过期返回 undefined。",
    infoEn: "Read a value from script-isolated KV storage.",
    permission: "kv.rw",
  },
  {
    label: "set",
    type: "method",
    snippet: 'set("${1:key}", ${2:value}, { ttlSec: ${3:86400} })',
    detailZh: "kv.rw · 写入 KV（支持 TTL）",
    detailEn: "kv.rw · set value (optional TTL)",
    infoZh: "写入可 JSON 序列化的值，可选通过 { ttlSec } 设置过期秒数。",
    infoEn: "Persist a JSON-serializable value with optional { ttlSec }.",
    permission: "kv.rw",
  },
  {
    label: "delete",
    type: "method",
    snippet: 'delete("${1:key}")',
    detailZh: "kv.rw · 删除键",
    detailEn: "kv.rw · delete key",
    infoZh: "删除指定键，返回是否实际删除。",
    infoEn: "Delete a key; returns true if it existed.",
    permission: "kv.rw",
  },
  {
    label: "list",
    type: "method",
    snippet: 'list("${1:prefix:}")',
    detailZh: "kv.rw · 按前缀枚举键值",
    detailEn: "kv.rw · list keys by prefix",
    infoZh: "枚举当前脚本命名空间下所有未过期键值。",
    infoEn: "List all non-expired key/value pairs matching an optional prefix.",
    permission: "kv.rw",
  },
];

const CTX_ENV_MEMBERS: readonly SdkMemberSpec[] = [
  {
    label: "get",
    type: "method",
    snippet: 'get("${1:ENV_NAME}")',
    detailZh: "env.read · 读取首条启用凭据",
    detailEn: "env.read · get first enabled secret",
    infoZh: "读取同名第一条已启用凭据值，日志中自动脱敏为 ***。",
    infoEn: "Read the first enabled credential for name (auto-masked in logs).",
    permission: "env.read",
  },
  {
    label: "list",
    type: "method",
    snippet: 'list("${1:ENV_NAME}")',
    detailZh: "env.read · 读取全部多账号凭据",
    detailEn: "env.read · list all enabled entries",
    infoZh: "返回同名全部已启用条目数组（含 id/name/value/remark/status）。",
    infoEn: "Return all enabled credential entries for multi-account iteration.",
    permission: "env.read",
  },
  {
    label: "markStatus",
    type: "method",
    snippet: 'markStatus(${1:entry.id}, "${2:expired}", "${3:401 Cookie 已过期}")',
    detailZh: "env.status · 回写凭据状态",
    detailEn: "env.status · report credential status",
    infoZh: '将凭据标记为 "active" | "expired" | "invalid" 并在面板告警。',
    infoEn: 'Update credential status to "active" | "expired" | "invalid".',
    permission: "env.status",
  },
  {
    label: "markCurrent",
    type: "method",
    snippet: 'markCurrent("${1:expired}", "${2:401 Cookie 已过期}")',
    detailZh: "env.status · 回写当前多账号凭据状态",
    detailEn: "env.status · report current account credential status",
    infoZh:
      "在声明 manifest.accountEnv 的脚本中回写当前账号的状态，无需手动传 envId；未声明时静默跳过。",
    infoEn:
      "Update the current account's credential status in manifest.accountEnv scripts without passing envId.",
    permission: "env.status",
  },
  {
    label: "set",
    type: "method",
    snippet: 'set("${1:ENV_NAME}", ${2:freshValue})',
    detailZh: "env.write · 受控写回凭据值",
    detailEn: "env.write · write back credential value",
    infoZh:
      "受控写回白名单（accountEnv/allowedEnv）内环境变量的新值并自动重置为 active；写入值立即加入脱敏表，dry-run 仅作用于内存不落盘。",
    infoEn:
      "Write a refreshed value for an allowlisted env var and reset status to active; immediately redacted in logs and kept in memory during dry-run.",
    permission: "env.write",
  },
  {
    label: "setCurrent",
    type: "method",
    snippet: "setCurrent(${1:freshValue})",
    detailZh: "env.write · 写回当前账号新凭据",
    detailEn: "env.write · write back current account credential",
    infoZh:
      "在 accountEnv / 跨模态恢复场景下直接写回当前账号的新凭据值并重置状态为 active，无需手动传 envId。",
    infoEn:
      "Overwrite the active account's credential value and reset status to active (ideal for cross-modal recovery scripts).",
    permission: "env.write",
  },
];

const CTX_LOG_MEMBERS: readonly SdkMemberSpec[] = [
  {
    label: "info",
    type: "method",
    snippet: 'info("${1:消息}", { ${2} })',
    detailZh: "(message, meta?) => void",
    detailEn: "(message, meta?) => void",
    infoZh: "写入普通运行日志，可选附带结构化 meta。",
    infoEn: "Write an info log line with optional structured metadata.",
  },
  {
    label: "debug",
    type: "method",
    snippet: 'debug("${1:调试信息}", { ${2} })',
    detailZh: "(message, meta?) => void",
    detailEn: "(message, meta?) => void",
    infoZh: "写入调试层日志。",
    infoEn: "Write a debug-level log line.",
  },
  {
    label: "warn",
    type: "method",
    snippet: 'warn("${1:警告}", { ${2} })',
    detailZh: "(message, meta?) => void",
    detailEn: "(message, meta?) => void",
    infoZh: "写入警告级别日志。",
    infoEn: "Write a warning log line.",
  },
  {
    label: "error",
    type: "method",
    snippet: 'error("${1:错误}", { ${2} })',
    detailZh: "(message, meta?) => void",
    detailEn: "(message, meta?) => void",
    infoZh: "写入错误级别日志。",
    infoEn: "Write an error log line.",
  },
  {
    label: "act",
    type: "method",
    snippet: 'act("${1:执行动作}", "${2:触发原因}")',
    detailZh: "(action, reason?, meta?) => void",
    detailEn: "(action, reason?, meta?) => void",
    infoZh: "记录关键动作及可选原因（reason），便于历史回放排障。",
    infoEn: "Record an action log entry with an optional reason.",
  },
  {
    label: "decide",
    type: "method",
    snippet: 'decide("${1:决策结论}", "${2:判定依据}")',
    detailZh: "(decision, reason?, meta?) => void",
    detailEn: "(decision, reason?, meta?) => void",
    infoZh: "记录关键判定结论及可选依据（reason）。",
    infoEn: "Record a decision log entry with an optional reason.",
  },
  {
    label: "step",
    type: "method",
    snippet: 'step("${1:步骤名称}", async () => {\n  ${2}\n})',
    detailZh: "<T>(title, fn, meta?) => Promise<T>",
    detailEn: "<T>(title, fn, meta?) => Promise<T>",
    infoZh: "将一段逻辑包裹为可嵌套步骤，自动记录开始、耗时与异常，并为内部日志附带 step 路径。",
    infoEn:
      "Wrap a block as a nestable step, auto-logging start, duration, and errors with step path context.",
  },
  {
    label: "child",
    type: "method",
    snippet: 'child({ ${1:module}: "${2:checkin}" })',
    detailZh: "(bindings) => ScriptLogApi",
    detailEn: "(bindings) => ScriptLogApi",
    infoZh: "创建自动附带固定上下文（bindings）的子日志器。",
    infoEn: "Create a child logger that attaches default metadata bindings to every entry.",
  },
  {
    label: "redact",
    type: "method",
    snippet: "redact(${1:secretValue})",
    detailZh: "(secret: string) => void",
    detailEn: "(secret: string) => void",
    infoZh: "动态注册敏感字符串（如运行期换取的 token），后续日志中自动脱敏为 ***。",
    infoEn:
      "Register a runtime secret (e.g. a fetched token) to be auto-masked as *** in subsequent logs.",
  },
];

const CTX_NOTIFY_MEMBERS: readonly SdkMemberSpec[] = [
  {
    label: "send",
    type: "method",
    snippet: 'send({ title: "${1:告警标题}", body: "${2:告警正文}", level: "${3:info}" })',
    detailZh: "notify.send · 发送多渠道通知",
    detailEn: "notify.send · send notification",
    infoZh: "推送纯文本或结构化通知（dry-run 下仅记录日志不真实推送）。",
    infoEn: "Send a text or structured notification (logged only in dry-run).",
    permission: "notify.send",
  },
  {
    label: "waitForApproval",
    type: "method",
    snippet:
      'waitForApproval({ title: "${1:确认执行操作}", body: "${2:是否继续执行当前任务？}", actions: [{ id: "approve", label: "${3:确认执行}", style: "primary" }, { id: "cancel", label: "${4:取消}" }], timeoutMs: ${5:300000} })',
    detailZh: "notify.send · 推送可交互审批并阻塞等待决策",
    detailEn: "notify.send · send interactive approval & wait",
    infoZh:
      "发送必达审批通知（绕过静默期与规则过滤），阻塞等待用户在通知栏按钮或审批中心做出选择（支持超时期限与运行中止联动）。",
    infoEn:
      "Send a guaranteed-delivery approval request (bypasses quiet hours & rules) and block until the user chooses an action or timeout expires.",
    permission: "notify.send",
  },
  {
    label: "requestApproval",
    type: "method",
    snippet:
      'requestApproval({ title: "${1:确认执行操作}", body: "${2:是否继续执行后续脚本？}", actions: [{ id: "approve", label: "${3:确认执行}", style: "primary", runScript: { scriptId: "${4:target-script}" } }, { id: "cancel", label: "${5:取消}" }], ttlMs: ${6:86400000} })',
    detailZh: "notify.send · 发送异步审批并在批准后触发目标脚本",
    detailEn: "notify.send · fire-and-forget approval with script trigger",
    infoZh:
      "发送必达审批通知后立即返回 approvalId，脚本无需常驻等待；用户在 TTL 内点击配置了 runScript 的按钮时自动触发目标脚本。",
    infoEn:
      "Send a guaranteed-delivery approval request and return approvalId immediately; clicking an action with runScript triggers that script asynchronously.",
    permission: "notify.send",
  },
];

const CTX_CRYPTO_MEMBERS: readonly SdkMemberSpec[] = [
  {
    label: "md5",
    type: "method",
    snippet: 'md5(${1:data}, "${2:hex}")',
    detailZh: "(data, encoding?) => string",
    detailEn: "(data, encoding?) => string",
    infoZh: "计算 MD5 摘要（hex 或 base64）。",
    infoEn: "Compute MD5 digest (hex or base64).",
  },
  {
    label: "sha1",
    type: "method",
    snippet: 'sha1(${1:data}, "${2:hex}")',
    detailZh: "(data, encoding?) => string",
    detailEn: "(data, encoding?) => string",
    infoZh: "计算 SHA-1 摘要。",
    infoEn: "Compute SHA-1 digest.",
  },
  {
    label: "sha256",
    type: "method",
    snippet: 'sha256(${1:data}, "${2:hex}")',
    detailZh: "(data, encoding?) => string",
    detailEn: "(data, encoding?) => string",
    infoZh: "计算 SHA-256 摘要。",
    infoEn: "Compute SHA-256 digest.",
  },
  {
    label: "sha512",
    type: "method",
    snippet: 'sha512(${1:data}, "${2:hex}")',
    detailZh: "(data, encoding?) => string",
    detailEn: "(data, encoding?) => string",
    infoZh: "计算 SHA-512 摘要。",
    infoEn: "Compute SHA-512 digest.",
  },
  {
    label: "hmac",
    type: "method",
    snippet: 'hmac("${1:sha256}", ${2:key}, ${3:data}, "${4:hex}")',
    detailZh: "(alg, key, data, encoding?) => string",
    detailEn: "(alg, key, data, encoding?) => string",
    infoZh: "计算 HMAC 签名（支持 md5/sha1/sha256/sha512）。",
    infoEn: "Compute HMAC signature (md5/sha1/sha256/sha512).",
  },
  {
    label: "aesEncrypt",
    type: "method",
    snippet: 'aesEncrypt(${1:plaintext}, ${2:key}, { algorithm: "${3:aes-256-gcm}" })',
    detailZh: "(plaintext, key, opts?) => AesEncryptResult",
    detailEn: "(plaintext, key, opts?) => AesEncryptResult",
    infoZh: "AES 加密（支持 CBC/ECB/GCM），返回 { ciphertext, iv?, authTag? }。",
    infoEn: "AES encrypt (CBC/ECB/GCM), returns { ciphertext, iv?, authTag? }.",
  },
  {
    label: "aesDecrypt",
    type: "method",
    snippet:
      'aesDecrypt(${1:ciphertext}, ${2:key}, { algorithm: "${3:aes-256-gcm}", iv: ${4:iv}, authTag: ${5:authTag} })',
    detailZh: "(ciphertext, key, opts?) => string",
    detailEn: "(ciphertext, key, opts?) => string",
    infoZh: "AES 解密为 UTF-8 明文。",
    infoEn: "AES decrypt to UTF-8 plaintext.",
  },
  {
    label: "rsaEncrypt",
    type: "method",
    snippet: "rsaEncrypt(${1:plaintext}, ${2:publicKeyPem})",
    detailZh: "(plaintext, publicKeyPem, opts?) => string",
    detailEn: "(plaintext, publicKeyPem, opts?) => string",
    infoZh: "RSA 公钥加密（默认 OAEP-SHA256，可选 pkcs1）。",
    infoEn: "RSA public-key encrypt (OAEP-SHA256 by default, optional pkcs1).",
  },
  {
    label: "randomUUID",
    type: "method",
    snippet: "randomUUID()",
    detailZh: "() => string",
    detailEn: "() => string",
    infoZh: "生成标准 UUID v4。",
    infoEn: "Generate a random UUID v4.",
  },
  {
    label: "randomBytes",
    type: "method",
    snippet: 'randomBytes(${1:16}, "${2:hex}")',
    detailZh: "(size, encoding?) => string",
    detailEn: "(size, encoding?) => string",
    infoZh: "生成指定字节数的随机十六进制或 Base64 字符串。",
    infoEn: "Generate random bytes encoded as hex or base64.",
  },
];

const CTX_RUN_MEMBERS: readonly SdkMemberSpec[] = [
  {
    label: "runId",
    type: "property",
    detailZh: "string · 运行 ID",
    detailEn: "string · run ID",
    infoZh: "本次执行的唯一运行 ID。",
    infoEn: "Unique ID of the current run.",
  },
  {
    label: "entryId",
    type: "property",
    detailZh: "string | undefined · 子入口 ID",
    detailEn: "string | undefined · entry ID",
    infoZh: "多入口套件中当前执行的入口 ID。",
    infoEn: "Active entry ID in multi-entry suites.",
  },
  {
    label: "dryRun",
    type: "property",
    detailZh: "boolean · 是否演练模式",
    detailEn: "boolean · dry-run mode",
    infoZh: "为 true 时表示当前处于试运行/演练模式。",
    infoEn: "True when running in dry-run mode.",
  },
  {
    label: "startedAt",
    type: "property",
    detailZh: "number · 启动时间戳(ms)",
    detailEn: "number · start timestamp (ms)",
    infoZh: "本次运行开始的 Unix 毫秒时间戳。",
    infoEn: "Unix timestamp in ms when this run started.",
  },
  {
    label: "targetKind",
    type: "property",
    detailZh: '"device" | "headless" | undefined',
    detailEn: '"device" | "headless" | undefined',
    infoZh: "当前运行目标类型（真机设备或无设备 Headless）。",
    infoEn: "Execution target kind: device or headless.",
  },
  {
    label: "targetId",
    type: "property",
    detailZh: "string | undefined · 目标 ID",
    detailEn: "string | undefined · target ID",
    infoZh: "当前运行目标 ID（设备 ID 或 headless:default）。",
    infoEn: "Active execution target ID (device ID or headless:default).",
  },
  {
    label: "pilotVersion",
    type: "property",
    detailZh: "string · 宿主 Pilotlight 版本号",
    detailEn: "string · host Pilotlight version",
    infoZh: "当前宿主的 Pilotlight SemVer 版本号，用于运行期能力探测与版本兼容判断。",
    infoEn: "Current host Pilotlight SemVer version for runtime capability detection.",
  },
  {
    label: "account",
    type: "property",
    detailZh: "ScriptRunAccountInfo | undefined · 当前账号信息",
    detailEn: "ScriptRunAccountInfo | undefined · active account metadata",
    infoZh: "声明 manifest.accountEnv 后自动注入当前账号元数据（envId、envName、remark、tags）。",
    infoEn:
      "Injected active account metadata (envId, envName, remark, tags) for manifest.accountEnv scripts.",
  },
  {
    label: "setOutput",
    type: "method",
    snippet: "setOutput({ ${1:key}: ${2:value} })",
    detailZh: "(data: Record<string, unknown>) => void · 写入结构化产出",
    detailEn: "(data: Record<string, unknown>) => void · set structured run output",
    infoZh:
      "增量合并本次运行的结构化产出（上限 64 KB，自动脱敏），展示在历史卡片、多账号汇总表并可供通知模板 {{output.xxx}} 引用。",
    infoEn:
      "Incrementally merges structured output (64 KB max, auto-redacted) shown in history cards, batch summaries, and {{output.xxx}} notification templates.",
  },
  {
    label: "saveArtifact",
    type: "method",
    snippet: 'saveArtifact("${1:result.png}", ${2:bytes}, "${3:image/png}")',
    detailZh: "(name, content, mimeType?) => Promise<ScriptArtifactInfo> · 保存运行附件",
    detailEn: "(name, content, mimeType?) => Promise<ScriptArtifactInfo> · save run artifact",
    infoZh:
      "保存关键截图、JSON 或 CSV 附件到本次运行目录，随历史清理策略自动过期删除（单文件上限 5 MB，单次最多 10 个）。",
    infoEn:
      "Saves screenshots, JSON, or CSV artifacts for this run with automatic retention cleanup (5 MB/file, up to 10 files/run).",
  },
];

const CTX_SIGNAL_MEMBERS: readonly SdkMemberSpec[] = [
  {
    label: "aborted",
    type: "property",
    detailZh: "boolean · 是否已中止",
    detailEn: "boolean · whether aborted",
    infoZh: "用户手动停止或脚本超时后变为 true。",
    infoEn: "Becomes true when the run is cancelled or timed out.",
  },
  {
    label: "reason",
    type: "property",
    detailZh: "unknown · 中止原因",
    detailEn: "unknown · abort reason",
    infoZh: "AbortSignal 附带的中止原因。",
    infoEn: "Reason attached to the AbortSignal.",
  },
];

const CTX_AI_MEMBERS: readonly SdkMemberSpec[] = [
  {
    label: "capabilities",
    type: "method",
    snippet: "capabilities()",
    detailZh: "() => Promise<ScriptAiCapabilities> · 免权限探测",
    detailEn: "() => Promise<ScriptAiCapabilities> · probe without permission",
    infoZh:
      "免权限探测当前平台可用 AI 能力与配额（{ text, vision, remainingCalls, maxCallsPerRun, tiers }），供脚本做优雅降级。",
    infoEn:
      "Check available AI capabilities & quota ({ text, vision, remainingCalls, maxCallsPerRun, tiers }) for graceful fallback without requiring ai.invoke.",
  },
  {
    label: "ask",
    type: "method",
    snippet: 'ask("${1:请根据以下文本提取关键信息}", { json: ${2:true}, tier: "${3:fast}" })',
    detailZh: "ai.invoke · 文本问答 / 结构化提取",
    detailEn: "ai.invoke · text / structured JSON query",
    infoZh:
      "调用文本模型进行问答或 JSON 提取（支持 json / jsonSchema / tier / reasoning / system，自动路由转移、剥离思考标签与入参脱敏）。",
    infoEn:
      "Query a text model with optional json/jsonSchema/tier/reasoning/system, automatic routing/failover, reasoning extraction, and secret redaction.",
    permission: "ai.invoke",
  },
  {
    label: "vision",
    type: "method",
    snippet: 'vision("${1:判断当前页面是否出现广告弹窗并给出关闭方式}", { json: ${2:true} })',
    detailZh: "ai.invoke · 视觉理解（可自动截图）",
    detailEn: "ai.invoke · vision analysis (auto-screenshot)",
    infoZh:
      "将当前屏幕截图或自定义 image 字节发给视觉模型理解；未传 image 时自动截屏（需 device.read），支持 reasoning。无视觉模型时抛 AI_VISION_NOT_CONFIGURED / AI_VISION_UNSUPPORTED。",
    infoEn:
      "Analyze a screenshot or custom image bytes with a vision model; auto-captures screen when image is omitted (requires device.read), supports reasoning.",
    permission: "ai.invoke",
  },
  {
    label: "locate",
    type: "method",
    snippet: 'locate("${1:弹窗右上角透明关闭按钮}", { minConfidence: ${2:0.6} })',
    detailZh: "ai.invoke · 视觉定位屏幕元素坐标",
    detailEn: "ai.invoke · visually locate UI element",
    infoZh:
      "在传统控件树/OCR 失效时用视觉模型定位目标元素，自动换算为设备像素坐标 { found, x?, y?, normalizedX?, normalizedY?, confidence, reason?, reasoning?, failoverFrom? }。",
    infoEn:
      "Locate a UI element visually when tree/OCR fails; returns { found, x?, y?, normalizedX?, normalizedY?, confidence, reason?, reasoning?, failoverFrom? }.",
    permission: "ai.invoke",
  },
];

const CTX_SSH_MEMBERS: readonly SdkMemberSpec[] = [
  {
    label: "exec",
    type: "method",
    snippet: 'exec("${1:prod-server}", "${2:uptime}")',
    detailZh: "ssh.exec · 在托管 SSH 主机执行命令",
    detailEn: "ssh.exec · run command on managed SSH host",
    infoZh:
      "按主机配置名称（严禁传裸 IP 或 ID）执行单次非交互式远程命令，返回 { exitCode, signal?, stdout, stderr, durationMs, truncated, dryRun? }；支持 cwd、env、timeoutMs、maxOutputBytes。",
    infoEn:
      "Execute a non-interactive command on a named SSH profile (never raw host/IP or ID), returning { exitCode, signal?, stdout, stderr, durationMs, truncated, dryRun? }; supports cwd, env, timeoutMs, maxOutputBytes.",
    permission: "ssh.exec",
  },
];

const MEMBER_MAP: Record<string, readonly SdkMemberSpec[]> = {
  ctx: CTX_ROOT_MEMBERS,
  "ctx.screen": CTX_SCREEN_MEMBERS,
  "ctx.device": CTX_DEVICE_MEMBERS,
  "ctx.device.app": CTX_DEVICE_APP_MEMBERS,
  "ctx.device.clipboard": CTX_DEVICE_CLIPBOARD_MEMBERS,
  "ctx.http": CTX_HTTP_MEMBERS,
  "ctx.store": CTX_STORE_MEMBERS,
  "ctx.env": CTX_ENV_MEMBERS,
  "ctx.log": CTX_LOG_MEMBERS,
  "ctx.notify": CTX_NOTIFY_MEMBERS,
  "ctx.ai": CTX_AI_MEMBERS,
  "ctx.ssh": CTX_SSH_MEMBERS,
  "ctx.crypto": CTX_CRYPTO_MEMBERS,
  "ctx.run": CTX_RUN_MEMBERS,
  "ctx.signal": CTX_SIGNAL_MEMBERS,
};

const TOP_LEVEL_SNIPPETS: readonly SdkMemberSpec[] = [
  {
    label: "defineScript",
    type: "function",
    snippet:
      'defineScript({\n  async run(ctx) {\n    ${1:// 脚本逻辑}\n    return { status: "done", summary: "${2:执行完成}" };\n  },\n})',
    detailZh: "@pilot/script-sdk · 定义通用脚本入口",
    detailEn: "@pilot/script-sdk · define script entry",
    infoZh: "定义 Pilotlight 自动化脚本入口。",
    infoEn: "Define a Pilotlight automation script entry.",
    boost: 80,
  },
  {
    label: "defineHeadlessScript",
    type: "function",
    snippet:
      'defineHeadlessScript({\n  async run(ctx) {\n    ${1:// 无头脚本逻辑}\n    return { status: "done", summary: "${2:执行完成}" };\n  },\n})',
    detailZh: "@pilot/script-sdk · 定义纯无头脚本",
    detailEn: "@pilot/script-sdk · define headless script",
    infoZh: "定义仅运行在 Headless 池的脚本（编译期排除 device/screen）。",
    infoEn: "Define a headless-only script (omits device/screen at compile time).",
    boost: 78,
  },
  {
    label: "defineDeviceScript",
    type: "function",
    snippet:
      'defineDeviceScript({\n  async run(ctx) {\n    ${1:// 设备自动化逻辑}\n    return { status: "done", summary: "${2:执行完成}" };\n  },\n})',
    detailZh: "@pilot/script-sdk · 定义设备脚本",
    detailEn: "@pilot/script-sdk · define device script",
    infoZh: "定义需要真机屏幕与触控能力的设备脚本。",
    infoEn: "Define a device script with full screen & device APIs.",
    boost: 76,
  },
  {
    label: "matchesNode",
    type: "function",
    snippet: 'matchesNode(${1:node}, { textContains: "${2:关键词}" })',
    detailZh: "@pilot/script-sdk · 本地节点过滤",
    detailEn: "@pilot/script-sdk · local node matcher",
    infoZh: "对已获取的 ScreenNode 执行本地条件匹配。",
    infoEn: "Test a ScreenNode locally against a NodeMatcher.",
    boost: 40,
  },
  {
    label: "isPointInNormalizedRegion",
    type: "function",
    snippet:
      "isPointInNormalizedRegion(${1:node.center}, ${2:screenSize}, [${3:0}, ${4:0.5}, ${5:1}, ${6:1}])",
    detailZh: "@pilot/script-sdk · 归一化区域判断",
    detailEn: "@pilot/script-sdk · normalized region test",
    infoZh: "判断像素点是否落在 0~1 归一化屏幕区域内。",
    infoEn: "Check whether a point falls inside a 0..1 normalized screen region.",
    boost: 30,
  },
];

const JSON_SCHEMA_KEYS: readonly {
  key: string;
  snippet: string;
  detailZh: string;
  detailEn: string;
}[] = [
  { key: "type", snippet: '"type": "${1:string}"', detailZh: "字段类型", detailEn: "Field type" },
  {
    key: "properties",
    snippet:
      '"properties": {\n  "${1:fieldName}": {\n    "type": "${2:string}",\n    "title": "${3:标题}"\n  }\n}',
    detailZh: "对象属性定义",
    detailEn: "Object properties",
  },
  {
    key: "required",
    snippet: '"required": ["${1:fieldName}"]',
    detailZh: "必填字段列表",
    detailEn: "Required keys",
  },
  {
    key: "title",
    snippet: '"title": "${1:显示标题}"',
    detailZh: "表单项标题",
    detailEn: "Form label",
  },
  {
    key: "description",
    snippet: '"description": "${1:字段说明}"',
    detailZh: "字段辅助说明",
    detailEn: "Field help text",
  },
  {
    key: "placeholder",
    snippet: '"placeholder": "${1:输入提示}"',
    detailZh: "输入框占位文案",
    detailEn: "Input placeholder",
  },
  { key: "default", snippet: '"default": ${1:""}', detailZh: "默认值", detailEn: "Default value" },
  {
    key: "enum",
    snippet: '"enum": ["${1:option1}", "${2:option2}"]',
    detailZh: "下拉选项枚举",
    detailEn: "Allowed enum values",
  },
  {
    key: "minimum",
    snippet: '"minimum": ${1:1}',
    detailZh: "数值下限",
    detailEn: "Minimum number",
  },
  {
    key: "maximum",
    snippet: '"maximum": ${1:100}',
    detailZh: "数值上限",
    detailEn: "Maximum number",
  },
  {
    key: "minLength",
    snippet: '"minLength": ${1:1}',
    detailZh: "最小字符数",
    detailEn: "Min string length",
  },
  {
    key: "maxLength",
    snippet: '"maxLength": ${1:120}',
    detailZh: "最大字符数",
    detailEn: "Max string length",
  },
  {
    key: "items",
    snippet: '"items": { "type": "${1:string}" }',
    detailZh: "数组元素 Schema",
    detailEn: "Array item schema",
  },
  {
    key: "additionalProperties",
    snippet: '"additionalProperties": ${1:false}',
    detailZh: "是否允许额外属性",
    detailEn: "Allow extra properties",
  },
];

const JSON_SCHEMA_TYPES = ["string", "integer", "number", "boolean", "array", "object"] as const;

function toCompletion(spec: SdkMemberSpec, isZh: boolean, missingPerm: boolean): Completion {
  const baseDetail = isZh ? spec.detailZh : spec.detailEn;
  const detail =
    missingPerm && spec.permission
      ? isZh
        ? `${baseDetail}（未勾选 ${spec.permission}）`
        : `${baseDetail} (missing ${spec.permission})`
      : baseDetail;
  const info = isZh ? spec.infoZh : spec.infoEn;

  if (spec.snippet) {
    return snippetCompletion(spec.snippet, {
      label: spec.label,
      type: spec.type,
      detail,
      info,
      boost: spec.boost,
    });
  }
  return {
    label: spec.label,
    type: spec.type,
    detail,
    info,
    boost: spec.boost,
  };
}

function isInsideCommentOrString(
  treeOrState: EditorState | ReturnType<typeof syntaxTree>,
  pos: number,
): boolean {
  const tree = "resolveInner" in treeOrState ? treeOrState : syntaxTree(treeOrState);
  const node = tree.resolveInner(pos, -1);
  const name = node.name;
  return (
    name === "LineComment" ||
    name === "BlockComment" ||
    name === "String" ||
    name === "TemplateString" ||
    name === "RegExp"
  );
}

/**
 * Pilotlight SDK (`ctx.*`) + 脚本静态资源路径补全源。
 */
export function createPilotCompletionSource(getContext: () => PilotEditorContext) {
  return (context: CompletionContext): CompletionResult | null => {
    const ctxData = getContext();
    const isZh = ctxData.locale === "zh-CN";
    const isHeadless = Boolean(ctxData.isHeadless);
    const perms = ctxData.permissions ? new Set(ctxData.permissions) : null;

    // 1. ctx.screen.findImage("...") / findAllImages / waitImage -> 补全静态图片资源路径
    if (!isHeadless) {
      const assetMatch = context.matchBefore(
        /\b(?:findImage|findAllImages|waitImage)\s*\(\s*["']([^"'\\]*)$/,
      );
      if (assetMatch) {
        const assets = (ctxData.assets ?? []).filter((p) => /\.(png|jpe?g|webp)$/i.test(p));
        if (assets.length > 0) {
          const prefixLen =
            assetMatch.text.length - (assetMatch.text.match(/["']([^"'\\]*)$/)?.[1]?.length ?? 0);
          return {
            from: assetMatch.from + prefixLen,
            options: assets.map((assetPath) => ({
              label: assetPath,
              type: "text",
              detail: isZh ? "脚本图片资源" : "Script image asset",
              boost: 95,
            })),
          };
        }
      }
    }

    // 注释或普通字符串内不触发代码成员补全
    if (isInsideCommentOrString(context.state, context.pos)) {
      return null;
    }

    // 3. ctx. / ctx.screen. / ctx.device.app. 等链式成员补全
    const memberMatch = context.matchBefore(
      /\bctx(?:\.(?:screen|device(?:\.(?:app|clipboard))?|http|store|env|log|notify|ai|ssh|crypto|run|signal))?\.[A-Za-z_$]*$/,
    );
    if (memberMatch) {
      const lastDot = memberMatch.text.lastIndexOf(".");
      const chain = memberMatch.text.slice(0, lastDot);
      if (
        isHeadless &&
        (chain === "ctx.screen" || chain === "ctx.device" || chain.startsWith("ctx.device."))
      ) {
        return null;
      }
      const rawSpecs = MEMBER_MAP[chain];
      if (!rawSpecs) return null;
      const specs =
        isHeadless && chain === "ctx"
          ? rawSpecs.filter((spec) => !HEADLESS_EXCLUDED_CTX_MEMBERS.has(spec.label))
          : rawSpecs;
      return {
        from: memberMatch.from + lastDot + 1,
        validFor: /^[A-Za-z_$]*$/,
        options: specs.map((spec) =>
          toCompletion(
            spec,
            isZh,
            Boolean(perms && spec.permission && !perms.has(spec.permission)),
          ),
        ),
      };
    }

    // 4. 顶层标识符补全：ctx / defineScript / matchesNode / isPointInNormalizedRegion
    const word = context.matchBefore(/\b[A-Za-z_$][A-Za-z0-9_$]*$/);
    if (!word && !context.explicit) return null;
    const from = word ? word.from : context.pos;
    const typed = word?.text ?? "";
    if (!context.explicit && typed.length < 2) return null;

    const visibleTopLevel = isHeadless
      ? TOP_LEVEL_SNIPPETS.filter((spec) => !HEADLESS_EXCLUDED_TOP_LEVEL.has(spec.label))
      : TOP_LEVEL_SNIPPETS;
    const options: Completion[] = [
      {
        label: "ctx",
        type: "variable",
        detail: isZh ? "ScriptContext · 脚本上下文" : "ScriptContext · script context",
        info: isHeadless
          ? isZh
            ? "Pilotlight 无头模式脚本运行时上下文，提供 http/store/env/log/notify/crypto 等能力。"
            : "Pilotlight headless runtime context exposing http, store, env, log, notify & crypto."
          : isZh
            ? "Pilotlight 脚本运行时上下文，提供 screen/device/http/store/env/log/notify/crypto 等能力。"
            : "Pilotlight runtime context exposing screen, device, http, store, env, log, notify & crypto.",
        boost: 90,
      },
      ...visibleTopLevel.map((spec) => toCompletion(spec, isZh, false)),
    ];

    return {
      from,
      validFor: /^[A-Za-z0-9_$]*$/,
      options,
    };
  };
}

/**
 * JSON Schema 键名与常用类型值补全源（用于参数 Schema 编辑器与 .json 文件）。
 */
export function createJsonCompletionSource(getContext: () => PilotEditorContext) {
  return (context: CompletionContext): CompletionResult | null => {
    const isZh = getContext().locale === "zh-CN";

    // "type": "st..." -> 补全 JSON Schema 字段类型
    const typeValMatch = context.matchBefore(/"type"\s*:\s*"[a-zA-Z]*$/);
    if (typeValMatch) {
      const typed = typeValMatch.text.match(/"([a-zA-Z]*)$/)?.[1] ?? "";
      return {
        from: typeValMatch.to - typed.length,
        options: JSON_SCHEMA_TYPES.map((tp) => ({
          label: tp,
          type: "type",
          detail: isZh ? "JSON Schema 类型" : "JSON Schema type",
        })),
      };
    }

    // 在引号内或行首输入键名时补全 JSON Schema 常用属性
    const keyMatch = context.matchBefore(/"[A-Za-z]*$/);
    if (keyMatch) {
      return {
        from: keyMatch.from,
        options: JSON_SCHEMA_KEYS.map((item) =>
          snippetCompletion(item.snippet, {
            label: `"${item.key}"`,
            type: "property",
            detail: isZh ? item.detailZh : item.detailEn,
          }),
        ),
      };
    }

    if (context.explicit) {
      return {
        from: context.pos,
        options: JSON_SCHEMA_KEYS.map((item) =>
          snippetCompletion(item.snippet, {
            label: `"${item.key}"`,
            type: "property",
            detail: isZh ? item.detailZh : item.detailEn,
          }),
        ),
      };
    }

    return null;
  };
}

interface PermissionRule {
  pattern: RegExp;
  permission: string;
}

const PERMISSION_RULES: readonly PermissionRule[] = [
  {
    pattern:
      /\bctx\.device\.(?:click|longClick|doubleClick|swipe|swipePoints|scroll|back|home|pressKey|inputText|clearText)\s*\(/g,
    permission: "device.input",
  },
  {
    pattern: /\bctx\.device\.app\.(?:start|stop|openUrl)\s*\(/g,
    permission: "device.input",
  },
  {
    pattern: /\bctx\.device\.clipboard\.set\s*\(/g,
    permission: "device.input",
  },
  {
    pattern: /\bctx\.screen\.(?:click|waitAndClick|scrollUntil)\s*\(/g,
    permission: "device.input",
  },
  {
    pattern: /\bctx\.device\.(?:info|size|currentApp|screenshot)\s*\(/g,
    permission: "device.read",
  },
  {
    pattern: /\bctx\.device\.app\.waitFor\s*\(/g,
    permission: "device.read",
  },
  {
    pattern: /\bctx\.device\.clipboard\.get\s*\(/g,
    permission: "device.read",
  },
  {
    pattern:
      /\bctx\.screen\.(?:read|find|findAll|click|waitFor|waitAndClick|waitGone|waitAny|scrollUntil|findImage|findAllImages|waitImage|hierarchy)\s*\(/g,
    permission: "device.read",
  },
  {
    pattern: /\bctx\.device\.shell\s*\(/g,
    permission: "device.shell",
  },
  {
    pattern: /\bctx\.http\.(?:fetch|getJson|postJson|postForm|postMultipart|createSession)\s*\(/g,
    permission: "http.outbound",
  },
  {
    pattern: /\bctx\.store\.(?:get|set|delete|list)\s*\(/g,
    permission: "kv.rw",
  },
  {
    pattern: /\bctx\.notify\.(?:send|waitForApproval|requestApproval)\s*\(/g,
    permission: "notify.send",
  },
  {
    pattern: /\bctx\.ai\.(?:ask|vision|locate)\s*\(/g,
    permission: "ai.invoke",
  },
  {
    pattern: /\bctx\.ssh\.exec\s*\(/g,
    permission: "ssh.exec",
  },
  {
    pattern: /\bctx\.env\.(?:get|list)\s*\(/g,
    permission: "env.read",
  },
  {
    pattern: /\bctx\.env\.(?:markStatus|markCurrent)\s*\(/g,
    permission: "env.status",
  },
  {
    pattern: /\bctx\.env\.(?:set|setCurrent)\s*\(/g,
    permission: "env.write",
  },
  {
    pattern: /\bsource\s*:\s*["'](?:ocr|full)["']/g,
    permission: "ocr.read",
  },
];

const MAX_SYNTAX_DIAGNOSTICS = 15;

function basenameOf(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

/**
 * 解析后端 esbuild 返回的编译错误字符串（`<msg> at <file>:<line>:<col>`），
 * 映射到当前打开文件的精确行列区间。
 */
export function parseBuildErrorDiagnostics(
  errorText: string | null | undefined,
  activeFilePath: string | undefined,
  doc: Text,
): Diagnostic[] {
  if (!errorText?.trim()) return [];
  const diagnostics: Diagnostic[] = [];
  const activeBase = activeFilePath ? basenameOf(activeFilePath) : undefined;

  // 去掉可选前缀 "Failed to bundle '...': "
  const cleaned = errorText.replace(/^Failed to bundle\s+['"][^'"]+['"]:\s*/i, "").trim();
  const segments = cleaned.split(/;\s+/);

  for (const segment of segments) {
    const match = /^(.*?)\s+at\s+([^:\s]+):(\d+):(\d+)\s*$/.exec(segment.trim());
    if (!match) continue;
    const message = match[1]?.trim() || segment.trim();
    const errFile = match[2] ?? "";
    const lineNum = Number(match[3]);
    const colNum = Number(match[4]);

    if (activeBase && basenameOf(errFile) !== activeBase) {
      continue;
    }
    if (!Number.isFinite(lineNum) || lineNum < 1 || lineNum > doc.lines) {
      continue;
    }

    const line = doc.line(lineNum);
    const colOffset = Math.max(0, Math.min(colNum, line.length));
    const from = Math.min(line.from + colOffset, doc.length);
    const to = Math.min(Math.max(from + 1, line.to), doc.length);
    diagnostics.push({
      from,
      to: Math.max(to, from),
      severity: "error",
      source: "esbuild",
      message,
    });
  }

  return diagnostics;
}

/**
 * 收集 TS/JS 源码诊断：
 * 1. Lezer 语法树错误节点（零依赖实时语法报错）
 * 2. Pilotlight 沙箱静态提醒（禁止直接调用全局 fetch、建议用 ctx.sleep 替代 setTimeout）
 * 3. 权限白名单一致性检查（并附带一键「添加权限」Quick Fix）
 * 4. 后端 esbuild 编译错误回标
 */
export function collectPilotScriptDiagnostics(
  state: EditorState,
  ctxData: PilotEditorContext,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const isZh = ctxData.locale === "zh-CN";
  const doc = state.doc;
  const text = doc.toString();

  // 1. Lezer 语法错误（强制解析完整文档，避免长脚本在约 3000 字符截断处误报）
  const tree = ensureSyntaxTree(state, doc.length, 2000) ?? syntaxTree(state);
  let syntaxErrors = 0;
  let lastErrorLine = -1;
  tree.iterate({
    enter(node) {
      if (syntaxErrors >= MAX_SYNTAX_DIAGNOSTICS) return false;
      if (node.type.isError) {
        const from = Math.min(node.from, doc.length);
        const line = doc.lineAt(from);
        if (line.number === lastErrorLine) return false;
        lastErrorLine = line.number;
        const to =
          node.to > node.from
            ? Math.min(node.to, doc.length)
            : Math.min(Math.max(from + 1, line.to), doc.length);
        diagnostics.push({
          from,
          to: Math.max(from, to),
          severity: "error",
          source: "syntax",
          message: isZh
            ? "语法错误：请检查括号、引号或语句结构是否完整"
            : "Syntax error: check brackets, quotes, or statement structure",
        });
        syntaxErrors += 1;
        return false;
      }
      return undefined;
    },
  });

  // 2. 沙箱静态规则：直接调用全局 fetch(...)
  const globalFetchRe = /(?<![.\w$])fetch\s*\(/g;
  for (const match of text.matchAll(globalFetchRe)) {
    const idx = match.index ?? -1;
    if (idx < 0 || isInsideCommentOrString(tree, idx)) continue;
    diagnostics.push({
      from: idx,
      to: idx + 5,
      severity: "warning",
      source: "sandbox",
      message: isZh
        ? "L2 沙箱已禁用全局 fetch()，请改用 ctx.http.fetch() / ctx.http.getJson()"
        : "Global fetch() is disabled in the L2 sandbox; use ctx.http.fetch() or ctx.http.getJson()",
    });
  }

  // 3. 沙箱最佳实践：原生 setTimeout / setInterval
  const timerRe = /(?<![.\w$])(?:setTimeout|setInterval)\s*\(/g;
  for (const match of text.matchAll(timerRe)) {
    const idx = match.index ?? -1;
    if (idx < 0 || isInsideCommentOrString(tree, idx)) continue;
    const token = match[0].replace(/\s*\($/, "");
    diagnostics.push({
      from: idx,
      to: idx + token.length,
      severity: "info",
      source: "sandbox",
      message: isZh
        ? `建议使用 await ctx.sleep(ms) 或 ctx.sleepRandom() 替代 ${token}，以响应停止/超时信号`
        : `Prefer await ctx.sleep(ms) or ctx.sleepRandom() over ${token} so cancellation signals are respected`,
    });
  }

  // 3.5 无头模式（Headless）下禁止依赖真机屏幕/设备的 API 提醒
  if (ctxData.isHeadless) {
    const deviceApiRe = /\bctx\.(?:screen|device|waitForHuman)\b/g;
    for (const match of text.matchAll(deviceApiRe)) {
      const idx = match.index ?? -1;
      if (idx < 0 || isInsideCommentOrString(tree, idx)) continue;
      diagnostics.push({
        from: idx,
        to: idx + match[0].length,
        severity: "warning",
        source: "headless",
        message: isZh
          ? `无头（Headless）模式不支持 ${match[0]}，该调用仅在连接真机的完整模式下可用`
          : `${match[0]} is unavailable in Headless mode and requires Full Mode with a connected device`,
      });
    }
  }

  // 4. 权限白名单静态提醒（附带一键添加权限 Quick Fix）
  if (ctxData.permissions) {
    const permSet = new Set(ctxData.permissions);
    const seenMissingOnSpan = new Set<string>();
    for (const rule of PERMISSION_RULES) {
      if (ctxData.isHeadless && DEVICE_ONLY_PERMISSIONS.has(rule.permission)) continue;
      if (permSet.has(rule.permission)) continue;
      rule.pattern.lastIndex = 0;
      for (const match of text.matchAll(rule.pattern)) {
        const idx = match.index ?? -1;
        if (idx < 0 || isInsideCommentOrString(tree, idx)) continue;
        const spanKey = `${idx}:${rule.permission}`;
        if (seenMissingOnSpan.has(spanKey)) continue;
        seenMissingOnSpan.add(spanKey);

        const end = idx + match[0].replace(/\s*\($/, "").length;
        const diag: Diagnostic = {
          from: idx,
          to: Math.min(end, doc.length),
          severity: "warning",
          source: "permissions",
          message: isZh
            ? `此调用需要「${rule.permission}」权限，但当前权限白名单尚未勾选`
            : `Requires "${rule.permission}" permission, which is not enabled in Info & Permissions`,
        };
        if (ctxData.onQuickAddPermission) {
          const addPerm = ctxData.onQuickAddPermission;
          const permId = rule.permission;
          diag.actions = [
            {
              name: isZh ? `添加 ${permId}` : `Add ${permId}`,
              apply() {
                addPerm(permId);
              },
            },
          ];
        }
        diagnostics.push(diag);
      }
    }
  }

  // 5. 合并后端 esbuild 编译错误
  const buildDiags = parseBuildErrorDiagnostics(ctxData.externalError, ctxData.filePath, doc);
  diagnostics.push(...buildDiags);

  return diagnostics;
}

export function createPilotScriptLinter(getContext: () => PilotEditorContext) {
  return (view: EditorView): Diagnostic[] =>
    collectPilotScriptDiagnostics(view.state, getContext());
}

/**
 * JSON 实时 Linter：空白文档不报错（适配可选的运行参数 Schema），非空时调用 jsonParseLinter。
 */
export function createPilotJsonLinter() {
  const baseLinter = jsonParseLinter();
  return (view: EditorView): Diagnostic[] => {
    if (!view.state.doc.toString().trim()) {
      return [];
    }
    return baseLinter(view);
  };
}
