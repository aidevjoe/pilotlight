import { defineScript } from "@pilot/script-sdk";

interface HelloParams extends Record<string, unknown> {
  greeting?: string;
}

/**
 * Example 01: Single-file starter script
 *
 * Best for: small utilities, status checks, or simple tap flows with a single entry point.
 * Convention: default export `export default defineScript({ run(ctx) { ... } })`.
 */
export default defineScript<HelloParams>({
  async run(ctx) {
    const greeting = ctx.params.greeting ?? "Hello Pilotlight";

    // 1. Read current device info (supports Android / iOS branching)
    const dev = await ctx.device.info();
    ctx.log.decide(
      `Detected device ${dev.name ?? dev.deviceId} (${dev.platform})`,
      "Loaded hardware metadata via device API",
      {
        deviceId: dev.deviceId,
        platform: dev.platform,
        resolution: `${dev.width}x${dev.height}`,
      },
    );

    // 2. Read foreground app and current screen nodes (auto mode supplements sparse UI trees with OCR)
    const app = await ctx.device.currentApp();
    const snap = await ctx.screen.read({ source: "auto" });
    ctx.log.act("Read current screen", "Demonstrates hybrid UI tree + on-device OCR reading", {
      currentApp: app,
      source: snap.source,
      nodeCount: snap.nodes.length,
    });

    const previewTexts = snap.nodes
      .slice(0, 5)
      .map((n) => n.text)
      .filter(Boolean);
    ctx.log.debug("First 5 recognized text samples", { previewTexts });

    // 3. Each script gets isolated KV storage (available when kv.rw permission is declared).
    //    During dry runs, writes stay in memory without persisting to disk, while reads still see updates.
    const prevRuns = Number((await ctx.store.get<number>("runCount")) ?? 0);
    const nextRuns = prevRuns + 1;
    await ctx.store.set("runCount", nextRuns);
    await ctx.store.set("lastSeenAt", new Date().toISOString());

    ctx.log.info(`${greeting} · Run #${nextRuns}`, {
      prevRuns,
      nextRuns,
    });

    // 4. Return a structured outcome for the Web console task cards and run history
    return {
      status: "done",
      summary: `${greeting} · ${dev.platform} (${dev.width}x${dev.height}) · ${snap.nodes.length} text nodes`,
      data: {
        deviceId: dev.deviceId,
        platform: dev.platform,
        app,
        nodeCount: snap.nodes.length,
        runCount: nextRuns,
        previewTexts,
      },
    };
  },
});
