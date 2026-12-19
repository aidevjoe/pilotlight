// @vitest-environment jsdom
import "../test-setup.js";
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Input, Select, Textarea } from "../components/ui/index.js";

describe("Form controls (Input / Select / Textarea)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it("renders Input with base, size, mono, invalid, and ref forwarding", async () => {
    const ref = createRef<HTMLInputElement>();
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <Input
          ref={ref}
          size="sm"
          mono
          invalid
          className="custom-extra"
          placeholder="example.com"
          onChange={onChange}
        />,
      );
    });
    const input = container.querySelector("input");
    if (!input) throw new Error("Expected input element");
    expect(ref.current).toBe(input);
    expect(input.className).toBe("pl-input pl-input--sm mono custom-extra");
    expect(input.getAttribute("aria-invalid")).toBe("true");
  });

  it("renders Select with base, size, invalid, and ref forwarding", async () => {
    const ref = createRef<HTMLSelectElement>();
    await act(async () => {
      root.render(
        <Select ref={ref} size="sm" invalid defaultValue="a">
          <option value="a">Option A</option>
          <option value="b">Option B</option>
        </Select>,
      );
    });
    const select = container.querySelector("select");
    if (!select) throw new Error("Expected select element");
    expect(ref.current).toBe(select);
    expect(select.className).toBe("pl-select pl-select--sm");
    expect(select.getAttribute("aria-invalid")).toBe("true");
    expect(select.value).toBe("a");
  });

  it("renders Textarea with mono, invalid, and ref forwarding", async () => {
    const ref = createRef<HTMLTextAreaElement>();
    await act(async () => {
      root.render(<Textarea ref={ref} mono invalid placeholder="Paste payload" />);
    });
    const textarea = container.querySelector("textarea");
    if (!textarea) throw new Error("Expected textarea element");
    expect(ref.current).toBe(textarea);
    expect(textarea.className).toBe("pl-textarea mono");
    expect(textarea.getAttribute("aria-invalid")).toBe("true");
  });
});
