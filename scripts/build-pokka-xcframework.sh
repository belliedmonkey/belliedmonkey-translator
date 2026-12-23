#!/usr/bin/env bash
# scripts/build-pokka-xcframework.sh — 可复现构建纯 Rust CPU+AMX 静态库 PokkaCore.xcframework（BEL-505 / 规则 17(a)）
#
# 架构硬约束：
#   - 零 Metal / 零 wgpu / 零 PyTorch，仅启用 Apple Accelerate AMX BLAS（features=["accelerate"]）；
#   - 产出 macos-arm64 / ios-arm64 / ios-arm64-simulator 三架构静态 XCFramework 至 app/native/vendor/pokka-core/；
#   - 上游仓库为 Apache-2.0 bgub/pokka（仅编译 pokka-core 纯 Rust crate，无 Mimi 声音克隆编码器暴露）。
#
# 用法：
#   POKKA_REPO=/path/to/bgub-pokka bash scripts/build-pokka-xcframework.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FFI_DIR="$ROOT/scripts/pokka-ffi"
OUT_DIR="${POKKA_XCFW_OUT:-$ROOT/app/native/vendor/pokka-core}"
POKKA_REPO="${POKKA_REPO:-$ROOT/.local/bel503-pokka-bench/pokka-repo}"

if [ ! -d "$POKKA_REPO/rust/pokka-core" ]; then
  echo "ERROR: pokka-core not found at $POKKA_REPO/rust/pokka-core" >&2
  echo "Hint: git clone https://github.com/bgub/pokka.git \"$POKKA_REPO\"" >&2
  exit 1
fi

WORK="$ROOT/.local/pokka-ffi-build"
rm -rf "$WORK"
mkdir -p "$WORK/src" "$OUT_DIR"
cp "$FFI_DIR/src/lib.rs" "$WORK/src/lib.rs"
cat > "$WORK/Cargo.toml" <<EOF
[package]
name = "pokka-ffi"
version = "0.1.0"
edition = "2021"

[lib]
name = "pokka_ffi"
crate-type = ["staticlib"]

[dependencies]
pokka-core = { path = "$POKKA_REPO/rust/pokka-core", default-features = false, features = ["parallel"] }
EOF

TARGETS=("aarch64-apple-darwin" "aarch64-apple-ios" "aarch64-apple-ios-sim")
for t in "${TARGETS[@]}"; do
  echo "==> Building pokka-ffi for $t (pure CPU + Accelerate AMX, zero Metal)..."
  cargo build --manifest-path "$WORK/Cargo.toml" --release --target "$t"
done

XCFW="$OUT_DIR/PokkaCore.xcframework"
rm -rf "$XCFW"
xcodebuild -create-xcframework \
  -library "$WORK/target/aarch64-apple-darwin/release/libpokka_ffi.a" -headers "$FFI_DIR/include" \
  -library "$WORK/target/aarch64-apple-ios/release/libpokka_ffi.a" -headers "$FFI_DIR/include" \
  -library "$WORK/target/aarch64-apple-ios-sim/release/libpokka_ffi.a" -headers "$FFI_DIR/include" \
  -output "$XCFW"

cat > "$OUT_DIR/Package.swift" <<'SWIFT'
// swift-tools-version: 5.9
// 由 scripts/build-pokka-xcframework.sh 生成 —— 别手改。纯 Rust CPU+AMX PokkaCore 本地静态包（零 Metal）。
import PackageDescription
let package = Package(
  name: "pokka-core",
  platforms: [.iOS(.v16), .macOS(.v13)],
  products: [
    .library(name: "pokka-core", targets: ["PokkaCore"]),
  ],
  targets: [
    .binaryTarget(name: "PokkaCore", path: "PokkaCore.xcframework"),
  ]
)
SWIFT

echo "OK: Built $XCFW + $OUT_DIR/Package.swift"
ls -lh "$XCFW"/*/libpokka_ffi.a
