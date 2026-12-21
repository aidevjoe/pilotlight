# 常见问题（FAQ）

## 1. 启动报错 `Cannot find module 'node:sqlite'`
Pilotlight 依赖 Node.js 24 内置的 `node:sqlite` 与 `--permission` 沙箱。请升级至 **Node.js >= 24.0.0**（可在仓库根目录执行 `nvm use` 自动切换到 `.nvmrc` 指定版本）。

## 2. 克隆仓库后缺少 `u2.jar` / `scrcpy-server` / `android-agent.apk`
为保持仓库轻量，端侧二进制资产不随 Git 提交。运行以下命令拉取：

```bash
npm run assets:fetch
```

该命令会自动下载并 SHA-256 校验 `assets/manifest.json` 中列出的全部资产。离线环境可将文件手动放入 `assets/` 后执行 `npm run verify:assets`。

## 3. Android 无线调试无法连接或频繁断连
- **自动发现与配对（Android 11+）**：在同局域网的手机上开启 设置 → 开发者选项 → **无线调试**，在控制台 **设备** 页面点击 **扫描** —— Pilotlight 通过纯 UDP 局域网 mDNS 组播（`224.0.0.251:5353`，`_adb-tls-connect._tcp.local` / `_adb-tls-pairing._tcp.local`）直接发现未配对设备，不依赖容器内 `adb mdns` 或 `avahi-daemon`。首次连接时在手机打开 **使用配对码配对设备**，点击扫描结果中的 **配对 / 添加**（若手机已打开配对弹窗会自动预填配对端口），输入 6 位配对码即可完成配对并测试连接。主无线调试端口为随机端口，开关无线调试或重启手机后会变化；老机型可先用 USB 执行 `adb tcpip 5555` 获得固定端口。
- 确认手机与服务端处于同一局域网，并保持休眠时 Wi-Fi 开启（见 [快速开始](/zh/guide/getting-started#android-troubleshooting) 中的电池清单）。
- **Docker**：容器内有独立的 `adb` 与密钥，请用 `docker exec pilotlight adb devices` 检查，而不是宿主机的 `adb`。Linux 上请使用 `network_mode: host` 以接收局域网 mDNS 组播；Docker Desktop（macOS / Windows）的桥接网络可以访问局域网 IP，但**扫描**收不到局域网 mDNS 广播，请手动填写 `IP:端口` 添加。若 Linux 宿主机在 `network_mode: host` 下有系统服务占用了 `5555–5585` 端口并导致扫描出现假 `emulator-55xx offline` 占位设备，可在容器环境变量中设置 `ADB_LOCAL_TRANSPORT_MAX_PORT=5554`。
- 请保持挂载 `/data/runtime`，ADB 密钥才能在升级容器后保留，否则手机需要重新授权。

## 4. iOS 设备扫描不到或提示 Swipt API 不可达
- 确认手机上已安装并运行 [Swipt](https://github.com/swipt-automation/swipt)，且与主机处于同一局域网。
- Pilotlight 通过局域网 mDNS 组播（`224.0.0.251:5353`，`_swipt._tcp.local`）直接发现 iOS 设备，不依赖 Swipt CLI 本地配置文件。在 Linux 上使用 Docker 部署时，请启用 `network_mode: host` 以放通组播流量，默认桥接网络无法接收局域网 mDNS 广播。
- 若 Swipt 开启了访问鉴权（`auth=1`），扫描结果会提示「需要 Token」，添加设备时请按 `http://<token>@host:port` 格式填写。
- 若路由器或容器环境对 `.local` 解析不稳定，建议手填静态局域网地址与端口（如 `192.168.1.100:45605` 或 `http://<host>:<port>`）。

## 5. 脚本市场源为空或提示找不到 `index.json`
- **本地目录源**：会扫描 `index.json` 或有效脚本 `.zip` 包。请指向构建输出目录（如 `dist/`），而非脚本源码根目录。
- **GitHub 仓库源**：Pilotlight 会依次探测最新 GitHub Release 的 `index.json`、GitHub Pages 以及 `main/dist/index.json`。仅推送 Git Tag 不会自动生成 Release，请确保已创建包含 `index.json` 与 `.zip` 附件的 GitHub Release。
- **本地代理 / TUN 模式**：出于 SSRF 防护，解析到 `198.18.0.0/15` Fake-IP 的公网域名默认会被拦截。若在受信任的本地代理 TUN 环境下使用，可在控制台 **设置 → 运行时 → 脚本网关** 开启 **允许代理 Fake-IP (198.18.0.0/15)**（默认关闭，保存后即时生效，无需重启）。如订阅自建内网/局域网源，请使用 `PILOT_MARKET_ALLOW_PRIVATE_NETWORKS=1` 启动。

## 6. 忘记管理员密码
在宿主机或 Docker 容器内执行重置命令（所有现有会话会立即失效）：

```bash
# 本地源码部署
npm run cli -- auth:reset-password --password NewPassword123

# Docker 容器部署
docker exec pilotlight node apps/cli/dist/index.js auth:reset-password --password NewPassword123
```

## 7. 为什么局域网 HTTP 访问时 Android 投屏会降级为截图轮询？
Android Scrcpy 实时视频流依赖浏览器 **WebCodecs（`VideoDecoder`）**，浏览器仅在安全上下文（`https://` 或 `http://localhost` / `127.0.0.1`）中开放该能力。通过 `http://<LAN-IP>:8765` 访问时会自动降级为截图轮询。如需在局域网其他设备上获得低延迟视频投屏，请参考 [部署与安全运维指南 — 局域网 HTTPS 与反向代理](/zh/guide/security) 配置 HTTPS（推荐使用 Tailscale Serve 或 Caddy Auto-HTTPS）。

## 8. 没有 Android / iOS 手机可以运行 Pilotlight 吗（无设备 Headless 模式）？
可以。在脚本 `manifest.json` 中声明 `"platforms": ["headless"]`（或在控制台新建脚本时选择 **无设备模式**），即可无需连接任何物理手机，直接在 L2 沙箱中运行和定时调度 HTTP 接口、协议与巡检任务：

- 纯无设备部署不需要安装 ADB、拉取 Android 二进制资产、配置 USB 透传或开启 Docker `network_mode: host`。
- 无设备脚本可完整使用 `ctx.http`（含内存 `CookieJar` 会话与自动重试）、`ctx.env`（多账号凭据管理与日志自动脱敏）、`ctx.crypto`、`ctx.store` 与 `ctx.notify`，并支持时间窗口、固定间隔与 Cron 定时调度。
- 在无设备运行中调用 `ctx.device.*` 或 `ctx.screen.*` 会抛出 `UNSUPPORTED_IN_HEADLESS`。如果协议脚本在 Cookie 过期或风控时需要借助真机刷新凭据，可返回 `{ status: "blocked" }` 并在定时计划中配置 **跨模态恢复**，自动调度真机恢复脚本并在完成后重试。

## 9. OCR 偶发超时（`On-device OCR response timed out`）
手机空闲一段时间后的首次 OCR 会更慢（CPU 降频、模型内存页被换出）。Pilotlight 使用分级超时（连接 2 秒、冷启动推理 10 秒、热状态推理 4 秒），任务运行期间会用极小的心跳图保持模型热状态，并且**不会**把超时的图片原样重发。若超时频繁，请将助手的电池模式设为**无限制**，并参考 [快速开始](/zh/guide/getting-started#android-troubleshooting) 中的清单；日志排查见 [OCR 配置指南](/zh/guide/ocr-setup#排错)。

## 10. 首次连接时助手安装失败（`INSTALL_FAILED_*`）
Pilotlight 通过 ADB 推送并安装 `io.pilotlight.agent`。多数失败源于厂商限制：请开启 **USB 调试（安全设置）** / **通过 USB 安装**（小米、vivo、OPPO），并在手机上确认弹窗。完整的原因对照表见 [快速开始](/zh/guide/getting-started#android-troubleshooting)。

## 11. 助手或 OCR 服务过一段时间就消失了
厂商电池管理会冻结或杀掉后台应用。请将助手电池设为**无限制**、允许**自启动**、在最近任务中锁定，并关闭省电模式。在设备卡片上点击**拉起 OCR** 即可恢复。

## 12. 端侧 OCR 支持中英文以外的语言吗？
内置 PP-OCRv6 tiny 模型覆盖中文、英文、数字与带重音的拉丁字母；日文、韩文、西里尔字母在端侧不受支持，请改用 HTTP OCR 接口（PaddleOCR、RapidOCR、Umi-OCR 等）。详见 [OCR 配置指南](/zh/guide/ocr-setup#支持的语言)。

## 13. `ctx.ssh` 可以连接 NAS 或局域网内的机器吗？凭据存在哪里？
可以。SSH 主机在 **设置 → SSH 主机** 中配置，既支持公网 VPS，也支持局域网/NAS 主机（如 `192.168.1.100`）。地址、端口、用户名、私钥/密码与可选口令保存在本地 `ssh_profiles` SQLite 表中（绝不写入脚本源码）：脚本只按名称引用主机配置，控制台默认展示脱敏值，明文查看有单独审计。链路本地与云元数据地址（如 `169.254.0.0/16`、AWS `fd00:ec2::254`）始终拦截，私网/局域网地址则允许用于自托管场景。每个主机可限制为指定脚本 ID，并可在 **测试** 时锁定 SHA-256 主机密钥指纹以防范中间人攻击。命令在宿主侧执行（不进入 L2 沙箱）、全程审计，`dryRun` 下不会真实连接。

> 注意：工作区配置备份会以明文导出 SSH 私钥与口令，请相应限制备份文件权限（见 [部署与安全运维指南](/zh/guide/deployment#backup-upgrades)）。

## 14. Android 实时投屏卡顿、黑屏或反复息屏怎么办？
- **画质与无线 ADB 带宽**：默认 **均衡推荐**（`1080p · 60fps · 4 Mbps`，2 秒关键帧间隔）适合 5 GHz 局域网日常操控；外网穿透或弱网环境建议切换为 **流畅省电**（`720p · 20fps · 1.2 Mbps`）。在多设备**监控墙**中，优先使用缩略图轮询或仅让当前视口内活跃设备开启实时流，避免打满无线 ADB 带宽或浏览器硬件解码器并发上限。
- **编解码与硬解自动回退**：`videoCodec: auto` 会在浏览器支持时协商 H.265，若硬件解码器实例耗尽或编码器不兼容，会自动按硬件 → 默认 → 软件解码逐级回退，必要时降级至 H.264。打开设备 **诊断抽屉** 即可实时查看当前编解码器、加速模式、渲染帧率、解码耗时与丢帧统计。
- **未插电反复休眠**：Android 的 `stay_awake` 仅在充电时生效。投屏期间 Pilotlight 会将过短的系统息屏超时临时延长至 30 分钟（断开后自动恢复），并在连续闪屏休眠时熔断 60 秒；若诊断抽屉出现息屏看护提示，建议插电运行或调长手机系统自动息屏时间。
