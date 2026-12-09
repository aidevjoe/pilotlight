# 脚本开发与分发指南

Pilotlight 平台本身保持纯粹、通用且无特定业务硬编码；所有具体业务自动化都通过 `@pilot/script-sdk` 编写，并在 **L2 隔离沙箱**中运行。

## 三种开发工作流

| 方式 | 适用场景 | 核心步骤 |
| --- | --- | --- |
| **1. 控制台在线编辑器** | 快速编写单个脚本、原型验证 | 「自动化 → 我的脚本 → 编写新脚本」→ 选模板 → 保存并演练 → 可随时导出 ZIP |
| **2. 独立脚本仓库（`tooling/`）** | 多入口复杂脚本套件、团队协作、Git 版本管理 | `pilot-scripts init` 创建独立仓库 → `npm run build` 生成 `dist/index.json` + `.zip` → 在控制台「脚本市场」添加本地目录源热调试 |
| **3. 公开/私有脚本市场源** | 向他人分发或跨机器同步脚本 | 推送 `v*` Tag 触发 `pilot-scripts build --flat` 发布到 GitHub Release → 控制台直接粘贴 GitHub 仓库链接自动订阅、一键升级与 SHA-256 校验 |

## 最小脚本示例

```ts
import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    const size = await ctx.device.size();
    const app = await ctx.device.currentApp();
    ctx.log.info("当前设备信息", { size, app });

    // OCR 读屏并点击包含目标文本的节点
    const screen = await ctx.screen.read();
    const hit = screen.nodes.find((n) => n.text.includes("设置"));
    if (hit) {
      await ctx.device.tapCenter(hit.bounds);
    }

    return { ok: true, size, app };
  },
});
```

## 权限模型（最小权限原则）

脚本必须在 `manifest.json` 中显式声明所需权限，未声明的 API 调用会被 `CapabilityGateway` 拦截：

- `device.read`：读取屏幕尺寸、前台应用、截图、控件树
- `device.input`：点击、滑动、按键、文本输入
- `device.app`：启动、停止应用
- `ocr.read`：调用 OCR 引擎识别文字与坐标
- `store.rw`：读写脚本专属持久化 KV 存储（演练模式下自动隔离不落盘）
- `notify.send`：发送告警/结果通知（受通知规则与免打扰时段约束）
- `http.fetch`：发起受限出站 HTTP 请求（默认开启 DNS 固定与 SSRF 内网拦截）

## 关于 `tooling/` 目录

主仓库中的 `tooling/` 目录提供了独立脚本仓库的工程脚手架（`tooling/template`）、类型定义（`tooling/sdk-types`）和打包工具。将其保留在主仓库内是为了通过 `npm run check:sync` 门禁确保每次 SDK 更新时，类型声明、文档和脚手架严格保持同步，避免版本漂移。

详细工程化脚手架用法请参阅 [`tooling/README.md`](../tooling/README.md)。
