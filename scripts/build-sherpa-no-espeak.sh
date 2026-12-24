#!/usr/bin/env bash
# scripts/build-sherpa-no-espeak.sh — Deterministic zero-espeak / zero-GPL static XCFramework build for sherpa-onnx (BEL-525 Route A).
#
# Why this exists:
#   Upstream prebuilt `sherpa-onnx-v1.13.8-*-static.xcframework.zip` compiles with
#   `-DSHERPA_ONNX_ENABLE_TTS=ON`, statically linking 33 GPL-3.0 `espeak-ng` + `ucd-tools`
#   object files into `SherpaOnnxC`. BelliedMonkey Translator no longer uses `SherpaOnnx`
#   for TTS (TTS runs on pure Rust `PokkaCore` + pure ORT `Paradee`/`Kokoro` + `MLXAudioTTS`
#   + Apple system speech). We keep ALL 6 non-TTS `SherpaOnnx` capabilities intact:
#     1. Silero VAD v5
#     2. SenseVoice / Whisper / Parakeet / Qwen3 offline ASR
#     3. GTCRN-2x online speech denoiser
#     4. CAM++ speaker embedding extractor (`SHERPA_ONNX_ENABLE_SPEAKER_DIARIZATION=ON`)
#     5. Dev optional Whisper SLID
#     6. C API (`SherpaOnnxC.framework`)
#
# Output artifacts (in $OUT_DIR, default .local/sherpa-no-espeak-out):
#   - ios/sherpa-onnx.xcframework
#   - macos/sherpa-onnx.xcframework
#   - sherpa-onnx-v<VER>-no-tts-ios-static.xcframework.zip (+ .sha256)
#   - sherpa-onnx-v<VER>-no-tts-macos-static.xcframework.zip (+ .sha256)
#   - SherpaOnnx-no-tts.swift (+ .sha256)
#   - SHA256SUMS.txt
#
# Mandatory exit gate:
#   Runs `node scripts/verify-no-gpl-deps.js --binary-only --strict-binary` across both
#   generated XCFrameworks and refuses to exit 0 if ANY `espeak` / `espeak_ng` symbol or
#   string is present.
#
# Usage:
#   bash scripts/build-sherpa-no-espeak.sh
#   SHERPA_SRC_DIR=/path/to/sherpa-onnx bash scripts/build-sherpa-no-espeak.sh
#   SHERPA_XCFW_OUT=/tmp/out JOBS=8 bash scripts/build-sherpa-no-espeak.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SHERPA_VERSION="${SHERPA_VERSION:-1.13.8}"
SHERPA_TAG="${SHERPA_TAG:-v${SHERPA_VERSION}}"
SHERPA_REPO_URL="${SHERPA_REPO_URL:-https://github.com/k2-fsa/sherpa-onnx.git}"
IOS_MIN_OS="${IOS_MIN_OS:-16.4}"
MACOS_MIN_OS="${MACOS_MIN_OS:-13.3}"
WORK_DIR="${SHERPA_BUILD_WORK:-$ROOT/.local/sherpa-no-espeak-build}"
OUT_DIR="${SHERPA_XCFW_OUT:-$ROOT/.local/sherpa-no-espeak-out}"
SRC_DIR="${SHERPA_SRC_DIR:-$WORK_DIR/src/sherpa-onnx-${SHERPA_TAG}}"
JOBS="${JOBS:-$(sysctl -n hw.ncpu 2>/dev/null || echo 4)}"

require_tool() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "ERROR: required tool not found in PATH: $1" >&2
    exit 1
  fi
}

for tool in git cmake xcodebuild xcrun lipo libtool plutil zip shasum node python3; do
  require_tool "$tool"
done

mkdir -p "$WORK_DIR" "$OUT_DIR"

echo "==> [1/6] Preparing pinned sherpa-onnx source (${SHERPA_TAG})..."
if [ ! -d "$SRC_DIR/.git" ]; then
  mkdir -p "$(dirname "$SRC_DIR")"
  git clone --depth 1 --branch "$SHERPA_TAG" "$SHERPA_REPO_URL" "$SRC_DIR"
else
  echo "    Reusing existing source checkout: $SRC_DIR"
fi
GIT_REV="$(git -C "$SRC_DIR" rev-parse --short HEAD)"
echo "    Source commit: $GIT_REV (tag target: $SHERPA_TAG)"

COMMON_CMAKE_FLAGS=(
  -DCMAKE_BUILD_TYPE=Release
  -DBUILD_SHARED_LIBS=OFF
  -DSHERPA_ONNX_ENABLE_TTS=OFF
  -DBUILD_PIPER_PHONMIZE_EXE=OFF
  -DBUILD_PIPER_PHONMIZE_TESTS=OFF
  -DBUILD_ESPEAK_NG_EXE=OFF
  -DBUILD_ESPEAK_NG_TESTS=OFF
  -DSHERPA_ONNX_ENABLE_SPEAKER_DIARIZATION=ON
  -DSHERPA_ONNX_ENABLE_C_API=ON
  -DSHERPA_ONNX_ENABLE_BINARY=OFF
  -DSHERPA_ONNX_ENABLE_TESTS=OFF
  -DSHERPA_ONNX_ENABLE_PYTHON=OFF
  -DSHERPA_ONNX_ENABLE_PORTAUDIO=OFF
  -DSHERPA_ONNX_ENABLE_WEBSOCKET=OFF
  -DSHERPA_ONNX_ENABLE_JNI=OFF
  -DSHERPA_ONNX_ENABLE_C_API_EXAMPLES=OFF
  -DSHERPA_ONNX_ENABLE_CHECK=OFF
  -DSHERPA_ONNX_ENABLE_GPU=OFF
)

# Resolve vendored onnxruntime.xcframework (iOS + macOS) so sherpa-onnx CMake never tries
# to download an unsupported iOS tarball. Falls back to main repo vendor dir when run from a worktree.
ORT_VENDOR="${SHERPA_ORT_VENDOR:-}"
if [ -z "$ORT_VENDOR" ]; then
  if [ -d "$ROOT/app/native/vendor/onnxruntime-libs" ]; then
    ORT_VENDOR="$ROOT/app/native/vendor/onnxruntime-libs"
  else
    MAIN_ROOT="$(git -C "$ROOT" rev-parse --git-common-dir 2>/dev/null | sed 's|/\.git$||' || true)"
    if [ -n "$MAIN_ROOT" ] && [ -d "$MAIN_ROOT/app/native/vendor/onnxruntime-libs" ]; then
      ORT_VENDOR="$MAIN_ROOT/app/native/vendor/onnxruntime-libs"
    fi
  fi
fi
ORT_IOS_XCFW="${ORT_VENDOR}/ios/onnxruntime.xcframework"
ORT_MACOS_XCFW="${ORT_VENDOR}/macos/onnxruntime.xcframework"
if [ ! -d "$ORT_IOS_XCFW" ] || [ ! -d "$ORT_MACOS_XCFW" ]; then
  echo "ERROR: onnxruntime.xcframework not found under $ORT_VENDOR (run node scripts/fetch-native-deps.js first)" >&2
  exit 1
fi

# Merge all sherpa-onnx static archives for a single build dir into one static library,
# excluding onnxruntime (linked separately via onnxruntime-libs SwiftPM package) and
# hard-failing if any espeak / ucd-tools / piper archive was accidentally produced.
merge_slice_archive() {
  local build_dir="$1"
  local out_lib="$2"

  local forbidden
  forbidden="$(find "$build_dir" -type f \( -name '*espeak*' -o -name '*ucd*' -o -name '*piper*' \) 2>/dev/null || true)"
  if [ -n "$forbidden" ]; then
    echo "ERROR: Forbidden GPL/TTS artifact detected in $build_dir:" >&2
    echo "$forbidden" >&2
    exit 1
  fi

  local libs=()
  while IFS= read -r lib; do
    libs+=("$lib")
  done < <(
    find "$build_dir" -type f -name 'lib*.a' \
      ! -name 'libonnxruntime*' \
      ! -path '*/CMakeFiles/*' \
      | LC_ALL=C sort
  )

  if [ "${#libs[@]}" -eq 0 ]; then
    echo "ERROR: No static libraries (*.a) produced in $build_dir" >&2
    exit 1
  fi

  mkdir -p "$(dirname "$out_lib")"
  echo "    Merging ${#libs[@]} static archive(s) -> $out_lib"
  libtool -static -o "$out_lib" "${libs[@]}"
}

build_ios_slice() {
  local name="$1"
  local platform_flag="$2"   # OS64 | SIMULATORARM64 | SIMULATOR64
  local ort_slice="$3"       # ios-arm64 | ios-arm64_x86_64-simulator
  local bdir="$WORK_DIR/build-${name}"

  echo "==> Building iOS slice: ${name} (PLATFORM=${platform_flag}, minOS=${IOS_MIN_OS})..."
  SHERPA_ONNXRUNTIME_LIB_DIR="${ORT_IOS_XCFW}/${ort_slice}" \
  SHERPA_ONNXRUNTIME_INCLUDE_DIR="${ORT_IOS_XCFW}/${ort_slice}/onnxruntime.framework/Headers" \
  cmake -S "$SRC_DIR" -B "$bdir" \
    "${COMMON_CMAKE_FLAGS[@]}" \
    -DCMAKE_TOOLCHAIN_FILE="$SRC_DIR/toolchains/ios.toolchain.cmake" \
    -DPLATFORM="$platform_flag" \
    -DENABLE_BITCODE=0 \
    -DENABLE_ARC=1 \
    -DENABLE_VISIBILITY=0 \
    -DDEPLOYMENT_TARGET="$IOS_MIN_OS" \
    -DCMAKE_INSTALL_PREFIX="$bdir/install"

  cmake --build "$bdir" --parallel "$JOBS" --target sherpa-onnx-c-api
  merge_slice_archive "$bdir" "$WORK_DIR/libs/${name}/libSherpaOnnxC.a"
}

build_macos_slice() {
  local name="$1"
  local arch="$2"
  local bdir="$WORK_DIR/build-${name}"
  local sysroot
  sysroot="$(xcrun --sdk macosx --show-sdk-path)"

  echo "==> Building macOS slice: ${name} (arch=${arch}, minOS=${MACOS_MIN_OS})..."
  SHERPA_ONNXRUNTIME_LIB_DIR="${ORT_MACOS_XCFW}/macos-arm64_x86_64" \
  SHERPA_ONNXRUNTIME_INCLUDE_DIR="${ORT_MACOS_XCFW}/macos-arm64_x86_64/onnxruntime.framework/Headers" \
  cmake -S "$SRC_DIR" -B "$bdir" \
    "${COMMON_CMAKE_FLAGS[@]}" \
    -DCMAKE_OSX_SYSROOT="$sysroot" \
    -DCMAKE_OSX_ARCHITECTURES="$arch" \
    -DCMAKE_OSX_DEPLOYMENT_TARGET="$MACOS_MIN_OS" \
    -DCMAKE_INSTALL_PREFIX="$bdir/install"

  cmake --build "$bdir" --parallel "$JOBS" --target sherpa-onnx-c-api
  merge_slice_archive "$bdir" "$WORK_DIR/libs/${name}/libSherpaOnnxC.a"
}

make_framework() {
  local fw_dir="$1"
  local lib_path="$2"
  local platform="$3" # ios | ios-sim | macos

  rm -rf "$fw_dir"
  mkdir -p "$fw_dir/Headers/sherpa-onnx/c-api" "$fw_dir/Modules"
  cp "$lib_path" "$fw_dir/SherpaOnnxC"
  cp "$SRC_DIR/sherpa-onnx/c-api/c-api.h" "$fw_dir/Headers/sherpa-onnx/c-api/c-api.h"
  if [ -f "$SRC_DIR/sherpa-onnx/c-api/cxx-api.h" ]; then
    cp "$SRC_DIR/sherpa-onnx/c-api/cxx-api.h" "$fw_dir/Headers/sherpa-onnx/c-api/cxx-api.h"
  fi

  cat > "$fw_dir/Modules/module.modulemap" <<'MODULEMAP'
framework module SherpaOnnxC {
  umbrella header "sherpa-onnx/c-api/c-api.h"
  export *
  module * { export * }
}
MODULEMAP

  local min_key="MinimumOSVersion"
  local min_val="$IOS_MIN_OS"
  local supported_platform="iPhoneOS"
  if [ "$platform" = "ios-sim" ]; then
    supported_platform="iPhoneSimulator"
  elif [ "$platform" = "macos" ]; then
    min_key="LSMinimumSystemVersion"
    min_val="$MACOS_MIN_OS"
    supported_platform="MacOSX"
  fi

  cat > "$fw_dir/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>SherpaOnnxC</string>
  <key>CFBundleIdentifier</key>
  <string>org.k2fsa.SherpaOnnxC</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>SherpaOnnxC</string>
  <key>CFBundlePackageType</key>
  <string>FMWK</string>
  <key>CFBundleShortVersionString</key>
  <string>${SHERPA_VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${SHERPA_VERSION}</string>
  <key>CFBundleSupportedPlatforms</key>
  <array>
    <string>${supported_platform}</string>
  </array>
  <key>${min_key}</key>
  <string>${min_val}</string>
</dict>
</plist>
PLIST
  plutil -lint "$fw_dir/Info.plist" >/dev/null

  # macOS frameworks require a versioned bundle (Versions/A/... + symlinks);
  # shallow bundles fail Xcode Validate and Mac App Store submission.
  if [ "$platform" = "macos" ]; then
    mkdir -p "$fw_dir/Versions/A/Resources"
    mv "$fw_dir/Headers" "$fw_dir/Versions/A/Headers"
    mv "$fw_dir/Modules" "$fw_dir/Versions/A/Modules"
    mv "$fw_dir/Info.plist" "$fw_dir/Versions/A/Resources/Info.plist"
    mv "$fw_dir/SherpaOnnxC" "$fw_dir/Versions/A/SherpaOnnxC"
    ln -s A "$fw_dir/Versions/Current"
    ln -s Versions/Current/Headers "$fw_dir/Headers"
    ln -s Versions/Current/Modules "$fw_dir/Modules"
    ln -s Versions/Current/Resources "$fw_dir/Resources"
    ln -s Versions/Current/SherpaOnnxC "$fw_dir/SherpaOnnxC"
  fi
}

echo "==> [2/6] Compiling static libraries with -DSHERPA_ONNX_ENABLE_TTS=OFF..."
build_ios_slice "ios-arm64" "OS64" "ios-arm64"
build_ios_slice "ios-sim-arm64" "SIMULATORARM64" "ios-arm64_x86_64-simulator"
build_ios_slice "ios-sim-x86_64" "SIMULATOR64" "ios-arm64_x86_64-simulator"
build_macos_slice "macos-arm64" "arm64"
build_macos_slice "macos-x86_64" "x86_64"

echo "==> [3/6] Creating fat simulator & universal macOS static archives..."
mkdir -p "$WORK_DIR/libs/ios-sim-fat" "$WORK_DIR/libs/macos-universal"
lipo -create \
  "$WORK_DIR/libs/ios-sim-arm64/libSherpaOnnxC.a" \
  "$WORK_DIR/libs/ios-sim-x86_64/libSherpaOnnxC.a" \
  -output "$WORK_DIR/libs/ios-sim-fat/libSherpaOnnxC.a"
lipo -create \
  "$WORK_DIR/libs/macos-arm64/libSherpaOnnxC.a" \
  "$WORK_DIR/libs/macos-x86_64/libSherpaOnnxC.a" \
  -output "$WORK_DIR/libs/macos-universal/libSherpaOnnxC.a"

echo "==> [4/6] Assembling SherpaOnnxC.framework & XCFrameworks..."
make_framework "$WORK_DIR/fw/ios-arm64/SherpaOnnxC.framework" "$WORK_DIR/libs/ios-arm64/libSherpaOnnxC.a" "ios"
make_framework "$WORK_DIR/fw/ios-sim/SherpaOnnxC.framework" "$WORK_DIR/libs/ios-sim-fat/libSherpaOnnxC.a" "ios-sim"
make_framework "$WORK_DIR/fw/macos/SherpaOnnxC.framework" "$WORK_DIR/libs/macos-universal/libSherpaOnnxC.a" "macos"

IOS_XCFW="$OUT_DIR/ios/sherpa-onnx.xcframework"
MACOS_XCFW="$OUT_DIR/macos/sherpa-onnx.xcframework"
rm -rf "$IOS_XCFW" "$MACOS_XCFW"
mkdir -p "$OUT_DIR/ios" "$OUT_DIR/macos"

xcodebuild -create-xcframework \
  -framework "$WORK_DIR/fw/ios-arm64/SherpaOnnxC.framework" \
  -framework "$WORK_DIR/fw/ios-sim/SherpaOnnxC.framework" \
  -output "$IOS_XCFW"

xcodebuild -create-xcframework \
  -framework "$WORK_DIR/fw/macos/SherpaOnnxC.framework" \
  -output "$MACOS_XCFW"

echo "==> [5/6] Packaging deterministic zips, SHA-256s, and TTS-free SherpaOnnx.swift..."
IOS_ZIP="$OUT_DIR/sherpa-onnx-v${SHERPA_VERSION}-no-tts-ios-static.xcframework.zip"
MACOS_ZIP="$OUT_DIR/sherpa-onnx-v${SHERPA_VERSION}-no-tts-macos-static.xcframework.zip"
rm -f "$IOS_ZIP" "$MACOS_ZIP"

(cd "$OUT_DIR/ios" && zip -ryq "$IOS_ZIP" sherpa-onnx.xcframework)
(cd "$OUT_DIR/macos" && zip -ryq "$MACOS_ZIP" sherpa-onnx.xcframework)

# Strip OfflineTts / TtsCallback declarations from upstream SherpaOnnx.swift so SwiftPM
# compiles cleanly against -DSHERPA_ONNX_ENABLE_TTS=OFF C headers.
SWIFT_OUT="$OUT_DIR/SherpaOnnx-no-tts.swift"
python3 - "$SRC_DIR/swift-api-examples/SherpaOnnx.swift" "$SWIFT_OUT" <<'PY'
import re
import sys

src_path, dst_path = sys.argv[1], sys.argv[2]
with open(src_path, 'r', encoding='utf-8') as f:
    src = f.read()

# Drop top-level TTS wrapper classes / factory functions / callbacks that reference
# SherpaOnnxOfflineTts* C structs hidden when SHERPA_ONNX_ENABLE_TTS=OFF.
lines = src.splitlines(keepends=True)
out = []
i = 0
n = len(lines)
# Strip the entire `// offline tts` section up to `// spoken language identification`
# so multi-line function parameter lists and TTS callback typedefs are removed cleanly.
in_tts_section = False
while i < n:
    line = lines[i]
    if re.match(r'^\s*//\s*offline tts\b', line, re.I):
        in_tts_section = True
        i += 1
        continue
    if in_tts_section:
        if re.match(r'^\s*//\s*spoken language identification\b', line, re.I):
            in_tts_section = False
            out.append(line)
        i += 1
        continue
    out.append(line)
    i += 1

cleaned = ''.join(out)
if re.search(r'SherpaOnnxOfflineTts|sherpaOnnxOfflineTts|SherpaOnnxGeneratedAudio|TtsCallback', cleaned):
    sys.stderr.write('ERROR: residual OfflineTts reference detected in SherpaOnnx-no-tts.swift.\n')
    sys.exit(1)

with open(dst_path, 'w', encoding='utf-8') as f:
    f.write(cleaned)
PY

IOS_SHA="$(shasum -a 256 "$IOS_ZIP" | awk '{print $1}')"
MACOS_SHA="$(shasum -a 256 "$MACOS_ZIP" | awk '{print $1}')"
SWIFT_SHA="$(shasum -a 256 "$SWIFT_OUT" | awk '{print $1}')"

printf '%s  %s\n' "$IOS_SHA" "$(basename "$IOS_ZIP")" > "${IOS_ZIP}.sha256"
printf '%s  %s\n' "$MACOS_SHA" "$(basename "$MACOS_ZIP")" > "${MACOS_ZIP}.sha256"
printf '%s  %s\n' "$SWIFT_SHA" "$(basename "$SWIFT_OUT")" > "${SWIFT_OUT}.sha256"
cat "${IOS_ZIP}.sha256" "${MACOS_ZIP}.sha256" "${SWIFT_OUT}.sha256" > "$OUT_DIR/SHA256SUMS.txt"

echo "==> [6/6] Running mandatory zero-GPL binary gate (--binary-only --strict-binary)..."
node "$ROOT/scripts/verify-no-gpl-deps.js" \
  --binary-only \
  --strict-binary \
  --binary "$IOS_XCFW" \
  --binary "$MACOS_XCFW"

echo ""
echo "✓ Zero-espeak sherpa-onnx v${SHERPA_VERSION} XCFrameworks built & verified CLEAN:"
cat "$OUT_DIR/SHA256SUMS.txt"
echo ""
echo "Next step: upload zips + SherpaOnnx-no-tts.swift to GitHub Releases and update SHA-256 pins in scripts/fetch-native-deps.js."
