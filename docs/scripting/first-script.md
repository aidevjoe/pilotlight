# First Script in 5 Minutes

Never written a Pilotlight script before? This walkthrough takes you from zero to a working automation in five minutes—directly inside the browser console, with no local IDE setup required.

## Choose Your Mode

Pilotlight scripts come in two flavors:

- **Device Script (`defineDeviceScript` / `defineScript`)**: Controls a real Android or iOS phone—reading UI elements or OCR text, tapping buttons, scrolling, and opening apps.
- **Headless Script (`defineHeadlessScript`)**: Runs inside the L2 sandbox with **no phone attached**—ideal for HTTP API check-ins, health monitors, AI summaries, or remote SSH tasks.

::: tip Fastest Way to Try Built-in Templates
Open **Scripts → Developer Tools** in the console to install any of the 10 official starter templates in one click (such as `hello-device` for phones, or `headless-protocol-starter` / `headless-health-monitor` without a device).
:::

## Walkthrough A: Your First Headless Script (No Phone Needed) {#first-headless}

Let's create a script that fetches a public JSON endpoint, extracts structured output, and finishes cleanly.

### Step 1: Create the Script

1. Open **Scripts → My Scripts** and click **New Script**.
2. Choose **Headless (No Device)** mode, set ID to `demo.ip-check`, and name it `IP & Latency Check`.
3. In the **Permissions** panel (or `manifest.json`), enable `http.outbound`.

### Step 2: Paste the Code

```ts
import { defineHeadlessScript } from "@pilot/script-sdk";

export default defineHeadlessScript({
  async run(ctx) {
    const started = Date.now();

    const data = await ctx.log.step("Query public IP", async () => {
      return await ctx.http.getJson<{ origin: string }>("https://httpbin.org/ip", {
        timeoutMs: 10_000,
      });
    });

    const latencyMs = Date.now() - started;

    // Structured output appears as a clean KV card in Run History
    ctx.run.setOutput({
      ip: data.origin,
      latencyMs,
    });

    return {
      status: "done",
      summary: `Outbound IP ${data.origin} (${latencyMs} ms)`,
    };
  },
});
```

### Step 3: Dry-Run & Inspect Logs

1. Click **Save**, then click **Dry-Run** (or **Run**).
2. Watch the live **Monitor Dock** at the bottom: `ctx.log.step(...)` groups logs into collapsible phases with automatic timing.
3. Open **History** to inspect the structured `ip` and `latencyMs` output card.

## Walkthrough B: Your First Device Script (Android / iOS) {#first-device}

Make sure at least one phone shows **Online** under **Devices**.

### Step 1: Create the Script

1. Open **Scripts → My Scripts** and click **New Script**.
2. Choose **Device** mode, set ID to `demo.hello-device`, and enable permissions: `device.read`, `device.input`, `ocr.read`.

### Step 2: Paste the Code

```ts
import { defineDeviceScript } from "@pilot/script-sdk";

export default defineDeviceScript({
  async run(ctx) {
    const dev = await ctx.device.info();
    ctx.log.info("Connected device", {
      platform: dev.platform,
      size: `${dev.width}x${dev.height}`,
    });

    // Read the current screen (UI tree first, automatic OCR fallback)
    const hit = await ctx.screen.find({ textContains: "Settings" });
    if (!hit) {
      ctx.log.decide("Skip tap", "Settings text not visible on current screen");
      return { status: "skipped", summary: "Target not visible" };
    }

    ctx.log.act("Tap Settings", "Matched visible Settings button", { bounds: hit.bounds });
    await ctx.device.click(hit.center.x, hit.center.y);

    return { status: "done", summary: "Tapped Settings" };
  },
});
```

### Step 3: Try Dry-Run First

Click **Dry-Run** before running live:
- `ctx.device.info()` and `ctx.screen.find(...)` read real device state so you can verify element matching.
- `ctx.device.click(...)` is **safely skipped** during dry-run—nothing is tapped on your phone until you click **Run**.

## Next: Add Credentials & Schedule It

1. **Store secrets safely**: Add tokens or cookies under **Env Vars**, declare `"envAllowlist": ["MY_TOKEN"]` + `"env.read"` in `manifest.json`, and read them via `await ctx.env.get("MY_TOKEN")`. Values are automatically masked as `***` in all logs.
2. **Schedule automatic runs**: Open **Schedules → New Schedule**, pick your script, and choose a **Random Window**, **Fixed Interval**, **Cron**, or **Cooldown Patrol** trigger.

## Where to Go Next

- Want local Git repos, HAR/cURL import, or GitHub Release distribution? → [Script Development & Distribution](/scripting/development)
- Want multi-account scripts, interactive approval forms, AI vision, or SSH automation? → [Practical Recipes](/scripting/recipes)
- Looking up exact method signatures and options? → [SDK Reference](/scripting/sdk-reference)
