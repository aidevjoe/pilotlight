// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import {
  extractInlineOutputEntries,
  RunOutputPanel,
} from "../components/history/RunOutputPanel.js";
import { I18nProvider } from "../lib/i18n/index.js";

describe("RunOutputPanel", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    if (host) {
      host.remove();
      host = null;
    }
  });

  function mount(node: React.ReactNode): HTMLDivElement {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(node);
    });
    return host;
  }

  it("extracts compact scalar inline entries", () => {
    const entries = extractInlineOutputEntries(
      { signedIn: true, pointsDelta: 50, balance: 1280, nested: { a: 1 }, note: "ok" },
      4,
    );
    expect(entries).toEqual([
      ["signedIn", "true"],
      ["pointsDelta", "50"],
      ["balance", "1280"],
      ["note", "ok"],
    ]);
  });

  it("renders structured output KV cards and file artifacts", () => {
    const el = mount(
      <I18nProvider>
        <RunOutputPanel
          output={{ signedIn: true, pointsDelta: 50, balance: 1280 }}
          artifacts={[
            {
              artifactId: "a1",
              runId: "r1",
              name: "report.json",
              mimeType: "application/json",
              sizeBytes: 256,
              createdAt: Date.now(),
              url: "/api/runs/r1/artifacts/a1",
            },
          ]}
        />
      </I18nProvider>,
    );

    expect(el.textContent).toContain("pointsDelta");
    expect(el.textContent).toContain("1280");
    expect(el.textContent).toContain("report.json");
  });
});
