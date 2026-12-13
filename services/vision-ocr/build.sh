#!/bin/sh
# Build the Apple Vision OCR HTTP server (macOS only; requires swiftc from Xcode Command Line Tools).
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
SRC="$HERE/vision_ocr_server.swift"
OUT="$HERE/vision_ocr_server"

if [ "$(uname -s)" != "Darwin" ]; then
  echo "Apple Vision OCR is only supported on macOS (current OS: $(uname -s))" >&2
  exit 1
fi

if ! command -v swiftc >/dev/null 2>&1; then
  echo "swiftc not found. Install Xcode Command Line Tools first: xcode-select --install" >&2
  exit 1
fi

# Skip recompilation when the binary is newer than the source so `npm run ocr:vision` starts quickly
if [ -x "$OUT" ] && [ "$OUT" -nt "$SRC" ]; then
  echo "vision_ocr_server is already up to date; skipping build"
  exit 0
fi

echo "Building vision_ocr_server..."
swiftc -O "$SRC" -o "$OUT"
echo "Done: $OUT"
