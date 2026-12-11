import {
  type Bounds,
  type DeviceAdapter,
  type DeviceKey,
  type DisplaySize,
  IOS_DEVICE_KEYS,
  type OcrBackend,
  type OcrRecognition,
  type OcrRecognizeOptions,
  type PlatformAdapter,
  type ScannedDevice,
  type SwipeMode,
  type TextNode,
} from "@pilot/contracts";
import { sha256Bytes } from "../bytes-hash.js";
import { OcrError } from "../ocr/errors.js";
import {
  DEFAULT_MDNS_BROWSE_TIMEOUT_MS,
  type SwiptDiscoveredService,
  type SwiptMdnsBrowser,
  browseSwiptMdns,
  slugifySwiptLabel,
} from "./mdns-browser.js";
import {
  SwiptClient,
  SwiptError,
  resolveSwiptTarget,
  sanitizeSwiptAddress,
} from "./swipt-client.js";

const UNLOCK_TIMEOUT_MS = 8_000;

/** input.drag 的时序：先按住 pressMs，再用 durationMs 以 ease-out 滑到终点。 */
function dragTiming(durationSec: number): { pressMs: number; durationMs: number } {
  const totalMs = Math.max(1, Math.round(durationSec * 1000));
  const pressMs = Math.min(200, Math.max(80, Math.round(totalMs * 0.2)));
  // Swipt 的 DragPath 要求移动段至少 40ms。
  const durationMs = Math.max(40, totalMs - pressMs);
  return { pressMs, durationMs };
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function pixelBounds(frame: readonly number[], scale: number): Bounds {
  const x = Number(frame[0] ?? 0);
  const y = Number(frame[1] ?? 0);
  const w = Number(frame[2] ?? 0);
  const h = Number(frame[3] ?? 0);
  return [
    Math.round(x * scale),
    Math.round(y * scale),
    Math.round((x + w) * scale),
    Math.round((y + h) * scale),
  ];
}

function readPngSize(bytes: Uint8Array): DisplaySize | undefined {
  // PNG 头部：8 字节魔数 + IHDR(length=4 + "IHDR"=4 + width=4 + height=4)
  if (
    bytes.byteLength >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const buf = Buffer.from(bytes.subarray(16, 24));
    const width = buf.readUInt32BE(0);
    const height = buf.readUInt32BE(4);
    if (width > 0 && height > 0) {
      return { width, height };
    }
  }
  return undefined;
}

/**
 * iOS 端侧识别：Swipt 的 `img.recognizeText`（设备本地 Vision）。
 *
 * 该能力只能识别「设备当前屏幕」，不接受任意图片字节，因此这里返回最近一次
 * 截图同步产出的识别结果；若缓存缺失或过期，会主动补一次截图，避免拿到旧帧。
 */
export class SwiptNativeOCR implements OcrBackend {
  readonly name = "swipt-vision";
  /** 设备侧 Vision 置信度偏低（常见 0.3），放宽过滤下限。 */
  readonly minScore = 0.25;

  constructor(private readonly device: SwiptIOSDevice) {}

  async recognize(
    imageBytes: Uint8Array,
    options: OcrRecognizeOptions = {},
  ): Promise<OcrRecognition> {
    const { nodes, at } = await this.device.ensureOcrNodes(imageBytes, options.signal);
    return {
      nodes: [...nodes],
      unpositioned: [],
      warnings:
        nodes.length === 0
          ? [
              {
                code: "EMPTY_RESULT",
                message: `Swipt on-device OCR returned no text${at ? "" : " (screenshot OCR not completed)"}`,
              },
            ]
          : [],
      engine: {
        provider: "native",
        mode: "device",
        platform: "ios",
        name: this.name,
      },
    };
  }
}

interface SwiptScreenInfo {
  width?: number;
  height?: number;
  scale?: number;
}

interface SwiptSnapshotNode {
  label?: string;
  value?: string;
  placeholder?: string;
  hint?: string;
  identifier?: string;
  role?: string;
  frame?: number[];
  offScreen?: boolean;
  inert?: boolean;
  partial?: boolean;
  children?: SwiptSnapshotNode[];
}

export class SwiptIOSDevice implements DeviceAdapter {
  readonly name = "swipt-ios";
  readonly platform = "ios" as const;
  readonly deviceId: string;
  readonly transportAddr: string;
  readonly client: SwiptClient;

  lastOcrNodes: TextNode[] = [];
  lastOcrAt = 0;
  /** 与 `lastOcrNodes` 对应的截图内容指纹；只有字节完全一致才允许复用。 */
  lastOcrImageHash = "";
  private ocrEnabled: boolean;
  private sizeCache?: DisplaySize;
  private scale = 3.0;
  private cachedPackage = "";
  private cachedPackageAt = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private unlockInFlight?: Promise<{ wasLocked: boolean; unlocked: boolean; error?: string }>;
  private lastCastWakeCheckAt = 0;
  /** 用户通过控制台主动点锁屏时置为 true；防止空闲投屏轮询自动唤醒解锁，直到显式解锁或真实任务开始。 */
  private manualLocked = false;
  private lastPowerState?: {
    screenOn: boolean;
    locked: boolean;
    isAwake: boolean;
    updatedAt: number;
  };

  constructor(options: {
    deviceId: string;
    transportAddr: string;
    client?: SwiptClient;
    /** 走 OCR API 时可关闭截图内的设备侧识别，省掉一次无用开销。 */
    ocrEnabled?: boolean;
  }) {
    this.deviceId = options.deviceId;
    this.transportAddr = options.transportAddr;
    this.client = options.client ?? new SwiptClient({ serial: options.transportAddr });
    this.ocrEnabled = options.ocrEnabled ?? true;
  }

  private runLocked<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => {});
    return next;
  }

  ocrBackend(): OcrBackend {
    return new SwiptNativeOCR(this);
  }

  /** 由运行期配置决定是否在截图时顺带做设备侧识别（OCR API 模式下可关闭）。 */
  setOcrEnabled(enabled: boolean): void {
    if (enabled === this.ocrEnabled) {
      return;
    }
    this.ocrEnabled = enabled;
    if (!enabled) {
      this.lastOcrNodes = [];
      this.lastOcrAt = 0;
      this.lastOcrImageHash = "";
    }
  }

  private toPoint(x: number, y: number): [number, number] {
    return [Math.round((x / this.scale) * 100) / 100, Math.round((y / this.scale) * 100) / 100];
  }

  private async loadSizeInternal(): Promise<DisplaySize> {
    const screen =
      (await this.client.evaluate<SwiptScreenInfo | undefined>(
        "const d = await device.info(); d.screen",
      )) ?? {};
    const width = Number(screen.width ?? 0);
    const height = Number(screen.height ?? 0);
    if (width <= 0 || height <= 0) {
      throw new SwiptError(`Invalid screen size returned by Swipt: ${JSON.stringify(screen)}`);
    }
    this.scale = Number(screen.scale ?? 1.0) || 1.0;
    this.sizeCache = {
      width: Math.trunc(width * this.scale),
      height: Math.trunc(height * this.scale),
    };
    return this.sizeCache;
  }

  async getDisplaySize(): Promise<DisplaySize> {
    if (this.sizeCache) {
      return this.sizeCache;
    }
    return this.runLocked(async () => {
      if (this.sizeCache) {
        return this.sizeCache;
      }
      return await this.loadSizeInternal();
    });
  }

  async refreshDisplaySize(): Promise<DisplaySize> {
    return this.runLocked(async () => {
      this.sizeCache = undefined;
      return await this.loadSizeInternal();
    });
  }

  isManualLocked(): boolean {
    return this.manualLocked;
  }

  setManualLocked(locked: boolean): void {
    this.manualLocked = locked;
    if (locked) {
      this.lastPowerState = {
        screenOn: false,
        locked: true,
        isAwake: false,
        updatedAt: Date.now(),
      };
    }
  }

  async readPowerState(options?: { force?: boolean; maxAgeMs?: number }): Promise<{
    screenOn: boolean;
    locked: boolean;
    isAwake: boolean;
    manualLocked: boolean;
    updatedAt: number;
  }> {
    const maxAgeMs = options?.maxAgeMs ?? 1_500;
    if (
      !options?.force &&
      this.lastPowerState &&
      Date.now() - this.lastPowerState.updatedAt < maxAgeMs
    ) {
      return { ...this.lastPowerState, manualLocked: this.manualLocked };
    }
    return this.runLocked(async () => {
      if (
        !options?.force &&
        this.lastPowerState &&
        Date.now() - this.lastPowerState.updatedAt < maxAgeMs
      ) {
        return { ...this.lastPowerState, manualLocked: this.manualLocked };
      }
      const prevTimeout = this.client.timeoutMs;
      try {
        this.client.timeoutMs = Math.min(prevTimeout, UNLOCK_TIMEOUT_MS);
        const state =
          (await this.client.evaluate<{ state?: string; locked?: boolean }>(
            "({ state: await device.displayState.get(), locked: await device.locked.get() })",
          )) ?? {};
        const screenOn = state.state !== "off";
        const locked = Boolean(state.locked) || state.state === "off";
        const isAwake = screenOn && !locked;
        if (isAwake) {
          // 物理按键手动解开后自动解除“手动锁屏保持”标记
          this.manualLocked = false;
        }
        this.lastPowerState = { screenOn, locked, isAwake, updatedAt: Date.now() };
        return { ...this.lastPowerState, manualLocked: this.manualLocked };
      } finally {
        this.client.timeoutMs = prevTimeout;
      }
    });
  }

  async ensureUnlocked(): Promise<{ wasLocked: boolean; unlocked: boolean; error?: string }> {
    this.manualLocked = false;
    if (this.unlockInFlight) {
      return await this.unlockInFlight;
    }
    this.unlockInFlight = this.runLocked(async () => {
      const prevTimeout = this.client.timeoutMs;
      try {
        this.client.timeoutMs = Math.min(prevTimeout, UNLOCK_TIMEOUT_MS);
        const readLockState = async (): Promise<boolean> => {
          const state =
            (await this.client.evaluate<{ state?: string; locked?: boolean }>(
              "({ state: await device.displayState.get(), locked: await device.locked.get() })",
            )) ?? {};
          const screenOn = state.state !== "off";
          const lockedNow = Boolean(state.locked) || state.state === "off";
          this.lastPowerState = {
            screenOn,
            locked: lockedNow,
            isAwake: screenOn && !lockedNow,
            updatedAt: Date.now(),
          };
          return lockedNow;
        };
        let locked = true;
        try {
          locked = await readLockState();
        } catch {
          locked = true;
        }
        if (!locked) {
          return { wasLocked: false, unlocked: true };
        }
        await this.client.evaluate("await device.unlock()");
        let stillLocked = true;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            stillLocked = await readLockState();
          } catch {
            stillLocked = attempt === 2;
          }
          if (!stillLocked) {
            break;
          }
          if (attempt < 2) {
            await new Promise((resolve) => setTimeout(resolve, 400));
          }
        }
        if (stillLocked) {
          return {
            wasLocked: true,
            unlocked: false,
            error: "iPhone is still locked; enable Auto Unlock in the Swipt App",
          };
        }
        return { wasLocked: true, unlocked: true };
      } catch (error) {
        return {
          wasLocked: true,
          unlocked: false,
          error: error instanceof Error ? error.message : String(error),
        };
      } finally {
        this.client.timeoutMs = prevTimeout;
      }
    }).finally(() => {
      this.unlockInFlight = undefined;
    });
    return await this.unlockInFlight;
  }

  async unlockIfNeeded(): Promise<boolean> {
    const res = await this.ensureUnlocked();
    return res.wasLocked && res.unlocked;
  }

  async lockIfNeeded(): Promise<boolean> {
    return this.runLocked(async () => {
      const prevTimeout = this.client.timeoutMs;
      try {
        this.client.timeoutMs = Math.min(prevTimeout, UNLOCK_TIMEOUT_MS);
        const state =
          (await this.client.evaluate<{ state?: string; locked?: boolean }>(
            "({ state: await device.displayState.get(), locked: await device.locked.get() })",
          )) ?? {};
        if (state.locked || state.state === "off") {
          this.lastPowerState = {
            screenOn: state.state !== "off",
            locked: true,
            isAwake: false,
            updatedAt: Date.now(),
          };
          return false;
        }
        const after =
          (await this.client.evaluate<{ state?: string; locked?: boolean }>(
            "await input.pressPower(); await new Promise(r => setTimeout(r, 800)); ({ state: await device.displayState.get(), locked: await device.locked.get() })",
          )) ?? {};
        const lockedNow = Boolean(after.locked) || after.state === "off";
        this.lastPowerState = {
          screenOn: after.state !== "off",
          locked: lockedNow,
          isAwake: after.state !== "off" && !lockedNow,
          updatedAt: Date.now(),
        };
        return lockedNow;
      } catch {
        return false;
      } finally {
        this.client.timeoutMs = prevTimeout;
      }
    });
  }

  async currentApp(): Promise<string> {
    const now = Date.now();
    if (this.cachedPackage && now - this.cachedPackageAt < 2_000) {
      return this.cachedPackage;
    }
    return this.runLocked(async () => {
      const innerNow = Date.now();
      if (this.cachedPackage && innerNow - this.cachedPackageAt < 2_000) {
        return this.cachedPackage;
      }
      const pkg = String(
        (await this.client.evaluate<string>("await device.foregroundApplication.get()")) ?? "",
      );
      if (pkg) {
        this.cachedPackage = pkg;
        this.cachedPackageAt = Date.now();
      }
      return pkg;
    });
  }

  async screenshotFrame(options?: { autoUnlock?: boolean }): Promise<Uint8Array> {
    return this.runLocked(async () => {
      const now = Date.now();
      // 用户主动锁屏期间严禁投屏保活循环自动解锁，直到显式点解锁或新任务启动
      const shouldCheckWake =
        options?.autoUnlock === true &&
        !this.manualLocked &&
        now - this.lastCastWakeCheckAt >= 5_000;
      if (shouldCheckWake) {
        this.lastCastWakeCheckAt = now;
      }
      const repl = shouldCheckWake
        ? `
          const locked = await device.locked.get().catch(() => false);
          const state = await device.displayState.get().catch(() => "on");
          if (locked || state === "off") {
            await device.unlock().catch(() => undefined);
            await new Promise(r => setTimeout(r, 350));
          }
          const img = await device.screenshot();
          show(img);
          ({ ok: true })
        `
        : "const img = await device.screenshot(); show(img); ({ ok: true })";
      const parts = await this.client.execute(repl);
      const imgPart = parts.find((p) => p.kind === "image");
      if (!imgPart || imgPart.kind !== "image") {
        throw new SwiptError("Swipt screenshot returned no image data");
      }
      return imgPart.image;
    });
  }

  private async screenshotInternal(): Promise<Uint8Array> {
    if (!this.sizeCache) {
      await this.loadSizeInternal();
    }
    const parts = await this.client.execute(
      this.ocrEnabled
        ? `
      const img = await device.screenshot();
      show(img);
      const lines = await img.recognizeText({
        languages: ["zh-Hans", "en-US"], level: "accurate", correction: true,
      });
      const app = await device.foregroundApplication.get();
      ({
        app,
        lines: lines.map(line => ({
          text: line.text,
          frame: line.frame,
          confidence: line.confidence,
        })),
      })
    `
        : `const img = await device.screenshot(); show(img); ({ app: '', lines: [] })`,
    );
    const imgPart = parts.find((p) => p.kind === "image");
    if (!imgPart || imgPart.kind !== "image") {
      throw new SwiptError("Swipt screenshot returned no image data");
    }

    const valuePart = parts.find((p) => p.kind === "value");
    let lines: Array<{ text?: unknown; frame?: unknown; confidence?: unknown }> = [];
    if (valuePart && valuePart.kind === "value") {
      const raw = valuePart.json ?? valuePart.text ?? "{}";
      try {
        const payload = JSON.parse(raw) as {
          app?: unknown;
          lines?: Array<{ text?: unknown; frame?: unknown; confidence?: unknown }>;
        };
        if (payload && typeof payload === "object") {
          lines = Array.isArray(payload.lines) ? payload.lines : [];
          const app = typeof payload.app === "string" ? payload.app : "";
          if (app) {
            this.cachedPackage = app;
            this.cachedPackageAt = Date.now();
          }
        }
      } catch {
        lines = [];
      }
    }

    this.lastOcrNodes = lines
      .map((line) => {
        const text = String(line.text ?? "").trim();
        if (!text) {
          return undefined;
        }
        const frame = Array.isArray(line.frame) ? line.frame.map(Number) : [0, 0, 0, 0];
        return {
          text,
          bounds: pixelBounds(frame, this.scale),
          source: "ocr" as const,
          score: Number(line.confidence ?? 0) || 0,
        };
      })
      .filter((n): n is NonNullable<typeof n> => n !== undefined);
    this.lastOcrAt = this.ocrEnabled ? Date.now() : 0;
    this.lastOcrImageHash = this.ocrEnabled ? sha256Bytes(imgPart.image) : "";

    const actualSize = readPngSize(imgPart.image);
    if (
      actualSize &&
      this.sizeCache &&
      (actualSize.width !== this.sizeCache.width || actualSize.height !== this.sizeCache.height)
    ) {
      const ratioDiff = Math.abs(
        actualSize.width / actualSize.height - this.sizeCache.width / this.sizeCache.height,
      );
      if (ratioDiff < 0.02) {
        this.sizeCache = actualSize;
      }
    }

    return imgPart.image;
  }

  async screenshot(): Promise<Uint8Array> {
    return this.runLocked(() => this.screenshotInternal());
  }

  /**
   * 取「与传入图片一致」的设备侧识别结果。
   *
   * 通用约定：OCR 一律识别调用方传入的这一帧，不复用历史截图。
   * Swipt 的 `recognizeText` 只能作用于设备当前帧，无法对任意字节做识别，
   * 因此：
   * - 传入图片与上一帧字节完全相同 → 直接复用该帧结果（同图必然同结果）；
   * - 图片不同 → 重新截图并识别当前帧，保证结果来自新图，而不是旧缓存。
   */
  async ensureOcrNodes(
    bytes: Uint8Array,
    signal?: AbortSignal,
  ): Promise<{ nodes: TextNode[]; at: number }> {
    if (!this.ocrEnabled) {
      throw new OcrError(
        "UNSUPPORTED",
        "iOS on-device OCR is disabled in config (OCR API mode is active)",
      );
    }
    if (signal?.aborted) {
      throw new Error("Screen read aborted");
    }
    if (this.lastOcrAt > 0 && this.lastOcrImageHash === sha256Bytes(bytes)) {
      return { nodes: this.lastOcrNodes, at: this.lastOcrAt };
    }
    await this.screenshot();
    return { nodes: this.lastOcrNodes, at: this.lastOcrAt };
  }

  private appendNodeXml(lines: string[], node: SwiptSnapshotNode | undefined, pkg: string): void {
    if (!node || typeof node !== "object") {
      return;
    }
    const hidden = Boolean(node.offScreen || node.inert || node.partial);
    const text = hidden ? "" : String(node.label ?? node.value ?? node.placeholder ?? "");
    const desc = hidden ? "" : String(node.hint ?? node.identifier ?? "");
    const role = String(node.role ?? "");
    const frame = Array.isArray(node.frame) ? node.frame.map(Number) : [0, 0, 0, 0];
    const bounds = pixelBounds(frame, this.scale);
    lines.push(
      `<node text="${escapeXmlAttr(text)}" content-desc="${escapeXmlAttr(desc)}" package="${escapeXmlAttr(pkg)}" class="${escapeXmlAttr(role)}" bounds="[${bounds[0]},${bounds[1]}][${bounds[2]},${bounds[3]}]"/>`,
    );
    for (const child of node.children ?? []) {
      this.appendNodeXml(lines, child, pkg);
    }
  }

  async dumpHierarchy(): Promise<string> {
    return this.runLocked(async () => {
      if (!this.sizeCache) {
        await this.loadSizeInternal();
      }
      const raw = await this.client.evaluate<string | { app?: string; root?: SwiptSnapshotNode }>(`
        const snap = await accessibility.snapshot({ scope: "frontApp" });
        JSON.stringify({ app: snap.app, root: snap.root });
      `);
      const snapshot =
        typeof raw === "string"
          ? (JSON.parse(raw) as { app?: string; root?: SwiptSnapshotNode })
          : (raw ?? {});
      const pkg = String(snapshot.app ?? "");
      const lines = ["<hierarchy>"];
      this.appendNodeXml(lines, snapshot.root, pkg);
      lines.push("</hierarchy>");
      return lines.join("");
    });
  }

  async click(x: number, y: number): Promise<void> {
    await this.runLocked(async () => {
      if (!this.sizeCache) {
        await this.loadSizeInternal();
      }
      await this.client.evaluate(`await input.tap(${JSON.stringify(this.toPoint(x, y))})`);
    });
  }

  /**
   * drag：Swipt 官方 input.drag，末段速度≈0，用于列表滚动，规避 iOS 27.2
   * "手指先停住抬手后仍惯性滚动"的 bug。
   * fling：保留抬手速度的 input.swipe，用于需要分页切换的场景，不能压低末速。
   */
  async swipe(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationSec = 0.5,
    mode: SwipeMode = "fling",
  ): Promise<void> {
    await this.runLocked(async () => {
      if (!this.sizeCache) {
        await this.loadSizeInternal();
      }
      const start = this.toPoint(x1, y1);
      const end = this.toPoint(x2, y2);
      if (mode === "fling") {
        const flingMs = Math.max(40, Math.round(durationSec * 1000));
        await this.client.evaluate(
          `await input.swipe(${JSON.stringify(start)}, ${JSON.stringify(end)}, { durationMs: ${flingMs} })`,
        );
        return;
      }
      const { pressMs, durationMs } = dragTiming(durationSec);
      await this.client.evaluate(
        `await input.drag(${JSON.stringify(start)}, ${JSON.stringify(end)}, { durationMs: ${durationMs}, pressMs: ${pressMs} })`,
      );
    });
  }

  /**
   * 拟人化轨迹专用通道：session.swipe() 在 humanLike 开启时走这里。
   * 这里刻意不使用贝塞尔中间点：弧线/抖动是视觉效果，不值得以手势语义为代价保留。
   */
  async swipePoints(
    points: ReadonlyArray<readonly [number, number]>,
    durationSec = 0.5,
    mode: SwipeMode = "fling",
  ): Promise<void> {
    await this.runLocked(async () => {
      if (!this.sizeCache) {
        await this.loadSizeInternal();
      }
      const first = points[0];
      const last = points[points.length - 1];
      if (!first || !last) return;
      const start = this.toPoint(first[0], first[1]);
      const end = this.toPoint(last[0], last[1]);
      if (mode === "fling") {
        const flingMs = Math.max(40, Math.round(durationSec * 1000));
        await this.client.evaluate(
          `await input.swipe(${JSON.stringify(start)}, ${JSON.stringify(end)}, { durationMs: ${flingMs} })`,
        );
        return;
      }
      const { pressMs, durationMs } = dragTiming(durationSec);
      await this.client.evaluate(
        `await input.drag(${JSON.stringify(start)}, ${JSON.stringify(end)}, { durationMs: ${durationMs}, pressMs: ${pressMs} })`,
      );
    });
  }

  async back(): Promise<void> {
    await this.runLocked(async () => {
      const size = this.sizeCache ?? (await this.loadSizeInternal());
      const start = this.toPoint(9, Math.trunc(size.height * 0.5));
      const end = this.toPoint(Math.trunc(size.width * 0.7), Math.trunc(size.height * 0.5));
      try {
        await this.client.evaluate(
          `await input.swipe(${JSON.stringify(start)}, ${JSON.stringify(end)}, { durationMs: 400 });\nawait new Promise(r => setTimeout(r, 600));`,
        );
        return;
      } catch {
        // REPL 侧滑异常时退回无障碍/OCR 兜底
      }

      const result = await this.client.evaluate<{ ok?: boolean; how?: string }>(`
        let ok = false;
        let how = "";
        const snap = await accessibility.snapshot({ scope: "frontApp" });
        const button = snap.findAll({ label: /(返回|Back)/i })[0];
        if (button) {
          await accessibility.tap(button);
          ok = true;
          how = "accessibility";
        } else {
          const heading = snap.findAll({ role: "heading" })[0];
          const frame = heading?.frame || [150, 68, 100, 20];
          const point = [Math.max(20, frame[0] - 120), frame[1] + frame[3] / 2];
          await input.tap(point);
          const after = await accessibility.snapshot({ scope: "frontApp" });
          const confirm = after.find({ label: /(残忍离开|确认离开|离开|确认|Leave)/i });
          if (confirm) {
            await accessibility.tap(confirm);
            ok = true;
            how = "confirm";
          }
        }
        ({ ok, how })
      `);

      if (result?.ok) {
        return;
      }

      await this.screenshotInternal();
      const confirmRe = /残忍离开|确认离开|离开|确认/;
      const hit = this.lastOcrNodes.find((n) => confirmRe.test(n.text));
      if (hit) {
        const cx = Math.round((hit.bounds[0] + hit.bounds[2]) / 2);
        const cy = Math.round((hit.bounds[1] + hit.bounds[3]) / 2);
        await this.client.evaluate(`await input.tap(${JSON.stringify(this.toPoint(cx, cy))})`);
        return;
      }

      const detailRe = /现在可走|出发|赚步数/;
      if (this.lastOcrNodes.some((n) => detailRe.test(n.text))) {
        throw new Error("iOS back button not found in accessibility tree or screenshot fallback");
      }
    });
  }

  async startApp(packageName: string): Promise<void> {
    await this.runLocked(async () => {
      await this.client.evaluate(`await device.launchApplication(${JSON.stringify(packageName)})`);
    });
  }

  async startUrl(url: string, packageName?: string): Promise<void> {
    if (!packageName) {
      throw new Error("Swipt iOS openUrl requires a bundle ID");
    }
    await this.runLocked(async () => {
      await this.client.evaluate(
        `await device.launchApplication(${JSON.stringify(packageName)}, { url: ${JSON.stringify(url)} })`,
      );
    });
  }

  async inputText(text: string): Promise<void> {
    await this.runLocked(async () => {
      // accessibility.find 检索不到 WebView 内嵌的 textField（常见于 H5 搜索框），
      // 但 accessibility.snapshot 能递归枚举到它。找到焦点输入框后直接把 snapshot 元素
      // 对象喂给 setText；实测 WebView 内 textField 可写。
      const directCode = `
        let ok = false;
        try {
          const snap = await accessibility.snapshot({ scope: "frontApp" });
          let field = null;
          let fallback = null;
          const walk = (n) => {
            if (!n || typeof n !== "object") return;
            if (n.role === "textField" || (n.traits || []).includes("textEntry")) {
              if (n.focused) field = n;
              else if (!fallback) fallback = n;
            }
            if (Array.isArray(n.children)) for (const c of n.children) walk(c);
          };
          walk(snap && snap.root);
          const target = field || fallback;
          if (target) {
            await accessibility.setText(target, __TEXT__);
            ok = true;
          }
        } catch (e) {}
        ({ ok })
      `.replaceAll("__TEXT__", JSON.stringify(text));
      const direct = await this.client.evaluate<{ ok?: boolean }>(directCode);
      if (direct?.ok) return;

      // 兜底：snapshot 没找到输入框时退回剪贴板粘贴（原生输入框场景）。
      const pasteCode = `
        await device.setPasteboard(__TEXT__);
        await input.pressKey("cmd+v");
        ({ ok: true })
      `.replaceAll("__TEXT__", JSON.stringify(text));
      const res = await this.client.evaluate<{ ok?: boolean }>(pasteCode);
      if (!res?.ok) {
        throw new Error("iOS input field is unreachable");
      }
    });
  }

  async pressKey(key: DeviceKey): Promise<void> {
    if (key === "back") {
      await this.back();
      return;
    }
    if (key === "home") {
      await this.runLocked(async () => {
        const size = this.sizeCache ?? (await this.loadSizeInternal());
        const start = this.toPoint(Math.trunc(size.width * 0.5), Math.trunc(size.height * 0.98));
        const end = this.toPoint(Math.trunc(size.width * 0.5), Math.trunc(size.height * 0.55));
        await this.client.evaluate(
          `await input.swipe(${JSON.stringify(start)}, ${JSON.stringify(end)}, { durationMs: 250 });`,
        );
      });
      return;
    }
    await this.runLocked(async () => {
      await this.client.evaluate(`await input.pressKey(${JSON.stringify(IOS_DEVICE_KEYS[key])});`);
    });
  }

  async close(): Promise<void> {
    // REPL 会话由 Swipt 自行管理
  }
}

export interface SwiptPlatformOptions {
  browseTimeoutMs?: number;
  probeTimeoutMs?: number;
  clientFactory?: (serial: string) => SwiptClient;
  browserFactory?: () => SwiptMdnsBrowser;
}

function normalizeDiscoveredUrl(service: SwiptDiscoveredService): string {
  const raw =
    service.url?.trim() ||
    (service.host && service.port ? `http://${service.host}:${service.port}` : "");
  if (!raw) {
    return "";
  }
  try {
    // 始终剥离任何意外混入的凭据段，确保扫描结果绝不泄露 token
    return resolveSwiptTarget(raw).baseUrl;
  } catch {
    return sanitizeSwiptAddress(raw);
  }
}

function deduplicateDiscoveredServices(
  services: readonly SwiptDiscoveredService[],
): Array<{ service: SwiptDiscoveredService; url: string }> {
  const out: Array<{ service: SwiptDiscoveredService; url: string }> = [];
  const seenByUdid = new Set<string>();
  const seenByUrl = new Set<string>();

  for (const service of services) {
    const url = normalizeDiscoveredUrl(service);
    if (!url) {
      continue;
    }
    const urlKey = url.toLowerCase();
    const udidKey = service.udid?.trim().toLowerCase();
    if ((udidKey && seenByUdid.has(udidKey)) || seenByUrl.has(urlKey)) {
      continue;
    }
    if (udidKey) {
      seenByUdid.add(udidKey);
    }
    seenByUrl.add(urlKey);
    out.push({ service, url });
  }
  return out;
}

export class SwiptIOSPlatform implements PlatformAdapter {
  readonly name = "swipt-ios";
  readonly platform = "ios" as const;

  private readonly browseTimeoutMs: number;
  private readonly probeTimeoutMs: number;
  private readonly clientFactory: (serial: string) => SwiptClient;
  private readonly browserFactory: () => SwiptMdnsBrowser;

  constructor(options: SwiptPlatformOptions = {}) {
    this.browseTimeoutMs = options.browseTimeoutMs ?? DEFAULT_MDNS_BROWSE_TIMEOUT_MS;
    this.probeTimeoutMs = options.probeTimeoutMs ?? 1_500;
    this.browserFactory = options.browserFactory ?? (() => browseSwiptMdns);
    this.clientFactory =
      options.clientFactory ??
      ((serial) =>
        new SwiptClient({
          serial,
          timeoutMs: this.probeTimeoutMs,
        }));
  }

  async scanDevices(): Promise<ScannedDevice[]> {
    const browser = this.browserFactory();
    const rawServices = await browser({ timeoutMs: this.browseTimeoutMs });
    const discovered = deduplicateDiscoveredServices(rawServices);
    if (discovered.length === 0) {
      return [];
    }

    return await Promise.all(
      discovered.map(async ({ service, url }) => {
        const endpoint = url;
        const fallbackName = service.instanceName?.trim() || service.labelName?.trim() || "";
        let displayName = fallbackName;
        let state: ScannedDevice["state"] = "offline";

        if (service.requiresAuth) {
          state = "unauthorized";
        } else {
          try {
            const client = this.clientFactory(endpoint);
            const devInfo = await client.getInfo();
            state = "online";
            if (devInfo.name?.trim()) {
              displayName = devInfo.name.trim();
            }
          } catch (error) {
            state =
              error instanceof SwiptError && error.code === "SWIPT_UNAUTHORIZED"
                ? "unauthorized"
                : "offline";
          }
        }

        const label = displayName ? `name:${displayName} ` : "";
        const info = `${label}${endpoint}`.trim();
        const serialKey =
          service.udid?.trim() ||
          service.labelName?.trim() ||
          slugifySwiptLabel(displayName || endpoint);

        return {
          transportAddr: endpoint,
          state,
          platform: "ios" as const,
          info,
          hardwareSerial: `ios:${serialKey}`,
        };
      }),
    );
  }

  async connect(deviceId: string, transportAddr: string): Promise<SwiptIOSDevice> {
    const client = new SwiptClient({
      serial: transportAddr,
    });
    const device = new SwiptIOSDevice({
      deviceId,
      transportAddr,
      client,
    });
    await device.getDisplaySize();
    return device;
  }
}
