# Chrome Extension YouTube Desktop Subtitles

On desktop YouTube (`youtube.com/watch?v=...`), BelliedMonkey Translator injects a floating circular terracotta **译** button (`#mt-yt-btn`, `40×40px`, `position:fixed; right:18px; bottom:150px` above `#mt-fab`) independent from the webpage FAB (`#mt-fab`, UX-07). Subtitles start OFF on every load (UX-06). Clicking `#mt-yt-btn` opens the synchronous pure-DOM menu **`#mt-yt-menu`** (BEL-277 static IIFE, Trusted-Types safe); clicking row 1 (**开启视频字幕翻译**) enables subtitle capture (`yt-hook.js` MAIN-world fetch/XHR interceptor + `yt-timedtext-observer.js` Resource Timing observer, EF-1 ≤3 fetches/video), suppresses display during ads (`#325`) and before main playback starts (`#345`, `currentTime > 0`), hides native YouTube captions (`#mt-yt-style`), and renders a centered 1-line-per-language bilingual overlay **`#mt-yt-overlay`** (ID only; children `.mt-yt-orig` / `.mt-yt-trans`) inside `#movie_player` at `bottom: 11%` with 60s sliding-window pre-translation, dynamic paging, and desktop fullscreen support (UX-08, UX-09, UX-10, DEV-22).

*(Scope boundary per TST-03/TST-04: this recipe covers **desktop `youtube.com/watch` subtitles only**. YouTube `/embed/` iframes, Twitter/X `#mt-tw-*` HLS-VTT subtitles, Web Podcast/Spotify/Substack `#mt-pod-*` subtitles, and Popup Tier-A file ASR are separate surfaces listed in `features/README.md`.)*

## Sub-features

- `chrome-yt-default-off` loads a YouTube watch page with floating `#mt-yt-btn` present and `#mt-yt-overlay` / `#mt-yt-style` absent (zero translation requests before user enables, UX-06).
- `chrome-yt-menu-toggle` clicks floating `#mt-yt-btn` to open `#mt-yt-menu` synchronously (verifying `开启视频字幕翻译`, display modes `双语字幕` / `仅译文` / `仅原文`, `下载字幕 (.srt)`, `设置`), and clicks row 1 to toggle subtitles ON/OFF without touching `#mt-fab` or page text.
- `chrome-yt-ad-and-prestart-gate` keeps `#mt-yt-overlay` suppressed during pre-roll ads (`#movie_player.ad-showing` / `.ad-interrupting`, #325) and while main video is paused at `0:00` (`mainStarted()`, #345), then hides native `.ytp-caption-window-container` via `#mt-yt-style` once active.
- `chrome-yt-bilingual-paging` shows `⏳ 译文准备中…` (after 700ms grace, UX-10) when a cue is pending, swaps in aligned 1-line-per-language `.mt-yt-orig` + `.mt-yt-trans` lines inside `#mt-yt-overlay` (`bottom: 11%`), and keeps subtitles in sync with spoken audio over ≥20–30s playback (DEV-13).
- `chrome-yt-fullscreen` enters native fullscreen and confirms `document.fullscreenElement.contains(document.getElementById('mt-yt-overlay'))` stays visible, centered, and unobstructed (DEV-22; `#mt-yt-btn` and `#mt-yt-menu` stay on `document.body` and are hidden while fullscreen).

## How to get to it (user POV)

- Open any captioned English YouTube video in desktop Chrome (e.g., `https://www.youtube.com/watch?v=aircAruvnKk`).
- Click the floating circular **译** button (`#mt-yt-btn`, bottom-right above the mascot `#mt-fab`) to open `#mt-yt-menu`, then click **开启视频字幕翻译**.
- Use `#mt-yt-menu` to switch display mode (`双语字幕` / `仅译文` / `仅原文`) or click **下载字幕 (.srt)**, and click YouTube's fullscreen button (`f`) to verify native fullscreen.
- Click `#mt-yt-btn` → **关闭视频字幕翻译** to turn off subtitles and restore native YouTube captions.

## Driving it with chrome-harness.mjs, cua-driver, and av-record.mjs

Preconditions:

- `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/doctor.mjs --surface chrome` passes, DeepSeek key is present in `.local/keys.md`, and the host (via macOS System Proxy / Clash or `--proxy-server`) can reach `youtube.com`.
- Temporarily unmute host speakers for the capture window (`SUP-08`: restore `output volume 88` + `output muted true` on teardown using a shell `trap`).
- `OUT_ABS="$(mkdir -p ".local/verify-app/$(date +%Y%m%d-%H%M%S)-chrome-youtube" && cd ".local/verify-app/..." && pwd)"` exists.

- **Launch isolated Chrome with unpacked `dist/` + DeepSeek + `--lang en-US`.** Passing `--lang en-US` avoids Chinese Chrome auto-selecting a human Chinese YouTube CC track (which `isAlreadyTargetLanguage()` skips by design):
  ```bash
  env -u NODE_OPTIONS .claude/skills/verify-app/helpers/chrome-harness.mjs start \
    --out "$OUT_ABS" \
    --dist "$PWD/dist" \
    --provider deepseek \
    --target-lang zh-CN \
    --ui-lang zh_CN \
    --lang en-US \
    --url "https://www.youtube.com/watch?v=aircAruvnKk"
  ```
  Confirm output JSON reports `ytBtnInjected: true` and `configuredKeyOwner: "deepseek"`. Record `<CHROME_PID>` and `<WID>` from `cua-driver call list_windows '{"pid":<CHROME_PID>}'`.
- **Start synchronized Video + System Audio recording (with `SUP-08` mute-restore trap).**
  ```bash
  trap 'osascript -e "set volume output volume 88" -e "set volume output muted true" >/dev/null 2>&1 || true' EXIT
  osascript -e 'set volume output volume 35' -e 'set volume output muted false'
  env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs start --out "$OUT_ABS" --audio system --window <WID> --label "chrome-youtube"
  ```
- **Verify default-OFF & handle YouTube pre-roll ads (DEV-21 / PIT-07 / #325).** Confirm `#mt-yt-overlay` and `#mt-yt-style` are absent before enabling. If a fresh throwaway Chrome hits YouTube's transient "出了点问题 / Something went wrong" player error on first load, reload once; if an ad plays, wait for it to finish or click Skip Ad so `#movie_player` leaves `.ad-showing` and `video.currentTime > 0` (`mainStarted()`).
- **Open `#mt-yt-menu` via `#mt-yt-btn` & enable subtitles.** On large YouTube pages, macOS AX may truncate before `#mt-yt-btn`; click `#mt-yt-btn` via `cua-driver` window-local pixel coordinates (bottom-right above `#mt-fab`) or inspect via `get_window_state`, confirm `#mt-yt-menu` opens synchronously, and click row 1 (**开启视频字幕翻译**).
- **Play continuously for ≥20–25s (DEV-13).** Confirm `#mt-yt-style` hides `.ytp-caption-window-container`, `#mt-yt-overlay` mounts inside `#movie_player` (`bottom: 11%`), and `.mt-yt-orig` + `.mt-yt-trans` advance cleanly in sync with spoken English audio. *(Check that `performance.getEntriesByType('resource')` `/api/timedtext` fetches stay ≤3 per video ID per EF-1.)*
- **Exercise menu modes & native fullscreen (DEV-22).** Optionally reopen `#mt-yt-btn` → cycle `仅译文` / `仅原文` / `双语字幕` and test `下载字幕 (.srt)`. Enter fullscreen (click `.ytp-fullscreen-button` or press `f` via `cua-driver`), let playback run 6–8s verifying `document.fullscreenElement.contains(document.getElementById('mt-yt-overlay'))`, then exit fullscreen via real OS `esc` (`cua-driver call press_key`) or `document.exitFullscreen()` (**never** CDP Escape).
- **Disable & verify cleanup.** Open `#mt-yt-btn` → click **关闭视频字幕翻译**, confirming `#mt-yt-overlay` and `#mt-yt-style` are removed and native captions return.
- **Stop recording & inspect A/V.** Run `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs stop --out "$OUT_ABS" --fps 2 --expect-audio --expect-motion`. Confirm `av-report.json` has `ok: true`, real audio loudness (`maxVolumeDb > -45`), and `motionDetected: true`. Restore host mute state (`SUP-08`).
- **Stage B sensory audit (watch + listen).** Call `read_file` on `$OUT_ABS/review.mp4`, `$OUT_ABS/contact-sheet.png`, `$OUT_ABS/audio-waveform.png`, and zoomed `$OUT_ABS/frames/f_*.png`. Audit specifically:
  - **A/V Sync:** Do `.mt-yt-orig` and `.mt-yt-trans` change in step with the spoken English audio track?
  - **Zero stuck loading / misleading ASR offer:** Does `⏳ 字幕加载中…` resolve promptly into real bilingual cues instead of stalling with `先在设置里选择转写引擎` (useless on YouTube MSE `blob:` streams)?
  - **Zero double captions & clean geometry:** Native caption box hidden, `#mt-yt-overlay` centered at `bottom: 11%`, ≤1 line per language, never clipped by `overflow: hidden` (DEV-11), and still crisp in fullscreen.
  Write findings to `$OUT_ABS/sensory-audit.md`.
- **Cleanup.** Run `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/chrome-harness.mjs stop --out "$OUT_ABS"` and confirm `$OUT_ABS/review.mp4` and `$OUT_ABS/av-report.json` survived.

## Gotchas

- **Clicking `#mt-yt-btn` opens `#mt-yt-menu`, NOT a direct toggle:** Row 1 (`开启视频字幕翻译` / `关闭视频字幕翻译`) is the actual switch. `#mt-yt-btn` is a floating circular button (`right:18px; bottom:150px` above `#mt-fab`), not embedded inside YouTube's player control bar.
- **`.mt-yt-overlay` class DOES NOT EXIST:** The overlay element uses ID **`#mt-yt-overlay`** (no class); child rows use `.mt-yt-orig`, `.mt-yt-trans`, and `.mt-yt-trans-action`.
- **Fullscreen moves `#mt-yt-overlay`, NOT `#mt-yt-btn`/`#mt-yt-menu`:** Only `#mt-yt-overlay` is mounted inside `#movie_player` and rides into fullscreen; `#mt-yt-btn` and `#mt-yt-menu` stay on `document.body`. Exit fullscreen via `cua-driver` OS `esc` or `document.exitFullscreen()`, never synthetic CDP Escape.
- **Pre-start latch (#345) & EF-1 3-fetch cap:** Both acquisition and rendering stay clear while paused at `0:00` (`mainStarted()` requires `currentTime > 0` outside ads). Empty timedtext responses are terminal for a signed URL, and direct fetches cap at 3 per video ID.
- **Chinese Chrome auto-selects Chinese captions:** Without `--lang en-US`, YouTube may load a Chinese subtitle track on multilingual videos, causing `isAlreadyTargetLanguage()` to hide `.mt-yt-trans` by design.
- **Fresh unlogged-in throwaway Chrome & YouTube `pot`/bot gating (PIT-05):** Over shared proxy exit IPs, unlogged-in throwaway Chrome can hit a transient first-load player error (one reload may recover) or 0-byte `/api/timedtext` responses that leave `#mt-yt-overlay` stuck on `⏳ 字幕加载中…`; never bypass anti-bot/CAPTCHA gates — record the exact behavior and verify against a signed-in desktop browser or Windows VM (`scripts/win-matrix/yt-subtitles.js`) if unauthenticated YouTube timedtext is gated.
- **Tier-B live streaming & history panel were removed (2026-09-16):** Extension ASR is Tier-A file upload only; on YouTube MSE `blob:` streams, extension ASR always falls back to the Apple App pointer (`🔊 用 App 听设备的声音 →`).
- **Large YouTube DOM AX truncation:** On watch pages, `cua-driver` `get_window_state` may hit its element cap before `#mt-yt-btn` at the end of `document.body`; use window-local pixel click or inspect coordinates cleanly.
- **YouTube Trusted Types (BAN-12):** Never inject test scripts using `innerHTML`; use `textContent` / `createElement`.
