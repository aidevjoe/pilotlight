import { stat } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { AdbCliRunner, type AdbExecutor, escapeAndroidShellArg } from "../adb/adb-client.js";
import { resolveDefaultAssetsDir, sha256File } from "../assets.js";

export const OCR_PACKAGE = "io.pilotlight.agent";
export const OCR_INSTRUMENTATION = `${OCR_PACKAGE}/.OcrInstrumentation`;
export const OCR_DEVICE_APK_PATH = "/data/local/tmp/android-agent.apk";
export const OCR_HTTP_PORT = 18080;
export const OCR_TCP_PORT = 18081;
export const ADB_REPORT_PORT = 18082;

export interface AgentReportConfig {
  reportUrl: string;
  deviceId: string;
  token: string;
}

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

async function fetchReportedAdbPortOnce(
  host: string,
  portNum: number,
  timeoutMs: number,
): Promise<number> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://${host}:${portNum}/adb-port`, {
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

export async function queryReportedAdbPort(
  host: string,
  reportPort = ADB_REPORT_PORT,
  timeoutMs = 2_000,
): Promise<number> {
  if (reportPort !== ADB_REPORT_PORT) {
    return await fetchReportedAdbPortOnce(host, reportPort, timeoutMs);
  }
  // 并行查询 18082 主端点与 18080 兜底端点，避免目标不可达时串联等待双倍超时
  const [primary, fallback] = await Promise.all([
    fetchReportedAdbPortOnce(host, ADB_REPORT_PORT, timeoutMs),
    fetchReportedAdbPortOnce(host, OCR_HTTP_PORT, Math.min(timeoutMs, 1_500)),
  ]);
  return primary > 0 ? primary : fallback;
}

export async function syncAgentReportConfig(
  host: string,
  config: AgentReportConfig,
  httpPort = OCR_HTTP_PORT,
  timeoutMs = 2_000,
): Promise<boolean> {
  if (!config.reportUrl.trim() || !config.deviceId.trim() || !config.token.trim()) {
    return false;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://${host}:${httpPort}/agent-config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reportUrl: config.reportUrl.trim(),
        deviceId: config.deviceId.trim(),
        token: config.token.trim(),
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return false;
    }
    const payload = (await res.json().catch(() => ({}))) as { ok?: unknown };
    return payload.ok === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** 从 `pm install` 输出中提取 `INSTALL_FAILED_*` / `INSTALL_PARSE_FAILED_*` 错误码。 */
export function parseInstallFailureCode(output: string): string | undefined {
  return /INSTALL_[A-Z_]*FAILED[A-Z_]*|INSTALL_[A-Z_]*(?:ABORTED|RESTRICTED)[A-Z_]*/.exec(
    output,
  )?.[0];
}

/** `pm install` 成功：退出码为 0 且输出含独立的 `Success`（Android 的失败输出是 `Failure [...]`）。 */
export function isInstallSuccess(result: { exitCode: number; combined: string }): boolean {
  return result.exitCode === 0 && /\bSuccess\b/.test(result.combined);
}

/** 需要先卸载旧包再重装才能解决的错误（签名不一致、版本降级）。 */
export function isReinstallableFailure(code: string | undefined): boolean {
  return (
    code === "INSTALL_FAILED_UPDATE_INCOMPATIBLE" ||
    code === "INSTALL_FAILED_VERSION_DOWNGRADE" ||
    code === "INSTALL_FAILED_SHARED_USER_INCOMPATIBLE" ||
    code === "INSTALL_FAILED_DUPLICATE_PERMISSION"
  );
}

/** 把常见安装失败码翻译成用户能直接照做的提示。 */
export function describeInstallFailure(output: string): string {
  const code = parseInstallFailureCode(output);
  const detail = output.trim().slice(0, 400);
  switch (code) {
    case "INSTALL_FAILED_USER_RESTRICTED":
    case "INSTALL_FAILED_ABORTED":
    case "INSTALL_CANCELED_BY_USER":
      return `Failed to install Pilotlight Agent (${code}): the phone blocked the ADB install. Enable "USB debugging (Security settings)" (Xiaomi/HyperOS/Redmi), "Install via USB" (Xiaomi/vivo/OPPO) or turn off "Permission monitoring" (OnePlus/OPPO) in Developer options, then confirm the install prompt on the phone and retry. Output: ${detail}`;
    case "INSTALL_FAILED_VERIFICATION_FAILURE":
      return `Failed to install Pilotlight Agent (${code}): Play Protect / the ROM's app verifier rejected the APK. Disable "Verify apps over USB" (or Play Protect scanning) temporarily and retry. Output: ${detail}`;
    case "INSTALL_FAILED_INSUFFICIENT_STORAGE":
      return `Failed to install Pilotlight Agent (${code}): not enough free storage on the phone (about 50 MB needed). Output: ${detail}`;
    case "INSTALL_FAILED_OLDER_SDK":
    case "INSTALL_FAILED_NO_MATCHING_ABIS":
      return `Failed to install Pilotlight Agent (${code}): this device (Android version or CPU ABI) is not supported by the bundled agent. Output: ${detail}`;
    default:
      return `Failed to install Pilotlight Agent${code ? ` (${code})` : ""}: ${detail || "no output from pm install"}`;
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
  private readonly syncedReportConfigs = new Map<string, string>();

  constructor(options: OcrServiceManagerOptions = {}) {
    this.apkPath = options.apkPath ?? path.join(resolveDefaultAssetsDir(), "android-agent.apk");
    this.tcpPort = options.tcpPort ?? OCR_TCP_PORT;
    this.startWaitMs = options.startWaitMs ?? 12_000;
    this.executor = options.executor ?? new AdbCliRunner();
  }

  invalidateDevice(deviceId: string): void {
    this.verifiedHashes.delete(deviceId);
    this.syncedReportConfigs.delete(deviceId);
  }

  async localSha256(): Promise<string> {
    let st: Awaited<ReturnType<typeof stat>>;
    try {
      st = await stat(this.apkPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error(
          `On-device agent APK not found at ${this.apkPath}. Run \`npm run assets:fetch\` (source deployments), use the full Docker image (:latest), or mount a directory containing android-agent.apk to PILOT_ASSETS_DIR.`,
        );
      }
      throw error;
    }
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

  /** 返回设备上已安装 APK 的路径（未安装返回空串）。 */
  private async deviceApkPath(transportAddr: string): Promise<string> {
    const pm = await this.executor.run(
      ["-s", transportAddr, "shell", "pm", "path", OCR_PACKAGE],
      8_000,
    );
    const pkgLine = pm.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.startsWith("package:"));
    return pkgLine ? pkgLine.slice("package:".length) : "";
  }

  async deviceSha256(transportAddr: string): Promise<string> {
    const remotePath = await this.deviceApkPath(transportAddr);
    if (!remotePath) {
      return "";
    }
    return await this.remoteSha256(transportAddr, remotePath);
  }

  /** 部分老 ROM 没有 `sha256sum`，依次回退到 `toybox sha256sum`。 */
  private async remoteSha256(transportAddr: string, remotePath: string): Promise<string> {
    const quotedPath = escapeAndroidShellArg(remotePath);
    for (const cmd of [["sha256sum"], ["toybox", "sha256sum"]]) {
      const sum = await this.executor
        .run(["-s", transportAddr, "shell", ...cmd, quotedPath], 15_000)
        .catch(() => undefined);
      const token = sum?.stdout.trim().split(/\s+/)[0] ?? "";
      if (/^[0-9a-fA-F]{64}$/.test(token)) {
        return token.toLowerCase();
      }
    }
    return "";
  }

  /** 哈希不可用时的兜底：仅比较文件大小，避免每次连接都停服务重装。 */
  private async remoteSizeMatches(transportAddr: string, remotePath: string): Promise<boolean> {
    const st = await stat(this.apkPath);
    const res = await this.executor
      .run(["-s", transportAddr, "shell", "wc", "-c", escapeAndroidShellArg(remotePath)], 8_000)
      .catch(() => undefined);
    const size = Number(res?.stdout.trim().split(/\s+/)[0] ?? Number.NaN);
    return Number.isFinite(size) && size === st.size;
  }

  async needsUpdate(deviceId: string, transportAddr: string): Promise<boolean> {
    const local = await this.localSha256();
    if (this.verifiedHashes.get(deviceId) === local) {
      return false;
    }
    const remotePath = await this.deviceApkPath(transportAddr);
    if (!remotePath) {
      return true;
    }
    const remote = await this.remoteSha256(transportAddr, remotePath);
    if (
      remote === local ||
      (!remote && (await this.remoteSizeMatches(transportAddr, remotePath)))
    ) {
      this.verifiedHashes.set(deviceId, local);
      return false;
    }
    return true;
  }

  async install(deviceId: string, transportAddr: string): Promise<void> {
    // 任何失败都必须让缓存失效，否则“假装已是最新”会让后续永远跳过安装。
    this.verifiedHashes.delete(deviceId);
    const local = await this.localSha256();

    const pushRes = await this.executor.run(
      ["-s", transportAddr, "push", this.apkPath, OCR_DEVICE_APK_PATH],
      60_000,
    );
    if (pushRes.exitCode !== 0) {
      throw new Error(`Failed to push on-device OCR service: ${pushRes.combined.slice(0, 400)}`);
    }

    const runInstall = async () =>
      await this.executor.run(
        ["-s", transportAddr, "shell", "pm", "install", "-r", OCR_DEVICE_APK_PATH],
        60_000,
      );
    let installRes = await runInstall();
    if (
      !isInstallSuccess(installRes) &&
      isReinstallableFailure(parseInstallFailureCode(installRes.combined))
    ) {
      // 签名不一致（例如开发者本地 debug 包）或版本降级：卸载旧包后重装。agent 不保存用户数据。
      console.warn(
        `[ocr] Existing agent cannot be updated in place (${parseInstallFailureCode(installRes.combined)}); uninstalling and reinstalling`,
      );
      await this.executor.run(
        ["-s", transportAddr, "shell", "pm", "uninstall", OCR_PACKAGE],
        20_000,
      );
      installRes = await runInstall();
    }
    // 尽力清理临时 APK，失败无影响。
    void this.executor
      .run(["-s", transportAddr, "shell", "rm", "-f", OCR_DEVICE_APK_PATH], 8_000)
      .catch(() => undefined);
    if (!isInstallSuccess(installRes)) {
      throw new Error(describeInstallFailure(installRes.combined));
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
    if (grantRes.exitCode !== 0 || /failed|error|exception/i.test(grantRes.combined)) {
      console.warn(
        `[ocr] Failed to grant WRITE_SECURE_SETTINGS (boot self-heal may be unavailable on this ROM; on Xiaomi/HyperOS enable "USB debugging (Security settings)"): ${grantRes.combined.slice(0, 400)}`,
      );
    }
    // 仅在安装确认成功后才记录“设备已是最新”。
    this.verifiedHashes.set(deviceId, local);
  }

  async start(transportAddr: string, reportConfig?: AgentReportConfig): Promise<void> {
    const args = ["-s", transportAddr, "shell", "am", "instrument"];
    if (
      reportConfig?.reportUrl.trim() &&
      reportConfig.deviceId.trim() &&
      reportConfig.token.trim()
    ) {
      args.push(
        "-e",
        "report_url",
        escapeAndroidShellArg(reportConfig.reportUrl.trim()),
        "-e",
        "report_device_id",
        escapeAndroidShellArg(reportConfig.deviceId.trim()),
        "-e",
        "report_token",
        escapeAndroidShellArg(reportConfig.token.trim()),
      );
    }
    args.push(OCR_INSTRUMENTATION);
    const res = await this.executor.run(args, 15_000);
    const lower = res.combined.toLowerCase();
    if (
      res.exitCode !== 0 ||
      lower.includes("error") ||
      lower.includes("failed") ||
      lower.includes("unable to find instrumentation")
    ) {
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

  async ensureRunning(
    deviceId: string,
    transportAddr: string,
    reportConfig?: AgentReportConfig,
  ): Promise<string> {
    const host = extractHostFromAddr(transportAddr);
    const outdated = await this.needsUpdate(deviceId, transportAddr);
    if (!outdated && (await probeTcpPort(host, this.tcpPort, 1_000))) {
      if (reportConfig?.reportUrl.trim()) {
        const cfgKey = `${host}|${reportConfig.reportUrl.trim()}|${reportConfig.deviceId.trim()}`;
        if (this.syncedReportConfigs.get(deviceId) !== cfgKey) {
          const synced = await syncAgentReportConfig(host, reportConfig);
          if (synced) {
            this.syncedReportConfigs.set(deviceId, cfgKey);
          }
        }
      }
      return host;
    }
    if (outdated) {
      await this.stop(transportAddr);
      await this.install(deviceId, transportAddr);
    }
    await this.start(transportAddr, reportConfig);
    await this.waitReady(host);
    if (reportConfig?.reportUrl.trim()) {
      this.syncedReportConfigs.set(
        deviceId,
        `${host}|${reportConfig.reportUrl.trim()}|${reportConfig.deviceId.trim()}`,
      );
    }
    return host;
  }

  async restart(
    deviceId: string,
    transportAddr: string,
    reportConfig?: AgentReportConfig,
  ): Promise<string> {
    const host = extractHostFromAddr(transportAddr);
    this.syncedReportConfigs.delete(deviceId);
    await this.stop(transportAddr);
    if (await this.needsUpdate(deviceId, transportAddr)) {
      await this.install(deviceId, transportAddr);
    }
    await this.start(transportAddr, reportConfig);
    await this.waitReady(host);
    if (reportConfig?.reportUrl.trim()) {
      this.syncedReportConfigs.set(
        deviceId,
        `${host}|${reportConfig.reportUrl.trim()}|${reportConfig.deviceId.trim()}`,
      );
    }
    return host;
  }
}
