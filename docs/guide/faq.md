# Frequently Asked Questions (FAQ)

## 1. Startup fails with `Cannot find module 'node:sqlite'`
Pilotlight requires Node.js 24's built-in `node:sqlite` and `--permission` sandbox. Upgrade to **Node.js >= 24.0.0** (run `nvm use` in the repo root to pick up `.nvmrc`).

## 2. Missing `u2.jar` / `scrcpy-server` / `android-agent.apk` after cloning
Device binary assets are excluded from Git to keep the repository lightweight. Run:

```bash
npm run assets:fetch
```

This downloads and SHA-256 verifies all assets listed in `assets/manifest.json`. In offline environments, place the files in `assets/` manually and run `npm run verify:assets`.

## 3. Android wireless debugging fails to connect or drops frequently
- **Auto-discovery & pairing (Android 11+)**: Enable Settings → Developer options → **Wireless debugging** on the same LAN, then click **Scan** in **Devices** — Pilotlight discovers phones directly via LAN mDNS multicast (`224.0.0.251:5353`, `_adb-tls-connect._tcp.local` / `_adb-tls-pairing._tcp.local`) even before pairing and without relying on `adb mdns` or `avahi-daemon`. For first-time setup, tap **Pair device with pairing code** on the phone, click **Pair / Add** on the discovered device (the pairing port is auto-filled when the dialog is open), and enter the 6-digit code. Afterwards connect to the **main** Wireless debugging `IP:port`. That port is random and changes when Wireless debugging is toggled or the phone reboots; `adb tcpip 5555` (set up over USB once) gives a fixed port on older phones.
- Ensure the phone and server are on the same LAN, and keep Wi-Fi on during sleep (see the battery checklist in [Getting Started](/guide/getting-started#android-troubleshooting)).
- **Docker**: the container has its own `adb` and keys. Check with `docker exec pilotlight adb devices` rather than the host's `adb`. On Linux use `network_mode: host` so LAN mDNS multicast reaches the container; on Docker Desktop (macOS/Windows) bridged networking can reach LAN IPs but **Scan** cannot receive LAN mDNS — add devices manually by `IP:port`. If a Linux host service occupies a port in `5555–5585` under `network_mode: host` and causes a phantom `emulator-55xx offline` entry, set `ADB_LOCAL_TRANSPORT_MAX_PORT=5554` on the container.
- Keep `/data/runtime` mounted so the ADB key survives container upgrades; otherwise phones must be re-authorized.

## 4. iOS device not discovered or reports Swipt API unreachable
- Ensure [Swipt](https://github.com/swipt-automation/swipt) is installed, running, and serving on the same LAN.
- Pilotlight discovers iOS devices directly via LAN mDNS multicast (`224.0.0.251:5353`, `_swipt._tcp.local`) without reading any Swipt CLI config file. When running in Docker on Linux, enable `network_mode: host` so mDNS multicast reaches the container; bridged Docker networks block multicast discovery.
- If Swipt has authentication enabled (`auth=1`), scan results mark the device as **Token Required** — enter the full address with token (`http://<token>@host:port`) when adding the device.
- Prefer a static LAN IP with port (e.g., `192.168.1.100:45605` or `http://<host>:<port>`) over `.local` hostnames if your router or container environment does not resolve `.local` reliably.

## 5. Script Marketplace source is empty or reports `index.json` not found
- **Local directory source**: Scans for `index.json` or valid script `.zip` packages. Point it at the build output folder (e.g., `dist/`) rather than the script source root.
- **GitHub repository source**: Pilotlight probes the latest GitHub Release `index.json`, GitHub Pages, and `main/dist/index.json` in order. Pushing a Git tag alone does not create a Release—make sure a GitHub Release exists with `index.json` and `.zip` assets attached.
- **Local proxy / TUN mode**: Public domains resolving to `198.18.0.0/15` Fake-IPs are blocked by default for SSRF protection. If you run Pilotlight behind a trusted local proxy TUN, enable **Allow Proxy Fake-IP (198.18.0.0/15)** under **Settings → Runtime → Script Gateway** (off by default, takes effect immediately without restart). If you subscribe to a self-hosted private/LAN registry, start Pilotlight with `PILOT_MARKET_ALLOW_PRIVATE_NETWORKS=1`.

## 6. Forgot the admin password
Reset it from the host or inside the Docker container (all existing sessions are immediately invalidated):

```bash
# Local source deployment
npm run cli -- auth:reset-password --password NewPassword123

# Docker container
docker exec pilotlight node apps/cli/dist/index.js auth:reset-password --password NewPassword123
```

## 7. Why does Android casting fall back to Screenshot Polling over LAN HTTP?
Android Scrcpy streaming uses browser **WebCodecs (`VideoDecoder`)**, which browsers restrict to secure contexts (`https://` or `http://localhost` / `127.0.0.1`). Accessing via `http://<LAN-IP>:8765` automatically falls back to polling. For full low-latency casting on LAN devices, configure HTTPS as described in [Deployment & Security — LAN HTTPS & Reverse Proxy](/guide/security) (Tailscale Serve or Caddy Auto-HTTPS recommended).

## 8. Can I run Pilotlight without any Android or iOS phone (Headless mode)?
Yes. Declare `"platforms": ["headless"]` in a script's `manifest.json` (or choose **Headless** mode when creating a script in the console) to run and schedule HTTP, webhook, or monitoring tasks directly inside the L2 sandbox with zero physical devices attached:

- No ADB installation, Android binary assets, USB passthrough, or Docker `network_mode: host` is required for Headless-only deployments.
- Headless scripts have full access to `ctx.http` (including `createSession` with `CookieJar` and retries), `ctx.env` (managed multi-account credentials with automatic log redaction), `ctx.crypto`, `ctx.store`, and `ctx.notify`, and can be scheduled via Time Window, Fixed Interval, or Cron expressions.
- Calling `ctx.device.*` or `ctx.screen.*` inside a headless run throws `UNSUPPORTED_IN_HEADLESS`. If a headless script needs a phone to refresh an expired cookie or pass a verification check, return `{ status: "blocked" }` and configure **Cross-Modal Recovery** on the schedule to automatically trigger a device recovery script and retry.

## 9. OCR times out occasionally (`On-device OCR response timed out`)
The first OCR after the phone has been idle is slower (CPU downclocking, model pages swapped out). Pilotlight uses tiered timeouts (connect 2 s, cold inference 10 s, warm inference 4 s), keeps the model warm with tiny heartbeat images while tasks are running, and does **not** blindly resend a timed-out image. If timeouts are frequent, set the agent's battery mode to **Unrestricted** and review the checklist in [Getting Started](/guide/getting-started#android-troubleshooting). See [OCR Setup](/guide/ocr-setup#troubleshooting) for logs.

## 10. The agent fails to install on first connection (`INSTALL_FAILED_*`)
Pilotlight pushes and installs `io.pilotlight.agent` over ADB. Most failures are vendor restrictions: enable **USB debugging (Security settings)** / **Install via USB** (Xiaomi, vivo, OPPO) and confirm the prompt on the phone. The full cause table is in [Getting Started](/guide/getting-started#android-troubleshooting).

## 11. The agent or OCR service disappears after a while
Vendor battery managers freeze or kill background apps. Set the agent to **Unrestricted** battery, allow **Autostart**, lock it in Recents, and disable battery saver. Click **Start OCR** on the device card to bring it back.

## 12. Does on-device OCR support languages other than Chinese and English?
The built-in PP-OCRv6 tiny model covers Chinese, English, digits and Latin accented letters. Japanese, Korean and Cyrillic are not supported on-device — use an HTTP OCR API (PaddleOCR, RapidOCR, Umi-OCR…). See [OCR Setup](/guide/ocr-setup#supported-languages).

## 13. Can `ctx.ssh` connect to my NAS or a machine on my LAN? Where are the credentials stored?
Yes. SSH profiles are configured under **Settings → SSH Hosts** and support public VPS as well as LAN/NAS hosts (e.g. `192.168.1.100`). The address, port, username, private key/password, and optional passphrase are stored in the local `ssh_profiles` SQLite table (never in script source): scripts reference a profile only by its name, and the console shows masked values with an audited reveal action. Link-local and cloud-metadata addresses (e.g. `169.254.0.0/16`, AWS `fd00:ec2::254`) are always blocked, while private/LAN addresses are allowed for self-hosted use. Each profile can be restricted to selected script IDs, and you can lock its SHA-256 host-key fingerprint via **Test** to detect MITM. All commands are executed on the server side (outside the L2 sandbox), fully audited, and never run in `dryRun`.

> Note: workspace config backups export SSH keys and passphrases in plaintext—restrict backup-file permissions accordingly (see [Deployment & Security](/guide/deployment#backup-upgrades)).

## 14. Android live casting stutters, shows black screen, or sleeps repeatedly
- **Quality & wireless ADB bandwidth**: The default **Balanced** preset (`1080p · 60fps · 4 Mbps`, 2 s GOP) works well on 5 GHz LAN Wi-Fi. Over remote tunnels or weak Wi-Fi, switch to **Smooth & Eco** (`720p · 20fps · 1.2 Mbps`). On the multi-device **Monitor Wall**, prefer thumbnail polling or limit live streams to visible active devices so wireless ADB bandwidth and browser hardware decoder instances are not saturated.
- **Codec & hardware acceleration fallback**: Under `videoCodec: auto`, Pilotlight negotiates H.265 when all connected browsers support it and falls back automatically across hardware/software acceleration and down to H.264 if a browser or phone encoder fails. Open the **Diagnostics** drawer on the device card to inspect live codec, decoder mode, rendered FPS, decode latency, and dropped frames.
- **Unplugged screen-off loop**: Android `stay_awake` only takes effect while charging. Pilotlight temporarily extends short `screen_off_timeout` values to 30 minutes during casting (and restores the original value on disconnect) and circuit-breaks repeated sleep loops for 60 seconds; if you see a screen-guard warning in Diagnostics, plug in power or raise the phone's system sleep timeout.
