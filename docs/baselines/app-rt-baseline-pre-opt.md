# App Button RT Pre-Optimization Baseline (BEL-361 / T2-0)

> **Status**: **Tier 0 (4 cells, Headless Chrome CDP)** AND **Tier 1 (8 cells: Mac App Debug ×4 + iOS Simulator Debug ×4, real WKWebView + native Swift `/perf`)** are **MEASURED (12/16 cells)** on `2026-12-12` at `$0.00` (offline placeholder backend, zero external spend). Tier 2 (Real iPhone / iPad / Mac USB) and un-triggered audio/HTTP/vault native spans remain **`UNMEASURED (pending Tier 2 Real Device / audio runs)`** — zero fabricated or estimated numbers.

- **Ticket**: `BEL-361` (`T2-0`: Dual-Layer Button RT Probes + 16-Cell Matrix Script Upgrades + Tier 0 Pre-Optimization RT Baseline) / Parent: `BEL-339`
- **Branch / Base Commit**: `feat/t2-0-app-rt-baseline-bel361` (branched from `dc5fd0cb`)
- **App Version**: `1.23.5`
- **Driver**: [`scripts/verify-app-rt.js`](../../scripts/verify-app-rt.js) + [`app/test-harness.js`](../../app/test-harness.js) (`window.__mtTest.rt`)
- **Methodology & Controls**:
  - Shipped bundle layout (`/Base.lproj/Main.html` + `/Script.js` + `/Style.css`) built with `buildAppBundle(..., { testHarness: true })` into a throwaway temp dir (shipped `dist-app/` and `dist-app-china/` untouched).
  - Zero external network (`--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`, `$0.00` spend), mock native bridges (`mtAudio`, `mtSpeech`, `mtVault`, `mtSecure`), deterministic mock `speechSynthesis.getVoices()` (avoids headless-Chrome empty-voice 1.5s wait artifact), seeded signed-in state + 50 sample cards + 20 review records + 3 sources.
  - `N = 10` iterations per button per cell.
  - **`RT_fb`**: `MutationObserver` on `#app` (+ `#review-view`) → double `requestAnimationFrame` (committed paint). At 60 Hz vsync, double-rAF has a ~33.3 ms quantization floor.
  - **`RT_done`**: button-specific completion predicate (`donePred`, never short-circuiting on stale DOM) → `requestAnimationFrame`.
  - **`Sync`**: synchronous click/change event-handler main-thread blocking time (`performance.now() - t0` on handler return), exposing pre-quantization main-thread work.
  - **`MaxGap` / `LongTasks`**: live rAF frame-gap tracker (`> 50 ms` = `JANK>50ms`) + `PerformanceObserver({ entryTypes: ['longtask'] })`.
  - **Budgets**: Class 1 (`C1`) = **50 ms** (instant navigation / toggle); Class 2 (`C2`) = **100 ms** (view entry / IDB / full settings repaint); Feedback (`RT_fb`) target = **50 ms**.

---

## 1. 16-Cell Coverage Matrix Status

| Tier | Surface / Cell | Global · Narrow (`390×844`) | Global · Wide (`1024×768`) | China · Narrow (`390×844`) | China · Wide (`1024×768`) |
|---|---|---|---|---|---|
| **Tier 0** | Headless Chrome CDP (`scripts/verify-app-rt.js`, 1× + 4× diagnostic) | **MEASURED** (20 btns · 200 samples) | **MEASURED** (17 btns · 170 samples) | **MEASURED** (20 btns · 200 samples) | **MEASURED** (17 btns · 170 samples) |
| **Tier 1** | Mac App Debug (`scripts/test-mac.js --rt`, JS + `/perf`, `N=5`) | **MEASURED** (`390×791`, 8 btns · 40 spans) | **MEASURED** (`1024×736`, 7 btns · 33 spans) | **MEASURED** (`390×791`, 8 btns · 40 spans) | **MEASURED** (`1024×736`, 7 btns · 33 spans) |
| **Tier 1** | iOS Simulator Debug (`scripts/test-ios-sim.js --rt`, JS + `/perf`, `N=5`) | **MEASURED** (`390×844` iPhone 14, 8 btns · 45 spans) | **MEASURED** (`1032×1376` iPad Pro 13", 7 btns · 37 spans) | **MEASURED** (`390×844` iPhone 14, 8 btns · 40 spans) | **MEASURED** (`1032×1376` iPad Pro 13", 7 btns · 32 spans) |
| **Tier 2** | Real Devices (iPhone / iPad / Mac, USB + real WKWebView) | `UNMEASURED (pending Tier 2 Real Device)` | `UNMEASURED (pending Tier 2 Real Device)` | `UNMEASURED (pending Tier 2 Real Device)` | `UNMEASURED (pending Tier 2 Real Device)` |

---

## 2. Executive Summary — Top Hotspots & Budget Breaches (Tier 0)

| Rank | Button (`Selector`) | Class / Budget | Tier 0 1× Worst Cell (P50 / P90 / P99, MaxGap, LongTask) | Tier 0 4× CPU-Throttled Worst Cell (Diagnostic) | Attribution |
|---:|---|---|---|---|---|
| **1** | `drive_enter` (`#app-drive-start`) | C2 · 100ms (`RT_fb` 50ms) | `global×1024`: `33.4 / 41.93 / 92.39 ms`, **`MaxGap 83.9 ms`**, **1 LongTask (`73 ms`)** — **JANK>50ms in all 4 cells** (LongTask `57–73 ms` on cold entry in 4/4 cells) | `global×1024` / `china×1024`: P90 **`67.02–95.36 ms`** (**`FB>50ms` in 4/4 cells**), P99 **`195.48–198.40 ms`**, **`MaxGap 169.0 ms`**, **LongTask `160 ms`** | `AppDriving.start()` → `openCard()` → `pushArtwork(item)` ([`src/app/driving-model.js`](../../src/app/driving-model.js) + [`app/now-playing-art.js`](../../app/now-playing-art.js)) synchronously draws a `1024×1024` canvas and runs `canvas.toDataURL('image/png')` on the main thread. |
| **2** | `listen_enter` (`#app-listen-entry`) | C2 · 100ms (`RT_fb` 50ms) | `sync_ms` P90 **`9.36–12.16 ms`** (15–40× baseline), `global×390` P99 `48.71 ms`, `MaxGap 34.9 ms` | **JANK>50ms in all 4 cells**: `MaxGap 51.7–54.4 ms`, P99 **`51.64–65.04 ms`**, `sync_ms` P90 **`12.76–14.13 ms`** | `listenModel.open()` ([`src/app/listen-model.js`](../../src/app/listen-model.js)) fires **7–9 sequential synchronous `flushSync()` full-tree `ListenView` re-renders** (`note`, `paintMode` ×2, `history`, `now`, `summary`, `micPermEnter`, `state` ×2) in a single click. |
| **3** | `subs_enter` (`#app-subs-entry`) | C2 · 100ms | `sync_ms` P50 **`2.7–7.95 ms`**, P90 **`4.52–9.31 ms`** (15–30× baseline) | `sync_ms` P50 **`7.3–8.5 ms`**, P90 **`8.87–9.72 ms`** | Same `listenModel.open('subtitle')` multi-`flushSync()` burst in [`src/app/listen-model.js`](../../src/app/listen-model.js). |
| **4** | `settings_ui_lang_switch` (`#ui-lang`) | C2 · 100ms | `32.55–34.78 ms`, `MaxGap 17.4–21.1 ms` | `RT_done` P50 **`49.85–50.65 ms`** / P90 **`53.58–54.94 ms`** / P99 **`63.95–70.46 ms`**, `MaxGap 34.4–38.5 ms` | `#ui-lang` `change` handler ([`src/app/settings-view.jsx`](../../src/app/settings-view.jsx)) runs `PageText.setUiLang()` + `populateStatic()` + full `await paintNow()` (re-reading IDB + rebuilding governance/grant/quick-setup) alongside `useLayoutEffect([visibleUiLang])` / `[detail, busGen]` effects. |
| **5** | `gear_open_settings` (`#gear`) | C2 · 100ms | `32.95–34.47 ms`, `MaxGap 18.5–20.4 ms` | Wide cells (`global×1024`, `china×1024`): `RT_done` P90 **`37.43–52.88 ms`** / P99 **`63.25–63.59 ms`**, `MaxGap 30.7–37.3 ms` | `openSettings()` → `paintNow()` ([`src/app/settings-view.jsx`](../../src/app/settings-view.jsx)) serially awaits `paintVoices()` → `paintThaiGrok()` → `LearnStore.stats()+allReviews()` → `paintGovernance()` → `paintGrant()` → `setupQuickCard()`. |
| **6** | `settings_sidebar_switch` (`#settings-nav .settings-nav-item`) | C1 · 50ms | `33.4–36.48 ms`, `MaxGap 18.2–19.2 ms` | P99 **`48.24–48.74 ms`**, `MaxGap 35.9–40.2 ms` (at C1 50ms ceiling) | Wide pane switch re-renders entire `<SettingsView />` tree (all 20+ panes mounted simultaneously in DOM). |
| **7** | `settings_mode_quick` / `settings_mode_detail` (`#mode-quick` / `#mode-detail`) | C1 · 50ms | `sync_ms` P90 **`0.51–3.2 ms`** (vs `0.1–0.3 ms` baseline) | `sync_ms` P90 **`1.75–3.22 ms`** | `LearnDialog.confirm` mounts/unmounts via `flushSync` ([`src/shared/dialog.jsx`](../../src/shared/dialog.jsx)) + `setDetailFn` storage write & repaint. |

---

## 3. Tier 0 Measured Baseline — 1× Native Headless Chrome (Primary)

Source artifact: `/tmp/bel361-tier0-rt.json` (`2026-12-12T15:20:40.995Z`, `N = 10` per button, `0` exceptions, `0` timeouts, `0` skipped).

### 3.1 Cell `global × 390` (`global` · `390×844` Narrow)

| Button | Selector | Class | Budget | Sync P50/P90 (ms) | RT_fb P50 / P90 / P99 (ms) | RT_done P50 / P90 / P99 (ms) | MaxGap (ms) | LongTasks | Status |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| `gear_open_settings` | `#gear` | C2 | 100ms | 0.2 / 0.31 | 33.25 / 33.73 / 33.97 | 33.25 / 33.73 / 33.97 | 18.5 | 0 (max 0ms) | OK |
| `settings_close` | `#settings-back` | C2 | 100ms | 0.1 / 0.2 | 33.35 / 33.94 / 34.26 | 33.35 / 33.94 / 34.26 | 17.6 | 0 (max 0ms) | OK |
| `settings_drill_engines` | `#engine_keys_row` | C1 | 50ms | 0.2 / 0.31 | 33.35 / 33.8 / 33.8 | 33.35 / 33.8 / 33.8 | 19.2 | 0 (max 0ms) | OK |
| `settings_subpage_back` | `#settings-subpage-back` | C1 | 50ms | 0.1 / 0.2 | 33.25 / 33.75 / 34.16 | 33.25 / 33.75 / 34.16 | 17.4 | 0 (max 0ms) | OK |
| `settings_drill_tts_mode` | `#settings-row-tts-mode` | C1 | 50ms | 0.2 / 0.2 | 33.25 / 33.81 / 33.89 | 33.25 / 33.81 / 33.89 | 17.3 | 0 (max 0ms) | OK |
| `settings_drill_diag` | `#settings-row-diag` | C1 | 50ms | 0.1 / 0.1 | 33.3 / 34.2 / 34.2 | 33.3 / 34.2 / 34.2 | 17.3 | 0 (max 0ms) | OK |
| `settings_mode_quick` | `#mode-quick` | C1 | 50ms | 0.4 / 0.75 | 33.4 / 33.82 / 33.98 | 33.4 / 33.82 / 33.98 | 17.5 | 0 (max 0ms) | OK |
| `settings_mode_detail` | `#mode-detail` | C1 | 50ms | 0.4 / 0.51 | 33.3 / 33.64 / 33.96 | 33.3 / 33.64 / 33.96 | 17.4 | 0 (max 0ms) | OK |
| `drive_preload_plan` | `#btn-drive-preload` | C2 | 100ms | 0.15 / 0.32 | 33 / 33.17 / 33.74 | 33 / 33.17 / 33.74 | 17.1 | 0 (max 0ms) | OK |
| `settings_ui_lang_switch` | `#ui-lang` | C2 | 100ms | 0.1 / 0.2 | 33.3 / 33.92 / 34.08 | 33.3 / 33.92 / 34.08 | 17.4 | 0 (max 0ms) | OK |
| `review_enter` | `#review` | C2 | 100ms | 0.25 / 0.5 | 33 / 33.32 / 33.48 | 33.05 / 33.32 / 33.48 | 17.0 | 0 (max 0ms) | OK |
| `review_back` | `#review-back` | C2 | 100ms | 0.1 / 0.32 | 33.35 / 33.92 / 34.08 | 33.35 / 33.92 / 34.08 | 17.9 | 0 (max 0ms) | OK |
| **`drive_enter`** | `#app-drive-start` | C2 | 100ms | 0.4 / 0.53 | 33.05 / 39.16 / **86.63** | 33.05 / 39.16 / **86.63** | **70.3** | **1 (max 68ms)** | **JANK>50ms** |
| `drive_back` | `#app-drive-back` | C2 | 100ms | 0.3 / 0.3 | 33.35 / 33.62 / 33.78 | 33.4 / 33.62 / 33.78 | 17.6 | 0 (max 0ms) | OK |
| `docs_enter` | `#app-docs-entry` | C2 | 100ms | 0.3 / 0.44 | 33.45 / 33.61 / 33.69 | 33.45 / 33.61 / 33.69 | 17.5 | 0 (max 0ms) | OK |
| `docs_back` | `#app-docs-back` | C1 | 50ms | 0.2 / 0.3 | 33.35 / 33.92 / 34.08 | 33.35 / 33.92 / 34.08 | 17.5 | 0 (max 0ms) | OK |
| `listen_enter` | `#app-listen-entry` | C2 | 100ms | **2.55 / 10.4** | 33.85 / 36.24 / 48.71 | 33.85 / 36.24 / 48.71 | 34.9 | 0 (max 0ms) | OK (elevated sync) |
| `listen_leave` | `#app-listen-back` | C1 | 50ms | 0.3 / 0.41 | 33.35 / 33.8 / 33.8 | 33.35 / 33.8 / 33.8 | 18.2 | 0 (max 0ms) | OK |
| `subs_enter` | `#app-subs-entry` | C2 | 100ms | **7.6 / 9.31** | 33.35 / 34.21 / 34.29 | 33.35 / 34.21 / 34.29 | 18.1 | 0 (max 0ms) | OK (elevated sync) |
| `subs_leave` | `#app-listen-back` | C1 | 50ms | 0.55 / 1.01 | 33.05 / 34.31 / 34.39 | 33.05 / 34.31 / 34.39 | 18.2 | 0 (max 0ms) | OK |

### 3.2 Cell `global × 1024` (`global` · `1024×768` Wide)

| Button | Selector | Class | Budget | Sync P50/P90 (ms) | RT_fb P50 / P90 / P99 (ms) | RT_done P50 / P90 / P99 (ms) | MaxGap (ms) | LongTasks | Status |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| `gear_open_settings` | `#gear` | C2 | 100ms | 0.4 / 0.56 | 34.05 / 34.31 / 34.39 | 34.05 / 34.31 / 34.39 | 18.6 | 0 (max 0ms) | OK |
| `settings_close` | `#settings-back` | C2 | 100ms | 0.15 / 0.21 | 33.35 / 34.32 / 34.48 | 33.35 / 34.32 / 34.48 | 18.2 | 0 (max 0ms) | OK |
| `settings_sidebar_switch` | `#settings-nav .settings-nav-item` | C1 | 50ms | 0.3 / 0.5 | 33.4 / 34.42 / 34.58 | 33.4 / 34.42 / 34.58 | 18.2 | 0 (max 0ms) | OK |
| `settings_mode_quick` | `#mode-quick` | C1 | 50ms | 1.1 / 2.51 | 33.75 / 34.43 / 34.67 | 33.75 / 34.43 / 34.67 | 18.4 | 0 (max 0ms) | OK |
| `settings_mode_detail` | `#mode-detail` | C1 | 50ms | 1.2 / 2.13 | 33.2 / 33.88 / 34.53 | 33.2 / 33.88 / 34.53 | 17.9 | 0 (max 0ms) | OK |
| `drive_preload_plan` | `#btn-drive-preload` | C2 | 100ms | 0.65 / 0.81 | 34 / 34.54 / 34.86 | 34 / 34.54 / 34.86 | 18.2 | 0 (max 0ms) | OK |
| `settings_ui_lang_switch` | `#ui-lang` | C2 | 100ms | 0.15 / 0.21 | 32.8 / 33.91 / 33.99 | 32.8 / 33.91 / 33.99 | 17.8 | 0 (max 0ms) | OK |
| `review_enter` | `#review` | C2 | 100ms | 0.35 / 0.51 | 33.25 / 34.11 / 34.19 | 33.3 / 34.11 / 34.19 | 18.0 | 0 (max 0ms) | OK |
| `review_back` | `#review-back` | C2 | 100ms | 0.2 / 0.31 | 33.3 / 33.86 / 34.35 | 33.3 / 33.86 / 34.35 | 18.0 | 0 (max 0ms) | OK |
| **`drive_enter`** | `#app-drive-start` | C2 | 100ms | 0.5 / 0.68 | 33.4 / 41.93 / **92.39** | 33.4 / 41.93 / **92.39** | **83.9** | **1 (max 73ms)** | **JANK>50ms** |
| `drive_back` | `#app-drive-back` | C2 | 100ms | 0.4 / 0.51 | 33.2 / 34.26 / 34.75 | 33.25 / 34.26 / 34.75 | 17.6 | 0 (max 0ms) | OK |
| `docs_enter` | `#app-docs-entry` | C2 | 100ms | 0.65 / 1.15 | 33.3 / 33.71 / 34.6 | 33.3 / 33.71 / 34.6 | 17.8 | 0 (max 0ms) | OK |
| `docs_back` | `#app-docs-back` | C1 | 50ms | 0.65 / 1.1 | 33.15 / 34.31 / 34.39 | 33.15 / 34.31 / 34.39 | 18.2 | 0 (max 0ms) | OK |
| `listen_enter` | `#app-listen-entry` | C2 | 100ms | **6.75 / 12.16** | 33.35 / 34.19 / 34.92 | 33.35 / 34.19 / 34.92 | 32.9 | 0 (max 0ms) | OK (elevated sync) |
| `listen_leave` | `#app-listen-back` | C1 | 50ms | 0.4 / 0.9 | 33.1 / 33.92 / 34.08 | 33.1 / 33.92 / 34.08 | 19.2 | 0 (max 0ms) | OK |
| `subs_enter` | `#app-subs-entry` | C2 | 100ms | **2.7 / 4.52** | 33.2 / 33.93 / 34.17 | 33.2 / 33.93 / 34.17 | 17.4 | 0 (max 0ms) | OK (elevated sync) |
| `subs_leave` | `#app-listen-back` | C1 | 50ms | 0.25 / 0.42 | 32.85 / 33.44 / 33.76 | 32.85 / 33.44 / 33.76 | 17.1 | 0 (max 0ms) | OK |

### 3.3 Cell `china × 390` (`china` · `390×844` Narrow)

| Button | Selector | Class | Budget | Sync P50/P90 (ms) | RT_fb P50 / P90 / P99 (ms) | RT_done P50 / P90 / P99 (ms) | MaxGap (ms) | LongTasks | Status |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| `gear_open_settings` | `#gear` | C2 | 100ms | 0.3 / 0.93 | 33.15 / 33.84 / 34.16 | 33.15 / 33.84 / 34.16 | 20.4 | 0 (max 0ms) | OK |
| `settings_close` | `#settings-back` | C2 | 100ms | 0.2 / 0.3 | 33.3 / 33.99 / 34.72 | 33.3 / 33.99 / 34.72 | 17.5 | 0 (max 0ms) | OK |
| `settings_drill_engines` | `#engine_keys_row` | C1 | 50ms | 0.4 / 0.9 | 32.85 / 33.69 / 34.42 | 32.85 / 33.69 / 34.42 | 18.4 | 0 (max 0ms) | OK |
| `settings_subpage_back` | `#settings-subpage-back` | C1 | 50ms | 0.2 / 0.41 | 32.4 / 33.43 / 33.67 | 32.4 / 33.43 / 33.67 | 17.9 | 0 (max 0ms) | OK |
| `settings_drill_tts_mode` | `#settings-row-tts-mode` | C1 | 50ms | 0.3 / 0.7 | 33.15 / 34.11 / 34.19 | 33.15 / 34.11 / 34.19 | 18.2 | 0 (max 0ms) | OK |
| `settings_drill_diag` | `#settings-row-diag` | C1 | 50ms | 0.25 / 0.5 | 33.65 / 34.16 / 34.65 | 33.65 / 34.16 / 34.65 | 18.1 | 0 (max 0ms) | OK |
| `settings_mode_quick` | `#mode-quick` | C1 | 50ms | 2.15 / 3.2 | 32.8 / 33.31 / 33.39 | 32.8 / 33.31 / 33.39 | 17.8 | 0 (max 0ms) | OK |
| `settings_mode_detail` | `#mode-detail` | C1 | 50ms | 1.3 / 2.33 | 33.25 / 34.21 / 34.29 | 33.25 / 34.21 / 34.29 | 18.2 | 0 (max 0ms) | OK |
| `drive_preload_plan` | `#btn-drive-preload` | C2 | 100ms | 0.65 / 0.81 | 34.05 / 34.61 / 34.69 | 34.05 / 34.61 / 34.69 | 18.3 | 0 (max 0ms) | OK |
| `settings_ui_lang_switch` | `#ui-lang` | C2 | 100ms | 0.2 / 0.23 | 32.55 / 34.62 / 34.78 | 32.55 / 34.62 / 34.78 | 21.1 | 0 (max 0ms) | OK |
| `review_enter` | `#review` | C2 | 100ms | 0.35 / 0.61 | 33.1 / 33.5 / 34.31 | 33.1 / 33.5 / 34.31 | 18.4 | 0 (max 0ms) | OK |
| `review_back` | `#review-back` | C2 | 100ms | 0.25 / 0.41 | 33.25 / 33.87 / 34.44 | 33.25 / 33.87 / 34.44 | 18.3 | 0 (max 0ms) | OK |
| **`drive_enter`** | `#app-drive-start` | C2 | 100ms | 0.3 / 0.44 | 32.6 / 37.04 / **67.33** | 32.6 / 37.04 / **67.33** | **60.4** | **1 (max 57ms)** | **JANK>50ms** |
| `drive_back` | `#app-drive-back` | C2 | 100ms | 0.3 / 0.31 | 32.55 / 33.24 / 33.56 | 32.55 / 33.24 / 33.56 | 17.4 | 0 (max 0ms) | OK |
| `docs_enter` | `#app-docs-entry` | C2 | 100ms | 0.35 / 1.24 | 32.45 / 33.31 / 33.39 | 32.45 / 33.31 / 33.39 | 17.4 | 0 (max 0ms) | OK |
| `docs_back` | `#app-docs-back` | C1 | 50ms | 0.35 / 0.71 | 32.7 / 33.31 / 33.39 | 32.7 / 33.31 / 33.39 | 17.7 | 0 (max 0ms) | OK |
| `listen_enter` | `#app-listen-entry` | C2 | 100ms | **3.1 / 9.36** | 32.4 / 34.64 / 48.73 | 32.4 / 34.64 / 48.73 | 33.7 | 0 (max 0ms) | OK (elevated sync) |
| `listen_leave` | `#app-listen-back` | C1 | 50ms | 0.3 / 0.46 | 32.7 / 33.56 / 34.05 | 32.7 / 33.56 / 34.05 | 18.2 | 0 (max 0ms) | OK |
| `subs_enter` | `#app-subs-entry` | C2 | 100ms | **7.95 / 8.51** | 33.05 / 34.02 / 34.18 | 33.05 / 34.02 / 34.18 | 17.5 | 0 (max 0ms) | OK (elevated sync) |
| `subs_leave` | `#app-listen-back` | C1 | 50ms | 0.45 / 0.9 | 33.2 / 33.92 / 34.08 | 33.2 / 33.92 / 34.08 | 17.5 | 0 (max 0ms) | OK |

### 3.4 Cell `china × 1024` (`china` · `1024×768` Wide)

| Button | Selector | Class | Budget | Sync P50/P90 (ms) | RT_fb P50 / P90 / P99 (ms) | RT_done P50 / P90 / P99 (ms) | MaxGap (ms) | LongTasks | Status |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| `gear_open_settings` | `#gear` | C2 | 100ms | 0.4 / 0.91 | 33.7 / 34.23 / 34.47 | 33.7 / 34.23 / 34.47 | 19.7 | 0 (max 0ms) | OK |
| `settings_close` | `#settings-back` | C2 | 100ms | 0.15 / 0.21 | 33.1 / 33.85 / 34.25 | 33.1 / 33.85 / 34.25 | 17.7 | 0 (max 0ms) | OK |
| `settings_sidebar_switch` | `#settings-nav .settings-nav-item` | C1 | 50ms | 0.1 / 0.32 | 33.4 / 34.45 / 36.48 | 33.4 / 34.45 / 36.48 | 19.2 | 0 (max 0ms) | OK |
| `settings_mode_quick` | `#mode-quick` | C1 | 50ms | 1.3 / 2.62 | 33.25 / 33.8 / 33.8 | 33.25 / 33.8 / 33.8 | 17.9 | 0 (max 0ms) | OK |
| `settings_mode_detail` | `#mode-detail` | C1 | 50ms | 1.3 / 3.12 | 33.45 / 33.95 / 34.35 | 33.45 / 33.95 / 34.35 | 18.5 | 0 (max 0ms) | OK |
| `drive_preload_plan` | `#btn-drive-preload` | C2 | 100ms | 0.55 / 0.72 | 34.25 / 34.62 / 34.78 | 34.25 / 34.62 / 34.78 | 18.0 | 0 (max 0ms) | OK |
| `settings_ui_lang_switch` | `#ui-lang` | C2 | 100ms | 0.2 / 0.23 | 33 / 33.86 / 34.35 | 33 / 33.86 / 34.35 | 19.3 | 0 (max 0ms) | OK |
| `review_enter` | `#review` | C2 | 100ms | 0.3 / 0.5 | 32.45 / 33.4 / 33.4 | 32.5 / 33.4 / 33.4 | 18.3 | 0 (max 0ms) | OK |
| `review_back` | `#review-back` | C2 | 100ms | 0.2 / 0.41 | 33.1 / 33.72 / 33.88 | 33.1 / 33.72 / 33.88 | 17.6 | 0 (max 0ms) | OK |
| **`drive_enter`** | `#app-drive-start` | C2 | 100ms | 0.3 / 0.64 | 33.35 / 39.51 / **84.95** | 33.35 / 39.51 / **84.95** | **78.7** | **1 (max 69ms)** | **JANK>50ms** |
| `drive_back` | `#app-drive-back` | C2 | 100ms | 0.3 / 0.31 | 32.9 / 34.02 / 34.18 | 32.9 / 34.02 / 34.18 | 18.1 | 0 (max 0ms) | OK |
| `docs_enter` | `#app-docs-entry` | C2 | 100ms | 0.8 / 1.32 | 32.55 / 33.64 / 33.96 | 32.55 / 33.64 / 33.96 | 17.9 | 0 (max 0ms) | OK |
| `docs_back` | `#app-docs-back` | C1 | 50ms | 0.75 / 0.9 | 32.75 / 33.63 / 33.87 | 32.75 / 33.63 / 33.87 | 18.3 | 0 (max 0ms) | OK |
| `listen_enter` | `#app-listen-entry` | C2 | 100ms | **4.6 / 11.25** | 32.7 / 33.82 / 33.98 | 32.7 / 33.82 / 33.98 | 24.6 | 0 (max 0ms) | OK (elevated sync) |
| `listen_leave` | `#app-listen-back` | C1 | 50ms | 0.35 / 0.9 | 33.3 / 33.94 / 35.07 | 33.3 / 34.03 / 35.08 | 18.5 | 0 (max 0ms) | OK |
| `subs_enter` | `#app-subs-entry` | C2 | 100ms | **2.8 / 8.55** | 32.55 / 33.41 / 33.49 | 32.55 / 33.41 / 33.49 | 18.0 | 0 (max 0ms) | OK (elevated sync) |
| `subs_leave` | `#app-listen-back` | C1 | 50ms | 0.3 / 0.54 | 32.8 / 33.41 / 33.49 | 32.8 / 33.41 / 33.49 | 18.0 | 0 (max 0ms) | OK |

---

## 4. Tier 0 Supplementary Diagnostic — 4× Mobile CPU Throttling (`--cpu-throttle 4`)

Source artifact: `/tmp/bel361-tier0-rt-cpu4x.json` (`2026-12-12T15:21:54.363Z`, `Emulation.setCPUThrottlingRate(4)`). Shown separately from 1× native numbers to expose mobile main-thread pressure prior to Tier 2 real-iPhone runs.

| Button | Cell | Sync P50/P90 (ms) | RT_fb P50 / P90 / P99 (ms) | RT_done P50 / P90 / P99 (ms) | MaxGap (ms) | LongTasks | Status |
|---|---|---:|---:|---:|---:|---:|---|
| `drive_enter` | `global × 390` | 0.8 / 1.15 | 41.45 / **95.36** / **195.48** | 41.45 / 95.36 / **195.48** | **163.3** | **3 (max 155ms)** | **FB>50ms, JANK>50ms** |
| `drive_enter` | `global × 1024` | 0.6 / 1.21 | 38.85 / **67.02** / **198.4** | 38.85 / 67.02 / **198.4** | **169.0** | **1 (max 160ms)** | **FB>50ms, JANK>50ms** |
| `drive_enter` | `china × 390` | 0.35 / 0.91 | 46.95 / **87.46** / **195.68** | 46.95 / 87.46 / **195.68** | **165.0** | **2 (max 159ms)** | **FB>50ms, JANK>50ms** |
| `drive_enter` | `china × 1024` | 0.35 / 0.76 | 40.95 / **82.48** / **196.53** | 40.95 / 82.48 / **196.53** | **165.7** | **2 (max 157ms)** | **FB>50ms, JANK>50ms** |
| `listen_enter` | `global × 390` | **8.35 / 12.83** | 33.8 / 36.65 / **51.64** | 33.8 / 36.65 / **51.64** | **52.1** | 0 (max 0ms) | **JANK>50ms** |
| `listen_enter` | `global × 1024` | **8.15 / 14.13** | 33.3 / 40.91 / **64.48** | 33.3 / 40.91 / **64.48** | **51.7** | 0 (max 0ms) | **JANK>50ms** |
| `listen_enter` | `china × 390` | **9.45 / 13.87** | 34.3 / 38.39 / **65.04** | 34.3 / 38.39 / **65.04** | **54.4** | 0 (max 0ms) | **JANK>50ms** |
| `listen_enter` | `china × 1024` | **7.5 / 12.76** | 33.0 / 36.21 / **51.68** | 33.0 / 36.21 / **51.68** | **51.9** | 0 (max 0ms) | **JANK>50ms** |
| `settings_ui_lang_switch` | `global × 390` | 0.15 / 0.54 | 40.1 / 41.97 / 43.35 | 50.65 / 53.9 / 65.24 | 38.5 | 0 (max 0ms) | OK (<100ms) |
| `settings_ui_lang_switch` | `global × 1024` | 0.25 / 0.52 | 36.7 / 39.81 / 47.18 | 50.15 / 54.94 / 64.98 | 34.9 | 0 (max 0ms) | OK (<100ms) |
| `settings_ui_lang_switch` | `china × 390` | 0.1 / 0.42 | 36.35 / 40.07 / 44.69 | 49.85 / 54.83 / 70.46 | 34.4 | 0 (max 0ms) | OK (<100ms) |
| `settings_ui_lang_switch` | `china × 1024` | 0.25 / 0.51 | 39.15 / 41.76 / 47.11 | 50.6 / 53.58 / 63.95 | 34.6 | 0 (max 0ms) | OK (<100ms) |
| `gear_open_settings` | `global × 1024` | 0.2 / 1.15 | 33.5 / 35.81 / 48.85 | 33.5 / 37.43 / 63.59 | 37.3 | 0 (max 0ms) | OK (<100ms) |
| `gear_open_settings` | `china × 1024` | 0.65 / 0.9 | 33.05 / 37.46 / 42.0 | 33.05 / 52.88 / 63.25 | 30.7 | 0 (max 0ms) | OK (<100ms) |
| `settings_sidebar_switch` | `global × 1024` | 0.3 / 0.76 | 33.25 / 36.51 / **48.74** | 33.25 / 36.51 / **48.74** | 40.2 | 0 (max 0ms) | Near C1 (50ms) |
| `settings_sidebar_switch` | `china × 1024` | 0.3 / 1.02 | 32.95 / 36.01 / **48.24** | 32.95 / 36.01 / **48.24** | 35.9 | 0 (max 0ms) | Near C1 (50ms) |

---

## 5. Tier 1 Native WKWebView & Swift Hot-Bridge Spans (`MTPerfSpans` via `GET /perf`, 8 Cells MEASURED)

Source artifacts: `/Users/belliedmonkey/qa/bel361-t2-rt-baseline-20261212/tier1-out/tier1-{mac,sim}-{global,china}-{wide,narrow,iphone,ipad}.json` (`2026-12-12`, `N = 5`, `$0.00`, `MT_ALLOW_PLACEHOLDER_BACKEND=1`, zero external requests).

### 5.1 Tier 1 Button RT Summary Across All 8 Native Cells (P50 / P90 / P99 ms & `MaxGap`)

| Cell (Viewport) | `gear_open_settings` (C2 100ms) | `settings_drill_engines` / `sidebar_switch` (C1 50ms) | `settings_close` | `review_enter` | `docs_enter` |
|---|---|---|---|---|---|
| **Mac · Global · Wide** (`1024×736`) | **`114 / 136.8 / 148.7`** (`MaxGap 133ms`, 5 jank) | **`33 / 73.6 / 97.4`** (`MaxGap 87ms`, 1 jank) | `33 / 33.6 / 34.0` | `33 / 34 / 34` | `33 / 34 / 34` |
| **Mac · Global · Narrow** (`390×791`) | **`117 / 121.4 / 122.8`** (`MaxGap 108ms`, 5 jank) | **`100 / 100 / 100`** (`MaxGap 84ms`, 5 jank) | `33 / 33.6 / 34.0` | `32 / 33.6 / 34.0` | `34 / 34 / 34` |
| **Mac · China · Wide** (`1024×736`) | **`180 / 185.2 / 185.9`** (`MaxGap 172ms`, 8 jank) | **`33 / 73.2 / 97.3`** (`MaxGap 86ms`, 1 jank) | `33 / 33.6 / 34.0` | `33 / 35 / 35` | `34 / 34.6 / 35.0` |
| **Mac · China · Narrow** (`390×791`) | **`177 / 181.2 / 181.9`** (`MaxGap 161ms`, 9 jank) | **`84 / 84 / 84`** (`MaxGap 82ms`, 5 jank) | `33 / 33.6 / 34.0` | `33 / 33.6 / 34.0` | `34 / 35.2 / 35.9` |
| **iOS Sim · Global · iPhone** (`390×844`) | `52 / 76.8 / 90.5` (`MaxGap 76ms`, 1 jank) | **`50 / 50.6 / 51.0`** (`MaxGap 41ms`, at C1 limit) | `33 / 34 / 34` | `34 / 37.4 / 38.8` | `33 / 34.2 / 34.9` |
| **iOS Sim · Global · iPad** (`1032×1376`) | `34 / 75.4 / 80.4` (`MaxGap 64ms`, 1 jank) | **`48 / 85.2 / 107.5`** (`MaxGap 105ms`, 1 jank) | `33 / 33.6 / 34.0` | `33 / 33.6 / 34.0` | `33 / 34 / 34` |
| **iOS Sim · China · iPhone** (`390×844`) | **`67 / 104.2 / 126.5`** (`MaxGap 96ms`, 4 jank) | **`34 / 53.8 / 65.7`** (`MaxGap 38ms`, >C1 50ms) | `33 / 34.6 / 35.0` | `33 / 48.4 / 57.0` | `34 / 34 / 34` |
| **iOS Sim · China · iPad** (`1032×1376`) | **`67 / 97.6 / 116.0`** (`MaxGap 98ms`, 5 jank) | **`33 / 76.0 / 99.4`** (`MaxGap 97ms`, 1 jank) | `33 / 33.6 / 34.0` | `34 / 34 / 34` | `33 / 49.4 / 58.0` |

> **Tier 1 Top Native Finding (Smoking Gun)**: On every Settings open (`gear_open_settings`), narrow drill (`settings_drill_engines`), and wide sidebar switch to `sec-langpacks`, JS fires `tts-probe` (2–3× per open+drill on China Mac!), and [`app/native/speech-bridge.swift`](../../app/native/speech-bridge.swift#L213) synchronously calls `MTSystemSpeech.langs()` (`AVSpeechSynthesisVoice.speechVoices()`) **on the main thread**, stalling macOS for **`80.5–103.8 ms`** and iOS Simulator for **`22.3–72.5 ms`** per call. Combined with synchronous main-thread `speech.sttProbe` (**`13.3–19.8 ms`** on Mac) and cold Keychain `secureStore.msg(secure-get)` (**`38.09 ms`** on Mac), this directly pushes `gear_open_settings` to **`121–186 ms`** (Mac) / **`75–127 ms`** (iOS Sim) and `settings_drill_engines` / `settings_sidebar_switch` to **`51–107.5 ms`** (up to 2× the C1 50 ms budget).

### 5.2 Native Swift Spans Read Back via `GET /perf`

Instrumentation is wired under `#if DEBUG ... #endif` across all 6 native bridges and exposed via `GET /perf` / `POST /perf/reset` in [`app/native/test-bridge.swift`](../../app/native/test-bridge.swift). Zero symbols compile into Release builds.

| Span Name | Bridge Source | Main Thread? | Tier 1 Mac (Global / China) | Tier 1 iOS Sim (iPhone / iPad) | Tier 2 Real Device |
|---|---|---|---|---|---|
| `speech.msg(tts-probe)` | [`app/native/speech-bridge.swift`](../../app/native/speech-bridge.swift#L213) | **100% Main** (`AVSpeechSynthesisVoice.speechVoices()`) | Global: `p50 83.8–86.0 / max 103.8 ms` (`n=16`); China: `p50 80.5–84.5 / max 98.0 ms` (`n=26`) | Global: `p50 22.3–25.2 / max 26.3 ms` (`n=26`); China: `p50 23.2–23.5 / max 72.5 ms` (`n=26`) | `UNMEASURED (pending Tier 2 Real Device)` |
| `speech.sttProbe` | [`app/native/speech-bridge.swift`](../../app/native/speech-bridge.swift) | **100% Main** | Global: `p50 13.9–14.8 / max 19.8 ms` (`n=10`); China: `p50 13.3–16.3 / max 16.9 ms` (`n=10`) | `0.01–0.02 ms` (`n=20`, simulator unsupported fast-return) | `UNMEASURED (pending Tier 2 Real Device)` |
| `speech.ttsProbe` (sherpa dir check) | [`app/native/speech-bridge.swift`](../../app/native/speech-bridge.swift) | Main | `p50 0.29–0.45 / max 0.47 ms` | `p50 0.37–0.39 / max 1.97 ms` | `UNMEASURED (pending Tier 2 Real Device)` |
| `secureStore.msg(secure-get)` | [`app/native/secure-store-bridge.swift`](../../app/native/secure-store-bridge.swift) | **100% Main** (Keychain sync I/O) | Global: `p50 0.42–0.49 / max 38.09 ms` (cold Keychain spike!) | Global: `p50 0.41–0.46 / max 0.62 ms` | `UNMEASURED (pending Tier 2 Real Device)` |
| `quickPanel.msg(quick-ready)` | [`app/native/quick-panel.swift`](../../app/native/quick-panel.swift) | Main (macOS only) | `0.00–0.02 ms` (`n=2`); `quickPanel.present`: `UNMEASURED (hotkey test)` | N/A (macOS only) | `UNMEASURED (pending Tier 2 Real Device)` |
| `audio.msg` / `audio.micStart` / `http.fetch` / `vault.msg` | `audio/http/vault-bridge.swift` | Main / Mixed | `UNMEASURED (not triggered in nav-only $0 RT suite)` | `UNMEASURED (not triggered in nav-only $0 RT suite)` | `UNMEASURED (pending Tier 2 Real Device)` |

---

## 6. Reproducing & Running Next Tiers

- **Re-run Tier 0 (4 cells, `$0.00`)**:
  ```bash
  env -u NODE_OPTIONS -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy -u ALL_PROXY -u all_proxy \
    node scripts/verify-app-rt.js --flavor global --flavor china --out /tmp/bel361-tier0-rt.json
  ```
- **Run Tier 1 Mac App RT + `/perf` (Global & China, Wide & Narrow)**:
  ```bash
  env -u NODE_OPTIONS -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy -u ALL_PROXY -u all_proxy \
    node scripts/test-mac.js --flavor global --wide --rt --out /tmp/bel361-tier1-mac-global-wide.json
  ```
- **Run Tier 1 iOS Simulator RT + `/perf` (iPhone & iPad, Global & China)**:
  ```bash
  env -u NODE_OPTIONS -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy -u ALL_PROXY -u all_proxy \
    node scripts/test-ios-sim.js --flavor global --device iphone --rt --out /tmp/bel361-tier1-sim-global-iphone.json
  ```
