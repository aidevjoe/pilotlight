// @vitest-environment jsdom
import "../test-setup.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computePinchPoints,
  mapDomKeyToAndroidKeycode,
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

    // 1. IME composition commits Chinese text once and ignores empty follow-up input
    imeInput.dispatchEvent(new CompositionEvent("compositionstart"));
    imeInput.value = "你好平板";
    imeInput.dispatchEvent(new CompositionEvent("compositionend", { data: "你好平板" }));
    imeInput.dispatchEvent(new InputEvent("input", { data: "你好平板" }));
    expect(clipboardSpy).toHaveBeenCalledTimes(1);
    expect(clipboardSpy).toHaveBeenCalledWith("你好平板", true);
    expect(imeInput.value).toBe("");

    // 2. Direct symbol input via proxy input pastes cleanly
    imeInput.value = "@";
    imeInput.dispatchEvent(new InputEvent("input", { data: "@" }));
    expect(clipboardSpy).toHaveBeenCalledTimes(2);
    expect(clipboardSpy).toHaveBeenLastCalledWith("@", true);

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
});
