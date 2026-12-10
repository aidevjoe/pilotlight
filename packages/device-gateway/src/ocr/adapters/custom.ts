import { normalizeOcrResponse, normalizePlainText } from "../normalize.js";
import type { OcrAdapter } from "./types.js";

/**
 * 用户自建 / 开源 OCR 服务适配器：不约定固定结构，按内容自动嗅探。
 *
 * 已覆盖的常见形态：
 * - PaddleOCR Hub Serving：`{ results: [[{ text, confidence, text_region }]] }`
 * - PaddleX / PP-Structure：`{ result: { rec_texts, rec_scores, rec_polys } }`
 * - RapidOCR：`{ result: [[box, text, score]] }`
 * - Umi-OCR：`{ code: 100, data: [{ text, box, score }] }`
 * - easyocr：`{ result: [{ text, confidence, bbox }] }`
 * - 通用：`{ nodes|lines|items|words_result: [{ text|words, bounds|bbox|location, score }] }`
 * - 纯字符串数组，或整段纯文本
 */
export function createCustomAdapter(): OcrAdapter {
  return {
    provider: "custom",
    label: "Auto-detect schema",
    parse: (payload, ctx) => normalizeOcrResponse(payload, ctx),
    parseText: (raw, ctx) => normalizePlainText(raw, ctx),
  };
}
