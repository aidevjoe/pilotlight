import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IconFindOptions, IconMatchResult } from "@pilot/script-sdk";
import sharp from "sharp";
import type { VisionModelManager } from "./model-manager.js";
import { matchTemplateImage } from "./template-matcher.js";

type OrtModule = typeof import("onnxruntime-node");
type OrtSession = import("onnxruntime-node").InferenceSession;

interface RawBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  score: number;
  classId: number;
}

export interface OnnxIconDetectorOptions {
  modelManager: VisionModelManager;
  /** 推理线程数，默认取 PILOT_ONNX_THREADS 或 min(4, cpuCores)。 */
  threads?: number;
  /** 空闲自动释放 Session 的毫秒数，默认 5 分钟。 */
  idleReleaseMs?: number;
}

const DEFAULT_IDLE_RELEASE_MS = 5 * 60_000;
const YOLO_INPUT_SIZE = 640;
const CLIP_INPUT_SIZE = 224;

function iouBox(a: RawBox, b: RawBox): number {
  const x1 = Math.max(a.x1, b.x1);
  const y1 = Math.max(a.y1, b.y1);
  const x2 = Math.min(a.x2, b.x2);
  const y2 = Math.min(a.y2, b.y2);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

function nmsBoxes(boxes: RawBox[], maxResults: number, iouThreshold = 0.45): RawBox[] {
  const sorted = [...boxes].sort((a, b) => b.score - a.score);
  const kept: RawBox[] = [];
  for (const box of sorted) {
    if (kept.some((prev) => prev.classId === box.classId && iouBox(prev, box) > iouThreshold)) {
      continue;
    }
    kept.push(box);
    if (kept.length >= maxResults) break;
  }
  return kept;
}

function l2Normalize(vec: Float32Array): Float32Array {
  let norm = 0;
  for (let i = 0; i < vec.length; i += 1) {
    norm += (vec[i] ?? 0) * (vec[i] ?? 0);
  }
  norm = Math.sqrt(norm);
  if (norm < 1e-8) return vec;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i += 1) {
    out[i] = (vec[i] ?? 0) / norm;
  }
  return out;
}

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < len; i += 1) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return dot;
}

/**
 * 本地端侧 ONNX 通用图标检测引擎：
 * - 阶段 1：OmniParser `icon_detect`（YOLO ONNX）框出 ROI 内所有图标；
 * - 阶段 2：按标签或参考图通过 MobileCLIP 向量匹配（或直接读取多类别 YOLO `labels.json`）。
 * 支持懒加载、空闲自动释放 Session，兼容 macOS / Linux Docker。
 */
export class OnnxIconDetector {
  private readonly modelManager: VisionModelManager;
  private readonly threads: number;
  private readonly idleReleaseMs: number;

  private ortModule?: OrtModule;
  private detectSession?: OrtSession;
  private detectModelPath?: string;
  private detectLabels?: string[];
  private embedSession?: OrtSession;
  private embedModelPath?: string;
  private promptEmbeddings?: Record<string, Float32Array>;
  private idleTimer?: ReturnType<typeof setTimeout>;

  constructor(options: OnnxIconDetectorOptions) {
    this.modelManager = options.modelManager;
    const envThreads = Number(process.env.PILOT_ONNX_THREADS ?? 0);
    const defaultThreads = Math.max(1, Math.min(4, os.cpus().length || 2));
    this.threads =
      options.threads ??
      (Number.isFinite(envThreads) && envThreads > 0 ? Math.floor(envThreads) : defaultThreads);
    this.idleReleaseMs = options.idleReleaseMs ?? DEFAULT_IDLE_RELEASE_MS;
  }

  private bumpIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.idleReleaseMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      void this.release();
    }, this.idleReleaseMs);
    this.idleTimer.unref?.();
  }

  async release(): Promise<void> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    const s1 = this.detectSession;
    const s2 = this.embedSession;
    this.detectSession = undefined;
    this.detectModelPath = undefined;
    this.embedSession = undefined;
    this.embedModelPath = undefined;
    await Promise.allSettled([s1?.release(), s2?.release()]);
  }

  private async loadOrt(): Promise<OrtModule> {
    if (this.ortModule) return this.ortModule;
    try {
      this.ortModule = await import("onnxruntime-node");
      return this.ortModule;
    } catch (err) {
      throw new Error(
        `Failed to load onnxruntime-node (local icon detection unavailable): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async ensureDetectSession(): Promise<{
    ort: OrtModule;
    session: OrtSession;
    labels?: string[];
  }> {
    const resolved =
      this.modelManager.resolveModelPath("ui-icons.onnx") ??
      this.modelManager.resolveModelPath("omniparser-icon-detect.onnx");
    if (!resolved) {
      throw new Error(
        "Local UI icon detection model (omniparser-icon-detect.onnx) is not installed. Download it in Settings -> Vision Models before using ctx.screen.findIcon.",
      );
    }

    const ort = await this.loadOrt();
    if (!this.detectSession || this.detectModelPath !== resolved.filePath) {
      await this.detectSession?.release().catch(() => {});
      this.detectSession = await ort.InferenceSession.create(resolved.filePath, {
        executionProviders: ["cpu"],
        intraOpNumThreads: this.threads,
        interOpNumThreads: 1,
        graphOptimizationLevel: "all",
      });
      this.detectModelPath = resolved.filePath;

      // Optional custom labels sidecar (e.g. ui-icons.labels.json)
      const labelsPath = resolved.filePath.replace(/\.onnx$/i, ".labels.json");
      if (fs.existsSync(labelsPath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(labelsPath, "utf8"));
          if (Array.isArray(parsed)) {
            this.detectLabels = parsed.map(String);
          }
        } catch {
          this.detectLabels = undefined;
        }
      } else {
        this.detectLabels = undefined;
      }
    }
    this.bumpIdleTimer();
    return { ort, session: this.detectSession, labels: this.detectLabels };
  }

  private async ensureEmbedSession(): Promise<{
    ort: OrtModule;
    session: OrtSession;
    prompts: Record<string, Float32Array>;
  } | null> {
    const resolved = this.modelManager.resolveModelPath("mobileclip-s0-vision.onnx");
    if (!resolved) return null;

    const ort = await this.loadOrt();
    if (!this.embedSession || this.embedModelPath !== resolved.filePath) {
      await this.embedSession?.release().catch(() => {});
      this.embedSession = await ort.InferenceSession.create(resolved.filePath, {
        executionProviders: ["cpu"],
        intraOpNumThreads: this.threads,
        interOpNumThreads: 1,
        graphOptimizationLevel: "all",
      });
      this.embedModelPath = resolved.filePath;

      const promptsPath = path.join(path.dirname(resolved.filePath), "mobileclip-s0-prompts.json");
      const loaded: Record<string, Float32Array> = {};
      if (fs.existsSync(promptsPath)) {
        try {
          const raw = JSON.parse(fs.readFileSync(promptsPath, "utf8")) as Record<string, number[]>;
          for (const [k, arr] of Object.entries(raw)) {
            if (Array.isArray(arr) && arr.length > 0) {
              loaded[k.toLowerCase()] = l2Normalize(Float32Array.from(arr));
            }
          }
        } catch {
          // ignore invalid prompt cache
        }
      }
      this.promptEmbeddings = loaded;
    }
    this.bumpIdleTimer();
    return {
      ort,
      session: this.embedSession,
      prompts: this.promptEmbeddings ?? {},
    };
  }

  private async encodeImageCrop(
    ort: OrtModule,
    session: OrtSession,
    cropRgba: Uint8Array,
    width: number,
    height: number,
  ): Promise<Float32Array> {
    const { data } = await sharp(cropRgba, {
      raw: { width, height, channels: 4 },
    })
      .resize(CLIP_INPUT_SIZE, CLIP_INPUT_SIZE, {
        fit: "contain",
        background: { r: 0, g: 0, b: 0, alpha: 1 },
      })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const hw = CLIP_INPUT_SIZE * CLIP_INPUT_SIZE;
    const tensorData = new Float32Array(3 * hw);
    for (let i = 0, p = 0; i < hw; i += 1, p += 3) {
      tensorData[i] = (data[p] ?? 0) / 255;
      tensorData[hw + i] = (data[p + 1] ?? 0) / 255;
      tensorData[2 * hw + i] = (data[p + 2] ?? 0) / 255;
    }

    const inputName = session.inputNames[0] ?? "pixel_values";
    const input = new ort.Tensor("float32", tensorData, [1, 3, CLIP_INPUT_SIZE, CLIP_INPUT_SIZE]);
    const outputs = await session.run({ [inputName]: input });
    const outKey = session.outputNames[0] ?? Object.keys(outputs)[0] ?? "";
    const firstOut = outputs[outKey];
    if (!firstOut || !(firstOut.data instanceof Float32Array)) {
      throw new Error("MobileCLIP encoder did not return a valid float32 embedding");
    }
    return l2Normalize(firstOut.data);
  }

  async detectIcons(
    screenshotBytes: Uint8Array,
    query?: string | Uint8Array,
    options: IconFindOptions & { logicalSize?: { width: number; height: number } } = {},
  ): Promise<IconMatchResult[]> {
    const { ort, session, labels } = await this.ensureDetectSession();
    const threshold = options.threshold ?? 0.45;
    const semanticThreshold = options.semanticThreshold ?? 0.22;
    const maxResults = Math.max(1, Math.min(50, options.maxResults ?? 10));

    // Decode screenshot & apply ROI crop before letterbox
    const meta = await sharp(screenshotBytes).metadata();
    const shotW = meta.width ?? 1080;
    const shotH = meta.height ?? 1920;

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

    const roiSharp =
      roiLeft !== 0 || roiTop !== 0 || roiW !== shotW || roiH !== shotH
        ? sharp(screenshotBytes).extract({ left: roiLeft, top: roiTop, width: roiW, height: roiH })
        : sharp(screenshotBytes);

    // Letterbox into 640x640 preserving aspect ratio
    const ratio = Math.min(YOLO_INPUT_SIZE / roiW, YOLO_INPUT_SIZE / roiH);
    const newW = Math.max(1, Math.round(roiW * ratio));
    const newH = Math.max(1, Math.round(roiH * ratio));
    const padX = Math.floor((YOLO_INPUT_SIZE - newW) / 2);
    const padY = Math.floor((YOLO_INPUT_SIZE - newH) / 2);

    const { data: letterboxed } = await roiSharp
      .clone()
      .resize(newW, newH, { fit: "fill" })
      .extend({
        top: padY,
        bottom: YOLO_INPUT_SIZE - newH - padY,
        left: padX,
        right: YOLO_INPUT_SIZE - newW - padX,
        background: { r: 114, g: 114, b: 114, alpha: 1 },
      })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const hw = YOLO_INPUT_SIZE * YOLO_INPUT_SIZE;
    const tensorData = new Float32Array(3 * hw);
    for (let i = 0, p = 0; i < hw; i += 1, p += 3) {
      tensorData[i] = (letterboxed[p] ?? 0) / 255;
      tensorData[hw + i] = (letterboxed[p + 1] ?? 0) / 255;
      tensorData[2 * hw + i] = (letterboxed[p + 2] ?? 0) / 255;
    }

    const inputName = session.inputNames[0] ?? "images";
    const inputTensor = new ort.Tensor("float32", tensorData, [
      1,
      3,
      YOLO_INPUT_SIZE,
      YOLO_INPUT_SIZE,
    ]);
    const outputs = await session.run({ [inputName]: inputTensor });
    const outKey = session.outputNames[0] ?? Object.keys(outputs)[0] ?? "";
    const outTensor = outputs[outKey];
    if (!outTensor || !(outTensor.data instanceof Float32Array)) {
      return [];
    }

    const rawBoxes = decodeYoloBoxes(outTensor.data, outTensor.dims, threshold);
    const nmsed = nmsBoxes(rawBoxes, Math.max(20, maxResults * 2));

    // Convert from letterbox coordinates back to screenshot pixels
    const pixelBoxes = nmsed
      .map((b) => {
        const x1 = Math.max(0, Math.min(roiW, (b.x1 - padX) / ratio));
        const y1 = Math.max(0, Math.min(roiH, (b.y1 - padY) / ratio));
        const x2 = Math.max(0, Math.min(roiW, (b.x2 - padX) / ratio));
        const y2 = Math.max(0, Math.min(roiH, (b.y2 - padY) / ratio));
        return {
          ...b,
          absX1: roiLeft + x1,
          absY1: roiTop + y1,
          absX2: roiLeft + x2,
          absY2: roiTop + y2,
        };
      })
      .filter((b) => b.absX2 - b.absX1 >= 4 && b.absY2 - b.absY1 >= 4);

    const scaleX = options.logicalSize ? options.logicalSize.width / shotW : 1;
    const scaleY = options.logicalSize ? options.logicalSize.height / shotH : 1;

    const toResult = (
      b: (typeof pixelBoxes)[number],
      label: string,
      score: number,
    ): IconMatchResult => {
      const left = Math.round(b.absX1 * scaleX);
      const top = Math.round(b.absY1 * scaleY);
      const right = Math.round(b.absX2 * scaleX);
      const bottom = Math.round(b.absY2 * scaleY);
      return {
        label,
        bounds: [left, top, right, bottom] as const,
        center: {
          x: Math.round((left + right) / 2),
          y: Math.round((top + bottom) / 2),
        },
        score: Number(score.toFixed(4)),
        detectScore: Number(b.score.toFixed(4)),
      };
    };

    // Case A: No query -> return all detected icons
    if (!query) {
      return pixelBoxes
        .slice(0, maxResults)
        .map((b) => toResult(b, labels?.[b.classId] ?? "icon", b.score));
    }

    // Case B: String query & multi-class detector has matching label directly
    if (typeof query === "string" && labels && labels.length > 1) {
      const qLower = query.trim().toLowerCase();
      const matched = pixelBoxes
        .filter((b) => (labels[b.classId] ?? "").toLowerCase() === qLower)
        .slice(0, maxResults)
        .map((b) => toResult(b, labels[b.classId] ?? query, b.score));
      if (matched.length > 0) return matched;
    }

    // Case C: Stage 2 semantic embedding matching (MobileCLIP) or edge-template fallback for image query
    const embedCtx = await this.ensureEmbedSession();
    if (query instanceof Uint8Array) {
      if (embedCtx) {
        const { data: refRgba, info: refInfo } = await sharp(query)
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });
        const refVec = await this.encodeImageCrop(
          embedCtx.ort,
          embedCtx.session,
          new Uint8Array(refRgba.buffer, refRgba.byteOffset, refRgba.byteLength),
          refInfo.width,
          refInfo.height,
        );

        const scored: IconMatchResult[] = [];
        for (const b of pixelBoxes) {
          const w = Math.max(4, Math.round(b.absX2 - b.absX1));
          const h = Math.max(4, Math.round(b.absY2 - b.absY1));
          const { data: crop } = await sharp(screenshotBytes)
            .extract({
              left: Math.max(0, Math.floor(b.absX1)),
              top: Math.max(0, Math.floor(b.absY1)),
              width: Math.min(w, shotW - Math.max(0, Math.floor(b.absX1))),
              height: Math.min(h, shotH - Math.max(0, Math.floor(b.absY1))),
            })
            .ensureAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true });
          const vec = await this.encodeImageCrop(
            embedCtx.ort,
            embedCtx.session,
            new Uint8Array(crop.buffer, crop.byteOffset, crop.byteLength),
            w,
            h,
          );
          const sim = cosineSimilarity(refVec, vec);
          if (sim >= semanticThreshold) {
            scored.push(toResult(b, "reference", sim));
          }
        }
        return scored.sort((a, b) => b.score - a.score).slice(0, maxResults);
      }

      // Fallback when MobileCLIP isn't installed yet: score detected boxes via edge template matcher
      const hits = await matchTemplateImage(screenshotBytes, query, {
        mode: "edge",
        region: options.region,
        threshold: Math.max(0.55, threshold),
        logicalSize: options.logicalSize,
        maxResults,
      });
      return hits.map((h) => ({
        label: "reference",
        bounds: h.bounds,
        center: h.center,
        score: h.score,
        detectScore: h.score,
      }));
    }

    // String query with MobileCLIP precomputed prompt embeddings
    const qLower = query.trim().toLowerCase();
    const targetVec = embedCtx?.prompts[qLower];
    if (embedCtx && targetVec) {
      const scored: IconMatchResult[] = [];
      for (const b of pixelBoxes) {
        const leftPx = Math.max(0, Math.floor(b.absX1));
        const topPx = Math.max(0, Math.floor(b.absY1));
        const w = Math.min(Math.max(4, Math.round(b.absX2 - b.absX1)), shotW - leftPx);
        const h = Math.min(Math.max(4, Math.round(b.absY2 - b.absY1)), shotH - topPx);
        const { data: crop } = await sharp(screenshotBytes)
          .extract({ left: leftPx, top: topPx, width: w, height: h })
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });
        const vec = await this.encodeImageCrop(
          embedCtx.ort,
          embedCtx.session,
          new Uint8Array(crop.buffer, crop.byteOffset, crop.byteLength),
          w,
          h,
        );
        const sim = cosineSimilarity(targetVec, vec);
        if (sim >= semanticThreshold) {
          scored.push(toResult(b, query, sim));
        }
      }
      return scored.sort((a, b) => b.score - a.score).slice(0, maxResults);
    }

    // If single-class OmniParser is installed without MobileCLIP prompt cache, return boxes tagged with requested label
    return pixelBoxes
      .slice(0, maxResults)
      .map((b) => toResult(b, labels?.[b.classId] ?? query, b.score));
  }
}

export function decodeYoloBoxes(
  data: Float32Array,
  dims: readonly number[],
  threshold: number,
): RawBox[] {
  const boxes: RawBox[] = [];
  if (dims.length !== 3 || dims[0] !== 1) return boxes;

  const d1 = dims[1] ?? 0;
  const d2 = dims[2] ?? 0;
  // YOLOv8/11 default layout: [1, 4 + numClasses, numAnchors] (d1 < d2, e.g. [1, 5, 8400])
  if (d1 < d2 && d1 >= 5) {
    const numClasses = d1 - 4;
    const numAnchors = d2;
    for (let i = 0; i < numAnchors; i += 1) {
      let bestScore = -1;
      let bestClass = 0;
      for (let c = 0; c < numClasses; c += 1) {
        const s = data[(4 + c) * numAnchors + i] ?? 0;
        if (s > bestScore) {
          bestScore = s;
          bestClass = c;
        }
      }
      if (bestScore < threshold) continue;
      const cx = data[0 * numAnchors + i] ?? 0;
      const cy = data[1 * numAnchors + i] ?? 0;
      const w = data[2 * numAnchors + i] ?? 0;
      const h = data[3 * numAnchors + i] ?? 0;
      boxes.push({
        x1: cx - w / 2,
        y1: cy - h / 2,
        x2: cx + w / 2,
        y2: cy + h / 2,
        score: bestScore,
        classId: bestClass,
      });
    }
    return boxes;
  }

  // Transposed layout: [1, numAnchors, 4 + numClasses] or [1, N, 6] (post-NMS x1,y1,x2,y2,score,cls)
  if (d2 === 6) {
    for (let i = 0; i < d1; i += 1) {
      const off = i * 6;
      const score = data[off + 4] ?? 0;
      if (score < threshold) continue;
      boxes.push({
        x1: data[off] ?? 0,
        y1: data[off + 1] ?? 0,
        x2: data[off + 2] ?? 0,
        y2: data[off + 3] ?? 0,
        score,
        classId: Math.round(data[off + 5] ?? 0),
      });
    }
    return boxes;
  }

  if (d2 >= 5) {
    const numClasses = d2 - 4;
    for (let i = 0; i < d1; i += 1) {
      const off = i * d2;
      let bestScore = -1;
      let bestClass = 0;
      for (let c = 0; c < numClasses; c += 1) {
        const s = data[off + 4 + c] ?? 0;
        if (s > bestScore) {
          bestScore = s;
          bestClass = c;
        }
      }
      if (bestScore < threshold) continue;
      const cx = data[off] ?? 0;
      const cy = data[off + 1] ?? 0;
      const w = data[off + 2] ?? 0;
      const h = data[off + 3] ?? 0;
      boxes.push({
        x1: cx - w / 2,
        y1: cy - h / 2,
        x2: cx + w / 2,
        y2: cy + h / 2,
        score: bestScore,
        classId: bestClass,
      });
    }
  }

  return boxes;
}
