#!/bin/sh
# 编译 Apple Vision OCR HTTP 服务（仅 macOS，需要 Xcode Command Line Tools 提供的 swiftc）。
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
SRC="$HERE/vision_ocr_server.swift"
OUT="$HERE/vision_ocr_server"

if [ "$(uname -s)" != "Darwin" ]; then
  echo "Apple Vision OCR 仅支持 macOS（当前系统：$(uname -s)）" >&2
  exit 1
fi

if ! command -v swiftc >/dev/null 2>&1; then
  echo "未找到 swiftc，请先安装 Xcode Command Line Tools：xcode-select --install" >&2
  exit 1
fi

# 源码没变且产物已存在时跳过编译，保证 npm run ocr:vision 的重复启动足够快
if [ -x "$OUT" ] && [ "$OUT" -nt "$SRC" ]; then
  echo "vision_ocr_server 已是最新，跳过编译"
  exit 0
fi

echo "编译 vision_ocr_server..."
swiftc -O "$SRC" -o "$OUT"
echo "完成：$OUT"
