# Third-Party Licenses & Attributions

Pilotlight is licensed under the **Apache License 2.0**. The project integrates with or downloads the following third-party open-source components:

## Device-Side Assets (`assets/manifest.json`)

| Asset | Component | License | Upstream |
| --- | --- | --- | --- |
| `scrcpy-server` | Genymobile scrcpy server binary | Apache-2.0 | https://github.com/Genymobile/scrcpy |
| `u2.jar` | openatx uiautomator2 Android agent | MIT | https://github.com/openatx/uiautomator2 |
| `android-agent.apk` | Pilotlight Android Agent (`services/android-agent`, `io.pilotlight.agent`), bundling ONNX Runtime Android + PP-OCRv6 tiny models & wireless ADB helper | Apache-2.0 / MIT | https://github.com/microsoft/onnxruntime & https://github.com/PaddlePaddle/PaddleOCR |

> Note: `android-agent.apk` runs fully offline via ONNX Runtime Android (`com.microsoft.onnxruntime:onnxruntime-android`) and PP-OCRv6 tiny ONNX models with zero Google Play Services / ML Kit dependencies.

## Key Runtime Dependencies

- **esbuild** — MIT License
- **impit** (TLS / HTTP2 browser fingerprint impersonation) — Apache-2.0 License (`https://github.com/apify/impit`)
- **ssh2** (pure-JS SSH2 client for controlled remote command execution) — MIT License (`https://github.com/mscdex/ssh2`)
- **React / React DOM** — MIT License
- **CodeMirror 6** — MIT License
- **Lucide Icons** — ISC License
- **ws** — MIT License
- **sharp** (optional / vision pipeline) — Apache-2.0 License

## Optional Companion Integrations

- **Swipt** (iOS device-side automation companion) — https://github.com/swipt-automation/swipt
