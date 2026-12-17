import { Check, Copy, FileCode2, Search, ShieldAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { type StaticMessageKey, useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { Badge, Button, Card, FilterChip } from "../ui/index.js";

export interface ParamRow {
  name: string;
  type: string;
  required: string;
  requiredFlag?: boolean;
  defaultVal?: string;
  desc: string;
}

export interface ReturnRow {
  field: string;
  type: string;
  desc: string;
}

export interface ApiMethodDoc {
  id: string;
  category: "lifecycle" | "device" | "screen" | "runtime";
  title: string;
  signature: string;
  permission?: string;
  sensitive?: boolean;
  summary: string;
  notes?: string;
  params: ParamRow[];
  returns: ReturnRow[];
  example: string;
}

type EnDocsModule = typeof import("./scriptApiDocs.en-US.js");
let cachedEnDocs: EnDocsModule | null = null;

const API_CATEGORIES: Array<{ id: string; labelKey: StaticMessageKey }> = [
  { id: "all", labelKey: "scripts.docs.catAll" },
  { id: "lifecycle", labelKey: "scripts.docs.catLifecycle" },
  { id: "device", labelKey: "scripts.docs.catDevice" },
  { id: "screen", labelKey: "scripts.docs.catScreen" },
  { id: "runtime", labelKey: "scripts.docs.catRuntime" },
];

const API_DOCS: ApiMethodDoc[] = [
  {
    id: "defineScript",
    category: "lifecycle",
    title: "defineScript / defineHeadlessScript / defineDeviceScript — 定义脚本入口",
    signature:
      "defineScript<TParams, TResult>({ meta?, run(ctx), onApproval?(ctx, approval) }) => ScriptDefinition\ndefineHeadlessScript<TParams, TResult>({ meta?, run(ctx: HeadlessScriptContext<TParams>), onApproval?(ctx, approval) }) => ScriptDefinition\ndefineDeviceScript<TParams, TResult>({ meta?, run(ctx: DeviceScriptContext<TParams>), onApproval?(ctx, approval) }) => ScriptDefinition",
    summary:
      "所有 @pilot/script-sdk 脚本必须通过 defineScript / defineHeadlessScript / defineDeviceScript 定义。推荐纯 Headless 脚本使用 defineHeadlessScript（编译期剔除 device/screen/waitForHuman）、设备脚本使用 defineDeviceScript；单任务脚本需 export default，多任务套件可导出多个命名常量并在 manifest.json 的 entries[].exportName 中引用。使用异步审批（requestApproval）且按钮声明 callback: true 时，可同时定义 onApproval(ctx, approval) 接收用户决策与上下文。",
    params: [
      {
        name: "meta",
        type: "Partial<Omit<ScriptManifest, 'entry'>>",
        required: "可选",
        defaultVal: "—",
        desc: "内联元信息（名称、权限、params 表单 Schema 等），供编辑器同步或类型提示使用。",
      },
      {
        name: "run(ctx)",
        type: "(ctx: ScriptContext<TParams>) => Promise<TResult> | TResult",
        required: "必填",
        desc: "脚本执行主函数；若返回 ScriptRunOutcome 对象可触发动态冷却自动巡检。",
      },
      {
        name: "onApproval(ctx, approval)",
        type: "(ctx: ScriptContext<TParams>, approval: ApprovalCallbackContext) => Promise<TResult> | TResult",
        required: "可选",
        defaultVal: "—",
        desc: "异步审批回调钩子：当用户点击 requestApproval 中声明了 callback: true 的按钮时自动调用，传入 { approvalId, action, values, payload, resolvedBy, sourceRunId }（不污染 ctx.params）。",
      },
    ],
    returns: [
      {
        field: "返回值 (unknown | ScriptRunOutcome)",
        type: "Promise<TResult> | TResult",
        desc: "任意可 JSON 序列化结果将写入运行历史；若含 nextRunAt / nextRunAfterSec / status 字段则自动同步至调度冷却表。",
      },
    ],
    example: `import { defineScript } from "@pilot/script-sdk";

export default defineScript<{ targetText: string }>({
  meta: {
    name: "关键词点击示例",
    permissions: ["device.read", "ocr.read", "device.input"],
  },
  async run(ctx) {
    const node = await ctx.screen.waitFor(
      { textContains: ctx.params.targetText ?? "去完成" },
      { source: "full", timeoutMs: 5000 },
    );
    if (!node) return { status: "skipped", reason: "未找到按钮" };
    await ctx.device.click(node.center.x, node.center.y);
    return { status: "done", summary: \`已点击 \${node.text}\` };
  },
});`,
  },
  {
    id: "screen.read",
    category: "screen",
    title: "ctx.screen.read(options?) — 读取屏幕控件树与 OCR",
    signature:
      "ctx.screen.read(options?: { source?: 'auto' | 'tree' | 'ocr' | 'full'; minScore?: number; region?: [x1, y1, x2, y2] }) => Promise<ScreenSnapshot>",
    permission: "device.read（source 为 'ocr' / 'full' 时还需 ocr.read）",
    summary:
      "返回带坐标的屏幕节点。source 决定这一帧从哪取数据：auto 控件树优先、节点不足才补 OCR；tree 只取控件树；ocr 只截图识别；full 两者合并。支持传入 0~1 归一化 region 限定识别区域，避免误点顶部/底部同名按钮。",
    params: [
      {
        name: "options.source",
        type: "'auto' | 'tree' | 'ocr' | 'full'",
        required: "可选",
        defaultVal: "'auto'",
        desc: "auto：dump 控件树，节点稀疏才截图 OCR（默认，最省）；tree：只 dump 控件树，绝不截图；ocr：只截图 OCR，不 dump 层级（每帧快 1~3 秒）；full：控件树 + 整页 OCR 合并（最全）。",
      },
      {
        name: "options.minScore",
        type: "number",
        required: "可选",
        defaultVal: "识别后端默认阈值（native 0.25，其余 0.4）",
        desc: "本次读屏接受的最低 OCR 置信度，对有坐标节点与无坐标文本同时生效；需要低分候选时显式传更小的值，例如 0.25。",
      },
      {
        name: "options.region",
        type: "[x1, y1, x2, y2]",
        required: "可选",
        defaultVal: "—",
        desc: "0~1 归一化屏幕区域，仅保留中心点落在区域内的节点（如底部弹窗 [0, 0.5, 1, 1]）。",
      },
    ],
    returns: [
      { field: "width / height", type: "number", desc: "当前屏幕逻辑分辨率宽高（像素）。" },
      { field: "packageName", type: "string", desc: "当前前台应用包名 / Bundle ID。" },
      { field: "source", type: "'ui' | 'ocr' | 'mixed'", desc: "本帧数据来源。" },
      { field: "capturedAt", type: "number", desc: "采帧时间戳（毫秒）。" },
      {
        field: "nodes[]",
        type: "ScreenNode[]",
        desc: "节点数组，每项含 text、bounds [l,t,r,b]、center {x,y}、source、score、resourceId、clickable 等。",
      },
      {
        field: "unpositionedText",
        type: "string[] | undefined",
        desc: "OCR 服务未返回坐标时的文本行：只可用于文案断言，没有 bounds/center，不能点击定位。",
      },
    ],
    example: `const snap = await ctx.screen.read({ source: "full", region: [0, 0.5, 1, 1] });
ctx.log.info("当前包名与节点数", { pkg: snap.packageName, count: snap.nodes.length });
for (const n of snap.nodes) {
  if (n.text.includes("立即领取")) {
    await ctx.device.click(n.center.x, n.center.y);
    break;
  }
}`,
  },
  {
    id: "screen.find",
    category: "screen",
    title: "ctx.screen.find / findAll / click — 查找并点击节点",
    signature:
      "ctx.screen.find(matcher: NodeMatcher, options?: ScreenReadOptions) => Promise<ScreenNode | null>\nctx.screen.findAll(matcher: NodeMatcher, options?: ScreenReadOptions) => Promise<ScreenNode[]>\nctx.screen.click(matcher: NodeMatcher, options?: ScreenReadOptions) => Promise<ScreenNode | null>",
    permission: "device.read（click 还需 device.input；source 为 ocr/full 时需 ocr.read）",
    summary:
      "基于单次读屏快照按条件筛选单个、全部匹配节点，或命中后直接点击（ctx.screen.click）。也可引入 matchesNode(node, matcher, screenSize?) 对已有 snapshot 进行本地过滤。",
    params: [
      {
        name: "matcher.text",
        type: "string | RegExp",
        required: "可选",
        desc: "严格匹配节点文本或正则。",
      },
      {
        name: "matcher.textContains",
        type: "string",
        required: "可选",
        desc: "包含指定子串（最常用）。",
      },
      {
        name: "matcher.resourceId",
        type: "string",
        required: "可选",
        desc: "精确匹配 Android resourceId。",
      },
      { name: "matcher.className", type: "string", required: "可选", desc: "精确匹配控件类名。" },
      {
        name: "matcher.contentDesc",
        type: "string | RegExp",
        required: "可选",
        desc: "匹配无障碍描述。",
      },
      {
        name: "matcher.source",
        type: "'ui' | 'ocr' | 'mixed'",
        required: "可选",
        desc: "限定节点来源。",
      },
      { name: "matcher.clickable", type: "boolean", required: "可选", desc: "限定是否可点击。" },
      {
        name: "matcher.region",
        type: "[x1, y1, x2, y2]",
        required: "可选",
        desc: "限定节点中心点落在 0~1 归一化屏幕区域内。",
      },
      {
        name: "options",
        type: "ScreenReadOptions",
        required: "可选",
        desc: "透传 source / minScore / region 读屏选项。",
      },
    ],
    returns: [
      {
        field: "ScreenNode | null (或 ScreenNode[])",
        type: "ScreenNode",
        desc: "命中节点对象，含 center: { x, y } 与 bounds: [left, top, right, bottom]；未找到返回 null。",
      },
    ],
    example: `const buttons = await ctx.screen.findAll({ textContains: "去完成" }, { source: "full" });
ctx.log.info(\`共发现 \${buttons.length} 个任务按钮\`);
await ctx.screen.click({ text: "立即领取", region: [0, 0.5, 1, 1] }, { source: "full" });`,
  },
  {
    id: "screen.waitFor",
    category: "screen",
    title: "ctx.screen.waitFor / waitAndClick / waitGone / waitAny — 轮询等待与分支竞争",
    signature:
      "ctx.screen.waitFor(matcher, options?) => Promise<ScreenNode | null>\nctx.screen.waitAndClick(matcher, options?) => Promise<ScreenNode | null>\nctx.screen.waitGone(matcher, options?) => Promise<boolean>\nctx.screen.waitAny(matchers, options?) => Promise<{ key: K; node: ScreenNode } | null>",
    permission: "device.read（waitAndClick 还需 device.input；source 为 ocr/full 时需 ocr.read）",
    summary:
      "高频等待组合：waitFor 等待元素出现；waitAndClick 等待出现后立即点击；waitGone 等待加载遮罩或弹窗消失；waitAny 同时监听多个分支条件，首个命中立即返回 { key, node }。",
    params: [
      {
        name: "matcher / matchers",
        type: "NodeMatcher | Record<K, NodeMatcher>",
        required: "必填",
        desc: "单个匹配条件，或 waitAny 传入的多分支键值映射表。",
      },
      {
        name: "options.timeoutMs",
        type: "number",
        required: "可选",
        defaultVal: "5000",
        desc: "最长等待时间（毫秒）。",
      },
      {
        name: "options.intervalMs",
        type: "number",
        required: "可选",
        defaultVal: "300",
        desc: "轮询间隔（毫秒）。",
      },
      {
        name: "options.source",
        type: "'auto' | 'tree' | 'ocr' | 'full'",
        required: "可选",
        defaultVal: "'auto'",
        desc: "每次轮询的读屏来源；盯短生命周期提示用 ocr。",
      },
      {
        name: "options.region",
        type: "[x1, y1, x2, y2]",
        required: "可选",
        desc: "0~1 归一化读屏区域过滤。",
      },
    ],
    returns: [
      {
        field: "waitFor / waitAndClick",
        type: "ScreenNode | null",
        desc: "超时前命中返回节点，超时未出现返回 null。",
      },
      {
        field: "waitGone",
        type: "boolean",
        desc: "目标在超时前消失返回 true，超时仍在返回 false。",
      },
      {
        field: "waitAny",
        type: "{ key: K; node: ScreenNode } | null",
        desc: "最先命中的分支键名与节点，超时均未命中返回 null。",
      },
    ],
    example: `const hit = await ctx.screen.waitAny(
  {
    claim: { textContains: "开心收下" },
    captcha: { textContains: "滑动验证" },
    done: { textContains: "今日已完成" },
  },
  { source: "full", timeoutMs: 8000, intervalMs: 500 },
);
if (hit?.key === "claim") {
  await ctx.device.click(hit.node.center.x, hit.node.center.y);
  await ctx.screen.waitGone({ textContains: "开心收下" }, { timeoutMs: 3000 });
}`,
  },
  {
    id: "screen.scrollUntil",
    category: "screen",
    title: "ctx.screen.scrollUntil(matcher, options?) — 边滚动边查找元素",
    signature:
      "ctx.screen.scrollUntil(matcher: NodeMatcher, options?: ScrollUntilOptions) => Promise<ScreenNode | null>",
    permission: "device.read + device.input（source 为 ocr/full 时还需 ocr.read）",
    summary:
      "先检查当前屏幕是否已存在目标节点，若未命中则按指定方向滚屏并在界面稳定后重新读屏，直到命中或达到最大滑动次数。",
    params: [
      { name: "matcher", type: "NodeMatcher", required: "必填", desc: "目标节点匹配条件。" },
      {
        name: "options.direction",
        type: "'up' | 'down' | 'left' | 'right'",
        required: "可选",
        defaultVal: "'down'",
        desc: "滚屏阅读方向（down 表示向下翻页查找下方内容）。",
      },
      {
        name: "options.maxSwipes",
        type: "number",
        required: "可选",
        defaultVal: "5",
        desc: "最多滑动次数。",
      },
      {
        name: "options.distance",
        type: "number",
        required: "可选",
        defaultVal: "0.5",
        desc: "每次滑动距离占屏幕宽/高的比例（0~1）。",
      },
      {
        name: "options.settleMs",
        type: "number",
        required: "可选",
        defaultVal: "400",
        desc: "每次滑动后等待列表停稳再读屏的毫秒数。",
      },
    ],
    returns: [
      {
        field: "ScreenNode | null",
        type: "ScreenNode | null",
        desc: "找到即返回目标节点，滚满 maxSwipes 仍未找到返回 null。",
      },
    ],
    example: `const task = await ctx.screen.scrollUntil(
  { textContains: "浏览商品 15 秒" },
  { direction: "down", maxSwipes: 6, source: "full" },
);
if (task) await ctx.device.click(task.center.x, task.center.y);`,
  },
  {
    id: "screen.findImage",
    category: "screen",
    title:
      "ctx.screen.findImage / findAllImages / waitImage — 图标模板匹配（支持透明 Mask & 梯度边缘）",
    signature:
      "ctx.screen.findImage(template: string | Uint8Array, options?: ImageMatchOptions) => Promise<ImageMatchResult | null>\nctx.screen.findAllImages(template: string | Uint8Array, options?: ImageMatchOptions) => Promise<ImageMatchResult[]>\nctx.screen.waitImage(template: string | Uint8Array, options?: ImageMatchWaitOptions) => Promise<ImageMatchResult | null>",
    permission: "device.read",
    summary:
      "针对无文字纯图标（如透明关闭 ×、浮窗图标）提供本地金字塔模板匹配。支持传脚本 ZIP 包内相对路径（如 'assets/close.png'）或 Uint8Array；透明 PNG 自动走 Mask 掩码匹配，动态背景免抠图可用 mode: 'edge' 梯度方向匹配，搭配投屏「切图」工具一键生成模板与代码。",
    params: [
      {
        name: "template",
        type: "string | Uint8Array",
        required: "必填",
        desc: "脚本包内相对路径（如 'assets/close-btn.png'）或内存图像字节。",
      },
      {
        name: "options.mode",
        type: "'auto' | 'pixel' | 'mask' | 'edge'",
        required: "可选",
        defaultVal: "'auto'",
        desc: "auto：含透明通道走 mask，否则走 pixel；mask：只比对非透明前景像素；edge：Sobel 梯度方向匹配（抗动态背景）。",
      },
      {
        name: "options.threshold",
        type: "number",
        required: "可选",
        defaultVal: "0.85（edge 为 0.68）",
        desc: "最低相似度阈值（0~1）。",
      },
      {
        name: "options.region",
        type: "[x1, y1, x2, y2]",
        required: "可选",
        desc: "0~1 归一化搜索区域（ROI），强烈建议指定以大幅提速并避免误点。",
      },
      {
        name: "options.templateBaseWidth / scales",
        type: "number / number[]",
        required: "可选",
        defaultVal: "scales = [1.0]",
        desc: "采集模板时的屏幕宽度与多尺度因子（如 [0.95, 1.0, 1.05]），用于跨分辨率适配。",
      },
    ],
    returns: [
      {
        field: "ImageMatchResult",
        type: "{ bounds, center, score, scale, mode }",
        desc: "已换算为设备逻辑坐标的命中框与中心点，可直接传给 ctx.device.click(hit.center.x, hit.center.y)。",
      },
    ],
    example: `const closeBtn = await ctx.screen.findImage("assets/close-btn.png", {
  mode: "mask",
  threshold: 0.82,
  region: [0.3, 0.2, 0.7, 0.6],
  templateBaseWidth: 1080,
});
if (closeBtn) {
  await ctx.device.click(closeBtn.center.x, closeBtn.center.y);
}`,
  },
  {
    id: "screen.hierarchy",
    category: "screen",
    title: "ctx.screen.hierarchy() — 获取原始控件树 XML",
    signature: "ctx.screen.hierarchy() => Promise<string>",
    permission: "device.read",
    summary:
      "获取当前界面的原始控件层级 XML（Android 为 uiautomator dump）。适合调试复杂布局结构。",
    params: [],
    returns: [{ field: "xml", type: "string", desc: "原始 XML 字符串。" }],
    example: `const xml = await ctx.screen.hierarchy();
ctx.log.debug("hierarchy length", { bytes: xml.length });`,
  },
  {
    id: "device.click",
    category: "device",
    title: "ctx.device.click / longClick / doubleClick — 点击、长按与双击",
    signature:
      "ctx.device.click(x: number, y: number) => Promise<void>\nctx.device.longClick(x: number, y: number, durationMs?: number) => Promise<void>\nctx.device.doubleClick(x: number, y: number, intervalMs?: number) => Promise<void>",
    permission: "device.input",
    summary:
      "在指定屏幕像素坐标执行单击、长按（默认 800ms）或双击（默认间隔 100ms）；Dry-Run 模式下框架会自动记录动作而不下发真实触控。",
    params: [
      {
        name: "x, y",
        type: "number",
        required: "必填",
        desc: "屏幕像素坐标（通常直接传 node.center.x / node.center.y）。",
      },
      {
        name: "durationMs",
        type: "number",
        required: "可选 (longClick)",
        defaultVal: "800",
        desc: "长按持续时长（毫秒）。",
      },
      {
        name: "intervalMs",
        type: "number",
        required: "可选 (doubleClick)",
        defaultVal: "100",
        desc: "两次点击之间的间隔（毫秒）。",
      },
    ],
    returns: [{ field: "void", type: "Promise<void>", desc: "操作完成后 resolve。" }],
    example: `await ctx.device.click(hit.center.x, hit.center.y);
await ctx.device.longClick(hit.center.x, hit.center.y, 1000);
await ctx.device.doubleClick(hit.center.x, hit.center.y);`,
  },
  {
    id: "device.swipe",
    category: "device",
    title: "ctx.device.swipe / swipePoints / scroll — 滑动与方向滚屏",
    signature:
      "ctx.device.swipe(x1, y1, x2, y2, durationSec?, mode?) => Promise<void>\nctx.device.swipePoints(points, durationSec?, mode?) => Promise<void>\nctx.device.scroll(direction: 'up' | 'down' | 'left' | 'right', distance?, mode?) => Promise<void>",
    permission: "device.input",
    summary:
      "两点直线滑动、多点轨迹滑动，或使用 scroll 按语义方向滚屏（如 scroll('down') 会自动取屏幕尺寸并上滑查看下方内容）。iOS 可用 mode 指定 fling（默认）或 drag（压低末速避免列表惯性）。",
    params: [
      { name: "x1, y1, x2, y2", type: "number", required: "必填 (swipe)", desc: "起止像素坐标。" },
      {
        name: "points",
        type: "Array<[number, number]>",
        required: "必填 (swipePoints)",
        desc: "多段轨迹点序列。",
      },
      {
        name: "direction / distance",
        type: "'up' | 'down' | 'left' | 'right' / number",
        required: "必填 (scroll)",
        defaultVal: "distance = 0.5",
        desc: "滚屏阅读方向与滑动距离占屏幕宽/高的比例（0~1）。",
      },
      {
        name: "durationSec / mode",
        type: "number / 'drag' | 'fling'",
        required: "可选",
        defaultVal: "0.5 / 'fling'",
        desc: "滑动耗时（秒）与 iOS 手势语义；Android 忽略 mode。",
      },
    ],
    returns: [{ field: "void", type: "Promise<void>", desc: "手势完成时 resolve。" }],
    example: `// 语义方向滚屏（自动适配任意屏幕分辨率）
await ctx.device.scroll("down", 0.55);
// 精确坐标滑动
const { width, height } = await ctx.device.size();
await ctx.device.swipe(width / 2, height * 0.78, width / 2, height * 0.32, 0.45);`,
  },
  {
    id: "device.nav",
    category: "device",
    title: "ctx.device.back / home / pressKey / inputText / clearText / clipboard",
    signature:
      "ctx.device.back() / home() => Promise<void>\nctx.device.pressKey(key: DeviceKey) => Promise<void>\nctx.device.inputText(text: string, options?: { clear?: boolean }) => Promise<void>\nctx.device.clearText() => Promise<void>\nctx.device.clipboard.get() => Promise<string>\nctx.device.clipboard.set(text: string) => Promise<void>",
    permission: "device.input（clipboard.get 仅需 device.read）",
    summary:
      "系统导航、跨平台统一键名、输入框写入与清空（支持 inputText(text, { clear: true }) 一键清空再输），以及设备剪贴板读写。",
    params: [
      {
        name: "key",
        type: '"return" | "enter" | "back" | "home" | "tab" | "delete" | "space"',
        required: "必填 (pressKey)",
        desc: "跨平台统一键名：return/enter 为软键盘回车换行，平台自动映射到底层键码。",
      },
      {
        name: "text / options.clear",
        type: "string / boolean",
        required: "必填 (inputText)",
        defaultVal: "clear = false",
        desc: "要输入的字符串；传 { clear: true } 会先清空当前聚焦输入框再写入。",
      },
    ],
    returns: [
      { field: "clipboard.get()", type: "Promise<string>", desc: "当前剪贴板文本内容。" },
      { field: "其余方法", type: "Promise<void>", desc: "操作完成后 resolve。" },
    ],
    example: `await ctx.device.inputText("无线耳机", { clear: true });
await ctx.device.pressKey("return");
const copied = await ctx.device.clipboard.get();
ctx.log.info("剪贴板内容", { copied });`,
  },
  {
    id: "device.app",
    category: "device",
    title: "ctx.device.app.{start, stop, openUrl, waitFor} — 应用生命周期与 DeepLink",
    signature:
      "ctx.device.app.start(packageName: string, url?: string) => Promise<void>\nctx.device.app.stop(packageName: string) => Promise<void>\nctx.device.app.openUrl(url: string, packageName?: string) => Promise<void>\nctx.device.app.waitFor(packageName: string | RegExp, timeoutMs?: number) => Promise<boolean>",
    permission: "device.input（waitFor 仅需 device.read）",
    summary:
      "启动/强停应用、直接打开 DeepLink/URL，或轮询等待指定应用切至前台（替代手写 sleep + currentApp 循环）。",
    params: [
      {
        name: "packageName",
        type: "string | RegExp",
        required: "必填 (start/stop/waitFor)",
        desc: "应用包名（Android）或 Bundle ID（iOS）；waitFor 支持正则匹配。",
      },
      {
        name: "url",
        type: "string",
        required: "必填 (openUrl) / 可选 (start)",
        desc: "DeepLink 或网页 URL。",
      },
      {
        name: "timeoutMs",
        type: "number",
        required: "可选 (waitFor)",
        defaultVal: "10000",
        desc: "等待目标应用进入前台的最长毫秒数。",
      },
    ],
    returns: [
      {
        field: "waitFor()",
        type: "Promise<boolean>",
        desc: "超时前目标应用切至前台返回 true，否则返回 false。",
      },
      { field: "start / stop / openUrl", type: "Promise<void>", desc: "操作完成后 resolve。" },
    ],
    example: `await ctx.device.app.start("com.example.app");
const ready = await ctx.device.app.waitFor("com.example.app", 8000);
if (ready) {
  await ctx.device.app.openUrl("demo://activity/checkin", "com.example.app");
}`,
  },
  {
    id: "device.info",
    category: "device",
    title: "ctx.device.info() / size() / currentApp() / screenshot()",
    signature:
      "ctx.device.info() => Promise<DeviceInfo>\nctx.device.size() => Promise<{ width: number; height: number }>\nctx.device.currentApp() => Promise<string>\nctx.device.screenshot() => Promise<Uint8Array>",
    permission: "device.read",
    summary:
      "读取当前运行设备信息（deviceId、platform、name、屏幕尺寸）、当前前台包名或实时原始截图字节（PNG/JPEG）。",
    params: [],
    returns: [
      {
        field: "info()",
        type: "{ deviceId, platform, name?, width, height }",
        desc: "当前设备 ID、平台 ('android' | 'ios')、名称与分辨率，可用于跨平台分支判断。",
      },
      { field: "size()", type: "{ width: number; height: number }", desc: "屏幕宽高像素。" },
      { field: "currentApp()", type: "string", desc: "当前前台应用包名。" },
      { field: "screenshot()", type: "Uint8Array", desc: "当前帧图像二进制字节。" },
    ],
    example: `const dev = await ctx.device.info();
if (dev.platform === "ios") {
  ctx.log.info("当前运行在 iOS 设备", { deviceId: dev.deviceId, name: dev.name });
}
const app = await ctx.device.currentApp();
const shot = await ctx.device.screenshot();
ctx.log.info("截图字节", { app, bytes: shot.byteLength });`,
  },
  {
    id: "device.shell",
    category: "device",
    title: "ctx.device.shell(command) — 执行受控设备 Shell",
    signature: "ctx.device.shell(command: string) => Promise<ShellResult>",
    permission: "device.shell",
    sensitive: true,
    summary:
      "在 Android 设备上执行 adb shell 命令。属于高危权限，在脚本市场安装时会标红提示并要求用户二次确认。",
    params: [
      {
        name: "command",
        type: "string",
        required: "必填",
        desc: "要执行的 adb shell 命令字符串。",
      },
    ],
    returns: [
      { field: "exitCode", type: "number", desc: "进程退出码（0 表示成功）。" },
      { field: "stdout / stderr", type: "string", desc: "标准输出与错误输出内容。" },
    ],
    example: `const res = await ctx.device.shell("dumpsys battery | head -n 5");
ctx.log.info("电池状态", { exitCode: res.exitCode, out: res.stdout });`,
  },
  {
    id: "runtime.sleepSignal",
    category: "runtime",
    title: "ctx.sleep / ctx.sleepRandom / ctx.signal / ctx.run — 节奏控制、结构化产出与运行附件",
    signature:
      "ctx.sleep(ms: number) => Promise<void>\nctx.sleepRandom(minMs: number, maxMs: number) => Promise<void>\nctx.signal: AbortSignal\nctx.run: { readonly runId: string; readonly entryId?: string; readonly dryRun: boolean; readonly targetKind: 'device' | 'headless'; readonly targetId: string; readonly startedAt: number; readonly pilotVersion: string; readonly account?: ScriptRunAccountInfo; setOutput(data: Record<string, unknown>): void; saveArtifact(name: string, content: Uint8Array | string, mimeType?: string): Promise<ScriptArtifactInfo> }",
    summary:
      "沙箱中请务必用 ctx.sleep 或 ctx.sleepRandom（随机区间抖动，模拟自然人工节奏）替代原生 setTimeout，并在循环中检查 ctx.signal.aborted。ctx.run 提供本次运行的只读元信息（runId、entryId、dryRun、targetKind、targetId、startedAt、pilotVersion 及 account），并通过 ctx.run.setOutput() 上报结构化产出（自动脱敏，上限 64 KB，用于历史 KV 卡片、多账号汇总表及通知模板 {{output.xxx}}）以及 ctx.run.saveArtifact() 保存关键截图或 JSON/CSV 附件（随历史自动过期清理）。",
    params: [
      { name: "ms", type: "number", required: "必填 (sleep)", desc: "固定等待毫秒数（>0）。" },
      {
        name: "minMs / maxMs",
        type: "number",
        required: "必填 (sleepRandom)",
        desc: "随机休眠区间（毫秒），在 [minMs, maxMs] 内均匀采样。",
      },
      {
        name: "setOutput(data)",
        type: "Record<string, unknown>",
        required: "按需",
        desc: "增量合并本次运行的结构化键值产出（也可在返回值中通过 data 或 output 字段提供）。",
      },
      {
        name: "saveArtifact(name, content, mimeType?)",
        type: "string, Uint8Array | string, string?",
        required: "按需",
        desc: "保存单次运行附件（单文件 ≤ 5 MB，单次最多 10 个 / 总计 20 MB，文本附件自动脱敏）。",
      },
    ],
    returns: [
      {
        field: "sleep / sleepRandom",
        type: "Promise<void>",
        desc: "正常唤醒 resolve；中止时抛出 ABORTED。",
      },
      {
        field: "ctx.run",
        type: "ScriptRunInfo",
        desc: "运行元信息及 setOutput / saveArtifact 产出上报接口。",
      },
      {
        field: "saveArtifact()",
        type: "Promise<ScriptArtifactInfo>",
        desc: "返回 { artifactId, name, mimeType, sizeBytes }。",
      },
    ],
    example: `ctx.log.info("任务启动", { runId: ctx.run.runId, dryRun: ctx.run.dryRun });
ctx.run.setOutput({ signedIn: true, pointsDelta: 50, balance: 1280 });
await ctx.run.saveArtifact("report.json", JSON.stringify({ ok: true }), "application/json");
for (let i = 0; i < 5; i++) {
  if (ctx.signal.aborted) break;
  await ctx.sleepRandom(800, 1800);
}`,
  },
  {
    id: "runtime.waitForHuman",
    category: "runtime",
    title: "ctx.waitForHuman(message, options?) — 人机协作断点接管（验证码/弹窗人工处理）",
    signature:
      "ctx.waitForHuman(message: string, options?: { title?: string; timeoutMs?: number; notify?: boolean }) => Promise<{ resumed: boolean; action: 'continue' | 'abort' | 'timeout'; waitedMs: number; note?: string }>",
    summary:
      "遇到滑块验证码、风控弹窗或登录失效时暂停脚本，推送带设备投屏直达链接的通知并在投屏顶部浮出「人工处理中」横幅同时解锁操控；用户在控制台手动处理完点击「继续执行」后原地恢复。",
    params: [
      {
        name: "message",
        type: "string",
        required: "必填",
        desc: "展示给用户的操作提示（如“请完成滑块验证码后点击继续”）。",
      },
      {
        name: "options.title",
        type: "string",
        required: "可选",
        defaultVal: "'需要人工协助'",
        desc: "横幅与通知标题。",
      },
      {
        name: "options.timeoutMs",
        type: "number",
        required: "可选",
        defaultVal: "300000 (5分钟)",
        desc: "最长等待毫秒数（范围 5 秒 ~ 60 分钟）。",
      },
      {
        name: "options.notify",
        type: "boolean",
        required: "可选",
        defaultVal: "true",
        desc: "是否通过通知渠道推送带直达链接的提醒。",
      },
    ],
    returns: [
      {
        field: "resumed",
        type: "boolean",
        desc: "用户点击「继续执行」时为 true，中止或超时为 false。",
      },
      {
        field: "action",
        type: "'continue' | 'abort' | 'timeout'",
        desc: "人工处理结果动作。",
      },
      {
        field: "waitedMs",
        type: "number",
        desc: "实际等待耗时（毫秒）。",
      },
    ],
    example: `const captcha = await ctx.screen.find({ textContains: "滑动验证" }, { source: "full" });
if (captcha) {
  const res = await ctx.waitForHuman("请完成滑块验证后点击继续", {
    title: "遇到滑块验证码",
    timeoutMs: 3 * 60 * 1000,
  });
  if (!res.resumed) {
    return { status: "blocked", reason: res.note ?? "人工未完成处理" };
  }
}`,
  },
  {
    id: "runtime.store",
    category: "runtime",
    title: "ctx.store.{get, set, delete, list} — 持久化脚本 KV 存储（支持 TTL）",
    signature:
      "ctx.store.get<T>(key) => Promise<T | undefined>\nctx.store.set<T>(key, value, options?: { ttlSec?: number }) => Promise<void>\nctx.store.delete(key) => Promise<boolean>\nctx.store.list(prefix?: string) => Promise<Record<string, unknown>>",
    permission: "kv.rw",
    summary:
      "按脚本 ID 物理隔离的 SQLite 键值存储。支持通过 { ttlSec } 设置自动过期时间，以及通过 list(prefix?) 按前缀批量枚举未过期键值。试运行（dry-run）期间写入只作用于本次运行的内存层、不落盘，TTL 与 list 行为与正式执行完全一致。",
    params: [
      { name: "key", type: "string", required: "必填", desc: "键名（同脚本共享同一命名空间）。" },
      {
        name: "value",
        type: "JSON-serializable",
        required: "必填 (set)",
        desc: "任意可 JSON 序列化的值。",
      },
      {
        name: "options.ttlSec",
        type: "number",
        required: "可选 (set)",
        desc: "过期时间（秒）；到期后 get 返回 undefined 且不出现在 list 结果中。",
      },
      {
        name: "prefix",
        type: "string",
        required: "可选 (list)",
        desc: "键名前缀过滤；不传则返回当前脚本全部未过期键值。",
      },
    ],
    returns: [
      {
        field: "get()",
        type: "T | undefined",
        desc: "读取到的数据；键不存在或已过期返回 undefined。",
      },
      { field: "delete()", type: "boolean", desc: "是否实际删除了键。" },
      {
        field: "list()",
        type: "Record<string, unknown>",
        desc: "所有匹配前缀且未过期的键值对象。",
      },
    ],
    example: `const today = new Date().toISOString().slice(0, 10);
if (await ctx.store.get(\`done:\${today}\`)) {
  return { status: "skipped", reason: "今日已完成" };
}
await ctx.store.set(\`done:\${today}\`, true, { ttlSec: 86400 });
const allDone = await ctx.store.list("done:");`,
  },
  {
    id: "runtime.env",
    category: "runtime",
    title:
      "ctx.env.{get, list, markCurrent, markStatus, set, setCurrent} — 环境变量与自动多账号凭据中心",
    signature:
      "ctx.env.get(name: string) => Promise<string | undefined>\nctx.env.list(name: string) => Promise<ScriptEnvEntry[]>\nctx.env.markCurrent(status: 'active' | 'expired' | 'invalid', message?: string) => Promise<void>\nctx.env.markStatus(id: string, status: 'active' | 'expired' | 'invalid', message?: string) => Promise<void>\nctx.env.set(name: string, value: string, options?: ScriptEnvWriteOptions) => Promise<ScriptEnvEntry>\nctx.env.setCurrent(value: string) => Promise<ScriptEnvEntry>",
    permission:
      "env.read（需在 manifest 声明 accountEnv 或 allowedEnv 白名单；状态回写需 env.status；凭据写回需 env.write）",
    summary:
      "遵循最小权限原则：脚本只能读写 manifest.json 中通过 accountEnv 或 allowedEnv 显式声明的变量名，越权访问其他环境变量会被网关直接拒绝。若声明了 manifest.accountEnv，平台会在手动运行、定时调度、Webhook、MCP 等所有入口自动按多账号并发隔离执行（每账号独立 ctx.store 与日志），脚本按单账号写法调用 ctx.env.get() 与 ctx.env.markCurrent() 即可；具备 env.write 权限的真机恢复脚本或令牌刷新脚本还可通过 ctx.env.set() / ctx.env.setCurrent() 将新凭据受控写回并自动重置为 active（立即加入脱敏表，dry-run 仅作用于内存不落盘）。所有读出与写入的值（长度 ≥ 4）均会自动脱敏为 ***。",
    params: [
      {
        name: "name",
        type: "string",
        required: "必填 (get/list/set)",
        desc: "环境变量名，必须在 manifest.accountEnv 或 manifest.allowedEnv 白名单中声明。",
      },
      {
        name: "status / message",
        type: "ScriptEnvStatus / string?",
        required: "必填 (markCurrent)",
        desc: "当前账号的目标状态（active/expired/invalid）及可选原因说明；无需手传 envId。",
      },
      {
        name: "id / status / message",
        type: "string / ScriptEnvStatus / string?",
        required: "必填 (markStatus)",
        desc: "非 accountEnv 场景下按凭据条目 id 回写状态。",
      },
      {
        name: "value / options",
        type: "string / { id?: string; remark?: string; tags?: string[]; enabled?: boolean }",
        required: "必填 (set/setCurrent)",
        desc: "要写回的新凭据值（非空且 ≤ 64 KiB）。set 默认更新当前账号或按 (name, remark) 匹配/新建；setCurrent 直接更新当前绑定账号并重置状态为 active。",
      },
    ],
    returns: [
      {
        field: "get()",
        type: "string | undefined",
        desc: "返回同名第一条已启用变量的值（多账号模式下自动返回当前账号）；不存在则返回 undefined。",
      },
      {
        field: "list()",
        type: "ScriptEnvEntry[]",
        desc: "返回同名全部已启用条目数组（多账号模式下仅含当前账号），每项含 id、name、value、remark?、status。",
      },
      {
        field: "set() / setCurrent()",
        type: "Promise<ScriptEnvEntry>",
        desc: "返回被更新或新建的凭据条目对象（含 id、name、value、remark?、status）。",
      },
    ],
    example: `// manifest.json 声明 "accountEnv": "MY_APP_COOKIE"（自动计入 allowedEnv）
// 1. Headless 脚本读取并标记过期
const cookie = await ctx.env.get("MY_APP_COOKIE");
if (!cookie) return { status: "blocked", summary: "未配置 MY_APP_COOKIE" };

const res = await ctx.http.fetch("https://api.example.com/checkin", {
  headers: { Cookie: cookie },
});
if (res.status === 401) {
  await ctx.env.markCurrent("expired", "401 Cookie 已过期");
  return { status: "blocked", summary: "Cookie 已过期" };
}
await ctx.env.markCurrent("active");

// 2. 具备 env.write 权限的真机恢复脚本写回刷新后的凭据
// await ctx.env.setCurrent(freshCookie);
return { status: "done", summary: \`账号 \${ctx.run.account?.remark ?? "默认"} 签到成功\` };`,
  },
  {
    id: "runtime.logNotify",
    category: "runtime",
    title:
      "ctx.log.*、ctx.notify.send 与 ctx.interact.{waitForApproval, requestApproval} — 日志、推送与人机交互表单",
    signature:
      "ctx.log.{debug,info,warn,error}(message, meta?)\nctx.log.act(action, reason?, meta?)\nctx.log.decide(decision, reason?, meta?)\nctx.log.step<T>(title, fn, meta?) => Promise<T>\nctx.log.child(bindings) => ScriptLogApi\nctx.log.redact(secret: string) => void\nctx.notify.send(message: string | NotifyMessage) => Promise<void>\nctx.interact.waitForApproval(req: WaitForApprovalRequest) => Promise<ApprovalWaitResult>\nctx.interact.requestApproval(req: RequestApprovalRequest) => Promise<ApprovalRequestHandle>",
    permission: "notify.send（仅 notify.* 与 interact.* 需要；ctx.log 免权限且不占 RPC 限流配额）",
    summary:
      "ctx.log 采用正交的 level（debug/info/warn/error）与 kind（log/action/decision/step/console/lifecycle）模型，并自动桥接 console.*。ctx.notify.send 用于多渠道告警推送；ctx.interact.waitForApproval()（模式 A）发送必达审批通知，支持自定义动态表单字段（fields: text/password/textarea/number/boolean/select/multiselect，password 类型自动掩码与脱敏），阻塞等待用户提交并返回 { action, values }；ctx.interact.requestApproval()（模式 B）发送审批后立即返回 approvalId，动作配置 callback: true 时会在用户确认后回调当前脚本的 onApproval(ctx, approval) 钩子（传入 { approvalId, action, values, payload, resolvedBy, sourceRunId }，不污染 ctx.params；未定义 onApproval 时回退至 run(ctx)），也可使用 runScript 触发其他脚本或指定 entryId（dry-run 期间不真实推送/触发）。",
    params: [
      {
        name: "message / action / decision",
        type: "string | { title?, body, level?, actionUrl? }",
        required: "必填",
        desc: "日志正文、动作描述、决策结论，或结构化通知对象（NotifyMessage 支持可选 actionUrl 指定点击通知跳转的站内 `/#/...` / `#/...` 路径或外部 `https://...` URL，不传时默认跳转至本次运行详情页）。",
      },
      {
        name: "reason",
        type: "string",
        required: "可选 (act/decide)",
        desc: "解释为什么执行该动作或判定该状态，结构化存储并在界面高亮展示。",
      },
      {
        name: "meta / bindings",
        type: "Record<string, unknown>",
        required: "可选 (log/child)",
        desc: "附带结构化上下文（child 绑定的字段会自动合并进该子日志器的每条日志）。",
      },
      {
        name: "title / fn",
        type: "string / () => Promise<T> | T",
        required: "必填 (step)",
        desc: "步骤名称与执行体；嵌套调用会生成「父步骤 > 子步骤」路径并自动记录耗时（ms）。",
      },
      {
        name: "secret",
        type: "string",
        required: "必填 (redact)",
        desc: "需要动态脱敏的敏感字符串（长度 ≥ 4），后续日志及元信息均自动替换为 ***。",
      },
      {
        name: "req (waitForApproval / requestApproval)",
        type: "{ title, body?, fields?, payload?, actions, timeoutMs? / ttlMs?, level? }",
        required: "必填 (审批)",
        desc: "审批标题、正文、可选最多 12 个动态表单字段（fields）、异步审批透传上下文（payload，上限 16 KB）、1~5 个动作按钮（{ id, label, style?, confirm?, skipValidation?, callback?, runScript? }；同脚本异步回调推荐直接写 callback: true，跨脚本触发使用 runScript）及超时/有效期；自动绕过规则与静默期必达。",
      },
    ],
    returns: [
      {
        field: "step()",
        type: "Promise<T>",
        desc: "透传 fn 的返回值；若 fn 抛错则在记录失败耗时后原样抛出。",
      },
      {
        field: "child()",
        type: "ScriptLogApi",
        desc: "附带默认 meta 绑定的子日志器实例。",
      },
      {
        field: "notify.send()",
        type: "Promise<void>",
        desc: "通知投递请求进入消息队列后 resolve。",
      },
      {
        field: "interact.waitForApproval()",
        type: "Promise<ApprovalWaitResult>",
        desc: "返回 { approvalId, status, action?, values?, resolvedBy?, waitedMs }（password 字段值自动注入沙箱脱敏表）。",
      },
      {
        field: "interact.requestApproval()",
        type: "Promise<ApprovalRequestHandle>",
        desc: "立即返回 { approvalId, expiresAt }，无需阻塞当前脚本。",
      },
    ],
    example: `const log = ctx.log.child({ module: "checkin" });
await log.step("每日签到", async () => {
  log.debug("当前候选坐标", { x: 520, y: 1280 });
  log.decide("进入签到页", "识别到「立即签到」按钮");
  log.act("点击签到按钮", "满足每日首次签到条件", { x: 520, y: 1280 });
});
log.redact(sessionToken);
await ctx.notify.send({
  title: "示例应用出现滑块验证",
  body: "请尽快打开投屏手动滑过",
  level: "warn",
  actionUrl: "/#/devices/android-1",
});

// 模式 A：推送带动态表单与按钮的审批并等待反馈
const decision = await ctx.interact.waitForApproval({
  title: "请输入验证码并确认执行",
  body: "检测到敏感操作，请填写验证码后确认。",
  fields: [
    { id: "otp", label: "短信验证码", type: "password", required: true, placeholder: "6 位数字" },
    { id: "dryRunOnly", label: "仅演练", type: "boolean", default: false },
  ],
  actions: [
    { id: "approve", label: "确认执行", style: "primary", confirm: true },
    { id: "cancel", label: "取消", skipValidation: true },
  ],
  timeoutMs: 10 * 60 * 1000,
});
if (decision.action === "approve") {
  ctx.log.info("用户已确认", { dryRunOnly: decision.values?.dryRunOnly });
}`,
  },
  {
    id: "http.fetch",
    category: "runtime",
    title:
      "ctx.http.{fetch, getJson, postJson, postForm, postMultipart, createSession} — 增强型受控 HTTP",
    signature:
      "ctx.http.fetch(url: string, options?: HttpRequestOptions) => Promise<HttpResponse>\nctx.http.getJson<T>(url: string, options?) => Promise<T>\nctx.http.postJson<T>(url: string, body: unknown, options?) => Promise<T>\nctx.http.postForm(url: string, fields: Record<string, string | number | boolean>, options?) => Promise<HttpResponse>\nctx.http.postMultipart(url: string, parts: HttpMultipartPart[], options?) => Promise<HttpResponse>\nctx.http.createSession(options?: HttpSessionOptions) => HttpSessionApi",
    permission: "http.outbound",
    sensitive: true,
    summary:
      "在 L2 沙箱内全局 fetch 已被禁用，外网调用 API 必须通过 ctx.http 经宿主审计代理发起（仅支持 http/https，默认超时 30 秒，单次超时上限默认 60 秒，可在「设置 → 运行数据 → 脚本能力网关限制」调整至最高 300 秒，响应体上限 2 MiB）。支持 Form 表单、Multipart 文件上传、二进制响应（responseType: 'bytes'）、手动重定向（followRedirects: false）、指数退避重试（retries: 0~5）、浏览器/客户端 TLS 与 HTTP/2 指纹模拟（impersonate）以及带自动 CookieJar 管理的会话实例（createSession）。",
    params: [
      {
        name: "url",
        type: "string",
        required: "必填",
        desc: "目标 http:// 或 https:// 地址（在 createSession 中可传相对路径）。",
      },
      {
        name: "body / fields / parts",
        type: "unknown | Record<...> | HttpMultipartPart[]",
        required: "必填 (post*)",
        desc: "JSON 对象、表单字段映射或 multipart 分段数组。",
      },
      {
        name: "options",
        type: "{ method?, headers?, body?, timeoutMs?, responseType?, retries?, retryDelayMs?, followRedirects?, proxy?, impersonate? }",
        required: "可选",
        desc: "支持二进制请求/响应（Uint8Array / responseType: 'bytes'）、自动重试、重定向控制、代理覆盖（proxy 支持 http://、https://、socks5://、socks5h:// 或 false 跳过全局代理）与 TLS/HTTP2 指纹模拟（impersonate 支持 'chrome' | 'firefox' | 'okhttp' | 'ios18' | false；默认关闭，传 false 可在会话内单次退回原生 Node 栈；启用时建议勿手动覆写冲突的 User-Agent / Sec-CH-UA 头）。timeoutMs 为单次请求超时（默认 30000ms），有效区间 100~httpMaxTimeoutMs（平台默认上限 60000ms，最高可配至 300000ms）；超出区间会被自动钳制并输出 warn 日志。",
      },
    ],
    returns: [
      {
        field: "getJson / postJson",
        type: "Promise<T>",
        desc: "解析后的 JSON 对象；非 2xx 状态码或无效 JSON 直接抛出错误。",
      },
      {
        field: "fetch() / postForm() / postMultipart()",
        type: "{ status, ok, headers, setCookies?, text, bytes?, finalUrl? }",
        desc: "原始 HTTP 响应状态码、响应头、Set-Cookie 列表、文本或二进制字节。",
      },
      {
        field: "createSession()",
        type: "HttpSessionApi",
        desc: "内置 CookieJar 的会话对象，支持自动持久化与携带 Cookie，提供 getCookies / setCookie / clearCookies。",
      },
    ],
    example: `const session = ctx.http.createSession({
  baseUrl: "https://api.example.com",
  impersonate: "chrome", // 可选：模拟 Chrome TLS/HTTP2 指纹
});
await session.postForm("/login", { user: "alice", token: "abc" }, { retries: 2 });
const profile = await session.getJson<{ points: number }>("/me");
// 会话内单次请求可传 impersonate: false 退回原生 Node 栈
const health = await session.fetch("/health", { impersonate: false });
ctx.log.info("当前积分", { ...profile, healthOk: health.ok });`,
  },
  {
    id: "runtime.crypto",
    category: "runtime",
    title: "ctx.crypto — 零权限内置加解密与签名工具",
    signature:
      "ctx.crypto.{md5, sha1, sha256, sha512}(data, encoding?) => string\nctx.crypto.hmac(alg, key, data, encoding?) => string\nctx.crypto.aesEncrypt(plaintext, key, opts?) => { ciphertext, iv?, authTag? }\nctx.crypto.aesDecrypt(ciphertext, key, opts?) => string\nctx.crypto.rsaEncrypt(plaintext, publicKeyPem, opts?) => string\nctx.crypto.randomUUID() => string\nctx.crypto.randomBytes(size, encoding?) => string",
    summary:
      "在 Worker 本地执行的纯密码学工具集，无需额外权限声明也不消耗宿主 RPC 配额。覆盖接口签名与 Token 加密所需的哈希、HMAC、AES-128/256（CBC/ECB/GCM）与 RSA-OAEP/PKCS1 公钥加密。",
    params: [
      {
        name: "data / key",
        type: "string | Uint8Array",
        required: "必填",
        desc: "待计算哈希/签名的明文或密钥。",
      },
      {
        name: "encoding",
        type: "'hex' | 'base64'",
        required: "可选",
        defaultVal: "'hex'",
        desc: "输出编码格式。",
      },
      {
        name: "opts (aesEncrypt/aesDecrypt/rsaEncrypt)",
        type: "AesEncryptOptions | AesDecryptOptions | RsaEncryptOptions",
        required: "可选",
        desc: "指定算法（如 aes-256-gcm / aes-128-cbc）、IV、authTag 与填充模式。",
      },
    ],
    returns: [
      {
        field: "md5 / sha* / hmac / rsaEncrypt",
        type: "string",
        desc: "编码后的摘要、签名或密文字符串。",
      },
      {
        field: "aesEncrypt()",
        type: "{ ciphertext, iv?, authTag? }",
        desc: "加密结果对象，GCM 模式附带 authTag。",
      },
      { field: "aesDecrypt()", type: "string", desc: "解密后的 UTF-8 明文。" },
    ],
    example: `const ts = String(Date.now());
const nonce = ctx.crypto.randomUUID();
const sign = ctx.crypto.hmac("sha256", "my-secret", \`\${ts}:\${nonce}\`);
const enc = ctx.crypto.aesEncrypt(
  JSON.stringify({ ts, nonce }),
  ctx.crypto.sha256("passphrase").slice(0, 32),
  { algorithm: "aes-256-gcm" },
);
ctx.log.info("签名完成", { sign, iv: enc.iv });`,
  },
  {
    id: "runtime.ai",
    category: "runtime",
    title: "ctx.ai.{capabilities, ask, vision, locate} — BYOK 多模型 AI 推理与视觉兜底",
    signature:
      "ctx.ai.capabilities() => Promise<ScriptAiCapabilities>\nctx.ai.ask<T = unknown>(prompt: string, options?: ScriptAiAskOptions) => Promise<ScriptAiResult<T>>\nctx.ai.vision<T = unknown>(prompt: string, options?: ScriptAiVisionOptions) => Promise<ScriptAiResult<T>>\nctx.ai.locate(target: string, options?: ScriptAiLocateOptions) => Promise<ScriptAiLocateResult>",
    permission:
      "ai.invoke（capabilities() 免权限；vision/locate 省略 image 自动截图时还需 device.read）",
    summary:
      "通过平台在「设置 → AI 模型」托管的 OpenAI 兼容模型池（BYOK）提供脚本级 AI 兜底能力。支持文本问答/JSON 提取（ask）、识图分析（vision）与视觉定位屏幕坐标（locate）。平台自动处理多 Provider 路由、按 tier 选模、失败自动转移、单次运行调用配额保护与 ctx.env 凭据脱敏；建议在调用视觉能力前先用 ctx.ai.capabilities() 检测 caps.vision 以便无视觉模型时平滑降级。",
    params: [
      {
        name: "prompt / target",
        type: "string",
        required: "必填",
        desc: "ask/vision 为业务提示词；locate 为待定位目标的自然语言描述（如「弹窗右上角白色关闭按钮」）。",
      },
      {
        name: "options.json / jsonSchema",
        type: "boolean / Record<string, unknown>",
        required: "可选 (ask/vision)",
        defaultVal: "false",
        desc: "开启 json 或传入 jsonSchema 时自动要求模型输出 JSON 并解析至 result.json（兼容不支持 response_format 的模型）。",
      },
      {
        name: "options.tier / reasoning / system",
        type: "'fast' | 'balanced' | 'strong' / 'off' | 'low' | 'medium' | 'high' / string",
        required: "可选",
        desc: "按语义档位优先选模、指定思考强度（reasoning，不支持时自动降级兼容），或补充领域背景系统提示词。",
      },
      {
        name: "options.image / mimeType",
        type: "Uint8Array / string",
        required: "可选 (vision/locate)",
        desc: "自定义图片字节与 MIME 类型；在设备模式下省略时自动调用截屏（需 device.read 权限）。",
      },
      {
        name: "options.hint / minConfidence",
        type: "string / number",
        required: "可选 (locate)",
        defaultVal: "minConfidence = 0.5",
        desc: "补充视觉位置线索与最低置信度阈值（0~1），低于阈值或未找到时返回 found: false。",
      },
    ],
    returns: [
      {
        field: "capabilities()",
        type: "{ text, vision, remainingCalls, maxCallsPerRun, tiers }",
        desc: "当前运行可用文本/视觉 AI 能力、剩余调用次数、单次上限与可用档位列表；未配置或无权限时安全返回全 false / 0 / []。",
      },
      {
        field: "ask() / vision()",
        type: "{ text, json?, reasoning?, model, providerName, durationMs, failoverFrom?, usage? }",
        desc: "模型返回文本（自动剥离思考标签并提取至 reasoning）、解析后的 json 对象、命中 Provider 名称、故障转移记录与用量信息。",
      },
      {
        field: "locate()",
        type: "{ found, x?, y?, normalizedX?, normalizedY?, confidence, reason?, reasoning?, model, providerName, durationMs, failoverFrom? }",
        desc: "found 为 true 且存在 x/y 时可直接传给 ctx.device.click(pos.x, pos.y)。",
      },
    ],
    example: `const caps = await ctx.ai.capabilities();
if (caps.vision) {
  const closePos = await ctx.ai.locate("弹窗右上角的白色关闭图标", {
    minConfidence: 0.65,
    tier: "fast",
  });
  if (closePos.found && closePos.x !== undefined && closePos.y !== undefined) {
    await ctx.device.click(closePos.x, closePos.y);
  }
} else {
  // 无视觉模型时平滑降级到传统返回键或人工协助
  await ctx.device.back();
}`,
  },
  {
    id: "runtime.ssh",
    category: "runtime",
    title: "ctx.ssh.exec(target, command, options?) — 受控远程 SSH 命令执行",
    signature:
      "ctx.ssh.exec(target: string, command: string, options?: SshExecOptions) => Promise<SshExecResult>",
    permission: "ssh.exec",
    sensitive: true,
    summary:
      "在「设置 → SSH 主机」预先托管的远程服务器上执行单次非交互式命令（不开放 PTY、SFTP 或端口转发）。target 必须严格匹配已配置的主机名称（禁止传裸 IP、主机名或 Profile ID），平台在宿主侧统一完成私钥/密码凭据管理、自动脱敏、主机公钥指纹固定（留空时首次成功连接自动固定 TOFU 并记入审计日志）、脚本白名单校验以及完整命令审计日志；dry-run 模式下不会建立网络连接，直接返回带 dryRun: true 的模拟 SshExecResult。",
    params: [
      {
        name: "target",
        type: "string",
        required: "必填",
        desc: "在「设置 → SSH 主机」中配置的主机名称（如 'prod-server'）；推荐通过运行参数 ctx.params 传入以保持脚本通用性。",
      },
      {
        name: "command",
        type: "string",
        required: "必填",
        desc: "要在远端执行的非交互式命令字符串（非空且不超过 64 KiB）。",
      },
      {
        name: "options.cwd",
        type: "string",
        required: "可选",
        desc: "远端工作目录；网关会自动做 POSIX 单引号安全转义并在命令前拼接 cd -- '...' &&。",
      },
      {
        name: "options.env",
        type: "Record<string, string>",
        required: "可选",
        desc: "注入的环境变量键值对（键名需满足 ^[A-Za-z_][A-Za-z0-9_]*$，值禁止含换行或空字节）。",
      },
      {
        name: "options.timeoutMs",
        type: "number",
        required: "可选",
        defaultVal: "主机配置默认超时（默认 60000ms）",
        desc: "单次命令执行超时（毫秒），受主机配置与脚本总超时约束；超时时抛出异常。",
      },
      {
        name: "options.maxOutputBytes",
        type: "number",
        required: "可选",
        defaultVal: "65536 (64 KiB)",
        desc: "stdout 与 stderr 各自保留的最大字节数（上限 512 KiB），超出时截断并将 truncated 置为 true。",
      },
    ],
    returns: [
      {
        field: "exitCode",
        type: "number | null",
        desc: "远端进程退出码（0 表示成功；被信号终止时可能为 null）。",
      },
      {
        field: "signal",
        type: "string | undefined",
        desc: "若远端进程因信号中止，返回对应信号名（如 SIGKILL / SIGTERM）。",
      },
      {
        field: "stdout / stderr",
        type: "string",
        desc: "已做敏感词脱敏与长度截断的标准输出与标准错误文本。",
      },
      {
        field: "durationMs",
        type: "number",
        desc: "本次 SSH 执行耗时（毫秒）。",
      },
      {
        field: "truncated / dryRun",
        type: "boolean",
        desc: "truncated 表示输出是否因超过 maxOutputBytes 被截断；dryRun 在演练模式下为 true。",
      },
    ],
    example: `const target = ctx.params.sshTarget ?? "prod-server";
const res = await ctx.ssh.exec(
  target,
  "uname -a && df -h /",
  { cwd: "/srv/demo-app", timeoutMs: 30_000 },
);
if (res.exitCode !== 0) {
  throw new Error(\`命令执行失败 (exit \${res.exitCode}): \${res.stderr}\`);
}
ctx.log.info("远程检查完成", { out: res.stdout, durationMs: res.durationMs });`,
  },
];

const MULTI_ENTRY_MANIFEST = `{
  "id": "acme.demo-suite",
  "name": "示例多任务套件",
  "version": "1.0.0",
  "entry": "index.ts",
  "author": "your-name",
  "targetApp": {
    "id": "demo-app",
    "name": "示例应用",
    "androidPkg": "com.example.app"
  },
  "platforms": ["android"],
  "triggerMode": "hybrid",
  "tags": ["示例", "套件"],
  "permissions": ["device.read", "device.input", "ocr.read", "kv.rw"],
  "entries": [
    {
      "id": "sign-in",
      "name": "每日签到",
      "exportName": "signIn",
      "triggerMode": "queue",
      "defaultEnabled": true,
      "defaultInQueue": true,
      "taskKinds": [
        { "id": "sign", "label": "签到" },
        { "id": "claim", "label": "领奖" }
      ]
    },
    {
      "id": "bubble-patrol",
      "name": "气泡巡检",
      "exportName": "bubblePatrol",
      "triggerMode": "cooldown",
      "defaultEnabled": true
    }
  ]
}`;

const MULTI_ENTRY_CODE = `import { defineScript } from "@pilot/script-sdk";
import { openAppHome } from "./common.js"; // 公共逻辑只打包 1 份！

export const signIn = defineScript({
  async run(ctx) {
    await openAppHome(ctx);
    // ...签到流程
    return { status: "done", summary: "签到完成" };
  },
});

export const bubblePatrol = defineScript({
  async run(ctx) {
    await openAppHome(ctx);
    // 识别页面倒计时 "15分后可领"，返回动态冷却协议：
    return {
      status: "waiting",
      nextRunAfterSec: 15 * 60,
      reason: "任务冷却 15 分钟",
    };
  },
});

export default signIn;`;

const COOLDOWN_EXAMPLE = `// 写法 A：指定多少秒后再次执行（推荐，最简洁）
return {
  status: "waiting",       // "waiting" | "claimed" | "blocked" | "done" | "skipped"
  nextRunAfterSec: 900,    // 15 分钟后调度器会自动再次唤醒此脚本
  reason: "界面显示 15:00 后可领取下一轮体力",
};

// 写法 B：直接指定绝对时间戳（例如次日 08:00 窗口）
const nextMorning = new Date();
nextMorning.setDate(nextMorning.getDate() + 1);
nextMorning.setHours(8, 5, 0, 0);
return {
  status: "claimed",
  nextRunAt: nextMorning.getTime(),
  reason: "今日份额已领完，预约明日 08:05 再试",
};`;

export function ScriptApiDocs({
  onCopySuccess,
}: {
  onDownloadDts?: () => void;
  onCopySuccess: (msg: string) => void;
}) {
  const { t, locale } = useI18n();
  const { isHeadlessMode } = useAppStore();
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [enDocs, setEnDocs] = useState<EnDocsModule | null>(cachedEnDocs);

  const visibleCategories = useMemo(
    () =>
      isHeadlessMode
        ? API_CATEGORIES.filter((c) => c.id !== "device" && c.id !== "screen")
        : API_CATEGORIES,
    [isHeadlessMode],
  );

  useEffect(() => {
    if (isHeadlessMode && (category === "device" || category === "screen")) {
      setCategory("all");
    }
  }, [isHeadlessMode, category]);

  useEffect(() => {
    if (locale !== "en-US" || cachedEnDocs) return;
    let active = true;
    void import("./scriptApiDocs.en-US.js").then((mod) => {
      cachedEnDocs = mod;
      if (active) setEnDocs(mod);
    });
    return () => {
      active = false;
    };
  }, [locale]);

  const activeDocs = locale === "en-US" && enDocs ? enDocs.API_DOCS_EN : API_DOCS;
  const activeCooldownExample =
    locale === "en-US" && enDocs ? enDocs.COOLDOWN_EXAMPLE_EN : COOLDOWN_EXAMPLE;
  const activeMultiManifest =
    locale === "en-US" && enDocs ? enDocs.MULTI_ENTRY_MANIFEST_EN : MULTI_ENTRY_MANIFEST;
  const activeMultiCode =
    locale === "en-US" && enDocs ? enDocs.MULTI_ENTRY_CODE_EN : MULTI_ENTRY_CODE;

  const filteredDocs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return activeDocs.filter((doc) => {
      if (
        isHeadlessMode &&
        (doc.category === "device" ||
          doc.category === "screen" ||
          doc.id === "runtime.waitForHuman")
      ) {
        return false;
      }
      if (category !== "all" && doc.category !== category) return false;
      if (!q) return true;
      const hay =
        `${doc.title} ${doc.signature} ${doc.summary} ${doc.permission ?? ""} ${doc.params.map((p) => p.name + p.desc).join(" ")}`.toLowerCase();
      return hay.includes(q);
    });
  }, [activeDocs, category, isHeadlessMode, search]);

  const copyText = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedId(id);
    onCopySuccess(t("scripts.docs.copied"));
    window.setTimeout(() => {
      setCopiedId((cur) => (cur === id ? null : cur));
    }, 1500);
  };

  return (
    <div className="pl-stack pl-stack-lg">
      <Card title={t("scripts.docs.searchCardTitle")}>
        <div className="pl-stack">
          <div className="pl-grid pl-grid-2" style={{ alignItems: "start" }}>
            <label className="pl-field">
              <span className="pl-label">{t("scripts.docs.searchLabel")}</span>
              <div className="pl-relative">
                <Search
                  size={15}
                  className="muted"
                  style={{
                    position: "absolute",
                    left: 11,
                    top: "50%",
                    transform: "translateY(-50%)",
                    pointerEvents: "none",
                  }}
                />
                <input
                  className="pl-input"
                  style={{ paddingLeft: 34 }}
                  placeholder={t("scripts.docs.searchPlaceholder")}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            </label>
            <div className="pl-field">
              <span className="pl-label">{t("scripts.docs.categoryLabel")}</span>
              <div
                className="pl-row"
                style={{ flexWrap: "wrap", gap: 6, minHeight: 38, alignItems: "center" }}
              >
                {visibleCategories.map((cat) => (
                  <FilterChip
                    key={cat.id}
                    active={category === cat.id}
                    onClick={() => setCategory(cat.id)}
                  >
                    {t(cat.labelKey)}
                  </FilterChip>
                ))}
              </div>
            </div>
          </div>

          <div
            style={{
              padding: 12,
              borderRadius: 10,
              background: "var(--bg-elevated)",
              border: "1px solid var(--border-subtle)",
              fontSize: "var(--text-sm)",
            }}
          >
            <strong>{t("scripts.docs.sandboxTitle")}</strong> {t("scripts.docs.sandboxBody1")}{" "}
            <code className="mono">--permission</code> {t("scripts.docs.sandboxBody2")}{" "}
            <code className="mono">ctx</code> {t("scripts.docs.sandboxBody3")}{" "}
            <code className="mono">manifest.json</code> {t("scripts.docs.sandboxBody4")}{" "}
            <code className="mono">permissions</code> {t("scripts.docs.sandboxBody5")}{" "}
            <code className="mono">PERMISSION_DENIED</code>.
          </div>
        </div>
      </Card>

      {filteredDocs.map((doc) => (
        <Card
          key={doc.id}
          className="pl-api-doc-card"
          title={
            <span className="pl-row pl-flex-nowrap pl-items-start pl-gap-1-5">
              <FileCode2 size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>{doc.title}</span>
            </span>
          }
          action={
            doc.permission ? (
              <Badge tone={doc.sensitive ? "danger" : "info"}>
                {doc.sensitive && <ShieldAlert size={11} style={{ flexShrink: 0 }} />}{" "}
                {t("scripts.docs.permissionBadge", { permission: doc.permission })}
              </Badge>
            ) : (
              <Badge tone="success">{t("scripts.docs.noPermissionBadge")}</Badge>
            )
          }
        >
          <div className="pl-stack">
            <pre
              className="pl-log-box mono"
              style={{
                whiteSpace: "pre-wrap",
                maxHeight: "none",
                margin: 0,
                padding: "8px 12px",
                color: "var(--accent-primary)",
              }}
            >
              {doc.signature}
            </pre>

            <div className="secondary pl-text-base">{doc.summary}</div>

            {doc.params.length > 0 && (
              <div>
                <div className="pl-font-semibold pl-mb-1-5 pl-text-sm">
                  {t("scripts.docs.paramsHeading")}
                </div>
                <div className="pl-table-wrap pl-desktop-table">
                  <table className="pl-table">
                    <thead>
                      <tr>
                        <th>{t("scripts.docs.colParam")}</th>
                        <th>{t("scripts.docs.colType")}</th>
                        <th>{t("scripts.docs.colRequired")}</th>
                        <th>{t("scripts.docs.colDefault")}</th>
                        <th>{t("scripts.docs.colDesc")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {doc.params.map((p) => (
                        <tr key={p.name}>
                          <td className="mono pl-font-semibold">{p.name}</td>
                          <td className="mono pl-text-xs">{p.type}</td>
                          <td>
                            <Badge
                              tone={
                                p.requiredFlag ||
                                p.required.startsWith("必填") ||
                                p.required.startsWith("Required")
                                  ? "amber"
                                  : "neutral"
                              }
                            >
                              {p.required}
                            </Badge>
                          </td>
                          <td className="mono muted">{p.defaultVal ?? "—"}</td>
                          <td>{p.desc}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="pl-mobile-cards">
                  {doc.params.map((p) => (
                    <div key={p.name} className="pl-api-doc-field-card">
                      <div className="pl-row pl-gap-1-5 pl-flex-wrap">
                        <code className="mono pl-font-semibold pl-text-sm">{p.name}</code>
                        <Badge
                          tone={
                            p.requiredFlag ||
                            p.required.startsWith("必填") ||
                            p.required.startsWith("Required")
                              ? "amber"
                              : "neutral"
                          }
                        >
                          {p.required}
                        </Badge>
                        {p.defaultVal && (
                          <span className="mono muted pl-text-xs">
                            {t("scripts.docs.colDefault")}: {p.defaultVal}
                          </span>
                        )}
                      </div>
                      <code className="pl-api-doc-type mono">{p.type}</code>
                      <div className="pl-api-doc-desc">{p.desc}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <div className="pl-font-semibold pl-mb-1-5 pl-text-sm">
                {t("scripts.docs.returnsHeading")}
              </div>
              <div className="pl-table-wrap pl-desktop-table">
                <table className="pl-table">
                  <thead>
                    <tr>
                      <th>{t("scripts.docs.colReturn")}</th>
                      <th>{t("scripts.docs.colType")}</th>
                      <th>{t("scripts.docs.colDesc")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {doc.returns.map((r) => (
                      <tr key={r.field}>
                        <td className="mono pl-font-semibold">{r.field}</td>
                        <td className="mono pl-text-xs">{r.type}</td>
                        <td>{r.desc}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="pl-mobile-cards">
                {doc.returns.map((r) => (
                  <div key={r.field} className="pl-api-doc-field-card">
                    <code className="mono pl-font-semibold pl-text-sm">{r.field}</code>
                    <code className="pl-api-doc-type mono">{r.type}</code>
                    <div className="pl-api-doc-desc">{r.desc}</div>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <div className="pl-between pl-mb-1-5">
                <span className="pl-font-semibold pl-text-sm">
                  {t("scripts.docs.exampleHeading")}
                </span>
                <Button size="sm" onClick={() => copyText(doc.id, doc.example)}>
                  {copiedId === doc.id ? <Check size={12} /> : <Copy size={12} />}{" "}
                  {copiedId === doc.id
                    ? t("scripts.docs.copiedBtn")
                    : t("scripts.docs.copyCodeBtn")}
                </Button>
              </div>
              <pre
                className="pl-log-box mono"
                style={{ whiteSpace: "pre-wrap", maxHeight: "none", margin: 0 }}
              >
                {doc.example}
              </pre>
            </div>
          </div>
        </Card>
      ))}

      <Card title={t("scripts.docs.cooldownCardTitle")}>
        <div className="pl-stack pl-stack-md">
          <p className="secondary pl-m-0 pl-text-base">
            {t("scripts.docs.cooldownIntro1")} <code className="mono">run(ctx)</code>{" "}
            {t("scripts.docs.cooldownIntro2")} <code className="mono">nextRunAfterSec</code>{" "}
            {t("scripts.docs.cooldownIntro3")} <code className="mono">nextRunAt</code>{" "}
            {t("scripts.docs.cooldownIntro4")}
          </p>
          {(() => {
            const cooldownFields = [
              {
                field: "status",
                type: "'done' | 'waiting' | 'claimed' | 'blocked' | 'skipped'",
                desc: t("scripts.docs.cooldownStatusDesc"),
              },
              {
                field: "nextRunAfterSec",
                type: "number",
                desc: t("scripts.docs.cooldownAfterSecDesc"),
              },
              {
                field: "nextRunAt",
                type: "number",
                desc: t("scripts.docs.cooldownAtDesc"),
              },
              {
                field: "reason / summary",
                type: "string",
                desc: t("scripts.docs.cooldownReasonDesc"),
              },
            ];
            return (
              <>
                <div className="pl-table-wrap pl-desktop-table">
                  <table className="pl-table">
                    <thead>
                      <tr>
                        <th>{t("scripts.docs.colField")}</th>
                        <th>{t("scripts.docs.colType")}</th>
                        <th>{t("scripts.docs.colDesc")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {cooldownFields.map((item) => (
                        <tr key={item.field}>
                          <td className="mono">{item.field}</td>
                          <td className="mono">{item.type}</td>
                          <td>{item.desc}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="pl-mobile-cards">
                  {cooldownFields.map((item) => (
                    <div key={item.field} className="pl-api-doc-field-card">
                      <code className="mono pl-font-semibold pl-text-sm">{item.field}</code>
                      <code className="pl-api-doc-type mono">{item.type}</code>
                      <div className="pl-api-doc-desc">{item.desc}</div>
                    </div>
                  ))}
                </div>
              </>
            );
          })()}
          <pre
            className="pl-log-box mono"
            style={{ whiteSpace: "pre-wrap", maxHeight: "none", margin: 0 }}
          >
            {activeCooldownExample}
          </pre>
        </div>
      </Card>

      <Card title={t("scripts.docs.multiEntryCardTitle")}>
        <div className="pl-stack">
          <p className="secondary pl-m-0 pl-text-base">
            {t("scripts.docs.multiEntryIntro1")}
            <strong>{t("scripts.docs.multiEntryIntroStrong")}</strong>
            {t("scripts.docs.multiEntryIntro2")} <code className="mono">manifest.json</code>{" "}
            {t("scripts.docs.multiEntryIntro3")} <code className="mono">targetApp</code>{" "}
            {t("scripts.docs.multiEntryIntro4")} <code className="mono">entries[]</code>
            {t("scripts.docs.multiEntryIntro5")}
          </p>
          <div className="pl-grid pl-grid-2">
            <div>
              <div className="pl-between pl-mb-1-5">
                <strong>manifest.json</strong>
                <Button size="sm" onClick={() => copyText("manifest", activeMultiManifest)}>
                  {copiedId === "manifest" ? <Check size={12} /> : <Copy size={12} />}{" "}
                  {t("scripts.docs.copyBtn")}
                </Button>
              </div>
              <pre
                className="pl-log-box mono"
                style={{ whiteSpace: "pre-wrap", maxHeight: "none", margin: 0 }}
              >
                {activeMultiManifest}
              </pre>
            </div>
            <div>
              <div className="pl-between pl-mb-1-5">
                <strong>index.ts</strong>
                <Button size="sm" onClick={() => copyText("multicode", activeMultiCode)}>
                  {copiedId === "multicode" ? <Check size={12} /> : <Copy size={12} />}{" "}
                  {t("scripts.docs.copyBtn")}
                </Button>
              </div>
              <pre
                className="pl-log-box mono"
                style={{ whiteSpace: "pre-wrap", maxHeight: "none", margin: 0 }}
              >
                {activeMultiCode}
              </pre>
            </div>
          </div>
          <div
            style={{
              padding: 12,
              borderRadius: 10,
              background: "var(--bg-elevated)",
              border: "1px solid var(--border-subtle)",
              fontSize: "var(--text-sm)",
            }}
          >
            <strong>{t("scripts.docs.manifestNotesTitle")}</strong>
            <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
              <li>
                <code className="mono">
                  platforms?: (&quot;android&quot; | &quot;ios&quot; | &quot;headless&quot;)[]
                </code>
                {t("scripts.docs.manifestNotePlatforms")}
              </li>
              <li>
                <code className="mono">
                  taskKinds?: Array&lt;&#123; id: string; label: string &#125;&gt;
                </code>
                {t("scripts.docs.manifestNoteTaskKinds")}
              </li>
              <li>
                <strong>{t("scripts.docs.manifestNoteUpgradeStrong")}</strong>
                {t("scripts.docs.manifestNoteUpgrade1")} <code className="mono">id</code>{" "}
                {t("scripts.docs.manifestNoteUpgrade2")}
              </li>
            </ul>
          </div>
          <div
            style={{
              padding: 12,
              borderRadius: 10,
              background: "var(--bg-elevated)",
              border: "1px solid var(--border-subtle)",
              fontSize: "var(--text-sm)",
            }}
          >
            <strong>{t("scripts.docs.importGuideTitle")}</strong>
            <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
              <li>
                <strong>{t("scripts.docs.importZipStrong")}</strong>
                {t("scripts.docs.importZip1")} <code className="mono">.zip</code>
                {t("scripts.docs.importZip2")} <code className="mono">manifest.json</code>{" "}
                {t("scripts.docs.importZip3")}
              </li>
              <li>
                <strong>{t("scripts.docs.importMarketStrong")}</strong>
                {t("scripts.docs.importMarket1")} <code className="mono">index.json</code>{" "}
                {t("scripts.docs.importMarket2")}
              </li>
            </ul>
          </div>
        </div>
      </Card>
    </div>
  );
}
