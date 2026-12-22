# Practical Recipes

Ready-to-adapt patterns for Pilotlight's signature automation capabilities. Each recipe shows the required `manifest.json` permissions and a complete, copy-pasteable script snippet.

## 1. Multi-Account Iteration & CookieCloud {#multi-account}

Declare `"envAllowlist": ["MY_COOKIE"]` in `manifest.json` and read all enabled entries via `await ctx.env.list("MY_COOKIE")`. You have full control over concurrency, delays, retries, and summary reporting in standard TypeScript, while Pilotlight handles credential redaction and status tracking.

- **Permissions**: `"http.outbound"`, `"env.read"`, `"env.status"`
- **Manifest**: `"envAllowlist": ["MY_COOKIE"]`, `"platforms": ["headless"]`

```ts
import { defineHeadlessScript } from "@pilot/script-sdk";

export default defineHeadlessScript({
  async run(ctx) {
    const entries = await ctx.env.list("MY_COOKIE");
    if (entries.length === 0) {
      return { status: "skipped", summary: "No active MY_COOKIE entry" };
    }

    let totalPoints = 0;
    let ok = 0;
    let expired = 0;

    for (const entry of entries) {
      const session = ctx.http.createSession({
        baseUrl: "https://api.example.com",
        cookies: entry.value,
        impersonate: "chrome", // Match real browser TLS / HTTP2 fingerprint
      });

      const res = await session.postJson<{ code: number; points?: number }>("/v1/checkin", {});
      if (res.code === 401) {
        expired += 1;
        await ctx.env.markStatus(entry.id, "expired", "Session rejected by server");
        continue;
      }
      ok += 1;
      totalPoints += res.points ?? 0;
    }

    ctx.run.setOutput({ ok, expired, totalPoints });
    return {
      status: expired === entries.length ? "blocked" : "claimed",
      summary: `${ok}/${entries.length} checked in (+${totalPoints} pts), ${expired} expired`,
    };
  },
});
```

::: tip Automatic CookieCloud Sync & OpenAPI Push
Configure **Env Vars → CookieCloud Sync** in **Push mode** (built-in receiver at `/api/cookiecloud/<key>/update`) or **Pull mode** (subscribe to an existing CookieCloud server). When a script calls `ctx.env.markStatus(entry.id, "expired")`, Pull mode can automatically fetch fresh cookies on demand, reset status to `"active"`, and optionally re-trigger your headless script (`on_recovery` recommended). For custom external pushers (CI pipelines, browsers, or helper tools), you can also push credentials directly via `PUT /api/open/env/upsert`—see [OpenAPI Integration](/guide/openapi).
:::

## 2. Interactive Approvals & Dynamic Forms (`ctx.interact`) {#interactive-approvals}

Ask a human for confirmation or structured input (SMS/OTP code, reward selection, quantity, switches, remarks, password) from either a device or Headless script. Approval alerts bypass quiet hours and render an interactive form card on `/#/approvals` (plus quick action buttons in PWA Web Push).

- **Permissions**: `"notify.send"`

### Supported Dynamic Form Fields (`fields[]`)

Up to **12 fields** per approval; submitted values are returned in `reply.values` (or `approval.values` in async callbacks):

| `type` | UI Control | Common Extra Props | Value Type |
| --- | --- | --- | --- |
| `text` | Single-line input | `placeholder`, `default`, `required` | `string` |
| `password` | Masked input (auto-redacted in logs, DB & audit) | `placeholder`, `required` | `string` |
| `textarea` | Multi-line text box | `placeholder`, `default`, `required` | `string` |
| `number` | Numeric input | `default`, `placeholder`, `required` | `number` |
| `boolean` | Toggle switch | `default`, `description` | `boolean` |
| `select` | Single-choice dropdown | `options: [{ value, label }]`, `default`, `required` | `string` |
| `multiselect` | Multi-choice checkboxes / tags | `options: [{ value, label }]`, `default` (`string[]`) | `string[]` |

### Pattern A: Pause and Wait for Verification Code (`waitForApproval`)

Best for short waits (up to 1 hour) when the script needs an immediate input to continue—for example, entering an **SMS / Captcha verification code** during login or session refresh:

```ts
import { defineHeadlessScript } from "@pilot/script-sdk";

export default defineHeadlessScript({
  async run(ctx) {
    // Trigger SMS / captcha challenge (you can also attach screenshots, captcha bytes, or { qrText } for QR login)
    const captchaRes = await session.fetch("/captcha.png", { responseType: "bytes" });
    const reply = await ctx.interact.waitForApproval({
      title: "Verification Code Required",
      body: "Account login triggered a verification challenge. Enter the code within 5 minutes:",
      level: "warn",
      attachments: [
        ...(captchaRes.bytes
          ? [
              {
                data: captchaRes.bytes,
                mimeType: "image/png" as const,
                caption: "Graphic Captcha",
                redactOnResolve: true, // Auto-delete sensitive image after resolution
              },
            ]
          : []),
        // For QR code login, pass: { qrText: loginUrl, caption: "Scan to log in", redactOnResolve: true }
        // Or reference a saved run artifact: { artifactId: saved.artifactId }
      ],
      fields: [
        {
          id: "code",
          label: "SMS / Captcha Code",
          type: "password", // Use "text" if you want characters visible while typing
          placeholder: "Enter 6-digit code",
          required: true,
        },
        {
          id: "saveToEnv",
          label: "Save refreshed session back to Env Center",
          type: "boolean",
          default: true,
        },
        { id: "note", label: "Note", type: "text", placeholder: "Optional remark" },
      ],
      actions: [
        { id: "submit", label: "Submit & Continue", style: "primary" },
        { id: "cancel", label: "Cancel", style: "danger", skipValidation: true },
      ],
      timeoutMs: 5 * 60_000,
    });

    if (reply.status !== "resolved" || reply.action !== "submit") {
      return { status: "blocked", reason: `Verification not completed (${reply.status})` };
    }

    const code = String(reply.values?.code ?? "");
    const saveToEnv = Boolean(reply.values?.saveToEnv);
    // `code` (type: "password") is automatically registered in the log redactor
    ctx.log.info("Verification code received, submitting login", { saveToEnv, note: reply.values?.note });
    void code; // Pass `code` to your login API without logging it

    return { status: "done", summary: "Verification submitted and session refreshed" };
  },
});
```

### Pattern B: Async Callback with Dynamic Form (`requestApproval` + `onApproval`)

Best for long waits (up to 7 days) without holding a worker slot—for example, a **Server / NAS Disk Space Alert** where you decide hours later which cleanup actions to execute via `ctx.ssh.exec` (requires `"notify.send"` and `"ssh.exec"`):

```ts
import { defineHeadlessScript } from "@pilot/script-sdk";

export default defineHeadlessScript({
  async run(ctx) {
    const receipt = await ctx.interact.requestApproval({
      title: "Disk Usage High on nas-prod (89%)",
      body: "Root partition has only 18 GB free. Pick cleanup tasks to run when ready:",
      level: "warn",
      payload: { host: "nas-prod", usagePercent: 89 },
      fields: [
        {
          id: "tasks",
          label: "Cleanup Tasks",
          type: "multiselect",
          required: true,
          default: ["docker_prune", "journal_vacuum"],
          options: [
            { value: "docker_prune", label: "Prune unused Docker images" },
            { value: "journal_vacuum", label: "Vacuum systemd journal logs" },
            { value: "tmp_clean", label: "Clean /tmp files older than N days" },
          ],
        },
        {
          id: "mode",
          label: "Docker Prune Scope",
          type: "select",
          default: "dangling",
          options: [
            { value: "dangling", label: "Dangling images only (Safe)" },
            { value: "all", label: "All unused images" },
          ],
        },
        { id: "retainDays", label: "Log / Temp Retention (days)", type: "number", default: 7, required: true },
        { id: "memo", label: "Audit Memo", type: "textarea", placeholder: "Optional note recorded in run history" },
      ],
      actions: [
        { id: "cleanup", label: "Run Cleanup", style: "primary", confirm: true, callback: true },
        { id: "ignore", label: "Ignore for Now", style: "default", skipValidation: true },
      ],
      ttlMs: 24 * 3600_000,
    });
    return { status: "waiting", summary: `Awaiting cleanup approval (${receipt.approvalId})` };
  },

  async onApproval(ctx, approval) {
    if (approval.action !== "cleanup") {
      return { status: "skipped", summary: "User ignored disk alert" };
    }
    const host = String(approval.payload?.host ?? "nas-prod");
    const tasks = (approval.values?.tasks as string[] | undefined) ?? [];
    const retainDays = Number(approval.values?.retainDays ?? 7);
    const mode = String(approval.values?.mode ?? "dangling");

    const cmds: string[] = [];
    if (tasks.includes("docker_prune")) {
      cmds.push(mode === "all" ? "docker image prune -af" : "docker image prune -f");
    }
    if (tasks.includes("journal_vacuum")) {
      cmds.push(`journalctl --vacuum-time=${retainDays}d`);
    }
    if (tasks.includes("tmp_clean")) {
      cmds.push(`find /tmp -type f -mtime +${retainDays} -delete`);
    }

    if (cmds.length > 0) {
      await ctx.ssh.exec(host, cmds.join(" && "), { timeoutMs: 60_000 });
    }
    ctx.log.info("Cleanup completed", { host, tasks, memo: approval.values?.memo, by: approval.resolvedBy });
    return { status: "done", summary: `Cleaned ${host}: ${tasks.join(", ")}` };
  },
});
```

## 3. Live Human Takeover on Real Devices (`ctx.waitForHuman`) {#human-takeover}

When a device script hits a slider CAPTCHA or SMS login wall, pause the run, automatically unlock touch control in the live casting console, and notify the user to solve it manually:

```ts
const captcha = await ctx.screen.find({ textContains: "Verify you are human" });
if (captcha) {
  const res = await ctx.waitForHuman("Please solve the CAPTCHA on the live screen", {
    title: "CAPTCHA Assistance Needed",
    timeoutMs: 5 * 60_000,
    notify: true,
  });
  if (!res.resumed) {
    return { status: "blocked", reason: `Human takeover ${res.action}` };
  }
}
```

## 4. BYOK Managed AI Vision Fallback (`ctx.ai`) {#ai-vision}

Combine fast deterministic UI/OCR matching with host-managed AI vision (`Settings → AI Models`) as a graceful fallback for dynamic popups or unlabeled icons—API keys never enter the sandbox, and `ctx.env` secrets are automatically redacted from prompts.

- **Permissions**: `"ai.invoke"`, `"device.read"`, `"device.input"`

```ts
const caps = await ctx.ai.capabilities(); // Requires no permission
let hit = await ctx.screen.find({ textContains: "Close" });

if (!hit && caps.vision) {
  const loc = await ctx.ai.locate("Translucent close (X) icon in the top-right corner", {
    minConfidence: 0.7,
    tier: "fast",
  });
  if (loc.found && loc.x !== undefined && loc.y !== undefined) {
    await ctx.device.click(loc.x, loc.y);
    return { status: "done", summary: `Closed modal via AI (${loc.model})` };
  }
}
```

## 5. Audited Remote SSH Automation (`ctx.ssh`) {#remote-ssh}

Automate Linux servers or NAS hosts without storing IPs, passwords, or private keys inside scripts. Add the host once under **Settings → SSH Hosts** (with SHA-256 host-key pinning), then reference it by profile name:

- **Permissions**: `"ssh.exec"`

```ts
import { defineHeadlessScript } from "@pilot/script-sdk";

export default defineHeadlessScript<{ host?: string }>({
  async run(ctx) {
    const target = ctx.params.host || "nas-prod";
    const res = await ctx.ssh.exec(target, "df -h / && docker ps --format '{{.Names}}: {{.Status}}'", {
      timeoutMs: 20_000,
    });

    if (res.exitCode !== 0) {
      throw new Error(`SSH failed (${res.exitCode}): ${res.stderr}`);
    }

    await ctx.run.saveArtifact("server-health.txt", res.stdout, "text/plain");
    ctx.run.setOutput({ host: target, exitCode: res.exitCode, durationMs: res.durationMs });
    return { status: "done", summary: `${target} checked in ${res.durationMs} ms` };
  },
});
```

## 6. Structured Output, Artifacts & Webhook Sync Return {#output-artifacts}

- **`ctx.run.setOutput(data)`**: Stores up to 64 KB of auto-redacted structured metrics. Displayed as KV cards in History, usable as `{{output.<key>}}` in notification templates to reference custom fields reported by the script, and returned directly to callers in [External Webhooks](/guide/webhooks) sync return mode.
- **`ctx.run.saveArtifact(name, content, mimeType?)`**: Saves screenshots (`Uint8Array`), JSON, or CSV files (up to 16 MiB/file, 10 files / 64 MiB per run), automatically cleaned up with history retention.
