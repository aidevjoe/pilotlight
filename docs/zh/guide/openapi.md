# OpenAPI 外部接口

Pilotlight 提供一组使用 Bearer Token 鉴权的 `/api/open/*` 接口，便于外部脚本、浏览器扩展/油猴脚本、CI/CD 流水线或自建服务以编程方式刷新环境变量凭据或触发脚本运行。

## 鉴权方式

开启登录鉴权后，所有 `/api/open/*` 请求都需要携带 **API 访问令牌（Bearer Token）**：

1. 在控制台 **设置 → 安全组件 → API 访问令牌** 中创建一个新令牌。
2. 在请求头中附带 `Authorization` 与 `Content-Type`：

```bash
Authorization: Bearer <your-api-token>
Content-Type: application/json
```

令牌管理与审计日志说明详见 [安全与反向代理](/zh/guide/security)。

## 接口列表

### 1. 幂等写入环境变量

`PUT /api/open/env/upsert`

用于从外部程序幂等创建或更新环境变量（例如将浏览器插件或定时计划抓取到的最新 Cookie / Token 推送到 Pilotlight 环境变量中心）。

#### 匹配与状态重置规则

1. 若请求体传入了 `id` 且数据库中存在该记录，则直接更新该条记录。
2. 否则按 `name` + `remark`（均去除首尾空白，`remark` 未传时默认空字符串 `""`）查找第一条匹配记录并更新。
3. 命中已有记录更新时，**自动将 `status` 重置为 `"active"` 并清空 `statusMessage`**。
4. 若未命中任何记录，则新建一条默认启用且状态为 `"active"` 的记录。

#### 请求体字段

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `name` | `string` | 是 | 变量名，需以字母或 `_` 开头，最多 128 字符（`^[A-Za-z_][A-Za-z0-9_.-]{0,127}$`）。 |
| `value` | `string` | 是 | 变量值，上限 64 KB（65,536 字符）。 |
| `id` | `string` | 否 | 指定已有记录 ID，命中时直接更新该记录。 |
| `remark` | `string` | 否 | 账号备注，与 `name` 共同用于幂等匹配（默认 `""`）。 |
| `tags` | `string[]` | 否 | 标签列表（自动去重，最多 16 个，单个上限 48 字符）。 |
| `enabled` | `boolean` | 否 | 新建时默认为 `true`；更新时省略则保持原状态不变。 |

#### 请求示例

```bash
curl -X PUT "$PILOT_URL/api/open/env/upsert" \
  -H "Authorization: Bearer $PILOT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "SHOP_COOKIE",
    "remark": "账号 A",
    "value": "session=fresh_token_value",
    "tags": ["shop"]
  }'
```

#### 响应示例

新建记录返回 `201 Created`，更新已有记录返回 `200 OK`。响应中的 `value` 始终保持脱敏，不会回显明文。

```json
{
  "created": false,
  "item": {
    "id": "env_a1b2c3d4e5f6",
    "name": "SHOP_COOKIE",
    "value": "ses••••••lue",
    "masked": true,
    "remark": "账号 A",
    "tags": ["shop"],
    "enabled": true,
    "sortOrder": 0,
    "status": "active",
    "statusMessage": "",
    "createdAt": 1734400000000,
    "updatedAt": 1734403600000
  }
}
```

::: info 审计记录
每次调用均会写入只追加审计日志（动作 `env.open_upsert`），记录变量名、备注及新建/更新结果，不会落盘明文凭据。
:::

---

### 2. 触发脚本运行

`POST /api/open/runs/trigger`

异步触发已安装脚本在无设备池（`headless`）或指定真机（`device`）上运行。

#### 请求体字段

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `scriptId` | `string` | 是 | 已安装的脚本 ID（如 `acme.daily-checkin`）。 |
| `targetKind` | `"headless" \| "device"` | 否 | 目标类型。省略时自动推断：未传 `targetId` 或 `targetId` 以 `headless:` 开头时为 `"headless"`，否则为 `"device"`。 |
| `targetId` | `string` | 条件必填 | `targetKind` 为 `"device"` 时必填（设备 ID，最多 128 字符）；`headless` 模式下默认 `"headless:default"`。 |
| `entryId` | `string` | 否 | 多入口脚本包的子入口 ID。 |
| `params` | `object` | 否 | 传给脚本 `ctx.params` 的纯 JSON 对象。 |
| `dryRun` | `boolean` | 否 | 是否以演练模式运行（默认 `false`）。 |
| `busyPolicy` | `"queue" \| "reject"` | 否 | 目标正忙时的策略（默认 `"queue"` 排队；`"reject"` 直接拒绝）。 |
| `recovery` | `object` | 否 | 跨模态自动恢复配置（仅 `headless` 运行生效，详见下表）。 |

#### 可选 `recovery` 配置（仅 `headless` 生效）

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `boolean` | 否 | 脚本返回 `{ status: "blocked" }` 时是否触发真机自动恢复（默认 `false`）。 |
| `recoveryStep` | `string` | `enabled` 为 `true` 时必填 | 恢复脚本目标，格式为 `script:<scriptId>` 或 `script:<scriptId>:<entryId>`。 |
| `deviceId` | `string` | 否 | 指定执行恢复脚本的真机设备 ID（最多 128 字符）。 |
| `retryAfterRecovery` | `boolean` | 否 | 真机恢复成功后是否自动重试当前无设备脚本。 |
| `maxAttempts` | `integer` | 否 | 最大恢复重试次数（`1`–`3` 之间的整数）。 |

#### 请求示例

```bash
curl -X POST "$PILOT_URL/api/open/runs/trigger" \
  -H "Authorization: Bearer $PILOT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "targetKind": "headless",
    "scriptId": "acme.daily-checkin",
    "params": { "notify": true },
    "busyPolicy": "queue"
  }'
```

#### 响应示例（`202 Accepted`）

```json
{
  "item": {
    "runId": "script-1734403600000-a1b2c3",
    "targetKind": "headless",
    "targetId": "headless:default",
    "runKind": "script",
    "label": "Daily Check-in",
    "dryRun": false,
    "status": "running",
    "startedAt": 1734403600000,
    "scriptId": "acme.daily-checkin"
  }
}
```

::: tip 自动多账号扇出
若 `headless` 脚本在 `manifest.json` 中声明了 `accountEnv`，通过 `/api/open/runs/trigger` 触发时会自动按该环境变量下的全部启用且正常（`active`）账号并发隔离执行；当存在多个账号时，返回的 `item` 中会附带 `batchId` 与 `batchSize`。
:::

## 常见错误码

| HTTP 状态码 | 常见原因 |
| --- | --- |
| `400 Bad Request` | 缺少必填字段、变量名格式不合法、`value` 超过 64 KB 或 `recovery` 配置无效。 |
| `401 Unauthorized` | 缺少 Bearer Token、令牌无效或已被吊销。 |
| `404 Not Found` | 指定的 `scriptId`、`entryId` 或 `targetId` 不存在。 |
| `409 Conflict` | 目标设备或池正忙，且 `busyPolicy` 指定为 `"reject"`。 |

## OpenAPI、Webhook 与 MCP 怎么选

| 接入方式 | 适用场景 | 鉴权方式 | 同步等待返回结果 |
| --- | --- | --- | --- |
| **OpenAPI**（`/api/open/*`） | 自建服务、CI、油猴/浏览器脚本批量刷新环境变量，或按需触发任意脚本 | Bearer Token | 否（立即返回 `202`） |
| **[Webhook 外部触发](/zh/guide/webhooks)** | 对接 Home Assistant、iOS 快捷指令、n8n、Dify、机器人等，需要从第三方 Payload 提取参数 | 单条 Webhook 独立密钥 URL | 支持（最长 `120s`，可选 `standard` / `output` / `template`） |
| **[MCP 接入](/zh/guide/mcp)** | 让 AI 编程助手或对话 Agent 交互式查看设备、调试并执行脚本 | Bearer Token（HTTP）或本地 stdio | 由 MCP 工具自动处理 |
