export type ScrcpyMode = "on_demand" | "resident" | "off";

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
