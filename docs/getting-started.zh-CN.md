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

## 2. 安装依赖与拉取运行时资产

Android 控机与端侧离线 OCR 依赖三份运行时二进制资产（`u2.jar`、`scrcpy-server`、`android-agent.apk`）。若仅运行无设备（Headless）脚本，可跳过 `npm run assets:fetch`。为保持 Git 仓库轻量，二进制文件不提交至源码仓库，首次连接 Android 前需自动下载并完成 SHA-256 校验：

```bash
# 进入仓库目录
cd pilotlight

# 安装 npm 依赖
npm install

# 下载并校验运行时二进制资产（u2.jar / scrcpy-server / android-agent.apk）
npm run assets:fetch

# 可选：单独校验资产完整性
npm run verify:assets
```

> 提示：在网络受限环境中，可设置 `PILOT_ASSETS_BASE_URL` 指定自定义镜像前缀，或在 `services/android-agent` 下本地编译 `android-agent.apk`（见 [OCR 文字识别配置指南](ocr-setup.zh-CN.md)）。

## 3. 构建并启动服务

```bash
# 构建全部子包与 Web 控制台
npm run build

# 启动服务（默认监听 localhost:8765）
npm run server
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

1. 在开发者选项中开启 **USB 调试**（部分厂商还需开启 **USB 调试（安全设置）** 以允许模拟触控）。
2. 通过 USB 数据线连接，或使用 `adb connect <device-ip>:5555` 通过局域网无线调试连接。
3. 在终端执行 `adb devices`，确认设备状态为 `device`。
4. 在控制台进入 **设备管理**，点击 **扫描设备**，即可开启实时投屏控机。

### iOS 设备

1. 在同一局域网下的 iPhone 上安装并启动 [Swipt](https://github.com/swipt-automation/swipt)。
2. 在控制台进入 **设备管理**，点击 **添加设备**，选择 iOS 并填入设备局域网地址（例如 `192.168.1.100:45605`）或 mDNS 主机名（`test-iphone.local`）。
3. 保存后自动校验连通性，即可启用实时投屏预览与原生 Vision OCR。

## 6. 运行第一个脚本

1. 在控制台进入 **脚本中心 → 我的脚本**。
2. 点击 **新建脚本**（可选择 **真机模式** 或 **无设备 Headless 模式**），或切换至 **开发工具** 安装 6 套官方起步模板之一（真机推荐 `hello-device`，无设备推荐 `headless-protocol-starter` / `headless-health-monitor`）。
3. 若脚本需要读取账号凭据或 Token，可在 **环境变量** 页面添加条目，脚本通过 `ctx.env` 读取并自动在日志中脱敏。
4. 选择目标设备（或直接以无设备模式运行）点击 **运行** 查看实时日志，或在 **定时计划** 中配置时间窗口、固定间隔或 Cron 自动调度。

完整的 SDK API、权限模型、无设备模式与独立脚本仓库工具链请参阅 [脚本开发与分发指南](script-development.zh-CN.md)。

## 7. 常用 CLI 命令

```bash
# 真机与 OCR 诊断
npm run cli -- doctor --device <id-or-addr>

# 扫描已连接设备
npm run cli -- devices:scan

# 在真机或无设备（Headless）模式下运行脚本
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
