// @vitest-environment jsdom
import "../test-setup.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computePinchPoints,
  mapDomKeyToAndroidKeycode,
  SCRCPY_ACTION_CANCEL,
  SCRCPY_ACTION_DOWN,
  SCRCPY_ACTION_MOVE,
  SCRCPY_ACTION_UP,
  ScrcpyWebCodecsPlayer,
} from "../lib/scrcpy-player.js";

describe("Scrcpy desktop keyboard, IME, and pinch-to-zoom controls", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("maps macOS Cmd editing shortcuts to Android Ctrl combos and leaves Cmd+V for paste", () => {
    expect(
      mapDomKeyToAndroidKeycode({
        key: "a",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toEqual({ keycode: 29, metastate: 0x1000 });

    expect(
      mapDomKeyToAndroidKeycode({
        key: "z",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: true,
      }),
    ).toEqual({ keycode: 54, metastate: 0x1001 });

    // Cmd+V returns null so native paste event handles clipboard sync
    expect(
      mapDomKeyToAndroidKeycode({
        key: "v",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBeNull();

    // Unmapped shifted punctuation returns null so IME proxy input pastes it accurately
    expect(
      mapDomKeyToAndroidKeycode({
        key: "@",
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: true,
      }),
    ).toBeNull();
  });

  it("clamps pinch touch points symmetrically within screen bounds", () => {
    const center = computePinchPoints(800, 500, 120, 1600, 1000);
    expect(center).toEqual({ x1: 680, y1: 500, x2: 920, y2: 500 });

    const edge = computePinchPoints(10, 5, 100, 1600, 1000);
    expect(edge.x1).toBeGreaterThanOrEqual(0);
    expect(edge.x2).toBeLessThan(1600);
    expect(edge.x2 - edge.x1).toBe(200);
  });

  it("forwards IME composition, unmapped symbols, and ctrl+wheel pinch gestures", () => {
    vi.useFakeTimers();
    const canvas = document.createElement("canvas");
    const imeInput = document.createElement("input");
    document.body.appendChild(canvas);
    document.body.appendChild(imeInput);

    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 800,
      height: 500,
      right: 800,
      bottom: 500,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const player = new ScrcpyWebCodecsPlayer("android:test-pad", canvas, {
      onStatus: vi.fn(),
      onSize: vi.fn(),
      onClipboard: vi.fn(),
      onFps: vi.fn(),
    });
    // Set decoded frame dimensions
    (player as unknown as { width: number; height: number }).width = 1600;
    (player as unknown as { width: number; height: number }).height = 1000;

    const clipboardSpy = vi.spyOn(player, "sendClipboard").mockImplementation(() => {});
    const touchSpy = vi
      .spyOn(
        player as unknown as {
          sendTouchPoint: (a: number, x: number, y: number, id?: number) => void;
        },
        "sendTouchPoint",
      )
      .mockImplementation(() => {});

    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const unbind = player.bindCanvasEvents(canvas, { keyTarget: imeInput });

    // 1. IME composition commits UTF-8 text once with source="ime" and ignores empty follow-up input
    const utf8Sample = "\u4f60\u597dtablet";
    imeInput.dispatchEvent(new CompositionEvent("compositionstart"));
    imeInput.value = utf8Sample;
    imeInput.dispatchEvent(new CompositionEvent("compositionend", { data: utf8Sample }));
    imeInput.dispatchEvent(new InputEvent("input", { data: utf8Sample }));
    expect(clipboardSpy).toHaveBeenCalledTimes(1);
    expect(clipboardSpy).toHaveBeenCalledWith(utf8Sample, true, "ime");
    expect(imeInput.value).toBe("");

    // 2. Direct symbol input via proxy input pastes cleanly with source="ime"
    imeInput.value = "@";
    imeInput.dispatchEvent(new InputEvent("input", { data: "@" }));
    expect(clipboardSpy).toHaveBeenCalledTimes(2);
    expect(clipboardSpy).toHaveBeenLastCalledWith("@", true, "ime");

    // 3. Ctrl + wheel triggers dual-finger pinch DOWN -> MOVE -> UP
    canvas.dispatchEvent(
      new WheelEvent("wheel", {
        clientX: 400,
        clientY: 250,
        deltaY: -40,
        ctrlKey: true,
        cancelable: true,
      }),
    );
    expect(touchSpy).toHaveBeenCalledTimes(2);
    expect(touchSpy.mock.calls[0]?.[0]).toBe(SCRCPY_ACTION_DOWN);
    expect(touchSpy.mock.calls[1]?.[0]).toBe(SCRCPY_ACTION_DOWN);
    const startSpread = Math.abs(
      (touchSpy.mock.calls[1]?.[1] ?? 0) - (touchSpy.mock.calls[0]?.[1] ?? 0),
    );

    while (rafQueue.length > 0) {
      rafQueue.shift()?.(16);
    }
    expect(touchSpy).toHaveBeenCalledTimes(4);
    expect(touchSpy.mock.calls[2]?.[0]).toBe(SCRCPY_ACTION_MOVE);
    expect(touchSpy.mock.calls[3]?.[0]).toBe(SCRCPY_ACTION_MOVE);
    const zoomedSpread = Math.abs(
      (touchSpy.mock.calls[3]?.[1] ?? 0) - (touchSpy.mock.calls[2]?.[1] ?? 0),
    );
    expect(zoomedSpread).toBeGreaterThan(startSpread);

    vi.advanceTimersByTime(220);
    expect(touchSpy).toHaveBeenCalledTimes(6);
    expect(touchSpy.mock.calls[4]?.[0]).toBe(SCRCPY_ACTION_UP);
    expect(touchSpy.mock.calls[5]?.[0]).toBe(SCRCPY_ACTION_UP);

    unbind();
    canvas.remove();
    imeInput.remove();
  });

  it("ignores letterbox pointerdown, clamps drag within width-1/height-1, and cancels active pointers on unbind", () => {
    const canvas = document.createElement("canvas");
    canvas.style.objectFit = "contain";
    document.body.appendChild(canvas);

    // Container is 400x400, media is 1000x2000 (aspect 0.5) -> rendered content is x in [100, 300], y in [0, 400]
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 400,
      height: 400,
      right: 400,
      bottom: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const player = new ScrcpyWebCodecsPlayer("android:test-letterbox", canvas, {
      onStatus: vi.fn(),
      onSize: vi.fn(),
      onClipboard: vi.fn(),
      onFps: vi.fn(),
    });
    (player as unknown as { width: number; height: number }).width = 1000;
    (player as unknown as { width: number; height: number }).height = 2000;

    const touchSpy = vi
      .spyOn(
        player as unknown as {
          sendTouchPoint: (a: number, x: number, y: number, id?: number) => void;
        },
        "sendTouchPoint",
      )
      .mockImplementation(() => {});

    const unbind = player.bindCanvasEvents(canvas);

    // Click in left letterbox area (clientX=30 < 100) must NOT send ACTION_DOWN
    canvas.dispatchEvent(
      new MouseEvent("pointerdown", {
        clientX: 30,
        clientY: 200,
        button: 0,
        cancelable: true,
      }) as unknown as PointerEvent,
    );
    expect(touchSpy).not.toHaveBeenCalled();

    // Click inside content right edge (clientX=300) clamps to width-1 (999) instead of 1000
    const downEvt = new MouseEvent("pointerdown", {
      clientX: 300,
      clientY: 400,
      button: 0,
      cancelable: true,
    });
    Object.defineProperty(downEvt, "pointerId", { value: 7 });
    canvas.dispatchEvent(downEvt as unknown as PointerEvent);
    expect(touchSpy).toHaveBeenCalledTimes(1);
    expect(touchSpy).toHaveBeenLastCalledWith(SCRCPY_ACTION_DOWN, 999, 1999, 7);

    // Unbinding while pointer is still pressed emits ACTION_CANCEL
    unbind();
    expect(touchSpy).toHaveBeenCalledTimes(2);
    expect(touchSpy).toHaveBeenLastCalledWith(SCRCPY_ACTION_CANCEL, 999, 1999, 7);

    canvas.remove();
  });

  it("tolerates subpixel edge offset for touch and sends initial edge-swipe moves immediately without waiting for rAF", () => {
    const canvas = document.createElement("canvas");
    canvas.style.objectFit = "fill";
    document.body.appendChild(canvas);

    // Subpixel left offset (0.5px) can occur in stretch fullscreen after mobile navigation
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
      left: 0.5,
      top: 0,
      width: 390,
      height: 844,
      right: 390.5,
      bottom: 844,
      x: 0.5,
      y: 0,
      toJSON: () => ({}),
    });

    const player = new ScrcpyWebCodecsPlayer("android:test-edge-swipe", canvas, {
      onStatus: vi.fn(),
      onSize: vi.fn(),
      onClipboard: vi.fn(),
      onFps: vi.fn(),
    });
    (player as unknown as { width: number; height: number }).width = 1080;
    (player as unknown as { width: number; height: number }).height = 2400;

    const sent: Array<{ action: number; x: number; y: number; id?: number }> = [];
    vi.spyOn(
      player as unknown as {
        sendTouchPoint: (a: number, x: number, y: number, id?: number) => void;
      },
      "sendTouchPoint",
    ).mockImplementation((action, x, y, id) => {
      sent.push({ action, x, y, id });
    });

    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    const unbind = player.bindCanvasEvents(canvas);

    // Canvas touchstart prevents default browser edge-swipe navigation
    const tsEvt = new Event("touchstart", { cancelable: true });
    canvas.dispatchEvent(tsEvt);
    expect(tsEvt.defaultPrevented).toBe(true);

    // Touch starting at clientX=0 (0.5px outside rect.left) clamps to x=0 instead of dropping
    const downEvt = new MouseEvent("pointerdown", {
      clientX: 0,
      clientY: 422,
      button: 0,
      cancelable: true,
    });
    Object.defineProperty(downEvt, "pointerId", { value: 11 });
    Object.defineProperty(downEvt, "pointerType", { value: "touch" });
    canvas.dispatchEvent(downEvt as unknown as PointerEvent);

    // First 3 moves from an edge start are sent immediately without waiting for rAF
    for (const cx of [18, 42, 76]) {
      const moveEvt = new MouseEvent("pointermove", {
        clientX: cx,
        clientY: 422,
        cancelable: true,
      });
      Object.defineProperty(moveEvt, "pointerId", { value: 11 });
      Object.defineProperty(moveEvt, "pointerType", { value: "touch" });
      canvas.dispatchEvent(moveEvt as unknown as PointerEvent);
    }

    expect(sent).toHaveLength(4);
    expect(sent[0]).toEqual({ action: SCRCPY_ACTION_DOWN, x: 0, y: 1200, id: 11 });
    expect(sent[1]?.action).toBe(2);
    expect(sent[2]?.action).toBe(2);
    expect(sent[3]?.action).toBe(2);
    expect(rafSpy).not.toHaveBeenCalled();

    unbind();
    rafSpy.mockRestore();
    canvas.remove();
  });

  it("sends leading-edge MOVE immediately, coalesces intra-frame moves via rAF, and caches canvas rect during drag", () => {
    const canvas = document.createElement("canvas");
    canvas.style.objectFit = "fill";
    document.body.appendChild(canvas);

    const rectSpy = vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 400,
      height: 800,
      right: 400,
      bottom: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const player = new ScrcpyWebCodecsPlayer("android:test-leading-move", canvas, {
      onStatus: vi.fn(),
      onSize: vi.fn(),
      onClipboard: vi.fn(),
      onFps: vi.fn(),
    });
    (player as unknown as { width: number; height: number }).width = 1000;
    (player as unknown as { width: number; height: number }).height = 2000;

    const sent: Array<{ action: number; x: number; y: number }> = [];
    vi.spyOn(
      player as unknown as {
        sendTouchPoint: (a: number, x: number, y: number, id?: number) => void;
      },
      "sendTouchPoint",
    ).mockImplementation((action, x, y) => {
      sent.push({ action, x, y });
    });

    let nowMs = 100;
    vi.spyOn(performance, "now").mockImplementation(() => nowMs);
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const unbind = player.bindCanvasEvents(canvas);

    // Non-edge pointerdown in center (200, 400) -> (500, 1000)
    const downEvt = new MouseEvent("pointerdown", { clientX: 200, clientY: 400, button: 0 });
    Object.defineProperty(downEvt, "pointerId", { value: 3 });
    canvas.dispatchEvent(downEvt as unknown as PointerEvent);
    expect(sent).toHaveLength(1);
    expect(rectSpy).toHaveBeenCalledTimes(1);

    // First MOVE sends immediately (leading edge) without waiting for rAF
    nowMs = 104;
    const move1 = new MouseEvent("pointermove", { clientX: 220, clientY: 420 });
    Object.defineProperty(move1, "pointerId", { value: 3 });
    canvas.dispatchEvent(move1 as unknown as PointerEvent);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ action: SCRCPY_ACTION_MOVE, x: 550, y: 1050 });
    expect(rafQueue).toHaveLength(0);

    // Two more MOVEs within the same frame (<14ms) coalesce into one rAF flush
    nowMs = 108;
    const move2 = new MouseEvent("pointermove", { clientX: 240, clientY: 440 });
    Object.defineProperty(move2, "pointerId", { value: 3 });
    canvas.dispatchEvent(move2 as unknown as PointerEvent);
    nowMs = 112;
    const move3 = new MouseEvent("pointermove", { clientX: 260, clientY: 460 });
    Object.defineProperty(move3, "pointerId", { value: 3 });
    canvas.dispatchEvent(move3 as unknown as PointerEvent);
    expect(sent).toHaveLength(2);
    expect(rafQueue).toHaveLength(1);

    // Rect was cached across all pointermoves
    expect(rectSpy).toHaveBeenCalledTimes(1);

    // Flush rAF delivers the latest coalesced coordinate
    nowMs = 120;
    rafQueue.shift()?.(120);
    expect(sent).toHaveLength(3);
    expect(sent[2]).toEqual({ action: SCRCPY_ACTION_MOVE, x: 650, y: 1150 });

    unbind();
    canvas.remove();
  });
});
