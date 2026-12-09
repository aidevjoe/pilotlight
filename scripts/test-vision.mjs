#!/usr/bin/env node
/**
 * 本地离线视觉测试脚本（无需连接手机即可快速验证第一层模板匹配与第二层 ONNX 图标检测）
 *
 * 用法示例：
 *   1. 对比测试 pixel / mask / edge 三种模板匹配模式，并生成带标注框的结果图：
 *      node scripts/test-vision.mjs --shot ./screen.png --tpl ./close-btn.png --region 0.2,0.2,0.8,0.7
 *
 *   2. 指定多尺度、彩色匹配与自定义阈值：
 *      node scripts/test-vision.mjs --shot ./screen.png --tpl ./close-btn.png --scales 0.95,1.0,1.05 --color --threshold 0.72
 *
 *   3. 测试第二层端侧 ONNX 通用图标检测（不传具体词则列出全部检测框）：
 *      node scripts/test-vision.mjs --shot ./screen.png --icon close --region 0.15,0.15,0.85,0.8
 *      node scripts/test-vision.mjs --shot ./screen.png --icon "*"
 */

import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import {
  OnnxIconDetector,
  VisionModelManager,
  matchTemplateImage,
} from "../packages/script-runner/dist/index.js";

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
    throw new Error(`无效的 --region 参数（应为 x1,y1,x2,y2，范围 0~1）: ${raw}`);
  }
  return parts;
}

function parseScales(raw) {
  if (!raw || typeof raw !== "string") return [1.0];
  const parts = raw.split(",").map((s) => Number(s.trim()));
  if (parts.length === 0 || parts.some((n) => !Number.isFinite(n) || n <= 0)) {
    throw new Error(`无效的 --scales 参数（如 0.95,1.0,1.05）: ${raw}`);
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
  if (args.help || (!args.shot && !args.tpl && !args.icon)) {
    console.log(`用法:
  node scripts/test-vision.mjs --shot <截图路径> [选项]

选项:
  --tpl <模板路径>          第一层模板图路径（支持透明 PNG 或普通截图）
  --mode <模式>             指定单一模式（auto|pixel|mask|edge）；不传则自动对比 pixel/mask/edge 三种模式
  --threshold <0~1>         模板匹配阈值（默认 pixel/mask=0.80, edge=0.65）
  --region <x1,y1,x2,y2>    归一化搜索区域（0~1），如 0.2,0.2,0.8,0.7
  --base-width <像素>       采集模板时的屏幕宽度（用于跨分辨率缩放）
  --scales <列表>           多尺度因子，如 0.95,1.0,1.05（默认 1.0）
  --color                   启用彩色匹配（默认灰度匹配）
  --icon <标签|*>           测试第二层端侧 ONNX 图标检测（传 "*" 返回全部图标，或传 "close"）
  --icon-threshold <0~1>    ONNX 检测阈值（默认 0.40）
  --models-dir <目录>       本地模型目录（默认 .runtime/models）
  --out <输出图路径>        输出带标注框的结果图（默认 vision-result.png，传 none 可关闭）
`);
    process.exit(0);
  }

  if (!args.shot || typeof args.shot !== "string") {
    throw new Error("必须提供 --shot <截图路径>");
  }
  const shotPath = path.resolve(args.shot);
  if (!fs.existsSync(shotPath)) {
    throw new Error(`找不到截图文件: ${shotPath}`);
  }
  const shotBytes = new Uint8Array(fs.readFileSync(shotPath));
  const shotMeta = await sharp(shotBytes).metadata();
  const shotW = shotMeta.width ?? 0;
  const shotH = shotMeta.height ?? 0;
  const region = parseRegion(args.region);
  const scales = parseScales(args.scales);
  const grayscale = !args.color;
  const templateBaseWidth = args["base-width"] ? Number(args["base-width"]) : undefined;

  console.log(`\n截图: ${shotPath} (${shotW}×${shotH})`);
  if (region) console.log(`搜索区域 (region): [${region.join(", ")}]`);

  const overlayBoxes = [];

  // 1. 第一层：模板匹配对比测试
  if (args.tpl && typeof args.tpl === "string") {
    const tplPath = path.resolve(args.tpl);
    if (!fs.existsSync(tplPath)) {
      throw new Error(`找不到模板文件: ${tplPath}`);
    }
    const tplBytes = new Uint8Array(fs.readFileSync(tplPath));
    const tplMeta = await sharp(tplBytes).metadata();
    console.log(
      `模板: ${tplPath} (${tplMeta.width}×${tplMeta.height}, channels=${tplMeta.channels}, alpha=${Boolean(tplMeta.hasAlpha)})`,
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
        模式: mode,
        阈值: threshold,
        命中数: hits.length,
        最高分: top ? top.score : "-",
        中心坐标: top ? `(${top.center.x}, ${top.center.y})` : "-",
        缩放: top ? top.scale : "-",
        耗时ms: elapsedMs,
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

    console.log("\n=== 第一层：模板匹配结果对比 ===");
    console.table(rows);
  }

  // 2. 第二层：端侧 ONNX 图标检测测试
  if (args.icon) {
    const modelsDir = path.resolve(
      typeof args["models-dir"] === "string" ? args["models-dir"] : ".runtime/models",
    );
    const assetsModelsDir = path.resolve("assets/models");
    const mgr = new VisionModelManager({ runtimeModelsDir: modelsDir, assetsModelsDir });
    const detector = new OnnxIconDetector({ modelManager: mgr });
    const query = args.icon === true || args.icon === "*" ? undefined : String(args.icon);
    const iconThreshold = args["icon-threshold"] ? Number(args["icon-threshold"]) : 0.4;

    try {
      const t0 = performance.now();
      const hits = await detector.detectIcons(shotBytes, query, {
        region,
        threshold: iconThreshold,
        maxResults: 15,
      });
      const elapsedMs = Math.round(performance.now() - t0);
      console.log(
        `\n=== 第二层：端侧 ONNX 图标检测（耗时 ${elapsedMs}ms，命中 ${hits.length} 个） ===`,
      );
      console.table(
        hits.map((h, idx) => ({
          "#": idx + 1,
          标签: h.label,
          综合分: h.score,
          检测分: h.detectScore,
          中心坐标: `(${h.center.x}, ${h.center.y})`,
          区域: `[${h.bounds.join(", ")}]`,
        })),
      );
      for (const h of hits) {
        overlayBoxes.push({
          bounds: h.bounds,
          center: h.center,
          color: "#a855f7",
          label: `icon:${h.label} ${h.score}`,
        });
      }
    } finally {
      await detector.release();
    }
  }

  // 3. 输出可视化标注图，直观检查是否命中准确位置
  if (args.out !== "none" && shotW > 0 && shotH > 0) {
    const outPath = path.resolve(typeof args.out === "string" ? args.out : "vision-result.png");
    const svg = buildOverlaySvg(shotW, shotH, region, overlayBoxes);
    await sharp(shotBytes)
      .composite([{ input: svg, top: 0, left: 0 }])
      .png()
      .toFile(outPath);
    console.log(`\n已生成可视化标注图: ${outPath}（共绘制 ${overlayBoxes.length} 个命中框）`);
  }
}

main().catch((err) => {
  console.error("测试执行失败:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
