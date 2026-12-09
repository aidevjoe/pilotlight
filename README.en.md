# Pilotlight

[简体中文](README.md) | **English**

**Pilotlight** is a self-hosted, multi-device (**Android + iOS**) automation and script orchestration platform built with TypeScript and Node.js 24+. It combines an **L2-isolated sandbox runtime**, a **multi-source script marketplace**, a **windowed scheduler**, **low-latency live screen casting**, and a desktop/mobile **PWA control console**.

> License: [Apache-2.0](LICENSE) · Runtime: Node.js `>= 24.0.0` (`.nvmrc`) · Language: TypeScript 5.8 · CI: GitHub Actions

## Screenshots

<p align="center">
  <img src="apps/web/docs/screenshots/desktop-dark.png" alt="Pilotlight Desktop Dark" width="48%" />
  <img src="apps/web/docs/screenshots/desktop-light.png" alt="Pilotlight Desktop Light" width="48%" />
</p>

## Key Features

- **Unified Android & iOS Abstraction**: Controls Android devices via custom `u2.jar` JSON-RPC 2.0 + Scrcpy 5.0 and iOS devices via [Swipt](https://github.com/swipt-automation/swipt) gRPC-Web + native Vision OCR, exposing a single TypeScript SDK across both platforms.
- **L2 Sandbox & Capability Gateway**: Bundles user scripts with `esbuild` and executes them in isolated Node.js `--permission` subprocesses with explicit capability grants, rate limiting, `SIGKILL` termination, and SHA-256 version rollback.
- **Flexible OCR Backends**: Ships with an offline Android on-device OCR service powered by **ONNX Runtime Android + PP-OCRv6 tiny** (zero GMS / ML Kit dependencies), plus macOS Apple Vision OCR and automatic adapters for PaddleOCR, RapidOCR, Umi-OCR, EasyOCR, and custom HTTP OCR APIs.
- **Script Marketplace & Developer Tooling**: Installs scripts from local directories, HTTPS `index.json` registries, GitHub Releases, or ZIP archives with Zip-Slip/bomb protection, SSRF filtering, and permission auditing.
- **Zero External Database Required**: Persists state in Node 24's built-in `node:sqlite` (WAL mode) and provides single-admin `HttpOnly` Session Cookie + API Bearer Token authentication with CSRF origin checks and brute-force rate limiting.

## Quick Start

### Docker One-Liner (Recommended)

```bash
docker run -d --name pilotlight --restart unless-stopped \
  -p 8765:8765 \
  -v pilotlight_data:/data/runtime \
  ghcr.io/aidevjoe/pilotlight:latest
```

> On Linux hosts connecting to LAN wireless ADB or Swipt iOS devices, replace `-p 8765:8765` with `--network host`. Note that accessing the console over plain `http://<LAN-IP>:8765` falls back from WebCodecs Scrcpy streaming to screenshot polling because browsers restrict `VideoDecoder` to secure contexts (`https://` or `localhost`); use Tailscale Serve or Caddy HTTPS for full LAN casting—see [Deployment & Security](docs/deployment.md).

### Local Setup

```bash
# 1. Clone the repository (requires Node.js >= 24)
gh repo clone aidevjoe/pilotlight
cd pilotlight

# 2. Install dependencies, fetch verified runtime assets, and build in one step
npm run setup

# 3. Start the server (listens on localhost:8765 by default)
npm run server
```

Open `http://localhost:8765` in your browser to complete the first-time admin setup.

Data is persisted under `/data/runtime` and the web console is exposed on port `8765`.

## Repository Layout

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

## Example Script (`@pilot/script-sdk`)

```ts
import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    const size = await ctx.device.size();
    const app = await ctx.device.currentApp();
    ctx.log.info("Device info", { size, app });
    return { size, app };
  },
});
```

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
