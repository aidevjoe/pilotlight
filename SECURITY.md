# Security Policy

**English** | [简体中文](SECURITY.zh-CN.md)

## Reporting a Vulnerability

If you discover a security issue in Pilotlight, please do not open a public GitHub issue. Report it privately via:

- **GitHub Security Advisories** in the `aidevjoe/pilotlight` repository
- **Email**: `aidevjoe@gmail.com`

Please include reproduction steps, affected version, and impact. Initial acknowledgement is provided within 72 hours.

## Security Design

- **L2 Script Sandbox**: Scripts execute in isolated Node.js child processes using `--permission` read-only flags, `CapabilityGateway` permission checks, rate limits, and `SIGKILL` timeout enforcement.
- **Outbound Network Protection**: Script HTTP requests and remote script market fetches enforce DNS-pinned address validation blocking loopback, private, and link-local ranges by default. Public hostnames resolving to `198.18.0.0/15` (proxy TUN Fake-IP space) are allowed by default so local proxy environments work out of the box; set `PILOT_BLOCK_PROXY_FAKE_IP=1` to strictly block them as well.
- **Authentication & CSRF**: Control plane authentication uses `HttpOnly; SameSite=Lax` Session Cookies (with `Origin` vs `Host` verification on write requests) plus optional Bearer API tokens and per-IP login rate limiting.
  - For browser sessions (including SSE `/api/events/stream` and Scrcpy WebSocket `/ws/scrcpy/*`), prefer `HttpOnly` Session Cookies over `?token=` query parameters so credentials are not exposed in reverse-proxy access logs or browser history.
- **Deployment Recommendations**:
  - Keep `PILOT_REQUIRE_AUTH=true` enabled.
  - Place a reverse proxy with HTTPS (Nginx or Caddy) in front of port `8765` when exposing remotely.
  - Enable `PILOT_TRUST_PROXY=true` only behind a trusted reverse proxy.
