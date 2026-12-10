import { normalizeOcrResponse, normalizePlainText } from "../normalize.js";
import type { OcrAdapter } from "./types.js";

/**
 * 项目自有 `nodes` 协议（Android OCR Service / Apple Vision 服务）：
 * `{ nodes: [{ text, bounds: [l,t,r,b], score }] }`。
 *
 * 仍然走通用归一化，这样即使服务端漏了 `bounds` 或分数越界，
 * 也会以 `NO_COORDINATES` / `SCORE_DEFAULTED` 明确告知，而不是静默丢失。
 */
export function createNativeAdapter(): OcrAdapter {
  return {
    provider: "native",
    label: "nodes protocol",
    parse: (payload, ctx) =>
      normalizeOcrResponse(payload, {
        ...ctx,
        containerKeys: ["nodes", "lines", "results"],
      }),
    parseText: (raw, ctx) => normalizePlainText(raw, ctx),
  };
}
