import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import type { DeviceAdapter, PlatformAdapter } from "@pilot/contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  CompositePlatformAdapter,
  DeviceGateway,
  SwiptClient,
  SwiptIOSDevice,
  SwiptIOSPlatform,
  decodeProtobufFields,
  encodeStringField,
  encodeVarint,
  frameGrpcWeb,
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

describe("Swipt iOS 适配器与双平台并发", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("覆盖 gRPC-Web 编解码、SwiptIOSDevice 全操作与 SwiptNativeOCR", async () => {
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
            lines: [{ text: "示例首页", frame: [100, 200, 80, 30], confidence: 0.98 }],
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
                { role: "Button", label: "领取奖励", frame: [100, 200, 120, 40] },
                { role: "StaticText", label: "屏外文字", offScreen: true, frame: [10, 10, 50, 20] },
                {
                  role: "textField",
                  placeholder: "输入想买的商品",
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

    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "swipt-cfg-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));
    const cfgPath = path.join(tmpDir, "swipt-devices.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({ "Test-iPhone": `http://secret-tok@127.0.0.1:${addr.port}` }),
    );

    const platform = new SwiptIOSPlatform({ configPath: cfgPath, probeTimeoutMs: 2_000 });
    const scanned = await platform.scanDevices();
    expect(scanned).toHaveLength(1);
    expect(scanned[0]?.state).toBe("online");
    expect(scanned[0]?.platform).toBe("ios");
    expect(authHeader).toBe("Bearer secret-tok");

    const device = await platform.connect("ios-test", "Test-iPhone");
    expect(device).toBeInstanceOf(SwiptIOSDevice);
    expect(await device.getDisplaySize()).toEqual({ width: 1170, height: 2532 });

    const img = await device.screenshot();
    expect(img.byteLength).toBeGreaterThan(0);
    expect(evalCalls.some((c) => c.includes("recognizeText("))).toBe(true);
    const ocrResult = await device.ocrBackend().recognize(img);
    expect(ocrResult.nodes).toHaveLength(1);
    expect(ocrResult.nodes[0]?.text).toBe("示例首页");
    expect(ocrResult.nodes[0]?.bounds).toEqual([300, 600, 540, 690]);
    expect(ocrResult.engine).toMatchObject({ platform: "ios", mode: "device" });

    const xml = await device.dumpHierarchy();
    expect(xml).toContain('text="领取奖励"');
    expect(xml).not.toContain("屏外文字");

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
    await device.inputText("测试文本");
    const inputCall = evalCalls.find((code) => code.includes("accessibility.setText(target")) ?? "";
    // snapshot 能枚举到 WebView 内 textField 时直接 setText，不走剪贴板兜底。
    expect(inputCall).toContain('accessibility.setText(target, "测试文本")');
    expect(inputCall).toContain('n.role === "textField"');
    expect(inputCall).not.toContain("setPasteboard");
    const frameOnly = await device.screenshotFrame();
    expect(frameOnly.byteLength).toBe(PNG_1X1.byteLength);
  });

  it("CompositePlatformAdapter 支持 Android 与 iOS 同时扫描与独立建槽并发", async () => {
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

  it("SwiptClient 支持 stream 流式读取", async () => {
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

  it("ensureUnlocked 与 lockIfNeeded 准确处理已解锁、需解锁及 Swipt 未开启自动解锁场景", async () => {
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

  it("OCR API 模式只编码 JPEG，不触发 Swipt 端侧识别", async () => {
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
});
