# Security Policy

**English** | [简体中文](SECURITY.zh-CN.md)

## Reporting a Vulnerability

If you discover a security issue in Pilotlight, please do not open a public GitHub issue. Report it privately via:

- **GitHub Security Advisories** in the `aidevjoe/pilotlight` repository
- **Email**: `aidevjoe@gmail.com`

Please include reproduction steps, affected version, and impact. Initial acknowledgement is provided within 72 hours.

## Security Design

- **L2 Script Sandbox**: Scripts execute in isolated Node.js child processes using `--permission` read-only flags, `CapabilityGateway` permission checks, rate limits, and `SIGKILL` timeout enforcement.
- **Outbound Network Protection**: Script HTTP requests and remote script market fetches enforce DNS-pinned address validation blocking loopback, private, link-local, and `198.18.0.0/15` proxy TUN Fake-IP ranges by default. In trusted local proxy TUN environments, enable **Allow Proxy Fake-IP (198.18.0.0/15)** under **Settings → Runtime & Data → Script Gateway** (off by default, takes effect immediately without restart) to allow public hostnames resolving to Fake-IPs; literal `198.18.x.x` IPs and private/loopback/metadata addresses remain blocked.
- **Authentication & CSRF**: Control plane authentication uses `HttpOnly; SameSite=Lax` Session Cookies (with `Origin` vs `Host` verification on write requests) plus optional Bearer API tokens and per-IP login rate limiting.
  - Browser sessions (including SSE `/api/events/stream` and Scrcpy WebSocket `/ws/scrcpy/*`) authenticate via `HttpOnly` Session Cookies; external API tokens are passed via the `Authorization: Bearer <token>` request header so credentials never appear in URLs, reverse-proxy access logs, or browser history.
- **Deployment Recommendations**:
  - Keep authentication enabled by default (do not set `PILOT_AUTH_DISABLED=true` on public or untrusted networks).
  - Place a reverse proxy with HTTPS (Nginx or Caddy) in front of port `8765` when exposing remotely.
  - Enable `PILOT_TRUST_PROXY=true` only behind a trusted reverse proxy.
