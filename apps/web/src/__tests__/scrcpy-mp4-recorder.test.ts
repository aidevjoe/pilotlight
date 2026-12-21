// @vitest-environment jsdom
import "../test-setup.js";
import {
  decodeReplayClip,
  encodeReplayClip,
  REPLAY_CLIP_FRAME_CONFIG,
  REPLAY_CLIP_FRAME_DELTA,
  REPLAY_CLIP_FRAME_KEY,
} from "@pilot/contracts";
import { describe, expect, it } from "vitest";
import {
  annexBToLengthPrefixed,
  buildAvcDecoderDescription,
  muxReplayClipToMp4,
  ScrcpyMp4Recorder,
  splitAnnexBNals,
} from "../lib/scrcpy-mp4-recorder.js";

describe("ScrcpyMp4Recorder and Annex-B muxing", () => {
  const spsPps = Uint8Array.from([
    0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x20, 0xac, 0xd9, 0x00, 0x00, 0x00, 0x01, 0x68, 0xee,
    0x3c, 0x80,
  ]);
  const idrFrame = Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x21, 0xa0]);
  const deltaFrame = Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x41, 0x9a, 0x22, 0x11]);

  it("splits Annex-B NALs, builds avcC description, and converts frames to length-prefixed AVCC", () => {
    const nals = splitAnnexBNals(spsPps);
    expect(nals).toHaveLength(2);
    expect(nals[0]?.[0]).toBe(0x67);
    expect(nals[1]?.[0]).toBe(0x68);

    const avcc = buildAvcDecoderDescription(spsPps);
    expect(avcc).toBeDefined();
    expect(avcc?.[0]).toBe(1);
    expect(avcc?.[1]).toBe(0x64);

    const converted = annexBToLengthPrefixed(idrFrame, "h264");
    const view = new DataView(converted.buffer, converted.byteOffset, converted.byteLength);
    expect(view.getUint32(0, false)).toBe(5);
    expect(converted[4]).toBe(0x65);
  });

  it("muxes H.264 stream (with optional Opus audio) and .plclip into valid MP4 blobs", async () => {
    const recorder = new ScrcpyMp4Recorder({ includeAudio: true });
    // Delta before first keyframe is safely ignored
    recorder.addVideoFrame({
      codec: "h264",
      width: 720,
      height: 1600,
      frameType: 2,
      tsMs: 1000,
      payload: deltaFrame,
    });
    expect(recorder.framesWritten).toBe(0);

    recorder.addVideoFrame({
      codec: "h264",
      width: 720,
      height: 1600,
      frameType: 0,
      tsMs: 1000,
      payload: spsPps,
    });
    recorder.addVideoFrame({
      codec: "h264",
      width: 720,
      height: 1600,
      frameType: 1,
      tsMs: 1000,
      payload: idrFrame,
    });
    recorder.addAudioFrame(false, 1020, Uint8Array.from([0xfc, 0xff, 0xfe, 0x11, 0x22]));
    recorder.addVideoFrame({
      codec: "h264",
      width: 720,
      height: 1600,
      frameType: 2,
      tsMs: 1033,
      payload: deltaFrame,
    });

    const blob = recorder.finish();
    expect(blob).not.toBeNull();
    if (!blob) return;
    expect(blob.type).toBe("video/mp4");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    // Standard ISO BMFF starts with 'ftyp' box at bytes 4..7
    const boxType = String.fromCharCode(bytes[4] ?? 0, bytes[5] ?? 0, bytes[6] ?? 0, bytes[7] ?? 0);
    expect(boxType).toBe("ftyp");

    // Also verify FailureReplayCard .plclip -> MP4 helper
    const clipBytes = encodeReplayClip({
      codec: "h264",
      width: 720,
      height: 1600,
      startTsMs: 5000,
      endTsMs: 5066,
      frames: [
        { frameType: REPLAY_CLIP_FRAME_CONFIG, offsetMs: 0, payload: spsPps },
        { frameType: REPLAY_CLIP_FRAME_KEY, offsetMs: 0, payload: idrFrame },
        { frameType: REPLAY_CLIP_FRAME_DELTA, offsetMs: 33, payload: deltaFrame },
      ],
    });
    const decoded = decodeReplayClip(clipBytes);
    expect(decoded).not.toBeNull();
    if (!decoded) return;
    const mp4 = muxReplayClipToMp4(decoded);
    expect(mp4).not.toBeNull();
    expect(mp4?.size).toBeGreaterThan(100);
  });

  it("stops appending frames on mid-recording rotation/format change and still emits a valid MP4", async () => {
    let formatChanges = 0;
    const recorder = new ScrcpyMp4Recorder({
      includeAudio: false,
      onFormatChange: () => {
        formatChanges += 1;
      },
    });
    recorder.addVideoFrame({
      codec: "h264",
      width: 720,
      height: 1600,
      frameType: 0,
      tsMs: 1000,
      payload: spsPps,
    });
    recorder.addVideoFrame({
      codec: "h264",
      width: 720,
      height: 1600,
      frameType: 1,
      tsMs: 1000,
      payload: idrFrame,
    });
    expect(recorder.framesWritten).toBe(1);
    expect(recorder.hasFormatChanged).toBe(false);

    // Mid-recording rotation changes dimensions from 720x1600 to 1600x720
    recorder.addVideoFrame({
      codec: "h264",
      width: 1600,
      height: 720,
      frameType: 1,
      tsMs: 1033,
      payload: idrFrame,
    });
    recorder.addVideoFrame({
      codec: "h264",
      width: 1600,
      height: 720,
      frameType: 2,
      tsMs: 1066,
      payload: deltaFrame,
    });

    expect(formatChanges).toBe(1);
    expect(recorder.hasFormatChanged).toBe(true);
    expect(recorder.framesWritten).toBe(1);

    const blob = recorder.finish();
    expect(blob).not.toBeNull();
    if (!blob) return;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const boxType = String.fromCharCode(bytes[4] ?? 0, bytes[5] ?? 0, bytes[6] ?? 0, bytes[7] ?? 0);
    expect(boxType).toBe("ftyp");
  });
});
