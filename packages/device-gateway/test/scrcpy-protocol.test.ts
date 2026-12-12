import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { VideoPacket } from "@pilot/contracts";
import { describe, expect, it } from "vitest";
import {
  ACTION_DOWN,
  ANDROID_KEYCODE_BACK,
  type AdbExecutor,
  CODEC_H264,
  DEVICE_MSG_ACK_CLIPBOARD,
  DEVICE_MSG_CLIPBOARD,
  DEVICE_MSG_UHID_OUTPUT,
  KEYCODE_ACTION_DOWN,
  SCRCPY_DEVICE_META_LEN,
  SCRCPY_DUMMY_BYTE_LEN,
  ScrcpyClient,
  ScrcpyDeviceMessageReader,
  ScrcpyStreamReader,
  encodeCodecId,
  encodeFrame,
  injectScrollMessage,
  injectTouchMessage,
  keycodeMessage,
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

    const clip = setClipboardMessage("你好scrcpy", 42n, { paste: true });
    const clipBuf = Buffer.from(clip);
    expect(clipBuf.readUInt8(0)).toBe(9);
    expect(clipBuf.readBigUInt64BE(1)).toBe(42n);
    expect(clipBuf.readUInt8(9)).toBe(1);
    expect(clipBuf.subarray(14).toString("utf8")).toBe("你好scrcpy");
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

  it("parses clipboard, ack, skips UHID output, and throws on unknown device messages", () => {
    const textBytes = Buffer.from("剪贴板内容", "utf8");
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
      { type: "clipboard", text: "剪贴板内容" },
      { type: "ack_clipboard", sequence: 99n },
    ]);

    expect(() => reader.feed(Uint8Array.from([250]))).toThrow("unknown device message type");
  });

  it("strips 1B dummy + 64B device_meta even when coalesced with codec, session_meta, and frames", async () => {
    const serverSockets: net.Socket[] = [];
    const controlReceived: Buffer[] = [];
    let forwardPort = 0;

    let resolveExited: ((code: number | null) => void) | undefined;
    let killCalls = 0;
    const tcpServer = net.createServer((sock) => {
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

  it("handles video socket TCP RST during control-channel handoff without uncaughtException", async () => {
    const serverSockets: net.Socket[] = [];
    let forwardPort = 0;
    let forwardPortRedirect = 0;
    let resolveExited: ((code: number | null) => void) | undefined;

    const tcpServer = net.createServer((sock) => {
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
});
