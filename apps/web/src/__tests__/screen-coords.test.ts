// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { computeVideoBox } from "../components/device/DeviceScreenPlayer.js";
import { computeMediaContentClientRect } from "../lib/scrcpy-player.js";

function createMockElement(opts: {
  rect: { left: number; top: number; width: number; height: number };
  border?: number | { top: number; right: number; bottom: number; left: number };
  padding?: number | { top: number; right: number; bottom: number; left: number };
  objectFit?: string;
}): HTMLDivElement {
  const el = document.createElement("div");
  const b =
    typeof opts.border === "number"
      ? { top: opts.border, right: opts.border, bottom: opts.border, left: opts.border }
      : (opts.border ?? { top: 0, right: 0, bottom: 0, left: 0 });
  const p =
    typeof opts.padding === "number"
      ? { top: opts.padding, right: opts.padding, bottom: opts.padding, left: opts.padding }
      : (opts.padding ?? { top: 0, right: 0, bottom: 0, left: 0 });

  el.style.borderStyle = "solid";
  el.style.borderTopWidth = `${b.top}px`;
  el.style.borderRightWidth = `${b.right}px`;
  el.style.borderBottomWidth = `${b.bottom}px`;
  el.style.borderLeftWidth = `${b.left}px`;
  el.style.paddingTop = `${p.top}px`;
  el.style.paddingRight = `${p.right}px`;
  el.style.paddingBottom = `${p.bottom}px`;
  el.style.paddingLeft = `${p.left}px`;
  if (opts.objectFit) {
    el.style.objectFit = opts.objectFit;
  }

  Object.defineProperty(el, "clientLeft", { value: b.left, configurable: true });
  Object.defineProperty(el, "clientTop", { value: b.top, configurable: true });
  el.getBoundingClientRect = () =>
    ({
      left: opts.rect.left,
      top: opts.rect.top,
      width: opts.rect.width,
      height: opts.rect.height,
      right: opts.rect.left + opts.rect.width,
      bottom: opts.rect.top + opts.rect.height,
      x: opts.rect.left,
      y: opts.rect.top,
      toJSON: () => ({}),
    }) as DOMRect;

  document.body.appendChild(el);
  return el;
}

describe("screen coordinate & overlay geometry", () => {
  it("strips CSS border and padding before computing media content rect", () => {
    // 1080x2400 -> aspect 0.45. Inner content is 270x600 (exact 0.45), surrounded by 3px border
    const canvas = createMockElement({
      rect: { left: 100, top: 50, width: 276, height: 606 },
      border: 3,
      objectFit: "contain",
    });
    const content = computeMediaContentClientRect(canvas, 1080, 2400);
    expect(content).toEqual({ left: 103, top: 53, width: 270, height: 600 });
    canvas.remove();
  });

  it("accounts for horizontal letterboxing when container is wider than media aspect ratio", () => {
    // Media 1080x2400 (0.45). Inner box is 400x400 (1.0) -> rendered width = 180, height = 400, centered
    const el = createMockElement({
      rect: { left: 20, top: 10, width: 410, height: 410 },
      border: 3,
      padding: 2,
      objectFit: "contain",
    });
    const content = computeMediaContentClientRect(el, 1080, 2400);
    expect(content.left).toBeCloseTo(25 + (400 - 180) / 2, 4);
    expect(content.top).toBeCloseTo(15, 4);
    expect(content.width).toBeCloseTo(180, 4);
    expect(content.height).toBeCloseTo(400, 4);
    el.remove();
  });

  it("accounts for vertical letterboxing when container is taller than media aspect ratio", () => {
    // Media 2400x1080 (landscape). Inner box is 400x400 -> rendered width = 400, height = 180, centered
    const el = createMockElement({
      rect: { left: 0, top: 0, width: 406, height: 406 },
      border: 3,
      objectFit: "contain",
    });
    const content = computeMediaContentClientRect(el, 2400, 1080);
    expect(content.left).toBeCloseTo(3, 4);
    expect(content.top).toBeCloseTo(3 + (400 - 180) / 2, 4);
    expect(content.width).toBeCloseTo(400, 4);
    expect(content.height).toBeCloseTo(180, 4);
    el.remove();
  });

  it("fills the entire inner box when object-fit is fill", () => {
    const el = createMockElement({
      rect: { left: 10, top: 20, width: 500, height: 400 },
      border: 0,
      objectFit: "fill",
    });
    const content = computeMediaContentClientRect(el, 1080, 2400);
    expect(content).toEqual({ left: 10, top: 20, width: 500, height: 400 });
    el.remove();
  });

  it("computes overlay video box relative to stage padding-box by subtracting stage border", () => {
    const stage = createMockElement({
      rect: { left: 40, top: 80, width: 420, height: 640 },
      border: 1,
    });
    const media = createMockElement({
      rect: { left: 112, top: 97, width: 276, height: 606 },
      border: 3,
      objectFit: "contain",
    });

    const box = computeVideoBox(stage, media, 1080, 2400);
    // content left = 112 + 3 = 115; stage inner left = 40 + 1 = 41 -> relative left = 74
    // content top = 97 + 3 = 100; stage inner top = 80 + 1 = 81 -> relative top = 19
    expect(box).toEqual({ left: 74, top: 19, width: 270, height: 600 });

    stage.remove();
    media.remove();
  });

  it("returns null from computeVideoBox when element has zero inner dimensions", () => {
    const stage = createMockElement({
      rect: { left: 0, top: 0, width: 400, height: 600 },
      border: 1,
    });
    const media = createMockElement({
      rect: { left: 0, top: 0, width: 6, height: 6 },
      border: 3,
      objectFit: "contain",
    });
    expect(computeVideoBox(stage, media, 1080, 2400)).toBeNull();
    stage.remove();
    media.remove();
  });
});
