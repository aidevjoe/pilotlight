# iOS 无线实时投屏（AirPlay → WebSocket H.264）技术方案

> 状态：**规划中（尚未实现）**  
> 目标场景：无线 iOS 设备、低功耗 NAS / Docker 宿主机、桌面浏览器 60fps 实时预览与交互控机。

## 1. 背景与目标

Pilotlight 目前通过 Swipt 截图轮询 / MJPEG 实现 iOS 投屏：
- **优势**：纯无线、支持无人值守自动化、支持远程自动解锁/锁屏与完整触控注入。
- **局限**：人工查看画面或高频手动操控时，帧率偏低、带宽占用较高。

本方案在不改动现有 Swipt 自动化与触控链路的前提下，为 iOS 增加可选的 **60fps H.264 无线视频通道**：
- **纯无线**：无需通过 USB 数据线直连宿主机/NAS。
- **服务端零转码**：服务端仅做 RTP 解包并经 WebSocket 转发 Annex-B H.264 帧，硬件解码全部交由浏览器 WebCodecs 完成。
- **复用现有播放器**：直接复用为 Android Scrcpy 构建的 `ScrcpyWebCodecsPlayer`。
- **协议隔离与优雅降级**：`UxPlay` 作为可选外部子进程运行；环境未安装时无缝回退至 Swipt 投屏。

## 2. 技术选型

| 维度 | 选型 | 理由 |
| --- | --- | --- |
| 无线视频接收 | 外部 **`UxPlay`**（`-vrtp` 原始 H.264 转发） | AirPlay 镜像涉及 mDNS + RTSP + Ed25519/Curve25519 + FairPlay SAP + AES-128-CTR；`UxPlay` 跨平台（Linux/macOS），`-vrtp` 可跳过解码直接输出解密后的 H.264 RTP |
| 触控与电源控制 | 继续使用 **Swipt** | 相比 BLE HID / CoreDevice DDI 更适合无人值守 NAS 场景，无需蓝牙硬件且不受 iOS 17.4 DDI 挂载限制 |
| 开源协议隔离 | `Dockerfile` 安装系统包 + `child_process` / 回环 UDP | 不复制或静态链接 GPLv3 代码，与调用 `adb` 同级隔离 |
| 浏览器解码 | 复用 `ScrcpyWebCodecsPlayer` | 已具备从 SPS 提取 `avc1.PPCCLL`、`VideoDecoder` 解码 Annex-B 以及动态横竖屏适配能力 |

## 3. 架构与数据流

```text
iPhone（控制中心 → 屏幕镜像）
   │  加密 AirPlay 视频流（局域网 Wi-Fi）
   ▼
UxPlay 子进程（-as 0 -vs 0 -vsync no -nohold -vrtp ...）
   │  本机回环 UDP（127.0.0.1:<udpPort>，RFC 6184 H.264 RTP，零转码）
   ▼
Pilotlight Server AirPlayStreamBridge（Node.js dgram）
   │  RFC 6184 解包 → Annex-B NALU → [typeByte + payload]
   │  WebSocket: /ws/airplay/:deviceId
   ▼
浏览器 DeviceScreenPlayer（ScrcpyWebCodecsPlayer）
   │  WebCodecs VideoDecoder → <canvas> 60fps
   │
   └── 指针点击 / 滑动 / 返回 ──▶ 现有 Swipt 触控 API ──▶ iPhone
```

## 4. 计划代码改动

### 4.1 契约与配置（`packages/contracts` & `packages/storage`）
- 扩展 `AppConfig["iosCast"]["mode"]` 为 `"off" | "poll" | "realtime" | "airplay"`（默认仍为 `"poll"`）。
- 可选字段 `iosCast.airplayReceiverPrefix`（默认 `"Pilotlight"`），用于自定义广播接收端名称前缀。

### 4.2 服务端 AirPlay 桥接（`apps/server`）
- 新增 `apps/server/src/realtime/airplay-bridge.ts`（零新增 npm 依赖，使用 `node:child_process` + `node:dgram`）：
  1. `detectUxPlay()` 探测并缓存 `uxplay` 可用性。
  2. 按设备按需管理 `uxplay` 生命周期（WS 订阅时拉起，空闲 30s 后回收），绑定临时回环 UDP 端口：
     ```bash
     uxplay -n "Pilotlight-<DeviceName>" -nh -as 0 -vs 0 -vsync no -nohold \
       -vrtp "config-interval=1 ! udpsink host=127.0.0.1 port=<udpPort>"
     ```
  3. 实现 RFC 6184 H.264 RTP 解包器，支持 Single NAL Unit（`1..23`）、STAP-A（`24`）与 FU-A（`28`），输出带 Annex-B `00 00 00 01` 起始码的帧。
  4. 输出与 `scrcpy-player.ts` 一致的二进制 WS 帧封装（`0x00` `FRAME_CONFIG` 缓存 SPS+PPS、`0x01` `FRAME_KEY` IDR 帧、`0x02` `FRAME_DELTA` 非 IDR 切片）。
- 暴露 `/ws/airplay/:deviceId` 与 `GET /api/devices/:id/airplay/state`。

### 4.3 Web 播放器与工作台（`apps/web`）
- 支持为 `ScrcpyWebCodecsPlayer` 指定自定义 WebSocket 路径（`/ws/airplay/${deviceId}`）。
- 当浏览器支持 `HAS_WEBCODECS` 时，允许 iOS 画面在轮询、MJPEG 与 AirPlay 间切换，并将画布指针事件路由至 `api.swiptTap` / `api.swiptSwipe` / `api.swiptBack`。

## 5. 部署说明

- **Docker**：通过可选构建参数 `ENABLE_AIRPLAY=true` 安装 `uxplay`、`gstreamer1.0-plugins-good`、`gstreamer1.0-plugins-bad`、`avahi-daemon` 与 `dbus`（约 30–45 MB）。需配合 `network_mode: host` 支持局域网 mDNS 发现。
- **macOS 本地开发**：可选安装 `brew install uxplay` 在本机启用 AirPlay 流。

## 6. 已知限制与验收清单

### 已知限制
1. **需在 iPhone 上手动发起镜像**：iOS 需要在控制中心手动点击「屏幕镜像」（锁屏或断连后需重新选择）；无人值守定时任务仍由 Swipt 执行。
2. **安全上下文要求**：WebCodecs 仅在 `https://` 或 `http://localhost` 下可用。
3. **多台 iPhone 并发**：每台设备需分配独立的接收端名称、回环 UDP 端口及互不重叠的 AirPlay 端口区间。

### 验收清单
- [ ] `AirPlayStreamBridge` 单元测试（Single NALU、STAP-A、FU-A 解包与 `FRAME_CONFIG`/`FRAME_KEY`/`FRAME_DELTA` 封装）。
- [ ] macOS 与 Linux Docker 真机实测：首帧 1 秒内出图，稳定 30–60fps。
- [ ] 通过 Swipt 完成点击/滑动/返回映射及横竖屏动态适配。
- [ ] 缺失 `uxplay` 或非 HTTPS 局域网访问时优雅降级。
- [ ] 关闭观看端 30 秒后干净回收子进程与 UDP 端口。
