import { stat } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { AdbCliRunner, type AdbExecutor } from "../adb/adb-client.js";
import { resolveDefaultAssetsDir, sha256File } from "../assets.js";

export const OCR_PACKAGE = "io.pilotlight.agent";
export const OCR_INSTRUMENTATION = `${OCR_PACKAGE}/.OcrInstrumentation`;
export const OCR_DEVICE_APK_PATH = "/data/local/tmp/android-agent.apk";
export const OCR_TCP_PORT = 18081;
export const ADB_REPORT_PORT = 18082;

export function extractHostFromAddr(transportAddr: string): string {
  const value = transportAddr.trim();
  if (!value) {
    throw new Error("On-device OCR requires a connected device, but none is selected");
  }
  const colonIdx = value.lastIndexOf(":");
  if (colonIdx > 0) {
    const host = value.slice(0, colonIdx);
    if (host && /^[A-Za-z0-9._-]+$/.test(host)) {
      return host;
    }
  }
  throw new Error(
    `Cannot derive IP from device address ${transportAddr}; on-device OCR requires network ADB (e.g. 192.168.1.100:5555)`,
  );
}

export async function probeTcpPort(
  host: string,
  port = OCR_TCP_PORT,
  timeoutMs = 1_000,
): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const socket = net.createConnection({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, timeoutMs);
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

export async function queryReportedAdbPort(
  host: string,
  reportPort = ADB_REPORT_PORT,
  timeoutMs = 2_000,
): Promise<number> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://${host}:${reportPort}/adb-port`, {
      signal: controller.signal,
    });
    if (!res.ok) {
      return 0;
    }
    const payload = (await res.json()) as { port?: unknown };
    const port = Number(payload.port ?? 0);
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : 0;
  } catch {
    return 0;
  } finally {
    clearTimeout(timer);
  }
}

export interface OcrServiceManagerOptions {
  apkPath?: string;
  executor?: AdbExecutor;
  tcpPort?: number;
  startWaitMs?: number;
}

/**
 * 端侧 OCR APK 的安装、SHA-256 版本校准、探活与自愈管理器（按设备隔离状态）。
 */
export class OcrServiceManager {
  readonly apkPath: string;
  readonly tcpPort: number;
  readonly startWaitMs: number;
  private readonly executor: AdbExecutor;
  private localHashCache?: { mtimeMs: number; size: number; sha256: string };
  private readonly verifiedHashes = new Map<string, string>();

  constructor(options: OcrServiceManagerOptions = {}) {
    this.apkPath = options.apkPath ?? path.join(resolveDefaultAssetsDir(), "android-agent.apk");
    this.tcpPort = options.tcpPort ?? OCR_TCP_PORT;
    this.startWaitMs = options.startWaitMs ?? 12_000;
    this.executor = options.executor ?? new AdbCliRunner();
  }

  invalidateDevice(deviceId: string): void {
    this.verifiedHashes.delete(deviceId);
  }

  async localSha256(): Promise<string> {
    const st = await stat(this.apkPath);
    if (
      this.localHashCache &&
      this.localHashCache.mtimeMs === st.mtimeMs &&
      this.localHashCache.size === st.size
    ) {
      return this.localHashCache.sha256;
    }
    const digest = await sha256File(this.apkPath);
    this.localHashCache = { mtimeMs: st.mtimeMs, size: st.size, sha256: digest };
    return digest;
  }

  async deviceSha256(transportAddr: string): Promise<string> {
    const pm = await this.executor.run(
      ["-s", transportAddr, "shell", "pm", "path", OCR_PACKAGE],
      8_000,
    );
    const pkgLine = pm.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.startsWith("package:"));
    if (!pkgLine) {
      return "";
    }
    const remotePath = pkgLine.slice("package:".length);
    const sum = await this.executor.run(
      ["-s", transportAddr, "shell", "sha256sum", remotePath],
      15_000,
    );
    const token = sum.stdout.trim().split(/\s+/)[0] ?? "";
    return /^[0-9a-fA-F]{64}$/.test(token) ? token.toLowerCase() : "";
  }

  async needsUpdate(deviceId: string, transportAddr: string): Promise<boolean> {
    const local = await this.localSha256();
    if (this.verifiedHashes.get(deviceId) === local) {
      return false;
    }
    const remote = await this.deviceSha256(transportAddr);
    if (remote === local) {
      this.verifiedHashes.set(deviceId, local);
      return false;
    }
    return true;
  }

  async install(deviceId: string, transportAddr: string): Promise<void> {
    const pushRes = await this.executor.run(
      ["-s", transportAddr, "push", this.apkPath, OCR_DEVICE_APK_PATH],
      30_000,
    );
    if (pushRes.exitCode !== 0) {
      throw new Error(`Failed to push on-device OCR service: ${pushRes.combined}`);
    }
    const installRes = await this.executor.run(
      ["-s", transportAddr, "shell", "pm", "install", "-r", OCR_DEVICE_APK_PATH],
      30_000,
    );
    if (installRes.combined.includes("FAILURE") || installRes.combined.includes("Error")) {
      throw new Error(`Failed to install Pilotlight Agent: ${installRes.combined.slice(0, 400)}`);
    }
    // 开机自启（BootReceiver / 辅助功能兜底）依赖 WRITE_SECURE_SETTINGS，
    // 普通 pm install 不会授予该权限，必须显式 pm grant，否则重启后无线调试
    // 不会被恢复，端口上报服务也不会拉起。
    const grantRes = await this.executor.run(
      [
        "-s",
        transportAddr,
        "shell",
        "pm",
        "grant",
        OCR_PACKAGE,
        "android.permission.WRITE_SECURE_SETTINGS",
      ],
      10_000,
    );
    if (grantRes.exitCode !== 0 || /failed|error/i.test(grantRes.combined)) {
      console.warn(
        `[ocr] Failed to grant WRITE_SECURE_SETTINGS (boot self-heal may be unavailable on this ROM): ${grantRes.combined.slice(0, 400)}`,
      );
    }
    this.verifiedHashes.set(deviceId, await this.localSha256());
  }

  async start(transportAddr: string): Promise<void> {
    const res = await this.executor.run(
      ["-s", transportAddr, "shell", "am", "instrument", OCR_INSTRUMENTATION],
      15_000,
    );
    const lower = res.combined.toLowerCase();
    if (lower.includes("error") || lower.includes("failed")) {
      throw new Error(`Failed to start on-device OCR service: ${res.combined.slice(0, 400)}`);
    }
  }

  async stop(transportAddr: string): Promise<void> {
    await this.executor.run(
      ["-s", transportAddr, "shell", "am", "force-stop", OCR_PACKAGE],
      10_000,
    );
  }

  async waitReady(host: string): Promise<void> {
    const deadline = Date.now() + this.startWaitMs;
    while (Date.now() < deadline) {
      if (await probeTcpPort(host, this.tcpPort, 1_000)) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    throw new Error(
      `On-device OCR service did not respond on ${host}:${this.tcpPort} after startup; inspect with adb logcat -s OcrInstrumentation OcrTcpServer`,
    );
  }

  async ensureRunning(deviceId: string, transportAddr: string): Promise<string> {
    const host = extractHostFromAddr(transportAddr);
    const outdated = await this.needsUpdate(deviceId, transportAddr);
    if (!outdated && (await probeTcpPort(host, this.tcpPort, 1_000))) {
      return host;
    }
    if (outdated) {
      await this.stop(transportAddr);
      await this.install(deviceId, transportAddr);
    }
    await this.start(transportAddr);
    await this.waitReady(host);
    return host;
  }

  async restart(deviceId: string, transportAddr: string): Promise<string> {
    const host = extractHostFromAddr(transportAddr);
    await this.stop(transportAddr);
    if (await this.needsUpdate(deviceId, transportAddr)) {
      await this.install(deviceId, transportAddr);
    }
    await this.start(transportAddr);
    await this.waitReady(host);
    return host;
  }
}
