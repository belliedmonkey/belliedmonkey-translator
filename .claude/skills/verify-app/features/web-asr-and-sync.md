# Web Media ASR & Multi-Device Learning Sync / Backup / Wipe

This recipe covers two cross-surface extension & learning-layer workflows:
1. **Web Media Tier-A ASR & Popup 5-State Offer (`extension/popup/asr-entry.js`, `src/pages/popup.jsx` `#asr-section`, `extension/content/content-podcast.js`, `content-twitter.js`, `asr-source.js`):** detects direct fetchable `<audio>`/`<video>` media on web pages (podcasts, Twitter/X, embedded players, or built-in `--with-audio` `conv.wav` fixture), offers `#transcribe-media` (`🎙 转写这段音视频 + 翻译` / `no_engine` / `iframe_only` / `no_media`), **pre-gates unfetchable `blob:` / `manifest` MSE/HLS/DASH streams (`3-A`)** into `app_only` so users are never sent into a dead-end `options.html#stt` loop, and exposes `#asr-app-row` (`🔊 用 App 听设备的声音`) exclusively on Apple platforms.
2. **Multi-Device Learning Sync, 50MB Quota, `.mtlearn` Backup & Verified Full Wipe (`src/shared/settings/CorpusDataSection.jsx`, `extension/learn/sync.js`, `chunk.js`, `backup.js`):** renders the unified learning corpus & cache controls in both Extension (`options.html` `#data-card` / `#cache-card`) and Host App (`#app-settings` `#g-corpus` / `#cache-card`), displays the 50MB cloud quota bar (`#sync-usage` / `#corpus-sync-usage`, allowing bounded progress-only sync at 50MB quota per `BEL-406`), exports/imports portable `.mtlearn` archives (`#btn-export-learn` / `#btn-import-learn`), splits long cards (`#btn-split-long`), clears translation/TTS caches (`#btn-clear-cache`), and performs a readback-verified full device wipe (`#btn-wipe-all` via `LearnDialog.confirm`, zero `window.confirm`).

## Sub-features

- `popup-asr-five-states` opens the real toolbar popup on a webpage with `<audio>` (`chrome-harness.mjs --with-audio`), verifying `#asr-section` is visible, `#transcribe-media` shows duration hint (`#transcribe-media-hint`) and transitions cleanly between `no_engine` (links to `options.html#stt`) and `ready` (starts Tier-A transcription), while `#asr-app-row` (`🔊 用 App 听设备的声音`) appears on macOS/iOS and stays hidden on non-Apple hosts.
- `popup-asr-blob-pregate` confirms that on pages whose media uses `blob:` or HLS/DASH `manifest` sources (`srcKind === 'blob' | 'manifest'`), `AsrEntry.state()` returns `app_only`, hiding `#transcribe-media` even when no cloud STT engine is configured (`3-A` invariant) and routing Apple users to `#asr-app-row`.
- `corpus-export-import-split` in `options.html` (`#sec-account` / `#data-card`) or App (`#g-corpus`) renders live card/due stats (`#learn-stats` / `#settings-counts`), exports `.mtlearn` (`#btn-export-learn` via `LearnChunk.exportBytes`, or warns cleanly when empty), imports `.mtlearn` (`#btn-import-learn` / `#import-file`, rejecting corrupted files with named error toast), and runs 3-stage long-card healing (`#btn-split-long`) with UX-02 disabled state while busy.
- `corpus-sync-quota-wipe` displays `#corpus-sync-usage` / `#sync-usage` when signed in (showing `云端已用 X / 50.0 MB` and respecting `BEL-406` bounded progress-only sync at 50MB cap), clears `tr:*` translation cache (`#btn-clear-cache` → `#cache-status`), and executes full device wipe (`#btn-wipe-all` → `LearnDialog.confirm` `.ld-box .ld-ok`) verifying `chrome.storage.local` + `mt-learn*` IndexedDB databases are read back completely empty (`leftover === [] && dbsLeft === []`).

## How to get to it (user POV)

- **Web Media ASR (Chrome Extension):**
  - Open any webpage with playable `<audio>` / `<video>` (or launch `chrome-harness.mjs start --with-audio`), click the **大肚猴翻译** toolbar icon to inspect `#asr-section` (`#transcribe-media` + `#asr-app-row`), and click `#transcribe-media` to either configure STT (`options.html#stt`) or launch bilingual transcription.
- **Learning Corpus, Sync, `.mtlearn` Export/Import & Full Wipe:**
  - In Chrome Extension **设置** (`options.html`) → **账号与数据** (`button[data-sec="sec-account"]`), or macOS/iOS App **设置** (`#acct` → `#gear`) → **账号与数据**, inspect `#data-card` / `#g-corpus` (`#btn-export-learn`, `#btn-import-learn`, `#btn-split-long`, `#btn-clear-learn`) and `#cache-card` (`#btn-clear-cache`, `#btn-wipe-all`).

## Driving it with chrome-harness.mjs, cua-driver, and av-record.mjs

Preconditions:

- `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/doctor.mjs --surface chrome` reports `cua_driver` PASS and fresh `dist/`.
- `OUT_ABS="$(OUT=".local/verify-app/$(date +%Y%m%d-%H%M%S)-web-asr-sync"; mkdir -p "$OUT" && cd "$OUT" && pwd)"` exists; companion automated gates `env -u NODE_OPTIONS npm run test:asr`, `npm run test:sync`, `npm run test:wipe`, and `npm run test:idb` pass.
- **Step 1 — Chrome Extension Popup ASR Offer (`popup-asr-five-states`, `popup-asr-blob-pregate`):**
  1. Launch isolated Chrome with the built-in `--with-audio` fixture (`conv.wav` `<audio>` embedded on the test page) and DeepSeek BYOK:
     ```bash
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/chrome-harness.mjs start \
       --out "$OUT_ABS" --dist "$PWD/dist" --provider deepseek --with-audio --target-lang zh-CN --ui-lang zh_CN
     ```
     Locate `<CHROME_PID>` and `<WID>` (and window bounds `x,y,w,h`) from `chrome-session.json` + `cua-driver call list_windows`, then start recording (use `--rect <x,y,w,h>` or omit `--window` for main-display capture so the toolbar popup overlay stays visible inside the frame):
     ```bash
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs start \
       --out "$OUT_ABS" --audio none --rect <x,y,w,h> --label "chrome-asr-sync"
     ```
  2. Click the Chrome toolbar `AXPopUpButton "大肚猴翻译..."` via `cua-driver` `element_token` → read the newly opened popup window via `list_windows` + `get_window_state`, confirming `#asr-section` is visible with `#transcribe-media` (showing duration hint or `先选一个转写引擎 →`) AND `#asr-app-row` (`🔊 用 App 听设备的声音` on macOS).
  3. Close popup (or click **更多设置** `#btn-settings`) to open `options.html`.
- **Step 2 — Corpus Data, Cache Clear & Verified Wipe (`corpus-export-import-split`, `corpus-sync-quota-wipe`):**
  1. Navigate to `options.html` (`chrome-harness.mjs navigate --out "$OUT_ABS" --page options`) and click **账号与数据** (`button[data-sec="sec-account"]`) via `cua-driver`.
  2. Verify `#data-card` displays `#learn-stats`, `#btn-export-learn`, `#btn-import-learn`, `#btn-split-long`, `#btn-clear-learn`, and `#cache-card` displays `#btn-clear-cache` and `#btn-wipe-all`.
  3. Click `#btn-export-learn` (verify empty-deck toast `还没有可导出的卡片` or `.mtlearn` download when cards exist), click `#btn-clear-cache` (verify `#cache-status` updates to `缓存为空` or `缓存已清除 (N)`), and click `#btn-wipe-all` → verify `LearnDialog.confirm` (`.ld-box` with danger confirm `.ld-ok`, **zero native `window.confirm`**) appears; click cancel (or confirm in a dedicated throwaway wipe pass, then cross-check `chrome.storage.local` and `indexedDB.databases()` return 0 leftover keys / `mt-learn*` DBs).
  4. When testing live multi-device cloud sync (`--auth token-seed`), verify `#corpus-sync-usage` renders `云端已用 … / 50.0 MB` and pair with `npm run test:sync` + `verify-learn-sync` TLA+ proof for 50MB quota progress-only sync (`BEL-406`).
  5. Stop recording and Chrome cleanly:
     ```bash
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs stop --out "$OUT_ABS" --fps 2 --no-expect-audio --expect-motion
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/chrome-harness.mjs stop --out "$OUT_ABS"
     ```
- **Stage A functional cross-check:** Confirm `av-report.json` has `ok: true`, `#asr-section` states match `AsrEntry.state()`, `#cache-status` / `LearnDialog.confirm` work cleanly, and durable storage matches post-action state (`chrome.storage.local` + `LearnStore.stats()`).
- **Stage B sensory audit:** Call `read_file` on `$OUT_ABS/review.mp4`, `$OUT_ABS/contact-sheet.png`, and transition frames. Verify popup `#asr-section` lays out cleanly inside the `394px` popup without clipping `#transcribe-media-hint` or `#asr-app-hint`, `#data-card` / `#cache-card` buttons keep clear spacing and visible disabled/busy state during operations, and `LearnDialog.confirm` renders above all cards with legible danger contrast. Write findings to `$OUT_ABS/sensory-audit.md`.

## Gotchas

- **Toolbar popup MUST be opened over the active media tab:** Navigating a tab directly to `popup.html` returns `pageStatus = null` (`kind: 'no_script'`), which collapses `#asr-section` completely. Always click the real toolbar `AXPopUpButton` while the media page tab is active.
- **`LearnSync.forget()` must run BEFORE `closeDb()` + `deleteLearnDbs()` during wipe:** Calling `forget()` after deleting `mt-learn` silently recreates an empty IDB database and fails the `dbsLeft === []` readback gate (`CorpusDataSection.jsx:76`).
- **Never run live `#btn-wipe-all` against a user's primary account or signed-in daily Chrome profile:** Always use a throwaway `chrome-harness.mjs` profile (and dedicated `+verify` account if testing signed-in sync).
- **Spotify / Netflix / DRM & MSE (`blob:`) sites cannot be fetched by browser extensions:** `3-A` intentionally hides `#transcribe-media` on `blob:`/`manifest` streams (`app_only`); verify that behavior via `npm run test:asr` or a `blob:` media fixture rather than expecting cloud STT to appear.
