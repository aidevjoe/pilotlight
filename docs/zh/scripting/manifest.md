# `manifest.json` 规范

每个脚本目录下都必须包含一个 `manifest.json`，用于声明脚本身份、支持平台、权限审计清单、参数表单 Schema，以及（可选）多入口套件描述。

## 核心字段

| 字段 | 必填 | 类型 | 说明 |
| --- | --- | --- | --- |
| `id` | 是 | `string` | 全局唯一标识，推荐 `<author>.<script-name>`（例如 `alice.daily-sign`；仅允许小写字母、数字、`.`、`_`、`-`） |
| `name` | 是 | `string` | 控制台展示名称 |
| `version` | 是 | `string` | 语义化版本号（例如 `1.0.0`）；每次发布需递增 |
| `minPilotVersion` | 否 | `string` | 要求的最低 Pilotlight 宿主语义化版本号（例如 `1.2.0`）；安装与打包前强制校验，市场源据此自动降级选择兼容历史版 |
| `entry` | 是 | `string` | 源码入口文件（例如 `index.ts` 或 `src/index.ts`）；打包后自动重写为 `index.mjs` |
| `permissions` | 是 | `ScriptPermission[]` | 声明所需能力，由 Pilotlight 沙箱强制校验并在安装时展示给用户 |
| `author` | 否 | `string` | 作者标识 |
| `description` | 否 | `string` | 脚本功能简述 |
| `platforms` | 否 | `("android" \| "ios" \| "headless")[]` | 支持的平台（`headless` 表示无物理设备独立运行）；省略表示同时支持全部平台调度 |
| `triggerMode` | 否 | `"standard" \| "cooldown"` | 运行触发协议（默认 `standard`，见下表） |
| `defaultInQueue` | 否 | `boolean` | 单入口脚本是否默认加入一键批量队列（多入口套件请在 `entries[].defaultInQueue` 分别声明） |
| `targetApp` | 否 | `{ id, name, androidPkg?, iosBundleId? }` | 目标应用元数据，用于在控制台中按应用分组展示脚本 |
| `tags` | 否 | `string[]` | 脚本市场可搜索标签 |
| `timeoutMs` | 否 | `number` | 单次运行硬超时时间（毫秒，超时触发 `SIGKILL` 保护） |
| `accountEnv` | 否 | `string` | 声明式自动多账号环境变量槽位名（自动计入 `allowedEnv`；脚本按单账号写 `ctx.env.get` / `ctx.env.markCurrent`，平台自动隔离并发执行，且支持用户在控制台重映射到已有变量） |
| `allowedEnv` | 否 | `string[]` | 环境变量最小权限槽位白名单；当 `permissions` 包含 `env.read`、`env.status` 或 `env.write` 时，`accountEnv` 与 `allowedEnv` 至少声明其一（用户可在控制台将声明的槽位绑定到已有变量名或指定条目，无需改脚本） |
| `params` | 否 | `ScriptParamsSchema` | JSON Schema 子集，自动渲染为参数表单并注入 `ctx.params` |
| `taskKinds` | 否 | `{ id: string; label: string }[]` | 可在定时计划与任务队列中选择的细粒度任务类别 |
| `entries` | 否 | `ScriptEntryDescriptor[]` | 多入口套件声明，允许单个 ZIP 包暴露多个子任务 |

## `triggerMode` 取值说明

| 取值 | 含义 | 典型场景 |
| --- | --- | --- |
| `standard` | 常规任务（默认，可省略） | 手动触发、批量队列编排、定时计划（Cron）、Webhook 及 CookieCloud 联动 |
| `cooldown` | 冷却巡检任务 | 周期性领取/监测任务，在返回值中汇报 `nextRunAfterSec` / `nextRunAt` 由巡检器按间隔自动唤醒 |

> 多入口套件（`entries[]`）无需声明顶层混合模式，直接为各子入口分别声明 `triggerMode` 即可；当套件同时包含 `standard` 与 `cooldown` 子入口时，控制台会自动推导并展示「混合」徽标。

## `permissions` 与风险分级

| 权限 | 风险等级 | 授予能力 |
| --- | --- | --- |
| `device.read` | 低 | 读取设备分辨率、前台应用、控件树与截屏 |
| `ocr.read` | 低 | 调用端侧或 API OCR 文字识别（`ctx.screen.read`） |
| `kv.rw` | 低 | 读写脚本隔离的持久化 KV 存储（`ctx.store`） |
| `env.read` | 中 | 读取白名单内的凭据与环境变量（`ctx.env.get` / `ctx.env.list`，需声明 `accountEnv` 或 `allowedEnv`，日志自动脱敏） |
| `env.status` | 中 | 向环境变量中心回写白名单内的凭据状态（`ctx.env.markCurrent` / `ctx.env.markStatus`） |
| `notify.send` | 中 | 通过已配置的通知渠道发送告警（`ctx.notify.send`）或发起交互式审批（`ctx.interact.waitForApproval` / `ctx.interact.requestApproval`） |
| `ai.invoke` | 中 | 调用平台托管的 BYOK OpenAI 兼容模型（`ctx.ai.ask` / `ctx.ai.vision` / `ctx.ai.locate`；`ctx.ai.capabilities` 免权限） |
| `ssh.exec` | 高 | 在「设置 → SSH 主机」托管的命名远程服务器上执行非交互式命令（`ctx.ssh.exec`） |
| `device.input` | 中 | 点击、滑动、返回、回到桌面、文本输入与启停应用 |
| `env.write` | 高 | 受控写回白名单内环境变量的新凭据值并重置为 `active`（`ctx.env.set` / `ctx.env.setCurrent`；立即脱敏、dry-run 仅写内存） |
| `http.outbound` | 高 | 发起受控的出站 HTTP 请求（`ctx.http.fetch`） |
| `device.shell` | 高 | 执行受控的设备 Shell 命令（`ctx.device.shell`） |

> **最佳实践**：遵循最小权限原则——只申请脚本实际调用的能力。例如仅读屏和点击不需要申请 `device.shell`。

## `params` 参数表单 Schema 示例

`params.properties` 下每个字段支持 `type`、`title`、`description`、`placeholder`（用于 `string` / `number` / `integer` 输入框占位提示）、`default`、`enum`、`minimum`、`maximum`、`minLength`、`maxLength`：

```json
{
  "params": {
    "type": "object",
    "properties": {
      "maxTasks": {
        "type": "integer",
        "title": "单次最大任务数",
        "description": "避免循环执行过久",
        "placeholder": "10",
        "default": 10,
        "minimum": 1,
        "maximum": 100
      },
      "keyword": {
        "type": "string",
        "title": "目标按钮文本",
        "placeholder": "例如：立即领取",
        "default": "立即领取"
      },
      "dryRun": {
        "type": "boolean",
        "title": "演练模式",
        "description": "业务层演练开关；平台演练模式下物理设备输入与 KV 持久化会自动隔离",
        "default": false
      }
    }
  }
}
```

## 多入口套件（`entries[]`）

当同一个 App 包含多个共用导航或弹窗关闭逻辑的任务时，可打包为多入口套件：

```json
{
  "targetApp": {
    "id": "demo-app",
    "name": "Demo App",
    "androidPkg": "com.example.demo",
    "iosBundleId": "com.example.demo"
  },
  "entries": [
    {
      "id": "daily-checkin",
      "name": "每日签到",
      "exportName": "dailyCheckin",
      "triggerMode": "standard",
      "defaultEnabled": true,
      "defaultInQueue": true
    },
    {
      "id": "bubble-patrol",
      "name": "气泡巡检",
      "exportName": "bubblePatrol",
      "triggerMode": "cooldown",
      "defaultEnabled": true,
      "defaultInQueue": false
    }
  ]
}
```

在 `src/index.ts` 中导出对应的命名入口（`export const dailyCheckin = ...`、`export const bubblePatrol = ...`）。打包后的 ZIP 共享公共代码，而每个子入口均保留独立的启用状态与队列配置。

## 兼容历史版本声明（`compat-releases.json`）

当脚本新版本提高了 `minPilotVersion` 时，可在 `manifest.json` 同目录下添加可选的 `compat-releases.json`，让仍运行旧版 Pilotlight 的用户通过市场源 `dist/index.json` 自动发现并安装兼容的历史版本：

```json
[
  {
    "version": "1.2.0",
    "minPilotVersion": "0.4.0",
    "sha256": "<64-char-hex-sha256>",
    "downloadUrl": "https://github.com/<owner>/<repo>/releases/download/v1.2.0/alice.daily-sign-1.2.0.zip",
    "permissions": ["device.read", "device.input"],
    "updatedAt": "2026-04-01T00:00:00.000Z"
  }
]
```

| 字段 | 必填 | 类型 | 说明 |
| --- | --- | --- | --- |
| `version` | 是 | `string` | 历史语义化版本号（不可与 `manifest.json` 的 `version` 或其他条目重复） |
| `minPilotVersion` | 否 | `string` | 该历史版本要求的最低 Pilotlight 宿主语义化版本号 |
| `sha256` | 是 | `string` | 历史版本 ZIP 包的 64 位十六进制 SHA-256 校验和 |
| `downloadUrl` | 是 | `string` | 绝对 HTTPS 下载地址，或相对市场索引基址的路径 |
| `permissions` | 否 | `ScriptPermission[]` | 该历史版本的权限快照（用于旧宿主安装前的风险审计与授权确认） |
| `updatedAt` | 否 | `string` | 可选的历史版本发布时间（ISO-8601） |

`pilot-scripts validate` 与 `pilot-scripts build` 会自动校验 `compat-releases.json`；使用 `pilot-scripts release --min-pilot <x.y.z>` 提高最低宿主版本时，CLI 也会自动输出可复用的条目模板。

## 完整模板（可直接复制）

按你的场景任选一份，修改 `id`、`name`、`permissions` 与 `params` 即可使用：

::: code-group

```json [单入口真机脚本]
{
  "id": "alice.daily-checkin",
  "name": "每日签到",
  "version": "1.0.0",
  "entry": "index.ts",
  "platforms": ["android", "ios"],
  "triggerMode": "standard",
  "defaultInQueue": true,
  "permissions": ["device.read", "device.input", "ocr.read", "kv.rw"],
  "timeoutMs": 120000,
  "params": {
    "type": "object",
    "properties": {
      "targetText": {
        "type": "string",
        "title": "按钮文字",
        "default": "立即签到"
      }
    }
  }
}
```

```json [多账号无设备脚本]
{
  "id": "alice.api-signin",
  "name": "接口自动签到",
  "version": "1.0.0",
  "entry": "index.ts",
  "platforms": ["headless"],
  "triggerMode": "cooldown",
  "accountEnv": "MY_APP_COOKIE",
  "permissions": ["http.outbound", "env.read", "env.status", "kv.rw", "notify.send"],
  "timeoutMs": 60000
}
```

```json [多入口套件]
{
  "id": "alice.demo-suite",
  "name": "示例应用套件",
  "version": "1.0.0",
  "entry": "src/index.ts",
  "platforms": ["android", "ios"],
  "targetApp": {
    "id": "demo-app",
    "name": "Demo App",
    "androidPkg": "com.example.demo",
    "iosBundleId": "com.example.demo"
  },
  "permissions": ["device.read", "device.input", "ocr.read", "kv.rw"],
  "entries": [
    {
      "id": "daily-checkin",
      "name": "每日签到",
      "exportName": "dailyCheckin",
      "triggerMode": "standard",
      "defaultEnabled": true,
      "defaultInQueue": true
    },
    {
      "id": "bubble-patrol",
      "name": "气泡巡检",
      "exportName": "bubblePatrol",
      "triggerMode": "cooldown",
      "defaultEnabled": true,
      "defaultInQueue": false
    }
  ]
}
```

:::

