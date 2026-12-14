import { describe, expect, it } from "vitest";
import {
  DEFAULT_SCRCPY_POLICY,
  detectScrcpyQualityPreset,
  extractDeviceScrcpyOverride,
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
});
