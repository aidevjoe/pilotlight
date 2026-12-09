# 常见问题排查（FAQ）

## 1. 启动报错 `Cannot find module 'node:sqlite'`
Pilotlight 依赖 Node.js 24 内置的 `node:sqlite` 与 `--permission` 沙箱，请升级至 **Node.js >= 24.0.0**（可用 `nvm use` 读取根目录 `.nvmrc`）。

## 2. 克隆仓库后提示缺少 `u2.jar` / `scrcpy-server` / `android-agent.apk`
为保持 Git 仓库轻量，设备端二进制资产不直接入库，请执行：
```bash
npm run assets:fetch
```
脚本会自动从 Release 下载并按 `assets/manifest.json` 校验 SHA-256。离线环境可手动将文件放入 `assets/` 后执行 `npm run verify:assets`。

## 3. Android 无线调试无法连接或频繁离线
- 确认手机与宿主机在同一局域网，且已执行 `adb tcpip 5555` 或开启无线调试。
- 若使用 Docker 部署在 Linux 宿主机，建议开启 `network_mode: host` 避免桥接网络阻断设备连接。
- 可先在宿主机运行 `adb devices` 验证底层连通性，再在控制台点击「重连」。

## 4. iOS 设备提示 Swipt API 不可达
- 确认 iPhone 上已安装并运行 [Swipt](https://github.com/swipt-automation/swipt) 且已开启局域网服务。
- 优先使用固定局域网 IP（如 `192.168.1.105:45605`）代替 `.local` 域名，避免部分路由器或容器环境 mDNS 解析失败。

## 5. 为什么我添加了脚本市场源，但列表为空？
- 本地目录源会扫描目录下的 `index.json` 或合法的脚本 `.zip` 包。如果你指向的是源码根目录而非编译输出目录（例如 `dist/`），控制台会提示「目录中未发现脚本包」，请改填构建产物目录。

## 6. 忘记管理员登录密码怎么办？
在宿主机或容器内执行密码重置命令，所有旧登录会话会立即失效：
```bash
npm run cli -- auth:reset-password --password 新密码
```

## 7. 局域网用 HTTP IP 访问后台时，安卓投屏为什么降级为「截图轮询模式」？
Android Scrcpy 实时投屏依赖浏览器 **WebCodecs (`VideoDecoder`)**，该 API 按规范仅在 `https://` 或 `http://localhost` / `127.0.0.1` 等安全上下文下可用。通过 `http://<局域网IP>:8765` 访问时会自动降级为截图轮询模式。如需在局域网手机或电脑上使用完整低延迟投屏，请参考 [部署与安全运维指南 — 局域网 HTTPS 与反向代理](deployment.md#3-局域网-https-与反向代理webcodecs--websocket--sse)（推荐使用 Tailscale Serve 或 Caddy 自动 HTTPS）。
