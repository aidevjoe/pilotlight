/** 统一解析布尔环境变量（支持 1 / true / yes / on，大小写不敏感）。 */
export function parseBoolEnv(raw?: string): boolean {
  const normalized = (raw ?? "").trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

/**
 * 从设备传输地址中安全提取主机名/IP：
 * - 支持带 scheme 的 URL（如 `http://device.local:8080` -> `device.local`）
 * - 支持 `host:port` 与 `[::1]:5555`
 * - USB 序列号等非网络地址回退为调用方指定默认值
 */
export function extractTransportHost(transportAddr: string, fallback = "127.0.0.1"): string {
  const trimmed = transportAddr.trim();
  if (!trimmed) {
    return fallback;
  }
  if (trimmed.includes("://")) {
    try {
      const host = new URL(trimmed).hostname.replace(/^\[|\]$/g, "");
      return host || fallback;
    } catch {
      return fallback;
    }
  }
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    if (closeIdx > 1) {
      return trimmed.slice(1, closeIdx);
    }
  }
  const colonIdx = trimmed.lastIndexOf(":");
  if (colonIdx > 0) {
    const host = trimmed.slice(0, colonIdx).trim();
    return host || fallback;
  }
  return fallback;
}
