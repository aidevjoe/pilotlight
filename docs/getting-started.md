# Getting Started

**English** | [简体中文](getting-started.zh-CN.md)

This guide walks you through running Pilotlight locally, connecting Android and iOS devices (or running in **Headless** mode with no phone attached), and executing your first automation script.

## 1. Prerequisites

| Component | Version | Notes |
| --- | --- | --- |
| **Node.js** | `>= 24.0.0` | Required for built-in `node:sqlite` and `--permission` sandboxing (see `.nvmrc`); sufficient on its own for Headless (no-device) scripts |
| **ADB (`android-platform-tools`, Optional)** | Latest stable | Only required for Android devices (macOS: `brew install android-platform-tools`); not needed for Headless or iOS-only usage |
| **iOS Device (Optional)** | [Swipt](https://github.com/swipt-automation/swipt) agent | iOS automation communicates with Swipt over gRPC-Web; Xcode is not required |
| **macOS Apple Vision OCR (Optional)** | macOS 10.15+ | Only needed if using the local macOS Apple Vision OCR server |

## 2. Install Dependencies & Fetch Runtime Assets

By default, `npm run setup` only installs dependencies and builds the project—**no Android binary assets are downloaded**, so Headless and iOS deployments work immediately without extra downloads. Native template-matching (`sharp`) is also optional and lazy-loaded only when visual matching APIs are invoked.

Android device control and on-device OCR rely on three runtime binary assets (`u2.jar`, `scrcpy-server`, `android-agent.apk`), which are excluded from Git and fetched with SHA-256 verification on demand via `npm run setup:android` or `npm run assets:fetch`:

```bash
# Clone the repository
cd pilotlight

# Option A: Default setup (Headless / iOS / fast start — no Android assets downloaded)
npm run setup
# Tip: For minimal headless-only source installs without optional native vision packages:
# npm install --omit=optional && npm run build

# Option B: Full Android setup (install + fetch & verify u2.jar / scrcpy-server / android-agent.apk + build)
npm run setup:android

# Optional: verify Android asset integrity independently
npm run verify:assets
```

> Tip: In restricted network environments, set `PILOT_ASSETS_BASE_URL` to a custom mirror prefix, or build `android-agent.apk` locally from `services/android-agent` (see [OCR Setup](ocr-setup.md)).

## 3. Build & Start the Server

```bash
# Start the server (listens on localhost:8765 by default)
npm run server

# Or start in Headless-only mode (hides device/casting/vision UI and skips device polling)
PILOT_MODE=headless npm run server
```

To expose the console to phones or tablets on your LAN:

```bash
npm run server:lan
```

For full-stack hot-reload development, run two terminals:

```bash
# Terminal 1: Backend API and WebSocket server
npm run server

# Terminal 2: Vite frontend dev server (port 5173, proxies /api and /ws to 8765)
npm run dev:web
```

## 4. Initialize the Admin Account

When opening `http://localhost:8765` for the first time, you will be guided through **Admin Setup**:

1. Enter an admin username (default `admin`) and password (at least 8 characters).
2. Submit to establish an `HttpOnly` session cookie and enter the console.
3. For temporary local-only debugging on a trusted machine, you can set `PILOT_AUTH_DISABLED=true` before starting the server.

## 5. Connect Devices (Optional for Headless Mode)

> If you only want to run HTTP, protocol, or webhook patrol scripts, you can skip device setup and jump directly to **Run Your First Script** below using Headless mode.

### Android Devices

1. Enable **USB Debugging** in Developer Options (some OEMs also require **USB Debugging (Security Settings)** to allow simulated touch input).
2. Connect via USB cable, or over LAN wireless debugging with `adb connect <device-ip>:5555`.
3. Run `adb devices` in your terminal and verify the device state is `device`.
4. Open **Devices** in the console, click **Scan**, and open live screen control.

### iOS Devices

1. Install and start [Swipt](https://github.com/swipt-automation/swipt) on your iPhone on the same LAN.
2. Open **Devices** in the console and click **Scan** to automatically discover Swipt services on the LAN via mDNS (`_swipt._tcp.local`, no local Swipt CLI config file required).
3. You can also click **Add Device**, select iOS, and enter a full URL (`http://test-iphone.local:45605` or `http://<host>:<port>`) or bare `host:port` (`192.168.1.100:45605` / `test-iphone.local:45605`). If authentication is enabled in Swipt (`auth=1`), include the token in the URL (`http://<token>@host:port`) — Pilotlight stores it in its own database and never displays the token in scan results.
4. Save to verify connectivity and enable live screen preview and Vision OCR.

## 6. Run Your First Script

1. Open **Scripts → My Scripts** in the console.
2. Click **New Script** (choose **Device** or **Headless** mode), or switch to **Developer Tools** to install one of the 6 built-in starter templates (e.g., `hello-device` for phones, or `headless-protocol-starter` / `headless-health-monitor` without any device).
3. If your script reads credentials or tokens, add them under **Env Vars** so they are injected via `ctx.env` with automatic log redaction.
4. Select target devices (or run directly in Headless mode) and click **Run** to watch real-time execution logs, or schedule it under **Schedules** (Window, Interval, or Cron).

See [Script Development](script-development.md) for the SDK API, permission model, Headless mode, and standalone script repository toolchain.

## 7. Common CLI Commands

```bash
# Live device & OCR diagnostics
npm run cli -- doctor --device <id-or-addr>

# Scan connected devices
npm run cli -- devices:scan

# Run a script on a device or in Headless (no-device) mode
npm run cli -- run --device <id> --script <scriptId>
npm run cli -- run --headless --script <scriptId>

# Query execution logs (supports --headless, --device, --run, --grep)
npm run cli -- logs --headless --limit 100

# Verify binary assets in assets/
npm run cli -- assets:verify

# Inspect current runtime status
npm run cli -- status

# Reset admin password (immediately invalidates all existing sessions)
npm run cli -- auth:reset-password --password NewPassword123
```
