import type { OcrProvider } from "@pilot/contracts";
import {
  type NormalizeContext,
  type NormalizedPayload,
  normalizeOcrResponse,
} from "../normalize.js";

/**
 * 适配器：把「某个服务返回的任意 JSON」翻译成统一结果模型。
 * 新增服务时只需实现此接口，不必改客户端与上层调用链。
 */
export interface OcrAdapter {
  readonly provider: OcrProvider;
  /** 展示用名称，出现在测试连接结果里。 */
  readonly label: string;
  parse(payload: unknown, ctx: NormalizeContext): NormalizedPayload;
  /** 服务返回非 JSON 时的兜底（多数开源服务在异常时返回纯文本）。 */
  parseText(raw: string, ctx: NormalizeContext): NormalizedPayload;
}
