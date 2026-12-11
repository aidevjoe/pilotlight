#!/bin/sh
# 端侧 OCR 服务的无感启停脚本（供容器侧通过 adb 调用）
#
# 原理：用 instrumentation 而非 Foreground Service——无桌面图标、无通知栏常驻，
# 进程由 ActivityManager 托管，adb 断开后仍存活，和 uiautomator2 的 ATX 服务同理。
#
# 用法：
#   ./ocr-instrument.sh start <device>   # 启动（幂等，已在线则跳过）
#   ./ocr-instrument.sh stop  <device>   # 停止
#   ./ocr-instrument.sh status <device>  # 查询状态
#   ./ocr-instrument.sh url <device>     # 输出容器可用的 OCR 地址
#
# <device> 为 adb 设备串号或 IP:5555，默认 192.168.1.100:5555。
# 容器侧直连 http://<设备IP>:18080/ocr，无需 adb forward。

PKG=io.pilotlight.agent
INSTRUMENTATION="$PKG/.OcrInstrumentation"
DEVICE="${2:-192.168.1.100:5555}"
DEVICE_IP="${DEVICE%%:*}"
PORT=18080
URL="http://$DEVICE_IP:$PORT/ocr"

adb_shell() { adb -s "$DEVICE" shell "$@" 2>/dev/null; }

alive() {
    adb_shell "curl -s -m 2 http://127.0.0.1:$PORT/ping" 2>/dev/null | grep -q '"ok":true'
}

case "$1" in
    start)
        if alive; then
            echo "already running: $URL"
            exit 0
        fi
        # 先清掉可能残留的旧 instrumentation
        adb_shell "am force-stop $PKG"
        adb -s "$DEVICE" shell am instrument "$INSTRUMENTATION" >/dev/null 2>&1 &
        # 轮询最多 15s 等服务起来（等待 ONNX Runtime 首次预热）
        for i in $(seq 1 30); do
            sleep 0.5
            if alive; then
                echo "started: $URL"
                exit 0
            fi
        done
        echo "FAILED to start OCR instrumentation" >&2
        exit 1
        ;;
    stop)
        # /stop 是 HTTP 端点，用设备侧 curl 或 host curl 均可
        curl -s -m 3 "http://$DEVICE_IP:$PORT/stop" >/dev/null 2>&1
        adb_shell "am force-stop $PKG"
        echo "stopped"
        ;;
    status)
        if alive; then
            echo "running: $URL"
            adb_shell "ps -A | grep $PKG" | head -1
        else
            echo "stopped"
            exit 1
        fi
        ;;
    url)
        echo "$URL"
        ;;
    *)
        echo "usage: $0 {start|stop|status|url} [device]" >&2
        exit 2
        ;;
esac
