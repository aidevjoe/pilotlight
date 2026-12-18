/**
 * 校验并返回安全的外部 http/https URL，非法或非 http(s) 协议（如 javascript:）返回 null。
 */
export function safeExternalUrl(raw?: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}
