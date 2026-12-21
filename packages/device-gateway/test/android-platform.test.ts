import { describe, expect, it } from "vitest";
import {
  type AdbCommandResult,
  type AdbExecutor,
  ANDROID_ADB_TCP_SERVICE,
  ANDROID_ADB_TLS_CONNECT_SERVICE,
  ANDROID_ADB_TLS_PAIRING_SERVICE,
  AndroidPlatformAdapter,
  collectAndroidMdnsDevices,
  DNS_TYPE_A,
  DNS_TYPE_PTR,
  DNS_TYPE_SRV,
  DNS_TYPE_TXT,
  enumerateUnicastMdnsPeers,
  evaluateScrcpyVirtualDisplaySupport,
  extractAndroidSerialFromMdnsInstance,
  isPrivateLanIpv4,
  type ParsedDnsRecord,
  parseBatteryState,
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
      mdnsBrowser: false,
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
      "mWakefulness=Awake\nmIsPowered=false\nmScreenOffTimeoutSetting=15000\nDisplay Power: state=ON\n---PILOT-WINDOW---\nisKeyguardShowing=true",
    );
    expect(awakeLocked).toEqual({
      wakefulness: "Awake",
      isAwake: true,
      isKeyguardShowing: true,
      displayState: "ON",
      screenOn: true,
      isPowered: false,
      screenOffTimeoutMs: 15_000,
      rawOk: true,
    });

    expect(parsePowerState("mDreamingLockscreen=true")).toMatchObject({
      wakefulness: "unknown",
      isAwake: false,
      isKeyguardShowing: true,
      screenOn: null,
      isPowered: null,
      screenOffTimeoutMs: null,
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
      isPowered: null,
      screenOffTimeoutMs: null,
      rawOk: false,
    });

    const adapter = new AndroidPlatformAdapter({
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        if (joined.includes("dumpsys window displays")) {
          return {
            exitCode: 0,
            stdout:
              "mWakefulness=Asleep\nmIsPowered=true\nmScreenOffTimeoutSetting=60000\n---PILOT-WINDOW---\nDisplay Power: state=OFF\n",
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
        if (joined.includes("settings put system screen_off_timeout 1800000")) {
          return { exitCode: 0, stdout: "", stderr: "", combined: "" };
        }
        if (joined.includes("settings put system screen_off_timeout 15000")) {
          return {
            exitCode: 0,
            stdout: "",
            stderr: "SecurityException: Permission denial",
            combined: "SecurityException: Permission denial",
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
      isPowered: true,
      screenOffTimeoutMs: 60_000,
      rawOk: true,
    });
    expect(await adapter.setScreenOffTimeout("192.168.1.100:5555", 1_800_000)).toBe(true);
    expect(await adapter.setScreenOffTimeout("192.168.1.100:5555", 15_000)).toBe(false);
    expect(await adapter.setScreenOffTimeout("192.168.1.100:5555", 100)).toBe(false);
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
      mdnsBrowser: false,
      queryReportedPort: async () => 0,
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

  it("collects and merges Android wireless debugging mDNS records safely", () => {
    const connectInst = `adb-DEMO123456-a1B2c3.${ANDROID_ADB_TLS_CONNECT_SERVICE}`;
    const pairInst = `studio-pair1234.${ANDROID_ADB_TLS_PAIRING_SERVICE}`;
    const tcpInst = `legacy-phone.${ANDROID_ADB_TCP_SERVICE}`;
    const unsafeInst = `adb-EVIL123456-x1Y2z3.${ANDROID_ADB_TLS_CONNECT_SERVICE}`;

    const records: ParsedDnsRecord[] = [
      {
        type: DNS_TYPE_PTR,
        name: ANDROID_ADB_TLS_CONNECT_SERVICE,
        labels: ["_adb-tls-connect", "_tcp", "local"],
        target: connectInst,
        targetLabels: ["adb-DEMO123456-a1B2c3", "_adb-tls-connect", "_tcp", "local"],
      },
      {
        type: DNS_TYPE_SRV,
        name: connectInst,
        labels: ["adb-DEMO123456-a1B2c3", "_adb-tls-connect", "_tcp", "local"],
        priority: 0,
        weight: 0,
        port: 41234,
        target: "Test-Android.local",
      },
      {
        type: DNS_TYPE_TXT,
        name: connectInst,
        labels: ["adb-DEMO123456-a1B2c3", "_adb-tls-connect", "_tcp", "local"],
        txt: { v: "ADB_SECURE_SERVICE_VERSION" },
      },
      {
        type: DNS_TYPE_A,
        name: "Test-Android.local",
        labels: ["Test-Android", "local"],
        address: "192.168.1.100",
      },
      {
        type: DNS_TYPE_PTR,
        name: ANDROID_ADB_TLS_PAIRING_SERVICE,
        labels: ["_adb-tls-pairing", "_tcp", "local"],
        target: pairInst,
        targetLabels: ["studio-pair1234", "_adb-tls-pairing", "_tcp", "local"],
      },
      {
        type: DNS_TYPE_SRV,
        name: pairInst,
        labels: ["studio-pair1234", "_adb-tls-pairing", "_tcp", "local"],
        priority: 0,
        weight: 0,
        port: 37123,
        target: "Test-Android.local",
      },
      {
        type: DNS_TYPE_PTR,
        name: ANDROID_ADB_TCP_SERVICE,
        labels: ["_adb", "_tcp", "local"],
        target: tcpInst,
        targetLabels: ["legacy-phone", "_adb", "_tcp", "local"],
      },
      {
        type: DNS_TYPE_SRV,
        name: tcpInst,
        labels: ["legacy-phone", "_adb", "_tcp", "local"],
        priority: 0,
        weight: 0,
        port: 5555,
        target: "Legacy-Phone.local",
      },
      {
        type: DNS_TYPE_TXT,
        name: tcpInst,
        labels: ["legacy-phone", "_adb", "_tcp", "local"],
        txt: { name: "Demo Legacy Phone" },
      },
      {
        type: DNS_TYPE_A,
        name: "Legacy-Phone.local",
        labels: ["Legacy-Phone", "local"],
        address: "192.168.1.101",
      },
      // SSRF / loopback guard: must be ignored
      {
        type: DNS_TYPE_SRV,
        name: unsafeInst,
        labels: ["adb-EVIL123456-x1Y2z3", "_adb-tls-connect", "_tcp", "local"],
        priority: 0,
        weight: 0,
        port: 44444,
        target: "evil.local",
      },
      {
        type: DNS_TYPE_A,
        name: "evil.local",
        labels: ["evil", "local"],
        address: "127.0.0.1",
      },
    ];

    expect(extractAndroidSerialFromMdnsInstance("adb-DEMO123456-a1B2c3")).toBe("DEMO123456");
    expect(extractAndroidSerialFromMdnsInstance("adb-DEMO123456")).toBe("DEMO123456");
    expect(extractAndroidSerialFromMdnsInstance("studio-pair1234")).toBeUndefined();

    const discovered = collectAndroidMdnsDevices(records);
    expect(discovered).toHaveLength(2);
    expect(discovered[0]).toMatchObject({
      connectAddr: "192.168.1.100:41234",
      pairAddr: "192.168.1.100:37123",
      transport: "tls",
      serial: "DEMO123456",
      displayName: "Test-Android",
    });
    expect(discovered[1]).toMatchObject({
      connectAddr: "192.168.1.101:5555",
      pairAddr: undefined,
      transport: "tcp",
      displayName: "Demo Legacy Phone",
    });
  });

  it("merges mDNS-discovered Android devices into scanDevices and deduplicates connected ones", async () => {
    let mdnsCalls = 0;
    const adapter = new AndroidPlatformAdapter({
      mdnsBrowser: async () => {
        mdnsCalls += 1;
        return [
          {
            connectAddr: "192.168.1.100:41234",
            pairAddr: "192.168.1.100:37123",
            transport: "tls",
            host: "192.168.1.100",
            hostname: "Already-Connected.local",
            instanceName: "adb-CONN0001-a1B2c3",
            serial: "CONN0001",
            displayName: "Already-Connected",
            txt: {},
          },
          {
            connectAddr: "192.168.1.102:42555",
            pairAddr: "192.168.1.102:38111",
            transport: "tls",
            host: "192.168.1.102",
            hostname: "Unpaired-Phone.local",
            instanceName: "adb-NEW0002-d4E5f6",
            serial: "NEW0002",
            displayName: "Unpaired-Phone",
            txt: {},
          },
        ];
      },
      executor: createMockExecutor((args) => {
        if (args[0] === "devices") {
          return {
            exitCode: 0,
            stdout: [
              "List of devices attached",
              "192.168.1.100:41234     device product:demo model:DEMO_PHONE transport_id:1",
            ].join("\n"),
            stderr: "",
            combined: "",
          };
        }
        return { exitCode: 1, stdout: "", stderr: "", combined: "" };
      }),
    });

    const scanned = await adapter.scanDevices();
    expect(mdnsCalls).toBe(1);
    expect(scanned).toHaveLength(2);
    expect(scanned[0]).toMatchObject({
      transportAddr: "192.168.1.100:41234",
      state: "online",
      hardwareSerial: "android:CONN0001",
      pairAddr: "192.168.1.100:37123",
    });
    expect(scanned[1]).toMatchObject({
      transportAddr: "192.168.1.102:42555",
      state: "discovered",
      platform: "android",
      hardwareSerial: "android:NEW0002",
      pairAddr: "192.168.1.102:38111",
      info: "mdns:tls pair:192.168.1.102:38111 name:Unpaired-Phone",
    });

    // listOnlineDevices uses fast scanAdbDevices and does not re-trigger mDNS
    const online = await adapter.listOnlineDevices();
    expect(online).toHaveLength(1);
    expect(mdnsCalls).toBe(1);
  });

  it("deduplicates IP:port and mDNS TLS channels belonging to the same Android device", async () => {
    const adapter = new AndroidPlatformAdapter({
      mdnsBrowser: async () => [
        {
          connectAddr: "192.168.1.100:41495",
          transport: "tls",
          host: "192.168.1.100",
          hostname: "TestAndroid.local",
          instanceName: "adb-TEST0001-abc123",
          serial: "TEST0001",
          displayName: "Test_Android",
          txt: {},
        },
      ],
      executor: createMockExecutor((args) => {
        if (args[0] === "devices") {
          return {
            exitCode: 0,
            stdout: [
              "List of devices attached",
              "adb-TEST0001-abc123._adb-tls-connect._tcp device product:testprod model:Test_Android transport_id:1",
              "192.168.1.100:41495 device product:testprod model:Test_Android transport_id:2",
            ].join("\n"),
            stderr: "",
            combined: "",
          };
        }
        return { exitCode: 1, stdout: "", stderr: "", combined: "" };
      }),
    });

    const scanned = await adapter.scanDevices();
    expect(scanned).toHaveLength(1);
    expect(scanned[0]).toMatchObject({
      transportAddr: "192.168.1.100:41495",
      state: "online",
      hardwareSerial: "android:TEST0001",
    });
  });

  it("enumerates unicast mDNS peers only for non-virtual private /24 LAN interfaces", () => {
    expect(isPrivateLanIpv4("192.168.1.10")).toBe(true);
    expect(isPrivateLanIpv4("10.0.0.5")).toBe(true);
    expect(isPrivateLanIpv4("172.16.0.5")).toBe(true);
    expect(isPrivateLanIpv4("100.64.0.1")).toBe(false);
    expect(isPrivateLanIpv4("8.8.8.8")).toBe(false);

    const lanPeers = enumerateUnicastMdnsPeers({
      name: "eth0",
      address: "192.168.1.10",
      netmask: "255.255.255.0",
    });
    expect(lanPeers).toHaveLength(253);
    expect(lanPeers).toContain("192.168.1.1");
    expect(lanPeers).toContain("192.168.1.254");
    expect(lanPeers).not.toContain("192.168.1.10");

    // Virtual NICs and oversized /16 or CGNAT interfaces must be skipped
    expect(
      enumerateUnicastMdnsPeers({
        name: "docker0",
        address: "172.17.0.1",
        netmask: "255.255.0.0",
      }),
    ).toEqual([]);
    expect(
      enumerateUnicastMdnsPeers({
        name: "tailscale0",
        address: "100.64.10.20",
        netmask: "255.255.255.255",
      }),
    ).toEqual([]);
    expect(
      enumerateUnicastMdnsPeers({
        name: "eth0",
        address: "10.0.0.5",
        netmask: "255.255.0.0",
      }),
    ).toEqual([]);
  });

  it("rotates Android display across modern wm user-rotation, legacy wm set-user-rotation, and settings fallback", async () => {
    // 1. Android 13+/14+ (`wm user-rotation -d 0`) + multi-display output ignores virtual display 2
    const modernCmds: string[] = [];
    let modernRot = "ROTATION_0";
    const modernAdapter = new AndroidPlatformAdapter({
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        modernCmds.push(joined);
        if (joined.includes("dumpsys window displays")) {
          const out = [
            "Display: mDisplayId=2",
            "  mCurrentRotation=ROTATION_90",
            "  mUserRotationMode=USER_ROTATION_LOCKED mUserRotation=ROTATION_90",
            "Display: mDisplayId=0",
            `  mCurrentRotation=${modernRot}`,
            "  mUserRotationMode=USER_ROTATION_FREE mUserRotation=ROTATION_0",
          ].join("\n");
          return { exitCode: 0, stdout: out, stderr: "", combined: out };
        }
        if (joined.includes("wm user-rotation -d 0 lock 1")) {
          modernRot = "ROTATION_90";
          return { exitCode: 0, stdout: "", stderr: "", combined: "" };
        }
        if (joined.includes("wm user-rotation -d 0 lock 0")) {
          modernRot = "ROTATION_0";
          return { exitCode: 0, stdout: "", stderr: "", combined: "" };
        }
        return { exitCode: 1, stdout: "", stderr: "", combined: "" };
      }),
    });

    expect(await modernAdapter.rotateDevice("192.168.1.100:5555", 0)).toEqual({
      ok: true,
      applied: true,
      rotation: 1,
    });
    expect(modernCmds.some((c) => c.includes("wm user-rotation -d 0 lock 1"))).toBe(true);
    expect(await modernAdapter.rotateDevice("192.168.1.100:5555", 0)).toEqual({
      ok: true,
      applied: true,
      rotation: 0,
    });
    expect(modernCmds.some((c) => c.includes("wm user-rotation -d 0 lock 0"))).toBe(true);

    // 2. Android 11–12 (`wm set-user-rotation`) fallback when `wm user-rotation` is unknown
    const cmds: string[] = [];
    let currentRot = "ROTATION_0";
    const adapter = new AndroidPlatformAdapter({
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        cmds.push(joined);
        if (joined.includes("dumpsys window displays")) {
          return {
            exitCode: 0,
            stdout: `mCurrentRotation=${currentRot}\nmUserRotationMode=USER_ROTATION_FREE\n`,
            stderr: "",
            combined: `mCurrentRotation=${currentRot}\nmUserRotationMode=USER_ROTATION_FREE\n`,
          };
        }
        if (joined.includes("wm user-rotation")) {
          return {
            exitCode: 1,
            stdout: "",
            stderr: "Error: Unknown command: user-rotation",
            combined: "Error: Unknown command: user-rotation",
          };
        }
        if (joined.includes("wm set-user-rotation lock 1")) {
          currentRot = "ROTATION_90";
          return { exitCode: 0, stdout: "", stderr: "", combined: "" };
        }
        if (joined.includes("wm set-user-rotation lock 0")) {
          currentRot = "ROTATION_0";
          return { exitCode: 0, stdout: "", stderr: "", combined: "" };
        }
        return { exitCode: 1, stdout: "", stderr: "", combined: "" };
      }),
    });

    expect(await adapter.rotateDevice("192.168.1.100:5555", 0)).toEqual({
      ok: true,
      applied: true,
      rotation: 1,
    });
    expect(cmds.some((c) => c.includes("wm set-user-rotation lock 1"))).toBe(true);
    expect(await adapter.rotateDevice("192.168.1.100:5555", 0)).toEqual({
      ok: true,
      applied: true,
      rotation: 0,
    });
    expect(cmds.some((c) => c.includes("wm set-user-rotation lock 0"))).toBe(true);

    // 3. When foreground app locks orientation, roll back user-rotation immediately so leaving the app does not surprise-rotate
    const lockedCmds: string[] = [];
    const lockedAdapter = new AndroidPlatformAdapter({
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        lockedCmds.push(joined);
        if (joined.includes("dumpsys window displays")) {
          return {
            exitCode: 0,
            stdout:
              "mCurrentRotation=ROTATION_0\nmUserRotationMode=USER_ROTATION_FREE mUserRotation=ROTATION_0\n",
            stderr: "",
            combined:
              "mCurrentRotation=ROTATION_0\nmUserRotationMode=USER_ROTATION_FREE mUserRotation=ROTATION_0\n",
          };
        }
        return { exitCode: 0, stdout: "", stderr: "", combined: "" };
      }),
    });
    expect(await lockedAdapter.rotateDevice("192.168.1.100:5555", 0)).toEqual({
      ok: true,
      applied: false,
      rotation: 0,
      lockedByApp: true,
    });
    expect(lockedCmds.some((c) => c.includes("wm user-rotation -d 0 lock 1"))).toBe(true);
    expect(lockedCmds.some((c) => c.includes("wm user-rotation -d 0 free"))).toBe(true);

    // 4. Fallback to settings put system when neither wm rotation command is supported
    const fallbackCmds: string[] = [];
    let legacyRot = "ROTATION_0";
    const legacyAdapter = new AndroidPlatformAdapter({
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        fallbackCmds.push(joined);
        if (joined.includes("dumpsys window displays")) {
          return {
            exitCode: 0,
            stdout: `mCurrentRotation=${legacyRot}\n`,
            stderr: "",
            combined: `mCurrentRotation=${legacyRot}\n`,
          };
        }
        if (joined.includes("wm user-rotation") || joined.includes("wm set-user-rotation")) {
          return {
            exitCode: 1,
            stdout: "",
            stderr: "Error: Unknown command",
            combined: "Error: Unknown command",
          };
        }
        if (joined.includes("user_rotation 1")) {
          legacyRot = "ROTATION_90";
        }
        return { exitCode: 0, stdout: "", stderr: "", combined: "" };
      }),
    });
    expect(await legacyAdapter.rotateDevice("192.168.1.100:5555", 0)).toEqual({
      ok: true,
      applied: true,
      rotation: 1,
    });
    expect(
      fallbackCmds.some(
        (c) =>
          c.includes("settings put system accelerometer_rotation 0") &&
          c.includes("settings put system user_rotation 1"),
      ),
    ).toBe(true);
  });

  it("adopts already-online random wireless port on same host and checks expectedSerial", async () => {
    const adapter = new AndroidPlatformAdapter({
      waitOnlineMs: 30,
      mdnsBrowser: false,
      queryReportedPort: async () => 0,
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        if (joined === "connect 192.168.1.100:35113") {
          return {
            exitCode: 1,
            stdout: "",
            stderr: "Connection refused",
            combined: "Connection refused",
          };
        }
        if (joined === "-s 192.168.1.100:35113 get-state") {
          return { exitCode: 1, stdout: "", stderr: "offline", combined: "offline" };
        }
        if (joined === "devices -l") {
          return {
            exitCode: 0,
            stdout:
              "List of devices attached\n192.168.1.100:38439 device product:demo model:DEMO\n",
            stderr: "",
            combined: "",
          };
        }
        if (joined === "-s 192.168.1.100:38439 shell getprop ro.serialno") {
          return { exitCode: 0, stdout: "DEMO123456\n", stderr: "", combined: "DEMO123456" };
        }
        return { exitCode: 1, stdout: "", stderr: "", combined: "" };
      }),
    });

    const ok = await adapter.ensureConnected("192.168.1.100:35113", {
      expectedSerial: "android:DEMO123456",
    });
    expect(ok).toEqual({ transportAddr: "192.168.1.100:38439", state: "online" });

    // Refuses to hijack when hardware serial mismatches
    await expect(
      adapter.ensureConnected("192.168.1.100:35113", { expectedSerial: "android:OTHER9999" }),
    ).rejects.toThrow(/offline|unknown/i);
  });

  it("falls back to LAN mDNS matching expectedSerial across IP and port drift", async () => {
    const adapter = new AndroidPlatformAdapter({
      waitOnlineMs: 30,
      queryReportedPort: async () => 0,
      mdnsBrowser: async () => [
        {
          connectAddr: "192.168.1.150:42100",
          transport: "tls",
          host: "192.168.1.150",
          instanceName: "adb-TABSERIAL88-abc123",
          serial: "TABSERIAL88",
          txt: {},
        },
      ],
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        if (joined === "devices -l") {
          return { exitCode: 0, stdout: "List of devices attached\n", stderr: "", combined: "" };
        }
        if (joined === "connect 192.168.1.150:42100") {
          return { exitCode: 0, stdout: "connected", stderr: "", combined: "connected" };
        }
        if (joined === "-s 192.168.1.150:42100 get-state") {
          return { exitCode: 0, stdout: "device\n", stderr: "", combined: "device" };
        }
        if (joined === "-s 192.168.1.150:42100 shell getprop ro.serialno") {
          return { exitCode: 0, stdout: "TABSERIAL88\n", stderr: "", combined: "TABSERIAL88" };
        }
        return {
          exitCode: 1,
          stdout: "",
          stderr: "Connection refused",
          combined: "Connection refused",
        };
      }),
    });

    const recovered = await adapter.ensureConnected("192.168.1.100:35113", {
      expectedSerial: "android:TABSERIAL88",
    });
    expect(recovered).toEqual({ transportAddr: "192.168.1.150:42100", state: "online" });

    const verifyOk = await adapter.verifyCandidateAddress(
      "192.168.1.150:42100",
      "android:TABSERIAL88",
    );
    expect(verifyOk).toEqual({
      ok: true,
      serial: "android:TABSERIAL88",
      state: "online",
    });

    const verifyMismatch = await adapter.verifyCandidateAddress(
      "192.168.1.150:42100",
      "android:WRONG_SERIAL",
    );
    expect(verifyMismatch.ok).toBe(false);
  });

  it("parses dumpsys battery output for charging, discharging, custom scale, and errors", async () => {
    expect(
      parseBatteryState(
        "Current Battery Service state:\n  AC powered: false\n  USB powered: true\n  status: 2\n  level: 86\n  scale: 100\n",
      ),
    ).toEqual({ level: 86, charging: true, rawOk: true });

    expect(
      parseBatteryState(
        "Current Battery Service state:\n  AC powered: false\n  USB powered: false\n  status: 3\n  level: 18\n  scale: 100\n",
      ),
    ).toEqual({ level: 18, charging: false, rawOk: true });

    expect(
      parseBatteryState("  level: 100\n  scale: 200\n  status: 5\n  AC powered: true\n"),
    ).toEqual({
      level: 50,
      charging: true,
      rawOk: true,
    });

    expect(parseBatteryState("")).toEqual({ level: null, charging: false, rawOk: false });

    const adapter = new AndroidPlatformAdapter({
      executor: createMockExecutor((args) => {
        if (args.join(" ").includes("dumpsys battery")) {
          return {
            exitCode: 0,
            stdout: "  USB powered: true\n  status: 2\n  level: 74\n  scale: 100\n",
            stderr: "",
            combined: "",
          };
        }
        return { exitCode: 1, stdout: "", stderr: "", combined: "" };
      }),
    });
    expect(await adapter.readBatteryState("192.168.1.100:5555")).toEqual({
      level: 74,
      charging: true,
      rawOk: true,
    });
  });

  it("resets stale wireless offline transport via adb disconnect before reconnecting", async () => {
    const calls: string[] = [];
    let disconnected = false;
    const adapter = new AndroidPlatformAdapter({
      waitOnlineMs: 50,
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        calls.push(joined);
        if (joined === "disconnect 192.168.1.100:33879") {
          disconnected = true;
          return { exitCode: 0, stdout: "disconnected", stderr: "", combined: "disconnected" };
        }
        if (joined === "connect 192.168.1.100:33879") {
          return {
            exitCode: 0,
            stdout: disconnected
              ? "connected to 192.168.1.100:33879"
              : "already connected to 192.168.1.100:33879",
            stderr: "",
            combined: disconnected
              ? "connected to 192.168.1.100:33879"
              : "already connected to 192.168.1.100:33879",
          };
        }
        if (joined === "-s 192.168.1.100:33879 get-state") {
          if (!disconnected) {
            return {
              exitCode: 1,
              stdout: "",
              stderr: "error: device offline",
              combined: "error: device offline",
            };
          }
          return { exitCode: 0, stdout: "device\n", stderr: "", combined: "device" };
        }
        return { exitCode: 1, stdout: "", stderr: "", combined: "" };
      }),
    });

    const result = await adapter.ensureConnected("192.168.1.100:33879");
    expect(result).toEqual({ transportAddr: "192.168.1.100:33879", state: "online" });
    expect(calls).toContain("disconnect 192.168.1.100:33879");
    expect(calls.filter((c) => c === "connect 192.168.1.100:33879")).toHaveLength(2);
  });

  it("detects unsupported scrcpy virtual display flags from dumpsys display without false positives", () => {
    // Real Xiaomi Pad 5 (Android 11 / MIUI) dumpsys display output with nested braces in supportedModes
    const xiaomiPad5Dumpsys = [
      '  DisplayDeviceInfo{"内置屏幕": uniqueId="local:19260527152667265", 1600 x 2560, supportedModes [{id=1, width=1600, height=2560, fps=120.0}], state OFF, FLAG_DEFAULT_DISPLAY}',
      '    mSupportedColorModes=[0, 7, 9]  DisplayDeviceInfo{"scrcpy": uniqueId="virtual:com.android.shell,2000,scrcpy,0", 1080 x 1920, modeId 7, defaultModeId 7, supportedModes [{id=7, width=1080, height=1920, fps=60.0}], colorMode 0, supportedColorModes [0], HdrCapabilities null, allmSupported false, gameContentTypeSupported false, density 320, 320.0 x 320.0 dpi, appVsyncOff 0, presDeadline 16666666, touch VIRTUAL, rotation 0, type VIRTUAL, deviceProductInfo null, state ON, owner com.android.shell (uid 2000), FLAG_ROTATES_WITH_CONTENT, FLAG_PRESENTATION, FLAG_OWN_CONTENT_ONLY}',
    ].join("\n");
    expect(evaluateScrcpyVirtualDisplaySupport(xiaomiPad5Dumpsys)).toBe(false);

    // Android 12+ trusted virtual display -> supported
    const android14Dumpsys =
      '  DisplayDeviceInfo{"scrcpy": uniqueId="virtual:com.android.shell,2000,scrcpy,0", supportedModes [{id=1, width=1080, height=1920, fps=60.0}], FLAG_ROTATES_WITH_CONTENT, FLAG_TRUSTED, FLAG_OWN_CONTENT_ONLY}';
    expect(evaluateScrcpyVirtualDisplaySupport(android14Dumpsys)).toBe(true);

    // System decorations or public flag -> supported
    const publicDisplayDumpsys =
      '  DisplayDeviceInfo{"scrcpy": uniqueId="virtual:com.android.shell,2000,scrcpy,0", FLAG_SHOULD_SHOW_SYSTEM_DECORATIONS}';
    expect(evaluateScrcpyVirtualDisplaySupport(publicDisplayDumpsys)).toBe(true);

    // Missing scrcpy display or unrecognized output -> fail open (null)
    expect(evaluateScrcpyVirtualDisplaySupport("")).toBeNull();
    expect(
      evaluateScrcpyVirtualDisplaySupport(
        '  DisplayDeviceInfo{"Built-in Screen": FLAG_DEFAULT_DISPLAY}',
      ),
    ).toBeNull();
    expect(
      evaluateScrcpyVirtualDisplaySupport(
        '  DisplayDeviceInfo{"scrcpy": supportedModes [{id=1}], FLAG_ROTATES_WITH_CONTENT}',
      ),
    ).toBeNull();
  });

  it("probes Android SDK and scrcpy virtual display support via ADB", async () => {
    const adapter = new AndroidPlatformAdapter({
      executor: createMockExecutor((args) => {
        const joined = args.join(" ");
        if (joined.includes("ro.build.version.sdk")) {
          return { exitCode: 0, stdout: "30\n", stderr: "", combined: "30\n" };
        }
        if (joined.includes("dumpsys display")) {
          return {
            exitCode: 0,
            stdout:
              'DisplayDeviceInfo{"scrcpy": supportedModes [{id=7}], FLAG_PRESENTATION, FLAG_OWN_CONTENT_ONLY}',
            stderr: "",
            combined: "",
          };
        }
        return { exitCode: 1, stdout: "", stderr: "", combined: "" };
      }),
    });

    await expect(adapter.probeAndroidSdk("SERIAL_1")).resolves.toBe(30);
    await expect(adapter.probeScrcpyVirtualDisplaySupport("SERIAL_1")).resolves.toBe(false);
  });
});
