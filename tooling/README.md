# @pilotlight-dev/script-toolchain

**English** | [简体中文](https://github.com/aidevjoe/pilotlight/blob/main/tooling/README.zh-CN.md)

Official CLI toolchain, TypeScript SDK declarations, and repository scaffolding for authoring, testing, and publishing automation scripts for [Pilotlight](https://github.com/aidevjoe/pilotlight).

> Requires **Node.js >= 24**.

## Quick Start

Create a standalone script repository in one command:

```bash
npx @pilotlight-dev/script-toolchain init my-scripts
cd my-scripts
```

Generate your first script, headless script, or multi-entry app suite:

```bash
# Single-entry device script
npm run new -- alice.daily-sign

# Headless (no-device) protocol/patrol script
npm run new -- alice.api-monitor --headless --mode cooldown

# Multi-entry suite sharing common utilities
npm run new -- alice.myshop-suite --suite --platforms android,ios
```

## CLI Commands

All commands are exposed via the `pilot-scripts` binary and wired into the generated `package.json`:

| Command | Description |
| --- | --- |
| `pilot-scripts init <name>` | Scaffold a new script repository, install dependencies, and install the Agent Skill |
| `pilot-scripts new <id>` | Generate a single script, `--headless` no-device script, or `--suite` multi-entry skeleton |
| `pilot-scripts validate` | Validate every `scripts/*/manifest.json` and optional `compat-releases.json` against the Pilotlight schema |
| `pilot-scripts build` | Bundle scripts with `esbuild`, package ZIP archives, compute SHA-256, merge `compat-releases.json`, and generate `dist/index.json` |
| `pilot-scripts build --flat` | Output `dist/index.json` and `dist/*.zip` flatly for GitHub Releases |
| `pilot-scripts dev:run` | Run a script locally with mocked device/screen nodes or in `--headless` mode (no phone required) |
| `pilot-scripts dev:inspect` | Capture live UI hierarchy and OCR nodes from a device connected to Pilotlight |
| `pilot-scripts dev:push` | Bundle, push, and dry-run a script on a connected device (`--device`) or in `--headless` mode via Pilotlight |
| `pilot-scripts release` | Bump `manifest.json` version (and optional `--min-pilot <x.y.z>` / `--clear-min-pilot`), run checks/flat-build, and tag/push for GitHub Releases (`--check`, `--push`) |
| `pilot-scripts sync-sdk` | Pull the latest `@pilot/script-sdk` type declarations from a running Pilotlight server |
| `pilot-scripts skill:install` | Install or refresh the bundled AI Agent Skill (`.agents/skills/pilotlight-script-dev`) |
| `pilot-scripts doctor` | Verify repository structure and bundled SDK types |

## Local Development & Verification

```bash
# Zero-device mock run (device script or headless script)
npm run dev:run -- scripts/daily-sign --texts "Sign In,Confirm" --params '{"dryRun":true}'
npm run dev:run -- scripts/api-monitor --headless --env '{"API_TOKEN":"demo"}'

# HTTP / screen fixture replay, recording & CI assertions (exit code 2 on assertion failure)
npm run dev:run -- scripts/api-monitor --headless --http-record fixtures/http.json
npm run dev:run -- scripts/api-monitor --headless --http-mock fixtures/http.json --strict-http-mock --expect-status success --expect-output '{"ok":true}' --expect-http-calls ">=1"
npm run dev:run -- scripts/daily-sign --screen-mock fixtures/screen.json --expect-status success

# Live device inspection & hot-push dry run (requires running Pilotlight server)
npm run dev:inspect -- android:m20 --ocr auto
npm run dev:push -- scripts/daily-sign --device android:m20 --dry-run
npm run dev:push -- scripts/api-monitor --headless --dry-run

# Full validation + TypeScript check + bundle
npm run check
```

## Publishing to GitHub Releases

Repositories created with `init` include `.github/workflows/release.yml`, which runs `pilot-scripts build --flat` and uploads `dist/index.json` and `dist/*.zip` as GitHub Release assets.

1. Bump `version` in `manifest.json` (or run `npm run release -- scripts/<name> minor --min-pilot <x.y.z>` when raising the minimum host version; add a sibling `compat-releases.json` if you want older Pilotlight users to keep installing the previous compatible release automatically).
2. Push a matching Git tag:
   ```bash
   git tag -a v1.0.0 -m "Release v1.0.0"
   git push origin v1.0.0
   ```
3. In Pilotlight Console (**Scripts → Script Market → Add Source**), paste the repository URL:
   ```text
   https://github.com/<owner>/<repo>
   ```
   Pilotlight automatically discovers `releases/latest/download/index.json`, verifies SHA-256 digests, and supports one-click upgrades.

## Updating the Toolchain & SDK Types

```bash
npm update @pilotlight-dev/script-toolchain
npm run skill:install
```

Type declarations for `@pilot/script-sdk` ship inside this package and are automatically mapped via `tsconfig.base.json`. To preview unreleased APIs from a local Pilotlight server:

```bash
npm run sync:sdk -- --url http://127.0.0.1:8765
```

## Environment Variables

All CLI commands automatically load `.env` and `.env.local` from your script repository root (shell environment variables take precedence):

| Variable | Default | Description |
| --- | --- | --- |
| `PILOT_URL` | `http://127.0.0.1:8765` | Target Pilotlight server URL for `dev:inspect`, `dev:push`, and `sync-sdk` |
| `PILOT_TOKEN` | Empty | Unified Bearer API token for `dev:inspect`, `dev:push`, and `sync-sdk` when authentication is enabled |
| `PILOT_API_TOKEN` | Empty | Legacy alias for `PILOT_TOKEN` (kept for backward compatibility) |
| `PILOT_VERSION` | `0.0.0-local` | Mock host version injected into `ctx.run.pilotVersion` during local `dev:run` execution |

## Documentation

- [Manifest Specification (`manifest.json`)](https://github.com/aidevjoe/pilotlight/blob/main/tooling/docs/MANIFEST.md)
- [SDK Guide (`@pilot/script-sdk`)](https://github.com/aidevjoe/pilotlight/blob/main/tooling/docs/SDK_GUIDE.md)
- [Script Development Overview](https://github.com/aidevjoe/pilotlight/blob/main/docs/script-development.md)

## License

[Apache-2.0](https://github.com/aidevjoe/pilotlight/blob/main/LICENSE)
