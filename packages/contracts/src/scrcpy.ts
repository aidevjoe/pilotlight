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
  /** 可选：Android 10+ 虚拟副屏规格（如 "1080x1920/320"、"1920x1080/240" 或 "auto"）；未设置表示使用物理主屏。 */
  newDisplay?: string;
}

/** 服务端探测到的单设备 Scrcpy 能力缓存（存储在 DeviceRecord.metadata.scrcpyCapabilities 中）。 */
export interface DeviceScrcpyCapabilities {
  /** Android API Level（ro.build.version.sdk）。 */
  androidSdk?: number;
  /**
   * 仅在明确确认不支持（系统低于 Android 10 / API 29，或实测虚拟副屏缺少系统信任/公共/装饰标志）时为 false；
   * 探测失败或未知一律保持 undefined（fail-open，避免误杀）。
   */
  virtualDisplaySupported?: boolean;
}

/** 虚拟副屏最低 Android API Level（Android 10 / API 29）。 */
export const MIN_VIRTUAL_DISPLAY_ANDROID_SDK = 29;

/** 从 DeviceRecord.metadata 中安全提取 Scrcpy 设备能力缓存。 */
export function extractDeviceScrcpyCapabilities(
  metadata: Record<string, unknown> | undefined | null,
): DeviceScrcpyCapabilities | null {
  if (!metadata || typeof metadata !== "object") {
    return null;
  }
  const raw = metadata.scrcpyCapabilities;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const out: DeviceScrcpyCapabilities = {};
  if (
    typeof obj.androidSdk === "number" &&
    Number.isInteger(obj.androidSdk) &&
    obj.androidSdk >= 1 &&
    obj.androidSdk <= 100
  ) {
    out.androidSdk = obj.androidSdk;
  }
  if (typeof obj.virtualDisplaySupported === "boolean") {
    out.virtualDisplaySupported = obj.virtualDisplaySupported;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * 仅在明确确认当前设备不支持虚拟副屏时返回 true（零误杀原则：未知/未探测默认返回 false）。
 */
export function isVirtualDisplayHiddenForDevice(
  metadata: Record<string, unknown> | undefined | null,
): boolean {
  const caps = extractDeviceScrcpyCapabilities(metadata);
  if (!caps) {
    return false;
  }
  if (caps.virtualDisplaySupported === false) {
    return true;
  }
  if (caps.androidSdk !== undefined && caps.androidSdk < MIN_VIRTUAL_DISPLAY_ANDROID_SDK) {
    return true;
  }
  return false;
}

const NEW_DISPLAY_SPEC_RE = /^(\d{3,4})x(\d{3,4})(?:\/(\d{2,3}))?$/;

/** 校验并规范化 Scrcpy 虚拟副屏参数（支持 "auto" 或 "宽x高" / "宽x高/DPI"）。 */
export function normalizeScrcpyNewDisplay(raw: unknown): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed === "auto") {
    return "auto";
  }
  const m = NEW_DISPLAY_SPEC_RE.exec(trimmed);
  if (!m) {
    return undefined;
  }
  const w = Number(m[1]);
  const h = Number(m[2]);
  const dpi = m[3] ? Number(m[3]) : undefined;
  if (w < 320 || w > 4096 || h < 320 || h > 4096) {
    return undefined;
  }
  if (dpi !== undefined && (dpi < 80 || dpi > 640)) {
    return undefined;
  }
  return dpi !== undefined ? `${w}x${h}/${dpi}` : `${w}x${h}`;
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
  const newDisplay = normalizeScrcpyNewDisplay(obj.newDisplay);
  if (newDisplay) {
    out.newDisplay = newDisplay;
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
): ScrcpyQualityParams & { videoCodec: ScrcpyVideoCodecPreference; newDisplay?: string } {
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
    ...(override?.newDisplay ? { newDisplay: override.newDisplay } : {}),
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
  audio?: boolean;
  audioBitRate?: number;
  newDisplay?: string;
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
  newDisplay?: string;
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

export interface AudioPacket {
  payload: Uint8Array;
  /** 预装帧的 [frameType(3=config|4=data), ...payload] 零拷贝缓冲，供 WS 广播直接发送。 */
  framed?: Uint8Array;
  codec: number;
  pts: bigint;
  config: boolean;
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
    newDisplay?: string;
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

export const REPLAY_CLIP_MIME = "application/x-pilotlight-clip";
export const REPLAY_CLIP_ARTIFACT_NAME = "failure-replay.plclip";
export const REPLAY_CLIP_FRAME_CONFIG = 0;
export const REPLAY_CLIP_FRAME_KEY = 1;
export const REPLAY_CLIP_FRAME_DELTA = 2;

const REPLAY_CLIP_MAGIC = [0x50, 0x4c, 0x43, 0x50] as const; // "PLCP"
const REPLAY_CLIP_VERSION = 1;
const REPLAY_CLIP_HEADER_BYTES = 30;
const REPLAY_CLIP_FRAME_HEADER_BYTES = 9;

export interface ReplayClipMeta {
  codec: "h264" | "h265";
  width: number;
  height: number;
  startTsMs: number;
  endTsMs: number;
  durationMs: number;
  frameCount: number;
  sizeBytes: number;
}

export interface ReplayClipFrame {
  /** 0=config (SPS/PPS/VPS), 1=key, 2=delta */
  frameType: 0 | 1 | 2;
  /** 相对首帧的毫秒偏移 */
  offsetMs: number;
  payload: Uint8Array;
}

export interface DecodedReplayClip {
  meta: ReplayClipMeta;
  frames: ReplayClipFrame[];
}

/**
 * 将带时间戳的视频帧序列编码为紧凑的 `.plclip` 二进制格式，供失败现场环形回放落盘与前端 WebCodecs 直接解码。
 */
export function encodeReplayClip(input: {
  codec: "h264" | "h265";
  width: number;
  height: number;
  startTsMs: number;
  endTsMs: number;
  frames: ReadonlyArray<ReplayClipFrame>;
}): Uint8Array {
  let payloadTotal = 0;
  for (const frame of input.frames) {
    payloadTotal += REPLAY_CLIP_FRAME_HEADER_BYTES + frame.payload.byteLength;
  }
  const out = new Uint8Array(REPLAY_CLIP_HEADER_BYTES + payloadTotal);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  out[0] = REPLAY_CLIP_MAGIC[0];
  out[1] = REPLAY_CLIP_MAGIC[1];
  out[2] = REPLAY_CLIP_MAGIC[2];
  out[3] = REPLAY_CLIP_MAGIC[3];
  view.setUint8(4, REPLAY_CLIP_VERSION);
  view.setUint8(5, input.codec === "h265" ? 1 : 0);
  view.setUint16(6, Math.max(0, Math.min(0xffff, Math.round(input.width))), false);
  view.setUint16(8, Math.max(0, Math.min(0xffff, Math.round(input.height))), false);
  view.setFloat64(10, input.startTsMs, false);
  view.setFloat64(18, Math.max(input.startTsMs, input.endTsMs), false);
  view.setUint32(26, input.frames.length, false);

  let offset = REPLAY_CLIP_HEADER_BYTES;
  for (const frame of input.frames) {
    view.setUint8(offset, frame.frameType);
    view.setUint32(offset + 1, Math.max(0, Math.round(frame.offsetMs)), false);
    view.setUint32(offset + 5, frame.payload.byteLength, false);
    offset += REPLAY_CLIP_FRAME_HEADER_BYTES;
    out.set(frame.payload, offset);
    offset += frame.payload.byteLength;
  }
  return out;
}

/** 仅解析 `.plclip` 30 字节头部元数据，适合服务端列表/详情接口快速读取。 */
export function parseReplayClipHeader(bytes: Uint8Array): ReplayClipMeta | null {
  if (bytes.byteLength < REPLAY_CLIP_HEADER_BYTES) {
    return null;
  }
  if (
    bytes[0] !== REPLAY_CLIP_MAGIC[0] ||
    bytes[1] !== REPLAY_CLIP_MAGIC[1] ||
    bytes[2] !== REPLAY_CLIP_MAGIC[2] ||
    bytes[3] !== REPLAY_CLIP_MAGIC[3]
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint8(4) !== REPLAY_CLIP_VERSION) {
    return null;
  }
  const codec = view.getUint8(5) === 1 ? "h265" : "h264";
  const width = view.getUint16(6, false);
  const height = view.getUint16(8, false);
  const startTsMs = view.getFloat64(10, false);
  const endTsMs = view.getFloat64(18, false);
  const frameCount = view.getUint32(26, false);
  if (!Number.isFinite(startTsMs) || !Number.isFinite(endTsMs) || endTsMs < startTsMs) {
    return null;
  }
  return {
    codec,
    width,
    height,
    startTsMs,
    endTsMs,
    durationMs: Math.max(0, Math.round(endTsMs - startTsMs)),
    frameCount,
    sizeBytes: bytes.byteLength,
  };
}

/** 完整解析 `.plclip` 二进制回放片段，返回元数据与零拷贝帧切片列表。 */
export function decodeReplayClip(bytes: Uint8Array): DecodedReplayClip | null {
  const meta = parseReplayClipHeader(bytes);
  if (!meta) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frames: ReplayClipFrame[] = [];
  let offset = REPLAY_CLIP_HEADER_BYTES;
  for (let i = 0; i < meta.frameCount; i++) {
    if (offset + REPLAY_CLIP_FRAME_HEADER_BYTES > bytes.byteLength) {
      return null;
    }
    const rawType = view.getUint8(offset);
    if (rawType !== 0 && rawType !== 1 && rawType !== 2) {
      return null;
    }
    const offsetMs = view.getUint32(offset + 1, false);
    const payloadLen = view.getUint32(offset + 5, false);
    offset += REPLAY_CLIP_FRAME_HEADER_BYTES;
    if (offset + payloadLen > bytes.byteLength) {
      return null;
    }
    frames.push({
      frameType: rawType,
      offsetMs,
      payload: bytes.subarray(offset, offset + payloadLen),
    });
    offset += payloadLen;
  }
  return { meta, frames };
}
