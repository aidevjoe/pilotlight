import type {
  ApprovalPublicView,
  DeviceActionEvent,
  DeviceSlotStatus,
  HumanInterventionEvent,
  LogEvent,
  NotificationEvent,
  TargetKind,
} from "@pilot/contracts";

export interface PilotEventMap {
  log: LogEvent;
  "run:updated": {
    runId: string;
    targetKind: TargetKind;
    targetId: string;
    status: "queued" | "running" | "success" | "failed" | "stopped";
  };
  "device:updated": {
    deviceId: string;
    status: DeviceSlotStatus;
    activeRunId?: string;
  };
  "device:action": DeviceActionEvent;
  "human:intervention": HumanInterventionEvent;
  "approval:updated": ApprovalPublicView;
  "script:updated": {
    scriptId: string;
    action: "installed" | "rolled_back" | "deleted";
    version?: string;
  };
  "notification:emit": NotificationEvent;
}

type Listener<T> = (payload: T) => void;

export class TypedEventBus {
  private readonly listeners = new Map<keyof PilotEventMap, Set<Listener<never>>>();

  on<K extends keyof PilotEventMap>(event: K, listener: Listener<PilotEventMap[K]>): () => void {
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

  emit<K extends keyof PilotEventMap>(event: K, payload: PilotEventMap[K]): void {
    const bucket = this.listeners.get(event);
    if (!bucket) {
      return;
    }
    for (const listener of bucket) {
      try {
        (listener as Listener<PilotEventMap[K]>)(payload);
      } catch (error) {
        // 单个订阅者异常不能中断同事件的其他订阅者（日志、通知、SSE 等）。
        console.error(
          `[event-bus] Listener for ${String(event)} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
}
