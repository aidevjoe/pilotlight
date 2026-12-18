import type { IncomingMessage, ServerResponse } from "node:http";
import { setRequestActor } from "./audit.js";
import type { ControlPlaneContext } from "./context.js";
import { sendJson, serveStaticSpa } from "./http-utils.js";
import { routePublicAgentRequests } from "./routes/agent.js";
import { routeAiRequests } from "./routes/ai.js";
import {
  routeApprovalRequests,
  routePublicApprovalResolve,
  routePublicChannelApprovalCallback,
} from "./routes/approvals.js";
import { routeAuditRequests } from "./routes/audit.js";
import {
  checkRequestAuth,
  recordObservedRequestOrigin,
  resolveClientIp,
  routeProtectedAuthRequests,
  routePublicAuthRequests,
} from "./routes/auth.js";
import {
  routeCookieSyncManagementRequests,
  routePublicCookieCloudIngest,
} from "./routes/cookie-sync.js";
import { routeDeviceRequests } from "./routes/devices.js";
import { routeEnvRequests } from "./routes/env.js";
import { routeMarketRequests } from "./routes/market.js";
import { routeMcpRequests } from "./routes/mcp.js";
import { routeNotificationRequests } from "./routes/notifications.js";
import { routeOcrRequests } from "./routes/ocr.js";
import { routeRunRequests } from "./routes/runs.js";
import { routeScheduleRequests } from "./routes/schedules.js";
import { routeSshRequests } from "./routes/ssh.js";
import { routeSystemRequests } from "./routes/system.js";
import { routePublicWebhookTrigger, routeWebhookManagementRequests } from "./routes/webhooks.js";
import { routeScriptPlatformRequests } from "./scripts/routes.js";

function isDeviceOnlyApiPath(pathname: string): boolean {
  return (
    pathname === "/api/devices" ||
    pathname.startsWith("/api/devices/") ||
    pathname === "/api/leases" ||
    pathname === "/api/ocr" ||
    pathname.startsWith("/api/ocr/")
  );
}

function sendDeviceModuleDisabled(res: ServerResponse): void {
  sendJson(res, 501, {
    error: "DEVICE_MODULE_DISABLED",
    message: "Device module is disabled in headless mode",
  });
}

export async function routeHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
): Promise<void> {
  const method = req.method ?? "GET";
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/healthz") {
    sendJson(res, 200, {
      ok: true,
      node: process.version,
    });
    return;
  }

  // 公开鉴权接口（state / setup / login / logout）放行于统一拦截前
  if (await routePublicAuthRequests(req, res, ctx, method, url)) {
    return;
  }

  // 公开 Webhook 触发入口（通过高熵随机 secret 鉴权）
  if (await routePublicWebhookTrigger(req, res, ctx, method, url)) {
    return;
  }

  // 公开 Android 端侧端口上报入口（通过每设备独立 HMAC token 鉴权）
  if (method === "POST" && pathname === "/api/agent/report-port") {
    if (!ctx.deviceModule) {
      sendDeviceModuleDisabled(res);
      return;
    }
    if (await routePublicAgentRequests(req, res, ctx, method, url)) {
      return;
    }
  }

  // 公开 CookieCloud 单向接收入口（通过路径密钥 + UUID 白名单鉴权，支持局域网 CORS/PNA）
  if (await routePublicCookieCloudIngest(req, res, ctx, method, url)) {
    return;
  }

  // 公开免会话审批回调入口（仅当携带 X-Approval-Token 头时拦截，供 SW 通知栏按钮使用）
  if (await routePublicApprovalResolve(req, res, ctx, method, url)) {
    return;
  }

  // 公开第三方渠道审批交互回调入口（Telegram Inline Keyboard / 飞书互动卡片，各自校验渠道密钥）
  if (await routePublicChannelApprovalCallback(req, res, ctx, method, url)) {
    return;
  }

  // 统一鉴权拦截（支持 HttpOnly Session Cookie 与 API Bearer Token 双轨）
  if (pathname.startsWith("/api/")) {
    const auth = checkRequestAuth(req, url, ctx);
    if (!auth.ok) {
      sendJson(res, 401, {
        error: auth.needsSetup ? "SETUP_REQUIRED" : "UNAUTHORIZED",
        message: auth.needsSetup
          ? "Initialize the admin account first on initial deployment"
          : "Sign in to the console or provide a valid API Bearer token",
      });
      return;
    }
    const ip = resolveClientIp(req);
    const userAgent = String(req.headers["user-agent"] ?? "").trim() || undefined;
    if (auth.via === "session") {
      recordObservedRequestOrigin(req, ctx);
      setRequestActor(req, {
        actorType: "admin",
        actorId: auth.username,
        actorLabel: auth.username ?? "admin",
        ip,
        userAgent,
      });
    } else if (auth.via === "token") {
      setRequestActor(req, {
        actorType: "token",
        actorId: auth.token?.tokenId,
        actorLabel: auth.token?.name ?? "API Token",
        ip,
        userAgent,
      });
    } else {
      recordObservedRequestOrigin(req, ctx);
      setRequestActor(req, {
        actorType: "open",
        actorLabel: auth.authDisabled ? "Auth Disabled" : "Local",
        ip,
        userAgent,
      });
    }
  }

  if (!ctx.deviceModule && isDeviceOnlyApiPath(pathname)) {
    sendDeviceModuleDisabled(res);
    return;
  }

  const handlers = [
    routeProtectedAuthRequests,
    routeAuditRequests,
    routeAiRequests,
    routeSshRequests,
    routeWebhookManagementRequests,
    routeCookieSyncManagementRequests,
    routeEnvRequests,
    routeScriptPlatformRequests,
    routeMarketRequests,
    routeMcpRequests,
    routeSystemRequests,
    ...(ctx.deviceModule ? [routeOcrRequests, routeDeviceRequests] : []),
    routeScheduleRequests,
    routeRunRequests,
    routeNotificationRequests,
    routeApprovalRequests,
  ];
  for (const handle of handlers) {
    if (await handle(req, res, ctx, method, url)) {
      return;
    }
  }

  if (serveStaticSpa(req, res, ctx.webDistDir)) {
    return;
  }

  sendJson(res, 404, {
    error: "NOT_FOUND",
    path: pathname,
  });
}
