import { EventEmitter } from "node:events";
import http from "node:http";
import net from "node:net";
import type { VideoPacket } from "@pilot/contracts";
import type { ScrcpyClientCallbacks } from "@pilot/device-gateway";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import {
  type ControlPlaneInstance,
  FRAME_TYPE_CONFIG,
  FRAME_TYPE_DELTA,
  FRAME_TYPE_KEY,
  isTransientSocketError,
  ScrcpyPolicyController,
  type StreamableScrcpyClient,
  startControlPlane,
} from "../src/index.js";
import { DeviceStreamChannel } from "../src/realtime/ws-scrcpy.js";

const instances: ControlPlaneInstance[] = [];

afterEach(async () => {
  while (instances.length > 0) {
    const inst = instances.pop();
    if (inst) {
      await inst.close();
    }
  }
});

describe("@pilot/server P3 realtime (Policy, WS Scrcpy, SSE)", () => {
  it("evaluates ScrcpyPolicyController transitions across modes, holds, upcoming tasks, and idle release", () => {
    let nowMs = 1_000_000;
    let viewerCount = 0;
    let hasLease = false;
    let connectCalls = 0;
    let disconnectCalls = 0;
    let scheduledAt = 1_000_000 + 600_000;

    const policy = new ScrcpyPolicyController({
      deviceId: "dev-1",
      config: {
        mode: "on_demand",
        preconnectLeadSeconds: 180,
        releaseIdleSeconds: 600,
        policyIntervalSeconds: 2,
        idleReleaseDelaySeconds: 30,
        manualHoldTtlSeconds: 600,
        deviceLeaseCountsAsHold: true,
        maxSize: 960,
        maxFps: 24,
        videoBitRate: 2_000_000,
        iFrameInterval: 4,
        clipboardSync: true,
        turnScreenOffOnConnect: true,
        powerOffOnClose: true,
        autoUnlock: true,
        screenGuard: true,
        screenGuardInterval: 5,
        screenGuardHold: 30,
      },
      nowFn: () => nowMs,
      getViewerCount: () => viewerCount,
      hasActiveLease: () => hasLease,
      getScheduledTimes: () => [{ source: "queue", id: "morning", atMs: scheduledAt }],
      onConnect: () => {
        connectCalls += 1;
      },
      onDisconnect: () => {
        disconnectCalls += 1;
      },
    });

    // Initially idle & far from scheduled task -> disconnected
    expect(policy.evaluate(nowMs).wantConnect).toBe(false);
    expect(connectCalls).toBe(0);

    // Upcoming task within preconnectLeadSeconds (180s) -> connects
    nowMs = scheduledAt - 120_000;
    expect(policy.evaluate(nowMs).wantConnect).toBe(true);
    expect(connectCalls).toBe(1);

    // Move task away, idle release delay (30s) keeps connection alive initially
    scheduledAt = nowMs + 1_000_000;
    expect(policy.evaluate(nowMs).wantConnect).toBe(true);
    nowMs += 31_000;
    expect(policy.evaluate(nowMs).wantConnect).toBe(false);
    expect(disconnectCalls).toBe(1);

    // Viewer opens WS -> connects, manual hold -> stays connected after viewer leaves
    viewerCount = 1;
    expect(policy.evaluate(nowMs).wantConnect).toBe(true);
    policy.acquireManualHold(60);
    viewerCount = 0;
    expect(policy.evaluate(nowMs).wantConnect).toBe(true);

    // Release hold + lease false + off mode -> disconnects
    policy.releaseManualHold();
    hasLease = false;
    expect(policy.updateConfig({ mode: "off" }).wantConnect).toBe(false);
  });

  it("bridges WS Scrcpy video frames and bidirectional control/clipboard commands", async () => {
    let savedCallbacks: ScrcpyClientCallbacks | undefined;
    const recordedActions: string[] = [];

    const inst = await startControlPlane({
      dbPath: ":memory:",
      host: "127.0.0.1",
      port: 0,
      scrcpyClientFactory: (deviceId, callbacks) => {
        savedCallbacks = callbacks;
        const mockClient: StreamableScrcpyClient = {
          deviceId,
          running: true,
          start: async () => {},
          stop: async () => {
            recordedActions.push("stop");
          },
          injectTouch: async (action, _ptr, x, y) => {
            recordedActions.push(`touch:${action}:${x},${y}`);
          },
          injectScroll: async (x, y, hx, vy) => {
            recordedActions.push(`scroll:${x},${y}:${hx},${vy}`);
          },
          injectKeycode: async (action, keycode) => {
            recordedActions.push(`key:${action}:${keycode}`);
          },
          pressBack: async () => {
            recordedActions.push("back");
          },
          pressHome: async () => {
            recordedActions.push("home");
          },
          pressWakeup: async () => {
            recordedActions.push("wakeup");
          },
          swipeUp: async () => {
            recordedActions.push("swipeUp");
          },
          setDisplayPower: async (on) => {
            recordedActions.push(`power:${on}`);
          },
          resetVideo: async () => {
            recordedActions.push("reset_video");
          },
          setClipboard: async (text) => {
            recordedActions.push(`clipboard:${text}`);
            return 7n;
          },
          getClipboard: async () => {
            recordedActions.push("clipboard_get");
          },
        };
        return mockClient;
      },
    });
    instances.push(inst);

    // 先注册 Android 设备，满足 Scrcpy 策略仅允许已启用 Android 设备建连的门禁
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;
    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "dev-ws-1",
        name: "WS Test Device",
        platform: "android",
        transportAddr: "127.0.0.1:5555",
      }),
    });

    const wsUrl = `ws://${inst.address.host}:${inst.address.port}/ws/scrcpy/dev-ws-1`;
    const ws = new WebSocket(wsUrl);
    const textMessages: Array<Record<string, unknown>> = [];
    const binaryFrames: Buffer[] = [];

    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
      ws.on("message", (data, isBinary) => {
        if (isBinary) {
          binaryFrames.push(Buffer.from(data as Buffer));
        } else {
          textMessages.push(JSON.parse(data.toString()) as Record<string, unknown>);
        }
      });
    });

    // Wait briefly for ensureStarted to resolve and emit video/clipboard
    await new Promise((r) => setTimeout(r, 30));

    savedCallbacks?.onVideo?.({
      payload: Uint8Array.from([0x00, 0x00, 0x01, 0x67]),
      pts: 0n,
      config: true,
      keyFrame: false,
      session: false,
      width: 960,
      height: 2133,
    });
    savedCallbacks?.onVideo?.({
      payload: Uint8Array.from([0xaa, 0xbb]),
      pts: 100n,
      config: false,
      keyFrame: true,
      session: false,
      width: 960,
      height: 2133,
    });
    savedCallbacks?.onVideo?.({
      payload: Uint8Array.from([0xcc]),
      pts: 200n,
      config: false,
      keyFrame: false,
      session: false,
      width: 960,
      height: 2133,
    });
    savedCallbacks?.onDeviceMessage?.({ type: "clipboard", text: "device clipboard" });

    ws.send(JSON.stringify({ type: "touch", action: 0, x: 500, y: 1200 }));
    ws.send(JSON.stringify({ type: "back" }));
    ws.send(JSON.stringify({ type: "home" }));
    ws.send(JSON.stringify({ type: "unlock" }));
    ws.send(JSON.stringify({ type: "clipboard:set", text: "host text", paste: true }));

    await new Promise((r) => setTimeout(r, 380));

    expect(binaryFrames.length).toBe(3);
    expect(binaryFrames[0]?.readUInt8(0)).toBe(FRAME_TYPE_CONFIG);
    expect(binaryFrames[1]?.readUInt8(0)).toBe(FRAME_TYPE_KEY);
    expect(binaryFrames[2]?.readUInt8(0)).toBe(FRAME_TYPE_DELTA);

    expect(recordedActions).toContain("touch:0:500,1200");
    expect(recordedActions).toContain("back");
    expect(recordedActions).toContain("home");
    expect(recordedActions).toContain("wakeup");
    expect(recordedActions).toContain("swipeUp");
    expect(recordedActions).toContain("clipboard:host text");
    expect(recordedActions).toContain("power:false");
    expect(textMessages.some((m) => m.type === "screen_state" && m.screenOn === false)).toBe(true);
    expect(textMessages.some((m) => m.type === "clipboard" && m.text === "device clipboard")).toBe(
      true,
    );
    expect(textMessages.some((m) => m.type === "clipboard_sent" && m.sequence === "7")).toBe(true);

    // 验证 HTTP 物理屏控制接口与配置热更新重连
    const screenOnRes = await fetch(`${baseUrl}/api/devices/dev-ws-1/scrcpy/screen`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ on: true }),
    });
    expect(screenOnRes.status).toBe(200);
    const screenOnJson = (await screenOnRes.json()) as { screenOn: boolean; manualOnUntil: number };
    expect(screenOnJson.screenOn).toBe(true);
    expect(screenOnJson.manualOnUntil).toBeGreaterThan(Date.now());
    expect(recordedActions).toContain("power:true");

    // 更新画质参数应触发正在运行的通道重连（调用旧 client.stop）
    const putCfgRes = await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scrcpy: { maxFps: 15, maxSize: 720 } }),
    });
    expect(putCfgRes.status).toBe(200);
    expect(recordedActions).toContain("stop");

    ws.close();
  });

  it("streams real-time log events over SSE /api/events/stream", async () => {
    const inst = await startControlPlane({
      dbPath: ":memory:",
      host: "127.0.0.1",
      port: 0,
    });
    instances.push(inst);

    const sseData = await new Promise<string>((resolve, reject) => {
      const req = http.get(
        `http://${inst.address.host}:${inst.address.port}/api/events/stream?targetKind=device&targetId=dev-sse`,
        (res) => {
          let collected = "";
          res.on("data", (chunk: Buffer) => {
            collected += chunk.toString("utf8");
            if (collected.includes("connected")) {
              inst.context.eventBus.emit("log", {
                seq: 1,
                ts: Date.now(),
                targetKind: "device",
                targetId: "dev-sse",
                runId: "r-sse",
                level: "info",
                kind: "decision",
                message: "SSE push succeeded",
              });
            }
            if (collected.includes("SSE push succeeded")) {
              req.destroy();
              resolve(collected);
            }
          });
        },
      );
      req.on("error", reject);
    });

    expect(sseData).toContain("event: connected");
    expect(sseData).toContain("id: 1");
    expect(sseData).toContain("event: log");
    expect(sseData).toContain("SSE push succeeded");
  });

  it("replays missed persisted log events on SSE reconnect via Last-Event-ID and sinceSeq", async () => {
    const inst = await startControlPlane({
      dbPath: ":memory:",
      host: "127.0.0.1",
      port: 0,
      enableBackgroundSchedulers: false,
    });
    instances.push(inst);

    const { runRepo } = inst.context;
    runRepo.createRun({
      runId: "r-replay",
      targetKind: "device",
      targetId: "dev-replay",
      runKind: "script",
      label: "replay",
    });
    const e1 = runRepo.appendEvent({
      ts: 1001,
      runId: "r-replay",
      targetKind: "device",
      targetId: "dev-replay",
      level: "info",
      kind: "log",
      message: "first-event",
    });
    runRepo.appendEvent({
      ts: 1002,
      runId: "r-replay",
      targetKind: "device",
      targetId: "dev-replay",
      level: "info",
      kind: "log",
      message: "missed-event-2",
    });
    runRepo.appendEvent({
      ts: 1003,
      runId: "r-replay",
      targetKind: "device",
      targetId: "dev-replay",
      level: "warn",
      kind: "log",
      message: "missed-event-3",
    });

    const readReplay = (pathAndQuery: string, headers?: Record<string, string>) =>
      new Promise<string>((resolve, reject) => {
        const req = http.get(
          `http://${inst.address.host}:${inst.address.port}${pathAndQuery}`,
          { headers },
          (res) => {
            let collected = "";
            res.on("data", (chunk: Buffer) => {
              collected += chunk.toString("utf8");
              if (collected.includes("missed-event-3")) {
                req.destroy();
                resolve(collected);
              }
            });
          },
        );
        req.on("error", reject);
      });

    const byHeader = await readReplay("/api/events/stream?runId=r-replay", {
      "Last-Event-ID": String(e1.seq),
    });
    expect(byHeader).not.toContain("first-event");
    expect(byHeader).toContain("missed-event-2");
    expect(byHeader).toContain("missed-event-3");

    const byQuery = await readReplay(`/api/events/stream?runId=r-replay&sinceSeq=${e1.seq}`);
    expect(byQuery).not.toContain("first-event");
    expect(byQuery).toContain("missed-event-2");
    expect(byQuery).toContain("missed-event-3");
  });

  it("enforces Bearer header authentication and rejects query token on WebSocket Scrcpy upgrades", async () => {
    const inst = await startControlPlane({
      dbPath: ":memory:",
      host: "127.0.0.1",
      port: 0,
      scrcpyClientFactory: (deviceId, callbacks) => ({
        deviceId,
        running: true,
        start: async () => {
          callbacks.onVideo?.({
            payload: new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x1f]),
            pts: 0n,
            config: true,
            keyFrame: false,
            session: false,
            width: 960,
            height: 2133,
          });
        },
        stop: async () => {},
        injectTouch: async () => {},
        injectScroll: async () => {},
        injectKeycode: async () => {},
        pressBack: async () => {},
        pressHome: async () => {},
        pressWakeup: async () => {},
        setDisplayPower: async () => {},
        resetVideo: async () => {},
        setClipboard: async () => 1n,
        getClipboard: async () => {},
      }),
    });
    instances.push(inst);

    const created = inst.context.authTokenRepo.createToken({ name: "ws-test" });
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;
    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${created.token}`,
      },
      body: JSON.stringify({
        deviceId: "android:auth-ws",
        name: "WS Auth Phone",
        platform: "android",
        transportAddr: "127.0.0.1:5555",
      }),
    });

    const unauthWs = new WebSocket(
      `ws://${inst.address.host}:${inst.address.port}/ws/scrcpy/android%3Aauth-ws`,
    );
    const unauthStatus = await new Promise<number>((resolve, reject) => {
      unauthWs.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      unauthWs.once("open", () => reject(new Error("expected 401")));
      unauthWs.once("error", () => {});
    });
    expect(unauthStatus).toBe(401);
    unauthWs.close();

    const queryTokenWs = new WebSocket(
      `ws://${inst.address.host}:${inst.address.port}/ws/scrcpy/android%3Aauth-ws?token=${encodeURIComponent(created.token)}`,
    );
    const queryTokenStatus = await new Promise<number>((resolve, reject) => {
      queryTokenWs.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      queryTokenWs.once("open", () => reject(new Error("expected 401 for query token")));
      queryTokenWs.once("error", () => {});
    });
    expect(queryTokenStatus).toBe(401);
    queryTokenWs.close();

    const authedWs = new WebSocket(
      `ws://${inst.address.host}:${inst.address.port}/ws/scrcpy/android%3Aauth-ws`,
      {
        headers: {
          Authorization: `Bearer ${created.token}`,
        },
      },
    );
    await new Promise<void>((resolve, reject) => {
      authedWs.once("open", () => resolve());
      authedWs.once("error", reject);
    });
    authedWs.close();
  });

  it("rejects malformed WebSocket upgrade paths without crashing the control plane", async () => {
    const inst = await startControlPlane({
      dbPath: ":memory:",
      host: "127.0.0.1",
      port: 0,
      enableBackgroundSchedulers: false,
    });
    instances.push(inst);

    const statusLine = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(inst.address.port, inst.address.host, () => {
        socket.write(
          `GET /ws/scrcpy/%ZZ HTTP/1.1\r\nHost: ${inst.address.host}:${inst.address.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
        );
      });
      socket.once("data", (chunk: Buffer) => {
        const line = chunk.toString("utf8").split("\r\n")[0] ?? "";
        socket.destroy();
        resolve(line);
      });
      socket.once("error", reject);
    });

    expect(statusLine).toContain("400 Bad Request");

    const healthRes = await fetch(`http://${inst.address.host}:${inst.address.port}/healthz`);
    expect(healthRes.status).toBe(200);
    expect((await healthRes.json()) as { ok: boolean }).toMatchObject({ ok: true });
  });

  it("notifies the viewer-count policy when heartbeat evicts a dead subscriber", async () => {
    const events: Array<{ deviceId: string; count: number }> = [];
    let terminateCalls = 0;
    const channel = new DeviceStreamChannel(
      "dev-heartbeat",
      (deviceId) =>
        ({
          deviceId,
          running: true,
          start: async () => {},
          stop: async () => {},
          resetVideo: async () => {},
        }) as unknown as StreamableScrcpyClient,
      (deviceId, count) => events.push({ deviceId, count }),
    );

    // 模拟「socket 已销毁、terminate() 不再触发 close 事件」的慢订阅者
    let closeHandler: (() => void) | undefined;
    const closeHandlerInvoked = false;
    const fakeWs = {
      readyState: 1,
      send: () => {},
      ping: () => {},
      terminate: () => {
        terminateCalls += 1;
      },
      on: (event: string, handler: () => void) => {
        if (event === "close") {
          closeHandler = handler;
        }
      },
    } as unknown as WebSocket;

    channel.addSubscriber(fakeWs);
    expect(events).toEqual([{ deviceId: "dev-heartbeat", count: 1 }]);

    // 第一次心跳：订阅者仍存活，仅置 alive=false 并 ping，不应触发策略回调
    channel.heartbeat();
    expect(events).toHaveLength(1);
    expect(terminateCalls).toBe(0);

    // 第二次心跳：未回 pong → 清理并显式通知策略（不能依赖 close 事件）
    channel.heartbeat();
    expect(terminateCalls).toBe(1);
    expect(closeHandler).toBeTypeOf("function");
    expect(closeHandlerInvoked).toBe(false);
    expect(events).toEqual([
      { deviceId: "dev-heartbeat", count: 1 },
      { deviceId: "dev-heartbeat", count: 0 },
    ]);

    // 再次心跳：没有订阅者被清理，不应产生多余回调
    channel.heartbeat();
    expect(events).toHaveLength(2);

    await channel.stop();
  });

  it("auto-disconnects scrcpy stream after WS viewer closes and idle delay expires", async () => {
    let stopCalls = 0;
    const inst = await startControlPlane({
      dbPath: ":memory:",
      host: "127.0.0.1",
      port: 0,
      scrcpyClientFactory: (deviceId) => ({
        deviceId,
        running: true,
        start: async () => {},
        stop: async () => {
          stopCalls += 1;
        },
        injectTouch: async () => {},
        injectScroll: async () => {},
        injectKeycode: async () => {},
        pressBack: async () => {},
        pressHome: async () => {},
        pressWakeup: async () => {},
        setDisplayPower: async () => {},
        resetVideo: async () => {},
        setClipboard: async () => 1n,
        getClipboard: async () => {},
      }),
    });
    instances.push(inst);

    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;
    await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scrcpy: {
          mode: "on_demand",
          policyIntervalSeconds: 0.2,
          idleReleaseDelaySeconds: 0.2,
        },
      }),
    });
    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "dev-idle-1",
        name: "Idle Test Android",
        platform: "android",
        transportAddr: "127.0.0.1:5555",
      }),
    });

    const ws = new WebSocket(`ws://${inst.address.host}:${inst.address.port}/ws/scrcpy/dev-idle-1`);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    await new Promise((r) => setTimeout(r, 60));
    expect(inst.context.deviceModule?.scrcpyHub.isStreamRunning("dev-idle-1")).toBe(true);
    expect(stopCalls).toBe(0);

    // 关闭控制台 WS，不手动调用 /scrcpy/status，策略定时器应自动在空闲延时后断开连接
    ws.close();
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline && stopCalls === 0) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(stopCalls).toBeGreaterThanOrEqual(1);
    expect(inst.context.deviceModule?.scrcpyHub.isStreamRunning("dev-idle-1")).toBe(false);
  });

  it("handles ECONNRESET on scrcpy WebSocket subscribers and raw TCP resets without crashing", async () => {
    const viewerEvents: Array<{ deviceId: string; count: number }> = [];
    let terminated = false;
    const channel = new DeviceStreamChannel(
      "dev-ws-rst",
      (deviceId) =>
        ({
          deviceId,
          running: true,
          start: async () => {},
          stop: async () => {},
          resetVideo: async () => {},
        }) as unknown as StreamableScrcpyClient,
      (deviceId, count) => viewerEvents.push({ deviceId, count }),
    );

    const emitter = new EventEmitter();
    const fakeWs = Object.assign(emitter, {
      readyState: 1,
      send: () => {},
      ping: () => {},
      terminate: () => {
        terminated = true;
      },
    }) as unknown as WebSocket;

    channel.addSubscriber(fakeWs);
    expect(channel.viewerCount).toBe(1);

    const resetErr = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
    expect(() => emitter.emit("error", resetErr)).not.toThrow();
    expect(terminated).toBe(true);
    expect(channel.viewerCount).toBe(0);
    // Subsequent close event after error must not double-notify viewer count
    emitter.emit("close");
    expect(viewerEvents).toEqual([
      { deviceId: "dev-ws-rst", count: 1 },
      { deviceId: "dev-ws-rst", count: 0 },
    ]);
    await channel.stop();

    // End-to-end abrupt TCP RST on a real WebSocket client connected to the control plane
    const inst = await startControlPlane({
      dbPath: ":memory:",
      host: "127.0.0.1",
      port: 0,
      enableBackgroundSchedulers: false,
      scrcpyClientFactory: (deviceId) => ({
        deviceId,
        running: true,
        start: async () => {},
        stop: async () => {},
        injectTouch: async () => {},
        injectScroll: async () => {},
        injectKeycode: async () => {},
        pressBack: async () => {},
        pressHome: async () => {},
        pressWakeup: async () => {},
        setDisplayPower: async () => {},
        resetVideo: async () => {},
        setClipboard: async () => 1n,
        getClipboard: async () => {},
      }),
    });
    instances.push(inst);

    const uncaught: Error[] = [];
    const onUncaught = (err: Error) => uncaught.push(err);
    process.on("uncaughtException", onUncaught);

    try {
      const ws = new WebSocket(
        `ws://${inst.address.host}:${inst.address.port}/ws/scrcpy/dev-rst-live`,
      );
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
      // Force an abrupt TCP RST from the client side
      const rawSocket = (ws as unknown as { _socket?: net.Socket })._socket;
      expect(rawSocket).toBeDefined();
      rawSocket?.resetAndDestroy();
      await new Promise((r) => setTimeout(r, 60));

      expect(uncaught).toEqual([]);
      const healthRes = await fetch(`http://${inst.address.host}:${inst.address.port}/healthz`);
      expect(healthRes.status).toBe(200);
    } finally {
      process.off("uncaughtException", onUncaught);
    }

    expect(isTransientSocketError(resetErr)).toBe(true);
    expect(isTransientSocketError(Object.assign(new Error("broken pipe"), { code: "EPIPE" }))).toBe(
      true,
    );
    expect(isTransientSocketError(new TypeError("boom"))).toBe(false);
  });

  it("temporarily extends short screen_off_timeout on unplugged devices, restores on stop, and circuit-breaks sleep loops", async () => {
    const timeoutCalls: number[] = [];
    let wakeupCount = 0;
    let powerState = {
      wakefulness: "Awake",
      isAwake: true,
      isKeyguardShowing: false,
      displayState: "OFF",
      screenOn: false,
      isPowered: false,
      screenOffTimeoutMs: 15_000,
      rawOk: true,
    };

    const channel = new DeviceStreamChannel(
      "dev-unplugged-1",
      (deviceId) => ({
        deviceId,
        running: true,
        start: async () => {},
        stop: async () => {},
        injectTouch: async () => {},
        injectScroll: async () => {},
        injectKeycode: async () => {},
        pressBack: async () => {},
        pressHome: async () => {},
        pressWakeup: async () => {
          wakeupCount += 1;
        },
        setDisplayPower: async () => {},
        resetVideo: async () => {},
        setClipboard: async () => 1n,
        getClipboard: async () => {},
      }),
      undefined,
      undefined,
      {
        getScrcpyConfig: () => ({
          mode: "on_demand",
          preconnectLeadSeconds: 180,
          releaseIdleSeconds: 600,
          policyIntervalSeconds: 2,
          idleReleaseDelaySeconds: 30,
          manualHoldTtlSeconds: 600,
          deviceLeaseCountsAsHold: true,
          maxSize: 960,
          maxFps: 24,
          videoBitRate: 2_000_000,
          iFrameInterval: 4,
          videoCodec: "h264",
          clipboardSync: true,
          turnScreenOffOnConnect: true,
          powerOffOnClose: true,
          autoUnlock: true,
          screenGuard: true,
          screenGuardInterval: 1,
          screenGuardHold: 30,
        }),
        readPowerState: async () => powerState,
        unlockKeyguard: async () => ({ wasLocked: false, unlocked: true }),
        setScreenOffTimeout: async (_id, ms) => {
          timeoutCalls.push(ms);
          return true;
        },
      },
    );

    await channel.ensureStarted();
    const tick = () => (channel as unknown as { runGuardTick: () => Promise<void> }).runGuardTick();
    const forceDue = () => {
      (channel as unknown as { lastPowerCheckAt: number }).lastPowerCheckAt = 0;
    };

    // First tick sees unplugged device with 15s timeout -> extends to 30m (1_800_000ms)
    forceDue();
    await tick();
    expect(timeoutCalls).toEqual([1_800_000]);
    expect(channel.getScreenSummary().note).toContain("15s sleep timeout");

    // Simulate repeated sleep loop (3 recoveries allowed, 4th trips 60s circuit breaker)
    powerState = {
      ...powerState,
      wakefulness: "Asleep",
      isAwake: false,
      screenOn: false,
    };
    for (let i = 0; i < 4; i += 1) {
      forceDue();
      await tick();
    }
    expect(wakeupCount).toBe(3);
    expect(channel.getScreenSummary().note).toContain("auto-wakeup paused for 60s");

    // Stopping channel restores the original 15s timeout
    await channel.stop();
    expect(timeoutCalls).toEqual([1_800_000, 15_000]);
  });

  it("ignores stale ScrcpyPolicyController onConnect rejection after a newer connection succeeds", async () => {
    let rejectFirstConnect: ((err: Error) => void) | undefined;
    let connectCalls = 0;
    let viewerCount = 1;
    let now = 10_000;

    const policy = new ScrcpyPolicyController({
      deviceId: "dev-epoch",
      nowFn: () => now,
      getViewerCount: () => viewerCount,
      config: {
        mode: "on_demand",
        preconnectLeadSeconds: 180,
        releaseIdleSeconds: 600,
        policyIntervalSeconds: 2,
        idleReleaseDelaySeconds: 10,
        manualHoldTtlSeconds: 60,
        deviceLeaseCountsAsHold: true,
        maxSize: 960,
        maxFps: 24,
        videoBitRate: 2_000_000,
        iFrameInterval: 4,
        clipboardSync: true,
        turnScreenOffOnConnect: true,
        powerOffOnClose: true,
        autoUnlock: true,
        screenGuard: true,
        screenGuardInterval: 5,
        screenGuardHold: 30,
      },
      onConnect: () => {
        connectCalls += 1;
        if (connectCalls === 1) {
          return new Promise<void>((_resolve, reject) => {
            rejectFirstConnect = reject;
          });
        }
        return Promise.resolve();
      },
    });

    policy.evaluate(now);
    expect(connectCalls).toBe(1);

    // Simulate external disconnect + immediate reconnect via notifyConnected (new epoch)
    policy.notifyDisconnected();
    policy.notifyConnected();

    // First onConnect finally rejects -> must NOT clear the active connected state
    rejectFirstConnect?.(new Error("stale connect failed"));
    await Promise.resolve();
    await Promise.resolve();

    // Dropping viewer now should enter idle release countdown instead of thinking already disconnected
    viewerCount = 0;
    now += 1_000;
    const snap = policy.evaluate(now);
    expect(snap.wantConnect).toBe(true);
    expect(snap.releaseAt).toBe(now + 10_000);
  });

  it("closes WebSocket with policy_off and code 4003 when scrcpy mode is off or switched off live", async () => {
    let startCalls = 0;
    const inst = await startControlPlane({
      dbPath: ":memory:",
      host: "127.0.0.1",
      port: 0,
      enableBackgroundSchedulers: false,
      scrcpyClientFactory: (deviceId) => {
        let running = false;
        return {
          deviceId,
          get running() {
            return running;
          },
          start: async () => {
            startCalls += 1;
            running = true;
          },
          stop: async () => {
            running = false;
          },
          injectTouch: async () => {},
          injectScroll: async () => {},
          injectKeycode: async () => {},
          pressBack: async () => {},
          pressHome: async () => {},
          pressWakeup: async () => {},
          setDisplayPower: async () => {},
          resetVideo: async () => {},
          setClipboard: async () => 1n,
          getClipboard: async () => {},
        };
      },
    });
    instances.push(inst);

    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;
    await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scrcpy: { mode: "off" } }),
    });
    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "dev-off-mode",
        name: "Off Mode Phone",
        platform: "android",
        transportAddr: "127.0.0.1:5555",
      }),
    });

    // 1. Connecting while mode === "off" sends policy_off and closes with code 4003 without starting scrcpy
    const ws1 = new WebSocket(
      `ws://${inst.address.host}:${inst.address.port}/ws/scrcpy/dev-off-mode`,
    );
    const ws1Msgs: Array<Record<string, unknown>> = [];
    const closeCode1 = await new Promise<number>((resolve, reject) => {
      ws1.on("message", (data) => {
        ws1Msgs.push(JSON.parse(String(data)) as Record<string, unknown>);
      });
      ws1.once("close", (code) => resolve(code));
      ws1.once("error", reject);
    });
    expect(closeCode1).toBe(4003);
    expect(ws1Msgs.some((m) => m.type === "stream_error" && m.code === "policy_off")).toBe(true);
    expect(startCalls).toBe(0);

    // 2. Switching mode from on_demand -> off while a subscriber is connected closes it with code 4003
    await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scrcpy: { mode: "on_demand" } }),
    });
    const ws2 = new WebSocket(
      `ws://${inst.address.host}:${inst.address.port}/ws/scrcpy/dev-off-mode`,
    );
    await new Promise<void>((resolve, reject) => {
      ws2.once("open", () => resolve());
      ws2.once("error", reject);
    });
    const ws2Msgs: Array<Record<string, unknown>> = [];
    ws2.on("message", (data) => {
      try {
        ws2Msgs.push(JSON.parse(String(data)) as Record<string, unknown>);
      } catch {
        // ignore binary
      }
    });
    const closePromise2 = new Promise<number>((resolve) => {
      ws2.once("close", (code) => resolve(code));
    });
    await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scrcpy: { mode: "off" } }),
    });
    expect(await closePromise2).toBe(4003);
    expect(ws2Msgs.some((m) => m.type === "stream_error" && m.code === "policy_off")).toBe(true);
  });

  it("serializes concurrent restarts, protects in-flight startup from idle eviction, and skips long GOP bursts", async () => {
    let startCalls = 0;
    let resetCalls = 0;
    let clipboardCalls = 0;
    let onVideoCb: ((pkt: VideoPacket) => void) | undefined;
    let releaseFirstStart: (() => void) | undefined;

    const channel = new DeviceStreamChannel(
      "dev-race-gop",
      (deviceId, callbacks) => {
        onVideoCb = callbacks.onVideo;
        let running = false;
        return {
          deviceId,
          get running() {
            return running;
          },
          start: async () => {
            startCalls += 1;
            if (startCalls === 1) {
              await new Promise<void>((resolve) => {
                releaseFirstStart = resolve;
              });
            }
            running = true;
          },
          stop: async () => {
            running = false;
          },
          injectTouch: async () => {},
          injectScroll: async () => {},
          injectKeycode: async () => {},
          pressBack: async () => {},
          pressHome: async () => {},
          pressWakeup: async () => {},
          setDisplayPower: async () => {},
          resetVideo: async () => {
            resetCalls += 1;
          },
          setClipboard: async () => {
            clipboardCalls += 1;
            return BigInt(clipboardCalls);
          },
          getClipboard: async () => {},
        };
      },
      undefined,
      undefined,
      {
        getScrcpyConfig: () => ({
          mode: "on_demand",
          preconnectLeadSeconds: 180,
          releaseIdleSeconds: 600,
          policyIntervalSeconds: 2,
          idleReleaseDelaySeconds: 60,
          manualHoldTtlSeconds: 60,
          deviceLeaseCountsAsHold: true,
          maxSize: 960,
          maxFps: 24,
          videoBitRate: 2_000_000,
          iFrameInterval: 2,
          videoCodec: "h264",
          clipboardSync: false,
          turnScreenOffOnConnect: false,
          powerOffOnClose: false,
          autoUnlock: false,
          screenGuard: false,
          screenGuardInterval: 5,
          screenGuardHold: 30,
        }),
      },
    );

    // 1. In-flight startup must NOT be considered idle
    const firstStart = channel.ensureStarted();
    expect(channel.isIdle).toBe(false);
    releaseFirstStart?.();
    await firstStart;
    expect(channel.isRunning).toBe(true);

    // 2. Concurrent restarts serialize cleanly
    await Promise.all([channel.restart(), channel.restart()]);
    expect(startCalls).toBe(3);

    // 3. Long GOP (> 15 frames) does NOT burst-replay all frames to a new subscriber; requests fresh IDR instead
    onVideoCb?.({
      payload: Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x67]),
      pts: 0n,
      config: true,
      keyFrame: false,
      session: false,
      width: 960,
      height: 2133,
    });
    onVideoCb?.({
      payload: Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x65]),
      pts: 1n,
      config: false,
      keyFrame: true,
      session: false,
      width: 960,
      height: 2133,
    });
    for (let i = 0; i < 20; i++) {
      onVideoCb?.({
        payload: Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x41, i]),
        pts: BigInt(i + 2),
        config: false,
        keyFrame: false,
        session: false,
        width: 960,
        height: 2133,
      });
    }

    const sentBinaries: Uint8Array[] = [];
    const sentTexts: Array<Record<string, unknown>> = [];
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    const fakeWs = {
      readyState: 1,
      bufferedAmount: 0,
      on: (evt: string, fn: (...args: unknown[]) => void) => {
        const list = listeners.get(evt) ?? [];
        list.push(fn);
        listeners.set(evt, list);
      },
      send: (data: unknown, opts?: { binary?: boolean }) => {
        if (opts?.binary || data instanceof Uint8Array) {
          sentBinaries.push(data as Uint8Array);
        } else if (typeof data === "string") {
          sentTexts.push(JSON.parse(data) as Record<string, unknown>);
        }
      },
      ping: () => {},
      terminate: () => {},
      close: () => {},
    } as unknown as WebSocket;

    channel.addSubscriber(fakeWs, { supportsHevc: false });
    // Only the cached config frame is sent (not the 21-frame GOP burst), and resetVideo() is requested
    expect(sentBinaries).toHaveLength(1);
    expect(resetCalls).toBe(1);

    // 4. Even with clipboardSync=false, IME paste is allowed while regular clipboard sync returns notice
    const messageHandlers = listeners.get("message") ?? [];
    for (const h of messageHandlers) {
      h(JSON.stringify({ type: "clipboard:set", text: "blocked", paste: true }), false);
      h(
        JSON.stringify({ type: "clipboard:set", text: "ime-text", paste: true, source: "ime" }),
        false,
      );
    }
    await new Promise((r) => setTimeout(r, 20));
    expect(clipboardCalls).toBe(1);
    expect(
      sentTexts.some((m) => m.type === "control_notice" && m.code === "clipboard_sync_disabled"),
    ).toBe(true);
    expect(sentTexts.some((m) => m.type === "clipboard_sent" && m.source === "ime")).toBe(true);

    await channel.stop();
  });

  it("reports scrcpy channel diagnostics and includes scrcpy snapshot in /api/devices/:id/health", async () => {
    let onVideoCb: ((pkt: VideoPacket) => void) | undefined;
    const channel = new DeviceStreamChannel(
      "dev-diag-1",
      (deviceId, callbacks) => {
        onVideoCb = callbacks.onVideo;
        let running = false;
        return {
          deviceId,
          get running() {
            return running;
          },
          start: async () => {
            running = true;
          },
          stop: async () => {
            running = false;
          },
          injectTouch: async () => {},
          injectScroll: async () => {},
          injectKeycode: async () => {},
          pressBack: async () => {},
          pressHome: async () => {},
          pressWakeup: async () => {},
          setDisplayPower: async () => {},
          resetVideo: async () => {},
          setClipboard: async () => 1n,
          getClipboard: async () => {},
        };
      },
      undefined,
      undefined,
      {
        getScrcpyConfig: () => ({
          mode: "on_demand",
          preconnectLeadSeconds: 180,
          releaseIdleSeconds: 600,
          policyIntervalSeconds: 2,
          idleReleaseDelaySeconds: 60,
          manualHoldTtlSeconds: 60,
          deviceLeaseCountsAsHold: true,
          maxSize: 1080,
          maxFps: 30,
          videoBitRate: 3_000_000,
          iFrameInterval: 2,
          videoCodec: "h264",
          clipboardSync: true,
          turnScreenOffOnConnect: false,
          powerOffOnClose: false,
          autoUnlock: false,
          screenGuard: false,
          screenGuardInterval: 5,
          screenGuardHold: 30,
        }),
      },
    );

    await channel.ensureStarted();
    let terminated = false;
    const slowWs = {
      readyState: 1,
      bufferedAmount: 300 * 1024,
      on: () => {},
      send: () => {},
      ping: () => {},
      terminate: () => {
        terminated = true;
      },
      close: () => {},
    } as unknown as WebSocket;

    channel.addSubscriber(slowWs, { supportsHevc: false });
    onVideoCb?.({
      payload: Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x65]),
      pts: 1n,
      config: false,
      keyFrame: true,
      session: false,
      width: 1080,
      height: 2400,
    });
    onVideoCb?.({
      payload: Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x41]),
      pts: 2n,
      config: false,
      keyFrame: false,
      session: false,
      width: 1080,
      height: 2400,
    });

    const diag1 = channel.getDiagnostics();
    expect(diag1.running).toBe(true);
    expect(diag1.viewerCount).toBe(1);
    expect(diag1.gopFrames).toBe(2);
    expect(diag1.backpressureDrops).toBe(2);
    expect(diag1.wsBufferedBytes).toBe(300 * 1024);

    // Exceeding the 2MB hard cap evicts the stalled subscriber and increments evictedSlowClients
    (slowWs as unknown as { bufferedAmount: number }).bufferedAmount = 3 * 1024 * 1024;
    onVideoCb?.({
      payload: Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x41]),
      pts: 3n,
      config: false,
      keyFrame: false,
      session: false,
      width: 1080,
      height: 2400,
    });
    expect(terminated).toBe(true);
    expect(channel.getDiagnostics().evictedSlowClients).toBe(1);
    expect(channel.getDiagnostics().viewerCount).toBe(0);
    await channel.stop();

    // REST /api/devices/:id/health includes resolved scrcpy params, policy, and channel metrics
    const inst = await startControlPlane({
      dbPath: ":memory:",
      host: "127.0.0.1",
      port: 0,
      enableBackgroundSchedulers: false,
    });
    instances.push(inst);
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;
    await fetch(`${baseUrl}/api/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: "dev-health-scrcpy",
        name: "Health Phone",
        platform: "android",
        transportAddr: "127.0.0.1:5555",
        scrcpyOverride: {
          maxSize: 1280,
          maxFps: 60,
          videoBitRate: 6_000_000,
        },
      }),
    });

    const healthRes = await fetch(`${baseUrl}/api/devices/dev-health-scrcpy/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      scrcpy?: {
        params: {
          source: string;
          maxSize: number;
          maxFps: number;
          videoBitRate: number;
          iFrameInterval: number;
        };
        policy: { mode: string };
        channel: { viewerCount: number; gopFrames: number; backpressureDrops: number };
      };
    };
    expect(health.scrcpy?.params.source).toBe("override");
    expect(health.scrcpy?.params.maxSize).toBe(1280);
    expect(health.scrcpy?.params.maxFps).toBe(60);
    expect(health.scrcpy?.params.videoBitRate).toBe(6_000_000);
    expect(health.scrcpy?.params.iFrameInterval).toBe(2);
    expect(health.scrcpy?.policy.mode).toBe("on_demand");
    expect(health.scrcpy?.channel.viewerCount).toBe(0);
    expect(health.scrcpy?.channel.backpressureDrops).toBe(0);
  });

  it("allows burst reset_video requests for decoder_fallback while throttling regular reset_video", async () => {
    let resetCalls = 0;
    const channel = new DeviceStreamChannel("dev-fallback-reset", (deviceId) => {
      let running = false;
      return {
        deviceId,
        get running() {
          return running;
        },
        start: async () => {
          running = true;
        },
        stop: async () => {
          running = false;
        },
        injectTouch: async () => {},
        injectScroll: async () => {},
        injectKeycode: async () => {},
        pressBack: async () => {},
        pressHome: async () => {},
        pressWakeup: async () => {},
        setDisplayPower: async () => {},
        resetVideo: async () => {
          resetCalls += 1;
        },
        setClipboard: async () => 1n,
        getClipboard: async () => {},
      };
    });

    await channel.ensureStarted();
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    const fakeWs = {
      readyState: 1,
      bufferedAmount: 0,
      on: (evt: string, fn: (...args: unknown[]) => void) => {
        const list = listeners.get(evt) ?? [];
        list.push(fn);
        listeners.set(evt, list);
      },
      send: () => {},
      ping: () => {},
      terminate: () => {},
      close: () => {},
    } as unknown as WebSocket;

    channel.addSubscriber(fakeWs, { supportsHevc: false });
    const messageHandlers = listeners.get("message") ?? [];
    const sendCmd = async (payload: Record<string, unknown>) => {
      for (const h of messageHandlers) {
        h(JSON.stringify(payload), false);
      }
      await new Promise((r) => setTimeout(r, 10));
    };

    // Regular reset_video triggers once, then is throttled by the 8s cooldown
    resetCalls = 0;
    await sendCmd({ type: "reset_video" });
    await sendCmd({ type: "reset_video" });
    expect(resetCalls).toBe(1);

    // decoder_fallback resets use an independent 400ms short burst path
    await sendCmd({ type: "reset_video", reason: "decoder_fallback" });
    expect(resetCalls).toBe(2);
    await new Promise((r) => setTimeout(r, 420));
    await sendCmd({ type: "reset_video", reason: "decoder_fallback" });
    expect(resetCalls).toBe(3);

    await channel.stop();
  });

  it("maintains a GOP-aligned replay ring buffer and clears it on stop", async () => {
    const { decodeReplayClip, REPLAY_CLIP_FRAME_CONFIG, REPLAY_CLIP_FRAME_KEY } = await import(
      "@pilot/contracts"
    );
    let onVideoCb: ((packet: import("@pilot/contracts").VideoPacket) => void) | undefined;
    const channel = new DeviceStreamChannel("dev-replay-ring", (deviceId, callbacks) => {
      let running = false;
      onVideoCb = callbacks.onVideo;
      return {
        deviceId,
        get running() {
          return running;
        },
        start: async () => {
          running = true;
        },
        stop: async () => {
          running = false;
        },
        injectTouch: async () => {},
        injectScroll: async () => {},
        injectKeycode: async () => {},
        pressBack: async () => {},
        pressHome: async () => {},
        pressWakeup: async () => {},
        setDisplayPower: async () => {},
        resetVideo: async () => {},
        setClipboard: async () => 1n,
        getClipboard: async () => {},
      };
    });

    await channel.ensureStarted();
    expect(channel.exportRecentClip()).toBeNull();

    const sps = Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x20]);
    const key1 = Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x65, 0x01]);
    const delta1 = Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x41, 0x02]);

    onVideoCb?.({
      payload: sps,
      pts: 0n,
      config: true,
      keyFrame: false,
      session: false,
      width: 1080,
      height: 2400,
    });
    onVideoCb?.({
      payload: key1,
      pts: 1000n,
      config: false,
      keyFrame: true,
      session: false,
      width: 1080,
      height: 2400,
    });
    onVideoCb?.({
      payload: delta1,
      pts: 2000n,
      config: false,
      keyFrame: false,
      session: false,
      width: 1080,
      height: 2400,
    });

    const exported = channel.exportRecentClip();
    expect(exported).not.toBeNull();
    if (!exported) return;
    const decoded = decodeReplayClip(exported.bytes);
    expect(decoded).not.toBeNull();
    expect(decoded?.meta.width).toBe(1080);
    expect(decoded?.meta.height).toBe(2400);
    // Always starts with Config followed by KeyFrame
    expect(decoded?.frames[0]?.frameType).toBe(REPLAY_CLIP_FRAME_CONFIG);
    expect(decoded?.frames[1]?.frameType).toBe(REPLAY_CLIP_FRAME_KEY);
    expect(decoded?.frames).toHaveLength(3);

    await channel.stop();
    expect(channel.exportRecentClip()).toBeNull();
  });
});
