import { type ReactNode, useEffect, useRef, useState } from "react";

export function isPageHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

/**
 * 页面可见时才执行的定时器：页面隐藏期间跳过回调，省电省请求；
 * 回到前台时立即补触发一次，避免界面停留在过期状态。
 */
export function useVisibleInterval(callback: () => void, delayMs: number, enabled = true): void {
  const cbRef = useRef(callback);
  cbRef.current = callback;
  useEffect(() => {
    if (!enabled) return;
    const id = window.setInterval(() => {
      if (!isPageHidden()) cbRef.current();
    }, delayMs);
    const onVisible = () => {
      if (!isPageHidden()) cbRef.current();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [delayMs, enabled]);
}

/**
 * 局部计时文本：每秒的重渲染只发生在这个叶子组件内，
 * 不再带动外层大组件（监视舱、设备控制台）整棵子树刷新。
 */
export function LiveText({
  render,
  intervalMs = 1000,
}: {
  render: (nowMs: number) => ReactNode;
  intervalMs?: number;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useVisibleInterval(() => setNowMs(Date.now()), intervalMs);
  return <>{render(nowMs)}</>;
}
