export const FRAME_CONFIG = 0;
export const FRAME_KEY = 1;
export const FRAME_AUDIO_CONFIG = 3;
export const FRAME_AUDIO_DATA = 4;

export const CTRL_BIN_TOUCH = 0x01;
export const CTRL_BIN_SCROLL = 0x02;

export const FALLBACK_AVC_CODEC = "avc1.640020";
export const FALLBACK_HEVC_CODEC = "hev1.1.6.L93.B0";

/**
 * 从 Annex-B SPS (NAL type 7) 中提取真实的 avc1.PPCCLL 字符串；
 * Chrome / Safari 对写死 avc1.64002a 会按错误 profile/level 拒解导致黑屏。
 */
export function extractAvcCodecFromConfig(config: Uint8Array): string {
  if (config.byteLength < 7) {
    return FALLBACK_AVC_CODEC;
  }
  for (let i = 0; i + 3 < config.byteLength; i++) {
    let nalStart = -1;
    if (config[i] === 0 && config[i + 1] === 0 && config[i + 2] === 1) {
      nalStart = i + 3;
    } else if (
      i + 3 < config.byteLength &&
      config[i] === 0 &&
      config[i + 1] === 0 &&
      config[i + 2] === 0 &&
      config[i + 3] === 1
    ) {
      nalStart = i + 4;
    }
    const header = nalStart >= 0 ? config[nalStart] : undefined;
    if (header !== undefined && (header & 0x1f) === 7 && nalStart + 3 < config.byteLength) {
      const p1 = config[nalStart + 1];
      const p2 = config[nalStart + 2];
      const p3 = config[nalStart + 3];
      if (p1 !== undefined && p2 !== undefined && p3 !== undefined) {
        return `avc1.${[p1, p2, p3].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
      }
    }
  }
  return FALLBACK_AVC_CODEC;
}

function reverseBits32(v: number): number {
  let x = v >>> 0;
  let r = 0;
  for (let i = 0; i < 32; i++) {
    r = ((r << 1) | (x & 1)) >>> 0;
    x >>>= 1;
  }
  return r >>> 0;
}

/**
 * 从 Annex-B HEVC SPS (NAL type 33) 中提取 ISO BMFF hev1.<profile>.<compat>.<tier><level>.<constraints> 字符串。
 */
export function extractHevcCodecFromConfig(config: Uint8Array): string {
  if (config.byteLength < 16) {
    return FALLBACK_HEVC_CODEC;
  }
  for (let i = 0; i + 3 < config.byteLength; i++) {
    let nalStart = -1;
    if (config[i] === 0 && config[i + 1] === 0 && config[i + 2] === 1) {
      nalStart = i + 3;
    } else if (
      i + 3 < config.byteLength &&
      config[i] === 0 &&
      config[i + 1] === 0 &&
      config[i + 2] === 0 &&
      config[i + 3] === 1
    ) {
      nalStart = i + 4;
    }
    if (nalStart < 0 || nalStart + 2 >= config.byteLength) {
      continue;
    }
    const b0 = config[nalStart] ?? 0;
    const nalType = (b0 >> 1) & 0x3f;
    if (nalType !== 33) {
      continue;
    }
    // 跳过 2 字节 NAL header，按标准零计数状态机去除防竞争字节 0x00 0x00 0x03，遇下一 NAL 起始码立即中止
    const rbsp: number[] = [];
    let zeroCount = 0;
    for (let j = nalStart + 2; j < config.byteLength && rbsp.length < 16; j++) {
      const cur = config[j] ?? 0;
      if (zeroCount >= 2 && cur === 1) {
        // 命中下一个 NAL 起始码（00 00 01 或 00 00 00 01），回退已推入的起始码前导零并停止读取
        const trimZeros = Math.min(zeroCount, rbsp.length);
        rbsp.length -= trimZeros;
        break;
      }
      if (zeroCount === 2 && cur === 3) {
        zeroCount = 0;
        continue;
      }
      rbsp.push(cur);
      zeroCount = cur === 0 ? zeroCount + 1 : 0;
    }
    if (rbsp.length < 13) {
      continue;
    }
    // rbsp[0]: vps_id(4) | max_sub_layers_minus1(3) | temporal_id_nesting(1)
    const ptl0 = rbsp[1] ?? 0;
    const profileSpace = (ptl0 >> 6) & 0x03;
    const tierFlag = (ptl0 >> 5) & 0x01;
    const profileIdc = ptl0 & 0x1f;
    const spacePrefix =
      profileSpace === 1 ? "A" : profileSpace === 2 ? "B" : profileSpace === 3 ? "C" : "";
    const compatRaw =
      (((rbsp[2] ?? 0) << 24) | ((rbsp[3] ?? 0) << 16) | ((rbsp[4] ?? 0) << 8) | (rbsp[5] ?? 0)) >>>
      0;
    const compatHex = reverseBits32(compatRaw).toString(16);
    const tierChar = tierFlag ? "H" : "L";
    const levelIdc = rbsp[12] ?? 93;

    const constraints = [
      rbsp[6] ?? 0,
      rbsp[7] ?? 0,
      rbsp[8] ?? 0,
      rbsp[9] ?? 0,
      rbsp[10] ?? 0,
      rbsp[11] ?? 0,
    ];
    while (constraints.length > 1 && constraints[constraints.length - 1] === 0) {
      constraints.pop();
    }
    const constraintStr = constraints.map((b) => b.toString(16).toUpperCase()).join(".");
    return `hev1.${spacePrefix}${profileIdc}.${compatHex}.${tierChar}${levelIdc}.${constraintStr}`;
  }
  return FALLBACK_HEVC_CODEC;
}

/** 10 字节紧凑二进制触控帧：[0x01, action(u8), pointerId(u32BE), x(u16BE), y(u16BE)] */
export function encodeTouchBinary(
  action: number,
  pointerId: number,
  x: number,
  y: number,
): ArrayBuffer {
  const buf = new ArrayBuffer(10);
  const view = new DataView(buf);
  view.setUint8(0, CTRL_BIN_TOUCH);
  view.setUint8(1, action & 0xff);
  view.setUint32(2, pointerId >>> 0, false);
  view.setUint16(6, Math.max(0, Math.min(0xffff, Math.round(x))), false);
  view.setUint16(8, Math.max(0, Math.min(0xffff, Math.round(y))), false);
  return buf;
}

/** 9 字节紧凑二进制滚轮帧：[0x02, x(u16BE), y(u16BE), hscroll(i16BE*256), vscroll(i16BE*256)] */
export function encodeScrollBinary(
  x: number,
  y: number,
  hscroll: number,
  vscroll: number,
): ArrayBuffer {
  const buf = new ArrayBuffer(9);
  const view = new DataView(buf);
  view.setUint8(0, CTRL_BIN_SCROLL);
  view.setUint16(1, Math.max(0, Math.min(0xffff, Math.round(x))), false);
  view.setUint16(3, Math.max(0, Math.min(0xffff, Math.round(y))), false);
  const clampI16 = (v: number) => Math.max(-32768, Math.min(32767, Math.round(v * 256)));
  view.setInt16(5, clampI16(hscroll), false);
  view.setInt16(7, clampI16(vscroll), false);
  return buf;
}

let cachedHevcSupportPromise: Promise<boolean> | null = null;

/**
 * 探测当前浏览器 WebCodecs VideoDecoder 是否支持 H.265 (HEVC) Annex-B 解码；结果在会话内缓存。
 */
export function detectHevcDecoderSupport(): Promise<boolean> {
  if (cachedHevcSupportPromise) {
    return cachedHevcSupportPromise;
  }
  cachedHevcSupportPromise = (async () => {
    if (
      typeof VideoDecoder === "undefined" ||
      typeof VideoDecoder.isConfigSupported !== "function"
    ) {
      return false;
    }
    const candidates: Array<Record<string, unknown>> = [
      {
        codec: FALLBACK_HEVC_CODEC,
        hevc: { format: "annexb" },
        hardwareAcceleration: "prefer-hardware",
        optimizeForLatency: true,
      },
      {
        codec: FALLBACK_HEVC_CODEC,
        hevc: { format: "annexb" },
        optimizeForLatency: true,
      },
      {
        codec: FALLBACK_HEVC_CODEC,
        optimizeForLatency: true,
      },
    ];
    for (const cfg of candidates) {
      try {
        const res = await VideoDecoder.isConfigSupported(cfg as unknown as VideoDecoderConfig);
        if (res.supported) {
          return true;
        }
      } catch {
        // 尝试下一候选配置
      }
    }
    return false;
  })();
  return cachedHevcSupportPromise;
}
