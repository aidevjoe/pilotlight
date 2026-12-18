import type { DeviceAdapter, PlatformAdapter } from "@pilot/contracts";
import {
  AdbCliRunner,
  AndroidPlatformAdapter,
  resolveDefaultAssetsDir,
} from "@pilot/device-gateway";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ControlPlaneInstance, startControlPlane } from "../src/index.js";
import { clearBatteryCacheForTests } from "../src/routes/devices/screen.js";

const instances: ControlPlaneInstance[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  clearBatteryCacheForTests();
  while (instances.length > 0) {
    const inst = instances.pop();
    if (inst) {
      await inst.close();
    }
  }
});

function makeMockAdapter(deviceId: string, transportAddr = deviceId): DeviceAdapter {
  return {
    name: "mock-android",
    deviceId,
    platform: "android",
    transportAddr,
    getDisplaySize: async () => ({ width: 1080, height: 2400 }),
    refreshDisplaySize: async () => ({ width: 1080, height: 2400 }),
    screenshot: async () => new Uint8Array(),
    dumpHierarchy: async () => "<hierarchy />",
    currentApp: async () => "com.example.app",
    click: async () => {},
    swipe: async () => {},
    swipePoints: async () => {},
    back: async () => {},
    pressKey: async () => {},
    inputText: async () => {},
    startApp: async () => {},
    startUrl: async () => {},
    close: async () => {},
  };
}

describe("@pilot/server device scan dedup, battery cache, and ADB shell", () => {
  it("deduplicates multiple channels for the same registered device in GET /api/devices/scan and merges metadata", async () => {
    const mockPlatform: PlatformAdapter = {
      name: "mock-multi",
      platform: "android",
      scanDevices: async () => [
        {
          transportAddr: "adb-TEST0001-abc._adb-tls-connect._tcp",
          state: "online",
          platform: "android",
          info: "product:test model:Test_Phone",
          hardwareSerial: "android:TEST0001",
          pairAddr: "192.168.1.100:37000",
        },
        {
          transportAddr: "192.168.1.100:41555",
          state: "online",
          platform: "android",
          info: "mdns:tls",
          hardwareSerial: "android:TEST0001",
        },
      ],
      connect: async (deviceId, transportAddr) => makeMockAdapter(deviceId, transportAddr),
    };

    const inst = await startControlPlane({
      dbPath: ":memory:",
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      platformAdapter: mockPlatform,
      enableBackgroundSchedulers: false,
    });
    instances.push(inst);
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;

    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "android:test-phone",
        name: "Test Phone",
        platform: "android",
        transportAddr: "192.168.1.100:41555",
        hardwareSerial: "android:TEST0001",
      }),
    });

    const scanRes = await fetch(`${baseUrl}/api/devices/scan`);
    expect(scanRes.status).toBe(200);
    const scanJson = (await scanRes.json()) as {
      items: Array<{
        transportAddr: string;
        suggestedName: string;
        pairAddr?: string;
        info: string;
        resolvedDeviceId: string | null;
      }>;
    };

    expect(scanJson.items).toHaveLength(1);
    expect(scanJson.items[0]).toMatchObject({
      transportAddr: "192.168.1.100:41555",
      suggestedName: "Test Phone",
      pairAddr: "192.168.1.100:37000",
      resolvedDeviceId: "android:test-phone",
    });
    expect(scanJson.items[0]?.info).toContain("model:Test_Phone");
  });

  it("caches battery reads (including short negative cache on error), supports ?force=1, and returns unsupported for iOS", async () => {
    let batteryCalls = 0;
    let shouldFail = false;

    const androidAdapter = new AndroidPlatformAdapter({
      mdnsBrowser: false,
      executor: {
        run: async (args) => {
          if (args.includes("dumpsys") && args.includes("battery")) {
            batteryCalls += 1;
            if (shouldFail) {
              return {
                exitCode: 1,
                stdout: "",
                stderr: "device offline",
                combined: "device offline",
              };
            }
            return {
              exitCode: 0,
              stdout: "  USB powered: true\n  status: 2\n  level: 83\n  scale: 100\n",
              stderr: "",
              combined: "",
            };
          }
          return { exitCode: 0, stdout: "", stderr: "", combined: "" };
        },
        spawn: () => {
          throw new Error("not used");
        },
      },
    });

    const inst = await startControlPlane({
      dbPath: ":memory:",
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      platformAdapter: androidAdapter,
      enableBackgroundSchedulers: false,
    });
    instances.push(inst);
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;

    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "android:bat-1",
        name: "Battery Phone",
        platform: "android",
        transportAddr: "192.168.1.101:5555",
      }),
    });
    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "ios:bat-2",
        name: "Test-iPhone",
        platform: "ios",
        transportAddr: "http://192.168.1.102:8100",
      }),
    });

    // 1. First read populates cache; second read hits cache
    const res1 = await fetch(`${baseUrl}/api/devices/android%3Abat-1/battery`);
    expect(res1.status).toBe(200);
    expect(await res1.json()).toMatchObject({
      supported: true,
      deviceId: "android:bat-1",
      level: 83,
      charging: true,
    });
    const res2 = await fetch(`${baseUrl}/api/devices/android%3Abat-1/battery`);
    expect(res2.status).toBe(200);
    expect(batteryCalls).toBe(1);

    // 2. ?force=1 bypasses cache; failing read is briefly negative-cached
    shouldFail = true;
    const resFail1 = await fetch(`${baseUrl}/api/devices/android%3Abat-1/battery?force=1`);
    expect(resFail1.status).toBe(200);
    expect(await resFail1.json()).toMatchObject({
      supported: true,
      level: null,
      charging: false,
    });
    expect(batteryCalls).toBe(2);

    const resFail2 = await fetch(`${baseUrl}/api/devices/android%3Abat-1/battery`);
    expect(resFail2.status).toBe(200);
    expect(batteryCalls).toBe(2);

    // 3. iOS device returns supported: false
    const resIos = await fetch(`${baseUrl}/api/devices/ios%3Abat-2/battery`);
    expect(resIos.status).toBe(200);
    expect(await resIos.json()).toMatchObject({
      supported: false,
      deviceId: "ios:bat-2",
      level: null,
      charging: false,
    });
  });

  it("validates platform before connect, guards leading dash, truncates output, and writes audit logs in POST /api/devices/:id/shell", async () => {
    const connectSpy = vi.fn(async (deviceId: string, transportAddr: string) =>
      makeMockAdapter(deviceId, transportAddr),
    );
    const mockPlatform: PlatformAdapter = {
      name: "mock-multi",
      platform: "android",
      scanDevices: async () => [],
      connect: connectSpy,
    };

    const runSpy = vi.spyOn(AdbCliRunner.prototype, "run").mockImplementation(async (args) => {
      const cmd = args[args.length - 1] ?? "";
      if (cmd === "long-output") {
        return {
          exitCode: 0,
          stdout: "x".repeat(70_000),
          stderr: "",
          combined: "",
        };
      }
      return {
        exitCode: 0,
        stdout: `args:${args.join("|")}\n`,
        stderr: "",
        combined: "",
      };
    });

    const inst = await startControlPlane({
      dbPath: ":memory:",
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      platformAdapter: mockPlatform,
      enableBackgroundSchedulers: false,
    });
    instances.push(inst);
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;

    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "android:sh-1",
        name: "Shell Phone",
        platform: "android",
        transportAddr: "192.168.1.105:5555",
      }),
    });
    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "ios:sh-2",
        name: "Test-iPhone",
        platform: "ios",
        transportAddr: "http://192.168.1.106:8100",
      }),
    });

    // 1. iOS device rejected before platform.connect() is called
    const iosRes = await fetch(`${baseUrl}/api/devices/ios%3Ash-2/shell`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: "id" }),
    });
    expect(iosRes.status).toBe(400);
    expect(connectSpy).not.toHaveBeenCalled();

    // 2. Leading dash command uses `--` separator
    const dashRes = await fetch(`${baseUrl}/api/devices/android%3Ash-1/shell`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: "-h" }),
    });
    expect(dashRes.status).toBe(200);
    const dashJson = (await dashRes.json()) as { ok: boolean; stdout: string };
    expect(dashJson.ok).toBe(true);
    expect(dashJson.stdout).toContain("-s|192.168.1.105:5555|shell|--|-h");

    // 3. Long output truncated to 65536 chars
    const longRes = await fetch(`${baseUrl}/api/devices/android%3Ash-1/shell`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: "long-output" }),
    });
    expect(longRes.status).toBe(200);
    const longJson = (await longRes.json()) as { stdout: string; truncated: boolean };
    expect(longJson.truncated).toBe(true);
    expect(longJson.stdout).toHaveLength(65_536);
    expect(runSpy).toHaveBeenCalledTimes(2);

    // 4. Audit log contains device.shell entries
    const auditRes = await fetch(`${baseUrl}/api/audit?action=device.shell`);
    expect(auditRes.status).toBe(200);
    const auditJson = (await auditRes.json()) as {
      items: Array<{ action: string; resourceId?: string; outcome: string }>;
    };
    expect(auditJson.items.length).toBeGreaterThanOrEqual(2);
    expect(auditJson.items[0]).toMatchObject({
      action: "device.shell",
      resourceId: "android:sh-1",
      outcome: "success",
    });
  });
});
