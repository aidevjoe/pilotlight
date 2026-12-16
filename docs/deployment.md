# Deployment & Security Operations

**English** | [简体中文](deployment.zh-CN.md)

This guide covers Docker Compose deployment on servers or NAS hosts, environment variables, HTTPS reverse proxies, authentication hardening, and backup/upgrade workflows.

## 1. Docker Compose Deployment

### Build & Run Locally

```bash
# Full image (Android / iOS + Headless): fetch Android assets first, then build
npm run assets:fetch
docker compose up -d --build

# Headless-only lightweight image (no Android assets, adb, or sharp needed):
docker build --build-arg PILOT_VARIANT=headless -t pilotlight:headless .
```

If npm registry access is slow in your build environment, pass the `NPM_REGISTRY` build arg (see comments in `docker-compose.yml`).

### Use Prebuilt Images

Multi-arch (`linux/amd64`, `linux/arm64`) images are published to GitHub Container Registry in two variants on every release:

- `ghcr.io/aidevjoe/pilotlight:latest` (and `:<version>`) — Full image with `adb`, Android device assets, and `sharp` template-matching dependencies (`PILOT_MODE=full`).
- `ghcr.io/aidevjoe/pilotlight:headless` (and `:<version>-headless`) — Slim Headless-only image without `adb`, device assets, or native vision dependencies (`PILOT_MODE=headless` built in).

```bash
docker compose pull
docker compose up -d
```

### Networking & Device Connectivity

- **Headless-only (NAS / server) deployments**: If you only run Headless (`"platforms": ["headless"]`) HTTP, protocol, or monitoring scripts, use the `:headless` image (or set `PILOT_MODE=headless`). Neither USB passthrough nor `network_mode: host` is needed—standard `-p 8765:8765` port mapping is sufficient.
- **LAN console access**: `docker run -p 8765:8765` binds all host interfaces so LAN devices can reach `http://<host-ip>:8765`. `docker-compose.yml` defaults to `127.0.0.1:8765:8765` (localhost only); change to `8765:8765` or `network_mode: host` if LAN access is needed.
- **LAN Android / iOS devices**: On Linux hosts, enable `network_mode: host` (or forward `ADB_SERVER_SOCKET` for Android) so the container can receive LAN mDNS multicast (`224.0.0.251:5353`) to automatically discover both Android Wireless Debugging (`_adb-tls-connect._tcp.local`, `_adb-tls-pairing._tcp.local`) and Swipt iOS (`_swipt._tcp.local`) devices directly without relying on `adb mdns`, host Swipt CLI config files, or `avahi-daemon`. If a host service occupies a port in `5555–5585` and causes a phantom `emulator-55xx offline` entry in `adb devices`, set `ADB_LOCAL_TRANSPORT_MAX_PORT=5554`.
- **ADB authorization persistence**: The Docker image sets `HOME=/data/runtime/home`, so the ADB RSA key (`~/.android/adbkey`) lives in the persisted runtime volume. Recreating or upgrading the container keeps phones authorized — no re-pairing needed. (Upgrading from an older image generates a new key once; authorize or re-pair each phone one time.) Keep `/data/runtime` mounted.
- **Mounting runtime assets**: You can mount a pre-verified host `./assets` directory read-only to `/app/assets` inside the container (only required for Android device control and OCR).

## 2. Environment Variables

All runtime settings can be injected via environment variables (see `docker-compose.yml`):

| Variable | Default | Description |
| --- | --- | --- |
| `PILOT_MODE` | `full` (`headless` in `:headless` image) | Runtime mode: `full` (devices + headless) or `headless` (hides device/casting/vision UI, skips Scrcpy & device schedule/patrol polling, treats Android assets as optional) |
| `PILOT_HOST` | Loopback (`0.0.0.0` in Docker) | Server bind address |
| `PILOT_PORT` | `8765` | Server listen port |
| `PILOT_RUNTIME_DIR` | `.runtime` (`/data/runtime` in Docker) | Persistence directory for SQLite DB, installed scripts, and run logs |
| `PILOT_SERVER_URL` | `http://127.0.0.1:8765` | Control plane base URL used by `pilot mcp` stdio MCP server |
| `PILOT_API_TOKEN` | _(unset)_ | Optional Bearer API token used by `pilot mcp` when server authentication is enabled |
| `TZ` | Host timezone (`UTC` in Docker) | IANA timezone (e.g., `Asia/Shanghai`, `America/New_York`) used for daily schedules and quiet hours; after changing `TZ` in Docker, toggle or re-save existing schedules to recalculate cached next-run times |
| `PILOT_REQUIRE_AUTH` | `true` | Enforce login authentication; when `false`, enforces auth once an admin account is initialized |
| `PILOT_ADMIN_USER` | `admin` | Username for non-interactive first-boot admin initialization |
| `PILOT_ADMIN_PASSWORD` | Empty | Password for non-interactive first-boot admin initialization (at least 8 characters); ignored if an admin already exists |
| `PILOT_AUTH_DISABLED` | `false` | Set to `true` to completely disable authentication (**never enable on public or untrusted networks**) |
| `PILOT_TRUST_PROXY` | `false` | Set to `true` only when running behind a reverse proxy so login rate limiting reads forwarded client IPs |
| `PILOT_ASSETS_DIR` | `./assets` | Directory containing runtime binary assets |
| `PILOT_ASSETS_BASE_URL` | GitHub Release default | Custom mirror prefix for `npm run assets:fetch` |
| `PILOT_ASSETS_REPO` | `aidevjoe/pilotlight` | GitHub `owner/repo` used by `npm run assets:fetch` when `PILOT_ASSETS_BASE_URL` is unset |
| `PILOT_ASSETS_TAG` | `assets-v1` | GitHub Release tag used by `npm run assets:fetch` when `PILOT_ASSETS_BASE_URL` is unset |
| `PILOT_ADB_PATH` | `adb` | Custom path to the `adb` binary if not on `PATH` |
| `PILOT_DEPLOY_MODE` | Auto-detected | Set to `docker` so the About page displays Docker upgrade commands instead of source commands |
| `PILOT_CONSOLE_URL` | `http://127.0.0.1:8765` | Control plane base URL used by `scripts/logs.sh` |
| `PILOT_MARKET_ALLOW_PRIVATE_NETWORKS` | `false` | Set to `1` to allow script market sources on private/LAN networks (disabled by default for SSRF protection) |

## 3. LAN HTTPS & Reverse Proxy (WebCodecs / WebSocket / SSE)

### Why HTTPS Is Required on LAN

Android Scrcpy live streaming relies on browser **WebCodecs (`VideoDecoder`)** for low-latency H.264 hardware decoding, and clipboard sync requires `navigator.clipboard`. Browsers restrict both APIs to **secure contexts (`https://` or `http://localhost` / `127.0.0.1`)**.

- Accessing the console over plain `http://<LAN-IP>:8765` still works, but **Android casting automatically falls back to screenshot polling** (no low-latency video stream or clipboard sync).
- Recommended LAN HTTPS setups:
  1. **Tailscale Serve (zero certificate maintenance)**: Run Tailscale Serve forwarding port `8765` to get a trusted HTTPS domain across all devices without exposing public ports.
  2. **Internal domain + Caddy Auto-HTTPS (NAS / Homelab)**: Use Caddy DNS-01 challenge for trusted Let's Encrypt certificates pointed at your host's LAN IP.
  3. **Offline private CA**: Use Caddy `tls internal` or a local CA and import the root certificate onto your devices.

### Reverse Proxy Requirements

When terminating HTTPS with Nginx or Caddy, make sure to:

1. **Enable WebSocket upgrades**: `/ws/` carries live screen and control streams; forward `Upgrade`/`Connection` headers and raise read timeouts (e.g., `3600s`).
2. **Disable SSE buffering**: `/api/` streams live logs and decision events; disable response buffering in Nginx or enable flush streaming in Caddy.
3. **Trust proxy headers**: Set `PILOT_TRUST_PROXY=true`.

### PWA Web Push & Deep Links

Pilotlight supports zero-dependency **Web Push (VAPID + `aes128gcm`)** under **Settings → Notifications → PWA Browser Push Devices**, and attaches clickable hash deep links (e.g. `/#/history/<runId>`, `/#/devices/<deviceId>`) to notifications.

- **LAN-only HTTPS works**: Web Push is delivered outbound from the Pilotlight server to the browser vendor's push gateway (Apple/Google/Mozilla), so your Pilotlight domain does **not** need to be exposed to the public internet—only the browser needs a trusted HTTPS certificate (e.g., DNS-01 Let's Encrypt or Tailscale Serve) and the server needs outbound HTTPS access.
- **External base URL (`publicBaseUrl`)**: Configure **Settings → Preferences → Public Base URL** (e.g. `https://pilot.example.com`) so external channels (Bark, Feishu, DingTalk, WeCom, Telegram, Webhook) and human-intervention alerts generate clickable links. PWA Web Push resolves deep links relative to its own origin automatically.
- **Platform matrix**:
  - **Desktop Chrome / Edge / Firefox / Safari**: Works directly in a normal browser tab or installed desktop PWA.
  - **Android Chrome / Edge**: Works in browser or installed PWA.
  - **iOS / iPadOS (16.4+)**: Must tap **Share → Add to Home Screen** in Safari first and enable push from the Home Screen PWA.

## 4. Authentication & Security Model

- **Dual-track auth**: The browser console uses admin username/password login with `HttpOnly; SameSite=Lax` session cookies (`Secure` on HTTPS, 14-day sliding expiration). External automations, scripts, and CLI tools can mint `Bearer` tokens under **Settings → Security → API Access Tokens** and authenticate via the `Authorization: Bearer <token>` header.
- **CSRF protection**: Cookie-authenticated state-changing requests validate same-origin headers.
- **Brute-force rate limiting**: 5 consecutive failed logins from the same IP within 5 minutes trigger an `HTTP 429` cooldown.
- **Outbound & Marketplace security**: Built-in SSRF protection strictly blocks private, loopback, link-local, and `198.18.0.0/15` proxy TUN Fake-IP ranges by default. In trusted local proxy TUN environments where public domains resolve to Fake-IPs, enable **Allow Proxy Fake-IP (198.18.0.0/15)** under **Settings → Runtime & Data → Script Gateway** (off by default, takes effect immediately without restart; never enable in public, multi-tenant, or untrusted-script deployments—literal `198.18.x.x` IPs and private/loopback/metadata addresses remain blocked). High-risk permissions (including `http.outbound`, `env.read`, and `ssh.exec`) are audited before script installation. `ctx.ssh.exec` targets a preconfigured SSH host under **Settings → SSH Hosts** (never an inline address or key), executes on the server side outside the L2 sandbox, blocks link-local and cloud-metadata addresses, and supports per-host script allowlists plus optional SHA-256 host-key pinning.
- **Append-Only Audit Log**: Authentication events, API tokens, env vars (including plaintext reveals), scripts, schedules, webhooks, devices, notifications, SSH profile management, SSH command executions (target host, full command, exit code, duration), and system configuration/backup changes are recorded in an append-only `audit_logs` table with automatic secret redaction (no delete/update APIs). View and export logs as JSON or CSV under **Settings → Audit Log** (`GET /api/audit`, `GET /api/audit/export`) and tune retention under **Settings → Runtime & Data**.
- **On-device agent exposure**: The agent on each phone listens on the LAN (`18080` HTTP / `18081` raw TCP for OCR, `18082` for wireless-debug port reporting) without authentication, and relies on your network boundary. Keep phones on a trusted LAN/VLAN and never forward these ports to the internet.

### Resetting a Forgotten Admin Password

Run the CLI command on the host or inside the container; all active sessions are invalidated immediately:

```bash
# From source
npm run cli -- auth:reset-password --password NewPassword123

# From built output / container
node apps/cli/dist/index.js auth:reset-password --password NewPassword123
```

## 5. Backup & Upgrades

All persistent state (SQLite database, installed script versions, configuration, and run history) lives under `PILOT_RUNTIME_DIR`.

- **Backup**: Briefly stop the server (or use `sqlite3 .backup` for online hot backup) before archiving `PILOT_RUNTIME_DIR` to avoid inconsistent WAL snapshots. You can also export and import complete workspace backups from **Settings → Runtime → Workspace Config Backup & Import** (`GET /api/system/config-backup` exports config-only `.json`, `?includeScripts=1` exports a `.zip` archive with `backup.json` + raw `scripts/*.zip` packages; `POST /api/system/config-backup/import` accepts both `.zip` and `.json`). **The exported bundle contains SSH private keys and passphrases in plaintext** (as well as API keys and webhook secrets)—store backup files with restrictive permissions (e.g. `chmod 600`), never commit them to source control, and treat them as secrets.
- **Upgrade**: Pull the latest code or Docker image and restart the server; built-in SQLite migrations run automatically. The on-device agent is updated automatically the next time each phone connects (compared by SHA-256 against `assets/android-agent.apk`), so no manual step is needed on the phones.
- **ADB keys**: Phones stay authorized across upgrades as long as `/data/runtime` is kept (keys live in `/data/runtime/home/.android`); include it in your backup. Upgrading from an image older than this layout generates a new key once — authorize or re-pair each phone one time.

## 6. AI / MCP Server Integration

Pilotlight exposes a native **Model Context Protocol (MCP)** JSON-RPC 2.0 endpoint so AI clients (Antigravity, Cursor, Claude, etc.) can inspect screens, capture multimodal screenshots, send gestures, author/debug scripts, inspect failure snapshots, and manage schedules.

- **Streamable HTTP (Recommended for Docker / NAS / Remote)**:
  - Endpoint: `POST http://<host>:8765/api/mcp`
  - Authentication: Create an API Bearer token in **Settings → Security** and pass `Authorization: Bearer <token>` (copy-ready JSON snippet is shown directly in **Settings → Security → AI / MCP Server Integration**).
- **Local stdio Bridge**:
  - For stdio-only local MCP clients, run `pilot mcp --url http://127.0.0.1:8765 --token <token>` (or configure `PILOT_SERVER_URL` and `PILOT_API_TOKEN`).
- **Available Tools (39)**: `pilot_status`, `pilot_list_devices`, `pilot_inspect_device` (supports `minScore`, normalized ROI `region`, same-frame multimodal `includeScreenshot`, and `includeHierarchy`), `pilot_screenshot_device`, `pilot_get_foreground`, `pilot_device_gesture` (`tap`, `long_click`, `double_click`, `swipe`, `back`, `home`, `press_key`, `input_text`, `wake`), `pilot_open_app` (`start`, `stop`, `restart`), `pilot_open_url`, `pilot_device_diagnose` (unified ADB/Swipt + OCR health probe with optional `reconnect` / `ensureOcr` / `forceRestartOcr` recovery), `pilot_match_template` (live or offline template matching against run artifacts, failure snapshots, or base64 screenshots), `pilot_list_scripts` (omits `sourceCode` by default unless `includeSource: true`), `pilot_get_script` (supports `includeSource` / `paths` and includes `versions`, `filePaths`, and `assets`), `pilot_get_script_asset`, `pilot_put_script_asset`, `pilot_save_script`, `pilot_install_zip` (full multi-file + asset ZIP install/upgrade with optional `expectedSha256` and `activate`), `pilot_import_http_script` (read-only HAR / cURL to `defineHeadlessScript` draft generator that extracts recognized request-header credentials as `ctx.env` references without persisting or returning their plaintext, and warns on potential query/body secrets), `pilot_script_store` (inspect/clean `ctx.store` KV state with TTL unwrapping and account namespaces), `pilot_toggle_script`, `pilot_rollback_script`, `pilot_delete_script`, `pilot_get_sdk_docs`, `pilot_eval_snippet` (supports `dryRun` and multimodal/text artifact return), `pilot_run_script` (supports `dryRun`, `busyPolicy`, and synchronous `waitSec`), `pilot_list_runs`, `pilot_get_run` (including structured `output`, `artifacts`, and log filtering by `levels`/`kinds`/`grep`/`frameRange`/cursors), `pilot_get_run_artifact`, `pilot_get_run_frame`, `pilot_get_run_health`, `pilot_retry_failed_batch`, `pilot_cancel_run`, `pilot_get_failure_snapshot`, `pilot_list_interventions`, `pilot_resolve_intervention`, `pilot_list_schedules`, `pilot_save_schedule`, `pilot_delete_schedule`, `pilot_list_env_vars`, and `pilot_upsert_env_var` (plaintext values are never returned; overwriting existing values requires `overwriteValue: true`). Also exposes MCP resource `pilotlight://sdk/types`.

## 7. External Webhooks, Payload Mapping & Sync Return

Webhooks created under **Settings → Security → External Webhooks** expose high-entropy secret endpoints (`POST / GET /api/webhooks/trigger/:secret`) to trigger bound scripts (including a specific multi-entry `entryId`) or schedules. They support **direct parameter passing**, **interactive third-party payload extraction**, **live test-request capture**, and **synchronous result return** for two-way integration with Home Assistant, Apple Shortcuts, n8n, Dify, GitHub, and chat bots.

- **Multi-format Body Parsing**: Automatically parses `application/json`, `application/x-www-form-urlencoded`, and `text/plain` payloads (up to 1 MB).
- **Two Parameter Modes (precedence: `defaultParams` < mode merge < explicit rules)**:
  - `passthrough` (default): Forwards top-level JSON/form/query fields directly into script `params` (while still merging nested `body.params` / `?params=<JSON>` when supplied and stripping reserved control keys `targetId`, `waitSec`, and `params`). Optional rules can still rename or coerce specific fields.
  - `rules`: Strict allowlist mode—passes only `defaultParams` plus fields extracted by explicit extraction rules. In this mode, control overrides (`targetId` and `waitSec`) are accepted via URL query parameters only (`?targetId=...&waitSec=...`) so third-party POST body fields never conflict.
  - Extraction rules support structured sources with safe dot-paths and numeric array indexing (`body.data.items.0.id`, `query.action`, `header.X-Event`, `rawBody`, `$body`, `$query`), type coercion (`auto` / `string` / `number` / `boolean` / `json`), fallback `defaultValue`, and `required` validation (returning `HTTP 400` with `WEBHOOK_PARAM_MISSING` or `WEBHOOK_PARAM_INVALID`). Prototype-pollution keys are rejected and sensitive headers (`Cookie`, `Authorization`, `Proxy-Authorization`) are blocked from mapping.
- **Live Test-Request Capture**: When editing a webhook in extraction mode, click **Wait for a test request** (`POST /api/webhooks/:id/capture/start`, inspected via `GET /api/webhooks/:id/capture` and cancelled via `DELETE /api/webhooks/:id/capture`) to intercept one real incoming trigger request for 60 seconds without executing the script or incrementing `triggerCount`. Sensitive headers are scrubbed before capture, and the captured JSON/query/header fields can be clicked directly in the console to generate extraction rules.
- **Execution & Response Modes**:
  - Choose between **background execution** (`defaultWaitSec = 0`, returns `HTTP 202` immediately) or **waiting for result** (`defaultWaitSec` up to `120` seconds). Callers can override per request via URL query `?waitSec=...` (and body `waitSec` in `passthrough` mode; `waitSec=0` forces background execution). If a run does not finish before the timeout, Pilotlight returns `HTTP 202` with `timedOut: true` and `runId` (plus `batchId` for multi-account fan-out) while execution continues in the background.
  - Completed synchronous triggers support three response formats (for both script and schedule webhooks, including multi-account fan-out batches that wait for all accounts, aggregate numeric output metrics, and include `batchRuns`):
    - `standard` (default): Full execution details (`ok`, `status`, `runId`, `durationMs`, `summary`, `output`, `artifacts` with download URLs, etc.).
    - `output`: Returns the raw JSON object from `ctx.run.setOutput(...)` directly on success, or `HTTP 500` with structured error details on failure.
    - `template`: Renders a custom template and returns `HTTP 200` on both success and failure so callers can embed status via `{{ok}}`, `{{status}}`, and `{{error}}` alongside `{{runId}}`, `{{durationMs}}`, `{{output.*}}`, `{{summary.*}}`, and `{{artifacts.0.url}}` (JSON-shaped templates automatically escape interpolated strings and respond with `application/json`; non-JSON templates fall back to `text/plain`).
- **Secret-Safe Auditing & Config Backup**: Audit records log only mapped parameter key names (`mappedParamKeys`) without persisting raw payload values or secrets; workspace backup and import preserve all extraction rules and response settings.
