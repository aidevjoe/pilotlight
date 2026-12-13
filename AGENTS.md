# Pilotlight Development Guide (`AGENTS.md`)

## 1. Stack & Repository Layout

- **Runtime & tooling**: Node `>= 24` (`.nvmrc`, using built-in `node:sqlite` and `--permission` sandbox — do not add native SQLite packages), TypeScript (ESM, `"type": "module"`), npm workspaces (`packages/*`, `apps/*`, `tooling`), Biome (`lint` / `format`), Vitest (`test`).
- **Workspace layout**:
  - `apps/` — `cli`, `server`, `web` (`@pilot/web` PWA console)
  - `packages/` — shared core packages (`contracts`, `core`, `device-gateway`, `script-market`, `script-runner`, `script-sdk`, `storage`, `u2-client`)
  - `services/` — `android-agent` (`io.pilotlight.agent`) and macOS `vision-ocr`
  - `tooling/` — public `@pilotlight-dev/script-toolchain` workspace package (shares root `package-lock.json`, excluded from root Biome; auto-syncs bundled SDK types on `npm run build` / `prepack`, and dynamically injects versions in `init-repo.mjs`)

## 2. Daily Development & Quality Gates

- Before finishing any code change, pass the all-in-one gate:
  ```bash
  npm run check
  ```
  (Runs `build`, `typecheck`, `lint`, `check:sync`, backend tests, and `@pilot/web` tests.)
- Fix formatting warnings with `npm run format` and re-run verification.
- On a fresh clone or after dependency changes, run `npm run setup` (`npm install && npm run build`), or `npm run setup:android` (`npm install && npm run assets:fetch && npm run build`) when working with physical Android devices.
- Use Conventional Commits (`feat:`, `fix:`, `refactor:`, `docs:`, `chore:`). Commit locally only by default — **never run `git push` unless explicitly requested by the user**.

## 3. Mandatory Sync Rules for Public-Facing Changes

Any change affecting `@pilot/script-sdk`, sandbox permissions, `manifest.json` schema, environment variables, auth/password rules, OCR, script market/network policies, or console navigation must be synced before completion:

1. **SDK / permissions / manifest / contract changes**:
   - Update `packages/script-sdk/src/dts.ts`, `apps/web/src/components/scripts/codeEditorExtensions.ts` (editor autocomplete), `apps/web/src/components/scripts/ScriptApiDocs.tsx` + `scriptApiDocs.en-US.ts`, `tooling/docs/`, `tooling/.agents/skills/pilotlight-script-dev/references/`, and `tooling/tools/validate-manifests.mjs`.
   - Keep script-saving logic centralized in `saveEditableScript` (`apps/server/src/scripts/script-service.ts`) so REST `POST /api/scripts`, MCP `pilot_save_script`, and `snippet-eval.ts` never drift.
   - Running `npm run build` automatically refreshes `tooling/sdk-types/index.d.ts`.
   - Before finishing any change to `packages/script-sdk` or `packages/contracts`, grep all consumers (`apps/server/src/routes/`, `apps/server/src/execution/`, `apps/web/src/components/scripts/`, `tooling/`) to verify no call site was missed.
2. **Env vars / auth / deployment changes**: Update `docs/deployment.md` and `docs/getting-started.md`.
3. **Script market / network policy / FAQ changes**: Update `docs/faq.md` and `docs/script-development.md`.
4. **OCR / architecture changes**: Update `docs/ocr-setup.md` and `docs/architecture.md` as applicable.
5. **Bilingual docs parity**: Whenever updating a document with a paired `*.zh-CN.md` (including `README.md`, `tooling/README.md`, and `docs/*.md`), keep both English and `*.zh-CN.md` versions in sync.
6. Ensure `npm run check:sync` passes (verifies permissions, SDK context & sub-API members, `ScriptManifest` fields, deprecated terms, env vars, Node version, bilingual doc parity, and TypeScript snippets in docs).

## 4. Android Agent (`services/android-agent/`) Workflow

- After modifying `services/android-agent/` (`io.pilotlight.agent`, including offline PP-OCRv6 tiny OCR and wireless ADB auto-enable), run:
  ```bash
  npm run agent:build
  ```
  This builds `assets/android-agent.apk` and updates `size` and `sha256` in `assets/manifest.json`.
- Binary assets (`assets/android-agent.apk`, `assets/u2.jar`, `assets/scrcpy-server`, `*.onnx`) are excluded from Git. For public APK releases, remind the user to upload to the corresponding GitHub Release (e.g., `assets-v1` or a new `assets-v*` tag, updating the default tag in `scripts/fetch-assets.mjs` if needed).

## 5. Release Workflows (Only When Explicitly Requested)

- **Main platform** (on `main` with a clean working tree):
  ```bash
  npm run release -- <semver>                              # e.g. npm run release -- 0.4.0
  npm run release -- <semver> --with-tooling patch         # also bump & tag tooling-v* together
  # Only if the user explicitly asks to push (triggers GHCR, Release & npm publish CI):
  npm run release -- <semver> [--with-tooling patch] --push
  ```
  Runs `npm run check` (including auto-syncing SDK types & checking `tooling`), bumps workspace versions in `package.json` + root `package-lock.json`, commits, and creates annotated tag(s).
- **Script toolchain standalone** (`@pilotlight-dev/script-toolchain` in `tooling/`):
  ```bash
  npm run release:tooling -- <patch|minor|major|semver>          # e.g. npm run release:tooling -- patch
  # Only if the user explicitly asks to push (tags tooling-v<version> & triggers npm publish CI):
  npm run release:tooling -- <patch|minor|major|semver> --push
  ```
  Bumps `tooling/package.json` and root `package-lock.json`, runs full verification gates (`build`, `check:sync`, `lint`, `tooling` check, and `npm pack --dry-run`).

## 6. Open-Source Compliance & Local Data Guardrails

- Never include real personal/LAN IPs, personal device/host names, secrets, or hardcoded third-party commercial app IDs in source, test fixtures, comments, or docs (always use generic placeholders such as `192.168.1.100`, `Test-iPhone`, `com.example.shopapp`).
- Never delete or modify the host's local `.runtime/` data directory or runtime binaries under `assets/`.
