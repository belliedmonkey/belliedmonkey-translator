# Automated Email Login (Chrome Extension · macOS App · Physical iPhone)

BelliedMonkey Translator uses passwordless email OTP sign-in (`extension/learn/auth.js`: `POST /auth/v1/otp` → `POST /auth/v1/verify`) on all three surfaces — plus an optional plus-alias password path (`POST /auth/v1/token?grant_type=password`) on macOS/iPhone App (`#app-use-pw`). `helpers/auth-helper.mjs` automates login end to end using a dedicated plus-alias stored strictly in gitignored `.local/keys.md` (`verify_email`), reading live 6/8-digit OTP emails via the connected Gmail plugin CLI (`gmail readonly read`) with automatic fallback to macOS **`Mail.app` AX tree via `cua-driver`** (`--otp-source auto|gmail|mail-app`, never AppleScript `tell application "Mail"` Automation TCC), resolving shared `.local/` across isolated git worktrees (`BAN-02`), and caching the rotated `refresh_token` (`verify_refresh_token[_cn]`) so non-auth feature suites can sign in instantly via `--mode token-seed` with zero OTP emails.

## Sub-features

- `auth-chrome-otp` drives the Chrome Extension real account sign-in flow on `options/options.html#sync` (`#btn-sync-email` → `#sync-email` → `#btn-sync-code` → live Gmail / Mail.app 6-digit OTP → `#sync-code` → `#btn-sync-verify` → `#sync-in` visible + `chrome.storage.local.learnAuth` persisted + `verify_refresh_token` cached + DeepSeek BYOK preserved per BAN-19).
- `auth-chrome-seed` signs a fresh throwaway Chrome profile in without sending OTP emails (`chrome-harness.mjs start --auth token-seed` or `auth-helper.mjs login-chrome --mode token-seed`), immediately rotating `verify_refresh_token` in `.local/keys.md` and verifying `#sync-in` renders signed-in state.
- `auth-macos-otp` drives the signed-out macOS App (`#signed-out` → optional `#xb-check` → `#btn-signin` → `#email` → `#send` → live Gmail / Mail.app OTP → `#code` → `#verify`) via `cua-driver` AX clicks until `#signed-out` retires to `#firstrun-packs` or `#signed-in`, with `--mode ui-password` (via `#app-use-pw`) and `--mode token-seed` (via Debug `MTTestBridge` `/eval`) as fast alternatives (`macos-harness.mjs start --auth ...`).
- `auth-iphone-otp` drives the signed-out Physical iPhone App via two-phase XCUITest `testDrive` (Phase 1: `launch` → email link → `type` email → `发送验证码`; Mac fetches live Gmail / Mail.app OTP; Phase 2: `activate` without relaunching → `type` 6-digit code → `登录`), plus single-phase `--mode ui-password`.
- `auth-safety-guards` enforces the primary-account plus-alias guard (refuses non-`+` emails by default), masks/scrubs all emails, OTP codes, passwords, tokens, and UDIDs across stdout/stderr/artifacts (`BAN-21`), and restores DeepSeek BYOK (`apiKeyOwner: 'deepseek'`) if auto-claimed `$0.20` free credit overwrites the engine (`BAN-19`).

## How to get to it (user POV)

- **Chrome Extension:** Open `options/options.html` → in wide view (`≥720px`) click **账号与数据** (narrow `<720px` taps **账号** row on `#settings-home`; or navigate directly to `options.html#sync` at any width) → click **或用邮箱登录** (`#btn-sync-email`) → enter email (`#sync-email`) → click **发送验证码** (`#btn-sync-code`) → enter 6-digit code (`#sync-code`) → click **登录** (`#btn-sync-verify`).
- **macOS App / Physical iPhone:** Launch signed-out App on `#signed-out` → (China cross-border only: check `#xb-check`) → click/tap **或用邮箱登录** (`#btn-signin`) → enter email (`#email`) → click/tap **发送验证码** (`#send`) → enter 6-digit code (`#code`) → click/tap **登录** (`#verify`). Typing a `+` plus-alias also reveals **使用密码登录** (`#app-use-pw`).

## Driving it with auth-helper.mjs, cua-driver, testDrive, and av-record.mjs

Preconditions:

- Gitignored `.local/keys.md` defines `verify_email = <gmail_local>+verify@gmail.com` (optional `verify_email_cn` for China flavor; optional `verify_password` for `ui-password`). Never use the primary account holding real user sync cards.
- `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/doctor.mjs --surface all` reports `verify_auth` PASS (plus-alias present, either `gmail` CLI or macOS `Mail.app` AX window ready, real `.local/backend.env` or built `dist/` configured per BEL-259).
- `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/auth-helper.mjs status --flavor global` confirms masked `verify_email`, OTP channel readiness (`gmail` CLI and/or `Mail.app` AX fallback), and backend host (never echoes raw secrets; automatically locates the main checkout's `.local/` when invoked inside an isolated git worktree per `BAN-02`).
- `OUT_ABS="$(OUT=".local/verify-app/$(date +%Y%m%d-%H%M%S)-auth-login"; mkdir -p "$OUT" && cd "$OUT" && pwd)"` exists.

- **Chrome Extension — Live UI OTP proof (`auth-chrome-otp`, also bootstraps `verify_refresh_token`).** Launch throwaway Chrome, start recording, run `login-chrome --mode ui-otp` (or pass `--auth ui-otp` directly to `chrome-harness.mjs start`), then stop and audit:
  ```bash
  env -u NODE_OPTIONS .claude/skills/verify-app/helpers/chrome-harness.mjs start \
    --out "$OUT_ABS" --dist "$PWD/dist" --provider deepseek --ui-lang zh_CN
  # Locate Chrome <WID> via `cua-driver call list_windows '{"pid":<CHROME_PID>}'`, then record:
  env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs start \
    --out "$OUT_ABS" --audio none --window <WID> --label "auth-chrome-otp"

  env -u NODE_OPTIONS .claude/skills/verify-app/helpers/auth-helper.mjs login-chrome \
    --out "$OUT_ABS" --mode ui-otp --flavor global --keep-tab

  env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs stop \
    --out "$OUT_ABS" --fps 2 --no-expect-audio --expect-motion
  env -u NODE_OPTIONS .claude/skills/verify-app/helpers/chrome-harness.mjs stop --out "$OUT_ABS"
  ```
  - **Stage A proof:** JSON output reports `ok: true`, `mode: "ui-otp"`, `refreshTokenSaved: true`, `deepseek.preserved: true`, and zero raw email/OTP/token strings. Confirm `auth-helper.mjs status` now reports `refreshTokenCached: true`.
- **Chrome Extension — Fast zero-OTP sign-in (`auth-chrome-seed`).** For any non-auth Chrome suite that needs a signed-in session without spending OTP rate limits:
  ```bash
  env -u NODE_OPTIONS .claude/skills/verify-app/helpers/chrome-harness.mjs start \
    --out "$OUT_ABS" --dist "$PWD/dist" --provider deepseek --auth token-seed --ui-lang zh_CN
  ```
  - **Stage A proof:** `chrome-session.json` records `auth.signedIn: true`, `auth.mode: "token-seed"`, and `auth.maskedEmail` (never raw email/token); `#sync-in` renders signed-in state immediately.
- **macOS App — Automated sign-in (`auth-macos-otp`).** Use `helpers/macos-harness.mjs start --auth <mode>` (manages launch, AX hydration, `MTTestBridge`, `lsregister -u` & `SUP-08` mute restore via `stop`), or launch the verified `.app` bundle + start `av-record.mjs start --audio none --window <WID>` alongside standalone `auth-helper.mjs login-macos`:
  ```bash
  # Primary harness workflow:
  env -u NODE_OPTIONS .claude/skills/verify-app/helpers/macos-harness.mjs start \
    --out "$OUT_ABS" --app "<APP>" --auth token-seed --skip-firstrun --window-size 1040,820

  # Real UI OTP (works on any signed macOS build; uses cua-driver AX clicks + Gmail / Mail.app OTP):
  env -u NODE_OPTIONS .claude/skills/verify-app/helpers/auth-helper.mjs login-macos \
    --mode ui-otp --flavor global

  # Fast standalone token seed (Debug builds with MTTestBridge):
  env -u NODE_OPTIONS .claude/skills/verify-app/helpers/auth-helper.mjs login-macos \
    --mode token-seed --flavor global --skip-firstrun
  ```
  - **Stage A proof:** JSON / `macos-session.json` reports `signedIn: true` (or `ok: true`) and `screen: "signed-in"` or `"firstrun-packs"`; note `ui-otp`/`ui-password` emit `deepseek` preservation status in stdout, and `MTTestBridge /eval` confirms `localStorage.getItem('mt:learnAuth')` holds the test account session while DeepSeek BYOK remains intact.
- **Physical iPhone — Two-phase XCUITest OTP sign-in (`auth-iphone-otp`).** Ensure `doctor.mjs --surface iphone` passes (`usb_device`, `xcuitest_runner`), QuickTime viewfinder is recording via `av-record.mjs start --audio none --rect <x,y,w,h>`, then run:
  ```bash
  env -u NODE_OPTIONS .claude/skills/verify-app/helpers/auth-helper.mjs login-iphone \
    --out "$OUT_ABS" --mode ui-otp --flavor global
  ```
  - **Stage A proof:** Exported XCUITest attachments in `$OUT_ABS/ios-auth-phase1-att` (`auth-phase1-sent`) and `$OUT_ABS/ios-auth-phase2-att` (`auth-phase2-done`) confirm transition from `#signed-out` → `#code-form` → `#firstrun-packs`/`#signed-in` with zero raw secrets printed.
- **Stage B sensory audit.** Call `read_file` on `$OUT_ABS/review.mp4` and `$OUT_ABS/contact-sheet.png` (and key `$OUT_ABS/frames/f_*.png`). Verify clean disabled/loading states on `#btn-sync-code`/`#btn-sync-verify` (or `#send`/`#verify`) per UX-02/04, smooth collapse from `#sync-out`/`#signed-out` into `#sync-in`/`#signed-in`, no clipped Chinese/English labels, and no stuck spinners. Write findings to `$OUT_ABS/sensory-audit.md`.

## Gotchas

- **Supabase GoTrue refresh tokens rotate on every use:** Never copy a refresh token manually into multiple scripts; `auth-helper.mjs` immediately writes each rotated token back to `.local/keys.md` (`verify_refresh_token[_cn]`). If a concurrent run invalidates the cached token, run `--mode ui-otp` once to re-seed.
- **Do not spam OTP requests (GoTrue rate limits):** Use `--mode ui-otp` when verifying the sign-in flow itself (or once to bootstrap the refresh token). Use `--mode token-seed` for repeated non-auth suites so Supabase email rate limits are never tripped.
- **Free `$0.20` grant auto-claim vs `BAN-19`:** Signing into a fresh test account triggers auto-claim of the `$0.20` free grant (`bmg_*` key). `auth-helper.mjs` preserves/restores DeepSeek BYOK (`apiKeyOwner: 'deepseek'`) by default — clearing any leftover grant `apiModel` / `apiBaseUrl` (such as `qwen3.7-plus`) so DeepSeek BYOK calls never inherit the grant model ID; pass `--no-preserve-deepseek` only when explicitly verifying the free-grant experience itself.
- **Chrome `options.html` hash anchor is `#sync` (not `#sec-account`):** `ANCHORS['#sync']` in `src/pages/options.jsx` activates the `sec-account` pane and scrolls `#sync-section` into view.
- **macOS `WKWebView` typing interleaving (`PIT-18`):** External `type_text` can interleave characters in macOS `WKWebView`. When a Debug `MTTestBridge` is listening, `login-macos --mode ui-otp` populates `#email` / `#code` via native input setter + `input` event while keeping all button clicks (`#btn-signin`, `#send`, `#verify`) on real `cua-driver` AX clicks.
- **iPhone Phase 2 MUST use `activate` (never `launch`):** Relaunching the iOS App between Phase 1 and Phase 2 resets `#code-form` back to `#signed-out`, invalidating the OTP entry screen.
- **Never read `Mail.app` via `osascript 'tell application "Mail"'`:** AppleScript Automation triggers a separate macOS Automation TCC consent modal that blocks headless/agent runs. `auth-helper.mjs` (`--otp-source mail-app` or `auto` fallback when `gmail` CLI is unavailable) reads `Mail.app` exclusively through already-authorized `cua-driver` Accessibility snapshots, triggers `⌘⇧N` (Check for New Mail), diffs against a pre-send snapshot of existing 6/8-digit codes (filtering `YYYYMMDD` dates), and restores focus back to the target Chrome/App window afterward.
- **Zero-secret discipline (`BAN-21`):** Never pass `fetch-otp --raw` output into committed files, `echo`, PR descriptions, or Linear comments. Inspect screenshots/videos before sharing outside `.local/verify-app/` since `#sync-who` / `#who` display the full test plus-alias (`LearnAuth.displayName(session)` unmasked), whereas CLI JSON/session files redact `maskedEmail`.
