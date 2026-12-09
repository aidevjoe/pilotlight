export type ScrcpyMode = "on_demand" | "resident" | "off";
export type ScrcpyVideoCodecPreference = "auto" | "h264" | "h265";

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
  | "click"
  | "swipe"
  | "swipe_points"
  | "back"
  | "home"
  | "key"
  | "input_text"
  | "start_app";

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
