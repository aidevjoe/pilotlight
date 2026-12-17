# OCR 文字识别配置指南

Pilotlight 支持为 **Android** 与 **iOS** 分别独立配置 OCR 后端，可在 **设置 → 视觉识别** 中自由切换 **端侧 OCR** 与 **HTTP OCR API 服务**。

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

### 术语说明

控制台中的 **拉起 OCR** / **更新 OCR** 按钮管理的是 *Pilotlight 助手*（`io.pilotlight.agent`），也就是提供端侧 OCR 的同一个应用。当手机上的助手与 `assets/android-agent.apk` 的 SHA-256 不一致时，下次连接设备会自动重新安装。

### 支持的语言

内置 PP-OCRv6 tiny 模型可识别**中文、英文、数字、常见标点与带重音的拉丁字母**。日文假名、韩文谚文和西里尔字母在端侧**不受支持**，需要时请将对应平台切换为 **OCR 接口服务**（PaddleOCR、RapidOCR、Umi-OCR 等）。我们有意不再内置第二个端侧模型：它会增加内存占用、启动时间和冷启动延迟。

英文界面的使用建议：小字号（约 12 px 以下）文字可能出现拼写误差（例如 `Follow` → `Folow`）且置信度依然很高，不要只依赖置信度。脚本中建议使用模糊或关键词匹配（`textContains`、多种拼写变体、多语言关键词表），不要使用完全相等匹配。

### 超时、预热与自动更新

- **分级超时**：连接 2 秒 · 冷启动推理 10 秒（近 30 秒内没有成功识别）· 热状态推理 4 秒。连接成功后超时的请求**不会**重发（手机可能仍在处理）；仅连接类错误会重试，并触发助手自动重启。
- **预热**：助手启动时会用一张合成图跑完整的检测 + 识别流程，保证第一次真实请求不会很慢。
- **保温**：任务运行期间，空闲约 20 秒后 Pilotlight 会发送一张极小的心跳图；最后一次真实请求 5 分钟后自动停止心跳以省电。
- **电池**：每台手机都请把助手设为*无限制*电池（见 [快速开始](/zh/guide/getting-started#android-troubleshooting)）。

### 排错

| 现象 | 排查方向 |
| --- | --- |
| `On-device OCR service did not respond` | 点击**拉起 OCR**；然后执行 `adb logcat -s OcrInstrumentation OcrTcpServer OcrEngine` |
| 空闲后立刻 `response timed out` | 电池是否设为*无限制*？在 logcat 中查看 `[keepwarm]` 与 `det=…ms, rec=…ms` 日志 |
| 安装失败（`INSTALL_FAILED_*`） | 参考快速开始中的原因对照表；错误信息会指出需要开启的设置 |
| `APK not found` | 运行 `npm run assets:fetch`，或使用 `:latest` 镜像，或将 `PILOT_ASSETS_DIR` 指向包含 `android-agent.apk` 的目录 |
| 识别错误或缺字 | 尝试更高分辨率的截图区域；不支持的语言请改用 OCR 接口 |

## 3. 本机 macOS Apple Vision OCR（开箱即用）

在 macOS 10.15+ 上，可直接运行内置的单文件 Swift Apple Vision OCR 服务，无需账号或第三方模型：

```bash
# 首次运行自动编译 Swift 二进制，默认监听 localhost:8766
npm run ocr:vision

# 健康检查
curl -s http://localhost:8766/healthz
```

随后进入 **设置 → 视觉识别**：

1. 将目标平台的 OCR 后端切换为 **OCR API 服务**。
2. 协议/服务商选择 **nodes 协议**。
3. 地址填写 `http://localhost:8766/ocr`，点击 **测试连接** 确认返回坐标框后保存。

> 注意：该服务依赖 macOS `Vision.framework`，默认仅绑定本机回环地址且无鉴权，不支持 Linux / Docker / Windows。详见 [`services/vision-ocr/README.zh-CN.md`](https://github.com/aidevjoe/pilotlight/blob/main/services/vision-ocr/README.zh-CN.md)。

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
- **凭证安全**：`API Key`、`AppCode` 与 `Secret Key` 默认以脱敏预览（如 `apiKeyMasked`）返回，支持在控制台中按需点击小眼睛调用 `GET /api/config/secrets/reveal`（记入安全审计日志）查看明文；自定义请求头支持以 JSON 编辑。
