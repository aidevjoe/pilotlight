// @vitest-environment jsdom
import "../test-setup.js";
import {
  decodeReplayClip,
  encodeReplayClip,
  REPLAY_CLIP_FRAME_CONFIG,
  REPLAY_CLIP_FRAME_DELTA,
  REPLAY_CLIP_FRAME_KEY,
} from "@pilot/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScrcpyClipPlayer } from "../lib/scrcpy-clip-player.js";

class MockEncodedVideoChunk {
  readonly type: "key" | "delta";
  readonly timestamp: number;
  readonly data: Uint8Array;
  constructor(init: { type: "key" | "delta"; timestamp: number; data: Uint8Array }) {
    this.type = init.type;
    this.timestamp = init.timestamp;
    this.data = new Uint8Array(init.data);
  }
}

class MockVideoDecoder {
  static instances: MockVideoDecoder[] = [];
  state: "unconfigured" | "configured" | "closed" = "unconfigured";
  readonly decoded: MockEncodedVideoChunk[] = [];
  readonly output: (frame: {
    displayWidth: number;
    displayHeight: number;
    timestamp: number;
    close: () => void;
  }) => void;

  constructor(init: { output: MockVideoDecoder["output"]; error: (err: Error) => void }) {
    this.output = init.output;
    MockVideoDecoder.instances.push(this);
  }

  configure(): void {
    this.state = "configured";
  }

  decode(chunk: MockEncodedVideoChunk): void {
    this.decoded.push(chunk);
    this.output({
      displayWidth: 720,
      displayHeight: 1600,
      timestamp: chunk.timestamp,
      close: () => {},
    });
  }

  close(): void {
    this.state = "closed";
  }
}

describe("ScrcpyClipPlayer", () => {
  const origDecoder = globalThis.VideoDecoder;
  const origChunk = globalThis.EncodedVideoChunk;

  beforeEach(() => {
    MockVideoDecoder.instances = [];
    (globalThis as unknown as { VideoDecoder: unknown }).VideoDecoder = MockVideoDecoder;
    (globalThis as unknown as { EncodedVideoChunk: unknown }).EncodedVideoChunk =
      MockEncodedVideoChunk;
  });

  afterEach(() => {
    (globalThis as unknown as { VideoDecoder: unknown }).VideoDecoder = origDecoder;
    (globalThis as unknown as { EncodedVideoChunk: unknown }).EncodedVideoChunk = origChunk;
    vi.restoreAllMocks();
  });

  it("indexes GOP frames, seeks back to nearest keyframe, and draws only the target frame", () => {
    const sps = Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x20]);
    const key = Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x65, 0x01]);
    const d1 = Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x41, 0x02]);
    const d2 = Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x41, 0x03]);

    const bytes = encodeReplayClip({
      codec: "h264",
      width: 720,
      height: 1600,
      startTsMs: 10_000,
      endTsMs: 11_000,
      frames: [
        { frameType: REPLAY_CLIP_FRAME_CONFIG, offsetMs: 0, payload: sps },
        { frameType: REPLAY_CLIP_FRAME_KEY, offsetMs: 0, payload: key },
        { frameType: REPLAY_CLIP_FRAME_DELTA, offsetMs: 500, payload: d1 },
        { frameType: REPLAY_CLIP_FRAME_DELTA, offsetMs: 1000, payload: d2 },
      ],
    });
    const decoded = decodeReplayClip(bytes);
    expect(decoded).not.toBeNull();
    if (!decoded) return;

    const drawCalls: number[] = [];
    const canvas = document.createElement("canvas");
    vi.spyOn(canvas, "getContext").mockReturnValue({
      drawImage: (frame: { timestamp: number }) => {
        drawCalls.push(frame.timestamp);
      },
    } as unknown as CanvasRenderingContext2D);

    const timeUpdates: Array<[number, number]> = [];
    const player = new ScrcpyClipPlayer(decoded, canvas, {
      onTimeUpdate: (ms, idx) => timeUpdates.push([ms, idx]),
    });
    expect(player.frameCount).toBe(3);

    // Seeking to the 3rd frame decodes GOP frames 0..2 but draws only timestamp 2000
    player.seekTo(1000);
    expect(MockVideoDecoder.instances).toHaveLength(1);
    expect(MockVideoDecoder.instances[0]?.decoded.map((c) => c.timestamp)).toEqual([0, 1000, 2000]);
    expect(drawCalls).toEqual([2000]);

    // Stepping backward rewinds to keyframe and draws only frame 1 (timestamp 1000)
    player.stepFrame(-1);
    expect(player.frameIndex).toBe(1);
    expect(drawCalls).toEqual([2000, 1000]);
    expect(timeUpdates.at(-1)).toEqual([500, 1]);

    player.dispose();
    expect(MockVideoDecoder.instances.at(-1)?.state).toBe("closed");
  });
});
