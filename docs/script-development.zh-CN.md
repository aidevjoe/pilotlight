# 脚本开发与分发指南

[English](script-development.md) | **简体中文**

Pilotlight 平台本身保持通用、无业务耦合；所有具体业务自动化脚本均基于 `@pilot/script-sdk` 编写，并在 **L2 隔离子进程沙箱**中安全运行。

## 三种开发工作流

| 工作流 | 适用场景 | 关键步骤 |
| --- | --- | --- |
| **1. 浏览器在线代码编辑器** | 轻量单文件脚本与快速原型验证 | **脚本中心 → 我的脚本 → 新建脚本** → 选择模板 → 保存并演练试跑 → 随时导出 ZIP |
| **2. 独立脚本仓库（`@pilotlight-dev/script-toolchain`）** | 多入口套件、Git 版本控制、团队协作 | `npx @pilotlight-dev/script-toolchain init my-scripts` → `npm run build`（生成 `dist/index.json` + `.zip`）→ 在脚本市场添加本地目录源 |
| **3. 公开 / 私有脚本市场源** | 跨主机同步或对外分发脚本 | 推送 `v*` 标签自动运行 `pilot-scripts build --flat` 并发布至 GitHub Release → 在脚本市场粘贴 GitHub 仓库 URL，支持 SHA-256 校验与一键升级 |

## 最小脚本示例

```ts
import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    const size = await ctx.device.size();
    const app = await ctx.device.currentApp();
    ctx.log.info("Current device info", { size, app });

    // 查找包含目标文本的 UI/OCR 节点并点击
    const hit = await ctx.screen.find({ textContains: "Settings" });
    if (hit) {
      await ctx.device.click(hit.center.x, hit.center.y);
      return { status: "done", summary: `Tapped Settings (${app} ${size.width}x${size.height})` };
    }

    return { status: "skipped", summary: "Settings entry not found" };
  },
});
```

## 权限模型（最小权限原则）

每个脚本必须在 `manifest.json` 中声明所需能力。未声明的调用会被 `CapabilityGateway` 拒绝（完整规范与风险分级见 [`tooling/docs/MANIFEST.zh-CN.md`](../tooling/docs/MANIFEST.zh-CN.md)）：

- `device.read`：读取屏幕尺寸、前台应用、截屏与控件树
- `device.input`：点击、滑动、按键、文本输入及启停应用
- `device.shell`：执行受控的设备 Shell 命令（高风险）
- `ocr.read`：执行 OCR 文字与坐标识别
- `kv.rw`：读写脚本隔离的持久化 KV 存储（演练模式下自动隔离在内存中）
- `notify.send`：通过已配置的通知渠道与免打扰规则发送告警/摘要
- `http.outbound`：发起受控的出站 HTTP 请求，内置 DNS 固定与 SSRF 拦截（高风险）

## 真机联调与版本发布

通过 `npx @pilotlight-dev/script-toolchain init` 创建的脚本仓库完全支持离线 Mock 试跑（`npm run dev:run`）与构建校验（`npm run check`）。如需连接运行中的 Pilotlight 服务进行真机采样（`npm run dev:inspect`）、热推演练（`npm run dev:push`）或同步 SDK 类型（`npm run sync:sdk`）：

- 将脚本仓库根目录的 `.env.example` 复制为 `.env.local`（已被 Git 忽略）并配置：
  - `PILOT_URL`：Pilotlight 控制面地址（未设置时默认 `http://127.0.0.1:8765`）
  - `PILOT_TOKEN`：在控制台 **设置 → 安全组件 → API 访问令牌** 创建的 Bearer Token（关闭鉴权时可留空）
- CLI 命令行参数（`--url`、`--token`）与已导出的 Shell 环境变量始终优先于 `.env.local`。
- 发布新版本至 GitHub Release 时，运行 `npm run release -- scripts/<id> patch --push`（或运行 `npm run release -- --check` 校验已变更脚本是否已递增 `manifest.json` 版本号）。

## 关于 `tooling/` 目录

本仓库中的 `tooling/` 目录同步发布至 npm，包名为 [`@pilotlight-dev/script-toolchain`](../tooling/README.zh-CN.md)。它提供项目脚手架（`tooling/template`）、内置 SDK 类型声明（`tooling/sdk-types`）、本地运行器与市场打包器。将其保留在主仓中可让 `npm run check:sync` 在每次变更时强制校验 SDK 类型、文档与模板的严格对齐。

CLI 用法见 [`tooling/README.zh-CN.md`](../tooling/README.zh-CN.md)，完整 SDK 参考见 [`tooling/docs/SDK_GUIDE.zh-CN.md`](../tooling/docs/SDK_GUIDE.zh-CN.md)。
