export interface DeviceLeaseRecord {
  deviceId: string;
  leaseToken: string;
  ownerLabel: string;
  ownerPid: number;
  acquiredAt: number;
  heartbeatAt: number;
  expiresAt: number;
}

export interface LeaseAcquireOptions {
  deviceId: string;
  ownerLabel: string;
  ownerPid?: number;
  ttlMs?: number;
  leaseToken?: string;
}

export interface LeaseWaitOptions extends LeaseAcquireOptions {
  waitTimeoutMs: number;
  pollIntervalMs?: number;
  signal?: AbortSignal;
}

export interface LeaseAcquireResult {
  acquired: boolean;
  lease?: DeviceLeaseRecord;
  currentOwner?: DeviceLeaseRecord;
}

export interface LeaseManagerContract {
  tryAcquire(options: LeaseAcquireOptions): LeaseAcquireResult;
  acquire(options: LeaseWaitOptions): Promise<LeaseAcquireResult>;
  heartbeat(deviceId: string, leaseToken: string, ttlMs?: number): boolean;
  release(deviceId: string, leaseToken: string): boolean;
  getOwner(deviceId: string): DeviceLeaseRecord | undefined;
  reapExpired(nowMs?: number): number;
}
