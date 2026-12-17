# macOS Quick Translate Panel, Global Hotkeys & Screenshot OCR (Matrix Row 10)

On macOS (`docs/verification-spec.md` §1 Matrix Row 10, `docs/learning-design.md` §9.9), BelliedMonkey Translator runs a lightweight, non-activating borderless `NSPanel` (`app/native/quick-panel.swift`, second `WKWebView` loaded at `Main.html#quick`, `src/app/quick-view.jsx` + `src/app/quick-model.js`) for instant clipboard/selection translation (`⌃⌥T`), region screenshot OCR (`⌃⌥S`, `app/native/screen-ocr.swift`), and optional direct input translation. Its boot path skips `<AppShell />` entirely (`BEL-367`: zero IndexedDB opens and zero silent catalog fetches at launch), preserves up to `16 MiB` of user clipboard contents atomically without destructive wipes (`BEL-430`, `app/native/capture.swift`), and relays capture/telemetry back to the resident main WebView (`MTResident.relay`).

## Sub-features

- `mac-quick-settings` configures Quick Translate inside main App Settings → **快速翻译** (`#sec-quick` / `#g-quick`): resident menu bar toggle (`#quick-enabled`), global hotkey bindings (`#quick-hotkeys` + `#quick-hotkeys-reset`), Enhanced Selection toggle (`#quick-enhanced`, off by default, Accessibility permission row `#quick-enhanced-actions`), Save-to-Review toggle (`#quick-capture`), and `#quick-more` (`#quick-screen-state` Screen Recording permission, `#quick-login`, `#quick-services-go`).
- `mac-quick-panel-translate` renders `#quick-root` (`#qk-tag`, `#qk-from`, `#qk-lang`, `#qk-pin`, `#qk-close`, `#qk-src`, `#qk-note`, `#qk-out`, `#qk-actions`, `#qk-state`, `#qk-copy`), translates typed/pasted or clipboard text via DeepSeek BYOK (3-way bounded concurrency for multi-paragraph input, `BEL-363`), respects `acceptsFirstMouse` (single click works on non-key panel), auto-resizes height via `quick-resize`, and copies results via `#qk-copy` without re-translating our own clipboard write (`ownChangeCount`).
- `mac-quick-boot-hygiene` guarantees `#quick` never mounts `<AppShell />`, opens **0** IndexedDB databases, and triggers **0** silent catalog network requests on boot (`BEL-367`, verified via `npm run test:quick` + live panel inspection).
- `mac-quick-ocr-pasteboard` runs on-device Apple Vision OCR (`screen-ocr.swift`) with two-column gutter ordering (`HandoffCore.assembleLines`, `BEL-430`), offers cloud Vision OCR retry (`quick-ocr-cloud`) when a vision-capable provider is active, refuses concealed/transient password-manager pasteboard items (`concealed: true`, zero text read), and snapshots/restores clipboard payloads up to `16 MiB` without wiping oversized items (`BEL-430`).

## How to get to it (user POV)

- Launch **BelliedMonkey Translator** on macOS, sign in, open **设置** (`#acct` → `#gear`) → **快速翻译** (`#sec-quick`), and ensure **在菜单栏常驻** (`#quick-enabled`) is enabled.
- Trigger the floating panel from any app via:
  - Copy text (`⌘C`) then press **`⌃⌥T`** (clipboard translate), or select text and press **`⌃⌥T`** when **增强取词** (`#quick-enhanced`) is enabled;
  - Press **`⌃⌥S`** to drag-select a screen region for Vision OCR translation;
  - Click the macOS menu bar icon → **输入翻译** (or right-click selected text → **服务 › 用大肚猴翻译**).
- For isolated deterministic UI/engine inspection of `#quick-root` without global hotkey interference, open `Main.html#quick` (in a throwaway Chrome/Playwright check via `npm run test:quick`) or trigger `MTQuickPanel` in a live Debug macOS `.app`.

## Driving it with macos-harness.mjs, cua-driver, and av-record.mjs

Preconditions:

- `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/doctor.mjs --surface macos --app "<APP>"` reports `cua_driver` PASS (`accessibility=true`, `screen_recording=true`), `native_vendor` PASS, and `app_freshness` PASS.
- `OUT_ABS="$(OUT=".local/verify-app/$(date +%Y%m%d-%H%M%S)-macos-quick"; mkdir -p "$OUT" && cd "$OUT" && pwd)"` exists; companion automated gates `env -u NODE_OPTIONS npm run test:quick` and `env -u NODE_OPTIONS node test/bel430-capture-pasteboard.test.js` pass.
- **Step 1 — Launch macOS Debug App & verify `#sec-quick` Settings + Resident Menu Bar:**
  ```bash
  env -u NODE_OPTIONS .claude/skills/verify-app/helpers/macos-harness.mjs start \
    --out "$OUT_ABS" --app "<APP>" --auth token-seed --skip-firstrun --window-size 1040,820
  ```
  Start display or rect recording (omit `--window` for full main display when the floating `MTQuickPanelWindow` `NSPanel` opens outside main window bounds; use `--window <WID>` when auditing `#sec-quick` inside the main window):
  ```bash
  env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs start \
    --out "$OUT_ABS" --audio none --window <WID> --label "macos-quick-settings"
  ```
  1. Click `#acct` → `#gear` → **快速翻译** (`button[data-sec="sec-features"]` → quick row / `#sec-quick`), verifying `#g-quick` is visible (`#quick-enabled`, `#quick-hotkeys` showing `⌃⌥T` / `⌃⌥S`, `#quick-enhanced` off by default, `#quick-capture`, and expanding `#quick-more` to check `#quick-screen-state`).
  2. Cross-check persisted quick settings via `macos-harness.mjs eval --out "$OUT_ABS" --js 'JSON.stringify({resident:localStorage.getItem("mt:quickResident"),enhanced:localStorage.getItem("mt:quickEnhanced"),capture:localStorage.getItem("mt:quickCapture")})'`.
  3. Stop `#sec-quick` recording (`av-record.mjs stop --out "$OUT_ABS" --fps 2 --no-expect-audio --expect-motion`).
- **Step 2 — Drive live `MTQuickPanelWindow` (`#quick-root`) via `cua-driver`:**
  1. Copy a short English test sentence to the clipboard (never copy real user clipboard data; save/restore if needed), start a display-scoped recording (`av-record.mjs start --out "$OUT_ABS/panel" --audio none --label "macos-quick-panel"`), and trigger `⌃⌥T` (or invoke the resident menu bar item via `cua-driver`) to summon the borderless `400px`-wide `MTQuickPanelWindow`.
  2. Inspect `cua-driver call list_windows '{"pid":<PID>}'` to locate the secondary `MTQuickPanelWindow` `<PANEL_WID>` and read `#qk-tag`, `#qk-src`, `#qk-out`, `#qk-lang`, `#qk-pin`, `#qk-copy`, `#qk-close` via `get_window_state`.
  3. Confirm skeleton (`.qk-sk`) transitions to real DeepSeek Chinese translation inside `#qk-out` (not English echo, BAN-19), toggle `#qk-pin` (`aria-pressed="true"`), click `#qk-copy` once (confirming `acceptsFirstMouse` works on the first click), and click `#qk-close` (or press `Escape`) to dismiss cleanly.
  4. If testing Screenshot OCR (`⌃⌥S`), verify Screen Recording permission is granted (`#quick-screen-state`); mark screenshot drag-selection `verified-unreachable` if running headless without interactive overlay pointer authorization and pair with `test/bel430-capture-pasteboard.test.js` + `npm run test:quick`.
  5. Stop recording and app cleanly:
     ```bash
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs stop --out "$OUT_ABS/panel" --fps 2 --no-expect-audio --expect-motion
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/macos-harness.mjs stop --out "$OUT_ABS"
     ```
- **Stage A functional cross-check:** Confirm `av-report.json` has `ok: true`, `#g-quick` controls match storage, `npm run test:quick` passes boot hygiene (0 IDB opens, 0 catalog fetches, `<AppShell />` unmounted in `#quick`), and `test/bel430-capture-pasteboard.test.js` confirms `10/10` isolated pasteboard fidelity + `>16 MiB` non-destructive guard.
- **Stage B sensory audit:** Call `read_file` on `$OUT_ABS/review.mp4`, `$OUT_ABS/contact-sheet.png`, and frames. Verify crisp rounded borderless panel rendering (no opaque white corners outside `drawsBackground = false`), immediate loading skeleton (`.qk-sk`) on open, smooth `quick-resize` height fit without vertical scrollbar clipping, first-click `#qk-copy`/`#qk-close` responsiveness, and zero focus steal from the foreground document. Write findings to `$OUT_ABS/sensory-audit.md`.

## Gotchas

- **Second `WKWebView` takes 2s to prewarm:** `MTQuickPanel.enable()` delays `buildIfNeeded()` by `2s` after main window startup so cold launch stays fast; triggering `⌃⌥T` within the first 2 seconds queues into `pending` until `quick-ready` fires.
- **Window-scoped `--window <WID>` misses the floating panel:** `MTQuickPanelWindow` is a separate borderless `NSPanel` window ID under the same PID; use `-m` (display capture) or capture `<PANEL_WID>` explicitly when recording the floating panel.
- **Main-window `MTHttpBridge` vs Quick-panel `MTHttpBridge`:** Both WebViews install `MTHttpBridge` independently (`quick-panel.swift:113`); a working main window does not guarantee `#quick` network routing — always verify a live translation inside `#quick-root` or `npm run test:quick`.
- **Never test `capture.swift` destructive paths against `NSPasteboard.general` with user data:** Use `test/bel430-capture-pasteboard.test.js` (isolated named pasteboard `com.belliedmonkey.bench.q1`) for >16 MiB and concealed-item tests so the user's real clipboard is never disturbed.
- **App Store vs Direct DMG entitlements:** Enhanced Selection (`#quick-enhanced`) and global screen capture prompts behave identically in Debug and Direct builds, while `ServicesMenu.strings` (`NSServices`) requires LaunchServices registration of a built `.app` bundle (and must be unregistered via `macos-harness.mjs stop` on teardown).
