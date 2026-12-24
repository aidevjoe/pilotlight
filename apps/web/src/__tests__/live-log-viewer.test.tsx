// @vitest-environment jsdom
import "../test-setup.js";
import type { LogEvent } from "@pilot/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { LiveLogViewer } from "../components/logs/LiveLogViewer.js";
import { I18nProvider } from "../lib/i18n/index.js";

function makeLog(overrides: Partial<LogEvent> & { message: string }): LogEvent {
  return {
    ts: 1700000000000,
    level: "info",
    kind: "log",
    runId: "run-1",
    targetKind: "device",
    targetId: "dev-1",
    ...overrides,
  };
}

describe("LiveLogViewer", () => {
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

  it("hides per-line scriptId:entryId for single-entry runs and shows header banner only in details mode", () => {
    const logs: LogEvent[] = [
      makeLog({
        seq: 1,
        message: "Start step alpha",
        meta: { scriptId: "example.suite", entryId: "browse" },
      }),
      makeLog({
        seq: 2,
        message: "Continue to next page",
        meta: { scriptId: "example.suite", entryId: "browse" },
      }),
    ];

    const standardEl = mount(
      <I18nProvider>
        <LiveLogViewer logs={logs} emptyText="No logs yet" />
      </I18nProvider>,
    );

    expect(standardEl.textContent).not.toContain("example.suite:browse");
    expect(standardEl.querySelectorAll(".pl-log-group-divider")).toHaveLength(0);
    // scriptId / entryId should not turn plain info rows into expandable triggers
    expect(standardEl.querySelectorAll(".pl-log-row-trigger")).toHaveLength(0);

    act(() => {
      root?.render(
        <I18nProvider>
          <LiveLogViewer logs={logs} showDetails emptyText="No logs yet" />
        </I18nProvider>,
      );
    });

    expect(standardEl.textContent).toContain("example.suite:browse");
    expect(standardEl.querySelectorAll(".pl-log-group-divider")).toHaveLength(0);
  });

  it("renders concise transition dividers for multi-entry suites and preserves raw tags in tooltip/details", () => {
    const logs: LogEvent[] = [
      makeLog({
        seq: 1,
        message: "Open primary screen",
        meta: { scriptId: "example.suite", entryId: "primary" },
      }),
      makeLog({
        seq: 2,
        message: "Click primary action",
        meta: { scriptId: "example.suite", entryId: "primary" },
      }),
      makeLog({
        seq: 3,
        kind: "lifecycle",
        message: "System heartbeat check",
      }),
      makeLog({
        seq: 4,
        message: "Primary step done",
        meta: { scriptId: "example.suite", entryId: "primary" },
      }),
      makeLog({
        seq: 5,
        message: "Start secondary step",
        meta: { scriptId: "example.suite", entryId: "browse" },
      }),
      makeLog({
        seq: 6,
        message: "Secondary step done",
        meta: { scriptId: "example.suite", entryId: "browse" },
      }),
    ];
    const steps = [
      { activityId: "script:example.suite:primary", label: "Demo Suite · Primary" },
      { activityId: "script:example.suite:browse", label: "Demo Suite · Secondary" },
    ];

    const el = mount(
      <I18nProvider>
        <LiveLogViewer logs={logs} steps={steps} emptyText="No logs yet" />
      </I18nProvider>,
    );

    const dividers = Array.from(el.querySelectorAll<HTMLElement>(".pl-log-group-divider"));
    expect(dividers).toHaveLength(2);
    expect(
      dividers.map((d) => d.querySelector(".pl-log-group-divider-label")?.textContent),
    ).toEqual(["Primary", "Secondary"]);
    expect(dividers.map((d) => d.getAttribute("title"))).toEqual([
      "example.suite:primary",
      "example.suite:browse",
    ]);
    expect(el.textContent).not.toContain("example.suite:primary");
    expect(el.textContent).not.toContain("example.suite:browse");
    expect(el.querySelectorAll(".pl-log-group-divider-raw")).toHaveLength(0);

    act(() => {
      root?.render(
        <I18nProvider>
          <LiveLogViewer logs={logs} steps={steps} showDetails emptyText="No logs yet" />
        </I18nProvider>,
      );
    });

    const rawTags = Array.from(el.querySelectorAll(".pl-log-group-divider-raw")).map(
      (n) => n.textContent,
    );
    expect(rawTags).toEqual(["example.suite:primary", "example.suite:browse"]);
  });

  it("falls back to short entryId for multi-entry suites when steps are omitted", () => {
    const logs: LogEvent[] = [
      makeLog({
        seq: 1,
        message: "Step one",
        meta: { scriptId: "example.suite", entryId: "primary" },
      }),
      makeLog({
        seq: 2,
        message: "Step two",
        meta: { scriptId: "example.suite", entryId: "browse" },
      }),
    ];

    const el = mount(
      <I18nProvider>
        <LiveLogViewer logs={logs} emptyText="No logs yet" />
      </I18nProvider>,
    );

    const dividerLabels = Array.from(el.querySelectorAll(".pl-log-group-divider-label")).map(
      (n) => n.textContent,
    );
    expect(dividerLabels).toEqual(["primary", "browse"]);
    expect(el.textContent).not.toContain("example.suite:");
  });

  it("keeps full step labels for multi-script queues across distinct scriptIds", () => {
    const logs: LogEvent[] = [
      makeLog({
        seq: 1,
        message: "Queue step one",
        meta: { scriptId: "example.suite", entryId: "primary" },
      }),
      makeLog({
        seq: 2,
        message: "Queue step two",
        meta: { scriptId: "example.other" },
      }),
    ];
    const steps = [
      { activityId: "script:example.suite:primary", label: "Demo Suite · Primary" },
      { activityId: "script:example.other", label: "Standalone Task B" },
    ];

    const el = mount(
      <I18nProvider>
        <LiveLogViewer logs={logs} steps={steps} emptyText="No logs yet" />
      </I18nProvider>,
    );

    const dividerLabels = Array.from(el.querySelectorAll(".pl-log-group-divider-label")).map(
      (n) => n.textContent,
    );
    expect(dividerLabels).toEqual(["Demo Suite · Primary", "Standalone Task B"]);
    expect(el.textContent).not.toContain("example.suite:primary");
    expect(el.textContent).not.toContain("example.other");
  });

  it("formats long millisecond durations, compacts snapshot buttons, and clamps long reasons until clicked", () => {
    const longReason =
      "All OCR nodes: 09:30 Demo Page@26 | Primary Action@162 | Confirm@160 | Task List@160 | Open Now@160 | Catalog View@210 | Details Center@260 | Status Summary@310";
    const logs: LogEvent[] = [
      makeLog({
        seq: 1,
        kind: "lifecycle",
        message: "Script Demo App · Scheduled Job completed (308806ms)",
      }),
      makeLog({
        seq: 2,
        kind: "decision",
        message: "No remaining steps",
        reason: longReason,
        frameSeq: 174,
      }),
    ];

    const el = mount(
      <I18nProvider>
        <LiveLogViewer
          logs={[
            ...logs,
            makeLog({
              seq: 3,
              kind: "log",
              step: "Step 1: Browse items 30s (0/6)",
              message: "Continue browsing next page",
            }),
          ]}
          emptyText="No logs yet"
        />
      </I18nProvider>,
    );

    // Long step context tag renders inside .pl-log-body (never inside fixed .pl-log-tags)
    const stepTag = el.querySelector<HTMLElement>(".pl-log-step-tag");
    expect(stepTag?.textContent).toBe("Step 1: Browse items 30s (0/6)");
    expect(stepTag?.closest(".pl-log-body")).not.toBeNull();
    expect(stepTag?.closest(".pl-log-tags")).toBeNull();

    expect(el.textContent).toContain("(5m 9s)");
    expect(el.textContent).not.toContain("(308806ms)");

    const rowTrigger = el.querySelector<HTMLButtonElement>(".pl-log-row-trigger");
    expect(rowTrigger).not.toBeNull();
    expect(rowTrigger?.getAttribute("title")).toContain("174");
    expect(rowTrigger?.querySelector(".pl-log-snap-icon")).not.toBeNull();
    expect(rowTrigger?.querySelector(".pl-log-chevron")).not.toBeNull();
    expect(rowTrigger?.getAttribute("aria-expanded")).toBe("false");

    const clampedReason = el.querySelector<HTMLElement>(".pl-log-reason--clamped");
    expect(clampedReason).not.toBeNull();
    expect(clampedReason?.dataset.expanded).toBeUndefined();

    act(() => {
      rowTrigger?.click();
    });
    expect(rowTrigger?.getAttribute("aria-expanded")).toBe("true");
    expect(clampedReason?.dataset.expanded).toBe("true");
  });

  it("windows long log streams above 200 rows when viewport height is available", () => {
    const logs: LogEvent[] = Array.from({ length: 450 }, (_, idx) =>
      makeLog({
        seq: idx + 1,
        message: `Log line #${idx + 1}`,
      }),
    );

    const el = mount(
      <I18nProvider>
        <LiveLogViewer logs={logs} emptyText="No logs" />
      </I18nProvider>,
    );

    const logBox = el.querySelector<HTMLDivElement>('[role="log"]');
    expect(logBox).not.toBeNull();
    if (logBox) {
      Object.defineProperty(logBox, "clientHeight", { configurable: true, value: 360 });
      Object.defineProperty(logBox, "scrollHeight", { configurable: true, value: 450 * 36 });
      logBox.scrollTop = 450 * 36 - 360;
      act(() => {
        logBox.dispatchEvent(new Event("scroll"));
      });
    }

    const renderedLines = el.querySelectorAll(".pl-log-line");
    expect(renderedLines.length).toBeGreaterThan(20);
    expect(renderedLines.length).toBeLessThan(120);
    expect(el.textContent).toContain("Log line #450");
    expect(el.querySelector('[data-log-spacer="top"]')).not.toBeNull();
  });
});
