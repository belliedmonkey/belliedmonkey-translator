# macOS App Core & Layout

The macOS host app (`com.belliedmonkeytranslator` / `com.belliedmonkeytranslator.cn`) renders the single-source responsive web shell (`app/index.html` + `src/app/AppShell.jsx`) inside a resizable `WKWebView` window (default `820×640`). After retiring the native cream/dark boot curtain (`MTBootCurtain`) and `#app-boot-prep`, the app settles onto `#signed-out` (login only, UX-24), `#firstrun-packs` (offline pack gate), or `#signed-in` (Home), from which users navigate to Wave 1 Unified Settings (`#app-settings`), Review (`#review-view`), Docs (`#app-docs`), or Podcast mode (`#app-drive`), resize freely across the 720px narrow/wide breakpoint, and test TTS audio.

## Sub-features

- `mac-boot` launches with cream/dark `MTBootCurtain` (no harsh white flash), hides `#app-boot-prep`, and settles cleanly onto `#signed-out`, `#firstrun-packs`, or `#signed-in`.
- `mac-responsive` switches cleanly between narrow (`<720px`, single column) and wide (`≥720px`) layouts without clipping, overflow, or mismatched hero card heights (`macos-harness.mjs sweep-breakpoints`, UX-25 / UX-30).
- `mac-home-hierarchy` (signed-in) shows the top-right account avatar (`#acct` `aria-label` `账号与数据`), equal-constant-height hero cards (`#app-listen-entry` `开始听译` and `#app-subs-entry` `开始实时字幕`), `.today` (`#review` / `#sync`), `.docs` (`#app-docs-entry` `翻译文档（PDF / Word / 图片）`), and `.modes` (`#app-drive-start`); `#engine-status` stays **hidden** when both translation and TTS engines are ready and only shows `#engine-status-fix` if missing or grant claim failed.
- `mac-settings-tts` (signed-in) opens Wave 1 Unified Settings (`#app-settings`) via `#acct` → `#gear`, lands in wide view on **`#sec-engines`** on first open (`button[data-sec="sec-features"]` active + `#settings-wide-crumb` `‹ 功能 / 引擎与密钥`; subsequent wide opens preserve the last chosen non-home pane; narrow `<720px` lands on `#settings-home` with `#settings-row-ui-lang` / `#settings-subpage-back`), opens **朗读与复习** (`#sec-langpacks`) → `#g-tts` to trigger `#btn-tts-test` (`试听一句`, or `下载并试听（…）` when `ttsEngine === 'device'` pack is uncached, with UX-02/04 disabled feedback), opens **语言** (`button[data-sec="sec-language"]`) for `#ui-lang`, inspects `#sec-engines` (`#btn-advanced` 6-param `<AdvancedParams />`, `#explain-block` under `#mode-detail` `#g-notes.adv-only`, `grantOnly` / `guardManualGrantPaste` `bmg_` toast) and **账号与数据** (`button[data-sec="sec-account"]`: `#sec-corpus` / `#sec-diag` `#diag-upload-on`), and confirms persistence across relaunch (`closeSettings()` / `goPage()` call `LearnTTS.stop()`).
- `mac-settings-grant-to-byok` (BEL-482 regression) switches `#notes-provider` away from an active free-credit or other-vendor key without replacing `#notes-api-key`, confirming `#notes-api-key-mismatch` inline red hint appears immediately, `#notes-model` clears any stale cross-vendor model, and `#btn-test-notes` rejects with the named preflight reason (never false `✓ 通了`); pasting and saving a matching BYOK DeepSeek key clears `#notes-api-key-mismatch`, updates `mt:apiKeyOwner` to `"deepseek"`, and makes `#btn-test-notes` succeed.
- `mac-review-audio` (signed-in, with cards) opens `#review` (`#review-view`), exercises `#reveal-orig` (`stage 1`, reveals `#orig` only) and `#reveal` (`显示译文`, reveals `#answer`), plays `#play` (`▶ 听一遍`, visible only when `ttsMode !== 'off'`, which defaults `'off'`), grades via `.grade` inside `#grades`, exits via `#review-back`, and confirms IndexedDB persistence.
- `mac-crossview-exclusivity` (signed-in) exercises cross-view deep links into Settings from active sub-views — `#review-view` and `#app-docs` leave to `#signed-in` when triggering Settings CTAs, `#app-listen` (exhausted free-credit / switch-engine CTA) returns directly to `#app-listen`, and `#app-drive` only returns directly if `openSettings()` is triggered externally while visible (no in-view Settings CTA; `#app-drive-need-tts-go` sits on `#signed-in`) — asserting **Top-Level View Exclusivity (`visibleCount === 1`)** among all 7 top-level `<section>` views (`#signed-in`, `#signed-out`, `#review-view`, `#app-listen`, `#app-docs`, `#app-drive`, `#app-settings`), and confirming in-page `LearnDialog` + `#packs-sheet` / `#app-listen-quota-sheet` all use `acquireModalInert` (**zero `aria-modal` attributes**, keeping macOS AX elements reachable).

## How to get to it (user POV)

- Open **BelliedMonkey Translator** (`com.belliedmonkeytranslator`) or a freshly built Debug `.app`.
- Drag the window narrower than `720px` and wider than `720px` to exercise both layout variants (works on `#signed-out`, `#signed-in`, and `#app-settings`).
- While signed in on `#signed-in`, click the top-right account avatar (`#acct` `账号与数据`) → **设置** (`#gear`) to open `#app-settings` (first wide open lands on **`#sec-engines`** with `#settings-wide-crumb` `‹ 功能 / 引擎与密钥`); in wide view click **朗读与复习** (`button[data-sec="sec-langpacks"]`) to reach `#btn-tts-test` (`试听一句` / `下载并试听（…）`), or click **语言** (`button[data-sec="sec-language"]`) in `#settings-nav` (narrow `<720px` uses `#settings-home` → `#settings-row-ui-lang`) to reach `#ui-lang`; close via `#settings-back` (`完成`), `#settings-page-back` (`← 返回`), or `Escape`.
- While signed in on `#signed-in`, click **开始复习** (`#review`) for `#review-view` or **翻译文档（PDF / Word / 图片）** (`#app-docs-entry`) for `#app-docs`.

## Driving it with macos-harness.mjs, cua-driver, and av-record.mjs

Preconditions:

- `env -u NODE_OPTIONS .agents/skills/verify-app/helpers/doctor.mjs --surface macos --app "<APP>"` reports `cua_driver` PASS, `native_vendor` PASS, `dist_app_build` PASS, and `app_freshness` PASS (`single_copy_ban17` resolved for formal runs).
- `OUT_ABS="$(OUT=".local/verify-app/$(date +%Y%m%d-%H%M%S)-macos-core"; mkdir -p "$OUT" && cd "$OUT" && pwd)"` exists; proxy vars unset for loopback endpoints.
- **Auth & Debug bridge (`BEL-373`):** `helpers/macos-harness.mjs start` launches the verified Debug `.app`, clears stale test-bridge instances, discovers `<PID>`/`<WID>`/`<PORT>` (`127.0.0.1:8790–8799`), measures Retina screenshot `(scaleX, scaleY)` + `titlebarH`, optionally seeds auth/skips first-run (`--auth token-seed --skip-firstrun`, see [`auth-email-login.md`](./auth-email-login.md)), optionally sets host volume (`--unmute --volume 35`, restored by `stop`), focuses via `bring_to_front`, and writes `$OUT_ABS/macos-session.json` (pass `--window-size 1040,820` before `--window <WID>` recording so `sweep-breakpoints` never crops):
  ```bash
  env -u NODE_OPTIONS .agents/skills/verify-app/helpers/macos-harness.mjs start \
    --out "$OUT_ABS" --app "<APP>" --auth token-seed --skip-firstrun --unmute --volume 35 --window-size 1040,820
  ```
- **Start A/V recording.** Use `--audio system` when exercising TTS (`#btn-tts-test` / `#play`), or `--audio none` for layout-only runs (`<WID>` comes from `macos-session.json`):
  ```bash
  env -u NODE_OPTIONS .agents/skills/verify-app/helpers/av-record.mjs start --out "$OUT_ABS" --audio system --window <WID> --label "macos-core"
  ```
- **Inspect boot & sweep breakpoints (`1040×780` wide, `820×760` mid-wide, `420×820` narrow).** Confirm `#app-boot-prep` is hidden, boot curtain retired cleanly, hero cards keep equal constant height (`#signed-in`), and `<720px` ↔ `≥720px` transitions produce no clipping or wrapping:
  ```bash
  env -u NODE_OPTIONS .agents/skills/verify-app/helpers/macos-harness.mjs sweep-breakpoints --out "$OUT_ABS"
  ```
- **Open Wave 1 Unified Settings & trigger real TTS sound (signed-in).** Drive via `cua-driver call click` (`element_token` from `get_window_state`) or `macos-harness.mjs click --out "$OUT_ABS" --selector "<CSS>" --delivery foreground` (translates DOM bounding rects via `titlebarH` + Retina `(scaleX, scaleY)` into real OS pointer clicks).
  - Click `#acct` (`账号与数据`) → `#gear` (`设置`), confirming wide view lands on **`#sec-engines`** (`button[data-sec="sec-features"]` active + `#settings-wide-crumb` `‹ 功能 / 引擎与密钥`), `#settings-back` (`完成`), and `#settings-page-back` (`← 返回`);
  - Inspect `#explain-block` (`#g-notes.adv-only` under `#mode-detail`) and `#btn-advanced` (`<AdvancedParams />` 6 params); note `LearnDialog.confirm` (`.ld-box .ld-ok`) opens only when switching away from the active `#mode-quick` ↔ `#mode-detail` tab (BYOK DeepSeek defaults to `#mode-detail`, so toggle `#mode-quick` → `.ld-ok` → `#mode-detail` → `.ld-ok` if exercising the dialog); click **语言** (`button[data-sec="sec-language"]`) to confirm `#ui-lang`;
  - **BEL-482 Grant/cross-vendor switch regression (`mac-settings-grant-to-byok`):** Under `#mode-detail` → `#g-notes`, switch `#notes-provider` to another vendor while keeping an existing key whose `mt:apiKeyOwner` points elsewhere (or a `bmg_` token), verify `#notes-api-key-mismatch` unhides immediately and `#btn-test-notes` fails with the named owner/token message (zero false `✓ 通了`), then restore/save the matching DeepSeek key and confirm `#notes-api-key-mismatch` hides and `mt:apiKeyOwner === "deepseek"`;
  - Click **朗读与复习** (`button[data-sec="sec-langpacks"]`) in `#settings-nav` to reveal `#g-tts` and click `#btn-tts-test` (`试听一句`, or `下载并试听（…）` if device pack uncached); wait 4–5s for utterance completion while confirming disabled/in-flight feedback (UX-02/04) and `#test-tts-note` updates;
  - Inspect **账号与数据** (`button[data-sec="sec-account"]`: `#sec-corpus`, `#sec-diag` `#diag-upload-on`), and resize `<720px` to verify narrow `#settings-home` / `#settings-row-ui-lang` / `#settings-subpage-back` drill-down.
- **Exercise Review card (signed-in with cards).** Exit Settings via `#settings-back` (`完成`, which calls `LearnTTS.stop()`), click `#review` (`开始复习`), click `#play` (`▶ 听一遍`, only visible when `ttsMode !== 'off'`), click `#reveal-orig` (`stage 1` `#orig`) then `#reveal` (`显示译文` to expose `#answer`), click a `.grade` button inside `#grades`, and exit via `#review-back`.
- **Verify durable state outside the UI (Stage A).** Locate the live WebKit SQLite file via:
  ```bash
  for q in $(pgrep -f WebKit.Networking); do lsof -p "$q" 2>/dev/null | grep "localstorage.sqlite3$"; done
  ```
  On Debug builds (`MTTestBridge`), read persisted `mt:*` keys directly via `macos-harness.mjs eval` (which posts directly to `MTTestBridge` `/eval`, NEVER `npm run test:mac -- --eval`):
  ```bash
  env -u NODE_OPTIONS .agents/skills/verify-app/helpers/macos-harness.mjs eval --out "$OUT_ABS" \
    --js 'JSON.stringify({uiLang:localStorage.getItem("mt:uiLang"),ttsMode:localStorage.getItem("mt:ttsMode"),ttsRate:localStorage.getItem("mt:ttsRate")})'
  ```
- **Stop A/V recording, clean teardown & two-stage audit.** Run `av-record.mjs stop` then `macos-harness.mjs stop` (quits app, runs `lsregister -u`, verifies `pluginkit`, and restores `SUP-08` mute state `output volume 88` + `output muted true`):
  ```bash
  env -u NODE_OPTIONS .agents/skills/verify-app/helpers/av-record.mjs stop --out "$OUT_ABS" --fps 2 --expect-audio --expect-motion
  env -u NODE_OPTIONS .agents/skills/verify-app/helpers/macos-harness.mjs stop --out "$OUT_ABS"
  ```
  Confirm `av-report.json` has `ok: true` and no `BLACK_OR_LOCKED_FRAME0` / `AUDIO_SILENT`.
- **Stage B sensory audit.** Call `read_file` on `$OUT_ABS/review.mp4`, `$OUT_ABS/contact-sheet.png`, `$OUT_ABS/audio-waveform.png`, and breakpoint frames. Check smooth boot transition, clean `1040×780` / `820×760` / `420×820` reflow, visible disabled state during TTS/sync, and crisp complete audio (no clipped head/tail). Write findings to `$OUT_ABS/sensory-audit.md`.

## Gotchas

- **Unfocused `WKWebView` hides its DOM from macOS AX:** Before `bring_to_front`, `get_window_state` only returns window traffic-light buttons (~12 elements, zero web content). Focus the window first; note `bring_to_front` may return `status: "partial"` because the App also owns an auxiliary resident window in the same PID — inspect `get_window_state` right after to confirm `AXWebArea` hydrated.
- **Do NOT call `npm run test:mac -- --eval '<js>'`:** `scripts/test-mac.js` calls `stashS()` before resolving `BASE`, then unconditionally runs `stashR()` on exit, silently removing 10 listen storage keys and appending volume-restore text to stdout. Use `helpers/macos-harness.mjs eval --out "$OUT_ABS" --js '...'` (posts directly to `http://127.0.0.1:<PORT>/eval`).
- **`scripts/check-app-freshness.js` false-fails on macOS `.app`:** `dist-app/` includes iOS-only `ExtCopy.json` and `ExtEngine.js` (`MTTranslateExt`), which do not exist in macOS bundles. Use `doctor.mjs --surface macos --app "<APP>"`, which checks `Main.html`, `Script.js`, and `Style.css` MD5 byte-for-byte directly.
- **`app/native/vendor/` required before `npm run app:sync`:** Fresh worktrees fail `app:sync` at `sherpa package` unless `node scripts/fetch-native-deps.js` was run (or `app/native/vendor/` symlinked).
- **Dual `localstorage.sqlite3` paths (§2.G):** Sandboxed signed builds write under `~/Library/Containers/com.belliedmonkeytranslator/Data/Library/WebKit/...`, while unsandboxed builds write under `~/Library/WebKit/com.belliedmonkeytranslator/...`. Always confirm with `lsof`.
- **WKWebView typing unreliability (§2.G):** External `type_text` can interleave characters and `⌘V` is ignored. Seed via storage or ask the human for long text entry.
- **LaunchServices ghost entries & mute cleanup:** Always end runs with `helpers/macos-harness.mjs stop --out "$OUT_ABS"`, which quits the app, runs `lsregister -u` on worktree `.app` bundles so `pluginkit` stays clean, and restores `SUP-08` host mute (`output volume 88` + `output muted true`).
