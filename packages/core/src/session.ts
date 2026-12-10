import {
  type DeviceAdapter,
  type DeviceKey,
  type NotificationEvent,
  type Observation,
  type RunStopOrigin,
  RunStoppedError,
  type ScopedKvStore,
  type ScreenReadOptions,
  type ScreenReaderContract,
  type ScreenSource,
  type SessionContext,
  type SwipeMode,
  TaskTimeoutError,
  type TextNode,
  type TraceLoggerContract,
} from "@pilot/contracts";
import { HumanLike } from "./humanlike.js";
import { normalizeText } from "./observation.js";
import { TraceLogger } from "./trace-logger.js";

export class RunControl {
  private readonly controller = new AbortController();
  private stopReason = "";
  private stopOrigin: RunStopOrigin | undefined;

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get shouldStop(): boolean {
    return this.controller.signal.aborted;
  }

  get reason(): string {
    return this.stopReason;
  }

  /** 停止来源；未停止时为 undefined。调用方应据此区分用户取消与异常中止。 */
  get origin(): RunStopOrigin | undefined {
    return this.stopOrigin;
  }

  get stoppedByUser(): boolean {
    return this.stopOrigin === "user";
  }

  stop(reason = "Stopped by user", origin: RunStopOrigin = "internal"): void {
    if (this.controller.signal.aborted) {
      return;
    }
    this.stopReason = reason;
    this.stopOrigin = origin;
    this.controller.abort(new RunStoppedError(undefined, reason, origin));
  }

  check(runId?: string): void {
    if (this.controller.signal.aborted) {
      throw new RunStoppedError(
        runId,
        this.stopReason || "Task stopped",
        this.stopOrigin ?? "internal",
      );
    }
  }
}

export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export async function defaultCancellableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    if (signal?.aborted) {
      throw new RunStoppedError();
    }
    return;
  }
  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new RunStoppedError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new RunStoppedError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function pageTextKey(observation: Observation): string {
  return observation.nodes
    .map((node) => normalizeText(node.text))
    .filter(Boolean)
    .join("|");
}

export interface SettleOptions {
  maxWaitMs?: number;
  floorMs?: number;
  probeIntervalMs?: number;
  maxFrames?: number;
}

export interface ReadUntilOptions {
  budgetMs?: number;
  intervalMs?: number;
  maxFrames?: number;
  source?: ScreenSource;
  why?: string;
}

export interface AutomationSessionOptions {
  deviceId: string;
  runId: string;
  device: DeviceAdapter;
  screen: ScreenReaderContract;
  trace?: TraceLoggerContract;
  kv?: ScopedKvStore;
  notifyFn?: (event: Omit<NotificationEvent, "deviceId" | "runId" | "ts">) => Promise<void>;
  control?: RunControl;
  humanLike?: HumanLike;
  dryRun?: boolean;
  budgetMs?: number;
  sleepFn?: SleepFn;
}

type FullVisualReader = ScreenReaderContract & {
  readPageAndVisual?(signal?: AbortSignal): Promise<readonly [Observation, Observation]>;
};

export class AutomationSession implements SessionContext {
  readonly deviceId: string;
  readonly runId: string;
  readonly device: DeviceAdapter;
  readonly screen: ScreenReaderContract;
  readonly trace: TraceLoggerContract;
  readonly kv: ScopedKvStore;
  readonly control: RunControl;
  readonly humanLike: HumanLike;
  readonly dryRun: boolean;

  private readonly notifyFn: (
    event: Omit<NotificationEvent, "deviceId" | "runId" | "ts">,
  ) => Promise<void>;
  private readonly sleepFn: SleepFn;
  private budgetDeadlineMs?: number;
  private taskStartedAtMs = 0;
  private taskDeadlineMs = 0;
  private lastImageByteKey?: string;

  constructor(options: AutomationSessionOptions) {
    this.deviceId = options.deviceId;
    this.runId = options.runId;
    this.device = options.device;
    this.screen = options.screen;
    this.trace =
      options.trace ?? new TraceLogger({ runId: options.runId, deviceId: options.deviceId });
    this.kv = options.kv ?? {
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
    };
    this.notifyFn = options.notifyFn ?? (async () => {});
    this.control = options.control ?? new RunControl();
    this.humanLike = options.humanLike ?? new HumanLike({ enabled: false });
    this.dryRun = options.dryRun ?? false;
    this.sleepFn = options.sleepFn ?? defaultCancellableSleep;
    if (options.budgetMs && options.budgetMs > 0) {
      this.capBudget(options.budgetMs);
    }
  }

  get signal(): AbortSignal {
    return this.control.signal;
  }

  capBudget(budgetMs: number): void {
    const nextDeadline = Date.now() + Math.max(100, budgetMs);
    this.budgetDeadlineMs =
      this.budgetDeadlineMs === undefined
        ? nextDeadline
        : Math.min(this.budgetDeadlineMs, nextDeadline);
    this.taskDeadlineMs =
      this.taskDeadlineMs > 0 ? Math.min(this.taskDeadlineMs, nextDeadline) : nextDeadline;
  }

  taskElapsedMs(): number {
    return this.taskStartedAtMs > 0 ? Math.max(0, Date.now() - this.taskStartedAtMs) : 0;
  }

  taskRemainingMs(): number | undefined {
    const limits = [this.budgetDeadlineMs, this.taskDeadlineMs || undefined].filter(
      (v): v is number => v !== undefined && v > 0,
    );
    if (limits.length === 0) {
      return undefined;
    }
    return Math.max(0, Math.min(...limits) - Date.now());
  }

  withinBudget(requestedMs: number): number {
    const rem = this.taskRemainingMs();
    if (rem === undefined) {
      return requestedMs;
    }
    if (rem <= 0) {
      throw new TaskTimeoutError("Task exceeded time budget", this.taskElapsedMs());
    }
    return Math.min(requestedMs, rem);
  }

  checkGuard(label = "session"): void {
    this.control.check(this.runId);
    const now = Date.now();
    if (this.budgetDeadlineMs !== undefined && now >= this.budgetDeadlineMs) {
      throw new TaskTimeoutError(label, this.taskElapsedMs());
    }
    if (this.taskDeadlineMs > 0 && now >= this.taskDeadlineMs) {
      throw new TaskTimeoutError(label, this.taskElapsedMs());
    }
  }

  async notify(event: Omit<NotificationEvent, "deviceId" | "runId" | "ts">): Promise<void> {
    await this.notifyFn(event);
  }

  async sleep(ms: number): Promise<void> {
    this.checkGuard("sleep");
    const bounded = this.withinBudget(ms);
    await this.sleepFn(bounded, this.signal);
    this.checkGuard("sleep");
  }

  async wait(ms: number, _why = ""): Promise<void> {
    const actualMs = this.humanLike.jitterDelayMs(ms);
    await this.sleep(actualMs);
  }

  async read(options?: ScreenReadOptions): Promise<Observation> {
    this.checkGuard("read");
    const obs = await this.screen.read({ ...options, signal: this.signal });
    this.trace.recordScreenEvidence?.(obs);
    this.rememberFrameBytes(obs);
    this.checkGuard("read");
    return obs;
  }

  async readVisual(): Promise<Observation> {
    this.checkGuard("readVisual");
    const obs = await this.screen.read({ source: "ocr", signal: this.signal });
    this.trace.recordScreenEvidence?.(obs);
    this.checkGuard("readVisual");
    return obs;
  }

  async readPage(): Promise<Observation> {
    return await this.read({ source: "full" });
  }

  async readPageWithVisual(): Promise<readonly [Observation, Observation]> {
    this.checkGuard("readPageWithVisual");
    const reader = this.screen as FullVisualReader;
    if (typeof reader.readPageAndVisual === "function") {
      const [full, visual] = await reader.readPageAndVisual(this.signal);
      this.trace.recordScreenEvidence?.(full);
      this.rememberFrameBytes(full);
      this.checkGuard("readPageWithVisual");
      return [full, visual];
    }
    const full = await this.readPage();
    return [full, full];
  }

  private rememberFrameBytes(obs: Observation): void {
    if (!obs.image || obs.image.byteLength === 0) {
      return;
    }
    // 抽样指纹避免整图哈希开销
    const step = Math.max(1, Math.floor(obs.image.byteLength / 64));
    let acc = `${obs.image.byteLength}:`;
    for (let i = 0; i < obs.image.byteLength; i += step) {
      acc += (obs.image[i] ?? 0).toString(16);
    }
    this.lastImageByteKey = acc;
  }

  async click(x: number, y: number): Promise<void> {
    this.checkGuard("click");
    if (this.dryRun) {
      return;
    }
    const thinkMs = this.humanLike.thinkDelayMs();
    if (thinkMs > 0) {
      await this.sleep(thinkMs);
    }
    await this.device.click(x, y);
    this.trace.invalidateScreenEvidence?.();
    const afterMs = this.humanLike.afterClickDelayMs();
    if (afterMs > 0) {
      await this.sleep(afterMs);
    }
  }

  async clickNode(node: TextNode): Promise<void> {
    const [x, y] = this.humanLike.planClick(node);
    await this.click(x, y);
  }

  async swipe(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationSec = 0.5,
    mode: SwipeMode = "fling",
  ): Promise<void> {
    this.checkGuard("swipe");
    if (this.dryRun) {
      return;
    }
    if (this.humanLike.enabled) {
      const pts = this.humanLike.bezierSwipe(x1, y1, x2, y2);
      await this.device.swipePoints(pts, durationSec, mode);
      this.trace.invalidateScreenEvidence?.();
      return;
    }
    await this.device.swipe(x1, y1, x2, y2, durationSec, mode);
    this.trace.invalidateScreenEvidence?.();
  }

  async back(): Promise<void> {
    this.checkGuard("back");
    if (!this.dryRun) {
      await this.device.back();
      this.trace.invalidateScreenEvidence?.();
    }
  }

  async pressKey(key: DeviceKey): Promise<void> {
    this.checkGuard("pressKey");
    if (!this.dryRun) {
      await this.device.pressKey(key);
      this.trace.invalidateScreenEvidence?.();
    }
  }

  async startApp(packageName: string): Promise<void> {
    this.checkGuard("startApp");
    if (!this.dryRun) {
      await this.device.startApp(packageName);
      this.trace.invalidateScreenEvidence?.();
    }
  }

  async startUrl(url: string, packageName?: string): Promise<void> {
    this.checkGuard("startUrl");
    if (!this.dryRun) {
      await this.device.startUrl(url, packageName);
      this.trace.invalidateScreenEvidence?.();
    }
  }

  async inputText(text: string): Promise<void> {
    this.checkGuard("inputText");
    if (!this.dryRun) {
      await this.device.inputText(text);
      this.trace.invalidateScreenEvidence?.();
    }
  }

  async settle(options: SettleOptions = {}): Promise<Observation> {
    const maxWaitMs = options.maxWaitMs ?? 2_500;
    const floorMs = options.floorMs ?? 250;
    const probeIntervalMs = options.probeIntervalMs ?? 250;
    const maxFrames = Math.max(2, options.maxFrames ?? 12);

    const deadline = Date.now() + maxWaitMs;
    if (floorMs > 0) {
      await this.sleep(floorMs);
    }

    let prevObs = await this.read();
    let prevKey = pageTextKey(prevObs);
    let prevByteKey = this.lastImageByteKey;

    for (let frame = 1; frame < maxFrames; frame++) {
      this.checkGuard("settle");
      if (Date.now() >= deadline) {
        return prevObs;
      }
      await this.sleep(probeIntervalMs);
      const nextObs = await this.read();
      const nextKey = pageTextKey(nextObs);
      const nextByteKey = this.lastImageByteKey;
      if ((nextKey && nextKey === prevKey) || (nextByteKey && nextByteKey === prevByteKey)) {
        return nextObs;
      }
      prevObs = nextObs;
      prevKey = nextKey;
      prevByteKey = nextByteKey;
    }

    return prevObs;
  }

  async clickAndSettle(node: TextNode, options: SettleOptions = {}): Promise<Observation> {
    await this.clickNode(node);
    return await this.settle(options);
  }

  async readUntil(
    predicate: (obs: Observation) => boolean,
    options: ReadUntilOptions = {},
  ): Promise<Observation> {
    if (options.why) {
      const sec = ((options.budgetMs ?? 3_000) / 1000).toFixed(1);
      this.trace.act(`Wait for page ready (max ${sec}s)`, options.why);
    }
    const budgetMs = options.budgetMs ?? 3_000;
    const intervalMs = options.intervalMs ?? 300;
    const maxFrames = Math.max(1, options.maxFrames ?? 10);
    const deadline = Date.now() + budgetMs;

    let latest = await this.read({ source: options.source });
    if (predicate(latest)) {
      return latest;
    }

    for (let frame = 1; frame < maxFrames; frame++) {
      this.checkGuard("readUntil");
      if (Date.now() >= deadline) {
        return latest;
      }
      await this.sleep(intervalMs);
      latest = await this.read({ source: options.source });
      if (predicate(latest)) {
        return latest;
      }
    }

    return latest;
  }

  async browse(seconds: number, intervalSec = 1.5): Promise<void> {
    const size = await this.device.getDisplaySize();
    const x = Math.round(size.width * 0.5);
    const yStart = Math.round(size.height * 0.72);
    const yEnd = Math.round(size.height * 0.34);

    const totalMs = Math.max(500, seconds * 1000);
    const stepMs = Math.max(300, intervalSec * 1000);
    const maxSteps = Math.max(1, Math.ceil(totalMs / stepMs) + 2);
    const deadline = Date.now() + totalMs;

    for (let i = 0; i < maxSteps && Date.now() < deadline; i++) {
      this.checkGuard("browse");
      await this.swipe(x, yStart, x, yEnd, 0.4);
      const remaining = deadline - Date.now();
      if (remaining > 0) {
        await this.sleep(Math.min(stepMs, remaining));
      }
    }
  }
}
