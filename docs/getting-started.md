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

> **Using Docker?** Skip to the image in the [README Quick Start](../README.md#quick-start) or [Deployment](deployment.md) (it already bundles ADB and the Android assets), then continue at [Connect Devices](#5-connect-devices-optional-for-headless-mode). Note that with bridged Docker networking **Scan** cannot discover phones — add them manually by `IP:port`; use `docker exec pilotlight adb devices` to debug.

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

1. Enable **Developer options**, then turn on **USB debugging**. Some phones need extra switches (see [Phone-specific notes and troubleshooting](#phone-specific-notes-and-troubleshooting)).
2. Connect via USB cable, **or** use Android 11+ **Wireless debugging**:
   - Settings → Developer options → **Wireless debugging** → on (same LAN).
   - Open **Devices** in the console and click **Scan** — Pilotlight automatically discovers Android phones advertising Wireless debugging via LAN mDNS (`_adb-tls-connect._tcp.local` / `_adb-tls-pairing._tcp.local`), even before pairing.
   - For first-time wireless setup, tap **Pair device with pairing code** on the phone, click **Pair / Add** on the discovered device (or **Add Device** → expand **First-time wireless? Pair with Android 11+ code**), and enter the pairing `IP:port` and 6-digit code. (CLI: `adb pair <ip>:<pair-port>`.)
   - Then connect with the **main** Wireless debugging `IP:port` shown at the top of that screen (pre-filled when selected from Scan). **This port is random and changes whenever Wireless debugging is toggled or the phone reboots** — it is not `5555`. (On older phones, `adb tcpip 5555` over USB once, then `adb connect <ip>:5555`, still works.)
3. Run `adb devices` and verify the state is `device` (`unauthorized` → tap **Allow** on the phone and tick *Always allow from this computer*).
4. Open **Devices** in the console, click **Scan**, and open live screen control.
5. On first use Pilotlight automatically installs the on-device agent (`io.pilotlight.agent`, ~14 MB, no launcher icon) and starts it with `am instrument`. Watch for a possible **install confirmation prompt** on the phone and tap *Install / Allow*. Source deployments need the APK first: `npm run assets:fetch` (the Docker `:latest` image already bundles it).

> **Tip — verify the device before scripting:** run `npm run cli -- doctor --device <id-or-addr>`, or use the **Health Check** and **Test OCR** buttons on the device card. They check ADB, the agent install and the OCR service.

**What to expect on first connection:** the first connect pushes and installs the ~14 MB agent (a few seconds on Wi-Fi), starts it and waits up to ~12 s for the OCR port; the very first OCR call after that may take a few seconds while the model warms up. If it takes much longer, see the troubleshooting table below. The agent updates itself automatically whenever `android-agent.apk` changes.

#### Phone-specific notes and troubleshooting

Automation runs for hours in the background, so aggressive vendor battery managers are the #1 cause of flaky runs (random OCR timeouts, the agent disappearing, the wireless-debugging port changing). Do the checklist below once per phone, and **test every phone model you rely on** with a 30–60 minute screen-off run before trusting it overnight.

| Symptom | Cause | What to do |
| --- | --- | --- |
| `INSTALL_FAILED_USER_RESTRICTED` / install silently canceled | Vendor blocks ADB installs | Xiaomi/Redmi/POCO (HyperOS/MIUI): enable **USB debugging (Security settings)** and **Install via USB** (may require a Mi account/SIM). OPPO/realme/OnePlus: disable **Permission monitoring** / enable **Install via USB**. vivo/iQOO: enable **USB debugging (Security settings)**. Retry and confirm the on-phone prompt. |
| `INSTALL_FAILED_UPDATE_INCOMPATIBLE` | An agent with a different signature is installed | Pilotlight uninstalls and reinstalls automatically; if it still fails: `adb uninstall io.pilotlight.agent`. |
| Screenshots work but taps/swipes do nothing | Simulated input blocked | Enable **USB debugging (Security settings)** (Xiaomi/vivo) or disable **Permission monitoring** (OPPO/OnePlus). |
| First OCR after idle is slow or times out | CPU downclocked / background app frozen | Set the agent to **Unrestricted** battery (checklist below). Pilotlight keeps the model warm while a task is running. |
| Agent / OCR service disappears after screen-off or after a while | Power saving / app freezer | Apply the checklist below; also turn off **Battery saver / Ultra power saving** and **Adaptive battery**. |
| Wireless debugging turns off, `No route to host`, device flips offline | Wi-Fi sleeps, Wireless debugging auto-off, new random port | Keep **Wi-Fi on during sleep**; disable the Wireless debugging auto-off timeout where available; for 24/7 setups prefer a USB cable or `adb tcpip 5555`; reserve a fixed IP for the phone in your router (DHCP reservation). |
| Phone asks to authorize again after upgrading the server | ADB key was lost with the container | Keep `/data/runtime` mounted (the image stores the key in `/data/runtime/home/.android`). |
| Behavior differs between phones | OEM ROM differences (HyperOS, ColorOS, OriginOS, One UI, Flyme…) | Test each model you use; keep one reference phone for regression checks after upgrades. |

**Battery & background checklist for the Pilotlight agent (every phone):**

1. Settings → Apps → *Pilotlight Agent* → **Battery** → **Unrestricted** (Xiaomi: *No restrictions*; Samsung: *Never sleeping apps*; OPPO/OnePlus/realme: *Allow background activity*; vivo: *High background power consumption*; Huawei/Honor: *Manage manually* → auto-launch, secondary launch, run in background).
2. Allow **Autostart** (Xiaomi *Autostart*, OPPO/vivo *Auto-launch*) so the agent can restore itself after a reboot.
3. **Lock the app in Recents** (padlock / pull-down menu on most ROMs) so “clear all” does not kill it.
4. Turn off battery saver, adaptive battery and per-app battery optimization for the agent. For long runs keep the phone **charging** and enable **Stay awake** (while charging) in Developer options.
5. Keep **Wi-Fi on during sleep**, and disable “switch to mobile data automatically” if offered.
6. After changing any setting, click **Reinstall OCR** (or **Start OCR**) on the device card — or reboot the phone — then run **Test OCR** again.

If a task still fails, inspect `adb logcat -s OcrInstrumentation OcrTcpServer OcrEngine` for `[keepwarm]` timings and OEM kill messages.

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
5. To automate a server or NAS host, add it under **Settings → SSH Hosts** (address, port, username, and a private key or password), click **Test** to verify connectivity, and lock the server's SHA-256 host-key fingerprint when prompted. In the script, declare the high-risk `ssh.exec` permission and call `await ctx.ssh.exec("<profile-name>", "docker ps")`. The target is the profile name—never an inline host or key—and every command is audited.

> **Using a local proxy in TUN Fake-IP mode?** Outbound `ctx.http` requests and remote Script Marketplace fetches block `198.18.0.0/15` Fake-IPs by default for SSRF protection. If you run Pilotlight behind a trusted local proxy TUN, enable **Allow Proxy Fake-IP (198.18.0.0/15)** under **Settings → Runtime & Data → Script Gateway** (takes effect immediately without restart).

See [Script Development](script-development.md) for the SDK API, permission model, Headless mode, and standalone script repository toolchain.

## 7. Common CLI Commands

```bash
# Live device & OCR diagnostics
npm run cli -- doctor --device <id-or-addr>

# Scan connected devices
npm run cli -- devices:scan

# Run a script on a device (--device is an alias of --target) or in Headless (no-device) mode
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
