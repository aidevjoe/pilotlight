import crypto from "node:crypto";
import type { ImageMatchMode, ImageMatchOptions, ImageMatchResult } from "@pilot/script-sdk";
import { loadSharp } from "./sharp-loader.js";

export interface RawRgbaImage {
  data: Uint8Array;
  width: number;
  height: number;
}

interface RawGrayImage {
  gray: Float32Array;
  width: number;
  height: number;
}

interface CandidateHit {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
  scale: number;
}

/** 扁平化 TypedArray 边缘模板（SoA 结构，消除内循环对象解引用）。 */
interface FlatEdgeTemplate {
  dx: Int32Array;
  dy: Int32Array;
  gx: Float32Array;
  gy: Float32Array;
  len: number;
}

/** 扁平化纯色透明 Mask 模板（前景点 + 2px 外环点 + 边界梯度）。 */
interface FlatMaskTemplate {
  fgDx: Int32Array;
  fgDy: Int32Array;
  fgLen: number;
  ringDx: Int32Array;
  ringDy: Int32Array;
  ringLen: number;
  edge: FlatEdgeTemplate;
  isBrightForeground: boolean;
}

interface FlatPixelTemplate {
  dx: Int32Array;
  dy: Int32Array;
  dtGray: Float32Array;
  dtR: Float32Array;
  dtG: Float32Array;
  dtB: Float32Array;
  len: number;
  meanGray: number;
  normGray: number;
  meanR: number;
  meanG: number;
  meanB: number;
  normR: number;
  normG: number;
  normB: number;
}

const MAX_CACHE_ENTRIES = 64;
const decodedTemplateCache = new Map<string, RawRgbaImage>();

function putCache(key: string, img: RawRgbaImage): void {
  if (decodedTemplateCache.has(key)) {
    decodedTemplateCache.delete(key);
  } else if (decodedTemplateCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = decodedTemplateCache.keys().next().value;
    if (oldest !== undefined) decodedTemplateCache.delete(oldest);
  }
  decodedTemplateCache.set(key, img);
}

async function decodeToRgba(bytes: Uint8Array, cacheKey?: string): Promise<RawRgbaImage> {
  if (cacheKey) {
    const cached = decodedTemplateCache.get(cacheKey);
    if (cached) {
      putCache(cacheKey, cached);
      return cached;
    }
  }
  const sharp = await loadSharp();
  const { data, info } = await sharp(bytes)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const img: RawRgbaImage = {
    data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    width: info.width,
    height: info.height,
  };
  if (cacheKey) {
    putCache(cacheKey, img);
  }
  return img;
}

async function resizeRgba(img: RawRgbaImage, width: number, height: number): Promise<RawRgbaImage> {
  const sharp = await loadSharp();
  const { data, info } = await sharp(img.data, {
    raw: { width: img.width, height: img.height, channels: 4 },
  })
    .resize(width, height, { fit: "fill", kernel: "cubic" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    width: info.width,
    height: info.height,
  };
}

function toGrayscale(img: RawRgbaImage): Float32Array {
  const { data, width, height } = img;
  const out = new Float32Array(width * height);
  for (let i = 0, p = 0; i < out.length; i += 1, p += 4) {
    out[i] = 0.299 * (data[p] ?? 0) + 0.587 * (data[p + 1] ?? 0) + 0.114 * (data[p + 2] ?? 0);
  }
  return out;
}

/** 纯 JS 2× 盒式下采样灰度图（比反复走 sharp 编解码快 10 倍以上）。 */
function downsampleGray2x(gray: Float32Array, width: number, height: number): RawGrayImage {
  const nw = Math.max(4, width >> 1);
  const nh = Math.max(4, height >> 1);
  const out = new Float32Array(nw * nh);
  for (let y = 0; y < nh; y += 1) {
    const sy0 = (y << 1) * width;
    const sy1 = sy0 + width;
    const dy = y * nw;
    for (let x = 0; x < nw; x += 1) {
      const sx = x << 1;
      out[dy + x] =
        0.25 *
        ((gray[sy0 + sx] ?? 0) +
          (gray[sy0 + sx + 1] ?? 0) +
          (gray[sy1 + sx] ?? 0) +
          (gray[sy1 + sx + 1] ?? 0));
    }
  }
  return { gray: out, width: nw, height: nh };
}

/** 纯 JS 2× 盒式下采样 RGBA 图（用于彩色金字塔或模板降采样）。 */
function downsampleRgba2x(img: RawRgbaImage): RawRgbaImage {
  const { data, width, height } = img;
  const nw = Math.max(4, width >> 1);
  const nh = Math.max(4, height >> 1);
  const out = new Uint8Array(nw * nh * 4);
  for (let y = 0; y < nh; y += 1) {
    const sy0 = (y << 1) * width;
    const sy1 = sy0 + width;
    for (let x = 0; x < nw; x += 1) {
      const sx = x << 1;
      const p00 = (sy0 + sx) << 2;
      const p01 = p00 + 4;
      const p10 = (sy1 + sx) << 2;
      const p11 = p10 + 4;
      const dp = (y * nw + x) << 2;
      out[dp] =
        (((data[p00] ?? 0) + (data[p01] ?? 0) + (data[p10] ?? 0) + (data[p11] ?? 0)) >> 2) & 0xff;
      out[dp + 1] =
        (((data[p00 + 1] ?? 0) +
          (data[p01 + 1] ?? 0) +
          (data[p10 + 1] ?? 0) +
          (data[p11 + 1] ?? 0)) >>
          2) &
        0xff;
      out[dp + 2] =
        (((data[p00 + 2] ?? 0) +
          (data[p01 + 2] ?? 0) +
          (data[p10 + 2] ?? 0) +
          (data[p11 + 2] ?? 0)) >>
          2) &
        0xff;
      out[dp + 3] =
        (((data[p00 + 3] ?? 0) +
          (data[p01 + 3] ?? 0) +
          (data[p10 + 3] ?? 0) +
          (data[p11 + 3] ?? 0)) >>
          2) &
        0xff;
    }
  }
  return { data: out, width: nw, height: nh };
}

/**
 * 2× 下采样模板 RGBA：
 * - 不透明模板走标准盒式平均；
 * - 透明 Mask 模板采用保细线策略（2×2 块内只要存在不透明前景就保留最大 alpha，
 *   RGB 仅对不透明子像素求均值），防止 1–2px 细描边图标在金字塔下采样时消失。
 */
function downsampleTemplateRgba2x(img: RawRgbaImage, preserveThinAlpha: boolean): RawRgbaImage {
  if (!preserveThinAlpha) return downsampleRgba2x(img);
  const { data, width, height } = img;
  const nw = Math.max(4, width >> 1);
  const nh = Math.max(4, height >> 1);
  const out = new Uint8Array(nw * nh * 4);
  for (let y = 0; y < nh; y += 1) {
    const sy0 = (y << 1) * width;
    const sy1 = sy0 + width;
    for (let x = 0; x < nw; x += 1) {
      const sx = x << 1;
      const p00 = (sy0 + sx) << 2;
      const p01 = p00 + 4;
      const p10 = (sy1 + sx) << 2;
      const p11 = p10 + 4;
      const dp = (y * nw + x) << 2;

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let maxA = 0;
      let count = 0;

      const a00 = data[p00 + 3] ?? 0;
      if (a00 >= 128) {
        rSum += data[p00] ?? 0;
        gSum += data[p00 + 1] ?? 0;
        bSum += data[p00 + 2] ?? 0;
        if (a00 > maxA) maxA = a00;
        count += 1;
      }
      const a01 = data[p01 + 3] ?? 0;
      if (a01 >= 128) {
        rSum += data[p01] ?? 0;
        gSum += data[p01 + 1] ?? 0;
        bSum += data[p01 + 2] ?? 0;
        if (a01 > maxA) maxA = a01;
        count += 1;
      }
      const a10 = data[p10 + 3] ?? 0;
      if (a10 >= 128) {
        rSum += data[p10] ?? 0;
        gSum += data[p10 + 1] ?? 0;
        bSum += data[p10 + 2] ?? 0;
        if (a10 > maxA) maxA = a10;
        count += 1;
      }
      const a11 = data[p11 + 3] ?? 0;
      if (a11 >= 128) {
        rSum += data[p11] ?? 0;
        gSum += data[p11 + 1] ?? 0;
        bSum += data[p11 + 2] ?? 0;
        if (a11 > maxA) maxA = a11;
        count += 1;
      }

      if (count > 0) {
        out[dp] = Math.round(rSum / count) & 0xff;
        out[dp + 1] = Math.round(gSum / count) & 0xff;
        out[dp + 2] = Math.round(bSum / count) & 0xff;
        out[dp + 3] = maxA & 0xff;
      }
    }
  }
  return { data: out, width: nw, height: nh };
}

function countOpaquePixels(img: RawRgbaImage): number {
  const { data } = img;
  let opaqueCount = 0;
  for (let p = 3; p < data.length; p += 4) {
    if ((data[p] ?? 0) >= 128) opaqueCount += 1;
  }
  return opaqueCount;
}

function hasUsableTransparency(img: RawRgbaImage): boolean {
  const total = img.width * img.height;
  const opaqueCount = countOpaquePixels(img);
  const transparentCount = total - opaqueCount;
  return transparentCount >= 4 && opaqueCount >= 8;
}

/** 仅在给定子区域 `[x0, y0, x1, y1)` 上计算归一化 Sobel 梯度（避免对整张 1080×2400 全图浪费计算）。 */
function computeSobelRegion(
  gray: Float32Array,
  width: number,
  height: number,
  minMag = 10,
  patch?: { x0: number; y0: number; w: number; h: number },
): { gx: Float32Array; gy: Float32Array; mag: Float32Array; w: number; h: number } {
  const x0 = patch ? Math.max(0, patch.x0) : 0;
  const y0 = patch ? Math.max(0, patch.y0) : 0;
  const w = patch ? Math.min(width - x0, patch.w) : width;
  const h = patch ? Math.min(height - y0, patch.h) : height;

  const len = w * h;
  const gx = new Float32Array(len);
  const gy = new Float32Array(len);
  const mag = new Float32Array(len);
  const minMagSq = minMag * minMag;

  const yStart = y0 === 0 ? 1 : 0;
  const yEnd = y0 + h >= height ? h - 1 : h;
  const xStart = x0 === 0 ? 1 : 0;
  const xEnd = x0 + w >= width ? w - 1 : w;

  for (let ly = yStart; ly < yEnd; ly += 1) {
    const gyIdx = y0 + ly;
    const rowUp = (gyIdx - 1) * width;
    const row = gyIdx * width;
    const rowDn = (gyIdx + 1) * width;
    const outRow = ly * w;
    for (let lx = xStart; lx < xEnd; lx += 1) {
      const gxIdx = x0 + lx;
      const tl = gray[rowUp + gxIdx - 1] ?? 0;
      const tc = gray[rowUp + gxIdx] ?? 0;
      const tr = gray[rowUp + gxIdx + 1] ?? 0;
      const ml = gray[row + gxIdx - 1] ?? 0;
      const mr = gray[row + gxIdx + 1] ?? 0;
      const bl = gray[rowDn + gxIdx - 1] ?? 0;
      const bc = gray[rowDn + gxIdx] ?? 0;
      const br = gray[rowDn + gxIdx + 1] ?? 0;

      const dx = -tl + tr - 2 * ml + 2 * mr - bl + br;
      const dy = -tl - 2 * tc - tr + bl + 2 * bc + br;
      const mSq = dx * dx + dy * dy;
      const outIdx = outRow + lx;
      if (mSq >= minMagSq) {
        const m = Math.sqrt(mSq);
        const inv = 1 / m;
        mag[outIdx] = m;
        gx[outIdx] = dx * inv;
        gy[outIdx] = dy * inv;
      }
    }
  }
  return { gx, gy, mag, w, h };
}

function buildEdgeTemplate(tpl: RawRgbaImage): FlatEdgeTemplate {
  const gray = toGrayscale(tpl);
  const { gx, gy, mag } = computeSobelRegion(gray, tpl.width, tpl.height, 8);
  let maxMag = 0;
  const useAlpha = hasUsableTransparency(tpl);
  for (let i = 0; i < mag.length; i += 1) {
    if (useAlpha && (tpl.data[i * 4 + 3] ?? 0) < 128) continue;
    const m = mag[i] ?? 0;
    if (m > maxMag) maxMag = m;
  }
  if (maxMag < 10) {
    return {
      dx: new Int32Array(0),
      dy: new Int32Array(0),
      gx: new Float32Array(0),
      gy: new Float32Array(0),
      len: 0,
    };
  }
  const cutoff = Math.max(16, maxMag * 0.28);
  const dxArr: number[] = [];
  const dyArr: number[] = [];
  const gxArr: number[] = [];
  const gyArr: number[] = [];
  for (let y = 1; y < tpl.height - 1; y += 1) {
    const row = y * tpl.width;
    for (let x = 1; x < tpl.width - 1; x += 1) {
      const idx = row + x;
      if (useAlpha && (tpl.data[idx * 4 + 3] ?? 0) < 128) continue;
      if ((mag[idx] ?? 0) >= cutoff) {
        dxArr.push(x);
        dyArr.push(y);
        gxArr.push(gx[idx] ?? 0);
        gyArr.push(gy[idx] ?? 0);
      }
    }
  }
  return {
    dx: Int32Array.from(dxArr),
    dy: Int32Array.from(dyArr),
    gx: Float32Array.from(gxArr),
    gy: Float32Array.from(gyArr),
    len: dxArr.length,
  };
}

function compileOffsets(dx: Int32Array, dy: Int32Array, strideW: number): Int32Array {
  const len = dx.length;
  const out = new Int32Array(len);
  for (let i = 0; i < len; i += 1) {
    out[i] = (dy[i] ?? 0) * strideW + (dx[i] ?? 0);
  }
  return out;
}

function scoreEdgeFast(
  srcGx: Float32Array,
  srcGy: Float32Array,
  base: number,
  offsets: Int32Array,
  tGx: Float32Array,
  tGy: Float32Array,
  len: number,
  minAccept: number,
): number {
  if (len === 0) return 0;
  let sum = 0;
  const mid = len >> 1;
  const minAtMid = minAccept * len - (len - mid);
  for (let i = 0; i < mid; i += 1) {
    const idx = base + (offsets[i] ?? 0);
    const dot = (tGx[i] ?? 0) * (srcGx[idx] ?? 0) + (tGy[i] ?? 0) * (srcGy[idx] ?? 0);
    if (dot > 0) sum += dot;
  }
  // 提前剪枝：即使后半段全满分也达不到阈值，直接跳过
  if (sum < minAtMid) return 0;
  for (let i = mid; i < len; i += 1) {
    const idx = base + (offsets[i] ?? 0);
    const dot = (tGx[i] ?? 0) * (srcGx[idx] ?? 0) + (tGy[i] ?? 0) * (srcGy[idx] ?? 0);
    if (dot > 0) sum += dot;
  }
  return sum / len;
}

function subsampleCoords(
  dx: number[],
  dy: number[],
  maxPoints: number,
): { dx: Int32Array; dy: Int32Array; len: number } {
  const total = dx.length;
  if (total <= maxPoints) {
    return { dx: Int32Array.from(dx), dy: Int32Array.from(dy), len: total };
  }
  const outDx = new Int32Array(maxPoints);
  const outDy = new Int32Array(maxPoints);
  for (let i = 0; i < maxPoints; i += 1) {
    const idx = Math.floor((i * total) / maxPoints);
    outDx[i] = dx[idx] ?? 0;
    outDy[i] = dy[idx] ?? 0;
  }
  return { dx: outDx, dy: outDy, len: maxPoints };
}

/**
 * 基于二值透明 Mask 轮廓构建边缘梯度模板：
 * 对 1–2px 细描边图标，前景中心处的梯度会被两侧透明像素抵消，
 * 而紧贴笔画外侧 1px 的轮廓边界恰好对应真实截图中的上升/下降沿梯度。
 */
function buildMaskEdgeTemplate(tpl: RawRgbaImage, isBrightForeground: boolean): FlatEdgeTemplate {
  const { width, height, data } = tpl;
  const maskGray = new Float32Array(width * height);
  const fgVal = isBrightForeground ? 255 : 0;
  const bgVal = isBrightForeground ? 0 : 255;
  for (let i = 0, p = 3; i < maskGray.length; i += 1, p += 4) {
    maskGray[i] = (data[p] ?? 0) >= 128 ? fgVal : bgVal;
  }

  const { gx, gy, mag } = computeSobelRegion(maskGray, width, height, 8);
  let maxMag = 0;
  for (let i = 0; i < mag.length; i += 1) {
    const m = mag[i] ?? 0;
    if (m > maxMag) maxMag = m;
  }
  if (maxMag < 10) {
    return {
      dx: new Int32Array(0),
      dy: new Int32Array(0),
      gx: new Float32Array(0),
      gy: new Float32Array(0),
      len: 0,
    };
  }

  const cutoff = Math.max(16, maxMag * 0.28);
  const dxArr: number[] = [];
  const dyArr: number[] = [];
  const gxArr: number[] = [];
  const gyArr: number[] = [];
  for (let y = 1; y < height - 1; y += 1) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += 1) {
      const idx = row + x;
      if ((mag[idx] ?? 0) >= cutoff) {
        dxArr.push(x);
        dyArr.push(y);
        gxArr.push(gx[idx] ?? 0);
        gyArr.push(gy[idx] ?? 0);
      }
    }
  }

  const total = dxArr.length;
  const maxEdgePoints = 400;
  if (total <= maxEdgePoints) {
    return {
      dx: Int32Array.from(dxArr),
      dy: Int32Array.from(dyArr),
      gx: Float32Array.from(gxArr),
      gy: Float32Array.from(gyArr),
      len: total,
    };
  }
  const outDx = new Int32Array(maxEdgePoints);
  const outDy = new Int32Array(maxEdgePoints);
  const outGx = new Float32Array(maxEdgePoints);
  const outGy = new Float32Array(maxEdgePoints);
  for (let i = 0; i < maxEdgePoints; i += 1) {
    const idx = Math.floor((i * total) / maxEdgePoints);
    outDx[i] = dxArr[idx] ?? 0;
    outDy[i] = dyArr[idx] ?? 0;
    outGx[i] = gxArr[idx] ?? 0;
    outGy[i] = gyArr[idx] ?? 0;
  }
  return { dx: outDx, dy: outDy, gx: outGx, gy: outGy, len: maxEdgePoints };
}

function buildFlatMaskTemplate(tpl: RawRgbaImage, meanFg: number): FlatMaskTemplate {
  const { width, height, data } = tpl;
  const isOpaque = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    return (data[(y * width + x) * 4 + 3] ?? 0) >= 128;
  };

  const fgDx: number[] = [];
  const fgDy: number[] = [];
  const outerRingDx: number[] = [];
  const outerRingDy: number[] = [];
  const nearRingDx: number[] = [];
  const nearRingDy: number[] = [];
  const preferOuterRing = Math.min(width, height) >= 32;

  // 全分辨率扫描（不按模板面积粗暴跳步），再均匀下采样上限，避免细笔画漏点
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (isOpaque(x, y)) {
        fgDx.push(x);
        fgDy.push(y);
        continue;
      }
      const adj4 =
        isOpaque(x - 1, y) || isOpaque(x + 1, y) || isOpaque(x, y - 1) || isOpaque(x, y + 1);
      if (
        preferOuterRing &&
        !adj4 &&
        (isOpaque(x - 2, y) ||
          isOpaque(x + 2, y) ||
          isOpaque(x, y - 2) ||
          isOpaque(x, y + 2) ||
          isOpaque(x - 3, y) ||
          isOpaque(x + 3, y) ||
          isOpaque(x, y - 3) ||
          isOpaque(x, y + 3) ||
          isOpaque(x - 2, y - 2) ||
          isOpaque(x + 2, y + 2) ||
          isOpaque(x - 2, y + 2) ||
          isOpaque(x + 2, y - 2))
      ) {
        outerRingDx.push(x);
        outerRingDy.push(y);
      } else if (
        isOpaque(x - 2, y) ||
        isOpaque(x + 2, y) ||
        isOpaque(x, y - 2) ||
        isOpaque(x, y + 2) ||
        isOpaque(x - 1, y - 1) ||
        isOpaque(x + 1, y + 1) ||
        isOpaque(x - 1, y + 1) ||
        isOpaque(x + 1, y - 1)
      ) {
        nearRingDx.push(x);
        nearRingDy.push(y);
      }
    }
  }

  const useOuter = outerRingDx.length >= Math.max(8, Math.min(24, fgDx.length >> 1));
  const fgSampled = subsampleCoords(fgDx, fgDy, 320);
  const ringSampled = subsampleCoords(
    useOuter ? outerRingDx : nearRingDx,
    useOuter ? outerRingDy : nearRingDy,
    320,
  );
  const isBrightForeground = meanFg >= 128;

  return {
    fgDx: fgSampled.dx,
    fgDy: fgSampled.dy,
    fgLen: fgSampled.len,
    ringDx: ringSampled.dx,
    ringDy: ringSampled.dy,
    ringLen: ringSampled.len,
    edge: buildMaskEdgeTemplate(tpl, isBrightForeground),
    isBrightForeground,
  };
}

function preparePixelTemplate(tpl: RawRgbaImage, useMask: boolean): FlatPixelTemplate {
  const gray = toGrayscale(tpl);
  const dxArr: number[] = [];
  const dyArr: number[] = [];
  const gArr: number[] = [];
  const rArr: number[] = [];
  const grArr: number[] = [];
  const bArr: number[] = [];

  for (let y = 0; y < tpl.height; y += 1) {
    const row = y * tpl.width;
    for (let x = 0; x < tpl.width; x += 1) {
      const idx = row + x;
      const p = idx << 2;
      if (useMask && (tpl.data[p + 3] ?? 0) < 128) continue;
      dxArr.push(x);
      dyArr.push(y);
      gArr.push(gray[idx] ?? 0);
      rArr.push(tpl.data[p] ?? 0);
      grArr.push(tpl.data[p + 1] ?? 0);
      bArr.push(tpl.data[p + 2] ?? 0);
    }
  }

  const len = dxArr.length;
  const n = len || 1;
  let sumG = 0;
  let sumR = 0;
  let sumGr = 0;
  let sumB = 0;
  for (let i = 0; i < len; i += 1) {
    sumG += gArr[i] ?? 0;
    sumR += rArr[i] ?? 0;
    sumGr += grArr[i] ?? 0;
    sumB += bArr[i] ?? 0;
  }
  const meanGray = sumG / n;
  const meanR = sumR / n;
  const meanG = sumGr / n;
  const meanB = sumB / n;

  const dtGray = new Float32Array(len);
  const dtR = new Float32Array(len);
  const dtG = new Float32Array(len);
  const dtB = new Float32Array(len);
  let sqGray = 0;
  let sqR = 0;
  let sqG = 0;
  let sqB = 0;
  for (let i = 0; i < len; i += 1) {
    const dg = (gArr[i] ?? 0) - meanGray;
    const dr = (rArr[i] ?? 0) - meanR;
    const dgr = (grArr[i] ?? 0) - meanG;
    const db = (bArr[i] ?? 0) - meanB;
    dtGray[i] = dg;
    dtR[i] = dr;
    dtG[i] = dgr;
    dtB[i] = db;
    sqGray += dg * dg;
    sqR += dr * dr;
    sqG += dgr * dgr;
    sqB += db * db;
  }

  return {
    dx: Int32Array.from(dxArr),
    dy: Int32Array.from(dyArr),
    dtGray,
    dtR,
    dtG,
    dtB,
    len,
    meanGray,
    normGray: Math.sqrt(sqGray),
    meanR,
    meanG,
    meanB,
    normR: Math.sqrt(sqR),
    normG: Math.sqrt(sqG),
    normB: Math.sqrt(sqB),
  };
}

function scorePixelGrayFast(
  srcGray: Float32Array,
  base: number,
  offsets: Int32Array,
  prep: FlatPixelTemplate,
): number {
  const { dtGray, len, meanGray, normGray } = prep;
  if (len === 0) return 0;

  let sumS = 0;
  for (let i = 0; i < len; i += 1) {
    sumS += srcGray[base + (offsets[i] ?? 0)] ?? 0;
  }
  const meanS = sumS / len;

  if (normGray < 1e-3) {
    let diffSq = 0;
    for (let i = 0; i < len; i += 1) {
      const d = (srcGray[base + (offsets[i] ?? 0)] ?? 0) - meanGray;
      diffSq += d * d;
    }
    return Math.max(0, 1 - Math.sqrt(diffSq / len) / 255);
  }

  let cross = 0;
  let sqS = 0;
  for (let i = 0; i < len; i += 1) {
    const ds = (srcGray[base + (offsets[i] ?? 0)] ?? 0) - meanS;
    cross += ds * (dtGray[i] ?? 0);
    sqS += ds * ds;
  }
  const denom = normGray * Math.sqrt(sqS);
  return denom < 1e-3 ? 0 : cross / denom;
}

function scorePixelColorFast(
  srcRgba: Uint8Array,
  basePx: number,
  offsets: Int32Array,
  prep: FlatPixelTemplate,
): number {
  const { dtR, dtG, dtB, len, meanR, meanG, meanB, normR, normG, normB } = prep;
  if (len === 0) return 0;

  let sumSR = 0;
  let sumSG = 0;
  let sumSB = 0;
  for (let i = 0; i < len; i += 1) {
    const p = (basePx + (offsets[i] ?? 0)) << 2;
    sumSR += srcRgba[p] ?? 0;
    sumSG += srcRgba[p + 1] ?? 0;
    sumSB += srcRgba[p + 2] ?? 0;
  }
  const meanSR = sumSR / len;
  const meanSG = sumSG / len;
  const meanSB = sumSB / len;

  if (normR < 1e-3 && normG < 1e-3 && normB < 1e-3) {
    let diffSq = 0;
    for (let i = 0; i < len; i += 1) {
      const p = (basePx + (offsets[i] ?? 0)) << 2;
      const dr = (srcRgba[p] ?? 0) - meanR;
      const dg = (srcRgba[p + 1] ?? 0) - meanG;
      const db = (srcRgba[p + 2] ?? 0) - meanB;
      diffSq += (dr * dr + dg * dg + db * db) / 3;
    }
    return Math.max(0, 1 - Math.sqrt(diffSq / len) / 255);
  }

  let crossR = 0;
  let crossG = 0;
  let crossB = 0;
  let sqSR = 0;
  let sqSG = 0;
  let sqSB = 0;
  for (let i = 0; i < len; i += 1) {
    const p = (basePx + (offsets[i] ?? 0)) << 2;
    const dsr = (srcRgba[p] ?? 0) - meanSR;
    const dsg = (srcRgba[p + 1] ?? 0) - meanSG;
    const dsb = (srcRgba[p + 2] ?? 0) - meanSB;
    crossR += dsr * (dtR[i] ?? 0);
    crossG += dsg * (dtG[i] ?? 0);
    crossB += dsb * (dtB[i] ?? 0);
    sqSR += dsr * dsr;
    sqSG += dsg * dsg;
    sqSB += dsb * dsb;
  }

  let total = 0;
  let channels = 0;
  if (normR >= 1e-3 && sqSR >= 1e-3) {
    total += crossR / (normR * Math.sqrt(sqSR));
    channels += 1;
  }
  if (normG >= 1e-3 && sqSG >= 1e-3) {
    total += crossG / (normG * Math.sqrt(sqSG));
    channels += 1;
  }
  if (normB >= 1e-3 && sqSB >= 1e-3) {
    total += crossB / (normB * Math.sqrt(sqSB));
    channels += 1;
  }
  return channels > 0 ? total / channels : 0;
}

function iou(a: CandidateHit, b: CandidateHit): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  if (inter <= 0) return 0;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

function nms(hits: CandidateHit[], maxResults: number, iouThreshold = 0.35): CandidateHit[] {
  const sorted = [...hits].sort((a, b) => b.score - a.score);
  const kept: CandidateHit[] = [];
  for (const hit of sorted) {
    if (kept.some((prev) => iou(prev, hit) > iouThreshold)) continue;
    kept.push(hit);
    if (kept.length >= maxResults) break;
  }
  return kept;
}

type ScoreEvaluator = (x: number, y: number, minAccept: number) => number;

function buildLocalScorer(
  srcGray: Float32Array,
  srcRgba: Uint8Array | null,
  srcW: number,
  srcH: number,
  tpl: RawRgbaImage,
  mode: Exclude<ImageMatchMode, "auto">,
  grayscale: boolean,
  patch?: { x0: number; y0: number; w: number; h: number },
  isCoarse = false,
): ScoreEvaluator {
  if (mode === "edge") {
    const sobel = computeSobelRegion(srcGray, srcW, srcH, isCoarse ? 6 : 10, patch);
    const edgeTpl = buildEdgeTemplate(tpl);
    const offsets = compileOffsets(edgeTpl.dx, edgeTpl.dy, sobel.w);
    const px0 = patch?.x0 ?? 0;
    const py0 = patch?.y0 ?? 0;
    return (x, y, minAccept) => {
      const lx = x - px0;
      const ly = y - py0;
      return scoreEdgeFast(
        sobel.gx,
        sobel.gy,
        ly * sobel.w + lx,
        offsets,
        edgeTpl.gx,
        edgeTpl.gy,
        edgeTpl.len,
        minAccept,
      );
    };
  }

  const prep = preparePixelTemplate(tpl, mode === "mask");
  if (mode === "mask" && hasUsableTransparency(tpl)) {
    const fgStd = prep.normGray / Math.sqrt(Math.max(1, prep.len));
    const isMonochromePolarity = prep.meanGray >= 170 || prep.meanGray <= 85;
    const flatStdLimit = isMonochromePolarity ? 28 : 22;
    if (fgStd < flatStdLimit) {
      const flat = buildFlatMaskTemplate(tpl, prep.meanGray);
      if (flat.ringLen > 0) {
        const sobel = computeSobelRegion(srcGray, srcW, srcH, isCoarse ? 6 : 10, patch);
        const fgOffsets = compileOffsets(flat.fgDx, flat.fgDy, srcW);
        const ringOffsets = compileOffsets(flat.ringDx, flat.ringDy, srcW);
        const edgeOffsets = compileOffsets(flat.edge.dx, flat.edge.dy, sobel.w);
        const px0 = patch?.x0 ?? 0;
        const py0 = patch?.y0 ?? 0;
        const minContrast = isCoarse ? 8 : 16;
        const contrastDiv = isCoarse ? 40 : 65;
        return (x, y, minAccept) => {
          const base = y * srcW + x;
          let fgSum = 0;
          for (let i = 0; i < flat.fgLen; i += 1) {
            fgSum += srcGray[base + (fgOffsets[i] ?? 0)] ?? 0;
          }
          let ringSum = 0;
          for (let i = 0; i < flat.ringLen; i += 1) {
            ringSum += srcGray[base + (ringOffsets[i] ?? 0)] ?? 0;
          }
          const fgMean = fgSum / flat.fgLen;
          const ringMean = ringSum / flat.ringLen;
          const contrast = flat.isBrightForeground ? fgMean - ringMean : ringMean - fgMean;
          if (contrast < minContrast) return 0;

          const contrastScore = Math.min(1, contrast / contrastDiv);
          const minEdgeNeeded = Math.max(0, (minAccept - 0.32 * contrastScore) / 0.68);
          const edgeScore =
            flat.edge.len > 0
              ? scoreEdgeFast(
                  sobel.gx,
                  sobel.gy,
                  (y - py0) * sobel.w + (x - px0),
                  edgeOffsets,
                  flat.edge.gx,
                  flat.edge.gy,
                  flat.edge.len,
                  minEdgeNeeded,
                )
              : 0.7;
          if (edgeScore <= 0 && flat.edge.len > 0) return 0;
          return 0.68 * edgeScore + 0.32 * contrastScore;
        };
      }
    }
  }

  const offsets = compileOffsets(prep.dx, prep.dy, srcW);
  if (grayscale || !srcRgba) {
    return (x, y) => scorePixelGrayFast(srcGray, y * srcW + x, offsets, prep);
  }
  return (x, y) => scorePixelColorFast(srcRgba, y * srcW + x, offsets, prep);
}

function searchSingleScale(
  roiGray: Float32Array,
  roiRgba: Uint8Array | null,
  roiW: number,
  roiH: number,
  tpl: RawRgbaImage,
  mode: Exclude<ImageMatchMode, "auto">,
  grayscale: boolean,
  threshold: number,
  scale: number,
  maxResults: number,
): CandidateHit[] {
  const maxX = roiW - tpl.width;
  const maxY = roiH - tpl.height;
  if (maxX < 0 || maxY < 0) return [];

  // 多级金字塔：大图 + 较大模板先 4× 粗搜，中等图 2× 粗搜；
  // 稀疏细线透明 Mask（如细圈 ×）最多降采样 1 级（2×），避免 4× 盒式降采样抹平细笔画；
  // 关键优化：不在全分辨率整图上算 Sobel，只对 Top-K 候选框周围局部块精搜！
  const area = roiW * roiH;
  const tplHasTransparency = hasUsableTransparency(tpl);
  const isMaskMode = mode === "mask" && tplHasTransparency;
  const opaqueRatio = isMaskMode ? countOpaquePixels(tpl) / Math.max(1, tpl.width * tpl.height) : 1;
  const isSparseMask = isMaskMode && opaqueRatio < 0.25;

  const pyramidLevels =
    !isSparseMask &&
    area > 400_000 &&
    tpl.width >= 36 &&
    tpl.height >= 36 &&
    maxX >= 16 &&
    maxY >= 16
      ? 2 // 4× 下采样
      : area > 80_000 && tpl.width >= 18 && tpl.height >= 18 && maxX >= 8 && maxY >= 8
        ? 1 // 2× 下采样
        : 0;

  if (pyramidLevels > 0) {
    let cGray = roiGray;
    let cRgba = roiRgba;
    let cW = roiW;
    let cH = roiH;
    let cTpl = tpl;

    for (let lv = 0; lv < pyramidLevels; lv += 1) {
      const dsGray = downsampleGray2x(cGray, cW, cH);
      cGray = dsGray.gray;
      if (cRgba && !grayscale) {
        cRgba = downsampleRgba2x({ data: cRgba, width: cW, height: cH }).data;
      }
      cW = dsGray.width;
      cH = dsGray.height;
      cTpl = downsampleTemplateRgba2x(cTpl, tplHasTransparency);
    }

    const factor = 1 << pyramidLevels; // 2 或 4
    const cMaxX = cW - cTpl.width;
    const cMaxY = cH - cTpl.height;
    if (cMaxX < 0 || cMaxY < 0) return [];

    const coarseScorer = buildLocalScorer(
      cGray,
      cRgba,
      cW,
      cH,
      cTpl,
      mode,
      grayscale,
      undefined,
      true,
    );
    const coarseThreshold = Math.max(
      isSparseMask ? 0.26 : 0.32,
      threshold - (pyramidLevels === 2 ? 0.25 : isSparseMask ? 0.24 : 0.18),
    );
    const coarseStride = pyramidLevels === 2 ? 1 : 2;

    const coarseHits: CandidateHit[] = [];
    for (let y = 0; y <= cMaxY; y += coarseStride) {
      for (let x = 0; x <= cMaxX; x += coarseStride) {
        const s = coarseScorer(x, y, coarseThreshold);
        if (s >= coarseThreshold) {
          coarseHits.push({
            x: x * factor,
            y: y * factor,
            w: tpl.width,
            h: tpl.height,
            score: s,
            scale,
          });
        }
      }
    }

    const topSeeds = nms(coarseHits, Math.max(24, maxResults * 4), 0.3);
    const pad = factor + 3;
    const refined: CandidateHit[] = [];

    for (const seed of topSeeds) {
      const startX = Math.max(0, seed.x - pad);
      const endX = Math.min(maxX, seed.x + pad);
      const startY = Math.max(0, seed.y - pad);
      const endY = Math.min(maxY, seed.y + pad);
      // 仅对当前候选框的局部小窗计算 Sobel（通常仅 ~90×90px，比全图快 200 倍！）
      const patch = {
        x0: Math.max(0, startX - 1),
        y0: Math.max(0, startY - 1),
        w: Math.min(roiW - Math.max(0, startX - 1), endX - startX + tpl.width + 2),
        h: Math.min(roiH - Math.max(0, startY - 1), endY - startY + tpl.height + 2),
      };
      const localScorer = buildLocalScorer(
        roiGray,
        roiRgba,
        roiW,
        roiH,
        tpl,
        mode,
        grayscale,
        patch,
        false,
      );
      let bestX = seed.x;
      let bestY = seed.y;
      let bestS = -1;
      for (let y = startY; y <= endY; y += 1) {
        for (let x = startX; x <= endX; x += 1) {
          const s = localScorer(x, y, Math.max(bestS, threshold));
          if (s > bestS) {
            bestS = s;
            bestX = x;
            bestY = y;
          }
        }
      }
      if (bestS >= threshold) {
        refined.push({ x: bestX, y: bestY, w: tpl.width, h: tpl.height, score: bestS, scale });
      }
    }
    return nms(refined, maxResults);
  }

  // 小 ROI 直接全分辨率搜索（stride 2 -> ±2px 精搜）
  const fullScorer = buildLocalScorer(roiGray, roiRgba, roiW, roiH, tpl, mode, grayscale);
  const stride = maxX * maxY > 4000 ? 2 : 1;
  const rawHits: CandidateHit[] = [];
  const seedThreshold = stride > 1 ? Math.max(0.35, threshold - 0.15) : threshold;

  for (let y = 0; y <= maxY; y += stride) {
    for (let x = 0; x <= maxX; x += stride) {
      const s = fullScorer(x, y, seedThreshold);
      if (s >= seedThreshold) {
        rawHits.push({ x, y, w: tpl.width, h: tpl.height, score: s, scale });
      }
    }
  }

  if (stride === 1) {
    return nms(rawHits, maxResults);
  }

  const topSeeds = nms(rawHits, Math.max(16, maxResults * 3), 0.3);
  const refined: CandidateHit[] = [];
  for (const seed of topSeeds) {
    let bestX = seed.x;
    let bestY = seed.y;
    let bestS = -1;
    const startY = Math.max(0, seed.y - 2);
    const endY = Math.min(maxY, seed.y + 2);
    const startX = Math.max(0, seed.x - 2);
    const endX = Math.min(maxX, seed.x + 2);
    for (let y = startY; y <= endY; y += 1) {
      for (let x = startX; x <= endX; x += 1) {
        const s = fullScorer(x, y, Math.max(bestS, threshold));
        if (s > bestS) {
          bestS = s;
          bestX = x;
          bestY = y;
        }
      }
    }
    if (bestS >= threshold) {
      refined.push({ x: bestX, y: bestY, w: tpl.width, h: tpl.height, score: bestS, scale });
    }
  }
  return nms(refined, maxResults);
}

export async function matchTemplateImage(
  screenshotBytes: Uint8Array,
  templateBytes: Uint8Array,
  options: ImageMatchOptions & {
    templateCacheKey?: string;
    logicalSize?: { width: number; height: number };
  } = {},
): Promise<ImageMatchResult[]> {
  const tplCacheKey =
    options.templateCacheKey ?? crypto.createHash("sha1").update(templateBytes).digest("hex");
  const baseTpl = await decodeToRgba(templateBytes, tplCacheKey);

  const requestedMode: ImageMatchMode = options.mode ?? "auto";
  const resolvedMode: Exclude<ImageMatchMode, "auto"> =
    requestedMode === "auto" ? (hasUsableTransparency(baseTpl) ? "mask" : "pixel") : requestedMode;

  const threshold = options.threshold ?? (resolvedMode === "edge" ? 0.68 : 0.85);
  const grayscale = options.grayscale ?? true;
  const maxResults = Math.max(1, Math.min(50, options.maxResults ?? 10));

  // 单次 sharp 管道：读取尺寸 + 按 ROI 裁切 + 按需直接解为单通道灰度（避免先解 10MB RGBA 再二次裁切）
  const sharp = await loadSharp();
  const shotMeta = await sharp(screenshotBytes).metadata();
  const shotW = shotMeta.width ?? 0;
  const shotH = shotMeta.height ?? 0;
  if (shotW <= 0 || shotH <= 0) return [];

  let roiLeft = 0;
  let roiTop = 0;
  let roiW = shotW;
  let roiH = shotH;
  if (options.region) {
    const [rx1, ry1, rx2, ry2] = options.region;
    roiLeft = Math.max(0, Math.min(shotW - 1, Math.floor(rx1 * shotW)));
    roiTop = Math.max(0, Math.min(shotH - 1, Math.floor(ry1 * shotH)));
    const roiRight = Math.max(roiLeft + 1, Math.min(shotW, Math.ceil(rx2 * shotW)));
    const roiBottom = Math.max(roiTop + 1, Math.min(shotH, Math.ceil(ry2 * shotH)));
    roiW = roiRight - roiLeft;
    roiH = roiBottom - roiTop;
  }

  let pipeline = sharp(screenshotBytes);
  if (roiLeft !== 0 || roiTop !== 0 || roiW !== shotW || roiH !== shotH) {
    pipeline = pipeline.extract({ left: roiLeft, top: roiTop, width: roiW, height: roiH });
  }

  let roiGray: Float32Array;
  let roiRgba: Uint8Array | null = null;
  if (grayscale || resolvedMode === "edge") {
    const { data, info } = await pipeline.grayscale().raw().toBuffer({ resolveWithObject: true });
    roiW = info.width;
    roiH = info.height;
    roiGray = new Float32Array(data.length);
    for (let i = 0; i < data.length; i += 1) {
      roiGray[i] = data[i] ?? 0;
    }
  } else {
    const { data, info } = await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    roiW = info.width;
    roiH = info.height;
    roiRgba = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    roiGray = toGrayscale({ data: roiRgba, width: roiW, height: roiH });
  }

  const baseScale =
    options.templateBaseWidth && options.templateBaseWidth > 0
      ? shotW / options.templateBaseWidth
      : 1;
  const scaleFactors = options.scales && options.scales.length > 0 ? options.scales : [1.0];

  const allHits: CandidateHit[] = [];
  for (const factor of scaleFactors) {
    const effectiveScale = baseScale * factor;
    if (!Number.isFinite(effectiveScale) || effectiveScale <= 0.1 || effectiveScale > 5) {
      continue;
    }
    const targetW = Math.max(4, Math.round(baseTpl.width * effectiveScale));
    const targetH = Math.max(4, Math.round(baseTpl.height * effectiveScale));
    if (targetW > roiW || targetH > roiH) continue;

    const scaledTpl =
      targetW === baseTpl.width && targetH === baseTpl.height
        ? baseTpl
        : await resizeRgba(baseTpl, targetW, targetH);

    const hits = searchSingleScale(
      roiGray,
      roiRgba,
      roiW,
      roiH,
      scaledTpl,
      resolvedMode,
      grayscale,
      threshold,
      effectiveScale,
      maxResults,
    );
    allHits.push(...hits);
  }

  const finalHits = nms(allHits, maxResults);
  const scaleX = options.logicalSize ? options.logicalSize.width / shotW : 1;
  const scaleY = options.logicalSize ? options.logicalSize.height / shotH : 1;

  return finalHits.map((h) => {
    const left = Math.round((roiLeft + h.x) * scaleX);
    const top = Math.round((roiTop + h.y) * scaleY);
    const right = Math.round((roiLeft + h.x + h.w) * scaleX);
    const bottom = Math.round((roiTop + h.y + h.h) * scaleY);
    return {
      bounds: [left, top, right, bottom] as const,
      center: {
        x: Math.round((left + right) / 2),
        y: Math.round((top + bottom) / 2),
      },
      score: Number(h.score.toFixed(4)),
      scale: Number(h.scale.toFixed(3)),
      mode: resolvedMode,
    };
  });
}
