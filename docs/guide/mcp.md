# AI & MCP Server Integration

Pilotlight exposes a native **Model Context Protocol (MCP)** JSON-RPC 2.0 endpoint so AI clients (Antigravity, Cursor, Claude, Codex, etc.) can inspect screens, capture multimodal screenshots, send gestures, author and debug scripts, inspect failure snapshots, and manage schedules end-to-end.

## Transport Modes

- **Streamable HTTP (Recommended for Docker / NAS / Remote)**:
  - Endpoint: `POST http://<host>:8765/api/mcp`
  - Authentication: Create an API Bearer token in **Settings → Security** and pass `Authorization: Bearer <token>` (a copy-ready JSON snippet is shown directly in **Settings → Security → AI / MCP Server Integration**).
- **Local stdio Bridge**:
  - For stdio-only local MCP clients, run `pilot mcp --url http://127.0.0.1:8765 --token <token>` (or configure `PILOT_SERVER_URL` and `PILOT_API_TOKEN`).

## Built-In Tools (39) & Resources

Pilotlight registers 39 `pilot_*` MCP tools alongside the `pilotlight://sdk/types` MCP resource:

- **Status & Devices**: `pilot_status`, `pilot_list_devices`, `pilot_inspect_device` (supports `minScore`, normalized ROI `region`, same-frame multimodal `includeScreenshot`, and `includeHierarchy`), `pilot_screenshot_device`, `pilot_get_foreground`, `pilot_device_gesture` (`tap`, `long_click`, `double_click`, `swipe`, `back`, `home`, `press_key`, `input_text`, `wake`), `pilot_open_app` (`start`, `stop`, `restart`), `pilot_open_url`, `pilot_device_diagnose` (unified ADB/Swipt + OCR health probe with optional `reconnect` / `ensureOcr` / `forceRestartOcr` recovery), `pilot_match_template` (live or offline template matching against run artifacts, failure snapshots, or base64 screenshots).
- **Scripts & Assets**: `pilot_list_scripts` (omits `sourceCode` by default unless `includeSource: true`), `pilot_get_script` (supports `includeSource` / `paths` and includes `versions`, `filePaths`, and `assets`), `pilot_get_script_asset`, `pilot_put_script_asset`, `pilot_save_script`, `pilot_install_zip` (full multi-file + asset ZIP install/upgrade with optional `expectedSha256` and `activate`), `pilot_import_http_script` (read-only HAR / cURL to `defineHeadlessScript` draft generator that extracts recognized request-header credentials as `ctx.env` references without persisting or returning their plaintext, and warns on potential query/body secrets), `pilot_script_store` (inspect/clean `ctx.store` KV state with TTL unwrapping and account namespaces), `pilot_toggle_script`, `pilot_rollback_script`, `pilot_delete_script`, `pilot_get_sdk_docs`.
- **Execution, Debugging & Runs**: `pilot_eval_snippet` (supports `dryRun` and multimodal/text artifact return), `pilot_run_script` (supports `dryRun`, `busyPolicy`, and synchronous `waitSec`), `pilot_list_runs`, `pilot_get_run` (including structured `output`, `artifacts`, and log filtering by `levels`/`kinds`/`grep`/`frameRange`/cursors), `pilot_get_run_artifact`, `pilot_get_run_frame`, `pilot_get_run_health`, `pilot_retry_failed_batch`, `pilot_cancel_run`, `pilot_get_failure_snapshot`.
- **Interventions, Schedules & Env Vars**: `pilot_list_interventions`, `pilot_resolve_intervention`, `pilot_list_schedules`, `pilot_save_schedule`, `pilot_delete_schedule`, `pilot_list_env_vars`, `pilot_upsert_env_var` (plaintext values are never returned; overwriting existing values requires `overwriteValue: true`).
