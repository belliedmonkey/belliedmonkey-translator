# Chrome Extension YouTube Desktop Subtitles

On desktop YouTube (`youtube.com/watch?v=...`), BelliedMonkey Translator injects a frosted split-pill control **`#mt-yt-btn`** (`div[role="group"]`, `[译 | ▾]`, transitioning to sage `#56633f` when ON) anchored top-right inside `#movie_player` (`position:absolute; top:12px; right:12px`), independent from the webpage FAB (`#mt-fab`, UX-07). Subtitles start OFF on every load (UX-06). Clicking the left **`译`** half (`[data-mt-role="toggle"]`) directly toggles subtitles ON/OFF in one click; clicking the right **`▾`** chevron (`[data-mt-role="menu"]`) opens the synchronous pure-DOM menu **`#mt-yt-menu`** (BEL-277 static IIFE, Trusted-Types safe; `el.click()` on `#mt-yt-btn` itself is a no-op). Enabling subtitles activates capture (`yt-hook.js` MAIN-world fetch/XHR interceptor + `yt-timedtext-observer.js` Resource Timing observer, EF-1 ≤3 fetches/video, `maxRetries: 1` Single Retry Owner), suppresses display during ads (`#325`) and before main playback starts (`#345`, `currentTime > 0`), hides native YouTube captions (`#mt-yt-style`), and renders a centered 1-line-per-language bilingual overlay **`#mt-yt-overlay`** (ID only; children `.mt-yt-orig` / `.mt-yt-trans`) inside `#movie_player` at `bottom: max(11%, 64px)` with 60s sliding-window pre-translation, dynamic paging, and desktop fullscreen support (UX-08, UX-09, UX-10, DEV-22).

*(Scope boundary per TST-03/TST-04: this recipe covers **desktop `youtube.com/watch` subtitles only**. YouTube `/embed/` iframes, Twitter/X `#mt-tw-*` HLS-VTT subtitles, Web Podcast/Spotify/Substack `#mt-pod-*` subtitles, and Popup Tier-A file ASR are separate surfaces listed in `features/README.md`.)*

## Sub-features

- `chrome-yt-default-off` loads a YouTube watch page with top-right player pill `#mt-yt-btn` (`[译 | ▾]`) present and `#mt-yt-overlay` / `#mt-yt-style` absent (zero translation requests before user enables, UX-06).
- `chrome-yt-menu-toggle` verifies both 1-click toggle on **`译`** (`[data-mt-role="toggle"]`) and clicking **`▾`** (`[data-mt-role="menu"]`) to open `#mt-yt-menu` synchronously (verifying `开启视频字幕翻译`, display modes `双语字幕` / `仅译文` / `仅原文`, `下载字幕 (.srt)`, `设置`) without touching `#mt-fab` or page text.
- `chrome-yt-ad-and-prestart-gate` keeps `#mt-yt-overlay` suppressed during pre-roll ads (`#movie_player.ad-showing` / `.ad-interrupting`, #325) and while main video is paused at `0:00` (`mainStarted()`, #345), then hides native `.ytp-caption-window-container` via `#mt-yt-style` once active.
- `chrome-yt-bilingual-paging` shows `⏳ 译文准备中…` (after 700ms grace, UX-10) when a cue is pending, swaps in aligned 1-line-per-language `.mt-yt-orig` + `.mt-yt-trans` lines inside `#mt-yt-overlay` (`bottom: max(11%, 64px)`), and keeps subtitles in sync with spoken audio over ≥20–30s playback (DEV-13).
- `chrome-yt-fullscreen` enters native fullscreen and confirms `document.fullscreenElement` contains `#mt-yt-overlay` + `#mt-yt-btn` (anchored inside `#movie_player` by `playerContainer()`), and reopening `▾` inside fullscreen mounts `#mt-yt-menu` inside `document.fullscreenElement` via `menuHostParent()` (`reanchor()` closes open menus on `fullscreenchange`; `#mt-fab` stays on `document.body` and hides in desktop `:fullscreen`, DEV-22).

## How to get to it (user POV)

- Open any captioned English YouTube video in desktop Chrome (e.g., `https://www.youtube.com/watch?v=aircAruvnKk`).
- Click the left **`译`** half of the top-right split pill (`#mt-yt-btn` inside the video player) to toggle subtitles ON in one click, or click the right **`▾`** chevron to open `#mt-yt-menu`.
- Use `#mt-yt-menu` to switch display mode (`双语字幕` / `仅译文` / `仅原文`) or click **下载字幕 (.srt)**, and click YouTube's fullscreen button (`f`) to verify native fullscreen.
- Click **`译`** again (or **`▾`** → **关闭视频字幕翻译**) to turn off subtitles and restore native YouTube captions.

## Driving it with chrome-harness.mjs, cua-driver, and av-record.mjs

Preconditions:

- `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/doctor.mjs --surface chrome` passes, DeepSeek key is present in `.local/keys.md`, and the host (via macOS System Proxy / Clash or `--proxy-server`) can reach `youtube.com`.
- Temporarily unmute host speakers for the capture window (`SUP-08`: restore `output volume 88` + `output muted true` on teardown using a shell `trap`).
- `OUT_ABS="$(OUT=".local/verify-app/$(date +%Y%m%d-%H%M%S)-chrome-youtube"; mkdir -p "$OUT" && cd "$OUT" && pwd)"` exists.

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
- **Open `#mt-yt-menu` via `▾` & enable subtitles (plus 1-click `译` toggle).** On large YouTube pages, macOS AX with bare `max_elements` often truncates before `#mt-yt-menu` row items. Use `AXCheckBox "译"` (`[data-mt-role="toggle"]`) with `"delivery_mode":"foreground"` for direct 1-click toggle, or click `AXPopUpButton "▾"` (`[data-mt-role="menu"]`) with `"delivery_mode":"foreground"` (required so macOS does not refuse with `select_menu_would_raise_window`) and re-snapshot with `"query":"开启视频字幕翻译"` to locate row 1 cleanly.
- **Play continuously for ≥20–25s (DEV-13).** Confirm `#mt-yt-style` hides `.ytp-caption-window-container`, `#mt-yt-overlay` mounts inside `#movie_player` (`bottom: max(11%, 64px)`), and `.mt-yt-orig` + `.mt-yt-trans` advance cleanly in sync with spoken English audio. *(Check that the extension's own `/api/timedtext` fetches stay `<= 3` (`ttBudget >= 3`) per video ID per EF-1; note `performance.getEntriesByType('resource')` also includes YouTube's own `/api/timedtext` requests.)*
- **Exercise menu modes & native fullscreen (DEV-22).** Reopen **`▾`** → cycle `仅译文` / `仅原文` / `双语字幕` and test `下载字幕 (.srt)`. Enter fullscreen (click `.ytp-fullscreen-button` or press `f` via `cua-driver`; note `reanchor()` closes `#mt-yt-menu` on `fullscreenchange`), let playback run 6–8s verifying `document.fullscreenElement` contains `#mt-yt-overlay` + `#mt-yt-btn`, reopen **`▾`** inside fullscreen confirming `#mt-yt-menu` mounts inside `document.fullscreenElement` (`#mt-fab` stays hidden on `document.body`), then exit fullscreen via real OS `esc` (`cua-driver call press_key`) or `document.exitFullscreen()` (**never** CDP Escape).
- **Disable & verify cleanup.** Click **`译`** (`[data-mt-role="toggle"]`) or **`▾`** → **关闭视频字幕翻译**, confirming `#mt-yt-overlay` and `#mt-yt-style` are removed and native captions return.
- **Stop recording & inspect A/V.** Run `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs stop --out "$OUT_ABS" --fps 2 --expect-audio --expect-motion`. Confirm `av-report.json` has `ok: true`, real audio loudness (`maxVolumeDb > -45`), and `motionDetected: true`. Restore host mute state (`SUP-08`).
- **Stage B sensory audit (watch + listen).** Call `read_file` on `$OUT_ABS/review.mp4`, `$OUT_ABS/contact-sheet.png`, `$OUT_ABS/audio-waveform.png`, and zoomed `$OUT_ABS/frames/f_*.png`. Audit specifically:
  - **A/V Sync:** Do `.mt-yt-orig` and `.mt-yt-trans` change in step with the spoken English audio track?
  - **Clean gating & unavailable handling:** Does `⏳ 字幕加载中…` resolve promptly into real bilingual cues (or settle to `'unavailable'` in ~3–5s when `/api/timedtext` returns empty via `ttEmptyUrl`, with `suppressEarlyOffer` avoiding premature `blob:` ASR CTA)?
  - **Zero double captions & clean geometry:** Native caption box hidden, `#mt-yt-overlay` centered at `bottom: max(11%, 64px)`, ≤1 line per language, never clipped by `overflow: hidden` (DEV-11), and pill + overlay still crisp in fullscreen.
  Write findings to `$OUT_ABS/sensory-audit.md`.
- **Cleanup.** Run `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/chrome-harness.mjs stop --out "$OUT_ABS"` and confirm `$OUT_ABS/review.mp4` and `$OUT_ABS/av-report.json` survived.

## Gotchas

- **`#mt-yt-btn` is a split pill `[译 | ▾]`, NOT a direct container click:** Left half `[data-mt-role="toggle"]` (`译`) is a 1-click toggle; right chevron `[data-mt-role="menu"]` (`▾`) opens `#mt-yt-menu`; `el.click()` on `#mt-yt-btn` itself is a no-op. `#mt-yt-btn` is a `div[role="group"]` split pill anchored top-right inside `#movie_player` (`top:12px; right:12px`, frosted dark -> sage `#56633f`), independent of `#mt-fab`.
- **`.mt-yt-overlay` class DOES NOT EXIST:** The overlay element uses ID **`#mt-yt-overlay`** (no class); child rows use `.mt-yt-orig`, `.mt-yt-trans`, and `.mt-yt-trans-action`.
- **Fullscreen mounts `#mt-yt-btn` + `#mt-yt-overlay` via `playerContainer()` and `#mt-yt-menu` via `menuHostParent()`:** All three appear inside `document.fullscreenElement` when opened in fullscreen (reopen `▾` after entering fullscreen since `reanchor()` dismisses open menus across `fullscreenchange`), whereas `#mt-fab` stays on `document.body` and hides in desktop `:fullscreen`. Exit fullscreen via `cua-driver` OS `esc` or `document.exitFullscreen()`, never synthetic CDP Escape.
- **Pre-start latch (#345) & EF-1 3-fetch cap:** Both acquisition and rendering stay clear while paused at `0:00` (`mainStarted()` requires `currentTime > 0` outside ads). Empty timedtext responses mark the signed URL via `ttEmptyUrl` and settle to `'unavailable'` in ~3–5s, and direct fetches cap at 3 per video ID (`maxRetries: 1` Single Retry Owner).
- **Chinese Chrome auto-selects Chinese captions:** Without `--lang en-US`, YouTube may load a Chinese subtitle track on multilingual videos, causing `isAlreadyTargetLanguage()` to hide `.mt-yt-trans` by design.
- **Fresh unlogged-in throwaway Chrome & YouTube `pot`/bot gating (PIT-05):** Over shared proxy exit IPs, unlogged-in throwaway Chrome can hit a transient first-load player error (one reload may recover) or 0-byte `/api/timedtext` responses (`ttEmptyUrl` settles to `'unavailable'` in ~3–5s); never bypass anti-bot/CAPTCHA gates — record the exact behavior and verify against a signed-in desktop browser or Windows VM (`scripts/win-matrix/yt-subtitles.js`) if unauthenticated YouTube timedtext is gated.
- **Tier-B live streaming & history panel were removed (2026-09-16):** Extension ASR is Tier-A file upload only. On YouTube MSE `blob:` streams, `suppressEarlyOffer` hides premature ASR CTAs while loading; on Apple platforms `unavailableAction` can show the App pointer (`🔊 用 App 听设备的声音 →`), while non-Apple platforms return `null`.
- **Large YouTube DOM AX truncation:** `#mt-yt-btn` sits top-right inside `#movie_player`, whereas open `#mt-yt-menu` rows append to the end of `document.body` (outside fullscreen), so `cua-driver` `get_window_state` with bare `max_elements` can truncate before `#mt-yt-menu` items — filter with `"query":"开启视频字幕翻译"` or use window-local coordinates.
- **YouTube Trusted Types (BAN-12):** Never inject test scripts using `innerHTML`; use `textContent` / `createElement`.
