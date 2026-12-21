# macOS App Live Audio (Live Subtitles & Conversation Interpretation)

The macOS App provides two flagship real-time audio modes inside `<section id="app-listen">` (`src/app/listen-view.jsx`, `src/app/listen-model.js`): **Live Subtitles (`#app-subs-entry`)** captures Mac system audio via CoreAudio process tap (`MTSystemTap`) and renders bilingual captions inside `#app-subs-pip` (`.subs-tr` / `.subs-orig`), `#app-listen-history`, and the native AppKit floating panel `MTSubtitleBar` (`NSPanel`, no focus steal); **Conversation · Live Interpretation (`#app-listen-entry`)** captures the Mac microphone via `AVAudioEngine`, uses two tap-to-talk buttons (`#app-listen-ptt-mine` / `#app-listen-ptt-other`) with pinned speaker attribution, translates finalized utterances, speaks them aloud when `#app-listen-autospeak` (**自动朗读译文**) is checked, and enforces **Layer 0** native mic mute (`NativeAudio.micMute`/`muteInput`, WebAudio `0.55s` cold / `0.14s` warm / `<audio>` `120ms`; note Swift tail uses `0.55s` despite `350ms` comments) plus **4 JS echo layers** and `commitAttribCatchup`/`commitPendingPttPartial`. Neither mode auto-starts on entry.

## Sub-features

- `mac-subs-system` opens Live Subtitles (`#app-subs-entry`), starts via `#app-listen-toggle` (**开始**), captures system audio from `afplay .local/spike/conv/conv.wav`, and outputs bilingual captions in `#app-subs-pip`, `#app-listen-history`, and native `MTSubtitleBar` within latency targets (≤2s volatile, ≤1s final, ≤1s translation).
- `mac-subs-float-focus` keeps native `MTSubtitleBar` above fullscreen video/browser windows while Space still pauses the underlying player (M27: no focus steal).
- `mac-subs-close-window` keeps transcribing and translating when the main window closes (`⌘W`) and restores full history on Dock click (M28).
- `mac-conv-live` opens Conversation (`#app-listen-entry`), uses `#app-listen-ptt-mine` (`说中文`) and `#app-listen-ptt-other` (`English`) tap-to-talk with `#app-listen-autospeak` (**自动朗读译文**) ON, plays reproducible zh/en prompts (`say -v Tingting` / `Samantha`), speaks translated output, and blocks self-echo loops (Layer 0 native mute + 4 JS echo layers + `commitAttribCatchup`, tested by M2/M3/M4).
- `mac-audio-stop-clean` pauses Live Subtitles via `#app-listen-toggle` (**暂停**, keeping `MTSubtitleBar` in `已暂停`) and fully dismisses `MTSubtitleBar` via floating-bar hover **结束** / **窗口 → 结束实时字幕** or `#app-listen-back` + confirming the `LearnDialog` (**结束并离开**); in Conversation mode, tapping the active PTT button waits `PTT_STOP_GRACE_MS = 450` ms (`<= 50` ms on final) before `pause('user')` and halts mic + TTS cleanly.
- `mac-subs-preflight-halt` (BEL-482 regression) confirms that when Live Subtitles runs with a mismatched credential (`apiKeyOwner !== provider`, e.g., stale `grant` owner or `bmg_` token on a BYOK provider), `n26-session` halts on the first finalized utterance with a named error card pointing to `notes-provider` (never silently showing ASR-only captions without translation).

## How to get to it (user POV)

- On signed-in Home (`#signed-in`), click **开始实时字幕** (`#app-subs-entry`) to enter Live Subtitles, then click **开始** (`#app-listen-toggle`; cycles `开始` → `暂停` → `继续`).
- On signed-in Home (`#signed-in`), click **开始听译** (`#app-listen-entry`) to enter Conversation mode, verify the symmetric language pair (`#app-listen-my` ⇄ `#app-listen-other`) and **自动朗读译文** (`#app-listen-autospeak`), then click `#app-listen-ptt-mine` (`说中文`) or `#app-listen-ptt-other` (`English`) to start/switch/stop recording.

## Driving it with cua-driver, audio corpus, and av-record.mjs

Preconditions:

- `env -u NODE_OPTIONS .agents/skills/verify-app/helpers/doctor.mjs --surface macos --app "<APP>"` passes (`cua_driver` PASS, `app_freshness` PASS) and `.local/spike/conv/conv.wav` exists.
- **Authenticated App session:** macOS App must be signed in (`#signed-in` visible, `UX-24`). If signed out on `#signed-out`, run `env -u NODE_OPTIONS .agents/skills/verify-app/helpers/auth-helper.mjs login-macos --mode ui-otp` (or `--mode token-seed --skip-firstrun` on Debug `MTTestBridge` builds; see [`auth-email-login.md`](./auth-email-login.md)).
- **Both macOS TCC permissions granted** to the exact signed `.app` bundle being tested:
  1. **System Settings → Privacy & Security → Screen & System Audio Recording → System Audio Recording Only** (Live Subtitles, gotcha #420);
  2. **System Settings → Privacy & Security → Microphone** (Conversation mode).
- `OUT_ABS="$(OUT=".local/verify-app/$(date +%Y%m%d-%H%M%S)-macos-live"; mkdir -p "$OUT" && cd "$OUT" && pwd)"` exists.
- Launch via `helpers/macos-harness.mjs start --out "$OUT_ABS" --app "<APP>" --auth token-seed --skip-firstrun --unmute --volume 35` so `$OUT_ABS/macos-session.json` (`<PID>`, `<WID>`, `MTTestBridge`, `SUP-08` mute state) is active before `macos-harness.mjs eval`, and finish with `helpers/macos-harness.mjs stop --out "$OUT_ABS"` (never reuse a running process across cycles). Keep speakers unmuted only during capture and restore `output volume 88` + `output muted true` on teardown (`SUP-08`). Note: `doctor.mjs` resolves `.local/spike/conv/conv.wav` from git worktrees automatically via `git --git-common-dir` (pass the resolved common-dir path to `afplay` when running from an isolated `~/qa/` worktree).

- **Start full-display A/V recording (system audio).** Because `MTSubtitleBar` is a separate floating `NSPanel` above other windows, record main display (`-m`) with clean system audio:
  ```bash
  env -u NODE_OPTIONS .agents/skills/verify-app/helpers/av-record.mjs start --out "$OUT_ABS" --audio system --label "macos-live-audio"
  ```
- **Drive Live Subtitles (`mac-subs-system` + M27 + M28).** Window is already focused by `macos-harness.mjs start` (confirm via `get_window_state` `"session":"verify-mac"`), click `#app-subs-entry` (**开始实时字幕**), confirm `#app-listen` opens idle, then click `#app-listen-toggle` (**开始**).
  - Wait 1.5s, then play the first 28s of the benchmark dialogue (`conv.wav`, resolved via `git --git-common-dir` in worktrees):
    `afplay -t 28 "<REPO_OR_COMMON>/.local/spike/conv/conv.wav"`
  - Observe **`#app-subs-pip`** (`.subs-tr` above `.subs-orig`), `#app-listen-history` (newest-first), and native **`MTSubtitleBar`**. If no first final arrives within ~10s, **stop and mark FAIL** (check System Audio Recording Only grant #420).
  - **M27 focus check:** Hover/click `MTSubtitleBar` over an underlying media window and press Space to verify no focus steal.
  - **M28 close-window check:** Press `⌘W` (`cua-driver call hotkey '{"pid":<PID>,"keys":["cmd","w"]}'`) while `afplay` continues for ~8–10s, verify `MTSubtitleBar` keeps updating live, then click the App icon in the Dock and confirm full history restores intact.
  - **Stage A read #1 (BEFORE leaving Live Subtitles — `leave()` resets `session = null`):** On Debug builds with `MTTestBridge`, use `helpers/macos-harness.mjs eval` (NEVER `npm run test:mac -- --eval`):
    ```bash
    env -u NODE_OPTIONS .agents/skills/verify-app/helpers/macos-harness.mjs eval --out "$OUT_ABS" \
      --js 'JSON.stringify(window.AppListen && window.AppListen._debug ? window.AppListen._debug() : null)' > "$OUT_ABS/debug-subs.json"
    ```
  - **Pause & clean exit:** Click `#app-listen-toggle` (**暂停**) and confirm capture halts while `MTSubtitleBar` shows `已暂停`. Then click `#app-listen-back` (**‹ 返回**) and confirm the `LearnDialog` button **结束并离开**; verify `MTSubtitleBar` disappears visually (and check `window.__mtTest.rec()` on Home if verifying post-exit `subtitle-hide`).
  - **Preflight mismatch halt (`mac-subs-preflight-halt`, optional negative check):** Seed `mt:apiKeyOwner = "\"grant\""` alongside a BYOK `mt:provider = "\"deepseek\""` and `mt:apiKey`, trigger one finalized utterance in Live Subtitles, and assert `#app-listen` immediately displays the named `n26-session` halt card with CTA to `notes-provider` (restore `mt:apiKeyOwner = "\"deepseek\""` immediately afterward).
- **Drive Conversation + TTS + Echo Gate (`mac-conv-live` + `mac-audio-stop-clean`).** On Home (`#signed-in`), click `#app-listen-entry` (**开始听译**), wait for `#app-listen-ptt-mine` / `#app-listen-ptt-other` to leave loading (`点一下开始`), confirm `#app-listen-my` / `#app-listen-other` (`zh` ⇄ `en`) and `#app-listen-autospeak` (**自动朗读译文**) is checked.
  - Click **`#app-listen-ptt-mine`** (`说中文`), wait ~1s, run `say -v Tingting "请问洗手间在哪里？"` (observe `#app-listen-partial` mid-utterance before `segEmit` finalizes it into `#app-listen-history`), wait ~6s for `#app-listen-history` + spoken English TTS and confirm zero self-echo row.
  - Click **`#app-listen-ptt-other`** (`English`) to switch pinned side (required because active PTT pauses native LID), wait ~1s, run `say -v Samantha "Turn left after the elevator."`, wait ~6s for Chinese translation + spoken Chinese TTS and confirm zero self-echo row.
  - Click **`#app-listen-ptt-other`** again to stop recording; wait 2s and confirm mic + TTS halt cleanly.
  - **Stage A read #2 (BEFORE leaving Conversation):**
    ```bash
    env -u NODE_OPTIONS .agents/skills/verify-app/helpers/macos-harness.mjs eval --out "$OUT_ABS" \
      --js 'JSON.stringify(window.AppListen && window.AppListen._debug ? window.AppListen._debug() : null)' > "$OUT_ABS/debug-conv.json"
    ```
    Confirm `rows.length`, latency (`lat`), and `echoDropped` / zero echo duplicates, then click `#app-listen-back` + confirm **结束并离开**.
- **Stop & run A/V inspection.** Run `env -u NODE_OPTIONS .agents/skills/verify-app/helpers/av-record.mjs stop --out "$OUT_ABS" --fps 2 --expect-audio --expect-motion`. Confirm `av-report.json` has `ok: true` with no `AUDIO_SILENT` / `AUDIO_CLIPPING`. Restore host mute state (`SUP-08`).
- **Cleanup (`SUP-08` + LaunchServices):** Finish with `env -u NODE_OPTIONS .agents/skills/verify-app/helpers/macos-harness.mjs stop --out "$OUT_ABS"` (terminates the PID, unregisters any worktree build from LaunchServices, and restores `output volume 88` + `output muted true`).
- **Stage B sensory audit (watch + listen).** Call `read_file` on `$OUT_ABS/review.mp4`, `$OUT_ABS/audio-waveform.png`, and `$OUT_ABS/contact-sheet.png`. Specifically audit:
  - Clean, unclipped, non-overlapping TTS in the right language voice;
  - Zero self-echo loop (App never transcribes its own TTS output);
  - Subtitles in `#app-subs-pip` and `MTSubtitleBar` stay in sync without clipping, jumps, or flicker, and keep updating while main window is closed (`⌘W`);
  - Pause/end halts audio immediately and **结束并离开** dismisses `MTSubtitleBar`.
  Write findings to `$OUT_ABS/sensory-audit.md`.

## Gotchas

- **Conversation mode has NO `#app-listen-toggle`:** `#app-listen-actions` is permanently `hidden` in Conversation mode (`hidden={tv.ended || !mv.sub}`). Always drive Conversation via `#app-listen-ptt-mine` / `#app-listen-ptt-other`, and always switch sides between Chinese and English turns because active PTT pins attribution and calls `NativeSpeech.lidPause(true)`. When querying macOS AX for `English`, **filter strictly by `AXCheckBox`** (otherwise `"English"` matches the `<select>` `AXPopUpButton` language pill instead of the PTT button).
- **Disable iPhone Continuity Camera during macOS audio runs:** If a nearby iPhone has Continuity Camera enabled, macOS CoreAudio may chime and pop `音频已断开连接："..."的麦克风不可用` during `screencapture -A`, tripping a false-positive `AUDIO_CLIPPING` (`0.0 dB`) flag in `av-report.json`. Verify with per-segment `volumedetect` or disable Continuity Camera on the phone.
- **Verify `LearnDialog` stays accessible in macOS AX:** When clicking `#app-listen-back` (`‹ 返回`) opens the confirmation dialog, assert that `get_window_state` still exposes `取消` / `结束并离开` buttons (`totalElements > 0`); an `aria-modal` AX tree collapse blocks keyboard/VoiceOver users and prevents verifying `MTSubtitleBar` dismissal on exit.
- **`#app-listen-partial` / `#app-listen-partial-tr` are ALWAYS hidden in Live Subtitles, and `#app-listen-history-wrap` hides `<720px` unless desktop-caption mode:** Live Subtitles renders in **`#app-subs-pip`** (`.subs-tr` / `.subs-orig`), `#app-listen-history` (`#app-listen.mode-subtitle #app-listen-history-wrap` defaults `display: none` in `app/style.css` and unhides on `.caption-desk` or `@media (min-width: 720px)`), and native `MTSubtitleBar` (no DOM ID). In Conversation mode, `#app-listen-partial` populates only mid-utterance before `segEmit` finalizes it into `#app-listen-history`. `#app-subs-float` is an iOS-only PiP fallback button (hidden on macOS), and `#app-subs-desk-cta` is a non-interactive iOS/iPad regular-width (`>= 520pt`) `<p>` note.
- **Do NOT call `npm run test:mac -- --eval ...`:** It wipes all 10 listen settings on exit and corrupts JSON stdout (`scripts/test-mac.js` `stashS`/`stashR` ordering bug). Always call `helpers/macos-harness.mjs eval` (or `POST http://127.0.0.1:<PORT>/eval`), and read `_debug()` **before** `#app-listen-back` (`leave()` sets `session = null`).
- **Local re-sign silently kills System Audio Recording (#420):** Re-signing a local macOS build invalidates the "System Audio Recording Only" TCC entry without prompting (UI says "正在听系统声音…" on all-zero PCM until 30s silence pause). Fix: System Settings → Privacy & Security → Screen & System Audio Recording → **System Audio Recording Only** → toggle BelliedMonkey Translator OFF then ON → quit and relaunch.
- **macOS `say` Chinese voice name is `Tingting` (no hyphen):** `say -v Ting-Ting` fails on macOS; verify available voices with `say -v '?'`.
- **Keep speakers unmuted during Stage B A/V capture (`SUP-08`):** `screencapture -A` records `-91 dB` while muted; unmute for the capture window to test real TTS & echo gate, then immediately restore `output volume 88` + `output muted true`.
- **Mac cannot substitute for 4 iOS-only behaviors (§0.6):** Phone call / Siri audio interruptions, Lock Screen / Dynamic Island, Bluetooth routing, and iOS 26/27 `supportedLocale` false positives (#563) must be verified on physical iPhone (`features/iphone-app-live.md`).
