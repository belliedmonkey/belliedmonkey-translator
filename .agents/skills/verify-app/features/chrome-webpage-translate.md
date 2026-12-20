# Chrome Extension Webpage Translation

In desktop Chrome, BelliedMonkey Translator injects a floating mascot button (`#mt-fab`, SVG with `文` glyph in belly when off; smiling eyes + bars when active) onto webpages and provides a toolbar popup (`popup/popup.html`) and Wave 1 unified options page (`options/options.html`, sharing the 720px 5-pane `SettingsShell` with the App). Users toggle bilingual paragraph translation on or off, see incremental `⏳ 翻译中…` / `⏳ Translating…` placeholders replaced by font-matched `.mt-translation` lines visually underneath each foreign-language paragraph (`anchor()` appends `.mt-translation` inside the paragraph node, or as a sibling when `interleave === '1'` / `-webkit-line-clamp`) while same-language paragraphs are skipped, inspect generic retries vs `FailSurface` hard halts, and keep all host webpage links, buttons, and text selections intact (UX-11 through UX-17).

## Sub-features

- `chrome-fab-toggle` clicks `#mt-fab` (`AXButton "切换翻译"`) to enable bilingual translation (`.mt-translation` lines appear under each foreign-language paragraph) and clicks again to restore the clean original page.
- `chrome-popup-flow` opens the **real Chrome toolbar popup** (`AXPopUpButton "大肚猴翻译..."` under `--lang zh-CN`, or `"BelliedMonkey Translator..."` under `--lang en-US` — follows Chrome `--lang`, not `--ui-lang`) while the webpage tab remains active (`popup.jsx` does not hydrate `pageTranslated` from `getPageStatus()` on reopen), verifies `#status-badge` (`未翻译` → `已翻译`; setup warning is `#setup-note`), clicks `#btn-translate` (`翻译本页`, disabled while in flight per UX-02), switches `#target-lang` with toast feedback (`#toast`), and opens Wave 1 Options via `#btn-settings` (`更多设置`).
- `chrome-options-unified` verifies `options/options.html` renders the 5-pane `#settings-rail` (`语言` / `朗读与复习` / `功能` / `账号与数据` / `关于`), lands on `#sec-engines` with `#settings-wide-crumb` (`‹ 功能 / 引擎与密钥`; narrow `<720px` lands on `#settings-home`), puts DeepSeek in `分项` (`detail`) mode whereas `custom_chat` (`--provider mock`) lands in **`一键`** (`quick`) mode (`QuickSetup` includes `customPlatform`) with 6-field `#adv-params-card` (`高级参数`, no raw `#adv-custom` textarea; `#explain-block` is App-only), confirms `LearnDialog.confirm` (`.ld-box .ld-ok`) when switching `#mode-quick` ↔ `#mode-detail`, and exposes `#style-card` when switching to `#sec-features` (hidden initially).
- `chrome-no-flash` clicks on body text and host interactive controls (`#host-counter-btn`, `#host-link`) while translated and confirms zero whole-page translation flash (A→B→A regression §2.D) and unbroken host behavior (UX-15).
- `chrome-skip-same-lang` skips paragraphs already in the target language (e.g., built-in fixture `#p-zh` when `targetLang = zh-CN`) without injecting redundant translations or issuing API calls (UX-13).
- `chrome-error-retry` shows clickable retry (`⚠️ 翻译失败,点此重试` / `⚠️ Translation failed — tap to retry`) on transient errors (`--provider mock --fail-mock` HTTP 502) vs `连不上，已暂停` (`Can't connect — paused`, also `retry: true, anchor: ''`, UX-12) after `TIMEOUT_STREAK_MAX = 5` consecutive timeouts, and `FailSurface.row(code)` links to `options.html#<anchor>` on hard halts (`auth` 401/403, `credit_exhausted`, `grant_unavailable`, `model_not_allowed` -> `#grant`, `provider_402`, `no_base`, `streak`).

## How to get to it (user POV)

- Load an English/mixed webpage in Chrome (e.g., `https://www.apple.com/newsroom/` or the built-in local fixture article) and click the floating mascot button (`#mt-fab`) at the bottom-right edge.
- Click the **大肚猴翻译** icon in the Chrome toolbar to open `popup/popup.html` over the active tab, check `#status-badge`, click **翻译本页** (`#btn-translate`), or change **目标语言** (`#target-lang`).
- Click **更多设置** (`#btn-settings` → `options/options.html`) to inspect Wave 1 unified Settings (`#sec-engines` default + `#settings-wide-crumb`), engine fields, `#adv-params-card`, contrast, and display style controls (`#style-card` under **功能** `#sec-features`).

## Driving it with chrome-harness.mjs, cua-driver, and av-record.mjs

Preconditions:

- `env -u NODE_OPTIONS .agents/skills/verify-app/helpers/doctor.mjs --surface chrome` passes (`dist/` built from current `HEAD`, `cua_driver` PASS; for clean worktrees without `.local/backend.env`, build local preview with `MT_ALLOW_PLACEHOLDER_BACKEND=1 env -u NODE_OPTIONS node build.js`).
- `OUT_ABS="$(OUT=".local/verify-app/$(date +%Y%m%d-%H%M%S)-chrome-webpage"; mkdir -p "$OUT" && cd "$OUT" && pwd)"` exists.

- **Launch isolated Chrome with unpacked `dist/` + DeepSeek (`apiKeyOwner` set, native translate bubble suppressed).**
  ```bash
  env -u NODE_OPTIONS .agents/skills/verify-app/helpers/chrome-harness.mjs start \
    --out "$OUT_ABS" \
    --dist "$PWD/dist" \
    --provider deepseek \
    --target-lang zh-CN \
    --ui-lang zh_CN
  ```
  *(Omit `--url` to use the built-in English + `#p-zh` Chinese + `#host-counter-btn` fixture. Pass `--with-audio` to embed `<audio id="fixture-audio">` for audio coexistence checks, `--flavor china` for `dist-china/`, or `--provider mock --fail-mock` for offline UX-12 retry checks; note `custom_chat` mock lands in `一键` mode rather than `分项`.)*
  Confirm JSON reports `fabInjected: true`, `configuredProvider: "deepseek"`, and `configuredKeyOwner: "deepseek"`. Record `<CHROME_PID>`.
- **Locate Chrome window & start A/V recording.** Run `cua-driver call list_windows '{"pid":<CHROME_PID>}'` → `<WID>`. Start recording (`--audio none` for pure text article; `--audio system` with host unmuted if `--with-audio` is active):
  ```bash
  env -u NODE_OPTIONS .agents/skills/verify-app/helpers/av-record.mjs start --out "$OUT_ABS" --audio none --window <WID> --label "chrome-webpage"
  ```
- **Snapshot before state & click `#mt-fab` via `cua-driver` `get_window_state`.** Always pass a consistent `"session"` label (do **not** use `get_browser_state` / `browser_prepare`, which is refused under `cua-driver` standard mode):
  ```bash
  cua-driver call get_window_state '{"pid":<CHROME_PID>,"window_id":<WID>,"session":"verify-chrome"}' --screenshot-out-file "$OUT_ABS/before.png"
  # Locate `[row] AXButton "切换翻译"` and click via element_token `<SNAP>:<ROW>`:
  cua-driver call click '{"element_token":"<SNAP>:<ROW>","session":"verify-chrome"}'
  sleep 6
  cua-driver call get_window_state '{"pid":<CHROME_PID>,"window_id":<WID>,"session":"verify-chrome"}' --screenshot-out-file "$OUT_ABS/translated.png"
  ```
  Confirm `.mt-translation` lines rendered under `#p1`–`#p3` while `#p-zh` ("这一段本身就是简体中文…") remained untouched (`chrome-skip-same-lang`, UX-13).
- **Exercise host-page parity & toggle OFF.** Click `[row] AXButton "Host Counter: 0"` via fresh `element_token`, confirm it becomes `Host Counter: 1` with zero translation flicker, then click `AXButton "切换翻译"` again and verify all `.mt-translation` lines disappear cleanly (`$OUT_ABS/after.png`).
- **Verify real toolbar popup (`chrome-popup-flow`) & Wave 1 Options (`chrome-options-unified`).**
  - On the main Chrome window, click `AXPopUpButton "大肚猴翻译..."` (or `"BelliedMonkey Translator..."` if `--lang en-US` was passed — toolbar button title follows Chrome `--lang`, not `--ui-lang`) via `cua-driver` (never `chrome-harness.mjs navigate --url <popupUrl>` — see Gotchas!).
  - Call `cua-driver call list_windows '{"pid":<CHROME_PID>}'` to find the ~394×614 OS popup window (wrapping the 380px `popup.css` desktop viewport) `<POP_WID>`, snapshot `get_window_state` (`$OUT_ABS/popup.png`), verify `未翻译` (`popup.jsx` does not hydrate `pageTranslated` on reopen), click `AXButton "翻译本页"`, verify status flips to `已翻译` (`$OUT_ABS/popup-after.png`), then click `AXButton "更多设置"` to open `options/options.html`.
  - Snapshot the Options tab (`$OUT_ABS/options.png`) and confirm 5-pane `#settings-rail`, `#settings-wide-crumb` (`‹ 功能 / 引擎与密钥`), `#sec-engines` in `分项` mode for DeepSeek with masked `#api-key` + `#toggle-eye` eye toggle (note `#quick-setup-card` `#qs-key` has no eye toggle) + `高级参数` (`#adv-params-card`), and switch to `功能` (`button[data-sec="sec-features"]`) to verify `#style-card` (hidden on initial `#sec-engines` landing).
- **Stage A cross-check.** Confirm translated/untoggled DOM & AX states, `#host-counter-btn` incremented, `#p-zh` untouched, and (on `--provider mock` runs) `$OUT_ABS/mock-requests.jsonl` logged real requests. Pair with `env -u NODE_OPTIONS npm run test:smoke` for full automated `FailSurface.row('auth')` + `LearnDialog` mode-switch coverage.
- **Stop recording & inspect.** Run `env -u NODE_OPTIONS .agents/skills/verify-app/helpers/av-record.mjs stop --out "$OUT_ABS" --fps 2 --no-expect-audio --expect-motion` (or `--expect-audio` if `--with-audio` was played).
- **Stage B sensory audit.** Call `read_file` on `$OUT_ABS/review.mp4`, `$OUT_ABS/contact-sheet.png`, and `$OUT_ABS/frames/f_*.png`. Look closely for:
  - Any 1-frame flash/vanish of translations when clicking host controls or page text;
  - Translation font/size/line-height mismatch against original paragraph (UX-17) or horizontal overflow/table widening (UX-16);
  - `#mt-fab` obscuring content or jumping position, or sluggish/missing `⏳ 翻译中…` feedback.
  Write findings to `$OUT_ABS/sensory-audit.md`.
- **Cleanup.** Run `env -u NODE_OPTIONS .agents/skills/verify-app/helpers/chrome-harness.mjs stop --out "$OUT_ABS"` and confirm `$OUT_ABS/review.mp4` and `$OUT_ABS/av-report.json` survived.

## Gotchas

- **Never test `#btn-translate` by navigating the main tab to `popupUrl`:** `popup.jsx` queries `{ active: true, currentWindow: true }` and messages that active tab, and does not hydrate `pageTranslated` from `getPageStatus()` on reopen. Opening `popup.html` as the active tab has no content script, so `#status-badge` stays `未翻译` and `#btn-translate` fails. Always click the Chrome toolbar `AXPopUpButton` (`"大肚猴翻译..."` / `"BelliedMonkey Translator..."`) while the article tab stays active.
- **Do NOT use `cua-driver` `get_browser_state` / `browser_click` on throwaway Chrome:** In standard mode, `cua-driver` refuses externally launched Chrome (`launch_grant_required`). Use `get_window_state` + `click` with a consistent `"session"` label.
- **Built-in `<audio>` activates `PodcastTranslator`:** Passing `--with-audio` embeds `<audio id="fixture-audio">` without a VTT/SRT track, so clicking `#mt-fab` also mounts `#mt-pod-btn` (`译`) and shows `#mt-pod-overlay` ("字幕不可用") during audio playback — expected behavior, keep `--with-audio` opt-in when testing pure webpage translation.
- **Chrome 137+ silently ignores `--load-extension` (§2.D):** Always use `helpers/chrome-harness.mjs` (CDP `Extensions.loadUnpacked` with `--enable-unsafe-extension-debugging`).
- **Never gate readiness on `window.__mtMainLoaded` in page main world (§2.D):** It lives in the content script's isolated world and reads `undefined` from page JS. Gate on `#mt-fab`, `#mt-yt-btn`, or `data-mt-injected`.
- **Locale defaults to `uiLang: 'auto'` (toolbar button follows Chrome `--lang`):** Pass `--ui-lang zh_CN` (or `en`) to `chrome-harness.mjs` for extension UI labels, and `--lang zh-CN` / `en-US` when matching the Chrome toolbar `AXPopUpButton` title.
- **Never verify on free Google endpoint (BAN-19):** Always use DeepSeek (`key_chat_deepseek` + `apiKeyOwner: 'deepseek'`) or `--provider mock` for isolated offline checks.
