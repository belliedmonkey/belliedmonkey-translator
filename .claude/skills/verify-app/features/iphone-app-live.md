# Physical iPhone App & Live Audio

Physical iPhone verification (`ZHAO的iPhone`, live-speech floor **iOS 26.0**, current lab device **iOS 27.2.1**) covers hardware-real touch ergonomics, audio session routing, on-device speech recognition (`SpeechTranscriber` / `DictationTranscriber` + default Chinese SenseVoice E1 `e1_b1` + ECAPA LID), offline neural TTS (`kokoro-zh-en.zip` / `AVSpeechSynthesizer`), Live Subtitle Picture-in-Picture (`MTSubtitlePip`), background/lockscreen continuity, and real existing-user upgrade storage. Per DEV-01 (`docs/verification-spec.md` §0.4.0), UI is driven by XCUITest `testDrive`, displayed via QuickTime Player (Mic = None, Float on Top), and recorded on Mac with synchronized screen + Mac built-in mic audio so both visual transitions and iPhone speaker output are audited.

## Sub-features

- `ios-install-fresh` installs a byte-verified `.app` over USB (`devicectl`) with single-copy hygiene (§2.0) and optional pre/post upgrade `localstorage.sqlite3` (+ `-wal` / `-shm`) diff (DEV-25).
- `ios-listen-live` opens **对话 · 实时听译** (`#app-listen-entry`), drives the two tap-to-talk buttons (`说中文` / `English`, `点一下开始` → `● 正在录 · 点一下停`) across zh/en switches without dropping transcription (§0.4.0), transcribes Mac-played `conv.wav`, translates, and speaks aloud from the iPhone speaker.
- `ios-subs-pip` opens **实时字幕** (`#app-subs-entry`), taps **开始** (`#app-listen-toggle`: `开始` → `暂停` → `继续`), goes Home (`{"op":"home"}`), and confirms the 4:5 bilingual PiP window (`MTSubtitlePip`) floats, updates smoothly, and pauses cleanly when closed (`✕` → `继续`).
- `ios-stop-cleanup` stops an active Conversation session (tapping the active PTT button, allowing up to `450ms` PTT stop grace / `50ms` after final) and confirms audio playback stops immediately and Lock Screen / Control Center Now Playing card disappears (§0.4.0 bug #1; Live Subtitles intentionally creates no Now Playing card).
- `ios-bg-lockscreen` verifies background audio continuity (`{"op":"home"}`) and lockscreen TTS / STT timestamps (M24 / M25 / M25-sys; true lockscreen requires a human pressing the physical Power button).

## How to get to it (user POV)

- Tap the **大肚猴翻译** icon on iPhone Home Screen (`com.belliedmonkeytranslator` or `.cn`).
- On signed-in Home (`#signed-in`), tap **开始听译** (Conversation) or **开始实时字幕** (Live Subtitles).
- While signed in, tap the top-right account avatar (`#acct` `账号与数据`) → **设置** (`#gear`) to navigate `#settings-home` rows directly (`<720px` headers **功能** and **朗读与复习** are non-clickable titles): **引擎与密钥** (`#engine_keys_row` → `#sec-engines`, toggling `#mode-detail` confirms `改用分项` only when currently on `#mode-quick`; under free grant `<GrantCard />` replaces `#quick-setup-card` → **翻译与句子解析** `#g-notes`), **对话 · 实时听译** (`#settings-row-listen` → `#listen-e1`; `#listen-pack-row` is hidden), and **语音模式** / **语速** / **每天新卡** (`#settings-row-tts-mode` / `-tts-rate` / `-daily` → `#sec-langpacks` → `#btn-tts-test` + `#g-langpacks` `#set-pack-manage` `管理`) — Settings is unavailable while signed out on `#signed-out`.
- Swipe up (Home) during Live Subtitles to trigger Picture-in-Picture; pull Control Center down from top-right to verify Now Playing cleanup after stopping Conversation.

## Driving it with devicectl, XCUITest testDrive, QuickTime, and av-record.mjs

Preconditions:

- `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/doctor.mjs --surface iphone` reports `usb_device` PASS (UDID masked per BAN-21), `single_copy_ban17` PASS, `xcuitest_runner` PASS, `mirroring_mic_conflict` PASS (**iPhone Mirroring MUST be quit**), `sim_channel_conflict` PASS (`xcrun simctl shutdown all`), and `quicktime_viewfinder` PASS.
- Physical iPhone is unlocked, plugged into Mac via USB, **signed into the App** (`#signed-in` reachable, UX-24; if on `#signed-out`, automate login via `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/auth-helper.mjs login-iphone --out "$OUT_ABS" --mode ui-otp` — see [`auth-email-login.md`](./auth-email-login.md)), placed near Mac speakers, and audible (not muted / not on Bluetooth headphones).
- **QuickTime Player** on Mac is showing the live iPhone screen (`File > New Movie Recording` → Camera = iPhone, **Microphone = None**, `View > Float on Top`).
- **Mac System Sound Input** is set to Mac's **built-in microphone** (NEVER iPhone Continuity Microphone, which would hijack iPhone's mic!). Temporarily unmute Mac speakers during `afplay`, then restore `output volume 88` + `output muted true` on teardown (`SUP-08`).
- Allocate an **absolute** output path **before** entering `.local/spike/S6`:
  ```bash
  OUT=".local/verify-app/$(date +%Y%m%d-%H%M%S)-iphone-live"
  OUT_ABS="$(mkdir -p "$OUT" && cd "$OUT" && pwd)"
  ```

- **Optional: baseline container snapshot (upgrade runs, DEV-25).** Discover the per-install `<salt>/<salt>` path first, then copy `localstorage.sqlite3` together with `-wal` and `-shm` (SQLite WAL mode with `mt:` UTF-16LE JSON keys):
  ```bash
  xcrun devicectl device info files --device "$IOS_UDID" \
    --domain-type appDataContainer --domain-identifier com.belliedmonkeytranslator \
    --subdirectory Library/WebKit/WebsiteData/Default
  for f in localstorage.sqlite3 localstorage.sqlite3-wal localstorage.sqlite3-shm; do
    xcrun devicectl device copy from --device "$IOS_UDID" \
      --domain-type appDataContainer --domain-identifier com.belliedmonkeytranslator \
      --source "Library/WebKit/WebsiteData/Default/<salt>/<salt>/LocalStorage/$f" \
      --destination "$OUT_ABS/pre-upgrade-$f" 2>/dev/null || true
  done
  ```
- **Optional: install fresh build over USB.** Pass trailing `china` argument to `verify:app-fresh` for `com.belliedmonkeytranslator.cn`:
  ```bash
  env -u NODE_OPTIONS npm run verify:app-fresh -- "<IOS_APP>"   # append `china` for CN flavor
  xcrun devicectl device install app --device "$IOS_UDID" "<IOS_APP>"
  ```
- **Start Mac A/V recording with Mac built-in microphone (`--audio mic`) cropped to QuickTime (`--rect`).** Query QuickTime's `录影`/`Movie` window bounds via `cua-driver call list_windows` and pass `--rect x,y,w,h` so `review.mp4` captures a razor-sharp `880×1898` portrait iPhone frame instead of a tiny desktop strip. Mac built-in mic captures both Mac speech stimulus and iPhone speaker TTS replies in exact acoustic sync while never touching iPhone's microphone *(intentional Stage-B override of DEV-02's no-`-g` rule; confirm `motionDetected: true` on stop per DEV-17; trigger `say`/`afplay` on real-time `S56UI` stdout tap markers instead of blind `sleep` offsets)*:
  ```bash
  env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs start --out "$OUT_ABS" --audio mic --rect "<x,y,w,h>" --label "iphone-conv-live"
  ```
- **Drive Conversation PTT + zh/en switch + stop cleanup via XCUITest `testDrive`.** Conversation has **no** `"开始"` or `"停止"` button; use `pred` taps on `#app-listen-ptt-mine` (`说中文`) / `#app-listen-ptt-other` (`English` + `点一下开始`) and `正在录` to stop (disambiguating from the `<select>` language pills). Stream stdout of `xcodebuild` and trigger `afplay` **when `NSLog("S56UI ...", ...)` confirms the PTT button tap** (never rely on blind fixed sleep in serious A/V runs — below `sleep 10` is shown only as a minimal shell placeholder):
  ```bash
  # Replace blind sleep with an S56UI stdout trigger in real runs (below is structural sketch only):
  ( until grep -q 'S56UI .*说中文' "$OUT_ABS/xctest.log" 2>/dev/null; do sleep 0.3; done; sleep 0.5; afplay -t 25 "<REPO_OR_COMMON>/.local/spike/conv/conv.wav" ) &
  PLAY_PID=$!

  rm -rf "$OUT_ABS/ios-run.xcresult"
  (
    cd .local/spike/S6
    TEST_RUNNER_MT_TARGET_BUNDLE=com.belliedmonkeytranslator \
    TEST_RUNNER_MT_SCRIPT='[
      {"op":"launch"},{"op":"alerts"},
      {"op":"tap","text":"开始听译","exact":false,"swipes":4},{"op":"alerts"},
      {"op":"pred","pred":"label CONTAINS '\''说中文'\'' AND label CONTAINS '\''点一下开始'\''","swipes":4},
      {"op":"wait","s":12},{"op":"shot","name":"conv-zh"},
      {"op":"pred","pred":"label CONTAINS '\''English'\'' AND label CONTAINS '\''点一下开始'\''","swipes":2},
      {"op":"wait","s":14},{"op":"shot","name":"conv-en"},
      {"op":"pred","pred":"label CONTAINS '\''正在录'\''","swipes":2},
      {"op":"wait","s":3},{"op":"shot","name":"after-stop"},
      {"op":"dragxy","bundle":"com.apple.springboard","from":[0.9,0.005],"to":[0.9,0.6],"press":0,"s":2},
      {"op":"shot","name":"control-center-after-stop"},
      {"op":"home","s":1}
    ]' \
    xcodebuild test-without-building \
      -project runner/S56Runner.xcodeproj -scheme S56Runner \
      -destination "id=$IOS_UDID" -derivedDataPath dd-runner \
      -resultBundlePath "$OUT_ABS/ios-run.xcresult" \
      -only-testing:S56UITests/S56UITests/testDrive 2>&1 | tee "$OUT_ABS/xctest.log"
  )
  wait $PLAY_PID 2>/dev/null || true
  xcrun xcresulttool export attachments --path "$OUT_ABS/ios-run.xcresult" --output-path "$OUT_ABS/xc-att"
  ```
  *(Also sync `afplay` to `testDrive`'s readiness marker rather than a blind fixed `sleep` whenever driving live mic turns. For **`ios-subs-pip`**, tap `"开始实时字幕"` → `{"op":"alerts"}` → `{"op":"tap","text":"开始","exact":true,"swipes":4}` → `{"op":"home","s":10}` → `shot` PiP floating → `{"op":"activate","bundle":"com.belliedmonkeytranslator"}` → tap `"暂停"`; `S56UITests/testPiPClose` is a frozen historical script kept only as archival reference. For **`ios-bg-lockscreen` (M24 / M25-sys)**, background is automated via `{"op":"home"}`, while true lockscreen requires a human pressing the physical Power button because `testDrive`'s `lock` op is a no-op on physical iPhone.)*
- **Stage A functional cross-check.** Never trust `TEST SUCCEEDED` alone (§0.4.3). Inspect exported screenshots in `$OUT_ABS/xc-att` (`conv-zh`, `conv-en`, `after-stop`, `control-center-after-stop`) and optional `xcrun devicectl device capture screenshot --device "$IOS_UDID" --destination "$OUT_ABS/post-devicectl.png"`. Confirm transcribed source + translated text landed across both zh/en turns, stopping cleared the active session, and Control Center shows no lingering Now Playing card. *(Note: `npm run diag:latest` queries **China-flavor PostgreSQL only** and contains **zero-content** telemetry counters like `stt_final` / `speak` — it never shows international runs or transcript text.)*
- **Stop recording & inspect A/V.** Run `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs stop --out "$OUT_ABS" --fps 2 --expect-audio --expect-motion`. Confirm `frame_0000.png` shows the live iPhone QuickTime window (DEV-10) and `motionDetected: true` (DEV-17). Restore host mute state (`SUP-08`).
- **Stage B sensory audit (watch + listen).** Call `read_file` on `$OUT_ABS/review.mp4`, `$OUT_ABS/contact-sheet.png`, `$OUT_ABS/audio-waveform.png`, and key `$OUT_ABS/frames/f_*.png`. Verify:
  - Smooth visual transitions with no layout jump, clipped buttons, or stuck spinner (watch specifically for narrow-screen paused-state hint clipping above PTT bar);
  - Clear, unclipped, non-overlapping iPhone speaker TTS replies after stimulus pauses without endless self-transcription echo loops;
  - Immediate silence and vanished Now Playing banner after tapping Stop.
  Write timestamped findings to `$OUT_ABS/sensory-audit.md`.

## Gotchas

- **Conversation mode has NO `"开始"` or `"停止"` buttons:** `#app-listen-toggle` is hidden in Conversation mode; start/switch/stop uses `#app-listen-ptt-mine` (`说中文`) / `#app-listen-ptt-other` (`English`) with `pred` queries. Live Subtitles uses `#app-listen-toggle` (`开始` → `暂停` → `继续`, never `停止`; exit via `‹ 返回` → `结束并离开`).
- **Never pass relative `"$PWD/$OUT/..."` inside `( cd .local/spike/S6; ... )`:** Resolve `OUT_ABS` before `cd` and `rm -rf "$OUT_ABS/ios-run.xcresult"` before each run.
- **iPhone Mirroring steals iPhone microphone (DEV-05):** Whenever iPhone Mirroring is open on Mac, iPhone mic delivers all-zero PCM (−120 dBFS). Quit iPhone Mirroring before any audio/STT test.
- **QuickTime Microphone MUST be "None" (DEV-02), Mac Sound Input MUST be Mac built-in mic, AND disable iPhone Continuity Camera (`设置 › 通用 › 隔空播放与连续互通 › 连续互通相机` → OFF):** Selecting iPhone audio in QuickTime/macOS or leaving Continuity Camera enabled triggers repeated `音频已断开连接: "..."的麦克风不可用` toasts and steals audio routing.
- **Wedged iPhone `testmanagerd` (`exit 74` / `dtxproxy:XCTestDriverInterface:XCTestManager_IDEInterface refused` at 18.06s):**
  1. Match `DEVELOPER_DIR` to the Xcode build matching the iPhone's mounted Cryptex DDI (`devicectl device info ddiServices --device "$IOS_UDID"`, e.g. `DEVELOPER_DIR=/Applications/Xcode-27.1.0.app/Contents/Developer` for `27A9275` on `iOS 27.2.1`).
  2. Confirm **Settings › Developer › Enable UI Automation** is ON on the iPhone.
  3. Always bound `xcodebuild` with a timeout (and kill `devicectl diagnose` immediately on test failure) — `Password:` printed *after* `exit 74` is only `xcodebuild`'s automatic `devicectl diagnose --timeout 600` hanging for 10 minutes.
  4. If `Running tests...` still deterministically aborts at `~18s` with `XCTestDriverInterface refused` across clean reinstalls, **unplug USB → reboot iPhone → unlock & replug** to reset the wedged on-device `testmanagerd` daemon.
- **Place `{"op":"alerts"}` AFTER first mic/speech tap (not only after `launch`), and pass explicit `bundle` after `dragxy` on SpringBoard:** iOS Microphone/Speech TCC prompts appear when tapping `说中文` or `开始` (accepting them may restart the app once); and `dragxy` with `bundle: "com.apple.springboard"` switches `testDrive`'s active target to SpringBoard unless the subsequent `activate` explicitly sets `"bundle":"com.belliedmonkeytranslator"`.
- **`testDrive` `lock` op is a no-op on physical iPhone:** `pressLockButton` does not lock hardware iPhones; true lockscreen (M24 / M25-sys) requires a human pressing the Power button.
- **`TEST_RUNNER_` prefix required (§0.4.3):** Passing `MT_SCRIPT=...` without `TEST_RUNNER_` never reaches the runner process.
- **`npm run diag:latest` is China-DB-only & zero-content:** Do not expect international runs or transcript plaintext in `diag:latest`.
- **Untrusted developer certificate after fresh install (`tools/ios-runner/README.md`):** If XCUITest fails with `Developer App Certificate is not trusted`, turn off Shadowrocket on iPhone → tap `S56UITests-Runner` once on Home Screen → re-enable Shadowrocket.
- **Phone network differs from Mac (§2.F-bis):** iPhone on mainland Wi-Fi may hit 403 on OpenRouter's default model; configure DeepSeek in narrow `#settings-home` via **引擎与密钥** (`#engine_keys_row`) → **分项** (`#mode-detail`, confirming `改用分项` if coming from `#mode-quick`; under free grant `<GrantCard />` replaces `#quick-setup-card`) → **翻译与句子解析** (`#g-notes`), or use a LAN test page.
- **Password fields append instead of clearing (§0.4.3 #8):** XCUITest cannot clear populated password fields in WKWebView; reinstall for clean key entry if automating credentials.
