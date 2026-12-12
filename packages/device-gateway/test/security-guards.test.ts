import { describe, expect, it } from "vitest";
import {
  DNS_TYPE_A,
  DNS_TYPE_PTR,
  DNS_TYPE_SRV,
  SWIPT_MDNS_SERVICE,
  type SwiptClient,
  SwiptIOSDevice,
  assertSafeIntentUrl,
  assertValidAndroidPackageName,
  collectSwiptServices,
  escapeAndroidShellArg,
  isSafeMdnsHost,
} from "../src/index.js";

describe("@pilot/device-gateway security guards", () => {
  it("escapes POSIX single-quoted Android shell arguments safely", () => {
    expect(escapeAndroidShellArg("plain")).toBe("'plain'");
    expect(escapeAndroidShellArg("a'b; $(id)")).toBe("'a'\\''b; $(id)'");
    expect(escapeAndroidShellArg("file:///sdcard/a b`rm -rf /`")).toBe(
      "'file:///sdcard/a b`rm -rf /`'",
    );
  });

  it("validates Android package names and blocks shell metacharacters", () => {
    expect(assertValidAndroidPackageName("com.example.demo_app")).toBe("com.example.demo_app");
    for (const bad of [
      "",
      "singleword",
      "com.example.app; id",
      "com.example.app$(whoami)",
      "com.example.app\nrm -rf /",
      "123.bad.pkg",
    ]) {
      expect(() => assertValidAndroidPackageName(bad), bad).toThrow();
    }
  });

  it("validates intent URLs and rejects control characters or schemeless inputs", () => {
    expect(assertSafeIntentUrl("https://example.com/path?a=1&b=2")).toBe(
      "https://example.com/path?a=1&b=2",
    );
    expect(assertSafeIntentUrl("demoapp://detail/42")).toBe("demoapp://detail/42");
    for (const bad of ["", "not-a-url", "https://example.com/\nid", "https://example.com/\0null"]) {
      expect(() => assertSafeIntentUrl(bad), bad).toThrow();
    }
  });

  it("blocks SSRF and URL-injection mDNS hosts while allowing valid LAN/local targets", () => {
    const loopbackV4 = ["127", "0", "0", "1"].join(".");
    const metadataV4 = ["169", "254", "169", "254"].join(".");
    const multicastV4 = ["224", "0", "0", "251"].join(".");
    const testNetV4 = ["198", "51", "100", "42"].join(".");

    for (const bad of [
      "",
      "localhost",
      "sub.localhost",
      "0.0.0.0",
      loopbackV4,
      metadataV4,
      multicastV4,
      "::1",
      "[::1]",
      "::",
      "[ff02::1]",
      "evil.local@host.example",
      "device.local/admin",
      "device.local?x=1",
      "device.local#frag",
      "device.local\r\n",
    ]) {
      expect(isSafeMdnsHost(bad), bad).toBe(false);
    }

    for (const good of ["device.local", "phone-01.local", testNetV4, "[2001:db8::1]"]) {
      expect(isSafeMdnsHost(good), good).toBe(true);
    }

    const services = collectSwiptServices([
      {
        type: DNS_TYPE_PTR,
        name: SWIPT_MDNS_SERVICE,
        labels: ["_swipt", "_tcp", "local"],
        target: `Evil.${SWIPT_MDNS_SERVICE}`,
        targetLabels: ["Evil", "_swipt", "_tcp", "local"],
      },
      {
        type: DNS_TYPE_SRV,
        name: `Evil.${SWIPT_MDNS_SERVICE}`,
        labels: ["Evil", "_swipt", "_tcp", "local"],
        priority: 0,
        weight: 0,
        port: 8765,
        target: "evil.local",
      },
      {
        type: DNS_TYPE_A,
        name: "evil.local",
        labels: ["evil", "local"],
        address: metadataV4,
      },
      {
        type: DNS_TYPE_PTR,
        name: SWIPT_MDNS_SERVICE,
        labels: ["_swipt", "_tcp", "local"],
        target: `Safe.${SWIPT_MDNS_SERVICE}`,
        targetLabels: ["Safe", "_swipt", "_tcp", "local"],
      },
      {
        type: DNS_TYPE_SRV,
        name: `Safe.${SWIPT_MDNS_SERVICE}`,
        labels: ["Safe", "_swipt", "_tcp", "local"],
        priority: 0,
        weight: 0,
        port: 8765,
        target: "safe-device.local",
      },
      {
        type: DNS_TYPE_A,
        name: "safe-device.local",
        labels: ["safe-device", "local"],
        address: testNetV4,
      },
    ]);

    expect(services).toHaveLength(1);
    expect(services[0]?.instanceName).toBe("Safe");
    expect(services[0]?.host).toBe(testNetV4);
  });

  it("keeps SwiptIOSDevice.back strictly limited to the generic edge-swipe gesture", async () => {
    const calls: string[] = [];
    let failSwipe = false;
    const fakeClient = {
      async evaluate(code: string) {
        calls.push(code);
        if (code.includes("device.info()")) {
          return { width: 390, height: 844, scale: 3 };
        }
        if (failSwipe) {
          throw new Error("swipe transport error");
        }
        return undefined;
      },
    } as unknown as SwiptClient;

    const device = new SwiptIOSDevice({
      deviceId: "ios:test",
      transportAddr: "http://device.local:8765",
      client: fakeClient,
    });

    await device.back();
    expect(calls.some((c) => c.includes("input.swipe("))).toBe(true);
    expect(calls.some((c) => c.includes("accessibility.snapshot"))).toBe(false);

    calls.length = 0;
    failSwipe = true;
    await expect(device.back()).rejects.toThrow("swipe transport error");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("input.swipe(");
  });
});
