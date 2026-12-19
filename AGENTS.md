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

- **Single Canonical Pattern Rule**: Every UI family below has **one** canonical implementation exported from `apps/web/src/components/ui/index.tsx` and styled in `apps/web/src/styles/components/`. If a shared primitive lacks a needed capability (e.g., `Modal` fullscreen size, `FormErrorBanner` `warn` tone, `Tabs` icon/badge labels, or a shared Popover/Menu), **extend the shared component API** — never add page-local duplicate CSS or hand-roll parallel controls in `apps/web/src/pages/` or feature components.
- **Horizontal consistency (no single-page drift)**: Whenever you refine a shared primitive or interaction pattern, grep sibling modules under `apps/web/src/pages/` and `apps/web/src/components/` and keep them aligned in the same change. Never define cross-file overrides for another component's base classes outside `apps/web/src/styles/responsive.css`.
- **Canonical UI Components**:
  - **Button & CopyButton**: Use `Button` (`variant`: `"primary" | "default" | "ghost" | "accent-soft" | "danger"`, `size`: `"md" | "sm"`, `iconOnly`, `loading`) and `CopyButton` (`variant`: `"default" | "ghost"`, `size`: `"sm" | "md"`, `iconSize`) for clipboard actions. Reserve `variant="primary"` for the single primary creation/confirm CTA and `variant="accent-soft"` for active button states. Icon-only actions **must** pass `iconOnly` + `title` + `aria-label` (use `<Pencil />` for edit, `<Trash2 />` for delete). **Forbidden**: raw `<button>` for actions/icons/close/copy, `<button className="pl-btn ...">`, or module-local icon/copy classes (`.pl-diag-copy-btn`, `.pl-env-icon-btn`, `.pl-console-mini-icon`, `.pl-stage-icon-btn`).
  - **SegmentedControl**: Use `SegmentedControl<T>` (`compact`, `ariaLabel`) for mutually exclusive 2–5 option mode/view/status switches. **Forbidden**: hand-rolled `.pl-segmented`, `.pl-log-level-seg-btn`, `.pl-console-seg-btn`, `.pl-logcat-lv-btn`, or custom choice-card radio buttons.
  - **FilterChip & SortableChips**: Use `FilterChip` (`active`/`selected`, `disabled`, `title`) for multi-select filters, tag toggles, and chip pickers, and `SortableChips` for reorderable selections. **Forbidden**: custom `.pl-*-chip` / `.pl-editor-log-filter` buttons duplicating active/border/radius states.
  - **Tabs**: Use `Tabs<T>` (provides `role="tablist"`, `role="tab"`, Arrow/Home/End keyboard navigation, and roving `tabIndex`; extend `label: ReactNode` if icons/counts are needed). **Forbidden**: hand-rolled `.pl-tabs` / `.pl-tab`, `.pl-monitor-run-tab`, or `.pl-schedule-trigger-tab`.
  - **ToggleSwitch**: Use `ToggleSwitch` (`checked`, `onChange`, `ariaLabel`, `disabled`) for on/off state switches. **Forbidden**: custom `role="switch"` buttons, `aria-pressed` icon buttons for enable/disable, or `Checkbox` as an entity enable switch.
  - **Checkbox**: Use `Checkbox` (`indeterminate`, standard attributes) for row selection, batch toggles, and boolean form opt-ins. **Forbidden**: raw `<input type="checkbox">`.
  - **Form Inputs (`Input`, `NumberInput`, `SecretInput`, `SearchInput`, `Select`, `Textarea`, `TimeInput`)**: Use `Input` (`size`: `"md" | "sm"`, `mono`, `invalid`), `NumberInput` (numeric bounds/step), `SecretInput` (`mono`, built-in show/hide toggle), `SearchInput` (`size`: `"md" | "sm" | "xs"`, `clearable`, `ariaLabel`), `Select` (`size`: `"md" | "sm"`, `mono`, `invalid`), `Textarea` (`mono`, `invalid`), and `TimeInput` (HH:mm). **Forbidden**: raw `<input>`, `<select>`, or `<textarea>` with `.pl-input` / `.pl-select` / `.pl-textarea`, or custom password reveal buttons (`.pl-auth-pw-toggle`, `.pl-approval-pw-toggle`). Sole exceptions: visually hidden `<input type="file">`, hidden IME proxy inputs, and `<input type="range">` until a shared Slider primitive exists.
  - **Card**: Use `Card` (`title`, `action`, `className`) for section containers. **Forbidden**: raw `<section className="pl-card">` with hand-rolled `.pl-card-head`.
  - **Modal & ConfirmDialog**: Use `Modal` (`size`: `"md" | "lg"`, `title`, `subtitle`, `footer`, `onClose`) and `ConfirmDialog` (`danger`, `confirmLabel`), which include `useDialogLayer`, `useSheetSwipeDismiss`, backdrop click, and `X` close button. **Forbidden**: raw `<dialog>`, `.pl-backdrop`, or `.pl-modal` outside `components/ui/index.tsx` (extend `Modal` size variants for full-bleed workspaces instead).
  - **Drawer**: Use `Drawer` (`wide`, `elevated`, `title`, `subtitle`, `headerActions`, `footer`, `onClose`). **Forbidden**: custom slide-over containers or drawer backdrops.
  - **EmptyState**: Use `EmptyState` (`icon`, `title`, `detail`, `action`). **Forbidden**: per-module `.pl-*-empty` classes or bare `<div className="muted">` empty placeholders.
  - **ErrorState / FormErrorBanner / FieldError**: Use `ErrorState` (`title`, `detail`, `onRetry`, `retryLabel`) for load failures, `FormErrorBanner` (`message`, `scrollIntoView`; extend `tone?: "danger" | "warn"` if needed) for banner alerts, and `FieldError` (`message`, `scrollIntoView`) for field validation. **Forbidden**: hand-rolled `.pl-diag-alert`, `.pl-field-error`, or ad-hoc `role="alert"` error divs.
- **Canonical Interaction Patterns**:
  - **Page Header**: Always use `PageHeader` (`title`, `subtitle`, `actions`). **Forbidden**: custom page-top `<header>` / `<h1>` wrappers.
  - **Filter Bar**: Wrap `SearchInput` + `SegmentedControl` / `Select` + `FilterChip` + optional reset (`Button variant="ghost" size="sm"`) inside `.pl-filter-bar`. **Forbidden**: page-local `.pl-*-toolbar` classes duplicating `display: flex; flex-wrap: wrap; align-items: center; gap: 8px`.
  - **Inline Row Actions & Disabled State**: For every toggleable card/row combining `ToggleSwitch` with icon buttons (`Button size="sm" iconOnly`), use `<EntityActionBar toggle={<ToggleSwitch ... />}>...</EntityActionBar>` (`footer` for bottom split bars; `bottomOnMobile` inside `.pl-entity-card-head` for responsive drop-to-bottom bars). Desktop inline renders `[Toggle] | [Compact Buttons (gap: 6px)]`; mobile (`<= 767px`) and `footer` render a `1px solid var(--border-subtle)` top border with toggle left, buttons right, and no vertical divider. Reserve bare `<ActionDivider />` strictly for desktop table cells (`td.pl-actions-cell`). Mark disabled containers with `data-disabled={!enabled || undefined}` and apply `pl-disabled-dim` to content blocks (or `pl-actions-cell` inside `tr[data-disabled="true"]`) so controls stay crisp and clickable. **Forbidden**: page-local `--disabled` or `[data-disabled="true"]` CSS rules under `apps/web/src/styles/pages/`.
  - **Bulk Selection**: Use `Checkbox` (`indeterminate` for select-all / group-select) with a contextual bulk action bar. Show selection checkboxes **only** when `items.length > 1`. **Forbidden**: raw `<input type="checkbox">` or showing bulk checkboxes on 0–1 item lists.
- **Copy & i18n parity**: Keep `apps/web/src/lib/i18n/locales/*.zh-CN.ts` and `*.en-US.ts` strictly in sync. Prefer concise, uniform labels (`添加` / `Add` instead of `新建`, `运行` / `Run` consistently, `重置筛选` for filter resets, `全部` for default filter options). Avoid redundant manual refresh buttons where SSE/live state already syncs.
- **Locale-neutral tests**: Keep `@pilot/web` test fixtures and assertions free of hardcoded Chinese copy; match via i18n keys, ARIA roles/labels, or English fixtures.

## 8. Local Developer Overrides

- If a gitignored `AGENTS.local.md` exists in the repository root, read and follow it for local developer preferences (e.g., communication language, commit workflow, or local environment notes). Local overrides must never weaken Section 6 open-source compliance rules.
