// @vitest-environment jsdom
import "../test-setup.js";
import { DEFAULT_HEADLESS_POOL_ID } from "@pilot/contracts";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api/client.js";
import type { FleetDeviceItem, StatusPayload } from "../lib/api/types.js";
import { I18nProvider } from "../lib/i18n/index.js";
import { useScriptEditorState } from "../pages/scripts/useScriptEditorState.js";

const mockStore = {
  status: null as Partial<StatusPayload> | null,
  get statusLoaded() {
    return this.status !== null;
  },
  get isHeadlessMode() {
    return this.status?.mode === "headless" || this.status?.devices?.enabled === false;
  },
  devices: [] as FleetDeviceItem[],
  navigate: vi.fn(),
  openMonitor: vi.fn(),
  pushToast: vi.fn(),
  refreshStatus: vi.fn().mockResolvedValue(undefined),
};

vi.mock("../lib/store.js", () => ({
  useAppStore: () => mockStore,
}));

function makeDevice(deviceId: string, platform: "android" | "ios" = "android"): FleetDeviceItem {
  return {
    deviceId,
    name: `Phone ${deviceId}`,
    platform,
    transportAddr: "127.0.0.1:5555",
    enabled: true,
    connectionStatus: "online",
  } as FleetDeviceItem;
}

function HookHarness({
  effectiveDevices,
  onReload,
  onState,
}: {
  effectiveDevices: FleetDeviceItem[];
  onReload: () => Promise<void>;
  onState: (state: ReturnType<typeof useScriptEditorState>) => void;
}) {
  const state = useScriptEditorState({ effectiveDevices, onReload });
  useEffect(() => {
    onState(state);
  });
  onState(state);
  return null;
}

describe("useScriptEditorState Save & Dry-Run target contract", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.setItem("pilotlight:locale", "en-US");
    mockStore.status = {
      mode: "full",
      devices: { enabled: true, persistedCount: 1, activeLeases: 0 },
    };
    mockStore.devices = [];
    mockStore.navigate.mockReset();
    mockStore.openMonitor.mockReset();
    mockStore.pushToast.mockReset();
    mockStore.refreshStatus.mockReset().mockResolvedValue(undefined);
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container?.remove();
  });

  async function mountHook(effectiveDevices: FleetDeviceItem[]) {
    let latest!: ReturnType<typeof useScriptEditorState>;
    const onReload = vi.fn().mockResolvedValue(undefined);
    const captureState = (state: ReturnType<typeof useScriptEditorState>) => {
      latest = state;
    };

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <I18nProvider>
          <HookHarness
            effectiveDevices={effectiveDevices}
            onReload={onReload}
            onState={captureState}
          />
        </I18nProvider>,
      );
    });
    return {
      getState: () => latest,
      onReload,
    };
  }

  it("sends targetKind='headless' and targetId='headless:default' when dry-running a headless script", async () => {
    mockStore.status = {
      mode: "headless",
      devices: { enabled: false, persistedCount: 0, activeLeases: 0 },
    };
    const saveSpy = vi.spyOn(api, "saveScript").mockResolvedValue({
      item: { scriptId: "custom.headless_demo", name: "Headless Demo" },
    } as never);
    const runSpy = vi.spyOn(api, "runScript").mockResolvedValue({
      item: { runId: "run-headless-1", status: "running" },
    } as never);

    const { getState } = await mountHook([]);

    await act(async () => {
      getState().openEditor();
    });

    expect(getState().editorModalProps.platforms).toEqual(["headless"]);
    expect(getState().editorModalProps.files[0]?.content).toContain("defineHeadlessScript");

    await act(async () => {
      getState().editorModalProps.onSave({ dryRun: true });
      await Promise.resolve();
    });

    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(runSpy).toHaveBeenCalledWith("custom.headless_demo", {
      targetKind: "headless",
      targetId: DEFAULT_HEADLESS_POOL_ID,
      dryRun: true,
    });
    expect(mockStore.openMonitor).toHaveBeenCalledWith("run-headless-1");
  });

  it("sends targetKind='device' and targetId=<deviceId> when dry-running a device script", async () => {
    const dev = makeDevice("dev-android-1", "android");
    mockStore.status = {
      mode: "full",
      devices: { enabled: true, persistedCount: 1, activeLeases: 0 },
    };
    mockStore.devices = [dev];

    const saveSpy = vi.spyOn(api, "saveScript").mockResolvedValue({
      item: { scriptId: "custom.device_demo", name: "Device Demo" },
    } as never);
    const runSpy = vi.spyOn(api, "runScript").mockResolvedValue({
      item: { runId: "run-device-1", status: "running" },
    } as never);

    const { getState } = await mountHook([dev]);

    await act(async () => {
      getState().openEditor();
    });

    expect(getState().editorModalProps.platforms).toEqual(["android"]);

    await act(async () => {
      getState().editorModalProps.onSave({ dryRun: true });
      await Promise.resolve();
    });

    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(runSpy).toHaveBeenCalledWith("custom.device_demo", {
      targetKind: "device",
      targetId: "dev-android-1",
      dryRun: true,
    });
    expect(mockStore.openMonitor).toHaveBeenCalledWith("run-device-1");
  });
});
