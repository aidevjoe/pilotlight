// @vitest-environment jsdom
import "../test-setup.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FRAME_CONFIG, FRAME_KEY } from "../lib/scrcpy-codec.js";
import { ScrcpyDecodeSession, type ScrcpyEngineOutEvent } from "../lib/scrcpy-engine.js";

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.CONNECTING;
  binaryType = "blob";
  sent: Array<string | ArrayBuffer> = [];
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(readonly url: string) {
    MockWebSocket.instances.push(this);
  }

  send(data: string | ArrayBuffer): void {
    this.sent.push(data);
  }

  close(code = 1000): void {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code } as CloseEvent);
  }

  emitOpen(): void {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.(new Event("open"));
  }

  emitText(payload: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  emitBinary(bytes: Uint8Array): void {
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    this.onmessage?.({ data: ab } as MessageEvent);
  }

  emitClose(code: number): void {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code } as CloseEvent);
  }
}

class MockEncodedVideoChunk {
  constructor(readonly init: { type: "key" | "delta"; timestamp: number; data: Uint8Array }) {}
}

class MockVideoDecoder {
  static instances: MockVideoDecoder[] = [];
  state: "unconfigured" | "configured" | "closed" = "unconfigured";
  decodeQueueSize = 0;
  configuredWith: Array<Record<string, unknown>> = [];
  decodedChunks: MockEncodedVideoChunk[] = [];
  closed = false;

  constructor(
    readonly init: {
      output: (frame: VideoFrame) => void;
      error: (err: DOMException) => void;
    },
  ) {
    MockVideoDecoder.instances.push(this);
  }

  configure(cfg: Record<string, unknown>): void {
    this.configuredWith.push(cfg);
    this.state = "configured";
  }

  decode(chunk: MockEncodedVideoChunk): void {
    this.decodedChunks.push(chunk);
  }

  close(): void {
    this.closed = true;
    this.state = "closed";
  }

  triggerOutput(displayWidth = 960, displayHeight = 2133, timestamp = 0): { closed: boolean } {
    const handle = { closed: false };
    const fakeFrame = {
      displayWidth,
      displayHeight,
      timestamp,
      close: () => {
        handle.closed = true;
      },
    } as unknown as VideoFrame;
    this.init.output(fakeFrame);
    return handle;
  }

  triggerError(message: string): void {
    this.state = "closed";
    this.init.error(new DOMException(message, "NotSupportedError"));
  }
}

function createFakeCanvas() {
  const drawCalls: Array<{ w: number; h: number }> = [];
  const canvas = {
    width: 360,
    height: 760,
    getContext: () => ({
      drawImage: (frame: { displayWidth: number; displayHeight: number }) => {
        drawCalls.push({ w: frame.displayWidth, h: frame.displayHeight });
      },
    }),
  } as unknown as HTMLCanvasElement;
  return { canvas, drawCalls };
}

describe("ScrcpyDecodeSession unified engine", () => {
  const origWebSocket = globalThis.WebSocket;
  const origVideoDecoder = globalThis.VideoDecoder;
  const origEncodedVideoChunk = globalThis.EncodedVideoChunk;

  beforeEach(() => {
    vi.useFakeTimers();
    MockWebSocket.instances = [];
    MockVideoDecoder.instances = [];
    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
    globalThis.VideoDecoder = MockVideoDecoder as unknown as typeof VideoDecoder;
    globalThis.EncodedVideoChunk = MockEncodedVideoChunk as unknown as typeof EncodedVideoChunk;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    globalThis.WebSocket = origWebSocket;
    globalThis.VideoDecoder = origVideoDecoder;
    globalThis.EncodedVideoChunk = origEncodedVideoChunk;
  });

  it("reuses decoder on identical SPS config, resizes canvas only on drawImage, and counts rendered FPS", () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});

    const { canvas, drawCalls } = createFakeCanvas();
    const events: ScrcpyEngineOutEvent[] = [];
    const session = new ScrcpyDecodeSession("ws://127.0.0.1/ws/scrcpy/dev1", canvas, (e) =>
      events.push(e),
    );
    session.start();

    const ws = MockWebSocket.instances[0];
    expect(ws).toBeDefined();
    ws?.emitOpen();

    // hello updates logical size without mutating canvas pixel dimensions (prevents blank flash)
    ws?.emitText({ type: "hello", width: 960, height: 2133, codec: "h264" });
    expect(canvas.width).toBe(360);
    expect(canvas.height).toBe(760);

    const sps = Uint8Array.from([FRAME_CONFIG, 0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x20]);
    const key = Uint8Array.from([FRAME_KEY, 0x00, 0x00, 0x00, 0x01, 0x65, 0x88]);
    ws?.emitBinary(sps);
    ws?.emitBinary(key);
    expect(MockVideoDecoder.instances).toHaveLength(1);

    // Repeating the identical SPS must NOT close/recreate VideoDecoder
    ws?.emitBinary(sps);
    expect(MockVideoDecoder.instances).toHaveLength(1);
    expect(MockVideoDecoder.instances[0]?.closed).toBe(false);

    // Three decoded frames before a single rAF -> render queue keeps 2, oldest is closed/dropped
    const f1 = MockVideoDecoder.instances[0]?.triggerOutput(960, 2133, 1000);
    const f2 = MockVideoDecoder.instances[0]?.triggerOutput(960, 2133, 2000);
    const f3 = MockVideoDecoder.instances[0]?.triggerOutput(960, 2133, 3000);
    expect(f1?.closed).toBe(true);
    expect(f2?.closed).toBe(false);
    expect(f3?.closed).toBe(false);

    // each rAF draws the oldest queued frame and schedules the next draw while frames remain
    rafQueue.shift()?.(16);
    expect(f2?.closed).toBe(true);
    expect(f3?.closed).toBe(false);
    expect(canvas.width).toBe(960);
    expect(canvas.height).toBe(2133);
    expect(drawCalls).toHaveLength(1);
    rafQueue.shift()?.(32);
    expect(f3?.closed).toBe(true);
    expect(drawCalls).toHaveLength(2);

    vi.advanceTimersByTime(1000);
    const fpsEvt = events.find((e) => e.type === "fps");
    const telEvt = events.find((e) => e.type === "telemetry");
    expect(fpsEvt).toEqual({ type: "fps", fps: 2 });
    expect(telEvt?.type === "telemetry" && telEvt.telemetry.decodedFps).toBe(3);
    expect(telEvt?.type === "telemetry" && telEvt.telemetry.droppedRender).toBe(1);

    session.stop();
  });

  it("falls back through hardwareAcceleration modes on async VideoDecoder error before H.264 fallback", () => {
    const { canvas } = createFakeCanvas();
    const events: ScrcpyEngineOutEvent[] = [];
    const session = new ScrcpyDecodeSession("ws://127.0.0.1/ws/scrcpy/dev2", canvas, (e) =>
      events.push(e),
    );
    session.start();

    const ws = MockWebSocket.instances[0];
    ws?.emitOpen();
    ws?.emitText({ type: "hello", width: 960, height: 2133, codec: "h265" });

    const hevcConfig = Uint8Array.from([
      FRAME_CONFIG,
      0x00,
      0x00,
      0x00,
      0x01,
      0x42,
      0x01,
      0x01,
      0x01,
      0x60,
      0x00,
      0x00,
      0x03,
      0x00,
      0x90,
      0x00,
      0x00,
      0x03,
      0x00,
      0x00,
      0x03,
      0x00,
      0x5d,
    ]);
    const key = Uint8Array.from([FRAME_KEY, 0x00, 0x00, 0x00, 0x01, 0x26, 0x01]);
    ws?.emitBinary(hevcConfig);
    ws?.emitBinary(key);

    // 1st attempt: prefer-hardware -> fails asynchronously -> falls back to no-preference
    expect(MockVideoDecoder.instances[0]?.configuredWith[0]?.hardwareAcceleration).toBe(
      "prefer-hardware",
    );
    MockVideoDecoder.instances[0]?.triggerError("hw decoder exhausted");
    ws?.emitBinary(key);
    expect(MockVideoDecoder.instances[1]?.configuredWith[0]?.hardwareAcceleration).toBe(
      "no-preference",
    );

    // 2nd attempt fails -> falls back to prefer-software
    MockVideoDecoder.instances[1]?.triggerError("default decoder unsupported");
    ws?.emitBinary(key);
    expect(MockVideoDecoder.instances[2]?.configuredWith[0]?.hardwareAcceleration).toBe(
      "prefer-software",
    );

    // 3rd attempt (all HEVC modes exhausted) -> requests fallback_h264 from server
    MockVideoDecoder.instances[2]?.triggerError("software hevc unsupported");
    expect(ws?.sent.some((s) => typeof s === "string" && s.includes("fallback_h264"))).toBe(true);
    expect(events.some((e) => e.type === "status" && e.detailCode === "hevc_fallback_decode")).toBe(
      true,
    );

    session.stop();
  });

  it("separates control_error from stream status, silences IME acks, and stops retrying on close code 4003", () => {
    const { canvas } = createFakeCanvas();
    const events: ScrcpyEngineOutEvent[] = [];
    const session = new ScrcpyDecodeSession("ws://127.0.0.1/ws/scrcpy/dev3", canvas, (e) =>
      events.push(e),
    );
    session.start();

    const ws = MockWebSocket.instances[0];
    ws?.emitOpen();
    ws?.emitText({ type: "stream_ready" });
    ws?.emitText({ type: "control_error", message: "Clipboard too large" });
    ws?.emitText({ type: "clipboard_sent", sequence: "1", source: "clipboard" });
    ws?.emitText({ type: "ack_clipboard", sequence: "1", source: "ime" });
    ws?.emitText({ type: "ack_clipboard", sequence: "2" });

    // control_error emits dedicated control_error event without flipping stream status to error
    expect(events.some((e) => e.type === "control_error")).toBe(true);
    expect(events.some((e) => e.type === "status" && e.status === "error")).toBe(false);

    // Only ack_clipboard produces clipboard_ack (not clipboard_sent), preserving source
    const acks = events.filter((e) => e.type === "clipboard_ack");
    expect(acks).toEqual([
      { type: "clipboard_ack", source: "ime" },
      { type: "clipboard_ack", source: "clipboard" },
    ]);

    // Policy-disabled close code 4003 must NOT schedule reconnect timers
    ws?.emitClose(4003);
    vi.advanceTimersByTime(15_000);
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(events.some((e) => e.type === "status" && e.detailCode === "policy_off")).toBe(true);

    session.stop();
  });

  it("stops retrying and emits virtual_display_unsupported on stream_error and close code 4004", () => {
    const { canvas } = createFakeCanvas();
    const events: ScrcpyEngineOutEvent[] = [];
    const session = new ScrcpyDecodeSession("ws://127.0.0.1/ws/scrcpy/dev4", canvas, (e) =>
      events.push(e),
    );
    session.start();

    const ws = MockWebSocket.instances[0];
    ws?.emitOpen();
    ws?.emitText({
      type: "stream_error",
      code: "virtual_display_unsupported",
      message: "Virtual display unsupported on this ROM",
    });

    expect(
      events.some(
        (e) =>
          e.type === "status" &&
          e.status === "error" &&
          e.detailCode === "virtual_display_unsupported",
      ),
    ).toBe(true);

    ws?.emitClose(4004);
    vi.advanceTimersByTime(15_000);
    expect(MockWebSocket.instances).toHaveLength(1);

    session.stop();
  });

  it("throttles drawImage cadence when maxRenderFps is set and lifts cap immediately when cleared", () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});

    const { canvas, drawCalls } = createFakeCanvas();
    const events: ScrcpyEngineOutEvent[] = [];
    const session = new ScrcpyDecodeSession("ws://127.0.0.1/ws/scrcpy/dev5", canvas, (e) =>
      events.push(e),
    );
    session.setMaxRenderFps(10); // 100ms minimum draw interval
    session.start();

    const ws = MockWebSocket.instances[0];
    ws?.emitOpen();
    ws?.emitText({ type: "hello", width: 720, height: 1600, codec: "h264" });
    ws?.emitBinary(Uint8Array.from([FRAME_CONFIG, 0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x20]));
    ws?.emitBinary(Uint8Array.from([FRAME_KEY, 0x00, 0x00, 0x00, 0x01, 0x65, 0x88]));

    const dec = MockVideoDecoder.instances[0];
    // First frame renders immediately without throttle delay
    const f1 = dec?.triggerOutput(720, 1600, 1000);
    expect(rafQueue).toHaveLength(1);
    rafQueue.shift()?.(0);
    expect(f1?.closed).toBe(true);
    expect(drawCalls).toHaveLength(1);

    // Burst of frames inside the 100ms throttle window keeps only the newest frame and defers draw
    const f2 = dec?.triggerOutput(720, 1600, 2000);
    const f3 = dec?.triggerOutput(720, 1600, 3000);
    expect(f2?.closed).toBe(true);
    expect(f3?.closed).toBe(false);
    expect(rafQueue).toHaveLength(0);
    expect(drawCalls).toHaveLength(1);

    // Clearing the cap immediately schedules draw for the pending frame
    session.setMaxRenderFps(null);
    expect(rafQueue).toHaveLength(1);
    rafQueue.shift()?.(16);
    expect(f3?.closed).toBe(true);
    expect(drawCalls).toHaveLength(2);

    session.stop();
  });
});
