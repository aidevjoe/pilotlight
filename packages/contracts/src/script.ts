export type ScriptPermission =
  | "device.read"
  | "device.input"
  | "device.shell"
  | "ocr.read"
  | "kv.rw"
  | "notify.send"
  | "http.outbound"
  | "env.read"
  | "env.status"
  | "env.write"
  | "ai.invoke"
  | "ssh.exec";

export interface StoredScriptManifest {
  scriptId: string;
  name: string;
  version: string;
  minPilotVersion?: string;
  entry: string;
  platforms?: Array<"android" | "ios" | "headless">;
  permissions: ScriptPermission[];
  timeoutMs?: number;
  description?: string;
}

export interface ScriptRecord {
  scriptId: string;
  name: string;
  version: string;
  runtime: "L2-subprocess";
  sourceCode: string;
  manifest: StoredScriptManifest;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}
