import {
  type LogEvent,
  type LogKind,
  type LogLevel,
  meetsLogLevel,
  type ScreenEvidenceNode,
  type ScreenEvidenceSnapshot,
  type TargetKind,
  type TraceEmitOptions,
  type TraceLoggerContract,
} from "@pilot/contracts";
import type { RunRepository } from "@pilot/storage";
import type { TypedEventBus } from "./event-bus.js";

/**
 * 屏幕观测与决策日志之间的最大有效间隔。
 * 点击/滑动/返回等会主动触发 invalidateScreenEvidence；若仅等待超时未重读屏，超过 8 秒即不再复用旧帧。
 */
const SCREEN_EVIDENCE_TTL_MS = 8_000;

export interface TraceLoggerOptions {
  runId?: string;
  targetKind?: TargetKind;
  targetId?: string;
  runRepo?: RunRepository;
  eventBus?: TypedEventBus;
  /** 最低采集/广播日志级别，默认 `"debug"`。 */
  minLevel?: LogLevel;
}

export class TraceLogger implements TraceLoggerContract {
  private readonly runId?: string;
  private readonly targetKind?: TargetKind;
  private readonly targetId?: string;
  private readonly runRepo?: RunRepository;
  private readonly eventBus?: TypedEventBus;
  private readonly minLevel: LogLevel;
  private frameSeq = 0;
  private latestScreen?: ScreenEvidenceSnapshot;
  private latestScreenPersisted = false;

  constructor(options: TraceLoggerOptions = {}) {
    this.runId = options.runId;
    this.targetKind = options.targetKind;
    this.targetId = options.targetId;
    this.runRepo = options.runRepo;
    this.eventBus = options.eventBus;
    this.minLevel = options.minLevel ?? "debug";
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
    this.latestScreenPersisted = false;
  }

  invalidateScreenEvidence(): void {
    this.latestScreen = undefined;
    this.latestScreenPersisted = false;
  }

  /**
   * 惰性去重落盘：仅当本帧确实被日志事件引用时才写入 `run_screen_frames` 一次，
   * 事件本身只携带整数 `frameSeq` 引用，SSE 广播与日志行均不内联大体积画面 JSON。
   */
  private resolveScreenFrameSeq(attachScreen: boolean): number | undefined {
    if (!attachScreen || !this.latestScreen) {
      return undefined;
    }
    if (Date.now() - this.latestScreen.capturedAt > SCREEN_EVIDENCE_TTL_MS) {
      return undefined;
    }
    if (!this.latestScreenPersisted) {
      if (this.runRepo && this.runId) {
        this.runRepo.saveScreenFrame(this.runId, this.latestScreen);
      }
      this.latestScreenPersisted = true;
    }
    return this.latestScreen.frameSeq;
  }

  private emit(
    level: LogLevel,
    kind: LogKind,
    message: string,
    meta?: Record<string, unknown>,
    opts?: TraceEmitOptions,
    defaultAttachScreen = false,
  ): LogEvent | undefined {
    if (kind !== "lifecycle" && !meetsLogLevel(level, this.minLevel)) {
      return undefined;
    }
    const mergedMeta =
      meta || opts?.meta
        ? {
            ...(meta ?? {}),
            ...(opts?.meta ?? {}),
          }
        : undefined;
    const cleanMeta = mergedMeta && Object.keys(mergedMeta).length > 0 ? mergedMeta : undefined;
    const attachScreen = opts?.attachScreen ?? defaultAttachScreen;
    const frameSeq = this.resolveScreenFrameSeq(attachScreen);

    const baseEvent: LogEvent = {
      ts: typeof opts?.ts === "number" && Number.isFinite(opts.ts) ? opts.ts : Date.now(),
      runId: this.runId,
      targetKind: this.targetKind,
      targetId: this.targetId,
      level,
      kind,
      message,
      ...(opts?.reason ? { reason: opts.reason } : {}),
      ...(opts?.step ? { step: opts.step } : {}),
      ...(cleanMeta ? { meta: cleanMeta } : {}),
      ...(frameSeq !== undefined ? { frameSeq } : {}),
    };
    const stored = this.runRepo ? this.runRepo.appendEvent(baseEvent) : baseEvent;
    this.eventBus?.emit("log", stored);
    return stored;
  }

  debug(message: string, meta?: Record<string, unknown>, opts?: TraceEmitOptions): void {
    this.emit("debug", "log", message, meta, opts, true);
  }

  info(message: string, meta?: Record<string, unknown>, opts?: TraceEmitOptions): void {
    this.emit("info", "log", message, meta, opts, false);
  }

  warn(message: string, meta?: Record<string, unknown>, opts?: TraceEmitOptions): void {
    this.emit("warn", "log", message, meta, opts, false);
  }

  error(message: string, meta?: Record<string, unknown>, opts?: TraceEmitOptions): void {
    this.emit("error", "log", message, meta, opts, true);
  }

  act(
    action: string,
    reason?: string,
    meta?: Record<string, unknown>,
    opts?: TraceEmitOptions,
  ): void {
    this.emit("info", "action", action, meta, { ...opts, reason: reason ?? opts?.reason }, true);
  }

  decide(
    decision: string,
    reason?: string,
    meta?: Record<string, unknown>,
    opts?: TraceEmitOptions,
  ): void {
    this.emit(
      "info",
      "decision",
      decision,
      meta,
      { ...opts, reason: reason ?? opts?.reason },
      true,
    );
  }

  lifecycle(
    level: LogLevel,
    message: string,
    meta?: Record<string, unknown>,
    opts?: TraceEmitOptions,
  ): void {
    this.emit(level, "lifecycle", message, meta, opts, false);
  }

  console(
    level: LogLevel,
    message: string,
    meta?: Record<string, unknown>,
    opts?: TraceEmitOptions,
  ): void {
    this.emit(level, "console", message, meta, opts, false);
  }

  step(
    level: LogLevel,
    message: string,
    meta?: Record<string, unknown>,
    opts?: TraceEmitOptions,
  ): void {
    this.emit(level, "step", message, meta, opts, false);
  }
}
