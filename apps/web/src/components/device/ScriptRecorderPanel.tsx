import type { DevicePlatform } from "@pilot/contracts";
import {
  Check,
  Circle,
  Code2,
  Copy,
  Home,
  Keyboard,
  MousePointerClick,
  MoveRight,
  Save,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { api } from "../../lib/api/client.js";
import type { RecordedUserGesture } from "../../lib/api/types.js";
import { type TranslateFn, translate, useI18n } from "../../lib/i18n/index.js";
import { formatPlatform } from "../../lib/labels.js";
import { formatSelectorMatcherObject, type SelectorCandidate } from "../../lib/smart-selector.js";
import { Badge, Button, SegmentedControl, ToggleSwitch } from "../ui/index.js";

export interface RecordedStep {
  id: number;
  gesture: RecordedUserGesture;
  /** 距离上一步的停顿间隔（ms），第一步为 0。 */
  delayMs: number;
  /** 若开启智能反查，在点击位置命中的 UI/OCR 文本。 */
  matchedText?: string;
  matchedSource?: "ui" | "ocr";
  /** 智能选择器候选（含 resourceId / contentDesc / 区域消歧 / OCR 源）。 */
  selector?: SelectorCandidate;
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

type RecorderViewTab = "steps" | "code";

function fmtNorm(v: number): string {
  return Math.max(0, Math.min(1, v)).toFixed(4);
}

function escapeJsString(s: string): string {
  return JSON.stringify(s);
}

function renderStepIcon(kind: RecordedUserGesture["kind"]) {
  switch (kind) {
    case "tap":
      return <MousePointerClick size={12} aria-hidden="true" />;
    case "swipe":
      return <MoveRight size={12} aria-hidden="true" />;
    case "back":
      return <Undo2 size={12} aria-hidden="true" />;
    case "home":
      return <Home size={12} aria-hidden="true" />;
    case "input_text":
      return <Keyboard size={12} aria-hidden="true" />;
    default:
      return <Circle size={12} aria-hidden="true" />;
  }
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
        if (step.selector) {
          const matcherObj = formatSelectorMatcherObject(step.selector.matcher);
          const srcOpt = step.selector.matcher.readSource === "full" ? ', { source: "full" }' : "";
          lines.push(
            `    // ${t("devices.recorder.codeStepTapMatched", { index: i + 1, text: step.selector.displayLabel })}`,
          );
          lines.push(`    if (!(await ctx.screen.click(${matcherObj}${srcOpt}))) {`);
          lines.push(`      await ctx.device.click(px(${fmtNorm(g.nx)}), py(${fmtNorm(g.ny)}));`);
          lines.push("    }");
        } else if (step.matchedText) {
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
  const [viewTab, setViewTab] = useState<RecorderViewTab>("steps");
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

  const codeLineCount = useMemo(() => code.split("\n").length - 1, [code]);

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
        triggerMode: "standard",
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
      {/* 顶部录制控制与智能反查设置卡片 */}
      <div className="pl-recorder-toolbar-card">
        <div className="pl-recorder-head">
          <div className="pl-row" style={{ gap: 7, minWidth: 0 }}>
            <span className="pl-recorder-dot" data-active={recording ? "true" : undefined} />
            <strong className="pl-text-sm">
              {recording ? t("devices.recorder.titleRecording") : t("devices.recorder.titleIdle")}
            </strong>
            <Badge tone={recording ? "danger" : "neutral"}>
              {t("devices.recorder.stepCount", { count: steps.length })}
            </Badge>
            <Badge tone={platform === "ios" ? "info" : "amber"}>{formatPlatform(platform)}</Badge>
          </div>
          <div className="pl-row pl-gap-1-5 pl-shrink-0">
            <Button
              size="sm"
              variant={recording ? "danger" : "primary"}
              onClick={onToggleRecording}
            >
              {recording ? (
                <>
                  <Square size={11} /> {t("devices.recorder.stopBtn")}
                </>
              ) : (
                <>
                  <Circle size={11} />{" "}
                  {steps.length > 0
                    ? t("devices.recorder.resumeBtn")
                    : t("devices.recorder.startBtn")}
                </>
              )}
            </Button>
            {!inDrawer && onClose && (
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                title={t("devices.recorder.closeTitle")}
                aria-label={t("devices.recorder.closeTitle")}
                onClick={onClose}
              >
                <X size={13} />
              </Button>
            )}
          </div>
        </div>

        <div className="pl-recorder-smart-row">
          <div className="pl-row pl-gap-1-5 pl-min-w-0 pl-flex-1 pl-flex-nowrap">
            <Sparkles
              size={13}
              style={{
                color: smartLookup ? "var(--accent-primary)" : "var(--text-muted)",
                flexShrink: 0,
              }}
              aria-hidden="true"
            />
            <div className="pl-min-w-0">
              <div className="pl-text-xs pl-font-semibold">
                {smartLookup
                  ? t("devices.recorder.smartLookupOn")
                  : t("devices.recorder.smartLookupOff")}
              </div>
              <div className="muted" style={{ fontSize: "var(--text-xs)", lineHeight: 1.4 }}>
                {t("devices.recorder.smartLookupDesc")}
              </div>
            </div>
          </div>
          <ToggleSwitch
            checked={smartLookup}
            onChange={onToggleSmartLookup}
            ariaLabel={t("devices.recorder.smartLookupTitle")}
          />
        </div>
      </div>

      {steps.length === 0 ? (
        <div className="pl-recorder-empty">
          <div className="pl-recorder-empty-icon" data-recording={recording ? "true" : undefined}>
            <MousePointerClick size={20} />
          </div>
          <strong className="pl-text-base">
            {recording
              ? t("devices.recorder.emptyGuideTitleRecording")
              : t("devices.recorder.emptyGuideTitleIdle")}
          </strong>
          <p className="muted" style={{ margin: 0, fontSize: "var(--text-xs)", lineHeight: 1.5 }}>
            {recording ? t("devices.recorder.emptyRecording") : t("devices.recorder.emptyIdle")}
          </p>
          <ol className="pl-recorder-guide-list">
            <li>{t("devices.recorder.guideStep1")}</li>
            <li>{t("devices.recorder.guideStep2")}</li>
            <li>{t("devices.recorder.guideStep3")}</li>
          </ol>
          {!recording && (
            <Button variant="primary" size="sm" onClick={onToggleRecording}>
              <Circle size={11} /> {t("devices.recorder.startBtn")}
            </Button>
          )}
        </div>
      ) : (
        <>
          <div className="pl-between pl-gap-2 pl-flex-wrap">
            <SegmentedControl<RecorderViewTab>
              ariaLabel={t("devices.recorder.viewAria")}
              value={viewTab}
              onChange={setViewTab}
              options={[
                { value: "steps", label: t("devices.recorder.tabSteps", { count: steps.length }) },
                {
                  value: "code",
                  label: t("devices.recorder.tabCode", { lines: codeLineCount }),
                },
              ]}
            />
            <Button
              size="sm"
              variant="ghost"
              title={t("devices.recorder.clearStepsTitle")}
              onClick={onClearSteps}
            >
              <Trash2 size={12} /> {t("devices.recorder.clearStepsBtn")}
            </Button>
          </div>

          {viewTab === "steps" ? (
            <div className="pl-recorder-steps">
              {steps.map((step, idx) => (
                <div key={step.id} className="pl-recorder-step">
                  <span className="pl-recorder-step-idx mono tabular">{idx + 1}</span>
                  <span className="pl-recorder-step-kind">{renderStepIcon(step.gesture.kind)}</span>
                  <div className="pl-recorder-step-body">
                    <span className="pl-recorder-step-text">{describeStep(step, t)}</span>
                    {step.resolving && (
                      <Badge tone="info" dot pulse>
                        {t("devices.recorder.resolving")}
                      </Badge>
                    )}
                    {!step.resolving && step.selector ? (
                      <Badge tone={step.selector.unique ? "success" : "warn"}>
                        {step.selector.kind === "resourceId"
                          ? "ID"
                          : step.selector.kind === "contentDesc"
                            ? "DESC"
                            : step.selector.kind === "ocr"
                              ? "OCR"
                              : "UI"}
                        {step.selector.withRegion
                          ? ` + ${t("devices.tools.selectorRegionTag")}`
                          : ""}
                      </Badge>
                    ) : (
                      !step.resolving &&
                      step.matchedSource && (
                        <Badge tone={step.matchedSource === "ui" ? "success" : "info"}>
                          {step.matchedSource.toUpperCase()}
                        </Badge>
                      )
                    )}
                    {idx > 0 && step.delayMs >= 600 && (
                      <span className="pl-recorder-delay-chip mono tabular">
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
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="pl-recorder-code-wrap">
              <div className="pl-recorder-code-head">
                <div className="pl-row pl-gap-1-5 pl-min-w-0 pl-flex-nowrap">
                  <Code2 size={13} style={{ color: "var(--accent-primary)", flexShrink: 0 }} />
                  <span
                    className="mono"
                    style={{
                      fontSize: "var(--text-xs)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {generatedId}.ts
                  </span>
                </div>
                <Button size="sm" variant="ghost" onClick={() => void handleCopy()}>
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                  {copied ? t("devices.recorder.copiedBtn") : t("devices.recorder.copyBtn")}
                </Button>
              </div>
              <pre className="pl-recorder-code mono">{code}</pre>
            </div>
          )}

          {/* 底部保存区域 */}
          <div className="pl-recorder-save-box">
            <div className="pl-between pl-gap-2">
              <strong className="pl-text-sm">{t("devices.recorder.saveSectionTitle")}</strong>
              <span className="muted mono pl-text-2xs">
                {t("devices.recorder.generatedIdHint", { id: generatedId })}
              </span>
            </div>
            <div className="pl-recorder-actions">
              <input
                className="pl-input"
                style={{ flex: 1, minWidth: 150, height: 32, fontSize: "var(--text-sm)" }}
                value={scriptName}
                onChange={(e) => setScriptName(e.target.value)}
                placeholder={t("devices.recorder.scriptNamePlaceholder")}
                aria-label={t("devices.recorder.scriptNameAria")}
              />
              <Button size="sm" onClick={() => void handleCopy()}>
                {copied ? <Check size={12} /> : <Copy size={12} />}
                {copied ? t("devices.recorder.copiedBtn") : t("devices.recorder.copyBtn")}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={saving}
                onClick={() => void handleSave()}
              >
                <Save size={12} />
                {saving ? t("devices.recorder.savingBtn") : t("devices.recorder.saveBtn")}
              </Button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
