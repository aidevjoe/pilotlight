import { deflateSync } from "node:zlib";
import type { DeviceAdapter, PlatformAdapter } from "@pilot/contracts";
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

// Minimal valid RGBA PNG encoder so template-matcher decodes real pixels without external fixtures.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = (CRC_TABLE[(c ^ (buf[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBytes = Buffer.from(type, "ascii");
  const crcInput = Buffer.concat([typeBytes, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBytes, data, crc]);
}

function encodeRgbaPng(
  width: number,
  height: number,
  pixelAt: (x: number, y: number) => [number, number, number, number],
): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelAt(x, y);
      const off = rowStart + 1 + x * 4;
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
      raw[off + 3] = a;
    }
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function makePatternImages() {
  const screenW = 80;
  const screenH = 80;
  const iconX = 24;
  const iconY = 30;
  const iconW = 16;
  const iconH = 16;

  const isIconPixel = (lx: number, ly: number): [number, number, number, number] => {
    const onDiag = Math.abs(lx - ly) <= 1 || Math.abs(lx + ly - (iconW - 1)) <= 1;
    const onBorder = lx === 0 || ly === 0 || lx === iconW - 1 || ly === iconH - 1;
    if (onBorder) return [240, 180, 40, 255];
    if (onDiag) return [250, 250, 250, 255];
    return [35, 95, 190, 255];
  };

  const screenPng = encodeRgbaPng(screenW, screenH, (x, y) => {
    if (x >= iconX && x < iconX + iconW && y >= iconY && y < iconY + iconH) {
      return isIconPixel(x - iconX, y - iconY);
    }
    const v = 25 + ((x * 3 + y * 5) % 25);
    return [v, v, v, 255];
  });

  const templatePng = encodeRgbaPng(iconW, iconH, (x, y) => isIconPixel(x, y));

  return { screenPng, templatePng, screenW, screenH, iconX, iconY, iconW, iconH };
}

function makeMockAdapter(
  deviceId: string,
  overrides: Partial<DeviceAdapter> = {},
): DeviceAdapter & {
  clicks: Array<{ x: number; y: number }>;
  keys: string[];
} {
  const clicks: Array<{ x: number; y: number }> = [];
  const keys: string[] = [];
  return {
    deviceId,
    platform: "android",
    transportAddr: "127.0.0.1:5555",
    name: deviceId,
    clicks,
    keys,
    getDisplaySize: async () => ({ width: 1000, height: 2000 }),
    currentApp: async () => "com.demo.app",
    screenshot: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    dumpHierarchy: async () => "<hierarchy />",
    click: async (x, y) => {
      clicks.push({ x, y });
    },
    swipe: async () => {},
    swipePoints: async () => {},
    back: async () => {},
    home: async () => {
      keys.push("home");
    },
    wakeUp: async () => {},
    startApp: async () => {},
    startUrl: async () => {},
    inputText: async () => {},
    pressKey: async (key) => {
      keys.push(key);
    },
    setClipboard: async () => {},
    getClipboard: async () => "",
    dispose: async () => {},
    ...overrides,
  };
}

describe("@pilot/server dual-mode template match, broadcast guards, and home input", () => {
  it("matches templates against provided snapshot without connecting to the device, and captures live frame in live mode", async () => {
    const { screenPng, templatePng, screenW, screenH, iconX, iconY, iconW, iconH } =
      makePatternImages();
    const connectSpy = vi.fn(async (deviceId: string) =>
      makeMockAdapter(deviceId, {
        getDisplaySize: async () => ({ width: screenW, height: screenH }),
        screenshot: async () => new Uint8Array(screenPng),
      }),
    );

    const mockPlatform: PlatformAdapter = {
      name: "mock-android",
      platform: "android",
      scanDevices: async () => [],
      connect: connectSpy,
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
        deviceId: "android:snap-test",
        name: "Snap Phone",
        platform: "android",
        transportAddr: "127.0.0.1:5555",
      }),
    });

    // 1. Snapshot mode: does NOT call platform.connect(), returns source: "snapshot" and matched coordinates
    const snapRes = await fetch(`${baseUrl}/api/devices/android%3Asnap-test/match-template`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        imageBase64: `data:image/png;base64,${templatePng.toString("base64")}`,
        screenshotBase64: screenPng.toString("base64"),
        logicalSize: { width: screenW, height: screenH },
        threshold: 0.9,
        mode: "pixel",
      }),
    });
    expect(snapRes.status).toBe(200);
    const snapJson = (await snapRes.json()) as {
      ok: boolean;
      source: string;
      width: number;
      height: number;
      screenshotBase64?: string;
      hits: Array<{ center: { x: number; y: number }; score: number }>;
    };
    expect(snapJson.ok).toBe(true);
    expect(snapJson.source).toBe("snapshot");
    expect(snapJson.width).toBe(screenW);
    expect(snapJson.height).toBe(screenH);
    expect(snapJson.screenshotBase64).toBeUndefined();
    expect(snapJson.hits.length).toBeGreaterThanOrEqual(1);
    expect(snapJson.hits[0]?.center.x).toBeCloseTo(iconX + iconW / 2, 0);
    expect(snapJson.hits[0]?.center.y).toBeCloseTo(iconY + iconH / 2, 0);
    expect(connectSpy).not.toHaveBeenCalled();

    // 2. Live mode: connects to device, returns source: "live" with live screenshotBase64
    const liveRes = await fetch(`${baseUrl}/api/devices/android%3Asnap-test/match-template`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        imageBase64: `data:image/png;base64,${templatePng.toString("base64")}`,
        threshold: 0.9,
        mode: "pixel",
      }),
    });
    expect(liveRes.status).toBe(200);
    const liveJson = (await liveRes.json()) as {
      ok: boolean;
      source: string;
      screenshotMime?: string;
      screenshotBase64?: string;
      hits: Array<{ center: { x: number; y: number }; score: number }>;
    };
    expect(liveJson.ok).toBe(true);
    expect(liveJson.source).toBe("live");
    expect(liveJson.screenshotMime).toBe("image/png");
    expect(liveJson.screenshotBase64).toBe(screenPng.toString("base64"));
    expect(liveJson.hits.length).toBeGreaterThanOrEqual(1);
    expect(connectSpy).toHaveBeenCalledTimes(1);
  });

  it("skips disabled, busy, and offline targets in broadcast-gesture and supports home key on /input", async () => {
    const adapters = new Map<string, ReturnType<typeof makeMockAdapter>>();
    const mockPlatform: PlatformAdapter = {
      name: "mock-android",
      platform: "android",
      scanDevices: async () => [],
      connect: async (deviceId) => {
        let adapter = adapters.get(deviceId);
        if (!adapter) {
          adapter = makeMockAdapter(deviceId);
          adapters.set(deviceId, adapter);
        }
        return adapter;
      },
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

    const devicesToRegister = [
      { deviceId: "android:ok", name: "Online OK", enabled: true },
      { deviceId: "android:disabled", name: "Disabled Dev", enabled: false },
      { deviceId: "android:busy", name: "Busy Dev", enabled: true },
      { deviceId: "android:offline", name: "Offline Dev", enabled: true },
    ];
    for (const dev of devicesToRegister) {
      const r = await fetch(`${baseUrl}/api/devices`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...dev,
          platform: "android",
          transportAddr: `127.0.0.1:${5555 + devicesToRegister.indexOf(dev)}`,
        }),
      });
      expect(r.status).toBe(200);
    }

    // Mark android:busy with an active lease and android:offline with connection error
    inst.context.leaseRepo.tryAcquire({
      deviceId: "android:busy",
      ownerLabel: "Test Run",
      ttlMs: 60_000,
    });
    inst.context.deviceModule?.reportDeviceConnectionError("android:offline", "ADB disconnected");

    const broadcastRes = await fetch(`${baseUrl}/api/devices/broadcast-gesture`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetDeviceIds: ["android:ok", "android:disabled", "android:busy", "android:offline"],
        gesture: { kind: "tap", nx: 0.25, ny: 0.5 },
      }),
    });
    expect(broadcastRes.status).toBe(200);
    const broadcastJson = (await broadcastRes.json()) as {
      ok: boolean;
      results: Array<{ deviceId: string; ok: boolean; skipped?: string; error?: string }>;
    };
    expect(broadcastJson.ok).toBe(true);
    expect(broadcastJson.results).toEqual([
      { deviceId: "android:ok", ok: true },
      expect.objectContaining({ deviceId: "android:disabled", ok: false, skipped: "disabled" }),
      expect.objectContaining({ deviceId: "android:busy", ok: false, skipped: "busy" }),
      expect.objectContaining({ deviceId: "android:offline", ok: false, skipped: "offline" }),
    ]);

    expect(adapters.get("android:ok")?.clicks).toEqual([{ x: 250, y: 1000 }]);
    expect(adapters.has("android:disabled")).toBe(false);
    expect(adapters.has("android:busy")).toBe(false);
    expect(adapters.has("android:offline")).toBe(false);

    // POST /api/devices/:id/input supports kind: "home"
    const homeRes = await fetch(`${baseUrl}/api/devices/android%3Aok/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "home" }),
    });
    expect(homeRes.status).toBe(200);
    expect(await homeRes.json()).toEqual({ ok: true, kind: "home" });
    expect(adapters.get("android:ok")?.keys).toEqual(["home"]);
  });
});
