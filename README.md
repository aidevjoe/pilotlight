<div align="center">
  <img src="apps/web/public/logo.svg" alt="Pilotlight Logo" width="124" height="124" />
  <h1>Pilotlight</h1>
  <p>
    <strong>English</strong> | <a href="README.zh-CN.md">简体中文</a> | <a href="https://aidevjoe.github.io/pilotlight/">Documentation</a>
  </p>
  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License" /></a>
    <a href=".nvmrc"><img src="https://img.shields.io/badge/node-%3E%3D24.0.0-brightgreen.svg" alt="Node.js" /></a>
    <a href="tsconfig.base.json"><img src="https://img.shields.io/badge/TypeScript-5.8-3178C6.svg" alt="TypeScript" /></a>
    <a href="https://github.com/aidevjoe/pilotlight/actions/workflows/ci.yml"><img src="https://github.com/aidevjoe/pilotlight/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  </p>
</div>

**Pilotlight** is a self-hosted **multi-device (Android + iOS) and Headless (no-device)** automation console and script orchestration platform. Manage real phones from your browser, control screens in real time, run device-free HTTP/protocol tasks, manage multi-account credentials, and orchestrate TypeScript/JavaScript automation scripts inside an L2 sandbox.

Read the full bilingual documentation on **[GitHub Pages](https://aidevjoe.github.io/pilotlight/)**.

## Screenshots

<p align="center">
  <img src="docs/public/screenshots/desktop-dark.png" alt="Pilotlight Overview Dark" width="48%" />
  <img src="docs/public/screenshots/desktop-light.png" alt="Pilotlight Overview Light" width="48%" />
</p>
<p align="center">
  <img src="docs/public/screenshots/workbench-dark.png" alt="Pilotlight Device Workbench Dark" width="48%" />
  <img src="docs/public/screenshots/workbench-light.png" alt="Pilotlight Device Workbench Light" width="48%" />
</p>

## Highlights

- **Multi-Device & Pure Headless Runtime**: Control real Android (`u2.jar` + Scrcpy 5.0) and iOS ([Swipt](https://github.com/swipt-automation/swipt)) phones from your browser, or run device-free HTTP/protocol tasks in `PILOT_MODE=headless` / `:headless` Docker image.
- **Managed BYOK AI (`ctx.ai`) & 39-Tool MCP Server**: Call host-managed OpenAI-compatible text/vision models (`ask`, `vision`, `locate`) with automatic secret redaction and failover, and let Claude / Cursor / Codex operate Pilotlight directly via MCP + official Agent Skill.
- **Interactive Scripts, Dynamic Forms & Live Human Takeover**: Pause runs to collect user decisions or 7-type dynamic form inputs via `ctx.interact` (Web Push / `/#/approvals`), or hand over live phone control for CAPTCHAs/logins with `ctx.waitForHuman`.
- **Controlled Remote SSH Automation (`ctx.ssh`)**: Run audited non-interactive commands on named servers or NAS hosts managed in **Settings → SSH Hosts** with TOFU SHA-256 host-key pinning—no IPs, keys, or passwords inside scripts.
- **HAR / cURL Script Importer & TLS / HTTP2 Impersonation**: Turn browser DevTools cURL or `.har` captures into runnable `defineHeadlessScript` drafts in one click, and emulate real `chrome` / `firefox` / `okhttp` / `ios18` JA3/JA4 & HTTP/2 fingerprints via `ctx.http`.
- **Zero-Boilerplate Multi-Account & CookieCloud Sync**: Declare `accountEnv` to auto-fan-out per-account runs with isolated KV stores (visually inspectable & editable per account in Script Details), batch comparison tables, and one-click failed-account retry; auto-sync cookies via Push/Pull CookieCloud and cross-modal device self-healing.
- **L2 Isolation Sandbox & Capability Gateway**: Bundles TypeScript with `esbuild` and executes inside Node 24 `--permission` subprocesses with least-privilege permissions, SSRF guards, secret redaction, and append-only audit logs.
- **Flexible Scheduling, Webhooks & Zero External DB**: Randomized time windows, intervals, Cron, cooldown patrols, bidirectional webhooks with sync return, multi-channel notifications, offline Android PP-OCRv6 tiny OCR, built-in `node:sqlite` (WAL), and storage/schedule health diagnostics with one-click space cleanup.

## Quick Start

### Docker (Recommended)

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

### Local Setup

```bash
# 1. Clone the repository (requires Node.js >= 24)
git clone https://github.com/aidevjoe/pilotlight.git
cd pilotlight

# 2. Install dependencies and build (fast default — skips Android binaries; ready for Headless or iOS in full mode)
npm run setup
# Or include Android binary assets (u2.jar / scrcpy-server / android-agent.apk):
# npm run setup:android

# 3. Start the server (listens on localhost:8765 by default)
npm run server
```

Open `http://localhost:8765` in your browser to finish the first-time admin setup.

## Example Script (`@pilot/script-sdk`)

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

## Documentation

Full guides, environment variable references, OCR setup, script SDK documentation, and architecture diagrams are hosted on **[GitHub Pages](https://aidevjoe.github.io/pilotlight/)**:

- [Getting Started](https://aidevjoe.github.io/pilotlight/guide/getting-started)
- [Deployment & Env Vars](https://aidevjoe.github.io/pilotlight/guide/deployment)
- [Security & Reverse Proxy](https://aidevjoe.github.io/pilotlight/guide/security)
- [AI & MCP Integration](https://aidevjoe.github.io/pilotlight/guide/mcp)
- [External Webhooks](https://aidevjoe.github.io/pilotlight/guide/webhooks)
- [OpenAPI Integration](https://aidevjoe.github.io/pilotlight/guide/openapi)
- [OCR Setup](https://aidevjoe.github.io/pilotlight/guide/ocr-setup)
- [Run Your First Script](https://aidevjoe.github.io/pilotlight/scripting/first-script) · [Develop with AI](https://aidevjoe.github.io/pilotlight/scripting/ai-workflow) · [Script Development](https://aidevjoe.github.io/pilotlight/scripting/development) · [Common Recipes](https://aidevjoe.github.io/pilotlight/scripting/recipes) · [SDK Reference](https://aidevjoe.github.io/pilotlight/scripting/sdk-reference) · [Manifest Spec](https://aidevjoe.github.io/pilotlight/scripting/manifest)
- [Architecture & Security Design](https://aidevjoe.github.io/pilotlight/architecture/overview)
- [FAQ](https://aidevjoe.github.io/pilotlight/guide/faq)

## Contributing & Security

- Review [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) before opening a Pull Request.
- Report security vulnerabilities privately as described in [SECURITY.md](SECURITY.md).
- Third-party attributions are documented in [NOTICE](NOTICE) and [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

## Disclaimer

Pilotlight is a general-purpose device automation, testing, and personal productivity platform and ships with no third-party commercial application scripts. Users are solely responsible for ensuring that their scripts and usage comply with applicable laws, regulations, and third-party terms of service.

## License

Licensed under the [Apache License 2.0](LICENSE). Copyright 2026 Joe (aidevjoe).
