import type { DeviceAdapter } from "@pilot/contracts";

export interface U2SpawnedProcess {
  readonly stdout: AsyncIterable<string>;
  readonly exited: Promise<number | null>;
  kill(): Promise<void>;
}

export interface U2AdbBridge {
  shell(command: string, timeoutMs?: number): Promise<string>;
  spawnShell(command: string): U2SpawnedProcess;
  pushFile(localPath: string, remotePath: string): Promise<void>;
  forward(localPort: number, remoteSpec: string): Promise<void>;
  removeForward(localPort: number): Promise<void>;
}

export interface U2ServerConfig {
  deviceId: string;
  transportAddr: string;
  jarPath?: string;
  remoteJarPath?: string;
  deviceServerPort?: number;
  localForwardPort?: number;
  requestTimeoutMs?: number;
  launchTimeoutMs?: number;
  endpointUrl?: string;
  bridge?: U2AdbBridge;
}

export interface U2JsonRpcRequest {
  jsonrpc: "2.0";
  id: string;
  method: string;
  params?: unknown;
}

export interface U2JsonRpcResponse<T = unknown> {
  jsonrpc: "2.0";
  id: string;
  result?: T;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface U2Selector {
  text?: string;
  textContains?: string;
  textMatches?: string;
  textStartsWith?: string;
  className?: string;
  classNameMatches?: string;
  description?: string;
  descriptionContains?: string;
  descriptionMatches?: string;
  descriptionStartsWith?: string;
  checkable?: boolean;
  checked?: boolean;
  clickable?: boolean;
  longClickable?: boolean;
  scrollable?: boolean;
  enabled?: boolean;
  focusable?: boolean;
  focused?: boolean;
  selected?: boolean;
  packageName?: string;
  packageNameMatches?: string;
  resourceId?: string;
  resourceIdMatches?: string;
  index?: number;
  instance?: number;
}

export interface U2DeviceInfo {
  currentPackageName?: string;
  displayWidth: number;
  displayHeight: number;
  displayRotation?: number;
  displaySizeDpX?: number;
  displaySizeDpY?: number;
  productName?: string;
  sdkInt?: number;
  naturalOrientation?: boolean;
}

export interface U2ObjectInfo {
  bounds: { left: number; top: number; right: number; bottom: number };
  visibleBounds?: { left: number; top: number; right: number; bottom: number };
  childCount?: number;
  className?: string;
  contentDescription?: string;
  packageName?: string;
  resourceName?: string;
  text?: string;
  enabled?: boolean;
  clickable?: boolean;
  checked?: boolean;
  scrollable?: boolean;
  selected?: boolean;
}

export interface U2ClientContract extends DeviceAdapter {
  callRpc<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T>;
  ensureServerRunning(): Promise<void>;
  stopServer(): Promise<void>;
  press(key: string | number, meta?: number): Promise<void>;
}
