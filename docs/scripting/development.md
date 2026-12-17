# Script Development & Distribution

Pilotlight stays generic and business-agnostic; all automations are written with `@pilot/script-sdk` and run inside an **L2 isolated subprocess sandbox**.

::: tip New to Pilotlight Scripting?
Start with [Run Your First Script](/scripting/first-script) (5-minute walkthrough), or jump to [Common Recipes](/scripting/recipes) for copy-pasteable Multi-Account, Interactive Approval, BYOK AI, and Remote SSH examples.
:::

## Four Development Workflows

| Workflow | Best For | Key Steps |
| --- | --- | --- |
| **1. AI-Assisted via MCP** | Fastest zero-to-one authoring & self-healing debugging | Connect Cursor / Claude / Codex / Antigravity to `/api/mcp` → inspect screen & eval snippets → save & fix from failure snapshots (see [Develop with AI](/scripting/ai-workflow)) |
| **2. In-Browser Code Editor** | Quick device or headless scripts and interactive debugging | **Scripts → My Scripts → New Script** (SDK `ctx.*` & JSON Schema autocomplete, real-time lint & Quick Fix, folding, split-pane live snippet eval) → Save & Dry-Run → export ZIP anytime |
| **3. Standalone Script Repo (`@pilotlight-dev/script-toolchain`)** | Multi-entry suites, Git version control, team workflows | `npx @pilotlight-dev/script-toolchain init my-scripts` → `npm run build` (`dist/index.json` + `.zip`) → add local folder source in Marketplace |
| **4. Public / Private Marketplace Source** | Sharing or syncing scripts across hosts | Push a `v*` tag to run `pilot-scripts build --flat` and attach to GitHub Release → paste the GitHub repo URL in Marketplace for one-click install/upgrade with SHA-256 verification |

## Choose the Right Entry Helper

Pilotlight ships three entry helpers from `@pilot/script-sdk`:

| Helper | Target | Compile-Time Context |
| --- | --- | --- |
| `defineHeadlessScript` | Pure HTTP, SSH, protocol, or monitoring tasks (`"platforms": ["headless"]`) | Omits `ctx.device`, `ctx.screen`, `ctx.waitForHuman` so accidental device calls fail at type-check |
| `defineDeviceScript` | Android / iOS UI automation (`"platforms": ["android", "ios"]`) | Full device + screen + human takeover APIs |
| `defineScript` | Dual-mode scripts branching on `ctx.run.targetKind` | All APIs available (calling `ctx.device.*` / `ctx.screen.*` in headless throws `UNSUPPORTED_IN_HEADLESS`) |

## Permission Model (Least Privilege)

Every script must declare required capabilities in `manifest.json`. Undeclared calls are blocked by `CapabilityGateway` (full risk tiers in [Manifest Specification](/scripting/manifest)):

- **Device & Vision**: `device.read`, `device.input`, `device.shell` (high risk), `ocr.read`
- **Storage & Notifications**: `kv.rw`, `notify.send` (covers both `ctx.notify.send` and `ctx.interact.*` approvals)
- **Env Credentials (allowlist required via `accountEnv` or `allowedEnv`)**: `env.read`, `env.status`, `env.write` (high risk; auto-redacted; in-memory during dry-run)
- **Network, AI & Remote**: `http.outbound` (high risk; DNS pinning + SSRF guard), `ai.invoke` (BYOK model pool; `ctx.ai.capabilities()` is free), `ssh.exec` (high risk; named hosts with TOFU host-key pinning & audit log)

::: warning Local Proxy TUN Fake-IP Mode
`http.outbound` blocks `198.18.0.0/15` proxy Fake-IPs by default for SSRF protection. If you run behind a trusted local proxy TUN, enable **Allow Proxy Fake-IP (198.18.0.0/15)** under **Settings → Runtime & Data → Script Gateway**.
:::

## Import Headless Scripts from HAR / cURL

Writing protocol scripts from scratch is optional: click **Import HAR / cURL** in **Scripts → My Scripts** (or call the read-only MCP tool `pilot_import_http_script`) to convert browser DevTools cURL snippets (Bash/POSIX & Windows cmd) or `.har` captures (up to 10 MB) into a runnable `defineHeadlessScript` draft:

- Automatically filters static assets, `OPTIONS` preflights, and analytics noise; HAR response bodies are never returned or logged.
- Injects cookies via `ctx.http.createSession({ cookies })` / `session.setCookie(...)` instead of raw `headers.Cookie`, and suggests `impersonate` (`"chrome" | "firefox" | "okhttp" | "ios18"`) based on `User-Agent`.
- Optionally saves recognized request-header credentials straight into the Env Center via a one-time server-side session without exposing plaintext to the browser, and flags potential secrets in query params or bodies for manual review.

## Local CLI Debugging & Releasing

Script repositories created with `npx @pilotlight-dev/script-toolchain init` work completely offline for mock runs (`npm run dev:run`, including `--headless`) and packaging (`npm run check`):

::: code-group

```bash [Script Toolchain CLI]
npm run new -- alice.api-patrol --headless
npm run dev:run -- scripts/api-patrol --headless
npm run dev:push -- scripts/api-patrol --headless --dry-run
npm run release -- scripts/api-patrol patch --push
```

```bash [Server CLI]
npm run cli -- run --headless --script <id>
npm run cli -- run --device <id> --script <id>
```

:::

When connecting a standalone script repo to a live Pilotlight server for device inspection (`npm run dev:inspect`), hot-push dry runs (`npm run dev:push`), or SDK type sync (`npm run sync:sdk`):

1. Copy `.env.example` to `.env.local` (ignored by Git) in your script repository root:
   - `PILOT_URL`: Pilotlight server URL (defaults to `http://127.0.0.1:8765`)
   - `PILOT_TOKEN`: Bearer API token created under **Settings → Security → API Access Tokens** (optional when auth is disabled)
2. CLI flags (`--url`, `--token`) and exported shell variables always take precedence over `.env.local`.
3. Use `npm run release -- --check` in CI to ensure modified scripts bumped their `manifest.json` version.

::: tip Host Version Compatibility
When a script uses newly added SDK capabilities or permissions, declare `"minPilotVersion": "<x.y.z>"` in `manifest.json`. Older hosts reject incompatible ZIPs before bundling with `INCOMPATIBLE_PILOT_VERSION`, while marketplace sources can provide `compat-releases.json` (`compatReleases`) so older hosts automatically install the highest compatible release. For progressive enhancement, check `ctx.run.pilotVersion` or feature-detect methods (`typeof ctx.xxx === "function"`).
:::

## About the `tooling/` Directory

The `tooling/` directory in this repository is published to npm as [`@pilotlight-dev/script-toolchain`](https://github.com/aidevjoe/pilotlight/blob/main/tooling/README.md). It provides the project scaffold (`tooling/template`), bundled SDK types (`tooling/sdk-types`), local runner, and marketplace packager. Keeping it in the main repo lets `npm run check:sync` enforce strict alignment between SDK types, docs, and templates on every change.

- Next: [Develop with AI](/scripting/ai-workflow) · [Common Recipes](/scripting/recipes) · [SDK Reference](/scripting/sdk-reference) · [Manifest Specification](/scripting/manifest)
- Toolchain CLI docs: [`tooling/README.md`](https://github.com/aidevjoe/pilotlight/blob/main/tooling/README.md) ([简体中文](https://github.com/aidevjoe/pilotlight/blob/main/tooling/README.zh-CN.md))
