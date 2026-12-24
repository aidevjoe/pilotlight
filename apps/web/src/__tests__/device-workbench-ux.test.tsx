// @vitest-environment jsdom
import "../test-setup.js";
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceScreenConsoleHandle } from "../components/device/DeviceScreenConsole.js";
import { api } from "../lib/api/client.js";
import type { ActiveRunItem, FleetDeviceItem, RunSummaryItem } from "../lib/api/types.js";
import { I18nProvider } from "../lib/i18n/index.js";
import { DeviceListRail } from "../pages/devices/DeviceListRail.js";
import { DeviceLogsColumn } from "../pages/devices/DeviceLogsColumn.js";
import { DeviceStageColumn } from "../pages/devices/DeviceStageColumn.js";
import type { QuickRunGroup } from "../pages/devices/types.js";

const mockStore = {
  pushToast: vi.fn(),
  refreshStatus: vi.fn().mockResolvedValue(undefined),
  isHeadlessMode: false,
  activeRuns: [] as ActiveRunItem[],
  queuedRuns: [],
  activeInterventions: [],
};

vi.mock("../lib/store.js", () => ({
  useAppStore: () => mockStore,
}));

vi.mock("../lib/logs-context.js", () => ({
  useLiveLogs: () => ({
    getAllLiveLogs: () => [],
    getLogsForRun: () => [],
  }),
}));

vi.mock("../components/device/DeviceBatteryIcon.js", () => ({
  DeviceBatteryIcon: () => null,
  useDeviceBattery: () => null,
}));

vi.mock("../components/device/DeviceScreenConsole.js", async () => {
  const React = await import("react");
  const DeviceScreenConsole = React.forwardRef((_props, _ref) =>
    React.createElement("div", { "data-testid": "mock-console" }),
  );
  return {
    DeviceScreenConsole,
  };
});

vi.mock("../components/history/RunDetailDrawer.js", async () => {
  const React = await import("react");
  return {
    RunDetailDrawer: (props: {
      runId: string | null;
      initialRun?: RunSummaryItem | null;
      initialTab?: string;
      onClose: () => void;
    }) =>
      React.createElement(
        "div",
        {
          "data-testid": "mock-run-detail-drawer",
          "data-tab": props.initialTab ?? "logs",
        },
        props.runId ?? "",
      ),
  };
});

function makeDevice(overrides: Partial<FleetDeviceItem>): FleetDeviceItem {
  return {
    deviceId: "android:dev-1",
    name: "Phone One",
    platform: "android",
    transportAddr: "adb-01:5555",
    enabled: true,
    aliases: [],
    metadata: {},
    createdAt: 1,
    updatedAt: 1,
    lease: null,
    scrcpyRunning: false,
    scrcpyViewers: 0,
    connectionStatus: "online",
    ...overrides,
  };
}

describe("Device workbench UX optimizations", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("pilotlight:locale", "en-US");
    vi.restoreAllMocks();
    mockStore.pushToast = vi.fn();
    mockStore.refreshStatus = vi.fn().mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container?.remove();
  });

  it("shows status badge, failure replay, rerun, stop, and CopyButton in DeviceLogsColumn", async () => {
    const dev = makeDevice({ deviceId: "android:logs-1", name: "Logs Phone" });
    const failedRun: RunSummaryItem = {
      runId: "run-fail-1",
      targetKind: "device",
      targetId: dev.deviceId,
      runKind: "script",
      scriptId: "demo.checkin",
      label: "Daily Check-in",
      status: "failed",
      startedAt: Date.now() - 12_000,
      finishedAt: Date.now() - 4_000,
      summary: {
        hasFailureSnapshot: true,
      },
    };
    const listRunsSpy = vi
      .spyOn(api, "listRuns")
      .mockResolvedValue({ items: [failedRun] } as never);
    vi.spyOn(api, "queryLogs").mockResolvedValue({
      items: [
        {
          seq: 1,
          ts: Date.now() - 5_000,
          level: "error",
          kind: "action",
          targetKind: "device",
          targetId: dev.deviceId,
          runId: failedRun.runId,
          message: "Element not found",
        },
      ],
    } as never);
    const rerunSpy = vi.spyOn(api, "runScript").mockResolvedValue({
      ok: true,
      item: { runId: "run-retry-2", status: "running" },
    } as never);
    const stopSpy = vi.spyOn(api, "stopRun").mockResolvedValue({ ok: true } as never);

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceLogsColumn
            selectedDev={dev}
            deviceActiveRun={null}
            activeTab="run"
            onTabChange={vi.fn()}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    // Uses canonical CopyButton
    expect(container.querySelector(".pl-copy-btn")).not.toBeNull();
    // Banner shows status + failure replay + rerun buttons
    const banner = container.querySelector<HTMLElement>(".pl-log-run-banner");
    expect(banner?.textContent).toContain("Daily Check-in");
    expect(banner?.textContent).toContain("Failed");

    const replayBtn = banner?.querySelector<HTMLButtonElement>('button[aria-label="Open Replay"]');
    expect(replayBtn).not.toBeNull();
    await act(async () => {
      replayBtn?.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      const drawer = container.querySelector('[data-testid="mock-run-detail-drawer"]');
      expect(drawer?.getAttribute("data-tab")).toBe("replay");
    });

    const rerunBtn = banner?.querySelector<HTMLButtonElement>('button[aria-label="Rerun"]');
    expect(rerunBtn).not.toBeNull();
    await act(async () => {
      rerunBtn?.click();
      await Promise.resolve();
    });
    expect(rerunSpy).toHaveBeenCalledWith(
      "demo.checkin",
      expect.objectContaining({ targetKind: "device", targetId: dev.deviceId }),
    );

    // Switching run -> logcat -> run must not re-fetch idle history unnecessarily
    expect(listRunsSpy).toHaveBeenCalledTimes(1);
    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceLogsColumn
            selectedDev={dev}
            deviceActiveRun={null}
            activeTab="logcat"
            onTabChange={vi.fn()}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });
    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceLogsColumn
            selectedDev={dev}
            deviceActiveRun={null}
            activeTab="run"
            onTabChange={vi.fn()}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });
    expect(listRunsSpy).toHaveBeenCalledTimes(1);

    // Active run displays Stop button in the banner
    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceLogsColumn
            selectedDev={dev}
            deviceActiveRun={{
              runId: "run-live-9",
              targetKind: "device",
              targetId: dev.deviceId,
              runKind: "script",
              label: "Live Task",
              startedAt: Date.now() - 3_000,
              dryRun: false,
            }}
            activeTab="run"
            onTabChange={vi.fn()}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });
    const stopBtn = container.querySelector<HTMLButtonElement>(
      '.pl-log-run-banner button[aria-label="Stop"]',
    );
    expect(stopBtn).not.toBeNull();
    await act(async () => {
      stopBtn?.click();
      await Promise.resolve();
    });
    expect(stopSpy).toHaveBeenCalledWith("run-live-9");
  });

  it("resets quickRunFilter when switching the selected device in DeviceListRail", async () => {
    const devA = makeDevice({ deviceId: "android:a", name: "Phone A" });
    const devB = makeDevice({ deviceId: "ios:b", name: "iPhone B", platform: "ios" });
    const groupsA: QuickRunGroup[] = [
      {
        key: "g1",
        items: Array.from({ length: 6 }, (_, i) => ({
          key: `s-${i}`,
          scriptId: `s-${i}`,
          title: i === 0 ? "Alpha Task" : `Task ${i}`,
          name: i === 0 ? "Alpha Task" : `Task ${i}`,
        })),
      },
    ];
    const groupsB: QuickRunGroup[] = [
      {
        key: "g2",
        items: [
          {
            key: "ios-only",
            scriptId: "ios-only",
            title: "Safari Sync",
            name: "Safari Sync",
          },
        ],
      },
    ];

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    const idleState = () => ({
      busy: false,
      runningCount: 0,
      queuedCount: 0,
      runIds: [],
      queuedRunIds: [],
      label: "Run",
      stopLabel: "Stop",
      cancelQueueLabel: "Cancel",
    });

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceListRail
            devices={[devA, devB]}
            selectedDev={devA}
            activeRuns={[]}
            queuedRuns={[]}
            activeInterventions={[]}
            quickRunGroups={groupsA}
            stoppingKey={null}
            getQuickRunState={idleState}
            onAddDevice={vi.fn()}
            onSelectDevice={vi.fn()}
            onEditDevice={vi.fn()}
            onNavigateAutomation={vi.fn()}
            onQuickRun={vi.fn()}
            onStopQuickRuns={vi.fn()}
          />
        </I18nProvider>,
      );
    });

    const input = container.querySelector<HTMLInputElement>(".pl-quickrun-filter input");
    expect(input).not.toBeNull();
    await act(async () => {
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(input, "Alpha");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    expect(container.textContent).toContain("Alpha Task");
    expect(container.textContent).not.toContain("Task 5");

    // Switch to devB -> stale "Alpha" filter must clear so "Safari Sync" is visible
    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceListRail
            devices={[devA, devB]}
            selectedDev={devB}
            activeRuns={[]}
            queuedRuns={[]}
            activeInterventions={[]}
            quickRunGroups={groupsB}
            stoppingKey={null}
            getQuickRunState={idleState}
            onAddDevice={vi.fn()}
            onSelectDevice={vi.fn()}
            onEditDevice={vi.fn()}
            onNavigateAutomation={vi.fn()}
            onQuickRun={vi.fn()}
            onStopQuickRuns={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    expect(container.textContent).toContain("Safari Sync");
  });

  it("renders a device switcher popover in DeviceStageColumn only when the left rail is collapsed", async () => {
    const devA = makeDevice({ deviceId: "android:a", name: "Phone A" });
    const devB = makeDevice({ deviceId: "android:b", name: "Phone B" });
    const onSelectDevice = vi.fn();
    const consoleRef = createRef<DeviceScreenConsoleHandle | null>();

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    const renderStage = (railCollapsed: boolean) =>
      act(async () => {
        root.render(
          <I18nProvider>
            <DeviceStageColumn
              selectedDev={devA}
              devices={[devA, devB]}
              activeRuns={[]}
              activeInterventions={[]}
              onSelectDevice={onSelectDevice}
              appConfig={null}
              monitorOpen={false}
              hasActiveRun={false}
              streamPaused={false}
              railCollapsed={railCollapsed}
              screenConsoleRef={consoleRef}
              onPausedChange={vi.fn()}
              onOpenCastingSettings={vi.fn()}
              onScriptCreated={vi.fn()}
            />
          </I18nProvider>,
        );
      });

    await renderStage(false);
    expect(container.querySelector(".pl-stage-device-switcher")).toBeNull();

    await renderStage(true);
    const trigger = container.querySelector<HTMLButtonElement>(".pl-stage-device-switcher");
    expect(trigger).not.toBeNull();
    // Valid HTML heading semantics: h2 wraps the button, never nested inside button
    expect(trigger?.querySelector("h2")).toBeNull();
    expect(trigger?.closest("h2")).not.toBeNull();

    await act(async () => {
      trigger?.click();
    });
    const phoneBItem = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'),
    ).find((el) => el.textContent?.includes("Phone B"));
    expect(phoneBItem).toBeDefined();

    await act(async () => {
      phoneBItem?.click();
    });
    expect(onSelectDevice).toHaveBeenCalledWith(devB);
  });
});
