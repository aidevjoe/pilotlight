# iOS Wireless Real-Time Casting (AirPlay → WebSocket H.264) Proposal

> Status: **Planned (not yet implemented)**  
> Target use case: Wireless iOS devices, low-power NAS / Docker hosts, 60fps desktop browser preview and interactive control.

## 1. Background & Goals

Pilotlight currently streams iOS screens via Swipt screenshot polling / MJPEG:
- **Strengths**: Fully wireless, unattended automation, remote auto-unlock/lock, and complete touch injection.
- **Limitations**: Lower frame rate and higher bandwidth during manual inspection or interactive control.

This proposal adds an optional **60fps H.264 wireless video channel** for iOS without changing existing Swipt automation or touch control:
- **Fully wireless**: No USB tether to the host/NAS.
- **Zero server-side transcoding**: The server only depacketizes RTP and forwards Annex-B H.264 frames over WebSocket; hardware decoding happens in the browser via WebCodecs.
- **Reuses existing player**: Shares `ScrcpyWebCodecsPlayer` built for Android Scrcpy.
- **License isolation & graceful fallback**: `UxPlay` runs as an optional external subprocess; when absent, iOS casting seamlessly falls back to Swipt.

## 2. Technical Choices

| Aspect | Choice | Rationale |
| --- | --- | --- |
| Wireless video receiver | External **`UxPlay`** (`-vrtp` raw H.264 relay) | AirPlay mirroring requires mDNS + RTSP + Ed25519/Curve25519 + FairPlay SAP + AES-128-CTR; `UxPlay` is cross-platform (Linux/macOS) and `-vrtp` skips decoding to emit decrypted H.264 RTP directly |
| Touch & power control | Keep **Swipt** | Better suited for unattended NAS setups than BLE HID / CoreDevice DDI, with no Bluetooth hardware or iOS 17.4 DDI mount limits |
| License isolation | OS package in `Dockerfile` + `child_process` / loopback UDP | No GPLv3 code copied or statically linked, analogous to invoking `adb` |
| Browser decoding | Reuse `ScrcpyWebCodecsPlayer` | Already extracts `avc1.PPCCLL` from SPS, decodes Annex-B via `VideoDecoder`, and handles dynamic orientation changes |

## 3. Architecture & Data Flow

```text
iPhone (Control Center → Screen Mirroring)
   │  Encrypted AirPlay stream (LAN Wi-Fi)
   ▼
UxPlay subprocess (-as 0 -vs 0 -vsync no -nohold -vrtp ...)
   │  Loopback UDP (127.0.0.1:<udpPort>, RFC 6184 H.264 RTP, zero transcoding)
   ▼
Pilotlight Server AirPlayStreamBridge (Node.js dgram)
   │  RFC 6184 depacketize → Annex-B NALU → [typeByte + payload]
   │  WebSocket: /ws/airplay/:deviceId
   ▼
Browser DeviceScreenPlayer (ScrcpyWebCodecsPlayer)
   │  WebCodecs VideoDecoder → <canvas> 60fps
   │
   └── Pointer click / swipe / back ──▶ Existing Swipt Touch API ──▶ iPhone
```

## 4. Planned Code Changes

### 4.1 Contracts & Config (`packages/contracts` & `packages/storage`)
- Extend `AppConfig["iosCast"]["mode"]` to `"off" | "poll" | "realtime" | "airplay"` (default remains `"poll"`).
- Optional `iosCast.airplayReceiverPrefix` (default `"Pilotlight"`) for the advertised receiver name.

### 4.2 Server AirPlay Bridge (`apps/server`)
- Add `apps/server/src/realtime/airplay-bridge.ts` (zero new npm dependencies; uses `node:child_process` + `node:dgram`):
  1. `detectUxPlay()` probes and caches `uxplay` availability.
  2. Per-device on-demand `uxplay` lifecycle (spawns on WS subscribe, tears down after 30s idle grace period) binding an ephemeral loopback UDP port:
     ```bash
     uxplay -n "Pilotlight-<DeviceName>" -nh -as 0 -vs 0 -vsync no -nohold \
       -vrtp "config-interval=1 ! udpsink host=127.0.0.1 port=<udpPort>"
     ```
  3. RFC 6184 H.264 RTP depacketizer supporting Single NAL Unit (`1..23`), STAP-A (`24`), and FU-A (`28`) with Annex-B `00 00 00 01` start codes.
  4. Emits the same binary WS frame envelope as `scrcpy-player.ts` (`0x00` `FRAME_CONFIG` for cached SPS+PPS, `0x01` `FRAME_KEY` for IDR, `0x02` `FRAME_DELTA` for non-IDR slices).
- Expose `/ws/airplay/:deviceId` and `GET /api/devices/:id/airplay/state`.

### 4.3 Web Player & Workbench (`apps/web`)
- Allow `ScrcpyWebCodecsPlayer` to accept a custom WebSocket path (`/ws/airplay/${deviceId}`).
- Support switching iOS view between Polling, MJPEG, and AirPlay when `HAS_WEBCODECS` is available, routing canvas pointer events through `api.swiptTap` / `api.swiptSwipe` / `api.swiptBack`.

## 5. Deployment Notes

- **Docker**: Optional build arg `ENABLE_AIRPLAY=true` installs `uxplay`, `gstreamer1.0-plugins-good`, `gstreamer1.0-plugins-bad`, `avahi-daemon`, and `dbus` (~30–45 MB). Requires `network_mode: host` for LAN mDNS discovery.
- **macOS local dev**: Optional; install via `brew install uxplay` to enable AirPlay streaming locally.

## 6. Known Limitations & Acceptance Checklist

### Limitations
1. **Manual start on iPhone**: iOS requires manually tapping Screen Mirroring in Control Center (and re-selecting after lock/disconnect); unattended scheduled runs remain on Swipt.
2. **Secure context**: WebCodecs requires `https://` or `http://localhost`.
3. **Multi-iPhone concurrency**: Each device requires a unique receiver name, loopback UDP port, and non-overlapping AirPlay port range.

### Acceptance Checklist
- [ ] Unit tests for `AirPlayStreamBridge` (Single NALU, STAP-A, FU-A depacketization and `FRAME_CONFIG`/`FRAME_KEY`/`FRAME_DELTA` framing).
- [ ] Real-device test on macOS & Linux Docker: first frame within 1s, steady 30–60fps.
- [ ] Touch/swipe/back mapping via Swipt and dynamic orientation adaptation.
- [ ] Graceful fallback when `uxplay` is absent or on non-HTTPS LAN access.
- [ ] Clean subprocess & UDP port cleanup 30s after closing the viewer.
