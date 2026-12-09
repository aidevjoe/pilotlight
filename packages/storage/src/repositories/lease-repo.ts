import { randomUUID } from "node:crypto";
import type {
  DeviceLeaseRecord,
  LeaseAcquireOptions,
  LeaseAcquireResult,
  LeaseManagerContract,
  LeaseWaitOptions,
} from "@pilot/contracts";
import type { SqliteDatabase } from "../db.js";

const DEFAULT_TTL_MS = 60_000;

interface LeaseRow {
  device_id: string;
  lease_token: string;
  owner_label: string;
  owner_pid: number;
  acquired_at: number;
  heartbeat_at: number;
  expires_at: number;
}

function mapLeaseRow(row: LeaseRow): DeviceLeaseRecord {
  return {
    deviceId: String(row.device_id),
    leaseToken: String(row.lease_token),
    ownerLabel: String(row.owner_label),
    ownerPid: Number(row.owner_pid),
    acquiredAt: Number(row.acquired_at),
    heartbeatAt: Number(row.heartbeat_at),
    expiresAt: Number(row.expires_at),
  };
}

export class LeaseRepository implements LeaseManagerContract {
  constructor(private readonly db: SqliteDatabase) {}

  tryAcquire(options: LeaseAcquireOptions): LeaseAcquireResult {
    const now = Date.now();
    const ttlMs = Math.max(1_000, options.ttlMs ?? DEFAULT_TTL_MS);
    const token = options.leaseToken ?? randomUUID();
    const ownerPid = options.ownerPid ?? process.pid;

    return this.db.withTransaction(() => {
      this.db.raw.prepare("DELETE FROM device_leases WHERE expires_at <= ?").run(now);

      const currentRow = this.db.raw
        .prepare("SELECT * FROM device_leases WHERE device_id = ?")
        .get(options.deviceId) as LeaseRow | undefined;

      if (currentRow && String(currentRow.lease_token) !== token) {
        return {
          acquired: false,
          currentOwner: mapLeaseRow(currentRow),
        };
      }

      const acquiredAt = currentRow ? Number(currentRow.acquired_at) : now;
      const expiresAt = now + ttlMs;

      this.db.raw
        .prepare(`
          INSERT INTO device_leases (
            device_id, lease_token, owner_label, owner_pid, acquired_at, heartbeat_at, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(device_id) DO UPDATE SET
            owner_label = excluded.owner_label,
            owner_pid = excluded.owner_pid,
            heartbeat_at = excluded.heartbeat_at,
            expires_at = excluded.expires_at
        `)
        .run(options.deviceId, token, options.ownerLabel, ownerPid, acquiredAt, now, expiresAt);

      return {
        acquired: true,
        lease: {
          deviceId: options.deviceId,
          leaseToken: token,
          ownerLabel: options.ownerLabel,
          ownerPid,
          acquiredAt,
          heartbeatAt: now,
          expiresAt,
        },
      };
    }, "IMMEDIATE");
  }

  async acquire(options: LeaseWaitOptions): Promise<LeaseAcquireResult> {
    const deadline = Date.now() + Math.max(0, options.waitTimeoutMs);
    const pollMs = Math.max(20, options.pollIntervalMs ?? 200);

    while (true) {
      if (options.signal?.aborted) {
        return {
          acquired: false,
          currentOwner: this.getOwner(options.deviceId),
        };
      }
      const attempt = this.tryAcquire(options);
      if (attempt.acquired) {
        return attempt;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return attempt;
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(pollMs, remaining));
        if (options.signal) {
          const onAbort = () => {
            clearTimeout(timer);
            resolve();
          };
          options.signal.addEventListener("abort", onAbort, { once: true });
        }
      });
    }
  }

  heartbeat(deviceId: string, leaseToken: string, ttlMs = DEFAULT_TTL_MS): boolean {
    const now = Date.now();
    const nextExpires = now + Math.max(1_000, ttlMs);
    const result = this.db.raw
      .prepare(`
        UPDATE device_leases
        SET heartbeat_at = ?, expires_at = ?
        WHERE device_id = ? AND lease_token = ? AND expires_at > ?
      `)
      .run(now, nextExpires, deviceId, leaseToken, now);
    return Number(result.changes) > 0;
  }

  release(deviceId: string, leaseToken: string): boolean {
    const result = this.db.raw
      .prepare("DELETE FROM device_leases WHERE device_id = ? AND lease_token = ?")
      .run(deviceId, leaseToken);
    return Number(result.changes) > 0;
  }

  getOwner(deviceId: string): DeviceLeaseRecord | undefined {
    const now = Date.now();
    const row = this.db.raw
      .prepare("SELECT * FROM device_leases WHERE device_id = ? AND expires_at > ?")
      .get(deviceId, now) as LeaseRow | undefined;
    return row ? mapLeaseRow(row) : undefined;
  }

  reapExpired(nowMs = Date.now()): number {
    const result = this.db.raw
      .prepare("DELETE FROM device_leases WHERE expires_at <= ?")
      .run(nowMs);
    return Number(result.changes);
  }

  listActive(nowMs = Date.now()): DeviceLeaseRecord[] {
    const rows = this.db.raw
      .prepare("SELECT * FROM device_leases WHERE expires_at > ? ORDER BY acquired_at ASC")
      .all(nowMs) as unknown as LeaseRow[];
    return rows.map(mapLeaseRow);
  }
}
