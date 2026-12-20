# `@pilot/script-runner`

[English](README.md) | **简体中文**

Pilotlight 用户脚本的安全打包、安装、能力门禁与 L2/L3 沙箱执行运行时。

## 架构流程

```
[脚本 ZIP 包]
   │
   ▼  zip.ts（基于 node:zlib 的零依赖解析器：防 Zip-Slip、禁符号链接、<=100 文件、<=10MB）
[ScriptInstaller] ──► esbuild 单文件 ESM 打包 + SHA-256 + 多版本/回滚追踪
   │
   ▼  L2SubprocessDriver（child_process.fork + Node 24 --permission；支持真机与无设备模式）
[worker.ts (ctx.crypto)] ──IPC──► [CapabilityGateway] ──► [DeviceHandle / Env(脱敏) / Http(CookieJar+SSRF) / Store / Notify]
```

## 核心设计决策

1. **零依赖 ZIP 解析器（`node:zlib`）**：
   `src/zip.ts` 不引入第三方 ZIP 库，而是直接使用 Node 内置的 `node:zlib`（带 `maxOutputLength` 限制的 `inflateRawSync`）解析 Central Directory 与 Local File Headers，从源头减少供应链风险并强制保障安全不变量：
   - 拒绝 `..`、反斜杠、绝对路径、盘符以及重复条目。
   - 拒绝 Unix 符号链接属性（`0o120000`），并通过 `lstatSync` 防止宿主机符号链接逃逸。
   - 限制文件数（`<= 100`）与解压后体积（`<= 10 MiB`），防范压缩炸弹。
   - 强制校验 CRC32 与解压后字节数。

2. **Node 24 `--permission` L2 沙箱（`L2SubprocessDriver`）**：
   - 使用 `--permission`、`--allow-fs-read=<worker>`、`--allow-fs-read=<scriptDir>` 和 `--max-old-space-size=128` 启动 `dist/worker.js` 子进程。
   - 禁止文件系统写入、`child_process`、`worker_threads`、原生插件、WASI 与调试器。
   - 在传入 `--allow-fs-read` 前先执行 `fs.realpathSync`，确保 macOS `/var` -> `/private/var` 等符号链接临时目录在不放宽权限的前提下正常工作。
   - 剥离宿主机环境变量，并在超时或取消时以 `SIGKILL` 强制终止子进程。

3. **能力门禁（`CapabilityGateway`）与无设备执行**：
   - 每次 IPC 调用均对照 `manifest.permissions` 校验（`device.*`、`ocr.read`、`kv.rw`、`env.read`、`env.status`、`notify.send`、`http.outbound`），禁用未受控的 `globalThis.fetch`，并在 Worker 本地免权限提供 `ctx.crypto`。
   - 支持 **无设备（Headless）** 模式（`targetKind: "headless"`）：无需绑定 `DeviceHandle`，若脚本调用 `ctx.device.*` 或 `ctx.screen.*` 会立即抛出 `UNSUPPORTED_IN_HEADLESS`，同时完整提供 `ctx.http`（含内存 `CookieJar` 会话、重试、DNS 固定与 SSRF 防护）、`ctx.env`（自动日志/元数据脱敏）、`ctx.store` 与 `ctx.notify`。
   - 执行速率限制与 `AbortSignal` 检查。
   - 真机模式桥接至 `DeviceHandle`（测试内置 `FakeDeviceHandle`，服务端接入真实设备桥接）。

4. **L3 隔离占位接口（`L3ContainerDriver`）**：
   - 定义了 `IsolationDriver` 与 `L3ContainerConfig`，为后续面向不可信公开市场脚本的 gVisor / Kata / 无根 OCI 容器隔离预留扩展点。

## 内置模板

- `hello-device`：读取设备信息、前台应用与控件树/OCR 节点。
- `ocr-find-and-tap`：可选启动目标应用、自动关闭常见弹窗、等待 OCR 文本出现并点击中心点。
- `feed-browse-loop`：演示随机滑动距离、拟人停顿、中止信号检查与循环中弹窗处理。
- `device-vision-patrol`：优先走控件树/OCR 查找，未命中时探测并回退至 `ctx.ai.locate` 视觉定位，同时保存截图附件并支持安全模拟运行。
- `device-form-human-handoff`：演示输入框定位、文本输入与回车提交、`ctx.screen.waitAny` 多分支等待，以及遇到验证弹窗时调用 `ctx.waitForHuman` 暂停交由人工接管。
- `headless-protocol-starter`：协议脚本起步模板，演示多账号 `ctx.env.list` / `markStatus`、`ctx.crypto` 签名、`ctx.http.createSession` 以及凭据过期时可选触发关联恢复脚本。
- `headless-health-monitor`：定时探测 HTTP 接口可用性、关键字与响应摘要变更，结合 KV 实现告警去重与动态冷却。
- `headless-ai-feed-digest`：拉取 RSS/Atom/JSON 订阅源（留空使用内置示例），通过 KV 去重、调用 `ctx.ai.ask` 结构化摘要（未配 AI 自动降级）、保存 Markdown 附件并推送日报。
- `headless-ssh-ops-approval`：通过 `ctx.ssh.exec` 巡检托管主机（留空模拟巡检），超阈值后发起带动态表单的异步审批 `ctx.interact.requestApproval`，并在 `onApproval` 回调中完成闭环处理。
- `headless-multi-entry-suite`：多文件多入口套件脚手架，通过 `manifest.entries[]` 暴露 `dailySync` 与 `statusPatrol` 两个独立子任务，共享 `utils.ts` 工具模块、结构化步骤日志与私有 KV。
