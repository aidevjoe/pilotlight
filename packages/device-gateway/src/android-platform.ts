import path from "node:path";
import {
  type DeviceAdapter,
  type DeviceConnectionState,
  DeviceOfflineError,
  type PlatformAdapter,
  type ScannedDevice,
} from "@pilot/contracts";
import { U2Client } from "@pilot/u2-client";
import { AdbCliRunner, type AdbExecutor, createU2AdbBridge } from "./adb/adb-client.js";
import {
  type AndroidMdnsBrowser,
  type AndroidMdnsDevice,
  browseAndroidMdns,
  DEFAULT_ANDROID_MDNS_TIMEOUT_MS,
  extractAndroidSerialFromMdnsInstance,
} from "./adb/android-mdns.js";
import { resolveDefaultAssetsDir } from "./assets.js";
import { ADB_REPORT_PORT, queryReportedAdbPort } from "./ocr/ocr-service-manager.js";

const NETWORK_ADDR_RE = /^([A-Za-z0-9._-]+):(\d{2,5})$/;

function isStableToken(value: string): boolean {
  const token = value.trim();
  if (!token || token.length > 100 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(token)) {
    return false;
  }
  return !["unknown", "null", "n/a", "none", "0000000000000000"].includes(token.toLowerCase());
}

function mapConnectionState(raw: string): DeviceConnectionState {
  if (raw === "device") {
    return "online";
  }
  if (raw === "offline" || raw === "unauthorized") {
    return raw;
  }
  return "unknown";
}

export interface AndroidPlatformOptions {
  executor?: AdbExecutor;
  u2JarPath?: string;
  queryReportedPort?: (host: string, reportPort?: number) => Promise<number>;
  waitOnlineMs?: number;
  /** 局域网 Android 无线调试 mDNS 发现函数；传 `false` 可禁用 mDNS 发现。 */
  mdnsBrowser?: AndroidMdnsBrowser | false;
  mdnsTimeoutMs?: number;
}

export interface EnsureConnectedOptions {
  /** 已知硬件稳定标识（如 `android:<serial>`），端口/IP 切换前用于防错配校验。 */
  expectedSerial?: string;
  /** 当旧端口离线且本地查询失败时，是否启用局域网 mDNS 发现兜底（默认 true）。 */
  allowMdns?: boolean;
}

export interface AndroidProbeResult {
  ok: boolean;
  state: DeviceConnectionState;
  resolvedAddr: string;
  suggestedName?: string;
  message: string;
  rawOutput?: string;
}

export interface AndroidPairResult {
  ok: boolean;
  pairAddr: string;
  message: string;
  rawOutput?: string;
}

export interface AndroidPowerState {
  wakefulness: string;
  isAwake: boolean;
  isKeyguardShowing: boolean | null;
  displayState: string | null;
  screenOn: boolean | null;
  isPowered: boolean | null;
  screenOffTimeoutMs: number | null;
  rawOk: boolean;
}

/**
 * 解析 `dumpsys power` + `dumpsys window displays` 合并输出中的电源与锁屏状态。
 * 绝不使用 `dumpsys display` 的 mScreenState（Flyme 14 在 scrcpy 息屏后仍打印 ON）。
 */
export function parsePowerState(output: string): AndroidPowerState {
  if (!output.trim()) {
    return {
      wakefulness: "unknown",
      isAwake: false,
      isKeyguardShowing: null,
      displayState: null,
      screenOn: null,
      isPowered: null,
      screenOffTimeoutMs: null,
      rawOk: false,
    };
  }

  const wakeMatch = /mWakefulness=(\w+)/.exec(output);
  const wakefulness = wakeMatch?.[1] ?? "unknown";

  let isKeyguardShowing: boolean | null = null;
  const keyguardMatch =
    /isKeyguardShowing=(true|false)/.exec(output) ??
    /mDreamingLockscreen=(true|false)/.exec(output);
  if (keyguardMatch?.[1]) {
    isKeyguardShowing = keyguardMatch[1] === "true";
  }

  const displayMatch = /Display Power:\s*state=(ON|OFF|\w+)/.exec(output);
  const displayState = displayMatch?.[1] ?? null;

  let screenOn: boolean | null = null;
  if (wakefulness === "Asleep" || wakefulness === "Dozing") {
    screenOn = false;
  } else if (displayState === "ON" || displayState === "OFF") {
    screenOn = displayState === "ON";
  } else if (/mHoldingDisplaySuspendBlocker=false/.test(output)) {
    screenOn = false;
  }

  const poweredMatch = /mIsPowered=(true|false)/.exec(output);
  const isPowered = poweredMatch?.[1] ? poweredMatch[1] === "true" : null;

  const timeoutMatch = /mScreenOffTimeoutSetting=(\d+)/.exec(output);
  const parsedTimeout = timeoutMatch?.[1] ? Number.parseInt(timeoutMatch[1], 10) : Number.NaN;
  const screenOffTimeoutMs =
    Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : null;

  return {
    wakefulness,
    isAwake: wakefulness === "Awake",
    isKeyguardShowing,
    displayState,
    screenOn,
    isPowered,
    screenOffTimeoutMs,
    rawOk: Boolean(wakeMatch || keyguardMatch || displayMatch),
  };
}

export interface AndroidBatteryState {
  level: number | null;
  charging: boolean;
  rawOk: boolean;
}

/** 解析 `dumpsys battery` 输出中的电量百分比与充电状态。 */
export function parseBatteryState(output: string): AndroidBatteryState {
  if (!output.trim()) {
    return { level: null, charging: false, rawOk: false };
  }
  const levelMatch = /^\s*level\s*:\s*(\d+)/im.exec(output);
  if (!levelMatch?.[1]) {
    return { level: null, charging: false, rawOk: false };
  }
  const rawLevel = Number.parseInt(levelMatch[1], 10);
  const scaleMatch = /^\s*scale\s*:\s*(\d+)/im.exec(output);
  const rawScale = scaleMatch?.[1] ? Number.parseInt(scaleMatch[1], 10) : 100;
  const scale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 100;
  const pct = Math.max(0, Math.min(100, Math.round((rawLevel / scale) * 100)));

  const statusMatch = /^\s*status\s*:\s*(\d+)/im.exec(output);
  const status = statusMatch?.[1] ? Number.parseInt(statusMatch[1], 10) : null;
  const plugged =
    /^\s*AC powered\s*:\s*true/im.test(output) ||
    /^\s*USB powered\s*:\s*true/im.test(output) ||
    /^\s*Wireless powered\s*:\s*true/im.test(output);
  // Android BatteryManager: 2=CHARGING, 3=DISCHARGING, 4=NOT_CHARGING, 5=FULL
  const charging = status === 2 || (status !== 3 && status !== 4 && plugged);

  return { level: pct, charging, rawOk: true };
}

export interface AndroidRotateResult {
  ok: boolean;
  applied: boolean;
  rotation?: number;
  lockedByApp?: boolean;
}

const SCRCPY_DISPLAY_INFO_RE = /DisplayDeviceInfo\{"scrcpy"\s*:/g;
const VIRTUAL_DISPLAY_TRUSTED_FLAG_RE =
  /\b(FLAG_TRUSTED|FLAG_PUBLIC|FLAG_SHOULD_SHOW_SYSTEM_DECORATIONS)\b/;
const VIRTUAL_DISPLAY_OWN_CONTENT_ONLY_RE = /\bFLAG_OWN_CONTENT_ONLY\b/;

/**
 * 从 `dumpsys display` 输出中按花括号深度完整提取每个 `DisplayDeviceInfo{"scrcpy": ...}` 块，
 * 判定当前设备/ROM 为 scrcpy 虚拟副屏授予的系统标志是否允许启动第三方应用：
 * - 若任一块含 `FLAG_TRUSTED` / `FLAG_PUBLIC` / `FLAG_SHOULD_SHOW_SYSTEM_DECORATIONS` -> `true`（支持）
 * - 否则若任一块含 `FLAG_OWN_CONTENT_ONLY`（且无上述可信/公共/装饰标志）-> `false`（确认不支持，启动应用会被 SecurityException 拦截）
 * - 其余情况（命令失败、无 scrcpy 块或格式未知）-> `null`（fail-open，绝不误杀）
 */
export function evaluateScrcpyVirtualDisplaySupport(dumpsysOutput: string): boolean | null {
  if (!dumpsysOutput.trim()) {
    return null;
  }
  const blocks: string[] = [];
  SCRCPY_DISPLAY_INFO_RE.lastIndex = 0;
  let match = SCRCPY_DISPLAY_INFO_RE.exec(dumpsysOutput);
  while (match !== null) {
    const openBraceIdx = dumpsysOutput.indexOf("{", match.index);
    if (openBraceIdx === -1) {
      break;
    }
    let depth = 0;
    let endIdx = -1;
    for (let i = openBraceIdx; i < dumpsysOutput.length; i += 1) {
      const ch = dumpsysOutput[i];
      if (ch === "{") {
        depth += 1;
      } else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          endIdx = i;
          break;
        }
      }
    }
    if (endIdx !== -1) {
      blocks.push(dumpsysOutput.slice(openBraceIdx, endIdx + 1));
      SCRCPY_DISPLAY_INFO_RE.lastIndex = endIdx + 1;
    }
    match = SCRCPY_DISPLAY_INFO_RE.exec(dumpsysOutput);
  }

  if (blocks.length === 0) {
    return null;
  }
  if (blocks.some((block) => VIRTUAL_DISPLAY_TRUSTED_FLAG_RE.test(block))) {
    return true;
  }
  if (blocks.some((block) => VIRTUAL_DISPLAY_OWN_CONTENT_ONLY_RE.test(block))) {
    return false;
  }
  return null;
}

/** 从多屏 `dumpsys window displays` 输出中提取主屏（mDisplayId=0）分段，避免虚拟屏/副屏干扰。 */
function extractPrimaryDisplaySection(output: string): string {
  const startMatch = /Display:\s*mDisplayId=0\b/.exec(output);
  if (!startMatch || startMatch.index === undefined) {
    return output;
  }
  const rest = output.slice(startMatch.index);
  const nextMatch = /\n\s*Display:\s*mDisplayId=[1-9]\d*\b/.exec(rest.slice(1));
  if (!nextMatch || nextMatch.index === undefined) {
    return rest;
  }
  return rest.slice(0, nextMatch.index + 1);
}

function parseRotationState(output: string): {
  currentRot: number;
  userMode: "free" | "lock";
  userRot: number;
} {
  const section = extractPrimaryDisplaySection(output);
  let currentRot = 0;
  const curMatch = /mCurrentRotation=ROTATION_(0|90|180|270)/.exec(section);
  if (curMatch) {
    currentRot =
      curMatch[1] === "90" ? 1 : curMatch[1] === "180" ? 2 : curMatch[1] === "270" ? 3 : 0;
  } else {
    const idx = /mCurrentRotation=([0-3])/.exec(section);
    if (idx) currentRot = Number(idx[1]);
  }

  const userMode: "free" | "lock" = /mUserRotationMode=USER_ROTATION_LOCKED/.test(section)
    ? "lock"
    : "free";

  let userRot = currentRot;
  const userMatch = /mUserRotation=ROTATION_(0|90|180|270)/.exec(section);
  if (userMatch) {
    userRot =
      userMatch[1] === "90" ? 1 : userMatch[1] === "180" ? 2 : userMatch[1] === "270" ? 3 : 0;
  } else {
    const idx = /mUserRotation=([0-3])/.exec(section);
    if (idx) userRot = Number(idx[1]);
  }

  return { currentRot, userMode, userRot };
}

function isMdnsServiceAddr(addr: string): boolean {
  return addr.toLowerCase().includes("._adb");
}

function scanStatePriority(state: DeviceConnectionState): number {
  switch (state) {
    case "online":
      return 0;
    case "unauthorized":
      return 1;
    case "discovered":
      return 2;
    case "offline":
      return 3;
    default:
      return 4;
  }
}

function scanAddrPriority(dev: ScannedDevice): number {
  if (NETWORK_ADDR_RE.test(dev.transportAddr)) return 0;
  if (!isMdnsServiceAddr(dev.transportAddr)) return 1;
  return 2;
}

function pickBetterScannedAndroid(
  a: ScannedDevice,
  b: ScannedDevice,
): [ScannedDevice, ScannedDevice] {
  const stateDiff = scanStatePriority(a.state) - scanStatePriority(b.state);
  if (stateDiff !== 0) return stateDiff < 0 ? [a, b] : [b, a];

  const addrDiff = scanAddrPriority(a) - scanAddrPriority(b);
  if (addrDiff !== 0) return addrDiff < 0 ? [a, b] : [b, a];

  const aTcp = a.info.includes("mdns:tcp") ? 0 : 1;
  const bTcp = b.info.includes("mdns:tcp") ? 0 : 1;
  if (aTcp !== bTcp) return aTcp < bTcp ? [a, b] : [b, a];

  const aModel = a.info.includes("model:") ? 0 : 1;
  const bModel = b.info.includes("model:") ? 0 : 1;
  if (aModel !== bModel) return aModel < bModel ? [a, b] : [b, a];

  return [a, b];
}

function deduplicateAndroidScanned(items: ScannedDevice[]): ScannedDevice[] {
  const result: ScannedDevice[] = [];
  const bySerial = new Map<string, number>();

  for (const item of items) {
    const serialKey = item.hardwareSerial?.trim().toLowerCase();
    if (!serialKey) {
      result.push(item);
      continue;
    }

    const existingIdx = bySerial.get(serialKey);
    if (existingIdx === undefined) {
      bySerial.set(serialKey, result.length);
      result.push(item);
      continue;
    }

    const existing = result[existingIdx];
    if (!existing) {
      continue;
    }
    const [winner, loser] = pickBetterScannedAndroid(existing, item);
    const mergedWinner: ScannedDevice = { ...winner };
    if (!mergedWinner.pairAddr && loser.pairAddr) {
      mergedWinner.pairAddr = loser.pairAddr;
    }
    if (!mergedWinner.info.includes("model:")) {
      const modelMatch = /model:[^\s]+/.exec(loser.info);
      if (modelMatch) {
        mergedWinner.info = [mergedWinner.info, modelMatch[0]].filter(Boolean).join(" ");
      }
    }
    result[existingIdx] = mergedWinner;
  }

  return result;
}

export class AndroidPlatformAdapter implements PlatformAdapter {
  readonly name = "android-adb-u2";
  readonly platform = "android" as const;

  private readonly executor: AdbExecutor;
  private readonly u2JarPath: string;
  private readonly portReporter: (host: string, reportPort?: number) => Promise<number>;
  private readonly waitOnlineMs: number;
  private readonly mdnsBrowser?: AndroidMdnsBrowser;
  private readonly mdnsTimeoutMs: number;

  constructor(options: AndroidPlatformOptions = {}) {
    this.executor = options.executor ?? new AdbCliRunner();
    this.u2JarPath = options.u2JarPath ?? path.join(resolveDefaultAssetsDir(), "u2.jar");
    this.portReporter = options.queryReportedPort ?? queryReportedAdbPort;
    this.waitOnlineMs = options.waitOnlineMs ?? 3_000;
    this.mdnsBrowser =
      options.mdnsBrowser === false ? undefined : (options.mdnsBrowser ?? browseAndroidMdns);
    this.mdnsTimeoutMs = options.mdnsTimeoutMs ?? DEFAULT_ANDROID_MDNS_TIMEOUT_MS;
  }

  /**
   * 仅读取本机 `adb devices -l` 列表（不触发局域网 mDNS 组播等待），供探活与内部恢复路径复用。
   */
  async scanAdbDevices(): Promise<ScannedDevice[]> {
    const res = await this.executor.run(["devices", "-l"], 15_000);
    if (res.exitCode !== 0) {
      throw new Error(`adb devices -l failed: ${res.combined}`);
    }
    const devices: ScannedDevice[] = [];
    for (const line of res.stdout.split(/\r?\n/).slice(1)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 2 || !parts[0] || !parts[1]) {
        continue;
      }
      const transportAddr = parts[0];
      let hardwareSerial: string | undefined;
      if (isMdnsServiceAddr(transportAddr)) {
        const instance = transportAddr.split(".")[0] ?? "";
        const extracted = extractAndroidSerialFromMdnsInstance(instance);
        if (extracted) {
          hardwareSerial = `android:${extracted}`;
        }
      }
      devices.push({
        transportAddr,
        state: mapConnectionState(parts[1]),
        platform: "android",
        info: parts.slice(2).join(" "),
        ...(hardwareSerial ? { hardwareSerial } : {}),
      });
    }
    return devices;
  }

  async scanDevices(): Promise<ScannedDevice[]> {
    const [adbDevices, mdnsDevices] = await Promise.all([
      this.scanAdbDevices(),
      this.mdnsBrowser
        ? this.mdnsBrowser({ timeoutMs: this.mdnsTimeoutMs }).catch(() => [] as AndroidMdnsDevice[])
        : Promise.resolve([] as AndroidMdnsDevice[]),
    ]);

    if (mdnsDevices.length === 0) {
      return deduplicateAndroidScanned(adbDevices);
    }

    const merged = adbDevices.map((item) => ({ ...item }));
    const findMatchedAdbAll = (mdnsDev: AndroidMdnsDevice): ScannedDevice[] => {
      const connectKey = mdnsDev.connectAddr?.toLowerCase();
      const pairKey = mdnsDev.pairAddr?.toLowerCase();
      const instancePrefix = `${mdnsDev.instanceName.toLowerCase()}.`;
      const serialLower = mdnsDev.serial?.toLowerCase();

      return merged.filter((adbDev) => {
        const adbAddrLower = adbDev.transportAddr.toLowerCase();
        if (connectKey && adbAddrLower === connectKey) {
          return true;
        }
        if (pairKey && adbAddrLower === pairKey) {
          return true;
        }
        if (adbAddrLower.startsWith(instancePrefix)) {
          return true;
        }
        if (serialLower && adbAddrLower.includes("._adb")) {
          const adbInstance = adbDev.transportAddr.split(".")[0] ?? "";
          const adbSerial = extractAndroidSerialFromMdnsInstance(adbInstance);
          if (adbSerial?.toLowerCase() === serialLower) {
            return true;
          }
        }
        return false;
      });
    };

    for (const mdnsDev of mdnsDevices) {
      const matched = findMatchedAdbAll(mdnsDev);
      if (matched.length > 0) {
        for (const existing of matched) {
          if (!existing.hardwareSerial && mdnsDev.serial) {
            existing.hardwareSerial = `android:${mdnsDev.serial}`;
          }
          if (!existing.pairAddr && mdnsDev.pairAddr) {
            existing.pairAddr = mdnsDev.pairAddr;
          }
        }
        continue;
      }

      const transportAddr = mdnsDev.connectAddr ?? mdnsDev.pairAddr;
      if (!transportAddr) {
        continue;
      }

      const modeTag =
        !mdnsDev.connectAddr && mdnsDev.pairAddr
          ? "mdns:pairing-only"
          : mdnsDev.transport === "tcp"
            ? "mdns:tcp"
            : "mdns:tls";
      const infoParts = [modeTag];
      if (mdnsDev.pairAddr && mdnsDev.pairAddr !== transportAddr) {
        infoParts.push(`pair:${mdnsDev.pairAddr}`);
      }
      if (mdnsDev.displayName) {
        infoParts.push(`name:${mdnsDev.displayName}`);
      }

      merged.push({
        transportAddr,
        state: "discovered",
        platform: "android",
        info: infoParts.join(" "),
        hardwareSerial: mdnsDev.serial ? `android:${mdnsDev.serial}` : undefined,
        pairAddr: mdnsDev.pairAddr,
      });
    }

    return deduplicateAndroidScanned(merged);
  }

  async listOnlineDevices(): Promise<ScannedDevice[]> {
    return (await this.scanAdbDevices()).filter((item) => item.state === "online");
  }

  async getDeviceState(transportAddr: string): Promise<DeviceConnectionState> {
    const res = await this.executor.run(["-s", transportAddr, "get-state"], 10_000);
    const out = res.stdout.trim();
    if (res.exitCode === 0 && out === "device") {
      return "online";
    }
    const msg = res.combined.toLowerCase();
    if (msg.includes("unauthorized")) {
      return "unauthorized";
    }
    if (msg.includes("offline")) {
      return "offline";
    }
    return "unknown";
  }

  async probeStableKey(transportAddr: string): Promise<string> {
    const candidates: string[] = [];
    for (const prop of ["ro.serialno", "ro.boot.serialno"]) {
      const res = await this.executor
        .run(["-s", transportAddr, "shell", "getprop", prop], 5_000)
        .catch(() => undefined);
      const line = res?.exitCode === 0 ? res.stdout.trim().split(/\r?\n/)[0]?.trim() : undefined;
      if (line) {
        candidates.push(line);
      }
    }

    if (!candidates.some(isStableToken)) {
      const idRes = await this.executor
        .run(["-s", transportAddr, "shell", "settings", "get", "secure", "android_id"], 5_000)
        .catch(() => undefined);
      const idLine =
        idRes?.exitCode === 0 ? idRes.stdout.trim().split(/\r?\n/)[0]?.trim() : undefined;
      if (idLine) {
        candidates.push(idLine);
      }
    }

    for (const item of candidates) {
      if (isStableToken(item)) {
        return `android:${item}`;
      }
    }
    return "";
  }

  /** 读取 Android API Level（`ro.build.version.sdk`）；失败返回 null。 */
  async probeAndroidSdk(transportAddr: string): Promise<number | null> {
    const res = await this.executor
      .run(["-s", transportAddr, "shell", "getprop", "ro.build.version.sdk"], 5_000)
      .catch(() => undefined);
    if (res?.exitCode !== 0) {
      return null;
    }
    const line = res.stdout.trim().split(/\r?\n/)[0]?.trim() ?? "";
    const parsed = Number.parseInt(line, 10);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
      return null;
    }
    return parsed;
  }

  /**
   * 实测检查当前已创建的 scrcpy 虚拟副屏是否具备系统信任/公共/装饰标志；
   * 仅当明确确认被 ROM 限制为私有无信任虚拟屏时返回 false，其余一律 fail-open 返回 null。
   */
  async probeScrcpyVirtualDisplaySupport(transportAddr: string): Promise<boolean | null> {
    const res = await this.executor
      .run(["-s", transportAddr, "shell", "dumpsys", "display"], 5_000)
      .catch(() => undefined);
    if (res?.exitCode !== 0) {
      return null;
    }
    return evaluateScrcpyVirtualDisplaySupport(res.stdout);
  }

  private async waitOnline(transportAddr: string, waitMs: number): Promise<DeviceConnectionState> {
    const deadline = Date.now() + waitMs;
    let state = await this.getDeviceState(transportAddr);
    while (state !== "online" && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      state = await this.getDeviceState(transportAddr);
    }
    return state;
  }

  private async sameHostOnlineAddrs(host: string, excludePort: string): Promise<string[]> {
    const devices = await this.listOnlineDevices();
    const found: string[] = [];
    for (const dev of devices) {
      const match = NETWORK_ADDR_RE.exec(dev.transportAddr);
      if (match && match[1] === host && match[2] !== excludePort) {
        found.push(dev.transportAddr);
      }
    }
    return found;
  }

  private async matchesExpectedSerial(
    candidateAddr: string,
    expectedSerial?: string,
  ): Promise<boolean> {
    const expected = expectedSerial?.trim().toLowerCase();
    if (!expected) {
      return true;
    }
    const actual = (await this.probeStableKey(candidateAddr).catch(() => "")).trim().toLowerCase();
    if (!actual) {
      return false;
    }
    return actual === expected;
  }

  /**
   * 直接验证单个候选地址是否在线且硬件序列号一致（供端侧 Push 上报校验使用，不触发 mDNS 广播）。
   */
  async verifyCandidateAddress(
    candidateAddr: string,
    expectedSerial?: string,
  ): Promise<{ ok: boolean; serial?: string; state: DeviceConnectionState }> {
    const addr = candidateAddr.trim();
    if (!addr || !NETWORK_ADDR_RE.test(addr)) {
      return { ok: false, state: "unknown" };
    }
    await this.executor.run(["connect", addr], 8_000).catch(() => undefined);
    const state = await this.waitOnline(addr, Math.min(this.waitOnlineMs, 2_000));
    if (state !== "online") {
      return { ok: false, state };
    }
    const serial = (await this.probeStableKey(addr).catch(() => "")).trim() || undefined;
    const expected = expectedSerial?.trim().toLowerCase();
    if (expected && (!serial || serial.toLowerCase() !== expected)) {
      return { ok: false, serial, state: "unknown" };
    }
    return { ok: true, serial, state: "online" };
  }

  async ensureConnected(
    transportAddr: string,
    options?: EnsureConnectedOptions,
  ): Promise<{ transportAddr: string; state: DeviceConnectionState }> {
    const addr = transportAddr.trim();
    if (!addr) {
      throw new Error("Device address cannot be empty");
    }
    const netMatch = NETWORK_ADDR_RE.exec(addr);
    let connectMsg = "";

    if (netMatch) {
      const res = await this.executor.run(["connect", addr], 10_000);
      connectMsg = res.combined;
    }

    let state = await this.waitOnline(addr, netMatch ? this.waitOnlineMs : 0);
    if (state === "online") {
      return { transportAddr: addr, state: "online" };
    }
    if (state === "offline" && netMatch) {
      // 无线 ADB 偶发僵尸 offline 时，直接 adb connect 会返回 already connected 且不重建；先 disconnect 再重连一次
      await this.executor.run(["disconnect", addr], 5_000).catch(() => undefined);
      const retryRes = await this.executor.run(["connect", addr], 10_000).catch(() => undefined);
      if (retryRes?.combined) {
        connectMsg = retryRes.combined;
      }
      state = await this.waitOnline(addr, Math.min(this.waitOnlineMs, 1_500));
      if (state === "online") {
        return { transportAddr: addr, state: "online" };
      }
    }
    if (state === "unauthorized") {
      throw new DeviceOfflineError(
        addr,
        `Device ${addr} is not authorized for ADB; please accept the debugging prompt on the phone`,
      );
    }

    // 尝试多级恢复：18082/18080 端侧上报 → 同机已在线 ADB 通道 → 局域网 mDNS 发现
    if (netMatch?.[1] && netMatch[2]) {
      const host = netMatch[1];
      const port = netMatch[2];
      const expectedSerial = options?.expectedSerial?.trim() || undefined;

      // 1) 询问设备端 APK 上报的随机无线调试端口（18082，兜底 18080）
      const reported = await this.portReporter(host, ADB_REPORT_PORT);
      if (reported > 0 && reported !== Number(port)) {
        const candidate = `${host}:${reported}`;
        const connRes = await this.executor.run(["connect", candidate], 10_000);
        if (connRes.exitCode === 0) {
          const candState = await this.waitOnline(candidate, this.waitOnlineMs);
          if (
            candState === "online" &&
            (await this.matchesExpectedSerial(candidate, expectedSerial))
          ) {
            return { transportAddr: candidate, state: "online" };
          }
        }
      }

      // 2) 检查 adb devices -l 中同机另一条已在线通道
      const onlinePeers = await this.sameHostOnlineAddrs(host, port).catch(() => [] as string[]);
      if (port === "5555" && /refused|not found|closed|failed to connect/i.test(connectMsg)) {
        for (const candidate of onlinePeers) {
          if (!(await this.matchesExpectedSerial(candidate, expectedSerial))) {
            continue;
          }
          const tcpipRes = await this.executor.run(["-s", candidate, "tcpip", port], 10_000);
          if (tcpipRes.exitCode !== 0) {
            continue;
          }
          await new Promise((resolve) => setTimeout(resolve, 400));
          await this.executor.run(["connect", addr], 10_000);
          state = await this.waitOnline(addr, this.waitOnlineMs);
          if (state === "online") {
            return { transportAddr: addr, state: "online" };
          }
          break;
        }
      }
      // 随机无线调试端口（或 tcpip 未切回 5555 时）：直接复用同机已在线端口
      for (const candidate of onlinePeers) {
        if (await this.matchesExpectedSerial(candidate, expectedSerial)) {
          return { transportAddr: candidate, state: "online" };
        }
      }

      // 3) 局域网 mDNS 发现兜底（优先按硬件序列号匹配，可跨 DHCP IP 漂移恢复；其次按同 IP 匹配）
      if (options?.allowMdns !== false && this.mdnsBrowser) {
        const mdnsDevices = await this.mdnsBrowser({
          timeoutMs: Math.min(this.mdnsTimeoutMs, 1_500),
        }).catch(() => [] as AndroidMdnsDevice[]);
        const rawExpectedSerial = expectedSerial?.replace(/^android:/i, "").toLowerCase();
        const candidates: string[] = [];

        if (rawExpectedSerial) {
          for (const dev of mdnsDevices) {
            if (
              dev.connectAddr &&
              dev.connectAddr !== addr &&
              dev.serial?.toLowerCase() === rawExpectedSerial
            ) {
              candidates.push(dev.connectAddr);
            }
          }
        }
        for (const dev of mdnsDevices) {
          if (
            dev.connectAddr &&
            dev.connectAddr !== addr &&
            dev.host.toLowerCase() === host.toLowerCase() &&
            !candidates.includes(dev.connectAddr)
          ) {
            candidates.push(dev.connectAddr);
          }
        }

        for (const candidate of candidates) {
          const connRes = await this.executor.run(["connect", candidate], 10_000);
          if (connRes.exitCode === 0) {
            const candState = await this.waitOnline(candidate, this.waitOnlineMs);
            if (
              candState === "online" &&
              (await this.matchesExpectedSerial(candidate, expectedSerial))
            ) {
              return { transportAddr: candidate, state: "online" };
            }
          }
        }
      }
    }

    throw new DeviceOfflineError(
      addr,
      `Device ${addr} is currently ${state}; please make sure it is online and wireless debugging is enabled`,
    );
  }

  /**
   * Android 11+ 无线调试配对：`adb pair <ip:pairPort> <code6>`。
   */
  async pairDevice(pairAddr: string, pairingCode: string): Promise<AndroidPairResult> {
    const addr = pairAddr.trim();
    const code = pairingCode.trim();
    if (!NETWORK_ADDR_RE.test(addr)) {
      return {
        ok: false,
        pairAddr: addr,
        message: "Pairing address must be in IP:port format (e.g. 192.168.1.100:37123)",
      };
    }
    if (!code) {
      return {
        ok: false,
        pairAddr: addr,
        message: "Please enter the 6-digit wireless debugging pairing code shown on the phone",
      };
    }
    const res = await this.executor.run(["pair", addr, code], 15_000);
    const out = res.combined.trim();
    const ok =
      res.exitCode === 0 && (/successfully paired/i.test(out) || !/failed|error|unable/i.test(out));
    return {
      ok,
      pairAddr: addr,
      message: ok
        ? "Wireless debugging paired successfully. Enter the connection address (IP:port) and test the connection"
        : out ||
          "Pairing failed; verify the pairing port and 6-digit code are still valid and on the same LAN",
      rawOutput: out || undefined,
    };
  }

  /**
   * 主动测试 Android ADB 连接并识别未授权状态（会触发手机端的「允许调试」授权弹窗）。
   */
  async probeDevice(transportAddr: string): Promise<AndroidProbeResult> {
    const addr = transportAddr.trim();
    if (!addr) {
      return {
        ok: false,
        state: "unknown",
        resolvedAddr: "",
        message: "Device address cannot be empty",
      };
    }

    const netMatch = NETWORK_ADDR_RE.exec(addr);
    let connectMsg = "";
    if (netMatch) {
      const connRes = await this.executor.run(["connect", addr], 10_000);
      connectMsg = connRes.combined.trim();
    }

    const waitMs = netMatch ? Math.min(this.waitOnlineMs, 1_500) : 0;
    const state = await this.waitOnline(addr, waitMs);

    if (state === "online") {
      const scanned = await this.scanAdbDevices().catch(() => [] as ScannedDevice[]);
      const matched = scanned.find((item) => item.transportAddr === addr);
      const modelMatch = matched ? /model:([^\s]+)/.exec(matched.info) : null;
      const suggestedName = modelMatch?.[1] ? modelMatch[1].replaceAll("_", " ") : undefined;
      return {
        ok: true,
        state: "online",
        resolvedAddr: addr,
        suggestedName,
        message: suggestedName
          ? `Connected (${suggestedName})`
          : "Connected; device is authorized and online",
        rawOutput: connectMsg || undefined,
      };
    }

    if (state === "unauthorized") {
      return {
        ok: false,
        state: "unauthorized",
        resolvedAddr: addr,
        message:
          "Debugging connection initiated; tap Allow on the phone (check Always allow from this computer)",
        rawOutput: connectMsg || undefined,
      };
    }

    // 与 ensureConnected 共用回退：重启后无线调试端口变成随机数，
    // 固定 5555 会 Connection refused。先问设备的 18082 上报服务拿当前端口，
    // 必要时再通过同机另一条在线通道执行 adb tcpip 恢复固定端口。
    if (netMatch?.[1]) {
      try {
        const resolved = await this.ensureConnected(addr);
        if (resolved.state === "online") {
          return {
            ok: true,
            state: "online",
            resolvedAddr: resolved.transportAddr,
            message:
              resolved.transportAddr === addr
                ? "Connected; device is authorized and online"
                : `Connected via recovered address ${resolved.transportAddr}`,
            rawOutput: connectMsg || undefined,
          };
        }
      } catch {
        // 保留下面的原始错误信息，避免掩盖真正的连接原因。
      }
    }

    return {
      ok: false,
      state,
      resolvedAddr: addr,
      message:
        connectMsg ||
        `Connection failed (state: ${state}); ensure the phone is on the same LAN with wireless or USB debugging enabled`,
      rawOutput: connectMsg || undefined,
    };
  }

  async connect(
    deviceId: string,
    transportAddr: string,
    options?: EnsureConnectedOptions,
  ): Promise<DeviceAdapter> {
    const resolved = await this.ensureConnected(transportAddr, options);
    const bridge = createU2AdbBridge(resolved.transportAddr, this.executor);
    const client = new U2Client({
      deviceId,
      transportAddr: resolved.transportAddr,
      jarPath: this.u2JarPath,
      bridge,
    });
    await client.ensureServerRunning();
    return client;
  }

  /**
   * 读取 Android 电源与锁屏状态；点名 `displays` / `activities` 段绕开部分 ROM 对无参数 `dumpsys window` 的权限拒绝。
   */
  async readPowerState(transportAddr: string): Promise<AndroidPowerState> {
    const res = await this.executor
      .run(
        [
          "-s",
          transportAddr,
          "shell",
          "dumpsys power; echo ---PILOT-WINDOW---; dumpsys window displays",
        ],
        8_000,
      )
      .catch(() => undefined);

    if (res?.exitCode !== 0) {
      return parsePowerState("");
    }

    const parsed = parsePowerState(res.stdout);
    if (parsed.isKeyguardShowing === null) {
      const actRes = await this.executor
        .run(["-s", transportAddr, "shell", "dumpsys", "window", "activities"], 6_000)
        .catch(() => undefined);
      if (actRes?.exitCode === 0) {
        const extra = parsePowerState(actRes.stdout);
        if (extra.isKeyguardShowing !== null) {
          return {
            ...parsed,
            isKeyguardShowing: extra.isKeyguardShowing,
            rawOk: true,
          };
        }
      }
    }
    return parsed;
  }

  /** 通过 `dumpsys battery` 读取 Android 设备电量百分比与充电状态。 */
  async readBatteryState(transportAddr: string): Promise<AndroidBatteryState> {
    const res = await this.executor
      .run(["-s", transportAddr, "shell", "dumpsys", "battery"], 5_000)
      .catch(() => undefined);
    if (res?.exitCode !== 0) {
      return parseBatteryState("");
    }
    return parseBatteryState(res.stdout);
  }

  /** 通过 ADB 注入 KEYCODE_WAKEUP(224) 唤醒设备（仅唤醒，不切换开关态）。 */
  async wakeupDevice(transportAddr: string): Promise<void> {
    await this.executor.run(["-s", transportAddr, "shell", "input", "keyevent", "224"], 5_000);
  }

  /**
   * 调整系统自动息屏超时（`settings put system screen_off_timeout`），
   * 用于未插电投屏时临时防短超时（如 15s）反复触发休眠，并在投屏结束时恢复原值。
   */
  async setScreenOffTimeout(transportAddr: string, timeoutMs: number): Promise<boolean> {
    const ms = Math.round(timeoutMs);
    if (!Number.isFinite(ms) || ms < 5_000 || ms > 2_147_483_647) {
      return false;
    }
    const res = await this.executor
      .run(
        [
          "-s",
          transportAddr,
          "shell",
          "settings",
          "put",
          "system",
          "screen_off_timeout",
          String(ms),
        ],
        5_000,
      )
      .catch(() => undefined);
    if (res?.exitCode !== 0) {
      return false;
    }
    return !/securityexception|exception|permission denied|error:/i.test(res.combined);
  }

  /**
   * 切换并锁定 Android 显示方向（0° 竖屏 ↔ 90° 横屏）。
   * 执行后复查实际屏幕方向：若前台 App 声明锁定方向导致未生效，则立即恢复原旋转设置
   * （避免留下“延迟旋转”待切换页面时突然误转），并返回 lockedByApp=true 供前端提示。
   */
  async rotateDevice(transportAddr: string, verifyDelayMs = 280): Promise<AndroidRotateResult> {
    const readDisplays = async () =>
      await this.executor
        .run(["-s", transportAddr, "shell", "dumpsys", "window", "displays"], 5_000)
        .catch(() => undefined);

    const beforeRes = await readDisplays();
    const before =
      beforeRes?.exitCode === 0
        ? parseRotationState(beforeRes.combined)
        : { currentRot: 0, userMode: "free" as const, userRot: 0 };
    const nextRot = before.currentRot === 1 || before.currentRot === 3 ? 0 : 1;

    const wmCommandSucceeded = (res: { exitCode: number; combined: string } | undefined): boolean =>
      Boolean(
        res?.exitCode === 0 &&
          !/unknown command|bad display|invalid|securityexception|exception|permission denied|error:/i.test(
            res.combined,
          ),
      );

    const applyRotation = async (mode: "free" | "lock", rot: number): Promise<boolean> => {
      // Android 13+/14+ (含 Flyme 等新版 ROM): `wm user-rotation -d 0 [free|lock <rot>]`
      const modernArgs =
        mode === "free"
          ? ["-s", transportAddr, "shell", "wm", "user-rotation", "-d", "0", "free"]
          : ["-s", transportAddr, "shell", "wm", "user-rotation", "-d", "0", "lock", String(rot)];
      if (wmCommandSucceeded(await this.executor.run(modernArgs, 5_000).catch(() => undefined))) {
        return true;
      }

      // Android 11–12 (含部分 MIUI/平板 ROM): `wm set-user-rotation [free|lock <rot>]`
      const legacyWmArgs =
        mode === "free"
          ? ["-s", transportAddr, "shell", "wm", "set-user-rotation", "free"]
          : ["-s", transportAddr, "shell", "wm", "set-user-rotation", "lock", String(rot)];
      if (wmCommandSucceeded(await this.executor.run(legacyWmArgs, 5_000).catch(() => undefined))) {
        return true;
      }

      // Android 9–10 兜底: settings put system
      const cmd =
        mode === "free"
          ? "settings put system accelerometer_rotation 1"
          : `settings put system accelerometer_rotation 0 && settings put system user_rotation ${rot}`;
      const fallbackRes = await this.executor
        .run(["-s", transportAddr, "shell", cmd], 5_000)
        .catch(() => undefined);
      if (fallbackRes?.exitCode !== 0) {
        return false;
      }
      return !/securityexception|exception|permission denied|error:/i.test(fallbackRes.combined);
    };

    const appliedCmd = await applyRotation("lock", nextRot);
    if (!appliedCmd) {
      return { ok: false, applied: false };
    }

    if (beforeRes?.exitCode === 0) {
      if (verifyDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, verifyDelayMs));
      }
      const afterRes = await readDisplays();
      if (afterRes?.exitCode === 0) {
        const after = parseRotationState(afterRes.combined);
        const targetIsLandscape = nextRot === 1;
        const actualIsLandscape = after.currentRot === 1 || after.currentRot === 3;
        if (actualIsLandscape !== targetIsLandscape) {
          // 前台 App 锁定了方向：立即复原 user-rotation，避免离开该页面时突然延迟旋转
          await applyRotation(before.userMode, before.userRot).catch(() => false);
          return {
            ok: true,
            applied: false,
            rotation: after.currentRot,
            lockedByApp: true,
          };
        }
        return { ok: true, applied: true, rotation: after.currentRot };
      }
    }

    return { ok: true, applied: true, rotation: nextRot };
  }

  /**
   * 检测无密码锁屏页并在必要时上滑解锁（必须走 adb input swipe，scrcpy 触摸会被 Keyguard 拦截）。
   * 返回 wasLocked / unlocked 供上层做失败退避，避免锁屏滑不开时反复闪屏。
   */
  async unlockKeyguardIfNeeded(
    transportAddr: string,
    waitMs = 1_000,
  ): Promise<{ wasLocked: boolean; unlocked: boolean }> {
    const firstState = await this.readPowerState(transportAddr);
    if (firstState.isKeyguardShowing !== true) {
      return { wasLocked: false, unlocked: true };
    }

    let width = 1080;
    let height = 2348;
    const sizeRes = await this.executor
      .run(["-s", transportAddr, "shell", "wm", "size"], 5_000)
      .catch(() => undefined);
    if (sizeRes?.exitCode === 0) {
      const m = /(\d+)x(\d+)/.exec(sizeRes.stdout);
      if (m?.[1] && m[2]) {
        width = Number(m[1]) || width;
        height = Number(m[2]) || height;
      }
    }

    const x = Math.round(width / 2);
    const gestures: Array<[number, number]> = [
      [Math.round(height * 0.95), Math.round(height * 0.1)],
      [Math.round(height * 0.8), Math.round(height * 0.2)],
    ];

    for (const [yStart, yEnd] of gestures) {
      const swipeRes = await this.executor
        .run(
          [
            "-s",
            transportAddr,
            "shell",
            "input",
            "swipe",
            String(x),
            String(yStart),
            String(x),
            String(yEnd),
            "600",
          ],
          8_000,
        )
        .catch(() => undefined);
      if (swipeRes?.exitCode !== 0) {
        return { wasLocked: true, unlocked: false };
      }
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
      const afterState = await this.readPowerState(transportAddr);
      if (afterState.isKeyguardShowing !== true) {
        return { wasLocked: true, unlocked: true };
      }
    }

    return { wasLocked: true, unlocked: false };
  }
}
