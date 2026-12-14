import {
  extractDeviceScrcpyOverride,
  type PlatformAdapter,
  SCRCPY_QUALITY_PRESETS,
} from "@pilot/contracts";
import { resolveDefaultAssetsDir } from "@pilot/device-gateway";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ControlPlaneInstance, startControlPlane } from "../src/index.js";

const instances: ControlPlaneInstance[] = [];

afterEach(async () => {
  while (instances.length > 0) {
    const inst = instances.pop();
    if (inst) {
      await inst.close();
    }
  }
});

function createMockPlatform(): PlatformAdapter {
  return {
    name: "mock-android",
    platform: "android",
    scanDevices: async () => [],
    connect: async () => {
      throw new Error("not used");
    },
  };
}

describe("@pilot/server per-device scrcpy quality override API", () => {
  it("persists, validates, clears scrcpyOverride and restarts active stream on change", async () => {
    const inst = await startControlPlane({
      dbPath: ":memory:",
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      platformAdapter: createMockPlatform(),
      enableBackgroundSchedulers: false,
    });
    instances.push(inst);
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;

    // 1. Create tablet device with tablet preset override
    const createRes = await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "android:test-tablet",
        name: "Test Tablet",
        platform: "android",
        transportAddr: "192.168.1.100:5555",
        scrcpyOverride: { preset: "tablet", videoCodec: "h265" },
      }),
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { item: { metadata: Record<string, unknown> } };
    expect(extractDeviceScrcpyOverride(created.item.metadata)).toEqual({
      preset: "tablet",
      ...SCRCPY_QUALITY_PRESETS.tablet,
      videoCodec: "h265",
    });

    // 2. Reject invalid override values
    const badRes = await fetch(`${baseUrl}/api/devices/android%3Atest-tablet`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scrcpyOverride: { maxSize: 100 },
      }),
    });
    expect(badRes.status).toBe(400);

    // 3. Updating scrcpyOverride while stream is active triggers restartDeviceStream
    const dm = inst.context.deviceModule;
    expect(dm).toBeDefined();
    if (!dm) throw new Error("Expected deviceModule in full mode");
    const isRunningSpy = vi.spyOn(dm.scrcpyHub, "isStreamRunning").mockReturnValue(true);
    const restartSpy = vi.spyOn(dm.scrcpyHub, "restartDeviceStream").mockResolvedValue(undefined);

    const updateRes = await fetch(`${baseUrl}/api/devices/android%3Atest-tablet`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scrcpyOverride: { preset: "uhd" },
      }),
    });
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as { item: { metadata: Record<string, unknown> } };
    expect(extractDeviceScrcpyOverride(updated.item.metadata)).toEqual({
      preset: "uhd",
      ...SCRCPY_QUALITY_PRESETS.uhd,
    });
    expect(isRunningSpy).toHaveBeenCalledWith("android:test-tablet");
    expect(restartSpy).toHaveBeenCalledWith("android:test-tablet", { resetFallback: true });

    // 4. Setting scrcpyOverride to null clears the override and falls back to global config
    restartSpy.mockClear();
    const clearRes = await fetch(`${baseUrl}/api/devices/android%3Atest-tablet`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scrcpyOverride: null,
      }),
    });
    expect(clearRes.status).toBe(200);
    const cleared = (await clearRes.json()) as { item: { metadata: Record<string, unknown> } };
    expect(extractDeviceScrcpyOverride(cleared.item.metadata)).toBeNull();
    expect(restartSpy).toHaveBeenCalledTimes(1);
  });
});
