# Pilotlight 脚本仓库

[English](README.md) | **简体中文**

本仓库用于存放你的自动化脚本；校验、打包、本地试跑与 `@pilot/script-sdk` 类型声明由 `@pilotlight-dev/script-toolchain` 提供，Agent Skill 已由 `init` 安装到 `.agents/skills/`。工具链升级后运行 `npm run skill:install` 刷新 Skill。

## 目录结构

```text
scripts/<script-id>/   脚本源码与 manifest.json
dist/                  打包产物（由 build 生成）
```

`@pilot/script-sdk` 类型声明随工具链包一同发布，`npm install` 后即可在 IDE 中自动获得补全。

## 快速开始

本仓库由 `pilot-scripts init <name>` 创建，克隆到新机器后先安装依赖：

```bash
npm install
npm run new -- your.name                    # 新建真机脚本骨架
npm run new -- your.api-task --headless     # 新建无设备（Headless）脚本骨架
npm run dev:run -- scripts/your.name --texts "文本1,文本2"
npm run dev:run -- scripts/api-task --headless --env '{"API_TOKEN":"demo"}'
npm run check                               # 校验 + 类型检查 + 打包
npm run release -- scripts/your.name patch  # 升级版本号并校验打包（加 --push 自动打标推送）
```

## 真机调试配置（可选）

仅本地 Mock 试跑（`dev:run`）或构建打包时**无需任何配置**。如需连接运行中的 Pilotlight 服务进行真机采样（`dev:inspect`）或热推演练（`dev:push`），将根目录的 `.env.example` 复制为 `.env.local`（已被 `.gitignore` 忽略）并按需填写：

- `PILOT_URL`：Pilotlight 控制面地址（不填默认 `http://127.0.0.1:8765`）
- `PILOT_TOKEN`：在控制台 **设置 → 安全组件 → API 访问令牌** 生成的 Bearer Token（未开启鉴权可留空）

## 发布与订阅

执行 `npm run release -- scripts/your.name patch --push`（或手动推送 `v1.0.0` 标签）会触发 `.github/workflows/release.yml`，自动执行 `pilot-scripts build --flat` 并把 `dist/index.json` 与 `dist/*.zip` 发布到 GitHub Release。平时推送到 `main` 或提 PR 也会自动运行 `.github/workflows/ci.yml`（`npm run check`）。

在 Pilotlight 控制台进入 **脚本中心 → 脚本市场 → 添加市场源**，直接粘贴本仓库的 GitHub 地址（`https://github.com/<owner>/<repo>`），Pilotlight 会自动探测最新 Release 中的 `index.json`、校验 SHA-256 并支持后续一键升级。

工具链升级直接运行 `npm update @pilotlight-dev/script-toolchain`（SDK 类型声明随工具链自动更新）。

## 进阶文档

- [脚本开发与分发指南](https://aidevjoe.github.io/pilotlight/zh/scripting/development)
- [SDK 接口参考（`@pilot/script-sdk`）](https://aidevjoe.github.io/pilotlight/zh/scripting/sdk-reference)
- [Manifest 规范（`manifest.json`）](https://aidevjoe.github.io/pilotlight/zh/scripting/manifest)
