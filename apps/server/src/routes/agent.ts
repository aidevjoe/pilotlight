import type { IncomingMessage, ServerResponse } from "node:http";
import type { ControlPlaneContext } from "../context.js";
import { FixedWindowRateLimiter, readJsonBody, sendJson } from "../http-utils.js";
import { extractTransportHost } from "../utils.js";
import { resolveClientIp } from "./auth.js";

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const agentReportRateLimiter = new FixedWindowRateLimiter(30, 60_000, 1_000);

function normalizeIpv4(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let value = raw.trim();
  if (value.startsWith("::ffff:")) {
    value = value.slice("::ffff:".length);
  }
  const m = IPV4_RE.exec(value);
  if (!m) return undefined;
  const nums = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (nums.some((n) => n < 0 || n > 255)) return undefined;
  return value;
}

/**
 * 端侧 android-agent 主动端口上报入口（位于统一管理鉴权之前，由每台设备独立的
 * HMAC-SHA256 Token 鉴权，并经服务端 ADB 实连与硬件序列号核验后才更新地址）。
 */
export async function routePublicAgentRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  if (method !== "POST" || url.pathname !== "/api/agent/report-port") {
    return false;
  }

  const ipLimit = agentReportRateLimiter.check(resolveClientIp(req));
  if (!ipLimit.allowed) {
    sendJson(res, 429, {
      error: "TOO_MANY_REQUESTS",
      retryAfterSec: ipLimit.retryAfterSec,
      message: "Too many agent port reports; please try again later",
    });
    return true;
  }

  const dm = ctx.deviceModule;
  if (!dm) {
    sendJson(res, 501, {
      error: "DEVICE_MODULE_DISABLED",
      message: "Device module is disabled in headless mode",
    });
    return true;
  }

  const tokenHeader = req.headers["x-pilotlight-agent-token"];
  const token = Array.isArray(tokenHeader) ? (tokenHeader[0] ?? "") : String(tokenHeader ?? "");
  const body = await readJsonBody<Record<string, unknown>>(req, 8 * 1024);
  const deviceId = typeof body.deviceId === "string" ? body.deviceId.trim() : "";
  const port = Number(body.port ?? 0);

  if (!deviceId || deviceId.length > 128) {
    sendJson(res, 400, {
      error: "INVALID_REQUEST",
      message: "Missing or invalid deviceId",
    });
    return true;
  }

  if (!dm.verifyAgentReportToken(deviceId, token)) {
    sendJson(res, 401, {
      error: "UNAUTHORIZED",
      message: "Invalid agent report token",
    });
    return true;
  }

  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    sendJson(res, 400, {
      error: "INVALID_REQUEST",
      message: "Invalid ADB port",
    });
    return true;
  }

  const rec = ctx.deviceRepo.getById(deviceId);
  if (rec?.platform !== "android" || !rec.enabled) {
    sendJson(res, 404, {
      error: "NOT_FOUND",
      message: `Active Android device not found: ${deviceId}`,
    });
    return true;
  }

  const existingHost = normalizeIpv4(extractTransportHost(rec.transportAddr, ""));
  const socketIp = normalizeIpv4(resolveClientIp(req));
  const bodyHost = typeof body.host === "string" ? normalizeIpv4(body.host) : undefined;
  const isLoopbackSocket = Boolean(socketIp?.startsWith("127."));
  const ordered = isLoopbackSocket
    ? [existingHost, bodyHost, socketIp]
    : [socketIp, existingHost, bodyHost];
  const candidateHosts: string[] = [];
  for (const h of ordered) {
    if (h && !candidateHosts.includes(h)) {
      candidateHosts.push(h);
    }
  }

  const result = await dm.handleReportedAndroidPort(deviceId, {
    port,
    candidateHosts,
  });
  if (!result.ok) {
    sendJson(res, 409, {
      ok: false,
      error: "VERIFICATION_FAILED",
      message: result.error ?? "Failed to verify reported ADB port",
    });
    return true;
  }

  sendJson(res, 200, {
    ok: true,
    deviceId,
    transportAddr: result.transportAddr,
    updated: result.updated,
  });
  return true;
}
