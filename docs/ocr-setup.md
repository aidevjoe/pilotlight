# OCR Setup Guide

**English** | [简体中文](ocr-setup.zh-CN.md)

Pilotlight lets you configure OCR backends independently for **Android** and **iOS**, switching between **on-device OCR** and **HTTP OCR APIs** under **Settings → Vision & OCR**.

## 1. Backend Comparison

| Platform | On-Device OCR (Default & Recommended) | HTTP OCR API |
| --- | --- | --- |
| **Android** | Device-side resident agent `android-agent.apk` (`io.pilotlight.agent`, built-in **ONNX Runtime Android + PP-OCRv6 tiny** offline OCR + wireless ADB auto-enable; zero Google ML Kit / GMS dependency) | Any self-hosted or open-source HTTP OCR service (including macOS Apple Vision OCR) |
| **iOS** | Swipt on-device native Apple Vision (`img.recognizeText`) | Any self-hosted or open-source HTTP OCR service |

## 2. Android On-Device Agent & Offline OCR (PP-OCRv6 tiny)

`assets/android-agent.apk` (package `io.pilotlight.agent`) is Pilotlight's Android device agent providing offline OCR and wireless ADB helpers:

- **Inference engine**: `com.microsoft.onnxruntime:onnxruntime-android:1.21.1` (MIT)
- **Recognition model**: PaddleOCR `PP-OCRv6 tiny` (Apache-2.0), tuned for mobile Chinese/English UI text and numerals with low latency
- **Zero external dependencies**: No Google Play Services or ML Kit required

### How to Obtain

1. **Automatic download (Recommended)**: Run `npm run assets:fetch` in the repository root to download and SHA-256 verify `assets/android-agent.apk`.
2. **Build from source**: Source lives in `services/android-agent/`. With Android SDK and JDK 17 installed:

```bash
cd services/android-agent
./gradlew assembleRelease
```

Copy the output APK to `assets/android-agent.apk` (or run `npm run agent:build` from the root to build and automatically update `assets/manifest.json` `size` and `sha256`).

### Terminology

The console buttons **Start OCR** / **Reinstall OCR** manage the *Pilotlight Agent* (`io.pilotlight.agent`) — the same app that provides on-device OCR. When the agent version on the phone differs from `assets/android-agent.apk` (compared by SHA-256), Pilotlight reinstalls it automatically the next time the device connects.

### Supported Languages

The bundled PP-OCRv6 tiny model recognizes **Chinese, English, digits, common punctuation and Latin accented letters**. Japanese kana, Korean Hangul and Cyrillic are **not** supported on-device — switch that platform to an **OCR API Service** (PaddleOCR, RapidOCR, Umi-OCR…) when you need them. A second on-device model is intentionally not shipped: it would increase memory use, startup time and cold-start latency.

Tips for English UIs: small text (< ~12 px) may show spelling errors (for example `Follow` → `Folow`) while keeping a high score, so do not rely on the confidence value alone. In scripts prefer fuzzy or keyword matching (`textContains`, several spelling variants, or multi-language keyword lists) over exact equality.

### Timeouts, Warm-up & Auto-Update

- **Tiered timeouts**: connect 2 s · cold inference 10 s (no successful OCR in the last 30 s) · warm inference 4 s. A request that timed out after connecting is **not** resent (the phone may still be busy); only connection errors are retried and trigger an automatic agent restart.
- **Warm-up**: on start the agent runs full detection + recognition on a synthetic image so the first real request is not slow.
- **Keep-warm**: while tasks are running, Pilotlight sends a tiny heartbeat image after ~20 s of idleness (stopped 5 minutes after the last real request to save battery).
- **Battery**: set the agent to *Unrestricted* battery on every phone (see [Getting Started](getting-started.md#phone-specific-notes-and-troubleshooting)).

### Troubleshooting

| Symptom | What to check |
| --- | --- |
| `On-device OCR service did not respond` | Click **Start OCR**; then `adb logcat -s OcrInstrumentation OcrTcpServer OcrEngine` |
| `response timed out` right after idle | Battery set to *Unrestricted*? Look for `[keepwarm]` and `det=…ms, rec=…ms` lines in logcat |
| Install fails (`INSTALL_FAILED_*`) | See the cause table in Getting Started; the error message names the setting to enable |
| `APK not found` | Run `npm run assets:fetch`, use the `:latest` image, or point `PILOT_ASSETS_DIR` at a directory containing `android-agent.apk` |
| Wrong or missing text | Try a higher-resolution screenshot region; for unsupported languages use an OCR API |

## 3. Local macOS Apple Vision OCR (Out of the Box)

On macOS 10.15+, you can run the bundled single-file Swift Apple Vision OCR server with zero accounts or third-party models:

```bash
# Compiles the Swift binary on first run and listens on localhost:8766
npm run ocr:vision

# Health check
curl -s http://localhost:8766/healthz
```

Then in **Settings → Vision & OCR**:

1. Switch the target platform's OCR backend to **OCR API Service**.
2. Select the **nodes protocol** provider.
3. Set the endpoint URL to `http://localhost:8766/ocr`, click **Test Connection** to verify bounding boxes are returned, and save.

> Note: This server depends on macOS `Vision.framework`, binds loopback only with no auth, and is not supported on Linux / Docker / Windows. See [`services/vision-ocr/README.md`](../services/vision-ocr/README.md).

## 4. Self-Hosted & Open-Source HTTP OCR APIs

For centralized OCR on Linux servers, NAS devices, or GPU nodes, switch the backend to **OCR API Service**. The endpoint only needs to accept `POST <url>` with raw JPEG bytes (`Content-Type: image/jpeg`) and return JSON.

Pilotlight's adapter automatically recognizes these common response schemas without server-side changes:

| Source / Protocol | Recognized Response Structure |
| --- | --- |
| **Pilotlight nodes protocol** | `{ nodes: [{ text, bounds: [l, t, r, b], score }] }` |
| **PaddleOCR Hub Serving** | `{ results: [[{ text, confidence, text_region }]] }` |
| **PaddleX / PP-Structure** | `{ result: { rec_texts, rec_scores, rec_polys } }` |
| **RapidOCR** | `{ result: [[box, "text", 0.98]] }` |
| **Umi-OCR** | `{ code: 100, data: [{ text, box, score }] }` |
| **EasyOCR** | `{ result: [{ text, confidence, bbox }] }` |
| **Generic list** | `{ nodes \| lines \| items \| words_result: [{ text, bounds \| bbox \| location, score }] }` |

### Coordinate Normalization & Graceful Degradation

- **Automatic normalization**: Converts `[l, t, r, b]`, `[x, y, w, h]`, 4-point polygons, and `{ left, top, width, height }`; scales `0–1` normalized coordinates to image pixels and `0–100` confidence scores to `0–1`.
- **No-coordinates fallback (`NO_COORDINATES`)**: If an API returns plain text without bounding boxes, text goes into `unpositionedText`, `nodes` is empty, and a `NO_COORDINATES` warning is attached. Scripts can assert text presence, but cannot click by OCR coordinates.
- **Device-free testing**: **Test Connection** sends the bundled sample image (`apps/web/public/ocr-sample.png`) to your configured endpoint and immediately reports recognized text and coordinate completeness.
- **Credential security**: `API Key`, `AppCode`, and `Secret Key` are returned as masked previews (e.g., `apiKeyMasked`) by default and can be revealed on demand via `GET /api/config/secrets/reveal` (recorded in the audit log); custom headers are editable as JSON.
