import {
  type AppConfigView,
  detectScrcpyQualityPreset,
  SCRCPY_QUALITY_PRESETS,
  type ScrcpyQualityPresetKey,
} from "@pilot/contracts";
import {
  Bell,
  Cpu,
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
      { id: "security", labelKey: "settings.section.security.label", icon: ShieldCheck },
      { id: "audit", labelKey: "settings.section.audit.label", icon: ScrollText },
      { id: "about", labelKey: "settings.section.about.label", icon: Info },
    ],
  },
];

export const SECTION_META: Record<
  SettingsSection,
  { titleKey: StaticMessageKey; subtitleKey: StaticMessageKey }
> = {
  general: {
    titleKey: "settings.section.general.title",
    subtitleKey: "settings.section.general.subtitle",
  },
  casting: {
    titleKey: "settings.section.casting.title",
    subtitleKey: "settings.section.casting.subtitle",
  },
  recognition: {
    titleKey: "settings.section.recognition.title",
    subtitleKey: "settings.section.recognition.subtitle",
  },
  ai: {
    titleKey: "settings.section.ai.title",
    subtitleKey: "settings.section.ai.subtitle",
  },
  ssh: {
    titleKey: "settings.section.ssh.title",
    subtitleKey: "settings.section.ssh.subtitle",
  },
  notifications: {
    titleKey: "settings.section.notifications.title",
    subtitleKey: "settings.section.notifications.subtitle",
  },
  runtime: {
    titleKey: "settings.section.runtime.title",
    subtitleKey: "settings.section.runtime.subtitle",
  },
  security: {
    titleKey: "settings.section.security.title",
    subtitleKey: "settings.section.security.subtitle",
  },
  audit: {
    titleKey: "settings.section.audit.title",
    subtitleKey: "settings.section.audit.subtitle",
  },
  about: {
    titleKey: "settings.section.about.title",
    subtitleKey: "settings.section.about.subtitle",
  },
};
