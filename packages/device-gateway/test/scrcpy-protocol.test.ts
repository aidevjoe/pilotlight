import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { VideoPacket } from "@pilot/contracts";
import { describe, expect, it } from "vitest";
import {
  ACTION_DOWN,
  type AdbExecutor,
  ANDROID_KEYCODE_BACK,
  CODEC_H264,
  DEVICE_MSG_ACK_CLIPBOARD,
  DEVICE_MSG_CLIPBOARD,
  DEVICE_MSG_UHID_OUTPUT,
  encodeCodecId,
  encodeFrame,
  injectScrollMessage,
  injectTouchMessage,
  KEYCODE_ACTION_DOWN,
  keycodeMessage,
  SCRCPY_DEVICE_META_LEN,
  SCRCPY_DUMMY_BYTE_LEN,
  ScrcpyClient,
  ScrcpyDeviceMessageReader,
  ScrcpyStreamReader,
  setClipboardMessage,
  setDisplayPowerMessage,
} from "../src/index.js";

describe("@pilot/device-gateway Scrcpy 5.0 protocol", () => {
  it("encodes control messages with exact binary layout", () => {
    const powerOff = setDisplayPowerMessage(false);
    expect(Array.from(powerOff)).toEqual([10, 0]);

    const touch = injectTouchMessage({
      action: ACTION_DOWN,
      x: 540,
      y: 1200,
      width: 1080,
      height: 2400,
      pointerId: 1n,
      pressure: 1.0,
    });
    expect(touch.byteLength).toBe(32);
    const touchBuf = Buffer.from(touch);
    expect(touchBuf.readUInt8(0)).toBe(2);
    expect(touchBuf.readInt32BE(10)).toBe(540);
    expect(touchBuf.readInt32BE(14)).toBe(1200);
    expect(touchBuf.readUInt16BE(18)).toBe(1080);
    expect(touchBuf.readUInt16BE(20)).toBe(2400);
    expect(touchBuf.readUInt16BE(22)).toBe(0xffff);

    const scroll = injectScrollMessage({
      x: 100,
      y: 200,
      width: 1080,
      height: 2400,
      hscroll: 0,
      vscroll: -16,
    });
    expect(scroll.byteLength).toBe(21);
    expect(Buffer.from(scroll).readInt16BE(15)).toBe(-0x8000);

    const key = keycodeMessage(KEYCODE_ACTION_DOWN, ANDROID_KEYCODE_BACK);
    expect(key.byteLength).toBe(14);
    expect(Buffer.from(key).readUInt32BE(2)).toBe(4);

    const clip = setClipboardMessage("\u4f60\u597dscrcpy", 42n, { paste: true });
    const clipBuf = Buffer.from(clip);
    expect(clipBuf.readUInt8(0)).toBe(9);
    expect(clipBuf.readBigUInt64BE(1)).toBe(42n);
    expect(clipBuf.readUInt8(9)).toBe(1);
    expect(clipBuf.subarray(14).toString("utf8")).toBe("\u4f60\u597dscrcpy");
  });

  it("parses codec header, session meta, and fragmented video packets byte-by-byte", () => {
    const sessionMeta = Buffer.allocUnsafe(12);
    sessionMeta.writeInt32BE(-0x80000000, 0);
    sessionMeta.writeUInt32BE(960, 4);
    sessionMeta.writeUInt32BE(2133, 8);

    const fullStream = Buffer.concat([
      encodeCodecId(CODEC_H264),
      sessionMeta,
      encodeFrame(Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67]), 0n, { config: true }),
      encodeFrame(Buffer.from([0xaa, 0xbb, 0xcc]), 12345n, { keyFrame: true }),
    ]);

    const reader = new ScrcpyStreamReader();
    const collected = [];
    for (let i = 0; i < fullStream.byteLength; i++) {
      collected.push(...reader.feed(fullStream.subarray(i, i + 1)));
    }

    expect(reader.codec).toBe(CODEC_H264);
    expect(reader.width).toBe(960);
    expect(reader.height).toBe(2133);
    expect(collected).toHaveLength(2);
    expect(collected[0]?.config).toBe(true);
    expect(collected[1]?.keyFrame).toBe(true);
    expect(collected[1]?.pts).toBe(12345n);
    expect(Array.from(collected[1]?.payload ?? [])).toEqual([0xaa, 0xbb, 0xcc]);
  });

  it("parses clipboard, ack, skips UHID output, and clears buffer after unknown device message", () => {
    const textBytes = Buffer.from("clipboard-utf8-\u2713", "utf8");
    const clipMsg = Buffer.allocUnsafe(5 + textBytes.byteLength);
    clipMsg.writeUInt8(DEVICE_MSG_CLIPBOARD, 0);
    clipMsg.writeUInt32BE(textBytes.byteLength, 1);
    textBytes.copy(clipMsg, 5);

    const ackMsg = Buffer.allocUnsafe(9);
    ackMsg.writeUInt8(DEVICE_MSG_ACK_CLIPBOARD, 0);
    ackMsg.writeBigUInt64BE(99n, 1);

    const uhidMsg = Buffer.allocUnsafe(7);
    uhidMsg.writeUInt8(DEVICE_MSG_UHID_OUTPUT, 0);
    uhidMsg.writeUInt16BE(1, 1);
    uhidMsg.writeUInt16BE(2, 3);
    uhidMsg.writeUInt16BE(0x1234, 5);

    const reader = new ScrcpyDeviceMessageReader();
    const msgs = reader.feed(Buffer.concat([uhidMsg, clipMsg, ackMsg]));
    expect(msgs).toEqual([
      { type: "clipboard", text: "clipboard-utf8-\u2713" },
      { type: "ack_clipboard", sequence: 99n },
    ]);

    expect(() => reader.feed(Uint8Array.from([250]))).toThrow("unknown device message type");
    // Buffer must be reset on error so subsequent valid frames parse cleanly
    expect(reader.feed(ackMsg)).toEqual([{ type: "ack_clipboard", sequence: 99n }]);
  });

  it("strips 1B dummy + 64B device_meta even when coalesced with codec, session_meta, and frames", async () => {
    const serverSockets: net.Socket[] = [];
    const controlReceived: Buffer[] = [];
    let forwardPort = 0;

    let resolveExited: ((code: number | null) => void) | undefined;
    let killCalls = 0;
    const tcpServer = net.createServer((sock) => {
      sock.on("error", () => {});
      serverSockets.push(sock);
      if (serverSockets.length === 1) {
        // 第1条连接是 video socket：将 dummy + device_meta + codec + session_meta + config + key + delta 合包发出
        const dummy = Buffer.from([0x00]);
        const deviceMeta = Buffer.alloc(SCRCPY_DEVICE_META_LEN, 0);
        Buffer.from("demo_phone_test").copy(deviceMeta);

        const sessionMeta = Buffer.allocUnsafe(12);
        sessionMeta.writeInt32BE(-0x80000000, 0);
        sessionMeta.writeUInt32BE(960, 4);
        sessionMeta.writeUInt32BE(2133, 8);

        const sps = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x20, 0xac]);
        const keyPayload = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x65, 0x88]);
        const deltaPayload = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x41, 0x9a]);

        const coalesced = Buffer.concat([
          dummy,
          deviceMeta,
          encodeCodecId(CODEC_H264),
          sessionMeta,
          encodeFrame(sps, 0n, { config: true }),
          encodeFrame(keyPayload, 1000n, { keyFrame: true }),
          encodeFrame(deltaPayload, 2000n, { keyFrame: false }),
        ]);
        expect(dummy.byteLength + deviceMeta.byteLength).toBe(
          SCRCPY_DUMMY_BYTE_LEN + SCRCPY_DEVICE_META_LEN,
        );
        sock.write(coalesced);
        sock.once("close", () => {
          // 模拟 scrcpy-server 在 socket 关闭后完成 power_off_on_close cleanup 并自行退出
          setTimeout(() => resolveExited?.(0), 20);
        });
      } else {
        // 第2条连接是 control socket
        sock.on("data", (chunk) => {
          controlReceived.push(Buffer.from(chunk));
        });
      }
    });

    await new Promise<void>((resolve) => tcpServer.listen(0, "127.0.0.1", resolve));
    const addr = tcpServer.address();
    forwardPort = typeof addr === "object" && addr ? addr.port : 0;

    const mockExecutor: AdbExecutor = {
      run: async (args) => {
        if (args.includes("forward") && args.some((a) => a.startsWith("tcp:"))) {
          const tcpArg = args.find((a) => a.startsWith("tcp:"));
          const allocated = Number(tcpArg?.slice(4) ?? 0);
          // 将客户端连接的 forwardPort 重定向到我们刚启动的 loopback TCP server
          forwardPortRedirect = allocated;
        }
        return { exitCode: 0, stdout: "", stderr: "", combined: "" };
      },
      spawn: () => ({
        stdout: (async function* () {
          yield "[server] INFO: Device: demo_phone\n";
        })(),
        exited: new Promise<number | null>((resolve) => {
          resolveExited = resolve;
        }),
        kill: async () => {
          killCalls += 1;
        },
      }),
    };

    // 使用轻量级本地代理，让 ScrcpyClient 请求的任意随机端口直接转发到 tcpServer
    let forwardPortRedirect = 0;
    const client = new ScrcpyClient(
      {
        deviceId: "android:test-loopback",
        transportAddr: "127.0.0.1:5555",
        serverPath: "/dev/null",
        connectTimeoutMs: 3_000,
        audio: false,
      },
      {},
      mockExecutor,
    );

    // 构造一个带真实 forward 端口映射的 mockExecutor（通过提前创建 server 监听端口并截获 allocateFreePort 结果不便，直接用 Proxy 监听该端口）
    const origConnect = net.createConnection;
    const connectSpy = (options: net.NetConnectOpts | string, ...rest: unknown[]) => {
      if (
        typeof options === "object" &&
        "port" in options &&
        options.port === forwardPortRedirect
      ) {
        return origConnect({ ...options, port: forwardPort }, ...(rest as []));
      }
      return origConnect(options as net.NetConnectOpts, ...(rest as []));
    };

    const origCreateConnection = net.createConnection;
    (net as { createConnection: typeof net.createConnection }).createConnection =
      connectSpy as typeof net.createConnection;

    const packets: VideoPacket[] = [];
    let firstFrameFired = false;
    const errors: Error[] = [];

    const testedClient = new ScrcpyClient(
      {
        deviceId: "android:test-loopback",
        transportAddr: "127.0.0.1:5555",
        serverPath: "/dev/null",
        connectTimeoutMs: 3_000,
        audio: false,
      },
      {
        onVideo: (pkt) => packets.push(pkt),
        onFirstFrame: () => {
          firstFrameFired = true;
        },
        onError: (err) => errors.push(err),
      },
      mockExecutor,
    );

    try {
      void client;
      await testedClient.start();
      await new Promise((r) => setTimeout(r, 40));
      await testedClient.resetVideo();
      await new Promise((r) => setTimeout(r, 30));

      expect(errors).toEqual([]);
      expect(firstFrameFired).toBe(true);
      expect(packets).toHaveLength(3);
      expect(packets[0]?.config).toBe(true);
      expect(packets[0]?.width).toBe(960);
      expect(packets[0]?.height).toBe(2133);
      expect(packets[1]?.keyFrame).toBe(true);
      expect(packets[2]?.keyFrame).toBe(false);
      expect(Buffer.concat(controlReceived).readUInt8(0)).toBe(17);
    } finally {
      (net as { createConnection: typeof net.createConnection }).createConnection =
        origCreateConnection;
      await testedClient.stop();
      expect(killCalls).toBe(0);
      for (const s of serverSockets) {
        s.destroy();
      }
      await new Promise<void>((resolve) => tcpServer.close(() => resolve()));
    }
  });

  it("attempts adb connect for wireless targets before pushing scrcpy-server and reports clear error when offline", async () => {
    const calls: string[][] = [];
    const mockExecutor: AdbExecutor = {
      run: async (args) => {
        calls.push(args);
        if (args.includes("get-state")) {
          return {
            exitCode: 1,
            stdout: "",
            stderr: "error: device '192.168.1.100:5555' not found",
            combined: "error: device '192.168.1.100:5555' not found",
          };
        }
        if (args[0] === "connect") {
          return {
            exitCode: 0,
            stdout: "failed to connect to 192.168.1.100:5555",
            stderr: "",
            combined: "failed to connect to 192.168.1.100:5555",
          };
        }
        return { exitCode: 0, stdout: "", stderr: "", combined: "" };
      },
      spawn: () => {
        throw new Error("should not spawn when device is offline");
      },
    };

    const client = new ScrcpyClient(
      {
        deviceId: "android:192.168.1.100_5555",
        transportAddr: "192.168.1.100:5555",
        serverPath: "/dev/null",
        connectTimeoutMs: 1_000,
      },
      {},
      mockExecutor,
    );

    await expect(client.start()).rejects.toThrow(/Device 192\.168\.1\.100:5555 is not connected/);
    expect(calls.some((c) => c[0] === "connect" && c[1] === "192.168.1.100:5555")).toBe(true);
    expect(calls.some((c) => c.includes("push"))).toBe(false);
  });

  it("disconnects stale wireless offline entries before reconnecting and tolerates brief TLS handshake offline", async () => {
    const calls: string[][] = [];
    let disconnected = false;
    let stateChecksAfterConnect = 0;
    const mockExecutor: AdbExecutor = {
      run: async (args) => {
        calls.push(args);
        if (args[0] === "disconnect") {
          disconnected = true;
          return {
            exitCode: 0,
            stdout: "disconnected 192.168.1.100:33879",
            stderr: "",
            combined: "",
          };
        }
        if (args[0] === "connect") {
          return {
            exitCode: 0,
            stdout: "connected to 192.168.1.100:33879",
            stderr: "",
            combined: "connected to 192.168.1.100:33879",
          };
        }
        if (args.includes("get-state")) {
          if (!disconnected) {
            return {
              exitCode: 1,
              stdout: "",
              stderr: "error: device offline",
              combined: "error: device offline",
            };
          }
          stateChecksAfterConnect += 1;
          // First check after reconnect still shows transient offline during TLS auth, second check succeeds
          if (stateChecksAfterConnect === 1) {
            return {
              exitCode: 1,
              stdout: "",
              stderr: "error: device offline",
              combined: "error: device offline",
            };
          }
          return { exitCode: 0, stdout: "device\n", stderr: "", combined: "device" };
        }
        if (args.includes("forward") && args.includes("--list")) {
          throw new Error("stop-after-connected");
        }
        return { exitCode: 0, stdout: "", stderr: "", combined: "" };
      },
      spawn: () => {
        throw new Error("should not reach spawn in this test");
      },
    };

    const client = new ScrcpyClient(
      {
        deviceId: "android:stale-offline",
        transportAddr: "192.168.1.100:33879",
        serverPath: "/dev/null",
        connectTimeoutMs: 1_000,
      },
      {},
      mockExecutor,
    );

    await expect(client.start()).rejects.toThrow("stop-after-connected");
    const disconnectIdx = calls.findIndex(
      (c) => c[0] === "disconnect" && c[1] === "192.168.1.100:33879",
    );
    const connectIdx = calls.findIndex((c) => c[0] === "connect" && c[1] === "192.168.1.100:33879");
    expect(disconnectIdx).toBeGreaterThan(-1);
    expect(connectIdx).toBeGreaterThan(disconnectIdx);
    expect(stateChecksAfterConnect).toBe(2);
  });

  it("handles video socket TCP RST during control-channel handoff without uncaughtException", async () => {
    const serverSockets: net.Socket[] = [];
    let forwardPort = 0;
    let forwardPortRedirect = 0;
    let resolveExited: ((code: number | null) => void) | undefined;

    const tcpServer = net.createServer((sock) => {
      sock.on("error", () => {});
      serverSockets.push(sock);
      if (serverSockets.length === 1) {
        // Send dummy byte so acceptVideo resolves, then reset the video socket while control connects
        sock.write(Buffer.from([0x00]));
        setTimeout(() => {
          sock.resetAndDestroy();
        }, 15);
      } else {
        // Delay control socket slightly so the video socket RST lands during the handoff window
        sock.on("error", () => {});
      }
    });

    await new Promise<void>((resolve) => tcpServer.listen(0, "127.0.0.1", resolve));
    const addr = tcpServer.address();
    forwardPort = typeof addr === "object" && addr ? addr.port : 0;

    const origCreateConnection = net.createConnection;
    let controlAttempts = 0;
    const connectSpy = (options: net.NetConnectOpts | string, ...rest: unknown[]) => {
      if (
        typeof options === "object" &&
        "port" in options &&
        options.port === forwardPortRedirect
      ) {
        controlAttempts += 1;
        if (controlAttempts === 2) {
          // Wait briefly before connecting control socket so videoSock RST arrives mid-handoff
          const sock = new net.Socket();
          setTimeout(() => {
            sock.connect({ host: "127.0.0.1", port: forwardPort });
          }, 50);
          return sock;
        }
        return origCreateConnection({ ...options, port: forwardPort }, ...(rest as []));
      }
      return origCreateConnection(options as net.NetConnectOpts, ...(rest as []));
    };
    (net as { createConnection: typeof net.createConnection }).createConnection =
      connectSpy as typeof net.createConnection;

    const uncaught: Error[] = [];
    const onUncaught = (err: Error) => uncaught.push(err);
    process.on("uncaughtException", onUncaught);

    const mockExecutor: AdbExecutor = {
      run: async (args) => {
        if (args.includes("forward") && args.some((a) => a.startsWith("tcp:"))) {
          const tcpArg = args.find((a) => a.startsWith("tcp:"));
          forwardPortRedirect = Number(tcpArg?.slice(4) ?? 0);
        }
        return { exitCode: 0, stdout: "", stderr: "", combined: "" };
      },
      spawn: () => ({
        stdout: (async function* () {})(),
        exited: new Promise<number | null>((resolve) => {
          resolveExited = resolve;
        }),
        kill: async () => {
          resolveExited?.(0);
        },
      }),
    };

    const client = new ScrcpyClient(
      {
        deviceId: "android:test-handoff-rst",
        transportAddr: "127.0.0.1:5555",
        serverPath: "/dev/null",
        connectTimeoutMs: 2_000,
        audio: false,
      },
      {},
      mockExecutor,
    );

    try {
      await expect(client.start()).rejects.toThrow();
      expect(uncaught).toEqual([]);
    } finally {
      process.off("uncaughtException", onUncaught);
      (net as { createConnection: typeof net.createConnection }).createConnection =
        origCreateConnection;
      await client.stop();
      for (const s of serverSockets) {
        s.destroy();
      }
      await new Promise<void>((resolve) => tcpServer.close(() => resolve()));
    }
  });

  it("re-probes device and re-pushes scrcpy-server after cleanup removes remote jar", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "scrcpy-reprobe-"));
    const localJar = path.join(tmpDir, "scrcpy-server");
    const payload = Buffer.from("fake-scrcpy-server-binary");
    writeFileSync(localJar, payload);
    const localMd5 = createHash("md5").update(payload).digest("hex");

    let remoteExists = true;
    let pushCalls = 0;
    let probeCalls = 0;
    let forwardPort = 0;
    let forwardPortRedirect = 0;
    const serverSockets: net.Socket[] = [];
    let connCount = 0;

    let resolveExited: ((code: number | null) => void) | undefined;
    const tcpServer = net.createServer((sock) => {
      sock.on("error", () => {});
      serverSockets.push(sock);
      connCount += 1;
      if (connCount % 2 === 1) {
        const dummy = Buffer.from([0x00]);
        const deviceMeta = Buffer.alloc(SCRCPY_DEVICE_META_LEN, 0);
        const sessionMeta = Buffer.allocUnsafe(12);
        sessionMeta.writeInt32BE(-0x80000000, 0);
        sessionMeta.writeUInt32BE(960, 4);
        sessionMeta.writeUInt32BE(2133, 8);
        sock.write(Buffer.concat([dummy, deviceMeta, encodeCodecId(CODEC_H264), sessionMeta]));
        sock.once("close", () => {
          setTimeout(() => resolveExited?.(0), 10);
        });
      }
    });

    await new Promise<void>((resolve) => tcpServer.listen(0, "127.0.0.1", resolve));
    const addr = tcpServer.address();
    forwardPort = typeof addr === "object" && addr ? addr.port : 0;

    const origCreateConnection = net.createConnection;
    (net as { createConnection: typeof net.createConnection }).createConnection = ((
      options: net.NetConnectOpts | string,
      ...rest: unknown[]
    ) => {
      if (
        typeof options === "object" &&
        "port" in options &&
        options.port === forwardPortRedirect
      ) {
        return origCreateConnection({ ...options, port: forwardPort }, ...(rest as []));
      }
      return origCreateConnection(options as net.NetConnectOpts, ...(rest as []));
    }) as typeof net.createConnection;

    const mockExecutor: AdbExecutor = {
      run: async (args) => {
        if (args.includes("forward") && args.some((a) => a.startsWith("tcp:"))) {
          const tcpArg = args.find((a) => a.startsWith("tcp:"));
          forwardPortRedirect = Number(tcpArg?.slice(4) ?? 0);
        } else if (args.includes("shell") && args.some((a) => a.includes("SIZE:"))) {
          probeCalls += 1;
          return {
            exitCode: 0,
            stdout: remoteExists ? `SIZE:${payload.byteLength}\nMD5:${localMd5}\n` : "SIZE:-1\n",
            stderr: "",
            combined: "",
          };
        } else if (args.includes("push")) {
          pushCalls += 1;
          remoteExists = true;
        }
        return { exitCode: 0, stdout: "", stderr: "", combined: "" };
      },
      spawn: () => ({
        stdout: (async function* () {})(),
        exited: new Promise<number | null>((resolve) => {
          resolveExited = resolve;
        }),
        kill: async () => {
          resolveExited?.(0);
        },
      }),
    };

    const client1 = new ScrcpyClient(
      {
        deviceId: "android:test-reprobe",
        transportAddr: "127.0.0.1:5555",
        serverPath: localJar,
        connectTimeoutMs: 2_000,
        audio: false,
      },
      {},
      mockExecutor,
    );
    const client2 = new ScrcpyClient(
      {
        deviceId: "android:test-reprobe",
        transportAddr: "127.0.0.1:5555",
        serverPath: localJar,
        connectTimeoutMs: 2_000,
        audio: false,
      },
      {},
      mockExecutor,
    );

    try {
      await client1.start();
      expect(probeCalls).toBe(1);
      expect(pushCalls).toBe(0);
      await client1.stop();

      // 模拟上一会话 cleanup=true 删除了设备端 scrcpy-server.jar
      remoteExists = false;

      await client2.start();
      expect(probeCalls).toBe(2);
      expect(pushCalls).toBe(1);
    } finally {
      (net as { createConnection: typeof net.createConnection }).createConnection =
        origCreateConnection;
      await client1.stop();
      await client2.stop();
      for (const s of serverSockets) {
        s.destroy();
      }
      await new Promise<void>((resolve) => tcpServer.close(() => resolve()));
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("recovers from immediate exit code 134 by pushing scrcpy-server and retrying once", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "scrcpy-retry134-"));
    const localJar = path.join(tmpDir, "scrcpy-server");
    const payload = Buffer.from("fake-scrcpy-server-binary-v2");
    writeFileSync(localJar, payload);
    const localMd5 = createHash("md5").update(payload).digest("hex");

    let pushCalls = 0;
    let spawnCalls = 0;
    let forwardPort = 0;
    let forwardPortRedirect = 0;
    const serverSockets: net.Socket[] = [];

    let resolveSecondExited: ((code: number | null) => void) | undefined;
    const tcpServer = net.createServer((sock) => {
      sock.on("error", () => {});
      serverSockets.push(sock);
      if (spawnCalls === 1) {
        // 首次启动时设备端进程已因 134 崩溃，关闭连接以触发 acceptVideo 检查 procExitedCode
        sock.destroy();
        return;
      }
      if (serverSockets.filter((s) => !s.destroyed).length === 1) {
        const dummy = Buffer.from([0x00]);
        const deviceMeta = Buffer.alloc(SCRCPY_DEVICE_META_LEN, 0);
        const sessionMeta = Buffer.allocUnsafe(12);
        sessionMeta.writeInt32BE(-0x80000000, 0);
        sessionMeta.writeUInt32BE(960, 4);
        sessionMeta.writeUInt32BE(2133, 8);
        sock.write(Buffer.concat([dummy, deviceMeta, encodeCodecId(CODEC_H264), sessionMeta]));
        sock.once("close", () => {
          setTimeout(() => resolveSecondExited?.(0), 10);
        });
      }
    });

    await new Promise<void>((resolve) => tcpServer.listen(0, "127.0.0.1", resolve));
    const addr = tcpServer.address();
    forwardPort = typeof addr === "object" && addr ? addr.port : 0;

    const origCreateConnection = net.createConnection;
    (net as { createConnection: typeof net.createConnection }).createConnection = ((
      options: net.NetConnectOpts | string,
      ...rest: unknown[]
    ) => {
      if (
        typeof options === "object" &&
        "port" in options &&
        options.port === forwardPortRedirect
      ) {
        return origCreateConnection({ ...options, port: forwardPort }, ...(rest as []));
      }
      return origCreateConnection(options as net.NetConnectOpts, ...(rest as []));
    }) as typeof net.createConnection;

    const mockExecutor: AdbExecutor = {
      run: async (args) => {
        if (args.includes("forward") && args.some((a) => a.startsWith("tcp:"))) {
          const tcpArg = args.find((a) => a.startsWith("tcp:"));
          forwardPortRedirect = Number(tcpArg?.slice(4) ?? 0);
        } else if (args.includes("shell") && args.some((a) => a.includes("SIZE:"))) {
          // 模拟探测瞬间文件尚在，但在 app_process 启动前被旧进程 unlink
          return {
            exitCode: 0,
            stdout: `SIZE:${payload.byteLength}\nMD5:${localMd5}\n`,
            stderr: "",
            combined: "",
          };
        } else if (args.includes("push")) {
          pushCalls += 1;
        }
        return { exitCode: 0, stdout: "", stderr: "", combined: "" };
      },
      spawn: () => {
        spawnCalls += 1;
        const attempt = spawnCalls;
        if (attempt === 1) {
          return {
            stdout: (async function* () {
              yield "Aborted\n";
            })(),
            exited: Promise.resolve(134),
            kill: async () => {},
          };
        }
        return {
          stdout: (async function* () {})(),
          exited: new Promise<number | null>((resolve) => {
            resolveSecondExited = resolve;
          }),
          kill: async () => {
            resolveSecondExited?.(0);
          },
        };
      },
    };

    const client = new ScrcpyClient(
      {
        deviceId: "android:test-retry134",
        transportAddr: "127.0.0.1:5555",
        serverPath: localJar,
        connectTimeoutMs: 2_000,
        audio: false,
      },
      {},
      mockExecutor,
    );

    try {
      await client.start();
      expect(spawnCalls).toBe(2);
      expect(pushCalls).toBe(1);
    } finally {
      (net as { createConnection: typeof net.createConnection }).createConnection =
        origCreateConnection;
      await client.stop();
      for (const s of serverSockets) {
        s.destroy();
      }
      await new Promise<void>((resolve) => tcpServer.close(() => resolve()));
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("rejects invalid session dimensions and non-finite touch/scroll coordinates", () => {
    const badMeta = Buffer.allocUnsafe(12);
    badMeta.writeInt32BE(-0x80000000, 0);
    badMeta.writeUInt32BE(99_999, 4);
    badMeta.writeUInt32BE(2400, 8);
    const reader = new ScrcpyStreamReader();
    expect(() => reader.feed(Buffer.concat([encodeCodecId(CODEC_H264), badMeta]))).toThrow(
      "invalid session video dimensions",
    );

    expect(() =>
      injectTouchMessage({ action: ACTION_DOWN, x: Number.NaN, y: 100, width: 1080, height: 2400 }),
    ).toThrow("finite numbers");
    expect(() =>
      injectScrollMessage({
        x: 10,
        y: 20,
        width: 1080,
        height: 2400,
        hscroll: Number.POSITIVE_INFINITY,
        vscroll: 0,
      }),
    ).toThrow("finite numbers");
  });

  it("aborts cleanly without spawning orphan server when stop() races with start()", async () => {
    let releasePush: (() => void) | undefined;
    let spawnCalls = 0;
    let removedForwards = 0;

    const mockExecutor: AdbExecutor = {
      run: async (args) => {
        if (args.includes("push")) {
          await new Promise<void>((resolve) => {
            releasePush = resolve;
          });
        } else if (args.includes("forward") && args.includes("--remove")) {
          removedForwards += 1;
        }
        return { exitCode: 0, stdout: "SIZE:-1\n", stderr: "", combined: "" };
      },
      spawn: () => {
        spawnCalls += 1;
        return {
          stdout: (async function* () {})(),
          exited: Promise.resolve(0),
          kill: async () => {},
        };
      },
    };

    const client = new ScrcpyClient(
      {
        deviceId: "android:test-stop-race",
        transportAddr: "127.0.0.1:5555",
        serverPath: "/dev/null",
        connectTimeoutMs: 2_000,
      },
      {},
      mockExecutor,
    );

    const startPromise = client.start();
    // Wait until start() pauses inside pushServerBinary()
    const deadline = Date.now() + 2_000;
    while (!releasePush && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(releasePush).toBeDefined();

    await client.stop();
    releasePush?.();

    await expect(startPromise).rejects.toThrow("stopped during startup");
    expect(spawnCalls).toBe(0);
    expect(removedForwards).toBe(0);
  });

  it("fails fast in connectTunnel when scrcpy-server exits before control channel connects", async () => {
    let forwardPort = 0;
    let forwardPortRedirect = 0;
    let resolveExited: ((code: number | null) => void) | undefined;
    const serverSockets: net.Socket[] = [];

    const tcpServer = net.createServer((sock) => {
      sock.on("error", () => {});
      serverSockets.push(sock);
      if (serverSockets.length === 1) {
        sock.write(Buffer.from([0x00]));
        // Simulate server crashing right after video dummy byte
        setTimeout(() => resolveExited?.(1), 15);
      } else {
        sock.destroy();
      }
    });

    await new Promise<void>((resolve) => tcpServer.listen(0, "127.0.0.1", resolve));
    const addr = tcpServer.address();
    forwardPort = typeof addr === "object" && addr ? addr.port : 0;

    const origCreateConnection = net.createConnection;
    let connAttempt = 0;
    (net as { createConnection: typeof net.createConnection }).createConnection = ((
      options: net.NetConnectOpts | string,
      ...rest: unknown[]
    ) => {
      if (
        typeof options === "object" &&
        "port" in options &&
        options.port === forwardPortRedirect
      ) {
        connAttempt += 1;
        if (connAttempt >= 2) {
          // Force control connect failure so loop checks procExitedCode immediately
          const badSock = origCreateConnection({ host: "127.0.0.1", port: 1 });
          return badSock;
        }
        return origCreateConnection({ ...options, port: forwardPort }, ...(rest as []));
      }
      return origCreateConnection(options as net.NetConnectOpts, ...(rest as []));
    }) as typeof net.createConnection;

    const mockExecutor: AdbExecutor = {
      run: async (args) => {
        if (args.includes("forward") && args.some((a) => a.startsWith("tcp:"))) {
          const tcpArg = args.find((a) => a.startsWith("tcp:"));
          forwardPortRedirect = Number(tcpArg?.slice(4) ?? 0);
        }
        return { exitCode: 0, stdout: "", stderr: "", combined: "" };
      },
      spawn: () => ({
        stdout: (async function* () {
          yield "MediaCodec encoder init failed\n";
        })(),
        exited: new Promise<number | null>((resolve) => {
          resolveExited = resolve;
        }),
        kill: async () => {
          resolveExited?.(1);
        },
      }),
    };

    const client = new ScrcpyClient(
      {
        deviceId: "android:test-fast-fail",
        transportAddr: "127.0.0.1:5555",
        serverPath: "/dev/null",
        connectTimeoutMs: 10_000,
        audio: false,
      },
      {},
      mockExecutor,
    );

    const startedAt = Date.now();
    try {
      await expect(client.start()).rejects.toThrow(/exited before control channel connected \(1\)/);
      expect(Date.now() - startedAt).toBeLessThan(2_000);
    } finally {
      (net as { createConnection: typeof net.createConnection }).createConnection =
        origCreateConnection;
      await client.stop();
      for (const s of serverSockets) {
        s.destroy();
      }
      await new Promise<void>((resolve) => tcpServer.close(() => resolve()));
    }
  });

  it("parses Scrcpy Opus audio stream packets and handles disabled audio sentinel cleanly", async () => {
    const { CODEC_OPUS, FLAG_CONFIG, ScrcpyAudioStreamReader } = await import(
      "../src/scrcpy/protocol.js"
    );

    // 1. Disabled sentinel (codec = 0) marks reader disabled without throwing
    const disabledReader = new ScrcpyAudioStreamReader();
    const zeroHdr = Buffer.alloc(4);
    zeroHdr.writeUInt32BE(0, 0);
    expect(disabledReader.feed(zeroHdr)).toEqual([]);
    expect(disabledReader.disabled).toBe(true);

    // 2. Valid Opus stream: 4B codec + config packet + audio data packet
    const reader = new ScrcpyAudioStreamReader();
    const codecHdr = Buffer.alloc(4);
    codecHdr.writeUInt32BE(CODEC_OPUS, 0);

    const cfgPayload = Buffer.from(
      "OpusHead\x01\x02\x00\x00\x80\xbb\x00\x00\x00\x00\x00",
      "latin1",
    );
    const cfgHdr = Buffer.alloc(12);
    cfgHdr.writeBigUInt64BE(FLAG_CONFIG, 0);
    cfgHdr.writeUInt32BE(cfgPayload.byteLength, 8);

    const audioPayload = Buffer.from([0xfc, 0x01, 0x02, 0x03]);
    const audioHdr = Buffer.alloc(12);
    audioHdr.writeBigUInt64BE(20_000n, 0);
    audioHdr.writeUInt32BE(audioPayload.byteLength, 8);

    const stream = Buffer.concat([codecHdr, cfgHdr, cfgPayload, audioHdr, audioPayload]);
    // Feed in fragmented chunks to verify reassembly
    const p1 = reader.feed(stream.subarray(0, 10));
    const p2 = reader.feed(stream.subarray(10));
    const packets = [...p1, ...p2];

    expect(reader.disabled).toBe(false);
    expect(reader.codec).toBe(CODEC_OPUS);
    expect(packets).toHaveLength(2);
    expect(packets[0]?.config).toBe(true);
    expect(packets[0]?.framed?.[0]).toBe(3);
    expect(packets[1]?.config).toBe(false);
    expect(packets[1]?.framed?.[0]).toBe(4);
    expect(packets[1]?.pts).toBe(20_000n);
  });
});
