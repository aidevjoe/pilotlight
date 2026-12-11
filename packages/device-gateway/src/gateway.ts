import type {
  DeviceAdapter,
  DevicePlatform,
  DeviceSlotStatus,
  OcrBackend,
  ScrcpyClientContract,
} from "@pilot/contracts";

export type { DeviceSlotStatus } from "@pilot/contracts";

export interface DeviceSlot {
  readonly deviceId: string;
  readonly platform: DevicePlatform;
  readonly transportAddr: string;
  readonly adapter: DeviceAdapter;
  ocr?: OcrBackend & { close?: () => void };
  scrcpy?: ScrcpyClientContract;
  status: DeviceSlotStatus;
  activeRunId?: string;
  updatedAt: number;
}

/**
 * 多设备网关容器（Per-Device Actor 底座）：
 * 按持久 deviceId 隔离每台设备的连接、OCR 客户端、Scrcpy 会话与执行状态，
 * 彻底消除原 Python 实现中全局单例导致的串号污染。
 */
export class DeviceGateway {
  private readonly slots = new Map<string, DeviceSlot>();

  registerAdapter(
    adapter: DeviceAdapter,
    extras?: {
      ocr?: OcrBackend & { close?: () => void };
      scrcpy?: ScrcpyClientContract;
    },
  ): DeviceSlot {
    const existing = this.slots.get(adapter.deviceId);
    const slot: DeviceSlot = {
      deviceId: adapter.deviceId,
      platform: adapter.platform,
      transportAddr: adapter.transportAddr,
      adapter,
      ocr: extras?.ocr ?? existing?.ocr,
      scrcpy: extras?.scrcpy ?? existing?.scrcpy,
      status: existing?.status ?? "idle",
      activeRunId: existing?.activeRunId,
      updatedAt: Date.now(),
    };
    this.slots.set(adapter.deviceId, slot);
    return slot;
  }

  getSlot(deviceId: string): DeviceSlot | undefined {
    return this.slots.get(deviceId);
  }

  listSlots(): DeviceSlot[] {
    return Array.from(this.slots.values());
  }

  markStatus(deviceId: string, status: DeviceSlotStatus, activeRunId?: string): boolean {
    const slot = this.slots.get(deviceId);
    if (!slot) {
      return false;
    }
    slot.status = status;
    slot.activeRunId = activeRunId;
    slot.updatedAt = Date.now();
    return true;
  }

  async unregister(deviceId: string): Promise<boolean> {
    const slot = this.slots.get(deviceId);
    if (!slot) {
      return false;
    }
    this.slots.delete(deviceId);
    await this.disposeSlot(slot);
    return true;
  }

  async disposeAll(): Promise<void> {
    const entries = Array.from(this.slots.values());
    this.slots.clear();
    await Promise.allSettled(entries.map((slot) => this.disposeSlot(slot)));
  }

  private async disposeSlot(slot: DeviceSlot): Promise<void> {
    if (slot.scrcpy) {
      await slot.scrcpy.stop().catch(() => {});
    }
    slot.ocr?.close?.();
    await slot.adapter.close().catch(() => {});
  }
}
