# `@pilot/script-sdk` API Reference

Pilotlight scripts execute inside an isolated Node.js `--permission` subprocess sandbox. All device control, screen reading, HTTP, env credentials, crypto, KV storage, managed AI, and remote SSH capabilities are accessed through the typed `ctx` argument injected into your script entry.

Full TypeScript declarations ship inside `@pilotlight-dev/script-toolchain` at `sdk-types/index.d.ts` (and are exposed as the MCP resource `pilotlight://sdk/types`).

::: tip Recommended Reading Order
If you are new to Pilotlight scripting, start with [Run Your First Script](/scripting/first-script) or [Common Recipes](/scripting/recipes), then use this page as a lookup reference alongside the right-hand "On this page" outline.
:::

## Capability Quick Reference

| Module | Required Permission | Device | Headless | Section |
| --- | --- | :---: | :---: | --- |
| `ctx.screen` | `device.read`, `ocr.read` (`device.input` for clicks) | Yes | — | [Screen Reading & Lookup](#ctx-screen) |
| `ctx.device` | `device.read`, `device.input`, `device.shell` | Yes | — | [Device Control](#ctx-device) |
| `ctx.log` | None | Yes | Yes | [Structured Logs](#ctx-log) |
| `ctx.run` / `ctx.sleep` / `ctx.signal` | None | Yes | Yes | [Run Metadata & Lifecycle](#lifecycle) |
| `ctx.store` | `kv.rw` | Yes | Yes | [KV Storage](#ctx-store) |
| `ctx.notify` / `ctx.interact` | `notify.send` | Yes | Yes | [Notifications & Approvals](#ctx-notify) |
| `ctx.http` | `http.outbound` | Yes | Yes | [Outbound HTTP & Impersonation](#ctx-http) |
| `ctx.env` | `env.read`, `env.status`, `env.write` | Yes | Yes | [Env Credentials & Multi-Account](#ctx-env) |
| `ctx.crypto` | None | Yes | Yes | [Local Crypto](#ctx-crypto) |
| `ctx.ai` | `ai.invoke` (`capabilities()` is free) | Yes | Yes | [Managed AI (BYOK)](#ctx-ai) |
| `ctx.ssh` | `ssh.exec` | Yes | Yes | [Remote SSH Exec](#ctx-ssh) |
| `ctx.waitForHuman` | None | Yes | — | [Headless Mode & Human Takeover](#headless) |

## 1. Script Entry & Context (`ctx`) {#basic-structure}

`@pilot/script-sdk` exports three entry helpers for different platform constraints:

```ts
function defineScript<TParams = Record<string, unknown>>(def: ScriptDefinition<TParams>): ScriptDefinition<TParams>;
function defineDeviceScript<TParams = Record<string, unknown>>(def: DeviceScriptDefinition<TParams>): DeviceScriptDefinition<TParams>;
function defineHeadlessScript<TParams = Record<string, unknown>>(def: HeadlessScriptDefinition<TParams>): HeadlessScriptDefinition<TParams>;
```

- `defineHeadlessScript`: Removes `ctx.device`, `ctx.screen`, and `ctx.waitForHuman` at compile time; ideal for pure HTTP, SSH, or patrol tasks.
- `defineDeviceScript`: Typed for Android & iOS physical devices with full screen and human-takeover APIs.
- `defineScript`: Dual-mode helper; branch on `ctx.run.targetKind === "headless"` when needed.

### Top-Level Context Properties

| Property | Type | Description |
| --- | --- | --- |
| `ctx.params` | `Readonly<TParams>` | Merged from `manifest.json` `params` defaults and caller overrides |
| `ctx.approval` | `ApprovalCallbackContext \| undefined` | Present only inside `requestApproval` callbacks (matches the second argument of `onApproval`) |
| `ctx.signal` | `AbortSignal` | Aborted on user cancellation or hard timeout |
| `ctx.run` | `ScriptRunInfo` | Run metadata, structured output, and artifact APIs |
| `ctx.sleep` / `ctx.sleepRandom` | `Function` | Abort-aware sleep helpers |

```ts
import { defineScript } from "@pilot/script-sdk";

export default defineScript<{ maxRetries?: number }>({
  async run(ctx) {
    const retries = ctx.params.maxRetries ?? 3;
    ctx.log.info("Starting run", { retries, runId: ctx.run.runId });
    return { status: "done", summary: "Completed successfully" };
  },
  // Optional: invoked when an async approval action sets `callback: true`
  async onApproval(ctx, approval) {
    ctx.log.info("Approval received", { action: approval.action, values: approval.values });
    return { status: "done", summary: `Handled ${approval.action}` };
  },
});
```

## 2. Screen Reading & Element Lookup (`ctx.screen`) {#ctx-screen}

**Platform**: Device only (throws `UNSUPPORTED_IN_HEADLESS` in headless runs) · **Permissions**: `device.read` / `ocr.read` (methods that tap or scroll also require `device.input`)

### `ctx.screen.read(options?)`

```ts
ctx.screen.read(options?: ScreenReadOptions): Promise<ScreenSnapshot>
```

Reads current screen text and UI nodes. Every read deduplicates and stores `nodes[]` + `unpositionedText[]` (without saving screenshots) linked from logs via `frameSeq`; inspect via `pilot-dev.mjs logs <runId> --evidence` or expand in the console.

**`ScreenReadOptions`**:

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `source` | `"auto" \| "tree" \| "ocr" \| "full"` | `"auto"` | `"auto"` tries UI tree first and falls back to OCR; `"tree"` UI tree only (fastest); `"ocr"` screenshot + OCR only (saves 1–3s/frame); `"full"` merges tree + OCR (**required for Canvas / WebView / games**) |
| `minScore` | `number` | Backend default (native `0.25`, others `0.4`) | Minimum accepted OCR confidence (`0..1`) |
| `region` | `[x1, y1, x2, y2]` | Full screen | `0..1` normalized bounding region; keeps only nodes whose center falls inside |

**Returns `ScreenSnapshot`**:

```ts
interface ScreenSnapshot {
  width: number;
  height: number;
  packageName: string;
  nodes: ScreenNode[];          // { text, bounds, center: { x, y }, source, score, resourceId?, className?, contentDesc?, clickable? }
  source: "ui" | "ocr" | "mixed";
  capturedAt: number;
  unpositionedText?: string[];  // Fallback plain text when OCR omits bounding boxes (assertions only, not clickable)
}
```

### `find` / `findAll` / `click` / `waitFor` / `waitAndClick` / `waitGone` / `waitAny`

```ts
ctx.screen.find(matcher: NodeMatcher, options?: ScreenReadOptions): Promise<ScreenNode | null>
ctx.screen.findAll(matcher: NodeMatcher, options?: ScreenReadOptions): Promise<ScreenNode[]>
ctx.screen.click(matcher: NodeMatcher, options?: ScreenReadOptions): Promise<ScreenNode | null>
ctx.screen.waitFor(matcher: NodeMatcher, options?: ScreenWaitOptions): Promise<ScreenNode | null>
ctx.screen.waitAndClick(matcher: NodeMatcher, options?: ScreenWaitOptions): Promise<ScreenNode | null>
ctx.screen.waitGone(matcher: NodeMatcher, options?: ScreenWaitOptions): Promise<boolean>
ctx.screen.waitAny<K extends string>(
  matchers: Record<K, NodeMatcher>,
  options?: ScreenWaitOptions,
): Promise<{ key: K; node: ScreenNode } | null>
```

**`NodeMatcher` Fields** (multiple fields are ANDed):

| Field | Type | Description |
| --- | --- | --- |
| `text` | `string \| RegExp` | Exact string or RegExp match |
| `textContains` | `string` | Substring match |
| `resourceId` | `string` | Android `resource-id` |
| `className` | `string` | Native widget class name |
| `contentDesc` | `string \| RegExp` | Accessibility description (`content-desc` / `accessibilityLabel`) |
| `source` | `"ui" \| "ocr" \| "mixed"` | Restrict node origin |
| `clickable` | `boolean` | Filter by clickable flag |
| `region` | `[x1, y1, x2, y2]` | Restrict node center to `0..1` normalized region |

`ScreenWaitOptions` extends `ScreenReadOptions` with `timeoutMs?: number` and `intervalMs?: number`. On timeout or no match, `find` / `waitFor` / `waitAndClick` / `waitAny` return `null`, and `waitGone` returns `false`.

```ts
const hit = await ctx.screen.waitAny(
  {
    claim: { textContains: "Claim", region: [0, 0.5, 1, 1] },
    done: { textContains: "Already Claimed" },
  },
  { source: "full", minScore: 0.25, timeoutMs: 10_000 },
);
if (hit?.key === "claim") {
  await ctx.device.click(hit.node.center.x, hit.node.center.y);
}
```

### `ctx.screen.scrollUntil(matcher, options?)`

```ts
ctx.screen.scrollUntil(matcher: NodeMatcher, options?: ScrollUntilOptions): Promise<ScreenNode | null>
```

Scrolls incrementally until the target node appears; returns `null` if not found within `maxSwipes`.

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `direction` | `"up" \| "down" \| "left" \| "right"` | `"down"` | Reading scroll direction (`"down"` reveals content further down) |
| `maxSwipes` | `number` | `6` | Maximum scroll attempts |
| `distance` | `number` | `0.5` | Swipe distance as `0..1` screen ratio |
| `settleMs` | `number` | `450` | Pause after each swipe for UI to settle (ms) |
| `mode` | `"drag" \| "fling"` | `"drag"` | Swipe mode (`"drag"` suppresses scroll inertia) |

### Visual Icon Matching: `findImage` / `findAllImages` / `waitImage`

```ts
ctx.screen.findImage(template: string | Uint8Array, options?: ImageMatchOptions): Promise<ImageMatchResult | null>
ctx.screen.findAllImages(template: string | Uint8Array, options?: ImageMatchOptions): Promise<ImageMatchResult[]>
ctx.screen.waitImage(template: string | Uint8Array, options?: ImageMatchWaitOptions): Promise<ImageMatchResult | null>
```

Multi-scale template matching for textless icons and translucent buttons. `template` accepts a package-relative path (e.g. `"assets/close.png"`) or `Uint8Array`. Returns `ImageMatchResult`: `{ bounds, center: { x, y }, score, scale, mode }`.

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `mode` | `"auto" \| "pixel" \| "mask" \| "edge"` | `"auto"` | `"auto"` uses `mask` for transparent PNGs; `"edge"` uses Sobel gradient matching for translucent/dynamic backgrounds without cutouts |
| `threshold` | `number` | `0.85` (`0.72` for `edge`) | Similarity threshold (`0..1`) |
| `region` | `[x1, y1, x2, y2]` | Full screen | Strongly recommended `0..1` ROI to speed up matching and reduce false positives |
| `templateBaseWidth` | `number` | — | Reference screen width when template was captured for cross-resolution scaling |
| `scales` | `number[]` | `[1.0]` | Multi-scale search factors (e.g. `[0.95, 1.0, 1.05]`) |
| `grayscale` | `boolean` | `true` | Set `false` when color differences (e.g. red badge vs. gray) matter |
| `maxResults` | `number` | `10` | Max matches returned by `findAllImages` |

### `ctx.screen.hierarchy()`

```ts
ctx.screen.hierarchy(): Promise<string>
```

Returns the raw accessibility tree dump (XML on Android, JSON on iOS) for custom inspection.

## 3. Device Control (`ctx.device`) {#ctx-device}

**Platform**: Device only (throws `UNSUPPORTED_IN_HEADLESS` in headless runs)

### Device Info & Screenshot (`device.read`)

```ts
ctx.device.info(): Promise<{ deviceId: string; platform: ScriptPlatform; name?: string; width: number; height: number }>
ctx.device.size(): Promise<{ width: number; height: number }>
ctx.device.currentApp(): Promise<string>
ctx.device.screenshot(): Promise<Uint8Array>
```

### Taps, Swipes & Keys (`device.input`)

```ts
ctx.device.click(x: number, y: number): Promise<void>
ctx.device.longClick(x: number, y: number, durationMs?: number): Promise<void>         // default 600ms
ctx.device.doubleClick(x: number, y: number, intervalMs?: number): Promise<void>       // default 80ms interval
ctx.device.swipe(x1: number, y1: number, x2: number, y2: number, durationSec?: number, mode?: "drag" | "fling"): Promise<void>
ctx.device.swipePoints(points: ReadonlyArray<readonly [number, number]>, durationSec?: number, mode?: "drag" | "fling"): Promise<void>
ctx.device.scroll(direction: "up" | "down" | "left" | "right", distance?: number, mode?: "drag" | "fling"): Promise<void>
ctx.device.back(): Promise<void>
ctx.device.home(): Promise<void>
ctx.device.pressKey(key: "return" | "enter" | "back" | "home" | "tab" | "delete" | "space"): Promise<void>
```

- `mode`: `"fling"` (default) or `"drag"` (zero end-velocity on iOS to suppress scroll inertia; ignored on Android).
- `scroll`: `distance` is `0..1` screen ratio (default `0.5`).

### Text Input & Clipboard

```ts
ctx.device.inputText(text: string, options?: { clear?: boolean }): Promise<void>  // device.input
ctx.device.clearText(): Promise<void>                                             // device.input
ctx.device.clipboard.get(): Promise<string>                                       // device.read
ctx.device.clipboard.set(text: string): Promise<void>                             // device.input
```

Tap the target field to focus before calling `inputText`; on iOS it targets the focused accessibility text field and falls back to clipboard paste.

### App Lifecycle (`ctx.device.app`)

```ts
ctx.device.app.start(packageName: string, url?: string): Promise<void>            // device.input
ctx.device.app.stop(packageName: string): Promise<void>                           // device.input
ctx.device.app.openUrl(url: string, packageName?: string): Promise<void>          // device.input
ctx.device.app.waitFor(packageName: string | RegExp, timeoutMs?: number): Promise<boolean> // device.read
```

```ts
const dev = await ctx.device.info();
await ctx.device.app.start(dev.platform === "ios" ? "com.example.ios" : "com.example.android");
await ctx.device.app.waitFor(/com\.example\./, 8000);
```

### Controlled Shell (`device.shell`, High Risk)

```ts
ctx.device.shell(command: string): Promise<{ exitCode: number; stdout: string; stderr: string }>
```

Executes a controlled ADB shell command on the connected Android device.

## 4. Structured Logs (`ctx.log`) {#ctx-log}

**Permission**: None (all platforms)

Logs carry orthogonal `level` (`debug` / `info` / `warn` / `error`) and `kind` (`log` / `action` / `decision` / `step` / `console` / `lifecycle`) fields so the console renders a structured timeline (`console.*` is also bridged automatically).

```ts
ctx.log.debug(message: string, meta?: Record<string, unknown>): void
ctx.log.info(message: string, meta?: Record<string, unknown>): void
ctx.log.warn(message: string, meta?: Record<string, unknown>): void
ctx.log.error(message: string, meta?: Record<string, unknown>): void
ctx.log.act(action: string, reason?: string, meta?: Record<string, unknown>): void
ctx.log.decide(decision: string, reason?: string, meta?: Record<string, unknown>): void
ctx.log.step<T>(title: string, fn: () => Promise<T> | T, meta?: Record<string, unknown>): Promise<T>
ctx.log.child(bindings: Record<string, unknown>): ScriptLogApi
ctx.log.redact(secret: string): void
```

- `ctx.log.step(title, fn)`: Wraps nestable phases with automatic duration timing, error capture, and `step` path context.
- `ctx.log.redact(secret)`: Dynamically registers a runtime secret to mask as `***` across subsequent logs, structured output, and text artifacts.

## 5. Return Values & Cooldown Scheduling (`ScriptRunOutcome`) {#outcome}

```ts
interface ScriptRunOutcome {
  status?: "done" | "waiting" | "claimed" | "blocked" | "skipped";
  nextRunAfterSec?: number;              // Relative cooldown in seconds (recommended for cooldown patrol)
  nextRunAt?: number;                    // Or absolute Unix timestamp in ms
  summary?: string;                      // Primary human-readable conclusion shown across all 4 surfaces
  reason?: string;                       // Fallback short note when `summary` is omitted (e.g. why waiting/blocked)
  data?: Record<string, unknown>;        // Optional structured payload
  output?: Record<string, unknown>;      // Machine-readable metrics merged with ctx.run.setOutput (64 KB cap)
  recovery?: {                           // Only when status === "blocked": cross-modal recovery hint
    scriptId?: string;
    entryId?: string;
    deviceId?: string;
    retryAfterRecovery?: boolean;        // default true
    params?: Record<string, unknown>;
  };
}
```

| `status` | Meaning |
| --- | --- |
| `"done"` | Normal completion for standard runs |
| `"claimed"` | Reward/goal achieved; if `nextRunAfterSec` or `nextRunAt` is set, cooldown patrol schedules the next wake-up |
| `"waiting"` | Preconditions not ready yet or awaiting async approval |
| `"blocked"` | Needs human intervention (CAPTCHA, expired login); optionally pair with `recovery` or `ctx.notify.send` |
| `"skipped"` | Preconditions not met or run cancelled |

### Three-Exit Result Contract (Success, Partial Warning & Failure)

To keep every surface consistent without duplicating messages, Pilotlight separates script outcomes into four clear paths (three explicit exits plus automatic failure alerts):

| Pattern | Platform Event & Severity | Run Status | Where It Appears & When to Use |
| --- | --- | --- | --- |
| `return { summary }` (falls back to `reason`) | `run.finished` (`info`) | Finished | **1.** Push Notification (`run.finished` body & `{{summary}}`) · **2.** Schedules → Auto-Cooldown Status Note · **3.** Run History subtitle · **4.** Top of Run Review drawer. If no rule matches `run.finished`, the run is recorded without pushing a notification. |
| `ctx.run.setOutput(data)` / `return { output }` | None | — | Run Review → Run Output panel, Daily Digest aggregation, Webhook sync response, notification template `{{output.key}}` (History fallback only when `summary` is omitted) |
| `ctx.notify.send(...)` + `return { summary }` | `script.notify` (`info` / `warn` / `error`) | Finished | **Partial success or business warning** (e.g. 2/3 accounts succeeded, 1 hit risk control or low balance). Return normally after calling `send()` — do not rethrow. |
| `throw new Error(...)` | `run.failed` (`error`, emitted automatically) | **Failed** | **Hard task failure** (e.g. check-in button missing, API error, timeout). Auto-attaches error text (truncated to 500 chars), optional `output` summary, ADB/transport hint, and failure screenshot (when `attachFailureScreenshots` is enabled). |

::: tip Common Check-In Script Pitfalls
- **Do not rely on `return { summary: "Check-in failed" }` for failure alerts**: the platform still marks the run as finished and emits `info`-level `run.finished`; users subscribed only to `run.failed` alerts will miss it silently.
- **Do not call `ctx.notify.send()` inside `catch` and then rethrow**: they use different `eventType` and `dedupKey` values, causing users to receive both `script.notify` and `run.failed`.
:::

## 6. Run Metadata, Lifecycle & Dry-Run (`ctx.run` / `ctx.sleep` / `ctx.signal`) {#lifecycle}

**Permission**: None (all platforms)

### Sleep & Abort Signal

```ts
ctx.sleep(ms: number): Promise<void>
ctx.sleepRandom(minMs: number, maxMs: number): Promise<void>
ctx.signal: AbortSignal
```

Always check `if (ctx.signal.aborted) return { status: "skipped", reason: "Cancelled" };` in long loops and prefer `ctx.sleep` / `ctx.sleepRandom` over raw timers.

### Run Metadata, Structured Output & Artifacts (`ctx.run`)

```ts
interface ScriptRunInfo {
  readonly runId: string;
  readonly entryId?: string;
  readonly dryRun: boolean;
  readonly startedAt: number;
  readonly targetKind: "device" | "headless";
  readonly targetId: string;
  readonly pilotVersion: string;
  setOutput(data: Record<string, unknown>): void;
  saveArtifact(name: string, content: Uint8Array | string, mimeType?: string): Promise<ScriptArtifactInfo>;
}
```

- `ctx.run.setOutput(data)`: Stores up to 64 KB of auto-redacted structured metrics (rendered as KV cards in History, usable as `{{output.xxx}}` in notification templates, and returned in Webhook sync return mode).
- `ctx.run.saveArtifact(name, content, mimeType?)`: Saves screenshots, JSON, or CSV attachments (up to 16 MiB/file, 10 files / 64 MiB per run, auto-pruned with history retention); returns `{ artifactId, name, mimeType, sizeBytes }`.

### Dry-Run Side-Effect Contract

| API | Dry-Run Behavior |
| --- | --- |
| Physical write actions on `ctx.device.*` / `ctx.screen.*` | Skipped without touching the device |
| `ctx.screen.read` / `find` / `waitFor`, `ctx.store.get` / `list` | Executes normally against live state |
| `ctx.store.set` / `delete` | Writes to an in-memory overlay discarded after the run (**not persisted**); same-run reads see written values (including TTL) |
| `ctx.env.set` | Writes to an in-memory overlay discarded after the run (**not persisted**); same-run `get` / `list` see the overlaid value |
| `ctx.notify.send` | Suppressed and logged as a dry-run notice |
| `ctx.interact.waitForApproval` / `requestApproval` | Suppressed; `waitForApproval` resolves immediately with first action & field defaults (`resolvedBy: "dry-run"`), `requestApproval` returns mock receipt |
| `ctx.http.*` | **Executed live** — keep dry-run HTTP calls read-only |
| `ctx.ssh.exec` | No SSH connection opened; returns simulated `SshExecResult` with `dryRun: true` |

If `manifest.json` defines a boolean `params.dryRun` field and the caller did not pass a value, platform dry-runs automatically default it to `true`.

## 7. Persistent KV Storage (`ctx.store`) {#ctx-store}

**Permission**: `kv.rw` · **Platform**: All platforms (isolated per `scriptId`)

```ts
ctx.store.get<T = unknown>(key: string): Promise<T | undefined>
ctx.store.set<T = unknown>(key: string, value: T, options?: { ttlSec?: number }): Promise<void>
ctx.store.delete(key: string): Promise<boolean>
ctx.store.list(prefix?: string): Promise<Record<string, unknown>>
```

- `ttlSec`: Optional TTL in seconds; expired keys return `undefined` on `get` and are omitted from `list`.
- **Visual Inspector**: Open **Scripts → Script Details → KV Storage** in the Console (or call `GET/PUT/DELETE /api/scripts/:id/kv`) to inspect, edit, or clear persisted KV entries during troubleshooting.

## 8. Notifications & Interactive Approvals (`ctx.notify` / `ctx.interact`) {#ctx-notify}

**Permission**: `notify.send` · **Platform**: All platforms

### `ctx.notify.send(message)`

```ts
ctx.notify.send(
  message: string | { title?: string; body: string; level?: "info" | "warn" | "error"; actionUrl?: string },
): Promise<void>
```

Sends an immediate business alert (`script.notify`) through configured notification channels. Use it for actionable mid-run or threshold alerts (e.g. price drop, expired cookie, low balance); for routine run completion summaries, return `{ summary }`, and for hard failures, `throw` so the platform emits `run.failed`. `script.notify` is included in the platform's pre-configured “Default Notifications” rule and can be customized or routed to dedicated channels in Settings → Notifications. Optional `actionUrl` sets the click-through target (`/#/...`, `#/...`, or `https?://...` up to 2048 chars; defaults to the current run detail page).

**Delivery, Retry & Deduplication**:
- **No automatic retry for real-time events**: `run.failed`, `run.finished`, and `script.notify` are delivered once per matched channel; failed deliveries log `status: "failed"` with `errorMessage` and are not requeued.
- **Buffered digests do retry**: Events deferred by quiet hours (when `bufferQuietHours` is enabled and severity is not `critical`) are queued and flushed as `quiet_digest` (retrying after **5 minutes** per channel on failure). `digest.daily` retries after **15 minutes** if all channels fail.
- **Deduplication & cooldown**: `run.failed` uses `dedupKey` `run.failed:${activityId}:${target.id}` (default **10-minute** dedup window); `run.finished` uses `run.finished:${runId}`; rule `cooldownSeconds` is keyed by `ruleId + targetId + (dedupKey || title)`.
- **Rule bypass**: `script.notify` and `run.failed` both honor notification rules, quiet hours, cooldown, and deduplication. Only interactive approval prompts (`ctx.interact.*`) bypass rules by default.

### `ctx.interact.waitForApproval(request)` & `requestApproval(request)`

Up to 3 approvals per run; approval notifications bypass quiet hours and custom rule filters.

```ts
ctx.interact.waitForApproval(request: ApprovalWaitRequest): Promise<ApprovalWaitResult>
ctx.interact.requestApproval(request: ApprovalAsyncRequest): Promise<{ approvalId: string; expiresAt: number }>
```

**Request Options**:

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `title` / `body` | `string` | Required | Notification title and message |
| `level` | `"info" \| "warn" \| "error"` | `"info"` | Alert severity |
| `actions` | `ApprovalActionOption[]` | Required (1–5) | Buttons: `{ id, label, style?: "primary" \| "danger" \| "default", confirm?, skipValidation?, callback?, runScript? }` |
| `fields` | `ApprovalFieldSpec[]` | — (up to 12) | Dynamic form fields: `{ id, label, type, description?, placeholder?, required?, default?, options? }`; supports `text`, `password` (auto-redacted), `textarea`, `number`, `boolean`, `select`, `multiselect` |
| `attachments` | `ApprovalAttachmentInput[]` | — (up to 4) | Images, files, QR codes, or external links: `{ artifactId }`, `{ data: Uint8Array \| string, mimeType?, kind?, name? }`, `{ qrText }` (server renders PNG), or `{ url, kind?, name? }` (HTTP/HTTPS direct link, never persisted or proxied). Optional `caption` and `redactOnResolve?: boolean` (default `false`; deletes local file or clears link after resolution for temporary/sensitive items). Inline `data` max 16 MiB/item, 32 MiB total; images allow PNG/JPEG/WebP/GIF only (SVG rejected). Notifications inline local images ≤ 2 MiB and degrade files/larger images/URLs to summary text. |
| `timeoutMs` | `number` | `300_000` | `waitForApproval` only: wait timeout in ms (max `3_600_000` = 1 hour) |
| `payload` | `Record<string, unknown>` | — | `requestApproval` only: context snapshot forwarded to `onApproval(ctx, approval)` (16 KB cap, never pollutes `ctx.params`) |
| `ttlMs` | `number` | `86_400_000` | `requestApproval` only: expiry window (max 7 days) |

**Returns `ApprovalWaitResult`**: `{ approvalId, status: "resolved" | "timeout" | "cancelled", action?, values?, note?, resolvedBy?, waitedMs }`. See [Common Recipes — Interactive Approvals](/scripting/recipes#interactive-approvals) for complete examples.

## 9. Outbound HTTP & TLS Impersonation (`ctx.http`) {#ctx-http}

**Permission**: `http.outbound` (High Risk; global `fetch` is disabled in the L2 sandbox) · **Platform**: All platforms

### Core Methods

```ts
ctx.http.fetch(url: string, options?: HttpRequestOptions): Promise<HttpResponse>
ctx.http.getJson<T = unknown>(url: string, options?: Omit<HttpRequestOptions, "method" | "body">): Promise<T>
ctx.http.postJson<T = unknown>(url: string, body: unknown, options?: Omit<HttpRequestOptions, "method" | "body">): Promise<T>
ctx.http.postForm(url: string, fields: Record<string, string | number | boolean>, options?: Omit<HttpRequestOptions, "method" | "body">): Promise<HttpResponse>
ctx.http.postMultipart(url: string, parts: readonly HttpMultipartPart[], options?: Omit<HttpRequestOptions, "method" | "body">): Promise<HttpResponse>
ctx.http.createSession(options?: HttpSessionOptions): HttpSessionApi
```

- `getJson` / `postJson` throw on non-2xx or invalid JSON; other methods return `HttpResponse`: `{ status, ok, headers, text, setCookies?, bytes?, finalUrl? }`.
- `HttpSessionApi` exposes the same request methods plus `getCookies(url?)`, `getCookieHeader(url?)`, `setCookie(url, cookie)`, and `clearCookies()` for its in-memory `CookieJar`.

### Options (`HttpRequestOptions` / `HttpSessionOptions`)

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `method` / `headers` / `body` | see signature | `"GET"` | Standard request fields (`body` accepts `string \| Uint8Array`) |
| `timeoutMs` | `number` | `30_000` | Per-request timeout; default ceiling `60_000` (configurable up to `300_000` in Settings; out-of-range clamped with `warn`) |
| `retries` / `retryDelayMs` | `number` | `0` / `500` | Exponential-backoff retries (`0..5`) on network errors, 429, and 5xx |
| `responseType` | `"text" \| "bytes"` | `"text"` | Set `"bytes"` to populate `res.bytes` (`Uint8Array`) |
| `followRedirects` | `boolean` | `true` | Follow 3xx redirects (SSRF rules re-verified on every hop) |
| `proxy` | `string \| false` | Inherit global | Override with `http://`, `https://`, `socks5://`, `socks5h://` URL, or `false` to bypass proxy |
| `impersonate` | `"chrome" \| "firefox" \| "okhttp" \| "ios18" \| false` | Disabled | Emulate real TLS (JA3/JA4) & HTTP/2 fingerprints; avoid overriding conflicting `User-Agent` / `Sec-CH-UA*` headers; pass `false` per request to fall back to native Node |
| `baseUrl` / `cookies` | `string \| Record<string, string>` | — | `createSession` only: default base URL and initial cookies |

::: warning Security Guardrails
Only `http` and `https` are allowed; loopback, private, link-local, cloud metadata, and `198.18.0.0/15` proxy Fake-IP ranges (toggleable in Settings) are blocked. Responses exceeding 2 MiB throw `RESPONSE_TOO_LARGE`. With `impersonate` enabled, every redirect hop still enforces host SSRF validation, though the Rust client resolves DNS internally without TCP-level DNS pinning.
:::

## 10. Env Credentials & Multi-Account (`ctx.env`) {#ctx-env}

**Permissions**: `env.read`, `env.status`, and/or `env.write` (must also declare `envAllowlist` in `manifest.json`; undeclared env names are blocked by `CapabilityGateway`, and all read/written values are auto-redacted)

```ts
ctx.env.get(name: string): Promise<string | undefined>                                            // env.read
ctx.env.list(name: string): Promise<ScriptEnvEntry[]>                                             // env.read
ctx.env.markStatus(id: string, status: "active" | "expired" | "invalid", message?: string): Promise<void> // env.status
ctx.env.set(name: string, value: string, options?: ScriptEnvWriteOptions): Promise<ScriptEnvEntry> // env.write
```

- `ScriptEnvEntry`: `{ id, name, value, remark?, status }`.
- `ScriptEnvWriteOptions`: `{ id?, remark?, tags?, enabled? }`; writing automatically resets status to `"active"`.
- **Script-level env bindings**: Users can remap any declared `envAllowlist` slot in the console's script detail drawer to an existing variable name or specific entry in the Env Center (e.g., mapping `GITHUB_TOKEN` to `MY_GH_PAT`) without modifying the script source or duplicating tokens. The host transparently remaps `get`, `list`, `set`, and `markStatus` while `CapabilityGateway` continues enforcing the declared slot allowlist.

## 11. Local Crypto (`ctx.crypto`) {#ctx-crypto}

**Permission**: None (runs synchronously inside the sandbox on all platforms)

```ts
ctx.crypto.md5(data: string | Uint8Array, encoding?: "hex" | "base64"): string
ctx.crypto.sha1(data: string | Uint8Array, encoding?: "hex" | "base64"): string
ctx.crypto.sha256(data: string | Uint8Array, encoding?: "hex" | "base64"): string
ctx.crypto.sha512(data: string | Uint8Array, encoding?: "hex" | "base64"): string
ctx.crypto.hmac(algorithm: "md5" | "sha1" | "sha256" | "sha512", key: string | Uint8Array, data: string | Uint8Array, encoding?: "hex" | "base64"): string
ctx.crypto.aesEncrypt(plaintext: string | Uint8Array, key: string | Uint8Array, options?: AesEncryptOptions): { ciphertext: string; iv?: string; authTag?: string }
ctx.crypto.aesDecrypt(ciphertext: string, key: string | Uint8Array, options?: AesDecryptOptions): string
ctx.crypto.rsaEncrypt(plaintext: string | Uint8Array, publicKeyPem: string, options?: { padding?: "pkcs1" | "oaep"; oaepHash?: "sha1" | "sha256"; outputEncoding?: "hex" | "base64" }): string
ctx.crypto.randomUUID(): string
ctx.crypto.randomBytes(size: number, encoding?: "hex" | "base64"): string
```

`AesAlgorithm` supports `"aes-128-cbc"`, `"aes-256-cbc"`, `"aes-128-ecb"`, `"aes-256-ecb"`, `"aes-128-gcm"`, and `"aes-256-gcm"` (defaults to `128-cbc` / `256-cbc` based on key length).

## 12. Headless Mode & Human Takeover {#headless}

### `ctx.waitForHuman(message, options?)`

**Platform**: Device only · **Permission**: None

```ts
ctx.waitForHuman(
  message: string,
  options?: { title?: string; timeoutMs?: number; notify?: boolean },
): Promise<{ resumed: boolean; action: "continue" | "abort" | "timeout"; note?: string; waitedMs: number }>
```

Pauses execution, unlocks live touch control in the casting workbench with an assistance banner, and sends a notification (default timeout `300_000` ms = 5 min, `notify: true`). Resolves with `resumed: true` once the user clicks Resume.

### Headless Guards & Cross-Modal Recovery

- Declare `"platforms": ["headless"]` and use `defineHeadlessScript`: removes `device` / `screen` / `waitForHuman` at compile time, and throws `UNSUPPORTED_IN_HEADLESS` at runtime (also enforced locally by `npm run dev:run -- scripts/<dir> --headless`).
- Returning `{ status: "blocked", recovery: { scriptId, entryId?, deviceId?, retryAfterRecovery: true, params? } }` launches the physical-device recovery script (passing optional `recovery.params` such as `envId`) so it can write back refreshed credentials via `ctx.env.set(name, freshValue, { id })` and retry.

## 13. Managed AI (BYOK) (`ctx.ai`) {#ctx-ai}

**Permission**: `ai.invoke` (`capabilities()` requires no permission; omitting `image` in `vision` / `locate` to auto-screenshot also requires `device.read`) · **Platform**: All platforms

API keys stay on the host under **Settings → AI Models**, and `ctx.env` secrets are automatically redacted from outbound prompts. Guarded by per-run call quota (default 15, configurable 1–200), 32 KB prompt cap, 5 MB image cap, and automatic model-pool failover.

```ts
ctx.ai.capabilities(): Promise<{ text: boolean; vision: boolean; remainingCalls: number; maxCallsPerRun: number; tiers: readonly ("fast" | "balanced" | "strong")[] }>
ctx.ai.ask<T = unknown>(prompt: string, options?: ScriptAiAskOptions): Promise<ScriptAiResult<T>>
ctx.ai.vision<T = unknown>(prompt: string, options?: ScriptAiVisionOptions): Promise<ScriptAiResult<T>>
ctx.ai.locate(target: string, options?: ScriptAiLocateOptions): Promise<ScriptAiLocateResult>
```

**Options**:

| Option | Type | Default | Applies To | Description |
| --- | --- | --- | --- | --- |
| `system` | `string` | — | `ask` / `vision` | Optional domain system prompt |
| `json` / `jsonSchema` | `boolean` / `object` | `false` | `ask` / `vision` | Enforce structured JSON output parsed into `result.json` |
| `tier` | `"fast" \| "balanced" \| "strong"` | Auto | All | Model tier preference |
| `reasoning` | `"off" \| "low" \| "medium" \| "high"` | Default | All | Reasoning effort for thinking models |
| `temperature` / `maxTokens` | `number` | `0.2` / Default | `ask` / `vision` | Sampling temperature and max output tokens |
| `timeoutMs` | `number` | Default | All | Per-call timeout (`3000..120000`) |
| `image` / `mimeType` | `Uint8Array` / `string` | Auto-screenshot | `vision` / `locate` | Custom image bytes; auto-captures device screen when omitted |
| `hint` / `minConfidence` | `string` / `number` | — / `0.5` | `locate` | Visual hint and minimum confidence (`found: false` below threshold) |

**Returns**:
- `ScriptAiResult<T>`: `{ text, json?, reasoning?, model, providerName, durationMs, usage?, failoverFrom? }`
- `ScriptAiLocateResult`: `{ found, x?, y?, normalizedX?, normalizedY?, confidence, reason?, model, providerName, durationMs }`

```ts
const caps = await ctx.ai.capabilities();
if (caps.vision) {
  const loc = await ctx.ai.locate("Close button in top-right corner", { minConfidence: 0.7, tier: "fast" });
  if (loc.found && loc.x !== undefined && loc.y !== undefined) {
    await ctx.device.click(loc.x, loc.y);
  }
}
```

## 14. Remote SSH Exec (`ctx.ssh`) {#ctx-ssh}

**Permission**: `ssh.exec` (High Risk) · **Platform**: All platforms

```ts
ctx.ssh.exec(target: string, command: string, options?: SshExecOptions): Promise<SshExecResult>
```

Executes a single non-interactive command on a named server configured under **Settings → SSH Hosts**. `target` must strictly match a managed profile `name` (never a raw IP, hostname, or profile ID). Keys and passwords never leave the host and are redacted from logs/audits; leaving `hostKeyFingerprint` blank auto-pins it on first connection (TOFU).

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `cwd` | `string` | — | Remote working directory (POSIX single-quote escaped on host) |
| `env` | `Record<string, string>` | — | Remote environment overrides (valid identifier keys only) |
| `timeoutMs` | `number` | Profile default | Command timeout (clamped by profile and script timeouts) |
| `maxOutputBytes` | `number` | `65536` | Max retained bytes per stream for `stdout` and `stderr` (max `524288`) |

**Returns `SshExecResult`**: `{ exitCode: number | null, signal?, stdout, stderr, truncated, durationMs, dryRun? }`.

```ts
const res = await ctx.ssh.exec(
  ctx.params.sshTarget ?? "prod-server",
  "uname -a && df -h /",
  { cwd: "/srv/demo-app", timeoutMs: 30_000 },
);
if (res.exitCode !== 0) {
  throw new Error(`Command failed (exit ${res.exitCode}): ${res.stderr}`);
}
```
