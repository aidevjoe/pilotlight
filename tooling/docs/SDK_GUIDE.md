# `@pilot/script-sdk` Developer Guide

**English** | [简体中文](SDK_GUIDE.zh-CN.md)

Pilotlight scripts run inside an isolated Node.js `--permission` subprocess sandbox. All device control, screen reading, KV storage, structured logging, and notifications go through the `ctx: ScriptContext` injected by `defineScript`.

Full TypeScript declarations ship inside this package at [`sdk-types/index.d.ts`](../sdk-types/index.d.ts) and are mapped automatically via `tsconfig.base.json`.

## 1. Basic Script Structure

```ts
import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    // Automation logic...
    return { status: "done", summary: "Completed successfully" };
  },
});
```

## 2. Screen Reading & Element Lookup (`ctx.screen`)

- **`ctx.screen.read({ source, minScore, region })`**: Choose one of four mutually exclusive `source` modes:
  - `"auto"` (default): Reads the native UI hierarchy first and falls back to OCR if too few text nodes are found.
  - `"tree"`: Reads only the UI tree without taking a screenshot (fastest for standard native screens).
  - `"ocr"`: Takes a screenshot and runs OCR without dumping the UI tree (saves 1–3s per frame; ideal for polling short-lived banners or pages where UI tree dumps stall).
  - `"full"`: Combines UI tree + full-page OCR with deduplication. **Always use `"full"` for Canvas, WebView, or game UIs.**
  - Returned `nodes[]` always include `bounds` and `center` for clicking. When an OCR backend omits bounding boxes, recognized strings appear in `snapshot.unpositionedText` (`string[]`) for text assertions only.
- **Screen evidence in logs**: Every read records the latest frame's text under `machine.screen` (both `nodes[]` and `unpositionedText[]`, without storing screenshots). Inspect via `pilot-dev.mjs logs <runId> --evidence`.
- **`minScore` & `region`**: `ctx.screen.read({ source: "full", minScore: 0.25, region: [0, 0.5, 1, 1] })` filters by minimum OCR confidence and a `0..1` normalized bounding region so identical labels in headers/footers are ignored.
- **High-level matchers & waits**:
  - `ctx.screen.find(matcher, opts?)` / `findAll(matcher, opts?)` / `click(matcher, opts?)`: Match by `text` (string or RegExp), `textContains`, `resourceId`, `className`, `contentDesc`, `clickable`, or `region`.
  - `ctx.screen.waitFor(matcher, opts?)` / `waitAndClick(matcher, opts?)` / `waitGone(matcher, opts?)`: Wait for elements to appear, tap immediately on match, or wait for overlays/loaders to disappear.
  - `ctx.screen.waitAny({ a: matcherA, b: matcherB }, opts?)`: Race multiple matchers and return `{ key, node }` for the first match.
  - `ctx.screen.scrollUntil(matcher, { direction?: "down", maxSwipes?: 5, distance?: 0.5, settleMs?: 400, source?, region? })`: Scroll incrementally until the target appears.
- **Visual icon matching (textless icons & translucent buttons)**:
  - `ctx.screen.findImage(template, opts?)` / `findAllImages` / `waitImage`: Multi-scale template matching using package-relative paths (e.g., `"assets/close.png"`) or `Uint8Array`. Transparent PNGs automatically use `mask` mode; use `mode: "edge"` for gradient-based matching without cutouts.
  - `ctx.screen.findIcon(query, opts?)` / `findAllIcons` / `waitIcon`: Host-side local ONNX (OmniParser + MobileCLIP) semantic icon detection (`"close"`, `"back"`, `"play"`, etc.) or reference image matching. Download models under **Settings → Vision & OCR → Local Vision Icon Models (ONNX)**.

## 3. Device Control & Cross-Platform Primitives (`ctx.device`)

```ts
const dev = await ctx.device.info();
if (dev.platform === "ios") {
  await ctx.device.app.start("com.example.ios");
} else {
  await ctx.device.app.start("com.example.android");
}
```

Common primitives:
- `ctx.device.click(x, y)` / `longClick(x, y, durationMs?)` / `doubleClick(x, y, intervalMs?)`
- `ctx.device.swipe(x1, y1, x2, y2, durationSec?, mode?)` / `swipePoints(points, durationSec?, mode?)`: `mode` supports `"fling"` (default) or `"drag"` (zero end-velocity on iOS to suppress scroll inertia; ignored on Android).
- `ctx.device.scroll("up" | "down" | "left" | "right", distance?, mode?)`: Scrolls in reading direction (`distance` is `0..1` screen ratio, default `0.5`).
- `ctx.device.back()` / `ctx.device.home()`
- `ctx.device.pressKey(key)`: Cross-platform key names: `"return" | "enter" | "back" | "home" | "tab" | "delete" | "space"`.
- `ctx.device.inputText(text, { clear?: boolean })` / `clearText()`: Tap the target input first to focus; on iOS, locates the focused accessibility text field before falling back to clipboard paste.
- `ctx.device.clipboard.get()` / `set(text)`
- `ctx.device.app.start(pkg, url?)` / `stop(pkg)` / `openUrl(url, pkg?)` / `waitFor(pkgOrRegex, timeoutMs?)`

## 4. Structured Decision Logs (`ctx.log`)

Use `decide` and `act` for meaningful branches and actions so the web console renders a clear step timeline:

- `ctx.log.decide(decision, reason, meta?)`: Record decisions and their rationale.
- `ctx.log.act(action, reason, meta?)`: Record device actions and target coordinates/context.
- `ctx.log.info / warn / error / debug`: General progress and diagnostics (`debug` can be toggled in the log level filter).

## 5. Return Values & Cooldown Scheduling (`ScriptRunOutcome`)

```ts
return {
  status: "waiting",       // "done" | "waiting" | "claimed" | "blocked" | "skipped"
  nextRunAfterSec: 900,    // Relative cooldown: wake up again in 15 minutes (recommended)
  // nextRunAt: timestamp, // Or an absolute Unix timestamp in ms
  reason: "UI shows next claim available in 15 minutes",
  summary: "Not ready yet; scheduled next patrol",
  data: { /* optional structured metrics */ },
};
```

Status semantics:
- `done`: Normal completion for manual or queued runs.
- `claimed`: Reward/goal achieved; if `nextRunAfterSec` or `nextRunAt` is included, the cooldown patrol scheduler schedules the next run automatically.
- `waiting`: Preconditions not ready yet; wait for next cooldown window.
- `blocked`: Requires human intervention (CAPTCHA, logged out, etc.); consider calling `ctx.notify.send(...)`.
- `skipped`: Preconditions not met or run cancelled.

## 6. Cancellation, KV Storage, Run Metadata & Notifications

- **Cancellable sleep & abort signal**: Use `await ctx.sleep(ms)` or `await ctx.sleepRandom(minMs, maxMs)`, and check `if (ctx.signal.aborted) return { status: "skipped", reason: "Cancelled" };` in long loops.
- **Run metadata**: `ctx.run` exposes read-only `{ runId, entryId?, dryRun, startedAt }`.
- **Isolated KV store (with TTL & prefix listing)**: `await ctx.store.get(k)` / `set(k, v, { ttlSec? })` / `delete(k)` / `list(prefix?)`, scoped per `scriptId`.
- **Notifications**: `await ctx.notify.send({ title, body, level: "warn" })`, routed through configured channels and quiet-hour rules.

### Dry-Run Side-Effect Contract

| API | Dry-Run Behavior |
| --- | --- |
| Physical actions on `ctx.device.*` / `ctx.screen.*` | Skipped without touching the device |
| `ctx.screen.read` / `find` / `waitFor`, `ctx.store.get` / `list` | Executes normally against live state |
| `ctx.store.set` / `delete` | Writes to an in-memory overlay discarded after the run (**not persisted**); subsequent reads in the same run see written values (including TTL) |
| `ctx.notify.send` | Suppressed and logged as a dry-run notice |
| `ctx.http.fetch` / `getJson` / `postJson` | Executed live; keep dry-run requests read-only |

If `manifest.json` defines a boolean `params.dryRun` field and the caller did not pass an explicit value, platform dry-runs automatically default it to `true`.

## 7. Controlled Outbound HTTP (`ctx.http`)

Global `fetch` is disabled inside the L2 sandbox. Declare `"http.outbound"` in `manifest.json` `permissions` and call the audited host gateway:

```ts
// JSON helper: sets JSON headers, asserts 2xx, and parses JSON
const data = await ctx.http.postJson<{ ok: boolean }>(
  "https://api.example.com/status",
  { deviceId: (await ctx.device.info()).deviceId, runId: ctx.run.runId },
  { timeoutMs: 8000 },
);
ctx.log.info("API response", data);

// Low-level fetch for custom status codes or non-JSON bodies
const res = await ctx.http.fetch("https://api.example.com/raw", {
  timeoutMs: 8000, // Max 30_000 ms, response cap 2 MiB, http/https only
});
```

Guardrails:
- `getJson` / `postJson` throw on non-2xx or invalid JSON; `fetch` returns `{ status, ok, headers, text }`.
- Only `http` and `https` are allowed; loopback, private, link-local, and cloud metadata addresses are blocked (and re-verified on every redirect hop).
- Default timeout is 10s (max 30s); responses exceeding 2 MiB throw `RESPONSE_TOO_LARGE`.
