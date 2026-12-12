// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FleetBatchPanel } from "../components/dashboard/FleetBatchPanel.js";
import { type ScriptListItem, api } from "../lib/api/client.js";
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
    triggerMode: "manual",
    installedAt: 1,
    updatedAt: 1,
    ...overrides,
  } as ScriptListItem;
}

describe("FleetBatchPanel", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.setItem("pilotlight:locale", "zh-CN");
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
      clickCheckbox("全选可用设备");
    });

    expect(container.textContent).toContain("暂无可运行设备脚本");
    expect(container.textContent).not.toContain("默认队列脚本");
    expect(container.querySelector("select")).toBeNull();

    const goBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("前往脚本中心"),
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

    // Select both Android and iOS -> 1/2 compatible
    await act(async () => {
      clickCheckbox("全选可用设备");
    });

    const select = container.querySelector("select");
    expect(select).not.toBeNull();
    expect(select?.textContent).not.toContain("默认队列脚本");

    const runBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("批量运行"),
    );
    expect(runBtn?.textContent).toContain("批量运行 (1/2)");
    expect(runBtn?.disabled).toBe(false);

    const clearBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("清空队列"),
    );
    expect(clearBtn?.disabled).toBe(true);

    // Run dispatches only to the compatible Android device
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
    expect(onNotify).toHaveBeenCalledWith("成功 1 台", {
      tone: "warn",
      detail: "已跳过 1 台不兼容平台设备",
    });

    // Uncheck Android so only iOS remains -> incompatible, button disabled
    await act(async () => {
      clickCheckbox("选择设备 Android Phone");
    });

    expect(container.textContent).toContain("平台不兼容");
    const disabledRunBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("批量运行"),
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
      clickCheckbox("全选可用设备");
    });

    // Trigger batch run -> identical error across 2 devices is collapsed into one grouped entry
    const runBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("批量运行"),
    );
    await act(async () => {
      runBtn?.click();
    });
    expect(onNotify).toHaveBeenCalledWith("成功 0 台，失败 2 台", {
      tone: "danger",
      detail: "Android Phone, iOS Phone: Device offline",
    });

    // Clear queue button shows count (2) and opens confirm dialog
    const clearBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("清空队列 (2)"),
    );
    expect(clearBtn).toBeDefined();
    expect(clearBtn?.disabled).toBe(false);

    await act(async () => {
      clearBtn?.click();
    });
    const confirmBtn = Array.from(document.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("确认清空"),
    );
    expect(confirmBtn).toBeDefined();
    await act(async () => {
      confirmBtn?.click();
    });
    expect(clearSpy).toHaveBeenCalledTimes(2);
  });
});
