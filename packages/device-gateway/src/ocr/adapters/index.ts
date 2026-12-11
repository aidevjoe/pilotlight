import type { OcrProvider } from "@pilot/contracts";
import { OcrError } from "../errors.js";
import { normalizePlainText } from "../normalize.js";
import { createCustomAdapter } from "./custom.js";
import { createNativeAdapter } from "./native.js";
import type { OcrAdapter } from "./types.js";

export type { OcrAdapter } from "./types.js";
export { createCustomAdapter, createNativeAdapter };

export function createAdapter(provider: OcrProvider): OcrAdapter {
  switch (provider) {
    case "native":
      return createNativeAdapter();
    case "custom":
      return createCustomAdapter();
    default: {
      const exhaustive: never = provider;
      throw new OcrError("UNSUPPORTED", `Unknown OCR provider: ${String(exhaustive)}`);
    }
  }
}

export { normalizePlainText };
