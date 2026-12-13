import type { AppConfigView } from "@pilot/contracts";
import {
  Bell,
  Cpu,
  Info,
  Monitor,
  ScanText,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import { type StaticMessageKey, translate } from "../../lib/i18n/index.js";

export type SettingsSection =
  | "general"
  | "casting"
  | "recognition"
  | "notifications"
  | "runtime"
  | "security"
  | "audit"
  | "about";

export const SCRCPY_PRESETS = {
  smooth: { maxSize: 720, maxFps: 15, videoBitRate: 1_000_000, iFrameInterval: 4 },
  balanced: { maxSize: 960, maxFps: 24, videoBitRate: 2_000_000, iFrameInterval: 4 },
  sharp: { maxSize: 1280, maxFps: 30, videoBitRate: 4_000_000, iFrameInterval: 2 },
  ultra: { maxSize: 1080, maxFps: 60, videoBitRate: 4_000_000, iFrameInterval: 2 },
} as const;

export type QualityPresetKey = keyof typeof SCRCPY_PRESETS | "custom";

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
  for (const [key, preset] of Object.entries(SCRCPY_PRESETS)) {
    if (
      scrcpy.maxSize === preset.maxSize &&
      scrcpy.maxFps === preset.maxFps &&
      scrcpy.videoBitRate === preset.videoBitRate &&
      scrcpy.iFrameInterval === preset.iFrameInterval
    ) {
      return key as keyof typeof SCRCPY_PRESETS;
    }
  }
  return "custom";
}

export function serializeServerConfig(
  cfg: AppConfigView | null,
  headersText: string,
  secrets: OcrSecretsDraft,
): string {
  if (!cfg) return "";
  return JSON.stringify({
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
