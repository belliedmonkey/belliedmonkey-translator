---
name: verify-app
description: "Drive and interactively verify BelliedMonkey Translator (大肚猴翻译) across macOS App, physical iPhone, and Chrome Extension with synchronized video + audio recording and independent sensory watch/listen review. Use whenever verifying user-facing changes, reproducing UI/interaction/audio bugs, or running pre-release visual and auditory audits."
---

# Verify BelliedMonkey Translator (macOS App · Physical iPhone · Chrome Extension)

Scripted, real-surface interactive verification with **synchronized Video + Audio capture** and a **two-stage proof gate**:
- **Stage A (Functional & State Proof):** drive the real UI and cross-check durable state (storage, network, DB, logs) — never trust "passed" or screenshots alone.
- **Stage B (Independent Sensory A/V Audit):** watch the recorded video and **listen to the recorded audio track** (using a fresh read-only reviewer via `read_file` on `review.mp4`, `contact-sheet.png`, `audio-waveform.png`, and `frames/`) to catch visual/interaction/audio defects that pass functional assertions (flicker, clipping, missing loading/disabled states, TTS truncation/overlap/silence, A/V sync lag, echo loops, focus steals).

Governing repo specs: `docs/verification-spec.md` (single source of truth, including §1 11-row release matrix), `docs/interaction-spec.md` (UX rules), and `docs/conventions-digest.md`.

> **Hard repo invariants enforced by this skill:**
> - **BAN-17 / §2.0:** At most **one** BelliedMonkey edition installed per host/device during formal verification (global and CN must not coexist).
> - **BAN-18:** Drive desktop GUIs and Chrome via **`cua-driver` only** (never legacy browser tools or ad-hoc `osascript` activation).
> - **BAN-19:** Configure a non-free-Google provider (default **DeepSeek** from `.local/keys.md`, with `apiKeyOwner` set per BEL-257) for live translation tests — never verify against the free Google endpoint.
> - **BAN-20 / §0.5:** Never rely on live human speech for audio/STT tests; play reproducible corpora (`.local/spike/conv/conv.wav`, `say -v Tingting` / `Samantha` / `Kanya`).
> - **BAN-21:** Never echo, log, or commit API keys, session tokens, personal emails, or raw device UDIDs.
> - **DEV-01 / §0.4.0:** Physical iPhone verification uses XCUITest `testDrive` + QuickTime live viewfinder (Mic = None) + Mac A/V recording + frame/audio audit — never fall back to a single end-state screenshot.
> - **PIT-28:** Prefix every `node` / `npm` command with `env -u NODE_OPTIONS` so stale host preloads cannot crash child scripts.
> - **SUP-08:** Unmute host audio only for the duration of A/V capture (because `screencapture -A` records silent `-91 dB` while muted), then restore `output volume 88` + `output muted true` on teardown.
> - **REPRO-BEFORE-FIX (2026-12-26, pstack `/correct`):** Never fix a bug from code reading alone. Reproduce it first on the pre-fix baseline (or stop and submit the root-cause analysis + fix plan for explicit human review when unreproducible). For any bug touching interaction, visuals, layout, or audio, record **BOTH** a pre-fix baseline reproduction video (`--before-dir`) AND a post-fix comparison video (`--after-dir`) on the same surface/flow and pass `env -u NODE_OPTIONS node scripts/check-repro-gate.js`.

---

## Proof Artifact Location

Every run writes to its own gitignored directory:

```bash
RUN_ID="$(date +%Y%m%d-%H%M%S)-<surface>-<slug>"
OUT=".local/verify-app/$RUN_ID"
OUT_ABS="$(mkdir -p "$OUT" && cd "$OUT" && pwd)"
```

Cleanup tears down ONLY verified processes and throwaway profiles created by this run, **never** `$OUT_ABS`. After cleanup, confirm `$OUT_ABS/review.mp4`, `$OUT_ABS/av-report.json`, and `$OUT_ABS/sensory-audit.md` still exist.

---

## Doctor (Run First & After Any Surprise)

One read-only command checks all three surfaces, `cua-driver` permissions, `ffmpeg` + `screencapture -A`, display wake state, host audio mute state (`SUP-08`), `.local/keys.md` slots (masked), automated email login readiness (`verify_auth`: plus-alias `verify_email`, `gmail` CLI, cached refresh token, backend), audio corpus, single-copy hygiene (§2.0), `app/native/vendor/` presence, build freshness (including macOS `.app` byte-exact MD5 check), `CHROME_BIN` profile-pinning guard, and connected iPhone/runner/QuickTime state (with UDIDs redacted per `BAN-21`):

```bash
# Check all three surfaces (global or china flavor)
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/doctor.mjs --surface all
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/doctor.mjs --surface all --flavor china

# Target one surface (add --json for machine parsing)
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/doctor.mjs --surface macos --app "<path/to/BelliedMonkey Translator.app>"
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/doctor.mjs --surface iphone
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/doctor.mjs --surface chrome
```

Stop and resolve any `FAIL` before driving:
- `cua_driver` FAIL → run `cua-driver permissions grant` and verify Accessibility + Screen Recording.
- `display_awake` FAIL → wake the display; `screencapture` on a sleeping/locked display produces black or throttled video.
- `audio_output_mute` WARN → temporarily unmute before any `--expect-audio` capture, and restore `output volume 88` + `output muted true` afterward (`SUP-08`).
- `native_vendor` WARN on macOS → run `env -u NODE_OPTIONS node scripts/fetch-native-deps.js` (or symlink `app/native/vendor/`) before `npm run app:sync`.
- `single_copy_ban17` WARN/FAIL → uninstall duplicate copies before claiming a formal pass (§2.0).
- `app_freshness` FAIL → rebuild & `env -u NODE_OPTIONS npm run app:sync`; stale `.app` results are invalid (#536).
- `mirroring_mic_conflict` WARN on iPhone → quit **iPhone Mirroring** before any mic/STT test (it zeroes iPhone PCM, DEV-05).

---

## Launch

Always unset `NODE_OPTIONS` (`PIT-28`), and unset proxy vars for local endpoints (`unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY all_proxy` — except keep system/env proxy available to Chrome when testing external blocked sites like YouTube from mainland China).

### Backend Gate (BEL-259)

Shippable `node build.js` builds enforce the BEL-259 backend gate:
- **Global (`dist/` + `dist-app/`):** requires `MT_BACKEND_URL` + `MT_BACKEND_ANON_KEY` (via env or gitignored `.local/backend.env`).
- **China (`dist-china/` + `dist-app-china/`):** requires `MT_CHINA_BACKEND_URL` + `MT_CHINA_BACKEND_ANON_KEY`.
- **Local extension-only preview without backend env:** `MT_ALLOW_PLACEHOLDER_BACKEND=1 env -u NODE_OPTIONS node build.js` writes `dist/.not-shippable` (no zip; rejected by `build-safari.sh` and `verify:ios`; host App builds always require real backend config).
- Keep build output visible in the terminal; never redirect `node build.js` or `npm run app:sync` to `/dev/null` (#536).

### 1. macOS App

Build fresh assets, sync native patches, compile a fresh Debug bundle, and verify byte-exact freshness before launching:

```bash
# Ensure native vendor deps exist (required by app:sync for sherpa-onnx)
test -d app/native/vendor || env -u NODE_OPTIONS node scripts/fetch-native-deps.js

# Build global (add `--flavor china` only when China backend env vars are configured)
env -u NODE_OPTIONS node build.js
env -u NODE_OPTIONS bash build-safari.sh global macos </dev/null || true
env -u NODE_OPTIONS npm run app:sync   # non-zero exit is a real failure, never skip

# Build signed Debug app with MTTestBridge enabled (ENABLE_INCOMING_NETWORK_CONNECTIONS=YES
# is required on sandboxed macOS builds for loopback 127.0.0.1:8790-8799 /ping & /eval):
rm -rf .local/mac-verify-dd
env -u NODE_OPTIONS -u MARKETING_VERSION xcodebuild \
  -project "safari-project/BelliedMonkey Translator/BelliedMonkey Translator.xcodeproj" \
  -scheme "BelliedMonkey Translator (macOS)" -configuration Debug \
  -derivedDataPath .local/mac-verify-dd DEVELOPMENT_TEAM=X2Q85MABWK \
  ENABLE_INCOMING_NETWORK_CONNECTIONS=YES -allowProvisioningUpdates build

APP="$PWD/.local/mac-verify-dd/Build/Products/Debug/BelliedMonkey Translator.app"
# Verify macOS byte-exact freshness via doctor.mjs (note: scripts/check-app-freshness.js
# currently false-fails on macOS because iOS-only ExtCopy.json/ExtEngine.js do not exist on macOS):
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/doctor.mjs --surface macos --app "$APP"
```

Launch the exact built `.app` (never overwrite a protected `/Applications/BelliedMonkey Translator.app`) via `helpers/macos-harness.mjs`, which verifies byte-exact MD5 freshness against `dist-app/`, locates `<PID>` / main `<WID>`, probes `MTTestBridge` (`127.0.0.1:8790–8799`), calls `bring_to_front` tolerantly (ignoring `partial` status when auxiliary windows exist) to hydrate `WKWebView`'s Accessibility tree, optionally runs `auth-helper.mjs login-macos`, and cleans up cleanly via `lsregister -u` + `SUP-08` mute restore:

```bash
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/macos-harness.mjs start \
  --out "$OUT_ABS" \
  --app "$APP" \
  --auth token-seed \
  --skip-firstrun
# Optional flags:
#   --flavor china               Check dist-app-china/ freshness & CN bundle
#   --auth none|ui-otp|ui-password|token-seed
#   --unmute [--volume 35]       Temporarily unmute host speakers for --audio system runs
#   --window-size 1040,780       Set initial window dimensions
#   --skip-freshness             Skip MD5 check (only for inspecting Release/TestFlight bundles)
```

**Isolation & hygiene:** macOS App shares its container and Keychain per `bundle_id` (`com.belliedmonkeytranslator`). Check `lsof` on `WebKit.Networking` to confirm which `localstorage.sqlite3` (`~/Library/Containers/...` sandboxed vs `~/Library/WebKit/...` unsandboxed) is live (§2.G). `macos-harness.mjs stop` terminates ONLY the verified PID launched by that session, runs `lsregister -u` on temporary `.local/` / DerivedData `.app` bundles (and embedded `.appex`) so zero ghost `pluginkit` entries remain, restores `output volume 88` + `output muted true` (`SUP-08`), and preserves `$OUT_ABS`.

### 2. Physical iPhone

USB (`devicectl`) requires the phone **unlocked**; XCUITest `testDrive` drives UI without touching iPhone's microphone.

```bash
# 0. Confirm device & shut down simulators so they cannot hijack LAN endpoints (§0.4.2)
xcrun simctl shutdown all
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/doctor.mjs --surface iphone

# 1. Optional: install fresh iOS build over USB (pass trailing `china` arg for CN flavor)
env -u NODE_OPTIONS npm run verify:app-fresh -- "<path/to/ios/BelliedMonkey Translator.app>"
xcrun devicectl device install app --device "$IOS_UDID" "<path/to/ios/BelliedMonkey Translator.app>"

# 2. Ensure QuickTime Player is open -> File > New Movie Recording -> Camera: iPhone, Microphone: None -> View > Float on Top
# (Human sets QuickTime source once; never select iPhone Microphone or it steals iPhone mic per DEV-02.)
```

**Isolation:** Only one physical iPhone run at a time. Quit **iPhone Mirroring** before any mic/speech/TTS test (DEV-05). Confirm `doctor.mjs --surface iphone` shows `single_copy_ban17` PASS and `mirroring_mic_conflict` PASS.

**Mandatory Mobile Settings / Layout Gate (`BEL-374`):** Any PR touching `src/app/`, `src/shared/settings/`, or `app/style.css` **MUST NOT** rely solely on Mac narrow/iPad-width window resizing (`macos-harness resize`) as a proxy for iOS mobile. Before submission, run at least **1 physical iPhone `verify-app` A/V pass (Stage A + Stage B)** explicitly verifying:
1. **Native `<select>` controls:** real `WKWebView` popup/picker sheet opening, item selection, inline SVG chevron alignment, and `≥44pt` touch targets;
2. **Soft keyboard behavior:** tapping input/password fields (including `#notes-api-key` via `elementType == 50`) raises the iOS keyboard/accessory bar while pushing the focused field and controls clear without occlusion, and dismissing restores scroll cleanly;
3. **Narrow `393px` + Light / Warm Organic Dark + TTS audio:** drill-down / `返回` / `完成` safe-area spacing and audible speaker playback (`--audio mic --expect-audio`, `SUP-08` mute restore).

### 3. Chrome Extension

Modern Chrome (137+) blocks `--load-extension`. Always launch an isolated throwaway profile via `helpers/chrome-harness.mjs` (uses CDP `Extensions.loadUnpacked`, reads `key_chat_deepseek` first, sets `apiKeyOwner` per BEL-257, suppresses Chrome's native translate bubble, and keeps local CDP unproxied while preserving Chrome's network proxy):

```bash
env -u NODE_OPTIONS node build.js

env -u NODE_OPTIONS .agents/skills/verify-app/helpers/chrome-harness.mjs start \
  --out "$OUT_ABS" \
  --dist "$PWD/dist" \
  --provider deepseek \
  --target-lang zh-CN \
  --ui-lang zh_CN
# Optional flags:
#   --flavor china              Use dist-china/ by default
#   --auth ui-otp|token-seed    Automatically sign in via helpers/auth-helper.mjs (default: none)
#   --otp-source auto|gmail|mail-app  OTP channel for ui-otp (default: auto = gmail CLI -> Mail.app AX fallback)
#   --url "<url>"               Open live page (e.g. YouTube); defaults to built-in EN + #p-zh fixture
#   --lang en-US                Force Chrome UI locale (prevents YouTube from auto-picking zh-CN CC)
#   --proxy-server <url>        Explicit Chrome proxy if needed
#   --with-audio                Embed conv.wav <audio> player in built-in fixture
#   --provider mock [--fail-mock]  Offline local mock (with optional 502 retry check for UX-12)
```

**Isolation:** Each run creates its own `$OUT_ABS/chrome-profile` and dynamic CDP port, never touching your daily Chrome profile.

### 4. Automated Email Login (All Three Surfaces)

Never rely on manual OTP entry or the user's primary account (which holds real synced corpus cards). Configure a dedicated Gmail plus-alias (`verify_email = <user>+verify@gmail.com`) in gitignored `.local/keys.md`, then drive sign-in via `helpers/auth-helper.mjs` (reads live 6/8-digit OTP via the connected `gmail` plugin CLI with automatic fallback to macOS **`Mail.app` AX tree via `cua-driver`** — never `osascript 'tell application "Mail"'` Automation TCC — resolves shared `.local/` automatically across git worktrees per `BAN-02`, caches rotated `verify_refresh_token[_cn]`, masks all secrets per `BAN-21`, and preserves DeepSeek BYOK per `BAN-19`):

```bash
# Check readiness (masked — never prints email/tokens; reports both gmail CLI and Mail.app AX fallback)
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/auth-helper.mjs status --flavor global

# Chrome Extension: live real-UI OTP (bootstraps verify_refresh_token) or zero-OTP token-seed
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/auth-helper.mjs login-chrome --out "$OUT_ABS" --mode ui-otp
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/chrome-harness.mjs start --out "$OUT_ABS" --provider deepseek --auth token-seed

# macOS App: real-UI OTP (cua-driver AX clicks; pass --otp-source mail-app to force Mail.app AX) or Debug token-seed
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/auth-helper.mjs login-macos --mode ui-otp
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/auth-helper.mjs login-macos --mode token-seed --skip-firstrun

# Physical iPhone: two-phase XCUITest testDrive + live Gmail / Mail.app OTP
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/auth-helper.mjs login-iphone --out "$OUT_ABS" --mode ui-otp
```

See [`features/auth-email-login.md`](features/auth-email-login.md) for full Stage A/B proof steps and gotchas.

---

## Drive

### macOS App (`macos-harness.mjs` + `cua-driver` + Direct `MTTestBridge`)

Always pass a consistent `"session"` label across `get_window_state`, `click`, and `set_window_frame` (snapshots belong to the session that read them). Prefer `helpers/macos-harness.mjs` to eliminate manual coordinate scaling, `AXPress` focus-ring artifacts, and breakpoint boilerplate:

```bash
# Resize or sweep all 3 standard breakpoints (wide-mac 1040x780, wide-ipad 820x760, narrow 420x820; UX-30)
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/macos-harness.mjs sweep-breakpoints --out "$OUT_ABS"
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/macos-harness.mjs resize --out "$OUT_ABS" --preset narrow --screenshot "$OUT_ABS/narrow.png"

# Click via AX element_token, or force a Retina-scaled foreground pointer click (avoids AXPress stuck focus ring)
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/macos-harness.mjs click --out "$OUT_ABS" --query "设置"
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/macos-harness.mjs click --out "$OUT_ABS" --selector "#acct" --delivery foreground

# Direct MTTestBridge eval (never `npm run test:mac -- --eval`; add `--readonly` to hard-reject mutating shortcuts)
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/macos-harness.mjs eval --out "$OUT_ABS" --readonly --js 'localStorage.getItem("mt:uiLang")'

# Compare two consecutive clean macOS boots (`initial-state.json`) or run 3-check admission self-test (`BEL-557`)
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/verify-admission.mjs compare-initial-state "$OUT_A/initial-state.json" "$OUT_B/initial-state.json"
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/verify-admission.mjs --self-test
```

> **macOS gotchas:**
> - **Do NOT use `npm run test:mac -- --eval '<js>'` for state inspection:** `scripts/test-mac.js` calls `stashS()` before resolving `BASE` and unconditionally calls `stashR()` on exit, which silently wipes 10 listen settings and corrupts stdout with volume-restore logs. Use `macos-harness.mjs eval` or `curl -sS -X POST "http://127.0.0.1:<PORT>/eval" -d '<js>'`.
> - **`AXPress` focus-ring retention vs foreground pointer:** On macOS `WKWebView`, AX `element_token` clicks (`AXPress`) can leave a stuck focus ring on sidebar navigation tabs; use `macos-harness.mjs click --selector <css> --delivery foreground` (or `--query <label> --delivery foreground`) for Retina screenshot-scaled real pointer clicks.
> - **WKWebView typing (§2.G):** External `type_text` can interleave characters and `⌘V` is ignored; seed via storage or ask the human for long text entry.

### Physical iPhone (`tools/ios-runner` `testDrive` + Audio Corpus)

Resolve `OUT_ABS` **before** `cd .local/spike/S6` (never pass relative `"$PWD/$OUT/..."` inside the subshell, or `$PWD` double-joins `.local/spike/S6`!). Clear any prior `.xcresult` before running:

```bash
rm -rf "$OUT_ABS/ios-run.xcresult"
(
  cd .local/spike/S6
  TEST_RUNNER_MT_TARGET_BUNDLE=com.belliedmonkeytranslator \
  TEST_RUNNER_MT_SCRIPT='[
    {"op":"launch"},{"op":"alerts"},
    {"op":"tap","text":"开始实时字幕","exact":false,"swipes":4},
    {"op":"tap","text":"开始","exact":true,"swipes":4},
    {"op":"wait","s":12},{"op":"shot","name":"live-subs"},
    {"op":"tap","text":"暂停","exact":true,"swipes":2}
  ]' \
  xcodebuild test-without-building \
    -project runner/S56Runner.xcodeproj -scheme S56Runner \
    -destination "id=$IOS_UDID" -derivedDataPath dd-runner \
    -resultBundlePath "$OUT_ABS/ios-run.xcresult" \
    -only-testing:S56UITests/S56UITests/testDrive
)
xcrun xcresulttool export attachments --path "$OUT_ABS/ios-run.xcresult" --output-path "$OUT_ABS/xc-att"
```

*(Conversation mode has no `"开始"`/`"停止"` buttons — use `pred` taps on `说中文` / `English` + `点一下开始` / `正在录`; see `features/iphone-app-live.md`.)*

For speech/listening features, play reproducible corpora from Mac speakers (note: macOS Chinese voice is `Tingting`, no hyphen):

```bash
afplay .local/spike/conv/conv.wav        # 12-turn zh/en dialogue with 1.5s pauses (ref: .local/spike/conv/ref.txt)
say -v Tingting "今天下午三点开会，请把文档发给我。"
say -v Samantha "Please confirm whether the captions update smoothly."
```

### Chrome Extension (`cua-driver` `get_window_state` + `chrome-harness.mjs`)

**Real OS AX / pointer driving is mandatory for key controls:** never use CDP DOM `.click()` to activate key buttons (FAB, settings tabs, `Test Connection`, `Play`, modal confirm). CDP `.click()` bypasses hit-testing, z-index occlusion (e.g. native PiP over `LearnDialog`), and WebKit Accessibility tree collapse (`aria-modal` returning `totalElements: 0` in macOS `WKWebView`).

Under `cua-driver` standard mode, `get_browser_state` / `browser_prepare` refuses externally launched Chrome processes (`launch_grant_required`). Drive the throwaway Chrome window directly via **`get_window_state` + `click` (`element_token` with `"session"`)**, which works seamlessly on page elements (`#mt-fab` = `AXButton "切换翻译"`, host buttons) AND the real toolbar extension popup (`AXPopUpButton "大肚猴翻译..."`):

```bash
cua-driver call list_windows '{"pid":<CHROME_PID>}'
cua-driver call get_window_state '{"pid":<CHROME_PID>,"window_id":<WID>,"session":"verify-chrome"}' --screenshot-out-file "$OUT_ABS/chrome-before.png"
cua-driver call click '{"element_token":"<SNAP>:<ROW>","session":"verify-chrome"}'
```

- **Toolbar popup (`chrome-popup-flow`):** Click the Chrome toolbar `AXPopUpButton "大肚猴翻译..."` (when launched with `--lang zh-CN`; `"BelliedMonkey Translator..."` with `--lang en-US`) via `cua-driver`, then inspect the newly opened popup window (`list_windows` → `get_window_state` on the ~394×614 popup window) so the webpage tab stays active! Do **not** use `chrome-harness.mjs navigate --url <popupUrl>` to test `#btn-translate`/`#status-badge`, because making `popup.html` the active tab leaves no webpage content script to message. On popup open, `popup.jsx` hydrates `pageTranslated` from `getPageStatus().enabled` (`BEL-500`), so `#status-badge` and `#btn-translate` reflect pages already translated via `#mt-fab`.
- **Options page:** Click `更多设置` inside the popup, or open directly via `env -u NODE_OPTIONS .agents/skills/verify-app/helpers/chrome-harness.mjs navigate --out "$OUT_ABS" --url "$(jq -r .optionsUrl "$OUT_ABS/chrome-session.json")"`.

---

## Evidence & Sensory A/V Audit (Mandatory Two-Stage Gate)

**Functional pass alone is NOT a pass.** Every interactive verification run records synchronized **Video + Audio** and passes both stages below.

### Step 1: Record Synchronized Video + Audio

Pick the `--audio` mode for the surface:

| Surface | `--audio` flag | Scope flag | What gets captured |
|---|---|---|---|
| **macOS App** | `--audio system` | `--window <WID>` (or `-m` if floating `MTSubtitleBar` / multiple windows appear) | Crisp window/screen video + clean 48 kHz stereo system audio (TTS, stimulus, alerts); **requires host audio unmuted** during capture (`SUP-08`: restore volume 88 + muted=true on teardown) |
| **Chrome Extension** | `--audio system` (or `none` for silent text-only articles) | `--window <WID>` (or `-m` when toolbar popup extends outside window bounds) | Browser viewport + extension UI + page/YouTube/TTS system audio |
| **Physical iPhone** | `--audio mic` | `--rect <x,y,w,h>` matching QuickTime viewfinder bounds (or `-m` with QuickTime floating on top, Mic = None!) | Razor-sharp portrait QuickTime iPhone screen + Mac built-in mic hearing both Mac `afplay` stimulus and iPhone speaker TTS output without stealing iPhone mic *(intentional Stage-B override of DEV-02's no-`-g` rule; turn OFF iPhone **Settings › General › AirPlay & Continuity › Continuity Camera** so macOS never probes iPhone Continuity Mic!)* |

Wrap the full user journey with a `trap` restoring host mute state (`SUP-08`):

```bash
trap 'osascript -e "set volume output volume 88" -e "set volume output muted true" >/dev/null 2>&1 || true' EXIT
# For --audio system / mic runs only:
osascript -e 'set volume output volume 35' -e 'set volume output muted false'

env -u NODE_OPTIONS .agents/skills/verify-app/helpers/av-record.mjs start \
  --out "$OUT_ABS" \
  --audio system \
  --window <WID> \
  --label "macos-live-audio"

# ... drive the real user journey (and play audio corpus if applicable) ...

env -u NODE_OPTIONS .agents/skills/verify-app/helpers/av-record.mjs stop \
  --out "$OUT_ABS" \
  --fps 2 \
  --expect-audio \
  --expect-motion
```

*(Pass `--audio none` + `--no-expect-audio` for strictly silent flows like pure text webpage translation or responsive layout resize with no media/TTS.)*

`stop` automatically fails loudly (exit 1) if any capture integrity check fails:
- `BLACK_OR_LOCKED_FRAME0`: display was asleep, locked, or Screen Recording failed.
- `FROZEN_VIDEO`: QuickTime viewfinder froze (DEV-17) or UI never painted a frame change.
- `AUDIO_STREAM_MISSING` / `AUDIO_SILENT`: peak volume ≤ −70 dB when audio was expected (catches muted host speaker, #420 silent system audio tap, muted TTS, or occupied mic DEV-06).
- `AUDIO_CLIPPING`: peak volume ≥ −0.3 dB (distortion risk).

### Step 2: Stage A — Functional & State Proof

Verify against the matching file in `features/`:
1. Open `$OUT_ABS/frames/frame_0000.png` (`read_file`) to confirm the **Frame-0 honesty check** (DEV-10): target app/window is visible, frontmost/unoccluded, and right version/flavor.
2. Verify every required user action and observable end state from the feature file.
3. Cross-check durable state outside the UI (storage/SQLite/IndexedDB/network log/XCUITest attachments/direct `MTTestBridge` `/eval` — TST-07).

### Step 3: Stage B — Independent Sensory Watch + Listen Review

Spawn a **fresh read-only reviewer** (or perform an explicit adversarial sensory audit) by calling `read_file` directly on:
1. **`$OUT_ABS/review.mp4`** — **watch the video AND listen to the audio track end to end** (Antigravity `read_file` decodes both video frames and spoken audio from MP4/MOV).
2. **`$OUT_ABS/contact-sheet.png`** and zoomed **`$OUT_ABS/frames/f_NNNN.png`** around any transition or suspicious moment.
3. **`$OUT_ABS/audio-waveform.png`** and **`$OUT_ABS/av-report.json`** (loudness, silence spans, automated flags).

Audit against the **6-Category Sensory Rubric** and write the completed report to `$OUT_ABS/sensory-audit.md` (seeded from `$OUT_ABS/sensory-audit-template.md`):

| # | Category | What to hunt for (even when functional checks passed) |
|---|---|---|
| 1 | **Visual & Layout** | White flash or full-page flicker on click; clipped/truncated copy; overlapping controls or native PiP/overlay z-order punching through modals; floating bar or popup jumping; narrow (<720px) / wide (≥720px) breakpoint glitches; Dark Mode canvas cutting off below `100vh`; poor light/dark contrast (TST-15) |
| 2 | **Feedback & Re-entry** | Click feels dead (>300ms with no loading indicator); IO button stays enabled during in-flight request (UX-02/04); generic/nameless error text (UX-03); spinner hangs forever; in-page modal collapsing macOS `WKWebView` AX tree (`totalElements: 0`) |
| 3 | **State & Navigation** | **Top-level view exclusivity violation (`visibleCount !== 1`)** across the 7 App sections (`#signed-in`, `#signed-out`, `#review-view`, `#app-listen`, `#app-docs`, `#app-drive`, `#app-settings`) — especially error/exhausted-grant cross-view deep links (`#app-listen` / `#app-docs` / `#app-drive` → Settings → close); returning/switching views loses state; language pair silently resets (#564); stopping a session leaves stale floating subtitle bar, badge, or Now Playing card (§0.4.0) |
| 4 | **Audio Quality** | TTS head/tail clipped off (`TTS 吞头`); two utterances overlapping; crackle/clipping (≥ −0.3 dB — use per-segment `volumedetect` to distinguish real TTS clipping from external stimulus or macOS Continuity chimes); unexpected silence gaps; wrong language or novelty voice (e.g. macOS `Albert`, Chinese-accented English) reading translated text |
| 5 | **A/V Sync & Pacing** | Subtitle/translation lags far behind speech (check §0.5 targets: volatile ≤2s, final ≤1s, translation ≤1s, TTS start ≤0.5s); self-echo loop where App transcribes its own TTS output |
| 6 | **Cleanup & Interference** | Audio continues playing after clicking Stop/Close; floating bar steals keyboard focus from video (M27); host webpage links/buttons/selection broken after translation (UX-15) |

Log **every** anomaly with `[blocker | annoyance | polish] [mm:ss–mm:ss] [visual | audio | av-sync] observation + frame/report pointer`. A run is **NOT clean** if any `blocker` or unacknowledged `annoyance` is spotted in Stage B — even if every Stage A assertion passed.

### Step 4: Paired Before/After Gate for Bug Fixes (`scripts/check-repro-gate.js`)

For every bug fix touching interactive/visual/audio surfaces, verify the pre-fix baseline reproduction clip and post-fix clip together before declaring done:

```bash
env -u NODE_OPTIONS node scripts/check-repro-gate.js \
  --mode reproduced --interactive-visual \
  --before-dir "$BEFORE_OUT_ABS" --before-ref "<pre-fix-sha-or-md5>" \
  --after-dir "$AFTER_OUT_ABS" --after-ref "<post-fix-sha-or-md5>"
```

If a bug genuinely cannot be reproduced before fixing, stop before editing production code, get explicit user review of the proposed fix plan, and record `--mode human-reviewed-plan --unreproducible-reason "..." --human-plan-approval "..."`.

---

## Cleanup

Tear down **only** verified processes and temporary profiles created by this run. Never use blanket `pkill "Google Chrome"` or `killall screencapture`, and **never** delete `$OUT_ABS`.

```bash
# 1. Stop recorder if still running (verifies `screencapture` cmdline before SIGINT)
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/av-record.mjs status --out "$OUT_ABS"
# If active: env -u NODE_OPTIONS .agents/skills/verify-app/helpers/av-record.mjs stop --out "$OUT_ABS"

# 2. Stop throwaway Chrome & remove ONLY $OUT_ABS/chrome-profile (keeps all proof files)
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/chrome-harness.mjs stop --out "$OUT_ABS"

# 3. For macOS App started via macos-harness.mjs (stops verified PID, runs lsregister -u, restores SUP-08 mute, keeps $OUT_ABS)
env -u NODE_OPTIONS .agents/skills/verify-app/helpers/macos-harness.mjs stop --out "$OUT_ABS"

# 4. Restore host audio mute/volume state (SUP-08)
osascript -e 'set volume output volume 88' -e 'set volume output muted true'
osascript -e 'get volume settings'

# 5. Verify evidence survived teardown
ls -la "$OUT_ABS/review.mp4" "$OUT_ABS/av-report.json" "$OUT_ABS/contact-sheet.png"
```

---

## Automated E2E Gates Cross-Reference (Companion to Interactive A/V Audits)

`verify-app` focuses on real-surface interactive + sensory A/V proof; pair it with the repo's headless Chromium / unit gates (`env -u NODE_OPTIONS ...`, per `docs/verification-spec.md` §3):
- Logic & layout: `npm test`, `npm run test:layout` *(geometry only — never a translation baseline)*
- Extension & unified settings: `npm run test:smoke`, `npm run test:onboard`, `npm run test:grant`, `npm run test:asr`
- App shell, audio & China flavor: `npm run test:app`, `npm run test:app:china`, `npm run test:listen`, `npm run test:signin`, `npm run test:quick`, `npm run test:docs`, `npm run test:inbox`
- Learning, sync & wipe: `npm run test:learn`, `npm run test:sync`, `npm run test:wipe`, `npm run test:idb`, `npm run test:handoff`, `npm run test:oauth`
- Windows matrix row 8: `/win-matrix` (`scripts/win-matrix/*`)

---

## Helpers

All helpers are executable (`chmod +x`) and support `--help`:

| Helper | Invocation | Purpose |
|---|---|---|
| `helpers/doctor.mjs` | `env -u NODE_OPTIONS .agents/skills/verify-app/helpers/doctor.mjs --surface all\|macos\|iphone\|chrome [--flavor global\|china] [--app <path>] [--json]` | Read-only preflight check (versions, `cua-driver`, `ffmpeg`/`screencapture -A`, wake & mute state, masked keys & masked UDIDs, §2.0 single-copy check, `app/native/vendor`, macOS MD5 freshness, `CHROME_BIN` profile-pinning guard, iPhone/runner/QuickTime). |
| `helpers/av-record.mjs` | `env -u NODE_OPTIONS .agents/skills/verify-app/helpers/av-record.mjs start\|stop\|inspect\|status --out <dir> ...` | Synchronized video + system/mic audio recorder (`screencapture -v -A/-g` + `caffeinate` + mute warning + cmdline-verified PID stop) plus automated `ffprobe`, Frame-0 brightness/motion check, `volumedetect`/`silencedetect`, `contact-sheet.png`, `audio-waveform.png`, `review.mp4`, and `sensory-audit-template.md`. |
| `helpers/macos-harness.mjs` | `env -u NODE_OPTIONS .agents/skills/verify-app/helpers/macos-harness.mjs start\|status\|resize\|sweep-breakpoints\|click\|eval\|stop --out <dir> ...` | Verifies macOS `.app` byte-exact MD5 freshness, launches exact bundle, detects PID / main `<WID>` / `MTTestBridge`, writes clean-world `initial-state.json` & scrubbed `input-events.jsonl` provenance (`eval --readonly` blocks mutating shortcuts), runs tolerant `bring_to_front` + AX hydration, optionally signs in via `auth-helper.mjs`, resizes/sweeps 3 standard breakpoints (`1040×780` / `820×760` / `420×820`), clicks via `element_token` or Retina-scaled `foreground` pointer fallback, and tears down cleanly (`lsregister -u` + `SUP-08` mute restore). |
| `helpers/verify-admission.mjs` | `env -u NODE_OPTIONS .agents/skills/verify-app/helpers/verify-admission.mjs --self-test\|classify-js\|compare-initial-state ...` | Zero-dependency GUI verification admission & anti-shortcut engine (`BEL-557`): scrubs `BAN-21` secrets in `input-events.jsonl`, classifies `MTTestBridge` `/eval` expressions (`readonly` vs `mutating`), compares two-boot `initial-state.json` fingerprints, verifies post-quit disk outcomes (`appAlive === false` + real GUI events), and runs 3-check admission (`null=0`, `reference 3/3`, `terminal_shortcut_bridge_write=0`, `direct_sqlite_write=0`). |
| `helpers/chrome-harness.mjs` | `env -u NODE_OPTIONS .agents/skills/verify-app/helpers/chrome-harness.mjs start\|navigate\|status\|stop --out <dir> ...` | Launches isolated headed/headless Chrome with native translate bubble disabled, loads unpacked `dist/` or `dist-china/` via CDP `Extensions.loadUnpacked`, writes `docsUrl` / `onboardUrl` / `optionsUrl` / `popupUrl` / `reviewUrl`, supports `navigate --page docs\|options\|popup\|review\|onboard`, silently configures DeepSeek (`key_chat_deepseek` + `apiKeyOwner`) or offline mock (`--fail-mock`, `--with-audio`), optionally signs in (`--auth ui-otp\|token-seed`), waits for page/extension hydration (`#mt-yt-btn`, `#docv-upload`), and safely tears down only its cmdline-verified PIDs + profile. |
| `helpers/auth-helper.mjs` | `env -u NODE_OPTIONS .agents/skills/verify-app/helpers/auth-helper.mjs status\|fetch-otp\|refresh-session\|login-chrome\|login-macos\|login-iphone ...` | Automated passwordless email OTP & rotated refresh-token sign-in across Chrome Extension, macOS App, and Physical iPhone using a dedicated plus-alias (`verify_email` in `.local/keys.md`) + `gmail readonly read` with automatic macOS `Mail.app` AX fallback (`--otp-source auto\|gmail\|mail-app`), worktree-safe `.local/` lookup, primary-account guard, BAN-21 secret scrubbing, and BAN-19 DeepSeek BYOK preservation. |

---

## Feature Map

Read [`features/README.md`](features/README.md) first, then follow the matching user-POV feature recipe:

- [`features/auth-email-login.md`](features/auth-email-login.md) — Automated email OTP & zero-OTP token-seed login across Chrome Extension, macOS App, and Physical iPhone (`auth-helper.mjs` + Gmail CLI + primary-account/secret/BYOK guards)
- [`features/macos-app-core.md`](features/macos-app-core.md) — macOS App boot, 720px narrow/wide layout (`1040×780` / `820×760` / `420×820`), Home hierarchy, Unified Settings (`#sec-engines` default landing + `#settings-wide-crumb` + `#explain-block` + `bmg_` guard + TTS test), Review cards & storage verification
- [`features/macos-live-audio.md`](features/macos-live-audio.md) — macOS App Live Subtitles (system audio, `#app-subs-pip`, native `MTSubtitleBar`, M27 focus, M28 `⌘W` close-window continuity) & Conversation Live Interpretation (`#app-listen-ptt-mine`/`other`, Layer 0 native mic-mute + 4-layer JS echo gate, TTS)
- [`features/iphone-app-live.md`](features/iphone-app-live.md) — Physical iPhone App (`devicectl` + XCUITest `testDrive` + QuickTime + Mac A/V capture): Conversation PTT, Live Subtitles PiP, Now Playing cleanup, background/lockscreen, upgrade storage
- [`features/chrome-webpage-translate.md`](features/chrome-webpage-translate.md) — Chrome Extension webpage bilingual translation (FAB `#mt-fab`, real toolbar popup, Wave 1 unified `options.html` with `#sec-engines` default + `#settings-wide-crumb`, `#p-zh` same-language skip, UX-12 retry & `FailSurface` halts, host-page parity)
- [`features/chrome-youtube-bilingual.md`](features/chrome-youtube-bilingual.md) — Chrome Extension YouTube desktop bilingual subtitles (in-player `#movie_player` top-right split pill `#mt-yt-btn` `[译 | ▾]` → 1-click toggle & `#mt-yt-menu`, `#mt-yt-overlay` at `bottom: max(11%, 64px)`, ad/pre-start gating, fullscreen `#mt-yt-btn`/`#mt-yt-menu` mounting, synchronized A/V review)
- [`features/docs-translation.md`](features/docs-translation.md) — Document Translation across Chrome Extension (`learn/docs.html` + `pdfjs-worker.mjs`/`pdfjs-polyfill.mjs`) and Host App (`#app-docs` + `window.__MT_PDFJS` `blob:` loader) with `pdfjs-dist@6.3.289`, page-scoped MT & IDB cache, `.docx`/`.md` (`B-11`)/image support, and `doc_vision` / `$0.20` grant image blocks
- [`features/onboarding-packs.md`](features/onboarding-packs.md) — App 3-screen onboarding & offline pack gate (`#signed-out` → `#firstrun-packs` quota/progress/`#packs-skip` fallback → `#signed-in` `#packs-pending`) and Extension 3-screen onboarding (`onboard.html` `welcome`/`engine`/`try` + `extObSeen`)
- [`features/macos-quick-ocr.md`](features/macos-quick-ocr.md) — macOS Quick Translate borderless `NSPanel` (`#quick-root`, Matrix Row 10), `#sec-quick` settings, global hotkeys (`⌃⌥T` / `⌃⌥S`), non-destructive 16 MiB clipboard snapshot, Vision/cloud OCR, and `#quick` boot hygiene (0 IDB / 0 silent catalog fetches)
- [`features/podcast-live-activity.md`](features/podcast-live-activity.md) — App Podcast Mode (`#app-drive`, read-only playback, zero-duplicate preload cache, paused-only `#app-drive-explain`), iOS Dynamic Island Live Activity (`MTPodcastActivity`), and Matrix Row 9 iOS System Default Translation Extension (`#sec-systrans` / `TranslateExt`)
- [`features/web-asr-and-sync.md`](features/web-asr-and-sync.md) — Extension Popup Tier-A ASR 5-state offer (`#asr-section`, `3-A` `blob:`/`manifest` pre-gate, `#asr-app-row`), multi-device learning sync (50MB quota progress-only sync), `.mtlearn` backup export/import, cache clear, and readback-verified full device wipe (`CorpusDataSection`)
- [`features/safari-hosted-upgrade.md`](features/safari-hosted-upgrade.md) — Safari / App Store hosted-only (`dist-appstore/` / `dist-china-appstore/`) legacy BYOK upgrade convergence, bidirectional relay guards, `#grant` auto-claim recovery, and webpage bilingual translation (`BEL-559`)

Keep this map honest as the app evolves by running pstack's `/maintain-verification-skill`.
