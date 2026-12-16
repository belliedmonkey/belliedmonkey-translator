# BEL-386: Live Before-vs-After Verification of 4 Provider Parameter, Catalog & Budget Bugs Caught by BM-Bench M2

- **Date**: 2026-12-16 (Linear `BEL-386`, follow-up to `BEL-381` / `BEL-383`)
- **Provenance**: `self-measured` · **Track**: `Track-P` (`public-open`, CC BY-SA 4.0 + CC BY 4.0)
- **Dataset**: [`eval/bench/datasets/model-mt-public-v1.json`](../../../../eval/bench/datasets/model-mt-public-v1.json) (`36` frozen items, `itemsSha256: 163ef9259da4c7f4…`) + standard `/perf-tune` 870-char Wikipedia paragraph (`scripts/perf-probe.js`)
- **Total Live Verification Spend**: **`$0.1019` USD BYOK** recorded across `198` live POST calls + `3` free `/models` catalog GETs (`$0.0515` Phase 1 diagnostic/A-B + `$0.0504` Phase 2 before-vs-after sweeps; plus 1 aborted pre-fix probe call `~$0.0004`, total `< $0.11` vs `$0.40` cap; **`$0.00` free-credit spend**).
- **Human Audit Anchor**: `semanticHumanReview = 0` (deterministic HTTP status, `finish_reason`, `reasoning_tokens`, `parseListenReply`, `parseSegReply`, `entity-check.js`, and manual inspection of `zh-TW` / `William I` outputs).

---

## 0. Executive Summary (Before vs. After)

| # | Bug Caught by BM-Bench M2 | Root Cause | Shipped Fix | Measured Before | Measured After |
|---|---|---|---|---|---|
| 1 | **`google/gemini-3.1-flash-lite`** unintentional thinking on `openrouter.ai` | `openrouter-thinking` used overly broad prefix `'google/gemini'`, sending `reasoning:{effort:'low'}` to a model whose OpenRouter default is `default_effort:'minimal'` (`think=0`), escalating thinking ON | Narrow `openrouter-thinking` prefix `'google/gemini'` → `'google/gemini-3.7'` in `build/model-params.config.js`; record `verdict:'rejected'` in `build/perf-ledger.config.js` | **870-char**: `201–204` think tok (`$0.000698/call`)<br>**24 `P_PAGE+P_SEG`**: `5,535` think tok, `P50 1,529 ms`, **`$0.0248/10k`** (`P_PAGE` `$0.00996`) | **870-char**: **`0`** think tok (`$0.000400/call`, `-42.7%`)<br>**24 `P_PAGE+P_SEG`**: **`0`** think tok (`-100%`), `P50 1,036 ms` (`-32.2%`), **`$0.0109/10k`** (`-56.0%` / `2.27×` cheaper; `P_PAGE` `$0.00376`, `-62.3%`, identical `entity-check`) |
| 2 | **`moonshot-kimi-k2.6`** (and `kimi-k3`) HTTP 400 on `api.moonshot.ai` | `kimi` row in `build/model-params.config.js` had `temperature: true` (`0.3`); Moonshot now rejects `temperature != 0.6` on K2/K3 | Add prefix row `kimi-fixed-temp` (`models:['kimi-k2','kimi-k3']`, `temperature: false`, preserving `thinking:{type:'disabled'}`) with exact 400 quote; keep host-pass `kimi` `temperature: true` for `moonshot-v1-8k` | `kimi-k2.6`: **HTTP 400** (`"invalid temperature: only 0.6 is allowed for this model"`)<br>`kimi-k3`: **HTTP 400** (same exact error) | `kimi-k2.6`: **HTTP 200** (`5,184/4,963 ms`, `think=1` vs `33,605 ms / 1,407` without `thinking:disabled`, **`6.6×` faster**); **4/4** across `P_PAGE`/`P_CORRECT`/`P_SEG`, `0` entity fails<br>`kimi-k3`: **HTTP 200** (`1,871 ms`, `think=0`) |
| 3 | **`dashscope-qwen-mt-turbo`** HTTP 404 on `dashscope.aliyuncs.com` | Model removed from DashScope live catalog (`GET /compatible-mode/v1/models`: 197 models, `qwen-mt-turbo` absent) | Mark `qwen-mt-turbo` `unreachable` in `perf-ledger`; switch `qwen_mt.defaultModel` (`providers.config.js`) and `qianwen/chat/fast` (`recommend.config.js`) to live-verified **`qwen-mt-flash`** | `qwen-mt-turbo`: **HTTP 404** (`"Model not exist."`, `code: model_not_found`) | **`qwen-mt-flash`**: **HTTP 200** (`6/6 P_PAGE`, `P50 1,124 ms`; 870-char `1,037/1,066 ms`, `think=0`, safe with `enable_thinking:false`, `1/6` entity fail, `William I` faithful, `zh-TW` accurate `"軟體本地化需要仔細留意繁體中文術語。"`) |
| 4 | **`openai/gpt-5-mini`** `512`-token Live Interpret budget starvation | Under `reasoning:{effort:'low'}`, `gpt-5-mini` spends `256–960` thinking tokens on short spoken sentences. Production `src/app/listen-model.js:segCall` (`P_SEG_PROMPT`) sent `budget: 512`, and M2 runner sent `512` on `P_CORRECT` | Raise production `segCall` budget in `src/app/listen-model.js` `512 → 1536` (`passRow` already inherits `MAX_OUT_TRANSLATION = 2000`); align `eval/bench/runners/model-mt.js` to `P_CORRECT: 2000`, `P_SEG_PROMPT: 1536` | **`P_CORRECT@512`**: `15/36` (`41.7%`) starved in M2; `3/6` `finish=length` (`2/2` 0-char on `corr-en-02`) in A/B<br>**`P_SEG@512`** (prod `segCall`): **`2/6` (`33.3%`) starved** (`seg-zh-02` mid-JSON, `seg-zh-03` 0-char) | **`P_CORRECT@1536`**: **`12/12` `finish=stop`**, **`12/12` format OK (`100%`)**, peak `1,092` comp tok (`960` think)<br>**`P_SEG@1536`**: **`6/6` `finish=stop`**, **`6/6` valid JSON (`100%`)**<br>**Non-thinking controls** (`deepseek-v4-flash`, `qwen-plus`): **`+0` completion tokens (`$0.00` extra cost)** |

---

## 1. Bug 1 — `google/gemini-3.1-flash-lite` Unintentional Thinking Activation (`openrouter.ai`)

### Live OpenRouter Catalog Metadata (`GET /api/v1/models`, $0)
- `google/gemini-3.1-flash-lite`: `{"mandatory":false,"default_enabled":true,"supported_efforts":["high","medium","low","minimal","none"],"default_effort":"minimal"}` (pricing `$0.25/1M` input, `$1.50/1M` completion + internal reasoning).
- `google/gemini-3.7-flash`: `{"mandatory":true,"default_enabled":true,"supported_efforts":["high","medium","low"],"default_effort":"medium"}`.
- Other `flash-lite` models in live catalog (`google/gemini-3.5-flash-lite`, `google/gemini-3.1-flash-lite-preview`, `google/gemini-2.5-flash-lite`) also default to `minimal` or non-mandatory thinking — proving `'google/gemini'` was too broad as a thinking-effort prefix.

### `/perf-tune` A/B Probe on 870-Char Wikipedia Paragraph (`max_tokens: 2000`, `temperature: 0.3`, N=2)

| Variant | Run 1 | Run 2 | Avg Latency | Think Tok | Out Chars | OpenRouter Cost |
|---|---|---|---:|---:|---:|---:|
| **Baseline (no `reasoning`)** *(After fix)* | `1986 ms`, `think=0`, `comp=229`, `290` ch | `1826 ms`, `think=0`, `comp=221`, `281` ch | `1,906 ms` | **`0`** | `286` | **`$0.000400`** |
| `reasoning: { enabled: false }` | `1783 ms`, `think=0`, `comp=230`, `291` ch | `1728 ms`, `think=0`, `comp=231`, `291` ch | `1,756 ms` | `0` | `291` | `$0.000408` |
| `reasoning: { effort: 'low' }` *(Before fix)* | `2173 ms`, `think=201`, `comp=421`, `281` ch | `2197 ms`, `think=204`, `comp=426`, `283` ch | `2,185 ms` | **`203`** | `282` | `$0.000698` (`+74.5%`) |

### Safety Check on `google/gemini-3.7-flash` (`openrouter-thinking`'s true target)
- Baseline (no `reasoning`): `8,072 ms`, `think=782`, `comp=1,014`, `295` chars, `$0.003990`.
- `reasoning: { effort: 'low' }` *(kept via narrowed `'google/gemini-3.7'`)*: `3,151 ms`, `think=0`, `comp=233`, `299` chars, **`$0.001061`** (`3.8×` cheaper, `2.6×` faster).
- `reasoning: { enabled: false }`: **HTTP 400** (`"Reasoning is mandatory for this endpoint and cannot be disabled."`).

### `seg-zh-03` N=3 Probe (`P_SEG_PROMPT`, `max_tokens: 768`)
- Baseline (no `reasoning`): `1,063 / 1,048 / 990 ms`, `think = 0 / 0 / 0`, `3/3 segOk=true`, `$0.0001625 / $0.0001625 / $0.000137`.
- `reasoning: { enabled: false }`: `1,070 / 973 / 998 ms`, `think = 0 / 0 / 0`, `3/3 segOk=true`, `$0.0001625 / $0.000137 / $0.000137`.
- `reasoning: { effort: 'low' }` *(Before)*: `1,535 / 1,273 / 1,361 ms`, `think = 121 / 111 / 103`, `3/3 segOk=true`, `$0.0003185 / $0.0003035 / $0.0002915` (`2.0×` cost).

### Paired Before-vs-After on 6 `P_PAGE` + 6 `P_SEG_PROMPT` × N=2 (24 Calls Each)

| Metric | Before (`effort:'low'`) | After (no `reasoning`) | Delta |
|---|---:|---:|---:|
| Total thinking tokens (24 calls) | `5,535` (`P_PAGE` 4,151 + `P_SEG` 1,384) | **`0`** | **`-100%`** |
| All P50 latency | `1,529 ms` (`P_PAGE` 1,885 / `P_SEG` 1,383) | **`1,036 ms`** (`P_PAGE` 1,252 / `P_SEG` 1,031) | **`-32.2%`** (`1.48×` faster) |
| Total OpenRouter billed USD | `$0.014722` (`P_PAGE` `$0.009959` + `P_SEG` `$0.004763`) | **`$0.006499`** (`P_PAGE` `$0.003756` + `P_SEG` `$0.002744`) | **`-55.9%`** (`P_PAGE` `-62.3%`) |
| Effective cost per 10k source chars | `$0.0248` | **`$0.0109`** | **`-56.0%`** (`2.27×` cheaper) |
| `P_PAGE` format / `entity-check` fail | `12/12` fmt · `4/12` entity fail | `12/12` fmt · `4/12` entity fail | Identical |
| `P_SEG_PROMPT` format OK | `11/12` (`seg-en-03` r1 premature emit) | `10/12` (`seg-en-03` r1–r2 premature emit) | Honest caveat: `flash-lite` struggles with `force=false` English tail holding either way (`0` JSON truncations) |

---

## 2. Bug 2 — `moonshot-kimi-k2.6` & `kimi-k3` HTTP 400 (`api.moonshot.ai`)

### Live Catalog (`GET https://api.moonshot.ai/v1/models`, HTTP 200)
Available models (`6`): `kimi-k2.6`, `kimi-k2.7-code`, `kimi-k2.7-code-highspeed`, `kimi-k3`, `kimi-k3.1-pro`, `kimi-k3.1-pro-highspeed`.

### Live Probes on 870-Char Wikipedia Paragraph (`max_tokens: 2000`)

| Model & Request Shape | HTTP | Latency | Think Tok | Out Chars | Exact Result / Server Quote |
|---|---:|---:|---:|---:|---|
| `kimi-k2.6` + `temperature: 0.3` + `thinking: disabled` *(Before)* | **400** | `353 ms` | — | `0` | `{"error":{"message":"invalid temperature: only 0.6 is allowed for this model","type":"invalid_request_error"}}` |
| `kimi-k2.6` + **no `temperature`** + `thinking: disabled` *(After, r1/r2)* | **200** | `5,184 / 4,963 ms` | **`1 / 1`** | `276 / 267` | Clean Simplified Chinese translation |
| `kimi-k2.6` + `temperature: 0.6` + `thinking: disabled` | **200** | `4,863 ms` | `1` | `271` | Matches omitted-temperature behavior |
| `kimi-k2.6` + no `temperature` + **no `thinking`** *(Baseline)* | 200 | `33,605 ms` | `1,407` | `276` | Confirms `thinking:{type:'disabled'}` is still essential (`6.6×` faster) |
| `kimi-k3` + `temperature: 0.3` + `thinking: disabled` | **400** | `419 ms` | — | `0` | Same exact 400: `"invalid temperature: only 0.6 is allowed for this model"` |
| `kimi-k3` + **no `temperature`** + `thinking: disabled` *(After)* | **200** | `1,871 ms` | **`0`** | `76` | Clean translation (`page-en-01`) |

### `kimi-k2.6` Live 3-Contract Verification (After Fix: `temperature` omitted + `thinking: { type: 'disabled' }`)
- `page-en-01` (`P_PAGE`): HTTP 200, `1,671 ms`, `think=1`, `fmtOk=true`, `entityFail=false`.
- `page-zh-06` (`P_PAGE`, William I trap): HTTP 200, `7,468 ms`, `think=1`, `fmtOk=true`, `entityFail=false`.
- `corr-en-01` (`P_CORRECT`): HTTP 200, `1,780 ms`, `think=1`, `fmtOk=true`, `entityFail=false`.
- `seg-zh-03` (`P_SEG_PROMPT`, `budget: 1536`): HTTP 200, `9,679 ms`, `think=1`, `fmtOk=true`, `entityFail=false`.

---

## 3. Bug 3 — `dashscope-qwen-mt-turbo` HTTP 404 & Live `qwen-mt-*` Catalog Audit (`dashscope.aliyuncs.com`)

### Live Catalog (`GET https://dashscope.aliyuncs.com/compatible-mode/v1/models`, HTTP 200, `197` models)
- `qwen-mt-turbo` is **no longer present**.
- Live MT-named models discovered: `qwen-mt-flash`, `qwen-mt-lite`, `qwen-mt-plus`, `qwen-mt-uni` (plus `qwen3*-livetranslate-flash*`).

### Live `translate-compat` Audit (870-Char Paragraph + 6 `P_PAGE` Items + `zh-TW` Traditional Chinese Check)

| Model | 870-Char `LONG` (2 runs) | `+enable_thinking:false` Safety | 6 `P_PAGE` P50 / `entity-check` | `page-zh-06` `威廉一世` | `zh-TW` Output (`"Traditional Chinese terminology"`) | Verdict |
|---|---|---|---|---|---|---|
| `qwen-mt-turbo` *(Before)* | **HTTP 404** (`215 ms`) `Model not exist (model_not_found)` | — | — | — | — | **`unreachable`** (retired) |
| **`qwen-mt-flash`** *(New default)* | **HTTP 200** (`1,037 / 1,066 ms`, `think=0`, `266/272` ch) | **HTTP 200** (`1,063 ms`, `273` ch) | `1,124 ms` · `1/6` fail (`page-en-06`) | **`William I` (faithful)** | **`"軟體本地化需要仔細留意繁體中文術語。"` (accurate)** | **Adopted as `qwen_mt.defaultModel` & `qianwen/chat/fast`** |
| `qwen-mt-lite` | HTTP 200 (`751 / 770 ms`, `think=0`, `289/288` ch) | HTTP 200 (`691 ms`, `286` ch) | `677 ms` · `1/6` fail (`page-en-06`) | `William I` (faithful) | **`"軟體本地化需要仔細注意傳統中國術語。"` (mistranslated!)** | Rejected as default (recorded honestly in ledger) |
| `qwen-mt-plus` | HTTP 200 (`1,893 / 2,285 ms`, `think=0`, `303/304` ch) | HTTP 200 (`1,947 ms`, `294` ch) | `1,588 ms` · `2/6` fail | `William III` (override) | `"軟體本地化需要特別注意正體中文的術語。"` (accurate) | Valid but slower & 2/6 entity fail |
| `qwen-mt-uni` | **HTTP 400** (`323 ms`) `missing required field: input.target_lang` | — | — | — | — | **`unreachable`** (incompatible wire shape) |

*(Note: `qwen3-livetranslate-flash` returned Traditional Chinese characters even for `target_lang: 'zh'` at `2,224 ms`, and `qwen3.{5,8}-livetranslate-flash-realtime` returned HTTP 500 on HTTP POST — not compatible with `translate-compat`.)*

---

## 4. Bug 4 — `openai/gpt-5-mini` `512`-Token Budget Starvation (`P_CORRECT` & `P_SEG_PROMPT`)

### Crucial Code Audit Finding
Inspecting the production call sites in `src/app/listen-model.js` revealed **which production path actually carried `budget: 512`**:
- `passRow` (`P_CORRECT`, `src/app/listen-model.js:1182`) calls `TranslationAPI.listenPass` without overriding `budget`, inheriting `MAX_OUT_TRANSLATION = 2000`.
- **`segCall` (`P_SEG_PROMPT`, `src/app/listen-model.js:1296`)** — the default Live Interpret streaming JSON segmentation path — **actually passed `{ budget: 512, timeoutMs: 12000 }`!**
- Meanwhile `eval/bench/runners/model-mt.js` had `P_CORRECT: 512` and `P_SEG_PROMPT: 768` (misaligned with production `passRow: 2000` and `segCall: 512`).

### Live A/B Probe on `openai/gpt-5-mini` (`openrouter.ai`, `reasoning: { effort: 'low' }`)

1. **Phase 1 Budget Ladder (`512` vs `1024` vs `1536`, N=2 on M2 failing items)**:
   - **`P_CORRECT` (`corr-en-01`, `corr-en-02`, `corr-en-04`, 6 calls/budget)**:
     - `512`: **`3/6` `finish=length` (`50%` starved)** — `corr-en-02` failed `2/2` (`think=512/512`, `0` chars), `corr-en-04` r2 truncated at `512` (`think=384`).
     - `1024`: `6/6` `finish=stop`, `6/6` `fmtOk=true`, peak `comp=766` (`think=576`).
     - `1536`: `6/6` `finish=stop`, `6/6` `fmtOk=true`, peak `comp=664` (`think=448`).
   - **`P_SEG_PROMPT` (`seg-en-01`, `seg-zh-03`, 4 calls/budget)**:
     - `512` *(Old prod `segCall`)*: **`seg-zh-03` failed `2/2` (`100%` starved)** — r1 `finish=length` mid-JSON (`think=448`), r2 `finish=length` empty (`think=512`, `0` chars).
     - `1024`: `4/4` `finish=stop`, `4/4` valid JSON, peak `comp=698` (`think=576`).
     - `1536`: `4/4` `finish=stop`, `4/4` valid JSON, peak `comp=640` (`think=512`).

2. **Phase 2 Full-Contract Sweep Proving Why `1536` (Not `1024`) Is Needed**:
   - **All `12` `P_CORRECT` items at `budget: 1536`**: **`12/12` `finish=stop` (`0%` starvation), `12/12` `fmtOk=true` (`100%`)** — crucially, `corr-en-05` used **`1,092` completion tokens (`960` thinking)** and `corr-zh-01` used **`1,061` completion tokens (`896` thinking)**, both of which would STILL have been truncated at `1024`, whereas `1536` leaves `444` tokens of safety margin!
   - **All `6` `P_SEG_PROMPT` items (`budget: 512` vs `budget: 1536`)**:
     - At `512` *(old prod `segCall`)*: **`4/6` `finish=stop`, `2/6` (`33.3%`) starved** (`seg-zh-02` truncated mid-JSON `think=384/comp=512`; `seg-zh-03` empty `think=512/comp=512`).
     - At `1536` *(new prod `segCall`)*: **`6/6` `finish=stop`, `6/6` valid JSON (`100%`)**, max `comp=531`.

3. **Non-Thinking Control Proof (`deepseek-v4-flash` & `qwen-plus`, `512` vs `1024` vs `1536`)**:

| Model | Item | `max_tokens=512` comp tok | `max_tokens=1024` comp tok | `max_tokens=1536` comp tok | Delta |
|---|---|---:|---:|---:|---:|
| `deepseek-v4-flash` | `corr-en-01` / `02` / `04` / `seg-zh-03` | `42` / `127` / `69` / `56` | `42` / `126` / `70` / `56` | `42` / `126` / `70` / `55` | **`0` extra tok (`$0.00`)** |
| `qwen-plus` | `corr-en-01` / `02` / `04` / `seg-zh-03` | `49` / `145` / `75` / `54` | `51` / `144` / `75` / `54` | `51` / `141` / `75` / `54` | **`0` extra tok (`$0.00`)** |

4. **Side Observation (`reasoning: { effort: 'minimal' }` on OpenRouter `openai/gpt-5-mini`)**:
   - OpenRouter's live catalog now lists `supported_efforts: ["high","medium","low","minimal"]` for `openai/gpt-5-mini`, and a 2-item probe at `budget: 512` returned `HTTP 200`, `think=0`, `1,356 / 2,149 ms`, `fmtOk=true`. We deliberately did **not** switch `openrouter-reasoning` from `'low'` to `'minimal'` in this PR because `openrouter-reasoning` is shared with `openai/o1`, `o3`, `o4` (which reject `'minimal'` with HTTP 400), and raising `segCall` to `1536` protects **all** mandatory-reasoning models regardless of effort floor. Evaluating a separate `openai/gpt-5` `'minimal'` split on OpenRouter for quality parity is left as an optional follow-up.

---

## 5. Honest Limitations & Scope

- `semanticHumanReview = 0` on these targeted before-vs-after probes; full 36-item × N=3 dual-judge M2 re-scoring after the fixes is intentionally deferred to keep verification spend lean (`$0.1019` vs `$0.40` cap).
- `dashscope-intl.aliyuncs.com` (`global` flavor of `qwen_mt`) could not be probed directly because no `key_chat_qwen_global` key is provisioned in `.local/keys.md`; `qwen-mt-flash` is verified live on `dashscope.aliyuncs.com` and shared per DashScope's model catalog parity.
- `api.moonshot.cn` (`.cn` flavor of `kimi`) has no local `.cn` key; `kimi` host-pass keeps `temperature: true` for `moonshot-v1-8k` so we never silently strip `temperature` without a real server 400 quote, while `kimi-fixed-temp` covers verified `kimi-k2` / `kimi-k3` prefixes.
