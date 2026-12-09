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
