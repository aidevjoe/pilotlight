import type { ScriptParamsSchema } from "../../components/scripts/ScriptParamsForm.js";
import type {
  ScriptListItem,
  ScriptPlatformItem,
  ScriptTriggerModeItem,
} from "../../lib/api/client.js";
import type { FleetDeviceItem } from "../../lib/api/types.js";
import type { Locale, TranslateFn } from "../../lib/i18n/index.js";
import { formatPlatform } from "../../lib/labels.js";

export type ModeFilter = "all" | "standard" | "cooldown";

export interface ScriptRunState {
  busy: boolean;
  runningCount: number;
  runIds: string[];
  queuedCount: number;
  queuedRunIds: string[];
  queuePosition?: number;
  pending: boolean;
  label: string;
  stopLabel: string;
  cancelQueueLabel: string;
}

export interface ParamRunModalState {
  scriptId: string;
  entryId?: string;
  displayName: string;
  schema: ScriptParamsSchema;
  platforms?: ScriptPlatformItem[];
}

export interface ScriptPermissionOption {
  readonly id: string;
  readonly label: string;
  readonly desc: string;
  readonly riskLabel: string;
  readonly riskTone: "success" | "info" | "warn";
}

export function buildPermissionOptions(t: TranslateFn): readonly ScriptPermissionOption[] {
  return [
    {
      id: "device.read",
      label: t("scripts.perm.deviceRead.label"),
      desc: t("scripts.perm.deviceRead.desc"),
      riskLabel: t("scripts.perm.riskNormal"),
      riskTone: "success",
    },
    {
      id: "ocr.read",
      label: t("scripts.perm.ocrRead.label"),
      desc: t("scripts.perm.ocrRead.desc"),
      riskLabel: t("scripts.perm.riskNormal"),
      riskTone: "success",
    },
    {
      id: "device.input",
      label: t("scripts.perm.deviceInput.label"),
      desc: t("scripts.perm.deviceInput.desc"),
      riskLabel: t("scripts.perm.riskAction"),
      riskTone: "info",
    },
    {
      id: "kv.rw",
      label: t("scripts.perm.kvRw.label"),
      desc: t("scripts.perm.kvRw.desc"),
      riskLabel: t("scripts.perm.riskNormal"),
      riskTone: "success",
    },
    {
      id: "notify.send",
      label: t("scripts.perm.notifySend.label"),
      desc: t("scripts.perm.notifySend.desc"),
      riskLabel: t("scripts.perm.riskNormal"),
      riskTone: "success",
    },
    {
      id: "device.shell",
      label: t("scripts.perm.deviceShell.label"),
      desc: t("scripts.perm.deviceShell.desc"),
      riskLabel: t("scripts.perm.riskHigh"),
      riskTone: "warn",
    },
    {
      id: "http.outbound",
      label: t("scripts.perm.httpOutbound.label"),
      desc: t("scripts.perm.httpOutbound.desc"),
      riskLabel: t("scripts.perm.riskHigh"),
      riskTone: "warn",
    },
    {
      id: "env.read",
      label: t("scripts.perm.envRead.label"),
      desc: t("scripts.perm.envRead.desc"),
      riskLabel: t("scripts.perm.riskHigh"),
      riskTone: "warn",
    },
    {
      id: "env.status",
      label: t("scripts.perm.envStatus.label"),
      desc: t("scripts.perm.envStatus.desc"),
      riskLabel: t("scripts.perm.riskAction"),
      riskTone: "info",
    },
    {
      id: "env.write",
      label: t("scripts.perm.envWrite.label"),
      desc: t("scripts.perm.envWrite.desc"),
      riskLabel: t("scripts.perm.riskHigh"),
      riskTone: "warn",
    },
    {
      id: "ai.invoke",
      label: t("scripts.perm.aiInvoke.label"),
      desc: t("scripts.perm.aiInvoke.desc"),
      riskLabel: t("scripts.perm.riskAction"),
      riskTone: "info",
    },
    {
      id: "ssh.exec",
      label: t("scripts.perm.sshExec.label"),
      desc: t("scripts.perm.sshExec.desc"),
      riskLabel: t("scripts.perm.riskHigh"),
      riskTone: "warn",
    },
  ] as const;
}

export function buildDefaultScriptTemplate(t: TranslateFn): string {
  const logMsg = JSON.stringify(t("scripts.editor.defaultTemplateLog"));
  return `import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    const size = await ctx.device.size();
    const app = await ctx.device.currentApp();
    ctx.log.info(${logMsg}, { size, app });
    return { status: "done", summary: \`\${app} (\${size.width}x\${size.height})\` };
  },
});
`;
}

export function buildDefaultHeadlessTemplate(t: TranslateFn): string {
  const logMsg = JSON.stringify(t("scripts.editor.defaultHeadlessTemplateLog"));
  return `import { defineHeadlessScript } from "@pilot/script-sdk";

export default defineHeadlessScript({
  async run(ctx) {
    const url = (await ctx.env.get("MONITOR_URL")) || "https://httpbin.org/get";
    const res = await ctx.http.fetch(url, { timeoutMs: 10000 });
    ctx.log.info(${logMsg}, { url, status: res.status, ok: res.ok });
    return { status: res.ok ? "done" : "failed", summary: \`HTTP \${res.status} \${url}\` };
  },
});
`;
}

export function supportsDevicePlatform(
  platforms: ScriptPlatformItem[] | undefined,
  device?: FleetDeviceItem | null,
): boolean {
  if (!device || !platforms || platforms.length === 0) return true;
  return platforms.includes(device.platform);
}

export function supportsHeadless(platforms: ScriptPlatformItem[] | undefined): boolean {
  if (!platforms || platforms.length === 0) return true;
  return platforms.includes("headless");
}

export function isHeadlessOnly(platforms: ScriptPlatformItem[] | undefined): boolean {
  return Boolean(platforms && platforms.length > 0 && platforms.every((p) => p === "headless"));
}

type TriggerModeSubject = Pick<ScriptListItem, "triggerMode" | "entries">;

export function resolveEffectiveTriggerMode(
  sc: TriggerModeSubject,
): ScriptTriggerModeItem | "mixed" {
  const entries = sc.entries ?? [];
  if (entries.length === 0) {
    return sc.triggerMode === "cooldown" ? "cooldown" : "standard";
  }
  let hasStandard = false;
  let hasCooldown = false;
  for (const entry of entries) {
    if ((entry.triggerMode ?? sc.triggerMode) === "cooldown") {
      hasCooldown = true;
    } else {
      hasStandard = true;
    }
  }
  if (hasStandard && hasCooldown) return "mixed";
  return hasCooldown ? "cooldown" : "standard";
}

export function hasCooldownTrigger(
  sc: TriggerModeSubject,
  opts?: { enabledOnly?: boolean },
): boolean {
  const entries = sc.entries ?? [];
  if (entries.length > 0) {
    return entries.some(
      (entry) =>
        (!opts?.enabledOnly || entry.enabled) &&
        (entry.triggerMode ?? sc.triggerMode) === "cooldown",
    );
  }
  return sc.triggerMode === "cooldown";
}

export function matchesTriggerModeFilter(sc: TriggerModeSubject, filter: ModeFilter): boolean {
  if (filter === "all") return true;
  const entries = sc.entries ?? [];
  const matches = (mode?: ScriptTriggerModeItem) =>
    filter === "standard" ? mode !== "cooldown" : mode === "cooldown";
  return entries.length > 0
    ? entries.some((entry) => matches(entry.triggerMode ?? sc.triggerMode))
    : matches(sc.triggerMode);
}

export function summarizePlatforms(
  platforms: ScriptPlatformItem[] | undefined,
  allLabel: string,
): string {
  if (!platforms || platforms.length === 0) return allLabel;
  return platforms.map((p) => formatPlatform(p)).join(" / ");
}

export function formatInstalledAt(raw: string | number | undefined, locale: Locale): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(locale, { hour12: false });
}

export function safeExternalUrl(raw?: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

export function bumpPatchVersion(raw: string): string {
  const clean = raw.trim();
  const match = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(clean);
  if (!match) return clean ? `${clean}.1` : "1.0.1";
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}${match[4] ?? ""}`;
}
