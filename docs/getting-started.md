# 快速开始指南

本指南帮助你从零在本地运行 Pilotlight、连接 Android / iOS 设备，并跑通第一个自动化脚本。

## 1. 环境要求

| 组件 | 版本要求 | 说明 |
| --- | --- | --- |
| **Node.js** | `>= 24.0.0` | 依赖内置 `node:sqlite` 与 `--permission` 沙箱特性，仓库根目录提供 `.nvmrc` |
| **ADB (`android-platform-tools`)** | 最新稳定版 | 连接与控制 Android 设备必需（macOS 可通过 `brew install android-platform-tools` 安装） |
| **iOS 设备（可选）** | [Swipt](https://github.com/swipt-automation/swipt) 端侧服务 | iOS 自动化通过设备侧 Swipt gRPC-Web 通信，无需 Xcode 即可控制 |
| **macOS Apple Vision OCR（可选）** | macOS 10.15+ | 仅在使用本机 Apple Vision OCR 服务时需要 |

## 2. 安装依赖与拉取运行时资产

Android 设备控制与端侧能力依赖 3 个运行时二进制资产（`u2.jar`、`scrcpy-server`、`android-agent.apk`）。为保持 Git 仓库轻量，这些二进制文件不提交到源码仓库，首次运行前执行拉取命令即可自动下载并完成 SHA-256 校验：

```bash
# 获取仓库代码（或使用 GitHub CLI：gh repo clone aidevjoe/pilotlight）
cd pilotlight

# 安装 npm 依赖
npm install

# 拉取并校验运行时二进制资产（u2.jar / scrcpy-server / android-agent.apk）
npm run assets:fetch

# 如需单独校验资产完整性
npm run verify:assets
```

> 提示：如果你处于网络受限环境，可以通过 `PILOT_ASSETS_BASE_URL` 指定自定义镜像地址，或参考 [OCR 配置指南](ocr-setup.md) 从 `services/android-agent` 本地构建 `android-agent.apk`。

## 3. 构建与启动服务

```bash
# 构建所有包与 Web 控制台
npm run build

# 启动服务（默认监听 localhost:8765）
npm run server
```

如果需要在局域网内通过手机或平板访问控制台，请使用局域网监听模式：

```bash
npm run server:lan
```

需要前后端热更新联调时，可在两个终端分别运行：

```bash
# 终端 1：后端 API 与 WebSocket 服务
npm run server

# 终端 2：Vite 前端开发服务器（端口 5173，自动代理 /api 与 /ws 到 8765）
npm run dev:web
```

## 4. 初始化管理员账号

首次在浏览器打开 `http://localhost:8765` 时，系统会引导进入 **「初始化管理员」** 页面：

1. 输入管理员用户名（默认 `admin`）与密码（至少 6 位）。
2. 提交后自动建立 `HttpOnly` 会话并进入控制台首页。
3. 如仅在可信本机做临时调试，可将环境变量 `PILOT_AUTH_DISABLED` 设为 `true` 后再启动服务。

## 5. 连接设备

### Android 设备

1. 在手机「开发者选项」中开启 **USB 调试**（部分机型还需开启 **USB 调试（安全设置）** 以允许模拟点击）。
2. 使用数据线连接电脑，或在局域网中通过 `adb connect <设备IP>:5555` 连接无线调试。
3. 在终端运行 `adb devices` 确认设备状态为 `device`。
4. 打开控制台 **「设备管理」**，点击 **「扫描设备」**，即可看到在线设备并一键打开实时投屏。

### iOS 设备

1. 在 iOS 设备上安装并启动 [Swipt](https://github.com/swipt-automation/swipt)，确保与宿主机处于同一局域网。
2. 打开控制台 **「设备管理」**，点击 **「添加 iOS 设备」**，填入设备的局域网地址或 mDNS 主机名（如 `test-iphone.local`）及端口。
3. 保存后系统会自动检测连通性，支持实时屏幕预览与 Vision 文字识别。

## 6. 运行第一个脚本

1. 进入控制台 **「脚本工作台」**。
2. 点击 **「新建脚本」** 或导入内置示例模板。
3. 在目标设备列表中勾选要执行的设备，点击 **「立即运行」**，即可在右侧实时日志流中查看执行过程。

更多脚本开发规范、SDK API 与独立脚本仓库脚手架用法，请参阅 [脚本开发指南](script-development.md)。

## 7. 常用 CLI 运维命令

```bash
# 环境与依赖体检
npm run cli -- doctor

# 扫描已连接的设备
npm run cli -- devices:scan

# 校验 assets/ 目录中的二进制资产
npm run cli -- assets:verify

# 查看当前运行状态
npm run cli -- status

# 重置管理员密码（所有旧会话立即失效）
npm run cli -- auth:reset-password --password 新密码
```
