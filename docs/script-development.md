# Script Development & Distribution

**English** | [简体中文](script-development.zh-CN.md)

Pilotlight stays generic and business-agnostic; all task-specific automations are authored with `@pilot/script-sdk` and executed inside an **L2 isolated subprocess sandbox**.

## Three Development Workflows

| Workflow | Best For | Key Steps |
| --- | --- | --- |
| **1. In-Browser Code Editor** | Quick single-file scripts and prototyping | **Scripts → My Scripts → New Script** → pick a template → Save & Dry-Run → export ZIP anytime |
| **2. Standalone Script Repo (`@pilotlight-dev/script-toolchain`)** | Multi-entry suites, Git version control, team workflows | `npx @pilotlight-dev/script-toolchain init my-scripts` → `npm run build` (`dist/index.json` + `.zip`) → add local folder source in Marketplace |
| **3. Public / Private Marketplace Source** | Sharing or syncing scripts across hosts | Push a `v*` tag to run `pilot-scripts build --flat` and attach to GitHub Release → paste the GitHub repo URL in Marketplace for one-click install/upgrade with SHA-256 verification |

## Minimal Script Example

```ts
import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    const size = await ctx.device.size();
    const app = await ctx.device.currentApp();
    ctx.log.info("Current device info", { size, app });

    // Locate a UI/OCR node containing target text and tap it
    const hit = await ctx.screen.find({ textContains: "Settings" });
    if (hit) {
      await ctx.device.click(hit.center.x, hit.center.y);
      return { status: "done", summary: `Tapped Settings (${app} ${size.width}x${size.height})` };
    }

    return { status: "skipped", summary: "Settings entry not found" };
  },
});
```

## Permission Model (Least Privilege)

Every script must declare required capabilities in `manifest.json`. Undeclared calls are rejected by `CapabilityGateway` (see [`tooling/docs/MANIFEST.md`](../tooling/docs/MANIFEST.md) for the authoritative spec and risk tiers):

- `device.read`: Read screen dimensions, foreground app, screenshots, and UI tree
- `device.input`: Tap, swipe, press keys, input text, and start/stop apps
- `device.shell`: Execute controlled device shell commands (high risk)
- `ocr.read`: Run OCR text and coordinate recognition
- `kv.rw`: Read/write script-scoped persistent KV storage (automatically isolated in memory during dry-run)
- `notify.send`: Send alerts/summaries through configured notification channels and quiet-hour rules
- `http.outbound`: Make controlled outbound HTTP requests with DNS pinning and SSRF blocking (high risk)

## Live Device Debugging & Releasing

Script repositories created with `npx @pilotlight-dev/script-toolchain init` work completely offline for mock runs (`npm run dev:run`) and packaging (`npm run check`). When connecting to a running Pilotlight server for live device inspection (`npm run dev:inspect`), hot-push dry runs (`npm run dev:push`), or SDK type sync (`npm run sync:sdk`):

- Copy `.env.example` to `.env.local` (ignored by Git) in your script repository root and configure:
  - `PILOT_URL`: Pilotlight control plane URL (defaults to `http://127.0.0.1:8765` if unset)
  - `PILOT_TOKEN`: Bearer API token created under **Settings → Security → API Access Tokens** (optional when auth is disabled)
- CLI flags (`--url`, `--token`) and exported shell variables always take precedence over `.env.local`.
- To publish a new version to GitHub Releases, run `npm run release -- scripts/<id> patch --push` (or `npm run release -- --check` to verify changed scripts bumped their `manifest.json` version).

## About the `tooling/` Directory

The `tooling/` directory in this repository is published to npm as [`@pilotlight-dev/script-toolchain`](../tooling/README.md). It provides the project scaffold (`tooling/template`), bundled SDK types (`tooling/sdk-types`), local runner, and marketplace packager. Keeping it in the main repository allows `npm run check:sync` to enforce strict alignment between SDK types, docs, and templates on every change.

For CLI usage, see [`tooling/README.md`](../tooling/README.md) ([简体中文](../tooling/README.zh-CN.md)). For the complete SDK reference, see [`tooling/docs/SDK_GUIDE.md`](../tooling/docs/SDK_GUIDE.md).
