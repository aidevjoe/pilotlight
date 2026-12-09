import type { Bounds, TextNode } from "./screen.js";

/** OCR 后端来源：端侧内置能力，或任意 HTTP OCR 服务。 */
export type OcrMode = "device" | "api";

/**
 * OCR 服务提供方。
 * `native` 指项目自有 `nodes` 协议（Android OCR Service / Apple Vision 服务等）；
 * `custom` 指用户自建或开源服务（PaddleOCR / RapidOCR / Umi-OCR 等），由适配层自动嗅探结构；
 * `baidu` / `aliyun` 为在线商用 API 的保留位，当前版本未接入（调用会返回
 * `PROVIDER_NOT_IMPLEMENTED`），仅用于配置模型与工厂分支的前向兼容。
 */
export type OcrProvider = "native" | "custom" | "baidu" | "aliyun";

/** 服务返回的坐标空间。`auto` 由适配层按数值范围推断。 */
export type OcrCoordSpace = "auto" | "pixel" | "normalized";

export type OcrPlatform = "android" | "ios";

export type OcrWarningCode =
  | "NO_COORDINATES"
  | "PARTIAL_COORDINATES"
  | "SCORE_DEFAULTED"
  | "COORD_CLAMPED"
  | "EMPTY_RESULT"
  | "UNKNOWN_STRUCTURE"
  | "PLAIN_TEXT_FALLBACK"
  | "PROVIDER_NOT_IMPLEMENTED";

/** 非致命问题：一定会透传到配置页测试连接、`/inspect` 响应与运行日志。 */
export interface OcrWarning {
  code: OcrWarningCode;
  message: string;
  /** 受影响的条目数量（如缺坐标的行数）。 */
  count?: number;
}

/** 归一化后的单行识别结果；无坐标时 `bounds` 缺省。 */
export interface OcrTextLine {
  text: string;
  bounds?: Bounds;
  /** 多边形外接框（部分服务只给四点），用于展示原始形状。 */
  polygon?: Bounds;
  score?: number;
}

export interface OcrEngineInfo {
  provider: OcrProvider;
  mode: OcrMode;
  platform: OcrPlatform;
  /** 后端实例名，例如 `tcp` / `http:native` / `http:custom` / `swipt-vision`。 */
  name: string;
}

/**
 * 统一 OCR 结果模型：
 * - `nodes` 仅含有坐标、可被点击/定位的条目；
 * - `unpositioned` 保留无坐标文本，供文本断言与排查，**不得**用于点击；
 * - `warnings` 明确说明降级原因，调用方不得静默丢弃。
 */
export interface OcrRecognition {
  nodes: TextNode[];
  unpositioned: OcrTextLine[];
  warnings: OcrWarning[];
  engine: OcrEngineInfo;
}
