# External Webhooks, Payload Mapping & Sync Return

Webhooks created under **Settings → Security → External Webhooks** expose high-entropy secret endpoints (`POST / GET /api/webhooks/trigger/:secret`) to trigger bound scripts (including a specific multi-entry `entryId`) or schedules. They support **direct parameter passing**, **interactive third-party payload extraction**, **live test-request capture**, and **synchronous result return** for two-way integration with Home Assistant, Apple Shortcuts, n8n, Dify, GitHub, and chat bots.

## Multi-Format Body Parsing

Automatically parses `application/json`, `application/x-www-form-urlencoded`, and `text/plain` payloads (up to 1 MB).

## Parameter Modes

Parameter precedence follows `defaultParams` < mode merge < explicit rules:

- **`passthrough` (default)**: Forwards top-level JSON/form/query fields directly into script `params` (while still merging nested `body.params` / `?params=<JSON>` when supplied and stripping reserved control keys `targetId`, `waitSec`, and `params`). Optional rules can still rename or coerce specific fields.
- **`rules` (strict allowlist)**: Passes only `defaultParams` plus fields extracted by explicit extraction rules. In this mode, control overrides (`targetId` and `waitSec`) are accepted via URL query parameters only (`?targetId=...&waitSec=...`) so third-party POST body fields never conflict.
- **Extraction rules**: Support structured sources with safe dot-paths and numeric array indexing (`body.data.items.0.id`, `query.action`, `header.X-Event`, `rawBody`, `$body`, `$query`), type coercion (`auto` / `string` / `number` / `boolean` / `json`), fallback `defaultValue`, and `required` validation (returning `HTTP 400` with `WEBHOOK_PARAM_MISSING` or `WEBHOOK_PARAM_INVALID`). Prototype-pollution keys are rejected and sensitive headers (`Cookie`, `Authorization`, `Proxy-Authorization`) are blocked from mapping.

## Live Test-Request Capture

When editing a webhook in extraction mode, click **Wait for a test request** (`POST /api/webhooks/:id/capture/start`, inspected via `GET /api/webhooks/:id/capture` and cancelled via `DELETE /api/webhooks/:id/capture`) to intercept one real incoming trigger request for 60 seconds without executing the script or incrementing `triggerCount`. Sensitive headers are scrubbed before capture, and the captured JSON/query/header fields can be clicked directly in the console to generate extraction rules.

## Execution & Response Modes

- **Async vs. Sync Waiting**: Choose between **background execution** (`defaultWaitSec = 0`, returns `HTTP 202` immediately) or **waiting for result** (`defaultWaitSec` up to `120` seconds). Callers can override per request via URL query `?waitSec=...` (and body `waitSec` in `passthrough` mode; `waitSec=0` forces background execution). If a run does not finish before the timeout, Pilotlight returns `HTTP 202` with `timedOut: true` and `runId` (plus `batchId` for multi-account fan-out) while execution continues in the background.
- **Three Response Formats** (for both script and schedule webhooks, including multi-account fan-out batches that wait for all accounts, aggregate numeric output metrics, and include `batchRuns`):
  - `standard` (default): Full execution details (`ok`, `status`, `runId`, `durationMs`, `summary`, `output`, `artifacts` with download URLs, etc.).
  - `output`: Returns the raw JSON object from `ctx.run.setOutput(...)` directly on success, or `HTTP 500` with structured error details on failure.
  - `template`: Renders a custom template and returns `HTTP 200` on both success and failure so callers can embed status via `{{ok}}`, `{{status}}`, and `{{error}}` alongside `{{runId}}`, `{{durationMs}}`, `{{output.*}}`, `{{summary.*}}`, and `{{artifacts.0.url}}` (JSON-shaped templates automatically escape interpolated strings and respond with `application/json`; non-JSON templates fall back to `text/plain`).

## Secret-Safe Auditing & Config Backup

Audit records log only mapped parameter key names (`mappedParamKeys`) without persisting raw payload values or secrets; workspace backup and import preserve all extraction rules and response settings.
