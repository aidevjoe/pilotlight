import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import http from "node:http";
import net from "node:net";
import { DeviceOfflineError } from "@pilot/contracts";
import { AsyncMutex } from "./mutex.js";
import type { U2AdbBridge, U2ServerConfig, U2SpawnedProcess } from "./types.js";

const DEFAULT_REMOTE_JAR_PATH = "/data/local/tmp/u2.jar";
const DEFAULT_DEVICE_PORT = 9008;
const DEFAULT_LAUNCH_TIMEOUT_MS = 30_000;

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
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

export async function allocateFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(port);
      });
    });
  });
}

async function httpPing(endpointUrl: string, timeoutMs = 1_000): Promise<boolean> {
  const target = new URL("/ping", endpointUrl);
  return await new Promise<boolean>((resolve) => {
    const req = http.request(
      {
        hostname: target.hostname,
        port: Number(target.port || 80),
        path: target.pathname,
        method: "GET",
        headers: {
          "User-Agent": "uiautomator2",
          "Accept-Encoding": "",
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve(res.statusCode === 200 && text.toLowerCase().includes("pong"));
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
    req.on("error", () => resolve(false));
    req.end();
  });
}

export class U2ServerManager {
  readonly deviceId: string;
  readonly jarPath?: string;
  readonly remoteJarPath: string;
  readonly deviceServerPort: number;
  readonly launchTimeoutMs: number;
  private readonly bridge: U2AdbBridge;
  private readonly lock = new AsyncMutex();

  private localForwardPort?: number;
  private serverProc?: U2SpawnedProcess;
  private recentOutput = "";
  private conflictDetected = false;

  constructor(config: U2ServerConfig, bridge: U2AdbBridge) {
    this.deviceId = config.deviceId;
    this.jarPath = config.jarPath;
    this.remoteJarPath = config.remoteJarPath ?? DEFAULT_REMOTE_JAR_PATH;
    this.deviceServerPort = config.deviceServerPort ?? DEFAULT_DEVICE_PORT;
    this.localForwardPort = config.localForwardPort;
    this.launchTimeoutMs = config.launchTimeoutMs ?? DEFAULT_LAUNCH_TIMEOUT_MS;
    this.bridge = bridge;
  }

  get endpointUrl(): string | undefined {
    return this.localForwardPort !== undefined
      ? `http://127.0.0.1:${this.localForwardPort}`
      : undefined;
  }

  async ensureRunning(): Promise<string> {
    return await this.lock.runExclusive(async () => {
      await this.setupJar();
      await this.ensureForward();
      const baseUrl = `http://127.0.0.1:${this.localForwardPort}`;

      if (await httpPing(baseUrl, 800)) {
        return baseUrl;
      }

      await this.launchAndWait(baseUrl);
      return baseUrl;
    });
  }

  async restart(): Promise<string> {
    await this.stop();
    return await this.ensureRunning();
  }

  async stop(): Promise<void> {
    await this.lock.runExclusive(async () => {
      await this.cleanupLocked();
    });
  }

  private async cleanupLocked(): Promise<void> {
    if (this.serverProc) {
      try {
        await this.serverProc.kill();
      } catch {
        // 忽略已退出进程的 kill 异常
      }
      this.serverProc = undefined;
    }
    if (this.localForwardPort !== undefined) {
      try {
        await this.bridge.removeForward(this.localForwardPort);
      } catch {
        // 忽略 forward 已不存在的情况
      }
    }
  }

  private async setupJar(): Promise<void> {
    if (!this.jarPath) {
      return;
    }
    const localMd5 = await md5File(this.jarPath);
    const quotedJar = shellQuote(this.remoteJarPath);
    let remoteOut = "";
    try {
      remoteOut = await this.bridge.shell(`toybox md5sum ${quotedJar}`, 5_000);
      if (remoteOut.includes("toybox") && remoteOut.includes("not found")) {
        remoteOut = await this.bridge.shell(`md5 ${quotedJar}`, 5_000);
      }
    } catch {
      remoteOut = "";
    }
    if (remoteOut.includes(localMd5)) {
      return;
    }
    await this.bridge.pushFile(this.jarPath, this.remoteJarPath);
  }

  private async ensureForward(): Promise<void> {
    if (this.localForwardPort === undefined) {
      this.localForwardPort = await allocateFreePort();
    }
    await this.bridge.forward(this.localForwardPort, `tcp:${this.deviceServerPort}`);
  }

  private async launchAndWait(baseUrl: string): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      this.recentOutput = "";
      this.conflictDetected = false;
      const cmd = `CLASSPATH=${shellQuote(this.remoteJarPath)} app_process / com.wetest.uia2.Main -p ${this.deviceServerPort}`;
      const proc = this.bridge.spawnShell(cmd);
      this.serverProc = proc;

      void (async () => {
        try {
          for await (const chunk of proc.stdout) {
            this.recentOutput = (this.recentOutput + chunk).slice(-2000);
            if (this.recentOutput.includes("already registered")) {
              this.conflictDetected = true;
            }
          }
        } catch {
          // 流结束或异常由启动等待轮询兜底
        }
      })();

      const ready = await this.waitUntilReady(baseUrl);
      if (ready) {
        return;
      }

      await proc.kill().catch(() => {});
      if (this.serverProc === proc) {
        this.serverProc = undefined;
      }

      // 遇到 UiAutomationService already registered 冲突时，只清理残留的 uia2 进程并重试一次。
      // 不能 killall app_process：设备上其他服务也用它启动，误杀会造成不可预期的副作用。
      if (this.conflictDetected && attempt === 0) {
        const pattern = "app_process.*com\\.wetest\\.uia2\\.Main";
        await this.bridge.shell(`pkill -f '${pattern}' || true`, 5_000).catch(() => {});
        continue;
      }

      throw new DeviceOfflineError(
        this.deviceId,
        `u2.jar service failed to start or timed out: ${this.recentOutput.trim() || "no output"}`,
      );
    }
  }

  private async waitUntilReady(baseUrl: string): Promise<boolean> {
    const deadline = Date.now() + this.launchTimeoutMs;
    while (Date.now() < deadline) {
      if (this.conflictDetected) {
        return false;
      }
      if (await httpPing(baseUrl, 800)) {
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return false;
  }
}
