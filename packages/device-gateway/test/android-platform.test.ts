import { describe, expect, it } from "vitest";
import {
  type AdbCommandResult,
  type AdbExecutor,
  AndroidPlatformAdapter,
  parsePowerState,
} from "../src/index.js";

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

describe("@pilot/device-gateway AndroidPlatformAdapter", () => {
  it("parses adb devices -l output into ScannedDevice records", async () => {
    const adapter = new AndroidPlatformAdapter({
      executor: createMockExecutor((args) => {
        expect(args).toEqual(["devices", "-l"]);
        return {
          exitCode: 0,
          stdout: [
            "List of devices attached",
            "192.168.1.100:5555      device product:demo model:DEMO_PHONE transport_id:1",
            "192.168.1.101:37111     offline transport_id:2",
            "ABC123                 unauthorized usb:1-1",
          ].join("\n"),
          stderr: "",
          combined: "",
        };
      }),
    });

    const all = await adapter.scanDevices();
    expect(all).toHaveLength(3);
    expect(all[0]).toMatchObject({
      transportAddr: "192.168.1.100:5555",
      state: "online",
      platform: "android",
    });
    expect(all[1]?.state).toBe("offline");
    expect(all[2]?.state).toBe("unauthorized");
    expect(await adapter.listOnlineDevices()).toHaveLength(1);
  });

  it("falls back through ro.serialno -> ro.boot.serialno -> android_id for stableKey", async () => {
    const adapter = new AndroidPlatformAdapter({
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        if (joined.includes("ro.serialno")) {
          return { exitCode: 0, stdout: "unknown\n", stderr: "", combined: "unknown" };
        }
        if (joined.includes("ro.boot.serialno")) {
          return { exitCode: 0, stdout: "\n", stderr: "", combined: "" };
        }
        if (joined.includes("android_id")) {
          return { exitCode: 0, stdout: "a1b2c3d4e5f6\n", stderr: "", combined: "a1b2c3d4e5f6" };
        }
        return { exitCode: 1, stdout: "", stderr: "", combined: "" };
      }),
    });

    expect(await adapter.probeStableKey("192.168.1.100:5555")).toBe("android:a1b2c3d4e5f6");
  });

  it("recovers drifted wireless debugging port via 18082 reporter", async () => {
    const calls: string[] = [];
    const adapter = new AndroidPlatformAdapter({
      waitOnlineMs: 50,
      queryReportedPort: async (host) => (host === "192.168.1.100" ? 41999 : 0),
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        calls.push(joined);
        if (joined === "connect 192.168.1.100:5555") {
          return {
            exitCode: 1,
            stdout: "",
            stderr: "Connection refused",
            combined: "Connection refused",
          };
        }
        if (joined === "-s 192.168.1.100:5555 get-state") {
          return { exitCode: 1, stdout: "", stderr: "offline", combined: "offline" };
        }
        if (joined === "connect 192.168.1.100:41999") {
          return { exitCode: 0, stdout: "connected", stderr: "", combined: "connected" };
        }
        if (joined === "-s 192.168.1.100:41999 get-state") {
          return { exitCode: 0, stdout: "device\n", stderr: "", combined: "device" };
        }
        return { exitCode: 1, stdout: "", stderr: "", combined: "" };
      }),
    });

    const result = await adapter.ensureConnected("192.168.1.100:5555");
    expect(result).toEqual({ transportAddr: "192.168.1.100:41999", state: "online" });
    expect(calls).toContain("connect 192.168.1.100:41999");
  });

  it("recovers fixed port via another online channel on same host using adb tcpip", async () => {
    let tcpipTriggered = false;
    const adapter = new AndroidPlatformAdapter({
      waitOnlineMs: 50,
      queryReportedPort: async () => 0,
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        if (joined === "devices -l") {
          return {
            exitCode: 0,
            stdout: "List of devices attached\n192.168.1.100:38888 device\n",
            stderr: "",
            combined: "",
          };
        }
        if (joined === "-s 192.168.1.100:38888 tcpip 5555") {
          tcpipTriggered = true;
          return {
            exitCode: 0,
            stdout: "restarting in TCP mode port: 5555",
            stderr: "",
            combined: "",
          };
        }
        if (joined === "connect 192.168.1.100:5555") {
          return tcpipTriggered
            ? { exitCode: 0, stdout: "connected", stderr: "", combined: "connected" }
            : {
                exitCode: 1,
                stdout: "",
                stderr: "Connection refused",
                combined: "Connection refused",
              };
        }
        if (joined === "-s 192.168.1.100:5555 get-state") {
          return tcpipTriggered
            ? { exitCode: 0, stdout: "device\n", stderr: "", combined: "device" }
            : { exitCode: 1, stdout: "", stderr: "offline", combined: "offline" };
        }
        return { exitCode: 1, stdout: "", stderr: "", combined: "" };
      }),
    });

    const result = await adapter.ensureConnected("192.168.1.100:5555");
    expect(tcpipTriggered).toBe(true);
    expect(result).toEqual({ transportAddr: "192.168.1.100:5555", state: "online" });
  });

  it("parses Flyme/Android power & keyguard state safely via readPowerState", async () => {
    const awakeLocked = parsePowerState(
      "mWakefulness=Awake\nDisplay Power: state=ON\n---PILOT-WINDOW---\nisKeyguardShowing=true",
    );
    expect(awakeLocked).toEqual({
      wakefulness: "Awake",
      isAwake: true,
      isKeyguardShowing: true,
      displayState: "ON",
      screenOn: true,
      rawOk: true,
    });

    expect(parsePowerState("mDreamingLockscreen=true")).toMatchObject({
      wakefulness: "unknown",
      isAwake: false,
      isKeyguardShowing: true,
      screenOn: null,
      rawOk: true,
    });

    expect(
      parsePowerState("mWakefulness=Awake\nmHoldingDisplaySuspendBlocker=false"),
    ).toMatchObject({
      isAwake: true,
      screenOn: false,
    });

    expect(parsePowerState("")).toEqual({
      wakefulness: "unknown",
      isAwake: false,
      isKeyguardShowing: null,
      displayState: null,
      screenOn: null,
      rawOk: false,
    });

    const adapter = new AndroidPlatformAdapter({
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        if (joined.includes("dumpsys window displays")) {
          return {
            exitCode: 0,
            stdout: "mWakefulness=Asleep\n---PILOT-WINDOW---\nDisplay Power: state=OFF\n",
            stderr: "",
            combined: "",
          };
        }
        if (joined.includes("dumpsys window activities")) {
          return {
            exitCode: 0,
            stdout: "  isKeyguardShowing=false\n",
            stderr: "",
            combined: "",
          };
        }
        return { exitCode: 1, stdout: "", stderr: "", combined: "" };
      }),
    });

    const state = await adapter.readPowerState("192.168.1.100:5555");
    expect(state).toEqual({
      wakefulness: "Asleep",
      isAwake: false,
      isKeyguardShowing: false,
      displayState: "OFF",
      screenOn: false,
      rawOk: true,
    });
  });

  it("unlocks keyguard with adb input swipe when keyguard is showing", async () => {
    let locked = true;
    const cmds: string[] = [];
    const adapter = new AndroidPlatformAdapter({
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        cmds.push(joined);
        if (joined.includes("wm size")) {
          return { exitCode: 0, stdout: "Physical size: 1080x2400\n", stderr: "", combined: "" };
        }
        if (joined.includes("input swipe")) {
          locked = false;
          return { exitCode: 0, stdout: "", stderr: "", combined: "" };
        }
        if (joined.includes("dumpsys power")) {
          return {
            exitCode: 0,
            stdout: `mWakefulness=Awake\n---PILOT-WINDOW---\nisKeyguardShowing=${locked}\n`,
            stderr: "",
            combined: "",
          };
        }
        return { exitCode: 0, stdout: "", stderr: "", combined: "" };
      }),
    });

    const res = await adapter.unlockKeyguardIfNeeded("192.168.1.100:5555", 0);
    expect(res).toEqual({ wasLocked: true, unlocked: true });
    expect(cmds.some((c) => c.includes("input swipe 540 2280 540 240 600"))).toBe(true);
  });

  it("probes Android devices for online, unauthorized, and offline states", async () => {
    const onlineAdapter = new AndroidPlatformAdapter({
      waitOnlineMs: 20,
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        if (joined === "connect 192.168.1.100:5555") {
          return {
            exitCode: 0,
            stdout: "connected to 192.168.1.100:5555",
            stderr: "",
            combined: "",
          };
        }
        if (joined === "-s 192.168.1.100:5555 get-state") {
          return { exitCode: 0, stdout: "device\n", stderr: "", combined: "device" };
        }
        if (joined === "devices -l") {
          return {
            exitCode: 0,
            stdout:
              "List of devices attached\n192.168.1.100:5555 device product:demo model:DEMO_PHONE transport_id:1\n",
            stderr: "",
            combined: "",
          };
        }
        return { exitCode: 1, stdout: "", stderr: "", combined: "" };
      }),
    });

    const onlineRes = await onlineAdapter.probeDevice("192.168.1.100:5555");
    expect(onlineRes.ok).toBe(true);
    expect(onlineRes.state).toBe("online");
    expect(onlineRes.suggestedName).toBe("DEMO PHONE");

    const unauthAdapter = new AndroidPlatformAdapter({
      waitOnlineMs: 20,
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        if (joined === "connect 192.168.1.101:5555") {
          return {
            exitCode: 0,
            stdout: "connected to 192.168.1.101:5555",
            stderr: "",
            combined: "",
          };
        }
        if (joined === "-s 192.168.1.101:5555 get-state") {
          return {
            exitCode: 1,
            stdout: "",
            stderr: "error: device unauthorized.",
            combined: "error: device unauthorized.",
          };
        }
        return { exitCode: 1, stdout: "", stderr: "", combined: "" };
      }),
    });

    const unauthRes = await unauthAdapter.probeDevice("192.168.1.101:5555");
    expect(unauthRes.ok).toBe(false);
    expect(unauthRes.state).toBe("unauthorized");
    expect(unauthRes.message).toContain("Allow");

    const offlineAdapter = new AndroidPlatformAdapter({
      waitOnlineMs: 20,
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        if (joined === "connect 192.168.1.102:5555") {
          return {
            exitCode: 1,
            stdout: "",
            stderr: "failed to connect to 192.168.1.102:5555",
            combined: "failed to connect to 192.168.1.102:5555",
          };
        }
        if (joined === "-s 192.168.1.102:5555 get-state") {
          return { exitCode: 1, stdout: "", stderr: "offline", combined: "offline" };
        }
        return { exitCode: 1, stdout: "", stderr: "", combined: "" };
      }),
    });

    const offlineRes = await offlineAdapter.probeDevice("192.168.1.102:5555");
    expect(offlineRes.ok).toBe(false);
    expect(offlineRes.state).toBe("offline");
  });

  it("pairs Android 11+ wireless debugging via adb pair", async () => {
    const adapter = new AndroidPlatformAdapter({
      executor: createMockExecutor((args) => {
        if (args[0] === "pair" && args[1] === "192.168.1.100:37123" && args[2] === "123456") {
          return {
            exitCode: 0,
            stdout: "Successfully paired to 192.168.1.100:37123 [guid=adb-xxx]",
            stderr: "",
            combined: "Successfully paired to 192.168.1.100:37123 [guid=adb-xxx]",
          };
        }
        return {
          exitCode: 1,
          stdout: "",
          stderr: "Failed: Wrong password",
          combined: "Failed: Wrong password",
        };
      }),
    });

    const okRes = await adapter.pairDevice("192.168.1.100:37123", "123456");
    expect(okRes.ok).toBe(true);

    const failRes = await adapter.pairDevice("192.168.1.100:37123", "000000");
    expect(failRes.ok).toBe(false);
  });
});
