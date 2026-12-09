import type { OcrEngineInfo, OcrRecognition, OcrWarning } from "./ocr.js";

export type Bounds = readonly [left: number, top: number, right: number, bottom: number];

export type NodeSource = "ui" | "ocr" | "mixed";

export interface TextNode {
  text: string;
  bounds: Bounds;
  source: NodeSource;
  score: number;
  resourceId?: string;
  className?: string;
  contentDesc?: string;
  clickable?: boolean;
}

export interface Observation {
  width: number;
  height: number;
  packageName: string;
  nodes: TextNode[];
  source: NodeSource;
  image?: Uint8Array;
  capturedAt: number;
  /**
   * OCR 返回了文本但没有坐标时的降级结果：仅可用于文本断言与排查，
   * 不可用于点击定位（没有 bounds/center）。
   */
  unpositionedText?: string[];
  /** OCR 降级与解析告警，供界面与运行日志明确提示。 */
  ocrWarnings?: OcrWarning[];
  /** 本次识别使用的引擎，便于确认端侧/接口切换是否生效。 */
  ocrEngine?: OcrEngineInfo;
}

export interface OcrRecognizeOptions {
  /** 截图宽高（像素）；用于归一化坐标换算与越界裁剪。 */
  width?: number;
  height?: number;
  signal?: AbortSignal;
}

/**
 * OCR 后端通用约定：一律识别调用方传入的这一帧图片，
 * 不得复用历史截图或其它帧的识别结果；仅当图片字节完全相同时才可复用缓存。
 */
export interface OcrBackend {
  readonly name: string;
  /**
   * 该后端置信度的有效下限（缺省 0.4）。
   * 不同引擎的置信度尺度差异很大：ML Kit 常见 0.5+，Apple Vision 常在 0.3 左右，
   * 统一用一个阈值会把正常结果误过滤。
   */
  readonly minScore?: number;
  recognize(jpegBytes: Uint8Array, options?: OcrRecognizeOptions): Promise<OcrRecognition>;
}

/**
 * 读屏数据来源。四个值互斥、各对应一种物理行为，不做语义重叠：
 * - `auto`：dump 控件树；节点数不足才截图 OCR（默认，最省）；
 * - `tree`：只 dump 控件树，绝不截图（结构规整的页面用它避免 OCR 噪点）；
 * - `ocr`：只截图 OCR，不 dump 层级（控件树不可用/超时的页面）；
 * - `full`：控件树 + 截图 OCR 合并（最全，每帧多一次 dump）。
 */
export type ScreenSource = "auto" | "tree" | "ocr" | "full";

export interface ScreenReadOptions {
  source?: ScreenSource;
  /** 本次读屏接受的最低 OCR 置信度；不传则沿用识别后端的默认阈值。 */
  minScore?: number;
  signal?: AbortSignal;
}

export interface ScreenReaderContract {
  read(options?: ScreenReadOptions): Promise<Observation>;
}
