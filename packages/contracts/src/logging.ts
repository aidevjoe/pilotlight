import type { TargetKind } from "./target.js";

export const LOG_LEVELS = [
  "debug",
  "info",
  "progress",
  "success",
  "skip",
  "warn",
  "error",
  "interrupt",
  "decide",
  "task",
  "patrol",
] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

export type TracePhase =
  | "start"
  | "step"
  | "task_start"
  | "decide"
  | "progress"
  | "success"
  | "skip"
  | "wait"
  | "warn"
  | "error"
  | "interrupt"
  | "finish"
  | "detail"
  | "machine";

export interface LogEvent {
  seq?: number;
  ts: number;
  runId?: string;
  targetKind?: TargetKind;
  targetId?: string;
  level: LogLevel;
  phase: TracePhase;
  line: string;
  detail?: Record<string, unknown>;
  children?: string[];
  machine?: Record<string, unknown>;
}

export interface ScreenEvidenceNode {
  text: string;
  source: "ui" | "ocr" | "mixed";
  bounds: readonly [number, number, number, number];
  score?: number;
  resourceId?: string;
  className?: string;
}

export interface ScreenEvidenceSnapshot {
  frameSeq: number;
  capturedAt: number;
  packageName: string;
  source: string;
  screenSize: string;
  /** 过滤空白后保留的有坐标节点数。 */
  nodeCount: number;
  nodes: ScreenEvidenceNode[];
  /** OCR 未返回坐标的纯文本行，同样过滤空白后全部保留。 */
  unpositionedText?: string[];
}

export interface LogQueryFilter {
  runId?: string;
  targetKind?: TargetKind;
  targetId?: string;
  levels?: LogLevel[];
  grep?: string;
  sinceSeq?: number;
  limit?: number;
  includeMachine?: boolean;
}

export interface TraceLoggerContract {
  recordScreenEvidence?(obs: {
    packageName: string;
    source: string;
    width: number;
    height: number;
    capturedAt: number;
    nodes: ReadonlyArray<ScreenEvidenceNode>;
    unpositionedText?: ReadonlyArray<string>;
  }): void;
  /** 屏幕状态发生变化（点击/滑动/返回/输入等）后立即清空当前帧证据，避免后续决策误挂旧画面。 */
  invalidateScreenEvidence?(): void;
  debug?(message: string, detail?: Record<string, unknown>): void;
  act(action: string, reason: string, detail?: Record<string, unknown>): void;
  decide(decision: string, reason: string, detail?: Record<string, unknown>): void;
  note(message: string, detail?: Record<string, unknown>): void;
  block(phase: TracePhase, title: string, next?: string, detail?: Record<string, unknown>): void;
  warn(message: string, detail?: Record<string, unknown>): void;
  error(message: string, detail?: Record<string, unknown>): void;
}
