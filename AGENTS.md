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
   - Update `packages/script-sdk/src/dts.ts`, `apps/web/src/components/scripts/codeEditorCatalog.ts` (editor autocomplete), `docs/scripting/` + `docs/zh/scripting/` (single source of truth for SDK & Manifest docs), `tooling/.agents/skills/pilotlight-script-dev/references/`, and `tooling/tools/validate-manifests.mjs`.
   - Keep script-saving logic centralized in `saveEditableScript` (`apps/server/src/scripts/script-service.ts`) so REST `POST /api/scripts`, MCP `pilot_save_script`, and `snippet-eval.ts` never drift.
   - Running `npm run build` automatically refreshes `tooling/sdk-types/index.d.ts`.
   - Before finishing any change to `packages/script-sdk` or `packages/contracts`, grep all consumers (`apps/server/src/routes/`, `apps/server/src/execution/`, `apps/web/src/components/scripts/`, `tooling/`) to verify no call site was missed.
2. **Env vars / auth / deployment / MCP / webhook / OpenAPI changes**: Update the corresponding guide under `docs/guide/` (`getting-started.md`, `deployment.md`, `security.md`, `mcp.md`, `webhooks.md`, `openapi.md`) and `docs/zh/guide/`.
3. **Script market / network policy / FAQ changes**: Update `docs/guide/faq.md` and `docs/scripting/development.md` (and their `docs/zh/` counterparts).
4. **OCR / architecture changes**: Update `docs/guide/ocr-setup.md` and `docs/architecture/overview.md` (and their `docs/zh/` counterparts) as applicable.
5. **Bilingual docs parity**: Keep English and Chinese docs in sync across both repo-level `*.md` / `*.zh-CN.md` pairs (`README.md`, `tooling/README.md`, etc.) and VitePress `docs/<path>` / `docs/zh/<path>` pairs.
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

## 7. Web Console (`apps/web/`) UI & Copy Conventions

- **Reuse shared UI primitives**: Always use `Button`, `Input`, `NumberInput`, `Select`, `Textarea`, `SegmentedControl`, `FilterChip`, `Badge`, `ToggleSwitch`, `ActionDivider`, `EntityActionBar`, `Checkbox`, `Card`, `Modal`, `Drawer`, `EmptyState`, `ErrorState`, and `PageHeader` from `apps/web/src/components/ui/index.tsx`. Never hand-roll `.pl-segmented`, custom icon-toggle buttons, or bare `<input>` / `<select>` / `<textarea>` with duplicate `.pl-input` / `.pl-select` / `.pl-textarea` styles.
- **Horizontal consistency (no single-page drift)**: Whenever you introduce or refine a list/card/row interaction pattern (action grouping, disabled states, badges, button hierarchy, empty/error states), extract it into shared UI primitives + `apps/web/src/styles/components/primitives.css` and grep all sibling modules under `apps/web/src/pages/` and `apps/web/src/components/` to sync them in the same change.
- **Unified toggleable row & disabled-state pattern**:
  - For every toggleable card or row combining `<ToggleSwitch>` with action icon buttons (`<Button size="sm" iconOnly>`), use `<EntityActionBar toggle={<ToggleSwitch ... />}>...</EntityActionBar>` (`footer` for always-bottom split footers; `bottomOnMobile` inside a `.pl-entity-card-head` wrapper when desktop places the bar in the header and mobile drops it to the card bottom). Desktop inline rows render `[Toggle] | [Compact Buttons (gap: 6px)]`; mobile (`<= 767px`) and `footer` bars uniformly render a solid `1px solid var(--border-subtle)` top border with the toggle pinned left, compact action buttons pinned right, and no floating vertical divider. Reserve bare `<ActionDivider />` strictly for desktop table cells (`td.pl-actions-cell`) where `<EntityActionBar>` is not used.
  - Mark disabled cards/rows with `data-disabled={!enabled || undefined}` on the container and apply `pl-disabled-dim` to content blocks (or `pl-actions-cell` on the actions `<td>` inside a `tr[data-disabled="true"]`) so only content dims while the toggle switch and action buttons remain crisp and clickable. Do not write page-local `--disabled` or `[data-disabled="true"]` CSS rules under `apps/web/src/styles/pages/`.
- **Button hierarchy & card actions**: Reserve `variant="primary"` for the single primary creation or confirmation CTA; use `variant="accent-soft"` for active toggle states and `default` / `ghost` for secondary actions. Standardize list/card row actions as `size="sm" iconOnly` buttons with `title` and `aria-label`, using `<Pencil />` for edit and `<Trash2 />` for delete.
- **Copy & i18n parity**: Keep `apps/web/src/lib/i18n/zh-CN.ts` and `en-US.ts` strictly in sync. Prefer concise, uniform labels (`添加` / `Add` instead of `新建`, `运行` / `Run` consistently, `重置筛选` for filter resets, `全部` for default filter options). Only show bulk-selection checkboxes when `items.length > 1`, and avoid redundant manual refresh buttons where SSE/live state already syncs.
- **Locale-neutral tests**: Keep `@pilot/web` test fixtures and assertions free of hardcoded Chinese copy; match via i18n keys, ARIA roles/labels, or English fixtures.

## 8. Local Developer Overrides

- If a gitignored `AGENTS.local.md` exists in the repository root, read and follow it for local developer preferences (e.g., communication language, commit workflow, or local environment notes). Local overrides must never weaken Section 6 open-source compliance rules.
