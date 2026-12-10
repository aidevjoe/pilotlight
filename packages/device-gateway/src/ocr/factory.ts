import type { OcrBackend, OcrConfig, OcrMode, OcrPlatform } from "@pilot/contracts";
import { OcrError, providerNotImplemented } from "./errors.js";
import { HttpOcrClient, TcpOcrClient } from "./ocr-client.js";
import { OCR_TCP_PORT } from "./ocr-service-manager.js";

/** 平台级覆盖优先于全局 `ocr.mode`。 */
export function resolveOcrMode(config: OcrConfig, platform: OcrPlatform): OcrMode {
  const override = config.platform?.[platform] ?? "inherit";
  return override === "inherit" ? config.mode : override;
}

export function describeOcrMode(config: OcrConfig, platform: OcrPlatform): string {
  return resolveOcrMode(config, platform) === "api" ? "OCR API" : "On-device OCR";
}

export interface CreateOcrBackendOptions {
  config: OcrConfig;
  platform: OcrPlatform;
  /** Android 端侧 OCR Service 的设备主机地址。 */
  host?: string;
  /** 端侧服务重启回调（Android OCR Service 自愈）。 */
  onRestart?: () => Promise<boolean>;
  /** iOS 端侧后端（Swipt 识别），由适配器提供。 */
  deviceBackend?: OcrBackend;
}

/**
 * 双平台统一的 OCR 后端工厂：
 * - `api`：任意 HTTP 服务，按 `provider` 选择适配器（native / custom）；
 * - `device`：Android → OCR Service TCP；iOS → Swipt 端侧识别。
 */
export function createOcrBackend(options: CreateOcrBackendOptions): OcrBackend {
  const { config, platform } = options;
  const mode = resolveOcrMode(config, platform);

  if (mode === "api") {
    if (config.provider === "baidu" || config.provider === "aliyun") {
      throw providerNotImplemented(config.provider);
    }
    if (!config.api.url.trim()) {
      throw new OcrError(
        "UNSUPPORTED",
        "OCR API backend is selected, but no service URL is configured",
      );
    }
    return new HttpOcrClient({
      url: config.api.url,
      provider: config.provider,
      headers: config.api.headers,
      timeoutMs: config.api.timeoutMs,
      maxResponseBytes: config.api.maxResponseBytes,
      coordSpace: config.api.coordSpace,
      platform,
      mode: "api",
    });
  }

  if (platform === "ios") {
    if (!options.deviceBackend) {
      throw new Error("iOS on-device OCR requires an active Swipt connection");
    }
    return options.deviceBackend;
  }

  return new TcpOcrClient({
    host: options.host ?? "",
    port: OCR_TCP_PORT,
    onRestart: options.onRestart,
  });
}
