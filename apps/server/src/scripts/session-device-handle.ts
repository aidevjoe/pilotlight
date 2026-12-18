import type {
  AppLocale,
  DeviceActionEvent,
  DeviceAdapter,
  NotificationEvent,
  NotificationSeverity,
  ScreenReaderContract,
  TargetKind,
  TextNode,
  TraceLoggerContract,
} from "@pilot/contracts";
import {
  AdbCliRunner,
  type AutomationSession,
  assertSafeIntentUrl,
  assertValidAndroidPackageName,
  escapeAndroidShellArg,
  SwiptIOSDevice,
} from "@pilot/device-gateway";
import type {
  DeviceHandle,
  EnvHandle,
  InteractHandle,
  LogHandle,
  NotifyHandle,
  RunMode,
  ScriptLogEntry,
  StoreHandle,
} from "@pilot/script-runner";
import type {
  ApprovalAsyncReceipt,
  ApprovalAsyncRequest,
  ApprovalWaitRequest,
  ApprovalWaitResult,
  DeviceInfo,
  DeviceKey,
  NotifyMessage,
  ScreenNode,
  ScreenReadOptions,
  ScreenSnapshot,
  ScriptEnvEntry,
  ScriptEnvStatus,
  ScriptEnvWriteOptions,
  ScriptStoreSetOptions,
  ShellResult,
} from "@pilot/script-sdk";
import type { EnvRepository, KvRepository, ScriptEnvBindingMap } from "@pilot/storage";
import type { ApprovalManager } from "../execution/approval-manager.js";
import { formatWatchdogAlertNotification } from "../execution/run-notifications.js";

export function toScreenNode(node: TextNode): ScreenNode {
  const [left, top, right, bottom] = node.bounds;
  return {
    text: node.text,
    bounds: [left, top, right, bottom],
    center: {
      x: Math.round((left + right) / 2),
      y: Math.round((top + bottom) / 2),
    },
    source: node.source,
    score: node.score,
    ...(node.resourceId ? { resourceId: node.resourceId } : {}),
    ...(node.className ? { className: node.className } : {}),
    ...(node.contentDesc ? { contentDesc: node.contentDesc } : {}),
    ...(node.clickable !== undefined ? { clickable: node.clickable } : {}),
  };
}

export type EnsureUnlockedCallback = (opts?: {
  force?: boolean;
}) => Promise<{ wasLocked: boolean; unlocked: boolean } | null>;

const PERIODIC_UNLOCK_CHECK_MS = 15_000;

interface TtlEnvelope {
  __pilotTtl: 1;
  v: unknown;
  exp: number;
}

function isTtlEnvelope(raw: unknown): raw is TtlEnvelope {
  return (
    Boolean(raw) &&
    typeof raw === "object" &&
    (raw as Partial<TtlEnvelope>).__pilotTtl === 1 &&
    typeof (raw as Partial<TtlEnvelope>).exp === "number"
  );
}

export function unwrapTtlValue(
  raw: unknown,
  nowMs: number,
): { expired: boolean; value: unknown; expiresAt?: number } {
  if (!isTtlEnvelope(raw)) {
    return { expired: false, value: raw };
  }
  if (nowMs >= raw.exp) {
    return { expired: true, value: undefined, expiresAt: raw.exp };
  }
  return { expired: false, value: raw.v, expiresAt: raw.exp };
}

export function wrapTtlValue(value: unknown, options?: ScriptStoreSetOptions): unknown {
  const ttlSec = options?.ttlSec;
  if (typeof ttlSec === "number" && Number.isFinite(ttlSec) && ttlSec > 0) {
    return {
      __pilotTtl: 1,
      v: value,
      exp: Date.now() + ttlSec * 1000,
    } satisfies TtlEnvelope;
  }
  return value;
}

/**
 * 将 `@pilot/script-runner` 的 `DeviceHandle` 桥接到真实设备适配器与 `ScreenReader`。
 */
export interface ScreenWatchdogOptions {
  enabled: boolean;
  maxStaleScreenSeconds: number;
  action: "warn" | "stop";
  locale?: AppLocale;
  onStop?: (reason: string) => void;
}

export class SessionDeviceHandle implements DeviceHandle {
  private readonly adb = new AdbCliRunner();
  private lastUnlockCheckAt = 0;
  private lastScreenFingerprint = "";
  private staleSinceAt = 0;
  private watchdogTriggered = false;
  private cachedDisplaySize?: { width: number; height: number; fetchedAt: number };

  constructor(
    private readonly session: AutomationSession,
    private readonly device: DeviceAdapter = session.device,
    private readonly screen: ScreenReaderContract = session.screen,
    private readonly deviceName?: string,
    private readonly ensureUnlocked?: EnsureUnlockedCallback,
    private readonly clipboardSetter?: (text: string) => Promise<void>,
    private readonly watchdog?: ScreenWatchdogOptions,
    private readonly onAction?: (event: DeviceActionEvent) => void,
  ) {}

  private async resolveDisplaySizeForOverlay(): Promise<{ width: number; height: number } | null> {
    const now = Date.now();
    if (this.cachedDisplaySize && now - this.cachedDisplaySize.fetchedAt < 30_000) {
      return { width: this.cachedDisplaySize.width, height: this.cachedDisplaySize.height };
    }
    try {
      const size = await this.device.getDisplaySize();
      if (size.width > 0 && size.height > 0) {
        this.cachedDisplaySize = { width: size.width, height: size.height, fetchedAt: now };
        return size;
      }
    } catch {
      // 忽略分辨率查询失败
    }
    return this.cachedDisplaySize
      ? { width: this.cachedDisplaySize.width, height: this.cachedDisplaySize.height }
      : null;
  }

  private clampNorm(val: number): number {
    return Math.max(0, Math.min(1, Number(val.toFixed(4))));
  }

  private emitAction(partial: Omit<DeviceActionEvent, "deviceId" | "runId" | "ts">): void {
    if (!this.onAction) {
      return;
    }
    try {
      this.onAction({
        deviceId: this.device.deviceId,
        runId: this.session.runId,
        ts: Date.now(),
        ...partial,
      });
    } catch {
      // 遥测上报异常不得影响脚本执行
    }
  }

  private checkWatchdog(obs: { nodes: readonly TextNode[] }): void {
    const wd = this.watchdog;
    if (!wd?.enabled || this.session.dryRun) return;
    const fp = obs.nodes
      .map((n) => n.text.trim())
      .filter(Boolean)
      .sort()
      .join("|");
    if (!fp) return;
    const now = Date.now();
    if (fp !== this.lastScreenFingerprint) {
      this.lastScreenFingerprint = fp;
      this.staleSinceAt = now;
      this.watchdogTriggered = false;
      return;
    }
    const thresholdMs = Math.max(15, wd.maxStaleScreenSeconds) * 1000;
    if (
      !this.watchdogTriggered &&
      this.staleSinceAt > 0 &&
      now - this.staleSinceAt >= thresholdMs
    ) {
      this.watchdogTriggered = true;
      const elapsedSec = Math.round((now - this.staleSinceAt) / 1000);
      const deviceDisplay = this.deviceName ?? this.device.deviceId;
      const msg = `Stagnant screen watchdog: device ${deviceDisplay} screen unchanged for ${elapsedSec}s`;
      this.session.trace.warn(msg, {
        action: wd.action,
        elapsedSec,
        sample: fp.slice(0, 120),
      });
      const alert = formatWatchdogAlertNotification({
        locale: wd.locale,
        deviceName: deviceDisplay,
        elapsedSec,
        aborted: wd.action === "stop",
      });
      void this.session
        .notify({
          title: alert.title,
          body: alert.body,
          severity: "warn",
          dedupKey: `watchdog.stale:${this.session.runId}`,
          actionUrl:
            wd.action === "warn"
              ? `/#/devices/${encodeURIComponent(this.device.deviceId)}`
              : `/#/history/${encodeURIComponent(this.session.runId)}`,
          metadata: { eventType: "watchdog.stale", elapsedSec },
        })
        .catch(() => {});
      if (wd.action === "stop") {
        wd.onStop?.(msg);
      }
    }
  }

  private async runWithAutoUnlock<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.ensureUnlocked || this.session.dryRun) {
      return await fn();
    }
    const now = Date.now();
    if (now - this.lastUnlockCheckAt >= PERIODIC_UNLOCK_CHECK_MS) {
      this.lastUnlockCheckAt = now;
      await this.ensureUnlocked({ force: false }).catch(() => null);
    }
    try {
      return await fn();
    } catch (error) {
      if (this.session.signal?.aborted) {
        throw error;
      }
      this.lastUnlockCheckAt = Date.now();
      const res = await this.ensureUnlocked({ force: true }).catch(() => null);
      if (res?.wasLocked && res.unlocked) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        return await fn();
      }
      throw error;
    }
  }

  async click(x: number, y: number): Promise<void> {
    if (this.onAction) {
      const size = await this.resolveDisplaySizeForOverlay();
      if (size) {
        this.emitAction({
          kind: "click",
          nx: this.clampNorm(x / size.width),
          ny: this.clampNorm(y / size.height),
        });
      }
    }
    await this.runWithAutoUnlock(() => this.session.click(x, y));
  }

  async swipe(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationSec = 0.5,
    mode: "drag" | "fling" = "fling",
  ): Promise<void> {
    if (this.onAction) {
      const size = await this.resolveDisplaySizeForOverlay();
      if (size) {
        this.emitAction({
          kind: "swipe",
          nx: this.clampNorm(x1 / size.width),
          ny: this.clampNorm(y1 / size.height),
          nx2: this.clampNorm(x2 / size.width),
          ny2: this.clampNorm(y2 / size.height),
          durationMs: Math.max(120, Math.round(durationSec * 1000)),
        });
      }
    }
    await this.runWithAutoUnlock(() => this.session.swipe(x1, y1, x2, y2, durationSec, mode));
  }

  async swipePoints(
    points: ReadonlyArray<readonly [number, number]>,
    durationSec = 0.5,
    mode: "drag" | "fling" = "fling",
  ): Promise<void> {
    if (this.onAction && points.length >= 2) {
      const size = await this.resolveDisplaySizeForOverlay();
      if (size) {
        this.emitAction({
          kind: "swipe_points",
          points: points.map(([px, py]) => [
            this.clampNorm(px / size.width),
            this.clampNorm(py / size.height),
          ]),
          durationMs: Math.max(120, Math.round(durationSec * 1000)),
        });
      }
    }
    if (this.session.dryRun) {
      return;
    }
    await this.runWithAutoUnlock(async () => {
      await this.device.swipePoints(points, durationSec, mode);
      this.session.trace.invalidateScreenEvidence?.();
    });
  }

  async back(): Promise<void> {
    this.emitAction({ kind: "back", label: "Back" });
    await this.runWithAutoUnlock(() => this.session.back());
  }

  async pressKey(key: DeviceKey): Promise<void> {
    this.emitAction({ kind: "key", label: `Key ${key}` });
    if (this.session.dryRun) {
      return;
    }
    await this.runWithAutoUnlock(async () => {
      await this.device.pressKey(key as import("@pilot/contracts").DeviceKey);
      this.session.trace.invalidateScreenEvidence?.();
    });
  }

  async home(): Promise<void> {
    this.emitAction({ kind: "home", label: "Home" });
    if (this.session.dryRun) {
      return;
    }
    await this.runWithAutoUnlock(async () => {
      if (this.device.platform === "android") {
        await this.adb.run(
          ["-s", this.device.transportAddr, "shell", "input", "keyevent", "3"],
          8_000,
        );
        this.session.trace.invalidateScreenEvidence?.();
        return;
      }
      const size = await this.device.getDisplaySize();
      await this.device.swipe(
        Math.round(size.width * 0.5),
        Math.round(size.height * 0.98),
        Math.round(size.width * 0.5),
        Math.round(size.height * 0.55),
        0.25,
      );
      this.session.trace.invalidateScreenEvidence?.();
    });
  }

  async startApp(packageName: string, url?: string): Promise<void> {
    const shortPkg = packageName.split(".").pop() || packageName;
    this.emitAction({ kind: "start_app", label: `Launch ${shortPkg}` });
    await this.runWithAutoUnlock(() =>
      url ? this.session.startUrl(url, packageName) : this.session.startApp(packageName),
    );
  }

  async stopApp(packageName: string): Promise<void> {
    if (this.session.dryRun) {
      return;
    }
    if (this.device.platform === "android") {
      const safePkg = assertValidAndroidPackageName(packageName);
      await this.adb.run(
        [
          "-s",
          this.device.transportAddr,
          "shell",
          `am force-stop ${escapeAndroidShellArg(safePkg)}`,
        ],
        8_000,
      );
      this.session.trace.invalidateScreenEvidence?.();
    }
  }

  async openUrl(url: string, packageName?: string): Promise<void> {
    if (this.session.dryRun) {
      return;
    }
    const safeUrl = assertSafeIntentUrl(url);
    if (packageName) {
      await this.runWithAutoUnlock(() => this.session.startUrl(safeUrl, packageName));
      return;
    }
    await this.runWithAutoUnlock(async () => {
      if (this.device.platform === "android") {
        await this.adb.run(
          [
            "-s",
            this.device.transportAddr,
            "shell",
            `am start -a android.intent.action.VIEW -d ${escapeAndroidShellArg(safeUrl)}`,
          ],
          8_000,
        );
        this.session.trace.invalidateScreenEvidence?.();
        return;
      }
      if (this.device instanceof SwiptIOSDevice) {
        await this.device.client.evaluate(
          `await device.launchApplication("com.apple.mobilesafari", { url: ${JSON.stringify(url)} })`,
        );
        this.session.trace.invalidateScreenEvidence?.();
        return;
      }
      throw new Error("Current platform does not support openUrl without a package/bundle ID");
    });
  }

  async inputText(text: string): Promise<void> {
    const preview = text.length > 14 ? `${text.slice(0, 14)}…` : text;
    this.emitAction({ kind: "input_text", label: `Input "${preview}"` });
    await this.runWithAutoUnlock(() => this.session.inputText(text));
  }

  async clearText(): Promise<void> {
    if (this.session.dryRun) {
      return;
    }
    await this.runWithAutoUnlock(async () => {
      if (this.device instanceof SwiptIOSDevice) {
        await this.device.client.evaluate(
          'await input.pressKey("cmd+a"); await input.pressKey("delete");',
        );
        this.session.trace.invalidateScreenEvidence?.();
        return;
      }
      // Android：先全选再删除（兼容常见系统与 WebView 输入框）
      await this.adb.run(
        ["-s", this.device.transportAddr, "shell", "input", "keycombination", "113", "29"],
        5_000,
      );
      await this.adb.run(
        ["-s", this.device.transportAddr, "shell", "input", "keyevent", "67"],
        5_000,
      );
      this.session.trace.invalidateScreenEvidence?.();
    });
  }

  async getClipboard(): Promise<string> {
    return await this.runWithAutoUnlock(async () => {
      if (this.device instanceof SwiptIOSDevice) {
        const res = await this.device.client.evaluate<string>(
          "String((await device.getPasteboard?.()) ?? '')",
        );
        return typeof res === "string" ? res : "";
      }
      const res = await this.adb.run(
        ["-s", this.device.transportAddr, "shell", "cmd", "clipboard", "get"],
        5_000,
      );
      if (res.exitCode === 0) {
        return res.stdout.trim();
      }
      throw new Error(res.stderr.trim() || "Failed to read Android clipboard");
    });
  }

  async setClipboard(text: string): Promise<void> {
    if (this.session.dryRun) {
      return;
    }
    await this.runWithAutoUnlock(async () => {
      if (this.device instanceof SwiptIOSDevice) {
        await this.device.client.evaluate(`await device.setPasteboard(${JSON.stringify(text)})`);
        return;
      }
      if (this.clipboardSetter) {
        await this.clipboardSetter(text);
        return;
      }
      const res = await this.adb.run(
        [
          "-s",
          this.device.transportAddr,
          "shell",
          `cmd clipboard set ${escapeAndroidShellArg(text)}`,
        ],
        5_000,
      );
      if (res.exitCode !== 0) {
        throw new Error(res.stderr.trim() || "Failed to write Android clipboard");
      }
    });
  }

  async shell(command: string): Promise<ShellResult> {
    if (this.session.dryRun) {
      return { exitCode: 0, stdout: "[dry-run]", stderr: "" };
    }
    if (this.device.platform !== "android") {
      return {
        exitCode: 1,
        stdout: "",
        stderr: "Current platform does not support shell commands",
      };
    }
    const res = await this.adb.run(["-s", this.device.transportAddr, "shell", command], 15_000);
    return {
      exitCode: res.exitCode,
      stdout: res.stdout,
      stderr: res.stderr,
    };
  }

  async info(): Promise<DeviceInfo> {
    const { width, height } = await this.device.getDisplaySize();
    return {
      deviceId: this.device.deviceId,
      platform: this.device.platform,
      name: this.deviceName ?? this.device.name,
      width,
      height,
    };
  }

  async size(): Promise<{ width: number; height: number }> {
    return await this.device.getDisplaySize();
  }

  async currentApp(): Promise<string> {
    return await this.device.currentApp();
  }

  async screenshot(): Promise<Uint8Array> {
    return await this.runWithAutoUnlock(() => this.device.screenshot());
  }

  async readScreen(options?: ScreenReadOptions): Promise<ScreenSnapshot> {
    return await this.runWithAutoUnlock(async () => {
      const obs = await this.screen.read({
        source: options?.source ?? "auto",
        ...(options?.minScore !== undefined ? { minScore: options.minScore } : {}),
        signal: this.session.signal,
      });
      if (obs.width > 0 && obs.height > 0) {
        this.cachedDisplaySize = { width: obs.width, height: obs.height, fetchedAt: Date.now() };
      }
      this.session.trace.recordScreenEvidence?.(obs);
      this.checkWatchdog(obs);
      return {
        width: obs.width,
        height: obs.height,
        packageName: obs.packageName,
        source: obs.source,
        capturedAt: obs.capturedAt,
        nodes: obs.nodes.map(toScreenNode),
        ...(obs.unpositionedText?.length ? { unpositionedText: obs.unpositionedText } : {}),
      };
    });
  }

  async hierarchy(): Promise<string> {
    return await this.runWithAutoUnlock(() => this.device.dumpHierarchy());
  }
}

/**
 * 脚本 KV 存储句柄（支持可选 TTL 过期与 dry-run 内存 overlay）。
 */
export class KvStoreHandle implements StoreHandle {
  private readonly namespace: string;
  private readonly overlay = new Map<string, unknown>();
  private readonly removed = new Set<string>();

  constructor(
    private readonly kvRepo: KvRepository,
    scriptId: string,
    private readonly runMode: RunMode = "live",
    accountScopeId?: string,
  ) {
    this.namespace = accountScopeId
      ? `script:${scriptId}:env:${accountScopeId}`
      : `script:${scriptId}`;
  }

  async get(key: string): Promise<unknown> {
    if (this.removed.has(key)) {
      return undefined;
    }
    const now = Date.now();
    if (this.overlay.has(key)) {
      const unwrapped = unwrapTtlValue(this.overlay.get(key), now);
      if (unwrapped.expired) {
        this.overlay.delete(key);
        this.removed.add(key);
        return undefined;
      }
      return unwrapped.value;
    }
    const raw = this.kvRepo.get(this.namespace, key);
    if (raw === undefined) {
      return undefined;
    }
    const unwrapped = unwrapTtlValue(raw, now);
    if (unwrapped.expired) {
      if (this.runMode === "live") {
        this.kvRepo.delete(this.namespace, key);
      } else {
        this.removed.add(key);
      }
      return undefined;
    }
    return unwrapped.value;
  }

  async set(key: string, value: unknown, options?: ScriptStoreSetOptions): Promise<void> {
    const stored = wrapTtlValue(value, options);
    if (this.runMode === "dryRun") {
      this.removed.delete(key);
      this.overlay.set(key, stored);
      return;
    }
    this.kvRepo.set(this.namespace, key, stored);
  }

  async delete(key: string): Promise<boolean> {
    if (this.runMode === "live") {
      return this.kvRepo.delete(this.namespace, key);
    }
    const existed =
      !this.removed.has(key) &&
      (this.overlay.has(key) || this.kvRepo.get(this.namespace, key) !== undefined);
    this.overlay.delete(key);
    this.removed.add(key);
    return existed;
  }

  async list(prefix?: string): Promise<Record<string, unknown>> {
    const now = Date.now();
    const persisted = this.kvRepo.listByNamespace(this.namespace);
    const merged = new Map<string, unknown>();
    for (const [k, raw] of Object.entries(persisted)) {
      if (this.removed.has(k)) continue;
      merged.set(k, raw);
    }
    for (const [k, raw] of this.overlay.entries()) {
      merged.set(k, raw);
    }
    const out: Record<string, unknown> = {};
    for (const [k, raw] of merged.entries()) {
      if (prefix && !k.startsWith(prefix)) continue;
      const unwrapped = unwrapTtlValue(raw, now);
      if (unwrapped.expired) {
        if (this.runMode === "live") {
          this.kvRepo.delete(this.namespace, k);
        }
        continue;
      }
      out[k] = unwrapped.value;
    }
    return out;
  }
}

export class ApprovalInteractHandle implements InteractHandle {
  constructor(
    private readonly opts: {
      runMode: RunMode;
      trace: TraceLoggerContract;
      manager?: ApprovalManager;
      scriptId?: string;
      runId: string;
      targetKind?: TargetKind;
      targetId?: string;
      signal?: AbortSignal;
    },
  ) {}

  async waitForApproval(request: ApprovalWaitRequest): Promise<ApprovalWaitResult> {
    if (this.opts.runMode === "dryRun") {
      this.opts.trace.info(`[dry-run] Skipped waitForApproval: ${request.title}`, {
        dryRun: true,
        actions: request.actions.map((a) => a.id),
      });
      const values: Record<string, unknown> = {};
      for (const f of request.fields ?? []) {
        if (f.default !== undefined) {
          values[f.id] = f.default;
        }
      }
      return {
        approvalId: "dry-run",
        status: "resolved",
        action: request.actions[0]?.id,
        ...(request.fields?.length ? { values } : {}),
        resolvedBy: "dry-run",
        waitedMs: 0,
      };
    }
    if (!this.opts.manager) {
      throw new Error("ApprovalManager is not available in this runtime");
    }
    return await this.opts.manager.waitForApproval(request, {
      scriptId: this.opts.scriptId,
      runId: this.opts.runId,
      targetKind: this.opts.targetKind,
      targetId: this.opts.targetId,
      signal: this.opts.signal,
    });
  }

  async requestApproval(request: ApprovalAsyncRequest): Promise<ApprovalAsyncReceipt> {
    if (this.opts.runMode === "dryRun") {
      this.opts.trace.info(`[dry-run] Skipped requestApproval: ${request.title}`, {
        dryRun: true,
        actions: request.actions.map((a) => a.id),
      });
      return {
        approvalId: "dry-run",
        expiresAt: Date.now() + (request.ttlMs ?? 86_400_000),
      };
    }
    if (!this.opts.manager) {
      throw new Error("ApprovalManager is not available in this runtime");
    }
    return await this.opts.manager.requestApproval(request, {
      scriptId: this.opts.scriptId,
      runId: this.opts.runId,
      targetKind: this.opts.targetKind,
      targetId: this.opts.targetId,
    });
  }
}

export class SessionNotifyHandle implements NotifyHandle {
  /** dry-run 期间被拦下的通知，便于测试与运行报告核对。 */
  readonly intercepted: NotifyMessage[] = [];

  constructor(
    private readonly session: AutomationSession,
    private readonly runMode: RunMode = "live",
  ) {}

  async send(message: NotifyMessage): Promise<void> {
    if (this.runMode === "dryRun") {
      this.intercepted.push(message);
      this.session.trace.info(
        `[dry-run] Skipped notification: ${message.title ?? "Script Notification"} / ${message.body}`,
        { dryRun: true, level: message.level ?? "info" },
      );
      return;
    }
    const severity: NotificationSeverity =
      message.level === "error" ? "error" : message.level === "warn" ? "warn" : "info";
    const actionUrl = message.actionUrl?.trim();
    await this.session.notify({
      title: message.title ?? "Script Notification",
      body: message.body,
      severity,
      ...(actionUrl ? { actionUrl } : {}),
      metadata: { eventType: "script.notify" },
    });
  }
}

/**
 * 不依赖物理设备会话的通知句柄（供 headless 无设备任务复用统一通知路由）。
 */
export class TraceNotifyHandle implements NotifyHandle {
  readonly intercepted: NotifyMessage[] = [];

  constructor(
    private readonly trace: TraceLoggerContract,
    private readonly emitNotification: (event: NotificationEvent) => void,
    private readonly context: {
      runId: string;
      scriptId?: string;
      targetKind?: TargetKind;
      targetId?: string;
    },
    private readonly runMode: RunMode = "live",
  ) {}

  async send(message: NotifyMessage): Promise<void> {
    if (this.runMode === "dryRun") {
      this.intercepted.push(message);
      this.trace.info(
        `[dry-run] Skipped notification: ${message.title ?? "Script Notification"} / ${message.body}`,
        { dryRun: true, level: message.level ?? "info" },
      );
      return;
    }
    const severity: NotificationSeverity =
      message.level === "error" ? "error" : message.level === "warn" ? "warn" : "info";
    const actionUrl = message.actionUrl?.trim();
    this.emitNotification({
      title: message.title ?? "Script Notification",
      body: message.body,
      severity,
      runId: this.context.runId,
      ...(this.context.targetKind ? { targetKind: this.context.targetKind } : {}),
      ...(this.context.targetId ? { targetId: this.context.targetId } : {}),
      ...(actionUrl ? { actionUrl } : {}),
      ts: Date.now(),
      metadata: { eventType: "script.notify" },
    });
  }
}

/**
 * 不依赖物理设备会话的日志句柄（供 headless 无设备任务直通 TraceLogger / SSE）。
 */
export class TraceLogHandle implements LogHandle {
  constructor(
    private readonly trace: TraceLoggerContract,
    private readonly contextMeta?: { scriptId: string; entryId?: string },
  ) {}

  log(entry: ScriptLogEntry): void {
    const mergedMeta = this.contextMeta
      ? { ...this.contextMeta, ...(entry.meta ?? {}) }
      : entry.meta;
    const opts = {
      ...(entry.step ? { step: entry.step } : {}),
      ...(entry.reason ? { reason: entry.reason } : {}),
      ...(entry.ts ? { ts: entry.ts } : {}),
    };
    switch (entry.kind) {
      case "action":
        this.trace.act(entry.message, entry.reason, mergedMeta, opts);
        break;
      case "decision":
        this.trace.decide(entry.message, entry.reason, mergedMeta, opts);
        break;
      case "lifecycle":
        this.trace.lifecycle(entry.level, entry.message, mergedMeta, opts);
        break;
      case "console":
        if (this.trace.console) {
          this.trace.console(entry.level, entry.message, mergedMeta, opts);
        } else {
          this.trace.info(entry.message, mergedMeta, opts);
        }
        break;
      case "step":
        if (this.trace.step) {
          this.trace.step(entry.level, entry.message, mergedMeta, opts);
        } else {
          this.trace.info(entry.message, mergedMeta, opts);
        }
        break;
      default:
        switch (entry.level) {
          case "debug":
            if (this.trace.debug) {
              this.trace.debug(entry.message, mergedMeta, opts);
            } else {
              this.trace.info(entry.message, mergedMeta, opts);
            }
            break;
          case "warn":
            this.trace.warn(entry.message, mergedMeta, opts);
            break;
          case "error":
            this.trace.error(entry.message, mergedMeta, opts);
            break;
          default:
            this.trace.info(entry.message, mergedMeta, opts);
            break;
        }
        break;
    }
  }
}

export class SessionLogHandle extends TraceLogHandle {
  constructor(session: AutomationSession, contextMeta?: { scriptId: string; entryId?: string }) {
    super(session.trace, contextMeta);
  }
}

/**
 * 环境变量句柄（支持 dry-run 拦截状态回写与受控写回内存层隔离）。
 */
export class EnvVarHandle implements EnvHandle {
  private readonly markedStatuses = new Map<string, ScriptEnvStatus>();
  private readonly dryRunOverlay = new Map<
    string,
    {
      id: string;
      name: string;
      value: string;
      remark: string;
      enabled: boolean;
      status: ScriptEnvStatus;
    }
  >();
  private dryRunSeq = 0;

  constructor(
    private readonly envRepo: EnvRepository,
    private readonly runMode: RunMode = "live",
    private readonly trace?: TraceLoggerContract,
    private readonly scopedAccount?: { envId: string; envName: string },
    private readonly onEnvUnhealthy?: (envId: string, status: "expired" | "invalid") => void,
    private readonly envBindings?: ScriptEnvBindingMap,
  ) {}

  getMarkedStatus(envId: string): ScriptEnvStatus | undefined {
    return this.markedStatuses.get(envId);
  }

  private resolveBoundSlotForRecord(id: string, physicalName: string): string | undefined {
    if (!this.envBindings) return undefined;
    for (const [slotName, binding] of Object.entries(this.envBindings)) {
      if (binding.targetEnvId && binding.targetEnvId === id) {
        return slotName;
      }
    }
    for (const [slotName, binding] of Object.entries(this.envBindings)) {
      if (!binding.targetEnvId && binding.targetName === physicalName) {
        return slotName;
      }
    }
    return undefined;
  }

  private isScopedSlot(slotName: string): boolean {
    if (!this.scopedAccount) return false;
    const binding = this.envBindings?.[slotName];
    if (binding) {
      return binding.targetEnvId
        ? binding.targetEnvId === this.scopedAccount.envId
        : binding.targetName === this.scopedAccount.envName;
    }
    return slotName === this.scopedAccount.envName;
  }

  getCurrentEnvName(): string | undefined {
    if (!this.scopedAccount) return undefined;
    const boundSlot = this.resolveBoundSlotForRecord(
      this.scopedAccount.envId,
      this.scopedAccount.envName,
    );
    return boundSlot ?? this.scopedAccount.envName;
  }

  private toScriptEntry(item: {
    id: string;
    name: string;
    value: string;
    remark?: string;
    status: ScriptEnvStatus;
  }): ScriptEnvEntry {
    return {
      id: item.id,
      name: item.name,
      value: item.value,
      ...(item.remark ? { remark: item.remark } : {}),
      status: item.status,
    };
  }

  async get(name: string): Promise<string | undefined> {
    if (this.isScopedSlot(name) && this.scopedAccount) {
      const overlaid = this.dryRunOverlay.get(this.scopedAccount.envId);
      if (overlaid) return overlaid.value;
      const rec = this.envRepo.getById(this.scopedAccount.envId);
      return rec?.value;
    }
    const entries = await this.list(name);
    return entries[0]?.value;
  }

  async list(name: string): Promise<ScriptEnvEntry[]> {
    if (this.isScopedSlot(name) && this.scopedAccount) {
      const overlaid = this.dryRunOverlay.get(this.scopedAccount.envId);
      if (overlaid) return [this.toScriptEntry(overlaid)];
      const rec = this.envRepo.getById(this.scopedAccount.envId);
      if (!rec) return [];
      return [this.toScriptEntry(rec)];
    }

    const binding = this.envBindings?.[name];
    if (binding?.targetEnvId) {
      const overlaid = this.dryRunOverlay.get(binding.targetEnvId);
      const effective = overlaid ?? this.envRepo.getById(binding.targetEnvId);
      if (!effective?.enabled) return [];
      return [this.toScriptEntry(effective)];
    }

    const physicalName = binding?.targetName ?? name;
    if (this.runMode === "dryRun" && this.dryRunOverlay.size > 0) {
      const persisted = this.envRepo.listByName(physicalName);
      const seen = new Set<string>();
      const merged: ScriptEnvEntry[] = [];
      for (const item of persisted) {
        seen.add(item.id);
        const overlaid = this.dryRunOverlay.get(item.id);
        const effective = overlaid ?? item;
        if (effective.enabled) {
          merged.push(this.toScriptEntry(effective));
        }
      }
      for (const item of this.dryRunOverlay.values()) {
        if (item.name === physicalName && !seen.has(item.id) && item.enabled) {
          merged.push(this.toScriptEntry(item));
        }
      }
      return merged;
    }
    return this.envRepo
      .listByName(physicalName, { enabledOnly: true })
      .map((item) => this.toScriptEntry(item));
  }

  async markStatus(id: string, status: ScriptEnvStatus, message?: string): Promise<void> {
    this.markedStatuses.set(id, status);
    if (this.runMode === "dryRun") {
      const overlaid = this.dryRunOverlay.get(id);
      if (overlaid) {
        overlaid.status = status;
      }
      this.trace?.info(
        `[dry-run] Skipped env.markStatus(${id}, ${status})${message ? `: ${message}` : ""}`,
        { dryRun: true, envId: id, status },
      );
      return;
    }
    this.envRepo.markStatus(id, status, message);
    if (status === "expired" || status === "invalid") {
      this.onEnvUnhealthy?.(id, status);
    }
  }

  async markCurrent(status: ScriptEnvStatus, message?: string): Promise<void> {
    if (!this.scopedAccount) {
      throw new Error(
        "ctx.env.markCurrent() requires manifest.accountEnv to be declared on the script",
      );
    }
    await this.markStatus(this.scopedAccount.envId, status, message);
  }

  async set(name: string, value: string, options?: ScriptEnvWriteOptions): Promise<ScriptEnvEntry> {
    const trimmedName = name.trim();
    const binding = this.envBindings?.[trimmedName];
    const physicalName = binding?.targetName ?? trimmedName;

    if (this.runMode === "dryRun") {
      const entry = this.applyDryRunSet(trimmedName, physicalName, value, options);
      this.trace?.info(`[dry-run] Skipped env.set(${physicalName}, id=${entry.id})`, {
        dryRun: true,
        envName: physicalName,
        envId: entry.id,
      });
      return entry;
    }

    let record:
      | { id: string; name: string; value: string; remark: string; status: ScriptEnvStatus }
      | undefined;
    let created = false;

    if (options?.id) {
      const existing = this.envRepo.getById(options.id);
      if (!existing) {
        throw new Error(`Env variable '${options.id}' not found`);
      }
      const idMatchesBinding = binding?.targetEnvId
        ? existing.id === binding.targetEnvId
        : existing.name === physicalName;
      if (!idMatchesBinding) {
        throw new Error(
          `Env variable '${options.id}' belongs to '${existing.name}', not '${physicalName}'`,
        );
      }
      record = this.envRepo.update(existing.id, {
        value,
        status: "active",
        statusMessage: "",
        ...(options.remark !== undefined ? { remark: options.remark } : {}),
        ...(options.tags !== undefined ? { tags: options.tags } : {}),
        ...(options.enabled !== undefined ? { enabled: options.enabled } : {}),
      });
    } else if (
      this.isScopedSlot(trimmedName) &&
      this.scopedAccount &&
      options?.remark === undefined
    ) {
      const existing = this.envRepo.getById(this.scopedAccount.envId);
      if (!existing) {
        throw new Error(`Scoped account env '${this.scopedAccount.envId}' not found`);
      }
      record = this.envRepo.update(existing.id, {
        value,
        status: "active",
        statusMessage: "",
        ...(options?.tags !== undefined ? { tags: options.tags } : {}),
        ...(options?.enabled !== undefined ? { enabled: options.enabled } : {}),
      });
    } else if (binding?.targetEnvId && options?.remark === undefined) {
      const existing = this.envRepo.getById(binding.targetEnvId);
      if (!existing) {
        throw new Error(`Bound env variable '${binding.targetEnvId}' not found`);
      }
      record = this.envRepo.update(existing.id, {
        value,
        status: "active",
        statusMessage: "",
        ...(options?.tags !== undefined ? { tags: options.tags } : {}),
        ...(options?.enabled !== undefined ? { enabled: options.enabled } : {}),
      });
    } else if (options?.remark !== undefined) {
      const res = this.envRepo.upsertByNameAndRemark({
        name: physicalName,
        value,
        remark: options.remark,
        tags: options.tags,
        enabled: options.enabled,
      });
      record = res.record;
      created = res.created;
    } else {
      const sameName = this.envRepo.listByName(physicalName);
      if (sameName.length === 1 && sameName[0]) {
        record = this.envRepo.update(sameName[0].id, {
          value,
          status: "active",
          statusMessage: "",
          ...(options?.tags !== undefined ? { tags: options.tags } : {}),
          ...(options?.enabled !== undefined ? { enabled: options.enabled } : {}),
        });
      } else {
        const res = this.envRepo.upsertByNameAndRemark({
          name: physicalName,
          value,
          remark: "",
          tags: options?.tags,
          enabled: options?.enabled,
        });
        record = res.record;
        created = res.created;
      }
    }

    if (!record) {
      throw new Error(`Failed to persist env variable '${physicalName}'`);
    }
    this.markedStatuses.set(record.id, "active");
    this.trace?.info(
      `${created ? "Created" : "Updated"} env variable '${record.name}' (${record.id})`,
      { envName: record.name, envId: record.id, created },
    );
    return this.toScriptEntry(record);
  }

  private applyDryRunSet(
    slotName: string,
    physicalName: string,
    value: string,
    options?: ScriptEnvWriteOptions,
  ): ScriptEnvEntry {
    const lookupById = (id: string) => this.dryRunOverlay.get(id) ?? this.envRepo.getById(id);
    const binding = this.envBindings?.[slotName];

    let targetId: string | undefined;
    let targetName = physicalName;
    let baseRemark = "";
    let baseEnabled = true;

    if (options?.id) {
      const existing = lookupById(options.id);
      if (!existing) {
        throw new Error(`Env variable '${options.id}' not found`);
      }
      const idMatchesBinding = binding?.targetEnvId
        ? existing.id === binding.targetEnvId
        : existing.name === physicalName;
      if (!idMatchesBinding) {
        throw new Error(
          `Env variable '${options.id}' belongs to '${existing.name}', not '${physicalName}'`,
        );
      }
      targetId = existing.id;
      targetName = existing.name;
      baseRemark = existing.remark;
      baseEnabled = existing.enabled;
    } else if (this.isScopedSlot(slotName) && this.scopedAccount && options?.remark === undefined) {
      const existing = lookupById(this.scopedAccount.envId);
      if (!existing) {
        throw new Error(`Scoped account env '${this.scopedAccount.envId}' not found`);
      }
      targetId = existing.id;
      targetName = existing.name;
      baseRemark = existing.remark;
      baseEnabled = existing.enabled;
    } else if (binding?.targetEnvId && options?.remark === undefined) {
      const existing = lookupById(binding.targetEnvId);
      if (!existing) {
        throw new Error(`Bound env variable '${binding.targetEnvId}' not found`);
      }
      targetId = existing.id;
      targetName = existing.name;
      baseRemark = existing.remark;
      baseEnabled = existing.enabled;
    } else if (options?.remark !== undefined) {
      const wantRemark = options.remark.trim();
      const existing =
        [...this.dryRunOverlay.values()].find(
          (i) => i.name === physicalName && i.remark === wantRemark,
        ) ?? this.envRepo.listByName(physicalName).find((i) => i.remark === wantRemark);
      if (existing) {
        targetId = existing.id;
        baseRemark = existing.remark;
        baseEnabled = existing.enabled;
      } else {
        this.dryRunSeq += 1;
        targetId = `dryrun_env_${this.dryRunSeq}`;
        baseRemark = wantRemark;
      }
    } else {
      const persisted = this.envRepo.listByName(physicalName);
      const overlayOnly = [...this.dryRunOverlay.values()].filter(
        (i) => i.name === physicalName && !persisted.some((p) => p.id === i.id),
      );
      const totalCount = persisted.length + overlayOnly.length;
      if (totalCount === 1) {
        const only = persisted[0] ?? overlayOnly[0];
        if (only) {
          targetId = only.id;
          baseRemark = only.remark;
          baseEnabled = only.enabled;
        }
      } else {
        const existingBlank =
          [...this.dryRunOverlay.values()].find(
            (i) => i.name === physicalName && i.remark === "",
          ) ?? persisted.find((i) => i.remark === "");
        if (existingBlank) {
          targetId = existingBlank.id;
          baseRemark = existingBlank.remark;
          baseEnabled = existingBlank.enabled;
        } else {
          this.dryRunSeq += 1;
          targetId = `dryrun_env_${this.dryRunSeq}`;
        }
      }
    }

    const id = targetId ?? `dryrun_env_${++this.dryRunSeq}`;
    const updated = {
      id,
      name: targetName,
      value,
      remark: options?.remark !== undefined ? options.remark.trim() : baseRemark,
      enabled: options?.enabled !== undefined ? options.enabled : baseEnabled,
      status: "active" as ScriptEnvStatus,
    };
    this.dryRunOverlay.set(id, updated);
    this.markedStatuses.set(id, "active");
    return this.toScriptEntry(updated);
  }

  async setCurrent(value: string): Promise<ScriptEnvEntry> {
    if (!this.scopedAccount) {
      throw new Error(
        "ctx.env.setCurrent() is only available inside an accountEnv or cross-modal recovery script run",
      );
    }
    return await this.set(this.getCurrentEnvName() ?? this.scopedAccount.envName, value, {
      id: this.scopedAccount.envId,
    });
  }

  async getNameById(id: string): Promise<string | undefined> {
    const rec = this.dryRunOverlay.get(id) ?? this.envRepo.getById(id);
    if (!rec) return undefined;
    const boundSlot = this.resolveBoundSlotForRecord(rec.id, rec.name);
    if (boundSlot) return boundSlot;
    if (this.scopedAccount && this.scopedAccount.envId === id) {
      return this.scopedAccount.envName;
    }
    // 若同名槽位已被显式重映射到其他目标，禁止回退暴露原物理同名条目
    if (this.envBindings?.[rec.name]) {
      return undefined;
    }
    return rec.name;
  }
}
