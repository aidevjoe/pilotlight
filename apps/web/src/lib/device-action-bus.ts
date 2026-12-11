import type { DeviceActionEvent } from "@pilot/contracts";

type DeviceActionListener = (event: DeviceActionEvent) => void;

const listeners = new Set<DeviceActionListener>();

/** 向已订阅的投屏视图派发脚本手势 / 按键操作事件（绕过 React Context，避免高频重渲染）。 */
export function emitDeviceAction(event: DeviceActionEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // 单个监听器异常不影响其余投屏视图
    }
  }
}

/** 订阅服务端 SSE 推送的设备操作事件，返回取消订阅函数。 */
export function subscribeDeviceAction(listener: DeviceActionListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
