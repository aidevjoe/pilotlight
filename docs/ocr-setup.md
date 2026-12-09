# OCR 文字识别配置指南

Pilotlight 支持为 **Android** 与 **iOS** 分别配置 OCR 后端，可在 **端侧识别** 与 **HTTP OCR API** 之间自由切换（配置入口：**「设置 → 文字识别 (OCR)」**）。

## 1. 后端方案对比

| 平台 | 端侧识别（默认推荐） | HTTP OCR API |
| --- | --- | --- |
| **Android** | 设备内常驻助手 `android-agent.apk`（`io.pilotlight.agent`，内置 **ONNX Runtime Android + PP-OCRv6 tiny** 离线 OCR 与无线 ADB 自动开启，零 Google ML Kit / GMS 依赖） | 任意自建或开源 HTTP OCR 服务（含 macOS Apple Vision OCR） |
| **iOS** | Swipt 设备侧原生 Apple Vision（`img.recognizeText`） | 任意自建或开源 HTTP OCR 服务 |

## 2. Android 端侧助手与离线 OCR（PP-OCRv6 tiny）

`assets/android-agent.apk`（包名 `io.pilotlight.agent`）是 Pilotlight 的 Android 设备端常驻助手，提供离线 OCR 识别与无线 ADB 自动开启等能力：

- **推理引擎**：`com.microsoft.onnxruntime:onnxruntime-android:1.21.1`（MIT）
- **识别模型**：PaddleOCR `PP-OCRv6 tiny`（Apache-2.0），针对移动端中英文界面与数字识别做了体积与延迟优化
- **零外部依赖**：不依赖 Google Play Services / ML Kit，国内无 GMS 机型开箱即用

### 获取方式

1. **自动拉取（推荐）**：在项目根目录执行 `npm run assets:fetch`，会自动下载并通过 SHA-256 校验 `assets/android-agent.apk`。
2. **自行从源码编译**：源码位于 `services/android-agent/`，安装 Android SDK 与 JDK 17 后执行：

```bash
cd services/android-agent
./gradlew assembleRelease
```

编译产物复制为 `assets/android-agent.apk` 即可使用（若替换自定义版本，请同步更新 `assets/manifest.json` 中的 `size` 与 `sha256`）。

## 3. macOS 本机 Apple Vision OCR（开箱可用）

如果你在 macOS 10.15+ 上运行 Pilotlight，可以直接启用内置的 Swift Apple Vision OCR 服务，无需账号与第三方模型：

```bash
# 首次运行自动编译 Swift 可执行文件并监听 localhost:8766
npm run ocr:vision

# 健康检查
curl -s http://localhost:8766/healthz
```

随后在控制台 **「设置 → 文字识别 (OCR)」** 中：

1. 将对应平台的 OCR 后端切换为 **「OCR API 服务」**。
2. 服务类型选择 **「nodes 协议」**。
3. 服务地址填写 `http://localhost:8766/ocr`，点击 **「测试连接」** 验证坐标返回正常后保存。

> 注意：该服务依赖 macOS `Vision.framework`，仅监听回环地址、无鉴权，不适用于 Linux / Docker / Windows 环境。详见 [`services/vision-ocr/README.md`](../services/vision-ocr/README.md)。

## 4. 自建与开源 HTTP OCR API

若需在 Linux 服务器、NAS 或 GPU 节点集中部署 OCR，可将后端切换为 **「OCR API 服务」**。服务只需实现 `POST <url>`，接收图片原始字节（`Content-Type: image/jpeg`）并返回 JSON。

Pilotlight 适配层自动兼容以下常见协议格式，无需修改服务端代码：

| 来源 / 协议 | 自动识别的响应结构 |
| --- | --- |
| **本项目 nodes 协议** | `{ nodes: [{ text, bounds: [l, t, r, b], score }] }` |
| **PaddleOCR Hub Serving** | `{ results: [[{ text, confidence, text_region }]] }` |
| **PaddleX / PP-Structure** | `{ result: { rec_texts, rec_scores, rec_polys } }` |
| **RapidOCR** | `{ result: [[box, "text", 0.98]] }` |
| **Umi-OCR** | `{ code: 100, data: [{ text, box, score }] }` |
| **EasyOCR** | `{ result: [{ text, confidence, bbox }] }` |
| **通用结构** | `{ nodes \| lines \| items \| words_result: [{ text, bounds \| bbox \| location, score }] }` |

### 坐标兼容与降级行为

- **坐标自动归一**：支持 `[l, t, r, b]`、`[x, y, w, h]`、四点多边形及 `{ left, top, width, height }` 自动互转；0–1 归一化坐标会自动按截图分辨率还原；置信度 0–100 自动归一为 0–1。
- **无坐标降级（`NO_COORDINATES`）**：当接口仅返回纯文本而不带坐标框时，识别结果会进入 `unpositionedText`，`nodes` 为空，并附带 `NO_COORDINATES` 告警。脚本可做文案断言，但无法基于 OCR 坐标点击。
- **免设备测试**：设置页的 **「测试连接」** 会使用内置测试样图（`apps/web/public/ocr-sample.png`）真实请求你填写的接口，立即反馈识别文本与坐标是否完整。
- **凭据安全**：`API Key` / `AppCode` / `Secret Key` 只写不回显，`GET /api/config` 仅返回 `hasApiKey` 等布尔标记；自定义请求头可直接以 JSON 编辑。
