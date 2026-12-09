# `manifest.json` 完整规范

每个脚本目录下必须包含一个 `manifest.json`，用于向 Pilotlight 描述脚本身份、支持平台、权限审计项、参数表单以及（可选的）多子任务入口。

## 核心字段一览

| 字段 | 必填 | 类型 | 说明 |
| --- | --- | --- | --- |
| `id` | 是 | `string` | 全局唯一标识，建议使用 `<作者/组织>.<脚本名>`，如 `alice.daily-sign`（仅支持小写字母、数字、`.`、`_`、`-`） |
| `name` | 是 | `string` | 控制台展示名称 |
| `version` | 是 | `string` | 语义化版本号（如 `1.0.0`），升级发版时务必递增 |
| `entry` | 是 | `string` | 源码入口文件（如 `index.ts` 或 `src/index.ts`）；打包工具编译后会自动改为 `index.mjs` |
| `permissions` | 是 | `ScriptPermission[]` | 声明所需权限，Pilotlight 沙箱将按此最小权限授权，安装前会向用户展示风险审计 |
| `author` | 否 | `string` | 作者标识 |
| `description` | 否 | `string` | 脚本用途说明 |
| `platforms` | 否 | `("android" \| "ios")[]` | 支持设备平台；省略则默认双平台均可展示与调度 |
| `triggerMode` | 否 | `"manual" \| "queue" \| "cooldown" \| "hybrid"` | 默认调度模式（见下表） |
| `targetApp` | 否 | `{ id, name, androidPkg?, iosBundleId? }` | 所属目标 App 信息，用于在控制台按应用归组展示 |
| `tags` | 否 | `string[]` | 分类标签，方便在市场搜索 |
| `timeoutMs` | 否 | `number` | 单次运行超时上限（毫秒）；超时将触发强杀保护 |
| `params` | 否 | `ScriptParamsSchema` | JSON Schema 子集；Pilotlight 会自动据此渲染参数配置表单并传入 `ctx.params` |
| `taskKinds` | 否 | `{ id: string; label: string }[]` | 细粒度任务类型选项，供用户在排期/队列里勾选只跑某些子分类 |
| `entries` | 否 | `ScriptEntryDescriptor[]` | 多入口套件声明，1 个 ZIP 包可暴露多个独立子任务 |

---

## `triggerMode` 执行模式说明

| 值 | 含义 | 适用场景 |
| --- | --- | --- |
| `manual` | 手动单次执行 | 工具脚本、一次性配置或按需触发脚本 |
| `queue` | 队列任务 | 适合与其他任务按顺序排队执行（如每日签到、日常浏览） |
| `cooldown` | 冷却巡检 | 适合间隔 N 分钟反复执行的收割类任务；脚本可通过返回值动态告知下次唤醒时间 |
| `hybrid` | 混合模式 | 多入口套件常用：部分子入口走 `queue`，部分子入口走 `cooldown` |

---

## `permissions` 权限与风险分级

| 权限 | 风险等级 | 授予能力 |
| --- | --- | --- |
| `device.read` | 低 | 读取设备分辨率、前台包名、屏幕控件树与截图 |
| `ocr.read` | 低 | 使用端侧 OCR 识别图像文字（`ctx.screen.read` 开启 OCR） |
| `kv.rw` | 低 | 读写当前脚本独立的持久化 KV 存储 (`ctx.store`) |
| `notify.send` | 中 | 通过系统已配置的通知渠道发送提醒 (`ctx.notify.send`) |
| `device.input` | 中 | 执行点击、滑动、返回、回到桌面、输入文字、拉起/停止 App |
| `http.outbound` | 高 | 发起外部网络请求 |
| `device.shell` | 高 | 执行设备 Shell 命令 (`ctx.device.shell`) |

> **最佳实践**：严格遵循最小权限原则，只申请脚本真实调用的权限。例如只读屏与点击不需要声明 `device.shell`。

---

## `params` 可视化表单示例

```json
{
  "params": {
    "type": "object",
    "properties": {
      "maxTasks": {
        "type": "integer",
        "title": "单轮最多执行数",
        "description": "防止单次循环耗时过长",
        "default": 10,
        "minimum": 1,
        "maximum": 100
      },
      "keyword": {
        "type": "string",
        "title": "目标按钮文本",
        "default": "立即领取"
      },
      "dryRun": {
        "type": "boolean",
        "title": "演练模式",
        "description": "业务语义开关（如演练时只规划不下单）；平台 dry-run 期间物理动作与 KV 落盘由运行时统一处理",
        "default": false
      }
    }
  }
}
```

---

## 多入口套件（`entries[]`）说明

当同一个 App 包含多个活动且共享底层登录、弹窗关闭逻辑时，推荐采用多入口套件写法：

```json
{
  "targetApp": {
    "id": "demo-app",
    "name": "示例应用",
    "androidPkg": "com.example.demo",
    "iosBundleId": "com.example.demo"
  },
  "triggerMode": "hybrid",
  "entries": [
    {
      "id": "daily-checkin",
      "name": "每日签到",
      "exportName": "dailyCheckin",
      "triggerMode": "queue",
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

对应的 `src/index.ts` 需要导出同名的具名导出（`export const dailyCheckin = ...`、`export const bubblePatrol = ...`）。打包后单个 ZIP 内仅包含一份公共代码，各子入口的开关与队列状态独立保留。
