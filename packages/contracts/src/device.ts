export type DevicePlatform = "android" | "ios";

export type DeviceConnectionState =
  "online" | "offline" | "unauthorized" | "discovered" | "unknown";

export interface DisplaySize {
  width: number;
  height: number;
}

export interface DeviceRecord {
  deviceId: string;
  platform: DevicePlatform;
  name: string;
  hardwareSerial?: string;
  transportAddr: string;
  aliases: string[];
  enabled: boolean;
  metadata: Record<string, unknown>;
  lastSeenAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface ScannedDevice {
  transportAddr: string;
  state: DeviceConnectionState;
  platform: DevicePlatform;
  info: string;
  hardwareSerial?: string;
  /** Android 11+ wireless debugging pairing endpoint (`ip:pairPort`) discovered via LAN mDNS. */
  pairAddr?: string;
}

export interface DumpHierarchyOptions {
  rootInActive?: boolean;
  compressed?: boolean;
  maxDepth?: number;
}

/**
 * 文本输入通道：由平台层按设备选择实现，脚本层不感知差异。
 * Android 走 scrcpy 剪贴板粘贴，iOS 走 Swipt 的 setPasteboard。
 */
export type TextInputHandler = (text: string) => Promise<void>;

/** 适配器可选能力：接受平台层注入的文本输入实现。 */
export interface TextInputCapable {
  setTextInput(handler: TextInputHandler): void;
}

export function isTextInputCapable(adapter: unknown): adapter is DeviceAdapter & TextInputCapable {
  return (
    typeof adapter === "object" &&
    adapter !== null &&
    typeof (adapter as { setTextInput?: unknown }).setTextInput === "function"
  );
}

/** 滑动语义：drag 压低末速避免滚动惯性；fling 保留末速用于分页切换。 */
export type SwipeMode = "drag" | "fling";

export interface DeviceAdapter {
  readonly name: string;
  readonly deviceId: string;
  readonly transportAddr: string;
  readonly platform: DevicePlatform;

  getDisplaySize(): Promise<DisplaySize>;
  refreshDisplaySize(): Promise<DisplaySize>;
  screenshot(): Promise<Uint8Array>;
  dumpHierarchy(options?: DumpHierarchyOptions): Promise<string>;
  currentApp(): Promise<string>;
  click(x: number, y: number): Promise<void>;
  /**
   * mode=fling（默认）：保留原滑动语义和抬手速度，适合分页切换等常规场景。
   * mode=drag：末段速度归零，适合需要避免滚动惯性的页面。
   */
  swipe(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationSec?: number,
    mode?: SwipeMode,
  ): Promise<void>;
  swipePoints(
    points: ReadonlyArray<readonly [number, number]>,
    durationSec?: number,
    mode?: SwipeMode,
  ): Promise<void>;
  back(): Promise<void>;
  startApp(packageName: string): Promise<void>;
  startUrl(url: string, packageName?: string): Promise<void>;
  inputText(text: string): Promise<void>;
  pressKey(key: DeviceKey): Promise<void>;
  close(): Promise<void>;
}

/**
 * 跨平台统一按键名。脚本使用逻辑名，平台映射到各端底层键码或手势。
 * `return` 与 `enter` 等价，表示软键盘的回车/换行键。
 */
export type DeviceKey = "return" | "enter" | "back" | "home" | "tab" | "delete" | "space";

export const DEVICE_KEYS: readonly DeviceKey[] = [
  "return",
  "enter",
  "back",
  "home",
  "tab",
  "delete",
  "space",
];

export function isDeviceKey(value: unknown): value is DeviceKey {
  return typeof value === "string" && (DEVICE_KEYS as readonly string[]).includes(value);
}

/** Android uiautomator2 键名映射（u2 pressKey 的字符串参数）。 */
export const ANDROID_DEVICE_KEYS: Readonly<Record<DeviceKey, string>> = {
  return: "enter",
  enter: "enter",
  back: "back",
  home: "home",
  tab: "tab",
  delete: "del",
  space: "space",
};

/** iOS swipt input.pressKey 键名映射；back/home 由手势实现，不走此表。 */
export const IOS_DEVICE_KEYS: Readonly<Record<DeviceKey, string>> = {
  return: "return",
  enter: "return",
  back: "escape",
  home: "cmd+h",
  tab: "tab",
  delete: "delete",
  space: "space",
};

export interface PlatformAdapter {
  readonly name: string;
  readonly platform: DevicePlatform;

  scanDevices(): Promise<ScannedDevice[]>;
  connect(deviceId: string, transportAddr: string): Promise<DeviceAdapter>;
}
