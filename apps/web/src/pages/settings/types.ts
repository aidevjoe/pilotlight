import {
  type AppConfigView,
  detectScrcpyQualityPreset,
  SCRCPY_QUALITY_PRESETS,
  type ScrcpyQualityPresetKey,
} from "@pilot/contracts";
import {
  Bell,
  Cpu,
  Database,
  Info,
  Monitor,
  ScanText,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Terminal,
} from "lucide-react";
import { type StaticMessageKey, translate } from "../../lib/i18n/index.js";

export type SettingsSection =
  | "general"
  | "casting"
  | "recognition"
  | "ai"
  | "ssh"
  | "notifications"
  | "runtime"
  | "data"
  | "security"
  | "audit"
  | "about";

export const SCRCPY_PRESETS = SCRCPY_QUALITY_PRESETS;

export type QualityPresetKey = ScrcpyQualityPresetKey | "custom";

export interface OcrSecretsDraft {
  apiKey: string;
  appCode: string;
  secretKey: string;
}

export const DOCKER_CLI_UPGRADE_COMMAND =
  "docker pull ghcr.io/aidevjoe/pilotlight:latest && docker rm -f pilotlight && docker run -d --name pilotlight --restart unless-stopped -p 8765:8765 -v pilotlight_data:/data/runtime ghcr.io/aidevjoe/pilotlight:latest";

export const DOCKER_CLI_HEADLESS_UPGRADE_COMMAND =
  "docker pull ghcr.io/aidevjoe/pilotlight:headless && docker rm -f pilotlight && docker run -d --name pilotlight --restart unless-stopped -p 8765:8765 -v pilotlight_data:/data/runtime ghcr.io/aidevjoe/pilotlight:headless";

/** 内置测试图：随 Web 产物一起分发，测试连接时无需设备或手动上传。 */
const OCR_TEST_SAMPLE_URL = "/ocr-sample.png";
let ocrTestSampleBase64: string | null = null;

export async function loadOcrTestSample(): Promise<string> {
  if (ocrTestSampleBase64) return ocrTestSampleBase64;
  const res = await fetch(OCR_TEST_SAMPLE_URL);
  if (!res.ok) throw new Error(translate("settings.ocrSampleUnavailable", { status: res.status }));
  const bytes = new Uint8Array(await res.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  ocrTestSampleBase64 = btoa(binary);
  return ocrTestSampleBase64;
}

export function detectQualityPreset(scrcpy: AppConfigView["scrcpy"]): QualityPresetKey {
  return detectScrcpyQualityPreset(scrcpy);
}

export function serializeServerConfig(
  cfg: AppConfigView | null,
  headersText: string,
  secrets: OcrSecretsDraft,
): string {
  if (!cfg) return "";
  return JSON.stringify({
    console: { publicBaseUrl: cfg.console.publicBaseUrl },
    ocr: cfg.ocr,
    patrol: cfg.patrol,
    scrcpy: cfg.scrcpy,
    iosCast: cfg.iosCast,
    scriptGateway: cfg.scriptGateway,
    headless: cfg.headless,
    retention: cfg.retention,
    watchdog: cfg.watchdog,
    headersText: headersText.trim(),
    secrets,
  });
}

export const SETTINGS_NAV_GROUPS: ReadonlyArray<{
  labelKey: StaticMessageKey;
  items: ReadonlyArray<{
    id: SettingsSection;
    labelKey: StaticMessageKey;
    icon: typeof SlidersHorizontal;
  }>;
}> = [
  {
    labelKey: "settings.group.general",
    items: [{ id: "general", labelKey: "settings.section.general.label", icon: SlidersHorizontal }],
  },
  {
    labelKey: "settings.group.capabilities",
    items: [
      { id: "casting", labelKey: "settings.section.casting.label", icon: Monitor },
      { id: "recognition", labelKey: "settings.section.recognition.label", icon: ScanText },
      { id: "ai", labelKey: "settings.section.ai.label", icon: Sparkles },
      { id: "ssh", labelKey: "settings.section.ssh.label", icon: Terminal },
      { id: "notifications", labelKey: "settings.section.notifications.label", icon: Bell },
    ],
  },
  {
    labelKey: "settings.group.system",
    items: [
      { id: "runtime", labelKey: "settings.section.runtime.label", icon: Cpu },
      { id: "data", labelKey: "settings.section.data.label", icon: Database },
      { id: "security", labelKey: "settings.section.security.label", icon: ShieldCheck },
      { id: "audit", labelKey: "settings.section.audit.label", icon: ScrollText },
      { id: "about", labelKey: "settings.section.about.label", icon: Info },
    ],
  },
];

export interface SectionMeta {
  titleKey: StaticMessageKey;
  subtitleKey: StaticMessageKey;
  /** Whether edits on this section are persisted via the bottom dirty-bar `saveConfig`. */
  configBacked: boolean;
  /** Whether this section requires `AppConfigView` to render (shows skeleton / error when unavailable). */
  requiresConfig: boolean;
  /** Extra keywords matched by the settings navigation search box (case-insensitive). */
  searchKeywords: readonly string[];
}

export const SECTION_META: Record<SettingsSection, SectionMeta> = {
  general: {
    titleKey: "settings.section.general.title",
    subtitleKey: "settings.section.general.subtitle",
    configBacked: true,
    requiresConfig: false,
    searchKeywords: [
      "language",
      "locale",
      "theme",
      "dark",
      "light",
      "monitor",
      "overlay",
      "语言",
      "主题",
      "深色",
      "浅色",
      "实时运行监视",
      "轨迹",
    ],
  },
  casting: {
    titleKey: "settings.section.casting.title",
    subtitleKey: "settings.section.casting.subtitle",
    configBacked: true,
    requiresConfig: true,
    searchKeywords: [
      "scrcpy",
      "android",
      "ios",
      "swipt",
      "mjpeg",
      "codec",
      "h265",
      "h264",
      "fps",
      "bitrate",
      "unlock",
      "screen guard",
      "clipboard",
      "投屏",
      "分辨率",
      "帧率",
      "码率",
      "解锁",
      "熄屏",
      "剪贴板",
    ],
  },
  recognition: {
    titleKey: "settings.section.recognition.title",
    subtitleKey: "settings.section.recognition.subtitle",
    configBacked: true,
    requiresConfig: true,
    searchKeywords: [
      "ocr",
      "vision",
      "paddleocr",
      "rapidocr",
      "umi-ocr",
      "timeout",
      "headers",
      "coord",
      "api key",
      "识别",
      "文字识别",
      "超时",
      "坐标",
      "请求头",
    ],
  },
  ai: {
    titleKey: "settings.section.ai.title",
    subtitleKey: "settings.section.ai.subtitle",
    configBacked: false,
    requiresConfig: false,
    searchKeywords: [
      "ai",
      "llm",
      "openai",
      "deepseek",
      "qwen",
      "ollama",
      "openrouter",
      "byok",
      "token",
      "usage",
      "routing",
      "failover",
      "reasoning",
      "vision",
      "模型",
      "用量",
      "路由",
      "故障切换",
      "配额",
    ],
  },
  ssh: {
    titleKey: "settings.section.ssh.title",
    subtitleKey: "settings.section.ssh.subtitle",
    configBacked: false,
    requiresConfig: false,
    searchKeywords: [
      "ssh",
      "host",
      "server",
      "private key",
      "password",
      "fingerprint",
      "tofu",
      "allowlist",
      "whitelist",
      "exec",
      "主机",
      "私钥",
      "指纹",
      "白名单",
    ],
  },
  notifications: {
    titleKey: "settings.section.notifications.title",
    subtitleKey: "settings.section.notifications.subtitle",
    configBacked: false,
    requiresConfig: false,
    searchKeywords: [
      "notify",
      "notification",
      "bark",
      "telegram",
      "feishu",
      "wecom",
      "dingtalk",
      "webhook",
      "push",
      "pwa",
      "digest",
      "quiet",
      "通知",
      "推送",
      "渠道",
      "规则",
      "免打扰",
      "飞书",
      "企微",
      "钉钉",
    ],
  },
  runtime: {
    titleKey: "settings.section.runtime.title",
    subtitleKey: "settings.section.runtime.subtitle",
    configBacked: true,
    requiresConfig: true,
    searchKeywords: [
      "watchdog",
      "stale",
      "headless",
      "concurrency",
      "quota",
      "proxy",
      "fake-ip",
      "no proxy",
      "timeout",
      "log level",
      "publicBaseUrl",
      "public url",
      "patrol",
      "cooldown",
      "看门狗",
      "停滞",
      "并发",
      "代理",
      "超时",
      "配额",
      "外部访问",
      "巡检",
      "网络",
    ],
  },
  data: {
    titleKey: "settings.section.data.title",
    subtitleKey: "settings.section.data.subtitle",
    configBacked: true,
    requiresConfig: true,
    searchKeywords: [
      "retention",
      "prune",
      "backup",
      "export",
      "import",
      "history",
      "zip",
      "json",
      "保留",
      "清理",
      "备份",
      "导出",
      "导入",
      "恢复",
      "数据",
    ],
  },
  security: {
    titleKey: "settings.section.security.title",
    subtitleKey: "settings.section.security.subtitle",
    configBacked: false,
    requiresConfig: false,
    searchKeywords: [
      "password",
      "admin",
      "login",
      "token",
      "bearer",
      "api token",
      "webhook",
      "mcp",
      "stdio",
      "sha-256",
      "assets",
      "密码",
      "登录",
      "令牌",
      "鉴权",
      "组件",
      "校验",
    ],
  },
  audit: {
    titleKey: "settings.section.audit.title",
    subtitleKey: "settings.section.audit.subtitle",
    configBacked: false,
    requiresConfig: false,
    searchKeywords: [
      "audit",
      "log",
      "export",
      "csv",
      "json",
      "anomaly",
      "actor",
      "审计",
      "日志",
      "记录",
      "导出",
      "异常",
    ],
  },
  about: {
    titleKey: "settings.section.about.title",
    subtitleKey: "settings.section.about.subtitle",
    configBacked: false,
    requiresConfig: false,
    searchKeywords: [
      "about",
      "version",
      "update",
      "autoCheckUpdates",
      "release",
      "github",
      "docker",
      "upgrade",
      "license",
      "关于",
      "版本",
      "更新",
      "自动检查",
      "升级",
    ],
  },
};
