import { defineScript } from "@pilot/script-sdk";

interface HelloParams extends Record<string, unknown> {
  greeting?: string;
}

/**
 * 示例 01：单文件脚本入门
 *
 * 适合场景：只需要 1 个独立入口的小工具、状态巡检或简单点击流程。
 * 入口约定：默认导出 `export default defineScript({ run(ctx) { ... } })`。
 */
export default defineScript<HelloParams>({
  async run(ctx) {
    const greeting = ctx.params.greeting ?? "Hello Pilotlight";

    // 1. 读取当前运行设备信息（支持 Android / iOS 区分逻辑）
    const dev = await ctx.device.info();
    ctx.log.decide(`识别运行设备为 ${dev.name ?? dev.deviceId} (${dev.platform})`, "已通过设备 API 读取硬件元信息", {
      deviceId: dev.deviceId,
      platform: dev.platform,
      resolution: `${dev.width}x${dev.height}`,
    });

    // 2. 读取前台应用与当前屏幕节点（auto 模式：控件树稀疏时自动补强 OCR）
    const app = await ctx.device.currentApp();
    const snap = await ctx.screen.read({ source: "auto" });
    ctx.log.act("读取当前屏幕内容", "演示控件树与端侧 OCR 融合读取", {
      currentApp: app,
      source: snap.source,
      nodeCount: snap.nodes.length,
    });

    const previewTexts = snap.nodes
      .slice(0, 5)
      .map((n) => n.text)
      .filter(Boolean);
    ctx.log.debug("前 5 条识别文本样本", { previewTexts });

    // 3. 每个脚本拥有相互隔离的 KV 存储（仅声明 kv.rw 权限时可读写）
    //    试运行时写入只进内存层、不落盘，随后读回仍能看到新值。
    const prevRuns = Number((await ctx.store.get<number>("runCount")) ?? 0);
    const nextRuns = prevRuns + 1;
    await ctx.store.set("runCount", nextRuns);
    await ctx.store.set("lastSeenAt", new Date().toISOString());

    ctx.log.info(`${greeting} · 第 ${nextRuns} 次执行`, {
      prevRuns,
      nextRuns,
    });

    // 4. 返回结构化结果，供 Web 控制台任务卡片与运行记录展示
    return {
      status: "done",
      summary: `${greeting} · ${dev.platform} (${dev.width}x${dev.height}) · 识别 ${snap.nodes.length} 条文本`,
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
