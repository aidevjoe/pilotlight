# Script Development & Distribution

**English** | [简体中文](script-development.zh-CN.md)

Pilotlight stays generic and business-agnostic; all task-specific automations are authored with `@pilot/script-sdk` and executed inside an **L2 isolated subprocess sandbox**.

## Three Development Workflows

| Workflow | Best For | Key Steps |
| --- | --- | --- |
| **1. In-Browser Code Editor** | Quick device or headless scripts and interactive debugging | **Scripts → My Scripts → New Script** (SDK `ctx.*` & JSON Schema autocomplete, real-time lint & one-click Quick Fix, folding, multi-cursor, split-pane live snippet eval) → Save & Dry-Run → export ZIP anytime |
| **2. Standalone Script Repo (`@pilotlight-dev/script-toolchain`)** | Multi-entry suites, Git version control, team workflows | `npx @pilotlight-dev/script-toolchain init my-scripts` → `npm run build` (`dist/index.json` + `.zip`) → add local folder source in Marketplace |
| **3. Public / Private Marketplace Source** | Sharing or syncing scripts across hosts | Push a `v*` tag to run `pilot-scripts build --flat` and attach to GitHub Release → paste the GitHub repo URL in Marketplace for one-click install/upgrade with SHA-256 verification |

## Minimal Script Example

```ts
import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    const size = await ctx.device.size();
    const app = await ctx.device.currentApp();
    ctx.log.info("Current device info", { size, app });

    // Locate a UI/OCR node containing target text and tap it
    const hit = await ctx.screen.find({ textContains: "Settings" });
    if (hit) {
      await ctx.device.click(hit.center.x, hit.center.y);
      return { status: "done", summary: `Tapped Settings (${app} ${size.width}x${size.height})` };
    }

    return { status: "skipped", summary: "Settings entry not found" };
  },
});
```

## Permission Model (Least Privilege)

Every script must declare required capabilities in `manifest.json`. Undeclared calls are rejected by `CapabilityGateway` (see [`tooling/docs/MANIFEST.md`](../tooling/docs/MANIFEST.md) for the authoritative spec and risk tiers):

- `device.read`: Read screen dimensions, foreground app, screenshots, and UI tree
- `device.input`: Tap, swipe, press keys, input text, and start/stop apps
- `device.shell`: Execute controlled device shell commands (high risk)
- `ocr.read`: Run OCR text and coordinate recognition
- `kv.rw`: Read/write script-scoped persistent KV storage (automatically isolated in memory during dry-run)
- `env.read`: Read enabled credentials/environment variables via `ctx.env.get` / `ctx.env.list` (high risk; **least-privilege allowlist required**: must declare `accountEnv` or `allowedEnv` in `manifest.json`, and undeclared env names are blocked by `CapabilityGateway`; values are automatically redacted from logs)
- `env.status`: Report credential validity status (`active` / `expired` / `invalid`) back to the Env Center via `ctx.env.markCurrent` / `ctx.env.markStatus` (restricted to the same `accountEnv` / `allowedEnv` allowlist)
- `env.write`: Controlled write-back of refreshed credentials via `ctx.env.set` / `ctx.env.setCurrent` (high risk; restricted to the same `accountEnv` / `allowedEnv` allowlist, automatically resets status to `active`, immediately redacts written values from logs, and stays in memory during dry-run)
- `notify.send`: Send alerts/summaries through configured notification channels and quiet-hour rules, or request interactive user approvals and dynamic form inputs via `ctx.interact.waitForApproval` / `ctx.interact.requestApproval`
- `ai.invoke`: Invoke host-configured BYOK OpenAI-compatible AI providers via `ctx.ai.ask`, `ctx.ai.vision`, and `ctx.ai.locate` (`ctx.ai.capabilities()` requires no permission; bounded by per-run call quota and automatic `ctx.env` secret redaction)
- `ssh.exec`: Execute controlled non-interactive remote commands via `ctx.ssh.exec(target, command, options?)` against named SSH host profiles configured in **Settings → SSH Hosts** (high risk; enforces script allowlist, SHA-256 host key fingerprint pinning with TOFU auto-pin on first connection, automatic credential redaction, and full command audit logging)
- `http.outbound`: Make controlled outbound HTTP requests with DNS pinning and SSRF blocking, including `198.18.0.0/15` proxy Fake-IP ranges by default (high risk; in trusted local proxy TUN environments, enable **Allow Proxy Fake-IP (198.18.0.0/15)** under **Settings → Runtime & Data → Script Gateway**)

## Headless (No-Device) Mode

For protocol, webhook, or monitoring tasks that only rely on HTTP (`ctx.http`), environment credentials (`ctx.env`), local crypto (`ctx.crypto`), KV storage, or notifications, declare `"platforms": ["headless"]` in `manifest.json` to run and schedule directly in the L2 sandbox without binding any physical device:

```ts
import { defineHeadlessScript } from "@pilot/script-sdk";

export default defineHeadlessScript<{ envName?: string }>({
  async run(ctx) {
    const accounts = await ctx.env.list(ctx.params.envName || "API_TOKEN");
    const requestId = ctx.crypto.randomUUID();
    ctx.log.info("Headless run started", {
      targetKind: ctx.run.targetKind,
      targetId: ctx.run.targetId,
      accountCount: accounts.length,
      requestId,
    });
    return { status: "done", summary: `Checked ${accounts.length} credential(s)` };
  },
});
```

- Calling `ctx.device.*` or `ctx.screen.*` during a headless run throws `UNSUPPORTED_IN_HEADLESS`.
- **Automatic Multi-Account (`manifest.accountEnv`)**: Declare `"accountEnv": "MY_APP_COOKIE"` in `manifest.json` (automatically included in `allowedEnv`). Scripts write simple single-account code using `await ctx.env.get("MY_APP_COOKIE")`, `await ctx.env.markCurrent("expired", reason)`, and `ctx.run.account`; Pilotlight automatically runs every enabled account in isolated `ctx.store` namespaces across manual runs, schedules, webhooks, and MCP, groups runs into collapsible batches in History with one-click failed-account retry, and sends a single consolidated notification.
- **HTTP Sessions, TLS/HTTP2 Impersonation & Local Crypto**: Use `ctx.http.createSession()` for automatic in-memory `CookieJar` management, default headers, and exponential-backoff retries (`http.outbound`). For endpoints guarded by TLS/HTTP2 fingerprinting (JA3/JA4 / Akamai / Cloudflare), pass `impersonate: "chrome" | "firefox" | "okhttp" | "ios18"` on a session or single request (pass `impersonate: false` on a request to fall back to the native Node stack, and avoid overriding conflicting `User-Agent` / `Sec-CH-UA` headers; note that while every redirect hop still enforces host SSRF validation, the Rust impersonation client resolves DNS internally and cannot enforce TCP-level DNS pinning). Call `ctx.crypto` (`md5`, `sha1`, `sha256`, `sha512`, `hmac`, `aesEncrypt`/`aesDecrypt`, `rsaEncrypt`, `randomUUID`, `randomBytes`) with zero extra permissions.
- **Import from HAR / cURL**: Click **Import HAR / cURL** in **Scripts → My Scripts** (or call the read-only MCP tool `pilot_import_http_script`) to convert browser DevTools cURL snippets (Bash/POSIX & Windows cmd) or `.har` captures (up to 10 MB) into a `defineHeadlessScript` draft. Noise requests (static assets, `OPTIONS`, analytics) are automatically filtered, HAR response bodies are never returned or logged, Cookies are injected via `createSession({ cookies })` / `session.setCookie(...)` instead of `headers.Cookie`, `impersonate` is suggested from `User-Agent`, recognized request-header credentials can optionally be saved to the Env Center via a one-time server-side session without exposing their plaintext to the browser, and potential secrets in query parameters or request bodies emit warnings for manual review.
- **Cross-Modal Recovery**: When a headless script detects an expired session or login wall, return `{ status: "blocked", recovery: { scriptId: "..." } }` and enable **Cross-Modal Recovery** on the schedule so Pilotlight automatically runs a physical-device recovery script with the active account context (up to 3 attempts); the recovery script can persist refreshed credentials via `ctx.env.setCurrent(freshValue)` (`env.write`) and Pilotlight retries the headless step automatically.
- **Credential Auto-Sync (CookieCloud Push/Pull & OpenAPI)**: Under **Env Vars → CookieCloud Sync**, Pilotlight supports both **Push mode** (built-in one-way [CookieCloud](https://github.com/easychen/CookieCloud) receiver at `/api/cookiecloud/<key>/update`, `/get` disabled, LAN CORS/PNA + gzip) and **Pull mode** (subscribe to an existing CookieCloud server with scheduled polling, instant key fetch, and automatic on-demand pull when a script marks an env var `expired`—coexisting with other tools without changing browser extension settings). Both modes decrypt strictly in memory (`legacy` and `aes-128-cbc-fixed`), apply single- or multi-domain Cookie/`localStorage` rules (with all-keys guard and key-name-only capture), reset `expired`/`invalid` back to `active`, and can optionally auto-trigger a headless retry script (prefer `on_recovery` mode or whitelist only stable auth keys—avoiding volatile fields such as `expire_in` or timestamps—to prevent unintended re-runs under `on_change`). External tools can also call `PUT /api/open/env/upsert` with a Bearer API token.
- **Interactive Approvals & Dynamic Forms (`ctx.interact`)**: Scripts with `notify.send` can ask for human decisions or structured inputs from both device and headless runs (up to 3 approvals per run). Use `ctx.interact.waitForApproval({ title, body, actions, fields?, timeoutMs })` to pause the current run until the user clicks a Web Push action button or submits on `/#/approvals`, or `ctx.interact.requestApproval({ title, body, actions, fields?, payload?, ttlMs })` to exit immediately and handle the approved decision in `onApproval(ctx, approval)` (set `callback: true` to call back the originating script and target with `{ approvalId, action, values, payload, resolvedBy, sourceRunId }` without polluting `ctx.params`, or use `runScript` to trigger another script or override `entryId`). Supports 7 field types (`text`, `textarea`, `number`, `select`, `multiselect`, `boolean`, `password` with full-chain redaction), and approval notifications bypass quiet hours and custom rules so prompts are never silently dropped.
- **Structured Output & Artifacts (`ctx.run`)**: Call `ctx.run.setOutput({ signedIn: true, pointsDelta: 50, balance: 1280 })` (or return `{ data }` / `{ output }`, auto-redacted, 64 KB max) and `await ctx.run.saveArtifact("result.png", bytesOrText, "image/png")` (5 MB/file, 10 files/run, auto-pruned with history retention). Structured outputs render as KV cards in History, dynamic comparison tables with numeric totals in multi-account batches, can be referenced via `{{output.balance}}` in notification rule templates, and are returned directly to external callers when using **Webhook sync return** (`standard` / `output` / `template` modes; see [`deployment.md`](deployment.md)).
- **Built-in Starters & CLI**: Install `headless-protocol-starter` or `headless-health-monitor` from **Scripts → Developer Tools**, or use the toolchain/CLI directly: `npm run new -- alice.api-patrol --headless`, `npm run dev:run -- scripts/api-patrol --headless`, `npm run dev:push -- scripts/api-patrol --headless --dry-run`, and `npm run cli -- run --headless --script <id>`.

## Debugging & Releasing

Script repositories created with `npx @pilotlight-dev/script-toolchain init` work completely offline for mock runs (`npm run dev:run`, including `--headless`) and packaging (`npm run check`). When connecting to a running Pilotlight server for live device inspection (`npm run dev:inspect`), hot-push dry runs (`npm run dev:push -- --device <id>` or `--headless`), or SDK type sync (`npm run sync:sdk`):

- Copy `.env.example` to `.env.local` (ignored by Git) in your script repository root and configure:
  - `PILOT_URL`: Pilotlight control plane URL (defaults to `http://127.0.0.1:8765` if unset)
  - `PILOT_TOKEN`: Bearer API token created under **Settings → Security → API Access Tokens** (optional when auth is disabled)
- CLI flags (`--url`, `--token`) and exported shell variables always take precedence over `.env.local`.
- To publish a new version to GitHub Releases, run `npm run release -- scripts/<id> patch --push` (or `npm run release -- --check` to verify changed scripts bumped their `manifest.json` version).
- **Host Version Compatibility**: When a script relies on newly added SDK capabilities or permissions, declare `"minPilotVersion": "<x.y.z>"` in `manifest.json`. Older Pilotlight hosts reject incompatible ZIP packages before bundling with a clear `INCOMPATIBLE_PILOT_VERSION` error, while marketplace sources can include historical `compatReleases` (via optional `compat-releases.json`) so older hosts automatically install the highest compatible release instead. For optional progressive enhancement, inspect `ctx.run.pilotVersion` or feature-detect methods (`typeof ctx.xxx === "function"`).

## About the `tooling/` Directory

The `tooling/` directory in this repository is published to npm as [`@pilotlight-dev/script-toolchain`](../tooling/README.md). It provides the project scaffold (`tooling/template`), bundled SDK types (`tooling/sdk-types`), local runner, and marketplace packager. Keeping it in the main repository allows `npm run check:sync` to enforce strict alignment between SDK types, docs, and templates on every change.

For CLI usage, see [`tooling/README.md`](../tooling/README.md) ([简体中文](../tooling/README.zh-CN.md)). For the complete SDK reference, see [`tooling/docs/SDK_GUIDE.md`](../tooling/docs/SDK_GUIDE.md).
