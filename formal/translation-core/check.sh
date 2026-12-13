#!/usr/bin/env bash
# Reproducible runner for the BelliedMonkey TranslationCore TLA+ model.
# Pinned to tla2tools.jar v1.7.4 (TLC 2.19) + Java 11+.
#
# Usage:
#   bash formal/translation-core/check.sh            # check all 5 invariants + replay real-code proofs
#   bash formal/translation-core/check.sh --replay   # run only the Node real-code regression replay

set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SPEC="$DIR/TranslationCore.tla"
CFG="$DIR/TranslationCore.cfg"

case "${1:-}" in
  --replay)
    exec node "$DIR/replay-findings.js"
    ;;
  ""|--all)
    ;;
  *)
    echo "Usage: bash formal/translation-core/check.sh [--all|--replay]" >&2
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

META_DIR="$(mktemp -d "${TMPDIR:-/tmp}/tlc-translationcore.XXXXXX")"
trap 'rm -rf "$META_DIR"' EXIT

echo "==> Running TLC (all 5 invariants) on $SPEC with $CFG"
"$JAVA_BIN" -XX:+UseParallelGC -cp "$JAR" tlc2.TLC \
  -workers 1 -fp 0 -metadir "$META_DIR" \
  -config "$CFG" "$SPEC"

echo ""
echo "==> Verifying all 5 properties against real translation-core.js"
node "$DIR/replay-findings.js"
