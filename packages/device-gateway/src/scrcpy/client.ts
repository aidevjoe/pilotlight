import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import type {
  AudioPacket,
  DeviceMessage,
  ScrcpyClientContract,
  ScrcpyConfig,
  VideoPacket,
} from "@pilot/contracts";
import { AsyncMutex, allocateFreePort, type U2SpawnedProcess } from "@pilot/u2-client";
import { AdbCliRunner, type AdbExecutor } from "../adb/adb-client.js";
import { resolveDefaultAssetsDir } from "../assets.js";
import {
  ACTION_DOWN,
  ACTION_MOVE,
  ACTION_UP,
  ANDROID_KEYCODE_APP_SWITCH,
  ANDROID_KEYCODE_BACK,
  ANDROID_KEYCODE_HOME,
  ANDROID_KEYCODE_VOLUME_DOWN,
  ANDROID_KEYCODE_VOLUME_UP,
  ANDROID_KEYCODE_WAKEUP,
  CODEC_OPUS,
  COPY_KEY_NONE,
  collapsePanelsMessage,
  expandNotificationPanelMessage,
  getClipboardMessage,
  injectScrollMessage,
  injectTouchMessage,
  KEYCODE_ACTION_DOWN,
  KEYCODE_ACTION_UP,
  keycodeMessage,
  resetVideoMessage,
  rotateDeviceMessage,
  ScrcpyAudioStreamReader,
  ScrcpyDeviceMessageReader,
  ScrcpyStreamReader,
  setClipboardMessage,
  setDisplayPowerMessage,
} from "./protocol.js";

const DEVICE_SERVER_PATH = "/data/local/tmp/scrcpy-server.jar";
const SOCKET_PREFIX = "scrcpy_";
// scrcpy tunnel_forward=true 视频通道前导：1 字节 dummy + 64 字节固定长度 device_meta（设备名与补零）
export const SCRCPY_DUMMY_BYTE_LEN = 1;
export const SCRCPY_DEVICE_META_LEN = 64;
export const SCRCPY_STREAM_PREFIX_LEN = SCRCPY_DUMMY_BYTE_LEN + SCRCPY_DEVICE_META_LEN;
const MAX_SERVER_LOG_LINES = 16;

// 进程内缓存本地 scrcpy-server 的 MD5，避免重复读盘哈希；设备端是否存在每次启动都通过单条 adb shell 实时探测
const localServerMd5Cache = new Map<string, string>();

export class ScrcpyStreamPrefixStripper {
  private remaining = SCRCPY_STREAM_PREFIX_LEN;

  strip(chunk: Uint8Array): Uint8Array {
    if (this.remaining <= 0 || chunk.byteLength === 0) {
      return chunk;
    }
    if (chunk.byteLength <= this.remaining) {
      this.remaining -= chunk.byteLength;
      return chunk.subarray(chunk.byteLength);
    }
    const skip = this.remaining;
    this.remaining = 0;
    return chunk.subarray(skip);
  }
}

async function md5File(filePath: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const hash = createHash("md5");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

async function getLocalServerMd5(filePath: string, size: number, mtimeMs: number): Promise<string> {
  const key = `${filePath}::${size}:${Math.trunc(mtimeMs)}`;
  const cached = localServerMd5Cache.get(key);
  if (cached) {
    return cached;
  }
  const hash = await md5File(filePath);
  localServerMd5Cache.set(key, hash);
  return hash;
}

async function isPortLive(port: number): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const sock = net.createConnection({ host: "127.0.0.1", port });
    const timer = setTimeout(() => {
      sock.destroy();
      resolve(false);
    }, 200);
    sock.once("connect", () => {
      clearTimeout(timer);
      sock.destroy();
      resolve(true);
    });
    sock.once("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

export interface ScrcpyClientCallbacks {
  onVideo?: (packet: VideoPacket) => void;
  onAudio?: (packet: AudioPacket) => void;
  onAudioState?: (available: boolean, codec?: "opus") => void;
  onFirstFrame?: () => void;
  onError?: (error: Error) => void;
  onDeviceMessage?: (message: DeviceMessage) => void;
}

export class ScrcpyClient implements ScrcpyClientContract {
  readonly deviceId: string;
  readonly config: ScrcpyConfig;
  private readonly callbacks: ScrcpyClientCallbacks;
  private readonly executor: AdbExecutor;
  private readonly serverPath: string;
  private readonly controlMutex = new AsyncMutex();

  private proc?: U2SpawnedProcess;
  private procExitedCode?: number | null;
  private recentServerLogs: string[] = [];
  private videoSock?: net.Socket;
  private audioSock?: net.Socket;
  private controlSock?: net.Socket;
  private readonly handoffErrorGuards = new WeakMap<
    net.Socket,
    { listener: (err: Error) => void; error?: Error }
  >();
  private forwardPort?: number;
  private sequence = 0n;
  private firstFrameSent = false;
  private stopped = false;
  private screenWidth = 1080;
  private screenHeight = 2400;

  constructor(
    config: Partial<ScrcpyConfig> & Pick<ScrcpyConfig, "deviceId" | "transportAddr">,
    callbacks: ScrcpyClientCallbacks = {},
    executor?: AdbExecutor,
  ) {
    this.deviceId = config.deviceId;
    this.serverPath = config.serverPath ?? path.join(resolveDefaultAssetsDir(), "scrcpy-server");
    this.config = {
      deviceId: config.deviceId,
      transportAddr: config.transportAddr,
      serverPath: this.serverPath,
      adbPath: config.adbPath,
      version: config.version ?? "5.0.1",
      maxSize: config.maxSize ?? 1080,
      maxFps: config.maxFps ?? 60,
      videoBitRate: config.videoBitRate ?? 4_000_000,
      iFrameInterval: config.iFrameInterval ?? 2,
      videoCodec: config.videoCodec ?? "h264",
      audio: config.audio ?? true,
      audioBitRate: config.audioBitRate ?? 128_000,
      newDisplay: config.newDisplay,
      stayAwake: config.stayAwake ?? true,
      powerOffOnClose: config.powerOffOnClose ?? true,
      cleanup: config.cleanup ?? true,
      powerOn: config.powerOn ?? true,
      connectTimeoutMs: config.connectTimeoutMs ?? 15_000,
    };
    this.callbacks = callbacks;
    this.executor = executor ?? new AdbCliRunner(config.adbPath);
  }

  get running(): boolean {
    return !this.stopped && this.proc !== undefined && this.videoSock !== undefined;
  }

  private adbArgs(...args: string[]): string[] {
    return this.config.transportAddr ? ["-s", this.config.transportAddr, ...args] : args;
  }

  private async probeDeviceState(): Promise<{ online: boolean; stateText: string }> {
    const res = await this.executor.run(this.adbArgs("get-state"), 3_000).catch(() => null);
    const out = res?.stdout.trim() ?? "";
    if (res && res.exitCode === 0 && !out.includes("offline") && !out.includes("unauthorized")) {
      return { online: true, stateText: out };
    }
    return { online: false, stateText: out || res?.combined.trim() || "" };
  }

  private async ensureDeviceConnected(): Promise<void> {
    const addr = this.config.transportAddr?.trim();
    if (!addr) {
      return;
    }
    const probe = await this.probeDeviceState();
    if (probe.online) {
      return;
    }

    const isTcpTarget = /^[^:\s]+:\d+$/.test(addr);
    let connectMsg = "";
    if (isTcpTarget) {
      const wasStaleOffline = probe.stateText.includes("offline");
      if (wasStaleOffline) {
        // 无线 ADB 已有僵尸 offline 记录时，直接 adb connect 会返回 already connected 且不重建连接；先 disconnect 清掉旧传输层
        await this.executor.run(["disconnect", addr], 3_000).catch(() => null);
        this.assertNotStopped();
      }
      const connectRes = await this.executor.run(["connect", addr], 5_000).catch(() => null);
      this.assertNotStopped();
      connectMsg = connectRes?.combined.trim() ?? "";
      const connectHardFailed = /failed to connect|unable to connect|cannot connect/i.test(
        connectMsg,
      );

      let recheck = await this.probeDeviceState();
      if (recheck.online) {
        return;
      }
      if (recheck.stateText.includes("unauthorized")) {
        throw new Error(`Device ${addr} is unauthorized for debugging; tap Allow on the phone`);
      }

      // 无线 TLS 认证握手刚完成时 get-state 可能短暂返回 offline，留短窗口等待并在必要时 disconnect 重试一次
      if (!connectHardFailed && recheck.stateText.includes("offline")) {
        for (const waitMs of [150, 300]) {
          await new Promise((resolve) => setTimeout(resolve, waitMs));
          this.assertNotStopped();
          recheck = await this.probeDeviceState();
          if (recheck.online) {
            return;
          }
          if (!recheck.stateText.includes("offline")) {
            break;
          }
        }
        if (!wasStaleOffline && recheck.stateText.includes("offline")) {
          await this.executor.run(["disconnect", addr], 3_000).catch(() => null);
          this.assertNotStopped();
          const retryRes = await this.executor.run(["connect", addr], 5_000).catch(() => null);
          this.assertNotStopped();
          if (retryRes?.combined.trim()) {
            connectMsg = retryRes.combined.trim();
          }
          await new Promise((resolve) => setTimeout(resolve, 200));
          this.assertNotStopped();
          recheck = await this.probeDeviceState();
          if (recheck.online) {
            return;
          }
        }
      }

      const stateText = recheck.stateText;
      if (stateText.includes("unauthorized")) {
        throw new Error(`Device ${addr} is unauthorized for debugging; tap Allow on the phone`);
      }
      if (stateText.includes("offline")) {
        throw new Error(`Device ${addr} is offline; check Wi-Fi or re-enable wireless debugging`);
      }
      throw new Error(
        `Device ${addr} is not connected; ensure the phone is on the same LAN with wireless debugging enabled${connectMsg ? ` (${connectMsg})` : ""}`,
      );
    }

    const stateText = probe.stateText;
    if (stateText.includes("unauthorized")) {
      throw new Error(
        `Device ${addr} is unauthorized for debugging; confirm the prompt on the phone`,
      );
    }
    throw new Error(
      `Device ${addr} is not online; check the device connection${stateText ? ` (${stateText})` : ""}`,
    );
  }

  private assertNotStopped(): void {
    if (this.stopped) {
      throw new Error("ScrcpyClient stopped during startup");
    }
  }

  async start(): Promise<void> {
    if (this.proc) {
      throw new Error("ScrcpyClient is already started");
    }
    this.stopped = false;
    this.firstFrameSent = false;
    this.procExitedCode = undefined;
    this.recentServerLogs = [];

    try {
      await this.ensureDeviceConnected();
      this.assertNotStopped();
      // 清理陈旧 forward 与探测设备端 jar 互相独立，并行执行以缩短首帧耗时
      const [, pushed] = await Promise.all([this.cleanupStaleForwards(), this.needsPush()]);
      this.assertNotStopped();
      if (pushed) {
        await this.pushServerBinary();
        this.assertNotStopped();
      }

      try {
        await this.launchAndConnect();
      } catch (error) {
        // 若本次探测未推送但启动即以 134 (SIGABRT) 退出，常见于探测与启动之间设备端 jar 被清理（如上一会话 cleanup=true unlinkSelf）
        if (!pushed && !this.stopped && this.procExitedCode === 134) {
          await this.cleanupRuntimeResources();
          this.assertNotStopped();
          this.procExitedCode = undefined;
          this.recentServerLogs = [];
          await this.pushServerBinary();
          this.assertNotStopped();
          await this.launchAndConnect();
        } else {
          throw error;
        }
      }
      this.assertNotStopped();
    } catch (error) {
      // 无论并发 stop() 是否已执行，此处都必须幂等回收已创建的端口与进程，杜绝孤儿泄漏
      this.stopped = true;
      await this.cleanupRuntimeResources();
      throw error;
    }
  }

  private async pushServerBinary(): Promise<void> {
    const pushRes = await this.executor.run(
      this.adbArgs("push", this.serverPath, DEVICE_SERVER_PATH),
      20_000,
    );
    if (pushRes.exitCode !== 0) {
      throw new Error(`Failed to push scrcpy-server: ${pushRes.combined}`);
    }
  }

  private async launchAndConnect(): Promise<void> {
    const scidNum = randomBytes(4).readUInt32BE(0) & 0x7fff_ffff;
    const scidHex = scidNum.toString(16).padStart(8, "0");
    const socketName = `${SOCKET_PREFIX}${scidHex}`;
    const port = await allocateFreePort();
    this.assertNotStopped();
    this.forwardPort = port;

    // forward 只是本机端口映射，与设备端 server 冷启动（JVM 数百毫秒）并行发起；acceptVideo 带重试，无需等 forward 先完成
    const fwdPromise = this.executor.run(
      this.adbArgs("forward", `tcp:${port}`, `localabstract:${socketName}`),
      10_000,
    );
    // 避免 spawn 后 forward 失败时产生未处理拒绝
    fwdPromise.catch(() => {});

    const isVirtualDisplay = Boolean(this.config.newDisplay);
    const params = [
      `scid=${scidHex}`,
      "log_level=info",
      "tunnel_forward=true",
      "video=true",
      ...(this.config.audio
        ? [
            "audio=true",
            "audio_codec=opus",
            `audio_bit_rate=${this.config.audioBitRate ?? 128_000}`,
          ]
        : ["audio=false"]),
      "control=true",
      "send_frame_meta=true",
      "send_stream_meta=true",
      `video_codec=${this.config.videoCodec}`,
      `video_bit_rate=${this.config.videoBitRate}`,
      `max_size=${this.config.maxSize}`,
      `max_fps=${this.config.maxFps}`,
      // latency=0 / max-bframes=0：要求编码器低延迟出帧且不使用 B 帧（不支持的编码器会忽略未知键），降低编码端排队延迟
      `video_codec_options=i-frame-interval=${this.config.iFrameInterval},latency:int=0,max-bframes:int=0`,
      // 虚拟副屏模式独立运行且自带 FLAG_ALWAYS_UNLOCKED，不唤醒也不干涉物理主屏开关
      `stay_awake=${isVirtualDisplay ? false : this.config.stayAwake}`,
      `power_off_on_close=${isVirtualDisplay ? false : this.config.powerOffOnClose}`,
      `cleanup=${this.config.cleanup}`,
      `power_on=${isVirtualDisplay ? false : this.config.powerOn}`,
      ...(this.config.newDisplay
        ? [
            this.config.newDisplay === "auto"
              ? "new_display"
              : `new_display=${this.config.newDisplay}`,
          ]
        : []),
    ];

    this.proc = this.executor.spawn(
      this.adbArgs(
        "shell",
        `CLASSPATH=${DEVICE_SERVER_PATH}`,
        "app_process",
        "/",
        "com.genymobile.scrcpy.Server",
        this.config.version,
        ...params,
      ),
    );
    this.drainServerOutput(this.proc);

    const fwdRes = await fwdPromise;
    if (fwdRes.exitCode !== 0) {
      throw new Error(`Failed to create scrcpy forward: ${fwdRes.combined}`);
    }
    this.assertNotStopped();

    const { sock: videoSock, initialData } = await this.acceptVideo(port);
    this.videoSock = videoSock;
    this.assertNotStopped();
    if (this.config.audio) {
      this.audioSock = await this.connectTunnel(port);
      this.assertNotStopped();
    }
    this.controlSock = await this.connectTunnel(port);
    this.assertNotStopped();
    const videoHandoffErr = this.handoffErrorGuards.get(videoSock)?.error;
    if (videoHandoffErr) {
      throw videoHandoffErr;
    }
    if (videoSock.destroyed) {
      throw new Error("scrcpy video socket closed before control channel connected");
    }
    const controlHandoffErr = this.handoffErrorGuards.get(this.controlSock)?.error;
    if (controlHandoffErr) {
      throw controlHandoffErr;
    }
    this.startLoops(this.videoSock, initialData, this.controlSock, this.audioSock);
  }

  private drainServerOutput(proc: U2SpawnedProcess): void {
    void proc.exited.then((code) => {
      this.procExitedCode = code;
    });
    void (async () => {
      try {
        for await (const chunk of proc.stdout) {
          for (const rawLine of chunk.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line) {
              continue;
            }
            this.recentServerLogs.push(line);
            if (this.recentServerLogs.length > MAX_SERVER_LOG_LINES) {
              this.recentServerLogs.shift();
            }
          }
        }
      } catch {
        // 进程退出或销毁时忽略输出流关闭错误
      }
    })();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.cleanupRuntimeResources();
  }

  private async cleanupRuntimeResources(): Promise<void> {
    const videoSock = this.videoSock;
    this.videoSock = undefined;
    videoSock?.destroy();

    const audioSock = this.audioSock;
    this.audioSock = undefined;
    audioSock?.destroy();

    const controlSock = this.controlSock;
    this.controlSock = undefined;
    controlSock?.destroy();

    const proc = this.proc;
    this.proc = undefined;
    if (proc) {
      // 先等待设备端 scrcpy-server 检测到 socket 断开并完成 cleanup（含 power_off_on_close=true 锁屏息屏），超时再强杀
      let timer: NodeJS.Timeout | undefined;
      const exitedInTime = await Promise.race([
        proc.exited.then(() => true).catch(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 2500);
        }),
      ]);
      if (timer) {
        clearTimeout(timer);
      }
      if (!exitedInTime) {
        await proc.kill().catch(() => {});
      }
    }

    const forwardPort = this.forwardPort;
    this.forwardPort = undefined;
    if (forwardPort !== undefined) {
      await this.executor
        .run(this.adbArgs("forward", "--remove", `tcp:${forwardPort}`), 5_000)
        .catch(() => {});
    }
  }

  private async needsPush(): Promise<boolean> {
    try {
      const localSt = await stat(this.serverPath);

      // 每次启动都通过单条 adb shell 实时确认设备端 jar 是否存在且一致：
      // 默认 cleanup=true 时 scrcpy-server 会在退出时 unlinkSelf() 删除设备端 jar，不能跨会话缓存"已存在"。
      const probeRes = await this.executor.run(
        this.adbArgs(
          "shell",
          `s=$(stat -c %s ${DEVICE_SERVER_PATH} 2>/dev/null || echo -1); echo "SIZE:$s"; if [ "$s" = "${localSt.size}" ] && command -v md5sum >/dev/null 2>&1; then echo "MD5:$(md5sum ${DEVICE_SERVER_PATH} | awk '{print $1}')"; fi`,
        ),
        5_000,
      );
      if (probeRes.exitCode !== 0) {
        return true;
      }
      const sizeMatch = /SIZE:(\d+)/.exec(probeRes.stdout);
      if (!sizeMatch || sizeMatch[1] !== String(localSt.size)) {
        return true;
      }
      const md5Match = /MD5:([0-9a-fA-F]{32})/.exec(probeRes.stdout);
      if (md5Match?.[1]) {
        const localHash = await getLocalServerMd5(this.serverPath, localSt.size, localSt.mtimeMs);
        if (md5Match[1].toLowerCase() !== localHash.toLowerCase()) {
          return true;
        }
      }
      return false;
    } catch {
      return true;
    }
  }

  private async cleanupStaleForwards(): Promise<void> {
    const serial = this.config.transportAddr;
    if (!serial) {
      return;
    }
    const listRes = await this.executor.run(this.adbArgs("forward", "--list"), 5_000);
    if (listRes.exitCode !== 0) {
      return;
    }
    for (const line of listRes.stdout.split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 3 || parts[0] !== serial) {
        continue;
      }
      const tcpSpec = parts[1] ?? "";
      const remoteSpec = parts[2] ?? "";
      if (!remoteSpec.startsWith(`localabstract:${SOCKET_PREFIX}`) || !tcpSpec.startsWith("tcp:")) {
        continue;
      }
      const port = Number(tcpSpec.slice(4));
      if (!Number.isInteger(port) || port <= 0) {
        continue;
      }
      if (await isPortLive(port)) {
        continue;
      }
      await this.executor.run(this.adbArgs("forward", "--remove", tcpSpec), 5_000).catch(() => {});
    }
  }

  private attachHandoffErrorGuard(sock: net.Socket): void {
    if (this.handoffErrorGuards.has(sock)) {
      return;
    }
    const state: { listener: (err: Error) => void; error?: Error } = {
      listener: (err: Error) => {
        state.error = err;
        if (!sock.destroyed) {
          sock.destroy();
        }
      },
    };
    this.handoffErrorGuards.set(sock, state);
    sock.on("error", state.listener);
  }

  private detachHandoffErrorGuard(sock: net.Socket): void {
    const state = this.handoffErrorGuards.get(sock);
    if (!state) {
      return;
    }
    sock.off("error", state.listener);
    this.handoffErrorGuards.delete(sock);
  }

  private async acceptVideo(port: number): Promise<{ sock: net.Socket; initialData: Buffer }> {
    const deadline = Date.now() + this.config.connectTimeoutMs;
    let lastError: Error | undefined;
    let retryDelayMs = 20;

    while (Date.now() < deadline && !this.stopped) {
      if (this.procExitedCode !== undefined) {
        const logs = this.recentServerLogs.join(" | ");
        throw new Error(
          `scrcpy-server exited immediately after startup (${this.procExitedCode})${logs ? `: ${logs}` : ""}`,
        );
      }
      try {
        const accepted = await new Promise<{ sock: net.Socket; initialData: Buffer }>(
          (resolve, reject) => {
            const s = net.createConnection({ host: "127.0.0.1", port });
            s.setNoDelay(true);
            s.setKeepAlive(true, 10_000);
            let settled = false;
            const timer = setTimeout(() => {
              if (settled) {
                return;
              }
              settled = true;
              s.off("close", onClose);
              s.off("data", onData);
              s.destroy();
              reject(new Error("video dummy handshake timeout"));
            }, 1_000);

            const cleanup = () => {
              clearTimeout(timer);
              s.off("error", onError);
              s.off("close", onClose);
              s.off("data", onData);
            };

            const onError = (err: Error) => {
              if (settled) {
                return;
              }
              settled = true;
              cleanup();
              s.destroy();
              reject(err);
            };

            const onClose = () => {
              if (settled) {
                return;
              }
              settled = true;
              cleanup();
              s.destroy();
              reject(
                new Error("Video socket closed while waiting for dummy byte (server not ready)"),
              );
            };

            const onData = (chunk: Buffer) => {
              if (settled) {
                return;
              }
              settled = true;
              // Keep an error listener attached across the handoff window before startLoops()
              this.attachHandoffErrorGuard(s);
              // 收到首批数据后立即暂停 socket，保留完整 initialData 到 control 连上后再一起解析，避免建连期间丢帧
              s.pause();
              cleanup();
              resolve({ sock: s, initialData: chunk });
            };

            s.on("error", onError);
            s.once("close", onClose);
            s.once("data", onData);
          },
        );
        return accepted;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (this.stopped) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        retryDelayMs = Math.min(100, retryDelayMs * 2);
      }
    }
    this.assertNotStopped();
    const logs = this.recentServerLogs.join(" | ");
    throw new Error(
      `Timed out connecting to scrcpy video port ${port}: ${lastError?.message ?? "unknown"}${logs ? ` (${logs})` : ""}`,
    );
  }

  private async connectTunnel(port: number): Promise<net.Socket> {
    const deadline = Date.now() + this.config.connectTimeoutMs;
    let lastError: Error | undefined;
    let retryDelayMs = 20;
    while (Date.now() < deadline && !this.stopped) {
      if (this.procExitedCode !== undefined) {
        const logs = this.recentServerLogs.join(" | ");
        throw new Error(
          `scrcpy-server exited before control channel connected (${this.procExitedCode})${logs ? `: ${logs}` : ""}`,
        );
      }
      try {
        return await new Promise<net.Socket>((resolve, reject) => {
          const s = net.createConnection({ host: "127.0.0.1", port });
          s.setNoDelay(true);
          s.setKeepAlive(true, 10_000);
          let settled = false;
          const onError = (err: Error) => {
            if (settled) {
              return;
            }
            settled = true;
            clearTimeout(timer);
            s.destroy();
            reject(err);
          };
          const timer = setTimeout(() => {
            if (settled) {
              return;
            }
            settled = true;
            s.destroy();
            reject(new Error("connect timeout"));
          }, 2_000);
          s.on("error", onError);
          s.once("connect", () => {
            if (settled) {
              s.destroy();
              return;
            }
            settled = true;
            clearTimeout(timer);
            this.attachHandoffErrorGuard(s);
            s.off("error", onError);
            resolve(s);
          });
        });
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (this.stopped) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        retryDelayMs = Math.min(100, retryDelayMs * 2);
      }
    }
    this.assertNotStopped();
    const logs = this.recentServerLogs.join(" | ");
    throw new Error(
      `Timed out connecting to scrcpy control port ${port}: ${lastError?.message ?? "unknown"}${logs ? ` (${logs})` : ""}`,
    );
  }

  private startLoops(
    videoSock: net.Socket,
    initialData: Buffer,
    controlSock: net.Socket,
    audioSock?: net.Socket,
  ): void {
    const stripper = new ScrcpyStreamPrefixStripper();
    const videoReader = new ScrcpyStreamReader();

    const processVideoChunk = (chunk: Buffer) => {
      if (this.stopped) {
        return;
      }
      try {
        const data = stripper.strip(chunk);
        if (data.byteLength === 0) {
          return;
        }
        const packets = videoReader.feed(data);
        if (videoReader.width > 0 && videoReader.height > 0) {
          this.screenWidth = videoReader.width;
          this.screenHeight = videoReader.height;
        }
        for (const packet of packets) {
          if (!this.firstFrameSent && !packet.config) {
            this.firstFrameSent = true;
            this.callbacks.onFirstFrame?.();
          }
          this.callbacks.onVideo?.(packet);
        }
      } catch (error) {
        this.callbacks.onError?.(error instanceof Error ? error : new Error(String(error)));
        void this.stop();
      }
    };

    videoSock.on("data", processVideoChunk);

    videoSock.on("close", () => {
      if (!this.stopped) {
        this.callbacks.onError?.(new Error("scrcpy video stream disconnected"));
        void this.stop();
      }
    });

    videoSock.on("error", (err) => {
      if (!this.stopped) {
        this.callbacks.onError?.(err);
        void this.stop();
      }
    });
    this.detachHandoffErrorGuard(videoSock);

    if (audioSock) {
      const audioReader = new ScrcpyAudioStreamReader();
      let audioNotified = false;
      const markAudioUnavailable = () => {
        if (audioNotified) {
          audioNotified = false;
          this.callbacks.onAudioState?.(false);
        }
      };
      audioSock.on("data", (chunk: Buffer) => {
        if (this.stopped) {
          return;
        }
        try {
          const packets = audioReader.feed(chunk);
          if (audioReader.disabled) {
            markAudioUnavailable();
            if (!audioSock.destroyed) {
              audioSock.destroy();
            }
            return;
          }
          if (!audioNotified && audioReader.codec === CODEC_OPUS) {
            audioNotified = true;
            this.callbacks.onAudioState?.(true, "opus");
          }
          for (const packet of packets) {
            this.callbacks.onAudio?.(packet);
          }
        } catch {
          // 音频流异常不影响视频与触控主通道，静默关闭音频通道
          markAudioUnavailable();
          if (!audioSock.destroyed) {
            audioSock.destroy();
          }
        }
      });
      audioSock.on("close", markAudioUnavailable);
      audioSock.on("error", () => {
        markAudioUnavailable();
      });
      this.detachHandoffErrorGuard(audioSock);
    }

    const msgReader = new ScrcpyDeviceMessageReader();
    controlSock.on("data", (chunk: Buffer) => {
      if (this.stopped) {
        return;
      }
      try {
        for (const msg of msgReader.feed(chunk)) {
          this.callbacks.onDeviceMessage?.(msg);
        }
      } catch (error) {
        this.callbacks.onError?.(error instanceof Error ? error : new Error(String(error)));
        // 控制通道协议失步时主动停流触发上层重连，避免后续数据包持续死循环报错
        void this.stop();
      }
    });

    controlSock.on("close", () => {
      if (!this.stopped) {
        this.callbacks.onError?.(new Error("scrcpy control channel disconnected"));
        void this.stop();
      }
    });

    controlSock.on("error", (err) => {
      if (!this.stopped) {
        this.callbacks.onError?.(err);
        void this.stop();
      }
    });
    this.detachHandoffErrorGuard(controlSock);

    // 先处理建连握手阶段收到的首块数据，再恢复 socket 接收流
    if (initialData.byteLength > 0) {
      processVideoChunk(initialData);
    }
    videoSock.resume();
  }

  private async sendControl(data: Uint8Array): Promise<void> {
    await this.controlMutex.runExclusive(async () => {
      const sock = this.controlSock;
      if (!sock || sock.destroyed) {
        throw new Error("scrcpy control socket is not connected");
      }
      // 同步快路径：内核发送缓冲充足时直接返回，避免高频触控/滚轮每包分配 Promise
      const flushed = sock.write(data);
      if (!flushed && !sock.destroyed) {
        await new Promise<void>((resolve, reject) => {
          const cleanup = () => {
            sock.off("drain", onDrain);
            sock.off("error", onError);
            sock.off("close", onClose);
          };
          const onDrain = () => {
            cleanup();
            resolve();
          };
          const onError = (err: Error) => {
            cleanup();
            reject(err);
          };
          const onClose = () => {
            cleanup();
            reject(new Error("scrcpy control socket closed while draining"));
          };
          sock.once("drain", onDrain);
          sock.once("error", onError);
          sock.once("close", onClose);
        });
      }
    });
  }

  async setDisplayPower(on: boolean): Promise<void> {
    await this.sendControl(setDisplayPowerMessage(on));
  }

  async resetVideo(): Promise<void> {
    await this.sendControl(resetVideoMessage());
  }

  async getClipboard(copyKey = COPY_KEY_NONE): Promise<void> {
    await this.sendControl(getClipboardMessage(copyKey));
  }

  async setClipboard(text: string, options?: { paste?: boolean }): Promise<bigint> {
    return await this.controlMutex.runExclusive(async () => {
      const sock = this.controlSock;
      if (!sock || sock.destroyed) {
        throw new Error("scrcpy control socket is not connected");
      }
      this.sequence += 1n;
      const seq = this.sequence;
      const msg = setClipboardMessage(text, seq, options);
      await new Promise<void>((resolve, reject) => {
        sock.write(msg, (err) => (err ? reject(err) : resolve()));
      });
      return seq;
    });
  }

  async injectTouch(action: number, pointerId: bigint, x: number, y: number): Promise<void> {
    await this.sendControl(
      injectTouchMessage({
        action,
        pointerId,
        x,
        y,
        width: this.screenWidth,
        height: this.screenHeight,
      }),
    );
  }

  async injectScroll(x: number, y: number, hscroll: number, vscroll: number): Promise<void> {
    await this.sendControl(
      injectScrollMessage({
        x,
        y,
        width: this.screenWidth,
        height: this.screenHeight,
        hscroll,
        vscroll,
      }),
    );
  }

  async injectKeycode(
    action: number,
    keycode: number,
    options?: { repeat?: number; metastate?: number },
  ): Promise<void> {
    await this.sendControl(keycodeMessage(action, keycode, options));
  }

  async pressBack(): Promise<void> {
    await this.injectKeycode(KEYCODE_ACTION_DOWN, ANDROID_KEYCODE_BACK);
    await this.injectKeycode(KEYCODE_ACTION_UP, ANDROID_KEYCODE_BACK);
  }

  async pressHome(): Promise<void> {
    await this.injectKeycode(KEYCODE_ACTION_DOWN, ANDROID_KEYCODE_HOME);
    await this.injectKeycode(KEYCODE_ACTION_UP, ANDROID_KEYCODE_HOME);
  }

  async pressAppSwitch(): Promise<void> {
    await this.injectKeycode(KEYCODE_ACTION_DOWN, ANDROID_KEYCODE_APP_SWITCH);
    await this.injectKeycode(KEYCODE_ACTION_UP, ANDROID_KEYCODE_APP_SWITCH);
  }

  async pressVolumeUp(): Promise<void> {
    await this.injectKeycode(KEYCODE_ACTION_DOWN, ANDROID_KEYCODE_VOLUME_UP);
    await this.injectKeycode(KEYCODE_ACTION_UP, ANDROID_KEYCODE_VOLUME_UP);
  }

  async pressVolumeDown(): Promise<void> {
    await this.injectKeycode(KEYCODE_ACTION_DOWN, ANDROID_KEYCODE_VOLUME_DOWN);
    await this.injectKeycode(KEYCODE_ACTION_UP, ANDROID_KEYCODE_VOLUME_DOWN);
  }

  async expandNotifications(): Promise<void> {
    await this.sendControl(expandNotificationPanelMessage());
  }

  async collapsePanels(): Promise<void> {
    await this.sendControl(collapsePanelsMessage());
  }

  async rotateDevice(): Promise<void> {
    await this.sendControl(rotateDeviceMessage());
  }

  async pressWakeup(): Promise<void> {
    await this.injectKeycode(KEYCODE_ACTION_DOWN, ANDROID_KEYCODE_WAKEUP);
    await this.injectKeycode(KEYCODE_ACTION_UP, ANDROID_KEYCODE_WAKEUP);
  }

  async swipeUp(): Promise<void> {
    const x = Math.round(this.screenWidth * 0.5);
    const yStart = Math.round(this.screenHeight * 0.94);
    const yEnd = Math.round(this.screenHeight * 0.14);
    const steps = 16;

    // 整段 DOWN -> MOVE -> UP 在同一把互斥锁内完成，避免被其他控制帧拆散导致无法划开锁屏
    await this.controlMutex.runExclusive(async () => {
      const sock = this.controlSock;
      if (!sock || sock.destroyed) {
        throw new Error("scrcpy control socket is not connected");
      }
      const writeMsg = (buf: Uint8Array) =>
        new Promise<void>((resolve, reject) => {
          sock.write(buf, (err) => (err ? reject(err) : resolve()));
        });

      await writeMsg(
        injectTouchMessage({
          action: ACTION_DOWN,
          pointerId: 1n,
          x,
          y: yStart,
          width: this.screenWidth,
          height: this.screenHeight,
        }),
      );
      for (let step = 1; step <= steps; step++) {
        if (this.stopped || sock.destroyed) {
          return;
        }
        const y = yStart + Math.trunc(((yEnd - yStart) * step) / steps);
        await writeMsg(
          injectTouchMessage({
            action: ACTION_MOVE,
            pointerId: 1n,
            x,
            y,
            width: this.screenWidth,
            height: this.screenHeight,
          }),
        );
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      if (this.stopped || sock.destroyed) {
        return;
      }
      await writeMsg(
        injectTouchMessage({
          action: ACTION_UP,
          pointerId: 1n,
          x,
          y: yEnd,
          width: this.screenWidth,
          height: this.screenHeight,
        }),
      );
    });
  }

  async tap(x: number, y: number): Promise<void> {
    await this.injectTouch(ACTION_DOWN, 1n, x, y);
    await this.injectTouch(ACTION_MOVE, 1n, x, y);
    await this.injectTouch(ACTION_UP, 1n, x, y);
  }
}
