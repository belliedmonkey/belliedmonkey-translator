# Onboarding & Offline Pack Gating (App 3-Screen · Extension 3-Screen)

BelliedMonkey Translator enforces two distinct first-run journeys tailored to each host's capabilities (`docs/interaction-spec.md`「App 首屏三段式」/「扩展首次引导」). On the **Host App** (`src/app/AppShell.jsx` + `src/app/firstrun.js`), new users progress through `#signed-out` (sign-in prerequisite, UX-24) → `#firstrun-packs` (offline ASR + high-quality TTS + base LID/VAD pack selection, quota meter, download progress, cellular/retry guards, and failure-only `#packs-skip` escape hatch) → `#signed-in` (showing persistent `#packs-pending` whenever skipped with missing packs). On the **Chrome Extension** (`extension/onboard/onboard.html` / `src/pages/onboard.jsx`), users never hit a login wall and instead walk through three live interactive screens — `welcome` (`#ob-steps`), `engine` (`#ob-fork` free-credit vs BYOK split, `#ob-modes` QuickSetup vs 3-engine manual tabs, `#ob-grant`), and `try` (`#ob-cta` opening a target-language sample page and stamping `extObSeen = 1`).

## Sub-features

- `app-firstrun-signed-out` boots an unauthenticated App onto `#signed-out` only (`visibleCount === 1`, no Settings/Home leak per UX-24), showing `#app-brand`, `#signin-why`, platform OAuth buttons (`#btn-apple` / `#btn-google`), email OTP expander (`#btn-signin` → `#signin-forms`), and China-only cross-border consent (`#xb-box` when backend is offshore).
- `app-firstrun-packs-gate` lands freshly signed-in users with missing packs on `#firstrun-packs`, showing `#packs-title`, language selection & base components inside `#packs-body`, recognition slot quota (`#packs-quota` / `#packs-quota-bar` / `#packs-quota-over`), cellular warning (`#packs-cellular` when cellular), download progress (`#packs-dl-progress`), primary CTA (`#packs-go`), and keeping `#packs-skip` (`稍后补包，先进入`) strictly **hidden** until an automatic retry fails (BEL-269).
- `app-firstrun-skip-pending` confirms that once `#packs-skip` is taken on failure (or packs remain incomplete with `listenPacksSkipped`), `#signed-in` persistently surfaces `#packs-pending` (`#packs-pending-go` reopens the unified pack manager `#firstrun-packs` with `#packs-manage-back`), and `#packs-sheet` (quota-full eviction sheet) stays outside `#firstrun-packs` with `acquireModalInert` (zero `aria-modal`).
- `ext-onboard-3step` opens `onboard/onboard.html` on `welcome` (`#ob-steps` with 3 illustrated items and `#ob-bar` at `33%`), advances via `#ob-next` (`开始设置`) to `engine` (`67%`) showing `#ob-fork` (`#ob-fork-grant` / `#ob-fork-key`) or mutually exclusive `#ob-modes` (`#ob-mode-quick` vs `#ob-mode-manual`), auto-submits an unapplied `#qs-key` instead of silently discarding it on `#ob-next`, advances to `try` (`100%`, footer hidden, `#ob-cta` sole primary button), and stamps `extObSeen = 1` + `#ob-done` (with `#ob-done-telemetry` disclosure).

## How to get to it (user POV)

- **macOS / iOS App:**
  - Launch a signed-out App to land on `#signed-out`, sign in via `helpers/auth-helper.mjs` (or email OTP) **without** `--skip-firstrun` to inspect `#firstrun-packs`; or from signed-in `#signed-in`, open **设置** (`#acct` → `#gear`) → **朗读与复习** (`button[data-sec="sec-langpacks"]`) → **管理离线语音包** to enter the same `#firstrun-packs` manager (`#packs-manage-back` visible).
- **Chrome Extension:**
  - On a fresh profile where `extObSeen` is unset and an engine is configured, open the toolbar popup and click `#first-run` (`第一次用？两分钟把它配好 →`), OR open **设置** (`options.html`) → click **重看开始使用引导**, OR navigate directly via `chrome-harness.mjs navigate --page onboard`.

## Driving it with chrome-harness.mjs, macos-harness.mjs, cua-driver, and av-record.mjs

Preconditions:

- `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/doctor.mjs --surface chrome` (and `--surface macos --app "<APP>"` for App passes) reports `cua_driver` PASS and fresh `dist/` / `dist-app/`.
- `OUT_ABS="$(OUT=".local/verify-app/$(date +%Y%m%d-%H%M%S)-onboarding"; mkdir -p "$OUT" && cd "$OUT" && pwd)"` exists; companion automated gates `env -u NODE_OPTIONS npm run test:onboard` and `npm run test:signin` pass.
- **Chrome Extension — Live 3-Screen Onboarding (`ext-onboard-3step`):**
  1. Launch isolated Chrome via `chrome-harness.mjs` (use `--provider none` to test the unconfigured `#ob-fork` choice screen, or `--provider deepseek` to verify QuickSetup prefill preservation when revisiting onboarding):
     ```bash
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/chrome-harness.mjs start \
       --out "$OUT_ABS" --dist "$PWD/dist" --provider none --target-lang zh-CN --ui-lang zh_CN
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/chrome-harness.mjs navigate \
       --out "$OUT_ABS" --page onboard
     ```
     Locate `<CHROME_PID>` and `<WID>` from `chrome-session.json` + `cua-driver call list_windows`, then start video recording:
     ```bash
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs start \
       --out "$OUT_ABS" --audio none --window <WID> --label "chrome-onboard"
     ```
  2. Inspect `welcome` via `cua-driver call get_window_state` (`#ob-bar` `33%`, 3-item `#ob-steps`, `#ob-next` `开始设置`, `#ob-skip` `以后再设置`).
  3. Click `#ob-next` via `cua-driver` `element_token` → confirm `engine` (`67%`) displays `#ob-fork` (`#ob-fork-grant` + `#ob-fork-key`) with `#ob-next` downgraded to secondary (`继续`, login is never a wall). Click `#ob-fork-key` (`我有自己的 API key`) → confirm `#ob-modes` (`#ob-mode-quick` / `#ob-mode-manual`) appears with `#ob-quick` and `#ob-manual` strictly mutually exclusive; click `#ob-mode-manual` then `#ob-mode-quick` to confirm tab switching.
  4. Click `#ob-next` → confirm `try` (`100%`) shows `#ob-cta` (`打开示例页面`) as the sole primary CTA while `#ob-next` and `#ob-skip` are hidden. Click `#ob-cta` (or `#ob-skip` in a skip branch) → confirm `#ob-done` renders with `#ob-done-telemetry` disclosure and `chrome.storage.local` persists `extObSeen === 1`.
  5. Stop recording and Chrome cleanly:
     ```bash
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs stop --out "$OUT_ABS" --fps 2 --no-expect-audio --expect-motion
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/chrome-harness.mjs stop --out "$OUT_ABS"
     ```
- **macOS App — Signed-Out Gate & Pack Manager (`app-firstrun-signed-out`, `app-firstrun-packs-gate`, `app-firstrun-skip-pending`):**
  1. Launch a verified Debug `.app` via `macos-harness.mjs start` (omit `--skip-firstrun` when testing cold first-run `#firstrun-packs`, or use `--auth token-seed --skip-firstrun` and open the unified pack manager from Settings → **朗读与复习**):
     ```bash
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/macos-harness.mjs start \
       --out "$OUT_ABS" --app "<APP>" --auth token-seed --skip-firstrun --window-size 1040,820
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs start \
       --out "$OUT_ABS" --audio none --window <WID> --label "macos-onboard-packs"
     ```
  2. Click `#acct` → `#gear` → `button[data-sec="sec-langpacks"]` → pack manager button to enter `#firstrun-packs`, verifying Top-Level View Exclusivity (`visibleCount === 1`), `#packs-quota` / `#packs-body` / `#packs-go`, and confirming `#packs-skip` is hidden in healthy state. Resize across `1040×780`, `820×760`, and `420×820` (`sweep-breakpoints`) to check narrow single-column full-width CTA vs wide layout, then click `#packs-manage-back` to return cleanly.
  3. Cross-check durable state via `macos-harness.mjs eval --out "$OUT_ABS" --js 'JSON.stringify({listenPacksDone:localStorage.getItem("mt:listenPacksDone"),listenPacksSkipped:localStorage.getItem("mt:listenPacksSkipped")})'`.
  4. Stop recording and app cleanly (`av-record.mjs stop` + `macos-harness.mjs stop`).
- **Stage A functional cross-check:** Confirm `av-report.json` has `ok: true` (Frame-0 honest, motion detected), `extObSeen === 1` in Chrome `chrome.storage.local`, and App `visibleCount === 1` across `#signed-out` / `#firstrun-packs` / `#signed-in`.
- **Stage B sensory audit:** Call `read_file` on `$OUT_ABS/review.mp4`, `$OUT_ABS/contact-sheet.png`, and transition frames. Verify smooth step progress bar (`33% → 67% → 100%`), zero leaking `#ob-grant` / `#ob-quick` islands on `welcome` or `try`, sticky `#ob-foot` keeping primary CTAs visible above the fold at both narrow and wide widths, and zero overlapping buttons in `#firstrun-packs`. Write findings to `$OUT_ABS/sensory-audit.md`.

## Gotchas

- **Extension `onboard.html` does NOT load `auth.js`:** Clicking `#ob-fork-grant` opens `options.html#grant` in a new tab to avoid dual PKCE verifier collisions; `onboard.jsx` watches `grantTail` in `chrome.storage.local` to auto-advance (`#ob-fork-wait` → `forkLanded`).
- **`#ob-grant` and `#ob-quick` are imperative islands (`useLayoutEffect`):** Both renderers clear `hidden = false` internally when populated, so `onboard.jsx` immediately re-applies `props.hidden`; watch for island bleed-through on `welcome` / `try` during Stage B frame review.
- **Unapplied `#qs-key` guard on `#ob-next`:** On the `engine` screen, if `#qs-key` has text and `#qs-res` is still hidden, clicking `#ob-next` triggers `#qs-apply` **without advancing** so users never silently lose an unsubmitted key.
- **App `onboardSeen` vs Extension `extObSeen` are intentionally separate keys:** App `chrome-shim.js` lives on `file://` `localStorage` and does not share storage with the browser extension (`test/ext-ob-seen.test.js`).
- **Never burn the `$0.20` free credit during onboarding verification:** Test `#ob-fork-grant` navigation without completing a real grant claim; restore DeepSeek BYOK or use `--provider none` in throwaway profiles (BAN-19).
