export type ScrcpyMode = "on_demand" | "resident" | "off";
export type ScrcpyVideoCodecPreference = "auto" | "h264" | "h265";

export type ScrcpyQualityPresetKey = "smooth" | "balanced" | "sharp" | "ultra" | "tablet" | "uhd";

export interface ScrcpyQualityParams {
  maxSize: number;
  maxFps: number;
  videoBitRate: number;
  iFrameInterval: number;
}

export const SCRCPY_QUALITY_PRESETS: Record<ScrcpyQualityPresetKey, ScrcpyQualityParams> = {
  smooth: { maxSize: 720, maxFps: 20, videoBitRate: 1_200_000, iFrameInterval: 2 },
  balanced: { maxSize: 1080, maxFps: 60, videoBitRate: 4_000_000, iFrameInterval: 2 },
  sharp: { maxSize: 1280, maxFps: 30, videoBitRate: 4_500_000, iFrameInterval: 2 },
  ultra: { maxSize: 1280, maxFps: 60, videoBitRate: 6_000_000, iFrameInterval: 2 },
  tablet: { maxSize: 1600, maxFps: 30, videoBitRate: 6_000_000, iFrameInterval: 2 },
  uhd: { maxSize: 1920, maxFps: 60, videoBitRate: 8_000_000, iFrameInterval: 2 },
};

/** 单设备投屏画质覆盖（存储在 DeviceRecord.metadata.scrcpy 中，未设项沿用全局配置）。 */
export interface DeviceScrcpyOverride {
  preset?: ScrcpyQualityPresetKey | "custom";
  maxSize?: number;
  maxFps?: number;
  videoBitRate?: number;
  iFrameInterval?: number;
  videoCodec?: ScrcpyVideoCodecPreference;
}

const VALID_PRESET_KEYS = new Set<string>(Object.keys(SCRCPY_QUALITY_PRESETS));

export function isScrcpyQualityPresetKey(value: unknown): value is ScrcpyQualityPresetKey {
  return typeof value === "string" && VALID_PRESET_KEYS.has(value);
}

export function detectScrcpyQualityPreset(
  params: Pick<ScrcpyQualityParams, "maxSize" | "maxFps" | "videoBitRate" | "iFrameInterval">,
): ScrcpyQualityPresetKey | "custom" {
  for (const [key, preset] of Object.entries(SCRCPY_QUALITY_PRESETS)) {
    if (
      params.maxSize === preset.maxSize &&
      params.maxFps === preset.maxFps &&
      params.videoBitRate === preset.videoBitRate &&
      params.iFrameInterval === preset.iFrameInterval
    ) {
      return key as ScrcpyQualityPresetKey;
    }
  }
  return "custom";
}

/** 从 DeviceRecord.metadata 中安全提取单设备投屏画质覆盖。 */
export function extractDeviceScrcpyOverride(
  metadata: Record<string, unknown> | undefined | null,
): DeviceScrcpyOverride | null {
  if (!metadata || typeof metadata !== "object") {
    return null;
  }
  const raw = metadata.scrcpy;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const out: DeviceScrcpyOverride = {};
  if (obj.preset === "custom" || isScrcpyQualityPresetKey(obj.preset)) {
    out.preset = obj.preset;
  }
  if (typeof obj.maxSize === "number" && Number.isFinite(obj.maxSize) && obj.maxSize > 0) {
    out.maxSize = Math.max(320, Math.min(4096, Math.round(obj.maxSize)));
  }
  if (typeof obj.maxFps === "number" && Number.isFinite(obj.maxFps) && obj.maxFps > 0) {
    out.maxFps = Math.max(1, Math.min(120, Math.round(obj.maxFps)));
  }
  if (
    typeof obj.videoBitRate === "number" &&
    Number.isFinite(obj.videoBitRate) &&
    obj.videoBitRate > 0
  ) {
    out.videoBitRate = Math.max(100_000, Math.min(50_000_000, Math.round(obj.videoBitRate)));
  }
  if (
    typeof obj.iFrameInterval === "number" &&
    Number.isFinite(obj.iFrameInterval) &&
    obj.iFrameInterval > 0
  ) {
    out.iFrameInterval = Math.max(1, Math.min(60, Math.round(obj.iFrameInterval)));
  }
  if (obj.videoCodec === "auto" || obj.videoCodec === "h264" || obj.videoCodec === "h265") {
    out.videoCodec = obj.videoCodec;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** 将全局 scrcpy 配置与单设备画质覆盖合并为最终生效的编码参数。 */
export function resolveDeviceScrcpyParams(
  globalCfg: Pick<
    ScrcpyPolicyConfig,
    "maxSize" | "maxFps" | "videoBitRate" | "iFrameInterval" | "videoCodec"
  >,
  override: DeviceScrcpyOverride | null | undefined,
): ScrcpyQualityParams & { videoCodec: ScrcpyVideoCodecPreference } {
  const presetParams =
    override?.preset && isScrcpyQualityPresetKey(override.preset)
      ? SCRCPY_QUALITY_PRESETS[override.preset]
      : undefined;
  return {
    maxSize: override?.maxSize ?? presetParams?.maxSize ?? globalCfg.maxSize,
    maxFps: override?.maxFps ?? presetParams?.maxFps ?? globalCfg.maxFps,
    videoBitRate: override?.videoBitRate ?? presetParams?.videoBitRate ?? globalCfg.videoBitRate,
    iFrameInterval:
      override?.iFrameInterval ?? presetParams?.iFrameInterval ?? globalCfg.iFrameInterval,
    videoCodec: override?.videoCodec ?? globalCfg.videoCodec ?? "auto",
  };
}

export interface ScrcpyConfig {
  serverPath?: string;
  adbPath?: string;
  deviceId: string;
  transportAddr: string;
  version: string;
  maxSize: number;
  maxFps: number;
  videoBitRate: number;
  iFrameInterval: number;
  videoCodec: "h264" | "h265";
  stayAwake: boolean;
  powerOffOnClose: boolean;
  cleanup: boolean;
  powerOn: boolean;
  connectTimeoutMs: number;
}

export interface ScrcpyPolicyConfig {
  mode: ScrcpyMode;
  preconnectLeadSeconds: number;
  releaseIdleSeconds: number;
  policyIntervalSeconds: number;
  idleReleaseDelaySeconds: number;
  manualHoldTtlSeconds: number;
  deviceLeaseCountsAsHold: boolean;
  maxSize: number;
  maxFps: number;
  videoBitRate: number;
  iFrameInterval: number;
  videoCodec?: ScrcpyVideoCodecPreference;
  clipboardSync: boolean;
  turnScreenOffOnConnect: boolean;
  powerOffOnClose: boolean;
  autoUnlock: boolean;
  screenGuard: boolean;
  screenGuardInterval: number;
  screenGuardHold: number;
}

export interface VideoPacket {
  payload: Uint8Array;
  /** 预装帧的 [frameType, ...payload] 零拷贝缓冲，供 WS 广播直接发送。 */
  framed?: Uint8Array;
  codec?: number;
  pts: bigint;
  config: boolean;
  keyFrame: boolean;
  session: boolean;
  width: number;
  height: number;
}

export interface DeviceMessage {
  type: "clipboard" | "ack_clipboard" | "uhid_output";
  text?: string;
  sequence?: bigint;
}

export interface ScrcpyClientContract {
  readonly deviceId: string;
  readonly running: boolean;
  start(): Promise<void>;
  stop(): Promise<void>;
  injectTouch(action: number, pointerId: bigint, x: number, y: number): Promise<void>;
  injectKeycode(action: number, keycode: number): Promise<void>;
  setDisplayPower(on: boolean): Promise<void>;
  resetVideo(): Promise<void>;
}

export type DeviceActionKind =
  "click" | "swipe" | "swipe_points" | "back" | "home" | "key" | "input_text" | "start_app";

export interface DeviceActionEvent {
  deviceId: string;
  runId?: string;
  kind: DeviceActionKind;
  ts: number;
  /** 归一化起点 X (0..1)，适配任意画质缩放与横竖屏。 */
  nx?: number;
  /** 归一化起点 Y (0..1)。 */
  ny?: number;
  /** 滑动归一化终点 X (0..1)。 */
  nx2?: number;
  /** 滑动归一化终点 Y (0..1)。 */
  ny2?: number;
  /** 多点轨迹归一化坐标 [[nx, ny], ...]。 */
  points?: ReadonlyArray<readonly [number, number]>;
  /** 滑动预计耗时（毫秒），用于匹配前端轨迹动画时长。 */
  durationMs?: number;
  /** 可选动作标签（如返回、输入文本、启动应用等）。 */
  label?: string;
}

export interface ScrcpyScreenSummary {
  screenOn: boolean | null;
  awake: boolean | null;
  locked: boolean | null;
  known: boolean;
  guardEnabled: boolean;
  manualOnUntil: number;
  note: string;
  recoveries: number;
}

export interface ScrcpyChannelDiagnostics {
  running: boolean;
  viewerCount: number;
  activeCodec: "h264" | "h265";
  hevcFallbackToH264: boolean;
  width: number;
  height: number;
  gopFrames: number;
  gopBytes: number;
  backpressureDrops: number;
  evictedSlowClients: number;
  wsBufferedBytes: number;
  reconnectAttempts: number;
  lastFrameAt: number;
  screenSummary: ScrcpyScreenSummary;
}

export interface DeviceScrcpyHealthSnapshot {
  running: boolean;
  params: {
    source: "global" | "override";
    maxSize: number;
    maxFps: number;
    videoBitRate: number;
    iFrameInterval: number;
    videoCodec: ScrcpyVideoCodecPreference;
  };
  policy: {
    mode: ScrcpyMode;
    wantConnect: boolean;
    reason: string;
    holds: Array<{ key: string; reason: string; expiresAt?: number }>;
    releaseAt: number;
  };
  channel: ScrcpyChannelDiagnostics;
}
