import type { ScrcpyClientContract } from "@pilot/contracts";
import {
  type AdbCommandResult,
  type AdbExecutor,
  AndroidPlatformAdapter,
  resolveDefaultAssetsDir,
} from "@pilot/device-gateway";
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

function createMockExecutor(responder: (args: readonly string[]) => AdbCommandResult): AdbExecutor {
  return {
    async run(args) {
      return responder(args);
    },
    spawn() {
      throw new Error("not used");
    },
  };
}

function createFakeScrcpyClient(
  deviceId: string,
  transportAddr: string,
  videoCodec: "h264" | "h265",
  shouldFail: boolean,
): ScrcpyClientContract {
  let running = false;
  return {
    deviceId,
    config: {
      deviceId,
      transportAddr,
      maxSize: 1280,
      maxFps: 30,
      videoBitRate: 4_000_000,
      iFrameInterval: 4,
      videoCodec,
      stayAwake: true,
      powerOffOnClose: false,
      cleanup: true,
      powerOn: true,
      connectTimeoutMs: 5_000,
    },
    get running() {
      return running;
    },
    async start() {
      if (shouldFail) {
        throw new Error(
          `Device ${transportAddr} is not connected; ensure the phone is on the same LAN (failed to connect to '${transportAddr}': Connection refused)`,
        );
      }
      running = true;
    },
    async stop() {
      running = false;
    },
    async injectTouch() {},
    async injectScroll() {},
    async injectKeycode() {},
    async pressBack() {},
    async pressHome() {},
    async pressAppSwitch() {},
    async pressVolumeUp() {},
    async pressVolumeDown() {},
    async expandNotifications() {},
    async collapsePanels() {},
    async setClipboard() {},
    async getClipboard() {},
    async setDisplayPower() {},
    async rotateDevice() {},
    async resetVideo() {},
  };
}

describe("@pilot/server Android port recovery, push reporting & self-heal watchdog", () => {
  it("authenticates POST /api/agent/report-port, verifies ADB serial, and persists new transportAddr", async () => {
    let activePort = 38439;
    let activeSerial = "TABSERIAL01";

    const androidAdapter = new AndroidPlatformAdapter({
      waitOnlineMs: 30,
      mdnsBrowser: false,
      queryReportedPort: async () => 0,
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        if (joined === `connect 192.168.1.100:${activePort}`) {
          return { exitCode: 0, stdout: "connected", stderr: "", combined: "connected" };
        }
        if (joined === `-s 192.168.1.100:${activePort} get-state`) {
          return { exitCode: 0, stdout: "device\n", stderr: "", combined: "device" };
        }
        if (joined === `-s 192.168.1.100:${activePort} shell getprop ro.serialno`) {
          return { exitCode: 0, stdout: `${activeSerial}\n`, stderr: "", combined: activeSerial };
        }
        return {
          exitCode: 1,
          stdout: "",
          stderr: "Connection refused",
          combined: "Connection refused",
        };
      }),
    });

    const inst = await startControlPlane({
      dbPath: ":memory:",
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      platformAdapter: androidAdapter,
      enableBackgroundSchedulers: false,
      requireAuth: true,
    });
    instances.push(inst);
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;
    const dm = inst.context.deviceModule;
    if (!dm) throw new Error("Expected deviceModule");

    inst.context.deviceRepo.upsert({
      deviceId: "android:test-tablet",
      name: "Test Tablet",
      platform: "android",
      hardwareSerial: "android:TABSERIAL01",
      transportAddr: "192.168.1.100:35113",
      enabled: true,
    });

    const token = dm.getAgentReportToken("android:test-tablet");

    // 1. Rejects invalid token even when public route is mounted before admin auth
    const badAuth = await fetch(`${baseUrl}/api/agent/report-port`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Pilotlight-Agent-Token": "wrong-token",
      },
      body: JSON.stringify({
        deviceId: "android:test-tablet",
        port: 38439,
      }),
    });
    expect(badAuth.status).toBe(401);

    // 2. Accepts valid token, verifies ADB online + matching serial, updates SQLite & emits device:updated
    const events: Array<{ deviceId: string }> = [];
    inst.context.eventBus.on("device:updated", (evt) => events.push(evt));

    const okRes = await fetch(`${baseUrl}/api/agent/report-port`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Pilotlight-Agent-Token": token,
      },
      body: JSON.stringify({
        deviceId: "android:test-tablet",
        port: 38439,
        host: "192.168.1.100",
      }),
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({
      ok: true,
      deviceId: "android:test-tablet",
      transportAddr: "192.168.1.100:38439",
      updated: true,
    });
    expect(inst.context.deviceRepo.getById("android:test-tablet")?.transportAddr).toBe(
      "192.168.1.100:38439",
    );
    expect(events.some((e) => e.deviceId === "android:test-tablet")).toBe(true);

    // 3. Rejects when reported port belongs to a different device (hardwareSerial mismatch)
    activePort = 41234;
    activeSerial = "OTHER_DEVICE_99";
    const mismatchRes = await fetch(`${baseUrl}/api/agent/report-port`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Pilotlight-Agent-Token": token,
      },
      body: JSON.stringify({
        deviceId: "android:test-tablet",
        port: 41234,
      }),
    });
    expect(mismatchRes.status).toBe(409);
    expect(inst.context.deviceRepo.getById("android:test-tablet")?.transportAddr).toBe(
      "192.168.1.100:38439",
    );
  });

  it("recovers drifted port before scrcpy startup without falsely falling back from H.265 to H.264", async () => {
    const androidAdapter = new AndroidPlatformAdapter({
      waitOnlineMs: 30,
      mdnsBrowser: false,
      queryReportedPort: async (host) => (host === "192.168.1.100" ? 39111 : 0),
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        if (joined === "connect 192.168.1.100:39111") {
          return { exitCode: 0, stdout: "connected", stderr: "", combined: "connected" };
        }
        if (joined === "-s 192.168.1.100:39111 get-state") {
          return { exitCode: 0, stdout: "device\n", stderr: "", combined: "device" };
        }
        if (joined === "-s 192.168.1.100:39111 shell getprop ro.serialno") {
          return { exitCode: 0, stdout: "TABSERIAL02\n", stderr: "", combined: "TABSERIAL02" };
        }
        return {
          exitCode: 1,
          stdout: "",
          stderr: "Connection refused",
          combined: "Connection refused",
        };
      }),
    });

    const attempts: Array<{ addr: string; codec: "h264" | "h265" }> = [];
    let instRef: ControlPlaneInstance | undefined;
    const inst = await startControlPlane({
      dbPath: ":memory:",
      assetsDir: resolveDefaultAssetsDir(),
      host: "127.0.0.1",
      port: 0,
      platformAdapter: androidAdapter,
      scrcpyClientFactory: (deviceId, _callbacks, overrides) => {
        const rec = instRef?.context.deviceRepo.getById(deviceId);
        const addr = rec?.transportAddr ?? "192.168.1.100:35113";
        const codec = overrides?.videoCodec ?? "h264";
        attempts.push({ addr, codec });
        return createFakeScrcpyClient(deviceId, addr, codec, addr === "192.168.1.100:35113");
      },
      enableBackgroundSchedulers: false,
    });
    instRef = inst;
    instances.push(inst);

    const dm = inst.context.deviceModule;
    if (!dm) throw new Error("Expected deviceModule");

    inst.context.deviceRepo.upsert({
      deviceId: "android:test-tablet",
      name: "Test Tablet",
      platform: "android",
      hardwareSerial: "android:TABSERIAL02",
      transportAddr: "192.168.1.100:35113",
      enabled: true,
    });

    await dm.scrcpyHub.ensureDeviceStream("android:test-tablet");

    expect(inst.context.deviceRepo.getById("android:test-tablet")?.transportAddr).toBe(
      "192.168.1.100:39111",
    );
    expect(attempts).toEqual([
      { addr: "192.168.1.100:35113", codec: "h265" },
      { addr: "192.168.1.100:39111", codec: "h265" },
    ]);
    expect(dm.scrcpyHub.isStreamRunning("android:test-tablet")).toBe(true);
  });

  it("background self-heal watchdog recovers drifted port via mDNS and restarts dead android-agent", async () => {
    const androidAdapter = new AndroidPlatformAdapter({
      waitOnlineMs: 30,
      queryReportedPort: async () => 0,
      mdnsBrowser: async () => [
        {
          connectAddr: "192.168.1.100:40222",
          transport: "tls",
          host: "192.168.1.100",
          instanceName: "adb-TABSERIAL03-xyz999",
          serial: "TABSERIAL03",
          txt: {},
        },
      ],
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        if (joined === "devices -l") {
          return { exitCode: 0, stdout: "List of devices attached\n", stderr: "", combined: "" };
        }
        if (joined === "connect 192.168.1.100:40222") {
          return { exitCode: 0, stdout: "connected", stderr: "", combined: "connected" };
        }
        if (joined === "-s 192.168.1.100:40222 get-state") {
          return { exitCode: 0, stdout: "device\n", stderr: "", combined: "device" };
        }
        if (joined === "-s 192.168.1.100:40222 shell getprop ro.serialno") {
          return { exitCode: 0, stdout: "TABSERIAL03\n", stderr: "", combined: "TABSERIAL03" };
        }
        return {
          exitCode: 1,
          stdout: "",
          stderr: "Connection refused",
          combined: "Connection refused",
        };
      }),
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

    const dm = inst.context.deviceModule;
    if (!dm) throw new Error("Expected deviceModule");

    inst.context.deviceRepo.upsert({
      deviceId: "android:test-tablet",
      name: "Test Tablet",
      platform: "android",
      hardwareSerial: "android:TABSERIAL03",
      transportAddr: "192.168.1.100:35113",
      enabled: true,
    });

    const ensureAgentSpy = vi
      .spyOn(dm.ocrManager, "ensureRunning")
      .mockResolvedValue("192.168.1.100");

    await dm.runSelfHealTick();

    expect(inst.context.deviceRepo.getById("android:test-tablet")?.transportAddr).toBe(
      "192.168.1.100:40222",
    );
    expect(ensureAgentSpy).toHaveBeenCalledWith(
      "android:test-tablet",
      "192.168.1.100:40222",
      expect.objectContaining({
        deviceId: "android:test-tablet",
        reportUrl: expect.stringMatching(/\/api\/agent\/report-port$/),
        token: dm.getAgentReportToken("android:test-tablet"),
      }),
    );
  });
});
