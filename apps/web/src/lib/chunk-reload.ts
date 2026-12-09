const RELOAD_STORAGE_KEY = "pilotlight:chunk-reload-at";
const RELOAD_COOLDOWN_MS = 15_000;

const CHUNK_LOAD_ERROR_PATTERNS = [
  /Failed to fetch dynamically imported module/i,
  /Importing a module script failed/i,
  /Failed to load module script/i,
  /error loading dynamically imported module/i,
  /Loading chunk [\w-]+ failed/i,
  /ChunkLoadError/i,
];

/**
 * 判断错误是否为前端发版/重新打包后，旧页面请求过期懒加载分包触发的加载失败。
 */
export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  const text =
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : typeof error === "string"
        ? error
        : String(error);
  return CHUNK_LOAD_ERROR_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * 在冷却窗口外触发一次页面整页刷新，以拉取新版 index.html 与分包清单。
 * 返回 true 表示已触发刷新；返回 false 表示处于冷却期内（避免离线或服务宕机时死循环刷新）。
 */
export function tryReloadForStaleChunk(): boolean {
  if (typeof window === "undefined") return false;
  const now = Date.now();
  try {
    const raw = window.sessionStorage.getItem(RELOAD_STORAGE_KEY);
    const last = raw ? Number(raw) : 0;
    if (Number.isFinite(last) && now - last < RELOAD_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage.setItem(RELOAD_STORAGE_KEY, String(now));
  } catch {
    // 隐私模式或存储受限时直接放弃自动刷新，交给 ErrorBoundary 手动按钮兜底
    return false;
  }
  window.location.reload();
  return true;
}

/**
 * 监听 Vite 预加载分包失败事件（vite:preloadError），自动刷新以恢复到最新版本。
 */
export function installChunkReloadHandler(): void {
  if (typeof window === "undefined") return;
  window.addEventListener("vite:preloadError", (event) => {
    if (tryReloadForStaleChunk()) {
      event.preventDefault();
    }
  });
}
