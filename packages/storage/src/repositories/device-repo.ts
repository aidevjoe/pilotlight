import type { DevicePlatform, DeviceRecord } from "@pilot/contracts";
import { parseJson, type SqliteDatabase } from "../db.js";

interface DeviceRow {
  device_id: string;
  platform: string;
  name: string;
  hardware_serial: string | null;
  transport_addr: string;
  aliases_json: string;
  enabled: number;
  metadata_json: string;
  last_seen_at: number | null;
  created_at: number;
  updated_at: number;
}

function normalizeEndpointWithoutCredentials(addr: string): string {
  const value = addr.trim();
  if (!value) {
    return "";
  }
  if (/^https?:\/\//i.test(value) || value.includes("@")) {
    try {
      const parsed = new URL(value.includes("://") ? value : `http://${value}`);
      parsed.username = "";
      parsed.password = "";
      return parsed.toString().replace(/\/+$/, "").toLowerCase();
    } catch {
      return value.toLowerCase();
    }
  }
  return value.toLowerCase();
}

function extractNetworkHost(addr: string): string {
  const value = addr.trim();
  if (/^https?:\/\//i.test(value) || value.includes("@")) {
    try {
      const parsed = new URL(value.includes("://") ? value : `http://${value}`);
      return parsed.hostname.toLowerCase();
    } catch {
      return "";
    }
  }
  const colonIdx = value.lastIndexOf(":");
  if (colonIdx <= 0) {
    return "";
  }
  const host = value.slice(0, colonIdx);
  return /^[A-Za-z0-9._-]+$/.test(host) ? host.toLowerCase() : "";
}

function mapDeviceRow(row: DeviceRow): DeviceRecord {
  return {
    deviceId: String(row.device_id),
    platform: String(row.platform) as DevicePlatform,
    name: String(row.name),
    hardwareSerial: row.hardware_serial ? String(row.hardware_serial) : undefined,
    transportAddr: String(row.transport_addr),
    aliases: parseJson<string[]>(row.aliases_json, []),
    enabled: Number(row.enabled) !== 0,
    metadata: parseJson<Record<string, unknown>>(row.metadata_json, {}),
    lastSeenAt: row.last_seen_at !== null ? Number(row.last_seen_at) : undefined,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export interface UpsertDeviceInput {
  deviceId: string;
  platform: DevicePlatform;
  name: string;
  hardwareSerial?: string;
  transportAddr: string;
  aliases?: string[];
  enabled?: boolean;
  metadata?: Record<string, unknown>;
  lastSeenAt?: number;
}

export class DeviceRepository {
  private changeVersion = 0;

  constructor(private readonly db: SqliteDatabase) {}

  getChangeVersion(): number {
    return this.changeVersion;
  }

  upsert(input: UpsertDeviceInput): DeviceRecord {
    const now = Date.now();
    const existing = this.getById(input.deviceId);
    const aliases = Array.from(
      new Set([...(existing?.aliases ?? []), ...(input.aliases ?? [])].filter(Boolean)),
    );
    const record: DeviceRecord = {
      deviceId: input.deviceId,
      platform: input.platform,
      name: input.name,
      hardwareSerial: input.hardwareSerial ?? existing?.hardwareSerial,
      transportAddr: input.transportAddr,
      aliases,
      enabled: input.enabled ?? existing?.enabled ?? true,
      metadata: input.metadata ?? existing?.metadata ?? {},
      lastSeenAt: input.lastSeenAt ?? existing?.lastSeenAt,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    this.db
      .prepare(`
        INSERT INTO devices (
          device_id, platform, name, hardware_serial, transport_addr,
          aliases_json, enabled, metadata_json, last_seen_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(device_id) DO UPDATE SET
          platform = excluded.platform,
          name = excluded.name,
          hardware_serial = excluded.hardware_serial,
          transport_addr = excluded.transport_addr,
          aliases_json = excluded.aliases_json,
          enabled = excluded.enabled,
          metadata_json = excluded.metadata_json,
          last_seen_at = excluded.last_seen_at,
          updated_at = excluded.updated_at
      `)
      .run(
        record.deviceId,
        record.platform,
        record.name,
        record.hardwareSerial ?? null,
        record.transportAddr,
        JSON.stringify(record.aliases),
        record.enabled ? 1 : 0,
        JSON.stringify(record.metadata),
        record.lastSeenAt ?? null,
        record.createdAt,
        record.updatedAt,
      );

    this.changeVersion += 1;
    return record;
  }

  getById(deviceId: string): DeviceRecord | undefined {
    const row = this.db.prepare("SELECT * FROM devices WHERE device_id = ?").get(deviceId) as
      | DeviceRow
      | undefined;
    return row ? mapDeviceRow(row) : undefined;
  }

  list(options?: { enabledOnly?: boolean }): DeviceRecord[] {
    const sql = options?.enabledOnly
      ? "SELECT * FROM devices WHERE enabled = 1 ORDER BY created_at ASC"
      : "SELECT * FROM devices ORDER BY created_at ASC";
    const rows = this.db.queryAll<DeviceRow>(sql);
    return rows.map(mapDeviceRow);
  }

  resolveDeviceId(
    transportAddr: string,
    options?: { platform?: DevicePlatform; hardwareSerial?: string },
  ): string | undefined {
    const addr = transportAddr.trim();
    if (!addr) {
      return undefined;
    }
    const allDevices = this.list();
    const devices = options?.platform
      ? allDevices.filter((dev) => dev.platform === options.platform)
      : allDevices;

    for (const dev of devices) {
      if (dev.transportAddr === addr || dev.aliases.includes(addr)) {
        return dev.deviceId;
      }
    }
    const serial = options?.hardwareSerial?.trim();
    if (serial) {
      for (const dev of devices) {
        if (dev.hardwareSerial && dev.hardwareSerial === serial) {
          return dev.deviceId;
        }
      }
    }
    const normalizedTarget = normalizeEndpointWithoutCredentials(addr);
    if (normalizedTarget) {
      for (const dev of devices) {
        if (
          normalizeEndpointWithoutCredentials(dev.transportAddr) === normalizedTarget ||
          dev.aliases.some(
            (alias) => normalizeEndpointWithoutCredentials(alias) === normalizedTarget,
          )
        ) {
          return dev.deviceId;
        }
      }
    }
    const host = extractNetworkHost(addr);
    if (host) {
      for (const dev of devices) {
        if (extractNetworkHost(dev.transportAddr) === host) {
          return dev.deviceId;
        }
      }
    }
    return undefined;
  }

  updateTransportAddr(deviceId: string, newAddr: string): DeviceRecord | undefined {
    const existing = this.getById(deviceId);
    if (!existing) {
      return undefined;
    }
    const nextAliases =
      existing.transportAddr && existing.transportAddr !== newAddr
        ? Array.from(new Set([...existing.aliases, existing.transportAddr]))
        : existing.aliases;
    return this.upsert({
      deviceId: existing.deviceId,
      platform: existing.platform,
      name: existing.name,
      hardwareSerial: existing.hardwareSerial,
      transportAddr: newAddr,
      aliases: nextAliases,
      enabled: existing.enabled,
      metadata: existing.metadata,
      lastSeenAt: Date.now(),
    });
  }

  delete(deviceId: string): boolean {
    const deleted = this.db.withTransaction(() => {
      this.db.prepare("DELETE FROM device_leases WHERE device_id = ?").run(deviceId);
      const res = this.db.prepare("DELETE FROM devices WHERE device_id = ?").run(deviceId);
      return Number(res.changes) > 0;
    }, "IMMEDIATE");
    if (deleted) {
      this.changeVersion += 1;
    }
    return deleted;
  }
}
