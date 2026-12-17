# Contributing to Pilotlight

**English** | [简体中文](CONTRIBUTING.zh-CN.md)

Thank you for contributing to Pilotlight!

## Prerequisites

- **Node.js >= 24.0.0** (required for built-in `node:sqlite` and `--permission` sandbox)
- **npm >= 10**
- Optional for device testing: `adb` (Android) or Swipt App (iOS)

## Local Setup

1. Clone the repository from `https://github.com/aidevjoe/pilotlight` and run `npm install`.
2. Download device-side binary assets (`u2.jar`, `scrcpy-server`, `android-agent.apk`) via `npm run assets:fetch`.
3. Verify environment readiness with `npm run cli -- doctor`.

## Quality Gates

Before opening a Pull Request, run:

- `npm run lint` — Biome format and lint check
- `npm run typecheck` — TypeScript project-wide type check
- `npm run check:sync` — Verify SDK permissions, context APIs, docs, and `tooling/` alignment
- `npm run docs:build` — Build VitePress documentation site and check for dead links
- `npm run build` — Build all packages and Web UI
- `npm run test` — Run core, packages, and server unit & integration tests
- `npm run test --workspace=@pilot/web` — Run Web UI tests

## Pull Request Guidelines

- Follow Conventional Commits (e.g. `feat(web): ...`, `fix(scheduler): ...`, `docs: ...`).
- Keep PRs focused on a single topic and include unit tests for behavioral changes.
- When changing `@pilot/script-sdk` permissions or `ScriptContext` APIs, update `SDK_DTS`, docs, and `tooling/sdk-types/`, then verify with `npm run check:sync`.
- Never commit runtime data directories (`.runtime/`), local environment files, or binary assets (`assets/*.apk`, `assets/*.jar`, `assets/scrcpy-server`).

## License

Contributions are licensed under the **Apache License 2.0**.
