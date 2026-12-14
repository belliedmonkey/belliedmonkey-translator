# macOS App Core & Layout

The macOS host app (`com.belliedmonkeytranslator` / `com.belliedmonkeytranslator.cn`) renders the single-source responsive web shell (`app/index.html` + `src/app/AppShell.jsx`) inside a resizable `WKWebView` window (default `820×640`). After retiring the native cream/dark boot curtain (`MTBootCurtain`) and `#app-boot-prep`, the app settles onto `#signed-out` (login only, UX-24), `#firstrun-packs` (offline pack gate), or `#signed-in` (Home), from which users navigate to Wave 1 Unified Settings (`#app-settings`), Review (`#review-view`), Docs (`#app-docs`), or Podcast mode (`#app-drive`), resize freely across the 720px narrow/wide breakpoint, and test TTS audio.

## Sub-features

- `mac-boot` launches with cream/dark `MTBootCurtain` (no harsh white flash), hides `#app-boot-prep`, and settles cleanly onto `#signed-out`, `#firstrun-packs`, or `#signed-in`.
- `mac-responsive` switches cleanly between narrow (`<720px`, single column) and wide (`≥720px`) layouts without clipping, overflow, or mismatched hero card heights (UX-25 / UX-30).
- `mac-home-hierarchy` (signed-in) shows the top-right account avatar (`#acct` `账户与数据`), equal-constant-height hero cards (`#app-listen-entry` `开始听译` and `#app-subs-entry` `开始实时字幕`), `.today` (`#review` / `#sync`), `.docs` (`#app-docs-entry`), and `.modes` (`#app-drive-start`); `#engine-status` stays **hidden** when both translation and TTS engines are ready and only shows `#engine-status-fix` if missing or grant claim failed.
- `mac-settings-tts` (signed-in) opens Wave 1 Unified Settings (`#app-settings`) via `#acct` → `#gear`, exercises wide 5-pane `#settings-nav` (`语言` / `朗读与复习` / `功能` / `账号与数据` / `关于`) vs narrow `#settings-home` drill-down, opens `#sec-langpacks` → `#g-tts` to trigger `#btn-tts-test` (`试听一句` with UX-02/04 disabled feedback), opens `#wide-row-ui-lang` → `#sec-ui-lang` (`#ui-lang`), inspects `#sec-engines` (`#btn-advanced` 6-param `<AdvancedParams />`) / `#sec-corpus` / `#sec-diag`, and confirms persistence across relaunch.
- `mac-review-audio` (signed-in, with cards) opens `#review` (`#review-view`), clicks `#reveal` (`显示译文`, or `#reveal-orig`) to reveal `#answer`, plays `#play` (`▶ 听一遍`, visible only when `ttsMode !== 'off'`), grades via `.grade` inside `#grades`, exits via `#review-back`, and confirms IndexedDB persistence.
- `mac-crossview-exclusivity` (signed-in) exercises cross-view deep links into Settings from active sub-views — especially `#app-listen` (exhausted free-credit / switch-engine CTA), `#app-docs`, `#app-drive`, and `#review-view` → `#app-settings` → `#settings-back` — asserting **Top-Level View Exclusivity (`visibleCount === 1`)** among all 7 top-level `<section>` views (`#signed-in`, `#signed-out`, `#review-view`, `#app-listen`, `#app-docs`, `#app-drive`, `#app-settings`) so Settings never stacks underneath the caller view, and confirming in-page `LearnDialog` modals keep macOS AX elements reachable (`totalElements > 0`).

## How to get to it (user POV)

- Open **BelliedMonkey Translator** (`com.belliedmonkeytranslator`) or a freshly built Debug `.app`.
- Drag the window narrower than `720px` and wider than `720px` to exercise both layout variants (works on `#signed-out`, `#signed-in`, and `#app-settings`).
- While signed in on `#signed-in`, click the top-right account avatar (`#acct` `账户与数据`) → **设置** (`#gear`) to open `#app-settings`; in wide view click **朗读与复习** in `#settings-nav` to reach `#btn-tts-test` (`试听一句`), or click **界面语言** (`#wide-row-ui-lang`) to reach `#ui-lang`; close via `#settings-back` (`完成`), `#settings-page-back` (`← 返回`), or `Escape`.
- While signed in on `#signed-in`, click **开始复习** (`#review`) for `#review-view` or **翻译文档** (`#app-docs-entry`) for `#app-docs`.

## Driving it with cua-driver and av-record.mjs

Preconditions:

- `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/doctor.mjs --surface macos --app "<APP>"` reports `cua_driver` PASS, `native_vendor` PASS, `dist_app_build` PASS, and `app_freshness` PASS (`single_copy_ban17` resolved for formal runs).
- `OUT_ABS="$(mkdir -p ".local/verify-app/$(date +%Y%m%d-%H%M%S)-macos-core" && cd ".local/verify-app/..." && pwd)"` exists; proxy vars unset; host audio unmuted during `--expect-audio` capture and restored on teardown (`SUP-08`).
- **Auth prerequisite for signed-in sub-features (`mac-home-hierarchy`, `mac-settings-tts`, `mac-review-audio`):** The macOS App container must hold an authenticated account session (`UX-24` login-first gate hides Home, Settings, and Review while signed out on `#signed-out`). If the container lands on `#signed-out`, sign in automatically via `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/auth-helper.mjs login-macos --mode ui-otp` (or `--mode token-seed --skip-firstrun` on Debug builds with `MTTestBridge`; see [`auth-email-login.md`](./auth-email-login.md)). Only report `verified-unreachable` if automated login itself fails due to missing `verify_email` / Gmail / backend prerequisites.

- **Launch, focus & identify window.** Launch the exact verified bundle (`open -n "<APP>"` or `cua-driver call launch_app '{"bundle_id":"com.belliedmonkeytranslator"}'`), get `<PID>` from `list_apps` and `<WID>` from `list_windows`, then **call `bring_to_front`** so macOS `WKWebView` exposes its Accessibility tree:
  ```bash
  cua-driver call bring_to_front '{"pid":<PID>,"window_id":<WID>,"session":"verify-mac"}'
  ```
- **Start A/V recording.** Use `--audio system` when exercising TTS (`#btn-tts-test` / `#play`), or `--audio none` for layout-only runs:
  ```bash
  env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs start --out "$OUT_ABS" --audio system --window <WID> --label "macos-core"
  ```
- **Inspect boot & wide layout (`≥720px`).** Run `cua-driver call get_window_state '{"pid":<PID>,"window_id":<WID>,"session":"verify-mac"}' --screenshot-out-file "$OUT_ABS/home-wide.png"`. Confirm `#app-boot-prep` is hidden, boot curtain retired cleanly, and settled layout (`#signed-in` hero cards at equal 220px height, or `#signed-out` 2-column login card) has no clipping or wrapping.
- **Exercise narrow/wide 720px breakpoint.** Resize narrow then wide (always passing `"session":"verify-mac"`):
  ```bash
  cua-driver call set_window_frame '{"pid":<PID>,"window_id":<WID>,"x":120,"y":90,"width":420,"height":820,"session":"verify-mac"}'
  sleep 1
  cua-driver call get_window_state '{"pid":<PID>,"window_id":<WID>,"session":"verify-mac"}' --screenshot-out-file "$OUT_ABS/home-narrow.png"
  cua-driver call set_window_frame '{"pid":<PID>,"window_id":<WID>,"x":120,"y":90,"width":960,"height":760,"session":"verify-mac"}'
  sleep 1
  cua-driver call get_window_state '{"pid":<PID>,"window_id":<WID>,"session":"verify-mac"}' --screenshot-out-file "$OUT_ABS/home-wide-2.png"
  ```
- **Open Wave 1 Unified Settings & trigger real TTS sound (signed-in).** Click `#acct` (`账户与数据`) → `#gear` (`设置`) via fresh `element_token` from `get_window_state`. Confirm wide view lands on `#sec-language` with 5-item `#settings-nav` (`语言`, `朗读与复习`, `功能`, `账号与数据`, `关于`), `#settings-back` (`完成`), and `#settings-page-back` (`← 返回`).
  - Click **界面语言** (`#wide-row-ui-lang`) to confirm `#sec-ui-lang` (`#ui-lang`) opens;
  - Click **朗读与复习** (`button[data-sec="sec-langpacks"]`) in `#settings-nav` to reveal `#g-tts` and click `#btn-tts-test` (`试听一句`); wait 4–5s for utterance completion while confirming disabled/in-flight feedback (UX-02/04) and `#test-tts-note` updates;
  - Optionally click **功能** → **引擎与密钥** (`#sec-engines` + `#btn-advanced` 6-param `<AdvancedParams />`) and **账号与数据** (`#sec-corpus`, `#sec-diag` `#diag-upload-on`), and resize `<720px` to verify narrow `#settings-home` / `#settings-subpage-back` drill-down.
- **Exercise Review card (signed-in with cards).** Exit Settings via `#settings-back` (`完成`), click `#review` (`开始复习`), click `#play` (`▶ 听一遍`, if `ttsMode !== 'off'`), click `#reveal` (`显示译文`) to expose `#answer`, click a `.grade` button inside `#grades`, and exit via `#review-back`.
- **Verify durable state outside the UI (Stage A).** Locate the live WebKit SQLite file via:
  ```bash
  for q in $(pgrep -f WebKit.Networking); do lsof -p "$q" 2>/dev/null | grep "localstorage.sqlite3$"; done
  ```
  On Debug builds compiled with `ENABLE_INCOMING_NETWORK_CONNECTIONS=YES` (`MTTestBridge` on `127.0.0.1:8790–8799`), read persisted `mt:*` keys directly via **HTTP `POST /eval`** (NEVER `npm run test:mac -- --eval`):
  ```bash
  curl -sS -X POST "http://127.0.0.1:<PORT>/eval" -d 'JSON.stringify({uiLang:localStorage.getItem("mt:uiLang"),ttsMode:localStorage.getItem("mt:ttsMode"),ttsRate:localStorage.getItem("mt:ttsRate")})'
  ```
- **Stop & run two-stage A/V audit.** Run `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs stop --out "$OUT_ABS" --fps 2 --expect-audio --expect-motion` (or `--no-expect-audio` for layout-only runs). Confirm `av-report.json` has `ok: true` and no `BLACK_OR_LOCKED_FRAME0` / `AUDIO_SILENT`.
- **Stage B sensory audit.** Call `read_file` on `$OUT_ABS/review.mp4`, `$OUT_ABS/contact-sheet.png`, and `$OUT_ABS/audio-waveform.png`. Check smooth boot transition, clean narrow↔wide reflow, visible disabled state during TTS/sync, and crisp complete audio (no clipped head/tail). *(Note: `closeSettings()` and `LearnReview.leave()` currently do not call `LearnTTS.stop()` on navigation back — track as a product gap rather than assuming stop-on-back works.)* Write findings to `$OUT_ABS/sensory-audit.md`.

## Gotchas

- **Unfocused `WKWebView` hides its DOM from macOS AX:** Before `bring_to_front`, `get_window_state` only returns window traffic-light buttons (~12 elements, zero web content). Focus the window first; note `bring_to_front` may return `status: "partial"` because the App also owns an auxiliary resident window in the same PID — inspect `get_window_state` right after to confirm `AXWebArea` hydrated.
- **Do NOT call `npm run test:mac -- --eval '<js>'`:** `scripts/test-mac.js` calls `stashS()` before resolving `BASE`, then unconditionally runs `stashR()` on exit, silently removing 10 listen storage keys and appending volume-restore text to stdout. Query `http://127.0.0.1:<PORT>/eval` directly with `curl`.
- **`scripts/check-app-freshness.js` false-fails on macOS `.app`:** `dist-app/` includes iOS-only `ExtCopy.json` and `ExtEngine.js` (`MTTranslateExt`), which do not exist in macOS bundles. Use `doctor.mjs --surface macos --app "<APP>"`, which checks `Main.html`, `Script.js`, and `Style.css` MD5 byte-for-byte directly.
- **`app/native/vendor/` required before `npm run app:sync`:** Fresh worktrees fail `app:sync` at `sherpa package` unless `node scripts/fetch-native-deps.js` was run (or `app/native/vendor/` symlinked).
- **Dual `localstorage.sqlite3` paths (§2.G):** Sandboxed signed builds write under `~/Library/Containers/com.belliedmonkeytranslator/Data/Library/WebKit/...`, while unsandboxed builds write under `~/Library/WebKit/com.belliedmonkeytranslator/...`. Always confirm with `lsof`.
- **WKWebView typing unreliability (§2.G):** External `type_text` can interleave characters and `⌘V` is ignored. Seed via storage or ask the human for long text entry.
- **LaunchServices ghost entries from worktree builds:** Always run `lsregister -u "<worktree .app>"` after quitting a temporary `.local/mac-verify-dd` build so `pluginkit` stays clean.
