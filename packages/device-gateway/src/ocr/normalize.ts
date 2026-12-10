import type {
  Bounds,
  OcrCoordSpace,
  OcrTextLine,
  OcrWarning,
  OcrWarningCode,
  TextNode,
} from "@pilot/contracts";

/** 适配层解析结果：客户端再补上 engine 信息组装成 `OcrRecognition`。 */
export interface NormalizedPayload {
  nodes: TextNode[];
  unpositioned: OcrTextLine[];
  warnings: OcrWarning[];
  /** 命中的结构名，便于排查「为什么没识别出来」。 */
  structure: string;
  /** 有框/有分数但缺文本而被跳过的条目数。 */
  skipped: number;
}

export interface NormalizeContext {
  /** 截图像素尺寸；用于归一化坐标换算与裁剪。 */
  imageSize?: { width: number; height: number };
  coordSpace?: OcrCoordSpace;
  textTransform?: (text: string) => string;
  /** 缺少置信度时的默认值（默认 1，保持历史行为）。 */
  defaultScore?: number;
  /**
   * 限定优先扫描的容器键。`native` 协议只认 `nodes` / `lines`，
   * 避免把无关字段误判成文本行。
   */
  containerKeys?: readonly string[];
}

const TEXT_KEYS = [
  "text",
  "rec_text",
  "words",
  "word",
  "label",
  "value",
  "transcription",
  "content",
  "sentence",
  "line_text",
  "ocr_text",
] as const;

const BOX_KEYS = [
  "bounds",
  "bbox",
  "box",
  "frame",
  "rect",
  "location",
  "text_region",
  "region",
  "polygon",
  "poly",
  "points",
  "position",
  "geometry",
  "vertexes_location",
  "box_points",
] as const;

const SCORE_KEYS = [
  "score",
  "confidence",
  "conf",
  "probability",
  "prob",
  "certainty",
  "rec_score",
] as const;

/** 容器键：命中后优先下钻，命中顺序影响结构命名。 */
const CONTAINER_KEYS = [
  "nodes",
  "lines",
  "results",
  "result",
  "words_result",
  "data",
  "items",
  "text_lines",
  "detections",
  "list",
  "output",
  "response",
  "ocr",
] as const;

const PARALLEL_TEXT_KEYS = ["rec_texts", "texts", "rec_text", "text", "words"] as const;
const PARALLEL_BOX_KEYS = [
  "rec_polys",
  "dt_polys",
  "boxes",
  "bboxes",
  "points",
  "polys",
  "text_region",
  "locations",
] as const;
const PARALLEL_SCORE_KEYS = ["rec_scores", "scores", "confidences", "conf"] as const;

const MAX_DEPTH = 10;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isPointTuple(value: unknown): value is readonly [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    isFiniteNumber(value[0]) &&
    isFiniteNumber(value[1])
  );
}

function isPointList(value: unknown): value is ReadonlyArray<readonly [number, number]> {
  return Array.isArray(value) && value.length >= 3 && value.every(isPointTuple);
}

function boundsFromPoints(points: ReadonlyArray<readonly [number, number]>): Bounds | undefined {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const [x, y] of points) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return Number.isFinite(left) && right > left && bottom > top
    ? [left, top, right, bottom]
    : undefined;
}

/**
 * 4 个数字既可能是 `[l,t,r,b]` 也可能是 `[x,y,w,h]`：
 * 默认按 `l,t,r,b` 解释，出现负宽高时按 `x,y,w,h` 解释。
 * 8 个数字按四点坐标解释。
 */
function boundsFromNumbers(nums: readonly number[]): Bounds | undefined {
  if (!nums.every((n) => Number.isFinite(n))) {
    return undefined;
  }
  if (nums.length === 8) {
    const points: Array<readonly [number, number]> = [];
    for (let i = 0; i < 8; i += 2) {
      points.push([nums[i] ?? 0, nums[i + 1] ?? 0]);
    }
    return boundsFromPoints(points);
  }
  if (nums.length !== 4) {
    return undefined;
  }
  const [a = 0, b = 0, c = 0, d = 0] = nums;
  const ltrb = c > a && d > b;
  const bounds: Bounds = ltrb ? [a, b, c, d] : [a, b, a + Math.abs(c), b + Math.abs(d)];
  return bounds[2] > bounds[0] && bounds[3] > bounds[1] ? bounds : undefined;
}

function boundsFromObject(value: Record<string, unknown>): Bounds | undefined {
  const num = (key: string): number | undefined =>
    isFiniteNumber(value[key]) ? (value[key] as number) : undefined;

  const left = num("left") ?? num("x") ?? num("x1");
  const top = num("top") ?? num("y") ?? num("y1");
  if (left !== undefined && top !== undefined) {
    const right = num("right") ?? num("x2");
    const bottom = num("bottom") ?? num("y2");
    if (right !== undefined && bottom !== undefined) {
      return boundsFromNumbers([left, top, right, bottom]);
    }
    const width = num("width") ?? num("w");
    const height = num("height") ?? num("h");
    if (width !== undefined && height !== undefined) {
      return boundsFromNumbers([left, top, left + width, top + height]);
    }
  }
  for (const key of BOX_KEYS) {
    const nested = value[key];
    if (nested !== undefined && nested !== value) {
      const bounds = extractBounds(nested);
      if (bounds) {
        return bounds;
      }
    }
  }
  return undefined;
}

/** 把各家五花八门的框字段收敛成 `[left, top, right, bottom]`。 */
export function extractBounds(value: unknown): Bounds | undefined {
  if (isPointList(value)) {
    return boundsFromPoints(value);
  }
  if (Array.isArray(value) && value.every((item) => isFiniteNumber(item))) {
    return boundsFromNumbers(value as number[]);
  }
  if (Array.isArray(value)) {
    // 嵌套结构，如 [[[x,y],...]] 或 [{ x, y }]
    for (const item of value) {
      const bounds = extractBounds(item);
      if (bounds) {
        return bounds;
      }
    }
    return undefined;
  }
  if (value && typeof value === "object") {
    return boundsFromObject(value as Record<string, unknown>);
  }
  return undefined;
}

function extractText(value: Record<string, unknown>): string | undefined {
  for (const key of TEXT_KEYS) {
    const raw = value[key];
    if (typeof raw === "string") {
      const text = raw.trim();
      if (text) {
        return text;
      }
    }
  }
  return undefined;
}

function extractScore(value: Record<string, unknown>): number | undefined {
  for (const key of SCORE_KEYS) {
    const raw = value[key];
    if (typeof raw === "string" && raw.trim() && Number.isFinite(Number(raw))) {
      return Number(raw);
    }
    if (isFiniteNumber(raw)) {
      return raw;
    }
  }
  return undefined;
}

/** 0–1 与 0–100 混用很常见，统一到 0–1。 */
export function normalizeScore(raw: number | undefined): number | undefined {
  if (raw === undefined || !Number.isFinite(raw)) {
    return undefined;
  }
  if (raw < 0) {
    return 0;
  }
  if (raw <= 1) {
    return raw;
  }
  return raw <= 100 ? raw / 100 : 1;
}

interface WalkState {
  lines: OcrTextLine[];
  warnings: OcrWarning[];
  skipped: number;
  structure: string;
  defaultScore: number;
}

function pushWarning(
  state: WalkState,
  code: OcrWarningCode,
  message: string,
  count?: number,
): void {
  const existing = state.warnings.find((w) => w.code === code);
  if (existing) {
    if (count !== undefined) {
      existing.count = (existing.count ?? 0) + count;
    }
    return;
  }
  state.warnings.push(count === undefined ? { code, message } : { code, message, count });
}

function parseEntry(raw: Record<string, unknown>, state: WalkState): void {
  const text = extractText(raw);
  const bounds = (() => {
    for (const key of BOX_KEYS) {
      if (raw[key] === undefined) {
        continue;
      }
      const box = extractBounds(raw[key]);
      if (box) {
        return box;
      }
    }
    return undefined;
  })();
  if (!text) {
    if (bounds) {
      state.skipped += 1;
      pushWarning(
        state,
        "UNKNOWN_STRUCTURE",
        "Some OCR items were missing text fields and were skipped",
      );
    }
    return;
  }
  const line: OcrTextLine = { text };
  if (bounds) {
    line.bounds = bounds;
  }
  const score = normalizeScore(extractScore(raw));
  if (score !== undefined) {
    line.score = score;
  }
  state.lines.push(line);
}

/** `{ rec_texts, rec_scores, rec_polys }` 这类并行数组（PaddleOCR / PP-Structure）。 */
function tryParallelArrays(raw: Record<string, unknown>, state: WalkState): boolean {
  const textKey = PARALLEL_TEXT_KEYS.find((key) => {
    const value = raw[key];
    return Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === "string");
  });
  if (!textKey) {
    return false;
  }
  const texts = raw[textKey] as string[];
  const boxKey = PARALLEL_BOX_KEYS.find((key) => Array.isArray(raw[key]));
  const scoreKey = PARALLEL_SCORE_KEYS.find((key) => Array.isArray(raw[key]));
  const boxes = boxKey ? (raw[boxKey] as unknown[]) : undefined;
  const scores = scoreKey ? (raw[scoreKey] as unknown[]) : undefined;

  for (let i = 0; i < texts.length; i += 1) {
    const text = String(texts[i] ?? "").trim();
    if (!text) {
      state.skipped += 1;
      continue;
    }
    const line: OcrTextLine = { text };
    const box = boxes?.[i] === undefined ? undefined : extractBounds(boxes[i]);
    if (box) {
      line.bounds = box;
    }
    const score = normalizeScore(isFiniteNumber(scores?.[i]) ? (scores[i] as number) : undefined);
    if (score !== undefined) {
      line.score = score;
    }
    state.lines.push(line);
  }
  state.structure = state.structure || "parallel-arrays";
  return true;
}

function looksLikeEntry(raw: Record<string, unknown>): boolean {
  if (TEXT_KEYS.some((key) => typeof raw[key] === "string")) {
    return true;
  }
  // 只有框、没有文本的条目也要走 parseEntry，以便统计「被跳过的条数」
  return BOX_KEYS.some((key) => raw[key] !== undefined);
}

/** `[[box], "text", 0.98]` / `["text", [x1,y1,x2,y2], 0.98]` 这类紧凑三元组。 */
function parseCompactTuple(item: unknown[], state: WalkState): boolean {
  const [first, second, third] = item;
  const boxFirst =
    (isPointList(first) || (Array.isArray(first) && first.every(isFiniteNumber))) &&
    typeof second === "string";
  if (boxFirst) {
    const text = String(second ?? "").trim();
    if (!text) {
      state.skipped += 1;
      return true;
    }
    const line: OcrTextLine = { text };
    const bounds = extractBounds(first);
    if (bounds) {
      line.bounds = bounds;
    }
    const score = normalizeScore(third as number | undefined);
    if (score !== undefined) {
      line.score = score;
    }
    state.lines.push(line);
    state.structure = state.structure || "compact-tuple";
    return true;
  }
  if (typeof first === "string" && Array.isArray(second)) {
    const text = first.trim();
    if (!text) {
      state.skipped += 1;
      return true;
    }
    const line: OcrTextLine = { text };
    const bounds = extractBounds(second);
    if (bounds) {
      line.bounds = bounds;
    }
    const score = normalizeScore(isFiniteNumber(third) ? third : undefined);
    if (score !== undefined) {
      line.score = score;
    }
    state.lines.push(line);
    state.structure = state.structure || "compact-tuple";
    return true;
  }
  return false;
}

function walk(value: unknown, state: WalkState, depth: number): void {
  if (depth > MAX_DEPTH || value === null || value === undefined) {
    return;
  }
  if (typeof value === "string") {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "string") {
        const text = item.trim();
        if (text) {
          state.lines.push({ text });
          state.structure = state.structure || "string-array";
        }
        continue;
      }
      if (Array.isArray(item)) {
        if (isPointList(item)) {
          continue;
        }
        if (parseCompactTuple(item, state)) {
          continue;
        }
        walk(item, state, depth + 1);
        continue;
      }
      if (item && typeof item === "object") {
        const record = item as Record<string, unknown>;
        if (looksLikeEntry(record)) {
          parseEntry(record, state);
          state.structure = state.structure || "entry-list";
          continue;
        }
        if (tryParallelArrays(record, state)) {
          continue;
        }
        walk(record, state, depth + 1);
      }
    }
    return;
  }
  if (typeof value !== "object") {
    return;
  }

  const raw = value as Record<string, unknown>;
  if (looksLikeEntry(raw)) {
    parseEntry(raw, state);
    state.structure = state.structure || "entry";
    return;
  }
  if (tryParallelArrays(raw, state)) {
    return;
  }

  const containerKeys = CONTAINER_KEYS.filter((key) => raw[key] !== undefined);
  if (containerKeys.length > 0) {
    for (const key of containerKeys) {
      walk(raw[key], state, depth + 1);
    }
    return;
  }
  for (const nested of Object.values(raw)) {
    if (nested && typeof nested === "object") {
      walk(nested, state, depth + 1);
    }
  }
}

function clampBounds(bounds: Bounds, ctx: NormalizeContext, state: WalkState): Bounds | undefined {
  const { width, height } = ctx.imageSize ?? { width: 0, height: 0 };
  const space = ctx.coordSpace ?? "auto";
  const maxCoord = Math.max(
    Math.abs(bounds[0]),
    Math.abs(bounds[1]),
    Math.abs(bounds[2]),
    Math.abs(bounds[3]),
  );
  const normalized =
    width > 0 && height > 0 && (space === "normalized" || (space === "auto" && maxCoord <= 1.5));
  let [left, top, right, bottom] = bounds;
  if (normalized) {
    left *= width;
    top *= height;
    right *= width;
    bottom *= height;
  }
  if (width > 0 && height > 0) {
    const clampedLeft = Math.min(Math.max(left, 0), width);
    const clampedTop = Math.min(Math.max(top, 0), height);
    const clampedRight = Math.min(Math.max(right, 0), width);
    const clampedBottom = Math.min(Math.max(bottom, 0), height);
    if (
      Math.abs(clampedLeft - left) > 2 ||
      Math.abs(clampedTop - top) > 2 ||
      Math.abs(clampedRight - right) > 2 ||
      Math.abs(clampedBottom - bottom) > 2
    ) {
      pushWarning(
        state,
        "COORD_CLAMPED",
        "Some OCR coordinates exceeded screenshot bounds and were clamped; verify pixel coordinates or configure coordinate space",
      );
    }
    [left, top, right, bottom] = [clampedLeft, clampedTop, clampedRight, clampedBottom];
  }
  const result: Bounds = [
    Math.round(left * 100) / 100,
    Math.round(top * 100) / 100,
    Math.round(right * 100) / 100,
    Math.round(bottom * 100) / 100,
  ];
  return result[2] - result[0] >= 1 && result[3] - result[1] >= 1 ? result : undefined;
}

function finalize(state: WalkState, ctx: NormalizeContext): NormalizedPayload {
  const transform = ctx.textTransform ?? ((text: string) => text);
  const nodes: TextNode[] = [];
  const unpositioned: OcrTextLine[] = [];
  const seen = new Set<string>();
  let missingBounds = 0;
  let defaultedScore = 0;

  for (const line of state.lines) {
    const text = transform(line.text).trim();
    if (!text) {
      continue;
    }
    let score = line.score;
    if (score === undefined) {
      defaultedScore += 1;
      score = state.defaultScore;
    }
    const clamped = line.bounds ? clampBounds(line.bounds, ctx, state) : undefined;
    if (!clamped) {
      if (line.bounds) {
        missingBounds += 1;
      }
      const key = `t:${text}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      unpositioned.push({ text, score });
      continue;
    }
    const key = `b:${text}|${clamped.join(",")}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    nodes.push({ text, bounds: clamped, source: "ocr", score });
  }

  // 坐标缺失是用户最需要立刻看到的信息，排在置信度默认值之前
  if (unpositioned.length > 0) {
    const all = nodes.length === 0;
    pushWarning(
      state,
      all ? "NO_COORDINATES" : "PARTIAL_COORDINATES",
      all
        ? `OCR service returned no coordinates; ${unpositioned.length} text lines degraded to text-only (not clickable)`
        : `${missingBounds || unpositioned.length} lines lacked valid coordinates and were degraded to text-only`,
      unpositioned.length,
    );
  }
  if (defaultedScore > 0 && state.lines.length > 0) {
    pushWarning(
      state,
      "SCORE_DEFAULTED",
      "Some OCR items omitted confidence scores and used defaults",
      defaultedScore,
    );
  }
  if (nodes.length === 0 && unpositioned.length === 0) {
    pushWarning(state, "EMPTY_RESULT", "OCR service recognized no text");
  }
  if (!state.structure) {
    pushWarning(
      state,
      "UNKNOWN_STRUCTURE",
      "Unrecognized OCR response format; use Test Connection in settings to verify the response payload",
    );
  }

  return {
    nodes,
    unpositioned,
    warnings: state.warnings,
    structure: state.structure || "unknown",
    skipped: state.skipped,
  };
}

function createState(defaultScore: number): WalkState {
  return { lines: [], warnings: [], skipped: 0, structure: "", defaultScore };
}

/** 任意 JSON 结构 → 统一识别结果。 */
export function normalizeOcrResponse(
  payload: unknown,
  ctx: NormalizeContext = {},
): NormalizedPayload {
  const state = createState(ctx.defaultScore ?? 1);
  walk(payload, state, 0);
  return finalize(state, ctx);
}

/** 纯文本兜底：每行一段文本，全部无坐标。 */
export function normalizePlainText(raw: string, ctx: NormalizeContext = {}): NormalizedPayload {
  const state = createState(ctx.defaultScore ?? 1);
  for (const line of raw.split(/\r?\n/)) {
    const text = line.trim();
    if (text) {
      state.lines.push({ text });
    }
  }
  if (state.lines.length > 0) {
    state.structure = "plain-text";
    pushWarning(
      state,
      "PLAIN_TEXT_FALLBACK",
      "OCR service returned plain text instead of structured data; coordinates unavailable",
    );
  }
  return finalize(state, ctx);
}
