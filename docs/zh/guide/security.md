# 安全与反向代理

本指南介绍局域网 HTTPS 反向代理（支撑 Scrcpy 实时投屏与 PWA Web Push）、双轨鉴权与审计模型，以及管理员密码重置方法。

## 1. 局域网 HTTPS 与反向代理（WebCodecs / WebSocket / SSE）

### 为什么局域网需要 HTTPS

Android Scrcpy 实时投屏依赖浏览器 **WebCodecs（`VideoDecoder`）** 做低延迟 H.264 硬件解码，剪贴板同步依赖 `navigator.clipboard`。浏览器将这两个 API 限制在 **安全上下文（`https://` 或 `http://localhost` / `127.0.0.1`）** 下使用。

::: warning 局域网明文 HTTP 限制
直接通过明文 `http://<LAN-IP>:8765` 仍可打开控制台，但 **Android 投屏会自动降级为截图轮询**（无低延迟视频流与剪贴板同步）。
:::

推荐的局域网 HTTPS 方案：

1. **Tailscale Serve（零证书维护）**：使用 Tailscale Serve 转发 `8765` 端口，无需暴露公网端口即可在所有设备上获得受信任的 HTTPS 域名。
2. **内网域名 + Caddy Auto-HTTPS（NAS / Homelab）**：使用 Caddy DNS-01 验证签发受信任的 Let's Encrypt 证书并指向宿主机局域网 IP。
3. **离线私有 CA**：使用 Caddy `tls internal` 或本地自建 CA，并将根证书导入终端设备。

### 反向代理配置要点

使用 Nginx 或 Caddy 终结 HTTPS 时，请确保：

1. **开启 WebSocket 协议升级**：`/ws/` 承载实时画面与控机流，需转发 `Upgrade` / `Connection` 请求头并调高读超时（如 `3600s`）。
2. **关闭 SSE 响应缓冲**：`/api/` 推送实时日志与决策事件，在 Nginx 中需关闭代理缓冲，或在 Caddy 中开启流式刷新。
3. **信任代理转发头**：设置 `PILOT_TRUST_PROXY=true`。

### PWA 浏览器推送（Web Push）与通知深链

Pilotlight 内置零外部依赖的 **Web Push（VAPID + `aes128gcm`）** 推送渠道，可在 **设置 → 消息通知 → PWA 浏览器推送设备** 中一键开启，并为通知自动附带可直达页面的 Hash 深链（如 `/#/history/<runId>`、`/#/devices/<deviceId>`）。

- **局域网私有 HTTPS 域名即可用**：Web Push 由 Pilotlight 服务端主动出站推送到浏览器厂商网关（Apple / Google / Mozilla），**无需将 Pilotlight 暴露到公网**——只要浏览器访问受信任的 HTTPS 域名（如 DNS-01 泛域名证书或 Tailscale Serve）且服务端具备外网出站能力即可。
- **外部访问地址（`publicBaseUrl`）**：在 **设置 → 界面偏好 → 外部访问地址** 中填写（如 `https://pilot.example.com`）后，Bark、飞书、钉钉、企微、Telegram、Webhook 以及人工介入告警均会携带可点击跳转的完整链接；PWA 推送本身会自动基于当前站点源跳转，不强依赖此项。
- **平台支持矩阵**：
  - **桌面端 Chrome / Edge / Firefox / Safari**：普通网页标签页或安装后的桌面 PWA 均可直接接收系统推送。
  - **Android Chrome / Edge**：浏览器与已安装 PWA 均支持。
  - **iOS / iPadOS（16.4+）**：需先在 Safari 点击 **分享 → 添加到主屏幕**，再从主屏幕图标打开 PWA 开启推送。

## 2. 鉴权与安全模型

- **双轨鉴权**：浏览器控制台使用管理员账号密码 + `HttpOnly; SameSite=Lax` Session Cookie（HTTPS 下附加 `Secure`，14 天滑动过期）；外部自动化、脚本与 CLI 可在 **设置 → 安全组件 → API 访问令牌** 中签发 `Bearer` Token，并通过 `Authorization: Bearer <token>` 请求头调用 API。
- **CSRF 防护**：基于 Cookie 的状态变更请求会校验同源请求头。
- **防爆破限流**：同一 IP 在 5 分钟内连续 5 次登录失败会触发 `HTTP 429` 冷却。
- **出站与脚本市场安全**：内置 SSRF 防护默认严格拦截私网、回环、链路本地及 `198.18.0.0/15` 代理 TUN Fake-IP 网段。在受信任的本地代理 TUN 环境下，如需放行解析到 Fake-IP 的公网域名，可在控制台 **设置 → 运行与数据 → 脚本网关** 开启 **允许代理 Fake-IP (198.18.0.0/15)**（默认关闭，保存后即时生效，无需重启；公网、多租户或运行第三方不可信脚本的环境中切勿开启；字面量 `198.18.x.x` 及私网/回环/云元数据地址仍始终拦截）。安装脚本前会自动展示高风险权限（含 `http.outbound`、`env.read`、`ssh.exec` 等）审计提示。`ctx.ssh.exec` 的目标必须是 **设置 → SSH 主机** 中预置的主机（不在脚本内写地址或密钥），命令在 L2 沙箱之外的宿主侧执行，拦截链路本地与云元数据地址，并支持逐主机脚本白名单与可选 SHA-256 主机密钥指纹锁定。
- **只追加审计日志（Append-Only Audit Log）**：鉴权登录、API 令牌、环境变量（含明文查看）、脚本、定时计划、Webhook、设备、通知、SSH 主机管理、SSH 命令执行（目标主机、完整命令、退出码、耗时）与系统配置/备份等高敏变更均写入仅追加的 `audit_logs` 表，写入前自动脱敏所有凭据且不提供删除/篡改接口。可在 **设置 → 审计日志** 查询并导出 JSON / CSV（`GET /api/audit`、`GET /api/audit/export`），并在 **设置 → 运行数据** 调整保留策略。

::: danger 端侧助手的网络暴露面
手机上的助手会在局域网监听 `18080`（HTTP）、`18081`（OCR 裸 TCP）和 `18082`（无线调试端口上报），且不做鉴权，依赖你的网络边界。请将手机放在受信任的局域网 / VLAN 中，切勿将这些端口映射到公网。
:::

## 3. 忘记管理员密码如何重置

在宿主机通过 `docker exec` 或源码目录执行以下 CLI 命令，所有已登录会话会立即失效：

::: code-group

```bash [Docker 容器]
docker exec pilotlight node apps/cli/dist/index.js auth:reset-password --password NewPassword123
```

```bash [源码环境]
npm run cli -- auth:reset-password --password NewPassword123
```

:::

::: tip 避免密码留在终端历史记录
也可使用 `--password-stdin` 通过标准输入传入新密码（例如 `printf '%s' 'NewPassword123' | docker exec -i pilotlight node apps/cli/dist/index.js auth:reset-password --password-stdin`），防止明文密码写入 Shell 历史。
:::
