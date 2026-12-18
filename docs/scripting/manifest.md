# `manifest.json` Specification

Every script directory must contain a `manifest.json` describing the script's identity, supported platforms, permission audit list, parameter schema, and (optionally) multi-entry suite descriptors.

## Core Fields

| Field | Required | Type | Description |
| --- | --- | --- | --- |
| `id` | Yes | `string` | Globally unique identifier, recommended `<author>.<script-name>` (e.g., `alice.daily-sign`; lowercase letters, digits, `.`, `_`, `-` only) |
| `name` | Yes | `string` | Display name shown in the console |
| `version` | Yes | `string` | Semantic version (e.g., `1.0.0`); increment on every release |
| `minPilotVersion` | No | `string` | Minimum required Pilotlight host SemVer (e.g., `1.2.0`); verified before install/bundling and used for marketplace fallback |
| `entry` | Yes | `string` | Source entry file (e.g., `index.ts` or `src/index.ts`); rewritten to `index.mjs` automatically when bundled |
| `permissions` | Yes | `ScriptPermission[]` | Declared capabilities enforced by the Pilotlight sandbox and surfaced to users during installation |
| `author` | No | `string` | Author identifier |
| `description` | No | `string` | Short description of what the script does |
| `platforms` | No | `("android" \| "ios" \| "headless")[]` | Supported platforms (`headless` runs without physical devices); omit to allow scheduling on all platforms |
| `triggerMode` | No | `"standard" \| "cooldown"` | Runtime trigger protocol (default `standard`; see below) |
| `defaultInQueue` | No | `boolean` | Whether a single-entry script is included in the default batch queue (for multi-entry suites, set `entries[].defaultInQueue` per entry) |
| `targetApp` | No | `{ id, name, androidPkg?, iosBundleId? }` | Target app metadata used to group scripts in the console |
| `tags` | No | `string[]` | Searchable tags in the marketplace |
| `timeoutMs` | No | `number` | Per-run hard timeout in milliseconds (triggers `SIGKILL` protection) |
| `accountEnv` | No | `string` | Managed env var slot name for automatic multi-account execution (auto-included in `allowedEnv`; scripts write single-account code using `ctx.env.get` / `ctx.env.markCurrent`, and users can remap the slot to another env var in the console) |
| `allowedEnv` | No | `string[]` | Least-privilege env var slot allowlist; required (either `accountEnv` or `allowedEnv`) whenever `permissions` includes `env.read`, `env.status`, or `env.write` (users can bind each declared slot to an existing env var name or specific entry without editing the script) |
| `params` | No | `ScriptParamsSchema` | JSON Schema subset rendered as a parameter form and injected into `ctx.params` |
| `taskKinds` | No | `{ id: string; label: string }[]` | Fine-grained task categories selectable in schedules and queues |
| `entries` | No | `ScriptEntryDescriptor[]` | Multi-entry suite declarations exposing multiple sub-tasks from a single ZIP package |

## `triggerMode` Values

| Value | Meaning | Typical Use Case |
| --- | --- | --- |
| `standard` | Standard task (default, optional) | On-demand runs, batch queues, cron schedules, webhooks, and CookieCloud triggers |
| `cooldown` | Cooldown patrol | Recurring tasks that return `nextRunAfterSec` / `nextRunAt` so the patrol scheduler wakes them automatically |

> For multi-entry suites (`entries[]`), omit top-level `triggerMode` (or set a default) and declare `triggerMode` per entry—the console automatically derives a **Mixed** badge when a suite combines `standard` and `cooldown` entries.

## `permissions` & Risk Tiers

| Permission | Risk Tier | Granted Capability |
| --- | --- | --- |
| `device.read` | Low | Read device resolution, foreground app, UI hierarchy, and screenshots |
| `ocr.read` | Low | Run on-device or API OCR text recognition (`ctx.screen.read`) |
| `kv.rw` | Low | Read/write script-isolated persistent KV storage (`ctx.store`) |
| `env.read` | Medium | Read declared credentials/environment variables (`ctx.env.get` / `ctx.env.list`; requires `accountEnv` or `allowedEnv` allowlist; auto-redacted in logs) |
| `env.status` | Medium | Report declared credential status back to the Env Center (`ctx.env.markCurrent` / `ctx.env.markStatus`) |
| `notify.send` | Medium | Send alerts through configured notification channels (`ctx.notify.send`) or request interactive approvals (`ctx.interact.waitForApproval` / `ctx.interact.requestApproval`) |
| `ai.invoke` | Medium | Invoke host-configured BYOK OpenAI-compatible AI models (`ctx.ai.ask` / `ctx.ai.vision` / `ctx.ai.locate`; `ctx.ai.capabilities` needs no permission) |
| `ssh.exec` | High | Execute non-interactive commands on named SSH hosts managed in Settings → SSH Hosts (`ctx.ssh.exec`) |
| `device.input` | Medium | Tap, swipe, back, home, input text, and start/stop apps |
| `env.write` | High | Controlled write-back of refreshed values for declared env vars (`ctx.env.set` / `ctx.env.setCurrent`; auto-redacted; in-memory only during dry-run) |
| `http.outbound` | High | Make controlled outbound HTTP requests (`ctx.http.fetch`) |
| `device.shell` | High | Execute controlled device shell commands (`ctx.device.shell`) |

> **Best practice**: Follow least privilege—only request permissions the script actually invokes. For example, reading the screen and tapping does not require `device.shell`.

## `params` Form Schema Example

Each property under `params.properties` supports `type`, `title`, `description`, `placeholder` (shown as input hint for `string` / `number` / `integer` fields), `default`, `enum`, `minimum`, `maximum`, `minLength`, and `maxLength`:

```json
{
  "params": {
    "type": "object",
    "properties": {
      "maxTasks": {
        "type": "integer",
        "title": "Max tasks per run",
        "description": "Prevents overly long loops",
        "placeholder": "10",
        "default": 10,
        "minimum": 1,
        "maximum": 100
      },
      "keyword": {
        "type": "string",
        "title": "Target button text",
        "placeholder": "e.g. Claim Now",
        "default": "Claim Now"
      },
      "dryRun": {
        "type": "boolean",
        "title": "Dry-run mode",
        "description": "Business-level dry-run flag; physical device input and KV persistence are automatically isolated by the runtime during platform dry-runs",
        "default": false
      }
    }
  }
}
```

## Multi-Entry Suites (`entries[]`)

When one app has multiple tasks sharing common navigation or popup-dismissal helpers, bundle them as a multi-entry suite:

```json
{
  "targetApp": {
    "id": "demo-app",
    "name": "Demo App",
    "androidPkg": "com.example.demo",
    "iosBundleId": "com.example.demo"
  },
  "entries": [
    {
      "id": "daily-checkin",
      "name": "Daily Check-In",
      "exportName": "dailyCheckin",
      "triggerMode": "standard",
      "defaultEnabled": true,
      "defaultInQueue": true
    },
    {
      "id": "bubble-patrol",
      "name": "Bubble Patrol",
      "exportName": "bubblePatrol",
      "triggerMode": "cooldown",
      "defaultEnabled": true,
      "defaultInQueue": false
    }
  ]
}
```

Export matching named entries from `src/index.ts` (`export const dailyCheckin = ...`, `export const bubblePatrol = ...`). The bundled ZIP shares common code while each entry keeps independent enable and queue settings.

## Compatible Historical Releases (`compat-releases.json`)

When a new script release raises `minPilotVersion`, you can add an optional `compat-releases.json` file alongside `manifest.json` so older Pilotlight installations automatically discover and install the highest compatible historical release from `dist/index.json`:

```json
[
  {
    "version": "1.2.0",
    "minPilotVersion": "0.4.0",
    "sha256": "<64-char-hex-sha256>",
    "downloadUrl": "https://github.com/<owner>/<repo>/releases/download/v1.2.0/alice.daily-sign-1.2.0.zip",
    "permissions": ["device.read", "device.input"],
    "updatedAt": "2026-04-01T00:00:00.000Z"
  }
]
```

| Field | Required | Type | Description |
| --- | --- | --- | --- |
| `version` | Yes | `string` | Historical SemVer version (must not duplicate another entry or collide with `manifest.json` `version`) |
| `minPilotVersion` | No | `string` | Minimum Pilotlight host SemVer required by this historical release |
| `sha256` | Yes | `string` | 64-character hex SHA-256 checksum of the historical ZIP archive |
| `downloadUrl` | Yes | `string` | Absolute HTTPS URL or path relative to the market index base URL |
| `permissions` | No | `ScriptPermission[]` | Permission snapshot for that historical release (used for risk audit and confirmation prompts) |
| `updatedAt` | No | `string` | Optional ISO-8601 timestamp for the historical release |

Both `pilot-scripts validate` and `pilot-scripts build` validate `compat-releases.json` automatically, and `pilot-scripts release --min-pilot <x.y.z>` prints a starter snippet whenever `minPilotVersion` is raised.

## Copy-Paste Templates

Pick the template closest to your use case and adjust `id`, `name`, `permissions`, and `params`:

::: code-group

```json [Device Script]
{
  "id": "alice.daily-checkin",
  "name": "Daily Check-In",
  "version": "1.0.0",
  "entry": "index.ts",
  "platforms": ["android", "ios"],
  "triggerMode": "standard",
  "defaultInQueue": true,
  "permissions": ["device.read", "device.input", "ocr.read", "kv.rw"],
  "timeoutMs": 120000,
  "params": {
    "type": "object",
    "properties": {
      "targetText": {
        "type": "string",
        "title": "Button text",
        "default": "Check In"
      }
    }
  }
}
```

```json [Multi-Account Headless]
{
  "id": "alice.api-signin",
  "name": "API Auto Sign-In",
  "version": "1.0.0",
  "entry": "index.ts",
  "platforms": ["headless"],
  "triggerMode": "cooldown",
  "accountEnv": "MY_APP_COOKIE",
  "permissions": ["http.outbound", "env.read", "env.status", "kv.rw", "notify.send"],
  "timeoutMs": 60000
}
```

```json [Multi-Entry Suite]
{
  "id": "alice.demo-suite",
  "name": "Demo App Suite",
  "version": "1.0.0",
  "entry": "src/index.ts",
  "platforms": ["android", "ios"],
  "targetApp": {
    "id": "demo-app",
    "name": "Demo App",
    "androidPkg": "com.example.demo",
    "iosBundleId": "com.example.demo"
  },
  "permissions": ["device.read", "device.input", "ocr.read", "kv.rw"],
  "entries": [
    {
      "id": "daily-checkin",
      "name": "Daily Check-In",
      "exportName": "dailyCheckin",
      "triggerMode": "standard",
      "defaultEnabled": true,
      "defaultInQueue": true
    },
    {
      "id": "bubble-patrol",
      "name": "Bubble Patrol",
      "exportName": "bubblePatrol",
      "triggerMode": "cooldown",
      "defaultEnabled": true,
      "defaultInQueue": false
    }
  ]
}
```

:::

