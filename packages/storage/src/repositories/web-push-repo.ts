import { randomUUID } from "node:crypto";
import type {
  WebPushSubscriptionPublicView,
  WebPushSubscriptionRecord,
  WebPushVapidKeyPair,
} from "@pilot/contracts";
import { parseJson, type SqliteDatabase } from "../db.js";

const WEB_PUSH_KV_NAMESPACE = "__pilot_web_push__";
const VAPID_KEYS_KV_KEY = "vapid_keys";
const DEFAULT_VAPID_SUBJECT = "mailto:noreply@pilotlight.local";

interface SubscriptionRow {
  subscription_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string;
  user_agent: string;
  created_at: number;
  last_used_at: number | null;
}

function mapRow(row: SubscriptionRow): WebPushSubscriptionRecord {
  return {
    subscriptionId: String(row.subscription_id),
    endpoint: String(row.endpoint),
    p256dh: String(row.p256dh),
    auth: String(row.auth),
    label: String(row.label ?? ""),
    userAgent: String(row.user_agent ?? ""),
    createdAt: Number(row.created_at),
    ...(row.last_used_at !== null && row.last_used_at !== undefined
      ? { lastUsedAt: Number(row.last_used_at) }
      : {}),
  };
}

/** 将推送 endpoint 脱敏为 `https://host/...尾6位`，避免在列表接口暴露完整 token 路径。 */
export function maskPushEndpoint(endpoint: string): string {
  const trimmed = endpoint.trim();
  try {
    const parsed = new URL(trimmed);
    const tail = trimmed.length > 8 ? trimmed.slice(-6) : trimmed;
    return `${parsed.origin}/...${tail}`;
  } catch {
    if (trimmed.length <= 16) return "***";
    return `${trimmed.slice(0, 12)}...${trimmed.slice(-6)}`;
  }
}

export function toWebPushPublicView(rec: WebPushSubscriptionRecord): WebPushSubscriptionPublicView {
  return {
    subscriptionId: rec.subscriptionId,
    endpointPreview: maskPushEndpoint(rec.endpoint),
    label: rec.label,
    userAgent: rec.userAgent,
    createdAt: rec.createdAt,
    ...(rec.lastUsedAt !== undefined ? { lastUsedAt: rec.lastUsedAt } : {}),
  };
}

export interface UpsertWebPushSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
  label?: string;
  userAgent?: string;
}

export class WebPushRepository {
  constructor(private readonly db: SqliteDatabase) {}

  getVapidKeys(): WebPushVapidKeyPair | undefined {
    const row = this.db.raw
      .prepare("SELECT value_json FROM kv_store WHERE namespace = ? AND key = ?")
      .get(WEB_PUSH_KV_NAMESPACE, VAPID_KEYS_KV_KEY) as { value_json?: string } | undefined;
    if (!row?.value_json) return undefined;
    const parsed = parseJson<Partial<WebPushVapidKeyPair>>(row.value_json, {});
    if (
      typeof parsed.publicKey === "string" &&
      parsed.publicKey.length > 0 &&
      typeof parsed.privateKey === "string" &&
      parsed.privateKey.length > 0
    ) {
      return {
        publicKey: parsed.publicKey,
        privateKey: parsed.privateKey,
        subject:
          typeof parsed.subject === "string" && parsed.subject.trim()
            ? parsed.subject.trim()
            : DEFAULT_VAPID_SUBJECT,
        createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : Date.now(),
      };
    }
    return undefined;
  }

  getOrCreateVapidKeys(
    generate: () => { publicKey: string; privateKey: string },
    subject = DEFAULT_VAPID_SUBJECT,
  ): WebPushVapidKeyPair {
    const existing = this.getVapidKeys();
    if (existing) return existing;
    const generated = generate();
    const now = Date.now();
    const pair: WebPushVapidKeyPair = {
      publicKey: generated.publicKey,
      privateKey: generated.privateKey,
      subject: subject.trim() || DEFAULT_VAPID_SUBJECT,
      createdAt: now,
    };
    this.db.raw
      .prepare(`
        INSERT INTO kv_store (namespace, key, value_json, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(namespace, key) DO NOTHING
      `)
      .run(WEB_PUSH_KV_NAMESPACE, VAPID_KEYS_KV_KEY, JSON.stringify(pair), now);
    return this.getVapidKeys() ?? pair;
  }

  listSubscriptions(): WebPushSubscriptionRecord[] {
    const rows = this.db.queryAll<SubscriptionRow>(
      "SELECT * FROM web_push_subscriptions ORDER BY created_at DESC",
    );
    return rows.map(mapRow);
  }

  getById(subscriptionId: string): WebPushSubscriptionRecord | undefined {
    const row = this.db.raw
      .prepare("SELECT * FROM web_push_subscriptions WHERE subscription_id = ?")
      .get(subscriptionId) as SubscriptionRow | undefined;
    return row ? mapRow(row) : undefined;
  }

  getByEndpoint(endpoint: string): WebPushSubscriptionRecord | undefined {
    const row = this.db.raw
      .prepare("SELECT * FROM web_push_subscriptions WHERE endpoint = ?")
      .get(endpoint) as SubscriptionRow | undefined;
    return row ? mapRow(row) : undefined;
  }

  /** 按 endpoint 幂等写入：已存在则更新密钥与设备名，避免重复订阅报错。 */
  upsertSubscription(input: UpsertWebPushSubscriptionInput): WebPushSubscriptionRecord {
    const endpoint = input.endpoint.trim();
    const existing = this.getByEndpoint(endpoint);
    const now = Date.now();
    const label = (input.label?.trim() || existing?.label || "").slice(0, 80);
    const userAgent = (input.userAgent?.trim() || existing?.userAgent || "").slice(0, 300);

    if (existing) {
      this.db.raw
        .prepare(`
          UPDATE web_push_subscriptions
          SET p256dh = ?, auth = ?, label = ?, user_agent = ?
          WHERE subscription_id = ?
        `)
        .run(input.p256dh.trim(), input.auth.trim(), label, userAgent, existing.subscriptionId);
      return {
        ...existing,
        p256dh: input.p256dh.trim(),
        auth: input.auth.trim(),
        label,
        userAgent,
      };
    }

    const subscriptionId = `wps-${randomUUID().slice(0, 12)}`;
    this.db.raw
      .prepare(`
        INSERT INTO web_push_subscriptions (
          subscription_id, endpoint, p256dh, auth, label, user_agent, created_at, last_used_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
      `)
      .run(subscriptionId, endpoint, input.p256dh.trim(), input.auth.trim(), label, userAgent, now);
    return {
      subscriptionId,
      endpoint,
      p256dh: input.p256dh.trim(),
      auth: input.auth.trim(),
      label,
      userAgent,
      createdAt: now,
    };
  }

  renameSubscription(subscriptionId: string, label: string): WebPushSubscriptionRecord | undefined {
    const cleanLabel = label.trim().slice(0, 80);
    const res = this.db.raw
      .prepare("UPDATE web_push_subscriptions SET label = ? WHERE subscription_id = ?")
      .run(cleanLabel, subscriptionId);
    if (Number(res.changes) === 0) return undefined;
    return this.getById(subscriptionId);
  }

  touchLastUsed(subscriptionId: string, ts = Date.now()): void {
    this.db.raw
      .prepare("UPDATE web_push_subscriptions SET last_used_at = ? WHERE subscription_id = ?")
      .run(ts, subscriptionId);
  }

  deleteSubscription(subscriptionId: string): boolean {
    const res = this.db.raw
      .prepare("DELETE FROM web_push_subscriptions WHERE subscription_id = ?")
      .run(subscriptionId);
    return Number(res.changes) > 0;
  }

  deleteByEndpoint(endpoint: string): boolean {
    const res = this.db.raw
      .prepare("DELETE FROM web_push_subscriptions WHERE endpoint = ?")
      .run(endpoint.trim());
    return Number(res.changes) > 0;
  }
}
