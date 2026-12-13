import type { IncomingMessage, ServerResponse } from "node:http";
import {
  AUDIT_ACTOR_TYPES,
  AUDIT_CATEGORIES,
  AUDIT_OUTCOMES,
  type AuditActorType,
  type AuditCategory,
  type AuditOutcome,
} from "@pilot/contracts";
import type { AuditLogQuery } from "@pilot/storage";
import { formatAuditLogsCsv, recordAudit } from "../audit.js";
import type { ControlPlaneContext } from "../context.js";
import { applySecurityHeaders, sendJson } from "../http-utils.js";
import { Router } from "../router.js";

const VALID_CATEGORIES = new Set<string>(AUDIT_CATEGORIES);
const VALID_ACTOR_TYPES = new Set<string>(AUDIT_ACTOR_TYPES);
const VALID_OUTCOMES = new Set<string>(AUDIT_OUTCOMES);

function parseAuditQuery(url: URL, defaultLimit: number, maxLimit: number): AuditLogQuery {
  const rawCategory = url.searchParams.get("category")?.trim();
  const rawActorType = url.searchParams.get("actorType")?.trim();
  const rawOutcome = url.searchParams.get("outcome")?.trim();
  const action = url.searchParams.get("action")?.trim() || undefined;
  const resourceType = url.searchParams.get("resourceType")?.trim() || undefined;
  const resourceId = url.searchParams.get("resourceId")?.trim() || undefined;
  const q = url.searchParams.get("q")?.trim() || undefined;

  const sinceRaw = url.searchParams.get("sinceMs");
  const untilRaw = url.searchParams.get("untilMs");
  const sinceMs = sinceRaw !== null && sinceRaw !== "" ? Number(sinceRaw) : undefined;
  const untilMs = untilRaw !== null && untilRaw !== "" ? Number(untilRaw) : undefined;

  const limitRaw = Number(url.searchParams.get("limit") ?? defaultLimit);
  const offsetRaw = Number(url.searchParams.get("offset") ?? 0);
  const limit = Number.isFinite(limitRaw)
    ? Math.max(1, Math.min(maxLimit, Math.floor(limitRaw)))
    : defaultLimit;
  const offset = Number.isFinite(offsetRaw) ? Math.max(0, Math.floor(offsetRaw)) : 0;

  const parsedOutcomes = rawOutcome
    ? Array.from(
        new Set(
          rawOutcome
            .split(",")
            .map((v) => v.trim())
            .filter((v): v is AuditOutcome => VALID_OUTCOMES.has(v)),
        ),
      )
    : [];

  return {
    category:
      rawCategory && VALID_CATEGORIES.has(rawCategory) ? (rawCategory as AuditCategory) : undefined,
    actorType:
      rawActorType && VALID_ACTOR_TYPES.has(rawActorType)
        ? (rawActorType as AuditActorType)
        : undefined,
    outcome: parsedOutcomes.length === 1 ? parsedOutcomes[0] : undefined,
    outcomes: parsedOutcomes.length > 1 ? parsedOutcomes : undefined,
    action,
    resourceType,
    resourceId,
    q,
    sinceMs: sinceMs !== undefined && Number.isFinite(sinceMs) ? sinceMs : undefined,
    untilMs: untilMs !== undefined && Number.isFinite(untilMs) ? untilMs : undefined,
    limit,
    offset,
  };
}

const auditRouter = new Router()
  .get("/api/audit", ({ res, ctx, url }) => {
    const query = parseAuditQuery(url, 50, 200);
    const result = ctx.auditRepo.query(query);
    const stats = ctx.auditRepo.getStats();
    sendJson(res, 200, {
      items: result.items,
      total: result.total,
      hasMore: result.hasMore,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
      stats,
    });
  })
  .get("/api/audit/export", ({ req, res, ctx, url }) => {
    const format = url.searchParams.get("format")?.trim().toLowerCase() === "csv" ? "csv" : "json";
    const query = parseAuditQuery(url, 5_000, 10_000);
    query.offset = 0;
    const result = ctx.auditRepo.query(query);
    const dateStr = new Date().toISOString().slice(0, 10);

    // 导出审计日志本身属于高敏操作，纳入审计
    recordAudit(ctx, req, {
      category: "system",
      action: "audit.export",
      resourceType: "audit_log",
      summary: `Exported ${result.items.length} audit log(s) as ${format.toUpperCase()}`,
      detail: {
        format,
        exportedCount: result.items.length,
        ...(query.category ? { filterCategory: query.category } : {}),
        ...(query.actorType ? { filterActorType: query.actorType } : {}),
        ...(query.outcome ? { filterOutcome: query.outcome } : {}),
        ...(query.outcomes ? { filterOutcomes: query.outcomes } : {}),
      },
    });

    res.setHeader("Cache-Control", "no-store");
    if (format === "csv") {
      const csv = formatAuditLogsCsv(result.items);
      const buf = Buffer.from(csv, "utf8");
      res.statusCode = 200;
      applySecurityHeaders(res);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="pilotlight-audit-${dateStr}.csv"`,
      );
      res.setHeader("Content-Length", String(buf.byteLength));
      res.end(buf);
      return;
    }

    res.setHeader("Content-Disposition", `attachment; filename="pilotlight-audit-${dateStr}.json"`);
    sendJson(res, 200, {
      exportedAt: new Date().toISOString(),
      total: result.total,
      count: result.items.length,
      items: result.items,
    });
  });

/**
 * 审计日志只读查询与导出端点（Append-Only，不提供删除或篡改接口）。
 */
export function routeAuditRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  return auditRouter.handle(req, res, ctx, method, url);
}
