import type { OcrProvider } from "@pilot/contracts";
import { OcrError, providerNotImplemented } from "../errors.js";
import { normalizePlainText } from "../normalize.js";
import { createCustomAdapter } from "./custom.js";
import { createNativeAdapter } from "./native.js";
import type { OcrAdapter } from "./types.js";

export type { OcrAdapter } from "./types.js";
export { createCustomAdapter, createNativeAdapter };

/** 百度 / 阿里云的占位适配器：结构已预留，接入前任何调用都明确报错。 */
function createReservedAdapter(provider: OcrProvider): OcrAdapter {
  return {
    provider,
    label: provider === "baidu" ? "百度 OCR（未接入）" : "阿里云 OCR（未接入）",
    parse: () => {
      throw providerNotImplemented(provider);
    },
    parseText: () => {
      throw providerNotImplemented(provider);
    },
  };
}

export function createAdapter(provider: OcrProvider): OcrAdapter {
  switch (provider) {
    case "native":
      return createNativeAdapter();
    case "custom":
      return createCustomAdapter();
    case "baidu":
    case "aliyun":
      return createReservedAdapter(provider);
    default: {
      const exhaustive: never = provider;
      throw new OcrError("UNSUPPORTED", `未知的 OCR 服务类型：${String(exhaustive)}`);
    }
  }
}

export { normalizePlainText };
