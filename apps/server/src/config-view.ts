import { type AppConfig, type AppConfigView, maskAiApiKey } from "@pilot/contracts";

export const PROXY_CREDENTIAL_MASK = "***";

/**
 * 脱敏代理 URL 中的认证凭据（保留协议、用户名与主机端口），避免 GET /api/config 回显明文密码。
 * 无认证信息的 URL 原样返回，不改变尾部斜杠等格式。
 */
export function maskProxyUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  try {
    const parsed = new URL(trimmed);
    if (!parsed.username && !parsed.password) {
      return raw;
    }
    const schemeIdx = trimmed.indexOf("://");
    if (schemeIdx < 0) return raw;
    const rest = trimmed.slice(schemeIdx + 3);
    const tailIdx = rest.search(/[/?#]/);
    const authority = tailIdx >= 0 ? rest.slice(0, tailIdx) : rest;
    const atIdx = authority.lastIndexOf("@");
    if (atIdx < 0) return raw;
    const userinfo = authority.slice(0, atIdx);
    const hostPart = authority.slice(atIdx + 1);
    const colonIdx = userinfo.indexOf(":");
    const maskedUserinfo =
      colonIdx >= 0
        ? `${userinfo.slice(0, colonIdx)}:${PROXY_CREDENTIAL_MASK}`
        : PROXY_CREDENTIAL_MASK;
    const tail = tailIdx >= 0 ? rest.slice(tailIdx) : "";
    return `${trimmed.slice(0, schemeIdx + 3)}${maskedUserinfo}@${hostPart}${tail}`;
  } catch {
    return raw;
  }
}

/**
 * 将前端回传的脱敏代理 URL 还原为已保存的真实代理 URL，防止保存其他配置项或点击「测试连接」时覆盖凭据。
 */
export function resolveMaskedProxyUrl(incoming: string, existing: string): string {
  if (!existing.trim()) return incoming;
  if (incoming.trim() === maskProxyUrl(existing).trim()) {
    return existing;
  }
  return incoming;
}

/**
 * 对外配置视图：OCR 凭据只写不回显，仅暴露「是否已配置」；代理 URL 脱敏密码段。
 * 写入时字段缺省表示保持不变，空串表示清除。
 */
export function toConfigView(config: AppConfig): AppConfigView {
  const { apiKey, appCode, secretKey, ...rest } = config.ocr.api;
  const httpProxy = config.scriptGateway.httpProxy
    ? maskProxyUrl(config.scriptGateway.httpProxy)
    : config.scriptGateway.httpProxy;
  return {
    ...config,
    scriptGateway: {
      ...config.scriptGateway,
      httpProxy,
    },
    ocr: {
      ...config.ocr,
      api: {
        ...rest,
        ...(apiKey ? { apiKeyMasked: maskAiApiKey(apiKey) } : {}),
        ...(appCode ? { appCodeMasked: maskAiApiKey(appCode) } : {}),
        ...(secretKey ? { secretKeyMasked: maskAiApiKey(secretKey) } : {}),
      },
    },
  };
}
