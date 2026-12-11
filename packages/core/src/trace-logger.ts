import type {
  LogEvent,
  LogLevel,
  ScreenEvidenceNode,
  ScreenEvidenceSnapshot,
  TargetKind,
  TraceLoggerContract,
  TracePhase,
} from "@pilot/contracts";
import type { RunRepository } from "@pilot/storage";
import type { TypedEventBus } from "./event-bus.js";

/**
 * 屏幕观测与决策日志之间的最大有效间隔。
 * 点击/滑动/返回等会主动触发 invalidateScreenEvidence；若仅等待超时未重读屏，超过 8 秒即不再复用旧帧。
 */
const SCREEN_EVIDENCE_TTL_MS = 8_000;

const LEVEL_ICONS: Record<LogLevel, string> = {
  debug: "🔍",
  progress: "✅",
  success: "✅",
  task: "✅",
  patrol: "✅",
  skip: "✅",
  warn: "⚠",
  error: "❌",
  interrupt: "❌",
  info: "ℹ️",
  decide: "ℹ️",
};

const TASK_PHASES = new Set<TracePhase>(["start", "task_start", "finish", "interrupt"]);
const RESULT_PHASES = new Set<TracePhase>(["success"]);

const PACKAGE_AND_ACTIVITY_LABELS: Record<string, string> = {
  "com.android.systemui": "System UI",
};

export function translateLogText(text: string): string {
  let out = text;
  for (const [raw, human] of Object.entries(PACKAGE_AND_ACTIVITY_LABELS)) {
    out = out.replaceAll(raw, human);
  }
  return out;
}

export function decorateLogLine(text: string, level: LogLevel, phase: TracePhase): string {
  const icon = LEVEL_ICONS[level] ?? "ℹ️";
  const symbol = TASK_PHASES.has(phase) ? "●" : RESULT_PHASES.has(phase) ? "└" : "·";
  return `${icon} ${symbol} ${translateLogText(text)}`;
}

export interface TraceLoggerOptions {
  runId?: string;
  targetKind?: TargetKind;
  targetId?: string;
  runRepo?: RunRepository;
  eventBus?: TypedEventBus;
}

export class TraceLogger implements TraceLoggerContract {
  private readonly runId?: string;
  private readonly targetKind?: TargetKind;
  private readonly targetId?: string;
  private readonly runRepo?: RunRepository;
  private readonly eventBus?: TypedEventBus;
  private frameSeq = 0;
  private latestScreen?: ScreenEvidenceSnapshot;

  constructor(options: TraceLoggerOptions = {}) {
    this.runId = options.runId;
    this.targetKind = options.targetKind;
    this.targetId = options.targetId;
    this.runRepo = options.runRepo;
    this.eventBus = options.eventBus;
  }

  recordScreenEvidence(obs: {
    packageName: string;
    source: string;
    width: number;
    height: number;
    capturedAt: number;
    nodes: ReadonlyArray<ScreenEvidenceNode>;
    unpositionedText?: ReadonlyArray<string>;
  }): void {
    this.frameSeq += 1;
    const compactNodes: ScreenEvidenceNode[] = [];
    for (const node of obs.nodes) {
      const cleanText = node.text.trim();
      if (!cleanText) continue;
      compactNodes.push({
        text: cleanText,
        source: node.source,
        bounds: node.bounds,
        ...(node.score !== undefined ? { score: Number(node.score.toFixed(2)) } : {}),
        ...(node.resourceId ? { resourceId: node.resourceId } : {}),
      });
    }
    const unpositionedText: string[] = [];
    for (const line of obs.unpositionedText ?? []) {
      const cleanText = line.trim();
      if (cleanText) {
        unpositionedText.push(cleanText);
      }
    }
    this.latestScreen = {
      frameSeq: this.frameSeq,
      capturedAt: obs.capturedAt || Date.now(),
      packageName: obs.packageName,
      source: obs.source,
      screenSize: `${obs.width}x${obs.height}`,
      nodeCount: compactNodes.length,
      nodes: compactNodes,
      ...(unpositionedText.length > 0 ? { unpositionedText } : {}),
    };
  }

  invalidateScreenEvidence(): void {
    this.latestScreen = undefined;
  }

  private currentScreenMachine(): Record<string, unknown> | undefined {
    if (!this.latestScreen) {
      return undefined;
    }
    if (Date.now() - this.latestScreen.capturedAt > SCREEN_EVIDENCE_TTL_MS) {
      return undefined;
    }
    return { screen: this.latestScreen };
  }

  private emit(
    level: LogLevel,
    phase: TracePhase,
    rawText: string,
    detail?: Record<string, unknown>,
    machine?: Record<string, unknown>,
  ): LogEvent {
    const baseEvent: LogEvent = {
      ts: Date.now(),
      runId: this.runId,
      targetKind: this.targetKind,
      targetId: this.targetId,
      level,
      phase,
      line: decorateLogLine(rawText, level, phase),
      detail,
      machine: machine && Object.keys(machine).length > 0 ? machine : undefined,
    };
    const stored = this.runRepo ? this.runRepo.appendEvent(baseEvent) : baseEvent;
    this.eventBus?.emit("log", stored);
    return stored;
  }

  debug(message: string, detail?: Record<string, unknown>): void {
    this.emit("debug", "machine", message, detail, this.currentScreenMachine());
  }

  act(action: string, reason: string, detail?: Record<string, unknown>): void {
    this.emit(
      "progress",
      "step",
      `${action} | reason: ${reason}`,
      detail,
      this.currentScreenMachine(),
    );
  }

  decide(decision: string, reason: string, detail?: Record<string, unknown>): void {
    this.emit(
      "decide",
      "decide",
      `Decision: ${decision} | reason: ${reason}`,
      detail,
      this.currentScreenMachine(),
    );
  }

  note(message: string, detail?: Record<string, unknown>): void {
    this.emit("info", "step", message, detail);
  }

  block(phase: TracePhase, title: string, next?: string, detail?: Record<string, unknown>): void {
    const level: LogLevel =
      phase === "error" || phase === "interrupt"
        ? "error"
        : phase === "warn"
          ? "warn"
          : phase === "success"
            ? "success"
            : "task";
    const text = next ? `${title} | next: ${next}` : title;
    this.emit(level, phase, text, detail, this.currentScreenMachine());
  }

  warn(message: string, detail?: Record<string, unknown>): void {
    this.emit("warn", "warn", message, detail, this.currentScreenMachine());
  }

  error(message: string, detail?: Record<string, unknown>): void {
    this.emit("error", "error", message, detail, this.currentScreenMachine());
  }
}
