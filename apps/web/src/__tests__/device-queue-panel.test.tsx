// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DeviceQueuePanel } from "../components/monitor/DeviceQueuePanel.js";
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
  deviceId: "",
  targetType: "headless",
  runKind: "script",
  label: "headless job",
  dryRun: false,
  queuedAt: 1,
  queuePosition: 0,
};

const deviceItem: QueuedRunItem = {
  runId: "run-2",
  deviceId: "device-1",
  targetType: "device",
  runKind: "script",
  label: "device job",
  dryRun: false,
  queuedAt: 1,
  queuePosition: 0,
};

describe("DeviceQueuePanel section aria-label by target type", () => {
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
    props: Parameters<typeof DeviceQueuePanel>[0],
  ): Promise<void> {
    localStorage.setItem("pilotlight:locale", locale);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    // Keep dynamic en-US message load and every state update inside act.
    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceQueuePanel {...props} />
        </I18nProvider>,
      );
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(sectionLabel()).toBe(expectedLabel);
  }

  it("uses the server(headless) label for a headless queue in zh-CN", async () => {
    await mount("zh-CN", "Headless 待执行任务队列", {
      deviceId: "",
      targetType: "headless",
      items: [headlessItem],
    });
  });

  it("uses the device label for a device queue in zh-CN", async () => {
    await mount("zh-CN", "设备待执行任务队列", {
      deviceId: "device-1",
      targetType: "device",
      items: [deviceItem],
    });
  });

  it("uses the server(headless) label in en-US", async () => {
    await mount("en-US", "Headless pending task queue", {
      deviceId: "",
      targetType: "headless",
      items: [headlessItem],
    });
  });

  it("keeps the correct label in the collapsed variant", async () => {
    // collapsible=true starts expanded=false, i.e. the collapsed section is rendered.
    await mount("zh-CN", "Headless 待执行任务队列", {
      deviceId: "",
      targetType: "headless",
      items: [headlessItem],
      collapsible: true,
    });
  });
});
