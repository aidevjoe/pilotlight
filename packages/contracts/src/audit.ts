export const AUDIT_ACTOR_TYPES = [
  "admin",
  "token",
  "mcp",
  "webhook",
  "open",
  "system",
  "anonymous",
] as const;

export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number];

export const AUDIT_CATEGORIES = [
  "auth",
  "env",
  "script",
  "schedule",
  "webhook",
  "device",
  "notification",
  "ai",
  "ssh",
  "system",
] as const;

export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export const AUDIT_OUTCOMES = ["success", "failure", "denied"] as const;

export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

export interface AuditLogEntry {
  id: number;
  ts: number;
  actorType: AuditActorType;
  actorId?: string;
  actorLabel: string;
  ip?: string;
  userAgent?: string;
  category: AuditCategory;
  action: string;
  resourceType?: string;
  resourceId?: string;
  resourceName?: string;
  outcome: AuditOutcome;
  summary: string;
  detail?: Record<string, unknown>;
}

export interface AuditLogStats {
  total: number;
  last24h: number;
  failures24h: number;
}
