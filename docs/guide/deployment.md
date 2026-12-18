# Deployment & Environment Variables

This guide covers Docker Compose deployment on servers or NAS hosts, all runtime environment variables, and backup/upgrade workflows. For HTTPS reverse proxies, authentication, MCP integration, and external webhooks, see [Security & Reverse Proxy](/guide/security), [AI & MCP Integration](/guide/mcp), and [External Webhooks](/guide/webhooks).

## 1. Docker Deployment

### One-Command Quick Start (`docker run`)

Multi-arch (`linux/amd64`, `linux/arm64`) prebuilt images are published to GitHub Container Registry in two variants:

- **`ghcr.io/aidevjoe/pilotlight:latest`** (and `:<version>`): Full image with `adb`, Android device assets, and `sharp` (`PILOT_MODE=full`, supports Android, iOS, and Headless scripts).
- **`ghcr.io/aidevjoe/pilotlight:headless`** (and `:<version>-headless`): Lightweight pure-Headless image with `PILOT_MODE=headless` built in (no `adb`, no Android assets, no `sharp`; **all Android/iOS device features are hidden**).

::: code-group

```bash [Full Image (Android / iOS + Headless)]
docker run -d --name pilotlight --restart unless-stopped \
  -p 8765:8765 \
  -e TZ=UTC \
  -v pilotlight_data:/data/runtime \
  ghcr.io/aidevjoe/pilotlight:latest
```

```bash [Headless Image (No Devices)]
docker run -d --name pilotlight --restart unless-stopped \
  -p 8765:8765 \
  -e TZ=UTC \
  -v pilotlight_data:/data/runtime \
  ghcr.io/aidevjoe/pilotlight:headless
```

:::

Open `http://localhost:8765` (or `http://<host-ip>:8765`) in your browser to finish the first-time admin setup.

### Docker Compose (Recommended for Production)

For reproducible upgrades, custom environment variables, or Linux `network_mode: host` LAN device discovery, use `docker-compose.yml`:

```bash
docker compose pull
docker compose up -d
```

### Build Locally from Source

::: code-group

```bash [Full Image (Devices + Headless)]
# Fetch Android runtime assets first, then build
npm run assets:fetch
docker compose up -d --build
```

```bash [Headless-Only Lightweight Image]
# No Android assets, adb, or sharp needed
docker build --build-arg PILOT_VARIANT=headless -t pilotlight:headless .
```

:::

::: tip Slow npm registry during Docker build?
Pass the `NPM_REGISTRY` build argument to use a faster mirror (see comments in `docker-compose.yml`).
:::



### Networking & Device Connectivity

- **Pure Headless (NAS / server) deployments**: If you only run device-free (`"platforms": ["headless"]`) HTTP, protocol, or SSH scripts—with **no Android or iOS devices**—use the `:headless` image (or set `PILOT_MODE=headless`). Neither USB passthrough nor `network_mode: host` is needed; standard `-p 8765:8765` port mapping is sufficient.
- **LAN console access**: `docker run -p 8765:8765` binds all host interfaces so LAN devices can reach `http://<host-ip>:8765`. `docker-compose.yml` defaults to `127.0.0.1:8765:8765` (localhost only); change to `8765:8765` or `network_mode: host` if LAN access is needed.
- **LAN Android / iOS devices**: Requires `PILOT_MODE=full` (`:latest` image). On Linux hosts, enable `network_mode: host` (or forward `ADB_SERVER_SOCKET` for Android) so the container can receive LAN mDNS multicast (`224.0.0.251:5353`) to automatically discover both Android Wireless Debugging (`_adb-tls-connect._tcp.local`, `_adb-tls-pairing._tcp.local`) and Swipt iOS (`_swipt._tcp.local`) devices directly without relying on `adb mdns`, host Swipt CLI config files, or `avahi-daemon`. If a host service occupies a port in `5555–5585` and causes a phantom `emulator-55xx offline` entry in `adb devices`, set `ADB_LOCAL_TRANSPORT_MAX_PORT=5554`.
- **ADB authorization persistence**: The Docker image sets `HOME=/data/runtime/home`, so the ADB RSA key (`~/.android/adbkey`) lives in the persisted runtime volume. Keep `/data/runtime` mounted so recreating or upgrading the container keeps phones authorized without re-pairing.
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

## 3. Backup & Upgrades {#backup-upgrades}

All persistent state (SQLite database, installed script versions, configuration, and run history) lives under `PILOT_RUNTIME_DIR`.

- **Backup & Storage Health**: Briefly stop the server (or use `sqlite3 .backup` for online hot backup) before archiving `PILOT_RUNTIME_DIR` to avoid inconsistent WAL snapshots. You can also export and import complete workspace backups from **Settings → Data & Backup → Workspace Config Backup & Import** (`GET /api/system/config-backup` exports config-only `.json`, `?includeScripts=1` exports a `.zip` archive with `backup.json` + raw `scripts/*.zip` packages; `POST /api/system/config-backup/import` accepts both `.zip` and `.json`), and inspect SQLite/directory disk usage, stale schedules, or run one-click space cleanup (`GET /api/system/storage-health`, `POST /api/system/storage-reclaim`) on the same page.
- **Upgrade**: Pull the latest code or Docker image and restart the server; built-in SQLite migrations run automatically. The on-device agent is updated automatically the next time each phone connects (compared by SHA-256 against `assets/android-agent.apk`), so no manual step is needed on the phones.
- **ADB keys**: Phones stay authorized across upgrades as long as `/data/runtime` is kept (keys live in `/data/runtime/home/.android`); include it in your backup.

::: warning Treat exported backups as secrets
The exported backup archive contains SSH private keys and passphrases in plaintext, as well as API keys and webhook secrets. Store backup files with restrictive permissions (e.g., `chmod 600`) and never commit them to source control.
:::
