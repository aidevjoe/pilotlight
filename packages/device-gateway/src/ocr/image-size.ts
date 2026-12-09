import type { DisplaySize } from "@pilot/contracts";

/**
 * 纯 JS 解析 JPEG / PNG 帧头取宽高，用于把 OCR 服务返回的坐标校准到截图像素。
 * 不引入 sharp 等原生依赖。
 */
export function readImageSize(bytes: Uint8Array): DisplaySize | undefined {
  return readPngSize(bytes) ?? readJpegSize(bytes);
}

/** 按 magic bytes 判断 OCR 上传的 Content-Type，避免把 PNG 错标成 JPEG。 */
export function detectImageContentType(bytes: Uint8Array): string {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.byteLength >= 12 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return "image/jpeg";
  }
  return "image/jpeg";
}

export function readPngSize(bytes: Uint8Array): DisplaySize | undefined {
  if (
    bytes.byteLength >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + 16, 8);
    const width = view.getUint32(0, false);
    const height = view.getUint32(4, false);
    if (width > 0 && height > 0) {
      return { width, height };
    }
  }
  return undefined;
}

export function readJpegSize(bytes: Uint8Array): DisplaySize | undefined {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return undefined;
  }

  let offset = 2;
  while (offset + 3 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < bytes.byteLength && bytes[offset] === 0xff) {
      offset += 1;
    }
    const marker = bytes[offset];
    if (marker === undefined) {
      break;
    }
    offset += 1;

    // SOI / EOI / TEM / RST0-RST7 无长度字段
    if (
      marker === 0xd8 ||
      marker === 0xd9 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      continue;
    }
    const lenHi = bytes[offset];
    const lenLo = bytes[offset + 1];
    if (lenHi === undefined || lenLo === undefined) {
      break;
    }
    const segmentLength = (lenHi << 8) | lenLo;
    if (segmentLength < 2 || offset + segmentLength > bytes.byteLength) {
      break;
    }

    // SOF0..SOF15（排除 DHT=0xC4, JPG=0xC8, DAC=0xCC）
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof && offset + 6 < bytes.byteLength) {
      const hHi = bytes[offset + 3] ?? 0;
      const hLo = bytes[offset + 4] ?? 0;
      const wHi = bytes[offset + 5] ?? 0;
      const wLo = bytes[offset + 6] ?? 0;
      const height = (hHi << 8) | hLo;
      const width = (wHi << 8) | wLo;
      if (width > 0 && height > 0) {
        return { width, height };
      }
      return undefined;
    }

    offset += segmentLength;
  }

  return undefined;
}
