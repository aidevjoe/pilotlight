import type { ApiMethodDoc } from "./ScriptApiDocs.js";

export const API_DOCS_EN: ApiMethodDoc[] = [
  {
    id: "defineScript",
    category: "lifecycle",
    title: "defineScript / defineHeadlessScript / defineDeviceScript — Define Script Entry",
    signature:
      "defineScript<TParams, TResult>({ meta?, run(ctx), onApproval?(ctx, approval) }) => ScriptDefinition\ndefineHeadlessScript<TParams, TResult>({ meta?, run(ctx: HeadlessScriptContext<TParams>), onApproval?(ctx, approval) }) => ScriptDefinition\ndefineDeviceScript<TParams, TResult>({ meta?, run(ctx: DeviceScriptContext<TParams>), onApproval?(ctx, approval) }) => ScriptDefinition",
    summary:
      "Every @pilot/script-sdk script must be defined with defineScript, defineHeadlessScript (headless-only, omits device/screen/waitForHuman at compile time), or defineDeviceScript. Single-task scripts use export default; multi-entry suites export named constants referenced via manifest.json entries[].exportName. When using async approvals (requestApproval) with callback: true, define onApproval(ctx, approval) to handle the user's decision cleanly.",
    params: [
      {
        name: "meta",
        type: "Partial<Omit<ScriptManifest, 'entry'>>",
        required: "Optional",
        defaultVal: "—",
        desc: "Inline metadata (name, permissions, params form schema, etc.) for editor sync and type hints.",
      },
      {
        name: "run(ctx)",
        type: "(ctx: ScriptContext<TParams>) => Promise<TResult> | TResult",
        required: "Required",
        requiredFlag: true,
        desc: "Main execution function; returning a ScriptRunOutcome object enables dynamic cooldown auto-patrol.",
      },
      {
        name: "onApproval(ctx, approval)",
        type: "(ctx: ScriptContext<TParams>, approval: ApprovalCallbackContext) => Promise<TResult> | TResult",
        required: "Optional",
        defaultVal: "—",
        desc: "Async approval callback hook: invoked when the user clicks an action with callback: true in requestApproval, receiving { approvalId, action, values, payload, resolvedBy, sourceRunId } without polluting ctx.params.",
      },
    ],
    returns: [
      {
        field: "Return Value (unknown | ScriptRunOutcome)",
        type: "Promise<TResult> | TResult",
        desc: "Any JSON-serializable result is saved to run history; nextRunAt / nextRunAfterSec / status fields automatically update the cooldown schedule.",
      },
    ],
    example: `import { defineScript } from "@pilot/script-sdk";

export default defineScript<{ targetText: string }>({
  meta: {
    name: "Keyword Tap Example",
    permissions: ["device.read", "ocr.read", "device.input"],
  },
  async run(ctx) {
    const node = await ctx.screen.waitFor(
      { textContains: ctx.params.targetText ?? "Go" },
      { source: "full", timeoutMs: 5000 },
    );
    if (!node) return { status: "skipped", reason: "Button not found" };
    await ctx.device.click(node.center.x, node.center.y);
    return { status: "done", summary: \`Tapped \${node.text}\` };
  },
});`,
  },
  {
    id: "screen.read",
    category: "screen",
    title: "ctx.screen.read(options?) — Read UI Tree & OCR Snapshot",
    signature:
      "ctx.screen.read(options?: { source?: 'auto' | 'tree' | 'ocr' | 'full'; minScore?: number; region?: [x1, y1, x2, y2] }) => Promise<ScreenSnapshot>",
    permission: "device.read (plus ocr.read when source is 'ocr' or 'full')",
    summary:
      "Returns screen nodes with coordinates. source controls data collection: auto prefers UI tree and falls back to OCR when sparse; tree dumps UI tree only; ocr runs screenshot OCR only; full merges both. Pass a 0–1 normalized region to restrict matching and avoid mis-tapping duplicate buttons.",
    params: [
      {
        name: "options.source",
        type: "'auto' | 'tree' | 'ocr' | 'full'",
        required: "Optional",
        defaultVal: "'auto'",
        desc: "auto: dump UI tree, run OCR only if sparse (default, fastest); tree: UI tree only, never captures screen; ocr: screenshot OCR only (1–3s faster per frame); full: UI tree + full-page OCR merged.",
      },
      {
        name: "options.minScore",
        type: "number",
        required: "Optional",
        defaultVal: "Backend default (native 0.25, others 0.4)",
        desc: "Minimum OCR confidence accepted for this read (applies to both positioned nodes and unpositioned text). Pass a lower value such as 0.25 if you need low-confidence candidates.",
      },
      {
        name: "options.region",
        type: "[x1, y1, x2, y2]",
        required: "Optional",
        defaultVal: "—",
        desc: "0–1 normalized screen region; keeps only nodes whose center falls inside (e.g. bottom sheet [0, 0.5, 1, 1]).",
      },
    ],
    returns: [
      {
        field: "width / height",
        type: "number",
        desc: "Logical screen width and height in pixels.",
      },
      {
        field: "packageName",
        type: "string",
        desc: "Current foreground Android package / iOS Bundle ID.",
      },
      {
        field: "source",
        type: "'ui' | 'ocr' | 'mixed'",
        desc: "Actual data source for this frame.",
      },
      { field: "capturedAt", type: "number", desc: "Capture timestamp in milliseconds." },
      {
        field: "nodes[]",
        type: "ScreenNode[]",
        desc: "Array of nodes with text, bounds [l,t,r,b], center {x,y}, source, score, resourceId, clickable, etc.",
      },
      {
        field: "unpositionedText",
        type: "string[] | undefined",
        desc: "Text lines returned by OCR backends without coordinates: usable for assertions only, cannot be tapped.",
      },
    ],
    example: `const snap = await ctx.screen.read({ source: "full", region: [0, 0.5, 1, 1] });
ctx.log.info("Foreground package & node count", { pkg: snap.packageName, count: snap.nodes.length });
for (const n of snap.nodes) {
  if (n.text.includes("Claim")) {
    await ctx.device.click(n.center.x, n.center.y);
    break;
  }
}`,
  },
  {
    id: "screen.find",
    category: "screen",
    title: "ctx.screen.find / findAll / click — Match & Tap Nodes",
    signature:
      "ctx.screen.find(matcher: NodeMatcher, options?: ScreenReadOptions) => Promise<ScreenNode | null>\nctx.screen.findAll(matcher: NodeMatcher, options?: ScreenReadOptions) => Promise<ScreenNode[]>\nctx.screen.click(matcher: NodeMatcher, options?: ScreenReadOptions) => Promise<ScreenNode | null>",
    permission: "device.read (plus device.input for click; ocr.read for ocr/full)",
    summary:
      "Finds the first matching node, all matching nodes, or taps the first match directly (ctx.screen.click) from a single screen read. You can also import matchesNode(node, matcher, screenSize?) to filter an existing snapshot locally.",
    params: [
      {
        name: "matcher.text",
        type: "string | RegExp",
        required: "Optional",
        desc: "Exact string or RegExp match against node text.",
      },
      {
        name: "matcher.textContains",
        type: "string",
        required: "Optional",
        desc: "Substring match (most commonly used).",
      },
      {
        name: "matcher.resourceId",
        type: "string",
        required: "Optional",
        desc: "Exact Android resourceId match.",
      },
      {
        name: "matcher.className",
        type: "string",
        required: "Optional",
        desc: "Exact UI class name match.",
      },
      {
        name: "matcher.contentDesc",
        type: "string | RegExp",
        required: "Optional",
        desc: "Accessibility content description match.",
      },
      {
        name: "matcher.source",
        type: "'ui' | 'ocr' | 'mixed'",
        required: "Optional",
        desc: "Restrict to a specific node source.",
      },
      {
        name: "matcher.clickable",
        type: "boolean",
        required: "Optional",
        desc: "Restrict by clickable flag.",
      },
      {
        name: "matcher.region",
        type: "[x1, y1, x2, y2]",
        required: "Optional",
        desc: "Restrict node center to a 0–1 normalized screen region.",
      },
      {
        name: "options",
        type: "ScreenReadOptions",
        required: "Optional",
        desc: "Forwarded source / minScore / region read options.",
      },
    ],
    returns: [
      {
        field: "ScreenNode | null (or ScreenNode[])",
        type: "ScreenNode",
        desc: "Matched node with center: { x, y } and bounds: [left, top, right, bottom]; returns null if not found.",
      },
    ],
    example: `const buttons = await ctx.screen.findAll({ textContains: "Go" }, { source: "full" });
ctx.log.info(\`Found \${buttons.length} task button(s)\`);
await ctx.screen.click({ text: "Claim Now", region: [0, 0.5, 1, 1] }, { source: "full" });`,
  },
  {
    id: "screen.waitFor",
    category: "screen",
    title: "ctx.screen.waitFor / waitAndClick / waitGone / waitAny — Polling & Branch Racing",
    signature:
      "ctx.screen.waitFor(matcher, options?) => Promise<ScreenNode | null>\nctx.screen.waitAndClick(matcher, options?) => Promise<ScreenNode | null>\nctx.screen.waitGone(matcher, options?) => Promise<boolean>\nctx.screen.waitAny(matchers, options?) => Promise<{ key: K; node: ScreenNode } | null>",
    permission: "device.read (plus device.input for waitAndClick; ocr.read for ocr/full)",
    summary:
      "Common polling helpers: waitFor waits for an element to appear; waitAndClick taps it immediately on match; waitGone waits for a loading mask or popup to disappear; waitAny races multiple matchers and returns the first { key, node } hit.",
    params: [
      {
        name: "matcher / matchers",
        type: "NodeMatcher | Record<K, NodeMatcher>",
        required: "Required",
        requiredFlag: true,
        desc: "Single matcher, or a keyed map of matchers for waitAny.",
      },
      {
        name: "options.timeoutMs",
        type: "number",
        required: "Optional",
        defaultVal: "5000",
        desc: "Maximum wait time in milliseconds.",
      },
      {
        name: "options.intervalMs",
        type: "number",
        required: "Optional",
        defaultVal: "300",
        desc: "Polling interval in milliseconds.",
      },
      {
        name: "options.source",
        type: "'auto' | 'tree' | 'ocr' | 'full'",
        required: "Optional",
        defaultVal: "'auto'",
        desc: "Screen read source per poll; use ocr for short-lived toast/overlay prompts.",
      },
      {
        name: "options.region",
        type: "[x1, y1, x2, y2]",
        required: "Optional",
        desc: "0–1 normalized screen region filter.",
      },
    ],
    returns: [
      {
        field: "waitFor / waitAndClick",
        type: "ScreenNode | null",
        desc: "Matched node before timeout, or null on timeout.",
      },
      {
        field: "waitGone",
        type: "boolean",
        desc: "true if the target disappeared before timeout, false if still present.",
      },
      {
        field: "waitAny",
        type: "{ key: K; node: ScreenNode } | null",
        desc: "First matched branch key and node, or null if none matched.",
      },
    ],
    example: `const hit = await ctx.screen.waitAny(
  {
    claim: { textContains: "Accept" },
    captcha: { textContains: "Verify" },
    done: { textContains: "Completed" },
  },
  { source: "full", timeoutMs: 8000, intervalMs: 500 },
);
if (hit?.key === "claim") {
  await ctx.device.click(hit.node.center.x, hit.node.center.y);
  await ctx.screen.waitGone({ textContains: "Accept" }, { timeoutMs: 3000 });
}`,
  },
  {
    id: "screen.scrollUntil",
    category: "screen",
    title: "ctx.screen.scrollUntil(matcher, options?) — Scroll & Search",
    signature:
      "ctx.screen.scrollUntil(matcher: NodeMatcher, options?: ScrollUntilOptions) => Promise<ScreenNode | null>",
    permission: "device.read + device.input (plus ocr.read for ocr/full)",
    summary:
      "Checks the current screen first; if not found, scrolls in the specified direction, waits for the UI to settle, and re-reads until matched or maxSwipes is reached.",
    params: [
      {
        name: "matcher",
        type: "NodeMatcher",
        required: "Required",
        requiredFlag: true,
        desc: "Target node matcher.",
      },
      {
        name: "options.direction",
        type: "'up' | 'down' | 'left' | 'right'",
        required: "Optional",
        defaultVal: "'down'",
        desc: "Reading scroll direction (down reveals content further down the page).",
      },
      {
        name: "options.maxSwipes",
        type: "number",
        required: "Optional",
        defaultVal: "5",
        desc: "Maximum number of swipes.",
      },
      {
        name: "options.distance",
        type: "number",
        required: "Optional",
        defaultVal: "0.5",
        desc: "Swipe distance as a fraction of screen width/height (0–1).",
      },
      {
        name: "options.settleMs",
        type: "number",
        required: "Optional",
        defaultVal: "400",
        desc: "Delay in ms after each swipe before re-reading the screen.",
      },
    ],
    returns: [
      {
        field: "ScreenNode | null",
        type: "ScreenNode | null",
        desc: "Matched node, or null if not found after maxSwipes.",
      },
    ],
    example: `const task = await ctx.screen.scrollUntil(
  { textContains: "Browse 15s" },
  { direction: "down", maxSwipes: 6, source: "full" },
);
if (task) await ctx.device.click(task.center.x, task.center.y);`,
  },
  {
    id: "screen.findImage",
    category: "screen",
    title:
      "ctx.screen.findImage / findAllImages / waitImage — Template Matching (Alpha Mask & Edge)",
    signature:
      "ctx.screen.findImage(template: string | Uint8Array, options?: ImageMatchOptions) => Promise<ImageMatchResult | null>\nctx.screen.findAllImages(template: string | Uint8Array, options?: ImageMatchOptions) => Promise<ImageMatchResult[]>\nctx.screen.waitImage(template: string | Uint8Array, options?: ImageMatchWaitOptions) => Promise<ImageMatchResult | null>",
    permission: "device.read",
    summary:
      "Local multi-scale pyramid template matching for textless icons (e.g. translucent × buttons or floating icons). Accepts a relative path inside the script ZIP (e.g. 'assets/close.png') or a Uint8Array; transparent PNGs automatically use mask matching, while mode: 'edge' uses Sobel gradient matching for dynamic backgrounds. Pair with the screen Crop tool to generate templates and code in one click.",
    params: [
      {
        name: "template",
        type: "string | Uint8Array",
        required: "Required",
        requiredFlag: true,
        desc: "Relative path inside the script bundle (e.g. 'assets/close-btn.png') or raw image bytes.",
      },
      {
        name: "options.mode",
        type: "'auto' | 'pixel' | 'mask' | 'edge'",
        required: "Optional",
        defaultVal: "'auto'",
        desc: "auto: mask if alpha channel exists, else pixel; mask: compares opaque foreground pixels only; edge: Sobel gradient orientation matching (resilient to dynamic backgrounds).",
      },
      {
        name: "options.threshold",
        type: "number",
        required: "Optional",
        defaultVal: "0.85 (0.68 for edge)",
        desc: "Minimum similarity threshold (0–1).",
      },
      {
        name: "options.region",
        type: "[x1, y1, x2, y2]",
        required: "Optional",
        desc: "0–1 normalized search ROI — strongly recommended to boost speed and prevent false positives.",
      },
      {
        name: "options.templateBaseWidth / scales",
        type: "number / number[]",
        required: "Optional",
        defaultVal: "scales = [1.0]",
        desc: "Screen width where the template was captured and multi-scale factors (e.g. [0.95, 1.0, 1.05]) for cross-resolution matching.",
      },
    ],
    returns: [
      {
        field: "ImageMatchResult",
        type: "{ bounds, center, score, scale, mode }",
        desc: "Matched bounding box and center in logical device coordinates, ready for ctx.device.click(hit.center.x, hit.center.y).",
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
    title: "ctx.screen.hierarchy() — Raw UI Hierarchy XML",
    signature: "ctx.screen.hierarchy() => Promise<string>",
    permission: "device.read",
    summary:
      "Fetches the raw UI hierarchy XML of the current screen (uiautomator dump on Android). Useful for debugging complex view layouts.",
    params: [],
    returns: [{ field: "xml", type: "string", desc: "Raw XML string." }],
    example: `const xml = await ctx.screen.hierarchy();
ctx.log.debug("hierarchy length", { bytes: xml.length });`,
  },
  {
    id: "device.click",
    category: "device",
    title: "ctx.device.click / longClick / doubleClick — Tap, Long Press & Double Tap",
    signature:
      "ctx.device.click(x: number, y: number) => Promise<void>\nctx.device.longClick(x: number, y: number, durationMs?: number) => Promise<void>\nctx.device.doubleClick(x: number, y: number, intervalMs?: number) => Promise<void>",
    permission: "device.input",
    summary:
      "Performs a tap, long press (default 800ms), or double tap (default 100ms interval) at pixel coordinates. In dry-run mode, actions are logged without sending real touch events.",
    params: [
      {
        name: "x, y",
        type: "number",
        required: "Required",
        requiredFlag: true,
        desc: "Screen pixel coordinates (typically node.center.x / node.center.y).",
      },
      {
        name: "durationMs",
        type: "number",
        required: "Optional (longClick)",
        defaultVal: "800",
        desc: "Long-press duration in milliseconds.",
      },
      {
        name: "intervalMs",
        type: "number",
        required: "Optional (doubleClick)",
        defaultVal: "100",
        desc: "Interval between the two taps in milliseconds.",
      },
    ],
    returns: [
      { field: "void", type: "Promise<void>", desc: "Resolves after the gesture finishes." },
    ],
    example: `await ctx.device.click(hit.center.x, hit.center.y);
await ctx.device.longClick(hit.center.x, hit.center.y, 1000);
await ctx.device.doubleClick(hit.center.x, hit.center.y);`,
  },
  {
    id: "device.swipe",
    category: "device",
    title: "ctx.device.swipe / swipePoints / scroll — Swipes & Directional Scrolling",
    signature:
      "ctx.device.swipe(x1, y1, x2, y2, durationSec?, mode?) => Promise<void>\nctx.device.swipePoints(points, durationSec?, mode?) => Promise<void>\nctx.device.scroll(direction: 'up' | 'down' | 'left' | 'right', distance?, mode?) => Promise<void>",
    permission: "device.input",
    summary:
      "Two-point swipe, multi-point path swipe, or semantic scroll (scroll('down') automatically reads screen size and swipes upward to reveal lower content). On iOS, mode selects fling (default) or drag (low end velocity without list inertia).",
    params: [
      {
        name: "x1, y1, x2, y2",
        type: "number",
        required: "Required (swipe)",
        requiredFlag: true,
        desc: "Start and end pixel coordinates.",
      },
      {
        name: "points",
        type: "Array<[number, number]>",
        required: "Required (swipePoints)",
        requiredFlag: true,
        desc: "Sequence of waypoint coordinates.",
      },
      {
        name: "direction / distance",
        type: "'up' | 'down' | 'left' | 'right' / number",
        required: "Required (scroll)",
        requiredFlag: true,
        defaultVal: "distance = 0.5",
        desc: "Scroll reading direction and distance ratio (0–1 of screen width/height).",
      },
      {
        name: "durationSec / mode",
        type: "number / 'drag' | 'fling'",
        required: "Optional",
        defaultVal: "0.5 / 'fling'",
        desc: "Swipe duration in seconds and iOS gesture semantics (ignored on Android).",
      },
    ],
    returns: [
      { field: "void", type: "Promise<void>", desc: "Resolves when the gesture completes." },
    ],
    example: `// Semantic scroll (adapts to any screen resolution)
await ctx.device.scroll("down", 0.55);
// Exact coordinate swipe
const { width, height } = await ctx.device.size();
await ctx.device.swipe(width / 2, height * 0.78, width / 2, height * 0.32, 0.45);`,
  },
  {
    id: "device.nav",
    category: "device",
    title: "ctx.device.back / home / pressKey / inputText / clearText / clipboard",
    signature:
      "ctx.device.back() / home() => Promise<void>\nctx.device.pressKey(key: DeviceKey) => Promise<void>\nctx.device.inputText(text: string, options?: { clear?: boolean }) => Promise<void>\nctx.device.clearText() => Promise<void>\nctx.device.clipboard.get() => Promise<string>\nctx.device.clipboard.set(text: string) => Promise<void>",
    permission: "device.input (clipboard.get only requires device.read)",
    summary:
      "System navigation, unified cross-platform key names, text input/clearing (supports inputText(text, { clear: true })), and device clipboard read/write.",
    params: [
      {
        name: "key",
        type: '"return" | "enter" | "back" | "home" | "tab" | "delete" | "space"',
        required: "Required (pressKey)",
        requiredFlag: true,
        desc: "Unified key name mapped automatically to platform keycodes.",
      },
      {
        name: "text / options.clear",
        type: "string / boolean",
        required: "Required (inputText)",
        requiredFlag: true,
        defaultVal: "clear = false",
        desc: "Text to enter; pass { clear: true } to clear the focused field first.",
      },
    ],
    returns: [
      { field: "clipboard.get()", type: "Promise<string>", desc: "Current clipboard text." },
      { field: "Other methods", type: "Promise<void>", desc: "Resolves when finished." },
    ],
    example: `await ctx.device.inputText("wireless earbuds", { clear: true });
await ctx.device.pressKey("return");
const copied = await ctx.device.clipboard.get();
ctx.log.info("Clipboard content", { copied });`,
  },
  {
    id: "device.app",
    category: "device",
    title: "ctx.device.app.{start, stop, openUrl, waitFor} — App Lifecycle & DeepLinks",
    signature:
      "ctx.device.app.start(packageName: string, url?: string) => Promise<void>\nctx.device.app.stop(packageName: string) => Promise<void>\nctx.device.app.openUrl(url: string, packageName?: string) => Promise<void>\nctx.device.app.waitFor(packageName: string | RegExp, timeoutMs?: number) => Promise<boolean>",
    permission: "device.input (waitFor only requires device.read)",
    summary:
      "Launch or force-stop apps, open DeepLinks/URLs, or poll until a target app reaches the foreground.",
    params: [
      {
        name: "packageName",
        type: "string | RegExp",
        required: "Required (start/stop/waitFor)",
        requiredFlag: true,
        desc: "Android package name or iOS Bundle ID; waitFor also accepts a RegExp.",
      },
      {
        name: "url",
        type: "string",
        required: "Required (openUrl) / Optional (start)",
        requiredFlag: true,
        desc: "DeepLink or web URL.",
      },
      {
        name: "timeoutMs",
        type: "number",
        required: "Optional (waitFor)",
        defaultVal: "10000",
        desc: "Maximum time in ms to wait for the app to enter the foreground.",
      },
    ],
    returns: [
      {
        field: "waitFor()",
        type: "Promise<boolean>",
        desc: "true if the app reached the foreground before timeout, else false.",
      },
      { field: "start / stop / openUrl", type: "Promise<void>", desc: "Resolves when finished." },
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
      "Reads current device metadata (deviceId, platform, name, screen dimensions), foreground package name, or raw live screenshot bytes (PNG/JPEG).",
    params: [],
    returns: [
      {
        field: "info()",
        type: "{ deviceId, platform, name?, width, height }",
        desc: "Device ID, platform ('android' | 'ios'), name, and resolution for cross-platform branching.",
      },
      {
        field: "size()",
        type: "{ width: number; height: number }",
        desc: "Screen width and height in pixels.",
      },
      {
        field: "currentApp()",
        type: "string",
        desc: "Current foreground app package / Bundle ID.",
      },
      { field: "screenshot()", type: "Uint8Array", desc: "Raw image bytes of the current frame." },
    ],
    example: `const dev = await ctx.device.info();
if (dev.platform === "ios") {
  ctx.log.info("Running on iOS device", { deviceId: dev.deviceId, name: dev.name });
}
const app = await ctx.device.currentApp();
const shot = await ctx.device.screenshot();
ctx.log.info("Screenshot bytes", { app, bytes: shot.byteLength });`,
  },
  {
    id: "device.shell",
    category: "device",
    title: "ctx.device.shell(command) — Controlled Device Shell",
    signature: "ctx.device.shell(command: string) => Promise<ShellResult>",
    permission: "device.shell",
    sensitive: true,
    summary:
      "Executes an adb shell command on Android devices. Marked as a high-risk permission requiring explicit confirmation during Market installation.",
    params: [
      {
        name: "command",
        type: "string",
        required: "Required",
        requiredFlag: true,
        desc: "adb shell command string to execute.",
      },
    ],
    returns: [
      { field: "exitCode", type: "number", desc: "Process exit code (0 indicates success)." },
      { field: "stdout / stderr", type: "string", desc: "Standard output and error output." },
    ],
    example: `const res = await ctx.device.shell("dumpsys battery | head -n 5");
ctx.log.info("Battery status", { exitCode: res.exitCode, out: res.stdout });`,
  },
  {
    id: "runtime.sleepSignal",
    category: "runtime",
    title:
      "ctx.sleep / ctx.sleepRandom / ctx.signal / ctx.run — Pacing, Structured Output & Artifacts",
    signature:
      "ctx.sleep(ms: number) => Promise<void>\nctx.sleepRandom(minMs: number, maxMs: number) => Promise<void>\nctx.signal: AbortSignal\nctx.run: { readonly runId: string; readonly entryId?: string; readonly dryRun: boolean; readonly targetKind: 'device' | 'headless'; readonly targetId: string; readonly startedAt: number; readonly pilotVersion: string; readonly account?: ScriptRunAccountInfo; setOutput(data: Record<string, unknown>): void; saveArtifact(name: string, content: Uint8Array | string, mimeType?: string): Promise<ScriptArtifactInfo> }",
    summary:
      "Always use ctx.sleep or ctx.sleepRandom (randomized jitter for human-like pacing) instead of raw setTimeout inside the sandbox, and check ctx.signal.aborted in loops. ctx.run exposes active run metadata (including pilotVersion for host version detection) plus ctx.run.setOutput() for structured KV outputs (64 KB max, auto-redacted, rendered in history cards, batch tables, and {{output.xxx}} notification templates) and ctx.run.saveArtifact() for screenshots or JSON/CSV artifacts (auto-pruned with history retention).",
    params: [
      {
        name: "ms",
        type: "number",
        required: "Required (sleep)",
        requiredFlag: true,
        desc: "Fixed wait time in ms (>0).",
      },
      {
        name: "minMs / maxMs",
        type: "number",
        required: "Required (sleepRandom)",
        requiredFlag: true,
        desc: "Uniform random sleep range [minMs, maxMs] in milliseconds.",
      },
      {
        name: "setOutput(data)",
        type: "Record<string, unknown>",
        required: "Optional",
        desc: "Incrementally merges structured output key-value data (also merged with returned outcome.data / outcome.output).",
      },
      {
        name: "saveArtifact(name, content, mimeType?)",
        type: "string, Uint8Array | string, string?",
        required: "Optional",
        desc: "Saves a run artifact (5 MB/file, up to 10 files / 20 MB per run; text artifacts are auto-redacted).",
      },
    ],
    returns: [
      {
        field: "sleep / sleepRandom",
        type: "Promise<void>",
        desc: "Resolves after waiting; throws ABORTED if the run is cancelled.",
      },
      {
        field: "ctx.run",
        type: "ScriptRunInfo",
        desc: "Run metadata object with setOutput() and saveArtifact() methods.",
      },
      {
        field: "saveArtifact()",
        type: "Promise<ScriptArtifactInfo>",
        desc: "Returns { artifactId, name, mimeType, sizeBytes }.",
      },
    ],
    example: `ctx.log.info("Task started", { runId: ctx.run.runId, dryRun: ctx.run.dryRun });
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
    title: "ctx.waitForHuman(message, options?) — Human-in-the-Loop Takeover",
    signature:
      "ctx.waitForHuman(message: string, options?: { title?: string; timeoutMs?: number; notify?: boolean }) => Promise<{ resumed: boolean; action: 'continue' | 'abort' | 'timeout'; waitedMs: number; note?: string }>",
    summary:
      "Pauses the script on CAPTCHAs, risk dialogs, or login prompts; pushes a notification with a direct link to the device screen and shows an interactive takeover banner while unlocking touch input. Resumes in place once the user clicks Continue.",
    params: [
      {
        name: "message",
        type: "string",
        required: "Required",
        requiredFlag: true,
        desc: 'Instructions shown to the user (e.g. "Solve the slider CAPTCHA then click Continue").',
      },
      {
        name: "options.title",
        type: "string",
        required: "Optional",
        defaultVal: "'Human Assistance Needed'",
        desc: "Banner and notification title.",
      },
      {
        name: "options.timeoutMs",
        type: "number",
        required: "Optional",
        defaultVal: "300000 (5 min)",
        desc: "Maximum wait time in ms (5s to 60 min).",
      },
      {
        name: "options.notify",
        type: "boolean",
        required: "Optional",
        defaultVal: "true",
        desc: "Whether to send an alert via configured notification channels.",
      },
    ],
    returns: [
      {
        field: "resumed",
        type: "boolean",
        desc: "true when the user clicked Continue; false on abort or timeout.",
      },
      {
        field: "action",
        type: "'continue' | 'abort' | 'timeout'",
        desc: "Resolution action.",
      },
      {
        field: "waitedMs",
        type: "number",
        desc: "Actual elapsed wait duration in milliseconds.",
      },
    ],
    example: `const captcha = await ctx.screen.find({ textContains: "Slider Verify" }, { source: "full" });
if (captcha) {
  const res = await ctx.waitForHuman("Please solve the CAPTCHA and click Continue", {
    title: "CAPTCHA Detected",
    timeoutMs: 3 * 60 * 1000,
  });
  if (!res.resumed) {
    return { status: "blocked", reason: res.note ?? "Human takeover not completed" };
  }
}`,
  },
  {
    id: "runtime.store",
    category: "runtime",
    title: "ctx.store.{get, set, delete, list} — Persistent Script KV Storage (with TTL)",
    signature:
      "ctx.store.get<T>(key) => Promise<T | undefined>\nctx.store.set<T>(key, value, options?: { ttlSec?: number }) => Promise<void>\nctx.store.delete(key) => Promise<boolean>\nctx.store.list(prefix?: string) => Promise<Record<string, unknown>>",
    permission: "kv.rw",
    summary:
      "SQLite key-value store isolated per script ID. Supports optional { ttlSec } expiration and list(prefix?) enumeration. During dry runs, writes stay in an in-memory overlay without touching disk while preserving identical TTL and list semantics.",
    params: [
      {
        name: "key",
        type: "string",
        required: "Required",
        requiredFlag: true,
        desc: "Key name (scoped to this script's namespace).",
      },
      {
        name: "value",
        type: "JSON-serializable",
        required: "Required (set)",
        requiredFlag: true,
        desc: "Any JSON-serializable value.",
      },
      {
        name: "options.ttlSec",
        type: "number",
        required: "Optional (set)",
        desc: "Expiration in seconds; expired keys return undefined from get() and are omitted from list().",
      },
      {
        name: "prefix",
        type: "string",
        required: "Optional (list)",
        desc: "Optional key prefix filter; returns all non-expired keys when omitted.",
      },
    ],
    returns: [
      {
        field: "get()",
        type: "T | undefined",
        desc: "Stored value, or undefined if missing or expired.",
      },
      { field: "delete()", type: "boolean", desc: "Whether a key was actually removed." },
      {
        field: "list()",
        type: "Record<string, unknown>",
        desc: "Object of all matching non-expired key-value pairs.",
      },
    ],
    example: `const today = new Date().toISOString().slice(0, 10);
if (await ctx.store.get(\`done:\${today}\`)) {
  return { status: "skipped", reason: "Already done today" };
}
await ctx.store.set(\`done:\${today}\`, true, { ttlSec: 86400 });
const allDone = await ctx.store.list("done:");`,
  },
  {
    id: "runtime.env",
    category: "runtime",
    title:
      "ctx.env.{get, list, markCurrent, markStatus, set, setCurrent} — Env Vars & Automatic Multi-Account",
    signature:
      "ctx.env.get(name: string) => Promise<string | undefined>\nctx.env.list(name: string) => Promise<ScriptEnvEntry[]>\nctx.env.markCurrent(status: 'active' | 'expired' | 'invalid', message?: string) => Promise<void>\nctx.env.markStatus(id: string, status: 'active' | 'expired' | 'invalid', message?: string) => Promise<void>\nctx.env.set(name: string, value: string, options?: ScriptEnvWriteOptions) => Promise<ScriptEnvEntry>\nctx.env.setCurrent(value: string) => Promise<ScriptEnvEntry>",
    permission:
      "env.read (requires manifest accountEnv or allowedEnv allowlist; status updates require env.status; write-back requires env.write)",
    summary:
      "Enforces least-privilege env access: scripts can only read or write variable names explicitly declared in manifest.accountEnv or manifest.allowedEnv. When manifest.accountEnv is declared, Pilotlight automatically isolates and runs each enabled account across manual runs, schedules, webhooks, and MCP (with per-account ctx.store and logs), so scripts write simple single-account logic using ctx.env.get() and ctx.env.markCurrent(). Recovery or token-refresh scripts with env.write can call ctx.env.set() / ctx.env.setCurrent() to persist refreshed credentials and reset status to active (immediately redacted in logs; kept in memory during dry runs). All read and written secrets (length ≥ 4) are auto-redacted as ***.",
    params: [
      {
        name: "name",
        type: "string",
        required: "Required (get/list/set)",
        requiredFlag: true,
        desc: "Environment variable name; must be declared in manifest.accountEnv or manifest.allowedEnv.",
      },
      {
        name: "status / message",
        type: "ScriptEnvStatus / string?",
        required: "Required (markCurrent)",
        requiredFlag: true,
        desc: "Target status ('active' | 'expired' | 'invalid') and optional reason for the current account.",
      },
      {
        name: "id / status / message",
        type: "string / ScriptEnvStatus / string?",
        required: "Required (markStatus)",
        requiredFlag: true,
        desc: "Entry ID, target status, and optional reason when updating a specific entry manually.",
      },
      {
        name: "value / options",
        type: "string / { id?: string; remark?: string; tags?: string[]; enabled?: boolean }",
        required: "Required (set/setCurrent)",
        requiredFlag: true,
        desc: "Refreshed secret value (non-empty, ≤ 64 KiB). set updates the active account or upserts by (name, remark); setCurrent overwrites the active account directly and resets status to active.",
      },
    ],
    returns: [
      {
        field: "get()",
        type: "string | undefined",
        desc: "First enabled value matching name (or the active account's value in accountEnv mode), or undefined.",
      },
      {
        field: "list()",
        type: "ScriptEnvEntry[]",
        desc: "All enabled entries matching name (scoped to the active account in accountEnv mode).",
      },
      {
        field: "set() / setCurrent()",
        type: "Promise<ScriptEnvEntry>",
        desc: "Returns the updated or created credential entry ({ id, name, value, remark?, status }).",
      },
    ],
    example: `// Declare "accountEnv": "MY_APP_COOKIE" in manifest.json (auto-included in allowedEnv)
// 1. Headless script reads credential and marks it expired on 401
const cookie = await ctx.env.get("MY_APP_COOKIE");
if (!cookie) return { status: "blocked", summary: "MY_APP_COOKIE not configured" };

const res = await ctx.http.fetch("https://api.example.com/checkin", {
  headers: { Cookie: cookie },
});
if (res.status === 401) {
  await ctx.env.markCurrent("expired", "401 Cookie expired");
  return { status: "blocked", summary: "Cookie expired" };
}
await ctx.env.markCurrent("active");

// 2. Device recovery script with env.write persists the refreshed credential
// await ctx.env.setCurrent(freshCookie);
return { status: "done", summary: \`Checked in for \${ctx.run.account?.remark ?? "default"}\` };`,
  },
  {
    id: "runtime.logNotify",
    category: "runtime",
    title:
      "ctx.log.*, ctx.notify.send & ctx.interact.{waitForApproval, requestApproval} — Logs, Alerts & Interactive Forms",
    signature:
      "ctx.log.{debug,info,warn,error}(message, meta?)\nctx.log.act(action, reason?, meta?)\nctx.log.decide(decision, reason?, meta?)\nctx.log.step<T>(title, fn, meta?) => Promise<T>\nctx.log.child(bindings) => ScriptLogApi\nctx.log.redact(secret: string) => void\nctx.notify.send(message: string | NotifyMessage) => Promise<void>\nctx.interact.waitForApproval(req: WaitForApprovalRequest) => Promise<ApprovalWaitResult>\nctx.interact.requestApproval(req: RequestApprovalRequest) => Promise<ApprovalRequestHandle>",
    permission:
      "notify.send (only for notify.* and interact.*; ctx.log needs no permission or RPC quota)",
    summary:
      "ctx.log uses orthogonal level (debug/info/warn/error) and kind fields and bridges console.* automatically. ctx.notify.send dispatches multi-channel alerts; ctx.interact.waitForApproval() (Mode A) pushes a guaranteed-delivery approval notification with optional dynamic form fields (text/password/textarea/number/boolean/select/multiselect; password values are masked and auto-redacted) and waits for { action, values }; ctx.interact.requestApproval() (Mode B) returns approvalId immediately, and actions with callback: true invoke onApproval(ctx, approval) on the originating script with { approvalId, action, values, payload, resolvedBy, sourceRunId } without polluting ctx.params (falling back to run(ctx) if onApproval is omitted), or use runScript to trigger another script or override entryId (suppressed in dry runs).",
    params: [
      {
        name: "message / action / decision",
        type: "string | { title?, body, level?, actionUrl? }",
        required: "Required",
        requiredFlag: true,
        desc: "Log text, action description, decision summary, or structured notification payload (NotifyMessage supports optional actionUrl using /#/... , #/... , or https?://... up to 2048 chars; defaults to the current run detail page when omitted).",
      },
      {
        name: "reason",
        type: "string",
        required: "Optional (act/decide)",
        desc: "Explains why the action or decision was made, stored as a structured field.",
      },
      {
        name: "meta / bindings",
        type: "Record<string, unknown>",
        required: "Optional (log/child)",
        desc: "Structured metadata persisted and rendered in the log viewer (child bindings merge into every entry).",
      },
      {
        name: "title / fn",
        type: "string / () => Promise<T> | T",
        required: "Required (step)",
        requiredFlag: true,
        desc: "Step title and callback; nested calls build a step path and automatically record durationMs and errors.",
      },
      {
        name: "secret",
        type: "string",
        required: "Required (redact)",
        requiredFlag: true,
        desc: "Runtime secret (length ≥ 4) to mask as *** in all subsequent logs and metadata.",
      },
      {
        name: "req (waitForApproval / requestApproval)",
        type: "{ title, body?, fields?, payload?, actions, timeoutMs? / ttlMs?, level? }",
        required: "Required (approval)",
        requiredFlag: true,
        desc: "Approval title, body, optional up to 12 dynamic form fields, optional async pass-through payload (up to 16 KB), 1–5 action buttons ({ id, label, style?, confirm?, skipValidation?, callback?, runScript? }; use callback: true for same-script async callbacks or runScript to trigger another script), and timeout/TTL; bypasses quiet hours and rules.",
      },
    ],
    returns: [
      {
        field: "step()",
        type: "Promise<T>",
        desc: "Returns fn's result; logs failure + duration and rethrows on error.",
      },
      {
        field: "child()",
        type: "ScriptLogApi",
        desc: "Child logger with merged default metadata bindings.",
      },
      { field: "notify.send()", type: "Promise<void>", desc: "Resolves once queued for delivery." },
      {
        field: "interact.waitForApproval()",
        type: "Promise<ApprovalWaitResult>",
        desc: "Returns { approvalId, status, action?, values?, resolvedBy?, waitedMs } (password values are auto-registered with the sandbox redactor).",
      },
      {
        field: "interact.requestApproval()",
        type: "Promise<ApprovalRequestHandle>",
        desc: "Immediately returns { approvalId, expiresAt } without blocking the script.",
      },
    ],
    example: `const log = ctx.log.child({ module: "checkin" });
await log.step("Daily check-in", async () => {
  log.debug("Candidate coords", { x: 520, y: 1280 });
  log.decide("Open check-in page", "Detected Check-in button");
  log.act("Tap Check-in", "Daily first check-in eligible", { x: 520, y: 1280 });
});
log.redact(sessionToken);
await ctx.notify.send({
  title: "CAPTCHA detected in Demo App",
  body: "Open live screen casting to complete verification",
  level: "warn",
  actionUrl: "/#/devices/android-1",
});

// Mode A: send interactive approval with form inputs and wait
const decision = await ctx.interact.waitForApproval({
  title: "Enter verification code & confirm",
  body: "Sensitive operation detected. Provide the OTP code to proceed.",
  fields: [
    { id: "otp", label: "SMS OTP", type: "password", required: true, placeholder: "6 digits" },
    { id: "dryRunOnly", label: "Dry run only", type: "boolean", default: false },
  ],
  actions: [
    { id: "approve", label: "Confirm", style: "primary", confirm: true },
    { id: "cancel", label: "Cancel", skipValidation: true },
  ],
  timeoutMs: 10 * 60 * 1000,
});
if (decision.action === "approve") {
  ctx.log.info("Approved by user", { dryRunOnly: decision.values?.dryRunOnly });
}`,
  },
  {
    id: "http.fetch",
    category: "runtime",
    title:
      "ctx.http.{fetch, getJson, postJson, postForm, postMultipart, createSession} — Enhanced Outbound HTTP",
    signature:
      "ctx.http.fetch(url: string, options?: HttpRequestOptions) => Promise<HttpResponse>\nctx.http.getJson<T>(url: string, options?) => Promise<T>\nctx.http.postJson<T>(url: string, body: unknown, options?) => Promise<T>\nctx.http.postForm(url: string, fields: Record<string, string | number | boolean>, options?) => Promise<HttpResponse>\nctx.http.postMultipart(url: string, parts: HttpMultipartPart[], options?) => Promise<HttpResponse>\nctx.http.createSession(options?: HttpSessionOptions) => HttpSessionApi",
    permission: "http.outbound",
    sensitive: true,
    summary:
      "Global fetch is disabled inside the L2 sandbox; outbound API calls must go through ctx.http via the host audit proxy (http/https only, default 30s timeout, default 60s timeout ceiling configurable up to 300s under Settings → Runtime & Data → Script Gateway Quotas, max 2 MiB response). Supports form/multipart uploads, binary responses (responseType: 'bytes'), manual redirects (followRedirects: false), exponential backoff retries (0–5), browser/client TLS & HTTP/2 fingerprint impersonation (impersonate), and stateful CookieJar sessions (createSession).",
    params: [
      {
        name: "url",
        type: "string",
        required: "Required",
        requiredFlag: true,
        desc: "Target http:// or https:// URL (or relative path when using createSession with baseUrl).",
      },
      {
        name: "body / fields / parts",
        type: "unknown | Record<...> | HttpMultipartPart[]",
        required: "Required (post*)",
        requiredFlag: true,
        desc: "JSON payload, URL-encoded form fields, or multipart segments.",
      },
      {
        name: "options",
        type: "{ method?, headers?, body?, timeoutMs?, responseType?, retries?, retryDelayMs?, followRedirects?, proxy?, impersonate? }",
        required: "Optional",
        desc: "Request options including binary body/response, automatic retries, redirect control, per-request proxy override (http://, https://, socks5://, socks5h://, or false to bypass the global proxy), and TLS/HTTP2 fingerprint impersonation (impersonate: 'chrome' | 'firefox' | 'okhttp' | 'ios18' | false; disabled by default, pass false on a request to fall back to the native Node stack inside an impersonating session; avoid manually setting conflicting User-Agent / Sec-CH-UA headers). timeoutMs is the per-request timeout (default 30000ms), accepted range 100ms–httpMaxTimeoutMs (default ceiling 60000ms, configurable up to 300000ms); values outside the range are clamped with a warn log.",
      },
    ],
    returns: [
      {
        field: "getJson / postJson",
        type: "Promise<T>",
        desc: "Parsed JSON response; throws on non-2xx status or invalid JSON.",
      },
      {
        field: "fetch() / postForm() / postMultipart()",
        type: "{ status, ok, headers, setCookies?, text, bytes?, finalUrl? }",
        desc: "Raw HTTP status, headers, Set-Cookie headers, UTF-8 text, or binary bytes.",
      },
      {
        field: "createSession()",
        type: "HttpSessionApi",
        desc: "Stateful HTTP session with an in-memory CookieJar (getCookies / setCookie / clearCookies).",
      },
    ],
    example: `const session = ctx.http.createSession({
  baseUrl: "https://api.example.com",
  impersonate: "chrome", // Optional: simulate Chrome TLS/HTTP2 fingerprint
});
await session.postForm("/login", { user: "alice", token: "abc" }, { retries: 2 });
const profile = await session.getJson<{ points: number }>("/me");
// Override per request with impersonate: false to fall back to the native Node stack
const health = await session.fetch("/health", { impersonate: false });
ctx.log.info("Current points", { ...profile, healthOk: health.ok });`,
  },
  {
    id: "runtime.crypto",
    category: "runtime",
    title: "ctx.crypto — Zero-Permission Built-in Hashing, Signing & Encryption",
    signature:
      "ctx.crypto.{md5, sha1, sha256, sha512}(data, encoding?) => string\nctx.crypto.hmac(alg, key, data, encoding?) => string\nctx.crypto.aesEncrypt(plaintext, key, opts?) => { ciphertext, iv?, authTag? }\nctx.crypto.aesDecrypt(ciphertext, key, opts?) => string\nctx.crypto.rsaEncrypt(plaintext, publicKeyPem, opts?) => string\nctx.crypto.randomUUID() => string\nctx.crypto.randomBytes(size, encoding?) => string",
    summary:
      "Pure cryptographic helpers executed locally inside the Worker with zero extra permissions and zero host RPC quota. Covers API request signing and token encryption via hashing, HMAC, AES-128/256 (CBC/ECB/GCM), and RSA-OAEP/PKCS1 public-key encryption.",
    params: [
      {
        name: "data / key",
        type: "string | Uint8Array",
        required: "Required",
        requiredFlag: true,
        desc: "Input plaintext or secret key.",
      },
      {
        name: "encoding",
        type: "'hex' | 'base64'",
        required: "Optional",
        defaultVal: "'hex'",
        desc: "Output encoding format.",
      },
      {
        name: "opts (aesEncrypt/aesDecrypt/rsaEncrypt)",
        type: "AesEncryptOptions | AesDecryptOptions | RsaEncryptOptions",
        required: "Optional",
        desc: "Cipher options including algorithm (e.g. aes-256-gcm / aes-128-cbc), IV, authTag, and padding.",
      },
    ],
    returns: [
      {
        field: "md5 / sha* / hmac / rsaEncrypt",
        type: "string",
        desc: "Encoded digest, signature, or ciphertext string.",
      },
      {
        field: "aesEncrypt()",
        type: "{ ciphertext, iv?, authTag? }",
        desc: "Encrypted payload with IV (and authTag for GCM modes).",
      },
      { field: "aesDecrypt()", type: "string", desc: "Decrypted UTF-8 plaintext." },
    ],
    example: `const ts = String(Date.now());
const nonce = ctx.crypto.randomUUID();
const sign = ctx.crypto.hmac("sha256", "my-secret", \`\${ts}:\${nonce}\`);
const enc = ctx.crypto.aesEncrypt(
  JSON.stringify({ ts, nonce }),
  ctx.crypto.sha256("passphrase").slice(0, 32),
  { algorithm: "aes-256-gcm" },
);
ctx.log.info("Signed payload", { sign, iv: enc.iv });`,
  },
  {
    id: "runtime.ai",
    category: "runtime",
    title: "ctx.ai.{capabilities, ask, vision, locate} — BYOK Multi-Provider AI & Visual Fallback",
    signature:
      "ctx.ai.capabilities() => Promise<ScriptAiCapabilities>\nctx.ai.ask<T = unknown>(prompt: string, options?: ScriptAiAskOptions) => Promise<ScriptAiResult<T>>\nctx.ai.vision<T = unknown>(prompt: string, options?: ScriptAiVisionOptions) => Promise<ScriptAiResult<T>>\nctx.ai.locate(target: string, options?: ScriptAiLocateOptions) => Promise<ScriptAiLocateResult>",
    permission:
      "ai.invoke (capabilities() needs no permission; vision/locate auto-screenshot also needs device.read)",
    summary:
      "Invokes the host's configured BYOK OpenAI-compatible model pool (Settings → AI Models) for text reasoning/JSON extraction (ask), visual analysis (vision), and visual element localization (locate). Handles multi-provider routing, semantic tier selection, automatic failover, per-run call quotas, and ctx.env secret redaction. Call ctx.ai.capabilities() first to check caps.vision and degrade gracefully when only text models are configured.",
    params: [
      {
        name: "prompt / target",
        type: "string",
        required: "Required",
        requiredFlag: true,
        desc: "Business prompt for ask/vision, or a natural-language target description for locate (e.g. 'white close icon at top-right of the modal').",
      },
      {
        name: "options.json / jsonSchema",
        type: "boolean / Record<string, unknown>",
        required: "Optional (ask/vision)",
        defaultVal: "false",
        desc: "Enable json or pass a jsonSchema to request and parse structured JSON into result.json (gracefully falls back if provider rejects response_format).",
      },
      {
        name: "options.tier / reasoning / system",
        type: "'fast' | 'balanced' | 'strong' / 'off' | 'low' | 'medium' | 'high' / string",
        required: "Optional",
        desc: "Prefer a semantic speed/quality tier, specify reasoning effort (auto-strips & retries if provider rejects), or supply domain-specific system instructions.",
      },
      {
        name: "options.image / mimeType",
        type: "Uint8Array / string",
        required: "Optional (vision/locate)",
        desc: "Custom image bytes and MIME type; when omitted in device mode, automatically captures a screenshot (requires device.read).",
      },
      {
        name: "options.hint / minConfidence",
        type: "string / number",
        required: "Optional (locate)",
        defaultVal: "minConfidence = 0.5",
        desc: "Optional visual hint and minimum confidence threshold (0–1); returns found: false when not found or below threshold.",
      },
    ],
    returns: [
      {
        field: "capabilities()",
        type: "{ text, vision, remainingCalls, maxCallsPerRun, tiers }",
        desc: "Available text/vision AI capabilities, remaining per-run quota, max quota, and active tiers; safely returns false / 0 / [] when unconfigured or unpermitted.",
      },
      {
        field: "ask() / vision()",
        type: "{ text, json?, reasoning?, model, providerName, durationMs, failoverFrom?, usage? }",
        desc: "Model response text (thinking tags stripped into reasoning), parsed json object, matched provider name, failover trace, duration, and token usage.",
      },
      {
        field: "locate()",
        type: "{ found, x?, y?, normalizedX?, normalizedY?, confidence, reason?, reasoning?, model, providerName, durationMs, failoverFrom? }",
        desc: "When found is true with x/y coordinates, pass directly to ctx.device.click(pos.x, pos.y).",
      },
    ],
    example: `const caps = await ctx.ai.capabilities();
if (caps.vision) {
  const closePos = await ctx.ai.locate("white close icon at top-right of the popup", {
    minConfidence: 0.65,
    tier: "fast",
  });
  if (closePos.found && closePos.x !== undefined && closePos.y !== undefined) {
    await ctx.device.click(closePos.x, closePos.y);
  }
} else {
  // Gracefully fall back when no vision model is configured
  await ctx.device.back();
}`,
  },
  {
    id: "runtime.ssh",
    category: "runtime",
    title: "ctx.ssh.exec(target, command, options?) — Controlled Remote SSH Exec",
    signature:
      "ctx.ssh.exec(target: string, command: string, options?: SshExecOptions) => Promise<SshExecResult>",
    permission: "ssh.exec",
    sensitive: true,
    summary:
      "Runs a single non-interactive command on a remote server pre-configured under Settings → SSH Hosts (no PTY, SFTP, or port forwarding). target must strictly match a configured profile name (never a raw IP, hostname, or profile ID). The host manages private keys/passwords, automatic secret redaction, SHA-256 host key fingerprint pinning (auto-pinned on first successful connection via TOFU when left blank), script allowlist checks, and full command audit logging. In dry-run mode, no network connection is opened and a simulated SshExecResult with dryRun: true is returned.",
    params: [
      {
        name: "target",
        type: "string",
        required: "Required",
        requiredFlag: true,
        desc: "Named SSH profile configured in Settings → SSH Hosts (e.g. 'prod-server'); pass via ctx.params to keep scripts reusable.",
      },
      {
        name: "command",
        type: "string",
        required: "Required",
        requiredFlag: true,
        desc: "Non-interactive remote command string (non-empty, max 64 KiB).",
      },
      {
        name: "options.cwd",
        type: "string",
        required: "Optional",
        desc: "Remote working directory; safely POSIX single-quote escaped and prepended as cd -- '...' &&.",
      },
      {
        name: "options.env",
        type: "Record<string, string>",
        required: "Optional",
        desc: "Environment variable key-value pairs (keys must match ^[A-Za-z_][A-Za-z0-9_]*$; values cannot contain newlines or NUL bytes).",
      },
      {
        name: "options.timeoutMs",
        type: "number",
        required: "Optional",
        defaultVal: "Profile default (60000ms)",
        desc: "Per-command timeout in ms, clamped to the profile and script timeout limits; rejects on timeout.",
      },
      {
        name: "options.maxOutputBytes",
        type: "number",
        required: "Optional",
        defaultVal: "65536 (64 KiB)",
        desc: "Maximum bytes retained for stdout and stderr each (ceiling 512 KiB); sets truncated to true if exceeded.",
      },
    ],
    returns: [
      {
        field: "exitCode",
        type: "number | null",
        desc: "Remote process exit code (0 indicates success; may be null if terminated by a signal).",
      },
      {
        field: "signal",
        type: "string | undefined",
        desc: "Signal name (e.g. SIGKILL / SIGTERM) if the remote process was terminated by a signal.",
      },
      {
        field: "stdout / stderr",
        type: "string",
        desc: "Secret-redacted and byte-truncated standard output and standard error.",
      },
      {
        field: "durationMs",
        type: "number",
        desc: "Elapsed execution duration in milliseconds.",
      },
      {
        field: "truncated / dryRun",
        type: "boolean",
        desc: "truncated indicates stdout/stderr exceeded maxOutputBytes; dryRun is true in dry-run mode.",
      },
    ],
    example: `const target = ctx.params.sshTarget ?? "prod-server";
const res = await ctx.ssh.exec(
  target,
  "uname -a && df -h /",
  { cwd: "/srv/demo-app", timeoutMs: 30_000 },
);
if (res.exitCode !== 0) {
  throw new Error(\`Command failed (exit \${res.exitCode}): \${res.stderr}\`);
}
ctx.log.info("Remote check finished", { out: res.stdout, durationMs: res.durationMs });`,
  },
];

export const MULTI_ENTRY_MANIFEST_EN = `{
  "id": "acme.demo-suite",
  "name": "Sample Multi-Task Suite",
  "version": "1.0.0",
  "entry": "index.ts",
  "author": "your-name",
  "targetApp": {
    "id": "demo-app",
    "name": "Demo App",
    "androidPkg": "com.example.app"
  },
  "platforms": ["android"],
  "triggerMode": "hybrid",
  "tags": ["sample", "suite"],
  "permissions": ["device.read", "device.input", "ocr.read", "kv.rw"],
  "entries": [
    {
      "id": "sign-in",
      "name": "Daily Check-in",
      "exportName": "signIn",
      "triggerMode": "queue",
      "defaultEnabled": true,
      "defaultInQueue": true,
      "taskKinds": [
        { "id": "sign", "label": "Check-in" },
        { "id": "claim", "label": "Claim" }
      ]
    },
    {
      "id": "bubble-patrol",
      "name": "Reward Patrol",
      "exportName": "bubblePatrol",
      "triggerMode": "cooldown",
      "defaultEnabled": true
    }
  ]
}`;

export const MULTI_ENTRY_CODE_EN = `import { defineScript } from "@pilot/script-sdk";
import { openAppHome } from "./common.js"; // Shared helpers bundled once!

export const signIn = defineScript({
  async run(ctx) {
    await openAppHome(ctx);
    // ...check-in flow
    return { status: "done", summary: "Check-in complete" };
  },
});

export const bubblePatrol = defineScript({
  async run(ctx) {
    await openAppHome(ctx);
    // Parsed "Available in 15m" countdown — return dynamic cooldown:
    return {
      status: "waiting",
      nextRunAfterSec: 15 * 60,
      reason: "Cooling down for 15 minutes",
    };
  },
});

export default signIn;`;

export const COOLDOWN_EXAMPLE_EN = `// Option A: Relative delay in seconds (recommended)
return {
  status: "waiting",       // "waiting" | "claimed" | "blocked" | "done" | "skipped"
  nextRunAfterSec: 900,    // Scheduler wakes this script again in 15 minutes
  reason: "Next reward available in 15:00",
};

// Option B: Absolute Unix timestamp in ms (e.g. tomorrow at 08:05)
const nextMorning = new Date();
nextMorning.setDate(nextMorning.getDate() + 1);
nextMorning.setHours(8, 5, 0, 0);
return {
  status: "claimed",
  nextRunAt: nextMorning.getTime(),
  reason: "Daily quota claimed; scheduled for 08:05 tomorrow",
};`;
