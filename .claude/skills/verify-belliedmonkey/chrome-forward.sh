#!/bin/sh
# Forward Chrome into the repo launcher (test/layout/chrome.js).
#
# chrome.js picks the binary from CHROME_BIN, then two macOS app paths,
# /usr/bin/google-chrome, and /usr/bin/chromium. It always supplies
# --user-data-dir (a fresh mkdtemp) and --remote-debugging-port=0.
#
# This wrapper only adds the flags a container needs, then the caller's
# arguments. It does not set a user-data-dir or a debugging port. A wrapper
# that pins either of those collapses every run onto one profile.
#
#   export CHROME_BIN="$PWD/.claude/skills/verify-belliedmonkey/chrome-forward.sh"
#   export CHROME_REAL=/usr/bin/google-chrome-stable   # optional
#
# On macOS, leave CHROME_BIN unset when the app bundle is already on
# chrome.js's candidate list.
set -eu
real="${CHROME_REAL:-}"
if [ -z "$real" ]; then
  for c in \
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
    /usr/bin/google-chrome \
    /usr/bin/google-chrome-stable \
    /usr/bin/chromium \
    /usr/bin/chromium-browser
  do
    if [ -x "$c" ]; then
      real=$c
      break
    fi
  done
fi
if [ -z "$real" ]; then
  echo "verify-belliedmonkey: no Chrome binary. Set CHROME_REAL." >&2
  exit 127
fi
# No window server: headless still speaks CDP, which is all the repo's
# Chrome gates use. A machine with DISPLAY keeps the window.
headless=""
if [ -z "${DISPLAY:-}" ] && [ "$(uname)" = "Linux" ]; then
  headless="--headless=new --disable-gpu"
fi
# shellcheck disable=SC2086
exec "$real" --no-sandbox --disable-dev-shm-usage $headless "$@"
