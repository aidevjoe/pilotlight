import type { ScreenSnapshot, ScriptContext } from "@pilot/script-sdk";

export const APP_PACKAGES = {
  android: "com.example.demo",
  ios: "com.example.demo",
} as const;

/**
 * Shared helper: ensures the target app is in the foreground and dismisses common splash popups.
 * Multi-entry suites only maintain one copy of shared code under `src/common/`; esbuild bundles
 * everything into a single `bundle.mjs`.
 */
export async function ensureDemoAppForeground(ctx: ScriptContext): Promise<ScreenSnapshot> {
  const dev = await ctx.device.info();
  const targetPkg = dev.platform === "ios" ? APP_PACKAGES.ios : APP_PACKAGES.android;
  const current = await ctx.device.currentApp();

  if (current !== targetPkg) {
    ctx.log.act(`Launching target app (${dev.platform})`, `Foreground was ${current || "home"}`, {
      platform: dev.platform,
      targetPkg,
    });
    await ctx.device.app.start(targetPkg);
    await ctx.sleep(1500);
  } else {
    ctx.log.debug("Target app is already in foreground; skipping cold launch", { targetPkg });
  }

  // Wait briefly for common splash/popup dismiss buttons
  const closeBtn = await ctx.screen.waitFor(
    { text: /^(Skip|Close|Got it)$/i },
    { source: "auto", timeoutMs: 800, intervalMs: 300 },
  );
  if (closeBtn) {
    ctx.log.act(
      `Dismissing blocking popup "${closeBtn.text}"`,
      "Keep screen interactive",
      closeBtn.center,
    );
    await ctx.device.click(closeBtn.center.x, closeBtn.center.y);
    await ctx.sleep(400);
  }

  return ctx.screen.read({ source: "auto" });
}
