# @pilotlight-dev/script-toolchain

[English](https://github.com/aidevjoe/pilotlight/blob/main/tooling/README.md) | **简体中文**

[Pilotlight](https://github.com/aidevjoe/pilotlight) 官方脚本开发工具链，提供脚手架初始化、Manifest 校验、零真机模拟试跑、真机热推送、市场 ZIP 打包、`@pilot/script-sdk` 类型声明以及 AI Agent 开发 Skill。

> 环境要求：**Node.js >= 24**。

## 快速开始

一条命令创建独立脚本仓库（自动复制模板、安装依赖并安装 Agent Skill）：

```bash
npx @pilotlight-dev/script-toolchain init my-scripts
cd my-scripts
```

生成单个脚本、无设备（Headless）脚本或多入口 App 套件：

```bash
# 单文件脚本（真机）
npm run new -- alice.daily-sign

# 无设备（Headless）协议/巡检脚本
npm run new -- alice.api-monitor --headless --mode cooldown

# 多入口套件（同 App 多任务共用公共代码）
npm run new -- alice.myshop-suite --suite --platforms android,ios
```

## CLI 命令一览

| 命令 | 说明 |
| --- | --- |
| `pilot-scripts init <name>` | 新建脚本仓库、安装依赖并安装 Agent Skill |
| `pilot-scripts new <id>` | 生成单脚本、`--headless` 无设备脚本或 `--suite` 多入口套件骨架 |
| `pilot-scripts validate` | 校验所有 `scripts/*/manifest.json` 及可选 `compat-releases.json` 字段与权限声明 |
| `pilot-scripts build` | 用 `esbuild` 打包单文件 `index.mjs`、生成 ZIP、计算 SHA-256、合并 `compat-releases.json` 并输出 `dist/index.json` |
| `pilot-scripts build --flat` | 扁平输出 `dist/index.json` 与 `dist/*.zip`，用于 GitHub Release 附件 |
| `pilot-scripts dev:run` | 零真机本地模拟试跑（支持真机 Mock 与 `--headless` 无设备模式） |
| `pilot-scripts dev:inspect` | 从运行中的 Pilotlight 抓取真机控件树与 OCR 合并节点 |
| `pilot-scripts dev:push` | 编译、推送并在真机（`--device`）或无设备模式（`--headless`）下演练执行，自动拉取决策日志 |
| `pilot-scripts release` | 升级 `manifest.json` 版本号（支持 `--min-pilot <x.y.z>` / `--clear-min-pilot`）、校验打包并打标签发布（支持 `--check`、`--push`） |
| `pilot-scripts sync-sdk` | 从运行中的 Pilotlight 同步最新 `@pilot/script-sdk` 类型声明 |
| `pilot-scripts skill:install` | 安装或刷新内置 AI Agent 开发 Skill（`.agents/skills/pilotlight-script-dev`） |
| `pilot-scripts doctor` | 检查仓库目录结构与内置 SDK 类型声明 |

## 本地调试与校验

```bash
# 零真机 Mock 试跑（真机脚本 / 无设备脚本）
npm run dev:run -- scripts/daily-sign --texts "每日签到,确定" --params '{"dryRun":true}'
npm run dev:run -- scripts/api-monitor --headless --env '{"API_TOKEN":"demo"}'

# HTTP / 画面 Fixture 录制回放与 CI 断言（断言不通过时退出码为 2）
npm run dev:run -- scripts/api-monitor --headless --http-record fixtures/http.json
npm run dev:run -- scripts/api-monitor --headless --http-mock fixtures/http.json --strict-http-mock --expect-status success --expect-output '{"ok":true}' --expect-http-calls ">=1"
npm run dev:run -- scripts/daily-sign --screen-mock fixtures/screen.json --expect-status success

# 真机采样与一键热推演练（需 Pilotlight 服务运行中）
npm run dev:inspect -- android:m20 --ocr auto
npm run dev:push -- scripts/daily-sign --device android:m20 --dry-run
npm run dev:push -- scripts/api-monitor --headless --dry-run

# 全量校验 + TypeScript 类型检查 + 打包
npm run check
```

## 通过 GitHub Release 分发脚本

由 `init` 创建的仓库已内置 `.github/workflows/release.yml`，推送 `v*` 标签后会自动执行 `pilot-scripts build --flat` 并把 `dist/index.json` 与 `dist/*.zip` 发布为 Release 附件：

1. 更新 `manifest.json` 中的 `version`（若提高了最低宿主版本，推荐直接运行 `npm run release -- scripts/<name> minor --min-pilot <x.y.z>`；如需让旧版 Pilotlight 自动降级安装上一兼容版，可在同目录维护 `compat-releases.json`）。
2. 推送对应版本的 Git Tag：
   ```bash
   git tag -a v1.0.0 -m "Release v1.0.0"
   git push origin v1.0.0
   ```
3. 用户在 Pilotlight 控制台进入 **脚本中心 → 脚本市场 → 添加市场源**，直接粘贴仓库地址：
   ```text
   https://github.com/<owner>/<repo>
   ```
   Pilotlight 会自动探测 `releases/latest/download/index.json`、校验 SHA-256 并支持后续一键升级。

## 更新工具链与 SDK 类型

```bash
npm update @pilotlight-dev/script-toolchain
npm run skill:install
```

`@pilot/script-sdk` 类型声明随本工具链包一同发布，安装后自动通过 `tsconfig.base.json` 生效。如需抢先同步本地 Pilotlight 刚新增的接口：

```bash
npm run sync:sdk -- --url http://127.0.0.1:8765
```

## 环境变量

所有 CLI 命令均会自动加载脚本仓库根目录的 `.env` 与 `.env.local`（终端已导出的环境变量优先级更高）：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PILOT_URL` | `http://127.0.0.1:8765` | `dev:inspect`、`dev:push` 与 `sync-sdk` 连接的 Pilotlight 服务地址 |
| `PILOT_TOKEN` | 空 | 统一的 Bearer API Token，供 `dev:inspect`、`dev:push` 与 `sync-sdk` 在开启鉴权时使用 |
| `PILOT_API_TOKEN` | 空 | `PILOT_TOKEN` 的向后兼容别名 |
| `PILOT_VERSION` | `0.0.0-local` | 本地 `dev:run` 模拟试跑时注入 `ctx.run.pilotVersion` 的宿主版本号 |

## 进阶文档

- [`manifest.json` 字段与权限规范](https://github.com/aidevjoe/pilotlight/blob/main/tooling/docs/MANIFEST.zh-CN.md)
- [`@pilot/script-sdk` 开发指南](https://github.com/aidevjoe/pilotlight/blob/main/tooling/docs/SDK_GUIDE.zh-CN.md)
- [Pilotlight 脚本开发总览](https://github.com/aidevjoe/pilotlight/blob/main/docs/script-development.zh-CN.md)

## 开源协议

[Apache-2.0](https://github.com/aidevjoe/pilotlight/blob/main/LICENSE)
