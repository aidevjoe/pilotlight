# AI 与 MCP 接入

Pilotlight 原生提供 **Model Context Protocol (MCP)** JSON-RPC 2.0 能力，可让 Antigravity、Cursor、Claude、Codex 等 AI 客户端直接看手机多模态截图、读取界面节点、发送手势、编写与调试脚本、查看失败快照并管理定时调度。

## 接入方式

- **Streamable HTTP（推荐，支持 Docker / NAS / 云端直连）**：
  - 端点：`POST http://<host>:8765/api/mcp`
  - 鉴权：在 **设置 → 安全** 生成 API 令牌，请求头携带 `Authorization: Bearer <token>`（该页面底部已提供一键复制的客户端配置 JSON）。
- **本地 stdio 桥接**：
  - 仅支持 stdio 的本地 MCP 客户端可运行 `pilot mcp --url http://127.0.0.1:8765 --token <token>`（或配置 `PILOT_SERVER_URL` 与 `PILOT_API_TOKEN`）。

## 内置工具（39 项）与资源

Pilotlight 暴露 39 个 `pilot_*` MCP 工具以及 `pilotlight://sdk/types` MCP 资源：

- **状态与设备操控**：`pilot_status`、`pilot_list_devices`、`pilot_inspect_device`（支持 `minScore`、归一化区域 `region`、同帧多模态 `includeScreenshot` 与原始 `includeHierarchy`）、`pilot_screenshot_device`、`pilot_get_foreground`、`pilot_device_gesture`（支持 `tap`/`long_click`/`double_click`/`swipe`/`back`/`home`/`press_key`/`input_text`/`wake`）、`pilot_open_app`（支持 `start`/`stop`/`restart`）、`pilot_open_url`、`pilot_device_diagnose`（统一 ADB/Swipt 与 OCR 健康探测，支持 `reconnect`/`ensureOcr`/`forceRestartOcr` 一键自愈）、`pilot_match_template`（支持实时设备帧及运行产物/失败快照/base64 离线模板匹配调参）。
- **脚本与资产管理**：`pilot_list_scripts`（默认省略 `sourceCode` 保持轻量，可按需开启 `includeSource`）、`pilot_get_script`（支持 `includeSource` / `paths` 过滤，并返回 `versions`、`filePaths` 与 `assets` 清单）、`pilot_get_script_asset`、`pilot_put_script_asset`、`pilot_save_script`、`pilot_install_zip`（整包安装/升级含多文件源码与二进制资产的脚本 ZIP，支持 `expectedSha256` 与 `activate`）、`pilot_import_http_script`（只读将 HAR / cURL 转为 `defineHeadlessScript` 草稿，自动将已识别的请求头凭据剥离为 `ctx.env` 引用且不落盘、不返回其明文，并对查询参数/请求体中疑似敏感字段给出复核告警）、`pilot_script_store`（查看/清理脚本私有 KV 存储，自动解包 TTL 并支持按账号命名空间隔离）、`pilot_toggle_script`、`pilot_rollback_script`、`pilot_delete_script`、`pilot_get_sdk_docs`。
- **执行、调试与历史排查**：`pilot_eval_snippet`（支持 `dryRun` 与产物多模态/文本回传）、`pilot_run_script`（支持 `dryRun`、`busyPolicy` 与同步等待 `waitSec`）、`pilot_list_runs`、`pilot_get_run`（含结构化 `output`、`artifacts` 附件列表及 `levels`/`kinds`/`grep`/`frameRange`/游标日志过滤）、`pilot_get_run_artifact`、`pilot_get_run_frame`、`pilot_get_run_health`、`pilot_retry_failed_batch`、`pilot_cancel_run`、`pilot_get_failure_snapshot`。
- **人工介入、定时计划与环境变量**：`pilot_list_interventions`、`pilot_resolve_intervention`、`pilot_list_schedules`、`pilot_save_schedule`、`pilot_delete_schedule`、`pilot_list_env_vars`、`pilot_upsert_env_var`（返回值严格脱敏，覆盖已有变量值需显式传入 `overwriteValue: true`）。
