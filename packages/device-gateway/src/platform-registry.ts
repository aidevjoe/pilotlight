import type {
  DeviceAdapter,
  DevicePlatform,
  PlatformAdapter,
  ScannedDevice,
} from "@pilot/contracts";
import { AndroidPlatformAdapter, type EnsureConnectedOptions } from "./android-platform.js";
import { SwiptIOSPlatform } from "./ios/swipt-ios.js";

export interface CompositePlatformOptions {
  android?: PlatformAdapter;
  ios?: PlatformAdapter;
}

/**
 * 组合平台适配器：同时发现与连接 Android（ADB/u2）和 iOS（Swipt），
 * 每台设备在 DeviceGateway 内独立建槽，实现双平台并发运行。
 */
export class CompositePlatformAdapter implements PlatformAdapter {
  readonly name = "composite-android-ios";
  readonly platform: DevicePlatform = "android";

  readonly android: PlatformAdapter;
  readonly ios: PlatformAdapter;

  constructor(options: CompositePlatformOptions = {}) {
    this.android = options.android ?? new AndroidPlatformAdapter();
    this.ios = options.ios ?? new SwiptIOSPlatform();
  }

  async scanDevices(): Promise<ScannedDevice[]> {
    const [androidRes, iosRes] = await Promise.allSettled([
      this.android.scanDevices(),
      this.ios.scanDevices(),
    ]);
    const out: ScannedDevice[] = [];
    if (androidRes.status === "fulfilled") {
      out.push(...androidRes.value);
    }
    if (iosRes.status === "fulfilled") {
      out.push(...iosRes.value);
    }
    return out;
  }

  async connect(
    deviceId: string,
    transportAddr: string,
    platformHint?: DevicePlatform,
    androidOptions?: EnsureConnectedOptions,
  ): Promise<DeviceAdapter> {
    let platform = platformHint;
    if (!platform) {
      const addr = transportAddr.trim();
      const looksLikeSwiptUrl = /^https?:\/\//i.test(addr) || addr.includes("@");
      if (looksLikeSwiptUrl) {
        platform = "ios";
      } else {
        const scannedIos = await this.ios.scanDevices().catch(() => []);
        if (
          scannedIos.some(
            (d) =>
              d.transportAddr.toLowerCase() === addr.toLowerCase() ||
              d.transportAddr.toLowerCase() === `http://${addr.toLowerCase()}`,
          )
        ) {
          platform = "ios";
        } else {
          platform = "android";
        }
      }
    }
    if (platform === "ios") {
      return await this.ios.connect(deviceId, transportAddr);
    }
    if (this.android instanceof AndroidPlatformAdapter) {
      return await this.android.connect(deviceId, transportAddr, androidOptions);
    }
    return await this.android.connect(deviceId, transportAddr);
  }
}
