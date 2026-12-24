// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDeviceBatteryCache } from "../components/device/DeviceBatteryIcon.js";
import { DeviceScreenConsole } from "../components/device/DeviceScreenConsole.js";
import { DeviceWallView } from "../components/device/DeviceWallView.js";
import { api } from "../lib/api/client.js";
import type { ActiveRunItem, FleetDeviceItem, RecordedUserGesture } from "../lib/api/types.js";
import { I18nProvider } from "../lib/i18n/index.js";
import { ScrcpyWebCodecsPlayer } from "../lib/scrcpy-player.js";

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
    localStorage.setItem("pilotlight:locale", "en-US");
    resetDeviceBatteryCache();
    vi.restoreAllMocks();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("HTTP 500")));
    vi.spyOn(api, "getDeviceBattery").mockResolvedValue({
      supported: true,
      deviceId: "dev-1",
      level: 82,
      charging: true,
      updatedAt: Date.now(),
    });
    vi.spyOn(api, "getScreenState").mockResolvedValue({
      supported: true,
      deviceId: "dev-1",
      isAwake: true,
      awake: true,
      screenOn: true,
      locked: false,
    });
    vi.spyOn(api, "getSwiptState").mockResolvedValue({
      supported: true,
      deviceId: "dev-1",
      screenOn: true,
      locked: false,
      isAwake: true,
      manualLocked: false,
      updatedAt: Date.now(),
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await act(async () => {
      root?.unmount();
    });
    container?.remove();
  });

  it("hides transportAddr and platform badges, protects offline/busy devices, and hides sync bar for single selection", async () => {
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
        label: "Demo Task",
        startedAt: Date.now(),
        dryRun: false,
      },
    ];

    const onToggleSyncTarget = vi.fn();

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
            onOpenDevice={vi.fn()}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    expect(container.querySelectorAll(".pl-wall-tile-identity")).toHaveLength(4);
    expect(container.querySelectorAll(".pl-wall-addr")).toHaveLength(0);
    expect(container.querySelectorAll(".pl-wall-tile-identity .pl-badge")).toHaveLength(0);
    // Online devices (Android A, Busy Phone) show battery pill; offline & disabled devices skip battery fetch
    expect(container.querySelectorAll(".pl-wall-tile-identity .pl-phone-battery")).toHaveLength(2);

    expect(container.textContent).toContain("Disabled");
    expect(container.textContent).not.toContain("1 synced");
    expect(container.textContent).not.toContain("Select 1 more device to start split sync");
    expect(container.textContent).not.toContain("Start Sync");
    expect(container.textContent).not.toContain("Sync all idle");
    expect(
      Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent?.trim() === "Clear",
      ),
    ).toBeUndefined();

    const findSyncBtnFor = (name: string) => {
      const tile = Array.from(container.querySelectorAll<HTMLElement>(".pl-wall-tile")).find(
        (el) => el.querySelector(".pl-device-name")?.textContent === name,
      );
      return tile?.querySelector<HTMLButtonElement>("button.pl-wall-sync-btn");
    };

    const tiles = Array.from(container.querySelectorAll<HTMLElement>(".pl-wall-tile"));
    expect(tiles).toHaveLength(4);
    // Smart sort places Busy > Offline > Idle > Disabled by default
    expect(tiles[0]?.querySelector(".pl-device-name")?.textContent).toBe("Busy Phone");
    expect(tiles[1]?.querySelector(".pl-device-name")?.textContent).toBe("iPhone Demo");
    expect(tiles[2]?.querySelector(".pl-device-name")?.textContent).toBe("Android A");
    expect(tiles[3]?.querySelector(".pl-device-name")?.textContent).toBe("Disabled Phone");

    expect(findSyncBtnFor("Android A")?.disabled).toBe(false);
    expect(findSyncBtnFor("iPhone Demo")?.disabled).toBe(true);
    expect(findSyncBtnFor("iPhone Demo")?.title).toContain("offline");
    expect(findSyncBtnFor("Busy Phone")?.disabled).toBe(true);
    expect(findSyncBtnFor("Busy Phone")?.title).toContain("running a script");
    expect(findSyncBtnFor("Disabled Phone")?.disabled).toBe(true);

    // Disabled device must not poll screenshot endpoint
    const fetchMock = vi.mocked(globalThis.fetch);
    const fetchedUrls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(fetchedUrls.some((u) => u.includes("android%3Aoff") || u.includes("android:off"))).toBe(
      false,
    );

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceWallView
            devices={[devOnline, devOffline]}
            activeRuns={[]}
            activeInterventions={[]}
            syncTargetIds={["android:m20", "ios:demo"]}
            onToggleSyncTarget={onToggleSyncTarget}
            onOpenDevice={vi.fn()}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    // 2 devices in auto mode uses large adaptive tile sizing
    const grid = container.querySelector<HTMLElement>(".pl-wall-grid");
    expect(grid?.dataset.size).toBe("lg");
    expect(grid?.dataset.count).toBe("few");

    const offlineSyncBtn = findSyncBtnFor("iPhone Demo");
    expect(offlineSyncBtn?.disabled).toBe(false);
    await act(async () => {
      offlineSyncBtn?.click();
    });
    expect(onToggleSyncTarget).toHaveBeenCalledWith("ios:demo");
  });

  it("supports manual size override and pause toggle without select-all-idle sync button", async () => {
    localStorage.clear();
    localStorage.setItem("pilotlight:locale", "en-US");
    const devA = makeDevice({ deviceId: "dev-a", name: "Phone A" });
    const devB = makeDevice({ deviceId: "dev-b", name: "Phone B" });
    const onToggleSyncTarget = vi.fn();
    const onOpenDevice = vi.fn();

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceWallView
            devices={[devA, devB]}
            activeRuns={[]}
            activeInterventions={[]}
            syncTargetIds={[]}
            onToggleSyncTarget={onToggleSyncTarget}
            onOpenDevice={onOpenDevice}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    // Switch size manually to "sm" via compact select
    const sizeSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Monitor wall tile size"]',
    );
    expect(sizeSelect).not.toBeNull();
    await act(async () => {
      if (sizeSelect) {
        sizeSelect.value = "sm";
        sizeSelect.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    expect(container.querySelector<HTMLElement>(".pl-wall-grid")?.dataset.size).toBe("sm");
    expect(localStorage.getItem("pl.wall.sizeMode")).toBe("sm");

    // Select-all-idle sync button is removed
    expect(
      Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
        b.textContent?.includes("Sync all idle"),
      ),
    ).toBeUndefined();

    // Pause button toggles state
    const pauseBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Pause preview refresh"]',
    );
    expect(pauseBtn).not.toBeNull();
    await act(async () => {
      pauseBtn?.click();
    });
    expect(
      container.querySelector<HTMLButtonElement>('button[aria-label="Resume preview refresh"]'),
    ).not.toBeNull();
  });

  it("requests downscaled thumbnails and reuses cached frame on HTTP 304 Not Modified", async () => {
    localStorage.clear();
    localStorage.setItem("pilotlight:locale", "en-US");
    const createObjectURL = vi.fn(() => "blob:mock-frame-1");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });

    let callCount = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      callCount += 1;
      if (callCount === 1) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ etag: 'W/"abc-480-72-webp"' }),
          blob: async () => new Blob(["img-bytes"], { type: "image/webp" }),
        } as unknown as Response;
      }
      expect((init?.headers as Record<string, string>)?.["If-None-Match"]).toBe(
        'W/"abc-480-72-webp"',
      );
      return {
        ok: false,
        status: 304,
        headers: new Headers({ etag: 'W/"abc-480-72-webp"' }),
      } as unknown as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const devA = makeDevice({ deviceId: "dev-thumb", name: "Thumb Phone" });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceWallView
            devices={[devA]}
            activeRuns={[]}
            activeInterventions={[]}
            syncTargetIds={[]}
            onToggleSyncTarget={vi.fn()}
            onOpenDevice={vi.fn()}
          />
        </I18nProvider>,
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    const firstUrl = String(fetchMock.mock.calls[0]?.[0] ?? "");
    expect(firstUrl).toContain("maxWidth=480");
    expect(firstUrl).toContain("quality=72");
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(container.querySelector<HTMLImageElement>(".pl-wall-img")?.src).toBe(
      "blob:mock-frame-1",
    );
  });

  it("caps live Android scrcpy streams at 6 slots, falls back for iOS/overflow, and stops on pause", async () => {
    localStorage.clear();
    localStorage.setItem("pilotlight:locale", "en-US");
    vi.stubGlobal("VideoDecoder", class MockVideoDecoder {});
    const startSpy = vi
      .spyOn(ScrcpyWebCodecsPlayer.prototype, "start")
      .mockImplementation(() => {});
    const stopSpy = vi.spyOn(ScrcpyWebCodecsPlayer.prototype, "stop").mockImplementation(() => {});

    const devices: FleetDeviceItem[] = [
      ...Array.from({ length: 8 }, (_, idx) =>
        makeDevice({ deviceId: `android:${idx + 1}`, name: `Android ${idx + 1}` }),
      ),
      makeDevice({ deviceId: "ios:1", name: "iPhone 1", platform: "ios" }),
    ];

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceWallView
            devices={devices}
            activeRuns={[]}
            activeInterventions={[]}
            syncTargetIds={[]}
            onToggleSyncTarget={vi.fn()}
            onOpenDevice={vi.fn()}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    const rateSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Refresh"]');
    expect(rateSelect).not.toBeNull();
    await act(async () => {
      if (rateSelect) {
        rateSelect.value = "live";
        rateSelect.dispatchEvent(new Event("change", { bubbles: true }));
      }
      await Promise.resolve();
    });

    // Only 6 Android devices receive live canvas slots
    expect(container.querySelectorAll("canvas.pl-wall-canvas")).toHaveLength(6);
    expect(startSpy).toHaveBeenCalledTimes(6);

    // Pausing immediately stops all live players and unmounts canvases
    const pauseBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Pause preview refresh"]',
    );
    await act(async () => {
      pauseBtn?.click();
      await Promise.resolve();
    });
    expect(container.querySelectorAll("canvas.pl-wall-canvas")).toHaveLength(0);
    expect(stopSpy).toHaveBeenCalledTimes(6);
  });

  it("clears the LIVE badge immediately when a live wall stream disconnects or errors", async () => {
    localStorage.clear();
    localStorage.setItem("pilotlight:locale", "en-US");
    vi.stubGlobal("VideoDecoder", class MockVideoDecoder {});

    const capturedPlayers: Array<{
      callbacks: {
        onFrame?: () => void;
        onStatus?: (status: string, detail?: string) => void;
      };
    }> = [];
    vi.spyOn(ScrcpyWebCodecsPlayer.prototype, "start").mockImplementation(function (
      this: ScrcpyWebCodecsPlayer,
    ) {
      capturedPlayers.push(
        this as unknown as {
          callbacks: {
            onFrame?: () => void;
            onStatus?: (status: string, detail?: string) => void;
          };
        },
      );
    });
    vi.spyOn(ScrcpyWebCodecsPlayer.prototype, "stop").mockImplementation(() => {});

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceWallView
            devices={[makeDevice({ deviceId: "android:live-1", name: "Live Phone" })]}
            activeRuns={[]}
            activeInterventions={[]}
            syncTargetIds={[]}
            onToggleSyncTarget={vi.fn()}
            onOpenDevice={vi.fn()}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    const rateSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Refresh"]');
    await act(async () => {
      if (rateSelect) {
        rateSelect.value = "live";
        rateSelect.dispatchEvent(new Event("change", { bubbles: true }));
      }
      await Promise.resolve();
    });

    expect(capturedPlayers).toHaveLength(1);
    expect(container.querySelector(".pl-wall-live-badge")).toBeNull();

    // First frame arrives -> LIVE badge appears
    await act(async () => {
      capturedPlayers[0]?.callbacks.onFrame?.();
    });
    expect(container.querySelector(".pl-wall-live-badge")).not.toBeNull();

    // Stream disconnects -> LIVE badge clears immediately (no stale LIVE state)
    await act(async () => {
      capturedPlayers[0]?.callbacks.onStatus?.("reconnecting");
    });
    expect(container.querySelector(".pl-wall-live-badge")).toBeNull();

    // Recovers on frame, then errors -> LIVE badge clears and error detail surfaces
    await act(async () => {
      capturedPlayers[0]?.callbacks.onFrame?.();
    });
    expect(container.querySelector(".pl-wall-live-badge")).not.toBeNull();
    await act(async () => {
      capturedPlayers[0]?.callbacks.onStatus?.("error", "ADB link dropped");
    });
    expect(container.querySelector(".pl-wall-live-badge")).toBeNull();
  });

  it("supports single-tile in-place control in live mode without remounting canvas, with mutual exclusion and auto-exit", async () => {
    localStorage.clear();
    localStorage.setItem("pilotlight:locale", "en-US");
    vi.stubGlobal("VideoDecoder", vi.fn());

    type CapturedPlayer = {
      deviceId: string;
      callbacks: {
        onFrame?: () => void;
        onStatus?: (status: string, detail?: string) => void;
      };
    };
    const capturedPlayers: CapturedPlayer[] = [];
    const unbindSpies = new Map<string, ReturnType<typeof vi.fn>>();

    const startSpy = vi
      .spyOn(ScrcpyWebCodecsPlayer.prototype, "start")
      .mockImplementation(function (this: ScrcpyWebCodecsPlayer) {
        capturedPlayers.push(this as unknown as CapturedPlayer);
      });
    const stopSpy = vi.spyOn(ScrcpyWebCodecsPlayer.prototype, "stop").mockImplementation(() => {});
    const bindSpy = vi
      .spyOn(ScrcpyWebCodecsPlayer.prototype, "bindCanvasEvents")
      .mockImplementation(function (this: ScrcpyWebCodecsPlayer) {
        const id = (this as unknown as CapturedPlayer).deviceId;
        const unbind = vi.fn();
        unbindSpies.set(id, unbind);
        return unbind;
      });
    const backSpy = vi
      .spyOn(ScrcpyWebCodecsPlayer.prototype, "pressBack")
      .mockImplementation(() => {});
    const homeSpy = vi
      .spyOn(ScrcpyWebCodecsPlayer.prototype, "pressHome")
      .mockImplementation(() => {});
    const recentSpy = vi
      .spyOn(ScrcpyWebCodecsPlayer.prototype, "pressAppSwitch")
      .mockImplementation(() => {});
    const fpsCapSpy = vi
      .spyOn(ScrcpyWebCodecsPlayer.prototype, "setMaxRenderFps")
      .mockImplementation(() => {});

    const devA = makeDevice({ deviceId: "android:live-a", name: "Live A" });
    const devB = makeDevice({ deviceId: "android:live-b", name: "Live B" });
    const devIos = makeDevice({ deviceId: "ios:poll-c", name: "iOS C", platform: "ios" });
    const onOpenDevice = vi.fn();
    const onNotify = vi.fn();

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceWallView
            devices={[devA, devB, devIos]}
            activeRuns={[
              {
                runId: "run-b",
                targetKind: "device",
                targetId: "android:live-b",
                runKind: "script",
                label: "Daily Check",
                startedAt: Date.now(),
                dryRun: false,
              },
            ]}
            activeInterventions={[]}
            syncTargetIds={[]}
            onToggleSyncTarget={vi.fn()}
            onOpenDevice={onOpenDevice}
            onNotify={onNotify}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    const rateSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Refresh"]');
    await act(async () => {
      if (rateSelect) {
        rateSelect.value = "live";
        rateSelect.dispatchEvent(new Event("change", { bubbles: true }));
      }
      await Promise.resolve();
    });

    expect(capturedPlayers).toHaveLength(2);
    // Control button stays hidden before first frame arrives
    expect(container.querySelectorAll(".pl-wall-control-btn")).toHaveLength(0);

    await act(async () => {
      for (const p of capturedPlayers) {
        p.callbacks.onFrame?.();
      }
    });

    // Only live Android tiles show the control button (iOS tile does not)
    expect(container.querySelectorAll(".pl-wall-control-btn")).toHaveLength(2);

    const findTile = (name: string) =>
      Array.from(container.querySelectorAll<HTMLElement>(".pl-wall-tile")).find(
        (el) => el.querySelector(".pl-device-name")?.textContent === name,
      );

    const tileA = findTile("Live A");
    const tileB = findTile("Live B");
    const canvasABefore = tileA?.querySelector("canvas");
    expect(canvasABefore).not.toBeNull();
    expect(tileA?.querySelector(".pl-wall-screen-hit")).not.toBeNull();

    // Enable in-place control on Live A
    await act(async () => {
      tileA?.querySelector<HTMLButtonElement>(".pl-wall-control-btn")?.click();
    });

    expect(tileA?.dataset.controlling).toBe("true");
    // Canvas node is preserved (no stream restart / OffscreenCanvas loss)
    expect(tileA?.querySelector("canvas")).toBe(canvasABefore);
    expect(startSpy).toHaveBeenCalledTimes(2);
    expect(stopSpy).toHaveBeenCalledTimes(0);
    expect(bindSpy).toHaveBeenCalledTimes(1);
    expect(fpsCapSpy).toHaveBeenCalledWith(20);
    expect(fpsCapSpy).toHaveBeenCalledWith(null);
    expect(tileA?.querySelector(".pl-wall-screen-hit")).toBeNull();
    expect(tileA?.querySelector(".pl-wall-control-bar")).not.toBeNull();
    expect(onNotify).not.toHaveBeenCalled();

    // Quick control bar buttons invoke scrcpy keys and open-console
    await act(async () => {
      tileA?.querySelector<HTMLButtonElement>('button[aria-label="Back"]')?.click();
      tileA?.querySelector<HTMLButtonElement>('button[aria-label="Home"]')?.click();
      tileA?.querySelector<HTMLButtonElement>('button[aria-label="Recent Apps"]')?.click();
      tileA?.querySelector<HTMLButtonElement>('button[aria-label="Open Console"]')?.click();
    });
    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(homeSpy).toHaveBeenCalledTimes(1);
    expect(recentSpy).toHaveBeenCalledTimes(1);
    expect(onOpenDevice).toHaveBeenCalledWith(devA);

    // Switching control to busy Live B unbinds Live A and emits a non-blocking warning toast
    await act(async () => {
      tileB?.querySelector<HTMLButtonElement>(".pl-wall-control-btn")?.click();
    });
    expect(unbindSpies.get("android:live-a")).toHaveBeenCalledTimes(1);
    expect(tileA?.dataset.controlling).toBeUndefined();
    expect(tileA?.querySelector(".pl-wall-screen-hit")).not.toBeNull();
    expect(tileB?.dataset.controlling).toBe("true");
    expect(bindSpy).toHaveBeenCalledTimes(2);
    expect(onNotify).toHaveBeenCalledWith(
      'Control enabled for "Live B" (script running)',
      expect.objectContaining({ tone: "warn" }),
    );

    // Unhandled Escape exits in-place control cleanly
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });
    expect(unbindSpies.get("android:live-b")).toHaveBeenCalledTimes(1);
    expect(tileB?.dataset.controlling).toBeUndefined();
    expect(tileB?.querySelector(".pl-wall-control-bar")).toBeNull();

    // Re-enable and verify stream disconnect exits control so reconnect does not snap back into control
    await act(async () => {
      tileA?.querySelector<HTMLButtonElement>(".pl-wall-control-btn")?.click();
    });
    expect(tileA?.dataset.controlling).toBe("true");
    const playerA = capturedPlayers.find((p) => p.deviceId === "android:live-a");
    await act(async () => {
      playerA?.callbacks.onStatus?.("disconnected");
    });
    expect(tileA?.dataset.controlling).toBeUndefined();
    await act(async () => {
      playerA?.callbacks.onFrame?.();
    });
    expect(tileA?.dataset.controlling).toBeUndefined();

    // Re-enable and verify switching away from live mode auto-exits control
    await act(async () => {
      tileA?.querySelector<HTMLButtonElement>(".pl-wall-control-btn")?.click();
    });
    expect(tileA?.dataset.controlling).toBe("true");
    await act(async () => {
      if (rateSelect) {
        rateSelect.value = "1500";
        rateSelect.dispatchEvent(new Event("change", { bubbles: true }));
      }
      await Promise.resolve();
    });
    expect(tileA?.dataset.controlling).toBeUndefined();
    expect(tileA?.querySelector(".pl-wall-control-bar")).toBeNull();
  });

  it("resolves human interventions directly from DeviceWallView and auto-exits control on continue", async () => {
    localStorage.clear();
    localStorage.setItem("pilotlight:locale", "en-US");
    vi.stubGlobal("VideoDecoder", vi.fn());

    type CapturedPlayer = {
      callbacks: {
        onFrame?: () => void;
      };
    };
    const capturedPlayers: CapturedPlayer[] = [];
    vi.spyOn(ScrcpyWebCodecsPlayer.prototype, "start").mockImplementation(function (
      this: ScrcpyWebCodecsPlayer,
    ) {
      capturedPlayers.push(this as unknown as CapturedPlayer);
    });
    vi.spyOn(ScrcpyWebCodecsPlayer.prototype, "stop").mockImplementation(() => {});
    vi.spyOn(ScrcpyWebCodecsPlayer.prototype, "bindCanvasEvents").mockImplementation(
      () => () => {},
    );

    const resumeSpy = vi
      .spyOn(api, "resumeHumanIntervention")
      .mockResolvedValue({ ok: true, runId: "run-int-1", action: "continue" } as never);
    const onInterventionResolved = vi.fn();
    const onNotify = vi.fn();
    const devA = makeDevice({ deviceId: "android:int-1", name: "Captcha Phone" });

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceWallView
            devices={[devA]}
            activeRuns={[]}
            activeInterventions={[
              {
                id: "int-1",
                runId: "run-int-1",
                deviceId: "android:int-1",
                status: "waiting",
                title: "Solve Captcha",
                message: "Complete verification on device",
                requestedAt: Date.now(),
                expiresAt: Date.now() + 90_000,
              },
            ]}
            syncTargetIds={[]}
            onToggleSyncTarget={vi.fn()}
            onOpenDevice={vi.fn()}
            onInterventionResolved={onInterventionResolved}
            onNotify={onNotify}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    const rateSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Refresh"]');
    await act(async () => {
      if (rateSelect) {
        rateSelect.value = "live";
        rateSelect.dispatchEvent(new Event("change", { bubbles: true }));
      }
      await Promise.resolve();
    });
    await act(async () => {
      capturedPlayers[0]?.callbacks.onFrame?.();
    });

    const tile = container.querySelector<HTMLElement>(".pl-wall-tile");
    expect(tile?.querySelector(".pl-wall-alert-countdown")).not.toBeNull();
    expect(tile?.querySelector(".pl-wall-intervention-bar")?.textContent).toContain(
      "Solve Captcha",
    );

    // Enable in-place control, then click Continue -> resumes run and auto-exits control
    await act(async () => {
      tile?.querySelector<HTMLButtonElement>(".pl-wall-control-btn")?.click();
    });
    expect(tile?.dataset.controlling).toBe("true");
    expect(tile?.querySelector(".pl-wall-control-bar")).not.toBeNull();
    expect(tile?.querySelector(".pl-wall-intervention-bar")).not.toBeNull();

    const continueBtn = Array.from(
      tile?.querySelectorAll<HTMLButtonElement>(".pl-wall-intervention-actions button") ?? [],
    ).find((b) => b.textContent?.includes("Continue"));
    expect(continueBtn).toBeDefined();

    await act(async () => {
      continueBtn?.click();
      await Promise.resolve();
    });

    expect(resumeSpy).toHaveBeenCalledWith("run-int-1", "continue");
    expect(onInterventionResolved).toHaveBeenCalledTimes(1);
    expect(onNotify).toHaveBeenCalledWith(
      "Resumed script execution",
      expect.objectContaining({ tone: "success" }),
    );
    expect(tile?.dataset.controlling).toBeUndefined();
  });

  it("caches and deduplicates battery polling across wall remounts within TTL", async () => {
    localStorage.clear();
    localStorage.setItem("pilotlight:locale", "en-US");
    const batterySpy = vi.spyOn(api, "getDeviceBattery").mockResolvedValue({
      supported: true,
      deviceId: "android:bat-1",
      level: 77,
      charging: false,
      updatedAt: Date.now(),
    });
    const devA = makeDevice({ deviceId: "android:bat-1", name: "Battery Phone" });

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    const renderWall = () =>
      act(async () => {
        root.render(
          <I18nProvider>
            <DeviceWallView
              devices={[devA]}
              activeRuns={[]}
              activeInterventions={[]}
              syncTargetIds={[]}
              onToggleSyncTarget={vi.fn()}
              onOpenDevice={vi.fn()}
            />
          </I18nProvider>,
        );
        await Promise.resolve();
      });

    await renderWall();
    expect(batterySpy).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("77");

    // Unmount and remount within TTL -> uses cached battery without issuing another request
    await act(async () => {
      root.render(<div />);
    });
    await renderWall();
    expect(batterySpy).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("77");
  });

  it("opens Master-Slave split sync view inside DeviceWallView, switches master, and toggles sync pause", async () => {
    localStorage.clear();
    localStorage.setItem("pilotlight:locale", "en-US");
    const devA = makeDevice({ deviceId: "android:a", name: "Master A" });
    const devB = makeDevice({ deviceId: "android:b", name: "Follower B" });

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceWallView
            devices={[devA, devB]}
            activeRuns={[]}
            activeInterventions={[]}
            syncTargetIds={["android:a", "android:b"]}
            onToggleSyncTarget={vi.fn()}
            onOpenDevice={vi.fn()}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    const startSyncBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.includes("Start Sync"),
    );
    expect(startSyncBtn).toBeDefined();
    expect(startSyncBtn?.className).not.toContain("pl-btn-primary");

    await act(async () => {
      startSyncBtn?.click();
      await Promise.resolve();
    });

    // Split view opens with Master A on left and Follower B on right
    expect(container.querySelector(".pl-wall-sync-split")).not.toBeNull();
    expect(container.querySelector(".pl-wall-master-pane")?.textContent).toContain("Master A");
    expect(container.querySelector(".pl-wall-slaves-pane")?.textContent).toContain("Follower B");

    // Pause sync toggles master-only badge
    const pauseSyncBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.includes("Pause Sync"),
    );
    await act(async () => {
      pauseSyncBtn?.click();
    });
    expect(container.querySelector(".pl-wall-master-pane")?.textContent).toContain("Master Only");

    // Clicking "Make Master" swaps Follower B into left master pane
    const makeMasterBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.includes("Make Master"),
    );
    await act(async () => {
      makeMasterBtn?.click();
    });
    expect(container.querySelector(".pl-wall-master-pane")?.textContent).toContain("Follower B");
    expect(container.querySelector(".pl-wall-slaves-pane")?.textContent).toContain("Master A");
  });

  it("shows soft sleeping overlay for idle asleep devices and hides it while awake or busy", async () => {
    localStorage.clear();
    localStorage.setItem("pilotlight:locale", "en-US");
    const createObjectURL = vi.fn(() => "blob:mock-sleep-frame");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers(),
        blob: async () => new Blob(["img"], { type: "image/webp" }),
      } as unknown as Response),
    );
    vi.spyOn(api, "getScreenState").mockImplementation(async (deviceId) => ({
      supported: true,
      deviceId,
      isAwake: deviceId === "android:oled-off",
      awake: deviceId === "android:oled-off",
      screenOn: false,
      locked: deviceId === "android:asleep",
    }));

    const asleepDev = makeDevice({ deviceId: "android:asleep", name: "Asleep Phone" });
    const oledOffDev = makeDevice({ deviceId: "android:oled-off", name: "OLED Off Phone" });

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceWallView
            devices={[asleepDev, oledOffDev]}
            activeRuns={[]}
            activeInterventions={[]}
            syncTargetIds={[]}
            onToggleSyncTarget={vi.fn()}
            onOpenDevice={vi.fn()}
          />
        </I18nProvider>,
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    const overlays = container.querySelectorAll(".pl-wall-sleep-overlay");
    expect(overlays).toHaveLength(1);
    expect(overlays[0]?.textContent).toContain("Device sleeping");
    expect(overlays[0]?.textContent).toContain("Click to open & wake");

    // Running a task suppresses the sleeping overlay
    await act(async () => {
      root.render(
        <I18nProvider>
          <DeviceWallView
            devices={[asleepDev, oledOffDev]}
            activeRuns={[
              {
                runId: "run-wake-1",
                targetKind: "device",
                targetId: "android:asleep",
                runKind: "script",
                label: "Active Task",
                startedAt: Date.now(),
                dryRun: false,
              },
            ]}
            activeInterventions={[]}
            syncTargetIds={[]}
            onToggleSyncTarget={vi.fn()}
            onOpenDevice={vi.fn()}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    expect(container.querySelectorAll(".pl-wall-sleep-overlay")).toHaveLength(0);
  });
});

describe("DeviceScreenConsole sync filtering, serialized queue, warnings, and Home fallback", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.setItem("pilotlight:locale", "en-US");
    resetDeviceBatteryCache();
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
        label: "Health Check",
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
    expect(banner?.textContent).toContain("1 device(s)");
    expect(banner?.textContent).toContain("2 offline/busy skipped");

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
      "Some sync targets skipped or failed",
      expect.objectContaining({
        tone: "warn",
        detail: "Target OK: busy",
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
    expect(warnBanner?.textContent).toContain(
      "All sync targets are currently offline or busy — gestures paused",
    );
  });
});
