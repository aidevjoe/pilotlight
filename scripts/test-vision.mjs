#!/usr/bin/env node
/**
 * Local offline vision test script (verify template matching without a physical device).
 *
 * Examples:
 *   1. Compare pixel / mask / edge template matching modes and render an annotated overlay image:
 *      node scripts/test-vision.mjs --shot ./screen.png --tpl ./close-btn.png --region 0.2,0.2,0.8,0.7
 *
 *   2. Multi-scale, color matching, and custom threshold:
 *      node scripts/test-vision.mjs --shot ./screen.png --tpl ./close-btn.png --scales 0.95,1.0,1.05 --color --threshold 0.72
 */

import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { matchTemplateImage } from "../packages/script-runner/dist/vision/index.js";

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token?.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      args[key] = true;
    } else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

function parseRegion(raw) {
  if (!raw || typeof raw !== "string") return undefined;
  const parts = raw.split(",").map((s) => Number(s.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    throw new Error(`Invalid --region value (expected x1,y1,x2,y2 in 0..1): ${raw}`);
  }
  return parts;
}

function parseScales(raw) {
  if (!raw || typeof raw !== "string") return [1.0];
  const parts = raw.split(",").map((s) => Number(s.trim()));
  if (parts.length === 0 || parts.some((n) => !Number.isFinite(n) || n <= 0)) {
    throw new Error(`Invalid --scales value (e.g. 0.95,1.0,1.05): ${raw}`);
  }
  return parts;
}

function buildOverlaySvg(width, height, region, boxes) {
  const items = [];
  if (region) {
    const rx = Math.round(region[0] * width);
    const ry = Math.round(region[1] * height);
    const rw = Math.round((region[2] - region[0]) * width);
    const rh = Math.round((region[3] - region[1]) * height);
    items.push(
      `<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" fill="none" stroke="#38bdf8" stroke-width="2" stroke-dasharray="8 6" />`,
    );
  }
  for (const b of boxes) {
    const [x1, y1, x2, y2] = b.bounds;
    const w = Math.max(1, x2 - x1);
    const h = Math.max(1, y2 - y1);
    const cx = b.center.x;
    const cy = b.center.y;
    const color = b.color ?? "#22c55e";
    items.push(
      `<rect x="${x1}" y="${y1}" width="${w}" height="${h}" fill="none" stroke="${color}" stroke-width="3" />`,
      `<line x1="${cx - 10}" y1="${cy}" x2="${cx + 10}" y2="${cy}" stroke="${color}" stroke-width="2" />`,
      `<line x1="${cx}" y1="${cy - 10}" x2="${cx}" y2="${cy + 10}" stroke="${color}" stroke-width="2" />`,
      `<rect x="${x1}" y="${Math.max(0, y1 - 24)}" width="${Math.max(120, b.label.length * 9 + 16)}" height="22" rx="4" fill="${color}" />`,
      `<text x="${x1 + 6}" y="${Math.max(15, y1 - 8)}" fill="#0f172a" font-size="13" font-family="monospace" font-weight="700">${b.label}</text>`,
    );
  }
  return Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">${items.join("")}</svg>`,
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.shot && !args.tpl)) {
    console.log(`Usage:
  node scripts/test-vision.mjs --shot <screenshot-path> [options]

Options:
  --tpl <template-path>     Template image path (transparent PNG or standard crop)
  --mode <mode>             Run a single mode (auto|pixel|mask|edge); omit to compare pixel/mask/edge
  --threshold <0..1>        Match threshold (default: pixel/mask=0.80, edge=0.65)
  --region <x1,y1,x2,y2>    Normalized search region (0..1), e.g. 0.2,0.2,0.8,0.7
  --base-width <px>         Screen width when the template was captured (for cross-resolution scaling)
  --scales <list>           Multi-scale factors, e.g. 0.95,1.0,1.05 (default: 1.0)
  --color                   Enable color matching (default: grayscale)
  --out <output-path>       Output path for annotated overlay PNG (default: vision-result.png; pass "none" to disable)
`);
    process.exit(0);
  }

  if (!args.shot || typeof args.shot !== "string") {
    throw new Error("Missing required flag: --shot <screenshot-path>");
  }
  const shotPath = path.resolve(args.shot);
  if (!fs.existsSync(shotPath)) {
    throw new Error(`Screenshot file not found: ${shotPath}`);
  }
  const shotBytes = new Uint8Array(fs.readFileSync(shotPath));
  const shotMeta = await sharp(shotBytes).metadata();
  const shotW = shotMeta.width ?? 0;
  const shotH = shotMeta.height ?? 0;
  const region = parseRegion(args.region);
  const scales = parseScales(args.scales);
  const grayscale = !args.color;
  const templateBaseWidth = args["base-width"] ? Number(args["base-width"]) : undefined;

  console.log(`\nScreenshot: ${shotPath} (${shotW}×${shotH})`);
  if (region) console.log(`Search region: [${region.join(", ")}]`);

  const overlayBoxes = [];

  if (args.tpl && typeof args.tpl === "string") {
    const tplPath = path.resolve(args.tpl);
    if (!fs.existsSync(tplPath)) {
      throw new Error(`Template file not found: ${tplPath}`);
    }
    const tplBytes = new Uint8Array(fs.readFileSync(tplPath));
    const tplMeta = await sharp(tplBytes).metadata();
    console.log(
      `Template: ${tplPath} (${tplMeta.width}×${tplMeta.height}, channels=${tplMeta.channels}, alpha=${Boolean(tplMeta.hasAlpha)})`,
    );

    const modesToRun = typeof args.mode === "string" ? [args.mode] : ["pixel", "mask", "edge"];
    const modeColors = { pixel: "#f97316", mask: "#22c55e", edge: "#eab308", auto: "#22c55e" };
    const rows = [];

    for (const mode of modesToRun) {
      const defaultTh = mode === "edge" ? 0.65 : 0.8;
      const threshold = args.threshold ? Number(args.threshold) : defaultTh;
      const t0 = performance.now();
      const hits = await matchTemplateImage(shotBytes, tplBytes, {
        mode,
        threshold,
        region,
        scales,
        grayscale,
        templateBaseWidth,
        maxResults: 5,
      });
      const elapsedMs = Math.round(performance.now() - t0);
      const top = hits[0];
      rows.push({
        mode,
        threshold,
        hits: hits.length,
        topScore: top ? top.score : "-",
        center: top ? `(${top.center.x}, ${top.center.y})` : "-",
        scale: top ? top.scale : "-",
        elapsedMs,
      });
      if (top) {
        overlayBoxes.push({
          bounds: top.bounds,
          center: top.center,
          color: modeColors[mode] ?? "#22c55e",
          label: `${mode} ${top.score}`,
        });
      }
    }

    console.log("\n=== Template Match Comparison ===");
    console.table(rows);
  }

  if (args.out !== "none" && shotW > 0 && shotH > 0) {
    const outPath = path.resolve(typeof args.out === "string" ? args.out : "vision-result.png");
    const svg = buildOverlaySvg(shotW, shotH, region, overlayBoxes);
    await sharp(shotBytes)
      .composite([{ input: svg, top: 0, left: 0 }])
      .png()
      .toFile(outPath);
    console.log(
      `\nAnnotated overlay image written to: ${outPath} (${overlayBoxes.length} match box(es) drawn)`,
    );
  }
}

main().catch((err) => {
  console.error("Vision test failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
