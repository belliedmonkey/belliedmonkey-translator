# BM-Bench v2 Wave 2 · `BM-Comp C1.2` Realtime Listen & `C1.3` Realtime Subtitles Competitive Free-Tier Black-Box Comparison (`BEL-401` Part 2)

> **Date**: `2026-12-16` · **App Version**: `v1.23.7` (`f04a7350`) · **Environment**: `macOS (darwin 27.0.0 arm64)` / `Apple M2 Pro (12 cores)` / `Node v26.10.0` / `Google Chrome 159.0.8154.107`
> **API Spend**: **`$0.00`** (`costUsd: 0`, `freeCreditSpendUsd: 0`) · **Composite Score**: `null` · **`semanticHumanReview`**: `0` · **Silent Non-Interfering Mode**: 100% enforced
> **Master Protocol**: [`docs/baselines/competitive-protocol.md`](../../../baselines/competitive-protocol.md) · **Realtime Form Protocol**: [`docs/baselines/forms/realtime.md`](../../../baselines/forms/realtime.md)
> **Machine Ledgers & Chart**: [`bench/results/competitive/realtime-v1.json`](../../../../bench/results/competitive/realtime-v1.json) · [`eval/bench/datasets/competitive-realtime-v1.json`](../../../../eval/bench/datasets/competitive-realtime-v1.json) · [`bench/results/charts/bm-comp-c1-realtime.svg`](../../../../bench/results/charts/bm-comp-c1-realtime.svg)

---

## 1. Executive Summary & Strict Three-Lane Provenance

This report delivers **BM-Bench v2 Wave 2 · `BEL-401` Part 2** covering **`C1.2` Realtime Listen (8 products)** and **`C1.3` Realtime Subtitles (5 products)** at **`$0.00`** total spend and **`$0.00`** free-credit spend:

1. **Frozen 16-Scenario Matrix Linked to Wave 1 Audio Corpus (`eval/bench/datasets/competitive-realtime-v1.json`)**:
   - Anchored directly by SHA-256 (`e37d11a9e99e...`) to the frozen Wave 1 68-clip shared audio corpus (`eval/bench/datasets/model-asr-public-v1.json` — Clean 8 languages, ASCEND + Tech code-switching, `±0.00 dB` RMS-verified `Clean → 20/10/5 dB` `babble_cafe`/`road_car`/`room_reverb`/`music_bed`, `vol 58` bilingual turns, and `>10m` continuous streams).
   - Defines **8 `C1.2` Realtime Listen** scenarios (`c12-01`–`c12-08`) + **8 `C1.3` Realtime Subtitles** scenarios (`c13-01`–`c13-08`) and a strict `roomRecordingScorecardTemplate` (`--import-room-run=<json>`) so future daytime physical-device acoustic recordings drop cleanly into `selfMeasured.competitors` without schema changes.
2. **Lane 1 — BelliedMonkey `v1.23.7` (`provenance: "self-measured"`)**:
   - **16/16 frozen engine/ledger checks passed** (`8/8` `C1.2`, `8/8` `C1.3`) combining silent local runtime checks (`app/listen-core.js`, `extension/content/learn-rules.js`, `extension/content/learn-model.js`, Swift native contracts) with verified disk ledgers:
     - **Physical iPhone Non-Diag Effect Gate (`DIAG_SYMS=0`, `bel20-nondiag-effect-gate-20261212`)**: 4 rounds (`adjPairs=15`), **`dup 0.00%`** (`0/15`), **`drop 0.76%`** (`1/131`), **`badCut 0.00%`** (`0/75`), **`fallback 1.33%`** (`1/75`), **`lat.pass` P50 `2,644 ms` / P90 `3,269 ms`**, **`abbr2` `4/4` (`100%`)**, `BEL-337 raw` `0/82` (`semanticHumanReview=0`).
     - **On-Device `$0` ASR (`model-asr-v1.json`, Apple `SpeechAnalyzer`)**: Clean EN `5.74%` WER / ZH `3.65%` CER, P50 `218 ms`, `>10m` EN `5.67%` WER (`-1.9 pp` drift, `RTF 0.0127`, `37.2 MB` RSS) & ZH `11.63%` CER (`-0.06 pp` drift, `RTF 0.0168`, `38.8 MB` RSS), **`0` disconnects**, **`$0/hr`**.
     - **On-Device `$0` TTS (`model-tts-v2.json`, macOS `AVSpeechSynthesizer`)**: TTFA P50 `412 ms` / P90 `517 ms`, **`0`** `BAN-23` (`>3s`) failures, `0%` EN/JA/FR round-trip error, `7.96%` mixed MER.
     - **Realtime Subtitles Native Contract**: macOS 26 Core Audio Process Tap (`CATapDescription(stereoGlobalTapButExcludeProcesses:)`), fullscreen non-activating simultaneous bilingual bar (`NSPanel` `.nonactivatingPanel` + `.fullScreenAuxiliary`, `origLabel` + `trLabel`, `FONT_STEPS: [0.85, 1, 1.2]`), iOS 26 auto-PiP `640×800` 4:5 window (`mic` acoustic pickup), static noise gate (`MODES.subtitle.staticGate === true`) so background music does not mute dialogue.
   - **Honest Self-Measured Gaps Surfaced (Never Hidden)**:
     - Apple `SpeechAnalyzer` hits `SFSpeechErrorDomain Code=11` (5-locale installed cap; `th`/`de`/`es` unsupported without freeing slots), scores `59.52%` MER on casual human ASCEND code-switching, `40.63%` ZH CER at `5 dB` `babble_cafe`, and `70.18%` MER on single-lane alternating EN↔ZH turns.
     - Production fallback RMS VAD (`vadLevel = 0.012`) hits **`96.94%`** false-alarm rate under `5 dB` noise (`model-asr-v1.json`).
     - Realtime Listen & Realtime Subtitles require **macOS 26 / iOS 26** (`REL-24`), have no Windows/Linux/Android native app, require sign-in on App first run, need internet for LLM MT, and on iPhone realtime subtitles rely on mic acoustic pickup due to iOS sandbox restrictions.
3. **Lane 2 — Competitors Free / Out-of-the-Box Default (`provenance: "verified-product-spec"`)**:
   - All live competitor acoustic cells are honestly marked **`pending-daytime-acoustic-capture`** (`importedCount: 0`, zero fabricated acoustic latency/WER scores!).
   - Every capability and free-tier cap is URL-verified against official product/help/pricing documentation (`retrievedOn: 2026-12-16`).
4. **Lane 3 — Official Paid-Tier & Published Vendor Benchmarks (`provenance: "vendor-reported"`)**:
   - **15 external entries** (9 cross-referenced from immutable Wave 1 `vendor-reported-paid-v1.json` + 6 newly verified official product/free-vs-paid URLs), strictly isolated under `vendorReportedPaidTiers` and NEVER blended with `self-measured` metrics.

---

## 2. `C1.2` Realtime Listen — Free / Default Comparison Table (8 Products)

*Provenance strictly separated: BelliedMonkey is `self-measured`; all 7 competitors are `verified-product-spec` with live room acoustic side-by-side marked `pending-daytime-acoustic-capture`.*

| Product (Free / Default Tier) | Provenance / Status | Region / CN | 2-Way Voice | `$0` On-Device ASR | 100% Offline E2E | BYOK LLM | Transcript + Review Loop | Echo Guard | Free-Tier Duration / Cap | Official Spec |
|---|---|---|---|---|---|---|---|---|---|---|
| **BelliedMonkey `v1.23.7`** | `self-measured` (`measured`) | `both` (**CN: Yes**) | **Yes** | **Yes** (`SA`/`Sherpa`) | **No** (MT needs net) | **Yes** (`11G`/`7CN`) | **Yes** (auto SRS) | **Yes** (`3s` tail + TH) | Unlimited `$0` ASR + BYOK (`$0.20` signed-in trial; `$0` sub) | [GitHub](https://github.com/belliedmonkey/belliedmonkey-translator) |
| **Apple Translate** (Conv, Free) | `verified-product-spec` (`pending-acoustic`) | `both` (**CN: Yes**) | **Yes** | **Yes** | **Yes** (offline packs) | No | No | **Yes** (OS/AirPods) | Unlimited free built-in iOS/iPadOS/macOS app | [Apple Support](https://support.apple.com/guide/iphone/translate-in-person-conversations-iph921319728/ios) |
| **Google Translate** (Conv, Free) | `verified-product-spec` (`pending-acoustic`) | `global` (CN: No) | **Yes** | No (Conv online-only) | No | No | No | **Yes** (app gating) | Free app (no published minute cap; online required; CN blocked) | [Google Support](https://support.google.com/translate/answer/6142474) |
| **ChatGPT Voice** (Free) | `verified-product-spec` (`pending-acoustic`) | `global` (CN: No) | **Yes** (prompted) | No (cloud) | No | No | No | **Yes** (barge-in) | Variable rolling 24h limited access on lighter model (Plus/Pro paid) | [OpenAI Help](https://help.openai.com/en/articles/8400625-voice-mode-faq) |
| **Gemini Live** (Free) | `verified-product-spec` (`pending-acoustic`) | `global` (CN: No) | **Yes** (2 langs) | No (cloud) | No | No | No | **Yes** (barge-in) | Free mobile tier with compute-based rate limits (AI Plus/Pro 2–5×) | [Google Support](https://support.google.com/gemini/answer/15274899) |
| **豆包同传 / 火山同传** (免费档) | `verified-product-spec` (`pending-acoustic`) | `both` (**CN: Yes**) | **Yes** | No (云端同传) | No | No | No | **Yes** (全双工抑制) | 个人端日常免费体验额度（超额需会员/权益）；API 试用后按量付费 | [火山引擎](https://www.volcengine.com/) |
| **讯飞同传 / 讯飞听见** (免费档) | `verified-product-spec` (`pending-acoustic`) | `both` (**CN: Yes**) | **Yes** | No (云端转写) | No | No | No | **Yes** (降噪/硬件) | 注册赠有限免费体验时长；高频/长会需转写包、畅享会员或企业套餐 | [讯飞听见](https://www.iflyrec.com/) |
| **网易有道同传 / 翻译官** (免费档) | `verified-product-spec` (`pending-acoustic`) | `both` (**CN: Yes**) | **Yes** | No (云端识别) | No | No | No | **Yes** (客户端抑制) | 登录享基础免费时长；长会高频受单次与月度限制，需会员解锁 | [有道翻译](https://fanyi.youdao.com/) |

---

## 3. `C1.3` Realtime Subtitles — Free / Default Comparison Table (5 Products)

*Provenance strictly separated: BelliedMonkey is `self-measured`; all 4 competitors are `verified-product-spec` (`pending-daytime-acoustic-capture`).*

| Product (Free / Default Tier) | Provenance / Status | Region / CN | System-Wide Audio | Simultaneous Bilingual | `$0` On-Device ASR | Floating Bar / PiP | No Min Paywall | BYOK / OSS | Free-Tier Limits & Notes | Official Spec |
|---|---|---|---|---|---|---|---|---|---|---|
| **BelliedMonkey `v1.23.7`** | `self-measured` (`measured`) | `both` (**CN: Yes**) | **Yes** (Mac Tap; iOS mic) | **Yes** (`orig` + `tr`) | **Yes** (`SA`, `$0/hr`) | **Yes** (Mac bar + iOS 4:5 PiP) | **Yes** | **Yes / Yes** | Unlimited `$0` ASR + direct BYOK MT; requires macOS 26 / iOS 26 | [GitHub](https://github.com/belliedmonkey/belliedmonkey-translator) |
| **Chrome Live Caption + Live Translate** | `verified-product-spec` (`pending-acoustic`) | `global` (CN: No) | No (Chrome tabs only) | **No** (replaces source) | **Yes** (SODA ASR; MT cloud) | **Yes** (Chrome bubble) | **Yes** | No / No | Free unlimited in desktop Chrome (Win/Mac/Linux/ChromeOS); Live Translate blocked in CN | [Chrome Help](https://support.google.com/chrome/answer/10538231) |
| **Apple Live Captions** (macOS/iOS) | `verified-product-spec` (`pending-acoustic`) | `both` (**CN: Yes**) | **Yes** (incl. iOS audio) | **No** (monolingual only) | **Yes** (100% offline) | **Yes** (OS overlay) | **Yes** | No / No | Free built-in Apple Silicon Mac & iPhone 11+; general system audio is transcription-only (no translation) | [Apple Support](https://support.apple.com/guide/mac-help/get-captions-of-spoken-audio-mchl783f9fde/mac) |
| **Immersive Translate AI Subtitles** | `verified-product-spec` (`pending-acoustic`) | `both` (**CN: Yes**) | No (100+ web players) | **Yes** (dual-line + SRT) | No (cloud AI ASR) | No (in-player DOM) | **No** (Pro ASR) | **Yes** (text) / No | Free translates existing web captions; AI ASR for captionless videos requires Pro (~`$9.99/mo`, `1,000 min/mo`) | [Immersive Pricing](https://immersivetranslate.com/en/pricing/) |
| **讯飞听见字幕 / 有道同传字幕** (免费档) | `verified-product-spec` (`pending-acoustic`) | `china` (**CN: Yes**) | **Yes** (Win/Mac 内录) | **Yes** (双语悬浮) | No (云端计费) | **Yes** (小窗悬浮) | **No** (时长包/会员) | No / No | 个人账号有限免费体验额度；长时追剧/会议需时长包或月/年会员；含说话人区分与纪要 | [讯飞听见](https://www.iflyrec.com/) |

---

## 4. BelliedMonkey `v1.23.7` Self-Measured 16-Scenario Breakdown

| # | Scenario ID | BG | Result | Key Self-Measured Evidence & Honest Notes |
|---:|---|---|---|---|
| 1 | `c12-01-clean-en-zh-turn-taking` | `C1.2` | **PASS** | `ListenCore.sideOf` EN/ZH/TH/JA attribution + `langPatch` auto-swap PASS; Apple SA `$0` clean EN `5.74%` WER / ZH `3.65%` CER (P50 `218 ms`) |
| 2 | `c12-02-noise-ladder-babble-road` | `C1.2` | **PASS** | Corpus RMS SNR error `0.00 dB` (`≤ 0.25 dB`); SA EN `4.82→10.84%`, ZH `3.05→12.21%` (**honest gap**: `5 dB babble_cafe` ZH `40.63%`) |
| 3 | `c12-03-code-switching-tech-meeting` | `C1.2` | **PASS** | Measured cleanly (**honest gap**: SA ASCEND human `59.52%` MER, all-10 `31.16%`, entity recall `33.33%` vs BYOK `qwen_asr` `10.14%`) |
| 4 | `c12-04-vol58-lowlevel-bilingual-turns` | `C1.2` | **PASS** | `MTLidPolicy` Swift gate `18/18`; SA `vol 58` EN `8.11%` / ZH `5.56%` (**honest gaps**: single-lane turns `70.18%` MER; RMS fallback VAD `96.94%` FAR @ `5 dB`) |
| 5 | `c12-05-echo-suppression-tts-loop` | `C1.2` | **PASS** | `ListenCore.makeEchoGuard` (`3s` tail, `ECHO_SIM=0.35`) blocks EN + no-space Thai echoes while passing partner speech; `AVSpeech` `$0` P50 `412 ms`, `0` BAN-23 fails |
| 6 | `c12-06-emit-gate-nondiag-stability` | `C1.2` | **PASS** | `ListenCore.deviceEmitDecideAll` + verified iPhone `DIAG_SYMS=0` 4-round gate (`dup 0.00%`, `drop 0.76%`, `badCut 0.00%`, `fallback 1.33%`, P50 `2,644 ms`, `abbr2 4/4`) |
| 7 | `c12-07-long-session-10m-free-cap` | `C1.2` | **PASS** | Apple SA `>10m` EN `608.7s` (`5.67%`, `-1.9 pp`, `37.2 MB`) & ZH `611.6s` (`11.63%`, `-0.06 pp`, `38.8 MB`), **`0` disconnects**, `$0/hr` |
| 8 | `c12-08-offline-byok-review-loop` | `C1.2` | **PASS** | `GPL-3.0-or-later`, `11` global / `7` China BYOK providers, `$0/yr` sub, `ListenCore.draftFor` → `LearnModel.makeItem` review card verified |
| 9 | `c13-01-system-audio-capture-tap` | `C1.3` | **PASS** | macOS `CATapDescription(stereoGlobalTapButExcludeProcesses:)` verified (**honest gap**: iPhone uses `mic` pickup due to iOS sandbox; macOS/iOS 26 floor) |
| 10 | `c13-02-simultaneous-bilingual-bar` | `C1.3` | **PASS** | `MODES.subtitle` (`oneWay: true`, `autoSpeak: false`, `recognizers: 1`); both `origLabel` & `trLabel` / PiP `finals: [(orig, tr)]` simultaneous |
| 11 | `c13-03-music-bed-static-noise-gate` | `C1.3` | **PASS** | `MODES.subtitle.staticGate === true` prevents music bed from raising noise floor; SA `music_bed` SNR 5 dB EN `8.33%` / ZH `2.70%` |
| 12 | `c13-04-clean-multilingual-captions` | `C1.3` | **PASS** | SA measured EN `5.74%`, ZH `3.65%`, JA `7.02%`, KO `7.94%`, FR `16.0%` (**honest gap**: `SFSpeechErrorDomain Code=11` 5-locale cap leaves `th/de/es` unsupported) |
| 13 | `c13-05-stream-dedup-incremental` | `C1.3` | **PASS** | `isTailDup`, `trimDupSource`, `peelCommittedPrefix`, and `makeIncremental` single-in-flight verified on production `app/listen-core.js` |
| 14 | `c13-06-floating-bar-fullscreen-pip` | `C1.3` | **PASS** | macOS `NSPanel` `.nonactivatingPanel` + `.fullScreenAuxiliary` (`FONT_STEPS: [0.85, 1, 1.2]`) + iOS `AVPictureInPictureController` auto-PiP `640×800` |
| 15 | `c13-07-long-stream-10m-drift-rss` | `C1.3` | **PASS** | `>10m` EN/ZH `RTF 0.0127 / 0.0168`, peak RSS `37.2 / 38.8 MB`, `0` session disconnects |
| 16 | `c13-08-offline-asr-free-minutes-cn` | `C1.3` | **PASS** | `$0/hr` on-device ASR (no monthly minute meter), `11G`/`7CN` BYOK providers, China compliance gate present |

---

## 5. Mandatory Honesty Section — Where Competitors Beat BelliedMonkey Today (`competitorStrengths`)

### `C1.2` Realtime Listen
1. **Apple Translate (`chinaAvailable: true`)**: Pre-installed zero-setup Face-to-Face UX, **100% offline end-to-end** ASR+MT+TTS packs (BelliedMonkey's LLM MT step still requires internet), and native AirPods in-ear + Phone/FaceTime Live Translation.
2. **豆包同传 / 火山引擎 Seed LiveInterpret 2.0 (`chinaAvailable: true`)**: Full-duplex end-to-end speech-to-speech with **0-shot same-speaker voice cloning** and 2–3s simultaneous overlap without waiting for full turn boundaries.
3. **讯飞同传 / 网易有道同传 (`chinaAvailable: true`)**: **100k+ vertical medical/legal/finance glossaries**, far-field multi-mic array hardware, enterprise conference screen broadcast, and native Android + Windows apps.
4. **Google Translate / ChatGPT Voice / Gemini Live (`chinaAvailable: false`)**: 100+ language coverage on Android/iOS, ~0.39–0.47s conversational TTFA with fluid barge-in, and stronger casual intra-sentence code-switching than Apple `SpeechAnalyzer` (`59.52%` MER on ASCEND).

### `C1.3` Realtime Subtitles
1. **Chrome Live Caption + Live Translate (`chinaAvailable: false`)**: Zero-install built-in desktop reach across Windows, macOS, Linux, and ChromeOS with 18+ local source languages and 100+ cloud translation targets (no macOS 26 OS floor).
2. **Apple Live Captions (`chinaAvailable: true`)**: Pre-installed zero-setup OS-wide offline transcription including **iPhone internal app audio** (third-party iOS apps like BelliedMonkey cannot tap internal app audio due to iOS sandbox).
3. **Immersive Translate AI Subtitles (`chinaAvailable: true`)**: Timeline-locked player-DOM bilingual captions across **100+ web video platforms** (Netflix, Bilibili, Coursera, Prime Video) on Windows/macOS/Linux plus **SRT/ASS export** in Pro.
4. **讯飞听见字幕 / 网易有道同传字幕 (`chinaAvailable: true`)**: Native Windows + macOS + Android + iOS client coverage with **multi-speaker diarization**, cloud meeting recordings, and AI meeting minutes.

---

## 6. Compliance (`BAN-26` & China `.com`) & Reproducibility

- **Channel Isolation (`BAN-26`)**: Competitor names stay strictly inside `bench/results/competitive/`, `bench/results/charts/bm-comp-c1-realtime.svg`, `eval/bench/datasets/competitive-realtime-v1.json`, `eval/bench/runners/comp-realtime.js`, and `docs/qa/experiments/bm-bench-c1-realtime-20261216/`. Zero edits to `store-assets/`, `extension/`, `app/`, or `dist-china/`.
- **China `.com` Projection Verified (`0` foreign-brand leaks)**: Filtering `chinaAvailable === true` yields `5` `C1.2` rows, `4` `C1.3` rows, `6` `competitorStrengths` (covering both `C1.2` & `C1.3`), and `8` `vendorReportedPaidTiers` (`chinaSafeSummary`) — ALL pass `ExportSiteData.assertChinaCompliant` and `build/china-gate.js` with **`0`** hits.
- **Reproduce & Future Daytime Room Capture Import (`$0.00`, 100% silent)**:
  ```bash
  node eval/bench/runners/comp-realtime.js --dry-run
  npm run bench:comp:realtime -- --run
  # Import future daytime acoustic side-by-side recording:
  node eval/bench/runners/comp-realtime.js --run --import-room-run=/path/to/room-run.json
  npm run bench:validate
  CI=1 npm test
  ```
