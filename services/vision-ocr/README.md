# Apple Vision OCR Server (macOS)

**English** | [简体中文](README.zh-CN.md)

Wraps macOS's built-in **Apple Vision** text recognition API as a local HTTP server for Pilotlight on Mac. Recognition runs completely offline with no accounts or third-party dependencies.

The server compiles to a **single Swift executable**: TCP listening uses `Network.framework`, and HTTP parsing plus Vision recognition run in-process with no temp files or child processes.

## Platform Support

| Platform | Supported | Notes |
| --- | --- | --- |
| macOS 10.15+ | Yes | Requires `swiftc` (`xcode-select --install` once) |
| Windows / Linux | No | Requires Apple `Vision.framework` and `Network.framework` |
| Docker / Linux containers | No | Run on the macOS host and reach it over LAN if needed |

On-device OCR for Android (`android-agent.apk`) and iOS (Swipt) does not depend on this service. This server is only for hosting an HTTP OCR API on a Mac.

## Running

```bash
# Compile and start (defaults to 127.0.0.1:8766)
npm run ocr:vision

# Compile only
npm run ocr:vision:build

# Run the compiled binary directly with custom flags
services/vision-ocr/vision_ocr_server --host 127.0.0.1 --port 8766 --max-body-mb 8
```

Compilation is skipped when the source has not changed. Port conflicts fail immediately instead of starting silently.

Health check:

```bash
curl -s http://127.0.0.1:8766/healthz
# {"ok":true,"backend":"macos-vision","via":"swift","mode":"http"}
```

## Enabling in Pilotlight

Open **Settings → Text Recognition (OCR)** and switch the default backend (or Android/iOS individually) to **OCR API Service**:

1. Set Provider to **nodes protocol**.
2. Set URL to `http://127.0.0.1:8766/ocr` (or your Mac's LAN address if the control plane runs elsewhere).
3. Click **Test Connection** to confirm recognized text and bounding boxes, then save.

## API Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/ocr` | Raw JPEG/PNG bytes (≤ 8 MiB); returns `{"nodes":[{text,bounds,score}]}` |
| `GET` | `/healthz` | Health check returning `{"ok":true,"backend":"macos-vision","via":"swift","mode":"http"}` |

`bounds` uses pixel coordinates `[left, top, right, bottom]` converted from Vision's normalized space (accounting for 90°/270° EXIF orientation). `score` is the confidence of `topCandidates(1)` (`0–1`).

Errors return `{"ok":false,"error":"..."}` with status `400` (malformed/empty request), `404` (unknown path), `413` (body exceeds `--max-body-mb`), `431` (headers exceed 16 KiB), or `500` (image decode or Vision failure).

## Implementation Notes

- **HTTP**: Minimal HTTP/1.1 over `NWListener` (`Connection: close`, no keep-alive/chunked pipelining), reading body chunks of 64 KiB up to `Content-Length`.
- **Binding**: Uses `parameters.requiredLocalEndpoint` defaulting to `127.0.0.1`.
- **Recognition**: `VNImageRequestHandler(data:orientation:options:)` with `accurate`, `languageCorrection`, and `zh-Hans`/`en-US`.
- **Concurrency**: Up to 4 concurrent recognition jobs on a dedicated worker queue so IO is never blocked and memory stays bounded.

## Security

This service has no authentication and binds loopback by default. If you pass `--host 0.0.0.0` for LAN access, restrict access at the network layer (firewall or authenticated reverse proxy) and never expose it to untrusted networks.
