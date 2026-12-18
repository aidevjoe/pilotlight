import type { NotificationEvent } from "@pilot/contracts";

/**
 * 归一化站内 Hash 路由路径为 `/#/...` 形式。
 * 仅接受相对 hash 路径（`#/...` 或 `/#/...`），过滤非法协议。
 */
export function normalizeHashDeepLink(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("/#/")) return trimmed;
  if (trimmed.startsWith("#/")) return `/${trimmed}`;
  return undefined;
}

/** 归一化系统配置的外部访问根地址（去除末尾 `/`；非法协议返回 undefined）。 */
export function normalizePublicBaseUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return undefined;
    }
    return trimmed;
  } catch {
    return undefined;
  }
}

/**
 * 根据通知事件解析对应的 SPA Hash 深度链接路径（如 `/#/history/<runId>`、/#/devices/<deviceId>`）。
 */
export function resolveNotificationHashPath(event: NotificationEvent): string | undefined {
  const fromAction = normalizeHashDeepLink(event.actionUrl);
  if (fromAction) return fromAction;

  const metaDeepLink =
    typeof event.metadata?.deepLink === "string" ? event.metadata.deepLink.trim() : undefined;
  if (metaDeepLink) {
    const hashIdx = metaDeepLink.indexOf("#/");
    if (hashIdx >= 0) {
      return `/${metaDeepLink.slice(hashIdx)}`;
    }
  }

  if (event.runId?.trim()) {
    return `/#/history/${encodeURIComponent(event.runId.trim())}`;
  }
  if (event.targetKind === "device" && event.targetId?.trim()) {
    return `/#/devices/${encodeURIComponent(event.targetId.trim())}`;
  }
  return undefined;
}

/**
 * 解析通知的跳转地址：
 * - `hashPath`: 站内相对路径（如 `/#/history/<runId>`），PWA Service Worker 可直接基于当前 origin 打开；
 * - `fullUrl`: 完整外部 URL（仅当配置了 `publicBaseUrl` 或事件显式带 `http(s)://` 时存在），供 Bark/Telegram/飞书等外部渠道跳转。
 */
export function resolveNotificationActionUrl(
  event: NotificationEvent,
  publicBaseUrl?: string,
): { hashPath?: string; fullUrl?: string; isExternal?: boolean } {
  const hashPath = resolveNotificationHashPath(event);
  const base = normalizePublicBaseUrl(publicBaseUrl);

  if (event.actionUrl && /^https?:\/\//i.test(event.actionUrl.trim())) {
    return {
      ...(hashPath ? { hashPath } : {}),
      fullUrl: event.actionUrl.trim(),
      isExternal: true,
    };
  }

  const fullUrl = base && hashPath ? `${base}${hashPath}` : undefined;
  return {
    ...(hashPath ? { hashPath } : {}),
    ...(fullUrl ? { fullUrl } : {}),
  };
}

/** 根据配置推导合法的 VAPID subject（优先 `https://` 域名，否则回退 `mailto:` 默认值）。 */
export function resolveVapidSubject(publicBaseUrl?: string): string {
  const base = normalizePublicBaseUrl(publicBaseUrl);
  if (base?.startsWith("https://")) {
    try {
      return new URL(base).origin;
    } catch {
      // fall through
    }
  }
  return "mailto:noreply@pilotlight.local";
}
