// @vitest-environment jsdom
import "../test-setup.js";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NumberInput } from "../components/ui/index.js";

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function Harness({
  initial = 200,
  min = 10,
  max = 100000,
  integer = true,
}: {
  initial?: number;
  min?: number;
  max?: number;
  integer?: boolean;
}) {
  const [val, setVal] = useState(initial);
  return (
    <div>
      <NumberInput
        aria-label="max-runs"
        min={min}
        max={max}
        integer={integer}
        value={val}
        onChange={setVal}
      />
      <span data-testid="committed">{val}</span>
      <button type="button" data-testid="preset" onClick={() => setVal(500)}>
        Preset 500
      </button>
    </div>
  );
}

describe("NumberInput", () => {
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

  it("allows clearing and typing values below min while editing, then commits valid input", async () => {
    await act(async () => {
      root.render(<Harness initial={200} min={10} max={100000} />);
    });

    const input = container.querySelector<HTMLInputElement>("input");
    const committed = container.querySelector<HTMLSpanElement>('[data-testid="committed"]');
    if (!input || !committed) throw new Error("Expected input and committed elements");

    await act(async () => {
      input.focus();
      input.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });

    // Deleting digits down to "2" (< min=10) must NOT jump to 10 while typing
    await act(async () => {
      setInputValue(input, "2");
    });
    expect(input.value).toBe("2");
    expect(committed.textContent).toBe("200");

    // Clearing the field must stay empty while focused
    await act(async () => {
      setInputValue(input, "");
    });
    expect(input.value).toBe("");
    expect(committed.textContent).toBe("200");

    // Typing a valid value >= min updates committed state immediately
    await act(async () => {
      setInputValue(input, "350");
    });
    expect(input.value).toBe("350");
    expect(committed.textContent).toBe("350");
  });

  it("clamps below-min values and restores previous valid value on blur", async () => {
    await act(async () => {
      root.render(<Harness initial={200} min={10} max={1000} />);
    });

    const input = container.querySelector<HTMLInputElement>("input");
    const committed = container.querySelector<HTMLSpanElement>('[data-testid="committed"]');
    if (!input || !committed) throw new Error("Expected input and committed elements");

    // Below min -> clamps to min on blur
    await act(async () => {
      input.focus();
      input.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
      setInputValue(input, "5");
    });
    expect(input.value).toBe("5");

    await act(async () => {
      input.blur();
      input.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
    });
    expect(input.value).toBe("10");
    expect(committed.textContent).toBe("10");

    // Empty -> restores last valid value on blur
    await act(async () => {
      input.focus();
      input.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
      setInputValue(input, "");
    });
    await act(async () => {
      input.blur();
      input.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
    });
    expect(input.value).toBe("10");
    expect(committed.textContent).toBe("10");
  });

  it("reflects external value updates when not focused", async () => {
    await act(async () => {
      root.render(<Harness initial={200} min={10} max={1000} />);
    });

    const input = container.querySelector<HTMLInputElement>("input");
    const presetBtn = container.querySelector<HTMLButtonElement>('[data-testid="preset"]');
    if (!input || !presetBtn) throw new Error("Expected input and preset button");

    await act(async () => {
      presetBtn.click();
    });
    expect(input.value).toBe("500");
  });
});
