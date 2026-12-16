# BEL-388 Before-vs-After Live Verification Report (TTS Production Fixes + Entity Check)

- **Date**: 2026-12-16
- **Linear**: `BEL-388` (follow-up from BM-Bench Phase 2 live probes)
- **Provenance**: `self-measured` (real BYOK endpoints; `$0.00` free credit / `bmg_` relay)
- **Total BYOK spend**: **`$0.0086`** (`$0.0014` DashScope CN list-rate estimate for 128 billed chars + `$0.0072` OpenRouter exact reported `usage.cost` across 12 calls; cap `$0.15`)
- **Human semantic audio review (`semanticHumanReview`)**: `0` (verified HTTP status, RIFF/WAVE PCM headers, sample rate, byte size, duration, transcript guards, and deterministic unit tests; MOS blind listening remains queued under `BM-Model M4`)

---

## 1. China Default TTS `dashscope qwen-tts` HTTP 404 → `qwen3-tts-flash`

### Root Cause
`build/tts.config.js` shipped `qwen_tts.defaultModel = 'qwen-tts'` for the China flavor (`https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation`). Live probing on 2026-12-16 confirmed DashScope retired `qwen-tts` on that endpoint, breaking China BYOK default TTS out of the box.

### Before vs. After (Live `dashscope.aliyuncs.com`, 2026-12-16)

| Case | Model | Voice | HTTP | API ms | Download ms (HTTPS) | Output / Error | Verdict |
|---|---|---|---:|---:|---:|---|---|
| **Before** (`qwen-tts`, ZH 13 chars) | `qwen-tts` | `Cherry` | **404** | 232 | — | `InvalidParameter`: `Model not exist.` | Broken (`unreachable`) |
| **After** (`qwen3-tts-flash`, ZH 13 chars, 24 billed chars) | `qwen3-tts-flash` | `Cherry` | **200** | 678 | 795 (`1473 ms` total) | Valid `RIFF/WAVE` 24kHz mono 16-bit PCM (`119,084 B`, `2.48s`) | Pass (`reachable`) |
| **After** (`qwen3-tts-flash`, EN 43 chars, 43 billed chars) | `qwen3-tts-flash` | `Jennifer` | **200** | 812 | 207 (`1019 ms` total) | Valid `RIFF/WAVE` 24kHz mono 16-bit PCM (`138,284 B`, `2.88s`) | Pass (`reachable`) |
| **Negative control** (invalid voice) | `qwen3-tts-flash` | `__invalid_voice_probe__` | **400** | 540 | — | `InvalidParameter`: `Invalid voice specified…` | Expected reject |

### Live Voice Compatibility Matrix (`dashscope.aliyuncs.com` `qwen3-tts-flash`)
All 13 configured voices were individually verified HTTP 200 with a downloadable `output.audio.url`:
- **Legacy 4 preserved** (zero migration break): `Cherry` (678ms), `Serena` (455ms), `Ethan` (527ms), `Chelsie` (517ms)
- **Multilingual 9 added** (enables `LearnTTS.resolveVoice` language-matched selection on China BYOK): `Jennifer` (812ms, en), `Ono Anna` (1164ms, ja), `Sohee` (456ms, ko), `Emilien` (538ms, fr), `Lenn` (357ms, de), `Sonrisa` (392ms, es), `Dolce` (451ms, it), `Alek` (300ms, ru), `Andre` (315ms, pt)

### Shipped Changes
- `build/tts.config.js`: `qwen_tts.defaultModel` → `'qwen3-tts-flash'`; `qwen_tts.voices` → 13 live-verified voices.
- `build/perf-ledger.config.js`: `qwen-tts` marked `verdict: 'unreachable'` with exact 404 quote (preserving 2026-08-30 history in `why`); `qwen3-tts-flash` added as `verdict: 'reachable'` with measured ms, WAV specs, and cost.
- `build/recommend.config.js` & `docs/model-recommendations.md`: `qianwen/speech/default` → `'qwen3-tts-flash'`.
- `MT_ALLOW_PLACEHOLDER_BACKEND=1 node build.js --flavor china`: China compliance gate passed with `dist-china/content/tts.gen.js` emitting `qwen3-tts-flash`.

---

## 2. `parseAudioSse` Guard Against `openai/gpt-audio-mini` Chat-Reply Hallucinations

### Root Cause
`extension/content/request-shape.js:parseAudioSse` previously checked only a lower length bound (`got.length < want.length * 0.4`). When `openai/gpt-audio-mini` answered a prompt conversationally (`1.53×–4.86×`), prepended chatbot filler (`"好的，我明白了。..."`, `"Sure! Here is..."`), or returned a same-length (`1.00×`) unrelated assistant reply, `parseAudioSse` silently accepted and played the hallucinated audio.

### Shipped Changes
1. **Hardened `parseAudioSse` (`extension/content/request-shape.js`)**:
   - **Upper length bound**: `got.length > Math.max(want.length * 1.6 + 16, 22) + numGroups * 22`, counting numeric/superscript groups so legitimate spoken-number expansions (`"2026"` → `"two thousand twenty-six"`, `"$19.99"`, `"10⁻¹²"`) never false-fail.
   - **Character bigram overlap (multiset recall + digit-adjusted precision)**: catches conversational replies and `1.00×–2.03×` off-topic answers across EN/ZH/mixed scripts (`recall < 0.45 || effPrec < 0.55` for `wantLetters.length >= 10`; `0.35 / 0.35` for `6..9` non-numeric chars).
   - **Leading preamble / trailing postscript guard**: catches chatbot wrappers prepended or appended onto a verbatim echo (`"好的，我明白了：..."`, `"Sure! Here is..."`, `"... Let me know if you need anything else!"`) while leaving generous slack (`24` chars) when input starts/ends with numbers or currency symbols.
2. **Tightened `speech-audio-chat` system prompt (`extension/content/request-shape.js`)**: explicitly forbids answering questions, acknowledging/confirming (`"Sure"`, `"Okay"`, `"Got it"`, or any acknowledgement in any language — kept ASCII-only to satisfy `test/no-hardcoded-copy.test.js`), paraphrasing, or dropping languages in mixed-language text (keeping bare `{ role: 'user', content: say }` after A/B live testing proved `<tts>` tag framing did not eliminate RLHF replies).

### Before vs. After (Live OpenRouter `openai/gpt-audio-mini`, 2026-12-16)

| Live Probe Case | Input → Model Transcript (excerpt) | Len Ratio | Old `parseAudioSse` | New `parseAudioSse` | Cost (USD) |
|---|---|---:|---|---|---:|
| Baseline `zh-declarative` (old prompt) | `"今天下午三点…请大家准时参加。"` → `"好的，我明白了。今天下午三点…"` | `1.22×` | **PASS (bug)** | **REJECT (`spoken_mismatch`)** | `$0.000478` |
| Live `<tts>` probe `mixed-zh-en` | `"今天的会议在 Tokyo 举行，请准时参加。"` → `"好的，我明白了，感谢提醒，我会确保准时参加。"` | `1.00×` | **PASS (bug)** | **REJECT (`spoken_mismatch`)** | `$0.000364` |
| Live `en-question` | `"Why did the server return 404? Can you explain?"` → `"A 404 error means the server couldn't find…"` | `4.86×` | **PASS (bug)** | **REJECT (`spoken_mismatch`)** | `$0.000850` |
| Post-fix `chat-trap-mixed` | `"请问今天的天气怎么样？Can you explain how 404 errors work?"` → `"好的，我明白了。404错误通常是在网页请求…"` | `2.79×` | **PASS (bug)** | **REJECT (`spoken_mismatch`)** | `$0.001510` |
| Post-fix `chat-trap-zh` (new prompt) | `"今天下午三点在会议室讨论新版本的发布计划，请大家准时参加。"` → exact verbatim | `1.00×` | PASS | **PASS** (`304,844 B` WAV) | `$0.000439` |
| Post-fix `verbatim-en` | `"The quick brown fox jumps over the lazy dog."` → exact verbatim | `1.00×` | PASS | **PASS** (`184,844 B` WAV) | `$0.000284` |
| Post-fix `verbatim-zh-sci` | `"爱因斯坦在1915年发表了一系列关于广义相对论的论文，实验精度达到10⁻¹²。"` → exact verbatim | `1.00×` | PASS | **PASS** (`427,244 B` WAV) | `$0.000596` |

---

## 3. `docs/qa/checks/entity-check.js` Spoken Negative-Exponent Prose

### Root Cause
`extractNumbers` matched only symbolic `10^-12` / `10⁻¹²` / `10−12`, causing false number-missing failures when English or Chinese translations wrote spoken/prose negative exponents such as `"10 to the power of negative 12"`, `"10 to the minus 12"`, `"10 to the -12 power"`, or `"10的负12次方"`.

### Before vs. After (Deterministic Unit Verification)

| Source (`10⁻¹²`) → Translation | Before `entity-check.js` | After `entity-check.js` |
|---|---|---|
| `"…to a precision of 10 to the power of negative 12."` | `fail` (`missing: ['10^-12']`) | **`ok`** |
| `"…to a precision of 10 to the minus 12."` | `fail` (`missing: ['10^-12']`) | **`ok`** |
| `"…to a precision of 10 to the -12 power."` | `fail` (`missing: ['10^-12']`) | **`ok`** |
| `"…to a precision of 10^-12."` / `"10^{-12}"` | `ok` / `fail` | **`ok`** |
| `"实验已将该精度验证至 10的负12次方。"` / `"十的负十二次方"` | `fail` (`missing: ['10^-12']`) | **`ok`** |
| Negative case: `"…10 to the 12th power."` (missing sign) | `fail` | **`fail`** (`missing: ['10^-12']`) |
| Negative case: `"…10 to the power of negative 11."` (wrong exp) | `fail` | **`fail`** (`missing: ['10^-12']`) |
| Negative case: `"from 10 to -12 degrees"` (non-exponent range) | `['10', '12']` | **`['10', '12']`** (no false `10^-12`) |
