# OCR 文字识别配置指南

[English](ocr-setup.md) | **简体中文**

Pilotlight 支持为 **Android** 与 **iOS** 分别独立配置 OCR 后端，可在 **设置 → 文字识别（OCR）** 中自由切换 **端侧 OCR** 与 **HTTP OCR API 服务**。

## 1. 后端方案对比

| 平台 | 端侧 OCR（默认推荐） | HTTP OCR API |
| --- | --- | --- |
| **Android** | 端侧常驻助手 `android-agent.apk`（`io.pilotlight.agent`，内置 **ONNX Runtime Android + PP-OCRv6 tiny** 离线 OCR 与无线 ADB 自启；零 Google ML Kit / GMS 依赖） | 任意自建或开源 HTTP OCR 服务（含 macOS Apple Vision OCR） |
| **iOS** | Swipt 端侧原生 Apple Vision（`img.recognizeText`） | 任意自建或开源 HTTP OCR 服务 |

## 2. Android 端侧助手与离线 OCR（PP-OCRv6 tiny）

`assets/android-agent.apk`（包名 `io.pilotlight.agent`）是 Pilotlight 的 Android 端侧助手，提供纯离线 OCR 与无线 ADB 辅助能力：

- **推理引擎**：`com.microsoft.onnxruntime:onnxruntime-android:1.21.1`（MIT）
- **识别模型**：PaddleOCR `PP-OCRv6 tiny`（Apache-2.0），针对移动端中英文 UI 文本与数字做了低延迟优化
- **零外部依赖**：不依赖 Google Play Services 或 ML Kit

### 获取方式

1. **自动下载（推荐）**：在仓库根目录运行 `npm run assets:fetch`，自动下载并 SHA-256 校验 `assets/android-agent.apk`。
2. **源码编译**：源码位于 `services/android-agent/`。安装 Android SDK 与 JDK 17 后执行：

```bash
cd services/android-agent
./gradlew assembleRelease
```

将生成的 APK 复制到 `assets/android-agent.apk`（或在根目录运行 `npm run agent:build`，会自动编译并更新 `assets/manifest.json` 中的 `size` 与 `sha256`）。

## 3. 本机 macOS Apple Vision OCR（开箱即用）

在 macOS 10.15+ 上，可直接运行内置的单文件 Swift Apple Vision OCR 服务，无需账号或第三方模型：

```bash
# 首次运行自动编译 Swift 二进制，默认监听 localhost:8766
npm run ocr:vision

# 健康检查
curl -s http://localhost:8766/healthz
```

随后进入 **设置 → 文字识别（OCR）**：

1. 将目标平台的 OCR 后端切换为 **OCR API 服务**。
2. 协议/服务商选择 **nodes 协议**。
3. 地址填写 `http://localhost:8766/ocr`，点击 **测试连接** 确认返回坐标框后保存。

> 注意：该服务依赖 macOS `Vision.framework`，默认仅绑定本机回环地址且无鉴权，不支持 Linux / Docker / Windows。详见 [`services/vision-ocr/README.zh-CN.md`](../services/vision-ocr/README.zh-CN.md)。

## 4. 自建与开源 HTTP OCR API

如需在 Linux 服务器、NAS 或 GPU 节点上集中提供 OCR 服务，可将后端切换为 **OCR API 服务**。接口只需支持 `POST <url>` 接收原始 JPEG 字节流（`Content-Type: image/jpeg`）并返回 JSON。

Pilotlight 适配器会自动兼容以下常见响应格式，无需改动服务端：

| 来源 / 协议 | 自动识别的响应结构 |
| --- | --- |
| **Pilotlight nodes 协议** | `{ nodes: [{ text, bounds: [l, t, r, b], score }] }` |
| **PaddleOCR Hub Serving** | `{ results: [[{ text, confidence, text_region }]] }` |
| **PaddleX / PP-Structure** | `{ result: { rec_texts, rec_scores, rec_polys } }` |
| **RapidOCR** | `{ result: [[box, "text", 0.98]] }` |
| **Umi-OCR** | `{ code: 100, data: [{ text, box, score }] }` |
| **EasyOCR** | `{ result: [{ text, confidence, bbox }] }` |
| **通用列表格式** | `{ nodes \| lines \| items \| words_result: [{ text, bounds \| bbox \| location, score }] }` |

### 坐标归一化与优雅降级

- **自动归一化**：自动转换 `[l, t, r, b]`、`[x, y, w, h]`、四点多边形及 `{ left, top, width, height }`；将 `0–1` 归一化坐标换算为像素坐标，并将 `0–100` 置信度统一换算为 `0–1`。
- **无坐标降级（`NO_COORDINATES`）**：若接口仅返回纯文本而无坐标框，识别结果会进入 `unpositionedText`，`nodes` 为空并附带 `NO_COORDINATES` 警告。脚本仍可断言文字存在，但无法按 OCR 坐标点击。
- **免真机测试**：点击 **测试连接** 会直接发送内置样例图（`apps/web/public/ocr-sample.png`）到目标接口，立即反馈识别文字与坐标完整度。
- **凭证安全**：`API Key`、`AppCode` 与 `Secret Key` 均为只写存储（`GET /api/config` 仅返回 `hasApiKey` 等布尔标记）；自定义请求头支持以 JSON 编辑。
