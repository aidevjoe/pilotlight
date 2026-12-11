# 安全政策

[English](SECURITY.md) | **简体中文**

## 报告安全漏洞

如果你在 Pilotlight 中发现安全问题，请勿公开提交 GitHub Issue，请通过以下方式私下反馈：

- 在 `aidevjoe/pilotlight` 仓库提交 **GitHub Security Advisories**
- 发送邮件至 **`aidevjoe@gmail.com`**

请尽量附带复现步骤、受影响版本及影响评估。我们会在 72 小时内给出初步响应。

## 安全设计概览

- **L2 脚本沙箱**：脚本在独立 Node.js 子进程中运行，启用 `--permission` 只读限制、`CapabilityGateway` 权限校验、速率限制与 `SIGKILL` 超时强杀。
- **出站网络防护**：脚本 HTTP 请求与远程脚本市场拉取默认强制执行 DNS 固定地址校验，严格拦截回环、私网、链路本地及 `198.18.0.0/15` 代理 TUN Fake-IP 网段。在受信任的本地代理 TUN 环境中，可通过设置 `PILOT_BLOCK_PROXY_FAKE_IP=false` 放行解析到 Fake-IP 的公网域名。
- **鉴权与 CSRF 防护**：控制面采用 `HttpOnly; SameSite=Lax` Session Cookie（写请求校验 `Origin` 与 `Host` 同源），并支持可选 Bearer API Token 及按 IP 的登录防爆破限流。
  - 浏览器会话（含 SSE `/api/events/stream` 与 Scrcpy WebSocket `/ws/scrcpy/*`）统一使用 `HttpOnly` Session Cookie 鉴权；外部 API Token 仅通过 `Authorization: Bearer <token>` 请求头传递，避免凭证出现在 URL、反向代理日志或浏览器历史中。
- **部署建议**：
  - 保持开启 `PILOT_REQUIRE_AUTH=true`。
  - 对外暴露 `8765` 端口时，请在前端部署带 HTTPS 的反向代理（Nginx 或 Caddy）。
  - 仅在可信反向代理之后开启 `PILOT_TRUST_PROXY=true`。
