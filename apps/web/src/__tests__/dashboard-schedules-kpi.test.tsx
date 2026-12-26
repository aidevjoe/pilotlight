// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../lib/i18n/index.js";

const mockListRuns = vi.fn();
const mockListSchedules = vi.fn();
const mockPreviewSchedules = vi.fn();
const mockListPatrols = vi.fn();
const mockListScripts = vi.fn();

vi.mock("../lib/api/client.js", () => ({
  api: {
    listRuns: (...args: unknown[]) => mockListRuns(...args),
    listSchedules: () => mockListSchedules(),
    previewSchedules: () => mockPreviewSchedules(),
    listPatrols: () => mockListPatrols(),
    listScripts: () => mockListScripts(),
  },
}));

const mockStore = {
  status: {
    activeRuns: [],
    devices: { persistedCount: 1 },
    scripts: { count: 1 },
  },
  isHeadlessMode: false,
  activeRuns: [],
  queuedRuns: [],
  approvalVersion: 0,
  devices: [
    {
      deviceId: "android:dev-1",
      platform: "android",
      name: "Phone 1",
      enabled: true,
      lease: null,
      connectionStatus: "connected",
    },
  ],
  devicesLoading: false,
  refreshDevices: vi.fn(),
  refreshStatus: vi.fn(),
  pushToast: vi.fn(),
  setTab: vi.fn(),
  navigate: vi.fn(),
  openMonitor: vi.fn(),
};

vi.mock("../lib/store.js", () => ({
  useAppStore: () => mockStore,
}));

vi.mock("../components/approvals/PendingApprovalsSection.js", () => ({
  PendingApprovalsSection: () => null,
}));
vi.mock("../components/dashboard/FleetBatchPanel.js", () => ({
  FleetBatchPanel: () => null,
}));
vi.mock("../components/dashboard/TaskHealthBoard.js", () => ({
  TaskHealthBoard: () => null,
}));
vi.mock("../components/history/RunHistoryTable.js", () => ({
  RunHistoryTable: () => null,
}));
vi.mock("../components/monitor/ExecutionQueuePanel.js", () => ({
  ExecutionQueuePanel: () => null,
}));

import { DashboardPage } from "../pages/DashboardPage.js";

describe("DashboardPage Schedules & Patrols KPI card", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("pilotlight:locale", "en-US");
    localStorage.setItem("pilot.quickStartDismissed", "1");

    mockListRuns.mockReset().mockResolvedValue({ items: [] });
    mockListSchedules.mockReset().mockResolvedValue({ items: [] });
    mockPreviewSchedules.mockReset().mockResolvedValue({ items: [] });
    mockListPatrols.mockReset().mockResolvedValue({ items: [], patrolEnabled: true });
    mockListScripts.mockReset().mockResolvedValue({
      items: [
        {
          scriptId: "demo.suite",
          name: "Demo Suite",
          enabled: true,
          triggerMode: "cooldown",
          targetDevices: ["android:dev-1"],
          entries: [{ id: "claim", name: "Claim Rewards", enabled: true, triggerMode: "cooldown" }],
        },
      ],
    });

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

  async function renderDashboard() {
    await act(async () => {
      root.render(
        <I18nProvider>
          <DashboardPage />
        </I18nProvider>,
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const cards = Array.from(container.querySelectorAll<HTMLButtonElement>("button.pl-kpi-card"));
    const schedCard = cards.find((c) => c.textContent?.includes("Schedules & Patrols"));
    expect(schedCard).toBeDefined();
    return schedCard as HTMLButtonElement;
  }

  it("shows split schedule and patrol counts and picks the earlier trigger with combined tooltip", async () => {
    const now = Date.now();
    const patrolAt = now + 5 * 60_000;
    const schedAt = now + 30 * 60_000;

    mockListSchedules.mockResolvedValue({
      items: [
        { id: "s1", label: "Daily Sync", enabled: true },
        { id: "s2", label: "Nightly Backup", enabled: true },
        { id: "s3", label: "Paused Plan", enabled: false },
      ],
    });
    mockPreviewSchedules.mockResolvedValue({
      items: [
        {
          scheduleId: "s1",
          label: "Daily Sync",
          enabled: true,
          perTarget: [{ targetId: "android:dev-1", nextFireAt: schedAt }],
        },
      ],
    });
    mockListPatrols.mockResolvedValue({
      patrolEnabled: true,
      items: [
        {
          targetKind: "device",
          targetId: "android:dev-1",
          activityId: "script:demo.suite:claim",
          state: "waiting",
          nextRunAt: patrolAt,
        },
      ],
    });

    const card = await renderDashboard();
    expect(card.querySelector(".pl-kpi-val")?.textContent).toBe("2");
    expect(card.querySelector(".pl-kpi-val-sub")?.textContent).toBe("· Patrols 1");

    const foot = card.querySelector<HTMLElement>(".pl-kpi-foot-main");
    expect(foot?.textContent).toContain("Patrol ");
    expect(foot?.textContent).toContain("Claim Rewards");
    expect(foot?.title).toContain("Schedule ");
    expect(foot?.title).toContain("Daily Sync");
    expect(foot?.title).toContain("Patrol ");
    expect(foot?.title).toContain("Claim Rewards");
  });

  it("shows due patrol ahead of a future schedule", async () => {
    const now = Date.now();
    mockListSchedules.mockResolvedValue({
      items: [{ id: "s1", label: "Daily Sync", enabled: true }],
    });
    mockPreviewSchedules.mockResolvedValue({
      items: [
        {
          scheduleId: "s1",
          label: "Daily Sync",
          enabled: true,
          perTarget: [{ targetId: "android:dev-1", nextFireAt: now + 10 * 60_000 }],
        },
      ],
    });
    mockListPatrols.mockResolvedValue({
      patrolEnabled: true,
      items: [
        {
          targetKind: "device",
          targetId: "android:dev-1",
          activityId: "script:demo.suite:claim",
          state: "claimable",
          nextRunAt: now - 10_000,
        },
      ],
    });

    const card = await renderDashboard();
    const foot = card.querySelector<HTMLElement>(".pl-kpi-foot-main");
    expect(foot?.textContent).toBe("Patrol due · Claim Rewards");
  });

  it("skips patrols in footer when global patrol is disabled", async () => {
    const now = Date.now();
    mockListSchedules.mockResolvedValue({
      items: [{ id: "s1", label: "Daily Sync", enabled: true }],
    });
    mockPreviewSchedules.mockResolvedValue({
      items: [
        {
          scheduleId: "s1",
          label: "Daily Sync",
          enabled: true,
          perTarget: [{ targetId: "android:dev-1", nextFireAt: now + 30 * 60_000 }],
        },
      ],
    });
    mockListPatrols.mockResolvedValue({
      patrolEnabled: false,
      items: [
        {
          targetKind: "device",
          targetId: "android:dev-1",
          activityId: "script:demo.suite:claim",
          state: "claimable",
          nextRunAt: now - 10_000,
        },
      ],
    });

    const card = await renderDashboard();
    expect(card.querySelector(".pl-kpi-val")?.textContent).toBe("1");
    expect(card.querySelector(".pl-kpi-val-sub")?.textContent).toBe("· Patrols 1");
    const foot = card.querySelector<HTMLElement>(".pl-kpi-foot-main");
    expect(foot?.textContent).toContain("Schedule ");
    expect(foot?.textContent).toContain("Daily Sync");
    expect(foot?.title).not.toContain("Claim Rewards");
  });
});
