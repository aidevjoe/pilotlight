# 脚本市场安全架构

[English](SECURITY.md) | **简体中文**

本文档定义了 `@pilot/script-market` 与 `@pilot/script-runner` 的威胁模型、权限审计门禁（类 Tampermonkey 的 SHA-256 校验与显式能力授权）以及沙箱隔离架构（`L2` / 未来 `L3`）。

## 1. 威胁模型

社区脚本运行在连接了真机、本地 KV 存储与宿主机凭证的环境中。主要威胁与缓解措施如下：

| 威胁向量 | 缓解措施 |
| --- | --- |
| **包篡改 / 损坏** | 下载时强制执行 `sha256` 摘要校验（`verify.ts`），远程源强制 HTTPS 传输。 |
| **Zip-Slip / 符号链接攻击** | 严格的 Central Directory 解析器（`zip.ts`）：拒绝 `..`、绝对路径、反斜杠、符号链接与加密条目，并通过 `realpathSync` / `lstatSync` 防止路径逃逸。 |
| **压缩炸弹 / DoS** | 硬性限制条目数（`<= 100`）、声明及实际解压字节数（通过 `zlib.inflateRawSync({ maxOutputLength })` 限制 `<= 10 MiB`）与 CRC32 校验。 |
| **宿主机文件系统 / 凭证窃取** | L2 Node `--permission` 将 `--allow-fs-read` 严格限定在 `worker.js` 与脚本自身安装目录；剥离宿主机环境变量并禁用文件写入。 |
| **任意命令执行** | `--permission` 禁用 `node:child_process`、`node:worker_threads`、原生插件与 WASI；`ctx.device.shell()` 需在 `manifest.json` 中显式声明 `device.shell`。 |
| **越权调用 / 滥用** | `CapabilityGateway` 逐次对照 `manifest.permissions` 校验每个 IPC 方法，检查 `AbortSignal` 并实施每秒与总调用次数限流。 |
| **CPU / 内存耗尽** | `--max-old-space-size=128` 限制 V8 堆内存；超时或触发 `AbortSignal` 时以 `SIGKILL` 强制中止。 |
| **高风险权限** | 申请敏感能力（`device.shell`、`http.outbound`）的脚本包会被标记为 `high` 风险，未经用户显式确认（`confirmUnsafe: true`）禁止安装。 |

## 2. L2 / L3 沙箱架构

- **L2（`L2SubprocessDriver`，所有用户与市场脚本的默认模式）**：
  在隔离的 Node 24 子进程中运行打包后的 ESM 脚本，启用 `--permission`、受限只读文件系统、剥离环境变量、128 MB 堆上限、禁用 `globalThis.fetch` 并由网关代理 `ctx.http.fetch()`、`SIGKILL` 超时/中止强杀以及基于 IPC 的 `CapabilityGateway`。
- **L3（`L3ContainerDriver`，面向公开多租户隔离目标）**：
  在基于 **gVisor** 或 **Kata Containers** 的无根 OCI 容器中运行不可信第三方脚本，配合 `--network=none`（或出站白名单代理）、只读 rootfs、seccomp 配置与 cgroup CPU/内存限额。

## 3. 类 Tampermonkey 完整性与权限审计门禁

1. **SHA-256 摘要校验**：`MarketClient.install()` 拉取包字节流后始终与索引条目中的 `sha256` 比对（`SHA256_MISMATCH` 无条件失败）。
2. **能力风险分级**：`auditPermissions()` 将常规自动化权限（`device.read`、`device.input`、`ocr.read`、`kv.rw`、`notify.send`）与敏感权限（`device.shell`、`http.outbound`）分离审计。
3. **显式用户授权**：低风险包通过完整性校验后直接安装；申请敏感权限的包必须由用户显式确认（`confirmUnsafe: true`）后才允许安装。
