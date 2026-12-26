# BelliedMonkey Translator Verification Map

This directory is the maintained user-POV verification map for **BelliedMonkey Translator (大肚猴翻译)** across **macOS App**, **Physical iPhone**, and **Chrome Extension**. Read this index before driving any surface, then follow the matching feature file.

## Baseline preconditions

- Prefix `node` / `npm` commands with `env -u NODE_OPTIONS` (`PIT-28`).
- Run `env -u NODE_OPTIONS .agents/skills/verify-app/helpers/doctor.mjs --surface <macos|iphone|chrome|all> [--flavor global|china]` before driving and after any unexpected failure.
- Respect the **BEL-259 backend gate** when building: `env -u NODE_OPTIONS node build.js` needs `.local/backend.env` (or `MT_BACKEND_*`); `--flavor china` needs `MT_CHINA_BACKEND_*`; local Chrome-only preview without backend env can use `MT_ALLOW_PLACEHOLDER_BACKEND=1` (rejected by Safari/App builds).
- Before `npm run app:sync`, ensure `app/native/vendor/` exists (`env -u NODE_OPTIONS node scripts/fetch-native-deps.js`). Verify macOS `.app` byte-exact freshness via `doctor.mjs --surface macos --app "<.app>"` and iOS `.app` via `npm run verify:app-fresh -- "<.app>" [china]`.
- Enforce **single-copy hygiene (§2.0 / BAN-17)**: formal verification allows only one BelliedMonkey edition on a host/device at a time.
- Configure a non-free-Google provider (default **DeepSeek** from `.local/keys.md`, with `apiKeyOwner` set per BEL-257) for live translation paths (BAN-19). Use `--provider mock` only when explicitly isolating offline UI/layout/retry mechanics.
- Use reproducible playback corpora (`.local/spike/conv/conv.wav`, `say -v Tingting` / `Samantha` / `Kanya`) for every speech/audio flow (BAN-20; never live human speech).
- Unmute host speakers only during `--expect-audio` capture (`screencapture -A` records `-91 dB` while muted), then restore `output volume 88` + `output muted true` on teardown (`SUP-08`).
- Allocate an absolute artifact directory `OUT_ABS="$(OUT=".local/verify-app/$(date +%Y%m%d-%H%M%S)-<surface>-<slug>"; mkdir -p "$OUT" && cd "$OUT" && pwd)"` per run. Cleanup never deletes `$OUT_ABS`.
- Signed-in App features (`#signed-in`, `#app-settings`, `#app-listen`, `#app-docs`, `#app-drive`, `#review-view`) require an authenticated App session (`UX-24` login-first gate hides Home/Settings/Listen while on `#signed-out`). Automate sign-in with `helpers/auth-helper.mjs` (plus-alias `verify_email` in `.local/keys.md` + `gmail` CLI / `Mail.app` AX OTP or cached `verify_refresh_token[_cn]`; see [Automated Email Login](./auth-email-login.md)).

## Driving conventions

- Drive macOS App and Chrome Extension through **`cua-driver`** (`get_window_state` + `click` with a consistent `"session"` label), never legacy browser tools or ad-hoc `osascript activate` (BAN-18). On macOS App, call `bring_to_front` first so `WKWebView` exposes its Accessibility tree; on Chrome, `get_window_state` avoids `browser_prepare`'s `launch_grant_required` refusal on externally launched Chrome.
- Drive Physical iPhone through **USB `devicectl` + XCUITest `testDrive`** (`tools/ios-runner/README.md`) while displaying the screen in **QuickTime Player** (Camera = iPhone, Microphone = None, Float on Top). Quit **iPhone Mirroring** before any mic/audio test (DEV-05).
- Always wrap interactive journeys with `helpers/av-record.mjs start ...` → user actions → `helpers/av-record.mjs stop ...` so every run captures synchronized **Video + Audio** and runs automated frame/loudness/silence checks.
- Prefer stable handles (AX labels/`element_token`, DOM `id`, XCUITest `pred`/`text`) over raw coordinates. Use window-local pixels only when WKWebView/AX omits or truncates a control (e.g., large YouTube pages).
- Start each recipe from a known baseline state; never weaken a journey or skip an entry point to make a run pass.

## Two-stage A/V proof and skip reporting

Every feature proof requires **both** stages:

1. **Stage A — Functional & State Proof (硬判据):**
   - Confirm Frame-0 honesty (`$OUT_ABS/frames/frame_0000.png` shows the intended target window, unoccluded).
   - Confirm each feature-map action produced its observable UI end state.
   - Cross-check durable state outside the UI (storage/SQLite/IndexedDB, network request log, XCUITest attachments, or direct `POST http://127.0.0.1:<PORT>/eval` on Debug `MTTestBridge` — never `npm run test:mac -- --eval`).
2. **Stage B — Independent Sensory A/V Audit (看片 + 听片巡检):**
   - Watch and listen to `$OUT_ABS/review.mp4` via `read_file`, scan `$OUT_ABS/contact-sheet.png` and `$OUT_ABS/audio-waveform.png`, and inspect zoomed `$OUT_ABS/frames/f_*.png` around transitions.
   - Complete `$OUT_ABS/sensory-audit.md` across all 6 rubric categories (Visual & Layout, Feedback & Re-entry, State & Navigation, Audio Quality, A/V Sync & Pacing, Cleanup & Interference).
   - Record every visual/interaction/audio anomaly with `[severity] [mm:ss–mm:ss] [modality] observation`, even when Stage A passed.

Reporting rules:
- Record the feature ID, surface, build SHA, and entry point alongside every artifact.
- Report per-surface status honestly: `verified-live (A/V audited)` · `documented-not-run (reason)` · `verified-unreachable (missing prerequisite + attempted command)` · `N/A`.
- Never claim a skipped surface or entry point is covered through another surface (TST-03 / TST-04).

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing user-visible behavior, followed by exactly four H2 sections in this order:

1. `Sub-features` — short IDs with one line per behavior.
2. `How to get to it (user POV)` — every user entry point.
3. `Driving it with <harness>` — starts with `Preconditions:` and pairs each action with exact commands, Stage A proof, and Stage B A/V audit focus.
4. `Gotchas` — concrete repo traps that invalidate or distort verification runs.

## Features

- [Automated Email Login](./auth-email-login.md) — automated 6-digit email OTP (`gmail` CLI / `Mail.app` AX fallback + real UI) and zero-OTP rotated `token-seed` login across Chrome Extension, macOS App, and Physical iPhone (`helpers/auth-helper.mjs`).
- [macOS App Core & Layout](./macos-app-core.md) — boot curtain, 720px narrow/wide responsive layout, Home hierarchy, Wave 1 Unified Settings (wide `#sec-engines` default / narrow `#settings-home` drill-down) & TTS voice test, Review cards & storage verification via `helpers/macos-harness.mjs`.
- [macOS App Live Audio](./macos-live-audio.md) — Live Subtitles (system audio, `#app-subs-pip`, native `MTSubtitleBar`, M27 focus, M28 `⌘W` close-window continuity) & Conversation Live Interpretation (`#app-listen-ptt-mine`/`other`, Layer 0 native mute + 4-layer JS echo gate, TTS).
- [Physical iPhone App & Live Audio](./iphone-app-live.md) — USB install + XCUITest `testDrive` + QuickTime + Mac A/V capture for Conversation PTT, Live Subtitles PiP, Now Playing cleanup, background/lockscreen, and upgrade storage persistence.
- [Chrome Extension Webpage Translation](./chrome-webpage-translate.md) — throwaway Chrome via CDP `Extensions.loadUnpacked`, FAB `#mt-fab`, real toolbar popup, Wave 1 unified `options.html`, `#p-zh` same-language skip, UX-12 retry & `FailSurface` halts, and host-page parity.
- [Chrome Extension YouTube Desktop Subtitles](./chrome-youtube-bilingual.md) — desktop YouTube top-right `#movie_player` split pill `#mt-yt-btn` (`[译 | ▾]`) → `#mt-yt-menu`, centered bilingual overlay (`#mt-yt-overlay`), ad/pre-start gating, fullscreen, and synchronized A/V review.
- [Document Translation](./docs-translation.md) — Chrome Extension (`learn/docs.html` + `pdfjs-worker.mjs` / `pdfjs-polyfill.mjs`) & Host App (`#app-docs` + `window.__MT_PDFJS` `blob:` loader) with `pdfjs-dist@6.3.289`, page-scoped MT & IDB cache, `.docx`/`.md` (`B-11`)/image support, and `doc_vision` / `$0.20` grant image blocks.
- [Onboarding & Offline Pack Gating](./onboarding-packs.md) — App 3-screen onboarding & offline pack gate (`#signed-out` → `#firstrun-packs` quota/progress/`#packs-skip` fallback → `#signed-in` `#packs-pending`) and Extension 3-screen onboarding (`onboard.html` `welcome`/`engine`/`try` + `extObSeen`).
- [macOS Quick Translate & Screenshot OCR](./macos-quick-ocr.md) — macOS floating `NSPanel` (`#quick-root`, Matrix Row 10), `#sec-quick` settings, global hotkeys (`⌃⌥T` / `⌃⌥S`), non-destructive 16 MiB clipboard snapshot, Vision/cloud OCR, and `#quick` boot hygiene (0 IDB / 0 silent catalog fetches).
- [App Podcast Mode, iOS Live Activity & System Translation](./podcast-live-activity.md) — App Podcast Mode (`#app-drive`, read-only player, zero-duplicate preload cache, paused-only `#app-drive-explain`), iOS Dynamic Island Live Activity (`MTPodcastActivity`), and Matrix Row 9 iOS System Default Translation Extension (`#sec-systrans` / `TranslateExt`).
- [Web Media ASR & Learning Sync / Backup / Wipe](./web-asr-and-sync.md) — Extension Popup Tier-A ASR 5-state offer (`#asr-section`, `3-A` `blob:`/`manifest` pre-gate, `#asr-app-row`), multi-device learning sync (50MB quota progress-only sync), `.mtlearn` backup export/import, cache clear, and readback-verified full device wipe (`CorpusDataSection`).
- [Safari / App Store Hosted-Only Upgrade & Credential Isolation](./safari-hosted-upgrade.md) — legacy BYOK-to-hosted-only (`dist-appstore/` / `dist-china-appstore/`) storage convergence, zero-leak bidirectional relay guards, `#grant` auto-claim recovery, and webpage bilingual translation verification (`BEL-559`).

## Additional User-Facing Surfaces (Not Yet Mapped to Standalone Feature Recipes)

Do **not** claim these surfaces are covered by the eleven recipes above (TST-03 / TST-04); use their companion automated E2E gates and track dedicated interactive feature files as they are added:

| Surface | Concrete Source Entry Points | Companion Gate |
|---|---|---|
| Free `$0.20` Credit (`<GrantCard />`) & Apple / Google OAuth Sign-In | Free credit `<GrantCard />` claim/ledger flow & Apple/Google OAuth sign-in | `npm run test:grant`, `npm run test:oauth` |
| China Flavor Compliance (`dist-china/` / `com.belliedmonkeytranslator.cn`) | `build/china-gate.js`, `scripts/verify-backend-injected.js`, `verify-site-handoff.js` | `npm run test:app:china`, `npm run test:handoff`, `node build.js --flavor china` |
| Safari macOS/iOS/iPad Extension + Firefox + Windows (Matrix Rows 1–3, 5, 8) | `docs/verification-spec.md` §1, `scripts/win-matrix/*` | `/win-matrix`, `scripts/verify-setup-page.js` *(explicit submit receipts required in `docs/quality/TEMPLATE-QD-JUDGE-submit.md` Rows 9–10)* |
