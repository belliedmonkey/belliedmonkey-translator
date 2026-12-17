# App Podcast Mode, iOS Live Activity & iOS System Translation (Matrix Row 9)

This recipe covers two App-only surfaces plus Matrix Row 9 (`docs/verification-spec.md` §1):
1. **App Podcast Mode (`#app-drive`, `src/app/driving-view.jsx` + `src/app/driving-model.js`):** hands-free sequential audio playback of speakable text cards from the user's learning deck. It is strictly a read-only player (zero review rows, zero scheduler mutations), preloads speech chunks using a single `LearnStore.audioKeys()` batch lookup (`BEL-363` / `BEL-367`, zero duplicate TTS requests on cache hit), displays text at all times, exposes `#app-drive-explain` only while paused, and updates/clears Now Playing artwork & metadata cleanly on exit (`§0.4.0`).
2. **iOS Dynamic Island Live Activity (`app/native/widget/LiveActivity.swift`, `MTPodcastAttributes` / `MTPodcastActivity`):** mirrors the active Podcast card (`title`, `subtitle`, `progress`, `playing`) on the iOS Lock Screen and Dynamic Island (expanded, compact leading mascot + trailing `i / n`, minimal mascot) and ends cleanly on `#app-drive-back`.
3. **iOS System Default Translation Extension (`app/native/translate-ext/TranslateExt.swift`, Matrix Row 9, `com.apple.public.translation-ui-provider`):** lets iOS users pick BelliedMonkey Translator as their system-wide **Default Translation App** (`#sec-systrans` / `#g-systrans`), renders `MTTranslateSheet` with immediate source text, loading/slow feedback, Gate J-2 path-specific privacy disclosure (`sys_disclose_direct` vs `sys_disclose_grant`), conditional `allowsReplacement` Replace action, 16k chunking guard (`BEL-429`), and App Group handoff inbox (`npm run test:inbox`).

## Sub-features

- `app-podcast-playback` enters `#app-drive` via `#app-drive-start` on `#signed-in` (or shows `#app-drive-need-tts` + `#app-drive-need-tts-go` when TTS is unconfigured), displays `#app-drive-progress`, `#app-drive-text`, `#app-drive-tr`, and `#app-drive-notes`, speaks sentence chunks sequentially with clear inter-sentence pauses (`#555`), controls playback via `#app-drive-pause`, `#app-drive-next`, `#app-drive-repeat`, and `#app-drive-mode` (without interrupting active speech), shows `#app-drive-explain` (`🔍 解析这句`) **only when paused**, and exits cleanly via `#app-drive-back` (stopping TTS & clearing Now Playing).
- `app-podcast-preload-cache` preloads upcoming deck cards via `LearnStore.audioKeys()` batch check (`BEL-363`) and hits local audio cache with **0 duplicate cloud TTS requests** when replaying or stepping through preloaded cards (`BEL-367`).
- `ios-podcast-live-activity` starts `MTPodcastActivity` on iOS when Podcast mode begins, renders Lock Screen banner + Dynamic Island compact (`MTMascot` + `i / n`) / expanded (`title` + `subtitle` + `progress`), updates on card advance, and dismisses the Live Activity on `#app-drive-back`.
- `ios-system-translation-ext` configures `#sec-systrans` (`#g-systrans`, `#systrans-state`, `#systrans-steps`, `#systrans-capture`) inside iOS Settings, translates selected text from any iOS host app (Safari / Notes) inside `MTTranslateSheet` without truncating long inputs (`BEL-429`), shows `sys_disclose_direct` (BYOK) or `sys_disclose_grant` (free credit) per Gate J-2, hides **Replace** when `allowsReplacement == false` (Safari) and shows it when `true` (Notes), and drains captured items through the App Group handoff inbox (`npm run test:inbox`).

## How to get to it (user POV)

- **macOS / iOS App — Podcast Mode:**
  - Sign in (`#signed-in`), ensure at least 1 speakable text card exists in the learning deck and a TTS engine (`device` / `browser` / cloud BYOK) is ready, then click/tap **播客模式** (`#app-drive-start`) under the `.modes` section.
  - Use **暂停 / 继续** (`#app-drive-pause`), **下一张** (`#app-drive-next`), **再听一遍** (`#app-drive-repeat`), **播放顺序** (`#app-drive-mode`), paused-only **解析这句** (`#app-drive-explain`), and **← 返回** (`#app-drive-back`).
- **Physical iPhone — Dynamic Island & System Default Translation (Matrix Row 9):**
  - During iPhone Podcast playback, swipe to Home Screen or lock screen to observe Dynamic Island / Lock Screen `MTPodcastActivity`, then return and tap `#app-drive-back` to verify teardown.
  - In iOS **Settings › Apps › Default Apps › Translation**, select **BelliedMonkey Translator**; in Apple Notes or Safari, select text → **Translate** to open `MTTranslateSheet`, and inspect `#sec-systrans` inside App Settings.

## Driving it with macos-harness.mjs, ios-runner, cua-driver, and av-record.mjs

Preconditions:

- `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/doctor.mjs --surface macos --app "<APP>"` (and `--surface iphone` for iOS Live Activity / Matrix Row 9 passes) passes; `single_copy_ban17` clean.
- `OUT_ABS="$(OUT=".local/verify-app/$(date +%Y%m%d-%H%M%S)-podcast-sys"; mkdir -p "$OUT" && cd "$OUT" && pwd)"` exists; companion automated gates `env -u NODE_OPTIONS npm run test:learn` and `env -u NODE_OPTIONS npm run test:inbox` pass.
- **macOS App — Live Podcast Playback & Synchronized Audio (`app-podcast-playback`, `app-podcast-preload-cache`):**
  1. Launch verified Debug `.app` with host speakers temporarily unmuted (`SUP-08` restored on `stop`):
     ```bash
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/macos-harness.mjs start \
       --out "$OUT_ABS" --app "<APP>" --auth token-seed --skip-firstrun --unmute --volume 35 --window-size 1040,820
     ```
  2. If the test account's local learning deck is empty, seed 2–3 speakable EN→ZH test cards into `LearnStore` (via `macos-harness.mjs eval`) and refresh Home counts so `#app-drive-start` is visible (`#app-drive-need-tts` hidden). Confirm `ttsMode` / TTS engine is ready.
  3. Start synchronized video + system audio capture:
     ```bash
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs start \
       --out "$OUT_ABS" --audio system --window <WID> --label "macos-podcast"
     ```
  4. Click `#app-drive-start` via `macos-harness.mjs click --out "$OUT_ABS" --selector '#app-drive-start' --delivery foreground` → confirm Top-Level View Exclusivity (`#app-drive` visible, `#signed-in` hidden), `#app-drive-text` / `#app-drive-tr` populated, audible TTS plays, and `#app-drive-explain` is **hidden** while playing.
  5. Click `#app-drive-pause` → confirm audio stops immediately and `#app-drive-explain` (`🔍 解析这句`) becomes visible; click `#app-drive-mode` → confirm playback mode label cycles without error; click `#app-drive-next` → confirm card advances (`#app-drive-progress` increments); click `#app-drive-repeat` → confirm cache-hit replay with **0** unexpected error banners; click `#app-drive-back` → confirm immediate audio stop and clean return to `#signed-in`.
  6. Cross-check durable state via `macos-harness.mjs eval --out "$OUT_ABS" --js 'JSON.stringify({visible:[...document.querySelectorAll("main > section")].filter(s=>!s.hidden).map(s=>s.id),status:document.getElementById("app-drive-status")?.textContent||""})'` and confirm `LearnStore.allReviews()` count did **not** change (read-only player invariant).
  7. Stop recording and app cleanly (`av-record.mjs stop --out "$OUT_ABS" --fps 2 --expect-audio --expect-motion` + `macos-harness.mjs stop --out "$OUT_ABS"`).
- **Physical iPhone — Dynamic Island & System Translation (Matrix Row 9):**
  - Drive Podcast entry on physical iPhone via `tools/ios-runner` `testDrive` + QuickTime viewfinder (`Mic = None`) + `av-record.mjs --audio mic` (matching `features/iphone-app-live.md`); inspect Lock Screen / Dynamic Island transitions visually on QuickTime.
  - Because iOS `com.apple.public.translation-ui-provider` (`TranslateExt`) requires system-level Default Translation App selection in iOS Settings and cross-app text selection inside Safari/Notes outside our bundle's XCUITest sandbox, run a human-assisted QuickTime A/V capture on physical iPhone for release sign-off, or report **`verified-unreachable` / `documented-not-run`** honestly alongside `npm run test:inbox` + `swiftc -typecheck` on `app/native/translate-ext/*.swift` when no matching signed iOS build is installed.
- **Stage A functional cross-check:** Confirm `av-report.json` has `ok: true` (`AUDIO_SILENT` absent on macOS Podcast run, `reviewCount` unchanged, `visibleCount === 1`, zero duplicate TTS requests during cache-hit replay).
- **Stage B sensory audit:** Call `read_file` on `$OUT_ABS/review.mp4`, `$OUT_ABS/contact-sheet.png`, `$OUT_ABS/audio-waveform.png`, and transition frames. Listen end-to-end for clear sentence pacing (no head/tail clipping or overlapping utterances), instant silence on `#app-drive-pause` and `#app-drive-back`, clean appearance of `#app-drive-explain` only in paused state, and zero stale Now Playing state. Write findings to `$OUT_ABS/sensory-audit.md`.

## Gotchas

- **Product name is「播客模式」, code prefix is `drive`:** `#app-drive*`, `driving-model.js`, and `drivePlaybackMode` are the App Podcast Mode; `extension/content/content-podcast.js` is the browser extension's Web Podcast subtitle translator — never confuse the two.
- **`#app-drive` is read-only by design:** Podcast mode intentionally never writes review grades, `lastSeenAt`, or scheduler updates; verifying `LearnStore.allReviews()` is unchanged is a required Stage A invariant.
- **Empty deck hides or blocks `#app-drive-start`:** On a clean `+verify` test account with 0 cards, `#app-drive-start` has nothing to play (`#app-drive-status` reports empty deck); seed speakable text cards first (never seed media-only pointer cards without text).
- **Live Activity (`MTPodcastActivity`) and `TranslateExt` are iOS-only targets:** They do not exist in the macOS `.app` target; macOS runs prove `#app-drive` player/TTS/cache/UI parity, while Dynamic Island and Matrix Row 9 must be marked `N/A` on macOS and reported separately for iOS (TST-03 / TST-04).
- **First build carrying `TranslateExt` requires Xcode account signing (`DEFAULT_TRANSLATION_APP` + `APP_GROUPS`):** Check `codesign -d --entitlements` across main App + Safari extension + Translate extension per `docs/release-checklist.md` Gate J-2.
