#!/usr/bin/env bash
# 构建 Pilotlight 助手（端侧 PP-OCRv6 tiny 官方导出模型 + 无线调试保活）APK，
# 产物直接覆盖 assets/android-agent.apk。
#
#   ./services/android-agent/build-apk.sh
#
# 模型默认从 ModelScope 上 PaddlePaddle 官方仓直连下载并做 SHA-256 校验（国内免梯高速）。
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

MODEL_DIR="app/src/main/assets/ppocr"
MS_HOST="${MODELSCOPE_ENDPOINT:-https://www.modelscope.cn}"
DET_MODEL="PP-OCRv6_det_tiny.onnx"
REC_MODEL="PP-OCRv6_rec_tiny.onnx"
DICT_FILE="ppocrv6_tiny_dict.txt"

ensure_asset() {
  local name="$1"
  local url="$2"
  local expected_sha="$3"
  local target="$MODEL_DIR/$name"
  mkdir -p "$MODEL_DIR"
  if [[ -f "$target" ]]; then
    local actual_sha
    actual_sha="$(shasum -a 256 "$target" | awk '{print $1}')"
    if [[ "$actual_sha" == "$expected_sha" ]]; then
      echo "· 模型资源已就绪: $target"
      return 0
    fi
    echo "· 校验不一致（检测到模型源变更），重新下载: $name"
    rm -f "$target"
  fi
  echo "· 下载 PaddlePaddle 官方 PP-OCRv6 tiny 资源: $url"
  curl -fL --retry 3 --connect-timeout 15 -o "$target.tmp" "$url"
  local dl_sha
  dl_sha="$(shasum -a 256 "$target.tmp" | awk '{print $1}')"
  if [[ "$dl_sha" != "$expected_sha" ]]; then
    rm -f "$target.tmp"
    echo "✗ SHA-256 校验失败: $name (got $dl_sha, expected $expected_sha)" >&2
    exit 1
  fi
  mv "$target.tmp" "$target"
  echo "· 已校验通过: $target"
}

java_major() {
  "$1/bin/java" -version 2>&1 | head -1 | sed -E 's/.*"([0-9]+).*/\1/'
}

find_java_home() {
  local candidate major
  while IFS= read -r candidate; do
    [[ -n "$candidate" && -x "$candidate/bin/java" ]] || continue
    major="$(java_major "$candidate")"
    if [[ -n "$major" && "$major" -ge 17 ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done <<EOF
${JAVA_HOME:-}
/Applications/Android Studio.app/Contents/jbr/Contents/Home
$(command -v brew >/dev/null 2>&1 && brew --prefix openjdk@17 2>/dev/null || true)
$(/usr/libexec/java_home -v 17 2>/dev/null || true)
EOF
  return 1
}

find_sdk() {
  local candidate
  for candidate in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" "$HOME/Library/Android/sdk"; do
    [[ -n "$candidate" && -d "$candidate/platforms" ]] || continue
    printf '%s\n' "$candidate"
    return 0
  done
  return 1
}

# 清理旧版 PP-OCRv4 模型，避免被一并打进 APK 导致包体积膨胀
rm -f "$MODEL_DIR"/ch_PP-OCRv4_*.onnx "$MODEL_DIR"/ppocr_keys_v1.txt

# PaddlePaddle 官方导出 ONNX（ModelScope 官方同步仓）
ensure_asset "$DET_MODEL" \
  "$MS_HOST/models/PaddlePaddle/PP-OCRv6_tiny_det_onnx/resolve/master/inference.onnx" \
  "193bab7a04fca699a6c82e6abb5b81bdb28177f0abd4062552b04908dafb19f8"
ensure_asset "$REC_MODEL" \
  "$MS_HOST/models/PaddlePaddle/PP-OCRv6_tiny_rec_onnx/resolve/master/inference.onnx" \
  "9ef676d6ed3c88256a2d92c640c44f25b0c40947e111b14b8be8f594091563e6"
ensure_asset "$DICT_FILE" \
  "$MS_HOST/models/RapidAI/RapidOCR/resolve/master/paddle/PP-OCRv6/rec/PP-OCRv6_rec_tiny/ppocrv6_tiny_dict.txt" \
  "c5cbe34ef40c29c4df07ed012bf96569cb69a2d2a01a07027e9f13cb832bd9cd"

JAVA_HOME="$(find_java_home)" || {
  echo "✗ 找不到 JDK 17+（Android Gradle Plugin 要求）。装一个或在 Android Studio 里构建。" >&2
  exit 1
}
export JAVA_HOME
ANDROID_HOME="$(find_sdk)" || {
  echo "✗ 找不到 Android SDK，请设置 ANDROID_HOME（或用 Android Studio 构建）。" >&2
  exit 1
}
export ANDROID_HOME

echo "· JAVA_HOME=$JAVA_HOME"
echo "· ANDROID_HOME=$ANDROID_HOME"

./gradlew assembleDebug --console=plain

cp app/build/outputs/apk/debug/app-debug.apk ../../assets/android-agent.apk
echo "· 已更新 assets/android-agent.apk"

# 自动回写 assets/manifest.json 中的 size 与 sha256，省去手动复制
node -e '
const fs = require("node:fs");
const crypto = require("node:crypto");
const apkPath = "../../assets/android-agent.apk";
const manifestPath = "../../assets/manifest.json";
const buf = fs.readFileSync(apkPath);
const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const item = manifest.assets.find((a) => a.filename === "android-agent.apk");
if (item) {
  item.size = buf.length;
  item.sha256 = sha256;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  console.log("· 已自动更新 assets/manifest.json (size=" + buf.length + ", sha256=" + sha256 + ")");
}
'
echo "· 完成：如要公开发布新 APK，请上传 assets/android-agent.apk 到 GitHub Release 资产"
