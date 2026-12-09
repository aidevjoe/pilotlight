import {
  type ImageMatchMode,
  type ImageMatchResult,
  type NormalizedRegion,
  defineScript,
} from "@pilot/script-sdk";

function parseRegionParam(raw: unknown): NormalizedRegion | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const parts = raw.split(",").map((s) => Number(s.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    throw new Error(`region 参数格式错误（应为 x1,y1,x2,y2）: ${raw}`);
  }
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 0];
}

export const compareTemplateModes = defineScript<{
  templatePath?: string;
  region?: string;
  pixelThreshold?: number;
  edgeThreshold?: number;
  templateBaseWidth?: number;
  multiScale?: boolean;
  grayscale?: boolean;
  clickBest?: boolean;
}>({
  async run(ctx) {
    const templatePath = ctx.params.templatePath?.trim() || "assets/close-btn.png";
    const region = parseRegionParam(ctx.params.region);
    const pixelThreshold = ctx.params.pixelThreshold ?? 0.78;
    const edgeThreshold = ctx.params.edgeThreshold ?? 0.62;
    const templateBaseWidth =
      ctx.params.templateBaseWidth && ctx.params.templateBaseWidth > 0
        ? ctx.params.templateBaseWidth
        : undefined;
    const scales = ctx.params.multiScale ? [0.95, 1.0, 1.05] : [1.0];
    const grayscale = ctx.params.grayscale ?? true;

    const dev = await ctx.device.info();
    ctx.log.info("开始模板匹配多模式对比", {
      device: `${dev.name ?? dev.deviceId} (${dev.platform} ${dev.width}×${dev.height})`,
      templatePath,
      region,
      scales,
      grayscale,
      dryRun: ctx.run.dryRun,
    });

    const modes: Array<{ mode: Exclude<ImageMatchMode, "auto">; threshold: number }> = [
      { mode: "pixel", threshold: pixelThreshold },
      { mode: "mask", threshold: pixelThreshold },
      { mode: "edge", threshold: edgeThreshold },
    ];

    const comparison: Array<{
      mode: string;
      threshold: number;
      hit: ImageMatchResult | null;
      elapsedMs: number;
    }> = [];
    let bestHit: ImageMatchResult | null = null;

    for (const item of modes) {
      if (ctx.signal.aborted) break;
      const t0 = Date.now();
      const hit = await ctx.screen.findImage(templatePath, {
        mode: item.mode,
        threshold: item.threshold,
        region,
        templateBaseWidth,
        scales,
        grayscale,
      });
      const elapsedMs = Date.now() - t0;
      comparison.push({ mode: item.mode, threshold: item.threshold, hit, elapsedMs });
      ctx.log.info(`[${item.mode}] ${hit ? "命中" : "未命中"} (${elapsedMs}ms)`, {
        score: hit?.score,
        center: hit?.center,
        bounds: hit?.bounds,
        scale: hit?.scale,
      });
      if (hit && (!bestHit || hit.score > bestHit.score)) {
        bestHit = hit;
      }
    }

    if (bestHit && ctx.params.clickBest) {
      ctx.log.act("点击最佳命中坐标", `模式 ${bestHit.mode} 得分 ${bestHit.score}`, bestHit.center);
      await ctx.device.click(bestHit.center.x, bestHit.center.y);
    }

    return {
      status: bestHit ? "done" : "skipped",
      summary: bestHit
        ? `最佳命中：${bestHit.mode} 模式（得分 ${bestHit.score}，坐标 ${bestHit.center.x},${bestHit.center.y}）`
        : "三种模式均未命中，可调低阈值或放大 region 重试",
      data: { comparison, bestHit },
    };
  },
});

export const findImageSingle = defineScript<{
  action?: "findImage" | "findAllImages" | "waitImage";
  templatePath?: string;
  mode?: ImageMatchMode;
  threshold?: number;
  region?: string;
  timeoutMs?: number;
  clickBest?: boolean;
}>({
  async run(ctx) {
    const action = ctx.params.action ?? "findImage";
    const templatePath = ctx.params.templatePath?.trim() || "assets/close-btn.png";
    const mode = ctx.params.mode ?? "auto";
    const threshold = ctx.params.threshold ?? 0.78;
    const region = parseRegionParam(ctx.params.region);
    const timeoutMs = ctx.params.timeoutMs ?? 5000;

    const t0 = Date.now();
    let hits: ImageMatchResult[] = [];
    if (action === "findAllImages") {
      hits = await ctx.screen.findAllImages(templatePath, { mode, threshold, region });
    } else if (action === "waitImage") {
      const hit = await ctx.screen.waitImage(templatePath, { mode, threshold, region, timeoutMs });
      if (hit) hits = [hit];
    } else {
      const hit = await ctx.screen.findImage(templatePath, { mode, threshold, region });
      if (hit) hits = [hit];
    }
    const elapsedMs = Date.now() - t0;

    ctx.log.info(`${action} 完成（${elapsedMs}ms，命中 ${hits.length} 个）`, { hits });

    if (hits[0] && ctx.params.clickBest) {
      ctx.log.act("点击首个命中图标", `${action} 得分 ${hits[0].score}`, hits[0].center);
      await ctx.device.click(hits[0].center.x, hits[0].center.y);
    }

    return {
      status: hits.length > 0 ? "done" : "skipped",
      summary:
        hits.length > 0
          ? `${action} 命中 ${hits.length} 个（最高分 ${hits[0]?.score}，耗时 ${elapsedMs}ms）`
          : `${action} 未命中（耗时 ${elapsedMs}ms）`,
      data: { action, elapsedMs, hits },
    };
  },
});

export const findIconOnnx = defineScript<{
  query?: string;
  threshold?: number;
  semanticThreshold?: number;
  region?: string;
  clickBest?: boolean;
}>({
  async run(ctx) {
    const query = ctx.params.query?.trim() || undefined;
    const threshold = ctx.params.threshold ?? 0.4;
    const semanticThreshold = ctx.params.semanticThreshold ?? 0.22;
    const region = parseRegionParam(ctx.params.region);

    const t0 = Date.now();
    const hits = await ctx.screen.findAllIcons(query, {
      threshold,
      semanticThreshold,
      region,
      maxResults: 15,
    });
    const elapsedMs = Date.now() - t0;

    ctx.log.info(`端侧 ONNX 检测完成（${elapsedMs}ms，命中 ${hits.length} 个）`, {
      query: query ?? "*",
      region,
      hits,
    });

    if (hits[0] && ctx.params.clickBest) {
      ctx.log.act(
        "点击首个检测到的图标",
        `label=${hits[0].label}, score=${hits[0].score}`,
        hits[0].center,
      );
      await ctx.device.click(hits[0].center.x, hits[0].center.y);
    }

    return {
      status: hits.length > 0 ? "done" : "skipped",
      summary:
        hits.length > 0
          ? `检测到 ${hits.length} 个图标（首个 ${hits[0]?.label} @ ${hits[0]?.center.x},${hits[0]?.center.y}，耗时 ${elapsedMs}ms）`
          : `未检测到符合条件的图标（耗时 ${elapsedMs}ms）`,
      data: { query: query ?? "*", elapsedMs, hits },
    };
  },
});

export default compareTemplateModes;
