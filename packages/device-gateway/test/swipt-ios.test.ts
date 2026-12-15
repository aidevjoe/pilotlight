import { createServer } from "node:http";
import type { DeviceAdapter, PlatformAdapter } from "@pilot/contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  CompositePlatformAdapter,
  collectSwiptServices,
  DeviceGateway,
  DNS_TYPE_A,
  DNS_TYPE_PTR,
  DNS_TYPE_SRV,
  DNS_TYPE_TXT,
  decodeProtobufFields,
  encodeDnsName,
  encodeDnsQuery,
  encodeStringField,
  encodeVarint,
  frameGrpcWeb,
  parseDnsPacket,
  resolveSwiptTarget,
  SWIPT_MDNS_SERVICE,
  SwiptClient,
  type SwiptDiscoveredService,
  SwiptIOSDevice,
  SwiptIOSPlatform,
  slugifySwiptLabel,
} from "../src/index.js";

function grpcDataFrame(payload: Uint8Array): Buffer {
  return Buffer.from(frameGrpcWeb(payload));
}

function grpcTrailerFrame(status = 0): Buffer {
  const payload = Buffer.from(`grpc-status: ${status}\r\n`, "utf8");
  const header = Buffer.allocUnsafe(5);
  header[0] = 0x80;
  header.writeUInt32BE(payload.byteLength, 1);
  return Buffer.concat([header, payload]);
}

function encodeValuePart(jsonValue: unknown): Buffer {
  const inner = encodeStringField(1, JSON.stringify(jsonValue));
  const tag = encodeVarint((2 << 3) | 2);
  const len = encodeVarint(inner.byteLength);
  return Buffer.concat([tag, len, inner]);
}

function encodeImagePart(bytes: Uint8Array): Buffer {
  const tag = encodeVarint((3 << 3) | 2);
  const len = encodeVarint(bytes.byteLength);
  return Buffer.concat([tag, len, Buffer.from(bytes)]);
}

const PNG_1X1 = Buffer.from("89504e470d0a1a0a0000000d4948445200000492000009e40802000000", "hex");

describe("Swipt iOS adapter and dual-platform concurrency", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("covers gRPC-Web codec, SwiptIOSDevice operations, and SwiptNativeOCR", async () => {
    const evalCalls: string[] = [];
    let authHeader = "";

    const server = createServer(async (req, res) => {
      authHeader = String(req.headers.authorization ?? "");
      const chunks: Buffer[] = [];
      for await (const c of req) {
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      }
      const body = Buffer.concat(chunks);

      if (req.url === "/swipt.SystemService/GetInfo") {
        const infoPayload = Buffer.concat([
          encodeStringField(2, "Test-iPhone"),
          encodeStringField(5, "1.4.2"),
        ]);
        res.end(Buffer.concat([grpcDataFrame(infoPayload), grpcTrailerFrame(0)]));
        return;
      }

      if (req.url === "/swipt.REPLService/Execute") {
        const msg = body.subarray(5);
        const fields = decodeProtobufFields(msg);
        const code = Buffer.from(fields.find((f) => f.number === 1)?.raw ?? []).toString("utf8");
        evalCalls.push(code);

        if (code.includes("device.info()")) {
          const payload = encodeValuePart({ width: 390, height: 844, scale: 3 });
          res.end(Buffer.concat([grpcDataFrame(payload), grpcTrailerFrame(0)]));
          return;
        }
        if (code.includes("recognizeText(")) {
          const val = encodeValuePart({
            app: "com.example.app",
            lines: [{ text: "Demo Home", frame: [100, 200, 80, 30], confidence: 0.98 }],
          });
          res.end(
            Buffer.concat([
              grpcDataFrame(encodeImagePart(PNG_1X1)),
              grpcDataFrame(val),
              grpcTrailerFrame(0),
            ]),
          );
          return;
        }
        if (code.includes("show(img)")) {
          res.end(
            Buffer.concat([
              grpcDataFrame(encodeImagePart(PNG_1X1)),
              grpcDataFrame(encodeValuePart({ ok: true })),
              grpcTrailerFrame(0),
            ]),
          );
          return;
        }
        if (code.includes("accessibility.snapshot")) {
          const snap = JSON.stringify({
            app: "com.example.app",
            root: {
              role: "Application",
              frame: [0, 0, 390, 844],
              children: [
                { role: "Button", label: "Confirm Action", frame: [100, 200, 120, 40] },
                {
                  role: "StaticText",
                  label: "Offscreen label",
                  offScreen: true,
                  frame: [10, 10, 50, 20],
                },
                {
                  role: "textField",
                  placeholder: "Enter search query",
                  frame: [56, 125, 260, 26],
                  focused: true,
                  traits: ["webContent", "textEntry"],
                },
              ],
            },
          });
          res.end(Buffer.concat([grpcDataFrame(encodeValuePart(snap)), grpcTrailerFrame(0)]));
          return;
        }
        if (code.includes("foregroundApplication")) {
          res.end(
            Buffer.concat([grpcDataFrame(encodeValuePart("com.example.app")), grpcTrailerFrame(0)]),
          );
          return;
        }
        res.end(Buffer.concat([grpcDataFrame(encodeValuePart({ ok: true })), grpcTrailerFrame(0)]));
        return;
      }

      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const addr = server.address() as { port: number };

    const lanHost = "192.168.1.100";
    const baseEndpoint = `http://${lanHost}:${addr.port}`;
    const fakeBrowser = async (): Promise<SwiptDiscoveredService[]> => [
      {
        instanceName: "Test-iPhone",
        labelName: "test-iphone",
        host: lanHost,
        hostname: "test-iphone.local",
        port: addr.port,
        url: baseEndpoint,
        requiresAuth: false,
        udid: "UDID-TEST-001",
        txt: { udid: "UDID-TEST-001" },
      },
    ];

    const platform = new SwiptIOSPlatform({
      browserFactory: () => fakeBrowser,
      probeTimeoutMs: 2_000,
      clientFactory: (serial, purpose) =>
        new SwiptClient({
          serial: serial.replaceAll(lanHost, "127.0.0.1"),
          ...(purpose === "probe" ? { timeoutMs: 2_000 } : {}),
        }),
    });
    const scanned = await platform.scanDevices();
    expect(scanned).toHaveLength(1);
    expect(scanned[0]?.transportAddr).toBe(baseEndpoint);
    expect(scanned[0]?.state).toBe("online");
    expect(scanned[0]?.platform).toBe("ios");
    expect(scanned[0]?.info).toContain("Test-iPhone");
    expect(scanned[0]?.info).toContain(baseEndpoint);
    expect(scanned[0]?.hardwareSerial).toBe("ios:UDID-TEST-001");

    const device = await platform.connect("ios-test", `http://secret-tok@${lanHost}:${addr.port}`);
    expect(authHeader).toBe("Bearer secret-tok");
    expect(device).toBeInstanceOf(SwiptIOSDevice);
    expect(await device.getDisplaySize()).toEqual({ width: 1170, height: 2532 });

    const img = await device.screenshot();
    expect(img.byteLength).toBeGreaterThan(0);
    expect(evalCalls.some((c) => c.includes("recognizeText("))).toBe(true);
    const ocrResult = await device.ocrBackend().recognize(img);
    expect(ocrResult.nodes).toHaveLength(1);
    expect(ocrResult.nodes[0]?.text).toBe("Demo Home");
    expect(ocrResult.nodes[0]?.bounds).toEqual([300, 600, 540, 690]);
    expect(ocrResult.engine).toMatchObject({ platform: "ios", mode: "device" });

    const xml = await device.dumpHierarchy();
    expect(xml).toContain('text="Confirm Action"');
    expect(xml).not.toContain("Offscreen label");

    await device.click(300, 600);
    expect(evalCalls.some((c) => c.includes("input.tap([100,200])"))).toBe(true);

    await device.swipe(300, 1200, 300, 300, 0.4);
    // 默认 fling：保留原 input.swipe 语义和时长。
    expect(
      evalCalls.some((c) => c.includes("input.swipe([100,400], [100,100], { durationMs: 400 })")),
    ).toBe(true);

    await device.swipePoints(
      [
        [600, 1500],
        [600, 900],
        [600, 300],
      ],
      0.4,
    );
    expect(
      evalCalls.some((c) => c.includes("input.swipe([200,500], [200,100], { durationMs: 400 })")),
    ).toBe(true);

    await device.swipe(300, 1200, 300, 300, 0.4, "drag");
    // 显式 drag 才走 Swipt input.drag。
    expect(
      evalCalls.some((c) =>
        c.includes("input.drag([100,400], [100,100], { durationMs: 320, pressMs: 80 })"),
      ),
    ).toBe(true);

    await device.swipePoints(
      [
        [600, 1500],
        [600, 900],
        [600, 300],
      ],
      0.4,
      "drag",
    );
    expect(
      evalCalls.some((c) =>
        c.includes("input.drag([200,500], [200,100], { durationMs: 320, pressMs: 80 })"),
      ),
    ).toBe(true);

    await device.back();
    expect(evalCalls.some((c) => c.includes("input.swipe([3,422]"))).toBe(true);

    await device.startApp("com.example.app");
    await device.startUrl("example://home", "com.example.app");
    await device.inputText("sample text");
    const inputCall = evalCalls.find((code) => code.includes("accessibility.setText(target")) ?? "";
    // snapshot 能枚举到 WebView 内 textField 时直接 setText，不走剪贴板兜底。
    expect(inputCall).toContain('accessibility.setText(target, "sample text")');
    expect(inputCall).toContain('n.role === "textField"');
    expect(inputCall).not.toContain("setPasteboard");
    const frameOnly = await device.screenshotFrame();
    expect(frameOnly.byteLength).toBe(PNG_1X1.byteLength);
  });

  it("CompositePlatformAdapter scans Android and iOS concurrently with isolated slots", async () => {
    const fakeAndroidAdapter: PlatformAdapter = {
      name: "fake-android",
      platform: "android",
      async scanDevices() {
        return [
          { transportAddr: "192.168.1.100:5555", state: "online", platform: "android", info: "" },
        ];
      },
      async connect(deviceId, transportAddr) {
        return {
          name: "fake-u2",
          deviceId,
          transportAddr,
          platform: "android",
          getDisplaySize: async () => ({ width: 1080, height: 2348 }),
          refreshDisplaySize: async () => ({ width: 1080, height: 2348 }),
          screenshot: async () => new Uint8Array([1]),
          dumpHierarchy: async () => "<hierarchy/>",
          currentApp: async () => "com.example.demo",
          click: async () => {},
          swipe: async () => {},
          swipePoints: async () => {},
          back: async () => {},
          startApp: async () => {},
          startUrl: async () => {},
          inputText: async () => {},
          close: async () => {},
        } satisfies DeviceAdapter;
      },
    };

    const fakeIosAdapter: PlatformAdapter = {
      name: "fake-ios",
      platform: "ios",
      async scanDevices() {
        return [
          {
            transportAddr: "Test-iPhone",
            state: "online",
            platform: "ios",
            info: "127.0.0.1:8000",
          },
        ];
      },
      async connect(deviceId, transportAddr) {
        return {
          name: "swipt-ios",
          deviceId,
          transportAddr,
          platform: "ios",
          getDisplaySize: async () => ({ width: 1170, height: 2532 }),
          refreshDisplaySize: async () => ({ width: 1170, height: 2532 }),
          screenshot: async () => new Uint8Array([2]),
          dumpHierarchy: async () => "<hierarchy/>",
          currentApp: async () => "com.example.app",
          click: async () => {},
          swipe: async () => {},
          swipePoints: async () => {},
          back: async () => {},
          startApp: async () => {},
          startUrl: async () => {},
          inputText: async () => {},
          close: async () => {},
        } satisfies DeviceAdapter;
      },
    };

    const composite = new CompositePlatformAdapter({
      android: fakeAndroidAdapter,
      ios: fakeIosAdapter,
    });
    const list = await composite.scanDevices();
    expect(list.map((d) => d.platform).sort()).toEqual(["android", "ios"]);

    const [aDev, iDev] = await Promise.all([
      composite.connect("dev-android", "192.168.1.100:5555"),
      composite.connect("dev-ios", "Test-iPhone"),
    ]);

    const gateway = new DeviceGateway();
    gateway.registerAdapter(aDev);
    gateway.registerAdapter(iDev);
    expect(gateway.listSlots()).toHaveLength(2);
    expect(gateway.getSlot("dev-android")?.platform).toBe("android");
    expect(gateway.getSlot("dev-ios")?.platform).toBe("ios");
    await gateway.disposeAll();
  });

  it("SwiptClient supports streaming responses", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/grpc-web+proto" });
      res.write(grpcDataFrame(encodeImagePart(PNG_1X1)));
      res.write(grpcDataFrame(encodeValuePart({ frame: 1 })));
      res.end(grpcTrailerFrame(0));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const addr = server.address() as { port: number };

    const client = new SwiptClient({ baseUrl: `http://127.0.0.1:${addr.port}`, token: "t" });
    const received: string[] = [];
    for await (const part of client.executeStream("screen.open()")) {
      received.push(part.kind);
    }
    expect(received).toEqual(["image", "value"]);
  });

  it("ensureUnlocked and lockIfNeeded handle unlocked, locked, and auto-unlock disabled states", async () => {
    let locked = false;
    let stayLocked = false;
    let displayState = "on";

    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) {
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      }
      const body = Buffer.concat(chunks);
      if (req.url === "/swipt.REPLService/Execute") {
        const fields = decodeProtobufFields(body.subarray(5));
        const code = Buffer.from(fields.find((f) => f.number === 1)?.raw ?? []).toString("utf8");
        if (code.includes("show(img)")) {
          if (code.includes("await device.unlock()")) {
            locked = false;
            displayState = "on";
          }
          res.end(
            Buffer.concat([
              grpcDataFrame(encodeImagePart(PNG_1X1)),
              grpcDataFrame(encodeValuePart({ ok: true })),
              grpcTrailerFrame(0),
            ]),
          );
          return;
        }
        if (code.includes("device.unlock()")) {
          if (!stayLocked) {
            locked = false;
            displayState = "on";
          }
          res.end(Buffer.concat([grpcDataFrame(encodeValuePart(null)), grpcTrailerFrame(0)]));
          return;
        }
        if (code.includes("input.pressPower()")) {
          locked = true;
          displayState = "off";
          res.end(
            Buffer.concat([
              grpcDataFrame(encodeValuePart({ state: displayState, locked })),
              grpcTrailerFrame(0),
            ]),
          );
          return;
        }
        if (code.includes("device.displayState.get()")) {
          res.end(
            Buffer.concat([
              grpcDataFrame(encodeValuePart({ state: displayState, locked })),
              grpcTrailerFrame(0),
            ]),
          );
          return;
        }
        if (code.includes("device.locked.get()")) {
          res.end(Buffer.concat([grpcDataFrame(encodeValuePart(locked)), grpcTrailerFrame(0)]));
          return;
        }
      }
      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const addr = server.address() as { port: number };

    const client = new SwiptClient({ baseUrl: `http://127.0.0.1:${addr.port}`, token: "tok" });
    const device = new SwiptIOSDevice({
      deviceId: "ios:test",
      transportAddr: `http://127.0.0.1:${addr.port}`,
      client,
    });

    // 1. 已解锁直接返回 wasLocked: false
    expect(await device.ensureUnlocked()).toEqual({ wasLocked: false, unlocked: true });

    // 2. 锁屏态调用 unlock 成功解锁
    locked = true;
    expect(await device.ensureUnlocked()).toEqual({ wasLocked: true, unlocked: true });

    // 3. Swipt App 未开启自动解锁时返回明确提示
    locked = true;
    stayLocked = true;
    const blockedRes = await device.ensureUnlocked();
    expect(blockedRes.wasLocked).toBe(true);
    expect(blockedRes.unlocked).toBe(false);
    expect(blockedRes.error).toContain("Swipt App");

    // 4. 息屏状态 (displayState === "off") 也应触发 unlock 恢复
    locked = false;
    stayLocked = false;
    displayState = "off";
    expect(await device.ensureUnlocked()).toEqual({ wasLocked: true, unlocked: true });
    expect(displayState).toBe("on");

    // 5. 未锁屏时 lockIfNeeded 触发锁屏；已锁屏后再次调用返回 false
    locked = false;
    stayLocked = false;
    displayState = "on";
    expect(await device.lockIfNeeded()).toBe(true);
    expect(await device.lockIfNeeded()).toBe(false);

    // 6. screenshotFrame({ autoUnlock: true }) 在锁屏/息屏态抓帧前会自动触发解锁
    locked = true;
    displayState = "off";
    const wakeFrame = await device.screenshotFrame({ autoUnlock: true });
    expect(wakeFrame.byteLength).toBe(PNG_1X1.byteLength);
    expect(locked).toBe(false);
    expect(displayState).toBe("on");

    // 7. 用户主动 setManualLocked(true) 后，screenshotFrame({ autoUnlock: true }) 严禁自动唤醒解锁
    expect(await device.lockIfNeeded()).toBe(true);
    device.setManualLocked(true);
    expect(device.isManualLocked()).toBe(true);
    // 重置 lastCastWakeCheckAt 以绕过 5s 节流，验证真正生效的是 manualLocked
    (device as unknown as { lastCastWakeCheckAt: number }).lastCastWakeCheckAt = 0;
    const lockedFrame = await device.screenshotFrame({ autoUnlock: true });
    expect(lockedFrame.byteLength).toBe(PNG_1X1.byteLength);
    expect(locked).toBe(true);
    expect(displayState).toBe("off");
    const stateWhileLocked = await device.readPowerState({ force: true });
    expect(stateWhileLocked.isAwake).toBe(false);
    expect(stateWhileLocked.manualLocked).toBe(true);

    // 显式 ensureUnlocked() 会清除 manualLocked 标记并恢复屏幕
    expect(await device.ensureUnlocked()).toEqual({ wasLocked: true, unlocked: true });
    expect(device.isManualLocked()).toBe(false);
    const stateAfterUnlock = await device.readPowerState({ force: true });
    expect(stateAfterUnlock.isAwake).toBe(true);
    expect(stateAfterUnlock.manualLocked).toBe(false);
  });

  it("OCR API mode encodes JPEG only without triggering on-device Swipt OCR", async () => {
    const evalCalls: string[] = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) {
        chunks.push(Buffer.from(c));
      }
      const body = Buffer.concat(chunks);
      if (req.url === "/swipt.REPLService/Execute") {
        const fields = decodeProtobufFields(body.subarray(5));
        const code = Buffer.from(fields.find((f) => f.number === 1)?.raw ?? []).toString("utf8");
        evalCalls.push(code);
        if (code.includes("device.info()")) {
          const payload = encodeValuePart({ width: 390, height: 844, scale: 3 });
          res.end(Buffer.concat([grpcDataFrame(payload), grpcTrailerFrame(0)]));
          return;
        }
        if (code.includes("show(img)")) {
          res.end(
            Buffer.concat([
              grpcDataFrame(encodeImagePart(PNG_1X1)),
              grpcDataFrame(encodeValuePart({ ok: true })),
              grpcTrailerFrame(0),
            ]),
          );
          return;
        }
        res.end(Buffer.concat([grpcDataFrame(encodeValuePart({ ok: true })), grpcTrailerFrame(0)]));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const addr = server.address() as { port: number };

    const client = new SwiptClient({ baseUrl: `http://127.0.0.1:${addr.port}`, token: "tok" });
    const device = new SwiptIOSDevice({
      deviceId: "ios:api",
      transportAddr: `http://127.0.0.1:${addr.port}`,
      client,
      ocrEnabled: false,
    });

    const img = await device.screenshot();
    expect(img.byteLength).toBe(PNG_1X1.byteLength);
    expect(evalCalls.some((c) => c.includes("show(img)"))).toBe(true);
    expect(evalCalls.some((c) => c.includes("recognizeText("))).toBe(false);
    await expect(device.ocrBackend().recognize(img)).rejects.toThrow(/OCR API mode/);
  });

  it("SwiptIOSPlatform.scanDevices discovers, deduplicates, checks auth, and redacts via injected mDNS", async () => {
    // 1. 正常在线设备
    const onlineServer = createServer((req, res) => {
      if (req.url === "/swipt.SystemService/GetInfo") {
        const infoPayload = Buffer.concat([
          encodeStringField(2, "Test-iPhone-Online"),
          encodeStringField(5, "1.5.0"),
        ]);
        res.end(Buffer.concat([grpcDataFrame(infoPayload), grpcTrailerFrame(0)]));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((resolve) => onlineServer.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((r) => onlineServer.close(() => r())));
    const onlinePort = (onlineServer.address() as { port: number }).port;

    // 2. HTTP 401 鉴权失败设备（TXT 未标记 auth=1 但接口要求鉴权）
    const http401Server = createServer((_req, res) => {
      res.statusCode = 401;
      res.end("unauthorized");
    });
    await new Promise<void>((resolve) => http401Server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((r) => http401Server.close(() => r())));
    const http401Port = (http401Server.address() as { port: number }).port;

    // 3. gRPC status 16 (UNAUTHENTICATED) 设备
    const grpcUnauthServer = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/grpc-web+proto" });
      res.end(grpcTrailerFrame(16));
    });
    await new Promise<void>((resolve) => grpcUnauthServer.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((r) => grpcUnauthServer.close(() => r())));
    const grpcUnauthPort = (grpcUnauthServer.address() as { port: number }).port;

    // 4. 不可达离线端口（auth=1 与 offline 分别使用不同端口，避免被按 URL 去重）
    const closedServer1 = createServer();
    await new Promise<void>((resolve) => closedServer1.listen(0, "127.0.0.1", resolve));
    const authPort = (closedServer1.address() as { port: number }).port;
    await new Promise<void>((resolve) => closedServer1.close(() => resolve()));

    const closedServer2 = createServer();
    await new Promise<void>((resolve) => closedServer2.listen(0, "127.0.0.1", resolve));
    const offlinePort = (closedServer2.address() as { port: number }).port;
    await new Promise<void>((resolve) => closedServer2.close(() => resolve()));

    const lanHost = "192.168.1.100";
    const leakedSecret = "super-secret-token-999";
    let authPortProbeCount = 0;

    const platform = new SwiptIOSPlatform({
      probeTimeoutMs: 1_500,
      browserFactory: () => async () => [
        {
          instanceName: "Test-iPhone-Online",
          labelName: "test-iphone-online",
          host: lanHost,
          port: onlinePort,
          // 刻意塞入带 token 的 URL，验证 scanDevices 必须脱敏绝不泄露
          url: `http://${leakedSecret}@${lanHost}:${onlinePort}`,
          requiresAuth: false,
          udid: "UDID-ONLINE",
          txt: { udid: "UDID-ONLINE" },
        },
        // 回环地址 mDNS 广播应被 SSRF 防护拦截丢弃
        {
          instanceName: "Loopback-Spoof",
          labelName: "loopback-spoof",
          host: "127.0.0.1",
          port: onlinePort,
          url: `http://127.0.0.1:${onlinePort}`,
          requiresAuth: false,
          udid: "UDID-LOOPBACK",
          txt: { udid: "UDID-LOOPBACK" },
        },
        // 重复 udid 条目，应被去重
        {
          instanceName: "Test-iPhone-Online",
          labelName: "test-iphone-online",
          host: "test-iphone.local",
          port: onlinePort,
          url: `http://test-iphone.local:${onlinePort}`,
          requiresAuth: false,
          udid: "UDID-ONLINE",
          txt: { udid: "UDID-ONLINE" },
        },
        // TXT auth=1 设备：直接判 unauthorized，不调用 getInfo 探活
        {
          instanceName: "Test-iPhone-Auth",
          labelName: "test-iphone-auth",
          host: lanHost,
          port: authPort,
          url: `http://${lanHost}:${authPort}`,
          requiresAuth: true,
          udid: "UDID-AUTH",
          txt: { auth: "1", udid: "UDID-AUTH" },
        },
        // HTTP 401 -> unauthorized
        {
          instanceName: "Test-iPhone-401",
          labelName: "test-iphone-401",
          host: lanHost,
          port: http401Port,
          url: `http://${lanHost}:${http401Port}`,
          requiresAuth: false,
          udid: "UDID-401",
          txt: { udid: "UDID-401" },
        },
        // gRPC status 16 -> unauthorized
        {
          instanceName: "Test-iPhone-Grpc16",
          labelName: "test-iphone-grpc16",
          host: lanHost,
          port: grpcUnauthPort,
          url: `http://${lanHost}:${grpcUnauthPort}`,
          requiresAuth: false,
          udid: "UDID-GRPC16",
          txt: { udid: "UDID-GRPC16" },
        },
        // 探活失败 -> offline
        {
          instanceName: "Test-iPhone-Offline",
          labelName: "test-iphone-offline",
          host: lanHost,
          port: offlinePort,
          url: `http://${lanHost}:${offlinePort}`,
          requiresAuth: false,
          udid: "UDID-OFFLINE",
          txt: { udid: "UDID-OFFLINE" },
        },
      ],
      clientFactory: (serial) => {
        if (serial === `http://${lanHost}:${authPort}`) {
          authPortProbeCount += 1;
        }
        return new SwiptClient({
          serial: serial.replaceAll(lanHost, "127.0.0.1"),
          timeoutMs: 1_500,
        });
      },
    });

    const devices = await platform.scanDevices();
    expect(devices).toHaveLength(5);

    const bySerial = new Map(devices.map((d) => [d.hardwareSerial, d]));
    expect(bySerial.has("ios:UDID-LOOPBACK")).toBe(false);
    const onlineDev = bySerial.get("ios:UDID-ONLINE");
    expect(onlineDev?.state).toBe("online");
    expect(onlineDev?.transportAddr).toBe(`http://${lanHost}:${onlinePort}`);
    expect(onlineDev?.transportAddr).not.toContain(leakedSecret);
    expect(onlineDev?.info).not.toContain(leakedSecret);
    expect(onlineDev?.info).toContain("Test-iPhone-Online");

    const authDev = bySerial.get("ios:UDID-AUTH");
    expect(authDev?.state).toBe("unauthorized");
    expect(authDev?.transportAddr).toBe(`http://${lanHost}:${authPort}`);

    expect(bySerial.get("ios:UDID-401")?.state).toBe("unauthorized");
    expect(bySerial.get("ios:UDID-GRPC16")?.state).toBe("unauthorized");
    expect(bySerial.get("ios:UDID-OFFLINE")?.state).toBe("offline");
    // auth=1 设备直接判 unauthorized，不发 getInfo 探活
    expect(authPortProbeCount).toBe(0);
    for (const d of devices) {
      expect(d.platform).toBe("ios");
      expect(d.transportAddr.startsWith("http://")).toBe(true);
      expect(d.transportAddr).not.toContain("@");
      expect(d.info).not.toContain(leakedSecret);
    }
  });

  it("resolveSwiptTarget accepts scheme and bare host:port and rejects invalid input without mentioning CLI", () => {
    const lanHost = "192.168.1.100";

    expect(resolveSwiptTarget(`http://${lanHost}:45605`)).toEqual({
      baseUrl: `http://${lanHost}:45605`,
      token: "",
    });
    expect(resolveSwiptTarget("https://my%20tok@test-iphone.local:8443/")).toEqual({
      baseUrl: "https://test-iphone.local:8443",
      token: "my tok",
    });
    expect(resolveSwiptTarget(`${lanHost}:45605`)).toEqual({
      baseUrl: `http://${lanHost}:45605`,
      token: "",
    });
    expect(resolveSwiptTarget(`tok-123@${lanHost}:45605`)).toEqual({
      baseUrl: `http://${lanHost}:45605`,
      token: "tok-123",
    });
    expect(resolveSwiptTarget("test-iphone.local:45605")).toEqual({
      baseUrl: "http://test-iphone.local:45605",
      token: "",
    });

    for (const invalid of ["", "   ", "Test-iPhone", "ftp://test-iphone.local:21", "bad host:80"]) {
      let caught: Error | undefined;
      try {
        resolveSwiptTarget(invalid);
      } catch (err) {
        caught = err instanceof Error ? err : new Error(String(err));
      }
      expect(caught).toBeDefined();
      expect(caught?.message).not.toContain("Swipt CLI");
    }

    // 非法 URL 中即使包含凭证也不在报错信息里泄露
    let credErr: Error | undefined;
    try {
      resolveSwiptTarget("ftp://secret-tok-xyz@test-iphone.local:45605");
    } catch (err) {
      credErr = err instanceof Error ? err : new Error(String(err));
    }
    expect(credErr).toBeDefined();
    expect(credErr?.message).not.toContain("secret-tok-xyz");
  });

  it("pure JS mDNS codec handles RFC 1035 pointer compression and PTR/SRV/TXT/A deduplication", () => {
    const queryBuf = encodeDnsQuery([
      { name: SWIPT_MDNS_SERVICE, type: DNS_TYPE_PTR, unicastResponse: true },
    ]);
    expect(queryBuf.readUInt16BE(4)).toBe(1); // QDCOUNT = 1

    // 构造一个包含 RFC 1035 0xc0 指针压缩的 mDNS 响应包：
    // Header (12 bytes): ANCOUNT = 4 (PTR + SRV + TXT + A)
    const header = Buffer.alloc(12);
    header.writeUInt16BE(0x8400, 2); // standard response, authoritative
    header.writeUInt16BE(4, 6); // ANCOUNT = 4

    const serviceOffset = 12; // _swipt._tcp.local 起始偏移
    const serviceName = encodeDnsName(SWIPT_MDNS_SERVICE);
    const ptrMeta = Buffer.alloc(10);
    ptrMeta.writeUInt16BE(DNS_TYPE_PTR, 0);
    ptrMeta.writeUInt16BE(1, 2); // IN
    ptrMeta.writeUInt32BE(120, 4); // TTL

    const instanceLabel = Buffer.from("Test iPhone", "utf8");
    const ptrRdata = Buffer.concat([
      Buffer.from([instanceLabel.byteLength]),
      instanceLabel,
      Buffer.from([0xc0, serviceOffset]), // 指针指向 _swipt._tcp.local
    ]);
    ptrMeta.writeUInt16BE(ptrRdata.byteLength, 8);
    const ptrRr = Buffer.concat([serviceName, ptrMeta, ptrRdata]);
    const instanceOffset = serviceOffset + serviceName.byteLength + ptrMeta.byteLength;

    // SRV 记录：owner 用指针指向 instanceOffset，target = test-iphone.local，port = 45605
    const hostTarget = encodeDnsName("test-iphone.local");
    const srvRdataHeader = Buffer.alloc(6);
    srvRdataHeader.writeUInt16BE(0, 0);
    srvRdataHeader.writeUInt16BE(0, 2);
    srvRdataHeader.writeUInt16BE(45605, 4);
    const srvRdata = Buffer.concat([srvRdataHeader, hostTarget]);
    const srvMeta = Buffer.alloc(10);
    srvMeta.writeUInt16BE(DNS_TYPE_SRV, 0);
    srvMeta.writeUInt16BE(1, 2);
    srvMeta.writeUInt32BE(120, 4);
    srvMeta.writeUInt16BE(srvRdata.byteLength, 8);
    const srvRr = Buffer.concat([Buffer.from([0xc0, instanceOffset]), srvMeta, srvRdata]);
    const hostOffset = 12 + ptrRr.byteLength + 2 + 10 + 6;

    // TXT 记录：auth=1, udid=UDID-MDNS-1
    const txtAuth = Buffer.from("auth=1", "utf8");
    const txtUdid = Buffer.from("udid=UDID-MDNS-1", "utf8");
    const txtRdata = Buffer.concat([
      Buffer.from([txtAuth.byteLength]),
      txtAuth,
      Buffer.from([txtUdid.byteLength]),
      txtUdid,
    ]);
    const txtMeta = Buffer.alloc(10);
    txtMeta.writeUInt16BE(DNS_TYPE_TXT, 0);
    txtMeta.writeUInt16BE(1, 2);
    txtMeta.writeUInt32BE(120, 4);
    txtMeta.writeUInt16BE(txtRdata.byteLength, 8);
    const txtRr = Buffer.concat([Buffer.from([0xc0, instanceOffset]), txtMeta, txtRdata]);

    // A 记录：192.168.1.100（owner 用指针指向 hostOffset）
    const aRdata = Buffer.from([192, 168, 1, 100]);
    const aMeta = Buffer.alloc(10);
    aMeta.writeUInt16BE(DNS_TYPE_A, 0);
    aMeta.writeUInt16BE(1, 2);
    aMeta.writeUInt32BE(120, 4);
    aMeta.writeUInt16BE(4, 8);
    const aRr = Buffer.concat([Buffer.from([0xc0, hostOffset]), aMeta, aRdata]);

    const packet = Buffer.concat([header, ptrRr, srvRr, txtRr, aRr]);
    const parsed = parseDnsPacket(packet);
    expect(parsed).toHaveLength(4);

    // 额外追加一个 link-local A 记录，确认 collectSwiptServices 优先选择常规局域网 IPv4
    const services = collectSwiptServices([
      {
        type: DNS_TYPE_A,
        name: "test-iphone.local",
        labels: ["test-iphone", "local"],
        address: "169.254.10.20",
      },
      ...parsed,
    ]);
    expect(services).toHaveLength(1);
    const expectedHost = "192.168.1.100";
    expect(services[0]).toMatchObject({
      instanceName: "Test iPhone",
      labelName: "test-iphone",
      host: expectedHost,
      hostname: "test-iphone.local",
      port: 45605,
      url: `http://${expectedHost}:45605`,
      requiresAuth: true,
      udid: "UDID-MDNS-1",
    });
    expect(slugifySwiptLabel("  My Test's iPhone (2) ")).toBe("my-test-s-iphone-2");
  });

  it("CompositePlatformAdapter integrates real SwiptIOSPlatform with injected mDNS and Android adapter", async () => {
    const server = createServer((req, res) => {
      if (req.url === "/swipt.SystemService/GetInfo") {
        const infoPayload = Buffer.concat([
          encodeStringField(2, "Test-iPhone"),
          encodeStringField(5, "1.5.0"),
        ]);
        res.end(Buffer.concat([grpcDataFrame(infoPayload), grpcTrailerFrame(0)]));
        return;
      }
      if (req.url === "/swipt.REPLService/Execute") {
        const payload = encodeValuePart({ width: 390, height: 844, scale: 3 });
        res.end(Buffer.concat([grpcDataFrame(payload), grpcTrailerFrame(0)]));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const port = (server.address() as { port: number }).port;

    const fakeAndroid: PlatformAdapter = {
      name: "fake-android",
      platform: "android",
      async scanDevices() {
        return [
          { transportAddr: "192.168.1.100:5555", state: "online", platform: "android", info: "" },
        ];
      },
      async connect(deviceId, transportAddr) {
        return {
          name: "fake-android-device",
          deviceId,
          transportAddr,
          platform: "android",
          getDisplaySize: async () => ({ width: 1080, height: 2400 }),
          refreshDisplaySize: async () => ({ width: 1080, height: 2400 }),
          screenshot: async () => new Uint8Array([1]),
          dumpHierarchy: async () => "<hierarchy/>",
          currentApp: async () => "com.example.android",
          click: async () => {},
          swipe: async () => {},
          swipePoints: async () => {},
          back: async () => {},
          startApp: async () => {},
          startUrl: async () => {},
          inputText: async () => {},
          close: async () => {},
        };
      },
    };

    const lanHost = "192.168.1.100";
    const realIos = new SwiptIOSPlatform({
      browserFactory: () => async () => [
        {
          instanceName: "Test-iPhone",
          labelName: "test-iphone",
          host: lanHost,
          port,
          url: `http://${lanHost}:${port}`,
          requiresAuth: false,
          udid: "UDID-COMP-1",
          txt: { udid: "UDID-COMP-1" },
        },
      ],
      clientFactory: (serial, purpose) =>
        new SwiptClient({
          serial: serial.replaceAll(lanHost, "127.0.0.1"),
          ...(purpose === "probe" ? { timeoutMs: 1_500 } : {}),
        }),
    });

    const composite = new CompositePlatformAdapter({
      android: fakeAndroid,
      ios: realIos,
    });
    const scanned = await composite.scanDevices();
    expect(scanned).toHaveLength(2);
    expect(scanned.find((d) => d.platform === "ios")?.transportAddr).toBe(
      `http://${lanHost}:${port}`,
    );

    // 裸 host:port（命中已扫描的 iOS 设备）与带 scheme 的 URL 都能路由到 iOS 适配器
    const iosByBare = await composite.connect("ios-bare", `${lanHost}:${port}`);
    expect(iosByBare.platform).toBe("ios");
    const iosByUrl = await composite.connect("ios-url", `http://${lanHost}:${port}`);
    expect(iosByUrl.platform).toBe("ios");
  });
});
