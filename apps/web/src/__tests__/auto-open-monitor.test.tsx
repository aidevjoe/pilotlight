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
});
