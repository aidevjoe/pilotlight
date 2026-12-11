// @vitest-environment jsdom
import "../test-setup.js";
import { DEFAULT_HEADLESS_POOL_ID } from "@pilot/contracts";
import { act } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ExecutionQueuePanel } from "../components/monitor/ExecutionQueuePanel.js";
import type { QueuedRunItem } from "../lib/api/types.js";
import { I18nProvider } from "../lib/i18n/index.js";

vi.mock("../lib/store.js", () => ({
  useAppStore: () => ({
    queuedRuns: [],
    pushToast: vi.fn(),
    refreshStatus: vi.fn(),
  }),
}));

const headlessItem: QueuedRunItem = {
  runId: "run-1",
  targetKind: "headless",
  targetId: DEFAULT_HEADLESS_POOL_ID,
  runKind: "script",
  label: "headless job",
  dryRun: false,
  queuedAt: 1,
  queuePosition: 0,
};

const deviceItem: QueuedRunItem = {
  runId: "run-2",
  targetKind: "device",
  targetId: "device-1",
  runKind: "script",
  label: "device job",
  dryRun: false,
  queuedAt: 1,
  queuePosition: 0,
};

describe("ExecutionQueuePanel section aria-label by target kind", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(async () => {
    // Pre-warm the dynamically imported en-US message bundle so mounts render synchronously.
    await import("../lib/i18n/locales/en-US.js");
  });

  beforeEach(() => {
    localStorage.setItem("pilotlight:locale", "zh-CN");
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container?.remove();
  });

  function sectionLabel(): string | null {
    return container.querySelector("section")?.getAttribute("aria-label") ?? null;
  }

  async function mount(
    locale: "zh-CN" | "en-US",
    expectedLabel: string,
    props: Parameters<typeof ExecutionQueuePanel>[0],
  ): Promise<void> {
    localStorage.setItem("pilotlight:locale", locale);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    // Keep dynamic en-US message load and every state update inside act.
    await act(async () => {
      root.render(
        <I18nProvider>
          <ExecutionQueuePanel {...props} />
        </I18nProvider>,
      );
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(sectionLabel()).toBe(expectedLabel);
  }

  it("uses the server(headless) label for a headless queue in zh-CN", async () => {
    await mount("zh-CN", "Headless 待执行任务队列", {
      targetId: DEFAULT_HEADLESS_POOL_ID,
      targetKind: "headless",
      items: [headlessItem],
    });
  });

  it("uses the device label for a device queue in zh-CN", async () => {
    await mount("zh-CN", "设备待执行任务队列", {
      targetId: "device-1",
      targetKind: "device",
      items: [deviceItem],
    });
  });

  it("uses the server(headless) label in en-US", async () => {
    await mount("en-US", "Headless pending task queue", {
      targetId: DEFAULT_HEADLESS_POOL_ID,
      targetKind: "headless",
      items: [headlessItem],
    });
  });

  it("keeps the correct label in the collapsed variant", async () => {
    // collapsible=true starts expanded=false, i.e. the collapsed section is rendered.
    await mount("zh-CN", "Headless 待执行任务队列", {
      targetId: DEFAULT_HEADLESS_POOL_ID,
      targetKind: "headless",
      items: [headlessItem],
      collapsible: true,
    });
  });
});
