import {
  type Bounds,
  type DeviceAdapter,
  type Observation,
  type OcrBackend,
  type OcrRecognition,
  type ScreenReadOptions,
  type ScreenReaderContract,
  TaskTimeoutError,
  type TextNode,
} from "@pilot/contracts";
import { DOMParser } from "@xmldom/xmldom";
import { readImageSize } from "./jpeg-size.js";
import { nodeCenter } from "./observation.js";

const BOUNDS_RE = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/;
const ASSET_NODE_RE = /\.(?:png|jpe?g|webp|gif)$/i;
const OVERLAP_BUCKET = 64;

export interface ParsedHierarchy {
  nodes: TextNode[];
  packageName: string;
}

/** 把统一识别结果里的降级信息落到 `Observation` 上，确保不会被静默丢弃。 */
function ocrObservationFields(
  rec: OcrRecognition,
): Pick<Observation, "unpositionedText" | "ocrWarnings" | "ocrEngine"> {
  const unpositionedText = rec.unpositioned.map((line) => line.text);
  return {
    ...(unpositionedText.length > 0 ? { unpositionedText } : {}),
    ...(rec.warnings.length > 0 ? { ocrWarnings: rec.warnings } : {}),
    ocrEngine: rec.engine,
  };
}

function isOversized(node: TextNode, width: number, height: number): boolean {
  const [left, top, right, bottom] = node.bounds;
  return right - left >= width * 0.7 && bottom - top >= height * 0.5;
}

export function parseUiHierarchy(xml: string, width: number, height: number): ParsedHierarchy {
  if (!xml.trim()) {
    return { nodes: [], packageName: "" };
  }
  let doc: Document;
  try {
    doc = new DOMParser({
      onError: () => {
        // 容忍设备端偶发 XML 非致命告警
      },
    }).parseFromString(xml, "text/xml") as unknown as Document;
  } catch {
    return { nodes: [], packageName: "" };
  }

  const elements = doc.getElementsByTagName("node");
  let packageName = "";
  const nodes: TextNode[] = [];

  for (let i = 0; i < elements.length; i++) {
    const el = elements.item(i);
    if (!el) {
      continue;
    }
    if (!packageName) {
      const pkg = el.getAttribute("package") ?? "";
      if (pkg) {
        packageName = pkg;
      }
    }
    const text = (el.getAttribute("text") || el.getAttribute("content-desc") || "").trim();
    const boundsRaw = el.getAttribute("bounds") ?? "";
    const match = BOUNDS_RE.exec(boundsRaw);
    if (!text || !match) {
      continue;
    }
    const bounds: Bounds = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
    const resourceId = el.getAttribute("resource-id")?.trim() || undefined;
    const className = el.getAttribute("class")?.trim() || undefined;
    const contentDesc = el.getAttribute("content-desc")?.trim() || undefined;
    const clickableAttr = el.getAttribute("clickable");
    const clickable =
      clickableAttr === "true" ? true : clickableAttr === "false" ? false : undefined;
    const node: TextNode = {
      text,
      bounds,
      source: "ui",
      score: 1.0,
      ...(resourceId ? { resourceId } : {}),
      ...(className ? { className } : {}),
      ...(contentDesc ? { contentDesc } : {}),
      ...(clickable !== undefined ? { clickable } : {}),
    };
    if (!isOversized(node, width, height) && !ASSET_NODE_RE.test(node.text)) {
      nodes.push(node);
    }
  }

  return { nodes, packageName };
}

function overlaps(a: TextNode, b: TextNode): boolean {
  const [al, at, ar, ab] = a.bounds;
  const [bl, bt, br, bb] = b.bounds;
  const width = Math.min(ar, br) - Math.max(al, bl);
  const height = Math.min(ab, bb) - Math.max(at, bt);
  if (width <= 8 || height <= 8) {
    return false;
  }
  const area = (ar - al) * (ab - at);
  return area > 0 && (width * height) / area >= 0.6;
}

/**
 * 64px 纵坐标分桶 + 60% 重叠面积判定：只把未被长 UI 文本盖住的 OCR 节点并入，
 * 避免“擦边重叠”误删浮层 CTA/标题文案。
 */
export function mergeMissingOcrNodes(ocrNodes: TextNode[], targetNodes: TextNode[]): void {
  const buckets = new Map<number, TextNode[]>();
  const addToBucket = (node: TextNode) => {
    const key = Math.floor(node.bounds[1] / OVERLAP_BUCKET);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = [];
      buckets.set(key, bucket);
    }
    bucket.push(node);
  };

  for (const node of targetNodes) {
    addToBucket(node);
  }

  for (const node of ocrNodes) {
    const key = Math.floor(node.bounds[1] / OVERLAP_BUCKET);
    let covered = false;
    for (const idx of [key - 1, key, key + 1]) {
      const bucket = buckets.get(idx);
      if (!bucket) {
        continue;
      }
      if (bucket.some((other) => overlaps(node, other))) {
        covered = true;
        break;
      }
    }
    if (!covered) {
      targetNodes.push(node);
      addToBucket(node);
    }
  }
}

export interface ScreenReaderOptions {
  minUiNodes?: number;
  readTimeoutMs?: number;
  preferOcr?: boolean;
}

function defaultReadTimeoutMs(): number {
  const raw = Number(process.env.PILOT_READ_TIMEOUT ?? "");
  if (Number.isFinite(raw) && raw > 0) {
    return raw < 100 ? raw * 1000 : raw;
  }
  return 10_000;
}

export class ScreenReader implements ScreenReaderContract {
  readonly minUiNodes: number;
  readonly readTimeoutMs: number;
  readonly preferOcr: boolean;

  constructor(
    private readonly device: DeviceAdapter,
    private readonly ocr: OcrBackend,
    options: ScreenReaderOptions = {},
  ) {
    this.minUiNodes = options.minUiNodes ?? 12;
    this.readTimeoutMs = options.readTimeoutMs ?? defaultReadTimeoutMs();
    this.preferOcr = options.preferOcr ?? false;
  }

  async read(options: ScreenReadOptions = {}): Promise<Observation> {
    const source = options.source ?? (this.preferOcr ? "ocr" : "auto");
    const signal = options.signal;
    const minScore = options.minScore;

    const size = await this.device.getDisplaySize();

    if (source === "ocr") {
      const shot = await this.captureAndCalibrate(size.width, size.height);
      const [pkg, rec] = await Promise.all([
        this.safeCurrentPackage(),
        this.recognizeFiltered(shot.bytes, shot.width, shot.height, signal, minScore),
      ]);
      return {
        width: shot.width,
        height: shot.height,
        packageName: pkg,
        nodes: rec.nodes,
        source: "ocr",
        image: shot.bytes,
        capturedAt: Date.now(),
        ...ocrObservationFields(rec),
      };
    }

    if (source === "full") {
      const [full] = await this.readFullAndVisual(size.width, size.height, signal, minScore);
      return full;
    }

    // tree / auto：先取控件树；tree 到此为止，auto 才在节点不足时补 OCR
    const xml = await this.dumpWithTimeout(signal);
    const parsed = parseUiHierarchy(xml, size.width, size.height);

    if (source === "tree") {
      return {
        width: size.width,
        height: size.height,
        packageName: parsed.packageName || (await this.safeCurrentPackage()),
        nodes: parsed.nodes,
        source: "ui",
        capturedAt: Date.now(),
      };
    }

    const contentNodes = parsed.nodes.filter((node) => nodeCenter(node.bounds)[1] > 120);
    const needOcr = contentNodes.length < this.minUiNodes;

    if (!needOcr) {
      return {
        width: size.width,
        height: size.height,
        packageName: parsed.packageName || (await this.safeCurrentPackage()),
        nodes: parsed.nodes,
        source: "ui",
        capturedAt: Date.now(),
      };
    }

    const shot = await this.captureAndCalibrate(size.width, size.height);
    const rec = await this.recognizeFiltered(shot.bytes, shot.width, shot.height, signal, minScore);
    const nodes = [...parsed.nodes];
    mergeMissingOcrNodes(rec.nodes, nodes);
    return {
      width: shot.width,
      height: shot.height,
      packageName: parsed.packageName || (await this.safeCurrentPackage()),
      nodes,
      source: "ocr",
      image: shot.bytes,
      capturedAt: Date.now(),
      ...ocrObservationFields(rec),
    };
  }

  async readPageAndVisual(signal?: AbortSignal): Promise<readonly [Observation, Observation]> {
    const size = await this.device.getDisplaySize();
    return await this.readFullAndVisual(size.width, size.height, signal);
  }

  private async readFullAndVisual(
    width: number,
    height: number,
    signal?: AbortSignal,
    minScore?: number,
  ): Promise<readonly [Observation, Observation]> {
    if (this.preferOcr) {
      const shot = await this.captureAndCalibrate(width, height);
      const [pkg, rec] = await Promise.all([
        this.safeCurrentPackage(),
        this.recognizeFiltered(shot.bytes, shot.width, shot.height, signal, minScore),
      ]);
      const obs: Observation = {
        width: shot.width,
        height: shot.height,
        packageName: pkg,
        nodes: rec.nodes,
        source: "ocr",
        image: shot.bytes,
        capturedAt: Date.now(),
        ...ocrObservationFields(rec),
      };
      return [obs, obs];
    }

    const shot = await this.captureAndCalibrate(width, height);
    const dumpPromise = this.dumpWithTimeout(signal).catch((error) => {
      if (error instanceof TaskTimeoutError) {
        throw error;
      }
      return "";
    });

    const [rec, xml] = await Promise.all([
      this.recognizeFiltered(shot.bytes, shot.width, shot.height, signal, minScore),
      dumpPromise,
    ]);

    const parsed = parseUiHierarchy(xml, shot.width, shot.height);
    const mergedNodes = [...parsed.nodes];
    mergeMissingOcrNodes(rec.nodes, mergedNodes);
    const packageName = parsed.packageName || (await this.safeCurrentPackage());
    const capturedAt = Date.now();

    const full: Observation = {
      width: shot.width,
      height: shot.height,
      packageName,
      nodes: mergedNodes,
      source: "mixed",
      image: shot.bytes,
      capturedAt,
      ...ocrObservationFields(rec),
    };
    const visual: Observation = {
      width: shot.width,
      height: shot.height,
      packageName,
      nodes: rec.nodes,
      source: "ocr",
      image: shot.bytes,
      capturedAt,
      ...ocrObservationFields(rec),
    };
    return [full, visual];
  }

  private async captureAndCalibrate(
    width: number,
    height: number,
  ): Promise<{ bytes: Uint8Array; width: number; height: number }> {
    const bytes = await this.device.screenshot();
    const detected = readImageSize(bytes);
    if (!detected || (detected.width === width && detected.height === height)) {
      return { bytes, width, height };
    }
    const knownAspect = height > 0 ? width / height : 0;
    const imageAspect = detected.height > 0 ? detected.width / detected.height : 0;
    if (knownAspect > 0 && Math.abs(imageAspect - knownAspect) / knownAspect <= 0.02) {
      await this.device.refreshDisplaySize().catch(() => {});
      return { bytes, width: detected.width, height: detected.height };
    }
    return { bytes, width, height };
  }

  private async dumpWithTimeout(signal?: AbortSignal): Promise<string> {
    if (this.readTimeoutMs <= 0) {
      return await this.device.dumpHierarchy();
    }

    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        this.device.dumpHierarchy(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new TaskTimeoutError("screen.dumpHierarchy", this.readTimeoutMs));
          }, this.readTimeoutMs);
          if (signal) {
            signal.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                reject(new Error("Screen read aborted"));
              },
              { once: true },
            );
          }
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  private async recognizeFiltered(
    jpegBytes: Uint8Array,
    width: number,
    height: number,
    signal?: AbortSignal,
    minScoreOverride?: number,
  ): Promise<OcrRecognition> {
    const result = await this.ocr.recognize(jpegBytes, { width, height, signal });
    const minScore = Number.isFinite(minScoreOverride)
      ? (minScoreOverride as number)
      : (this.ocr.minScore ?? 0.4);
    return {
      ...result,
      nodes: result.nodes.filter((node) => node.score >= minScore),
      // 无坐标文本与有坐标节点使用同一阈值；没有分数无法判断置信度时保留文本。
      unpositioned: result.unpositioned.filter(
        (line) => line.score === undefined || line.score >= minScore,
      ),
    };
  }

  private async safeCurrentPackage(): Promise<string> {
    try {
      return await this.device.currentApp();
    } catch {
      return "";
    }
  }
}
