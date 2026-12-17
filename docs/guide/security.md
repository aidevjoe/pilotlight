# Security & Reverse Proxy

This guide covers LAN HTTPS reverse proxy requirements for low-latency casting and PWA Web Push, Pilotlight's authentication & audit model, and admin password recovery.

## 1. LAN HTTPS & Reverse Proxy (WebCodecs / WebSocket / SSE)

### Why HTTPS Is Required on LAN

Android Scrcpy live streaming relies on browser **WebCodecs (`VideoDecoder`)** for low-latency H.264 hardware decoding, and clipboard sync requires `navigator.clipboard`. Browsers restrict both APIs to **secure contexts (`https://` or `http://localhost` / `127.0.0.1`)**.

::: warning Plain HTTP over LAN
Accessing the console over plain `http://<LAN-IP>:8765` still works, but **Android casting automatically falls back to screenshot polling** (no low-latency video stream or clipboard sync).
:::

Recommended LAN HTTPS setups:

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

## 2. Authentication & Security Model

- **Dual-track auth**: The browser console uses admin username/password login with `HttpOnly; SameSite=Lax` session cookies (`Secure` on HTTPS, 14-day sliding expiration). External automations, scripts, and CLI tools can mint `Bearer` tokens under **Settings → Security → API Access Tokens** and authenticate via the `Authorization: Bearer <token>` header.
- **CSRF protection**: Cookie-authenticated state-changing requests validate same-origin headers.
- **Brute-force rate limiting**: 5 consecutive failed logins from the same IP within 5 minutes trigger an `HTTP 429` cooldown.
- **Outbound & Marketplace security**: Built-in SSRF protection strictly blocks private, loopback, link-local, and `198.18.0.0/15` proxy TUN Fake-IP ranges by default. In trusted local proxy TUN environments where public domains resolve to Fake-IPs, enable **Allow Proxy Fake-IP (198.18.0.0/15)** under **Settings → Runtime & Data → Script Gateway** (off by default, takes effect immediately without restart; never enable in public, multi-tenant, or untrusted-script deployments—literal `198.18.x.x` IPs and private/loopback/metadata addresses remain blocked). High-risk permissions (including `http.outbound`, `env.read`, and `ssh.exec`) are audited before script installation. `ctx.ssh.exec` targets a preconfigured SSH host under **Settings → SSH Hosts** (never an inline address or key), executes on the server side outside the L2 sandbox, blocks link-local and cloud-metadata addresses, and supports per-host script allowlists plus optional SHA-256 host-key pinning.
- **Append-Only Audit Log**: Authentication events, API tokens, env vars (including plaintext reveals), scripts, schedules, webhooks, devices, notifications, SSH profile management, SSH command executions (target host, full command, exit code, duration), and system configuration/backup changes are recorded in an append-only `audit_logs` table with automatic secret redaction (no delete/update APIs). View and export logs as JSON or CSV under **Settings → Audit Log** (`GET /api/audit`, `GET /api/audit/export`) and tune retention under **Settings → Runtime & Data**.

::: danger On-device agent network exposure
The agent on each phone listens on the LAN (`18080` HTTP / `18081` raw TCP for OCR, `18082` for wireless-debug port reporting) without authentication, and relies on your network boundary. Keep phones on a trusted LAN/VLAN and never forward these ports to the internet.
:::

## 3. Resetting a Forgotten Admin Password

Run the CLI command on the host or via `docker exec`; all active sessions are invalidated immediately:

::: code-group

```bash [Docker]
docker exec pilotlight node apps/cli/dist/index.js auth:reset-password --password NewPassword123
```

```bash [From Source]
npm run cli -- auth:reset-password --password NewPassword123
```

:::

::: tip Avoid Shell History Leaks
Pass `--password-stdin` instead of `--password` to pipe the new password via standard input without recording it in your shell history (e.g., `printf '%s' 'NewPassword123' | docker exec -i pilotlight node apps/cli/dist/index.js auth:reset-password --password-stdin`).
:::
