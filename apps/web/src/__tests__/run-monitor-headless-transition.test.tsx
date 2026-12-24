// @vitest-environment jsdom
import "../test-setup.js";
import { DEFAULT_HEADLESS_POOL_ID } from "@pilot/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveRunItem, FleetDeviceItem, RunSummaryItem } from "../lib/api/types.js";
import { I18nProvider } from "../lib/i18n/index.js";

const mockScreenConsoleMount = vi.fn();
const mockGetRun = vi.fn();
const mockListRuns = vi.fn();
const mockQueryLogs = vi.fn();
const mockGetConfig = vi.fn();

const physicalDevice: FleetDeviceItem = {
  deviceId: "dev-android-1",
  platform: "android",
  name: "Pixel Demo",
  enabled: true,
  connectionStatus: "online",
  hardwareSerial: "SER001",
  transportAddr: "127.0.0.1:5555",
  aliases: [],
  lease: null,
  scrcpyRunning: false,
  scrcpyViewers: 0,
  metadata: {},
  createdAt: 1,
  updatedAt: 1,
};

const headlessActiveRun: ActiveRunItem = {
  runId: "run-headless-1",
  targetKind: "headless",
  targetId: DEFAULT_HEADLESS_POOL_ID,
  runKind: "script",
  label: "Headless Checkin",
  dryRun: false,
  startedAt: Date.now() - 2000,
  steps: [],
};

const headlessFinishedRun: RunSummaryItem = {
  runId: "run-headless-1",
  targetKind: "headless",
  targetId: DEFAULT_HEADLESS_POOL_ID,
  runKind: "script",
  label: "Headless Checkin",
  status: "success",
  startedAt: Date.now() - 2000,
  finishedAt: Date.now(),
  summary: { steps: [] },
};

let storeState: {
  status: { activeRuns: ActiveRunItem[]; queuedRuns: never[] };
  isHeadlessMode: boolean;
  queuedRuns: never[];
  activeInterventions: never[];
  devices: FleetDeviceItem[];
  activeDeviceId: string;
  navigate: ReturnType<typeof vi.fn>;
  monitorOpen: boolean;
  monitorRunId: string | null;
  openMonitor: ReturnType<typeof vi.fn>;
  closeMonitor: ReturnType<typeof vi.fn>;
  pushToast: ReturnType<typeof vi.fn>;
  refreshStatus: ReturnType<typeof vi.fn>;
};

vi.mock("../lib/store.js", () => ({
  useAppStore: () => storeState,
}));

vi.mock("../lib/logs-context.js", () => ({
  useLiveLogs: () => ({
    liveLogs: [],
    getAllLiveLogs: () => [],
    getLogsForRun: () => [],
    clearLiveLogs: vi.fn(),
  }),
}));

vi.mock("../components/device/DeviceScreenConsole.js", () => ({
  DeviceScreenConsole: (props: { deviceId: string }) => {
    mockScreenConsoleMount(props.deviceId);
    return <div data-testid="mock-device-screen" data-device-id={props.deviceId} />;
  },
}));

vi.mock("../components/device/DeviceBatteryIcon.js", () => ({
  DeviceBatteryIcon: () => null,
  useDeviceBattery: () => null,
}));

vi.mock("../components/monitor/ExecutionQueuePanel.js", () => ({
  ExecutionQueuePanel: () => null,
}));

vi.mock("../lib/api/client.js", () => ({
  ApiError: class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  },
  api: {
    getRun: (...args: unknown[]) => mockGetRun(...args),
    listRuns: (...args: unknown[]) => mockListRuns(...args),
    queryLogs: (...args: unknown[]) => mockQueryLogs(...args),
    getConfig: (...args: unknown[]) => mockGetConfig(...args),
    stopRun: vi.fn(),
  },
}));

import { RunMonitorDock } from "../components/monitor/RunMonitorDock.js";

describe("RunMonitorDock headless completion guard", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.setItem("pilotlight:locale", "en-US");
    mockScreenConsoleMount.mockReset();
    mockGetRun.mockReset();
    mockListRuns.mockReset();
    mockQueryLogs.mockReset();
    mockGetConfig.mockReset();

    mockGetConfig.mockResolvedValue({});
    mockQueryLogs.mockResolvedValue({ items: [] });
    mockListRuns.mockResolvedValue({ items: [] });

    storeState = {
      status: { activeRuns: [headlessActiveRun], queuedRuns: [] },
      isHeadlessMode: false,
      queuedRuns: [],
      activeInterventions: [],
      devices: [physicalDevice],
      activeDeviceId: physicalDevice.deviceId,
      navigate: vi.fn(),
      monitorOpen: true,
      monitorRunId: headlessActiveRun.runId,
      openMonitor: vi.fn(),
      closeMonitor: vi.fn(),
      pushToast: vi.fn(),
      refreshStatus: vi.fn(),
    };
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container?.remove();
  });

  it("never mounts DeviceScreenConsole when a headless run completes while a physical device is selected", async () => {
    let resolveGetRun!: (val: { item: RunSummaryItem }) => void;
    mockGetRun.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveGetRun = resolve;
        }),
    );

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    const renderDock = () => (
      <I18nProvider>
        <RunMonitorDock />
      </I18nProvider>
    );

    await act(async () => {
      root.render(renderDock());
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(mockScreenConsoleMount).not.toHaveBeenCalled();

    // Simulate SSE run:updated removing the finished headless run from activeRuns
    // before api.getRun(runId) resolves.
    storeState = {
      ...storeState,
      status: { activeRuns: [], queuedRuns: [] },
    };

    await act(async () => {
      root.render(renderDock());
      await new Promise((r) => setTimeout(r, 20));
    });

    // Must not transiently fall back to idleSelectedDevice and mount DeviceScreenConsole
    expect(mockScreenConsoleMount).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="mock-device-screen"]')).toBeNull();

    // Now resolve api.getRun with the finished headless run
    await act(async () => {
      resolveGetRun({ item: headlessFinishedRun });
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(mockScreenConsoleMount).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="mock-device-screen"]')).toBeNull();
  });

  it("does not mount DeviceScreenConsole before initial run lookup finishes when opened for a finished headless run", async () => {
    let resolveGetRun!: (val: { item: RunSummaryItem }) => void;
    mockGetRun.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveGetRun = resolve;
        }),
    );

    storeState = {
      ...storeState,
      status: { activeRuns: [], queuedRuns: [] },
      monitorRunId: headlessFinishedRun.runId,
    };

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <I18nProvider>
          <RunMonitorDock />
        </I18nProvider>,
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(mockScreenConsoleMount).not.toHaveBeenCalled();

    await act(async () => {
      resolveGetRun({ item: headlessFinishedRun });
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(mockScreenConsoleMount).not.toHaveBeenCalled();
  });
});
