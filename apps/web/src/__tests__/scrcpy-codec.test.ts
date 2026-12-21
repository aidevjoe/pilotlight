import { describe, expect, it } from "vitest";
import {
  CTRL_BIN_SCROLL,
  CTRL_BIN_TOUCH,
  encodeScrollBinary,
  encodeTouchBinary,
  extractAvcCodecFromConfig,
  extractHevcCodecFromConfig,
  FALLBACK_AVC_CODEC,
  FALLBACK_HEVC_CODEC,
} from "../lib/scrcpy-codec.js";

describe("scrcpy-codec SPS parsing and binary control encoding", () => {
  it("extracts AVC codec from 3-byte and 4-byte Annex-B SPS including SEI prefix", () => {
    const sps4 = Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x2a]);
    expect(extractAvcCodecFromConfig(sps4)).toBe("avc1.64002a");

    const sps3 = Uint8Array.from([0x00, 0x00, 0x01, 0x67, 0x42, 0xe0, 0x1f]);
    expect(extractAvcCodecFromConfig(sps3)).toBe("avc1.42e01f");

    // AUD + SEI before SPS near end of buffer
    const withPrefix = Uint8Array.from([
      0x00, 0x00, 0x00, 0x01, 0x06, 0x05, 0x01, 0xaa, 0x00, 0x00, 0x00, 0x01, 0x67, 0x4d, 0x40,
      0x28,
    ]);
    expect(extractAvcCodecFromConfig(withPrefix)).toBe("avc1.4d4028");

    // Falls back on short or non-SPS payload
    expect(extractAvcCodecFromConfig(Uint8Array.from([0x00, 0x00, 0x01, 0x68]))).toBe(
      FALLBACK_AVC_CODEC,
    );
  });

  it("extracts HEVC codec with EPB stripping and stops at next NAL start code", () => {
    const hevcSps = Uint8Array.from([
      0x00, 0x00, 0x00, 0x01, 0x42, 0x01, 0x01, 0x01, 0x60, 0x00, 0x00, 0x03, 0x00, 0x90, 0x00,
      0x00, 0x03, 0x00, 0x00, 0x03, 0x00, 0x7b,
    ]);
    expect(extractHevcCodecFromConfig(hevcSps)).toBe("hev1.1.6.L123.90");

    // Truncated SPS followed immediately by PPS must NOT read PPS bytes as level_idc
    const truncatedThenPps = Uint8Array.from([
      0x00, 0x00, 0x00, 0x01, 0x42, 0x01, 0x01, 0x01, 0x60, 0x00, 0x00, 0x01, 0x44, 0x01, 0xc1,
      0x72, 0xb4, 0x62, 0x40,
    ]);
    expect(extractHevcCodecFromConfig(truncatedThenPps)).toBe(FALLBACK_HEVC_CODEC);
  });

  it("encodes compact binary touch and scroll packets with clamping", () => {
    const touch = new DataView(encodeTouchBinary(2, 42, 1079.6, -5));
    expect(touch.getUint8(0)).toBe(CTRL_BIN_TOUCH);
    expect(touch.getUint8(1)).toBe(2);
    expect(touch.getUint32(2, false)).toBe(42);
    expect(touch.getUint16(6, false)).toBe(1080);
    expect(touch.getUint16(8, false)).toBe(0);

    const scroll = new DataView(encodeScrollBinary(500, 900, -1.5, 2.25));
    expect(scroll.getUint8(0)).toBe(CTRL_BIN_SCROLL);
    expect(scroll.getUint16(1, false)).toBe(500);
    expect(scroll.getUint16(3, false)).toBe(900);
    expect(scroll.getInt16(5, false)).toBe(-384);
    expect(scroll.getInt16(7, false)).toBe(576);
  });
});
