import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CapabilityGateway,
  createZipBuffer,
  FakeDeviceHandle,
  L2SubprocessDriver,
  ScriptInstaller,
} from "@pilot/script-runner";
import { matchTemplateImage } from "@pilot/script-runner/vision";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * 在 RGBA 缓冲区上绘制一个白色对角线 "×"（可指定背景透明度），用于模拟半透明关闭按钮。
 */
function drawCloseCross(
  rgba: Uint8Array,
  imgW: number,
  x0: number,
  y0: number,
  size: number,
  opts: { transparentBg?: boolean; alpha?: number } = {},
): void {
  const half = size / 2;
  for (let dy = 0; dy < size; dy += 1) {
    for (let dx = 0; dx < size; dx += 1) {
      const p = ((y0 + dy) * imgW + (x0 + dx)) * 4;
      const dist1 = Math.abs(dx - dy);
      const dist2 = Math.abs(dx - (size - 1 - dy));
      const inCircle = Math.hypot(dx - half, dy - half) <= half - 2;
      const isStroke =
        inCircle &&
        (dist1 <= 2.2 || dist2 <= 2.2) &&
        dx >= 7 &&
        dx <= size - 8 &&
        dy >= 7 &&
        dy <= size - 8;

      if (isStroke) {
        rgba[p] = 248;
        rgba[p + 1] = 248;
        rgba[p + 2] = 248;
        rgba[p + 3] = 255;
      } else if (opts.transparentBg) {
        rgba[p] = 0;
        rgba[p + 1] = 0;
        rgba[p + 2] = 0;
        rgba[p + 3] = 0;
      } else if (inCircle) {
        // 半透明深色圆底与原背景混合
        const a = opts.alpha ?? 0.45;
        rgba[p] = Math.round((rgba[p] ?? 0) * (1 - a) + 30 * a);
        rgba[p + 1] = Math.round((rgba[p + 1] ?? 0) * (1 - a) + 30 * a);
        rgba[p + 2] = Math.round((rgba[p + 2] ?? 0) * (1 - a) + 35 * a);
        rgba[p + 3] = 255;
      }
    }
  }
}

async function encodePng(rgba: Uint8Array, width: number, height: number): Promise<Uint8Array> {
  const buf = await sharp(rgba, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

describe("@pilot/script-runner vision (Layer 1 & Layer 2)", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pilot-vision-test-")));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("matches semi-transparent close button over completely different noisy backgrounds using mask & edge modes", async () => {
    const shotW = 360;
    const shotH = 480;
    const targetX = 240;
    const targetY = 180;
    const iconSize = 36;

    // 1. 构造带有复杂变化背景 + 纯白按钮干扰区（模拟「领取并使用」白色按钮）的“截图”
    const shotRgba = new Uint8Array(shotW * shotH * 4);
    for (let y = 0; y < shotH; y += 1) {
      for (let x = 0; x < shotW; x += 1) {
        const p = (y * shotW + x) * 4;
        // 在上方放一块纯白干扰按钮，验证 mask 模式不会误匹配纯白区域
        if (x >= 180 && x < 320 && y >= 120 && y < 165) {
          shotRgba[p] = 255;
          shotRgba[p + 1] = 255;
          shotRgba[p + 2] = 255;
          shotRgba[p + 3] = 255;
        } else {
          shotRgba[p] = (x * 3 + y * 5) % 140;
          shotRgba[p + 1] = (x * 7 + y * 2) % 120;
          shotRgba[p + 2] = (x * 2 + y * 9) % 150;
          shotRgba[p + 3] = 255;
        }
      }
    }
    // 模拟半透明白 ×（叠在深色背景上实际亮度约 190，远低于纯白 250）
    drawCloseCross(shotRgba, shotW, targetX, targetY, iconSize, { alpha: 0.45 });
    for (let dy = 0; dy < iconSize; dy += 1) {
      for (let dx = 0; dx < iconSize; dx += 1) {
        const p = ((targetY + dy) * shotW + (targetX + dx)) * 4;
        if ((shotRgba[p] ?? 0) > 230) {
          shotRgba[p] = 192;
          shotRgba[p + 1] = 192;
          shotRgba[p + 2] = 192;
        }
      }
    }
    const shotPng = await encodePng(shotRgba, shotW, shotH);

    // 2. 透明 Mask 模板（仅保留白色 × 笔画，背景 alpha = 0）
    const maskTplRgba = new Uint8Array(iconSize * iconSize * 4);
    drawCloseCross(maskTplRgba, iconSize, 0, 0, iconSize, { transparentBg: true });
    const maskTplPng = await encodePng(maskTplRgba, iconSize, iconSize);

    const maskHits = await matchTemplateImage(shotPng, maskTplPng, {
      mode: "auto", // 自动检测透明像素走 mask 模式
      threshold: 0.8,
      region: [0.5, 0.25, 0.9, 0.55],
    });
    expect(maskHits.length).toBeGreaterThanOrEqual(1);
    expect(maskHits[0]?.mode).toBe("mask");
    expect(Math.abs((maskHits[0]?.center.x ?? 0) - (targetX + iconSize / 2))).toBeLessThanOrEqual(
      3,
    );
    expect(Math.abs((maskHits[0]?.center.y ?? 0) - (targetY + iconSize / 2))).toBeLessThanOrEqual(
      3,
    );

    // 3. 免抠图普通矩形模板（换一个完全不同的纯暗色背景截图），用 edge 梯度方向模式匹配
    const edgeTplRgba = new Uint8Array(iconSize * iconSize * 4);
    for (let i = 0; i < edgeTplRgba.length; i += 4) {
      edgeTplRgba[i] = 45;
      edgeTplRgba[i + 1] = 20;
      edgeTplRgba[i + 2] = 60;
      edgeTplRgba[i + 3] = 255;
    }
    drawCloseCross(edgeTplRgba, iconSize, 0, 0, iconSize, { alpha: 0.4 });
    const edgeTplPng = await encodePng(edgeTplRgba, iconSize, iconSize);

    const edgeHits = await matchTemplateImage(shotPng, edgeTplPng, {
      mode: "edge",
      threshold: 0.65,
      region: [0.5, 0.25, 0.9, 0.55],
    });
    expect(edgeHits.length).toBeGreaterThanOrEqual(1);
    expect(edgeHits[0]?.mode).toBe("edge");
    expect(Math.abs((edgeHits[0]?.center.x ?? 0) - (targetX + iconSize / 2))).toBeLessThanOrEqual(
      3,
    );
    expect(Math.abs((edgeHits[0]?.center.y ?? 0) - (targetY + iconSize / 2))).toBeLessThanOrEqual(
      3,
    );
  });

  it("supports ctx.screen.findImage from script ZIP assets/ and blocks path traversal", async () => {
    const shotW = 200;
    const shotH = 200;
    const iconSize = 30;
    const shotRgba = new Uint8Array(shotW * shotH * 4);
    shotRgba.fill(40);
    for (let i = 3; i < shotRgba.length; i += 4) shotRgba[i] = 255;
    drawCloseCross(shotRgba, shotW, 80, 90, iconSize);
    const shotPng = await encodePng(shotRgba, shotW, shotH);

    const tplRgba = new Uint8Array(iconSize * iconSize * 4);
    drawCloseCross(tplRgba, iconSize, 0, 0, iconSize, { transparentBg: true });
    const tplPng = await encodePng(tplRgba, iconSize, iconSize);

    const installer = new ScriptInstaller({ runtimeDir: tempDir });
    const zip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "vision-demo",
          name: "Vision Demo",
          version: "1.0.0",
          entry: "index.ts",
          permissions: ["device.read"],
        }),
      },
      { name: "assets/close.png", content: Buffer.from(tplPng) },
      {
        name: "index.ts",
        content: `import { defineScript } from "@pilot/script-sdk";
        export default defineScript({
          async run(ctx) {
            const hit = await ctx.screen.findImage("assets/close.png", { threshold: 0.8 });
            let escapedBlocked = false;
            try {
              await ctx.screen.findImage("../../etc/hosts");
            } catch {
              escapedBlocked = true;
            }
            return { hit, escapedBlocked };
          },
        });`,
      },
    ]);

    const installed = await installer.installZip(zip);
    const device = new FakeDeviceHandle();
    device.mockSize = { width: 200, height: 200 };
    device.mockScreenshot = shotPng;

    const gateway = new CapabilityGateway({
      manifest: installed.manifest,
      device,
      scriptDir: installed.installDir,
    });
    const driver = new L2SubprocessDriver();
    const res = await driver.run({
      manifest: installed.manifest,
      scriptDir: installed.installDir,
      bundlePath: installed.bundlePath,
      gateway,
    });

    expect(res.ok).toBe(true);
    const out = res.output as {
      hit: { center: { x: number; y: number }; mode: string; score: number } | null;
      escapedBlocked: boolean;
    };
    expect(out.hit).not.toBeNull();
    expect(out.hit?.mode).toBe("mask");
    expect(Math.abs((out.hit?.center.x ?? 0) - 95)).toBeLessThanOrEqual(2);
    expect(Math.abs((out.hit?.center.y ?? 0) - 105)).toBeLessThanOrEqual(2);
    expect(out.escapedBlocked).toBe(true);
  });

  it("matches thin-stroke circular close icon mask on 1080x2348 JPEG without vanishing in pyramid or false-matching white blocks", async () => {
    const shotW = 1080;
    const shotH = 2348;
    const cx = 920;
    const cy = 740;
    const cropX = cx - 44;
    const cropY = cy - 49;
    const cropW = 88;
    const cropH = 98;

    const makeSvg = (bgTop: string, bgMid: string) => `
      <svg width="${shotW}" height="${shotH}" xmlns="http://www.w3.org/2000/svg">
        <rect width="100%" height="100%" fill="#2b2117"/>
        <rect x="820" y="650" width="180" height="52" rx="26" fill="${bgTop}"/>
        <rect x="820" y="720" width="180" height="52" rx="26" fill="${bgMid}"/>
        <rect x="80" y="300" width="920" height="140" rx="20" fill="#ffffff"/>
        <circle cx="240" cy="740" r="34" fill="#ffffff"/>
        <line x1="80" y1="600" x2="1000" y2="600" stroke="#ffffff" stroke-width="2"/>
        <circle cx="${cx}" cy="${cy}" r="33" fill="rgba(0,0,0,0.2)" stroke="#e8e8e8" stroke-width="1.5" stroke-opacity="0.92"/>
        <line x1="${cx - 13}" y1="${cy - 13}" x2="${cx + 13}" y2="${cy + 13}" stroke="#e8e8e8" stroke-width="2.2" stroke-opacity="0.92" stroke-linecap="round"/>
        <line x1="${cx + 13}" y1="${cy - 13}" x2="${cx - 13}" y2="${cy + 13}" stroke="#e8e8e8" stroke-width="2.2" stroke-opacity="0.92" stroke-linecap="round"/>
      </svg>`;

    const shotSame = await sharp(Buffer.from(makeSvg("#5a3b18", "#7d4f1d")))
      .jpeg({ quality: 82 })
      .toBuffer();
    const shotDiffBg = await sharp(Buffer.from(makeSvg("#1d3b5a", "#3a2554")))
      .jpeg({ quality: 82 })
      .toBuffer();

    // 模拟前端裁剪 + lum >= 205 生成透明前景 Mask PNG
    const { data: cropRaw } = await sharp(shotSame)
      .extract({ left: cropX, top: cropY, width: cropW, height: cropH })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const tplRaw = Buffer.from(cropRaw);
    for (let i = 0; i < tplRaw.length; i += 4) {
      const lum =
        0.299 * (tplRaw[i] ?? 0) + 0.587 * (tplRaw[i + 1] ?? 0) + 0.114 * (tplRaw[i + 2] ?? 0);
      if (lum < 205) tplRaw[i + 3] = 0;
    }
    const tplPng = await sharp(tplRaw, {
      raw: { width: cropW, height: cropH, channels: 4 },
    })
      .png()
      .toBuffer();

    const hitsSame = await matchTemplateImage(new Uint8Array(shotSame), new Uint8Array(tplPng), {
      mode: "auto",
      threshold: 0.72,
    });
    expect(hitsSame.length).toBe(1);
    expect(hitsSame[0]?.mode).toBe("mask");
    expect(hitsSame[0]?.score ?? 0).toBeGreaterThanOrEqual(0.85);
    expect(Math.abs((hitsSame[0]?.center.x ?? 0) - cx)).toBeLessThanOrEqual(2);
    expect(Math.abs((hitsSame[0]?.center.y ?? 0) - cy)).toBeLessThanOrEqual(2);

    const hitsDiff = await matchTemplateImage(new Uint8Array(shotDiffBg), new Uint8Array(tplPng), {
      mode: "auto",
      threshold: 0.72,
    });
    expect(hitsDiff.length).toBe(1);
    expect(hitsDiff[0]?.mode).toBe("mask");
    expect(hitsDiff[0]?.score ?? 0).toBeGreaterThanOrEqual(0.85);
    expect(Math.abs((hitsDiff[0]?.center.x ?? 0) - cx)).toBeLessThanOrEqual(2);
    expect(Math.abs((hitsDiff[0]?.center.y ?? 0) - cy)).toBeLessThanOrEqual(2);
  });
});
