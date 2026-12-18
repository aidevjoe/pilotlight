# 部署与环境变量

本指南介绍服务器或 NAS 上的 Docker Compose 部署、全部运行时环境变量以及备份升级流程。局域网 HTTPS 反向代理、鉴权加固、MCP 接入与外部 Webhook 请参阅 [安全与反向代理](/zh/guide/security)、[AI 与 MCP 接入](/zh/guide/mcp) 及 [Webhook 外部触发](/zh/guide/webhooks)。

## 1. Docker 部署

### 一键运行（`docker run`）

每次发布均会自动向 GitHub Container Registry 推送两套多架构（`linux/amd64`、`linux/arm64`）预构建镜像：

- **`ghcr.io/aidevjoe/pilotlight:latest`**（及 `:<version>`）：完整版镜像，内置 `adb`、Android 端侧资产与 `sharp`（默认 `PILOT_MODE=full`，同时支持 Android、iOS 真机与无设备脚本）。
- **`ghcr.io/aidevjoe/pilotlight:headless`**（及 `:<version>-headless`）：纯无头轻量镜像，内置 `PILOT_MODE=headless`（剥离 `adb`、Android 资产与 `sharp`；**不包含任何 Android/iOS 真机能力**）。

::: code-group

```bash [完整版镜像（Android / iOS 真机 + 无设备）]
docker run -d --name pilotlight --restart unless-stopped \
  -p 8765:8765 \
  -e TZ=Asia/Shanghai \
  -v pilotlight_data:/data/runtime \
  ghcr.io/aidevjoe/pilotlight:latest
```

```bash [纯无头轻量镜像（不含真机功能）]
docker run -d --name pilotlight --restart unless-stopped \
  -p 8765:8765 \
  -e TZ=Asia/Shanghai \
  -v pilotlight_data:/data/runtime \
  ghcr.io/aidevjoe/pilotlight:headless
```

:::

启动后打开 `http://localhost:8765`（或 `http://<宿主机IP>:8765`）即可完成首次管理员初始化。

### Docker Compose 部署（生产环境推荐）

如需长期维护环境变量、自定义挂载或启用 Linux `network_mode: host` 局域网自动发现，推荐使用仓库中的 `docker-compose.yml`：

```bash
docker compose pull
docker compose up -d
```

### 从源码本地构建

::: code-group

```bash [完整版镜像（真机 + 无设备）]
# 先拉取 Android 运行时资产再构建
npm run assets:fetch
docker compose up -d --build
```

```bash [纯无头轻量镜像]
# 无需拉取 Android 资产，剥离 adb / sharp
docker build --build-arg PILOT_VARIANT=headless -t pilotlight:headless .
```

:::

::: tip 构建时访问 npm 官方源较慢？
可传入 `NPM_REGISTRY` 构建参数指定镜像源（详见 `docker-compose.yml` 注释）。
:::



### 网络与设备连通性

- **纯无设备（NAS / 服务器）部署**：若仅运行无设备（`"platforms": ["headless"]`）的 HTTP 接口、协议或 SSH 运维脚本（**不需要连接任何 Android 或 iOS 手机**），推荐使用 `:headless` 镜像（或在完整镜像中设置 `PILOT_MODE=headless`）。无需 USB 透传也无需 `network_mode: host`，常规 `-p 8765:8765` 端口映射即可。
- **局域网访问控制台**：`docker run -p 8765:8765` 会绑定宿主机所有网卡，局域网设备可通过 `http://<host-ip>:8765` 访问。`docker-compose.yml` 默认绑定 `127.0.0.1:8765:8765`（仅本机）；如需局域网访问，请改为 `8765:8765` 或 `network_mode: host`。
- **局域网 Android / iOS 设备**：需使用 `PILOT_MODE=full`（`:latest` 完整版镜像）。在 Linux 宿主机上建议启用 `network_mode: host`（Android 也可转发 `ADB_SERVER_SOCKET` 复用宿主机 ADB 服务），以便容器接收局域网 mDNS 组播（`224.0.0.251:5353`），直接自动发现 Android 无线调试（`_adb-tls-connect._tcp.local`、`_adb-tls-pairing._tcp.local`）与 Swipt iOS（`_swipt._tcp.local`）设备，无需依赖 `adb mdns`、宿主机 Swipt CLI 配置文件或安装 `avahi-daemon`。若宿主机系统服务占用了 `5555–5585` 端口导致 `adb devices` 出现假 `emulator-55xx offline` 占位设备，可添加环境变量 `ADB_LOCAL_TRANSPORT_MAX_PORT=5554`。
- **ADB 授权持久化**：Docker 镜像设置了 `HOME=/data/runtime/home`，ADB 的 RSA 密钥（`~/.android/adbkey`）保存在持久化的运行时卷中。请务必保持 `/data/runtime` 挂载，重建或升级容器后手机无需重新授权或配对。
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

## 3. 备份与升级 {#backup-upgrades}

全部持久化数据（SQLite 数据库、已安装脚本版本、配置与运行历史）均位于 `PILOT_RUNTIME_DIR`。

- **备份与存储健康**：归档 `PILOT_RUNTIME_DIR` 前建议短暂停服（或使用 `sqlite3 .backup` 在线热备），避免 WAL 快照不一致。也可直接在控制台 **设置 → 数据与备份 → 工作区配置备份与导入** 一键导出或恢复完整工作区备份（`GET /api/system/config-backup` 导出纯配置 `.json`，附带 `?includeScripts=1` 导出含 `backup.json` 与 `scripts/*.zip` 原包的 `.zip` 归档；`POST /api/system/config-backup/import` 同时支持 `.zip` 与 `.json` 导入），并在同页查看本地数据库/目录占用、异常定时计划检查与一键清理空间（`GET /api/system/storage-health`、`POST /api/system/storage-reclaim`）。
- **升级**：拉取最新代码或 Docker 镜像后重启服务即可，内置 SQLite 迁移会自动执行。端侧助手会在每台手机下次连接时自动更新（与 `assets/android-agent.apk` 比对 SHA-256），手机上无需任何手动操作。
- **ADB 密钥**：只要保留 `/data/runtime`，升级后手机仍保持授权（密钥位于 `/data/runtime/home/.android`），请一并纳入备份。

::: warning 妥善保管导出的备份文件
导出的备份文件包含明文 SSH 私钥与口令（以及 API 密钥和 Webhook 密钥）——请使用严格权限保存（如 `chmod 600`），切勿提交到版本控制系统，并将其视为机密文件。
:::
