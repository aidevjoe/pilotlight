# Pilotlight 脚本仓库

本仓库只放你自己的脚本；校验、打包、本地试跑与 SDK 类型声明来自 `@pilotlight-dev/script-toolchain`，Agent Skill 已由 `init` 安装到 `.agents/skills/`。工具链升级后用 `npm run skill:install` 刷新 Skill。

## 目录

```text
scripts/<script-id>/   脚本源码与 manifest.json
dist/                  打包产物（由 build 生成）
```

SDK 类型声明随工具链包提供，`npm install` 后即可在 IDE 中获得补全，无需额外同步。

## 开始

本仓库由 `pilot-scripts init <仓库名>` 创建。若从别处复制而来，先确认 `package.json` 中 `@pilotlight-dev/script-toolchain` 指向正确版本或本地路径。

```bash
npm install
npm run new -- your.name            # 新建脚本骨架
npm run dev:run -- scripts/your.name --texts "文本1,文本2"
npm run check                       # 校验 + 类型检查 + 打包
npm run build:release               # 扁平化打包（用于 GitHub Release 附件）
```

## 发布与订阅

推送形如 `v1.0.0` 的 Git Tag 会触发 `.github/workflows/release.yml`，自动构建并把 `dist/index.json` 与 `dist/*.zip` 发布到 GitHub Release。

用户只需在 Pilotlight 控制台进入 **自动化 → 脚本市场 → 添加市场源**，直接粘贴本仓库的 GitHub 链接（`https://github.com/<owner>/<repo>`），Pilotlight 会自动探测最新 Release 中的 `index.json` 并支持后续一键升级。

工具链版本跟随 `package.json` 里的 `@pilotlight-dev/script-toolchain`，用 `npm update` 更新；SDK 类型随工具链版本一同更新。
