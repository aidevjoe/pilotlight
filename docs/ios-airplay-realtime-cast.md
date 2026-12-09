# iOS 纯无线实时投屏（AirPlay → WebSocket H.264）实施方案

> 状态：**规划中（暂未实施）**  
> 适用场景：iOS 设备纯无线接入、NAS / Docker 低算力宿主机部署、桌面浏览器 60fps 实时画面预览与交互操控。

## 1. 背景与目标

当前 Pilotlight 对 iOS 设备的投屏依赖 Swipt 提供的截图轮询 / MJPEG 伪实时流：
- **优点**：纯无线、全自动无人值守，支持远程自动解锁/锁屏和完整触控注入。
- **不足**：人工盯屏调试或手动操作时帧率低、带宽高、画面不够流畅。

本方案的目标是在**不改变现有 Swipt 自动化与触控能力**的前提下，为 iOS 增加一条可选的 **60fps H.264 真实时无线视频流通道**：
- **纯无线**：无需 USB 数据线连接主机/NAS；
- **NAS 零视频转码**：服务端仅做轻量 RTP 解包与 WebSocket 转发，视频解码完全交给浏览器 WebCodecs 硬件解码；
- **复用现有前端播放器**：直接复用为 Android Scrcpy 打造的 `ScrcpyWebCodecsPlayer`（Annex-B H.264 + WebCodecs）；
- **协议隔离与优雅降级**：`UxPlay` 作为可选系统包以独立子进程运行，不静态链接源码；未安装时自动回退 Swipt 模式。

## 2. 技术选型与取舍

| 维度 | 选型结论 | 原因 |
| --- | --- | --- |
| 无线画面接收 | 外部进程 **`UxPlay`**（`-vrtp` 裸 H.264 转发） | AirPlay 屏幕镜像包含 mDNS + RTSP + Ed25519/Curve25519 + FairPlay SAP 加密握手 + AES-128-CTR 解密，Node.js 生态无成熟纯 JS 实现；`UxPlay` 原生跨平台支持 Linux/macOS 且提供 `-vrtp` 跳过解码直接吐出解密后的 H.264 RTP 流 |
| 触控与电源控制 | 继续沿用 **Swipt** | 比 BLE HID / CoreDevice DDI 更适合 NAS 纯无线无人值守场景，无需蓝牙外设硬件，也不受 iOS 17.4 DDI 挂载限制 |
| 开源协议隔离 | `Dockerfile` 系统包安装 + `child_process` / 本机 UDP 通信 | 不拷贝、不静态链接 GPLv3 源码，与容器内调用 `adb` 同理，不影响 Pilotlight 自身协议 |
| 浏览器解码 | 复用 `ScrcpyWebCodecsPlayer` | 已完整支持从 SPS 自动提取 `avc1.PPCCLL`、Annex-B `VideoDecoder` 低延迟解码及动态分辨率自适应 |

## 3. 整体架构与数据流

采用**画面与触控解耦**架构：

```text
iPhone (控制中心 → 屏幕镜像)
   │  AirPlay 加密流 (局域网 Wi-Fi)
   ▼
UxPlay 子进程 (-as 0 -vs 0 -vsync no -nohold -vrtp ...)
   │  本机 UDP (127.0.0.1:<udpPort>, RFC 6184 H.264 RTP, 零解码转码)
   ▼
Pilotlight 服务端 AirPlayStreamBridge (Node.js dgram)
   │  RFC 6184 解包 → Annex-B NALU → [typeByte + payload]
   │  WebSocket: /ws/airplay/:deviceId
   ▼
浏览器 DeviceScreenPlayer (ScrcpyWebCodecsPlayer)
   │  WebCodecs VideoDecoder 硬件解码 → <canvas> 60fps 渲染
   │
   └── 鼠标点击 / 拖拽滑动 / 返回键 ──▶ 现有 Swipt 触控 API ──▶ iPhone
```

## 4. 模块与代码改动清单

### 4.1 契约与配置（`packages/contracts` & `packages/storage`）
- `packages/contracts/src/config.ts`：
  - 将 `AppConfig["iosCast"]["mode"]` 扩展为 `"off" | "poll" | "realtime" | "airplay"`（保持默认 `"poll"` 不变）。
  - 可选新增 `iosCast.airplayReceiverPrefix`（默认 `"Pilotlight"`），用于自定义 iPhone 屏幕镜像列表里显示的接收端名称。
- `packages/storage/src/config-schema.ts`：
  - 放行 `iosCast.mode` 的 `"airplay"` 枚举值。

### 4.2 服务端 AirPlay 桥接（`apps/server`）
- **新增 `apps/server/src/realtime/airplay-bridge.ts`**（零新增 npm 依赖，仅用 `node:child_process` + `node:dgram`）：
  1. **环境探测**：提供 `detectUxPlay()` 检查 `uxplay` 可执行文件是否存在（并缓存探测结果），供 `/api/status` 或 `/api/devices/:id/airplay/status` 返回给前端。
  2. **按设备管理 `UxPlay` 生命周期**：
     - 当有浏览器订阅 `/ws/airplay/:deviceId` 时按需拉起对应设备的 `uxplay` 子进程（所有客户端断开并超过宽限期如 30s 后自动退出释放资源）；
     - 分配本地空闲 UDP 端口（`127.0.0.1:0` 绑定后读取真实端口），启动命令：
       ```bash
       uxplay -n "Pilotlight-<设备显示名>" -nh -as 0 -vs 0 -vsync no -nohold \
         -vrtp "config-interval=1 ! udpsink host=127.0.0.1 port=<udpPort>"
       ```
     - 若启动超过宽限期仍无连接，或异常退出，向前端推送明确状态文案（例如「等待在 iPhone 控制中心选择屏幕镜像：Pilotlight-xxx」）。
  3. **RFC 6184 H.264 RTP 解包器**：
     - 校验 RTP 头（跳过 12 字节固定头 + CSRC + 可选 Extension Header）；
     - 解析 3 种 H.264 负载类型并添加 `00 00 00 01` Annex-B 起始码：
       - `1..23`（Single NAL Unit）：直接输出单个 NALU；
       - `24`（STAP-A）：按 2 字节大端长度循环拆出多个 NALU（通常携带 SPS + PPS）；
       - `28`（FU-A）：按 Start/End 标志位重组分片大帧（IDR / 大型 P 帧），丢包时丢弃残帧并等待下一个 IDR。
  4. **封装为现有 WebSocket 二进制帧协议**（与 `apps/web/src/lib/scrcpy-player.ts` 100% 一致）：
     - SPS（NAL type `7`）与 PPS（NAL type `8`）合并缓存，以 `[0x00, ...spsPps]`（`FRAME_CONFIG`）广播；新 WS 客户端连入时立即补发最近一份 `FRAME_CONFIG`；
     - IDR（NAL type `5`）以 `[0x01, ...idr]`（`FRAME_KEY`）广播；
     - Non-IDR Slice（NAL type `1`）以 `[0x02, ...slice]`（`FRAME_DELTA`）广播。
- **路由与 WebSocket 接入**（`apps/server/src/realtime/ws-scrcpy.ts` 或独立 `ws-airplay.ts`）：
  - 注册 WebSocket 路径 `/ws/airplay/:deviceId`（沿用与 `/ws/scrcpy/:deviceId` 相同的鉴权逻辑）；
  - 注册只读状态接口 `GET /api/devices/:id/airplay/state`，返回 `{ available, active, receiverName, connected, hint }`。

### 4.3 前端播放器与工作台（`apps/web`）
- `apps/web/src/lib/scrcpy-player.ts`：
  - 允许构造时传入自定义 WebSocket 路径（默认 `/ws/scrcpy/${deviceId}`，AirPlay 模式传 `/ws/airplay/${deviceId}`），其余 WebCodecs 解码与 FPS 统计逻辑完全复用。
- `apps/web/src/components/device/DeviceScreenPlayer.tsx` & `DeviceScreenConsole.tsx`：
  - iOS 模式支持在 `轮询` / `MJPEG` / `AirPlay` 之间切换（需浏览器支持 `HAS_WEBCODECS`，非 HTTPS 局域网访问时禁用 AirPlay 选项并提示原因）；
  - AirPlay 模式下：
    - `<canvas>` 渲染 WebCodecs H.264 实时流；
    - 画布指针事件（点击 / 拖拽滑动）与「返回」按钮映射后继续调用 `api.swiptTap` / `api.swiptSwipe` / `api.swiptBack`；
    - 尚未收到首帧时在画布区域展示清晰引导：「请在 iPhone 控制中心 → 屏幕镜像选择 `Pilotlight-xxx`」；若宿主机未安装 `uxplay`，展示一键安装提示并可随时切回 Swipt 轮询。

## 5. Docker / NAS 与本地开发部署

### 5.1 Docker 镜像内置（开箱即用，零额外服务）
在 `Dockerfile` 的 runtime 阶段增加可选构建参数（体积增量约 30~45MB，不装视频解码器与 X11）：

```dockerfile
ARG ENABLE_AIRPLAY=true
RUN if [ "$ENABLE_AIRPLAY" = "true" ]; then \
      apt-get update && apt-get install -y --no-install-recommends \
        uxplay gstreamer1.0-plugins-good gstreamer1.0-plugins-bad avahi-daemon dbus && \
      rm -rf /var/lib/apt/lists/*; \
    fi
```

`docker-compose.yml` 启用 AirPlay 时需使用宿主机网络以允许局域网 mDNS 发现：

```yaml
services:
  pilotlight:
    network_mode: host
```

> 容器启动入口在 `ENABLE_AIRPLAY` 可用且存在 `avahi-daemon` 时按需拉起 `dbus` 与 `avahi-daemon`（或在 Linux 宿主机挂载 `/var/run/dbus` 与 `/var/run/avahi-daemon/socket` 复用宿主机 mDNS 服务）。

### 5.2 macOS 本地开发
- 无需强制安装：未安装 `uxplay` 时服务正常启动，iOS 继续使用 Swipt；
- 需要体验 AirPlay 实时流时，本地安装 `uxplay`（如 `brew install uxplay`）即可被控制面自动识别启用。

## 6. 已知局限与后续验证清单

### 已知局限
1. **无法静默远程拉起**：受 iOS 安全机制限制，AirPlay 屏幕镜像需用户在 iPhone 控制中心手动点击一次；手机锁屏断流后需重新点击，因此**无人值守定时跑脚本仍以 Swipt 为主，AirPlay 定位为人工盯屏与流畅操控增强**。
2. **浏览器安全上下文要求**：WebCodecs 仅在 `https://` 或 `http://localhost` 下可用，经 `http://局域网IP` 访问时需配置 HTTPS 反代或回退 Swipt 模式。
3. **多台 iPhone 并发**：每台设备需绑定独立 AirPlay 名称（`-n "Pilotlight-<设备名>"`）与独立本地 UDP 端口（及 `-p` 指定不冲突的 AirPlay 端口段），避免局域网端口冲突。

### 实施后的验收清单
- [ ] `AirPlayStreamBridge` 单元测试：验证 RFC 6184 Single NALU / STAP-A / FU-A 解包与 `FRAME_CONFIG` / `FRAME_KEY` / `FRAME_DELTA` 输出；
- [ ] macOS / Linux Docker 真机实测：iPhone 控制中心选择 `Pilotlight-xxx` 后，浏览器 1 秒内出画，稳定 30~60fps；
- [ ] 交互验证：AirPlay 画布上点击、滑动、返回均通过 Swipt 准确生效，横竖屏切换时画布自动适配分辨率；
- [ ] 降级验证：宿主机无 `uxplay` 或非 HTTPS 环境下不报错，清晰提示原因并无缝切回 Swipt；
- [ ] 资源回收验证：关闭投屏页面 30 秒后 `uxplay` 子进程与 UDP 端口干净释放，无僵尸进程。
