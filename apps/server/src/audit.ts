import type { IncomingMessage } from "node:http";
import type { AuditActorType, AuditCategory, AuditLogEntry, AuditOutcome } from "@pilot/contracts";
import type { ControlPlaneContext } from "./context.js";

export interface RequestActor {
  actorType: AuditActorType;
  actorId?: string;
  actorLabel: string;
  ip: string;
  userAgent?: string;
}

const requestActorMap = new WeakMap<IncomingMessage, RequestActor>();
const AUDIT_ERROR_LOG_INTERVAL_MS = 30_000;
let lastAuditErrorLoggedAt = 0;
let suppressedAuditErrors = 0;

export function setRequestActor(req: IncomingMessage, actor: RequestActor): void {
  requestActorMap.set(req, actor);
}

export function getRequestActor(req?: IncomingMessage): RequestActor | undefined {
  return req ? requestActorMap.get(req) : undefined;
}

function resolveIpFallback(req?: IncomingMessage): string | undefined {
  if (!req) return undefined;
  const trustProxy = ["1", "true", "yes"].includes(
    String(process.env.PILOT_TRUST_PROXY ?? "")
      .trim()
      .toLowerCase(),
  );
  if (trustProxy) {
    const forwarded = String(req.headers?.["x-forwarded-for"] ?? "")
      .split(",")[0]
      ?.trim();
    if (forwarded) return forwarded;
  }
  return req.socket?.remoteAddress ?? undefined;
}

export interface RecordAuditInput {
  category: AuditCategory;
  action: string;
  outcome?: AuditOutcome;
  resourceType?: string;
  resourceId?: string;
  resourceName?: string;
  summary: string;
  detail?: Record<string, unknown>;
  actor?: {
    actorType: AuditActorType;
    actorId?: string;
    actorLabel: string;
  };
}

/**
 * 统一记录安全审计日志（fail-safe：写入异常不会阻断主业务请求）。
 */
export function recordAudit(
  ctx: ControlPlaneContext,
  req: IncomingMessage | undefined,
  input: RecordAuditInput,
): AuditLogEntry | undefined {
  try {
    const bound = getRequestActor(req);
    const actorType: AuditActorType = input.actor?.actorType ?? bound?.actorType ?? "system";
    const actorId = input.actor ? input.actor.actorId : bound?.actorId;
    const actorLabel =
      input.actor?.actorLabel ?? bound?.actorLabel ?? (actorType === "system" ? "System" : "Local");
    const ip = bound?.ip ?? resolveIpFallback(req);
    const userAgent =
      bound?.userAgent ??
      (req?.headers ? String(req.headers["user-agent"] ?? "").trim() || undefined : undefined);

    return ctx.auditRepo.append({
      actorType,
      actorId,
      actorLabel,
      ip,
      userAgent,
      category: input.category,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      resourceName: input.resourceName,
      outcome: input.outcome ?? "success",
      summary: input.summary,
      detail: input.detail,
    });
  } catch (err) {
    const now = Date.now();
    if (now - lastAuditErrorLoggedAt >= AUDIT_ERROR_LOG_INTERVAL_MS) {
      const suppressed = suppressedAuditErrors;
      lastAuditErrorLoggedAt = now;
      suppressedAuditErrors = 0;
      console.error(
        `[audit] Failed to persist audit entry (${input.action}): ${err instanceof Error ? err.message : String(err)}${suppressed > 0 ? ` (${suppressed} earlier error(s) suppressed)` : ""}`,
      );
    } else {
      suppressedAuditErrors += 1;
    }
    return undefined;
  }
}

/**
 * 为 MCP 工具写操作记录审计事件：保留底层会话/令牌身份，同时标记 actorType = "mcp"。
 */
export function recordMcpAudit(
  ctx: ControlPlaneContext,
  req: IncomingMessage | undefined,
  input: Omit<RecordAuditInput, "actor"> & { toolName: string },
): AuditLogEntry | undefined {
  const bound = getRequestActor(req);
  const baseLabel = bound?.actorLabel ?? "stdio";
  const actorLabel = baseLabel.startsWith("MCP") ? baseLabel : `MCP · ${baseLabel}`;
  return recordAudit(ctx, req, {
    ...input,
    actor: {
      actorType: "mcp",
      actorId: bound?.actorId,
      actorLabel,
    },
    detail: {
      tool: input.toolName,
      ...(bound?.actorType ? { authVia: bound.actorType } : {}),
      ...(input.detail ?? {}),
    },
  });
}

function escapeCsvCell(raw: unknown): string {
  let str = raw === undefined || raw === null ? "" : String(raw);
  // 防御 CSV 公式注入（Excel / Sheets 将以 = + - @ 开头的单元格解析为公式）
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatAuditLogsCsv(items: AuditLogEntry[]): string {
  const headers = [
    "id",
    "timestamp",
    "actorType",
    "actorId",
    "actorLabel",
    "ip",
    "category",
    "action",
    "resourceType",
    "resourceId",
    "resourceName",
    "outcome",
    "summary",
    "detail",
    "userAgent",
  ];
  const lines = [headers.join(",")];
  for (const item of items) {
    lines.push(
      [
        item.id,
        new Date(item.ts).toISOString(),
        item.actorType,
        item.actorId ?? "",
        item.actorLabel,
        item.ip ?? "",
        item.category,
        item.action,
        item.resourceType ?? "",
        item.resourceId ?? "",
        item.resourceName ?? "",
        item.outcome,
        item.summary,
        item.detail ? JSON.stringify(item.detail) : "",
        item.userAgent ?? "",
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  // 添加 UTF-8 BOM 以便 Excel 直接正确显示中文
  return `\uFEFF${lines.join("\r\n")}`;
}
