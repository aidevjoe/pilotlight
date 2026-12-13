# `manifest.json` Specification

**English** | [简体中文](MANIFEST.zh-CN.md)

Every script directory must contain a `manifest.json` describing the script's identity, supported platforms, permission audit list, parameter schema, and (optionally) multi-entry suite descriptors.

## Core Fields

| Field | Required | Type | Description |
| --- | --- | --- | --- |
| `id` | Yes | `string` | Globally unique identifier, recommended `<author>.<script-name>` (e.g., `alice.daily-sign`; lowercase letters, digits, `.`, `_`, `-` only) |
| `name` | Yes | `string` | Display name shown in the console |
| `version` | Yes | `string` | Semantic version (e.g., `1.0.0`); increment on every release |
| `entry` | Yes | `string` | Source entry file (e.g., `index.ts` or `src/index.ts`); rewritten to `index.mjs` automatically when bundled |
| `permissions` | Yes | `ScriptPermission[]` | Declared capabilities enforced by the Pilotlight sandbox and surfaced to users during installation |
| `author` | No | `string` | Author identifier |
| `description` | No | `string` | Short description of what the script does |
| `platforms` | No | `("android" \| "ios" \| "headless")[]` | Supported platforms (`headless` runs without physical devices); omit to allow scheduling on all platforms |
| `triggerMode` | No | `"manual" \| "queue" \| "cooldown" \| "hybrid"` | Default scheduling mode (see below) |
| `targetApp` | No | `{ id, name, androidPkg?, iosBundleId? }` | Target app metadata used to group scripts in the console |
| `tags` | No | `string[]` | Searchable tags in the marketplace |
| `timeoutMs` | No | `number` | Per-run hard timeout in milliseconds (triggers `SIGKILL` protection) |
| `accountEnv` | No | `string` | Managed env var name for automatic multi-account execution (auto-included in `allowedEnv`; scripts write single-account code using `ctx.env.get` / `ctx.env.markCurrent`) |
| `allowedEnv` | No | `string[]` | Least-privilege env var allowlist; required (either `accountEnv` or `allowedEnv`) whenever `permissions` includes `env.read` or `env.status` |
| `params` | No | `ScriptParamsSchema` | JSON Schema subset rendered as a parameter form and injected into `ctx.params` |
| `taskKinds` | No | `{ id: string; label: string }[]` | Fine-grained task categories selectable in schedules and queues |
| `entries` | No | `ScriptEntryDescriptor[]` | Multi-entry suite declarations exposing multiple sub-tasks from a single ZIP package |

## `triggerMode` Values

| Value | Meaning | Typical Use Case |
| --- | --- | --- |
| `manual` | Manual single run | Utility scripts, one-off setup, or on-demand triggers |
| `queue` | Batch queue task | Daily check-ins or browsing flows queued sequentially with other tasks |
| `cooldown` | Cooldown patrol | Recurring collection tasks that report their next wake-up interval in the return value |
| `hybrid` | Mixed suite | Multi-entry suites where some entries run in `queue` mode and others run in `cooldown` mode |

## `permissions` & Risk Tiers

| Permission | Risk Tier | Granted Capability |
| --- | --- | --- |
| `device.read` | Low | Read device resolution, foreground app, UI hierarchy, and screenshots |
| `ocr.read` | Low | Run on-device or API OCR text recognition (`ctx.screen.read`) |
| `kv.rw` | Low | Read/write script-isolated persistent KV storage (`ctx.store`) |
| `env.read` | Medium | Read declared credentials/environment variables (`ctx.env.get` / `ctx.env.list`; requires `accountEnv` or `allowedEnv` allowlist; auto-redacted in logs) |
| `env.status` | Medium | Report declared credential status back to the Env Center (`ctx.env.markCurrent` / `ctx.env.markStatus`) |
| `notify.send` | Medium | Send alerts through configured notification channels (`ctx.notify.send`) |
| `device.input` | Medium | Tap, swipe, back, home, input text, and start/stop apps |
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
  "triggerMode": "hybrid",
  "entries": [
    {
      "id": "daily-checkin",
      "name": "Daily Check-In",
      "exportName": "dailyCheckin",
      "triggerMode": "queue",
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
