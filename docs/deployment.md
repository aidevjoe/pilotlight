# 部署与安全运维指南

本文档介绍如何通过 Docker Compose 在服务器或 NAS 上部署 Pilotlight，以及环境变量、反向代理、认证安全与数据备份的最佳实践。

## 1. Docker Compose 部署

### 本地构建并启动

```bash
# 1. 拉取并校验运行时二进制资产
npm run assets:fetch

# 2. 构建镜像并后台启动
docker compose up -d --build
```

如构建环境中访问默认 npm 源较慢，可在构建时通过 `NPM_REGISTRY` 构建参数指定镜像源（参见 `docker-compose.yml` 注释）。

### 使用预构建镜像

发布版本后，GitHub Container Registry 会自动推送多架构镜像（标签格式见 `docker-compose.yml` 中的 `image` 注释）。启用预构建镜像后执行：

```bash
docker compose pull
docker compose up -d
```

### 网络与设备连接说明

- **连接局域网 Android / iOS 设备**：在 Linux 宿主机上可在 `docker-compose.yml` 中切换为主机网络模式（或通过 `ADB_SERVER_SOCKET` 复用宿主机 ADB 服务），以便容器直接发现无线 ADB 与 Swipt iOS 设备。
- **挂载运行时资产**：可将宿主机已校验好的 `./assets` 目录以只读方式挂载到容器内 `/app/assets`。

## 2. 环境变量参考

所有配置均可通过环境变量注入（详见 `docker-compose.yml`）：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PILOT_HOST` | 本机回环（容器内全网卡监听） | 服务监听地址 |
| `PILOT_PORT` | `8765` | 服务监听端口 |
| `PILOT_RUNTIME_DIR` | `.runtime`（容器内 `/data/runtime`） | SQLite 数据库、脚本仓库与运行日志持久化目录 |
| `PILOT_REQUIRE_AUTH` | `true` | 是否强制开启登录鉴权；设为 `false` 时仅在已初始化管理员或存在 API Token 时拦截 |
| `PILOT_ADMIN_USER` | `admin` | 首次启动免交互初始化的管理员用户名 |
| `PILOT_ADMIN_PASSWORD` | 空 | 首次启动免交互初始化的管理员密码（至少 6 位）；已存在管理员时自动忽略 |
| `PILOT_AUTH_DISABLED` | `false` | 设为 `true` 彻底关闭鉴权（**严禁在公网或不可信局域网开启**） |
| `PILOT_TRUST_PROXY` | `false` | 仅当服务部署在反向代理之后时设为 `true`，使登录限流读取代理转发的来源地址 |
| `PILOT_ASSETS_BASE_URL` | GitHub Release 默认源 | 运行 `npm run assets:fetch` 时的自定义资产镜像前缀 |

## 3. 反向代理配置要点（HTTPS / WebSocket / SSE）

在公网或内网暴露服务时，建议前置 Nginx 或 Caddy 终结 HTTPS，并确认以下三点：

1. **开启 WebSocket 升级**：`/ws/` 路径承载实时投屏与控制流，需转发协议升级头并适当调大读超时（例如 `3600s`）。
2. **禁用 SSE 缓冲**：`/api/` 下的事件流用于推送实时运行日志与决策流，Nginx 需关闭响应缓冲，Caddy 需开启流式刷新。
3. **开启代理信任**：在环境变量中将 `PILOT_TRUST_PROXY` 设为 `true`。

## 4. 认证与安全机制

- **双轨鉴权**：浏览器端采用 `HttpOnly; SameSite=Lax` Session Cookie（HTTPS 自动标记 `Secure`，14 天滑动续期）；外部脚本可在 **「设置 → 安全与组件 → API 访问令牌」** 中签发 `Bearer Token`。
- **CSRF 防护**：使用 Session Cookie 发起的状态变更请求会自动校验同源来源头，防止跨站请求伪造。
- **防爆破限流**：同一来源地址在 5 分钟内连续登录失败 5 次将触发 `HTTP 429` 冷却保护。
- **脚本市场安全**：内置 SSRF 防护，禁止脚本市场拉取私网、回环及链路本地地址，并在安装前展示敏感权限审计。

### 忘记管理员密码

在宿主机或容器内执行 CLI 命令即可重置密码，所有历史会话会立即失效：

```bash
# 源码环境
npm run cli -- auth:reset-password --password 新密码

# 构建产物 / 容器内
node apps/cli/dist/index.js auth:reset-password --password 新密码
```

## 5. 数据备份与升级

Pilotlight 的所有持久化数据（SQLite 数据库、脚本版本仓库、配置与历史记录）均位于 `PILOT_RUNTIME_DIR`。

- **备份建议**：先短暂停止服务（或使用 `sqlite3` `.backup` 在线热备），再归档备份整个运行时目录，避免复制 WAL 写入中的不一致状态。
- **升级步骤**：拉取最新代码或镜像后重新启动服务，内置数据库迁移会自动完成向后兼容的表结构更新。
