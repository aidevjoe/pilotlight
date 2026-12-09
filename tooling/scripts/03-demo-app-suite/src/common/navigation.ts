import type { ScriptContext, ScreenSnapshot } from "@pilot/script-sdk";

export const APP_PACKAGES = {
  android: "com.example.demo",
  ios: "com.example.demo",
} as const;

/**
 * 共享公共逻辑：确保目标 App 已位于前台并顺手关闭常见开屏弹窗。
 * 多入口套件只需在 `src/common/` 中维护 1 份公共代码，esbuild 会统一打入单个 `index.mjs`。
 */
export async function ensureDemoAppForeground(ctx: ScriptContext): Promise<ScreenSnapshot> {
  const dev = await ctx.device.info();
  const targetPkg = dev.platform === "ios" ? APP_PACKAGES.ios : APP_PACKAGES.android;
  const current = await ctx.device.currentApp();

  if (current !== targetPkg) {
    ctx.log.act(`拉起目标应用 (${dev.platform})`, `当前前台为 ${current || "桌面"}`, {
      platform: dev.platform,
      targetPkg,
    });
    await ctx.device.app.start(targetPkg);
    await ctx.sleep(1500);
  } else {
    ctx.log.debug("目标应用已在前台，无需重复冷启动", { targetPkg });
  }

  // 演示：等待最多 3 秒寻找关闭开屏广告按钮
  const closeBtn = await ctx.screen.waitFor(
    { text: /^(跳过|关闭|我知道了)$/ },
    { source: "auto", timeoutMs: 800, intervalMs: 300 },
  );
  if (closeBtn) {
    ctx.log.act(`关闭阻挡弹窗「${closeBtn.text}」`, "保持页面可交互", closeBtn.center);
    await ctx.device.click(closeBtn.center.x, closeBtn.center.y);
    await ctx.sleep(400);
  }

  return ctx.screen.read({ source: "auto" });
}
