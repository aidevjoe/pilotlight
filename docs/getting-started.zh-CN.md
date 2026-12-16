# 快速开始

[English](getting-started.md) | **简体中文**

本指南将带你完成 Pilotlight 的本地运行、Android 与 iOS 设备接入（或免手机运行 **无设备 Headless** 模式），以及第一个自动化脚本的执行。

## 1. 环境要求

| 组件 | 版本 | 说明 |
| --- | --- | --- |
| **Node.js** | `>= 24.0.0` | 需要内置 `node:sqlite` 与 `--permission` 沙箱支持（见 `.nvmrc`）；仅运行无设备（Headless）脚本时只需 Node.js |
| **ADB（`android-platform-tools`，可选）** | 最新稳定版 | 仅连接 Android 设备时需要（macOS：`brew install android-platform-tools`）；无设备模式或纯 iOS 场景无需安装 |
| **iOS 设备（可选）** | [Swipt](https://github.com/swipt-automation/swipt) 客户端 | iOS 自动化通过 gRPC-Web 与 Swipt 通信，无需 Xcode |
| **macOS Apple Vision OCR（可选）** | macOS 10.15+ | 仅在使用本机 macOS Apple Vision OCR 服务时需要 |

> **使用 Docker 部署？** 请直接参考 [README 快速开始](../README.zh-CN.md#快速开始) 或 [部署指南](deployment.zh-CN.md)（镜像已内置 ADB 与 Android 资产），然后从 [接入设备](#5-连接设备无设备模式可跳过) 继续。注意：Docker 桥接网络下**扫描**发现不了手机，请手动填写 `IP:端口` 添加，排查可用 `docker exec pilotlight adb devices`。

## 2. 安装依赖与拉取运行时资产

默认执行的 `npm run setup` 仅安装依赖并构建项目——**不会强制下载 Android 二进制资产**，无设备（Headless）与 iOS 部署可直接启动。端侧模板匹配依赖（`sharp`）亦已改为可选依赖并按需懒加载，仅在调用识图 API 时加载。

Android 控机与端侧离线 OCR 依赖三份运行时二进制资产（`u2.jar`、`scrcpy-server`、`android-agent.apk`），未提交至 Git 仓库，接入 Android 时通过 `npm run setup:android` 或 `npm run assets:fetch` 按需下载并完成 SHA-256 校验：

```bash
# 进入仓库目录
cd pilotlight

# 方式 A：默认安装与构建（Headless / iOS 推荐，不下载 Android 资产）
npm run setup
# 提示：纯无头源码部署也可跳过可选原生视觉依赖：
# npm install --omit=optional && npm run build

# 方式 B：Android 完整初始化（安装依赖 + 拉取校验 u2.jar / scrcpy-server / android-agent.apk + 构建）
npm run setup:android

# 可选：单独校验 Android 资产完整性
npm run verify:assets
```

> 提示：在网络受限环境中，可设置 `PILOT_ASSETS_BASE_URL` 指定自定义镜像前缀，或在 `services/android-agent` 下本地编译 `android-agent.apk`（见 [OCR 文字识别配置指南](ocr-setup.zh-CN.md)）。

## 3. 启动服务

```bash
# 启动服务（默认监听 localhost:8765）
npm run server

# 或以纯无头模式启动（隐藏设备/投屏/识图菜单并跳过设备级轮询）
PILOT_MODE=headless npm run server
```

如需向局域网内的手机或平板开放控制台：

```bash
npm run server:lan
```

全栈热重载开发可开启两个终端：

```bash
# 终端 1：后端 API 与 WebSocket 服务
npm run server

# 终端 2：Vite 前端开发服务（端口 5173，自动将 /api 与 /ws 代理至 8765）
npm run dev:web
```

## 4. 初始化管理员账号

首次访问 `http://localhost:8765` 时，系统会引导完成 **管理员初始化**：

1. 输入管理员用户名（默认 `admin`）与密码（至少 8 位字符）。
2. 提交后建立 `HttpOnly` Session Cookie 并进入控制台。
3. 如仅在可信本机做临时调试，可在启动前设置 `PILOT_AUTH_DISABLED=true`。

## 5. 连接设备（无设备模式可跳过）

> 如仅运行 HTTP 接口、协议或 Webhook 巡检类脚本，可跳过本节，直接前往下方 **运行第一个脚本** 使用无设备（Headless）模式。

### Android 设备

1. 开启**开发者选项**并打开 **USB 调试**。部分手机还需额外开关（见下方[机型差异与排查](#机型差异与排查)）。
2. 通过 USB 数据线连接，**或**使用 Android 11+ 的**无线调试**：
   - 设置 → 开发者选项 → **无线调试** → 开启（与服务端处于同一局域网）。
   - 在控制台打开 **设备** 点击 **扫描**，Pilotlight 会通过局域网 mDNS（`_adb-tls-connect._tcp.local` / `_adb-tls-pairing._tcp.local`）自动发现开启了无线调试的手机（未配对也可发现）。
   - 首次无线连接时在手机点击 **使用配对码配对设备**，点击扫描结果中的 **配对 / 添加**（或点 **添加设备** 展开**“首次无线连接？Android 11+ 配对码配对”**），填入配对 `IP:端口` 与 6 位配对码（命令行：`adb pair <ip>:<配对端口>`）。
   - 然后用该页面顶部显示的**主**无线调试 `IP:端口` 连接（从扫描结果点入会自动预填）。**该端口是随机的，每次开关无线调试或重启手机都会变化**，不是 `5555`。（老机型仍可先用 USB 执行一次 `adb tcpip 5555`，再 `adb connect <ip>:5555`。）
3. 执行 `adb devices` 确认状态为 `device`（若为 `unauthorized`，请在手机上点击**允许**并勾选“始终允许”）。
4. 在控制台打开**设备**，点击**扫描**，即可进入实时屏幕控制。
5. 首次使用时 Pilotlight 会自动安装端侧助手（`io.pilotlight.agent`，约 14 MB，无桌面图标）并通过 `am instrument` 启动。请留意手机上可能弹出的**安装确认**，点击“安装 / 允许”。源码部署需先获取 APK：`npm run assets:fetch`（Docker `:latest` 镜像已内置）。

> **建议：写脚本前先体检设备**：运行 `npm run cli -- doctor --device <id或地址>`，或使用设备卡片上的**连接检测**和**文字识别测试**按钮，会检查 ADB、端侧助手安装与 OCR 服务。

**首次连接会发生什么：** 首次连接会推送并安装约 14 MB 的助手（Wi-Fi 下数秒），随后启动并最多等待约 12 秒让 OCR 端口就绪；之后第一次 OCR 调用可能因模型预热多花几秒。如果明显更久，请参考下方排查表。每当 `android-agent.apk` 变化，助手会自动更新。

#### 机型差异与排查

自动化任务需要长时间在后台运行，各厂商激进的省电策略是任务不稳定（OCR 偶发超时、助手被杀、无线调试端口变化）的头号原因。每台手机请按下方清单设置一次，并且**对你实际使用的每个机型**做 30–60 分钟的息屏长跑测试，再放心过夜运行。

| 现象 | 原因 | 处理方式 |
| --- | --- | --- |
| `INSTALL_FAILED_USER_RESTRICTED` / 安装被静默取消 | 厂商限制 ADB 安装 | 小米 / 红米 / POCO（HyperOS / MIUI）：开启 **USB 调试（安全设置）** 与 **通过 USB 安装**（可能需登录小米账号 / 插 SIM 卡）。OPPO / realme / 一加：关闭**权限监控**或开启 **USB 安装**。vivo / iQOO：开启 **USB 调试（安全设置）**。然后重试，并在手机上确认安装弹窗。 |
| `INSTALL_FAILED_UPDATE_INCOMPATIBLE` | 设备已安装不同签名的助手 | Pilotlight 会自动卸载并重装；如仍失败，执行 `adb uninstall io.pilotlight.agent`。 |
| 截图正常但点击 / 滑动无效 | 模拟输入被拦截 | 开启 **USB 调试（安全设置）**（小米 / vivo）或关闭**权限监控**（OPPO / 一加）。 |
| 空闲后首次 OCR 很慢或超时 | CPU 降频 / 后台应用被冻结 | 将助手电池设为**无限制**（见下方清单）。任务运行期间 Pilotlight 会让模型保持热状态。 |
| 息屏或过一会儿后助手 / OCR 服务消失 | 省电模式 / 应用冻结 | 按下方清单设置；同时关闭**省电模式 / 超级省电**与**自适应电池**。 |
| 无线调试自动关闭、`No route to host`、设备反复离线 | 休眠断 Wi-Fi、无线调试超时自动关闭、端口随机变化 | 保持**休眠时 Wi-Fi 始终开启**；如有“自动关闭无线调试”选项请关闭；7×24 场景建议使用 USB 或 `adb tcpip 5555`；在路由器上为手机设置 DHCP 固定 IP。 |
| 升级服务后手机再次要求授权 | ADB 密钥随容器丢失 | 保持挂载 `/data/runtime`（镜像把密钥存放在 `/data/runtime/home/.android`）。 |
| 不同手机行为不一致 | 各 ROM 差异（HyperOS、ColorOS、OriginOS、One UI、Flyme 等） | 对每个用到的机型都做测试；留一台标准机型用于升级后回归。 |

**Pilotlight 助手的电池与后台设置清单（每台手机都要做）：**

1. 设置 → 应用 → *Pilotlight 助手* → **电池** → **无限制**（小米：*无限制*；三星：*永不休眠的应用*；OPPO / 一加 / realme：*允许后台活动*；vivo：*高耗电后台运行*；华为 / 荣耀：*手动管理*，开启自启动、关联启动、后台活动）。
2. 允许**自启动**（小米“自启动”、OPPO / vivo“自启动管理”），让助手在重启后能自行恢复。
3. 在**最近任务中锁定**该应用（多数 ROM 下拉 / 点锁形图标），避免“一键清理”将其杀掉。
4. 关闭省电模式、自适应电池与该应用的电池优化。长时间运行请保持**充电**，并在开发者选项中开启**不锁定屏幕**（充电时）。
5. 保持**休眠时 Wi-Fi 开启**；若有“自动切换到移动数据”选项请关闭。
6. 修改任意设置后，在设备卡片上点击**更新 OCR**（或**拉起 OCR**）——或直接重启手机——再点击**文字识别测试**确认。

若任务仍然失败，可查看 `adb logcat -s OcrInstrumentation OcrTcpServer OcrEngine`，关注 `[keepwarm]` 耗时与厂商的杀进程日志。

### iOS 设备

1. 在同一局域网下的 iPhone 上安装并启动 [Swipt](https://github.com/swipt-automation/swipt)。
2. 在控制台进入 **设备管理**，点击 **扫描设备** 即可通过局域网 mDNS（`_swipt._tcp.local`）自动发现 Swipt 设备（不依赖本机 Swipt CLI 配置文件）。
3. 也可点击 **添加设备**，选择 iOS 并手填完整 URL（`http://test-iphone.local:45605` 或 `http://<host>:<port>`）或裸 `host:port`（`192.168.1.100:45605` / `test-iphone.local:45605`）。若 Swipt 开启了访问鉴权（`auth=1`），请按 `http://<token>@host:port` 格式填写，凭据保存在 Pilotlight 自身设备库中且不会在扫描结果里回显。
4. 保存后自动校验连通性，即可启用实时投屏预览与原生 Vision OCR。

## 6. 运行第一个脚本

1. 在控制台进入 **脚本中心 → 我的脚本**。
2. 点击 **新建脚本**（可选择 **真机模式** 或 **无设备 Headless 模式**），或切换至 **开发工具** 安装 6 套官方起步模板之一（真机推荐 `hello-device`，无设备推荐 `headless-protocol-starter` / `headless-health-monitor`）。
3. 若脚本需要读取账号凭据或 Token，可在 **环境变量** 页面添加条目，脚本通过 `ctx.env` 读取并自动在日志中脱敏。
4. 选择目标设备（或直接以无设备模式运行）点击 **运行** 查看实时日志，或在 **定时计划** 中配置时间窗口、固定间隔或 Cron 自动调度。
5. 若需自动化服务器或 NAS 主机，先在 **设置 → SSH 主机** 添加主机（地址、端口、用户名与私钥或密码），点击 **测试** 验证连通并锁定服务器 SHA-256 主机密钥指纹。脚本中声明高风险权限 `ssh.exec` 后调用 `await ctx.ssh.exec("<主机配置名>", "docker ps")`：`target` 是主机配置名称，不在脚本内写地址或密钥，每条命令都会写入审计日志。

> **本机开启了代理 TUN Fake-IP 模式？** 出于 SSRF 防护，`ctx.http` 出站请求与远程脚本市场拉取默认会拦截解析到 `198.18.0.0/15`（Fake-IP）的域名。若处于受信任的本地代理 TUN 环境，可在控制台 **设置 → 运行与数据 → 脚本网关** 开启 **允许代理 Fake-IP (198.18.0.0/15)**（默认关闭，保存后即时生效，无需重启）。

完整的 SDK API、权限模型、无设备模式与独立脚本仓库工具链请参阅 [脚本开发与分发指南](script-development.zh-CN.md)。

## 7. 常用 CLI 命令

```bash
# 真机与 OCR 诊断
npm run cli -- doctor --device <id-or-addr>

# 扫描已连接设备
npm run cli -- devices:scan

# 在真机或无设备（Headless）模式下运行脚本
# 在真机或无设备 Headless 模式下运行脚本（--device 是 --target 的别名）
npm run cli -- run --device <id> --script <scriptId>
npm run cli -- run --headless --script <scriptId>

# 查询运行日志（支持 --headless、--device、--run、--grep）
npm run cli -- logs --headless --limit 100

# 校验 assets/ 下的二进制资产
npm run cli -- assets:verify

# 查看当前运行状态
npm run cli -- status

# 重置管理员密码（立即失效所有现有会话）
npm run cli -- auth:reset-password --password NewPassword123
```
