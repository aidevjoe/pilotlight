// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveRunItem, StatusPayload } from "../lib/api/types.js";

const mockGetStatus = vi.fn();
const mockGetConfig = vi.fn();
const mockListDevices = vi.fn();

vi.mock("../lib/auth-context.js", () => ({
  useAuth: () => ({ canFetchProtected: true }),
}));

vi.mock("../lib/logs-context.js", () => ({
  useLogsActions: () => ({
    appendLiveLog: vi.fn(),
    getLastSeq: () => 0,
  }),
}));

vi.mock("../lib/sse.js", () => ({
  useSseLogStream: () => true,
}));

vi.mock("../lib/api/client.js", () => ({
  api: {
    getStatus: () => mockGetStatus(),
    getConfig: () => mockGetConfig(),
    listDevices: () => mockListDevices(),
    saveConfig: vi.fn().mockResolvedValue({}),
  },
}));

import { AppStoreProvider, useAppStore } from "../lib/store.js";

function makeStatus(activeRuns: ActiveRunItem[]): StatusPayload {
  return {
    version: "0.16.1",
    mode: "full",
    devices: { enabled: true, total: 1, online: 1 },
    activeRuns,
    queuedRuns: [],
    activeInterventions: [],
    pendingApprovalsCount: 0,
  } as unknown as StatusPayload;
}

function makePatrolRun(runId: string, startedAt: number): ActiveRunItem {
  return {
    runId,
    targetKind: "device",
    targetId: "dev-1",
    runKind: "patrol",
    label: `Patrol ${runId}`,
    dryRun: false,
    startedAt,
    steps: [],
  };
}

function StoreProbe({ onStore }: { onStore: (store: ReturnType<typeof useAppStore>) => void }) {
  onStore(useAppStore());
  return null;
}

describe("AppStore autoOpenMonitor for background patrol runs", () => {
  let container: HTMLDivElement;
  let root: Root;
  let latestStore: ReturnType<typeof useAppStore> | null = null;
  const captureStore = (store: ReturnType<typeof useAppStore>) => {
    latestStore = store;
  };

  beforeEach(() => {
    localStorage.clear();
    latestStore = null;
    mockGetStatus.mockReset();
    mockGetConfig.mockReset();
    mockListDevices.mockReset();

    mockGetConfig.mockResolvedValue({ console: { autoCheckUpdates: false, locale: "en-US" } });
    mockListDevices.mockResolvedValue({ items: [] });

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container?.remove();
  });

  it("auto-opens monitor when a new patrol run starts and does not re-open after manual close", async () => {
    localStorage.setItem("pilot.autoOpenMonitor", "true");
    const initialRun = makePatrolRun("patrol-existing", 1000);
    const nextRun = makePatrolRun("patrol-new-1", 2000);
    const thirdRun = makePatrolRun("patrol-new-2", 3000);

    mockGetStatus.mockResolvedValueOnce(makeStatus([initialRun]));

    await act(async () => {
      root.render(
        <AppStoreProvider>
          <StoreProbe onStore={captureStore} />
        </AppStoreProvider>,
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    // Existing active run on initial load should not pop open the monitor.
    expect(latestStore?.monitorOpen).toBe(false);
    expect(latestStore?.monitorRunId).toBeNull();

    // A newly started background patrol run appears on status refresh -> auto-open.
    mockGetStatus.mockResolvedValueOnce(makeStatus([initialRun, nextRun]));
    await act(async () => {
      await latestStore?.refreshStatus();
    });
    expect(latestStore?.monitorOpen).toBe(true);
    expect(latestStore?.monitorRunId).toBe("patrol-new-1");

    // User closes the monitor while patrol-new-1 is still running -> subsequent poll must not re-open.
    act(() => {
      latestStore?.closeMonitor();
    });
    expect(latestStore?.monitorOpen).toBe(false);

    mockGetStatus.mockResolvedValueOnce(makeStatus([nextRun]));
    await act(async () => {
      await latestStore?.refreshStatus();
    });
    expect(latestStore?.monitorOpen).toBe(false);

    // Another patrol run starts later -> auto-open for the new runId.
    mockGetStatus.mockResolvedValueOnce(makeStatus([thirdRun]));
    await act(async () => {
      await latestStore?.refreshStatus();
    });
    expect(latestStore?.monitorOpen).toBe(true);
    expect(latestStore?.monitorRunId).toBe("patrol-new-2");
  });

  it("does not auto-open monitor for new patrol runs when autoOpenMonitor is disabled", async () => {
    localStorage.setItem("pilot.autoOpenMonitor", "false");
    const nextRun = makePatrolRun("patrol-off-1", 2000);

    mockGetStatus.mockResolvedValueOnce(makeStatus([]));

    await act(async () => {
      root.render(
        <AppStoreProvider>
          <StoreProbe onStore={captureStore} />
        </AppStoreProvider>,
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    mockGetStatus.mockResolvedValueOnce(makeStatus([nextRun]));
    await act(async () => {
      await latestStore?.refreshStatus();
    });

    expect(latestStore?.monitorOpen).toBe(false);
    expect(latestStore?.monitorRunId).toBeNull();
  });

  it("skips auto-open only for runs on the currently viewed device on the devices page", async () => {
    localStorage.setItem("pilot.autoOpenMonitor", "true");
    window.location.hash = "#/devices/dev-1";
    const patrolSameDevice = makePatrolRun("patrol-dev-1", 2000);
    const patrolOtherDevice: ActiveRunItem = {
      ...makePatrolRun("patrol-dev-2", 3000),
      targetId: "dev-2",
    };
    const patrolHeadless: ActiveRunItem = {
      ...makePatrolRun("patrol-headless", 4000),
      targetKind: "headless",
      targetId: "headless:default",
    };

    mockGetStatus.mockResolvedValueOnce(makeStatus([]));

    await act(async () => {
      root.render(
        <AppStoreProvider>
          <StoreProbe onStore={captureStore} />
        </AppStoreProvider>,
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(latestStore?.tab).toBe("devices");

    // Patrol on the currently viewed device (dev-1) -> must not pop up monitor.
    mockGetStatus.mockResolvedValueOnce(makeStatus([patrolSameDevice]));
    await act(async () => {
      await latestStore?.refreshStatus();
    });
    expect(latestStore?.monitorOpen).toBe(false);
    expect(latestStore?.monitorRunId).toBeNull();

    // Patrol on another device (dev-2) while viewing dev-1 -> auto-opens monitor.
    mockGetStatus.mockResolvedValueOnce(makeStatus([patrolSameDevice, patrolOtherDevice]));
    await act(async () => {
      await latestStore?.refreshStatus();
    });
    expect(latestStore?.monitorOpen).toBe(true);
    expect(latestStore?.monitorRunId).toBe("patrol-dev-2");

    // Close monitor and switch to device wall: physical device runs stay suppressed, headless still opens.
    act(() => {
      latestStore?.closeMonitor();
      latestStore?.navigate("devices", "wall");
    });
    const patrolOnWall: ActiveRunItem = {
      ...makePatrolRun("patrol-wall-dev-2", 3500),
      targetId: "dev-2",
    };
    mockGetStatus.mockResolvedValueOnce(makeStatus([patrolOnWall]));
    await act(async () => {
      await latestStore?.refreshStatus();
    });
    expect(latestStore?.monitorOpen).toBe(false);

    mockGetStatus.mockResolvedValueOnce(makeStatus([patrolOnWall, patrolHeadless]));
    await act(async () => {
      await latestStore?.refreshStatus();
    });
    expect(latestStore?.monitorOpen).toBe(true);
    expect(latestStore?.monitorRunId).toBe("patrol-headless");

    window.location.hash = "";
  });

  it("auto-switches when monitor is open on a finished run, but does not interrupt an active run", async () => {
    localStorage.setItem("pilot.autoOpenMonitor", "true");
    const run1 = makePatrolRun("patrol-run-1", 1000);
    const run2 = makePatrolRun("patrol-run-2", 2000);
    const run3 = makePatrolRun("patrol-run-3", 3000);
    const run4 = makePatrolRun("patrol-run-4", 4000);

    mockGetStatus.mockResolvedValueOnce(makeStatus([]));

    await act(async () => {
      root.render(
        <AppStoreProvider>
          <StoreProbe onStore={captureStore} />
        </AppStoreProvider>,
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    // First patrol starts -> opens monitor on patrol-run-1.
    mockGetStatus.mockResolvedValueOnce(makeStatus([run1]));
    await act(async () => {
      await latestStore?.refreshStatus();
    });
    expect(latestStore?.monitorOpen).toBe(true);
    expect(latestStore?.monitorRunId).toBe("patrol-run-1");

    // Second patrol starts while patrol-run-1 is still active -> do not interrupt.
    mockGetStatus.mockResolvedValueOnce(makeStatus([run1, run2]));
    await act(async () => {
      await latestStore?.refreshStatus();
    });
    expect(latestStore?.monitorOpen).toBe(true);
    expect(latestStore?.monitorRunId).toBe("patrol-run-1");

    // patrol-run-1 has finished and patrol-run-3 starts -> switch monitor to patrol-run-3.
    mockGetStatus.mockResolvedValueOnce(makeStatus([run3]));
    await act(async () => {
      await latestStore?.refreshStatus();
    });
    expect(latestStore?.monitorOpen).toBe(true);
    expect(latestStore?.monitorRunId).toBe("patrol-run-3");

    // Monitor opened with no pinned runId while idle -> switches when patrol-run-4 starts.
    act(() => {
      latestStore?.openMonitor();
    });
    mockGetStatus.mockResolvedValueOnce(makeStatus([run4]));
    await act(async () => {
      await latestStore?.refreshStatus();
    });
    expect(latestStore?.monitorOpen).toBe(true);
    expect(latestStore?.monitorRunId).toBe("patrol-run-4");
  });

  it("does not auto-open or auto-switch when another modal or drawer dialog is open", async () => {
    localStorage.setItem("pilot.autoOpenMonitor", "true");
    const run1 = makePatrolRun("patrol-blocked-1", 1000);
    const run2 = makePatrolRun("patrol-blocked-2", 2000);

    mockGetStatus.mockResolvedValueOnce(makeStatus([]));

    await act(async () => {
      root.render(
        <AppStoreProvider>
          <StoreProbe onStore={captureStore} />
        </AppStoreProvider>,
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    const editorDialog = document.createElement("dialog");
    editorDialog.setAttribute("open", "");
    editorDialog.className = "pl-modal";
    document.body.appendChild(editorDialog);

    try {
      // Another modal is open -> skip auto-open.
      mockGetStatus.mockResolvedValueOnce(makeStatus([run1]));
      await act(async () => {
        await latestStore?.refreshStatus();
      });
      expect(latestStore?.monitorOpen).toBe(false);

      // Closing the modal does not retroactively pop open the already-seen run.
      editorDialog.remove();
      mockGetStatus.mockResolvedValueOnce(makeStatus([run1]));
      await act(async () => {
        await latestStore?.refreshStatus();
      });
      expect(latestStore?.monitorOpen).toBe(false);

      // Monitor is open on a finished run, with a detail drawer stacked on top -> skip auto-switch.
      act(() => {
        latestStore?.openMonitor("patrol-finished");
      });
      const detailDrawer = document.createElement("dialog");
      detailDrawer.setAttribute("open", "");
      detailDrawer.className = "pl-drawer";
      document.body.appendChild(detailDrawer);

      try {
        mockGetStatus.mockResolvedValueOnce(makeStatus([run2]));
        await act(async () => {
          await latestStore?.refreshStatus();
        });
        expect(latestStore?.monitorOpen).toBe(true);
        expect(latestStore?.monitorRunId).toBe("patrol-finished");
      } finally {
        detailDrawer.remove();
      }
    } finally {
      editorDialog.remove();
    }
  });

  it("falls back to activeDeviceId or first device when devices route subTab is stale", async () => {
    localStorage.setItem("pilot.autoOpenMonitor", "true");
    window.location.hash = "#/devices/deleted-dev";
    mockListDevices.mockResolvedValue({
      items: [
        { deviceId: "dev-1", enabled: true },
        { deviceId: "dev-2", enabled: true },
      ],
    });
    mockGetStatus.mockResolvedValueOnce(makeStatus([]));

    await act(async () => {
      root.render(
        <AppStoreProvider>
          <StoreProbe onStore={captureStore} />
        </AppStoreProvider>,
      );
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(latestStore?.devices).toHaveLength(2);

    // Stale hash subTab falls back to devices[0] (dev-1) -> dev-1 run is suppressed.
    mockGetStatus.mockResolvedValueOnce(makeStatus([makePatrolRun("patrol-fallback-1", 1000)]));
    await act(async () => {
      await latestStore?.refreshStatus();
    });
    expect(latestStore?.monitorOpen).toBe(false);

    // Run on dev-2 still auto-opens because dev-1 is the fallback viewed device.
    mockGetStatus.mockResolvedValueOnce(
      makeStatus([{ ...makePatrolRun("patrol-fallback-2", 2000), targetId: "dev-2" }]),
    );
    await act(async () => {
      await latestStore?.refreshStatus();
    });
    expect(latestStore?.monitorOpen).toBe(true);
    expect(latestStore?.monitorRunId).toBe("patrol-fallback-2");

    // When activeDeviceId is dev-2, stale hash subTab falls back to dev-2.
    act(() => {
      latestStore?.closeMonitor();
      latestStore?.setActiveDeviceId("dev-2");
    });
    mockGetStatus.mockResolvedValueOnce(
      makeStatus([{ ...makePatrolRun("patrol-fallback-3", 3000), targetId: "dev-2" }]),
    );
    await act(async () => {
      await latestStore?.refreshStatus();
    });
    expect(latestStore?.monitorOpen).toBe(false);

    mockGetStatus.mockResolvedValueOnce(makeStatus([makePatrolRun("patrol-fallback-4", 4000)]));
    await act(async () => {
      await latestStore?.refreshStatus();
    });
    expect(latestStore?.monitorOpen).toBe(true);
    expect(latestStore?.monitorRunId).toBe("patrol-fallback-4");

    window.location.hash = "";
  });
});
