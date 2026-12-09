# Apple Vision OCR 服务（macOS）

把 macOS 自带的 **Apple Vision** 文本识别能力包装成一个 HTTP 服务，作为 Pilotlight 在
Mac 上默认可用的 OCR 后端。识别完全在本机完成，不联网、不需要账号、没有第三方依赖。

整个服务是**单个 Swift 可执行文件**：TCP 监听用 `Network.framework`，HTTP 解析与 Vision
识别都在同一进程内完成，不落临时文件、不起子进程。

## 适用平台

| 平台 | 是否可用 | 说明 |
| --- | --- | --- |
| macOS 10.15+ | ✅ | 需要 `swiftc`（`xcode-select --install` 一次即可） |
| Windows / Linux | ❌ | 依赖 `Vision.framework` 与 `Network.framework`，无法运行 |
| Docker / Linux 容器 | ❌ | 容器内没有 Vision 框架，请在宿主机 Mac 上运行并通过局域网地址访问 |

Android / iOS 设备端的 OCR 不依赖本服务：Android 走设备内 OCR Service，iOS 走 Swipt 设备侧识别。
本服务只用于「控制面所在机器」或「局域网内某台 Mac」提供 OCR API。

## 启动

```bash
# 编译并启动（默认 127.0.0.1:8766）
npm run ocr:vision

# 只编译，不启动
npm run ocr:vision:build

# 直接运行已编译的二进制，可改地址/端口/请求体上限
services/vision-ocr/vision_ocr_server --host 127.0.0.1 --port 8766 --max-body-mb 8
```

源码未改动时会跳过编译，重复启动很快。端口被占用会直接报错退出，不会静默假启动：

```
端口 8799 已被占用：先停掉占用它的进程，或用 --port 换一个端口
```

自检：

```bash
curl -s http://127.0.0.1:8766/healthz
# {"ok":true,"backend":"macos-vision","via":"swift","mode":"http"}
```

## 在 Pilotlight 中启用

设置页 →「文字识别 (OCR)」→ 把「默认后端」（或 Android / iOS 任一平台）切成 **OCR API 服务**，
在展开的「OCR API 接入」里：

1. 服务类型选 **nodes 协议（Apple Vision 等）**；
2. 服务地址填 `http://127.0.0.1:8766/ocr`（控制面跑在别的机器上时改成该 Mac 的局域网地址）；
3. 点「测试连接」：应显示「返回 N 条带坐标文本」，并给出前 5 条样例与坐标。

服务地址为空时保存会被拒绝（`ocr.api.url 不能为空`），这是有意为之。

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/ocr` | 请求体为 JPEG/PNG 原始字节（≤ 8 MiB），返回 `{"nodes":[{text,bounds,score}]}` |
| `GET` | `/healthz` | 健康检查，返回 `{"ok":true,"backend":"macos-vision","via":"swift","mode":"http"}` |

`bounds` 为截图像素坐标 `[left, top, right, bottom]`，已由 Vision 归一化坐标换算；
带 EXIF 旋转（90°/270°）的图会按旋转后的宽高换算。
`score` 为 `topCandidates(1)` 的置信度（0–1）。

错误响应统一为 `{"ok":false,"error":"..."}`，状态码：

| 状态 | 场景 |
| --- | --- |
| 400 | 请求行非法 / `Content-Length` 非法 / 请求不完整 / 空请求体 |
| 404 | 路径不存在 |
| 413 | 请求体超过 `--max-body-mb` |
| 431 | 请求头超过 16 KiB |
| 500 | 图片无法解码或 Vision 识别失败 |

## 实现说明

- **HTTP**：`NWListener` + 手写最小 HTTP/1.1，只支持「一次请求一次响应 + `Connection: close`」。
  不做 keep-alive、不支持 chunked，因此没有流水线状态机那类坑；请求体按 64 KiB 分片累积到
  `Content-Length` 满为止。
- **绑定**：用 `parameters.requiredLocalEndpoint` 限定监听地址，默认只听 `127.0.0.1`，
  不会顺手暴露到 `0.0.0.0`。
- **识别**：`VNImageRequestHandler(data:orientation:options:)` 直接吃请求体字节，
  参数为 `accurate + languageCorrection + zh-Hans/en-US`。
- **并发**：识别在独立工作队列执行，信号量限制 4 路并发，避免多张大图同时解码把内存顶上去；
  连接读写始终在 IO 队列，不会被识别阻塞。
- **响应**：`send(isComplete: true)` 的 completion 里才 `cancel()`，否则未 flush 的字节会被丢掉。

## 安全

服务没有鉴权，默认只绑回环。需要局域网访问时显式传 `--host 0.0.0.0`，并自行在网络层限制来源
（防火墙 / 反向代理加鉴权），不要直接暴露到不可信网络。
