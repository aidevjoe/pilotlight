# Webhook 外部触发、参数提取与同步回传

在 **设置 → 安全组件 → Webhook 外部触发** 中创建的端点通过高熵随机密钥（`POST / GET /api/webhooks/trigger/:secret`）公开触发绑定脚本（含指定多入口 `entryId`）或定时计划，支持 **直接传参**、**第三方请求字段点选提取**、**测试请求实时捕获** 与 **同步等待回传结果**，可直接对接 Home Assistant、iOS 快捷指令、n8n、Dify、GitHub、飞书/企微机器人等外部系统。

## 多格式请求体解析

自动解析 `application/json`、`application/x-www-form-urlencoded` 与 `text/plain` 请求体（单次上限 1 MB）。

## 两种传参模式

优先级遵循：`defaultParams` < 模式合并 < 显式规则：

- **`passthrough`（默认，直接传参）**：直接将顶层 JSON / 表单 / URL Query 字段透传为脚本 `params`（同时兼容合并显式传入的 `body.params` / `?params=<JSON>`，并自动剥离控制保留键 `targetId`、`waitSec`、`params`）；也支持在高级折叠区补充重命名或类型转换规则。
- **`rules`（从第三方请求提取）**：仅注入 `defaultParams` 与显式提取规则命中的字段，适合严格白名单接入第三方 Webhook。此模式下 `targetId` 与 `waitSec` 控制覆盖仅读取 URL Query（`?targetId=...&waitSec=...`），忽略请求体中的同名业务字段以免与第三方 Payload 冲突。
- **字段提取规则**：支持点路径与数组索引（如 `body.data.items.0.id`、`query.action`、`header.X-Event`、`rawBody`、`$body`、`$query`）、类型转换（`auto` / `string` / `number` / `boolean` / `json`）、为空默认值（`defaultValue`）与必填校验（`required`，缺失或转换失败返回 `HTTP 400` 及 `WEBHOOK_PARAM_MISSING` / `WEBHOOK_PARAM_INVALID`）。内置原型链保护并禁止读取 `Cookie`、`Authorization`、`Proxy-Authorization` 敏感请求头。

## 测试请求实时捕获（Listen for Test Event）

编辑 Webhook 并切换到「从第三方请求提取」时，可点击「等待一条测试请求」（服务端接口 `POST /api/webhooks/:id/capture/start`、`GET /api/webhooks/:id/capture`、`DELETE /api/webhooks/:id/capture`），在 60 秒内拦截一条外部发来的真实请求并自动脱敏敏感头，**仅记录结构、不执行脚本、不累加触发次数**，捕获后可在控制台直接点选字段树生成提取规则。

## 执行与返回方式

- **后台执行 vs 同步等待**：支持在「后台执行（立即返回，`defaultWaitSec = 0`，返回 `HTTP 202`）」与「等待完成并返回结果（`defaultWaitSec` 最多 `120` 秒）」之间切换；单次调用也可通过 URL Query `?waitSec=...`（`passthrough` 模式下亦支持请求体 `waitSec`）动态覆盖（`waitSec=0` 强制后台执行）。超过等待时长仍未完成时安全返回 `HTTP 202` 并附带 `timedOut: true` 与 `runId`（含多账号批次 `batchId`），任务继续在后台完成。
- **三种返回内容**（单次运行与多账号批次均适用，脚本与定时计划 Webhook 均支持多账号扇出并在所有账号结束后汇总数值指标及 `batchRuns`）：
  - `standard`（默认）：返回完整执行信息（`ok`、`status`、`runId`、`durationMs`、`summary`、`output`、`artifacts` 附件下载路径列表等）。
  - `output`：成功时直接返回脚本 `ctx.run.setOutput(...)` 产出的纯 JSON 对象，失败时返回 `HTTP 500` 与结构化错误信息。
  - `template`：无论执行成功或失败均按自定义模板组装并返回 `HTTP 200`（可在模板内通过 `{{ok}}`、`{{status}}`、`{{error}}` 表达状态，同时支持 `{{runId}}`、`{{durationMs}}`、`{{output.*}}`、`{{summary.*}}`、`{{artifacts.0.url}}` 等占位符；合法 JSON 模板自动转义并返回 `application/json`，非 JSON 模板自动降级为 `text/plain`）。

## 审计脱敏与配置备份

审计日志仅记录命中的参数键名（`mappedParamKeys`），不落盘外部原始请求体或凭据；工作区配置备份与导入完整保留所有提取规则与返回设置。
