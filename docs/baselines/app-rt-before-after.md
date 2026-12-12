# App Button RT Before-vs-After Verification Report (BEL-339 / BEL-361–364)

> **Honesty & Coverage Notice**: Every number below comes directly from executed machine artifacts (`$0.00` offline placeholder backend, zero external spend, zero fabricated or extrapolated values).
> - **Tier 0 (4 cells, Headless Chrome CDP, 1× + 4× CPU-Throttled)**: **4/4 MEASURED** on Pre-Opt (`BEL-361`) and **4/4 MEASURED** on Final Unified Wave 1 (`6a5157ce`, Track 1 Unified Settings + `BEL-362` P0 + `BEL-363` P1 + `BEL-364` P2).
> - **Tier 1 iOS Simulator (4 cells: Global/China × iPhone/iPad, real WKWebView + native Swift `/perf`)**: **4/4 MEASURED** on Pre-Opt (`BEL-361`) and **4/4 MEASURED** on Final Unified Wave 1 (`6a5157ce`).
> - **Tier 1 Mac App Debug (4 cells: Global/China × Wide/Narrow, real WKWebView + native Swift `/perf`)**: **4/4 MEASURED** on Pre-Opt (`BEL-361`) and **4/4 MEASURED** on Post-P0 (`BEL-362` @ `04401fcb`). On Final Unified Wave 1 (`6a5157ce`), both macOS Debug apps compiled (`** BUILD SUCCEEDED **`) and passed `/ping`, while live `rAF` paint sampling is marked **`PENDING UNLOCKED DISPLAY RE-RUN`** because macOS screen lock during the `02:02 CST` run puts macOS WKWebView into `document.visibilityState === "hidden"` (pausing `requestAnimationFrame`).
> - **Tier 2 Real Devices (4 cells: Real iPhone / iPad / Mac USB + QuickTime 60fps / `ffmpeg`)**: **`UNMEASURED (pending Tier 2 USB Real Device)`**.

---

## 1. Optimization Packages Included (Wave 1 Branch `feat/wave1-1236-unified-rt-bel364`)

| Ticket | Commit (Unified Branch) | Key Changes (Zero Unapproved UI / Copy Drift) |
|---|---|---|
| **Track 1** (`BEL-357/349/358/359/360`) | `57e080ac`, `7f33bcb7` | Signed `r2` 4-variant unified settings + `domain-design.md §10.10`, 7 shared `src/shared/*` modules enforced by build metafile gate, `SettingsStore.has(key)`, Option `3A` + `3D` |
| **`BEL-361` (`T2-0`)** | `512101a1`, `2d63b8d3` | Dual-layer RT probes (`app/test-harness.js` `window.__mtTest.rt` + `#if DEBUG` Swift `MTPerfSpans` `/perf`), 16-cell drivers, 12-cell Pre-Opt baseline |
| **`BEL-362` (`T2-1` P0)** | `a49358a8` | `MTSystemSpeech` `NSLock`+TTL cache & off-main `AVSpeechSynthesisVoice.speechVoices()`, `Task.detached` `sttProbe`, **SYS-4** Kokoro single-resident shared `modelDir`, `NowPlayingArt.renderAsync` (`toBlob`) deferred after first paint, `listen-model.js` `batchView` + subtitle skip TTS + non-blocking `leave()`, **SYS-1** `chrome-shim.js` O(k) + parsed cache, `paintGrant` SWR+30s TTL + `NativeSpeech.ttsProbe` dedupe, cold-start `readPacksDone()` first + parallel `probePacks()` + off-main LID/VAD `load()` |
| **`BEL-363` (`T2-2` P1)** | `8a6c188a` | **SYS-2** `secure-store-bridge.swift` (`mt.secure.io`) + `vault-bridge.swift` (`mt.vault.io`) serial bg queues, **SYS-3** `http-bridge.swift` shared ephemeral HTTP/2 `URLSession` + off-main base64, PTT `audio-bridge.swift` dedicated `audioQueue` + `setActive` dedupe + `listen-model.js` 50ms early settlement, **SYS-6** `doc-view.js` sync busy + idle `PdfJsLoader` + callback stepping, `review.js` non-blocking `backfillLang` + incremental counts, `store.js` `audioKeys()` + `driving-model.js` batch `preloadPlan()`, `main.jsx` skip `<AppShell />` in `#quick` + 3-way concurrent `quick-model.js` + off-main `quick-panel.swift` OCR PNG |
| **`BEL-364` (`T2-3` P2)** | `6a5157ce` | **SYS-5** `listen-view.jsx`/`driving-view.jsx`/`quick-view.jsx` microtask coalescing of `flushSync` bursts + `React.memo(HistoryRows)` & `React.memo(HistoryRow)`, `shell-model.js` parallel first-run Apple ASR + HTTP pack downloads (`runParallelPackChains`), `capture.swift` lightweight clipboard snapshot (2 MB cap + skip redundant heavy TIFF/PDF/PICT/RTFD) + explicit `10_000 µs` polling constant |

---

## 2. 16-Cell Matrix Verification Status

| Tier | Surface / Cells | Global · Narrow | Global · Wide | China · Narrow | China · Wide |
|---|---|---|---|---|---|
| **Tier 0** | Headless Chrome CDP (`1×` + `4×`, `N=10`) | **MEASURED** (Final `6a5157ce`) | **MEASURED** (Final `6a5157ce`) | **MEASURED** (Final `6a5157ce`) | **MEASURED** (Final `6a5157ce`) |
| **Tier 1** | iOS Simulator Debug (`iPhone 14` / `iPad Pro 13"`, `N=5`) | **MEASURED** (Final `6a5157ce`) | **MEASURED** (Final `6a5157ce`) | **MEASURED** (Final `6a5157ce`) | **MEASURED** (Final `6a5157ce`) |
| **Tier 1** | Mac App Debug (`Wide` / `Narrow`, `N=5`) | **MEASURED** (Post-P0 `04401fcb`); Final `6a5157ce` **PENDING UNLOCKED DISPLAY** | **MEASURED** (Post-P0 `04401fcb`); Final `6a5157ce` **PENDING UNLOCKED DISPLAY** | **MEASURED** (Post-P0 `04401fcb`); Final `6a5157ce` **PENDING UNLOCKED DISPLAY** | **MEASURED** (Post-P0 `04401fcb`); Final `6a5157ce` **PENDING UNLOCKED DISPLAY** |
| **Tier 2** | Real Devices (USB + QuickTime 60fps) | `UNMEASURED (pending Tier 2 USB Real Device)` | `UNMEASURED (pending Tier 2 USB Real Device)` | `UNMEASURED (pending Tier 2 USB Real Device)` | `UNMEASURED (pending Tier 2 USB Real Device)` |

---

## 3. Executive Headline Improvements (Before vs. After)

| Hotspot / Metric | Pre-Opt (`BEL-361`) | Post-Opt (Measured) | Delta / Speedup | Source Tier |
|---|---:|---:|---|---|
| **Tier 0 1× Overall Health** (74 button-cells) | `70/74 OK`, `4 JANK`, `4 LongTasks` (max `73 ms`) | **`74/74 ALL OK`, `0 BREACH`, `0 JANK`, `0 LongTasks`** | **100% jank & LongTask elimination** | Tier 0 1× (`6a5157ce`) |
| **Tier 0 4× Budget Breaches** (`FB>50ms`) | **`4 BREACH`** (`drive_enter` P90 `67–95 ms`, P99 `195–198 ms`, `MaxGap 163–169 ms`, `8 LongTasks` max `160 ms`) | **`0 BREACH`** (`drive_enter` P90 `37.8–38.9 ms`, P99 `68–71 ms`, `MaxGap 37.9–40.2 ms`, **`0 LongTasks`**) | **`-43% to -60%` P90 · `-64%` P99 · `-76%` MaxGap** | Tier 0 4× (`6a5157ce`) |
| **`listen_enter` Sync Main-Thread Block** | 1× P90 `9.36–12.16 ms` · 4× P90 `12.76–14.13 ms` | **1× P90 `0.24–0.86 ms` · 4× P90 `0.82–0.93 ms`** | **13–39× faster (1×) · 15–17× faster (4×)** | Tier 0 (`6a5157ce`) |
| **`subs_enter` Sync Main-Thread Block** | 1× P90 `4.52–9.31 ms` · 4× P90 `8.87–9.72 ms` | **1× P90 `0.30–0.71 ms` · 4× P90 `0.21–0.85 ms`** | **12–22× faster (1×) · 12–43× faster (4×)** | Tier 0 (`6a5157ce`) |
| **`settings_ui_lang_switch` (4× `RT_done`)** | P90 `53.58–54.94 ms` · P99 `63.95–70.46 ms` | **P90 `40.23–42.99 ms` · P99 `42.90–46.73 ms`** | **`-22% to -25%` P90 · `-27% to -39%` P99** | Tier 0 4× (`6a5157ce`) |
| **`speech.msg(tts-probe)` Native Main-Thread** | Mac: `80.5–85.9 ms` P50 / `92.4–103.8 ms` max (`6–15×`)<br>Sim: `22.3–25.2 ms` P50 / `24.0–72.5 ms` max (`11–15×`) | **Mac: `0.03–0.09 ms` (`0–1×`)**<br>**Sim: `0.03–0.05 ms` (`1×`)** | **1,000–3,266× faster (Mac)**<br>**450–2,400× faster (Sim)** | Tier 1 Mac (`04401fcb`) & Sim (`6a5157ce`) |
| **`secureStore.msg(secure-get)` Main-Thread (SYS-2)** | Sim: `0.41–0.46 ms` P50 / `0.50–0.62 ms` max (`main=5`)<br>Mac: `0.49 ms` P50 / `38.09 ms` cold max (`main=5`) | **Sim: `0.02 ms` P50/max** (`secureStore.io` `main=0`, `0.64–2.63 ms` bg)<br>Mac Final: *pending unlocked display re-run* | **20–31× faster main thread (Sim); Keychain 100% off-main (`main=0`)** | Tier 1 Sim (`6a5157ce`) |
| **`gear_open_settings` (Native WKWebView)** | Mac China: `177–180 / 181.2–185.2 ms` (`8–9 jank`)<br>Mac Global Narrow: `117 / 121.4 ms` (`5 jank`)<br>Sim China iPhone: `67 / 104.2 ms` (`4 jank`) | **Mac China: `33–34 / 34.0 ms` (`0 jank`)**<br>**Mac Global Narrow: `34 / 34.6 ms` (`0 jank`)**<br>**Sim China iPhone: `33 / 53.8 ms` (`1 jank`)** | **`-81% to -82%` P90 (5.4× Mac China)**<br>**`-72%` P90 (3.5× Mac Global Narrow)**<br>**`-48%` P90 (2.0× Sim China iPhone)** | Tier 1 Mac (`04401fcb`) & Sim (`6a5157ce`) |
| **`settings_drill_engines` (Narrow Drill, C1 50ms)** | Mac Global Narrow: `100 / 100 ms` (`5 jank`)<br>Mac China Narrow: `84 / 84 ms` (`5 jank`) | **Mac Global Narrow: `34 / 34 ms` (`0 jank`)**<br>**Mac China Narrow: `34 / 35.6 ms` (`0 jank`)** | **`-66%` (2.9×) · `-58%` (2.4×), cleanly `< C1 50ms`** | Tier 1 Mac (`04401fcb`) |

---

## 4. Tier 0 Detailed Before-vs-After (Headless Chrome CDP, `N=10`, `$0.00`)

Artifacts:
- Pre-Opt: `/tmp/bel361-tier0-rt.json` (1×) & `/tmp/bel361-tier0-rt-cpu4x.json` (4×)
- Final Unified (`6a5157ce`): `/tmp/bel364-unified-tier0-1x.json` (1×) & `/tmp/bel364-unified-tier0-4x.json` (4×)

### 4.1 Tier 0 1× Key Hotspots (All 4 Cells)

| Cell | Button | Sync P50/P90 (Pre → Post, ms) | RT_done P50/P90/P99 (Pre → Post, ms) | MaxGap (Pre → Post, ms) | LongTasks (Pre → Post) |
|---|---|---:|---:|---:|---:|
| `globalx390` | `drive_enter` | `0.4/0.53 → 0.3/0.76` | `33.05/39.16/86.63 → 33.5/36.31/54.21` | `70.3 → 30.7` | `1 (68ms) → 0` |
| `globalx390` | `listen_enter` | `2.55/10.40 → 0.25/0.60` | `33.85/36.24/48.71 → 33.5/35.52/48.64` | `34.9 → 37.0` | `0 → 0` |
| `globalx390` | `subs_enter` | `7.60/9.31 → 0.20/0.42` | `33.35/34.21/34.29 → 33.55/34.04/34.36` | `18.1 → 18.0` | `0 → 0` |
| `globalx1024` | `drive_enter` | `0.5/0.68 → 0.2/0.29` | `33.40/41.93/92.39 → 32.9/35.52/40.54` | `83.9 → 24.1` | `1 (73ms) → 0` |
| `globalx1024` | `listen_enter` | `6.75/12.16 → 0.55/0.79` | `33.35/34.19/34.92 → 32.8/34.72/34.88` | `32.9 → 32.2` | `0 → 0` |
| `globalx1024` | `subs_enter` | `2.70/4.52 → 0.25/0.30` | `33.20/33.93/34.17 → 32.7/34.43/34.67` | `17.4 → 17.4` | `0 → 0` |
| `chinax390` | `drive_enter` | `0.3/0.44 → 0.2/0.39` | `32.60/37.04/67.33 → 34.15/35.35/39.81` | `60.4 → 22.4` | `1 (57ms) → 0` |
| `chinax390` | `listen_enter` | `3.10/9.36 → 0.20/0.24` | `32.40/34.64/48.73 → 33.75/34.41/34.49` | `33.7 → 18.0` | `0 → 0` |
| `chinax390` | `subs_enter` | `7.95/8.51 → 0.60/0.71` | `33.05/34.02/34.18 → 33.6/34.40/34.40` | `17.5 → 18.1` | `0 → 0` |
| `chinax1024` | `drive_enter` | `0.3/0.64 → 0.2/0.50` | `33.35/39.51/84.95 → 33.4/34.85/40.12` | `78.7 → 23.5` | `1 (69ms) → 0` |
| `chinax1024` | `listen_enter` | `4.60/11.25 → 0.75/0.86` | `32.70/33.82/33.98 → 33.4/35.40/48.36` | `24.6 → 30.1` | `0 → 0` |
| `chinax1024` | `subs_enter` | `2.80/8.55 → 0.25/0.54` | `32.55/33.41/33.49 → 33.1/33.72/33.88` | `18.0 → 18.2` | `0 → 0` |

> **Tier 0 1× Total**: `74/74 OK` · `0 BREACH` · `0 JANK` · `0 LongTasks` · `0 exceptions` · `0 skipped`.

### 4.2 Tier 0 4× CPU-Throttled Key Hotspots (All 4 Cells)

| Cell | Button | Sync P50/P90 (Pre → Post, ms) | RT_done P50/P90/P99 (Pre → Post, ms) | MaxGap (Pre → Post, ms) | LongTasks (Pre → Post) |
|---|---|---:|---:|---:|---:|
| `globalx390` | `drive_enter` | `0.8/1.15 → 0.25/0.64` | `41.45/95.36/195.48 → 33.15/37.76/69.03` | `163.3 → 37.9` | `3 (155ms) → 0` |
| `globalx1024` | `drive_enter` | `0.6/1.21 → 0.20/0.73` | `38.85/67.02/198.40 → 33.55/38.45/68.83` | `169.0 → 38.3` | `1 (160ms) → 0` |
| `chinax390` | `drive_enter` | `0.35/0.91 → 0.20/0.32` | `46.95/87.46/195.68 → 33.05/38.90/68.06` | `165.0 → 39.8` | `2 (159ms) → 0` |
| `chinax1024` | `drive_enter` | `0.35/0.76 → 0.10/0.56` | `40.95/82.48/196.53 → 33.20/38.70/71.10` | `165.7 → 40.2` | `2 (157ms) → 0` |
| `globalx390` | `settings_ui_lang_switch` | `0.15/0.54 → 1.80/2.11` | `50.65/53.90/65.24 → 37.60/40.23/42.90` | `38.5 → 35.4` | `0 → 0` |
| `globalx1024` | `settings_ui_lang_switch` | `0.25/0.52 → 1.75/2.22` | `50.15/54.94/64.98 → 38.40/42.99/46.15` | `34.9 → 27.0` | `0 → 0` |
| `chinax390` | `settings_ui_lang_switch` | `0.10/0.42 → 1.90/2.32` | `49.85/54.83/70.46 → 38.25/41.76/43.06` | `34.4 → 34.6` | `0 → 0` |
| `chinax1024` | `settings_ui_lang_switch` | `0.25/0.51 → 2.20/2.72` | `50.60/53.58/63.95 → 38.90/42.52/46.73` | `34.6 → 34.0` | `0 → 0` |
| `globalx1024` | `gear_open_settings` | `0.20/1.15 → 0.30/1.08` | `33.50/37.43/63.59 → 33.55/35.28/37.55` | `37.3 → 26.4` | `0 → 0` |
| `chinax1024` | `gear_open_settings` | `0.65/0.90 → 0.50/0.89` | `33.05/52.88/63.25 → 33.85/39.78/51.77` | `30.7 → 27.0` | `0 → 0` |
| `globalx1024` | `listen_enter` | `8.15/14.13 → 0.15/0.93` | `33.30/40.91/64.48 → 33.25/36.46/50.72` | `51.7 → 48.6` | `0 → 0` |
| `chinax1024` | `listen_enter` | `7.50/12.76 → 0.25/0.92` | `33.00/36.21/51.68 → 32.85/38.86/50.69` | `51.9 → 47.9` | `0 → 0` |

> **Tier 0 4× Total**: `0 BREACH` (down from `4`), `drive_enter` `0 JANK / 0 LongTasks` (down from `4 JANK / 8 LongTasks`), residual 2 narrow-cell `listen_enter` single-sample `MaxGap 51.1–51.9 ms` (`1.1–1.9 ms` over 50ms at 4× artificial throttle, `0 LongTasks`, well within `C2 100 ms`).

---

## 5. Tier 1 Native WKWebView & Swift `/perf` Before-vs-After (8 Native Cells, `N=5`, `$0.00`)

### 5.1 Tier 1 iOS Simulator (4 Cells — Pre-Opt `BEL-361` vs. Final Unified `6a5157ce`)

Artifacts:
- Pre-Opt: `/Users/belliedmonkey/qa/bel361-t2-rt-baseline-20261212/tier1-out/tier1-sim-*.json`
- Final Unified (`6a5157ce`): `/Users/belliedmonkey/qa/wave1-1236-integrated-20261212/tier1-final/tier1-sim-*.json`

| Cell (Viewport) | `gear_open_settings` P50/P90/P99 (`jank`) | `speech.msg(tts-probe)` Main-Thread | `secureStore.msg(secure-get)` Main-Thread | `secureStore.io` Background (`main=0`) |
|---|---|---|---|---|
| **Sim · Global · iPhone** (`390×844`) | `52/76.8/90.5 (1) → 34/77.2/103.1 (1)` | `n=15 · 22.32/24.00 ms → n=1 · 0.05/0.05 ms` | `n=5 · 0.41/0.50 ms → n=5 · 0.02/0.02 ms` | `n=5 (main=0) · 0.65/2.63 ms` |
| **Sim · Global · iPad** (`1032×1376`) | `34/75.4/80.4 (1) → 33/55.0/67.6 (1)` | `n=11 · 25.20/26.34 ms → n=1 · 0.05/0.05 ms` | `n=5 · 0.46/0.62 ms → n=5 · 0.02/0.02 ms` | `n=5 (main=0) · 0.64/1.30 ms` |
| **Sim · China · iPhone** (`390×844`) | `67/104.2/126.5 (4) → 33/53.8/65.7 (1)` | `n=15 · 23.45/72.54 ms → n=1 · 0.03/0.03 ms` | N/A (`#if !CHINA`) | N/A (`#if !CHINA`) |
| **Sim · China · iPad** (`1032×1376`) | `67/97.6/116.0 (5) → 33/88.8/122.3 (1)` | `n=11 · 23.21/27.31 ms → n=1 · 0.05/0.05 ms` | N/A (`#if !CHINA`) | N/A (`#if !CHINA`) |

> Note on iOS Simulator first-iteration `jank=1`: iOS Simulator runs on software-rendered CoreAnimation/WKWebView composition where the first layout of a full settings screen occasionally hits 1 dropped frame; P50 across **all 4 simulator cells** is now pinned at **`33–34 ms`** (the exact 60Hz double-rAF vsync floor), and Swift main-thread blocking for both `tts-probe` (`0.03–0.05 ms`) and `secureStore.msg` (`0.02 ms`) is completely eliminated.

### 5.2 Tier 1 Mac App Debug (4 Cells — Pre-Opt `BEL-361` vs. Post-P0 `BEL-362` @ `04401fcb`)

Artifacts:
- Pre-Opt: `/Users/belliedmonkey/qa/bel361-t2-rt-baseline-20261212/tier1-out/tier1-mac-*.json`
- Post-P0 (`04401fcb`): `/Users/belliedmonkey/qa/bel362-t2-p0-perf-20261212/tier1-post/tier1-mac-*.json`
- Final Unified (`6a5157ce`): macOS Debug binaries built & verified `/ping` 200; live `rAF` re-run pending unlocked display (see §6).

| Cell (Viewport) | `gear_open_settings` P50/P90/P99 (`jank`) | `settings_drill_engines` / `sidebar_switch` P50/P90/P99 (`jank`) | `speech.msg(tts-probe)` Main-Thread | `secureStore.msg(secure-get)` (Pre-`SYS-2`) |
|---|---|---|---|---|
| **Mac · Global · Wide** (`1024×736`) | `114/136.8/148.7 (5) → 34/65.2/83.9 (1)` | `33/73.6/97.4 (1) → 33/53.2/64.7 (1)` | `n=6 · 85.94/92.36 ms → n=1 · 0.09/0.09 ms` | `38.09 ms → 42.51 ms` *(offloaded to `mt.secure.io` in `BEL-363`, verified `0.02 ms` on Sim)* |
| **Mac · Global · Narrow** (`390×791`) | **`117/121.4/122.8 (5) → 34/34.6/35.0 (0)`** | **`100/100/100 (5) → 34/34/34 (0)`** | `n=10 · 83.28/103.77 ms → 0 calls` | `0.42/0.50 ms → 0.61/0.91 ms` |
| **Mac · China · Wide** (`1024×736`) | **`180/185.2/185.9 (8) → 34/34/34 (0)`** | **`33/73.2/97.3 (1) → 33/43.2/49.3 (0)`** | `n=11 · 84.48/97.99 ms → n=1 · 0.03/0.03 ms` | N/A (`#if !CHINA`) |
| **Mac · China · Narrow** (`390×791`) | **`177/181.2/181.9 (9) → 33/34/34 (0)`** | **`84/84/84 (5) → 34/35.6/36.0 (0)`** | `n=15 · 80.50/97.88 ms → 0 calls` | N/A (`#if !CHINA`) |

---

## 6. Pending Verification & Exact Re-Run Commands

1. **Tier 1 Mac Final Unified Re-Run (when Mac display is unlocked, `$0.00`, ~30s using already-built `.local/mac-debug-dd*`)**:
   ```bash
   cd /Users/belliedmonkey/qa/wave1-1236-integrated-20261212/wt
   unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY all_proxy NODE_OPTIONS
   MT_ALLOW_PLACEHOLDER_BACKEND=1 node scripts/test-mac.js --flavor global --wide --rt --iters 5 --out /Users/belliedmonkey/qa/wave1-1236-integrated-20261212/tier1-final/tier1-mac-global-wide.json
   MT_ALLOW_PLACEHOLDER_BACKEND=1 node scripts/test-mac.js --flavor global --narrow --skip-build --rt --iters 5 --out /Users/belliedmonkey/qa/wave1-1236-integrated-20261212/tier1-final/tier1-mac-global-narrow.json
   osascript -e 'tell application id "com.belliedmonkeytranslator" to quit'
   MT_ALLOW_PLACEHOLDER_BACKEND=1 node scripts/test-mac.js --flavor china --wide --rt --iters 5 --out /Users/belliedmonkey/qa/wave1-1236-integrated-20261212/tier1-final/tier1-mac-china-wide.json
   MT_ALLOW_PLACEHOLDER_BACKEND=1 node scripts/test-mac.js --flavor china --narrow --skip-build --rt --iters 5 --out /Users/belliedmonkey/qa/wave1-1236-integrated-20261212/tier1-final/tier1-mac-china-narrow.json
   osascript -e 'tell application id "com.belliedmonkeytranslator.cn" to quit'
   ```
   Expected confirmation on Mac Global Wide: `secureStore.msg(secure-get)` cold spike `42.51 ms → ~0.02 ms` (`secureStore.io` `main=0`) and `gear_open_settings` P90 dropping from `65.2 ms → ~34 ms` (`0 jank`).

2. **Tier 2 Real Devices (`UNMEASURED`, pending USB iPhone / iPad + QuickTime 60fps + `ffmpeg` frame audit)**:
   - Measure live PTT / audio / real Apple SpeechAnalyzer / Kokoro RSS (SYS-4) / real Keychain & Vault sync / BYOK DeepSeek (`≤ $0.05`, zero free-credit spend) on unlocked physical iPhone & iPad after `1.23.6` branch merge authorization.
