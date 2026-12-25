# erogol Small CPU TTS Benchmark（47 模型 · Run 14）参考锚点（含许可禁包 / 算力淘汰）

**来源**：2026-12-25 第三方基准核验（[`erogol.com/small_tts_bench/`](https://erogol.com/small_tts_bench/) Run 14，`results.json` / `wer.json` / `utmos.json`）及各自上游 HF / GitHub 仓库 `LICENSE` 原件核查（承接 `BEL-551`）。测试环境：`x86_64-avx2-fma`（AMD EPYC Rome 2.0 GHz，1 线程 / 4 线程，无 AVX-512 / 无 AMX），Python 3.12，5 句英文共 123 词（Whisper `large-v3` + `UTMOS22 strong`）。
**任务**：TTS · 纯 CPU 小模型横评外部基准锚点（`benchmark-reference-only`），覆盖极速超微英文、8 语开源探索与低算力失败对照；**不用于产品随包分发**。
**许可**：按单模型原件严格分列（**禁包条款不影响不限许可纳榜原则**）：
- **`stealth-tts`（103K）**：**GPL-3.0**（另售商业授权）→ **禁入 App Store 包**（第三方 GPL-3.0 与 Apple DRM 冲突）；
- **`sanoTTS`（201K / 888K）**：**GPL-3.0** → **禁入 App Store 包**；
- **`small_tts`（4.6M · 8 语）**：代码 **PolyForm Noncommercial 1.0.0**（上游 `tiny-voca` 为 Apache-2.0），权重 `MODEL_LICENSE.md` **禁商用** → **永久禁包**；
- **`Phonon 13.3m`（ptts）**：**`CC-BY-NC-4.0`**（`gated=auto`）→ **永久禁包**（仅 `Phonon 31m` 为 Apache-2.0）；
- **`Vui Nano`（`vui-nano-1.1`，305M/219M 活跃）**：**Apache-2.0**（含 Responsible Use）→ 许可合规，但 **CPU 1t RTF `~3.8` 淘汰**；
- **`PiVo-1.4M` / `Darian Pico`（93K） / `Phonon 31m` / `Paradee-8M v1.3`**：Apache-2.0 / MIT，作辅助参照锚点。
**形态**：涵盖 `0.44 MB`（`stealth-tts`）至 `611 MB bf16`（`Vui Nano`），全部标明 `cpuIsa: x86_64-avx2-fma` 并严格区分 `nativeRssMB` 与 Python `harnessRssMB`：
| 模型（`third-party` · EPYC AVX2 1t） | TTFA (1t) | 速度 (1t) | `harnessRssMB` (原生) | 榜面 WER → 语义审计 | UTMOS | 参数 / 体积 | 许可 / 随包状态 |
|---|---:|---:|---:|---|---:|---|---|
| `stealth-tts` *(Run 14)* | 1 ms | 291× | 693 MB | `4.1%` → 仅 `March 14/3.45/pm` 格式差 | 4.18 | 103K (`0.44+3.3 MB`) | GPL-3.0 · 禁 App Store |
| `sanoTTS` *(heart-nano/0.7)* | 3–5 ms | 114–137× | 212–215 MB | `4.1%` → 同为格式差 | 3.71–3.97 | 201K / 888K | GPL-3.0 · 禁 App Store |
| `Darian Pico` *(Run 11)* | 4 ms | 123× | 41 MB (`native 3.4 MB`) | `3.3%` → 漏读 `$`/`%`（旧前端） | 3.97 | 93K (`652 KB` C++17) | MIT · 音质弱于 Clear |
| `PiVo-1.4M` *(Run 4)* | 5 ms | 9.2× | 147 MB | `2.4%` → **`VAT → via T`** + OOV 抛异常 | 4.36 | 1.40M (16 kHz) | Apache-2.0 · 16 kHz 拒选 |
| `small_tts (4.6M)` *(Run 14)* | 30 ms | 19× | 337 MB | `3.3%` → 两次 `the→a` + `3.45` 格式差 | 4.18 | 4.6M (`18.5 MB`) | PolyForm-NC · 禁商用 |
| `Phonon 13.3m` *(Run 12)* | 46 ms | 10× | 145 MB | `1.6%` → `345P. M` 格式差（真实 `0.0%`） | 4.49 | 13.3M (`22.1 MB` Q8) | CC-BY-NC-4.0 · 禁商用 |
| `Phonon 31m` | 82 ms | 4.0× | 363 MB | `1.6%` → 真实 `0.0%` | 4.43 | 31M (`41.1 MB`) | Apache-2.0 · 慢于 nano-edge |
| `Paradee-8M v1.3` | 261 ms | 21× | 753 MB | **`0.0%`**（4 语非流式） | 4.39 | 7.9M (int8 ONNX) | Apache-2.0 · 非流式参照 |
| `Vui Nano` *(淘汰)* | — | ~0.26× (`RTF 3.8`) | — | 未入榜（22.6s 算 5.9s 音频） | — | 305M (`611 MB` bf16) | Apache-2.0 · CPU 淘汰 |
- **跨硬件 ISA 实测差**：同一套多语主力在 `x86_64-avx2-fma`（EPYC 2.0 GHz，无 AVX-512/AMX）vs 本机 `arm64-apple-amx-neon`（M2 Pro）相差 **`8×–17×`**（`Pokka Mini` `2.1× → 36.5×`、`NeuTTS Mini 1` `3.9× → 32×`），印证跨硬件榜单严禁脱离 `cpuIsa` 裸比速度。
**跑在哪**：仅作为 `BM-Bench` 外部基准参照行（`third-party`），不部署到客户端。
**服务的面**：`BM-Bench` TTS 性能水位线、评测噪声审计对照（`eval/bench/lib/tts-roundtrip-metrics.js`）与洁净室工程借鉴（无产品分发面）。
**实测**：本组全部为 **`third-party`（未经我方本机复核）**，`self-measured = 0`、`mosHumanReview = 0`；逐句核验原始 `wer.json` 确认 `1.6%` 与 `4.1%` 榜面 WER 含大量 Whisper 表面格式噪声（已固化至 `eval/bench/lib/tts-roundtrip-metrics.js` 与 `test/bel551-tts-dual-wer.test.js`）。
**结论**：**`rejected`**（全部 9 款锚点不随包分发；`stealth-tts`/`sanoTTS` 受 GPL-3.0 阻塞，`small_tts`/`Phonon 13.3m` 非商用，`Vui Nano` CPU RTF `3.8` 淘汰，`PiVo-1.4M` 16 kHz 且 OOV 崩溃，`Darian Pico`/`Phonon 31m`/`Paradee-8M` 性能或形态劣于已实测的 `Darian Clear` / `nano-edge-tts v2.4` / `Pokka Mini`）。
**治理**：永久留档 `models/` 作 `benchmark-reference-only`；**洁净室工程借鉴**（不抄非商用代码）：① `small_tts 4.6M` 基于 Apache-2.0 `tiny-voca` 的跨语种共享说话人表 + 3 词逐块数学等值流式（未来若自研稀缺语种可复用）；② `Vui Nano` 剖析警示（35M RQ 头占 11.6% 参数却吞 74.6% MACs，预审语音模型须看计算量占比而非参数占比）。
