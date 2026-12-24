# BEL-520: PokkaCore `1.0.4 → 1.0.5` Hard-Text TN Upgrade & `gradium-hard-sentences-202610` Track-P Benchmark

- **Date**: 2026-12-24
- **Linear**: `BEL-520` (related: `BEL-503`, `BEL-505`, `BEL-518`)
- **Upstream Pin**: `bgub/pokka` commit `cc510aed41cac4375d09ba1226493b75f26af56d` (`pokka-core 1.0.5`, `NORMALIZER_VERSION = "5.0.2"`, Apache-2.0)
- **Live Bundle Tested**: `pokka-mini-web-bel505-v1.zip` (`135,163,535 B`, SHA-256 `4fc0c94b793fcd582a7992d9b1ddbc989ac3f17684e562c7adb4da5efcad3564`, `has_mimi: false`, `frontend-pin.json` `normalizer_version: "5.0.2"`) — **loaded directly with zero modifications and zero re-upload**.
- **Cost & Honesty**: `$0.00` cloud API / `$0.00` free credit / `0.00 CUs`; `self-measured` on Apple M2 Pro (16 GB) & physical iPhone 14 Pro (`iPhone15,2`, A16 Bionic, `3,072 MiB` Jetsam), `compositeScore = null`, `mosHumanReview = 0`, `qualityPass = false`.

---

## 1. Non-Normalizer Audit & XCFramework Binary Delta

Comparing `pokka-core 1.0.4` vs `1.0.5` (`diff -rq --exclude=normalizer --exclude=normalizer.rs`): **zero diffs outside `normalizer/`** (`Cargo.toml` version bump `1.0.4 → 1.0.5` only). Built with `default-features = false, features = ["parallel"]` (pure CPU + Apple Accelerate AMX, zero Metal GPU, zero wgpu, zero Mimi voice-cloning symbols).

| Slice / Artifact | `v1.0.4` (B / MiB) | `v1.0.5` (B / MiB) | Delta | Gate (`<= +5 MB`) |
|---|---:|---:|---:|---|
| `macos-arm64/libpokka_ffi.a` | `28,405,544` (`27.09`) | `29,581,848` (`28.21`) | `+1,176,304` (`+1.12 MiB`) | PASS |
| `ios-arm64/libpokka_ffi.a` | `28,080,200` (`26.78`) | `29,263,120` (`27.91`) | `+1,182,920` (`+1.13 MiB`) | PASS |
| `ios-arm64-simulator/libpokka_ffi.a` | `28,041,520` (`26.74`) | `29,229,872` (`27.88`) | `+1,188,352` (`+1.13 MiB`) | PASS |
| `PokkaCore-v1.0.5-bel520.xcframework.zip` | `28,641,198` (`27.31`) | `29,887,246` (`28.50`) | `+1,246,048` (`+1.19 MiB`) | PASS |

- `PokkaCore-v1.0.5-bel520.xcframework.zip` SHA-256: `9b8b8ec4ba41c57e4746cf445d38b97f4e77231f0f8f0efb9ef149f88d7c17d8` — uploaded to GitHub Release `device-models-3`, wired into `scripts/fetch-native-deps.js` (`POKKA_VERSION = '1.0.5-bel520'`), and read-back verified via `node scripts/fetch-native-deps.js --pokka`.
- Symbol audit (`nm -g ios-arm64/libpokka_ffi.a | grep -iE 'MTLCreate|wgpu|mimi_encode|encode_ref'`): **`0` hits**.
- 3× interleaved load & memory parity on Mac (`bench_v104` vs `bench_v105`, live host load avg `19.04`):
  - `after_load_mib`: `v1.0.4` `143.0–143.6 MiB` vs `v1.0.5` `143.3–143.8 MiB` (`+0.2 ~ +0.5 MiB`).
  - `peak_mib` (4-item short probe): `v1.0.4` `226.1–228.7 MiB` vs `v1.0.5` `231.1–243.4 MiB` (`+3.8 ~ +14.7 MiB`, lazy `OnceLock` regex tables).
  - `peak_mib` (200-item Gradium run): `v1.0.4` `196.4 MiB` (`after_infer 189.5 MiB`) vs `v1.0.5` `207.8 MiB` (`after_infer 205.7 MiB`).
  - Round 3 quiet latency (`v1.0.5`): cold load `25.7 ms`, Item 0 TTFA `17.6 ms` (`24.5× RT`), Item 1 `26.1 ms` (`25.0× RT`), 12.48s numeric English `65.2 ms` (`23.9× RT`).
- **Physical iPhone 14 Pro (`iPhone15,2`, A16 Bionic, `3,072 MiB` Jetsam) Concurrent Soak (`PokkaCore 1.0.5` + `SenseVoice v4`, pure CPU+AMX, zero Metal)**:
  - Cold load on top of `SenseVoice v4` (`327.35 MiB`): **`35.4 ms`**, `+127.20 MiB` (`454.55 MiB`, vs `1.0.4` `38.4 ms` / `+126.89 MiB`).
  - Stage 3 concurrent 4× `SenseVoice v4` + 4 streaming TTS (incl. `pt_hard_v105` `"O total é R$ 4.999,50 em 01/01/2027 com 33%."` at **`90.0 ms` TTFA / `11.0× RT`**): peak `phys_footprint` **`527.39 MiB`** (`17.17%` of Jetsam, min headroom **`2,544.61 MiB`**; `en_short` `112.2 ms` / `9.5× RT`).
  - Stage 6 15-cycle load → synth (`en` + `ja` FFI) → `pokka_free_bundle` + `malloc_zone_pressure_relief` soak: **`15/15` OK**, settled `fp_loaded = 190.53 MiB` / `fp_freed = 175.67 MiB` (`cycle 14→15: +0.00 MiB` zero leak), `ja` TTFA **`72.5 ms` (`11.2× RT`)**.

---

## 2. Swift ↔ Rust `1.0.5` Boundary & Idempotency Audit

Source inspection of `pokka-core 1.0.5` `rust/pokka-core/src/normalizer/mod.rs` and `zh.rs`:
- `en / fr / es / pt / de / cs / zh / yue` route to dedicated modular normalizers (`NORMALIZER_VERSION = "5.0.2"`).
- `it / ru` only run conservative `%` / `km/h` rules (`it`: `%` + `km/h`; `ru`: `km/h`).
- `ar / th / ja / ko` pass through untouched.
- `zh.rs` explicitly skips ASCII integers after a Latin word + space (`React 19`), and leaves scientific superscripts (`10⁻¹²`) and Roman numerals (`Basel III`) raw.

**Decision (`app/native/pokka-tts.swift`)**:
- Removed `case "pt":` and dead helper `intToPt` so `en / fr / es / pt / de` pass structured tokens (`R$ 1.234,56`, `14/03/2026`, `€3.5bn`, `2.4.1`, `19:30`, `m²`, `m/s²`) untouched to Rust `1.0.5`.
- Kept `it / ru` (prepositional years + `%` + numbers, leaving `km/h` for Rust `1.0.5`), `ar`, `zh` (`10⁻¹²`, `Basel III`, `React 19`), and `en / yue` Roman numerals.
- Thai (`th`) stays hard-refused (`.unsupportedLang`) and permanently served by `7.50 MiB` `Paradee-Thai`.
- Verified `scripts/test-pokka-tts.swift` (**11/11 PASS**, `-warnings-as-errors`), including 10-language Swift idempotency (`normalize(normalize(x)) == normalize(x)`) and Rust `1.0.5` idempotency (`IDEM: true` on all 11 audited cases).
- Verified direct Swift linkage against `PokkaCore.xcframework 1.0.5` loading unzipped `pokka-mini-web-bel505-v1.zip`: `8/8` synth OK (`zh/it/ru/ar/ko/ja+ja.ucd/pt/de`) + `th` refused + `unload()` OK.

---

## 3. Frozen `BM-Bench Track-P` Dataset (`eval/bench/datasets/tts-hard-sentences-v1.json`)

- **Gradium 5-lang CC BY 4.0 subset** (`hf-audio/gradium-hard-sentences-202610`, commit `2911a3d7e55a5b069ff279091ec9691e22aec9da`, 500 parallel IDs/lang): frozen **200 parallel items** (`2` per category × `20` categories × `5` langs `en/fr/es/pt/de`), SHA-256 `848556c771f31163b9f768530d3a9377ec4ace998b44cbc227a42f347c51caf2`.
- **Companion 8-lang CC0-1.0 subset** (kept strictly separate — never blended with 5-lang Gradium mean): **32 items** (`4` each for `zh/ja/ko/it/ru/ar/th/yue`), SHA-256 `4424199972b86b26d2cd67d9acbbd45bd198d46f938f7f9a8084cc95da6fd3e8`.

---

## 4. Paired `v1.0.4` vs `v1.0.5` Results (200 Gradium Hard Sentences)

Scored via local `Parakeet TDT 0.6B v3` (`sherpa-onnx 1.13.8`, `onnxruntime 1.28.2`, `0` bad-duration runaways across all 440 synthesized clips).

### Methodological Finding (Why Raw Un-Normalized WER Misled)
Raw un-normalized WER gave `en`: `65.92%` (`v1.0.4`) → `74.16%` (`v1.0.5`) because `Parakeet` transcribed correctly spoken dates/numbers as spelled words (e.g. `Ticket #4471 was opened on 2026-10-11 at 09:12.` → `"Ticket number four thousand four hundred seventy one was opened on october eleventh, twenty twenty six at nine twelve."`), inflating word count vs raw digits while rewarding broken/dropped outputs (`L'erreur était de ±0,5 %.` dropping `±` scored `0.0%` raw!).

Applying spoken-form normalization (**`SF-WER`**, both `ref` and `hyp` normalized with `pokka-core 1.0.5` `NORMALIZER_VERSION = "5.0.2"`; **caveat disclosed**: self-normalizer circularity + `Parakeet` ITN spacing quirks remain, so top wins/losses were transcript-audited directly):

| Language (`n=40` each) | `v1.0.4` `SF-WER` | `v1.0.5` `SF-WER` | Delta (`pp`) | Raw `WER` (`v1.0.4 → v1.0.5`) |
|---|---:|---:|---:|---:|
| **`en`** | `23.88%` | **`5.22%`** | **`-18.66`** | `65.92% → 74.16%` |
| **`es`** | `39.77%` | **`8.60%`** | **`-31.17`** | `34.98% → 32.01%` |
| **`de`** | `38.19%` | **`11.37%`** | **`-26.82`** | `37.05% → 26.26%` |
| **`fr`** | `27.53%` | **`14.76%`** | **`-12.77`** | `28.21% → 32.37%` |
| **`pt` (raw → `1.0.5`)** | `36.00%` | **`16.22%`** | **`-19.78`** | `29.01% → 29.01%` |
| **5-lang Overall (`200`, `2,079` ref words)** | **`32.95%`** (`685` ed) | **`11.40%`** (`237` ed) | **`-21.55` (`-65.4%` errors)** | `38.40% → 38.13%` |

- **Paired `v1.0.5` vs `v1.0.4`**: **`117 better / 76 tie / 7 worse`**. (4/7 apparent losses are `Parakeet` ITN spacing differences on `MB-11-4820` — `MB11-4820` vs `MB 114820`.)
- **Portuguese Swift Ablation (`n=40`, `v1.0.5` raw vs `v1.0.5` + old Swift `case "pt":`)**:
  - `old_swift_pt`: **`24.67%`** (`111` edits) vs `v105_raw`: **`16.22%`** (`73` edits) → **`-8.45 pp` (`-34.2%` errors), `17 better / 20 tie / 3 worse`**.
  - Key transcript proof: `O pedido nº 773102` (`108.33% → 0.00%`), `A fatura nº 2026-0417` (`53.85% → 0.00%`), `R$ 0,07` (`50.00% → 0.00%`), `1.050 km` (`28.57% → 0.00%`).

### Per-Category `SF-WER` (`n=10` each, `v1.0.4 → v1.0.5`)

| Category | `v1.0.4` | `v1.0.5` | Category | `v1.0.4` | `v1.0.5` |
|---|---:|---:|---|---:|---:|
| `currency` | `34.25%` | **`0.00%`** | `plain_dates` | `0.00%` | **`0.00%`** |
| `quantities` | `5.63%` | **`0.00%`** | `units` | `21.51%` | **`0.00%`** |
| `ordinals` | `7.81%` | **`1.56%`** | `math_symbols` | `34.94%` | **`2.41%`** |
| `temperature` | `19.44%` | **`2.78%`** | `slashed_dates` | `63.93%` | **`3.28%`** |
| `ranges` | `19.67%` | **`4.10%`** | `versions` | `10.19%` | **`5.56%`** |
| `hash_numbers` | `51.56%` | **`8.59%`** | `phones` | `38.33%` | **`11.67%`** |
| `percents` | `12.99%` | `12.99%` | `mixed_fields` | `47.21%` | **`13.71%`** |
| `order_numbers` | `28.49%` | **`13.95%`** | `times` | `24.69%` | **`14.81%`** |
| `files_urls` | `53.74%` | **`25.85%`** | `abbreviations` | `42.67%` | **`32.00%`** |
| `short_replies` | `50.00%` | **`32.00%`** | `alnum_codes` | `41.38%` | **`34.48%`** |

---

## 5. Companion 8-Lang Suite Verification (Real Swift `MTPokkaTextNormalizer` + `PokkaCore 1.0.5`)

Scored separately with `Qwen3-ASR 0.6B` (plus `Parakeet` cross-check on `it/ru`):
- **`it` (`4/4` clean)**: `duemilaventisei`, `12 virgola cinque per cento`, `novanta chilometri all'ora` (Rust `km/h` + Swift `90`), `tre articoli e due`.
- **`ru` (`4/4` clean)**: prepositional years (`В две тысячи двадцать шестом году` on Parakeet), `двадцать один процент`, `сто двадцать километров в час` (Rust `km/h` + Swift `120`), `В 2024 году ... 22 процента`.
- **`ar` (`4/4` clean)**: `خمسة وثلاثون بالمئة`, `ألفين وستة وعشرون`, `رقم ثلاثة بعد خمسة عشر دقيقة`, `عشرون بالمئة`, `أربعة ميزات جديدة`.
- **`zh` (3 strong + 1 real gap caught)**: `cmp-zh-04` (`2026-12-24 / ¥1,234.56 / 15.5% / -3.5°C`) 100% accurate; `10⁻¹²` expanded (`十的负十二次方`), `React 十九` & `iOS 十八` accurate; **real gap caught**: `v3.10` read as `"V 三雕式"` (needs dot-digit version rule in future Swift/upstream TN).
- **`ja` (real gaps caught)**: dates/percents/`3番ホーム`/`2.4 kg` readable; **real gaps caught**: `¥1,234` → `"はい、千二百三十四"`, `07:05` → `零七零五`, `-3.5°C` → `"マイナス三点五ガラスC"`.
- **`ko` (3 clean + 1 minor)**: `15,000원 / 15% / 3.5℃ / 2.4kg` clean; `07:05` read `영칠 오오`.
- **`th` (`4/4` policy refused)**: `.unsupportedLang` (permanently served by `7.50 MiB` `Paradee-Thai`).
- **`yue` (`4/4` not in mini preset)**: `pokka-mini-web` returns `Voice preset 'yue' not found` (optional `desktop_pro` `pokka-q8` target).

---

## 6. Third-Party Anchors & Next Steps

- Recorded `third-party (Hugging Face Open TTS Leaderboard, 2026-12-23, 198 evals)` anchors in [`models/pokka-tts.md`](../../../models/pokka-tts.md) and [`docs/benchmarks.md`](../../benchmarks.md) with commercial license decoupling (`OmniVoice` / `Drama-3` / `phonon-40m-de/es` marked `benchmark-reference-only · non-commercial`).
- **Follow-up tracked**: `BEL-529` tracks the `zh v3.10`, `ja ¥1,234 / 07:05 / -3.5°C`, and `ko 07:05` TN gaps caught by the companion suite.
