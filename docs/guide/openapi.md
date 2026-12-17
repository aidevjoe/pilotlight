# OpenAPI Integration

Pilotlight exposes a small set of Bearer-authenticated `/api/open/*` endpoints for external scripts, browser extensions, CI/CD pipelines, and third-party services that need to push refreshed credentials or trigger script runs programmatically.

## Authentication

When authentication is enabled, all `/api/open/*` requests require either a **Bearer Token**.

1. Open **Settings → Security → API Access Tokens** in the console and create a new token.
2. Send it in the `Authorization` request header together with `Content-Type: application/json`:

```bash
Authorization: Bearer <your-api-token>
Content-Type: application/json
```

See [Security & Reverse Proxy](/guide/security) for details on token management and audit logging.

## Endpoints

### 1. Upsert Environment Variable

`PUT /api/open/env/upsert`

Idempotently creates or updates an environment variable (for example, syncing refreshed cookies or API tokens from a browser extension or external job).

#### Matching & Reset Rules

1. If `id` is provided and matches an existing record, that record is updated in place.
2. Otherwise, Pilotlight looks up the first record matching both `name` and `remark` (trimmed; defaults to `""`).
3. Updating an existing record **automatically resets `status` to `"active"` and clears `statusMessage`**.
4. If no record matches, a new enabled record is created with `status: "active"`.

#### Request Body

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | `string` | Yes | Variable name. Must start with a letter or `_`, max 128 chars (`^[A-Za-z_][A-Za-z0-9_.-]{0,127}$`). |
| `value` | `string` | Yes | Credential or config value (max 64 KB / 65,536 chars). |
| `id` | `string` | No | Explicit record ID to update directly. |
| `remark` | `string` | No | Account label / note used with `name` for idempotent matching (default `""`). |
| `tags` | `string[]` | No | Optional tags (deduplicated, up to 16 tags, max 48 chars each). |
| `enabled` | `boolean` | No | Defaults to `true` on creation; omitted on update preserves current state. |

#### Example

```bash
curl -X PUT "$PILOT_URL/api/open/env/upsert" \
  -H "Authorization: Bearer $PILOT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "SHOP_COOKIE",
    "remark": "Account A",
    "value": "session=fresh_token_value",
    "tags": ["shop"]
  }'
```

#### Response

Returns `201 Created` when a new variable is created, or `200 OK` when an existing variable is updated. The returned `value` is always masked—plaintext values are never echoed back.

```json
{
  "created": false,
  "item": {
    "id": "env_a1b2c3d4e5f6",
    "name": "SHOP_COOKIE",
    "value": "ses••••••lue",
    "masked": true,
    "remark": "Account A",
    "tags": ["shop"],
    "enabled": true,
    "sortOrder": 0,
    "status": "active",
    "statusMessage": "",
    "createdAt": 1734400000000,
    "updatedAt": 1734403600000
  }
}
```

::: info Audit Logging
Every call is recorded in the append-only audit log (`env.open_upsert`) with the variable name, remark, and whether it was created or updated—without persisting plaintext values.
:::

---

### 2. Trigger Script Run

`POST /api/open/runs/trigger`

Asynchronously queues or starts an installed script on either the headless execution pool (`headless`) or a connected physical device (`device`).

#### Request Body

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `scriptId` | `string` | Yes | Installed script ID (e.g. `acme.daily-checkin`). |
| `targetKind` | `"headless" \| "device"` | No | Execution target kind. If omitted, defaults to `"headless"` when `targetId` is omitted or starts with `headless:`, otherwise `"device"`. |
| `targetId` | `string` | Conditional | Required when `targetKind` is `"device"` (device ID, max 128 chars). Defaults to `"headless:default"` for headless runs. |
| `entryId` | `string` | No | Entry ID for multi-entry script packages. |
| `params` | `object` | No | Plain JSON object passed to `ctx.params`. |
| `dryRun` | `boolean` | No | Run in dry-run mode (default `false`). |
| `busyPolicy` | `"queue" \| "reject"` | No | Behavior when the target is busy (default `"queue"`). |
| `recovery` | `object` | No | Cross-modal device recovery config (applies to `headless` runs only; see below). |

#### Optional `recovery` Object (`headless` only)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `enabled` | `boolean` | No | Enable automatic device recovery when the script returns `{ status: "blocked" }` (default `false`). |
| `recoveryStep` | `string` | When `enabled` is `true` | Recovery script target in `script:<scriptId>` or `script:<scriptId>:<entryId>` format. |
| `deviceId` | `string` | No | Preferred device ID to run the recovery script on (max 128 chars). |
| `retryAfterRecovery` | `boolean` | No | Automatically retry the headless script after recovery succeeds. |
| `maxAttempts` | `integer` | No | Max recovery attempts (`1`–`3`). |

#### Example

```bash
curl -X POST "$PILOT_URL/api/open/runs/trigger" \
  -H "Authorization: Bearer $PILOT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "targetKind": "headless",
    "scriptId": "acme.daily-checkin",
    "params": { "notify": true },
    "busyPolicy": "queue"
  }'
```

#### Response (`202 Accepted`)

```json
{
  "item": {
    "runId": "script-1734403600000-a1b2c3",
    "targetKind": "headless",
    "targetId": "headless:default",
    "runKind": "script",
    "label": "Daily Check-in",
    "dryRun": false,
    "status": "running",
    "startedAt": 1734403600000,
    "scriptId": "acme.daily-checkin"
  }
}
```

::: tip Automatic Multi-Account Fan-Out
If a `headless` script declares `manifest.accountEnv`, triggering it via `/api/open/runs/trigger` automatically fans out across all enabled, active accounts in that environment variable. When multiple accounts run, the returned `item` includes `batchId` and `batchSize`.
:::

## Common Error Codes

| HTTP Status | Typical Cause |
| --- | --- |
| `400 Bad Request` | Missing required fields, invalid variable name, `value` over 64 KB, or malformed `recovery` config. |
| `401 Unauthorized` | Missing, revoked, or invalid Bearer Token. |
| `404 Not Found` | Unknown `scriptId`, `entryId`, or `targetId`. |
| `409 Conflict` | Target is currently busy and `busyPolicy` was set to `"reject"`. |

## Choosing Between OpenAPI, Webhooks, and MCP

| Integration | Best For | Auth Model | Sync Result Return |
| --- | --- | --- | --- |
| **OpenAPI** (`/api/open/*`) | Programmatically syncing env vars/cookies and triggering arbitrary scripts from your own backend, CI, or browser scripts | Bearer Token | No (returns `202` immediately) |
| **[External Webhooks](/guide/webhooks)** | Binding a single script or schedule to Home Assistant, Apple Shortcuts, n8n, Dify, or chat bots with payload extraction | Per-webhook secret URL | Yes (up to `120s`, `standard` / `output` / `template`) |
| **[MCP](/guide/mcp)** | Letting AI coding/chat agents inspect devices, manage scripts, and run tasks interactively | Bearer Token (HTTP) or local stdio | Managed by MCP tools |
