# `@pilot/script-sdk` Developer Guide

**English** | [简体中文](SDK_GUIDE.zh-CN.md)

Pilotlight scripts run inside an isolated Node.js `--permission` subprocess sandbox. All device control, screen reading, HTTP, env credentials, crypto, KV storage, structured logging, and notifications go through the typed `ctx` injected by `defineScript` (dual-mode), `defineDeviceScript` (device-only), or `defineHeadlessScript` (headless-only, omitting `device`, `screen`, and `waitForHuman` at compile time).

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
- **Screen evidence in logs**: Every read stores the latest frame once in a deduplicated frame table (both `nodes[]` and `unpositionedText[]`, without storing screenshots), linked from log entries via `frameSeq`. Inspect via `pilot-dev.mjs logs <runId> --evidence` or expand on demand in the console.
- **`minScore` & `region`**: `ctx.screen.read({ source: "full", minScore: 0.25, region: [0, 0.5, 1, 1] })` filters by minimum OCR confidence and a `0..1` normalized bounding region so identical labels in headers/footers are ignored.
- **High-level matchers & waits**:
  - `ctx.screen.find(matcher, opts?)` / `findAll(matcher, opts?)` / `click(matcher, opts?)`: Match by `text` (string or RegExp), `textContains`, `resourceId`, `className`, `contentDesc`, `clickable`, or `region`.
  - `ctx.screen.waitFor(matcher, opts?)` / `waitAndClick(matcher, opts?)` / `waitGone(matcher, opts?)`: Wait for elements to appear, tap immediately on match, or wait for overlays/loaders to disappear.
  - `ctx.screen.waitAny({ a: matcherA, b: matcherB }, opts?)`: Race multiple matchers and return `{ key, node }` for the first match.
  - `ctx.screen.scrollUntil(matcher, { direction?: "down", maxSwipes?: 5, distance?: 0.5, settleMs?: 400, source?, region? })`: Scroll incrementally until the target appears.
- **Visual icon matching (textless icons & translucent buttons)**:
  - `ctx.screen.findImage(template, opts?)` / `findAllImages` / `waitImage`: Multi-scale template matching using package-relative paths (e.g., `"assets/close.png"`) or `Uint8Array`. Transparent PNGs automatically use `mask` mode; use `mode: "edge"` for gradient-based matching without cutouts.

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

Logs use orthogonal `level` (`debug`/`info`/`warn`/`error`) and `kind` (`log`/`action`/`decision`/`step`/`console`/`lifecycle`) fields so the web console renders a clear step timeline:

- `ctx.log.decide(decision, reason?, meta?)`: Record decisions and optional rationale.
- `ctx.log.act(action, reason?, meta?)`: Record device actions, optional rationale, and target context.
- `ctx.log.step(title, fn, meta?)`: Wrap nestable phases with automatic start/completion timing, error logging, and `step` path context.
- `ctx.log.child(bindings)`: Create a child logger that attaches default metadata bindings.
- `ctx.log.redact(secret)`: Register a runtime secret to mask as `***` in subsequent logs.
- `ctx.log.info / warn / error / debug`: General progress and diagnostics (`console.{debug,log,info,warn,error}` are bridged automatically).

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
- **Run metadata, structured output & artifacts**: `ctx.run` exposes `{ runId, entryId?, dryRun, targetKind, targetId, startedAt, pilotVersion, account? }`, plus `ctx.run.setOutput(data)` (64 KB max, auto-redacted; displayed in History cards, multi-account batch tables, and `{{output.xxx}}` notification templates) and `await ctx.run.saveArtifact(name, bytesOrText, mimeType?)` (5 MB/file, 10 files/run, auto-pruned with history retention). Check `ctx.run.targetKind === "headless"` to distinguish no-device runs from device runs, and inspect `ctx.run.pilotVersion` (or feature-detect optional methods) when supporting multiple host versions alongside `manifest.minPilotVersion`.
- **Isolated KV store (with TTL & prefix listing)**: `await ctx.store.get(k)` / `set(k, v, { ttlSec? })` / `delete(k)` / `list(prefix?)`, scoped per `scriptId`.
- **Notifications & interactive approvals / forms**: `await ctx.notify.send({ title, body, level: "warn", actionUrl? })` routes through configured channels and quiet-hour rules; optional `actionUrl` sets the click-through target (`/#/...`, `#/...`, or `https?://...` up to 2048 chars), defaulting to the current run detail page when omitted. For human-in-the-loop decisions and structured inputs (available in both device and headless runs, requires `"notify.send"`), use `await ctx.interact.waitForApproval({ title, body, fields?, actions, timeoutMs? })` (blocking wait returning `{ action, values }`) or `await ctx.interact.requestApproval({ title, body, fields?, payload?, actions, ttlMs? })` (fire-and-forget; set `callback: true` on an action to invoke `onApproval(ctx, approval)` on the originating script and target with `{ approvalId, action, values, payload, resolvedBy, sourceRunId }` without polluting `ctx.params`, or use `runScript` to trigger another script or override `entryId`). `fields` supports `text`, `password`, `textarea`, `number`, `boolean`, `select`, and `multiselect`, with `password` values automatically masked and redacted across logs and storage; actions support `confirm?` and `skipValidation?`. Approval notifications bypass quiet hours and rule filters.

### Dry-Run Side-Effect Contract

| API | Dry-Run Behavior |
| --- | --- |
| Physical actions on `ctx.device.*` / `ctx.screen.*` | Skipped without touching the device |
| `ctx.screen.read` / `find` / `waitFor`, `ctx.store.get` / `list` | Executes normally against live state |
| `ctx.store.set` / `delete` | Writes to an in-memory overlay discarded after the run (**not persisted**); subsequent reads in the same run see written values (including TTL) |
| `ctx.env.set` / `setCurrent` | Writes to an in-memory overlay discarded after the run (**not persisted**); subsequent `ctx.env.get` / `list` in the same run see the overlaid value |
| `ctx.notify.send` | Suppressed and logged as a dry-run notice |
| `ctx.interact.waitForApproval` / `requestApproval` | Suppressed and logged; `waitForApproval` resolves immediately with the first action and field defaults (`resolvedBy: "dry-run"`), `requestApproval` returns a mock receipt without persisting |
| `ctx.http.fetch` / `getJson` / `postJson` | Executed live; keep dry-run requests read-only |

If `manifest.json` defines a boolean `params.dryRun` field and the caller did not pass an explicit value, platform dry-runs automatically default it to `true`.

## 7. Controlled Outbound HTTP, Env Credentials & Crypto (`ctx.http` / `ctx.env` / `ctx.crypto`)

Global `fetch` is disabled inside the L2 sandbox. Declare `"http.outbound"` in `manifest.json` `permissions` and call the audited host gateway:

```ts
// CookieJar session + retries + JSON helpers (optional per-session/per-request proxy)
const session = ctx.http.createSession({ baseUrl: "https://api.example.com" });
const data = await session.postJson<{ ok: boolean }>(
  "/status",
  { runId: ctx.run.runId, targetKind: ctx.run.targetKind, targetId: ctx.run.targetId },
  { timeoutMs: 8000, retries: 1 },
);
ctx.log.info("API response", data);

// Low-level fetch for custom status codes or non-JSON bodies
const res = await ctx.http.fetch("https://api.example.com/raw", {
  timeoutMs: 8000, // Default 30_000 ms, default cap 60_000 ms (configurable up to 300_000 ms), response cap 2 MiB, http/https only
});
```

Guardrails:
- `getJson` / `postJson` throw on non-2xx or invalid JSON; `fetch` returns `{ status, ok, headers, text }`.
- Only `http` and `https` are allowed; loopback, private, link-local, and cloud metadata addresses are blocked (and re-verified on every redirect hop).
- **TLS / HTTP2 Fingerprint Impersonation (`impersonate`)**: Pass `impersonate: "chrome" | "firefox" | "okhttp" | "ios18"` on `createSession()` or per-request options to emulate real browser/client TLS (JA3/JA4) and HTTP/2 fingerprints (disabled by default; pass `impersonate: false` on a single request to fall back to the native Node stack). Avoid manually setting conflicting `User-Agent` or `Sec-CH-UA*` headers when enabled. Every redirect hop is still validated against SSRF rules before dispatch, though the underlying Rust transport resolves DNS internally and does not enforce strict TCP-level DNS pinning.
- Default timeout is 30s; the per-request ceiling defaults to 60s and can be adjusted up to 300s under **Settings → Runtime & Data → Script Gateway Quotas** (out-of-range values are clamped with a `warn` log). Responses exceeding 2 MiB throw `RESPONSE_TOO_LARGE`.

- **Environment variables, least-privilege allowlist, controlled write-back & automatic multi-account (`ctx.env`)**: Scripts declaring `"env.read"`, `"env.status"`, or `"env.write"` must declare `"accountEnv"` or `"allowedEnv"` in `manifest.json`; undeclared env names are blocked by `CapabilityGateway` (both read and written values are automatically redacted in logs). When `"accountEnv": "MY_COOKIE"` is declared, scripts write single-account code using `await ctx.env.get("MY_COOKIE")`, `await ctx.env.markCurrent("expired", "...")`, and `ctx.run.account`—Pilotlight automatically runs each enabled account in isolated `ctx.store` namespaces across manual runs, schedules, webhooks, and MCP. Scripts with `"env.write"` can call `await ctx.env.set(name, freshValue, options?)` or `await ctx.env.setCurrent(freshValue)` to persist refreshed credentials and reset status to `"active"`.
- **Zero-permission local crypto (`ctx.crypto`)**: Built-in `md5`, `sha1`, `sha256`, `sha512`, `hmac`, `aesEncrypt`, `aesDecrypt`, `rsaEncrypt`, `randomUUID`, and `randomBytes` run locally in the sandbox without extra permissions.

## 8. Headless (No-Device) Mode

When a script relies only on HTTP protocols, environment credentials, crypto, KV storage, or notifications, declare `"platforms": ["headless"]` in `manifest.json` and define the entry with `defineHeadlessScript` to run, schedule, or patrol independently without binding any physical Android/iOS device:

- **Compile-time & runtime device guards**: `defineHeadlessScript` removes `ctx.device`, `ctx.screen`, and `ctx.waitForHuman` from the TypeScript context type, and calling `ctx.device.*` or `ctx.screen.*` during a headless run throws `UNSUPPORTED_IN_HEADLESS`. Running `npm run dev:run -- scripts/<dir> --headless` enforces the same guard locally so accidental device calls are caught early.
- **Cross-modal device recovery**: When a headless script returns `status: "blocked"` due to expired credentials, attach `recovery: { scriptId, entryId?, deviceId?, retryAfterRecovery: true }` so Pilotlight launches the physical-device login refresh script with the active `account` context; the recovery script writes back the refreshed credential via `await ctx.env.setCurrent(freshValue)` (with `"env.write"` permission), resets status to `"active"`, and the headless task retries automatically.

## 9. Managed AI Capabilities (`ctx.ai`)

Declare `"ai.invoke"` in `manifest.json` `permissions` to invoke OpenAI-compatible text and vision models configured by the user under **Settings → AI Models** (BYOK — API keys stay on the host and never enter the script sandbox; managed `ctx.env` secrets are automatically redacted from outbound prompts):

```ts
const caps = await ctx.ai.capabilities(); // No permission required
if (caps.text) {
  const res = await ctx.ai.ask<{ action: string }>(
    "Classify this status message and return JSON",
    { json: true, tier: "fast", reasoning: "off" },
  );
  ctx.log.info("AI decision", { model: res.model, json: res.json });
}

if (caps.vision) {
  // Automatically captures a device screenshot when image is omitted
  const loc = await ctx.ai.locate("Close button in top-right corner", { minConfidence: 0.7 });
  if (loc.found && loc.x !== undefined && loc.y !== undefined) {
    await ctx.device.click(loc.x, loc.y);
  }
}
```

- `ctx.ai.capabilities()`: Permission-free check returning `{ text, vision, remainingCalls, maxCallsPerRun, tiers }` so scripts can degrade gracefully when no provider or vision model is configured.
- `ctx.ai.ask(prompt, opts?)`: Text generation with optional `system`, `json`, `jsonSchema`, `tier` (`"fast" | "balanced" | "strong"`), `reasoning` (`"off" | "low" | "medium" | "high"`), `temperature`, `maxTokens`, and `timeoutMs`.
- `ctx.ai.vision(prompt, opts?)`: Multimodal image analysis; accepts `image` (`Uint8Array`) or auto-captures a screenshot (requires `device.read`).
- `ctx.ai.locate(target, opts?)`: Visual UI coordinate localization returning pixel coordinates `(x, y)`, `0..1000` normalized coordinates `(normalizedX, normalizedY)`, and `confidence`.
- Guardrails: Bounded by per-run call quota (default 15, configurable 1–200 in **Settings → AI Models**), 32 KB prompt limit, 5 MB image limit, and automatic failover across configured models.

## 10. Controlled Remote SSH Exec (`ctx.ssh`)

Declare `"ssh.exec"` in `manifest.json` `permissions` to execute single non-interactive commands on named servers configured under **Settings → SSH Hosts** (pass the profile name via `ctx.params` to keep scripts reusable):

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

- `target` must strictly match a managed profile `name` (never a raw IP, hostname, or profile ID); private keys and passwords remain on the host and are automatically redacted from logs and audit records. When `hostKeyFingerprint` is left blank, the first successful connection automatically pins it (TOFU) and records an audit entry.
- Supports optional `cwd` (POSIX single-quote escaped), `env`, `timeoutMs` (clamped to profile and script timeouts), and `maxOutputBytes` (default 64 KiB, max 512 KiB).
- In dry-run mode, no SSH connection is opened and a simulated `SshExecResult` (`dryRun: true`) is returned.
