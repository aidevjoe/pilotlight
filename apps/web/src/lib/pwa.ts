import { useEffect } from "react";

/** 在投屏或实时监视活跃期间申请屏幕常亮（Screen Wake Lock），切后台自动释放、回前台自动续期 */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || typeof navigator === "undefined" || typeof document === "undefined") return;
    const wakeLock = navigator.wakeLock;
    if (!wakeLock || typeof wakeLock.request !== "function") return;

    let cancelled = false;
    let sentinel: WakeLockSentinel | null = null;

    const acquire = () => {
      if (cancelled || document.visibilityState !== "visible") return;
      void wakeLock
        .request("screen")
        .then((next) => {
          if (cancelled) {
            void next.release().catch(() => {});
            return;
          }
          sentinel = next;
        })
        .catch(() => {
          // 低电量模式、无权限或浏览器不支持时静默忽略
        });
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        acquire();
      } else if (sentinel) {
        const cur = sentinel;
        sentinel = null;
        void cur.release().catch(() => {});
      }
    };

    acquire();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (sentinel) {
        const cur = sentinel;
        sentinel = null;
        void cur.release().catch(() => {});
      }
    };
  }, [active]);
}

/** 检测当前环境是否为触摸移动端或 Standalone PWA */
export function isTouchOrStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return (
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia?.("(display-mode: standalone)")?.matches === true ||
    window.matchMedia?.("(pointer: coarse)")?.matches === true
  );
}

/** 检测当前环境是否支持 Web Share API 文件分享 */
export function canUseWebShare(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function" &&
    typeof navigator.canShare === "function"
  );
}

/** 通过系统分享面板分享文件；用户取消返回 "cancelled"，不支持返回 "unsupported" */
export async function shareFile(
  file: File,
  title?: string,
): Promise<"shared" | "cancelled" | "unsupported"> {
  if (!canUseWebShare()) return "unsupported";
  try {
    if (!navigator.canShare({ files: [file] })) return "unsupported";
    await navigator.share({ files: [file], title });
    return "shared";
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return "cancelled";
    }
    return "unsupported";
  }
}
