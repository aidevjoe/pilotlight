# `manifest.json` 规范与权限矩阵

## 1. 必填与核心字段

| 字段 | 必填 | 类型 | 说明 |
| --- | --- | --- | --- |
| `id` | 是 | `string` | 唯一标识（仅小写字母、数字、`.`、`_`、`-`，推荐 `<作者>.<脚本名>`） |
| `name` | 是 | `string` | 控制台展示名称 |
| `version` | 是 | `string` | 语义化版本号（如 `1.0.0`），发布升级必须递增 |
| `minPilotVersion` | 否 | `string` | 最低兼容的 Pilotlight 宿主版本（如 `1.2.0`），安装前拦截低版本宿主并支持市场历史兼容版回退 |
| `entry` | 是 | `string` | 源码入口文件（如 `index.ts` 或 `src/index.ts`） |
| `permissions` | 是 | `ScriptPermission[]` | L2 沙箱权限白名单（最小权限原则） |
| `author` | 否 | `string` | 作者标识 |
| `description` | 否 | `string` | 脚本说明 |
| `platforms` | 否 | `("android" \| "ios" \| "headless")[]` | 支持设备平台（含无设备 `headless` 模式；缺省则全平台可见） |
| `triggerMode` | 否 | `"standard" \| "cooldown"` | 运行触发协议（默认 `standard`，周期巡检设 `cooldown`） |
| `defaultInQueue` | 否 | `boolean` | 单入口脚本是否默认加入一键批量队列（多入口套件请在 `entries[]` 分别声明） |
| `targetApp` | 否 | `{ id, name, androidPkg?, iosBundleId? }` | 所属目标 App 分组信息 |
| `tags` | 否 | `string[]` | 市场搜索标签 |
| `timeoutMs` | 否 | `number` | 单次运行超时（毫秒） |
| `accountEnv` | 否 | `string` | 声明式自动多账号环境变量槽位名（自动计入 `allowedEnv`，平台自动隔离并发与批次重试；用户可在控制台重映射到已有环境变量） |
| `allowedEnv` | 否 | `string[]` | 环境变量最小权限槽位白名单（申请 `env.read` / `env.status` / `env.write` 时必填 `accountEnv` 或 `allowedEnv` 至少其一；控制台支持将声明槽位绑定到已有变量名或指定条目） |
| `params` | 否 | `ScriptParamsSchema` | 动态参数 JSON Schema（支持入口级覆盖；属性支持 `title`/`description`/`placeholder`/`default`/`enum`/`minimum`/`maximum`/`minLength`/`maxLength`） |
| `taskKinds` | 否 | `{ id: string; label: string }[]` | 细粒度子分类过滤选项 |
| `entries` | 否 | `ScriptEntryDescriptor[]` | 多入口套件子任务声明 |

---

## 2. `ScriptPermission` 权限列表与风险分级

| 权限标识 | 风险等级 | 允许的能力 |
| --- | --- | --- |
| `device.read` | 低 | 设备信息、屏幕尺寸、前台应用、控件树与截图读取 |
| `ocr.read` | 低 | 端侧 OCR 文字识别（`source` 为 `"ocr"` / `"full"` 时必需） |
| `kv.rw` | 低 | 读写当前脚本隔离命名空间的 KV (`ctx.store`) |
| `env.read` | 中 | 读取白名单内的环境变量 (`ctx.env.get` / `ctx.env.list`，需声明 `accountEnv` 或 `allowedEnv`，日志自动脱敏) |
| `env.status` | 中 | 回写白名单内凭据的有效/失效状态 (`ctx.env.markCurrent` / `ctx.env.markStatus`) |
| `notify.send` | 中 | 调用通知中心发送告警推送 (`ctx.notify.send`) 或发起交互式审批 (`ctx.interact.waitForApproval` / `ctx.interact.requestApproval`) |
| `ai.invoke` | 中 | 调用平台托管的 BYOK AI 模型 (`ctx.ai.ask` / `ctx.ai.vision` / `ctx.ai.locate`；`capabilities` 免权限) |
| `ssh.exec` | 高 | 在「设置 → SSH 主机」托管的命名服务器上执行非交互式命令 (`ctx.ssh.exec`) |
| `device.input` | 中 | 点击、滑动、返回、桌面、文本输入、App 启停 |
| `env.write` | 高 | 受控写回白名单内环境变量的新凭据值并重置为 `active` (`ctx.env.set` / `ctx.env.setCurrent`) |
| `http.outbound` | 高 | 通过 `ctx.http.fetch` 发起 http/https 外网请求 |
| `device.shell` | 高 | 执行 Android ADB Shell 命令 (`ctx.device.shell`) |

---

## 3. 多入口套件（`entries[]`）规范

- 顶层 `entry` 文件必须具名导出每个子入口声明的 `exportName`（缺省对应 `default`）。
- 子入口可独立配置 `triggerMode`、`platforms`、`taskKinds`、`accountEnv`、`allowedEnv`、`params`、`defaultEnabled`、`defaultInQueue`。
- 上传同 `id` 的新版本 ZIP 时，平台会自动覆盖升级并**保留各子入口原有的启停开关与历史版本回滚能力**。
