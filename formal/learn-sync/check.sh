#!/usr/bin/env bash
# Reproducible runner for the BelliedMonkey learning-sync TLA+ model.
# Pinned to tla2tools.jar v1.7.4 (TLC 2.19) + Java 11+.
#
# Usage:
#   bash formal/learn-sync/check.sh            # check all 6 invariants + replay real-code proofs
#   bash formal/learn-sync/check.sh --replay   # run only the Node real-code regression replay

set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SPEC="$DIR/LearnSync.tla"
CFG="$DIR/LearnSync.cfg"
MIXED_CFG="$DIR/LearnSyncQuotaMixed.cfg"

case "${1:-}" in
  --replay)
    exec node "$DIR/replay-findings.js"
    ;;
  ""|--all)
    ;;
  *)
    echo "Usage: bash formal/learn-sync/check.sh [--all|--replay]" >&2
    exit 2
    ;;
esac

TLC_VER="1.7.4"
TLC_SHA256="936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
TLC_URL="https://github.com/tlaplus/tlaplus/releases/download/v${TLC_VER}/tla2tools.jar"
JAR="${TLA2TOOLS:-$HOME/.cache/tlaplus/tla2tools-${TLC_VER}.jar}"
JAVA_BIN="${JAVA:-java}"

if [ ! -f "$JAR" ]; then
  cat >&2 <<EOF
tla2tools.jar v${TLC_VER} not found at: $JAR
Install it once with:
  curl --create-dirs -fsSL -o "$HOME/.cache/tlaplus/tla2tools-${TLC_VER}.jar" "$TLC_URL"
Or set TLA2TOOLS=/path/to/tla2tools.jar
EOF
  exit 2
fi

if command -v shasum >/dev/null 2>&1; then
  ACTUAL_SHA="$(shasum -a 256 "$JAR" | awk '{print $1}')"
  if [ "$ACTUAL_SHA" != "$TLC_SHA256" ]; then
    echo "Checksum mismatch for $JAR (expected $TLC_SHA256, got $ACTUAL_SHA)" >&2
    exit 2
  fi
fi

META_DIR="$(mktemp -d "${TMPDIR:-/tmp}/tlc-learnsync.XXXXXX")"
trap 'rm -rf "$META_DIR"' EXIT

echo "==> Running TLC (all 6 invariants, full protocol) on $SPEC with $CFG"
"$JAVA_BIN" -XX:+UseParallelGC -cp "$JAR" tlc2.TLC \
  -workers auto -fp 0 -metadir "$META_DIR/full" \
  -config "$CFG" "$SPEC"

echo ""
echo "==> Running TLC (all 6 invariants, 2-card mixed 50 MB quota) on $SPEC with $MIXED_CFG"
"$JAVA_BIN" -XX:+UseParallelGC -cp "$JAR" tlc2.TLC \
  -workers auto -fp 0 -metadir "$META_DIR/mixed" \
  -config "$MIXED_CFG" "$SPEC"

echo ""
echo "==> Verifying all 6 properties against real JS modules"
node "$DIR/replay-findings.js"
