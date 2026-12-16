export function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform || navigator.platform || navigator.userAgent || "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

export function formatShortcut(key: string, opts?: { shift?: boolean; alt?: boolean }): string {
  const apple = isApplePlatform();
  if (apple) {
    return `⌘${opts?.alt ? "⌥" : ""}${opts?.shift ? "⇧" : ""}${key}`;
  }
  const normalizedKey = key === "↵" ? "Enter" : key;
  return `Ctrl+${opts?.alt ? "Alt+" : ""}${opts?.shift ? "Shift+" : ""}${normalizedKey}`;
}
