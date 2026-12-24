// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunDetailDrawer } from "../components/history/RunDetailDrawer.js";
import { api } from "../lib/api/client.js";
import type { RunSummaryItem } from "../lib/api/types.js";
import { I18nProvider } from "../lib/i18n/index.js";

const mockStore = {
  isHeadlessMode: false,
  devices: [],
  approvalVersion: 0,
  pushToast: vi.fn(),
  notifyRunStarted: vi.fn(),
  refreshStatus: vi.fn().mockResolvedValue(undefined),
  navigate: vi.fn(),
};

vi.mock("../lib/store.js", () => ({
  useAppStore: () => mockStore,
}));

function makeRun(overrides: Partial<RunSummaryItem> = {}): RunSummaryItem {
  return {
    runId: "run-log-ux-1",
    targetKind: "device",
    targetId: "android:dev-1",
    runKind: "script",
    scriptId: "demo.suite",
    label: "Demo Suite",
    status: "stopped",
    startedAt: Date.now() - 8000,
    finishedAt: Date.now() - 2000,
    summary: {},
    ...overrides,
  };
}

describe("RunDetailDrawer unified logs panel UX", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("pilotlight:locale", "en-US");
    vi.restoreAllMocks();
    mockStore.pushToast = vi.fn();
    vi.spyOn(api, "getRun").mockResolvedValue({ item: makeRun(), artifacts: [] } as never);
    vi.spyOn(api, "listApprovals").mockResolvedValue({ items: [] } as never);
    vi.spyOn(api, "listNotifyLogs").mockResolvedValue({ items: [] } as never);
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container?.remove();
  });

  it("renders a unified single-row log header, hides refresh on finished runs, and filters via Popover", async () => {
    const queryLogsSpy = vi.spyOn(api, "queryLogs").mockResolvedValue({
      items: [
        {
          seq: 1,
          ts: Date.now() - 5000,
          level: "info",
          kind: "action",
          targetKind: "device",
          targetId: "android:dev-1",
          runId: "run-log-ux-1",
          message: "Tap target button",
          reason: "Matched label on current page",
        },
      ],
      totalCount: 1,
      hasMore: false,
    } as never);

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <I18nProvider>
          <RunDetailDrawer
            runId="run-log-ux-1"
            initialRun={makeRun({ status: "stopped" })}
            initialTab="logs"
            onClose={vi.fn()}
          />
        </I18nProvider>,
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    const panel = document.body.querySelector<HTMLElement>(".pl-history-log-panel");
    expect(panel).not.toBeNull();
    expect(panel?.querySelector(".pl-log-box--embedded")).not.toBeNull();
    // Finished run hides redundant Refresh button; Copy and Download remain as compact icon buttons
    expect(panel?.querySelector('button[aria-label="Refresh"]')).toBeNull();
    expect(panel?.querySelector('button[aria-label="Copy Diagnostics"]')).not.toBeNull();
    expect(panel?.querySelector('button[aria-label="Download Log"]')).not.toBeNull();
    // Default filter state renders no extra meta/tag row
    expect(panel?.querySelector(".pl-history-log-meta-bar")).toBeNull();

    // Open filter Popover and select "Warnings & errors"
    const filterBtn = panel?.querySelector<HTMLButtonElement>(".pl-history-log-filter-btn");
    expect(filterBtn).not.toBeNull();
    await act(async () => {
      filterBtn?.click();
    });
    const warnItem = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'),
    ).find((b) => b.textContent?.includes("Warnings & errors"));
    expect(warnItem).toBeDefined();

    await act(async () => {
      warnItem?.click();
    });

    await vi.waitFor(() => {
      expect(queryLogsSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          runId: "run-log-ux-1",
          levels: "warn,error",
          includeDebug: false,
        }),
      );
    });
    expect(panel?.querySelector(".pl-history-log-filter-count")?.textContent).toBe("1");
    expect(panel?.querySelector(".pl-history-log-tag")?.textContent).toContain("Warnings & errors");

    // Clicking the active filter tag clears it cleanly back to default
    await act(async () => {
      panel?.querySelector<HTMLButtonElement>(".pl-history-log-tag")?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(panel?.querySelector(".pl-history-log-meta-bar")).toBeNull();

    // Active running run shows the Refresh icon button
    vi.spyOn(api, "getRun").mockResolvedValue({
      item: makeRun({ runId: "run-live-2", status: "running", finishedAt: undefined }),
      artifacts: [],
    } as never);
    await act(async () => {
      root.render(
        <I18nProvider>
          <RunDetailDrawer
            runId="run-live-2"
            initialRun={makeRun({ runId: "run-live-2", status: "running", finishedAt: undefined })}
            initialTab="logs"
            onClose={vi.fn()}
          />
        </I18nProvider>,
      );
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(
      document.body.querySelector('.pl-history-log-panel button[aria-label="Refresh"]'),
    ).not.toBeNull();
  });
});
