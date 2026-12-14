import type { TargetKind } from "./target.js";

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

export const LOG_LEVEL_WEIGHT: Readonly<Record<LogLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export function meetsLogLevel(level: LogLevel, minLevel: LogLevel): boolean {
  return (LOG_LEVEL_WEIGHT[level] ?? 20) >= (LOG_LEVEL_WEIGHT[minLevel] ?? 10);
}

export const LOG_KINDS = ["log", "action", "decision", "lifecycle", "console", "step"] as const;

export type LogKind = (typeof LOG_KINDS)[number];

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

export interface LogEvent {
  seq?: number;
  ts: number;
  runId?: string;
  targetKind?: TargetKind;
  targetId?: string;
  level: LogLevel;
  kind: LogKind;
  message: string;
  reason?: string;
  step?: string;
  meta?: Record<string, unknown>;
  /** 关联的去重屏幕观测帧号（仅引用整数，不内联大体积 JSON）。 */
  frameSeq?: number;
  /** 仅当查询参数 `includeEvidence: true` 时由仓储层批量回填。 */
  screen?: ScreenEvidenceSnapshot;
}

export interface LogQueryFilter {
  runId?: string;
  targetKind?: TargetKind;
  targetId?: string;
  levels?: LogLevel[];
  minLevel?: LogLevel;
  kinds?: LogKind[];
  /** 是否包含 `debug` 级别日志；默认 false（若 `levels` 含 `debug` 或 `minLevel === "debug"` 自动开启）。 */
  includeDebug?: boolean;
  grep?: string;
  sinceSeq?: number;
  beforeSeq?: number;
  /** 可选：仅保留关联帧号 >= minFrameSeq 的日志事件。 */
  minFrameSeq?: number;
  /** 可选：仅保留关联帧号 <= maxFrameSeq 的日志事件。 */
  maxFrameSeq?: number;
  /** 排序方向：`"asc"` 从旧到新（默认），`"desc"` 从新到旧。 */
  order?: "asc" | "desc";
  limit?: number;
  /** 是否按 `frameSeq` 批量回填 `screen` 屏幕观测帧快照。 */
  includeEvidence?: boolean;
}

export interface LogQueryResult {
  items: LogEvent[];
  totalCount: number;
  hasMore: boolean;
  firstSeq?: number;
  lastSeq?: number;
}

export interface TraceEmitOptions {
  ts?: number;
  step?: string;
  reason?: string;
  meta?: Record<string, unknown>;
  /** 是否关联当前有效屏幕观测帧（默认由调用方法语义决定）。 */
  attachScreen?: boolean;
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
  debug?(message: string, meta?: Record<string, unknown>, opts?: TraceEmitOptions): void;
  info(message: string, meta?: Record<string, unknown>, opts?: TraceEmitOptions): void;
  warn(message: string, meta?: Record<string, unknown>, opts?: TraceEmitOptions): void;
  error(message: string, meta?: Record<string, unknown>, opts?: TraceEmitOptions): void;
  act(
    action: string,
    reason?: string,
    meta?: Record<string, unknown>,
    opts?: TraceEmitOptions,
  ): void;
  decide(
    decision: string,
    reason?: string,
    meta?: Record<string, unknown>,
    opts?: TraceEmitOptions,
  ): void;
  lifecycle(
    level: LogLevel,
    message: string,
    meta?: Record<string, unknown>,
    opts?: TraceEmitOptions,
  ): void;
  console?(
    level: LogLevel,
    message: string,
    meta?: Record<string, unknown>,
    opts?: TraceEmitOptions,
  ): void;
  step?(
    level: LogLevel,
    message: string,
    meta?: Record<string, unknown>,
    opts?: TraceEmitOptions,
  ): void;
}

/** 将结构化 LogEvent 格式化为人类可读的单行纯文本（供 CLI / 导出下载 / 纯文本 tail 复用）。 */
export function formatLogEventText(
  evt: LogEvent,
  options?: { includeSeq?: boolean; includeMeta?: boolean },
): string {
  const timeText = new Date(evt.ts).toISOString();
  const seqPrefix =
    options?.includeSeq !== false ? `${String(evt.seq ?? 0).padStart(6, " ")} ` : "";
  const levelTag = evt.level.toUpperCase().padEnd(5, " ");
  const kindTag = evt.kind === "log" ? "" : ` [${evt.kind}]`;
  const stepTag = evt.step ? ` <${evt.step}>` : "";
  const reasonPart = evt.reason ? ` — ${evt.reason}` : "";
  const frameTag = evt.frameSeq !== undefined ? ` [frame#${evt.frameSeq}]` : "";
  const metaPart =
    options?.includeMeta && evt.meta && Object.keys(evt.meta).length > 0
      ? ` ${JSON.stringify(evt.meta)}`
      : "";
  return `${seqPrefix}${timeText} ${levelTag}${kindTag}${stepTag} ${evt.message}${reasonPart}${frameTag}${metaPart}`;
}
