import { describe, expect, it } from "vitest";
import {
  DEFAULT_SCRCPY_POLICY,
  decodeReplayClip,
  detectScrcpyQualityPreset,
  encodeReplayClip,
  extractDeviceScrcpyCapabilities,
  extractDeviceScrcpyOverride,
  isVirtualDisplayHiddenForDevice,
  MIN_VIRTUAL_DISPLAY_ANDROID_SDK,
  normalizeScrcpyNewDisplay,
  parseReplayClipHeader,
  REPLAY_CLIP_FRAME_CONFIG,
  REPLAY_CLIP_FRAME_DELTA,
  REPLAY_CLIP_FRAME_KEY,
  resolveDeviceScrcpyParams,
  SCRCPY_QUALITY_PRESETS,
} from "../src/index.js";

describe("@pilot/contracts scrcpy presets and per-device overrides", () => {
  it("detects built-in presets including tablet and uhd", () => {
    expect(detectScrcpyQualityPreset(SCRCPY_QUALITY_PRESETS.smooth)).toBe("smooth");
    expect(detectScrcpyQualityPreset(SCRCPY_QUALITY_PRESETS.balanced)).toBe("balanced");
    expect(detectScrcpyQualityPreset(SCRCPY_QUALITY_PRESETS.sharp)).toBe("sharp");
    expect(detectScrcpyQualityPreset(SCRCPY_QUALITY_PRESETS.ultra)).toBe("ultra");
    expect(detectScrcpyQualityPreset(SCRCPY_QUALITY_PRESETS.tablet)).toBe("tablet");
    expect(detectScrcpyQualityPreset(SCRCPY_QUALITY_PRESETS.uhd)).toBe("uhd");
    expect(
      detectScrcpyQualityPreset({
        maxSize: 1440,
        maxFps: 45,
        videoBitRate: 5_000_000,
        iFrameInterval: 2,
      }),
    ).toBe("custom");
  });

  it("extracts and clamps valid per-device scrcpy metadata", () => {
    expect(extractDeviceScrcpyOverride(undefined)).toBeNull();
    expect(extractDeviceScrcpyOverride({})).toBeNull();
    expect(extractDeviceScrcpyOverride({ scrcpy: {} })).toBeNull();

    expect(
      extractDeviceScrcpyOverride({
        scrcpy: {
          preset: "tablet",
          maxSize: 1600,
          maxFps: 30,
          videoBitRate: 6_000_000,
          iFrameInterval: 2,
          videoCodec: "h265",
        },
      }),
    ).toEqual({
      preset: "tablet",
      maxSize: 1600,
      maxFps: 30,
      videoBitRate: 6_000_000,
      iFrameInterval: 2,
      videoCodec: "h265",
    });

    expect(
      extractDeviceScrcpyOverride({
        scrcpy: {
          preset: "invalid-preset",
          maxSize: 99999,
          videoCodec: "vp9",
        },
      }),
    ).toEqual({ maxSize: 4096 });
  });

  it("merges per-device overrides onto global policy with preset expansion", () => {
    const fallback = resolveDeviceScrcpyParams(DEFAULT_SCRCPY_POLICY, null);
    expect(fallback).toEqual({
      maxSize: DEFAULT_SCRCPY_POLICY.maxSize,
      maxFps: DEFAULT_SCRCPY_POLICY.maxFps,
      videoBitRate: DEFAULT_SCRCPY_POLICY.videoBitRate,
      iFrameInterval: DEFAULT_SCRCPY_POLICY.iFrameInterval,
      videoCodec: "auto",
    });

    const tabletOnly = resolveDeviceScrcpyParams(DEFAULT_SCRCPY_POLICY, {
      preset: "tablet",
    });
    expect(tabletOnly).toEqual({
      ...SCRCPY_QUALITY_PRESETS.tablet,
      videoCodec: "auto",
    });

    const customFps = resolveDeviceScrcpyParams(DEFAULT_SCRCPY_POLICY, {
      preset: "tablet",
      maxFps: 60,
      videoCodec: "h265",
    });
    expect(customFps).toEqual({
      maxSize: 1600,
      maxFps: 60,
      videoBitRate: 6_000_000,
      iFrameInterval: 2,
      videoCodec: "h265",
    });
  });

  it("encodes, parses header, and decodes .plclip binary replay clips accurately", () => {
    const cfg = Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x20]);
    const key = Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x01]);
    const delta = Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x41, 0x9a]);

    const encoded = encodeReplayClip({
      codec: "h265",
      width: 1080,
      height: 2400,
      startTsMs: 1_700_000_000_000,
      endTsMs: 1_700_000_005_250,
      frames: [
        { frameType: REPLAY_CLIP_FRAME_CONFIG, offsetMs: 0, payload: cfg },
        { frameType: REPLAY_CLIP_FRAME_KEY, offsetMs: 0, payload: key },
        { frameType: REPLAY_CLIP_FRAME_DELTA, offsetMs: 5_250, payload: delta },
      ],
    });

    const header = parseReplayClipHeader(encoded.subarray(0, 30));
    expect(header).toEqual({
      codec: "h265",
      width: 1080,
      height: 2400,
      startTsMs: 1_700_000_000_000,
      endTsMs: 1_700_000_005_250,
      durationMs: 5_250,
      frameCount: 3,
      sizeBytes: 30,
    });

    const decoded = decodeReplayClip(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded?.meta.sizeBytes).toBe(encoded.byteLength);
    expect(decoded?.frames).toHaveLength(3);
    expect(Array.from(decoded?.frames[0]?.payload ?? [])).toEqual(Array.from(cfg));
    expect(decoded?.frames[2]?.offsetMs).toBe(5_250);
    expect(Array.from(decoded?.frames[2]?.payload ?? [])).toEqual(Array.from(delta));

    // Rejects invalid magic and truncated payload
    expect(parseReplayClipHeader(new Uint8Array(10))).toBeNull();
    expect(decodeReplayClip(encoded.subarray(0, encoded.byteLength - 2))).toBeNull();
  });

  it("validates and propagates per-device virtual display (newDisplay) specs", () => {
    expect(normalizeScrcpyNewDisplay("1080x1920/320")).toBe("1080x1920/320");
    expect(normalizeScrcpyNewDisplay("  AUTO ")).toBe("auto");
    expect(normalizeScrcpyNewDisplay("1920x1080")).toBe("1920x1080");
    expect(normalizeScrcpyNewDisplay("100x100/320")).toBeUndefined();
    expect(normalizeScrcpyNewDisplay("1080x1920/999")).toBeUndefined();
    expect(normalizeScrcpyNewDisplay("bad;rm -rf /")).toBeUndefined();

    const extracted = extractDeviceScrcpyOverride({
      scrcpy: { newDisplay: "1080x1920/320" },
    });
    expect(extracted).toEqual({ newDisplay: "1080x1920/320" });

    const resolved = resolveDeviceScrcpyParams(DEFAULT_SCRCPY_POLICY, extracted);
    expect(resolved.newDisplay).toBe("1080x1920/320");
  });

  it("evaluates virtual display hiding with zero false positives", () => {
    expect(MIN_VIRTUAL_DISPLAY_ANDROID_SDK).toBe(29);

    // Unknown or missing metadata must fail open (not hidden)
    expect(extractDeviceScrcpyCapabilities(null)).toBeNull();
    expect(isVirtualDisplayHiddenForDevice(null)).toBe(false);
    expect(isVirtualDisplayHiddenForDevice({})).toBe(false);

    // Android 9 (SDK 28) is below scrcpy new_display OS floor -> hidden
    expect(isVirtualDisplayHiddenForDevice({ scrcpyCapabilities: { androidSdk: 28 } })).toBe(true);

    // Android 10 / 11 (SDK 29 / 30) without explicit probe failure must NOT be hidden
    expect(isVirtualDisplayHiddenForDevice({ scrcpyCapabilities: { androidSdk: 29 } })).toBe(false);
    expect(isVirtualDisplayHiddenForDevice({ scrcpyCapabilities: { androidSdk: 30 } })).toBe(false);
    expect(
      isVirtualDisplayHiddenForDevice({
        scrcpyCapabilities: { androidSdk: 30, virtualDisplaySupported: true },
      }),
    ).toBe(false);

    // Confirmed unsupported by runtime probe -> hidden
    expect(
      extractDeviceScrcpyCapabilities({
        scrcpyCapabilities: {
          androidSdk: 30,
          virtualDisplaySupported: false,
        },
      }),
    ).toEqual({
      androidSdk: 30,
      virtualDisplaySupported: false,
    });
    expect(
      isVirtualDisplayHiddenForDevice({
        scrcpyCapabilities: { androidSdk: 30, virtualDisplaySupported: false },
      }),
    ).toBe(true);
  });
});
