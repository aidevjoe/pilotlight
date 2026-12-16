# 部署与安全运维指南

[English](deployment.md) | **简体中文**

本指南介绍服务器或 NAS 上的 Docker Compose 部署、环境变量、局域网 HTTPS 反向代理、鉴权加固以及备份升级流程。

## 1. Docker Compose 部署

### 本地构建并运行

```bash
# 完整版镜像（Android / iOS + Headless）：先拉取 Android 资产再构建
npm run assets:fetch
docker compose up -d --build

# 纯无头轻量镜像（无需拉取 Android 资产，剥离 adb / sharp）：
docker build --build-arg PILOT_VARIANT=headless -t pilotlight:headless .
```

若构建环境访问 npm 官方源较慢，可传入 `NPM_REGISTRY` 构建参数（见 `docker-compose.yml` 注释）。

### 使用预构建镜像

每次发布会自动向 GitHub Container Registry 推送两套多架构（`linux/amd64`、`linux/arm64`）镜像变体：

- `ghcr.io/aidevjoe/pilotlight:latest`（及 `:<version>`）— 完整版，内置 `adb`、Android 设备端资产与 `sharp` 模板匹配依赖（默认 `PILOT_MODE=full`）。
- `ghcr.io/aidevjoe/pilotlight:headless`（及 `:<version>-headless`）— 无头轻量版，剥离 `adb`、设备资产与原生视觉依赖（默认内置 `PILOT_MODE=headless`）。

```bash
docker compose pull
docker compose up -d
```

### 网络与设备连通性

- **纯无设备（NAS / 服务器）部署**：若仅运行无设备（`"platforms": ["headless"]`）的 HTTP 接口、协议或巡检脚本，推荐使用 `:headless` 镜像（或在完整镜像中设置 `PILOT_MODE=headless`）。无需 USB 透传也无需 `network_mode: host`，直接使用常规 `-p 8765:8765` 端口映射即可。
- **局域网访问控制台**：`docker run -p 8765:8765` 会绑定宿主机所有网卡，局域网设备可通过 `http://<host-ip>:8765` 访问。`docker-compose.yml` 默认绑定 `127.0.0.1:8765:8765`（仅本机）；如需局域网访问，请改为 `8765:8765` 或 `network_mode: host`。
- **局域网 Android / iOS 设备**：在 Linux 宿主机上建议启用 `network_mode: host`（Android 也可转发 `ADB_SERVER_SOCKET` 复用宿主机 ADB 服务），以便容器接收局域网 mDNS 组播（`224.0.0.251:5353`），直接自动发现 Android 无线调试（`_adb-tls-connect._tcp.local`、`_adb-tls-pairing._tcp.local`）与 Swipt iOS（`_swipt._tcp.local`）设备，无需依赖 `adb mdns`、宿主机 Swipt CLI 配置文件或安装 `avahi-daemon`。若宿主机系统服务占用了 `5555–5585` 端口导致 `adb devices` 出现假 `emulator-55xx offline` 占位设备，可添加环境变量 `ADB_LOCAL_TRANSPORT_MAX_PORT=5554`。
- **ADB 授权持久化**：Docker 镜像设置了 `HOME=/data/runtime/home`，ADB 的 RSA 密钥（`~/.android/adbkey`）保存在持久化的运行时卷中，重建或升级容器后手机无需重新授权或重新配对。（从旧镜像升级时会生成一次新密钥，每台手机需重新授权 / 配对一次。）请务必保持 `/data/runtime` 挂载。
- **挂载运行时资产**：可将宿主机已校验的 `./assets` 目录以只读方式挂载至容器内 `/app/assets`（仅 Android 控机与端侧 OCR 需要）。

## 2. 环境变量

所有运行时配置均可通过环境变量注入（详见 `docker-compose.yml`）：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PILOT_MODE` | `full`（`:headless` 镜像中为 `headless`） | 运行模式：`full`（真机 + 无设备）或 `headless`（隐藏设备/投屏/识图界面、跳过 Scrcpy 与设备级调度巡检、将 Android 资产视为按需项） |
| `PILOT_HOST` | 回环地址（Docker 中为 `0.0.0.0`） | 服务绑定地址 |
| `PILOT_PORT` | `8765` | 服务监听端口 |
| `PILOT_RUNTIME_DIR` | `.runtime`（Docker 中为 `/data/runtime`） | SQLite 数据库、已安装脚本与运行日志的持久化目录 |
| `PILOT_SERVER_URL` | `http://127.0.0.1:8765` | `pilot mcp`（stdio MCP Server）连接控制面服务的基础地址 |
| `PILOT_API_TOKEN` | _(未设置)_ | 控制面启用鉴权时，`pilot mcp` 使用的可选 Bearer API 令牌 |
| `TZ` | 宿主机时区（Docker 中默认为 `UTC`） | IANA 时区（如 `Asia/Shanghai`、`America/New_York`），决定每日定时计划触发时间与静默时段；修改 `TZ` 重启后，对已有计划重新保存或开关一次即可刷新缓存的下次触发时间 |
| `PILOT_REQUIRE_AUTH` | `true` | 是否强制登录鉴权；设为 `false` 时仅在已初始化管理员账号后才强制鉴权 |
| `PILOT_ADMIN_USER` | `admin` | 首次启动非交互式初始化的管理员用户名 |
| `PILOT_ADMIN_PASSWORD` | 空 | 首次启动非交互式初始化的管理员密码（至少 8 位）；若管理员已存在则忽略 |
| `PILOT_AUTH_DISABLED` | `false` | 设为 `true` 完全关闭鉴权（**严禁在公网或不可信网络启用**） |
| `PILOT_TRUST_PROXY` | `false` | 仅在运行于可信反向代理之后时设为 `true`，使登录限流读取转发的客户端真实 IP |
| `PILOT_ASSETS_DIR` | `./assets` | 运行时二进制资产所在目录 |
| `PILOT_ASSETS_BASE_URL` | GitHub Release 默认源 | `npm run assets:fetch` 使用的自定义镜像前缀 |
| `PILOT_ASSETS_REPO` | `aidevjoe/pilotlight` | 未设置 `PILOT_ASSETS_BASE_URL` 时，`npm run assets:fetch` 使用的 GitHub `owner/repo` |
| `PILOT_ASSETS_TAG` | `assets-v1` | 未设置 `PILOT_ASSETS_BASE_URL` 时，`npm run assets:fetch` 使用的 GitHub Release 标签 |
| `PILOT_ADB_PATH` | `adb` | 当 `adb` 不在 `PATH` 中时的自定义二进制路径 |
| `PILOT_DEPLOY_MODE` | 自动检测 | 设为 `docker` 可让「关于」页面显示 Docker 升级命令而非源码升级命令 |
| `PILOT_CONSOLE_URL` | `http://127.0.0.1:8765` | `scripts/logs.sh` 使用的控制面根地址 |
| `PILOT_MARKET_ALLOW_PRIVATE_NETWORKS` | `false` | 设为 `1` 允许订阅内网/局域网脚本市场源（默认关闭以防 SSRF） |

## 3. 局域网 HTTPS 与反向代理（WebCodecs / WebSocket / SSE）

### 为什么局域网需要 HTTPS

Android Scrcpy 实时投屏依赖浏览器 **WebCodecs（`VideoDecoder`）** 做低延迟 H.264 硬件解码，剪贴板同步依赖 `navigator.clipboard`。浏览器将这两个 API 限制在 **安全上下文（`https://` 或 `http://localhost` / `127.0.0.1`）** 下使用。

- 直接通过明文 `http://<LAN-IP>:8765` 仍可打开控制台，但 **Android 投屏会自动降级为截图轮询**（无低延迟视频流与剪贴板同步）。
- 推荐的局域网 HTTPS 方案：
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

## 4. 鉴权与安全模型

- **双轨鉴权**：浏览器控制台使用管理员账号密码 + `HttpOnly; SameSite=Lax` Session Cookie（HTTPS 下附加 `Secure`，14 天滑动过期）；外部自动化、脚本与 CLI 可在 **设置 → 安全组件 → API 访问令牌** 中签发 `Bearer` Token，并通过 `Authorization: Bearer <token>` 请求头调用 API。
- **CSRF 防护**：基于 Cookie 的状态变更请求会校验同源请求头。
- **防爆破限流**：同一 IP 在 5 分钟内连续 5 次登录失败会触发 `HTTP 429` 冷却。
- **出站与脚本市场安全**：内置 SSRF 防护默认严格拦截私网、回环、链路本地及 `198.18.0.0/15` 代理 TUN Fake-IP 网段。在受信任的本地代理 TUN 环境下，如需放行解析到 Fake-IP 的公网域名，可在控制台 **设置 → 运行与数据 → 脚本网关** 开启 **允许代理 Fake-IP (198.18.0.0/15)**（默认关闭，保存后即时生效，无需重启；公网、多租户或运行第三方不可信脚本的环境中切勿开启；字面量 `198.18.x.x` 及私网/回环/云元数据地址仍始终拦截）。安装脚本前会自动展示高风险权限（含 `http.outbound`、`env.read`、`ssh.exec` 等）审计提示。`ctx.ssh.exec` 的目标必须是 **设置 → SSH 主机** 中预置的主机（不在脚本内写地址或密钥），命令在 L2 沙箱之外的宿主侧执行，拦截链路本地与云元数据地址，并支持逐主机脚本白名单与可选 SHA-256 主机密钥指纹锁定。
- **只追加审计日志（Append-Only Audit Log）**：鉴权登录、API 令牌、环境变量（含明文查看）、脚本、定时计划、Webhook、设备、通知、SSH 主机管理、SSH 命令执行（目标主机、完整命令、退出码、耗时）与系统配置/备份等高敏变更均写入仅追加的 `audit_logs` 表，写入前自动脱敏所有凭据且不提供删除/篡改接口。可在 **设置 → 审计日志** 查询并导出 JSON / CSV（`GET /api/audit`、`GET /api/audit/export`），并在 **设置 → 运行数据** 调整保留策略。
- **端侧助手的暴露面**：手机上的助手会在局域网监听 `18080`（HTTP）、`18081`（OCR 裸 TCP）和 `18082`（无线调试端口上报），且不做鉴权，依赖你的网络边界。请将手机放在受信任的局域网 / VLAN 中，切勿将这些端口映射到公网。

### 忘记管理员密码如何重置

在宿主机或容器内执行以下 CLI 命令，所有已登录会话会立即失效：

```bash
# 源码环境
npm run cli -- auth:reset-password --password NewPassword123

# 构建产物 / 容器内
node apps/cli/dist/index.js auth:reset-password --password NewPassword123
```

## 5. 备份与升级

全部持久化数据（SQLite 数据库、已安装脚本版本、配置与运行历史）均位于 `PILOT_RUNTIME_DIR`。

- **备份**：归档 `PILOT_RUNTIME_DIR` 前建议短暂停服（或使用 `sqlite3 .backup` 在线热备），避免 WAL 快照不一致。也可直接在控制台 **设置 → 运行时 → 工作区配置备份与导入** 一键导出或恢复完整工作区备份（`GET /api/system/config-backup` 导出纯配置 `.json`，附带 `?includeScripts=1` 导出含 `backup.json` 与 `scripts/*.zip` 原包的 `.zip` 归档；`POST /api/system/config-backup/import` 同时支持 `.zip` 与 `.json` 导入）。**导出的备份文件包含明文 SSH 私钥与口令**（以及 API 密钥和 Webhook 密钥）——请使用严格权限保存（如 `chmod 600`），切勿提交到版本控制系统，并将其视为机密文件。
- **升级**：拉取最新代码或 Docker 镜像后重启服务即可，内置 SQLite 迁移会自动执行。端侧助手会在每台手机下次连接时自动更新（与 `assets/android-agent.apk` 比对 SHA-256），手机上无需任何手动操作。
- **ADB 密钥**：只要保留 `/data/runtime`，升级后手机仍保持授权（密钥位于 `/data/runtime/home/.android`），请一并纳入备份。从该目录结构之前的旧镜像升级时会生成一次新密钥，每台手机需重新授权 / 配对一次。

## 6. AI / MCP 协议接入

Pilotlight 原生提供 **Model Context Protocol (MCP)** JSON-RPC 2.0 能力，可让 Antigravity、Cursor、Claude 等 AI 客户端直接看手机多模态截图、读取界面节点、发送手势、编写与调试脚本、查看失败快照并管理定时调度。

- **Streamable HTTP（推荐，支持 Docker / NAS / 云端直连）**：
  - 端点：`POST http://<host>:8765/api/mcp`
  - 鉴权：在 **设置 → 安全** 生成 API 令牌，请求头携带 `Authorization: Bearer <token>`（该页面底部已提供一键复制的客户端配置 JSON）。
- **本地 stdio 桥接**：
  - 仅支持 stdio 的本地 MCP 客户端可运行 `pilot mcp --url http://127.0.0.1:8765 --token <token>`（或配置 `PILOT_SERVER_URL` 与 `PILOT_API_TOKEN`）。
- **内置工具（39 项）与资源**：`pilot_status`、`pilot_list_devices`、`pilot_inspect_device`（支持 `minScore`、归一化区域 `region`、同帧多模态 `includeScreenshot` 与原始 `includeHierarchy`）、`pilot_screenshot_device`、`pilot_get_foreground`、`pilot_device_gesture`（支持 `tap`/`long_click`/`double_click`/`swipe`/`back`/`home`/`press_key`/`input_text`/`wake`）、`pilot_open_app`（支持 `start`/`stop`/`restart`）、`pilot_open_url`、`pilot_device_diagnose`（统一 ADB/Swipt 与 OCR 健康探测，支持 `reconnect`/`ensureOcr`/`forceRestartOcr` 一键自愈）、`pilot_match_template`（支持实时设备帧及运行产物/失败快照/base64 离线模板匹配调参）、`pilot_list_scripts`（默认省略 `sourceCode` 保持轻量，可按需开启 `includeSource`）、`pilot_get_script`（支持 `includeSource` / `paths` 过滤，并返回 `versions`、`filePaths` 与 `assets` 清单）、`pilot_get_script_asset`、`pilot_put_script_asset`、`pilot_save_script`、`pilot_install_zip`（整包安装/升级含多文件源码与二进制资产的脚本 ZIP，支持 `expectedSha256` 与 `activate`）、`pilot_import_http_script`（只读将 HAR / cURL 转为 `defineHeadlessScript` 草稿，自动将已识别的请求头凭据剥离为 `ctx.env` 引用且不落盘、不返回其明文，并对查询参数/请求体中疑似敏感字段给出复核告警）、`pilot_script_store`（查看/清理脚本私有 KV 存储，自动解包 TTL 并支持按账号命名空间隔离）、`pilot_toggle_script`、`pilot_rollback_script`、`pilot_delete_script`、`pilot_get_sdk_docs`、`pilot_eval_snippet`（支持 `dryRun` 与产物多模态/文本回传）、`pilot_run_script`（支持 `dryRun`、`busyPolicy` 与同步等待 `waitSec`）、`pilot_list_runs`、`pilot_get_run`（含结构化 `output`、`artifacts` 附件列表及 `levels`/`kinds`/`grep`/`frameRange`/游标日志过滤）、`pilot_get_run_artifact`、`pilot_get_run_frame`、`pilot_get_run_health`、`pilot_retry_failed_batch`、`pilot_cancel_run`、`pilot_get_failure_snapshot`、`pilot_list_interventions`、`pilot_resolve_intervention`、`pilot_list_schedules`、`pilot_save_schedule`、`pilot_delete_schedule`、`pilot_list_env_vars`、`pilot_upsert_env_var`（返回值严格脱敏，覆盖已有变量值需显式传入 `overwriteValue: true`），同时暴露 MCP 资源 `pilotlight://sdk/types`。

## 7. Webhook 外部触发、参数提取与同步回传

在 **设置 → 安全组件 → Webhook 外部触发** 中创建的端点通过高熵随机密钥（`POST / GET /api/webhooks/trigger/:secret`）公开触发绑定脚本（含指定多入口 `entryId`）或定时计划，支持 **直接传参**、**第三方请求字段点选提取**、**测试请求实时捕获** 与 **同步等待回传结果**，可直接对接 Home Assistant、iOS 快捷指令、n8n、Dify、GitHub、飞书/企微机器人等外部系统。

- **多格式请求体解析**：自动解析 `application/json`、`application/x-www-form-urlencoded` 与 `text/plain` 请求体（单次上限 1 MB）。
- **两种传参模式（优先级：`defaultParams` < 模式合并 < 显式规则）**：
  - `passthrough`（默认，直接传参）：直接将顶层 JSON / 表单 / URL Query 字段透传为脚本 `params`（同时兼容合并显式传入的 `body.params` / `?params=<JSON>`，并自动剥离控制保留键 `targetId`、`waitSec`、`params`）；也支持在高级折叠区补充重命名或类型转换规则。
  - `rules`（从第三方请求提取）：仅注入 `defaultParams` 与显式提取规则命中的字段，适合严格白名单接入第三方 Webhook。此模式下 `targetId` 与 `waitSec` 控制覆盖仅读取 URL Query（`?targetId=...&waitSec=...`），忽略请求体中的同名业务字段以免与第三方 Payload 冲突。
  - 字段提取规则支持点路径与数组索引（如 `body.data.items.0.id`、`query.action`、`header.X-Event`、`rawBody`、`$body`、`$query`）、类型转换（`auto` / `string` / `number` / `boolean` / `json`）、为空默认值（`defaultValue`）与必填校验（`required`，缺失或转换失败返回 `HTTP 400` 及 `WEBHOOK_PARAM_MISSING` / `WEBHOOK_PARAM_INVALID`）。内置原型链保护并禁止读取 `Cookie`、`Authorization`、`Proxy-Authorization` 敏感请求头。
- **测试请求实时捕获（Listen for Test Event）**：编辑 Webhook 并切换到「从第三方请求提取」时，可点击「等待一条测试请求」（服务端接口 `POST /api/webhooks/:id/capture/start`、`GET /api/webhooks/:id/capture`、`DELETE /api/webhooks/:id/capture`），在 60 秒内拦截一条外部发来的真实请求并自动脱敏敏感头，**仅记录结构、不执行脚本、不累加触发次数**，捕获后可在控制台直接点选字段树生成提取规则。
- **执行与返回方式**：
  - 支持在「后台执行（立即返回，`defaultWaitSec = 0`，返回 `HTTP 202`）」与「等待完成并返回结果（`defaultWaitSec` 最多 `120` 秒）」之间切换；单次调用也可通过 URL Query `?waitSec=...`（`passthrough` 模式下亦支持请求体 `waitSec`）动态覆盖（`waitSec=0` 强制后台执行）。超过等待时长仍未完成时安全返回 `HTTP 202` 并附带 `timedOut: true` 与 `runId`（含多账号批次 `batchId`），任务继续在后台完成。
  - 同步完成后支持三种返回内容（单次运行与多账号批次均适用，脚本与定时计划 Webhook 均支持多账号扇出并在所有账号结束后汇总数值指标及 `batchRuns`）：
    - `standard`（默认）：返回完整执行信息（`ok`、`status`、`runId`、`durationMs`、`summary`、`output`、`artifacts` 附件下载路径列表等）。
    - `output`：成功时直接返回脚本 `ctx.run.setOutput(...)` 产出的纯 JSON 对象，失败时返回 `HTTP 500` 与结构化错误信息。
    - `template`：无论执行成功或失败均按自定义模板组装并返回 `HTTP 200`（可在模板内通过 `{{ok}}`、`{{status}}`、`{{error}}` 表达状态，同时支持 `{{runId}}`、`{{durationMs}}`、`{{output.*}}`、`{{summary.*}}`、`{{artifacts.0.url}}` 等占位符；合法 JSON 模板自动转义并返回 `application/json`，非 JSON 模板自动降级为 `text/plain`）。
- **审计脱敏与配置备份**：审计日志仅记录命中的参数键名（`mappedParamKeys`），不落盘外部原始请求体或凭据；工作区配置备份与导入完整保留所有提取规则与返回设置。
