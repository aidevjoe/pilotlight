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

**Pilotlight** is a self-hosted, multi-device (**Android + iOS**) automation console and script orchestration platform. Manage multiple real devices from your browser, control screens in real time, orchestrate task queues and schedules, and run cross-platform TypeScript/JavaScript automation scripts inside a built-in sandbox.

Whether you are automating daily multi-device workflows, running mobile UI regression checks, or remotely supervising real phones, Pilotlight brings everything together in a single lightweight web console.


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
- **Unified Android & iOS Access**: Connect devices over USB or LAN wireless protocols with automatic discovery and health checks.
- **Direct Browser Control**: Stream low-latency live screens in the desktop or mobile PWA console and interact with taps, swipes, text input, and system keys.
- **Live Screen Inspector**: Inspect the foreground app, UI hierarchy, and OCR text coordinates in real time to author and debug scripts faster.

### Script Orchestration & Multi-Device Concurrency
- **Single Runs & Batch Queues**: Trigger individual scripts on demand or drag-and-drop multiple scripts/sub-tasks into ordered or randomized batch queues.
- **Parallel Execution & Auto-Queueing**: Dispatch tasks across multiple selected devices concurrently; busy devices automatically queue incoming runs with one-click cancel or stop.
- **Parameterized Runs**: Define JSON parameter schemas per script so users can configure inputs via a form with saved defaults.

### Schedules & Background Cooldown Patrols
- **Windowed Schedules**: Run scripts or batch queues automatically on custom schedules and time windows with retries and graceful shutdown.
- **Per-Device Cooldown Patrols**: Opt individual devices into background cooldown patrols so eligible tasks run automatically when ready without hogging idle devices.

### Built-In Script Workbench & Marketplace
- **Multi-Source Marketplace**: Subscribe to local folders, remote HTTPS `index.json` registries, or GitHub Releases for one-click install and upgrades, or upload ZIP packages directly.
- **In-Browser Code Editor**: Author multi-file TypeScript/JavaScript scripts, install starter templates, run dry-runs, export ZIP projects, and download SDK `.d.ts` definitions.
- **Version History & Rollback**: Automatically retains recent installed versions with timestamps and SHA-256 hashes for one-click rollback or cleanup.

### Smart Screen Recognition, Monitoring & Alerts
- **UI Tree + Offline OCR + Icon Matching**: Locate elements by text, node attributes, or template icons instead of fragile hardcoded coordinates across different screen sizes.
- **Live Monitor & Run History**: Watch step-by-step decision logs and screen evidence as scripts execute, with full run history and duration metrics.
- **Flexible Notifications**: Send run summaries or failure alerts via webhooks and notification channels with quiet hours and cooldown throttling.

## Quick Start

### Docker One-Liner (Recommended)

```bash
docker run -d --name pilotlight --restart unless-stopped \
  -p 8765:8765 \
  -e TZ=UTC \
  -v pilotlight_data:/data/runtime \
  ghcr.io/aidevjoe/pilotlight:latest
```

> Set `-e TZ=<your-timezone>` (e.g., `Asia/Shanghai` or `America/New_York`) so daily schedules and quiet hours match your local clock. On Linux hosts connecting to LAN wireless ADB or Swipt iOS devices, replace `-p 8765:8765` with `--network host`. Note that accessing the console over plain `http://<LAN-IP>:8765` falls back from WebCodecs Scrcpy streaming to screenshot polling because browsers restrict `VideoDecoder` to secure contexts (`https://` or `localhost`); use Tailscale Serve or Caddy HTTPS for full LAN casting—see [Deployment & Security](docs/deployment.md).

### Local Setup

```bash
# 1. Clone the repository (requires Node.js >= 24)
git clone https://github.com/aidevjoe/pilotlight.git
cd pilotlight

# 2. Install dependencies, fetch verified runtime assets, and build in one step
npm run setup

# 3. Start the server (listens on localhost:8765 by default)
npm run server
```

Open `http://localhost:8765` in your browser to complete the first-time admin setup. Runtime data is persisted under `/data/runtime` (or `.runtime/` locally). See [Getting Started](docs/getting-started.md) and [Deployment & Security](docs/deployment.md) for full options.

## Example Script (`@pilot/script-sdk`)

Write one TypeScript script that runs across both Android and iOS:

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

See [Script Development](docs/script-development.md) for the full SDK reference, permissions model, and standalone script repo toolchain.

## Technical Highlights & Architecture

- **Unified Device Layer**: Controls Android via custom `u2.jar` JSON-RPC 2.0 + Scrcpy 5.0 and iOS via [Swipt](https://github.com/swipt-automation/swipt) gRPC-Web + native Vision OCR.
- **L2 Sandbox & Capability Gateway**: Bundles scripts with `esbuild` and executes them in isolated Node.js `--permission` subprocesses with explicit capability grants, rate limiting, outbound network controls, and `SIGKILL` termination. ZIP imports enforce Zip-Slip, symlink, size-bomb, and SSRF checks.
- **Pluggable OCR Backends**: Ships with an offline Android on-device OCR service powered by **ONNX Runtime Android + PP-OCRv6 tiny** (zero GMS / ML Kit dependencies), plus macOS Apple Vision OCR and HTTP adapters for PaddleOCR, RapidOCR, Umi-OCR, and custom OCR APIs.
- **Zero External Database**: Uses Node 24's built-in `node:sqlite` (WAL mode) with single-admin `HttpOnly` Session Cookie + API Bearer Token authentication, CSRF origin checks, and brute-force rate limiting.

<details>
<summary>Expand repository layout</summary>

| Directory / Package | Responsibility |
| --- | --- |
| `packages/contracts` | Zero-dependency shared domain types (devices, runs, screens, config, logs, notifications) |
| `packages/storage` | Node 24 `node:sqlite` persistence layer (WAL + `IMMEDIATE` transactions) and migrations |
| `packages/u2-client` | Custom `u2.jar` JSON-RPC 2.0 client and Android UI selector / XPath engine |
| `packages/device-gateway` | Multi-platform device adapter (Android + iOS), Scrcpy 5.0 casting, OCR clients, asset verification |
| `packages/core` | `AutomationSession`, `ScreenReader`, `HumanLike`, queue scheduler, notification routing |
| `packages/script-sdk` | User-facing script SDK (`defineScript` and generated `.d.ts` definitions) |
| `packages/script-runner` | Safe archive extraction, `esbuild` bundling, L2 subprocess sandbox, capability gateway |
| `packages/script-market` | Local, HTTPS `index.json`, and GitHub script source resolvers with SSRF & permission checks |
| `apps/server` | Control plane (REST API, SSE streams, WebSocket casting, auth middleware, PWA hosting) |
| `apps/web` | Responsive desktop + mobile PWA console |
| `apps/cli` | Operations CLI (`doctor`, `assets:verify`, `auth:reset-password`, `devices:scan`, `status`) |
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
