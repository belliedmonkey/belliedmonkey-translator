# BM-Bench v2 Wave 1 Bugfixes Track A: `BEL-402` (`gemini_transcribe`) & `BEL-405` (Dark-Mode Default Contrast)

- **Date**: 2026-12-16
- **Linear**: `BEL-402` (follow-up to `BEL-393` `BM-Model M3`) · `BEL-405` (follow-up to `BEL-401` `BM-Comp C1.1`)
- **Provenance**: `self-measured` (real Chrome headless CDP for `BEL-405` & `test:layout`; live wire probe + real recorded Google Interactions HTTP 200 fixture replay + TDD unit suite for `BEL-402`)
- **Spend**: **`$0.00` USD BYOK** (`BEL-405` offline `$0.00`; `BEL-402` live Google Interactions probe hit unbilled Tier-1 daily 429 quota exhausted earlier today by Wave 1 `BEL-393`; **`$0.00` free-credit spend**)
- **Human Audit Anchor**: `semanticHumanReview = 0`, `qualityPass = false` (engineering/contrast/wire fixes; automated WCAG 2.1 math & DOM verification).
- **Refreshed Ledgers & Chart**: [`bench/results/competitive/web-v1.json`](../../../../bench/results/competitive/web-v1.json) · [`bench/results/charts/bm-comp-c1-web.svg`](../../../../bench/results/charts/bm-comp-c1-web.svg) (historical Wave 1 pre-fix baseline snapshots preserved intact in [`bm-bench-c1-web-20261216/`](../bm-bench-c1-web-20261216/)).

---

## 1. `BEL-402` — `gemini_transcribe` Dual Production Failure (`request-shape.js` + `speech-input.js`)

### Root Causes Fixed
1. **`extension/content/request-shape.js` (`extractGemini`)**:
   - **Before**: `transcribe-gemini`'s `extract(d)` only read `d.output_text` and `d.output`, returning `""` on **`41/41` (`100%`)** live Google Interactions (`Api-Revision: 2026-05-20`) HTTP 200 responses in `BEL-393` (and `0` chars on the repo's own recorded fixture `test/fixtures/asr/gemini-words.json`, where `output_text` is `""` and transcript text lives in `steps[].content[].text`).
   - **After**: Added `extractGemini(d)` which preserves backwards compatibility with non-empty `d.output_text` and `d.output`, then walks `d.steps[].content[]` filtering text blocks (`type === undefined || type === 'text'`, ignoring non-text blocks such as `thought`/`audio`) and joining multi-step EN/CJK segments cleanly.
2. **`extension/learn/speech-input.js` (`LearnSpeech.postAudio`)**:
   - **Before**: Only checked `RequestShape.wantsAudioDataUri(fmt)` and never encoded `audioBase64` / `audioMime` when `RequestShape.audioEncoding(fmt) === 'base64'`, causing `RequestShape.build('transcribe-gemini', ...)` to fail locally at preflight with `error: 'no_audio'` (`0` HTTP requests sent; breaks both Speaking exercises and the Settings "Test" button).
   - **After**: Queries `RequestShape.audioEncoding(fmt)` (keeping `speech-input.js` format-agnostic) and, for `'base64'` formats, strips the `data:<mime>;base64,` prefix via `parseDataUri()` while normalizing codec-qualified MIME strings (`audio/webm;codecs=opus` → `audio/webm`) and falling back to extension MIME for untyped blobs before passing `audioBase64` + `audioMime` to `RequestShape.build()`.

### Before vs. After Verification (`BEL-402`)

| Check | Before Fix | After Fix | Evidence |
|---|---:|---:|---|
| `LearnSpeech.postAudio()` preflight on `gemini_transcribe` | `error: 'no_audio'` (`0` HTTP calls sent) | Sends valid JSON (`271,647` bytes for 6.36s `b1-en-1661.wav`, raw base64 + `mime_type: "audio/wav"`) to `generativelanguage.googleapis.com/v1beta/interactions` | `bel402-live-probe.json`, `test/bel402-gemini-transcribe.test.js` |
| Live Google Interactions endpoint probe (`2026-12-16`) | Never reached server (`0` calls) | Reached Google endpoint & authenticated (`model: gemini-3.5-transcribe`, `Api-Revision: 2026-05-20`); returned live `HTTP 429 too_many_requests` (`limit: 100 requests per day on Tier 1`, exhausted earlier today by Wave 1 `BEL-393`; resets in `17h43m58s`; `$0.00` billed) | `bel402-live-probe.json` *(honestly recorded; re-run `probe-bel402.js` after daily quota reset for live HTTP 200 confirmation)* |
| Real recorded Interactions HTTP 200 fixture replay (`test/fixtures/asr/gemini-words.json`, `output_text: ""`) | **`0` chars** (`""`) | **`11,374` chars** (complete LibriVox transcript extracted verbatim) | `bel402-live-probe.json`, `test/bel402-gemini-transcribe.test.js` |
| TDD unit suite (`test/bel402-gemini-transcribe.test.js`) | `2/7` pass (`5` RED) | **`7/7` PASS** (EN/ZH multi-step, thought filtering, legacy compat, `audio/webm;codecs=opus`, untyped `.mp3`, `LearnSpeech.test()`, DashScope/Compat regression) | `node test/bel402-gemini-transcribe.test.js` |

---

## 2. `BEL-405` — Dark-Mode Default Webpage Translation Contrast (`2.90:1 → 9.52:1`)

### Root Cause & Fix
- **Before**: `extension/content/content-webpage.js:257` unconditionally wrote inline `color:${settings.textColor || window.MT_PALETTE.textColor}` (`#56633f`, `sage700`), overriding `extension/styles/bilingual.css`'s dark-mode `#aebf92` rule and failing WCAG AA on dark surfaces (`#121212`: **`2.90:1` < `4.5:1`**) regardless of OS `prefers-color-scheme`.
- **After**:
  1. Exposed `runtime.textColorDark: ramps.sage400` (`#aebf92`) in `build/palette.config.js` → regenerated `extension/content/palette.gen.js` (Palette gate green on both `dist/` and `dist-app/`).
  2. Updated `extension/content/content-webpage.js` (`resolveTransColor(node)` + `isDarkSurface(node)`): when `settings.textColor` is unset or equals the registry default `#56633f`, walks `node` and ancestors (crossing shadow boundaries, alpha-compositing translucent layers onto the backing opaque surface) and picks `MT_PALETTE.textColorDark` (`#aebf92`) when WCAG relative luminance `< 0.25` (or, if every ancestor is transparent, when `node`'s own text luminance `> 0.5` or `prefers-color-scheme: dark` matches). Light surfaces keep `#56633f` (`6.46:1` on `#ffffff`), even when a light card sits inside a dark `#121212` page. Explicit non-default user colors are honored unchanged.
  3. Updated `docs/interaction-spec.md` in the same commit (`UX-01`).

### Before vs. After Real Chrome Verification (`BEL-405`)

| Metric (Real Chrome `v159`, Built `dist/`, `$0.00`) | Before (`BEL-401` Wave 1) | After (`BEL-405`) | Delta |
|---|---:|---:|---:|
| `c11-09` dark surface (`#121212`) default text color | `rgb(86, 99, 63)` (`#56633f`) | `rgb(174, 191, 146)` (`#aebf92`) | Switched to `sage400` |
| `c11-09` dark surface (`#121212`) WCAG 2.1 contrast | **`2.90:1` (FAIL)** | **`9.52:1` (PASS · AAA)** | **`+6.62` (+228%)** |
| `c11-09` light card (`#ffffff`, same page) WCAG 2.1 contrast | `6.46:1` (PASS) | **`6.46:1` (PASS)** | Preserved (`0.00`) |
| `c11-09` `UX-17` computed font inheritance | `4/4` PASS | **`4/4` PASS** | Preserved |
| Overall `BM-Comp C1.1` pass rate (`web-v1.json`) | `10/12` (`8/10` DOM) | **`11/12` (`9/10` DOM)** | **`+1` scenario** |
| Real Chrome Layout Gate (`npm run test:layout`) | `45/45` | **`45/45` green** | `0` regressions |
| TDD unit suite (`test/bel405-dark-mode-contrast.test.js`) | `1/8` pass (`7` RED) | **`8/8` PASS** | `+7` assertions |

---

## 3. Limitations & Follow-Ups
- **Live Google `gemini-3.5-transcribe` HTTP 200 confirmation**: Blocked on 2026-12-16 by Google AI Studio Tier-1's `100 requests per day` cap exhausted earlier the same day by `BEL-393` (`retry in 17h43m58s`). The wire request from fixed `LearnSpeech.transcribe()` reached Google's live Interactions endpoint with valid JSON/base64/headers and received authentic model-matched `HTTP 429`, while the real recorded `Api-Revision: 2026-05-20` HTTP 200 fixture (`test/fixtures/asr/gemini-words.json`) verified `0 → 11,374` chars extracted. Re-run `probe-bel402.js` after the 24h quota window resets to log live HTTP 200 transcripts on the 4 frozen clips.
- **Remaining `C1.1` gap**: `c11-06` (`#zh-mixed-p2` mixed ZH + 22-char EN proper noun exceeding `FOREIGN_LETTER_FLOOR = 8`) and `c11-02` unmarked `.katex-html` prompt hygiene remain honestly documented and out of scope for `BEL-405`.
