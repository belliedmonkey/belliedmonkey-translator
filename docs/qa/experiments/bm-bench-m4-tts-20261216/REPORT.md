# BM-Bench v2 Wave 1 · BM-Model M4 Full-Dimension TTS Benchmark Report (`BEL-394`)

- **Date**: 2026-12-16
- **Linear**: `BEL-394` (`BM-Model M4` — On-Device vs. Cloud BYOK TTS)
- **Provenance**: `self-measured` (live BYOK endpoints + local macOS `arm64` / macOS 27.0 on-device engines)
- **Dataset**: [`eval/bench/datasets/model-tts-public-v1.json`](../../../../eval/bench/datasets/model-tts-public-v1.json) (`Track-S`, 24 frozen public CC0 / CC BY-SA 4.0 sentences, `1,769` chars, 4 buckets × 6 items, SHA-256 `a2243b6e…`)
- **Total Live BYOK Spend**: **`$0.094220`** (`$0.076384` TTS + `$0.017836` Round-Trip ASR; cap `$0.15`; **`$0.00` free credit / `bmg_` relay**)
- **Human Perceptual MOS (`mosHumanReview`)**: **`0`** — blind listening kit exported (`44` loudness-normalized clips / `36` A/B pairs; manifest [`bench/results/models/tts-mos-blind-manifest.json`](../../../../bench/results/models/tts-mos-blind-manifest.json); zero fabricated MOS scores)
- **Scorecard Chart**: [`bench/results/charts/bm-model-m4-tts.svg`](../../../../bench/results/charts/bm-model-m4-tts.svg)
- **Machine-Readable Ledger**: [`bench/results/models/model-tts-v2.json`](../../../../bench/results/models/model-tts-v2.json) (`model-tts-v1.json` preserved intact)

![BM-Model M4 v2 TTS Scorecard](../../../../bench/results/charts/bm-model-m4-tts.svg)

---

## 1. Per-Channel Full-Dimension Results

All cloud calls exercised BelliedMonkey's production `RequestShape.build()` (`extension/content/request-shape.js`) including the `BEL-388` hardened `parseAudioSse` guard. Audio integrity was verified with container magic-byte sniffing (`extension/learn/tts.js:sniffAudioType`), `ffprobe` decode duration, and `ffmpeg` `volumedetect` + `silencedetect=noise=-45dB:d=0.4`. Objective intelligibility was measured on a stratified 12-item subset per engine via independent cross-vendor ASR (`openai/gpt-4o-mini-transcribe` on OpenRouter; vendor overlap noted for `openai/gpt-audio-mini`), scored with `eval/baselines/asr/score.js`, `codeswitch-score.js`, and `docs/qa/checks/entity-check.js`.

| Engine / Channel | Tier | Ok / Att | TTFA P50 / P90 | RTF P50 | BAN-23 Fail (3s / Def / Sil / Trunc) | EN WER | ZH CER | MIX MER | JA CER | FR WER | Num/Ent Pres. | $/10k ch |
|---|---|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|
| **macOS `AVSpeechSynthesizer`** | On-Device (`$0`) | **24/24** | **412 / 517 ms** | 0.057 | **0.0%** (`0 / 0 / 0 / 0`) | **0.0%** | 11.45% | 7.96% | **0.0%** | **0.0%** | 89.3% | **$0.000** |
| **Piper VITS (`sherpa-onnx` local)** | On-Device (`$0`) | **19/19** *(en/zh)* | **371 / 537 ms** | **0.055** | **0.0%** (`0 / 0 / 0 / 0`) | **0.0%** | 24.43% | 38.05% | — | — | 42.9% | **$0.000** |
| **DashScope CN `qwen3-tts-flash`** | Cloud CN BYOK | **24/24** | 1821 / 2757 ms | 0.268 | **8.3%** (`2 >3s / 0 def`) | **0.0%** | 12.21% | **3.54%** | **0.0%** | **0.0%** | 89.3% | **$0.014** |
| **QwenCloud Global `qwen3-tts-flash`** | Cloud Global BYOK | **13/24** | 2136 / 2763 ms | 0.245 | **45.8%** (`0 >3s / 11 HTTP 400`) | **0.0%** | 21.43% | 6.67% | — | **0.0%** | 87.5% | $0.014 |
| **OpenRouter `deepgram/aura-2`** | Cloud Global BYOK | **24/24** | **518 / 968 ms** | 0.413 | **0.0%** (`0 / 0 / 0 / 0`) | **0.0%** | **80.92%** | **54.87%** | **0.0%** | **0.0%** | 71.4% | $0.300 |
| **OpenRouter `openai/gpt-audio-mini`** | Cloud Global BYOK | **20/24** | 711 / 1027 ms | 0.209 | **16.7%** (`4 guard-rejected`) | 18.18% | **0.76%** | **3.54%** | **0.0%** | **0.0%** | **96.4%** | $0.109 |

### Honest Local & Unavailable Probes
- **Shipped App Offline Kokoro (`kokoro-zh-en.zip`)**: `status: "not-installed-locally"` (`146,767,700 B` / `139.97 MiB`, SHA-256 `5bab4f62…`, `zh`+`en`, from `app/device-models.config.js`). Not pre-installed on this Mac; never fabricated. Local neural reference uses the cached legacy Piper EN/ZH ONNX packs (`67.4 MiB` each, `sherpa-onnx 1.13.8`, model cold-load `441 ms` EN / `681 ms` ZH).
- **OpenAI Direct (`gpt-4o-mini-tts`)**: `probedUnavailable` — both `key_tts_openai_speech` and `key_chat_openai` returned **HTTP 401** (`"The OpenAI account associated with this API key has been deactivated"`). `$0.00` spent.

---

## 2. Four Real Production & Upstream Findings Uncovered

1. **CRITICAL — QwenCloud Global (`maas.qwencloudapi.com` `qwen3-tts-flash`) Intermittent HTTP 400 Voice Rejection (`11/24` = `45.8%` failure)**:
   - Valid voices (`Jennifer`, `Cherry`, `Ono Anna`, `Sohee`) returned `HTTP 400 InvalidParameter: Invalid voice specified, the requested voice does not exist or is not licensed for use` on `11/24` requests while succeeding (`HTTP 200`, valid 24 kHz WAV) on adjacent calls with the **exact same voice** (e.g., `tts-sc-en-01` `Jennifer` 400 → `tts-sc-en-02` `Jennifer` 200; `tts-sc-zh-01` `Cherry` 200 → `tts-sc-zh-02` `Cherry` 400).
   - Meanwhile, China Direct `dashscope.aliyuncs.com` (`qwen3-tts-flash`) succeeded **`24/24` (`100%`)** on the exact same voices and corpus.
   - **Product impact**: Both Global BYOK `qwencloud_tts` and hosted `grant_speech` rely on `qwen3-tts-flash` via QwenCloud; needs upstream retry/failover investigation in a follow-up ticket.

2. **LIVE GUARD ESCAPE — `openai/gpt-audio-mini` (`openrouter_audio`) Hallucinated on `5/24` Items; `1/5` Escaped `BEL-388` `parseAudioSse`**:
   - Even with the tightened `BEL-388` system prompt, `gpt-audio-mini` answered conversationally on **3/4 explicit anti-hallucination traps** (`tts-tr-chat-en-01` `3.95×`, `tts-tr-chat-zh-01` `4.00×`, `tts-tr-chat-mix-01` `3.60×`) AND **2/6 ordinary conversational questions** (`tts-sc-ko-01` `3.67×`, `tts-sc-en-01` `0.70×`).
   - Production `BEL-388` `parseAudioSse` blocked **4/5 (`80%` catch rate, `0` false rejects)** with `spoken_mismatch`, preventing hallucinated audio from playing.
   - **Real escape (`tts-sc-en-01`)**: Input `"Excuse me, could you tell me which platform the express train leaves from?"` → model replied `"Of course! The express train leaves from Platform 3."` (`0.70×` length). Because `"the express train leaves from"` cleared the bigram floor and `gotLetters.length <= wantLetters.length + 4`, the preamble guard did not fire. This single escape raised `gpt-audio-mini`'s EN WER from `0.0%` to `18.18%`.

3. **CONTAINER & STREAMING WAV FINDINGS (`openrouter_speech` & `qwen3-tts-flash`)**:
   - **Deepgram Aura-2 (`openrouter_speech`)**: With `response_format: "mp3"` (production `LearnTTS` default), `24/24` returned valid `audio/mpeg` (`0%` BAN-23 fail, `0.0%` EN/JA/FR error), while quantifying the Chinese voice gap at **`80.92%` ZH CER** and **`54.87%` MIX MER**. A dedicated 1-call probe omitting `response_format` returned `HTTP 200`, `Content-Type: audio/pcm`, `211,200` bytes of **headerless raw PCM16** (`sniffedType: null`, not RIFF/WAV) — confirming `LearnTTS`'s explicit `response_format: 'mp3'` is load-bearing.
   - **DashScope / QwenCloud `qwen3-tts-flash` WAV Header Sentinel**: Generated OSS WAV files carry streaming sentinel chunk sizes (`RIFF=0x7FFFFFBF`, `data=0x7FFFFF9B`). WebKit/browsers and `ffprobe` play them cleanly, but strict WAV parsers (`openai/gpt-4o-mini-transcribe`) reject them with `HTTP 400` unless re-muxed.

4. **UNIVERSAL SCIENTIFIC NOTATION & CODE-SWITCHING FINDINGS**:
   - **Unicode negative exponent (`10⁻¹²`) in Chinese (`tts-tr-num-zh-01`)**: **0/6 engines** pronounced `"10⁻¹²"` accurately in Chinese — Apple `Tingting` read `"十平方"` (`10²`), DashScope `Cherry` garbled `"十亿的冰度"`, QwenCloud `Cherry` garbled `"实时病号的精度"`, `gpt-audio-mini` dropped the minus sign (`"10到12"`), and Piper dropped it entirely. `Cherry` also pronounced the hyphen in `"CPI-U"` as Chinese minus (`"CPI减优"`).
   - **Monolingual Piper vs. Bilingual Code-Switching**: Local Piper EN achieved **`0.0%` EN WER** (including `$29.99`, `$19.99`, `2026`, `33.3%`, `99.95%`), but monolingual `zh_CN-huayan-medium` collapsed on ZH+EN technical sentences (**`38.05%` MIX MER**, `0%` entity recall on `CoreML`/`Safari`/`Service Worker`), empirically validating BelliedMonkey's App migration from Piper to multilingual Kokoro (`kokoro-zh-en`).
   - **BAN-23 3.0s TTFA Guard**: All on-device engines (`371–412 ms` P50) and streaming cloud endpoints (`518–711 ms` P50) stayed well under `3000 ms` (`0%` TTFA breaches). DashScope CN `qwen3-tts-flash`'s 2-step HTTP+OSS fetch crossed `3000 ms` on `2/24` long prose sentences (`3,187 ms`, `3,253 ms`; `8.3%` BAN-23 TTFA>3s, `0%` audio defects).

---

## 3. Reproducibility & Blind Human MOS Kit

- **Dry-run (`$0`)**: `npm run bench:tts:v2 -- --dry-run`
- **On-device offline only (`$0`)**: `npm run bench:tts:v2 -- --offline`
- **Full BYOK + on-device run**: `npm run bench:tts:v2 -- --run --cap=0.15 --mos-kit-dir=/tmp/bm-m4-mos-kit`
- **Import completed human blind MOS JSON**: `npm run bench:tts:v2 -- --import-mos=bm-m4-tts-mos-ratings.json`
- **Validate ledger & hygiene**: `npm run bench:validate`
- **Dedicated unit & invariant suite**: `node test/bm-bench-tts-v2.test.js`

---

## 4. Honest Limitations

1. **`mosHumanReview = 0`**: Round-Trip ASR WER/CER/MER and acoustic silence/truncation checks measure intelligibility and structural reliability, NOT human perceptual naturalness/prosody. The blind kit (`44` loudness-normalized `-16 LUFS` MP3 clips + `36` A/B pairs) is ready for human listening.
2. **Single-region broadband wall clock**: Cloud TTFA reflects macOS residential broadband on 2026-12-16; cellular or distant regions will differ.
3. **Same-vendor ASR overlap**: `openai/gpt-4o-mini-transcribe` is cross-vendor for Apple, Piper, Qwen3-TTS, and Deepgram, but shares vendor family with `openai/gpt-audio-mini`.
4. **Shipped Kokoro not installed locally**: Recorded honestly in `notInstalledLocally` with exact `app/device-models.config.js` pack metadata; legacy local Piper EN/ZH ONNX packs provide the measured `sherpa-onnx` reference.
