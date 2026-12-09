import { createHash } from "node:crypto";

/** 截图内容指纹：用于判断「能否复用上一次的 OCR 结果」。 */
export function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
