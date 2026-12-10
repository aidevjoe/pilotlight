export const OFFLINE_WORDS = [
  "adb",
  "device offline",
  "device not found",
  "no devices",
  "unauthorized",
  "not connected",
  "is offline",
  "unreachable",
  "设备未连接",
  "没有已授权的",
  "atx-agent",
  "uiautomator2",
  "connection aborted",
  "connection reset",
  "remote end closed",
  "econnrefused",
  "econnreset",
  "etimedout",
] as const;

export const DEVICE_RETRY_DELAY_MS = 120_000;
export const DEVICE_RECOVERED_DELAY_MS = 15_000;

export function looksOffline(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? "");
  const lowered = text.toLowerCase();
  return OFFLINE_WORDS.some((word) => lowered.includes(word));
}
