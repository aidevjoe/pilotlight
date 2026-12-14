#!/usr/bin/env bash
# Build the Pilotlight Android Helper APK (on-device PP-OCRv6 tiny + wireless ADB keepalive)
# and overwrite assets/android-agent.apk.
#
#   ./services/android-agent/build-apk.sh
#
# Models are downloaded from PaddlePaddle's official ModelScope repository with SHA-256 verification.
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
      echo "· Model asset ready: $target"
      return 0
    fi
    echo "· Checksum mismatch (model source updated), re-downloading: $name"
    rm -f "$target"
  fi
  echo "· Downloading official PaddlePaddle PP-OCRv6 tiny asset: $url"
  curl -fL --retry 3 --connect-timeout 15 -o "$target.tmp" "$url"
  local dl_sha
  dl_sha="$(shasum -a 256 "$target.tmp" | awk '{print $1}')"
  if [[ "$dl_sha" != "$expected_sha" ]]; then
    rm -f "$target.tmp"
    echo "✗ SHA-256 verification failed: $name (got $dl_sha, expected $expected_sha)" >&2
    exit 1
  fi
  mv "$target.tmp" "$target"
  echo "· Verified: $target"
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

# Remove legacy PP-OCRv4 models so they are not bundled into the APK
rm -f "$MODEL_DIR"/ch_PP-OCRv4_*.onnx "$MODEL_DIR"/ppocr_keys_v1.txt

# Official PaddlePaddle ONNX exports (ModelScope mirror)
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
  echo "✗ JDK 17+ not found (required by Android Gradle Plugin). Install JDK 17+ or build in Android Studio." >&2
  exit 1
}
export JAVA_HOME
ANDROID_HOME="$(find_sdk)" || {
  echo "✗ Android SDK not found. Set ANDROID_HOME or build in Android Studio." >&2
  exit 1
}
export ANDROID_HOME

echo "· JAVA_HOME=$JAVA_HOME"
echo "· ANDROID_HOME=$ANDROID_HOME"

./gradlew assembleDebug --console=plain

cp app/build/outputs/apk/debug/app-debug.apk ../../assets/android-agent.apk
echo "· Updated assets/android-agent.apk"

# Automatically update version, size and sha256 in assets/manifest.json
node -e '
const fs = require("node:fs");
const crypto = require("node:crypto");
const apkPath = "../../assets/android-agent.apk";
const manifestPath = "../../assets/manifest.json";
const gradlePath = "app/build.gradle";
const buf = fs.readFileSync(apkPath);
const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
const gradleText = fs.readFileSync(gradlePath, "utf8");
const verMatch = /versionName\s+["\x27]([^"\x27]+)["\x27]/.exec(gradleText);
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const item = manifest.assets.find((a) => a.filename === "android-agent.apk");
if (item) {
  if (verMatch?.[1]) {
    item.version = verMatch[1];
    item.tag = "agent-v" + verMatch[1];
  }
  item.size = buf.length;
  item.sha256 = sha256;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  console.log("· Updated assets/manifest.json (version=" + item.version + ", tag=" + item.tag + ", size=" + buf.length + ", sha256=" + sha256 + ")");
}
'
echo "· Done. To publish a new APK release, upload assets/android-agent.apk to GitHub Release assets."
