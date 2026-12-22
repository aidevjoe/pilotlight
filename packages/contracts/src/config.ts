import type { LogLevel } from "./logging.js";
import type { OcrCoordSpace, OcrMode, OcrProvider } from "./ocr.js";
import type { ScrcpyPolicyConfig } from "./scrcpy.js";

export const DEFAULT_SERVER_PORT = 8765;
export const DEFAULT_SERVER_URL = `http://127.0.0.1:${DEFAULT_SERVER_PORT}`;

/** 平台级覆盖：`inherit` 表示沿用全局 `ocr.mode`。 */
export type OcrPlatformMode = "inherit" | OcrMode;

export interface OcrApiConfig {
  /** 完整 endpoint，例如 `http://127.0.0.1:8766/ocr`。 */
  url: string;
  /** 额外请求头，常用于自建服务的 `Authorization` / `X-Api-Key`。 */
  headers: Record<string, string>;
  timeoutMs: number;
  coordSpace: OcrCoordSpace;
  maxResponseBytes: number;
  /** 以下凭据仅写入、不回显；为空表示未配置。 */
  apiKey?: string;
  appCode?: string;
  secretKey?: string;
}

export interface OcrConfig {
  /** 全局默认模式，平台未覆盖时生效。 */
  mode: OcrMode;
  provider: OcrProvider;
  platform: { android: OcrPlatformMode; ios: OcrPlatformMode };
  jpegQuality: number;
  api: OcrApiConfig;
}

/** 对外返回的配置视图：凭据仅返回中间脱敏预览（未配置时省略），不返回明文。 */
export interface OcrApiConfigView extends Omit<OcrApiConfig, "apiKey" | "appCode" | "secretKey"> {
  apiKeyMasked?: string;
  appCodeMasked?: string;
  secretKeyMasked?: string;
}

export type OcrConfigView = Omit<OcrConfig, "api"> & { api: OcrApiConfigView };

export interface AppConfigView extends Omit<AppConfig, "ocr"> {
  ocr: OcrConfigView;
}

export interface QueueConfig {
  orderMode: "fixed" | "random" | "seeded";
  orderSeed?: number;
}

export type IosCastMode = "off" | "poll" | "realtime";

export interface IosCastConfig {
  mode: IosCastMode;
  autoUnlock: boolean;
  autoLockAfterRun: boolean;
}

export interface PatrolConfig {
  enabled: boolean;
  /** 巡检失败或无冷却时间受阻时的初始退避秒数（默认 120 秒）。 */
  failureBackoffBaseSec: number;
  /** 巡检指数退避上限秒数（默认 3600 秒）。 */
  failureBackoffMaxSec: number;
  /** 连续失败达到该次数后自动熔断暂停（默认 3 次；0 表示仅封顶退避不熔断）。 */
  maxConsecutiveFailures: number;
}

export const SUPPORTED_LOCALES = ["en-US", "zh-CN"] as const;
export type AppLocale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE = "en-US" as const satisfies AppLocale;

/**
 * 将外部或配置中的语言标识归一化为受支持的 AppLocale（唯一真源）。
 * 支持精确匹配及语言前缀（如 "en" / "en-GB" -> "en-US"，"zh" / "zh-TW" -> "zh-CN"）。
 */
export function normalizeAppLocale(locale?: string | null): AppLocale {
  if (!locale) return DEFAULT_LOCALE;
  const trimmed = locale.trim();
  if ((SUPPORTED_LOCALES as readonly string[]).includes(trimmed)) {
    return trimmed as AppLocale;
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("en")) return "en-US";
  if (lower.startsWith("zh")) return "zh-CN";
  return DEFAULT_LOCALE;
}

export interface ConsoleConfig {
  host: string;
  port: number;
  autoCheckUpdates: boolean;
  ignoredUpdateVersion: string;
  /** 已忽略更新提醒的脚本版本映射（scriptId -> 被忽略的 SemVer 版本号）。 */
  ignoredScriptVersions: Record<string, string>;
  /** 管理后台与系统通知语言（由后台设置同步，默认 en-US）。 */
  locale: AppLocale;
  /** 对外访问根地址（如 https://pilot.example.com），用于通知外链跳转；留空时仅 PWA 使用相对路径。 */
  publicBaseUrl: string;
}

/** 脚本能力网关的调用限流、请求超时与日志保护参数。 */
export interface ScriptGatewayConfig {
  maxCallsPerSecond: number;
  maxCallsTotal: number;
  maxLogEntries: number;
  /** 脚本日志最低采集级别（低于该级别的脚本日志直接丢弃不落库；默认 debug）。 */
  logLevel: LogLevel;
  /** ctx.http 单次请求超时上限（毫秒，默认 60_000，硬上限 300_000）。 */
  httpMaxTimeoutMs: number;
  /** 全局默认出站代理 URL（支持 http://、https://、socks5://、socks5h://；留空表示直连）。 */
  httpProxy?: string;
  /** 跳过全局代理的域名/主机后缀列表（逗号分隔，如 localhost,127.0.0.1,.internal.local）。 */
  httpNoProxy?: string;
  /** 是否放行公网域名解析到代理 TUN Fake-IP（198.18.0.0/15，默认关闭；仅限受信任的本地代理 TUN 环境）。 */
  allowProxyFakeIp?: boolean;
}

/** 运行历史与日志保留策略（定期裁剪过期记录，控制 SQLite 体积）。 */
export interface RetentionConfig {
  enabled: boolean;
  /** 保留最近多少天内的已完成运行记录（默认 14 天）。 */
  keepDays: number;
  /** 最多保留多少条历史运行记录（默认 300 条）。 */
  maxRuns: number;
  /** 保留最近多少天内的安全审计日志（默认 90 天）。 */
  auditKeepDays: number;
  /** 最多保留多少条安全审计日志（默认 10000 条）。 */
  auditMaxEntries: number;
}

/** 画面停滞看门狗配置（防止脚本卡死在未知弹窗空转到总超时）。 */
export interface WatchdogConfig {
  enabled: boolean;
  /** 连续多少秒读屏内容完全无变化时触发（默认 300 秒）。 */
  maxStaleScreenSeconds: number;
  /** 触发动作：warn 仅发送告警通知；stop 告警并自动中止当前任务。 */
  action: "warn" | "stop";
}

/** 无设备（Headless）协议脚本并发执行配置。 */
export interface HeadlessConfig {
  /** 同时允许运行的无设备任务最大并发数（默认 4）。 */
  maxConcurrency: number;
}

export interface AppConfig {
  version: number;
  ocr: OcrConfig;
  scrcpy: ScrcpyPolicyConfig;
  iosCast: IosCastConfig;
  queue: QueueConfig;
  patrol: PatrolConfig;
  console: ConsoleConfig;
  scriptGateway: ScriptGatewayConfig;
  retention: RetentionConfig;
  watchdog: WatchdogConfig;
  headless: HeadlessConfig;
}

export const DEFAULT_SCRCPY_POLICY: ScrcpyPolicyConfig = {
  mode: "on_demand",
  preconnectLeadSeconds: 180,
  releaseIdleSeconds: 600,
  policyIntervalSeconds: 2.0,
  idleReleaseDelaySeconds: 60,
  manualHoldTtlSeconds: 600,
  deviceLeaseCountsAsHold: true,
  maxSize: 1080,
  maxFps: 60,
  videoBitRate: 4_000_000,
  iFrameInterval: 2,
  videoCodec: "auto",
  clipboardSync: true,
  turnScreenOffOnConnect: true,
  powerOffOnClose: true,
  autoUnlock: true,
  screenGuard: true,
  screenGuardInterval: 5.0,
  screenGuardHold: 30.0,
};

export const DEFAULT_APP_CONFIG: AppConfig = {
  version: 4,
  ocr: {
    mode: "device",
    provider: "native",
    platform: { android: "inherit", ios: "inherit" },
    jpegQuality: 80,
    api: {
      url: "",
      headers: {},
      timeoutMs: 8_000,
      coordSpace: "auto",
      maxResponseBytes: 16 * 1024 * 1024,
    },
  },
  scrcpy: { ...DEFAULT_SCRCPY_POLICY },
  iosCast: {
    mode: "poll",
    autoUnlock: true,
    autoLockAfterRun: true,
  },
  queue: {
    orderMode: "fixed",
  },
  patrol: {
    enabled: true,
    failureBackoffBaseSec: 120,
    failureBackoffMaxSec: 3600,
    maxConsecutiveFailures: 3,
  },
  console: {
    host: "0.0.0.0",
    port: DEFAULT_SERVER_PORT,
    autoCheckUpdates: true,
    ignoredUpdateVersion: "",
    ignoredScriptVersions: {},
    locale: DEFAULT_LOCALE,
    publicBaseUrl: "",
  },
  scriptGateway: {
    maxCallsPerSecond: 120,
    maxCallsTotal: 5000,
    maxLogEntries: 5000,
    logLevel: "debug",
    httpMaxTimeoutMs: 60_000,
    httpProxy: "",
    httpNoProxy: "localhost,127.0.0.1,::1",
    allowProxyFakeIp: false,
  },
  retention: {
    enabled: true,
    keepDays: 14,
    maxRuns: 300,
    auditKeepDays: 90,
    auditMaxEntries: 10_000,
  },
  watchdog: {
    enabled: true,
    maxStaleScreenSeconds: 300,
    action: "warn",
  },
  headless: {
    maxConcurrency: 4,
  },
};
