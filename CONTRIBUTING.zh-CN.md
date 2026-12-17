# 参与贡献

[English](CONTRIBUTING.md) | **简体中文**

感谢你为 Pilotlight 做出贡献！

## 环境要求

- **Node.js >= 24.0.0**（需要内置 `node:sqlite` 与 `--permission` 沙箱）
- **npm >= 10**
- 设备联调可选：`adb`（Android）或 Swipt App（iOS）

## 本地准备

1. 从 `https://github.com/aidevjoe/pilotlight` 克隆仓库并执行 `npm install`。
2. 执行 `npm run assets:fetch` 下载端侧二进制资产（`u2.jar`、`scrcpy-server`、`android-agent.apk`）。
3. 执行 `npm run cli -- doctor` 检查本地环境就绪状态。

## 质量门禁

提交 Pull Request 前，请运行以下检查：

- `npm run lint` — Biome 代码格式与静态检查
- `npm run typecheck` — 全仓库 TypeScript 类型检查
- `npm run check:sync` — 校验 SDK 权限、Context API、文档与 `tooling/` 同步状态
- `npm run docs:build` — 构建 VitePress 文档站并校验死链
- `npm run build` — 构建全部子包与 Web UI
- `npm run test` — 运行核心包与服务端单元/集成测试
- `npm run test --workspace=@pilot/web` — 运行 Web UI 测试

## Pull Request 规范

- 遵循 Conventional Commits（例如 `feat(web): ...`、`fix(scheduler): ...`、`docs: ...`）。
- 每个 PR 聚焦单一主题，行为变更需附带单元测试。
- 修改 `@pilot/script-sdk` 权限或 `ScriptContext` API 时，请同步更新 `SDK_DTS`、文档及 `tooling/sdk-types/`，并运行 `npm run check:sync` 验证。
- 切勿提交运行时数据目录（`.runtime/`）、本地环境文件或二进制资产（`assets/*.apk`、`assets/*.jar`、`assets/scrcpy-server`）。

## 开源协议

所有贡献均基于 **Apache License 2.0** 协议授权。
