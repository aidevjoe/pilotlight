<div align="center">
  <img src="apps/web/public/logo.svg" alt="Pilotlight Logo" width="124" height="124" />
  <h1>Pilotlight</h1>
  <p>
    <strong>English</strong> | <a href="README.zh-CN.md">简体中文</a>
  </p>
  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License" /></a>
    <a href=".nvmrc"><img src="https://img.shields.io/badge/node-%3E%3D24.0.0-brightgreen.svg" alt="Node.js" /></a>
    <a href="tsconfig.base.json"><img src="https://img.shields.io/badge/TypeScript-5.8-3178C6.svg" alt="TypeScript" /></a>
    <a href="https://github.com/aidevjoe/pilotlight/actions/workflows/ci.yml"><img src="https://github.com/aidevjoe/pilotlight/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  </p>
</div>

**Pilotlight** is a self-hosted **multi-device (Android + iOS) and Headless (no-device)** automation console and script orchestration platform. Manage real phones from your browser, control screens in real time, run device-free HTTP/protocol tasks, manage multi-account credentials, and orchestrate TypeScript/JavaScript automation scripts inside a built-in sandbox.

Whether you are automating daily multi-device workflows, running mobile UI regression checks, or hosting lightweight scheduled API/protocol patrols on a NAS or server without any phone attached, Pilotlight brings everything together in a single web console.


## Screenshots

<p align="center">
  <img src="apps/web/docs/screenshots/desktop-dark.png" alt="Pilotlight Overview Dark" width="48%" />
  <img src="apps/web/docs/screenshots/desktop-light.png" alt="Pilotlight Overview Light" width="48%" />
</p>
<p align="center">
  <img src="apps/web/docs/screenshots/workbench-dark.png" alt="Pilotlight Device Workbench Dark" width="48%" />
  <img src="apps/web/docs/screenshots/workbench-light.png" alt="Pilotlight Device Workbench Light" width="48%" />
</p>

## What You Can Do

### Multi-Device Management & Live Screen Control
- **Unified Android & iOS Access**: Connect devices over USB or LAN wireless protocols with automatic discovery (ADB + iOS Swipt mDNS) and health checks.
- **Direct Browser Control**: Stream low-latency live screens in the desktop or mobile PWA console and interact with taps, swipes, text input, and system keys.
- **Live Screen Inspector**: Inspect the foreground app, UI hierarchy, and OCR text coordinates in real time to author and debug scripts faster.
- **Unattended Device Reliability**: Built-in stale-screen `watchdog` (warn or auto-stop), Android Scrcpy screen-off control / auto-unlock / power-off-on-close (`screenGuard`, `autoUnlock`, `turnScreenOffOnConnect`, `powerOffOnClose`), iOS auto-unlock & lock-after-run, and `HumanLike` randomized gestures & delays (`ctx.sleepRandom`).

### Script Orchestration, Headless Mode & Multi-Device Concurrency
- **Device & Headless (No-Device) Execution**: Run scripts across physical Android/iOS devices or declare `"platforms": ["headless"]` to execute HTTP, API, and patrol scripts directly in the L2 sandbox without attaching any phone.
- **Single Runs, Batch Queues & Parallel Dispatch**: Trigger individual scripts or drag-and-drop ordered/randomized batch queues across multiple targets concurrently, with automatic queueing, cancel/stop, and JSON-schema parameter forms.
- **Zero-Boilerplate Multi-Account Fan-Out (`accountEnv`)**: Store multi-account tokens, cookies, and secrets with drag-and-drop ordering, health tracking (`active` / `expired` / `invalid`), and automatic log redaction via `ctx.env`. Declaring `accountEnv` in `manifest.json` automatically fans runs out across all enabled accounts with staggered concurrency, per-account isolation (`ctx.run.account`, `ctx.env.markCurrent`, `ctx.env.setCurrent`), batch summary tables, and one-click failed-account retry.
- **Platform-Wide Dry-Run Sandbox (`ctx.run.dryRun`)**: Test script logic safely with an in-memory overlay for `ctx.store` and `ctx.env.set` (reads see writes within the run, nothing is persisted to disk) while skipping SSH and external side effects.
- **Built-in CookieCloud Credential Sync (Push + Pull Dual Mode)**: Either use Pilotlight as a one-way [CookieCloud](https://github.com/easychen/CookieCloud) receiver (`/get` disabled, LAN/HTTPS direct push, no extra relay server) or subscribe to your existing CookieCloud server (coexisting seamlessly with other tools via scheduled + expiry-triggered pull); both modes decrypt strictly in memory without persisting raw cookie dumps, support multi-domain rules and zero-value key capture, auto-recover `expired` credentials, and optionally re-trigger headless scripts.

### AI-Native Development & Human-in-the-Loop
- **Built-In MCP Server (39 Tools) & Official Agent Skill**: Exposes 39 `pilot_*` MCP tools (HTTP endpoint plus `apps/cli` stdio bridge) alongside the bundled `pilotlight-script-dev` Agent Skill so Claude Code, Cursor, or Codex can inspect live screens, author/eval/save/rollback scripts, manage schedules and env vars, and pull failure snapshots end-to-end.
- **Live Human Takeover (`ctx.waitForHuman`)**: Pause device scripts automatically on CAPTCHAs, sliders, logins, or risk-control popups—popping a takeover banner on the live casting page with touch control unlocked and push alerts—then resume in place once handled (also resolvable via MCP).
- **Interactive Approvals, Dynamic Forms & Native PWA Web Push**: Support both synchronous in-run approvals (`ctx.interact.waitForApproval`, suspending with up to 5 action buttons and optional dynamic form fields without consuming script timeout) and asynchronous approvals (`ctx.interact.requestApproval`, up to 7-day TTL without holding a worker slot, invoking the originating script's `onApproval(ctx, approval)` lifecycle hook via `callback: true` with persisted `payload` and submitted `values` without polluting `ctx.params`, or dispatching another script via `runScript`), supporting 7 field types (`text`, `textarea`, `number`, `select`, `multiselect`, `boolean`, `password` with full-chain automatic redaction), backed by a dedicated **Approvals** page and native browser/PWA Web Push (VAPID).

### Flexible Schedules, Cooldown Patrols & Cross-Modal Recovery
- **Window, Interval & Cron Scheduling**: Trigger device or headless scripts on randomized daily/weekly/monthly time windows, fixed intervals (`1..10080` min), or standard 5/6-field Cron expressions (including `@hourly`/`@daily`/`@weekly`/`@monthly` macros).
- **Cross-Modal Recovery**: When a headless script returns `status: "blocked"` (such as an expired session), automatically dispatch a physical-device recovery script and retry the headless step once credentials are refreshed.
- **Background Cooldown Patrols**: Opt devices or headless scripts into background cooldown patrols so eligible tasks run automatically when ready.

### Built-In Script Workbench & Marketplace
- **Multi-Source Marketplace**: Subscribe to local folders, remote HTTPS `index.json` registries, or GitHub Releases for one-click install and upgrades, or upload ZIP packages directly.
- **Upgraded In-Browser Code Editor**: Author multi-file TypeScript/JavaScript scripts with `@pilot/script-sdk` (`ctx.*`) & JSON Schema autocomplete, real-time syntax/sandbox/permission lint with one-click Quick Fix, code folding, multi-cursor editing, split-pane live snippet debugging (device or headless), 6 starter templates, and ZIP export.
- **HAR / cURL to Headless Script Importer**: Paste browser DevTools cURL snippets (Bash or Windows cmd) or upload `.har` captures (up to 10 MB) to filter noise, extract recognized header credentials as `ctx.env` references (with optional one-time server-side save), infer TLS `impersonate` profiles, and open an editable `defineHeadlessScript` draft in one click (also exposed via the read-only MCP tool `pilot_import_http_script`).
- **Multi-Entry Packages (`entries[]`) & Version Guard**: Expose multiple independently togglable, schedulable sub-tasks (with per-entry params, platforms, and env allowlists) from one script package, with `minPilotVersion` host-compatibility checks.
- **Version History & Rollback**: Automatically retains recent installed versions with timestamps and SHA-256 hashes for one-click rollback or cleanup.

### Screen Recognition, HTTP/Crypto SDK & Monitoring
- **UI Tree + Offline OCR + Template Matching**: Locate elements by text, node attributes, or template images instead of fragile hardcoded coordinates across different screen sizes.
- **Managed AI Model Pool (BYOK) & `ctx.ai`**: Configure OpenAI-compatible providers (OpenAI, DeepSeek, Qwen, OpenRouter, local Ollama, etc.) with multi-model management, drag-and-drop text/vision routing order, automatic failover, token usage tracking, and per-run call quotas; scripts call `ctx.ai.ask`, `ctx.ai.vision`, and `ctx.ai.locate` with automatic secret redaction and zero key exposure.
- **Built-In HTTP Sessions, TLS Impersonation & Local Crypto**: Use `ctx.http` (`getJson`, `postJson`, `postForm`, `postMultipart`, `createSession` with `CookieJar` & retries, plus opt-in browser/client TLS & HTTP/2 fingerprint `impersonate`) and zero-permission `ctx.crypto` (MD5/SHA/HMAC/AES/RSA/UUID) natively inside the sandbox.
- **Controlled Remote Command Execution (`ctx.ssh`)**: Run non-interactive single commands on servers or NAS hosts with `ctx.ssh.exec(target, command, options)` via the high-risk `ssh.exec` permission. Hosts are preconfigured under **Settings → SSH Hosts** with per-host allowlists and optional SHA-256 host-key pinning; scripts reference a profile by name (never inline hosts or keys), and every command, target, exit code, and duration is audited. Executes on the host side (never inside the L2 sandbox), blocks link-local/cloud-metadata addresses, and supports dry-run.
- **Live Monitor, Structured Outputs, Digest & Screenshot Alerts**: Watch step-by-step decision logs and screen evidence in real time, attach structured JSON outputs (`ctx.run.setOutput`) and artifacts (`ctx.run.saveArtifact`) with multi-account summary tables in History, and push `{{output.xxx}}` templated alerts, quiet-hours buffered digests, scheduled daily output digests, and automatic failure screenshots across Telegram, WeCom, Feishu, DingTalk, Bark, and Webhook.
- **Bidirectional Webhooks, Payload Mapping & Sync Return**: Trigger scripts or schedules over high-entropy secret URLs with `explicit` / `passthrough` / `rules` payload-to-params mapping and optional synchronous waiting (`standard`, raw `output`, or custom `template` responses, including multi-account batch aggregation; see [Deployment & Security](docs/deployment.md#7-external-webhooks-payload-mapping--sync-return)).
- **Full Workspace ZIP Backup & Migration**: Export and restore all settings, devices, schedules, market sources, notification channels/rules, env vars, webhooks, CookieCloud, AI routing, SSH profiles, and installed script packages in a single ZIP archive—with `dryRun` diff preview, `merge` / `skip-existing` strategies, and atomic single-transaction restore.

## Quick Start

### Docker One-Liner (Recommended)

```bash
# Full image (Android / iOS devices + Headless scripts)
docker run -d --name pilotlight --restart unless-stopped \
  -p 8765:8765 \
  -e TZ=UTC \
  -v pilotlight_data:/data/runtime \
  ghcr.io/aidevjoe/pilotlight:latest

# Lightweight Headless-only image (no adb, sharp, or Android assets; sets PILOT_MODE=headless)
docker run -d --name pilotlight --restart unless-stopped \
  -p 8765:8765 \
  -e TZ=UTC \
  -v pilotlight_data:/data/runtime \
  ghcr.io/aidevjoe/pilotlight:headless
```

> Set `-e TZ=<your-timezone>` (e.g., `Asia/Shanghai` or `America/New_York`) so schedules and quiet hours match your local clock. **Running Headless-only scripts requires no physical phone, USB passthrough, or `--network host`**—use the `:headless` image (or set `-e PILOT_MODE=headless`) for a minimal footprint and a streamlined console without device/casting menus. On Linux hosts connecting to LAN wireless ADB or Swipt iOS devices, replace `-p 8765:8765` with `--network host`. Note that accessing the console over plain `http://<LAN-IP>:8765` falls back from WebCodecs Scrcpy streaming to screenshot polling because browsers restrict `VideoDecoder` to secure contexts (`https://` or `localhost`); use Tailscale Serve or Caddy HTTPS for full LAN casting—see [Deployment & Security](docs/deployment.md).

> **Connecting Android phones from Docker:** pair the phone first (Android 11+ wireless debugging), then add it manually by `IP:port` — **Scan** cannot see LAN devices over bridged networking. Follow [Getting Started → Android Devices](docs/getting-started.md#android-devices) (including battery/background settings per phone brand) before running long tasks.

### Local Setup

```bash
# 1. Clone the repository (requires Node.js >= 24)
git clone https://github.com/aidevjoe/pilotlight.git
cd pilotlight

# 2. Install dependencies and build (fast default — ready for Headless & iOS immediately)
npm run setup
# Or, if connecting Android devices, also fetch & verify Android binary assets (u2.jar / scrcpy-server / android-agent.apk):
# npm run setup:android

# 3. Start the server (listens on localhost:8765 by default; add PILOT_MODE=headless for headless-only UI)
npm run server
```

Open `http://localhost:8765` in your browser to complete the first-time admin setup. Runtime data is persisted under `/data/runtime` (or `.runtime/` locally). See [Getting Started](docs/getting-started.md) and [Deployment & Security](docs/deployment.md) for full options.

## Example Script (`@pilot/script-sdk`)

Write one TypeScript script for Android & iOS devices, or target `headless` mode without a phone:

```ts
import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    const btn = await ctx.screen.find({ textContains: "Check In" });
    if (!btn) {
      ctx.log.info("Check-in button not found, skipping");
      return { status: "skipped", summary: "Entry not visible" };
    }

    await ctx.device.click(btn.center.x, btn.center.y);
    ctx.log.info("Clicked check-in button", { bounds: btn.bounds });
    return { status: "done", summary: "Check-in tapped" };
  },
});
```

See [Script Development](docs/script-development.md) for Headless mode (`ctx.env`, `ctx.http.createSession`, `ctx.crypto`, cross-modal recovery), permissions, and the standalone script repo toolchain.

## Technical Highlights & Architecture

- **Unified Device & Headless Runtime**: Controls Android via custom `u2.jar` JSON-RPC 2.0 + Scrcpy 5.0, iOS via [Swipt](https://github.com/swipt-automation/swipt) gRPC-Web + native Vision OCR, and Headless scripts directly inside the L2 sandbox without physical devices.
- **L2 Sandbox & Capability Gateway**: Bundles scripts with `esbuild` and executes them in isolated Node.js `--permission` subprocesses with explicit capability grants (`device.*`, `ocr.read`, `kv.rw`, `env.read`, `env.status`, `env.write`, `http.outbound`, `notify.send`, `ai.invoke`, `ssh.exec`), automatic secret redaction, rate limiting, SSRF-hardened outbound HTTP, and `SIGKILL` termination.
- **Pluggable OCR Backends**: Ships with an offline Android on-device OCR service powered by **ONNX Runtime Android + PP-OCRv6 tiny** (zero GMS / ML Kit dependencies), plus macOS Apple Vision OCR and HTTP adapters for PaddleOCR, RapidOCR, Umi-OCR, and custom OCR APIs.
- **Zero External Database**: Uses Node 24's built-in `node:sqlite` (WAL mode) with single-admin `HttpOnly` Session Cookie + API Bearer Token authentication, CSRF origin checks, brute-force rate limiting, and an append-only security audit log with JSON/CSV export.

<details>
<summary>Expand repository layout</summary>

| Directory / Package | Responsibility |
| --- | --- |
| `packages/contracts` | Zero-dependency shared domain types (devices, runs, screens, config, logs, notifications) |
| `packages/storage` | Node 24 `node:sqlite` persistence layer (WAL + `IMMEDIATE` transactions) |
| `packages/u2-client` | Custom `u2.jar` JSON-RPC 2.0 client and Android UI selector / XPath engine |
| `packages/device-gateway` | Multi-platform device adapter (Android + iOS), Scrcpy 5.0 casting, OCR clients, asset verification, and device runtime (`AutomationSession`, `ScreenReader`, `HumanLike`) |
| `packages/core` | Target-agnostic scheduling & Cron evaluation, queue scheduler, notification routing |
| `packages/script-sdk` | User-facing script SDK (`defineScript`, `defineHeadlessScript`, `defineDeviceScript`, and generated `.d.ts` definitions) |
| `packages/script-runner` | Safe archive extraction, `esbuild` bundling, L2 subprocess sandbox, capability gateway |
| `packages/script-market` | Local, HTTPS `index.json`, and GitHub script source resolvers with SSRF & permission checks |
| `apps/server` | Control plane (REST API, SSE streams, WebSocket casting, auth middleware, PWA hosting) |
| `apps/web` | Responsive desktop + mobile PWA console |
| `apps/cli` | Operations CLI (`doctor`, `assets:verify`, `auth:reset-password`, `devices:scan`, `run` [`--device` (alias `--target`) / `--headless`], `logs`, `status`) |
| `services/android-agent` | Android device-side agent (`io.pilotlight.agent`: offline PP-OCRv6 tiny OCR + wireless ADB auto-enable) |
| `services/vision-ocr` | Native macOS Apple Vision HTTP OCR server (single Swift binary) |
| `tooling/` | Scaffold and build toolchain for standalone script repositories, synced via `npm run check:sync` |

</details>

## Documentation

Detailed guides are available in [`docs/`](docs/):

- [Getting Started](docs/getting-started.md)
- [Deployment & Security](docs/deployment.md)
- [OCR Setup](docs/ocr-setup.md)
- [Script Development](docs/script-development.md)
- [Architecture](docs/architecture.md)
- [FAQ](docs/faq.md)

## Contributing & Security

- Please review [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) before opening a Pull Request.
- Report security vulnerabilities privately as described in [SECURITY.md](SECURITY.md).
- Third-party attributions are documented in [NOTICE](NOTICE) and [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

## Disclaimer

Pilotlight is a general-purpose device automation, testing, and personal productivity platform and ships with no third-party commercial application scripts. Users are solely responsible for ensuring that their scripts and usage comply with applicable laws, regulations, and third-party terms of service.

## License

Licensed under the [Apache License 2.0](LICENSE). Copyright 2026 Joe (aidevjoe).
