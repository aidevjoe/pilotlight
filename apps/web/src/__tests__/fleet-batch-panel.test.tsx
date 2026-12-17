// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FleetBatchPanel } from "../components/dashboard/FleetBatchPanel.js";
import { api, type ScriptListItem } from "../lib/api/client.js";
import type { FleetDeviceItem, QueuedRunItem } from "../lib/api/types.js";
import { I18nProvider } from "../lib/i18n/index.js";

const mockDevices: FleetDeviceItem[] = [
  {
    deviceId: "dev-android",
    name: "Android Phone",
    platform: "android",
    transportAddr: "adb-mock-1",
    aliases: [],
    enabled: true,
    metadata: {},
    createdAt: 1,
    updatedAt: 1,
    lease: null,
    scrcpyRunning: false,
    scrcpyViewers: 0,
    connectionStatus: "online",
  },
  {
    deviceId: "dev-ios",
    name: "iOS Phone",
    platform: "ios",
    transportAddr: "ios-mock-1",
    aliases: [],
    enabled: true,
    metadata: {},
    createdAt: 1,
    updatedAt: 1,
    lease: null,
    scrcpyRunning: false,
    scrcpyViewers: 0,
    connectionStatus: "online",
  },
];

function makeScript(overrides: Partial<ScriptListItem>): ScriptListItem {
  return {
    scriptId: "script-1",
    name: "Demo Script",
    version: "1.0.0",
    enabled: true,
    permissions: [],
    triggerMode: "standard",
    installedAt: 1,
    updatedAt: 1,
    ...overrides,
  } as ScriptListItem;
}

describe("FleetBatchPanel", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.setItem("pilotlight:locale", "en-US");
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container?.remove();
  });

  async function mountPanel(
    scripts: ScriptListItem[],
    overrides: Partial<Parameters<typeof FleetBatchPanel>[0]> = {},
  ) {
    vi.spyOn(api, "listScripts").mockResolvedValue({ items: scripts } as never);
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const onNotify = vi.fn();
    const onOpenScriptsPage = vi.fn();

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <I18nProvider>
          <FleetBatchPanel
            devices={mockDevices}
            activeRuns={[]}
            queuedRuns={[]}
            recentRuns={[]}
            onRefresh={onRefresh}
            onOpenMonitor={vi.fn()}
            onOpenDevice={vi.fn()}
            onOpenScriptsPage={onOpenScriptsPage}
            onNotify={onNotify}
            {...overrides}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    return { onRefresh, onNotify, onOpenScriptsPage };
  }

  function clickCheckbox(ariaLabel: string) {
    const cb = container.querySelector<HTMLInputElement>(`input[aria-label="${ariaLabel}"]`);
    expect(cb).not.toBeNull();
    cb?.click();
  }

  it("shows empty device script state and link to scripts when only headless scripts exist", async () => {
    const { onOpenScriptsPage } = await mountPanel([
      makeScript({ scriptId: "headless-only", name: "Headless Job", platforms: ["headless"] }),
    ]);

    await act(async () => {
      clickCheckbox("Select all available devices");
    });

    expect(container.textContent).toContain("No runnable device scripts");
    expect(container.textContent).not.toContain("Default queue script");
    expect(container.querySelector("select")).toBeNull();

    const goBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Open Scripts"),
    );
    expect(goBtn).toBeDefined();
    await act(async () => {
      goBtn?.click();
    });
    expect(onOpenScriptsPage).toHaveBeenCalledTimes(1);
  });

  it("shows compatibility counts, disables incompatible runs, and disables clear queue when empty", async () => {
    const runScriptSpy = vi
      .spyOn(api, "runScript")
      .mockResolvedValue({ item: { runId: "r-1", status: "running" } } as never);

    const { onNotify } = await mountPanel([
      makeScript({ scriptId: "android-only", name: "Android Task", platforms: ["android"] }),
    ]);

    // 同时选中 Android 与 iOS -> 仅 1/2 兼容
    await act(async () => {
      clickCheckbox("Select all available devices");
    });

    const select = container.querySelector("select");
    expect(select).not.toBeNull();
    expect(select?.textContent).not.toContain("Default queue script");

    const runBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Batch run"),
    );
    expect(runBtn?.textContent).toContain("Batch run (1/2)");
    expect(runBtn?.disabled).toBe(false);

    const clearBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Clear queue"),
    );
    expect(clearBtn).toBeUndefined();

    // 仅向兼容的 Android 设备下发运行
    await act(async () => {
      runBtn?.click();
    });
    expect(runScriptSpy).toHaveBeenCalledTimes(1);
    expect(runScriptSpy).toHaveBeenCalledWith("android-only", {
      targetKind: "device",
      targetId: "dev-android",
      entryId: undefined,
      dryRun: false,
    });
    expect(onNotify).toHaveBeenCalledWith("1 succeeded", {
      tone: "warn",
      detail: "Skipped 1 incompatible device(s)",
    });

    // 取消勾选 Android 后仅剩 iOS -> 不兼容，按钮禁用
    await act(async () => {
      clickCheckbox("Select device Android Phone");
    });

    expect(container.textContent).toContain("Platform mismatch");
    const disabledRunBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Batch run"),
    );
    expect(disabledRunBtn?.disabled).toBe(true);
  });

  it("enables clear queue with count and groups identical batch errors", async () => {
    vi.spyOn(api, "runScript").mockRejectedValue(new Error("Device offline"));
    const clearSpy = vi.spyOn(api, "clearRunQueue").mockResolvedValue({ cleared: 1 } as never);

    const queuedRuns: QueuedRunItem[] = [
      {
        runId: "q-1",
        targetKind: "device",
        targetId: "dev-android",
        runKind: "script",
        label: "Job 1",
        dryRun: false,
        queuedAt: 1,
        queuePosition: 0,
      },
      {
        runId: "q-2",
        targetKind: "device",
        targetId: "dev-ios",
        runKind: "script",
        label: "Job 2",
        dryRun: false,
        queuedAt: 2,
        queuePosition: 0,
      },
    ];

    const { onNotify } = await mountPanel(
      [makeScript({ scriptId: "all-dev", name: "Cross Platform", platforms: ["android", "ios"] })],
      { queuedRuns },
    );

    await act(async () => {
      clickCheckbox("Select all available devices");
    });

    // 触发批量运行 -> 2 台设备的相同错误应折叠为一条分组摘要
    const runBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Batch run"),
    );
    await act(async () => {
      runBtn?.click();
    });
    expect(onNotify).toHaveBeenCalledWith("0 succeeded, 2 failed", {
      tone: "danger",
      detail: "Android Phone, iOS Phone: Device offline",
    });

    // 清空队列按钮显示数量 (2) 并弹出确认框
    const clearBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Clear queue (2)"),
    );
    expect(clearBtn).toBeDefined();
    expect(clearBtn?.disabled).toBe(false);

    await act(async () => {
      clearBtn?.click();
    });
    const confirmBtn = Array.from(document.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Clear queues"),
    );
    expect(confirmBtn).toBeDefined();
    await act(async () => {
      confirmBtn?.click();
    });
    expect(clearSpy).toHaveBeenCalledTimes(2);
  });
});
