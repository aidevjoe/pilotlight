import { execFile, spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import { DeviceConnectionError } from "@pilot/contracts";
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
          `adb not found (${this.adbPath}); please install Android Platform-Tools or set PILOT_ADB_PATH`,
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

const ADB_TRANSPORT_FAILURE_RE =
  /device\s+'[^']*'\s+not\s+found|device\s+offline|device\s+unauthorized|no\s+devices\/emulators\s+found|closed|cannot\s+connect|failed\s+to\s+connect|protocol\s+fault/i;

function buildAdbError(serial: string, action: string, combined: string, exitCode?: number): Error {
  const msg = `${action} failed${exitCode !== undefined ? ` (${exitCode})` : ""}: ${combined}`;
  if (ADB_TRANSPORT_FAILURE_RE.test(combined)) {
    return new DeviceConnectionError(serial || "adb", msg);
  }
  return new Error(msg);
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
        throw buildAdbError(serial, "adb shell", res.combined, res.exitCode);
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
        throw buildAdbError(serial, "adb push", res.combined);
      }
    },

    async forward(localPort: number, remoteSpec: string): Promise<void> {
      const res = await executor.run(
        withSerial(["forward", `tcp:${localPort}`, remoteSpec]),
        10_000,
      );
      if (res.exitCode !== 0) {
        throw buildAdbError(serial, "adb forward", res.combined);
      }
    },

    async removeForward(localPort: number): Promise<void> {
      await executor.run(withSerial(["forward", "--remove", `tcp:${localPort}`]), 5_000);
    },
  };
}

export interface AndroidForegroundInfo {
  packageName: string;
  activity: string;
  component: string;
}

/**
 * 解析 Android 前台窗口的 packageName 与 Activity（兼容 Android 10–15）。
 */
export function parseAndroidForegroundOutput(raw: string): AndroidForegroundInfo {
  const patterns = [
    /mCurrentFocus=Window\{[^}]*\s+([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.$-]+)\}/,
    /mFocusedApp=ActivityRecord\{[^}]*\s+([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.$-]+)/,
    /topResumedActivity=ActivityRecord\{[^}]*\s+([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.$-]+)/,
    /mResumedActivity:\s+ActivityRecord\{[^}]*\s+([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.$-]+)/,
  ];
  for (const re of patterns) {
    const match = re.exec(raw);
    if (match?.[1] && match?.[2]) {
      const pkg = match[1];
      const act = match[2].startsWith(".") ? `${pkg}${match[2]}` : match[2];
      return {
        packageName: pkg,
        activity: act,
        component: `${pkg}/${match[2]}`,
      };
    }
  }
  return { packageName: "", activity: "", component: "" };
}

export async function adbInstallApk(
  serial: string,
  localApkPath: string,
  executor: AdbExecutor = new AdbCliRunner(),
): Promise<{ output: string }> {
  const args = serial
    ? ["-s", serial, "install", "-r", "-g", localApkPath]
    : ["install", "-r", "-g", localApkPath];
  const res = await executor.run(args, 120_000);
  if (res.exitCode !== 0 || /Failure\s*\[/i.test(res.combined)) {
    throw new Error(`APK install failed: ${res.combined || `exitCode=${res.exitCode}`}`);
  }
  return { output: res.combined || "Success" };
}

/** POSIX 单引号安全转义，用于拼接传递给 `adb shell` 的单个参数。 */
export function escapeAndroidShellArg(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

const ANDROID_PACKAGE_RE = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/;
const INTENT_URL_SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;

/** 校验 Android 包名格式，阻断空白符或 Shell 元字符注入。 */
export function assertValidAndroidPackageName(packageName: string): string {
  const pkg = packageName.trim();
  if (!pkg || pkg.length > 256 || !ANDROID_PACKAGE_RE.test(pkg)) {
    throw new Error(`Invalid Android package name: ${JSON.stringify(packageName)}`);
  }
  return pkg;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** 校验 Intent URL（禁止控制字符/NUL 及非法协议），调用端仍须配合 `escapeAndroidShellArg` 使用。 */
export function assertSafeIntentUrl(url: string): string {
  const trimmed = url.trim();
  if (
    !trimmed ||
    trimmed.length > 2048 ||
    hasControlChars(trimmed) ||
    !INTENT_URL_SCHEME_RE.test(trimmed)
  ) {
    throw new Error(`Invalid intent URL: ${JSON.stringify(url.slice(0, 128))}`);
  }
  return trimmed;
}

export async function adbPushFile(
  serial: string,
  localPath: string,
  remotePath: string,
  executor: AdbExecutor = new AdbCliRunner(),
): Promise<{ output: string }> {
  const args = serial
    ? ["-s", serial, "push", localPath, remotePath]
    : ["push", localPath, remotePath];
  const res = await executor.run(args, 90_000);
  if (res.exitCode !== 0) {
    throw new Error(`File push failed: ${res.combined || `exitCode=${res.exitCode}`}`);
  }
  const encodedPath = remotePath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  const scanCmd = `am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d ${escapeAndroidShellArg(`file://${encodedPath}`)}`;
  const scanArgs = serial ? ["-s", serial, "shell", scanCmd] : ["shell", scanCmd];
  await executor.run(scanArgs, 5_000).catch(() => {});
  return { output: res.combined || "pushed" };
}

export async function adbGetForegroundInfo(
  serial: string,
  executor: AdbExecutor = new AdbCliRunner(),
): Promise<AndroidForegroundInfo> {
  const winArgs = serial
    ? ["-s", serial, "shell", "dumpsys window displays | grep -E 'mCurrentFocus|mFocusedApp'"]
    : ["shell", "dumpsys window displays | grep -E 'mCurrentFocus|mFocusedApp'"];
  const winRes = await executor.run(winArgs, 8_000);
  const parsed = parseAndroidForegroundOutput(winRes.stdout);
  if (parsed.packageName) {
    return parsed;
  }
  const actArgs = serial
    ? [
        "-s",
        serial,
        "shell",
        "dumpsys activity activities | grep -E 'topResumedActivity|mResumedActivity'",
      ]
    : ["shell", "dumpsys activity activities | grep -E 'topResumedActivity|mResumedActivity'"];
  const actRes = await executor.run(actArgs, 8_000);
  return parseAndroidForegroundOutput(actRes.stdout);
}

export type AdbLogcatLevel = "V" | "D" | "I" | "W" | "E" | "F";

export interface ParsedLogcatLine {
  ts: string;
  level: AdbLogcatLevel;
  tag: string;
  pid: string;
  message: string;
  raw: string;
}

/** 解析 `adb logcat -v time` 单行输出（兼容部分非标准系统行）。 */
export function parseLogcatLine(raw: string): ParsedLogcatLine {
  const clean = raw.replace(/\r$/, "");
  const m =
    /^(\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d{3})\s+([VDIWEF])\/([^(\r\n]+?)\(\s*(\d+)\):\s?(.*)$/.exec(
      clean,
    );
  if (m) {
    return {
      ts: m[1] ?? "",
      level: (m[2] as AdbLogcatLevel) ?? "I",
      tag: (m[3] ?? "").trim(),
      pid: m[4] ?? "",
      message: m[5] ?? "",
      raw: clean,
    };
  }
  return {
    ts: "",
    level: "I",
    tag: "logcat",
    pid: "",
    message: clean,
    raw: clean,
  };
}

export async function adbGetPidOfPackage(
  serial: string,
  packageName: string,
  executor: AdbExecutor = new AdbCliRunner(),
): Promise<string | undefined> {
  const pkg = packageName.trim();
  if (!pkg || !/^[a-zA-Z0-9_.-]+$/.test(pkg)) return undefined;
  const args = serial ? ["-s", serial, "shell", `pidof ${pkg}`] : ["shell", `pidof ${pkg}`];
  const res = await executor.run(args, 5_000);
  const first = res.stdout.trim().split(/\s+/)[0];
  return first && /^\d+$/.test(first) ? first : undefined;
}

export async function adbClearLogcat(
  serial: string,
  executor: AdbExecutor = new AdbCliRunner(),
): Promise<void> {
  const args = serial ? ["-s", serial, "logcat", "-c"] : ["logcat", "-c"];
  const res = await executor.run(args, 8_000);
  if (res.exitCode !== 0) {
    throw new Error(`Failed to clear logcat: ${res.combined || `exitCode=${res.exitCode}`}`);
  }
}

export function spawnAdbLogcat(
  serial: string,
  options: { tail?: number; pid?: string; level?: AdbLogcatLevel } = {},
) {
  const tail = Math.max(10, Math.min(500, Math.floor(options.tail ?? 120)));
  const level = options.level ?? "V";
  const args: string[] = [];
  if (serial) {
    args.push("-s", serial);
  }
  args.push("logcat", "-v", "time", "-T", String(tail));
  if (options.pid && /^\d+$/.test(options.pid)) {
    args.push(`--pid=${options.pid}`);
  }
  args.push(`*:${level}`);
  return spawn(resolveAdbBinary(), args, {
    stdio: ["ignore", "pipe", "pipe"],
  });
}
