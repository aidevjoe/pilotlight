# Apple Vision OCR 服务（macOS）

[English](README.md) | **简体中文**

将 macOS 内置的 **Apple Vision** 文字识别 API 封装为本地 HTTP 服务，供 Mac 上的 Pilotlight 使用。识别全程离线运行，无需账号或任何第三方依赖。

本服务编译为**单个 Swift 可执行文件**：基于 `Network.framework` 监听 TCP，HTTP 解析与 Vision 识别均在进程内完成，不产生临时文件或子进程。

## 平台支持

| 平台 | 是否支持 | 说明 |
| --- | --- | --- |
| macOS 10.15+ | 支持 | 需要 `swiftc`（首次运行 `xcode-select --install`） |
| Windows / Linux | 不支持 | 依赖 Apple `Vision.framework` 与 `Network.framework` |
| Docker / Linux 容器 | 不支持 | 如需使用，可在 macOS 宿主机运行并通过局域网访问 |

Android（`android-agent.apk`）与 iOS（Swipt）的端侧 OCR 均不依赖本服务。本服务仅用于在 Mac 上提供 HTTP OCR API。

## 启动方式

```bash
# 编译并启动（默认监听 127.0.0.1:8766）
npm run ocr:vision

# 仅编译
npm run ocr:vision:build

# 使用自定义参数直接运行编译产物
services/vision-ocr/vision_ocr_server --host 127.0.0.1 --port 8766 --max-body-mb 8
```

源码未变更时会自动跳过重新编译；端口冲突时会立即报错退出而非静默忽略。

健康检查：

```bash
curl -s http://127.0.0.1:8766/healthz
# {"ok":true,"backend":"macos-vision","via":"swift","mode":"http"}
```

## 在 Pilotlight 中启用

进入 **设置 → 文字识别（OCR）**，将默认后端（或单独为 Android/iOS）切换为 **OCR API 服务**：

1. 服务商/协议选择 **nodes 协议**。
2. 地址填写 `http://127.0.0.1:8766/ocr`（若控制面运行在其他主机，则填写 Mac 的局域网地址）。
3. 点击 **测试连接** 确认返回识别文字与坐标框，随后保存。

## API 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/ocr` | 接收原始 JPEG/PNG 字节流（≤ 8 MiB），返回 `{"nodes":[{text,bounds,score}]}` |
| `GET` | `/healthz` | 健康检查，返回 `{"ok":true,"backend":"macos-vision","via":"swift","mode":"http"}` |

`bounds` 为像素坐标 `[left, top, right, bottom]`，由 Vision 归一化坐标系换算而来（自动处理 90°/270° EXIF 方向）。`score` 为 `topCandidates(1)` 的置信度（`0–1`）。

错误响应格式为 `{"ok":false,"error":"..."}`，状态码包括 `400`（请求格式错误或为空）、`404`（未知路径）、`413`（请求体超过 `--max-body-mb`）、`431`（请求头超过 16 KiB）或 `500`（图片解码或 Vision 识别失败）。

## 实现细节

- **HTTP**：基于 `NWListener` 的极简 HTTP/1.1 实现（`Connection: close`，无 keep-alive/chunked 管线），按 64 KiB 分块读取至 `Content-Length`。
- **监听绑定**：通过 `parameters.requiredLocalEndpoint` 默认绑定 `127.0.0.1`。
- **文字识别**：使用 `VNImageRequestHandler(data:orientation:options:)`，开启 `accurate`、`languageCorrection` 以及 `zh-Hans`/`en-US`。
- **并发控制**：在专用工作队列上限制最多 4 个并发识别任务，避免阻塞 IO 并控制内存占用。

## 安全提示

本服务默认无鉴权且仅绑定本机回环地址。若通过 `--host 0.0.0.0` 开放局域网访问，请在网络层（防火墙或带鉴权的反向代理）做好访问控制，切勿直接暴露至不可信网络。
