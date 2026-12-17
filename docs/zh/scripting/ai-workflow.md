# 用 AI 开发脚本

你不必手动扒控件树、猜坐标或从零手写样板代码——把 **Cursor**、**Claude**、**Codex** 或 **Antigravity** 接到 Pilotlight 内置的 **MCP Server** 后，AI 可以直接看手机实时截图、在线试跑代码片段、保存脚本、看失败快照自动修 Bug，一站式完成脚本开发与运维。

## 1. 1 分钟接入 AI 客户端

1. 在 Pilotlight 控制台打开 **设置 → 安全 → AI / MCP Server 接入**。
2. 新建一个 API 访问令牌，直接复制页面底部生成好的 **Streamable HTTP** 配置 JSON（`POST http://<host>:8765/api/mcp`）。
3. 粘贴到你的 AI 客户端 MCP 配置中（本地 stdio 桥接与 39 项完整工具清单见 [AI 与 MCP 接入](/zh/guide/mcp)）。

接通后，AI 会自动读取 `pilotlight://sdk/types` 与 `pilot_get_sdk_docs`，写出的 `@pilot/script-sdk` 代码与你当前宿主版本严格对齐，不会胡编不存在的 API。

## 2. 真机脚本闭环：看图 → 试跑 → 保存 → 自动修 Bug {#device-loop}

用 AI 写一个真机脚本通常只需 4 步自然语言对话：

1. **让 AI 直接看手机**：AI 调用 `pilot_list_devices` 和 `pilot_inspect_device`（开启 `includeScreenshot: true`），同时拿到多模态截图与精准的控件树/OCR 坐标。
2. **安全验证单步动作**：写完整脚本前，AI 先用 `pilot_eval_snippet`（配合 `dryRun: true`）或 `pilot_match_template` 验证按钮定位、归一化区域与图标模板是否准确。
3. **一键保存并试跑**：AI 调用 `pilot_save_script` 直接将 `manifest.json` 与 `index.ts` 写入 Pilotlight，再用 `pilot_run_script`（带 `waitSec`）同步看执行结果。
4. **看失败快照自愈**：运行出错时，让 AI 调用 `pilot_get_failure_snapshot`、`pilot_get_run` 和 `pilot_get_run_frame`——它能看到失败瞬间的画面和完整日志时间线，直接定位原因并打补丁。

### 可直接复制的真机 Prompt 模板

::: code-group

```text [从零写一个真机脚本]
连接我的 Pilotlight，列出在线设备并查看设备 <设备名> 的当前屏幕（附带截图）。
帮我写一个脚本：打开 <应用名>，找到“立即签到”按钮并点击，等待页面出现“已签到”。
先用 pilot_eval_snippet（dryRun 模式）验证元素定位，没问题后用 pilot_save_script 保存为 "me.daily-checkin"，再演练试跑一次确认。
```

```text [看失败快照自动修 Bug]
用 pilot_list_runs、pilot_get_run 和 pilot_get_failure_snapshot 查一下 "me.daily-checkin" 最近一次失败的运行记录。
结合失败时的屏幕帧和日志告诉我哪里出了问题，用 pilot_save_script 修复脚本后再试跑验证。
```

:::

## 3. 无设备（Headless）脚本闭环：抓包 cURL / HAR → 多账号脚本 {#headless-loop}

写 HTTP / 协议类脚本几乎不用手敲请求头和 Cookie：

1. 在浏览器开发者工具 → Network 中右键目标请求 → **复制为 cURL**（或导出 `.har` 文件）。
2. 把 cURL（或 `.har` 路径）发给 AI，让它调用 `pilot_import_http_script`——Pilotlight 会自动过滤静态资源与埋点噪音、把 Cookie 转成 `ctx.http.createSession`、按 `User-Agent` 推荐 TLS 指纹 `impersonate`，并把请求头凭据自动抽离为 `ctx.env` 引用。
3. 继续让 AI 补上 `"accountEnv"` 多账号、结构化产出 `ctx.run.setOutput(...)`、交互审批表单（`ctx.interact`）或通知，调用 `pilot_save_script` 保存并演练试跑。

### 可直接复制的无设备 Prompt 模板

```text
请用 pilot_import_http_script 把下面这条 cURL 转成 Pilotlight 无设备脚本草稿：
<在此粘贴 cURL>

然后帮我完善：
1. 在 manifest 中声明 accountEnv: "MY_APP_COOKIE"，支持自动多账号运行。
2. 接口返回 401 时调用 ctx.env.markCurrent("expired") 标记凭据过期。
3. 用 ctx.run.setOutput({ points }) 上报本次获得的积分。
4. 用 pilot_save_script 保存，并先执行一次 dryRun 试跑验证。
```

## 4. 日常排错与运维对话示例 {#ops-prompts}

除了写脚本，日常运维也可以直接用自然语言交给 AI：

- **一键体检手机**：*“对离线或异常的设备运行 `pilot_device_diagnose`，自动重连 ADB 并确保 OCR 服务正常。”*
- **配置定时计划**：*“用 `pilot_save_schedule` 给 `me.daily-checkin` 建一个每天 08:30–09:15 随机时间窗口的定时任务。”*
- **重跑失败账号**：*“用 `pilot_list_runs` 看昨晚的多账号批次记录，分析失败账号原因后用 `pilot_retry_failed_batch` 仅重跑失败项。”*
- **快速回滚版本**：*“用 `pilot_rollback_script` 把 `me.daily-checkin` 回滚到上一个正常版本。”*

## 5. 安全使用习惯

::: warning 避免把明文凭据写进源码或对话
- **不要把 Cookie、Token、密码或 SSH 私钥硬编码进脚本源码。** 账号凭据统一放进 **环境变量**（通过 `ctx.env.get` + `accountEnv`/`allowedEnv` 读取），服务器信息放进 **设置 → SSH 主机**（通过 `ctx.ssh.exec` 按配置名调用）。
- `pilot_upsert_env_var` 永远不会向 AI 回显明文值，`pilot_import_http_script` 也不会返回或落盘 HAR 响应体。
- 让 AI 首次测试新脚本时，建议先要求使用 `dryRun: true` 演练确认，再执行真实点击或写操作。
:::

- 继续阅读：[常见场景实战](/zh/scripting/recipes) · [SDK 接口参考](/zh/scripting/sdk-reference) · [AI 与 MCP 接入](/zh/guide/mcp)
