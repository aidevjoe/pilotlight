import { execFile, spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import type { U2AdbBridge, U2SpawnedProcess } from "@pilot/u2-client";
import { type Adb, AdbServerClient } from "@yume-chan/adb";
import { AdbServerNodeTcpConnector } from "@yume-chan/adb-server-node-tcp";
import type {
  MaybeConsumable,
  ReadableStream as YumeReadableStream,
} from "@yume-chan/stream-extra";

const execFileAsync = promisify(execFile);

export interface AdbCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  combined: string;
}

export interface AdbExecutor {
  run(args: readonly string[], timeoutMs?: number): Promise<AdbCommandResult>;
  spawn(args: readonly string[]): U2SpawnedProcess;
}

export function resolveAdbBinary(): string {
  const configured = process.env.PILOT_ADB_PATH?.trim();
  return configured || "adb";
}

export class AdbCliRunner implements AdbExecutor {
  readonly adbPath: string;

  constructor(adbPath = resolveAdbBinary()) {
    this.adbPath = adbPath;
  }

  async run(args: readonly string[], timeoutMs = 15_000): Promise<AdbCommandResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const { stdout, stderr } = await execFileAsync(this.adbPath, [...args], {
        encoding: "utf8",
        timeout: timeoutMs,
        signal: controller.signal,
        maxBuffer: 16 * 1024 * 1024,
      });
      return {
        exitCode: 0,
        stdout,
        stderr,
        combined: `${stdout}${stderr}`.trim(),
      };
    } catch (error) {
      const err = error as {
        code?: number | string;
        stdout?: string;
        stderr?: string;
        message?: string;
      };
      if (err.code === "ENOENT") {
        throw new Error(
          `未找到 adb (${this.adbPath})，请安装 Android Platform-Tools 或设置 PILOT_ADB_PATH`,
        );
      }
      const stdout = typeof err.stdout === "string" ? err.stdout : "";
      const stderr = typeof err.stderr === "string" ? err.stderr : (err.message ?? "");
      const exitCode = typeof err.code === "number" ? err.code : 1;
      return {
        exitCode,
        stdout,
        stderr,
        combined: `${stdout}${stderr}`.trim(),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  spawn(args: readonly string[]): U2SpawnedProcess {
    const child = spawn(this.adbPath, [...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    async function* iterOutput(): AsyncIterable<string> {
      const queue: string[] = [];
      let ended = 0;
      let notify: (() => void) | undefined;

      const pushChunk = (text: string) => {
        if (!text) {
          return;
        }
        queue.push(text);
        notify?.();
        notify = undefined;
      };

      const attachStream = (stream: NodeJS.ReadableStream | null) => {
        if (!stream) {
          ended += 1;
          return;
        }
        const decoder = new TextDecoder();
        stream.on("data", (chunk: Uint8Array) => {
          pushChunk(decoder.decode(chunk, { stream: true }));
        });
        stream.once("end", () => {
          pushChunk(decoder.decode());
          ended += 1;
          notify?.();
          notify = undefined;
        });
        stream.once("error", () => {
          ended += 1;
          notify?.();
          notify = undefined;
        });
      };

      attachStream(child.stdout);
      attachStream(child.stderr);

      while (queue.length > 0 || ended < 2) {
        if (queue.length > 0) {
          const item = queue.shift();
          if (item !== undefined) {
            yield item;
          }
          continue;
        }
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
      }
    }

    const exited = new Promise<number | null>((resolve) => {
      child.once("close", (code) => resolve(code));
      child.once("error", () => resolve(1));
    });

    return {
      stdout: iterOutput(),
      exited,
      async kill() {
        if (!child.killed) {
          child.kill("SIGTERM");
        }
      },
    };
  }
}

export class TangoAdbSession {
  readonly serverClient: AdbServerClient;

  constructor(host = "127.0.0.1", port = 5037) {
    const connector = new AdbServerNodeTcpConnector({ host, port });
    this.serverClient = new AdbServerClient(connector);
  }

  async listDevices(): Promise<AdbServerClient.Device[]> {
    return await this.serverClient.getDevices();
  }

  async connectAdb(serial: string): Promise<Adb> {
    return await this.serverClient.createAdb({ serial });
  }

  async pushFileViaSync(adb: Adb, localPath: string, remotePath: string): Promise<void> {
    const sync = await adb.sync();
    try {
      const nodeStream = createReadStream(localPath);
      const webStream = Readable.toWeb(nodeStream) as unknown as YumeReadableStream<
        MaybeConsumable<Uint8Array>
      >;
      await sync.write({
        filename: remotePath,
        file: webStream,
      });
    } finally {
      await sync.dispose();
    }
  }
}

export function createU2AdbBridge(
  serial: string,
  executor: AdbExecutor = new AdbCliRunner(),
  tango?: TangoAdbSession,
): U2AdbBridge {
  const withSerial = (args: readonly string[]): string[] =>
    serial ? ["-s", serial, ...args] : [...args];

  return {
    async shell(command: string, timeoutMs = 15_000): Promise<string> {
      const res = await executor.run(withSerial(["shell", command]), timeoutMs);
      if (res.exitCode !== 0 && !res.stdout) {
        throw new Error(`adb shell 失败 (${res.exitCode}): ${res.combined}`);
      }
      return res.stdout;
    },

    spawnShell(command: string): U2SpawnedProcess {
      return executor.spawn(withSerial(["shell", command]));
    },

    async pushFile(localPath: string, remotePath: string): Promise<void> {
      if (tango && serial) {
        try {
          const adb = await tango.connectAdb(serial);
          try {
            await tango.pushFileViaSync(adb, localPath, remotePath);
            return;
          } finally {
            await adb.close();
          }
        } catch {
          // 回退到 CLI push，保证局部网络/adb server 版本差异时不阻断
        }
      }
      const res = await executor.run(withSerial(["push", localPath, remotePath]), 30_000);
      if (res.exitCode !== 0) {
        throw new Error(`adb push 失败: ${res.combined}`);
      }
    },

    async forward(localPort: number, remoteSpec: string): Promise<void> {
      const res = await executor.run(
        withSerial(["forward", `tcp:${localPort}`, remoteSpec]),
        10_000,
      );
      if (res.exitCode !== 0) {
        throw new Error(`adb forward 失败: ${res.combined}`);
      }
    },

    async removeForward(localPort: number): Promise<void> {
      await executor.run(withSerial(["forward", "--remove", `tcp:${localPort}`]), 5_000);
    },
  };
}
