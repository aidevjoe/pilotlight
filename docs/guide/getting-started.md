# Getting Started

This guide walks you through running Pilotlight locally and connecting Android or iOS devices (or running in **Headless** mode with no phone attached). Once the server is up, head to [Run Your First Script](/scripting/first-script) for a 5-minute walkthrough.

## 1. Prerequisites

| Component | Version | Notes |
| --- | --- | --- |
| **Node.js** | `>= 24.0.0` | Required for built-in `node:sqlite` and `--permission` sandboxing (see `.nvmrc`); sufficient on its own for Headless (no-device) scripts |
| **ADB (`android-platform-tools`, Optional)** | Latest stable | Only required for Android devices (macOS: `brew install android-platform-tools`); not needed for Headless or iOS-only usage |
| **iOS Device (Optional)** | [Swipt](https://github.com/swipt-automation/swipt) agent | iOS automation runs in default `full` mode and communicates with Swipt over gRPC-Web; Xcode is not required |
| **macOS Apple Vision OCR (Optional)** | macOS 10.15+ | Only needed if using the local macOS Apple Vision OCR server |

::: tip Using Docker?
Skip straight to [Deployment & Env Vars](/guide/deployment) (the `:latest` image already bundles ADB and Android assets), then continue at [Connect Devices](#connect-devices). With bridged Docker networking, **Scan** cannot discover phones over mDNS—add them manually by `IP:port` and debug via `docker exec pilotlight adb devices`.
:::

## 2. Install Dependencies & Fetch Runtime Assets

By default, `npm run setup` only installs dependencies and builds the project—**no Android binary assets are downloaded**, so both **Headless mode** (`PILOT_MODE=headless`) and **iOS-only deployments** (in default `full` mode) work immediately without extra downloads. Native template-matching (`sharp`) is also optional and lazy-loaded only when visual matching APIs are invoked.

Android device control and on-device OCR rely on three runtime binary assets (`u2.jar`, `scrcpy-server`, `android-agent.apk`), which are excluded from Git and fetched with SHA-256 verification on demand via `npm run setup:android` or `npm run assets:fetch`:

::: code-group

```bash [Default (No Android Assets)]
cd pilotlight
npm run setup

# Minimal headless-only install without optional native vision packages:
# npm install --omit=optional && npm run build
```

```bash [Full Android Setup]
cd pilotlight
# Install + fetch & verify u2.jar / scrcpy-server / android-agent.apk + build
npm run setup:android

# Optional: verify Android asset integrity independently
npm run verify:assets
```

:::

::: tip Restricted Network?
Set `PILOT_ASSETS_BASE_URL` to a custom mirror prefix, or build `android-agent.apk` locally from `services/android-agent` (see [OCR Setup](/guide/ocr-setup)).
:::

## 3. Build & Start the Server

::: code-group

```bash [Local (Default / Full)]
# Listens on localhost:8765 (supports Android, iOS, and Headless scripts)
npm run server
```

```bash [Headless Only]
# Pure no-device mode: hides ALL Android & iOS device/casting/vision UI and skips device polling
PILOT_MODE=headless npm run server
```

```bash [LAN Access]
# Expose the console to phones or tablets on your LAN
npm run server:lan
```

```bash [Full-Stack Dev]
# Terminal 1: Backend API & WebSocket server (port 8765)
npm run server

# Terminal 2: Vite frontend dev server (port 5173, proxies /api and /ws)
npm run dev:web
```

:::

::: info Headless Mode vs. iOS
`PILOT_MODE=headless` (and the `:headless` Docker image) disables **all** physical device features, including both Android and iOS. If you want to automate iOS devices without Android, run in the default `full` mode (`npm run setup` + `npm run server`).
:::

## 4. Initialize the Admin Account

When opening `http://localhost:8765` for the first time, you will be guided through **Admin Setup**:

1. Enter an admin username (default `admin`) and password (at least 8 characters).
2. Submit to establish an `HttpOnly` session cookie and enter the console.
3. For temporary local-only debugging on a trusted machine, you can set `PILOT_AUTH_DISABLED=true` before starting the server.

## 5. Connect Devices (Optional for Headless Mode) {#connect-devices}

::: info Headless Mode
If you only want to run HTTP, protocol, SSH, or webhook patrol scripts, you can skip device setup and jump directly to [Run Your First Script](/scripting/first-script).
:::

### Android Devices

1. Enable **Developer options**, then turn on **USB debugging**. Some phones need extra switches (see [Phone-specific notes and troubleshooting](#android-troubleshooting)).
2. Connect via USB cable, **or** use Android 11+ **Wireless debugging**:
   - Settings → Developer options → **Wireless debugging** → on (same LAN).
   - Open **Devices** in the console and click **Scan** — Pilotlight automatically discovers Android phones advertising Wireless debugging via LAN mDNS (`_adb-tls-connect._tcp.local` / `_adb-tls-pairing._tcp.local`), even before pairing.
   - For first-time wireless setup, tap **Pair device with pairing code** on the phone, click **Pair / Add** on the discovered device (or **Add Device** → expand **First-time wireless? Pair with Android 11+ code**), and enter the pairing `IP:port` and 6-digit code. (CLI: `adb pair <ip>:<pair-port>`.)
   - Then connect with the **main** Wireless debugging `IP:port` shown at the top of that screen (pre-filled when selected from Scan). **This port is random and changes whenever Wireless debugging is toggled or the phone reboots** — it is not `5555`. (On older phones, `adb tcpip 5555` over USB once, then `adb connect <ip>:5555`, still works.)
3. Run `adb devices` and verify the state is `device` (`unauthorized` → tap **Allow** on the phone and tick *Always allow from this computer*).
4. Open **Devices** in the console, click **Scan**, and open live screen control.
5. On first use Pilotlight automatically installs the on-device agent (`io.pilotlight.agent`, ~14 MB, no launcher icon) and starts it with `am instrument`. Watch for a possible **install confirmation prompt** on the phone and tap *Install / Allow*. Source deployments need the APK first: `npm run assets:fetch` (the Docker `:latest` image already bundles it).

::: tip Verify the Device Before Scripting
Run `npm run cli -- doctor --device <id-or-addr>`, or click **Health Check** and **Test OCR** on the device card to verify ADB, agent installation, and the OCR service.
:::

**What to expect on first connection:** the first connect pushes and installs the ~14 MB agent (a few seconds on Wi-Fi), starts it and waits up to ~12 s for the OCR port; the very first OCR call after that may take a few seconds while the model warms up. If it takes much longer, see the troubleshooting table below. The agent updates itself automatically whenever `android-agent.apk` changes.

#### Phone-specific notes and troubleshooting {#android-troubleshooting}

Automation runs for hours in the background, so aggressive vendor battery managers are the #1 cause of flaky runs (random OCR timeouts, the agent disappearing, the wireless-debugging port changing). Do the checklist below once per phone, and **test every phone model you rely on** with a 30–60 minute screen-off run before trusting it overnight.

| Symptom | Cause | What to do |
| --- | --- | --- |
| `INSTALL_FAILED_USER_RESTRICTED` / install silently canceled | Vendor blocks ADB installs | Xiaomi/Redmi/POCO (HyperOS/MIUI): enable **USB debugging (Security settings)** and **Install via USB** (may require a Mi account/SIM). OPPO/realme/OnePlus: disable **Permission monitoring** / enable **Install via USB**. vivo/iQOO: enable **USB debugging (Security settings)**. Retry and confirm the on-phone prompt. |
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
2. Open **Devices** in the console and click **Scan** to automatically discover Swipt services on the LAN via mDNS (`_swipt._tcp.local`).
3. You can also click **Add Device**, select iOS, and enter a full URL (`http://test-iphone.local:45605` or `http://<host>:<port>`) or bare `host:port` (`192.168.1.100:45605` / `test-iphone.local:45605`). If authentication is enabled in Swipt (`auth=1`), include the token in the URL (`http://<token>@host:port`) — Pilotlight stores it in its own database and never displays the token in scan results.
4. Save to verify connectivity and enable live screen preview and Vision OCR.

## 6. Next Step: Run Your First Script

Ready to write and run a script? Follow the 5-minute walkthrough in [Run Your First Script](/scripting/first-script) (covers both Headless HTTP and Android/iOS device scripts, Dry-Run, logs, Env Vars, and Schedules).

::: warning Local Proxy TUN Fake-IP Mode
Outbound `ctx.http` requests and remote Script Marketplace fetches block `198.18.0.0/15` Fake-IPs by default for SSRF protection. If you run Pilotlight behind a trusted local proxy TUN, enable **Allow Proxy Fake-IP (198.18.0.0/15)** under **Settings → Runtime & Data → Script Gateway** (takes effect immediately without restart).
:::

## 7. Common CLI Commands {#cli-commands}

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
