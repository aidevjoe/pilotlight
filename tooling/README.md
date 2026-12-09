# Pilotlight Scripts — 工具链包与脚本模板

本仓库包含两部分：**`@pilot/script-toolchain`**（校验、打包、本地试跑、SDK 类型同步与脚本开发 Skill）和 **`template/`**（用于新建脚本仓库的极简模板）。脚本仓库只放自己的 `scripts/`，工具链通过 npm 依赖引入。

工具链更新使用 `npm update @pilot/script-toolchain`。

---

## 目录结构

```text
tooling/
├── bin/
│   └── pilot-scripts.mjs            # CLI 入口
├── template/                        # 极简新仓库模板（只含 package.json/tsconfig/scripts 占位）
├── baseline/                        # 脚手架文件基线，供 adopt 识别本地副本
├── tsconfig.base.json               # 模板继承的 TypeScript 基础配置
├── sdk-types/                       # 随包发布的 @pilot/script-sdk 类型声明（IDE 智能提示）
│   └── index.d.ts
├── scripts/
│   ├── 01-hello-device/             # 示例 1：单文件入门（读设备 / 混合读屏 / KV / 日志）
│   ├── 02-cooldown-patrol/          # 示例 2：冷却巡检（Canvas 强 OCR / 倒计时调度 / 告警）
│   ├── 03-demo-app-suite/           # 示例 3：多入口 App 套件（共享代码 / 队列 + 巡检 / 双平台）
│   └── 04-vision-test-suite/        # 示例 4：视觉图标定位（模板匹配多模式对比 + 端侧 ONNX 图标检测）
├── tools/
│   ├── init-repo.mjs                # 新建脚本仓库（建目录 + 模板 + 装依赖）
│   ├── new-script.mjs               # 脚手架生成新脚本 / 多入口套件
│   ├── validate-manifests.mjs       # 校验所有 manifest.json 字段与入口文件
│   ├── run-local.mjs                # 零真机本地模拟试跑（注入 Mock Screen & Device）
│   ├── build-market.mjs             # esbuild 打包 + ZIP + SHA-256 + 生成 dist/index.json
│   └── sync-sdk-types.mjs           # 从运行中的 Pilotlight 同步最新 SDK .d.ts
├── docs/
│   ├── MANIFEST.md                  # manifest.json 完整字段与权限分级说明
│   └── SDK_GUIDE.md                 # @pilot/script-sdk API 与双端最佳实践
├── .github/
│   └── workflows/
│       └── release-market.yml       # 推送 main 分支自动构建并发布到 GitHub Pages
└── .agents/
    └── skills/pilotlight-script-dev/ # AI Agent 脚本开发 Skill（含真机采样与热推工具）
```

## 新建脚本仓库 / 接入已有仓库

```bash
# 新建：一条命令建目录、复制模板、安装依赖并装好 Agent Skill
npx @pilot/script-toolchain init my-scripts
# 本地开发阶段（工具链尚未发布到 npm）用本地路径直接调用：
#   node /绝对路径/tooling/bin/pilot-scripts.mjs init my-scripts
# 之后即可在仓库内 npm run new -- your.name；加 --no-skill 可跳过 Skill 安装

# 已有仓库：
npx @pilot/script-toolchain adopt --check           # 只打印计划
npx @pilot/script-toolchain adopt --apply           # 删除与基线相同的脚手架副本，保留本地改动
```

`adopt` 会改写 `package.json` 的 scripts 与 `tsconfig.json`，并把保留的本地文件记录在 `.pilot-scripts.json`。业务脚本 `scripts/`、README 和 `.agents/skills/` 不受影响。工具链升级后刷新 Agent Skill 用 `pilot-scripts skill:install`。

---

## 5 分钟快速上手（零真机本地体验）

环境要求：**Node.js >= 22**。

```bash
# 1. 安装开发依赖（esbuild + TypeScript，包体极小）
npm install

# 2. 校验 manifest + TS 类型检查 + 一键构建市场 ZIP 与 index.json
npm run check
```

运行成功后，会在 `dist/` 下生成：
- `dist/index.json`：市场索引清单
- `dist/packages/*.zip`：可直接上传或通过市场源安装的自包含脚本压缩包

```bash
# 3. 无需连接手机，本地模拟试跑 3 个示例脚本
npm run dev:run -- scripts/01-hello-device
npm run dev:run -- scripts/02-cooldown-patrol --texts "15分后可领"
npm run dev:run -- scripts/02-cooldown-patrol --texts "立即领取"
npm run dev:run -- scripts/03-demo-app-suite --entry dailyCheckin --texts "每日签到,去浏览"
npm run dev:run -- scripts/03-demo-app-suite --entry bubblePatrol --texts "明日再来"
```

---

## 四个渐进式示例导览

| 示例目录 | 脚本 ID | 学习重点 |
| --- | --- | --- |
| [`scripts/01-hello-device/`](scripts/01-hello-device/) | `example.hello-device` | 最简目录结构（仅 `manifest.json` + `index.ts`）、`ctx.device.info()`、`ctx.screen.read()`、`ctx.store` 隔离 KV、声明用户可配置参数 `params` |
| [`scripts/02-cooldown-patrol/`](scripts/02-cooldown-patrol/) | `example.cooldown-patrol` | Canvas 自绘页强制 `source: "full"`、识别滑块验证发通知并返回 `blocked`、解析倒计时动态返回 `nextRunAfterSec` / `nextRunAt` |
| [`scripts/03-demo-app-suite/`](scripts/03-demo-app-suite/) | `example.demo-app-suite` | **多入口 App 套件**写法：1 个 ZIP 暴露 `dailyCheckin`（队列）与 `bubblePatrol`（冷却）两个子任务，共用 `src/common/` 代码、配置 `targetApp` 分组与 `taskKinds` 细粒度筛选 |
| [`scripts/04-vision-test-suite/`](scripts/04-vision-test-suite/) | `example.vision-test-suite` | **视觉图标定位**：打包 `assets/*.png` 模板，同屏对比 `pixel` / `mask` / `edge` 模板匹配与第二层端侧 ONNX `findIcon` 图标检测 |

---

## 从 0 到 1 开发你自己的脚本

### 第 1 步：用脚手架生成模板

```bash
# 先建仓库（已建好的跳过）
npx @pilot/script-toolchain init my-scripts
cd my-scripts
```

然后生成单个脚本或多入口套件：

```bash
# 方式 A：单文件脚本（适合独立小工具或单任务）
npm run new -- alice.daily-sign

# 方式 B：多入口 App 套件（同一应用多个子活动共用公共代码）
npm run new -- alice.myshop-suite --suite --platforms android,ios
```

生成后可在 `scripts/<名字>/` 下直接编辑：
- `manifest.json`：声明 ID、名称、版本、执行模式、支持平台、所需权限与前端可视化参数表单。
- `index.ts`（或 `src/index.ts`）：编写任务逻辑，SDK 类型声明随工具链包提供，`npm install` 后 VS Code / Cursor 自动提供完整补全。

### 第 2 步：本地模拟与真机闭环调试

**阶段 A：零真机 Mock 调试**

```bash
# 通过 --texts 模拟当前屏幕 OCR/控件树上可见的文本按钮
npm run dev:run -- scripts/daily-sign --texts "每日签到,确定" --params '{"dryRun":true}'

# 若是多入口套件，通过 --entry 指定 manifest.entries[].exportName
npm run dev:run -- scripts/myshop-suite --entry dailyCheckin --platform ios
```

**阶段 B：真机采样与一键热推送调试（需 Pilotlight 运行中）**

```bash
# 1. 抓取真机画面与控件/OCR 合并节点（先确认设备在线且空闲）
npm run dev:inspect -- android:m20 --ocr auto

# 2. 编译单个脚本 ZIP、覆盖安装、演练执行并自动拉取带现场证据的决策日志
npm run dev:push -- scripts/daily-sign --device android:m20 --dry-run
```

> 仓库内置了 AI Agent 专用 Skill [`pilotlight-script-dev`](.agents/skills/pilotlight-script-dev/SKILL.md)，使用支持 `.agents/skills/` 的 Coding Agent 时会自动加载「需求收敛 → 真机采样 → 骨架生成 → Mock 测试 → 热推调试」全流程指引。

### 第 3 步：校验并打包发布产物

```bash
npm run check
```

该命令会依次执行：
1. `npm run validate`：检查所有 `manifest.json` 必填字段、ID 命名规范、语义化版本、入口是否存在与 `entries[]` 合法性；
2. `npm run typecheck`：运行 `tsc --noEmit` 保证零类型错误；
3. `npm run build`：使用 `esbuild` 将每个脚本（含依赖公共文件）打成单文件 `index.mjs` 写入 ZIP，计算 SHA-256 并生成 `dist/index.json`。

---

## 导入到 Pilotlight 的 3 种方式

### 方式 1：直接上传单个 ZIP 包（最快体验）

1. 运行 `npm run build`，在 `dist/packages/` 找到目标 `.zip` 文件；
2. 打开 Pilotlight Web 控制台 → **「脚本工作台」** → 点击 **「上传 ZIP 安装」**；
3. 确认权限审计信息后安装，即可立即单次运行或加入队列/排期。

### 方式 2：挂载本地目录作为开发调试市场源（推荐本地开发循环）

1. 打开 Pilotlight Web 控制台 → **「脚本市场」** → **「添加市场源」**；
2. 类型选择 **「本地目录路径」**，路径填写本仓库打包输出的 `dist` 目录绝对路径（例如 `<你的脚本仓库>/dist`）；
3. 每次改完代码运行 `npm run build` 后，在市场页刷新即可一键点击更新；**同 `id` 新版本会自动覆盖安装并保留已配置的开关、参数与历史版本（支持回滚）**。

### 方式 3：通过 GitHub Release 发布并直接粘贴仓库链接订阅（推荐分发方式）

1. 使用 `pilot-scripts init` 创建的仓库已自带 `.github/workflows/release.yml`（会执行 `pilot-scripts build --flat`，将 `dist/index.json` 与 `dist/*.zip` 扁平输出为 Release 附件）。
2. 更新 `manifest.json` 中的 `version` 后，推送 `v*` 标签触发自动发版：
   ```bash
   git tag v1.0.0 && git push origin v1.0.0
   ```
3. 用户打开 Pilotlight **「脚本市场 → 添加市场源」**，选择 **「GitHub 仓库 / HTTPS 索引」**，直接粘贴仓库地址：
   ```text
   https://github.com/<owner>/<repo>
   ```
   Pilotlight 会按顺序自动探测最新 Release（`releases/latest/download/index.json`）、GitHub Pages 与 `main/dist/index.json`，并自动校验 SHA-256；后续发新版本 Tag 后用户可在控制台一键升级。

> 如需使用 GitHub Pages 或自建静态托管，也可直接填入对应的 `index.json` HTTPS 地址（或打包时通过 `--base-url <url>` 指定绝对下载前缀）。

---

## 进阶文档与维护

- [`manifest.json` 字段完整规范（权限、平台、参数表单、多入口套件）](docs/MANIFEST.md)
- [`@pilot/script-sdk` 开发指南（读屏、决策日志、冷却返回值、双端适配）](docs/SDK_GUIDE.md)
- **SDK 类型来源**：类型声明随 `@pilot/script-toolchain` 一同发布，`npm install` / `npm update` 后自动可用。若需抢先使用服务端刚上线、尚未随包发布的接口，可一键从运行中的平台拉取最新声明到包内 `sdk-types/index.d.ts`：
  ```bash
  npm run sync:sdk -- --url http://127.0.0.1:8765
  ```
- **发布注意事项**：打包产物已内联同一脚本包内的相对路径模块，`node:*` 内置模块和 `@pilot/script-sdk` 由 Pilotlight 沙箱按权限受控提供；切勿在脚本里 `import` 外部 npm 第三方包或读写宿主文件系统。
