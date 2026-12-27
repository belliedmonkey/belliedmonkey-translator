# OpenAI Audio Endpoint Deprecation Audit (`BEL-571`)

- **Audit Date**: 2026-12-27
- **Issue**: `BEL-571` (parent `BEL-568`)
- **Scope**: `build/tts.config.js`, `build/stt.config.js`, `build/grant-models.config.js`, `extension/content/request-shape.js`

## 1. Official OpenAI Shutdown Schedule

| Shutdown Date | Affected Models & Endpoints | Official Replacement | Protocol / Compatibility Note |
|---|---|---|---|
| **2027-01-06** | `tts-1`, `tts-1-hd`, `gpt-4o-mini-tts` (`POST /v1/audio/speech`) | `gpt-realtime-2.1-mini` | Breaking protocol shift: REST `/v1/audio/speech` retires in favor of WebSocket Realtime sessions. |
| **2027-01-20** | `gpt-realtime`, `gpt-audio-mini`, `gpt-audio` | `gpt-realtime-2.1`, `gpt-audio-1.5` | `/chat/completions` audio output requires switching to a verified `gpt-audio-1.5` entry after `/perf-tune`. |
| **2027-02-26** | `whisper-1`, `gpt-4o-transcribe`, `gpt-4o-mini-transcribe` (`POST /v1/audio/transcriptions`) | `gpt-transcribe`, `gpt-live-transcribe` | `request-shape.js` already verified `gpt-transcribe` rejects `verbose_json` segment timestamps, so it cannot drop-in replace timestamped subtitle transcription. |

## 2. Exposure Matrix in This Repository

| Registry Entry | File | Current `defaultModel` | Channels Affected | Status & Risk |
|---|---|---|---|---|
| `openai_speech` | `build/tts.config.js` | `gpt-4o-mini-tts` | Global Chrome/Firefox BYOK only (`oneClick: false`) | **Breaks `2027-01-06`** — REST endpoint retired; migrate BYOK users to `qwencloud_tts` (`qwen3-tts-flash`), `openrouter_speech` (`deepgram/aura-2`), or local/browser TTS. |
| `openrouter_audio` | `build/tts.config.js` | `openai/gpt-audio-mini` | Global Chrome/Firefox BYOK only | **Breaks `2027-01-20`** — requires `/perf-tune` verification of `openai/gpt-audio-1.5` before changing `defaultModel`. |
| `openai_transcribe` | `build/stt.config.js` | `whisper-1` | Global Chrome/Firefox BYOK only (`oneClick: false`) | **Breaks `2027-02-26`** — migrate BYOK users to `qwencloud_asr` (`qwen3-asr-flash`) or `gemini_transcribe` (`gemini-3.5-transcribe`, supports word timestamps). |
| `openrouter_transcribe` | `build/stt.config.js` | `openai/gpt-4o-mini-transcribe` | Global Chrome/Firefox BYOK only (`oneClick: false`) | **Breaks `2027-02-26`** — requires `/perf-tune` verification of a surviving OpenRouter STT model before changing `defaultModel`. |
| `grant_speech` / `grant_stt` | `build/grant-models.config.js` | `qwen3-tts-flash` / `qwen3-asr-flash` | App Store iOS/macOS (`--appstore`), Safari, Chrome hosted credit | **0% Impact** — already on QwenCloud models. |
| China Flavor (`--flavor china`) | `build/tts.config.js`, `build/stt.config.js` | `qwen-tts` / `qwen-asr` + local | China App Store & China Chrome | **0% Impact** — zero foreign audio endpoints shipped. |
| Native App On-Device ASR/TTS | `app/native/` | Apple Speech / SenseVoice / Whisper / Pokka / ORT | iOS + macOS native App | **0% Impact** — runs locally on-device. |

## 3. Policy Decisions & Implemented Protections

1. **Zero unmeasured default swaps**: Per `/perf-tune` and `test/perf-ledger.test.js`, no `defaultModel` in `build/tts.config.js` or `build/stt.config.js` is replaced with an unverified model string before live probe confirmation.
2. **Pre-shutdown warnings & runtime retirement naming across all 4 impacted BYOK entries**:
   - `openai_speech` (`2027-01-06`) & `openrouter_audio` (`2027-01-20`) in `build/tts.config.js` plus `openai_transcribe` (`2027-02-26`) & `openrouter_transcribe` (`2027-02-26`) in `build/stt.config.js` stay selectable for saved profiles while carrying `deprecated` metadata, localized 13-locale dropdown dates + migration hints (`#tts-engine-hint` and `#stt-engine-hint` with `.tts-engine-hint--warn` + `role="alert"` in both Extension Options and App Settings), and runtime retirement classification (`speech_retired` in `extension/learn/tts.js`, `stt_retired` in `extension/learn/speech-input.js`, surfaced across `EngineTest`, Review, Listen, and Podcast mode).
   - All 8 global-only `[labelKey, hintKey]` keys are stripped automatically from China builds by `chinaOnlyStripKeys()`; shared `tts_retired` and `stt_retired` strings are 100% brand-free.
3. **Zero App Store user impact**: As of `v1.26.0`, iOS/macOS App Store and Safari extensions are hosted-only (`grant_speech` / `grant_stt` on QwenCloud) plus on-device local engines — zero OpenAI audio endpoints exist in App Store bundles.
4. **Runtime resilience wiring (`BEL-571`)**: `extension/content/upstream-cooldown.js` (5-class upstream trouble classifier, `5s`/`12s` dynamic failover timeout pool, `goAway` sentence-boundary graceful reconnect gate, and query-string/Bearer/API-key error sanitizer) is wired into all runtime surfaces (`extension/manifest.json` both content script blocks, `build/app-bundle.js`, `build/ext-bundle.js`, `options.html`, `review.html`, `docs.html`, `onboard.html`), backing `TranslationAPI.sanitizeError` and bounded HTTP 429 cooldown pacing in `TranslationCore`.
