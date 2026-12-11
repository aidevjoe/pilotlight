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
    throw new Error(`Invalid region parameter (expected x1,y1,x2,y2): ${raw}`);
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
    ctx.log.info("Starting multi-mode template match comparison", {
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
      ctx.log.info(`[${item.mode}] ${hit ? "hit" : "miss"} (${elapsedMs}ms)`, {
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
      ctx.log.act(
        "Tapping best match",
        `mode=${bestHit.mode} score=${bestHit.score}`,
        bestHit.center,
      );
      await ctx.device.click(bestHit.center.x, bestHit.center.y);
    }

    return {
      status: bestHit ? "done" : "skipped",
      summary: bestHit
        ? `Best match: ${bestHit.mode} mode (score ${bestHit.score} @ ${bestHit.center.x},${bestHit.center.y})`
        : "No match across all three modes; try lowering thresholds or widening region",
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

    ctx.log.info(`${action} finished (${elapsedMs}ms, ${hits.length} hit(s))`, { hits });

    if (hits[0] && ctx.params.clickBest) {
      ctx.log.act(
        "Tapping first matched icon",
        `${action} score=${hits[0].score}`,
        hits[0].center,
      );
      await ctx.device.click(hits[0].center.x, hits[0].center.y);
    }

    return {
      status: hits.length > 0 ? "done" : "skipped",
      summary:
        hits.length > 0
          ? `${action} found ${hits.length} hit(s) (top score ${hits[0]?.score}, ${elapsedMs}ms)`
          : `${action} found no matches (${elapsedMs}ms)`,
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

    ctx.log.info(`On-device ONNX detection finished (${elapsedMs}ms, ${hits.length} hit(s))`, {
      query: query ?? "*",
      region,
      hits,
    });

    if (hits[0] && ctx.params.clickBest) {
      ctx.log.act(
        "Tapping first detected icon",
        `label=${hits[0].label}, score=${hits[0].score}`,
        hits[0].center,
      );
      await ctx.device.click(hits[0].center.x, hits[0].center.y);
    }

    return {
      status: hits.length > 0 ? "done" : "skipped",
      summary:
        hits.length > 0
          ? `Detected ${hits.length} icon(s) (first ${hits[0]?.label} @ ${hits[0]?.center.x},${hits[0]?.center.y}, ${elapsedMs}ms)`
          : `No matching icons detected (${elapsedMs}ms)`,
      data: { query: query ?? "*", elapsedMs, hits },
    };
  },
});

export default compareTemplateModes;
