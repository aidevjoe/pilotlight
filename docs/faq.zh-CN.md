# 常见问题（FAQ）

[English](faq.md) | **简体中文**

## 1. 启动报错 `Cannot find module 'node:sqlite'`
Pilotlight 依赖 Node.js 24 内置的 `node:sqlite` 与 `--permission` 沙箱。请升级至 **Node.js >= 24.0.0**（可在仓库根目录执行 `nvm use` 自动切换到 `.nvmrc` 指定版本）。

## 2. 克隆仓库后缺少 `u2.jar` / `scrcpy-server` / `android-agent.apk`
为保持仓库轻量，端侧二进制资产不随 Git 提交。运行以下命令拉取：

```bash
npm run assets:fetch
```

该命令会自动下载并 SHA-256 校验 `assets/manifest.json` 中列出的全部资产。离线环境可将文件手动放入 `assets/` 后执行 `npm run verify:assets`。

## 3. Android 无线调试无法连接或频繁断连
- 确认手机与宿主机处于同一局域网，且已开启 `adb tcpip 5555`（或系统无线调试）。
- 在 Linux 上通过 Docker 部署时，请使用 `network_mode: host`，避免容器桥接网络阻断设备连接。
- 先在宿主机执行 `adb devices` 确认在线，再到控制台重连。

## 4. iOS 设备提示 Swipt API 不可达
- 确认手机上已安装并运行 [Swipt](https://github.com/swipt-automation/swipt)，且处于同一局域网。
- 若路由器或容器环境对 mDNS 解析不稳定，建议填写静态局域网 IP（例如 `192.168.1.100:45605`）而非 `.local` 主机名。

## 5. 脚本市场源为空或提示找不到 `index.json`
- **本地目录源**：会扫描 `index.json` 或有效脚本 `.zip` 包。请指向构建输出目录（如 `dist/`），而非脚本源码根目录。
- **GitHub 仓库源**：Pilotlight 会依次探测最新 GitHub Release 的 `index.json`、GitHub Pages 以及 `main/dist/index.json`。仅推送 Git Tag 不会自动生成 Release，请确保已创建包含 `index.json` 与 `.zip` 附件的 GitHub Release。
- **本地代理 / TUN 模式**：解析到 `198.18.0.0/15` Fake-IP 的公网域名默认放行。如订阅自建内网/局域网源，请使用 `PILOT_MARKET_ALLOW_PRIVATE_NETWORKS=1` 启动 Pilotlight。

## 6. 忘记管理员密码
在宿主机或容器内执行重置命令（所有现有会话会立即失效）：

```bash
npm run cli -- auth:reset-password --password NewPassword123
```

## 7. 为什么局域网 HTTP 访问时 Android 投屏会降级为截图轮询？
Android Scrcpy 实时视频流依赖浏览器 **WebCodecs（`VideoDecoder`）**，浏览器仅在安全上下文（`https://` 或 `http://localhost` / `127.0.0.1`）中开放该能力。通过 `http://<LAN-IP>:8765` 访问时会自动降级为截图轮询。如需在局域网其他设备上获得低延迟视频投屏，请参考 [部署与安全运维指南 — 局域网 HTTPS 与反向代理](deployment.zh-CN.md#3-局域网-https-与反向代理webcodecs--websocket--sse) 配置 HTTPS（推荐使用 Tailscale Serve 或 Caddy Auto-HTTPS）。
