// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeviceScreenConsole } from "../components/device/DeviceScreenConsole.js";
import { DeviceWallView } from "../components/device/DeviceWallView.js";
import { api } from "../lib/api/client.js";
import type { ActiveRunItem, FleetDeviceItem, RecordedUserGesture } from "../lib/api/types.js";
import { I18nProvider } from "../lib/i18n/index.js";

const mockStoreState: {
  activeInterventions: unknown[];
  refreshStatus: ReturnType<typeof vi.fn>;
  devices: FleetDeviceItem[];
  activeRuns: ActiveRunItem[];
} = {
  activeInterventions: [],
  refreshStatus: vi.fn(),
  devices: [],
  activeRuns: [],
};

vi.mock("../lib/store.js", () => ({
  useAppStore: () => mockStoreState,
}));

const capturedPlayerProps: {
  onUserGesture?: (g: RecordedUserGesture) => void;
} = {};

vi.mock("../components/device/DeviceScreenPlayer.js", async () => {
  const React = await import("react");
  const DeviceScreenPlayer = React.forwardRef(
    (
      props: {
        onUserGesture?: (g: RecordedUserGesture) => void;
      },
      ref: React.ForwardedRef<unknown>,
    ) => {
      capturedPlayerProps.onUserGesture = props.onUserGesture;
      React.useImperativeHandle(ref, () => ({
        pressBack: () => props.onUserGesture?.({ kind: "back", ts: Date.now() }),
        pressHome: () => props.onUserGesture?.({ kind: "home", ts: Date.now() }),
        pressAppSwitch: vi.fn(),
        expandNotifications: vi.fn(),
        togglePhysicalScreen: vi.fn(),
        captureScreenshot: vi.fn(),
      }));
      return React.createElement("div", { "data-testid": "mock-player" });
    },
  );
  return {
    HAS_WEBCODECS: false,
    DeviceScreenPlayer,
  };
});

function makeDevice(overrides: Partial<FleetDeviceItem>): FleetDeviceItem {
  return {
    deviceId: "dev-1",
    name: "Android A",
    platform: "android",
    transportAddr: "adb-device-01:5555",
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

describe("DeviceWallView overflow protection and sync target guards", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.setItem("pilotlight:locale", "zh-CN");
    vi.restoreAllMocks();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("HTTP 500")));
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await act(async () => {
      root?.unmount();
    });
    container?.remove();
  });

  it("truncates long transportAddr with .pl-wall-addr + title, protects offline/busy devices, and shows single-device hint + Clear", async () => {
    const longAddr = "swipt-long-transport-endpoint-001.local:45605";
    const devOnline = makeDevice({
      deviceId: "android:m20",
      name: "Android A",
      transportAddr: "adb-device-01:5555",
    });
    const devOffline = makeDevice({
      deviceId: "ios:demo",
      name: "iPhone Demo",
      platform: "ios",
      transportAddr: longAddr,
      connectionStatus: "error",
    });
    const devBusy = makeDevice({
      deviceId: "android:busy",
      name: "Busy Phone",
      transportAddr: "adb-device-02:5555",
    });
    const devDisabled = makeDevice({
      deviceId: "android:off",
      name: "Disabled Phone",
      transportAddr: "adb-device-03:5555",
      enabled: false,
    });

    const activeRuns: ActiveRunItem[] = [
      {
        runId: "run-busy-1",
        targetKind: "device",
        targetId: "android:busy",
        runKind: "script",
        label: "签到任务",
        startedAt: Date.now(),
        dryRun: false,
      },
    ];

    const onToggleSyncTarget = vi.fn();
    const onClearSyncTargets = vi.fn();

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceWallView
            devices={[devOnline, devOffline, devBusy, devDisabled]}
            activeRuns={activeRuns}
            activeInterventions={[]}
            syncTargetIds={["android:m20"]}
            onToggleSyncTarget={onToggleSyncTarget}
            onClearSyncTargets={onClearSyncTargets}
            onOpenDevice={vi.fn()}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    expect(container.querySelectorAll(".pl-wall-tile-identity")).toHaveLength(4);
    const addrEls = Array.from(container.querySelectorAll<HTMLSpanElement>(".pl-wall-addr"));
    const iosAddr = addrEls.find((el) => el.textContent === longAddr);
    expect(iosAddr).toBeDefined();
    expect(iosAddr?.getAttribute("title")).toBe(longAddr);

    expect(container.textContent).toContain("已停用");
    expect(container.textContent).toContain("已选群控 1 台");
    expect(container.textContent).toContain("再勾选 1 台或打开其它设备主控台生效");

    const clearBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.trim() === "清空",
    );
    expect(clearBtn).toBeDefined();
    await act(async () => {
      clearBtn?.click();
    });
    expect(onClearSyncTargets).toHaveBeenCalledTimes(1);

    const syncButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-wall-sync-btn"),
    );
    expect(syncButtons).toHaveLength(4);
    expect(syncButtons[0]?.disabled).toBe(false);
    expect(syncButtons[1]?.disabled).toBe(true);
    expect(syncButtons[1]?.title).toContain("连接异常");
    expect(syncButtons[2]?.disabled).toBe(true);
    expect(syncButtons[2]?.title).toContain("正在执行脚本");
    expect(syncButtons[3]?.disabled).toBe(true);

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceWallView
            devices={[devOnline, devOffline]}
            activeRuns={[]}
            activeInterventions={[]}
            syncTargetIds={["android:m20", "ios:demo"]}
            onToggleSyncTarget={onToggleSyncTarget}
            onClearSyncTargets={onClearSyncTargets}
            onOpenDevice={vi.fn()}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    const syncButtonsAfter = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.pl-wall-sync-btn"),
    );
    expect(syncButtonsAfter[1]?.disabled).toBe(false);
    await act(async () => {
      syncButtonsAfter[1]?.click();
    });
    expect(onToggleSyncTarget).toHaveBeenCalledWith("ios:demo");
  });
});

describe("DeviceScreenConsole sync filtering, serialized queue, warnings, and Home fallback", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.setItem("pilotlight:locale", "zh-CN");
    vi.restoreAllMocks();
    capturedPlayerProps.onUserGesture = undefined;
    mockStoreState.activeInterventions = [];
    mockStoreState.devices = [
      makeDevice({ deviceId: "dev-main", name: "Main Android" }),
      makeDevice({ deviceId: "dev-ok", name: "Target OK" }),
      makeDevice({ deviceId: "dev-offline", name: "Target Offline", connectionStatus: "error" }),
      makeDevice({ deviceId: "dev-busy", name: "Target Busy" }),
    ];
    mockStoreState.activeRuns = [
      {
        runId: "run-busy",
        targetKind: "device",
        targetId: "dev-busy",
        runKind: "script",
        label: "巡检中",
        startedAt: Date.now(),
        dryRun: false,
      },
    ];
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container?.remove();
  });

  it("filters offline/busy targets, serializes broadcasts, throttles warnings, and renders Android Home button without WebCodecs", async () => {
    let resolveFirst!: (val: {
      ok: boolean;
      results: Array<{ deviceId: string; ok: boolean; skipped?: "busy"; error?: string }>;
    }) => void;
    const firstPromise = new Promise<{
      ok: boolean;
      results: Array<{ deviceId: string; ok: boolean; skipped?: "busy"; error?: string }>;
    }>((resolve) => {
      resolveFirst = resolve;
    });
    const broadcastSpy = vi
      .spyOn(api, "broadcastDeviceGesture")
      .mockReturnValueOnce(firstPromise as never)
      .mockResolvedValueOnce({
        ok: true,
        results: [{ deviceId: "dev-ok", ok: false, skipped: "busy", error: "busy" }],
      } as never);

    const onNotify = vi.fn();

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceScreenConsole
            deviceId="dev-main"
            platform="android"
            active
            variant="workbench"
            iosCastMode="poll"
            iosAutoUnlock
            syncTargetIds={["dev-main", "dev-ok", "dev-offline", "dev-busy"]}
            onNotify={onNotify}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    const banner = container.querySelector<HTMLDivElement>(".pl-sync-active-pill");
    expect(banner).not.toBeNull();
    expect(banner?.getAttribute("data-warn")).toBeNull();
    expect(banner?.textContent).toContain("1 台设备");
    expect(banner?.textContent).toContain("已跳过 2 台离线/忙碌设备");

    const homeBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".pl-console-seg-btn"),
    ).find((b) => b.textContent?.includes("Home"));
    expect(homeBtn).toBeDefined();

    await act(async () => {
      capturedPlayerProps.onUserGesture?.({ kind: "tap", nx: 0.5, ny: 0.5, ts: 100 });
      homeBtn?.click();
      await Promise.resolve();
    });

    expect(broadcastSpy).toHaveBeenCalledTimes(1);
    expect(broadcastSpy).toHaveBeenNthCalledWith(1, {
      targetDeviceIds: ["dev-ok"],
      gesture: { kind: "tap", nx: 0.5, ny: 0.5 },
    });

    await act(async () => {
      resolveFirst({
        ok: true,
        results: [{ deviceId: "dev-ok", ok: false, skipped: "busy", error: "Device busy" }],
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(broadcastSpy).toHaveBeenCalledTimes(2);
    expect(broadcastSpy).toHaveBeenNthCalledWith(2, {
      targetDeviceIds: ["dev-ok"],
      gesture: { kind: "home" },
    });

    expect(onNotify).toHaveBeenCalledTimes(1);
    expect(onNotify).toHaveBeenCalledWith(
      "部分群控设备同步未生效",
      expect.objectContaining({
        tone: "warn",
        detail: "Target OK: 脚本运行中",
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceScreenConsole
            deviceId="dev-main"
            platform="android"
            active
            variant="workbench"
            iosCastMode="poll"
            iosAutoUnlock
            syncTargetIds={["dev-offline", "dev-busy"]}
            onNotify={onNotify}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    const warnBanner = container.querySelector<HTMLDivElement>(".pl-sync-active-pill");
    expect(warnBanner?.getAttribute("data-warn")).toBe("true");
    expect(warnBanner?.textContent).toContain("群控目标当前均离线或忙碌，暂不同步手势");
  });
});
