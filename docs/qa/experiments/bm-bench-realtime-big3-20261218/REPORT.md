# BM-Bench Realtime Voice Big-3 Head-to-Head (`BEL-418` / `BEL-421` / `BEL-422`)

> **Governance & Disclosure (Strictly Enforced)**:
> - **Provenance**: `self-measured` (2026-12-18) on a single shared frozen 91-clip 16 kHz PCM16 WAV corpus (`CC-BY-4.0 google/fleurs`, `CC-BY-SA-4.0 CAiRE/ASCEND`, `CC0-1.0` deterministic TTS).
> - **Spend Ledger**: **`$5.9207` actual** (**`$6.3145` conservative** `<= $8.00` approved cap; **`$0.00` product free credit spent**): `BEL-418` Soniox `$0.2321 / $1.00`, `BEL-421` Gemini Live `$3.3806` (conservative `$3.7744 / $4.00`), `BEL-422` OpenAI Realtime `$2.3080 / $3.00`.
> - **Review Status**: **`semanticHumanReview = 0`**, **`qualityPass = false`**, **`compositeScore = null`**. In addition to calibrated dual OpenRouter LLM judges (`openai/gpt-4.1-mini` + `qwen/qwen3-235b-a22b-2507`, `unified-v1`), an **isolated read-only AI blind auditor** (zero visibility into vendor identities, per-item shuffled `System A..F`) scored **36 stratified items (191 candidate outputs)**, achieving **`89.0%` exact agreement (`154/173`, Cohen's `κ = 0.779`, defect recall `87.7%`, precision `88.8%`)**. This isolated AI blind audit is explicitly disclosed and never counted as human semantic review.
> - **Machine-Readable Public Ledger**: [`bench/results/models/realtime-big3-v1.json`](../../../../bench/results/models/realtime-big3-v1.json)
> - **Audit Self-Correction (`2026-12-19`, `SUP-13` — raw scores preserved)**: Re-auditing the raw `BEL-421` runner and output timestamps uncovered 4 harness/aggregation biases against `gemini-4-live-translate`: (1) `alignSimultaneousSegment` fixed window `[start+0.8s, nextStart+1.2s]` clipped `seg33`'s `"economic output."` (`415.80s`) and pulled prior `"a ball."` (`549.80s`) into `seg45`, depressing 10m `zh→en` from **`4/8 (50%)` to `2/8` raw**; (2) `BLIND-33/34` fed single-sentence slices (`105`/`147` chars) to `gemini-4-live-translate` vs `420`-char streams to OpenAI, causing false `truncation_barge_in` tags despite `2nd/1st=0.992` and zero barge-in (unlike `gemini-live-1`, whose barge-in collapse is real); (3) `2.8s` trailing silence clipped 2 short tails (`adv-q-zh-05`, `b1-ja-02`); (4) on Cantonese, `gemini-4-live-translate` mis-LID'd `yue-hk-01` as Vietnamese and `yue-hk-02` as **Thai** (not Vietnamese). Even with all 4 biases removed (`~55–57.5%` short, `4/8` 10m), real code-switching/entity/Cantonese failures, `$2.205/hr` linear cost, one-way `targetLanguageCode` mismatch with two-way Listen (`UX-26`), and CN unreachability keep `gemini-4-live-translate` **`rejected`**.

---

## 1. Seven Measured Findings That Break Vendor Benchmarks

1. **Dedicated Simultaneous S2S Models Lost to General Models & On-Device Cascade**:
   - OpenAI **`gpt-realtime-translate`** (`$2.04/hr`) ranked **last** at **30.0% (18/60)** strict dual-judge pass (**28.1%** on 32-item isolated blind AI review, `2.63/5`), with **3 silent empty drops**, **0.0% (0/10)** on code-switching, **12.5%** on 5–10 dB noise, and **10%** on real Hong Kong Cantonese.
   - Google **`gemini-4-live-translate`** (`$2.205/hr`) scored **50.0% (20/40)** on the gap-fill slice (**45.8%** isolated blind AI review, `3.25/5`; `2` short tails clipped by `2.8s` trailing silence — see self-correction above), **10%** on Cantonese (2/5 silent drops on `yue→zh`), and **4/8** alignment-corrected (**2/8** raw) on 10-min `zh→en` — reinforcing our `BEL-340` `rejected` verdict.
2. **`gemini-live-1` Won Short Clips (81.7% / 90.6% Blind) — Then Collapsed on Continuous Lectures (`0/8`, `$5.41–$7.48/hr`)**:
   - On single-utterance short clips, **`gemini-live-1`** was unmatched: **81.7% (49/60)** dual-judge pass, **90.6% (29/32, `4.53/5`)** isolated blind AI review, **70% (7/10)** on real Hong Kong Cantonese (the ONLY cloud model that actually understood Cantonese), and **0/6** adversarial chat drift.
   - On continuous 10m `zh→en` and 15.3m `en→zh` streams (~1s sentence gaps), turn-based **barge-in** chopped off the tail of every previous translation (`2nd/1st` output ratio dropped to **0.596**, sampled dual-judge **0/8** on both 10m and 15m; **6 of 7 (85.7%)** total blind-audit defects were independently tagged `truncation_barge_in`).
   - Worse, real 15m implicit cache hit rate was only **67.3%** (not 95%), with **4 zero-cache-hit spikes (`$0.066–$0.072` per single 8s turn)** at 24.8K–27.0K tokens, pushing real 15m spend to **`$5.41/hr`** and minutes 10–15 marginal spend to **`$7.48/hr`** (`134×` BelliedMonkey's cascade). Plus `responseModalities: ["TEXT"]` was hard-rejected with **WS `1007`**, and stopping audio triggered a silent **WS `1008`** disconnect at **120.36s** (`goAwayFired: false`; `sessionResumption` recovered in `1,436ms`).
3. **`gpt-realtime-2.1-mini` S2T (`output_modalities: ["text"]`) Was the Cloud Sleeper Winner — With a Hidden `inAudio` Billing Trap**:
   - Using `turn_detection.interrupt_response: false` + GA batch truncation avoided barge-in chopping completely: **63.3% (38/60)** Core 60 (**72.0%** excl. Cantonese; **65.6%** blind AI review, `3.84/5`), **14/14 (100%)** Taiwan `zh-TW` vocabulary hits with 0 Simplified leaks, **0/6** chat drift, `403ms` post-VAD TTFT, **95.6–95.8%** Prefix Cache hit on 10m streams (`83.3%` EN / `50.0%` ZH sampled pass), and **`$0.45/hr`** on short clips.
   - **Caught GA truncation trap**: `token_limits.post_instructions: 3000` fired **`0` truncations** across 10 minutes (68 turns) because `inText` peaked at `2,901` while **`inAudio` accumulated to `4,710`**, lifting real 10m S2T cost from `$0.45/hr` to **`$0.80/hr`** (and S2S to **`$2.13/hr`**). Isolated blind review also surfaced 2 inter-sentence silence hallucinations (`「嘘——保持安静」` / `「音频输入」`) on 10m EN.
   - Same model in S2S audio mode (`42.3%` / `33.3%` blind, `$1.73–$2.13/hr`) scored significantly worse than text S2T (`53.8%` on matched 26 clips).
4. **`gpt-realtime-translate` Emits All-Zero Silent PCM From `556 ms` (TTFA Mirage)**:
   - Server starts streaming silent zero-PCM packets at **`556 ms` p50** long before any translation exists; gating by RMS > `-45 dBFS` reveals true voiced TTFA is **`3,044 ms` p50 (`p90 4,956 ms`)** — **5.5× slower** than naive delta timing.
5. **Soniox `stt-rt-v6` Led Cloud Streaming Pure STT & 15m Stability (`$0.12–$0.18/hr`), But Hit 3 Hard Pitfalls**:
   - M3 68-clip pure STT (`$0.12/hr`): **6.75%** micro-avg error (`2.46%` EN WER, `2.08%` ZH CER, **100%** 8-lang LID, **5.14%** at SNR 5 dB, `0` disconnects & `0.00%` drift across 10m and 15.3m, flicker rate `0.000–0.006`).
   - S2T (`$0.18/hr`): **62.0%** Core 50 (excl. Cantonese), `0/6` chat drift, `48ms` ASR-final→MT delta — **but** Hong Kong Cantonese **0/10** (`yue→zh` 5/5 returned `translation_status: "none"`), `zh-TW` **400 rejected** (`100%` SC leak on `zh`), 15m 2-min chunk streaming NMT **0/3** (zero-lookahead polysemy errors like `cuts → 剪辑`), and **21.4s `408` idle timeout** without keepalive vs **100% wall-clock billing** when sending 5s keepalives.
6. **Three Vendors Mis-LID'd Real Hong Kong Cantonese (`yue`) as Vietnamese or Thai**:
   - Soniox and `gpt-realtime-translate` both mis-LID'd `yue-hk-02` as Vietnamese (`vi`), while `gemini-4-live-translate` mis-LID'd `yue-hk-01` as Vietnamese and `yue-hk-02` as Thai (`th`), producing Southeast Asian or nonsense hallucinations. Only `gemini-live-1` translated Cantonese cleanly (**7/10 = 70%**).
7. **BelliedMonkey's On-Device Cascade (`$0.011–$0.087/hr`) Moat Is Reinforced**:
   - **3× to 134× cheaper**, **0 bytes of audio leave the device**, **`$0` silence cost**, **unlimited session length**, **Global + China parity**, zero barge-in tail-chopping, full `zh-TW` & terminology control, and on Apple Silicon local `Qwen3-ASR-0.6B MLX` (`$0/hr`) already matches Soniox on clean EN (`2.46%`) and beats it on clean ZH (`0.52%` vs `2.08%`).

---

## 2. Apples-to-Apples Quality, Blind Audit & Cost Summary

| System / Model | Surface | Core 60 (Dual Judge) | Core 50 (Excl. `yue`) | Gap 40 (w/ G4-Tr) | S2S 26 (w/ 2.1m-S2S) | Isolated AI Blind Review (Short / Mean 1-5) | 10m/15m Survival & Quality | Real USD/hr | Ruling |
|---|---|---:|---:|---:|---:|---:|---|---:|---|
| **BelliedMonkey Cascade** | Both (On-Device ASR+TTS) | *R1/R2 shipped* | *R2 post-408: 85%* | — | — | — | Unlimited · 0 barge-in | **`$0.011–$0.087`** | `shipped-default` |
| **Google `gemini-live-1`** | S2S (`TEXT` 1007) | **81.7%** (49/60) | **84.0%** (42/50) | **85.0%** (34/40) | **88.5%** (23/26) | **90.6%** (29/32 · `4.53`) | **Barge-in crash (0/8)** | `$3.95–$5.41` (marg `$7.48`) | `rejected` |
| **OpenAI `2.1-mini` S2T** | Subtitles (Text) | **63.3%** (38/60) | **72.0%** (36/50) | 60.0% (24/40) | 53.8% (14/26) | **65.6%** (21/32 · `3.84`) | 10m 100% (EN 83%) | `$0.45` (short) / `$0.80` (10m) | `parked` |
| **Soniox `stt-rt-v6`** | Subtitles (Text) | 51.7% (31/60) | 62.0% (31/50) | 52.5% (21/40) | 50.0% (13/26) | 46.9% (15/32 · `3.31`) | 15.3m STT 0 drift (NMT 0/3) | **`$0.12`** (STT) / **`$0.18`** (S2T) | `parked` |
| **Google `gemini-4-live-tr`** | Listen (Ded. S2S) | *BEL-340 rejected* | — | 50.0% (20/40) | — | 45.8% (11/24 · `3.25`) | 10m linear (4/8 corr. · 2/8 raw) | `$2.205` | `rejected` |
| **OpenAI `2.1-mini` S2S** | Listen (Gen. S2S) | — | — | — | 42.3% (11/26) | 33.3% (7/21 · `3.14`) | 10m 100% (EN 67%) | `$1.73` (short) / `$2.13` (10m) | `parked` |
| **OpenAI `gpt-rt-translate`** | Listen (Ded. S2S) | 30.0% (18/60) | 34.0% (17/50) | 30.0% (12/40) | 30.8% (8/26) | 28.1% (9/32 · `2.63`) | 10m 100% (67%) | `$2.04` | `rejected` |

---

## 3. Architectural Decisions Archived in `models/`

- [`models/gemini-live-1.md`](../../../../models/gemini-live-1.md) → **`rejected`**
- [`models/gemini-4-live-translate.md`](../../../../models/gemini-4-live-translate.md) → **`rejected`** (reinforced)
- [`models/openai-gpt-realtime-translate.md`](../../../../models/openai-gpt-realtime-translate.md) → **`rejected`**
- [`models/soniox-stt-rt-v6.md`](../../../../models/soniox-stt-rt-v6.md) → **`parked`** (observe pure-STT `$0.12/hr` + existing BYOK LLM hybrid only for future Global BYOK; requires domain-design review + `audioLeavesDevice` privacy disclosure)
- [`models/openai-gpt-realtime-2.1-mini.md`](../../../../models/openai-gpt-realtime-2.1-mini.md) → **`parked`** (observe S2T text mode only with tighter truncation/2m silence reconnect; S2S not recommended)
