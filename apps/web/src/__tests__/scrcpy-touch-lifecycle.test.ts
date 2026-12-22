// @vitest-environment jsdom
import "../test-setup.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SCRCPY_ACTION_CANCEL,
  SCRCPY_ACTION_DOWN,
  SCRCPY_ACTION_MOVE,
  SCRCPY_ACTION_UP,
  ScrcpyWebCodecsPlayer,
} from "../lib/scrcpy-player.js";

type Sent = { action: number; x: number; y: number; id?: number };

function setup(deviceW = 1000, deviceH = 2000) {
  const canvas = document.createElement("canvas");
  canvas.style.objectFit = "fill";
  document.body.appendChild(canvas);
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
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
  const player = new ScrcpyWebCodecsPlayer("android:test-lifecycle", canvas, {
    onStatus: vi.fn(),
    onSize: vi.fn(),
    onClipboard: vi.fn(),
    onFps: vi.fn(),
  });
  (player as unknown as { width: number; height: number }).width = deviceW;
  (player as unknown as { width: number; height: number }).height = deviceH;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  return { canvas, player };
}

function pointer(type: string, id: number, x: number, y: number, pointerType = "touch") {
  const evt = new MouseEvent(type, { clientX: x, clientY: y, button: 0, cancelable: true });
  Object.defineProperty(evt, "pointerId", { value: id });
  Object.defineProperty(evt, "pointerType", { value: pointerType });
  return evt as unknown as PointerEvent;
}

describe("Scrcpy touch lifecycle (edge snap, cancel cleanup, final move)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("snaps touch DOWN near the screen edge to the true edge but keeps real coords for MOVE", () => {
    const { canvas, player } = setup();
    const sent: Sent[] = [];
    vi.spyOn(
      player as unknown as {
        sendTouchPoint: (a: number, x: number, y: number, id?: number) => void;
      },
      "sendTouchPoint",
    ).mockImplementation((action, x, y, id) => {
      sent.push({ action, x, y, id });
    });
    const unbind = player.bindCanvasEvents(canvas);

    // clientX=14 of 400 => nx=0.035 (<5%) => snapped to x=0, y untouched
    canvas.dispatchEvent(pointer("pointerdown", 1, 14, 400));
    expect(sent[0]).toEqual({ action: SCRCPY_ACTION_DOWN, x: 0, y: 1000, id: 1 });

    canvas.dispatchEvent(pointer("pointermove", 1, 60, 400));
    expect(sent[1]?.action).toBe(SCRCPY_ACTION_MOVE);
    expect(sent[1]?.x).toBe(150);

    // right edge + bottom edge
    canvas.dispatchEvent(pointer("pointerup", 1, 60, 400));
    canvas.dispatchEvent(pointer("pointerdown", 2, 390, 790));
    const down2 = sent.find((s) => s.id === 2 && s.action === SCRCPY_ACTION_DOWN);
    expect(down2).toEqual({ action: SCRCPY_ACTION_DOWN, x: 999, y: 1999, id: 2 });

    // mouse input is never snapped
    canvas.dispatchEvent(pointer("pointerup", 2, 390, 790));
    canvas.dispatchEvent(pointer("pointerdown", 3, 14, 400, "mouse"));
    const down3 = sent.find((s) => s.id === 3 && s.action === SCRCPY_ACTION_DOWN);
    expect(down3?.x).toBe(35);
    unbind();
  });

  it("sends a final MOVE to the lift-off position before UP", () => {
    const { canvas, player } = setup();
    const sent: Sent[] = [];
    vi.spyOn(
      player as unknown as {
        sendTouchPoint: (a: number, x: number, y: number, id?: number) => void;
      },
      "sendTouchPoint",
    ).mockImplementation((action, x, y, id) => {
      sent.push({ action, x, y, id });
    });
    const unbind = player.bindCanvasEvents(canvas);

    canvas.dispatchEvent(pointer("pointerdown", 1, 200, 400, "mouse"));
    canvas.dispatchEvent(pointer("pointerup", 1, 300, 400, "mouse"));
    const actions = sent.map((s) => s.action);
    expect(actions.slice(-2)).toEqual([SCRCPY_ACTION_MOVE, SCRCPY_ACTION_UP]);
    expect(sent.at(-2)?.x).toBe(sent.at(-1)?.x);
    unbind();
  });

  it("follows every CANCEL with an UP so scrcpy-server drops the pointer", () => {
    const { canvas, player } = setup();
    const frames: Array<{ action: number; id: number }> = [];
    vi.spyOn(
      player as unknown as { sendBinaryControl: (d: ArrayBuffer) => void },
      "sendBinaryControl",
    ).mockImplementation((data) => {
      const v = new DataView(data);
      frames.push({ action: v.getUint8(1), id: v.getUint32(2) });
    });
    const unbind = player.bindCanvasEvents(canvas);

    canvas.dispatchEvent(pointer("pointerdown", 5, 200, 400));
    canvas.dispatchEvent(pointer("pointercancel", 5, 200, 400));
    const tail = frames.slice(-2);
    expect(tail).toEqual([
      { action: SCRCPY_ACTION_CANCEL, id: 5 },
      { action: SCRCPY_ACTION_UP, id: 5 },
    ]);
    unbind();
  });

  it("cancels pressed pointers when the page is hidden or loses focus, and ignores later stray events", () => {
    const { canvas, player } = setup();
    const sent: Sent[] = [];
    vi.spyOn(
      player as unknown as {
        sendTouchPoint: (a: number, x: number, y: number, id?: number) => void;
      },
      "sendTouchPoint",
    ).mockImplementation((action, x, y, id) => {
      sent.push({ action, x, y, id });
    });
    const unbind = player.bindCanvasEvents(canvas);

    canvas.dispatchEvent(pointer("pointerdown", 9, 200, 400));
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(sent.at(-1)?.action).toBe(SCRCPY_ACTION_CANCEL);
    expect(sent.at(-1)?.id).toBe(9);

    // pointer is no longer tracked: a late pointerup must not emit another UP
    const before = sent.length;
    canvas.dispatchEvent(pointer("pointerup", 9, 200, 400));
    expect(sent.length).toBe(before);

    // blur path
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    canvas.dispatchEvent(pointer("pointerdown", 10, 200, 400));
    window.dispatchEvent(new Event("blur"));
    expect(sent.at(-1)).toMatchObject({ action: SCRCPY_ACTION_CANCEL, id: 10 });
    unbind();
  });
});
