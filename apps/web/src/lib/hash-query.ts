/**
 * Hash URL 查询参数读写工具（例如 `#/history?status=failed&q=jd`）。
 * 保持 `#/tab` 或 `#/tab/subTab` 路径不变，仅更新 `?` 后的筛选参数，
 * 使用 `history.replaceState` 避免污染浏览器历史栈。
 */

export function readHashQuery(hash?: string): URLSearchParams {
  if (typeof window === "undefined" && hash === undefined) {
    return new URLSearchParams();
  }
  const raw = hash ?? window.location.hash;
  const qIdx = raw.indexOf("?");
  if (qIdx < 0) return new URLSearchParams();
  return new URLSearchParams(raw.slice(qIdx + 1));
}

export function writeHashQuery(
  updates: Record<string, string | null | undefined>,
  defaults: Record<string, string> = {},
): void {
  if (typeof window === "undefined") return;
  const raw = window.location.hash || "#/";
  const qIdx = raw.indexOf("?");
  const basePath = qIdx >= 0 ? raw.slice(0, qIdx) : raw;
  const params = new URLSearchParams(qIdx >= 0 ? raw.slice(qIdx + 1) : "");

  for (const [key, value] of Object.entries(updates)) {
    const trimmed = value?.trim() ?? "";
    const defVal = defaults[key] ?? "";
    if (!trimmed || trimmed === defVal) {
      params.delete(key);
    } else {
      params.set(key, trimmed);
    }
  }

  const nextQuery = params.toString();
  const nextHash = nextQuery ? `${basePath}?${nextQuery}` : basePath;
  if (nextHash === window.location.hash) return;
  try {
    window.history.replaceState(null, "", nextHash);
  } catch {
    // ignore history errors in restricted environments
  }
}
