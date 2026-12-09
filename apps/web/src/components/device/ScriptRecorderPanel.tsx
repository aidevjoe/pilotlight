import type { DevicePlatform } from "@pilot/contracts";
import { Check, Circle, Code2, Copy, Save, Sparkles, Square, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { api } from "../../lib/api/client.js";
import type { RecordedUserGesture } from "../../lib/api/types.js";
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
  onClose: () => void;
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

function describeStep(step: RecordedStep): string {
  const g = step.gesture;
  switch (g.kind) {
    case "tap":
      if (step.matchedText) {
        return `点击「${step.matchedText}」(${Math.round((g.nx ?? 0) * 100)}%, ${Math.round((g.ny ?? 0) * 100)}%)`;
      }
      return `点击 (${Math.round((g.nx ?? 0) * 100)}%, ${Math.round((g.ny ?? 0) * 100)}%)`;
    case "swipe":
      return `滑动 (${Math.round((g.nx ?? 0) * 100)}%,${Math.round((g.ny ?? 0) * 100)}%) → (${Math.round((g.nx2 ?? 0) * 100)}%,${Math.round((g.ny2 ?? 0) * 100)}%) · ${g.durationMs ?? 350}ms`;
    case "back":
      return "返回上一页";
    case "home":
      return "返回桌面 (Home)";
    case "input_text":
      return `输入文本「${(g.text ?? "").slice(0, 24)}」`;
    default:
      return "操作";
  }
}

export function generateRecordedScriptCode(
  steps: RecordedStep[],
  opts: { scriptId: string; name: string; platform: DevicePlatform },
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
    `    description: "通过投屏手操录制自动生成的脚本骨架，可按需补充条件判断与异常处理。",`,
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
    lines.push("    // 在投屏画面上点击、滑动或按键后，这里会自动生成对应步骤代码");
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
            `    // 步骤 ${i + 1}: 优先按文本点击「${step.matchedText}」，未命中则回退坐标`,
          );
          lines.push(
            `    if (!(await ctx.screen.click({ text: ${escapeJsString(step.matchedText)} }))) {`,
          );
          lines.push(`      await ctx.device.click(px(${fmtNorm(g.nx)}), py(${fmtNorm(g.ny)}));`);
          lines.push("    }");
        } else {
          lines.push(`    // 步骤 ${i + 1}: 点击`);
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
        lines.push(`    // 步骤 ${i + 1}: 滑动`);
        lines.push(
          `    await ctx.device.swipe(px(${fmtNorm(g.nx)}), py(${fmtNorm(g.ny)}), px(${fmtNorm(g.nx2)}), py(${fmtNorm(g.ny2)}), ${durSec.toFixed(2)});`,
        );
      } else if (g.kind === "back") {
        lines.push(`    // 步骤 ${i + 1}: 返回`);
        lines.push("    await ctx.device.back();");
      } else if (g.kind === "home") {
        lines.push(`    // 步骤 ${i + 1}: 返回桌面`);
        lines.push("    await ctx.device.home();");
      } else if (g.kind === "input_text" && g.text) {
        lines.push(`    // 步骤 ${i + 1}: 输入文本`);
        lines.push(`    await ctx.device.inputText(${escapeJsString(g.text)});`);
      }
    }
  }

  lines.push("");
  lines.push(`    return { status: "done", summary: "录制流程执行完成" };`);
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
  onScriptSaved,
  onNotify,
}: ScriptRecorderPanelProps) {
  const [scriptName, setScriptName] = useState("录制脚本");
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
      generateRecordedScriptCode(steps, {
        scriptId: generatedId,
        name: scriptName.trim() || "录制脚本",
        platform,
      }),
    [steps, generatedId, scriptName, platform],
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      onNotify?.("已复制脚本骨架代码", { tone: "success" });
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      onNotify?.("复制失败，请手动展开代码复制", { tone: "danger" });
    }
  };

  const handleSave = async () => {
    if (steps.length === 0 || saving) return;
    setSaving(true);
    try {
      const cleanName = scriptName.trim() || "录制脚本";
      const res = await api.saveScript({
        scriptId: generatedId,
        name: cleanName,
        version: "0.1.0",
        description: `由投屏手操录制生成（共 ${steps.length} 步）`,
        sourceCode: code,
        permissions: ["device.read", "device.input", "ocr.read"],
        platforms: [platform],
        triggerMode: "manual",
        enabled: true,
      });
      onNotify?.(`已保存脚本「${res.item.name}」`, {
        tone: "success",
        detail: "可在自动化库中继续编辑条件判断与定时任务",
      });
      onScriptSaved?.(res.item.scriptId);
    } catch (err) {
      onNotify?.("保存脚本失败", {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="pl-recorder-panel" aria-label="手操录制面板">
      <div className="pl-recorder-head">
        <div className="pl-row" style={{ gap: 6, minWidth: 0 }}>
          <span className="pl-recorder-dot" data-active={recording ? "true" : undefined} />
          <strong style={{ fontSize: 12.5 }}>{recording ? "正在录制手操步骤" : "手操录制"}</strong>
          <Badge tone={recording ? "danger" : "neutral"}>{steps.length} 步</Badge>
        </div>
        <div className="pl-row" style={{ gap: 4, flexShrink: 0 }}>
          <Button size="sm" variant={recording ? "danger" : "primary"} onClick={onToggleRecording}>
            {recording ? (
              <>
                <Square size={11} /> 停止录制
              </>
            ) : (
              <>
                <Circle size={11} /> 继续录制
              </>
            )}
          </Button>
          <Button
            size="sm"
            variant={smartLookup ? "primary" : "ghost"}
            title="点击画面时顺带反查附近的 UI / OCR 文案，自动生成文本定位 + 坐标兜底代码"
            onClick={onToggleSmartLookup}
          >
            <Sparkles size={11} /> 文案反查{smartLookup ? "开" : "关"}
          </Button>
          <Button size="sm" variant="ghost" title="收起录制面板" onClick={onClose}>
            <X size={12} />
          </Button>
        </div>
      </div>

      {steps.length === 0 ? (
        <div className="muted" style={{ fontSize: 12, lineHeight: 1.5 }}>
          {recording
            ? "直接在上方投屏画面点击、滑动、按返回/Home 或粘贴文本，每一步操作将自动记录。"
            : "点击「继续录制」后在投屏上操作即可生成可编辑的 Pilotlight 脚本骨架。"}
        </div>
      ) : (
        <>
          <div className="pl-recorder-steps">
            {steps.map((step, idx) => (
              <div key={step.id} className="pl-recorder-step">
                <span className="pl-recorder-step-idx mono tabular">{idx + 1}</span>
                <div className="pl-recorder-step-body">
                  <span>{describeStep(step)}</span>
                  {step.resolving && (
                    <Badge tone="info" dot>
                      识别文案…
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
                  title="删除此步骤"
                  aria-label={`删除第 ${idx + 1} 步`}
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
              placeholder="脚本名称"
              aria-label="录制脚本名称"
            />
            <Button size="sm" onClick={() => setShowCode((v) => !v)}>
              <Code2 size={12} /> {showCode ? "隐藏代码" : "预览代码"}
            </Button>
            <Button size="sm" onClick={() => void handleCopy()}>
              {copied ? <Check size={12} /> : <Copy size={12} />} 复制
            </Button>
            <Button size="sm" variant="primary" disabled={saving} onClick={() => void handleSave()}>
              <Save size={12} /> {saving ? "保存中…" : "保存为脚本"}
            </Button>
            <Button size="sm" variant="ghost" title="清空步骤" onClick={onClearSteps}>
              <Trash2 size={12} />
            </Button>
          </div>

          {showCode && <pre className="pl-recorder-code mono">{code}</pre>}
        </>
      )}
    </div>
  );
}
