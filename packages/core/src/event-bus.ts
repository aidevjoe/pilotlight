import type {
  DeviceActionEvent,
  HumanInterventionEvent,
  LogEvent,
  NotificationEvent,
} from "@pilot/contracts";
import type { DeviceSlotStatus } from "@pilot/device-gateway";

export interface MtkEventMap {
  log: LogEvent;
  "run:updated": {
    runId: string;
    deviceId: string;
    status: "queued" | "running" | "success" | "failed" | "stopped";
  };
  "device:updated": {
    deviceId: string;
    status: DeviceSlotStatus;
    activeRunId?: string;
  };
  "device:action": DeviceActionEvent;
  "human:intervention": HumanInterventionEvent;
  "notification:emit": NotificationEvent;
}

type Listener<T> = (payload: T) => void;

export class TypedEventBus {
  private readonly listeners = new Map<keyof MtkEventMap, Set<Listener<never>>>();

  on<K extends keyof MtkEventMap>(event: K, listener: Listener<MtkEventMap[K]>): () => void {
    let bucket = this.listeners.get(event);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(event, bucket);
    }
    bucket.add(listener as Listener<never>);
    return () => {
      bucket.delete(listener as Listener<never>);
    };
  }

  emit<K extends keyof MtkEventMap>(event: K, payload: MtkEventMap[K]): void {
    const bucket = this.listeners.get(event);
    if (!bucket) {
      return;
    }
    for (const listener of bucket) {
      try {
        (listener as Listener<MtkEventMap[K]>)(payload);
      } catch (error) {
        // 单个订阅者异常不能中断同事件的其他订阅者（日志、通知、SSE 等）。
        console.error(
          `[event-bus] Listener for ${String(event)} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
}
