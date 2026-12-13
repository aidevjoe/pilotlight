// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BatchOutputTable,
  extractInlineOutputEntries,
  RunOutputPanel,
} from "../components/history/RunOutputPanel.js";
import type { RunSummaryItem } from "../lib/api/types.js";
import { I18nProvider } from "../lib/i18n/index.js";

describe("RunOutputPanel & BatchOutputTable", () => {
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

  it("renders multi-account batch comparison table with numeric totals", () => {
    const onSelectRun = vi.fn();
    const runs: RunSummaryItem[] = [
      {
        runId: "r-1",
        targetKind: "headless",
        targetId: "headless:default",
        runKind: "queue",
        label: "Check-in [Main]",
        status: "success",
        startedAt: 1000,
        finishedAt: 2500,
        batchId: "b-1",
        account: { envId: "e1", envName: "COOKIE", remark: "Main", accountOutcome: "success" },
        output: { pointsDelta: 50, balance: 1280 },
        summary: {},
      },
      {
        runId: "r-2",
        targetKind: "headless",
        targetId: "headless:default",
        runKind: "queue",
        label: "Check-in [Alt]",
        status: "success",
        startedAt: 1100,
        finishedAt: 2200,
        batchId: "b-1",
        account: { envId: "e2", envName: "COOKIE", remark: "Alt", accountOutcome: "success" },
        output: { pointsDelta: 30, balance: 720 },
        summary: {},
      },
    ];

    const el = mount(
      <I18nProvider>
        <table>
          <tbody>
            <BatchOutputTable runs={runs} onSelectRun={onSelectRun} />
          </tbody>
        </table>
      </I18nProvider>,
    );

    expect(el.textContent).toContain("Main");
    expect(el.textContent).toContain("Alt");
    // Auto-summed numeric totals: 50+30=80 and 1280+720=2000
    expect(el.textContent).toContain("80");
    expect(el.textContent).toContain("2000");
  });
});
