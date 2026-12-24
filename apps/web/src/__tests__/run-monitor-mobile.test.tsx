// @vitest-environment jsdom
import "../test-setup.js";
import { DEFAULT_HEADLESS_POOL_ID, type LogEvent } from "@pilot/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveRunItem, FleetDeviceItem, HumanInterventionEvent } from "../lib/api/types.js";
import { I18nProvider } from "../lib/i18n/index.js";

const mockScreenConsoleProps = vi.fn();
const mockRunDetailDrawerProps = vi.fn();
const mockGetRun = vi.fn();
const mockListRuns = vi.fn();
const mockQueryLogs = vi.fn();
const mockGetConfig = vi.fn();
const mockRunScript = vi.fn();

const physicalDevice: FleetDeviceItem = {
  deviceId: "dev-android-1",
  platform: "android",
  name: "Test-Android",
  enabled: true,
  connectionStatus: "online",
  hardwareSerial: "SER001",
  transportAddr: "192.168.1.100:5555",
  aliases: [],
  lease: null,
  scrcpyRunning: false,
  scrcpyViewers: 0,
  metadata: {},
  createdAt: 1,
  updatedAt: 1,
};

const activeDeviceRun: ActiveRunItem = {
  runId: "run-device-1",
  targetKind: "device",
  targetId: physicalDevice.deviceId,
  runKind: "script",
  label: "Daily Checkin",
  dryRun: false,
  startedAt: Date.now() - 5000,
  currentStepIndex: 1,
  steps: [
    {
      index: 0,
      activityId: "script:s1:a",
      label: "Launch App",
      status: "success",
      completedCount: 1,
      durationMs: 1200,
    },
    {
      index: 1,
      activityId: "script:s1:b",
      label: "Claim Bonus",
      status: "running",
      completedCount: 0,
    },
    {
      index: 2,
      activityId: "script:s1:c",
      label: "Verify Result",
      status: "pending",
      completedCount: 0,
    },
  ],
};

const headlessRun: ActiveRunItem = {
  runId: "run-headless-1",
  targetKind: "headless",
  targetId: DEFAULT_HEADLESS_POOL_ID,
  runKind: "script",
  label: "API Sync",
  dryRun: false,
  startedAt: Date.now() - 3000,
  steps: [],
};

let liveLogsPool: LogEvent[] = [];
let storeState: {
  status: { activeRuns: ActiveRunItem[]; queuedRuns: never[] };
  isHeadlessMode: boolean;
  queuedRuns: never[];
  activeInterventions: HumanInterventionEvent[];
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
    liveLogs: liveLogsPool,
    getAllLiveLogs: () => liveLogsPool,
    getLogsForRun: (runId: string) => liveLogsPool.filter((evt) => evt.runId === runId),
    clearLiveLogs: vi.fn(),
  }),
}));

vi.mock("../components/device/DeviceScreenConsole.js", () => ({
  DeviceScreenConsole: (props: {
    deviceId: string;
    active: boolean;
    defaultInteractive?: boolean;
    suppressInterventionBanner?: boolean;
  }) => {
    mockScreenConsoleProps(props);
    return (
      <div
        data-testid="mock-device-screen"
        data-device-id={props.deviceId}
        data-active={String(props.active)}
        data-default-interactive={String(props.defaultInteractive)}
        data-suppress-intervention={String(props.suppressInterventionBanner)}
      />
    );
  },
}));

vi.mock("../components/device/DeviceBatteryIcon.js", () => ({
  DeviceBatteryIcon: () => null,
  useDeviceBattery: () => null,
}));

vi.mock("../components/monitor/ExecutionQueuePanel.js", () => ({
  ExecutionQueuePanel: () => null,
}));

vi.mock("../components/history/RunDetailDrawer.js", () => ({
  RunDetailDrawer: (props: {
    runId: string | null;
    initialTab?: string;
    aboveModal?: boolean;
    onClose: () => void;
  }) => {
    mockRunDetailDrawerProps(props);
    return (
      <div
        data-testid="mock-run-detail-drawer"
        data-run-id={props.runId ?? ""}
        data-initial-tab={props.initialTab ?? ""}
        data-above-modal={String(Boolean(props.aboveModal))}
      />
    );
  },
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
    runScript: (...args: unknown[]) => mockRunScript(...args),
    stopRun: vi.fn(),
    resumeHumanIntervention: vi.fn(),
  },
}));

import { RunMonitorDock } from "../components/monitor/RunMonitorDock.js";

function mockMobileMatchMedia(matches: boolean): () => void {
  const original = window.matchMedia;
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn((query: string) => ({
      matches:
        query.includes("max-width: 1023px") || query.includes("max-width: 767px") ? matches : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  return () => {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: original,
    });
  };
}

describe("RunMonitorDock mobile experience", () => {
  let container: HTMLDivElement;
  let root: Root;
  let restoreMatchMedia: (() => void) | null = null;

  beforeEach(() => {
    localStorage.setItem("pilotlight:locale", "en-US");
    restoreMatchMedia = mockMobileMatchMedia(true);
    mockScreenConsoleProps.mockReset();
    mockRunDetailDrawerProps.mockReset();
    mockGetRun.mockReset();
    mockListRuns.mockReset();
    mockQueryLogs.mockReset();
    mockGetConfig.mockReset();
    mockRunScript.mockReset();
    mockGetConfig.mockResolvedValue({});
    mockQueryLogs.mockResolvedValue({ items: [] });
    mockListRuns.mockResolvedValue({ items: [] });
    mockRunScript.mockResolvedValue({ item: { runId: "run-device-2", status: "running" } });

    liveLogsPool = [
      {
        seq: 1,
        ts: Date.now() - 2000,
        runId: activeDeviceRun.runId,
        level: "info",
        kind: "action",
        message: "Tapped Claim Bonus button",
      },
      {
        seq: 2,
        ts: Date.now() - 1000,
        runId: activeDeviceRun.runId,
        level: "debug",
        kind: "log",
        message: "Polling screen frame in 120ms",
      },
      {
        seq: 3,
        ts: Date.now() - 500,
        runId: activeDeviceRun.runId,
        level: "info",
        kind: "lifecycle",
        message: "Notification emitted: run.finished (info, summary)",
      },
    ];

    storeState = {
      status: { activeRuns: [activeDeviceRun], queuedRuns: [] },
      isHeadlessMode: false,
      queuedRuns: [],
      activeInterventions: [],
      devices: [physicalDevice],
      activeDeviceId: physicalDevice.deviceId,
      navigate: vi.fn(),
      monitorOpen: true,
      monitorRunId: activeDeviceRun.runId,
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
    restoreMatchMedia?.();
    restoreMatchMedia = null;
  });

  it("defaults to Live Screen tab on mobile, locks touch during active run, and switches to Logs via ticker while pausing stream", async () => {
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

    const dialog = document.body.querySelector("dialog.pl-monitor-modal");
    expect(dialog).toBeTruthy();

    const grid = dialog?.querySelector(".pl-monitor-grid");
    expect(grid?.getAttribute("data-mobile-tab")).toBe("stage");

    const screen = dialog?.querySelector('[data-testid="mock-device-screen"]');
    expect(screen?.getAttribute("data-active")).toBe("true");
    expect(screen?.getAttribute("data-default-interactive")).toBe("false");
    expect(screen?.getAttribute("data-suppress-intervention")).toBe("true");

    // Ticker displays latest non-debug log message and step progress badge
    const ticker = dialog?.querySelector<HTMLButtonElement>(".pl-monitor-live-ticker");
    expect(ticker).toBeTruthy();
    expect(ticker?.textContent).toContain("2/3");
    expect(ticker?.textContent).toContain("Tapped Claim Bonus button");

    // Clicking ticker jumps to Logs & Steps tab and pauses background screen stream
    await act(async () => {
      ticker?.click();
    });

    expect(grid?.getAttribute("data-mobile-tab")).toBe("logs");
    expect(screen?.getAttribute("data-active")).toBe("false");

    // Multi-step timeline starts collapsed on mobile and expands on click
    const stepsToggle = dialog?.querySelector<HTMLButtonElement>(".pl-monitor-steps-toggle");
    expect(stepsToggle?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      stepsToggle?.click();
    });
    expect(stepsToggle?.getAttribute("aria-expanded")).toBe("true");

    // Log filter uses DeviceLogsColumn-style pill popover with level options + Current run only toggle
    const filterTrigger = dialog?.querySelector<HTMLButtonElement>(".pl-stage-pill-select-btn");
    expect(filterTrigger).toBeTruthy();
    await act(async () => {
      filterTrigger?.click();
    });
    const sheetPopover = document.body.querySelector(".pl-popover.pl-popover--sheet");
    expect(sheetPopover).toBeTruthy();
    const onlyCurrentItem = Array.from(
      sheetPopover?.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]') ?? [],
    ).find((b) => b.textContent?.includes("Current run only"));
    expect(onlyCurrentItem?.getAttribute("aria-checked")).toBe("true");

    // Pointerdown inside portaled sheet must not dismiss before click toggles the item
    await act(async () => {
      onlyCurrentItem?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      onlyCurrentItem?.click();
    });
    expect(onlyCurrentItem?.getAttribute("aria-checked")).toBe("false");

    const allOption = Array.from(
      sheetPopover?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [],
    ).find((b) => b.textContent?.includes("All"));
    expect(allOption).toBeTruthy();
    await act(async () => {
      allOption?.click();
    });
    expect(document.body.querySelector(".pl-popover.pl-popover--sheet")).toBeNull();
    expect(filterTrigger?.textContent).toContain("All");
  });

  it("shows unified top human-intervention banner across tabs with Open Screen action", async () => {
    storeState = {
      ...storeState,
      activeInterventions: [
        {
          id: "hi-1",
          runId: activeDeviceRun.runId,
          deviceId: physicalDevice.deviceId,
          title: "Captcha Verification",
          message: "Please complete the verification on screen",
          status: "waiting",
          requestedAt: Date.now() - 1000,
          expiresAt: Date.now() + 120_000,
        },
      ],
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

    const dialog = document.body.querySelector("dialog.pl-monitor-modal");
    const logsTabBtn = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [],
    ).find((b) => b.textContent?.includes("Logs"));
    expect(logsTabBtn).toBeTruthy();

    await act(async () => {
      logsTabBtn?.click();
    });

    const banner = dialog?.querySelector(".pl-monitor-mobile-human");
    expect(banner?.textContent).toContain("Captcha Verification");
    const openScreenBtn = Array.from(
      banner?.querySelectorAll<HTMLButtonElement>("button") ?? [],
    ).find((b) => b.textContent?.includes("Open Screen"));
    expect(openScreenBtn).toBeTruthy();

    await act(async () => {
      openScreenBtn?.click();
    });
    expect(dialog?.querySelector(".pl-monitor-grid")?.getAttribute("data-mobile-tab")).toBe(
      "stage",
    );
  });

  it("hides mobile view tabs and defaults to logs for headless runs", async () => {
    storeState = {
      ...storeState,
      status: { activeRuns: [headlessRun], queuedRuns: [] },
      monitorRunId: headlessRun.runId,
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

    const dialog = document.body.querySelector("dialog.pl-monitor-modal");
    expect(dialog?.querySelector(".pl-monitor-mobile-tabs")).toBeNull();
    expect(dialog?.querySelector(".pl-monitor-live-ticker")).toBeNull();
    expect(dialog?.querySelector(".pl-monitor-grid")?.getAttribute("data-mobile-tab")).toBe("logs");
    expect(dialog?.querySelector('[data-testid="mock-device-screen"]')).toBeNull();
  });

  it("supports direct failure replay drawer and one-tap rerun for finished device runs", async () => {
    const failedRun = {
      runId: "run-failed-1",
      targetKind: "device" as const,
      targetId: physicalDevice.deviceId,
      runKind: "script",
      scriptId: "demo-checkin",
      entryId: "daily",
      label: "Demo Checkin",
      status: "failed" as const,
      startedAt: Date.now() - 8000,
      finishedAt: Date.now() - 2000,
      summary: {
        hasFailureSnapshot: true,
        steps: [
          {
            activityId: "script:demo-checkin:daily",
            label: "Daily",
            status: "failed" as const,
            completedCount: 0,
            error: "Button not found",
          },
        ],
      },
    };
    mockGetRun.mockResolvedValue({ item: failedRun });
    storeState = {
      ...storeState,
      status: { activeRuns: [], queuedRuns: [] },
      monitorRunId: failedRun.runId,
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
      await new Promise((r) => setTimeout(r, 30));
    });

    const dialog = document.body.querySelector("dialog.pl-monitor-modal");
    const replayBtn = dialog?.querySelector<HTMLButtonElement>(
      '.pl-monitor-header-mobile-action[aria-label="Open Replay"]',
    );
    expect(replayBtn).toBeTruthy();

    await act(async () => {
      replayBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    const drawer = document.body.querySelector('[data-testid="mock-run-detail-drawer"]');
    expect(drawer?.getAttribute("data-run-id")).toBe("run-failed-1");
    expect(drawer?.getAttribute("data-initial-tab")).toBe("replay");
    expect(drawer?.getAttribute("data-above-modal")).toBe("true");

    const rerunBtn = dialog?.querySelector<HTMLButtonElement>(
      '.pl-monitor-header-mobile-action[aria-label="Rerun"]',
    );
    expect(rerunBtn).toBeTruthy();

    await act(async () => {
      rerunBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(mockRunScript).toHaveBeenCalledWith("demo-checkin", {
      targetKind: "device",
      targetId: physicalDevice.deviceId,
      entryId: "daily",
    });
    expect(storeState.openMonitor).toHaveBeenCalledWith("run-device-2");
  });
});
