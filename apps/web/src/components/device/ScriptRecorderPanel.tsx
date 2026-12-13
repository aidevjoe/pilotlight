import type { DevicePlatform } from "@pilot/contracts";
import { Check, Circle, Code2, Copy, Save, Sparkles, Square, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { api } from "../../lib/api/client.js";
import type { RecordedUserGesture } from "../../lib/api/types.js";
import { type TranslateFn, translate, useI18n } from "../../lib/i18n/index.js";
import { Badge, Button } from "../ui/index.js";

export interface RecordedStep {
  id: number;
  gesture: RecordedUserGesture;
  /** 距离上一步的停顿间隔（ms），第一步为 0。 */
  delayMs: number;
  /** 若开启智能反查，在点击位置命中的 UI/OCR 文本。 */
  matchedText?: string;
  matchedSource?: "ui" | "ocr";
  resolving?: boolean;
}

export interface ScriptRecorderPanelProps {
  deviceId: string;
  platform: DevicePlatform;
  recording: boolean;
  smartLookup: boolean;
  steps: RecordedStep[];
  onToggleRecording: () => void;
  onToggleSmartLookup: () => void;
  onRemoveStep: (id: number) => void;
  onClearSteps: () => void;
  onClose?: () => void;
  inDrawer?: boolean;
  onScriptSaved?: (scriptId: string) => void;
  onNotify?: (
    title: string,
    opts?: { tone?: "info" | "success" | "danger"; detail?: string },
  ) => void;
}

function fmtNorm(v: number): string {
  return Math.max(0, Math.min(1, v)).toFixed(4);
}

function escapeJsString(s: string): string {
  return JSON.stringify(s);
}

function describeStep(step: RecordedStep, t: TranslateFn): string {
  const g = step.gesture;
  switch (g.kind) {
    case "tap":
      if (step.matchedText) {
        return t("devices.recorder.stepTapMatched", {
          text: step.matchedText,
          x: Math.round((g.nx ?? 0) * 100),
          y: Math.round((g.ny ?? 0) * 100),
        });
      }
      return t("devices.recorder.stepTap", {
        x: Math.round((g.nx ?? 0) * 100),
        y: Math.round((g.ny ?? 0) * 100),
      });
    case "swipe":
      return t("devices.recorder.stepSwipe", {
        x1: Math.round((g.nx ?? 0) * 100),
        y1: Math.round((g.ny ?? 0) * 100),
        x2: Math.round((g.nx2 ?? 0) * 100),
        y2: Math.round((g.ny2 ?? 0) * 100),
        ms: g.durationMs ?? 350,
      });
    case "back":
      return t("devices.recorder.stepBack");
    case "home":
      return t("devices.recorder.stepHome");
    case "input_text":
      return t("devices.recorder.stepInputText", { text: (g.text ?? "").slice(0, 24) });
    default:
      return t("devices.recorder.stepDefault");
  }
}

export function generateRecordedScriptCode(
  steps: RecordedStep[],
  opts: { scriptId: string; name: string; platform: DevicePlatform },
  t: TranslateFn = translate,
): string {
  const hasCoordStep = steps.some((s) => s.gesture.kind === "tap" || s.gesture.kind === "swipe");
  const lines: string[] = [
    `import { defineScript } from "@pilot/script-sdk";`,
    "",
    "export default defineScript({",
    "  meta: {",
    `    id: ${escapeJsString(opts.scriptId)},`,
    `    name: ${escapeJsString(opts.name)},`,
    `    version: "0.1.0",`,
    `    description: ${escapeJsString(t("devices.recorder.codeDesc"))},`,
    `    platforms: [${escapeJsString(opts.platform)}],`,
    `    permissions: ["device.read", "device.input", "ocr.read"],`,
    "  },",
    "  async run(ctx) {",
  ];

  if (hasCoordStep) {
    lines.push("    const { width, height } = await ctx.device.size();");
    lines.push("    const px = (nx: number) => Math.round(width * nx);");
    lines.push("    const py = (ny: number) => Math.round(height * ny);");
    lines.push("");
  }

  if (steps.length === 0) {
    lines.push(`    // ${t("devices.recorder.codeEmptyComment")}`);
  } else {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (!step) continue;
      if (i > 0 && step.delayMs >= 600) {
        const clamped = Math.min(5000, Math.max(300, Math.round(step.delayMs / 50) * 50));
        lines.push(`    await ctx.sleep(${clamped});`);
      }
      const g = step.gesture;
      if (g.kind === "tap" && g.nx !== undefined && g.ny !== undefined) {
        if (step.matchedText) {
          lines.push(
            `    // ${t("devices.recorder.codeStepTapMatched", { index: i + 1, text: step.matchedText })}`,
          );
          lines.push(
            `    if (!(await ctx.screen.click({ text: ${escapeJsString(step.matchedText)} }))) {`,
          );
          lines.push(`      await ctx.device.click(px(${fmtNorm(g.nx)}), py(${fmtNorm(g.ny)}));`);
          lines.push("    }");
        } else {
          lines.push(`    // ${t("devices.recorder.codeStepTap", { index: i + 1 })}`);
          lines.push(`    await ctx.device.click(px(${fmtNorm(g.nx)}), py(${fmtNorm(g.ny)}));`);
        }
      } else if (
        g.kind === "swipe" &&
        g.nx !== undefined &&
        g.ny !== undefined &&
        g.nx2 !== undefined &&
        g.ny2 !== undefined
      ) {
        const durSec = Math.max(0.15, Math.min(2.5, (g.durationMs ?? 350) / 1000));
        lines.push(`    // ${t("devices.recorder.codeStepSwipe", { index: i + 1 })}`);
        lines.push(
          `    await ctx.device.swipe(px(${fmtNorm(g.nx)}), py(${fmtNorm(g.ny)}), px(${fmtNorm(g.nx2)}), py(${fmtNorm(g.ny2)}), ${durSec.toFixed(2)});`,
        );
      } else if (g.kind === "back") {
        lines.push(`    // ${t("devices.recorder.codeStepBack", { index: i + 1 })}`);
        lines.push("    await ctx.device.back();");
      } else if (g.kind === "home") {
        lines.push(`    // ${t("devices.recorder.codeStepHome", { index: i + 1 })}`);
        lines.push("    await ctx.device.home();");
      } else if (g.kind === "input_text" && g.text) {
        lines.push(`    // ${t("devices.recorder.codeStepInput", { index: i + 1 })}`);
        lines.push(`    await ctx.device.inputText(${escapeJsString(g.text)});`);
      }
    }
  }

  lines.push("");
  lines.push(
    `    return { status: "done", summary: ${escapeJsString(t("devices.recorder.codeSummary"))} };`,
  );
  lines.push("  },");
  lines.push("});");
  lines.push("");
  return lines.join("\n");
}

export function ScriptRecorderPanel({
  platform,
  recording,
  smartLookup,
  steps,
  onToggleRecording,
  onToggleSmartLookup,
  onRemoveStep,
  onClearSteps,
  onClose,
  inDrawer = false,
  onScriptSaved,
  onNotify,
}: ScriptRecorderPanelProps) {
  const { t } = useI18n();
  const [scriptName, setScriptName] = useState(() => t("devices.recorder.defaultScriptName"));
  const [showCode, setShowCode] = useState(false);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);

  const generatedId = useMemo(() => {
    const slug = scriptName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return `recorded-${slug || "flow"}-${Date.now().toString(36).slice(-4)}`;
  }, [scriptName]);

  const code = useMemo(
    () =>
      generateRecordedScriptCode(
        steps,
        {
          scriptId: generatedId,
          name: scriptName.trim() || t("devices.recorder.defaultScriptName"),
          platform,
        },
        t,
      ),
    [steps, generatedId, scriptName, platform, t],
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      onNotify?.(t("devices.recorder.copiedToast"), { tone: "success" });
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      onNotify?.(t("devices.recorder.copyFailedToast"), { tone: "danger" });
    }
  };

  const handleSave = async () => {
    if (steps.length === 0 || saving) return;
    setSaving(true);
    try {
      const cleanName = scriptName.trim() || t("devices.recorder.defaultScriptName");
      const res = await api.saveScript({
        scriptId: generatedId,
        name: cleanName,
        version: "0.1.0",
        description: t("devices.recorder.savedDesc", { count: steps.length }),
        sourceCode: code,
        permissions: ["device.read", "device.input", "ocr.read"],
        platforms: [platform],
        triggerMode: "manual",
        enabled: true,
      });
      onNotify?.(t("devices.recorder.savedToast", { name: res.item.name }), {
        tone: "success",
        detail: t("devices.recorder.savedDetail"),
      });
      onScriptSaved?.(res.item.scriptId);
    } catch (err) {
      onNotify?.(t("devices.recorder.saveFailedToast"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      className={`pl-recorder-panel${inDrawer ? " pl-recorder-panel--drawer" : ""}`}
      aria-label={t("devices.recorder.panelAria")}
    >
      <div className="pl-recorder-head">
        <div className="pl-row" style={{ gap: 6, minWidth: 0 }}>
          <span className="pl-recorder-dot" data-active={recording ? "true" : undefined} />
          <strong style={{ fontSize: 12.5 }}>
            {recording ? t("devices.recorder.titleRecording") : t("devices.recorder.titleIdle")}
          </strong>
          <Badge tone={recording ? "danger" : "neutral"}>
            {t("devices.recorder.stepCount", { count: steps.length })}
          </Badge>
        </div>
        <div className="pl-row" style={{ gap: 4, flexShrink: 0 }}>
          <Button size="sm" variant={recording ? "danger" : "primary"} onClick={onToggleRecording}>
            {recording ? (
              <>
                <Square size={11} /> {t("devices.recorder.stopBtn")}
              </>
            ) : (
              <>
                <Circle size={11} /> {t("devices.recorder.resumeBtn")}
              </>
            )}
          </Button>
          <Button
            size="sm"
            variant={smartLookup ? "primary" : "ghost"}
            title={t("devices.recorder.smartLookupTitle")}
            onClick={onToggleSmartLookup}
          >
            <Sparkles size={11} />{" "}
            {smartLookup
              ? t("devices.recorder.smartLookupOn")
              : t("devices.recorder.smartLookupOff")}
          </Button>
          {!inDrawer && onClose && (
            <Button
              size="sm"
              variant="ghost"
              title={t("devices.recorder.closeTitle")}
              onClick={onClose}
            >
              <X size={12} />
            </Button>
          )}
        </div>
      </div>

      {steps.length === 0 ? (
        <div className="muted" style={{ fontSize: 12, lineHeight: 1.5 }}>
          {recording ? t("devices.recorder.emptyRecording") : t("devices.recorder.emptyIdle")}
        </div>
      ) : (
        <>
          <div className="pl-recorder-steps">
            {steps.map((step, idx) => (
              <div key={step.id} className="pl-recorder-step">
                <span className="pl-recorder-step-idx mono tabular">{idx + 1}</span>
                <div className="pl-recorder-step-body">
                  <span>{describeStep(step, t)}</span>
                  {step.resolving && (
                    <Badge tone="info" dot>
                      {t("devices.recorder.resolving")}
                    </Badge>
                  )}
                  {idx > 0 && step.delayMs >= 600 && (
                    <span className="muted mono tabular" style={{ fontSize: 11 }}>
                      +{Math.min(5000, Math.round(step.delayMs / 50) * 50)}ms
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="pl-recorder-step-del"
                  title={t("devices.recorder.deleteStepTitle")}
                  aria-label={t("devices.recorder.deleteStepAria", { index: idx + 1 })}
                  onClick={() => onRemoveStep(step.id)}
                >
                  <Trash2 size={11} />
                </button>
              </div>
            ))}
          </div>

          <div className="pl-recorder-actions">
            <input
              className="pl-input"
              style={{ flex: 1, minWidth: 110, height: 28, fontSize: 12 }}
              value={scriptName}
              onChange={(e) => setScriptName(e.target.value)}
              placeholder={t("devices.recorder.scriptNamePlaceholder")}
              aria-label={t("devices.recorder.scriptNameAria")}
            />
            <Button size="sm" onClick={() => setShowCode((v) => !v)}>
              <Code2 size={12} />{" "}
              {showCode ? t("devices.recorder.hideCode") : t("devices.recorder.previewCode")}
            </Button>
            <Button size="sm" onClick={() => void handleCopy()}>
              {copied ? <Check size={12} /> : <Copy size={12} />} {t("devices.recorder.copyBtn")}
            </Button>
            <Button size="sm" variant="primary" disabled={saving} onClick={() => void handleSave()}>
              <Save size={12} />{" "}
              {saving ? t("devices.recorder.savingBtn") : t("devices.recorder.saveBtn")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              title={t("devices.recorder.clearStepsTitle")}
              onClick={onClearSteps}
            >
              <Trash2 size={12} />
            </Button>
          </div>

          {showCode && <pre className="pl-recorder-code mono">{code}</pre>}
        </>
      )}
    </section>
  );
}
