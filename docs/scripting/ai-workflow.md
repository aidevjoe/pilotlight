# Develop Scripts with AI

Instead of manually inspecting UI trees, guessing coordinates, or writing boilerplate from scratch, you can connect **Cursor**, **Claude**, **Codex**, or **Antigravity** directly to Pilotlight's built-in **MCP Server** and let the AI look at your phone screen, test snippets live, save scripts, and fix failures from snapshots.

## 1. Connect Your AI Client (1 Minute)

1. Open **Settings → Security → AI / MCP Server Integration** in the Pilotlight console.
2. Create an API Bearer token and copy the ready-to-paste **Streamable HTTP** JSON config (`POST http://<host>:8765/api/mcp`).
3. Paste it into your AI client's MCP configuration (see [AI & MCP Integration](/guide/mcp) for stdio bridge details and the full 39-tool reference).

Once connected, the AI can automatically read `pilotlight://sdk/types` and `pilot_get_sdk_docs`, so it always writes valid `@pilot/script-sdk` code without hallucinating APIs.

## 2. Device Script Loop: Look → Test → Save → Self-Heal {#device-loop}

A typical AI-assisted device automation workflow takes four natural-language turns:

1. **Inspect the real screen**: The AI calls `pilot_list_devices` and `pilot_inspect_device` (with `includeScreenshot: true`) to see both the multimodal screenshot and exact UI/OCR nodes.
2. **Test single steps safely**: Before writing a full script, the AI runs quick snippets via `pilot_eval_snippet` (with `dryRun: true` first) to verify selectors, regions, or template matching (`pilot_match_template`).
3. **Save & dry-run**: The AI writes `manifest.json` + `index.ts` directly into Pilotlight using `pilot_save_script` and executes a live test with `pilot_run_script` (`waitSec`).
4. **Fix from failure snapshots**: If a run fails, ask the AI to inspect `pilot_get_failure_snapshot`, `pilot_get_run`, and `pilot_get_run_frame`—it sees the exact screen state and log timeline at failure time and patches the script.

### Copy-Paste Prompt Templates (Device)

::: code-group

```text [Build a Device Script from Scratch]
Connect to my Pilotlight server, list online devices, and inspect the screen of device <name> (include screenshot).
I want a script that opens <App Name>, finds the "Check In" button, taps it, and waits for "Checked In".
First test the lookup with pilot_eval_snippet in dryRun mode, then save it as script id "me.daily-checkin" and run a dry-run to verify.
```

```text [Debug & Fix a Failed Run]
Check the latest failed run of "me.daily-checkin" in Pilotlight using pilot_list_runs, pilot_get_run, and pilot_get_failure_snapshot.
Tell me why it failed based on the screen frame and logs, patch the script with pilot_save_script, and re-run it to confirm the fix.
```

:::

## 3. Headless Script Loop: cURL / HAR → Multi-Account Script {#headless-loop}

For HTTP, protocol, or monitoring tasks, you don't need to hand-code requests:

1. Open browser DevTools → Network → right-click the target request → **Copy as cURL** (or export a `.har` file).
2. Paste the cURL (or `.har` path) to your AI client and ask it to call `pilot_import_http_script`—Pilotlight strips static/analytics noise, converts cookies into `ctx.http.createSession`, suggests TLS `impersonate`, and extracts header credentials into `ctx.env` references.
3. Ask the AI to add `"accountEnv"`, `ctx.run.setOutput(...)`, interactive approvals (`ctx.interact`), or notifications, save via `pilot_save_script`, and verify with `pilot_run_script` (`dryRun: true`).

### Copy-Paste Prompt Template (Headless)

```text
Use pilot_import_http_script to turn this cURL into a Pilotlight Headless script draft:
<paste cURL here>

Then:
1. Declare accountEnv: "MY_APP_COOKIE" so it supports automatic multi-account execution.
2. Mark the account expired via ctx.env.markCurrent("expired") if the API returns 401.
3. Report today's points via ctx.run.setOutput({ points }).
4. Save it with pilot_save_script and run a dry-run check.
```

## 4. Everyday AI Ops & Troubleshooting Prompts {#ops-prompts}

Beyond writing scripts, you can delegate routine Pilotlight operations directly in chat:

- **Device health check**: *"Run `pilot_device_diagnose` on all offline or flaky devices, reconnect ADB and ensure OCR is running."*
- **Schedule management**: *"Create a randomized daily schedule for `me.daily-checkin` between 08:30 and 09:15 using `pilot_save_schedule`."*
- **Batch retry**: *"Check yesterday's multi-account batch runs with `pilot_list_runs`; inspect any failed account logs and retry only the failed ones via `pilot_retry_failed_batch`."*
- **Rollback**: *"Roll back `me.daily-checkin` to the previous working version using `pilot_rollback_script`."*

## 5. Security Best Practices

::: warning Keep Secrets Out of Prompts & Source Code
- **Never paste raw passwords, cookies, or private keys into script source code.** Store credentials in **Env Vars** (referenced via `ctx.env.get` with `allowedEnv` / `accountEnv`) and server keys in **Settings → SSH Hosts** (referenced by profile name via `ctx.ssh.exec`).
- `pilot_upsert_env_var` never echoes secret values back to the AI, and `pilot_import_http_script` never returns or persists HAR response bodies.
- Always ask the AI to run with `dryRun: true` first before executing real taps, writes, or outbound mutations.
:::

- Next: [Common Recipes](/scripting/recipes) · [SDK Reference](/scripting/sdk-reference) · [AI & MCP Integration](/guide/mcp)
