# Frequently Asked Questions (FAQ)

**English** | [简体中文](faq.zh-CN.md)

## 1. Startup fails with `Cannot find module 'node:sqlite'`
Pilotlight requires Node.js 24's built-in `node:sqlite` and `--permission` sandbox. Upgrade to **Node.js >= 24.0.0** (run `nvm use` in the repo root to pick up `.nvmrc`).

## 2. Missing `u2.jar` / `scrcpy-server` / `android-agent.apk` after cloning
Device binary assets are excluded from Git to keep the repository lightweight. Run:

```bash
npm run assets:fetch
```

This downloads and SHA-256 verifies all assets listed in `assets/manifest.json`. In offline environments, place the files in `assets/` manually and run `npm run verify:assets`.

## 3. Android wireless debugging fails to connect or drops frequently
- Ensure the phone and host are on the same LAN and `adb tcpip 5555` (or Wireless Debugging) is enabled.
- When deploying with Docker on Linux, use `network_mode: host` so bridged container networking does not block device connections.
- Verify `adb devices` on the host first, then reconnect in the console.

## 4. iOS device not discovered or reports Swipt API unreachable
- Ensure [Swipt](https://github.com/swipt-automation/swipt) is installed, running, and serving on the same LAN.
- Pilotlight discovers iOS devices directly via LAN mDNS multicast (`224.0.0.251:5353`, `_swipt._tcp.local`) without reading any Swipt CLI config file. When running in Docker on Linux, enable `network_mode: host` so mDNS multicast reaches the container; bridged Docker networks block multicast discovery.
- If Swipt has authentication enabled (`auth=1`), scan results mark the device as **Token Required** — enter the full address with token (`http://<token>@host:port`) when adding the device.
- Prefer a static LAN IP with port (e.g., `192.168.1.100:45605` or `http://<host>:<port>`) over `.local` hostnames if your router or container environment does not resolve `.local` reliably.

## 5. Script Marketplace source is empty or reports `index.json` not found
- **Local directory source**: Scans for `index.json` or valid script `.zip` packages. Point it at the build output folder (e.g., `dist/`) rather than the script source root.
- **GitHub repository source**: Pilotlight probes the latest GitHub Release `index.json`, GitHub Pages, and `main/dist/index.json` in order. Pushing a Git tag alone does not create a Release—make sure a GitHub Release exists with `index.json` and `.zip` assets attached.
- **Local proxy / TUN mode**: Public domains resolving to `198.18.0.0/15` Fake-IPs are blocked by default for SSRF protection. If you run Pilotlight behind a trusted local proxy TUN, start it with `PILOT_BLOCK_PROXY_FAKE_IP=false`. If you subscribe to a self-hosted private/LAN registry, start Pilotlight with `PILOT_MARKET_ALLOW_PRIVATE_NETWORKS=1`.

## 6. Forgot the admin password
Reset it from the host or inside the container (all existing sessions are immediately invalidated):

```bash
npm run cli -- auth:reset-password --password NewPassword123
```

## 7. Why does Android casting fall back to Screenshot Polling over LAN HTTP?
Android Scrcpy streaming uses browser **WebCodecs (`VideoDecoder`)**, which browsers restrict to secure contexts (`https://` or `http://localhost` / `127.0.0.1`). Accessing via `http://<LAN-IP>:8765` automatically falls back to polling. For full low-latency casting on LAN devices, configure HTTPS as described in [Deployment & Security — LAN HTTPS & Reverse Proxy](deployment.md#3-lan-https--reverse-proxy-webcodecs--websocket--sse) (Tailscale Serve or Caddy Auto-HTTPS recommended).

## 8. Can I run Pilotlight without any Android or iOS phone (Headless mode)?
Yes. Declare `"platforms": ["headless"]` in a script's `manifest.json` (or choose **Headless** mode when creating a script in the console) to run and schedule HTTP, webhook, or monitoring tasks directly inside the L2 sandbox with zero physical devices attached:

- No ADB installation, Android binary assets, USB passthrough, or Docker `network_mode: host` is required for Headless-only deployments.
- Headless scripts have full access to `ctx.http` (including `createSession` with `CookieJar` and retries), `ctx.env` (managed multi-account credentials with automatic log redaction), `ctx.crypto`, `ctx.store`, and `ctx.notify`, and can be scheduled via Time Window, Fixed Interval, or Cron expressions.
- Calling `ctx.device.*` or `ctx.screen.*` inside a headless run throws `UNSUPPORTED_IN_HEADLESS`. If a headless script needs a phone to refresh an expired cookie or pass a verification check, return `{ status: "blocked" }` and configure **Cross-Modal Recovery** on the schedule to automatically trigger a device recovery script and retry.
